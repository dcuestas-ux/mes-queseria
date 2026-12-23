// Lo que atiende la pantalla de calidad. Node-RED solo pasa el mensaje: toda la decisión está aquí, con pruebas.
// Reglas: quién es la persona sale de SU sesión en el servidor (nunca de lo que mande el navegador);
// sin sesión no se entrega ningún dato; y nunca se lanza un error hacia la pantalla.
'use strict';
const { conectar } = require('./conexion');
const { crearAlmacenPg } = require('./almacen_pg');
const { crearSesiones } = require('./acceso');
const calidad = require('./calidad');
const servicioTiempos = require('./servicio_tiempos');
const servicioProduccion = require('./servicio_produccion');
const depositos = require('./depositos');
const informes = require('./informes');
const hoy = require('./hoy');
const { crearRecolector } = require('./traer_scada');
const { crearEscucha } = require('./escucha_scada');
const { crearPedidos } = require('./pedidos');
const aprobacion = require('./aprobacion');
const avisos = require('./avisos');
const { resumenMes } = require('./mes_negocio');
const { archivosErp } = require('./exportar_erp');
const { documentoMes, codigoDe } = require('./documento_mes');
const { fichas } = require('./fichas');
const tableros = require('./tableros');
const cierre = require('./cierre');
const b2mml = require('./b2mml');
const { htmlAPdf } = require('./pdf');
const papel = require('./papel');
const costos = require('./costos');
const { parametros: leerParametros } = require('./comun');
const fs = require('fs');
const path = require('path');
const { conHoja } = require('./papel_contexto');

// lo que la pantalla puede pedirle al módulo de pedidos. Cada uno devuelve el aviso de que se hizo (o nada)
const PEDIDOS = {
    envio_encender: async ({ pedidos, sesion, d }) => { await pedidos.encender(sesion, d); return 'Envío al SCADA ENCENDIDO. Se apaga al cerrar el MES o si se pierde la conexión'; },
    envio_apagar: async ({ pedidos }) => { await pedidos.apagar(); return 'Envío al SCADA apagado'; },
    pedido_previa: async ({ pedidos, pool, sesion, que, d, vista }) => { vista.previa = { ...(await pedidos.previa(pool, sesion, que, d)), datos: d }; return null; },
    pedido_orden: async ({ pedidos, pool, sesion, d }) => `Orden ${await pedidos.enviarOrden(pool, sesion, d)} saliendo hacia el SCADA`,
    pedido_paro: async ({ pedidos, pool, sesion, d }) => `Paro ${await pedidos.enviarParo(pool, sesion, d)} saliendo hacia el SCADA`,
    pedido_solicitud: async ({ pedidos, pool, sesion, d }) => `Solicitud ${await pedidos.pedirParo(pool, sesion, d)} saliendo: decide el operador`,
    pedido_retirar_orden: async ({ pedidos, pool, sesion, d }) => { await pedidos.retirarDeCola(pool, sesion, d); return 'Retiro de la cola saliendo'; },
    pedido_retirar_paro: async ({ pedidos, pool, sesion, d }) => { await pedidos.retirarParo(pool, sesion, d); return 'Retiro del paro saliendo'; },
    pedido_reenviar: async ({ pedidos, pool, sesion, d }) => { await pedidos.reenviar(pool, sesion, d); return 'Orden saliendo otra vez'; },
    pedido_cerrar_perdido: async ({ pedidos, pool, sesion, d }) => { await pedidos.cerrarPerdido(pool, sesion, d); return 'Cerrado en el MES. No se le envió nada al SCADA'; }
};

function crearPantalla({ entorno = 'pruebas', config, usuarios, reloj, scada, correo, mqtt, aPdf = htmlAPdf, carpetaTableros = null, registrar = console.error } = {}) {
    let preparando = false;                    // dos a la vez se pisarían los archivos
    let conexion = null;                       // promesa: se intenta al primer mensaje y se repite si falló
    const base = () => {
        if (!conexion) {
            conexion = conectar(entorno, config).catch((e) => { conexion = null; throw e; });
        }
        return conexion;
    };
    // los avisos: se preparan en la bandeja y solo se envían si alguien lo encendió. Sin «correo», no se hacen
    const vigia = avisos.crearVigia({
        base, carpeta: correo ? correo.carpeta : null, rutaCorreo: correo && correo.config, url: correo && correo.url,
        simulado: entorno === 'pruebas', cadaMs: correo && correo.cadaMs, transporte: correo && correo.transporte, registrar
    });
    vigia.iniciar();
    // al llegar informes, las reglas de calidad actúan y se preparan los avisos
    const llegaron = async (pool) => { await calidad.sincronizarLotes(pool, crearAlmacenPg(pool)); vigia.ahora(); };
    // la escucha del broker del SCADA: Node-RED le entrega lo que llega. No publica nada
    let pedidos = null;
    const escucha = crearEscucha({
        base, destino: entorno === 'pruebas' ? mqtt : null, alLlegar: llegaron, registrar,
        alResponder: (topico, d, retenido) => pedidos.respuesta(topico, d, retenido), alCerrarOrden: (id, estado) => pedidos.cierreDeOrden(id, estado),
        alCambiarConexion: () => { if (pedidos) pedidos.vigilar().catch((e) => registrar('[MES] ' + e.message)); }
    });
    // las órdenes y los paros: solo salen cuando una persona los envía, con el envío encendido
    pedidos = crearPedidos({ base, destino: entorno === 'pruebas' ? mqtt : null, enlace: () => escucha.estado(), registrar });
    // los informes del SCADA llegan solos, solo a la base de pruebas
    const recolector = crearRecolector({
        base, carpeta: entorno === 'pruebas' && scada ? scada.carpeta : null, cadaMs: scada && scada.cadaMs, registrar,
        alLlegar: (pool) => llegaron(pool)
    });
    recolector.iniciar();
    const buscarPersona = async (usuario) => (await (await base()).query(
        `SELECT x.id, x.nombre, coalesce(array_agg(r.rol ORDER BY r.rol) FILTER (WHERE r.rol IS NOT NULL), '{}') AS roles
         FROM mes.persona x LEFT JOIN mes.persona_rol r ON r.persona = x.id
         WHERE x.usuario = $1 AND x.activo GROUP BY x.id, x.nombre`, [usuario])).rows[0] || null;
    const sesiones = crearSesiones({ ruta: usuarios, buscarPersona, reloj });

    async function atender(idConexion, pedido) {
        const p = pedido && typeof pedido === 'object' && !Array.isArray(pedido) ? pedido : {};
        const vista = { entorno, sesion: null, aviso: null, lotes: [], detalle: null, acciones: [], destinos: {}, peso: null, verificaciones: null, metal_separado: false, tiempos: null, produccion: null, rastreo: null, depositos: null, informes: null, indicadores: null, programa: null, pdf_mes: null, pdf_cierre: null, pdf: null, hoy: null, avisos: null, enlace: null, conexion: null, mensual: null, archivo: null, pedidos: null, previa: null, hoja: null, papel: null, costos: null, accion: String(p.accion || '') };
        const avisar = (texto, bien = false) => { vista.aviso = { texto, bien, n: Date.now() }; };
        try {
            if (p.accion === 'salir') { sesiones.salir(idConexion); avisar('Sesión cerrada', true); return vista; }
            if (p.accion === 'entrar') {
                const r = await sesiones.entrar(idConexion, p.usuario, p.clave);
                if (r.error) { avisar(r.error); return vista; }
            }
            const sesion = sesiones.de(idConexion, { tocar: p.accion !== 'refrescar' });
            if (!sesion) {
                if (p.accion && p.accion !== 'cargar') avisar('Tu sesión no está abierta: entra de nuevo');
                return vista;
            }
            const vePeso = sesion.roles.some((x) => calidad.ROLES_PESO.includes(x));
            vista.sesion = {
                nombre: sesion.nombre, roles: sesion.roles, ve_peso: vePeso,
                anota_causa: sesion.roles.some((x) => servicioTiempos.ROLES_CAUSA.includes(x)),
                explica: sesion.roles.some((x) => servicioTiempos.ROLES_EXPLICAR.includes(x)),
                puede: servicioProduccion.permisos(sesion)
            };
            const pool = await base();
            const almacen = crearAlmacenPg(pool);
            // lo corto va en cada respuesta (el indicador de arriba); los mensajes, solo en su página
            const { activa, broker, scada: delScada, otro_mes: otroMes } = escucha.estado();
            vista.enlace = { activa, broker, scada: delScada, otro_mes: !!otroMes, envio: pedidos.interruptor().encendido };
            if (p.accion === 'conexion' || p.vista === 'conexion') vista.conexion = { ...escucha.estado(), carpeta: recolector.estado(), acuses: await escucha.acuses(pool) };
            await calidad.sincronizarLotes(pool, almacen);
            try {
                // pasando una hoja de papel: lo que se anote queda marcado. Si la hoja no vale, no se guarda nada: mejor
                // que guardarlo sin marca y que parezca anotado en el momento
                let enPapel = null;
                if (p.hoja !== undefined && p.hoja !== null && papel.esDePapel(p.accion)) {
                    enPapel = await papel.hojaPorId(pool, p.hoja);
                    if (!enPapel) throw new calidad.Rechazo('Esa hoja de papel no existe: no se guardó nada');
                }
                const anotar = (f) => (enPapel ? conHoja({ id: enPapel.id, persona: sesion.persona, accion: p.accion }, f) : f());
                const dePapel = (t) => (enPapel ? `${t} · queda marcado como de la hoja ${enPapel.numero}` : t);
                if (p.accion === 'hoja_abrir' || p.accion === 'hoja_seguir') {
                    const d = p.datos && typeof p.datos === 'object' ? p.datos : {};
                    vista.hoja = await (p.accion === 'hoja_abrir' ? papel.abrirHoja : papel.seguirHoja)(pool, sesion, d);
                    avisar(`Estás pasando la hoja ${vista.hoja.numero}. Lo que anotes de ella queda marcado hasta que toques «Terminé la hoja»`, true);
                }
                if (p.accion === 'decidir') { await calidad.decidir(pool, sesion, p); avisar('Decisión guardada', true); }
                if (p.accion === 'disponer') { await calidad.disponer(pool, sesion, p); avisar('Destino registrado', true); }
                if (p.accion === 'verificar') {
                    await anotar(() => calidad.registrarVerificacion(pool, sesion, p));
                    const r = await calidad.sincronizarLotes(pool, almacen);          // las retenciones, en el acto
                    avisar(dePapel(p.resultado === 'NO_CONFORME' ? `Prueba anotada. Lotes retenidos: ${r.retenidos}` : 'Prueba anotada'), true);
                }
                // la leche, la tina y el despacho. Quién lo hizo sale de la sesión, y nada de lo que mande el navegador marca un dato como simulado
                if (Object.hasOwn(servicioProduccion.HECHO, p.accion)) {
                    const d = p.datos && typeof p.datos === 'object' ? p.datos : {};
                    const r = await anotar(() => servicioProduccion.HECHO[p.accion](pool, sesion, d));
                    await calidad.sincronizarLotes(pool, almacen);
                    avisar(dePapel(r.texto), r.bien);
                    vista.hecho = true;                       // se guardó, aunque el aviso sea una retención
                }
                if (p.accion === 'simular') {
                    const r = await servicioProduccion.simular(pool, almacen, sesion, entorno, p.empacado);
                    avisar(`Historia SIMULADA creada: ${r.leche} → ${r.tina} → ${r.empacado}`, true);
                    vista.hecho = true;
                }
            } catch (e) {
                if (!(e instanceof calidad.Rechazo)) throw e;
                avisar(e.message);
            }
            if (p.accion === 'produccion' || p.vista === 'produccion') vista.produccion = await servicioProduccion.panelProduccion(pool, almacen);
            if (p.accion === 'depositos' || p.vista === 'depositos') {
                vista.depositos = { ...(await depositos.panelDepositos(pool)), limites: await servicioProduccion.limitesDepositos(pool) };
            }
            if (p.accion === 'rastrear' || p.vista === 'rastreo') {
                vista.rastreo = await servicioProduccion.panelRastreo(pool, almacen, sesion, typeof p.buscado === 'string' ? p.buscado.slice(0, 60) : null);
            }
            if (['papel', 'hoja_abrir', 'hoja_seguir'].includes(p.accion) || p.vista === 'papel') vista.papel = await papel.panelPapel(pool, sesion);
            // lo que se rastrea dice qué datos le llegaron en papel
            if (vista.rastreo && vista.rastreo.resultado) {
                const r = vista.rastreo.resultado;
                vista.rastreo.papel = await papel.marcas(pool, [r.unidad, ...r.atras, ...r.adelante].map((x) => x.id));
            }
            // el costo por lote y los precios. La plata solo va a los cargos que la ven, y eso lo decide la sesión
            if (p.accion === 'costos' || p.accion === 'precio_nuevo' || p.vista === 'costos') {
                if (!vePeso) avisar('Tu rol no ve los costos');
                else {
                    try {
                        if (p.accion === 'precio_nuevo') {
                            const hecho = await costos.registrarPrecio(pool, sesion, p.datos && typeof p.datos === 'object' ? p.datos : {});
                            avisar(`Precio nuevo anotado: ${hecho.nombre}. Vale para lo que pase desde ahora; lo ya calculado no cambia`, true);
                            vista.hecho = true;
                        }
                    } catch (e) {
                        if (!(e instanceof calidad.Rechazo)) throw e;
                        avisar(e.message);
                    }
                    vista.costos = await costos.panelCostos(pool, almacen, sesion, { lote: typeof p.costo_lote === 'string' ? p.costo_lote.slice(0, 60) : null });
                }
            }
            // las acciones de la reunión diaria. Quién las anota o las cierra sale de la sesión
            if (p.accion === 'accion' || p.accion === 'cerrar_accion') {
                const d = p.datos && typeof p.datos === 'object' ? p.datos : {};
                try {
                    if (p.accion === 'accion') { await hoy.anotarAccion(pool, sesion, d); avisar('Acción anotada', true); }
                    else { await hoy.cerrarAccion(pool, sesion, d); avisar('Acción cerrada', true); }
                    vista.hecho = true;
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    avisar(e.message);
                }
            }
            // el informe del mes. Se calcula cuando se pide, no en cada refresco. La plata solo va a los cargos que la ven,
            // y eso lo decide la sesión: tampoco sale en los archivos para el ERP
            // cerrar el mes y bajar lo que quedó cerrado. Quién cierra y quién puede bajarlo lo decide la sesión
            if (['cerrar_mes', 'pdf_cierre', 'exportar_cierre'].includes(p.accion)) {
                const d = p.datos && typeof p.datos === 'object' && !Array.isArray(p.datos) ? p.datos : {};
                try {
                    if (p.accion === 'cerrar_mes') {
                        if (preparando) throw new calidad.Rechazo('El MES está armando otros archivos: espera un momento');
                        preparando = true;
                        try {
                            const hecho = await cierre.cerrarMes(pool, almacen, sesion, d, { aPdf });
                            avisar(`Mes cerrado${hecho.ensayo ? ' (de ensayo)' : ''}: quedó guardada la revisión ${String(hecho.version).padStart(2, '0')}`, true);
                            vista.hecho = true;
                        } finally { preparando = false; }
                    }
                    if (p.accion === 'pdf_cierre') vista.pdf_cierre = await cierre.pdfDeCierre(pool, sesion, p.mes, p.version);
                    if (p.accion === 'exportar_cierre') vista.archivo = await cierre.archivoDeCierre(pool, sesion, p.mes, p.version, p.archivo);
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    avisar(e.message);
                }
            }
            const mensual = (p.accion === 'mensual' || p.accion === 'cerrar_mes' || (p.vista === 'mensual' && !['refrescar', 'pdf_cierre', 'exportar_cierre'].includes(p.accion)));
            if (mensual || p.accion === 'exportar_mes' || p.accion === 'pdf_mes') {
                const pedido = p.accion === 'cerrar_mes' ? p.datos && p.datos.mes : p.mes;
                const informe = await resumenMes(pool, almacen, { mes: typeof pedido === 'string' ? pedido.slice(0, 7) : null, vePlata: vePeso });
                const archivos = archivosErp(informe);
                if (p.accion === 'exportar_mes') {
                    const a = archivos.find((x) => x.nombre === p.archivo);
                    if (!a) avisar('Ese archivo no existe para tu cargo');
                    else vista.archivo = { nombre: a.nombre, tipo: a.tipo, base64: Buffer.from(a.texto, 'utf8').toString('base64') };
                } else if (p.accion === 'pdf_mes') {
                    // el documento para archivar y firmar: lleva las mismas cifras y la misma regla sobre la plata
                    const cargos = (await pool.query('SELECT nombre FROM mes.rol WHERE codigo = ANY($1) ORDER BY nombre', [sesion.roles])).rows.map((x) => x.nombre);
                    try {
                        const pdf = await aPdf(documentoMes(informe, { nombre: sesion.nombre, cargo: cargos.join(' y ') }));
                        vista.pdf_mes = { mes: informe.mes, nombre: codigoDe(informe.mes) + '-borrador.pdf', bytes: pdf.length, base64: pdf.toString('base64') };
                    } catch (e) {
                        registrar('[MES] no se pudo armar el PDF del mes: ' + e.message);
                        avisar('No se pudo armar el PDF: ' + e.message);
                    }
                } else {
                    // a la pantalla no le hacen falta las listas largas: van en los archivos
                    const { lotes, despachos, ...productoCorto } = informe.producto;
                    const { lista, ...totales } = despachos;
                    vista.mensual = { ...informe, producto: { ...productoCorto, despachos: totales }, archivos: archivos.map(({ nombre, descripcion }) => ({ nombre, descripcion: descripcion || '' })),
                        cierre: await cierre.revisionCierre(pool, sesion, informe) };
                }
            }
            // las fichas de los indicadores y los datos de los tableros. Los archivos llevan la plata: los prepara quien la ve
            if (p.accion === 'indicadores' || p.accion === 'preparar_tableros' || p.vista === 'indicadores') {
                if (p.accion === 'preparar_tableros') {
                    if (!vePeso) avisar('Los datos de los tableros llevan cifras en pesos: tu cargo no las ve');
                    else if (!carpetaTableros) avisar('En este modo el MES no tiene una carpeta para los tableros');
                    else if (preparando) avisar('Ya se están preparando: espera un momento');
                    else {
                        preparando = true;
                        try {
                            const hechos = tableros.escribirTableros(carpetaTableros, await tableros.datosDeTableros(pool, almacen));
                            avisar(`Datos preparados: ${hechos.length} archivos. En Power BI toca «Actualizar»`, true);
                        } catch (e) {
                            registrar('[MES] no se pudieron preparar los datos de los tableros: ' + e.message);
                            avisar('No se pudieron preparar los datos. Si Power BI se está actualizando, espera a que termine y vuelve a intentarlo');
                        } finally { preparando = false; }
                    }
                }
                let preparado = null;
                if (carpetaTableros) { try { preparado = fs.statSync(path.join(carpetaTableros, 'corte.csv')).mtime; } catch { /* todavía no */ } }
                vista.indicadores = {
                    fichas: fichas(await leerParametros(pool)),
                    tableros: { disponible: !!carpetaTableros, puede: vePeso, carpeta: vePeso ? carpetaTableros : null, preparado }
                };
            }
            // órdenes, paros y solicitudes al SCADA. Quién pide sale de la sesión; nada sale sin el envío encendido
            if (Object.hasOwn(PEDIDOS, p.accion)) {
                try {
                    const d = p.datos && typeof p.datos === 'object' && !Array.isArray(p.datos) ? p.datos : {};
                    const hecho = await PEDIDOS[p.accion]({ pedidos, pool, sesion, que: String(p.que || ''), d, vista });
                    if (hecho) { avisar(hecho, true); vista.hecho = true; }
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    avisar(e.message);
                }
            }
            // el programa del ERP en B2MML: solo se lee y se propone. Nada se envía ni se guarda: eso sigue siendo del formulario
            if (p.accion === 'programa_b2mml') {
                try {
                    if (!sesion.roles.includes('JQ')) throw new calidad.Rechazo('Las órdenes las envía el jefe de quesería: el programa lo carga esa persona');
                    const leido = await b2mml.leerPrograma(p.xml);
                    const { productos } = await pedidos.panel(pool, sesion);
                    vista.programa = { id: String(leido.id || '').slice(0, 60), archivo: String(p.archivo || '').slice(0, 80),
                        propuestas: leido.peticiones.map((x) => b2mml.proponer(x, productos)) };
                    avisar(`Programa leído: ${vista.programa.propuestas.length} ${vista.programa.propuestas.length === 1 ? 'pedido' : 'pedidos'}. Nada se ha enviado`, true);
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    if (e.causa) registrar('[MES] no pude revisar un programa B2MML: ' + e.causa);
                    avisar(e.message);
                }
            }
            if (Object.hasOwn(PEDIDOS, p.accion) || p.accion === 'pedidos' || p.accion === 'programa_b2mml' || p.vista === 'pedidos') {
                // apagar el envío lo puede hacer cualquiera que haya entrado, desde cualquier página
                vista.pedidos = await pedidos.panel(pool, sesion);
                vista.enlace.envio = pedidos.interruptor().encendido;
            }
            // aprobar el turno (F-19). Quién aprueba sale de la sesión
            if (p.accion === 'aprobar_turno') {
                try {
                    await aprobacion.aprobarTurno(pool, sesion, p.datos && typeof p.datos === 'object' ? p.datos : {});
                    avisar('Turno aprobado', true);
                    vista.hecho = true;
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    avisar(e.message);
                }
            }
            if (p.accion === 'avisos' || p.vista === 'avisos') {
                vista.avisos = { lista: await avisos.listaAvisos(pool), envio: vigia.estado() };
            }
            if (p.accion === 'hoy' || p.vista === 'hoy') {
                vista.hoy = await hoy.panelHoy(pool, almacen, sesion, { dia: typeof p.dia === 'string' ? p.dia.slice(0, 10) : null });
            }
            if (p.accion === 'informes' || p.vista === 'informes') {
                const pedido = typeof p.informe === 'string' ? p.informe.slice(0, 60) : null;
                const detalle = pedido ? await informes.detalleInforme(pool, almacen, pedido) : null;
                if (detalle) detalle.revision = await aprobacion.revisionTurno(pool, detalle.id, detalle.lotes);
                vista.informes = { lista: await informes.listaInformes(pool), detalle, llegada: recolector.estado() };
            }
            // el PDF solo viaja cuando alguien lo pide
            if (p.accion === 'pdf' && typeof p.informe === 'string') {
                vista.pdf = await informes.pdfDe(pool, p.informe.slice(0, 60));
                if (!vista.pdf) avisar('El MES todavía no tiene el PDF de ese turno');
            }
            if (p.accion === 'peso') {
                if (!vePeso) avisar('Tu rol no ve el análisis de peso y costos');
                else {
                    try { vista.peso = await calidad.panelPeso(pool, almacen, p.entrada || {}); }
                    catch (e) { if (!(e instanceof calidad.Rechazo)) throw e; avisar(e.message); }
                }
            }
            if (['tiempos', 'clasificar', 'explicar'].includes(p.accion) || p.vista === 'tiempos') {
                try {
                    if (p.accion === 'clasificar') { await servicioTiempos.clasificarParo(pool, almacen, sesion, p); avisar('Causa anotada', true); }
                    if (p.accion === 'explicar') { await servicioTiempos.explicarLote(pool, sesion, p); avisar('Explicación anotada', true); }
                } catch (e) {
                    if (!(e instanceof calidad.Rechazo)) throw e;
                    avisar(e.message);
                }
                const texto = (x) => (typeof x === 'string' ? x.slice(0, 60) : null);
                vista.tiempos = await servicioTiempos.panelTiempos(pool, almacen, { lote: texto(p.lote), referencia: texto(p.referencia) });
            }
            if (p.accion === 'verificar' || p.accion === 'verificaciones' || p.vista === 'pruebas') {
                vista.verificaciones = await calidad.listarVerificaciones(pool);
            }
            vista.metal_separado = await calidad.metalSaleSeparado(pool);
            vista.lotes = await calidad.listarLotes(pool, almacen);
            const elegido = typeof p.unidad === 'string' ? p.unidad.slice(0, 60) : null;
            if (elegido) {
                vista.detalle = await calidad.detalle(pool, almacen, elegido, { vePlata: vePeso });
                if (vista.detalle) {
                    vista.acciones = calidad.accionesPara(sesion, vista.detalle.estado);
                    vista.detalle.papel = await papel.marcasDeLote(pool, elegido);
                }
            }
            if (sesion.roles.includes('CA')) {
                vista.destinos = await calidad.destinosPermitidos(pool, !!vista.detalle && vista.detalle.solo_descarte, vista.metal_separado);
            }
            return vista;
        } catch (e) {
            registrar('[MES] ' + e.message);                     // el detalle queda en la ventana del MES, no en la pantalla
            vista.lotes = []; vista.detalle = null; vista.acciones = []; vista.peso = null; vista.verificaciones = null; vista.tiempos = null; vista.produccion = null; vista.rastreo = null; vista.depositos = null; vista.informes = null; vista.pdf = null; vista.pdf_mes = null; vista.pdf_cierre = null; vista.programa = null; vista.indicadores = null; vista.hoy = null; vista.avisos = null; vista.enlace = null; vista.conexion = null; vista.mensual = null; vista.archivo = null; vista.pedidos = null; vista.previa = null; vista.hoja = null; vista.papel = null; vista.costos = null;
            avisar('No se pudo consultar la base de datos. Nada se guardó. Inténtalo de nuevo.');
            return vista;
        }
    }

    return {
        atender,
        recolector,
        vigia,
        escucha,
        pedidos,
        async cerrar() { await pedidos.detener(); await escucha.detener(); await recolector.detener(); await vigia.detener(); if (conexion) { const p = await conexion.catch(() => null); conexion = null; if (p) await p.end(); } }
    };
}

module.exports = { crearPantalla };
