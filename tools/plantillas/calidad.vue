<template>
  <div :class="['mes', { 'con-franja-papel': v.sesion && hojaPapel }]">
    <header class="mes-barra">
      <div class="mes-marca">
        <svg width="30" height="30" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#00BCD4" stroke-width="2.4"/><path d="M20 7.5 C20 7.5 11.5 17.5 11.5 24 a8.5 8.5 0 0 0 17 0 C28.5 17.5 20 7.5 20 7.5 Z" fill="#fff"/><path d="M16 25 a4.2 4.2 0 0 0 3.6 4.1" fill="none" stroke="#00BCD4" stroke-width="2" stroke-linecap="round"/></svg>
        <div><b>Lácteos Fúquene</b><span>Quesería · Gestión de la operación</span></div>
      </div>
      <nav v-if="v.sesion" class="mes-secciones" aria-label="Secciones">
        <button v-for="x in secciones" :key="x.id" type="button" :class="{ activo: seccion.id === x.id }" :aria-current="seccion.id === x.id ? 'page' : undefined" @click="ir(x.paginas[0].id)">{{ x.nombre }}</button>
      </nav>
      <div v-if="v.sesion" class="mes-quien">
        <button type="button" class="mes-por-decidir" title="Ver los lotes que esperan una decisión" @click="ir('lotes')"><span>Lotes por decidir</span><b>{{ porDecidir }}</b></button>
        <div class="mes-persona"><span>{{ textoRoles }}</span><b>{{ v.sesion.nombre }}</b></div>
        <button type="button" class="mes-salir" @click="salir">Salir</button>
      </div>
    </header>
    <div class="mes-sub">
      <nav v-if="v.sesion && seccion.paginas.length > 1" class="mes-paginas" :aria-label="'Páginas de ' + seccion.nombre">
        <button v-for="x in seccion.paginas" :key="x.id" type="button" :class="{ activo: pestana === x.id }" @click="ir(x.id)">{{ x.nombre }}</button>
      </nav>
      <span v-else-if="v.sesion" class="mes-lema">{{ seccion.lema }}</span>
      <button v-if="v.sesion && v.enlace && v.enlace.activa" type="button" :class="['mes-enlace-scada', { ojo: chipScada.ojo }]" title="Ver la conexión con el SCADA" @click="ir('conexion')"><i aria-hidden="true">{{ chipScada.signo }}</i>{{ chipScada.texto }}</button>
      <span v-if="v.entorno === 'pruebas'" class="mes-entorno">BASE DE PRUEBAS · DATOS SIMULADOS</span>
    </div>

    <!-- mientras se pasa una hoja de papel se dice en todas las páginas, fijo abajo en la ventana. Con el panel,
         «sticky» no sirve: la caja de la pantalla mide pocos píxeles. El hueco evita que tape lo último -->
    <div v-if="v.sesion && hojaPapel" class="mes-franja-papel" role="status">
      <span><strong>Pasando la hoja {{ hojaPapel.numero }}.</strong> Escribe en cada dato <strong>la hora que dice la hoja</strong>.</span>
      <button type="button" class="mes-boton" @click="terminarHoja">Terminé la hoja</button>
    </div>

    <!-- fijo en la ventana: quien está abajo en la página debe ver si se guardó o no -->
    <div v-if="aviso" :class="['mes-aviso', aviso.bien ? 'bien' : 'mal']" :role="aviso.bien ? 'status' : 'alert'">
      <span>{{ aviso.texto }}</span>
      <button type="button" class="mes-filtro" @click="aviso = null">Cerrar</button>
    </div>

    <section v-if="!v.sesion" class="mes-ingreso">
      <h2>Entrar</h2>
      <label>Usuario<input v-model="usuario" type="text" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" @keydown.enter="entrar" /></label>
      <label>Contraseña<input v-model="clave" type="password" maxlength="128" autocomplete="off" @keydown.enter="entrar" /></label>
      <button type="button" class="mes-boton principal" :disabled="!usuario.trim() || !clave || esperando" @click="entrar">Entrar</button>
    </section>

    <div v-else-if="pestana === 'hoy'" class="mes-peso">
      <p v-if="!rd" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <div class="mes-encabezado">
          <div>
            <h1>Resumen del día</h1>
            <p>{{ rd.dia ? diaLargo(rd.dia) : 'El MES todavía no tiene informes de turno' }}<template v-if="rd.dia && !rd.es_hoy"> · no es el día de hoy</template><template v-if="rd.simulado"> · cifras simuladas</template></p>
          </div>
          <label v-if="rd.dias.length > 1" class="mes-campo">Ver otro día<select :value="rd.dia" @change="verDia($event.target.value)"><option v-for="x in rd.dias" :key="x" :value="x">{{ diaLargo(x) }}</option></select></label>
        </div>

        <section class="mes-panel mes-indicadores">
          <h2>Indicadores del día</h2>
          <!-- como el OEE del SCADA: la cifra grande a la izquierda y sus tres factores al lado -->
          <div class="mes-ind-oee">
            <div class="mes-ind-ppal"><b>{{ fraccion(rd.indicadores.oee) }}</b><span>OEE del día</span></div>
            <div class="mes-ind-factores">
              <div v-for="f in factoresDia" :key="f.nombre" class="mes-ind-barra">
                <span>{{ f.nombre }}</span>
                <span class="mes-ind-pista" aria-hidden="true"><span :style="{ width: f.ancho }"></span></span>
                <b>{{ fraccion(f.valor) }}</b>
              </div>
            </div>
          </div>
          <p class="mes-ind-linea">{{ textoCambioOee }}<template v-if="rd.ultimo_turno"> · último turno ({{ horaDe(rd.ultimo_turno.inicio) }}): {{ fraccion(rd.ultimo_turno.oee) }}</template></p>
          <!-- solo cambia de color lo que pide atención, y siempre con ícono y palabras -->
          <div class="mes-ind-fila">
            <div><b>{{ numero(rd.indicadores.buenas) }}</b><span>piezas buenas</span><small>{{ rd.indicadores.plan === null ? 'el plan no está completo' : 'de ' + numero(rd.indicadores.plan) + ' posibles al ritmo ideal' }}</small></div>
            <div><b>{{ rd.indicadores.rechazo_pct === null ? 'sin dato' : uno(rd.indicadores.rechazo_pct) + ' %' }}</b><span>rechazo</span><small>{{ numero(rd.indicadores.rechazadas) }} piezas</small></div>
            <div :class="{ alerta: rd.retenidos }"><b><i v-if="rd.retenidos" aria-hidden="true">⚠</i>{{ rd.retenidos }}</b><span>retenidos ahora</span><small>{{ rd.retenidos ? 'esperan a Calidad' : 'ninguno' }}</small></div>
            <div :class="{ ojo: rd.causas.sin_causa }"><b><i v-if="rd.causas.sin_causa" aria-hidden="true">⚠</i>{{ rd.causas.sin_causa }}</b><span>paros sin causa</span><small>de más de {{ coma(rd.causas.minimo_min) }} min</small></div>
          </div>
          <p v-if="rd.indicadores.turnos_sin_base" class="mes-nota mes-aire-poco">En {{ rd.indicadores.turnos_sin_base }} turno(s) faltan tiempos: sus piezas cuentan, pero no entran en el OEE.</p>
        </section>

        <div class="mes-dos">
          <section class="mes-panel">
            <h2>Pendientes, con responsable</h2>
            <p v-if="!rd.pendientes.length" class="mes-nota">No hay nada pendiente de lo que el MES vigila.</p>
            <ul class="mes-lista-pendientes">
              <li v-for="(x, i) in rd.pendientes" :key="i" :class="{ grave: x.grave }">
                <div><button type="button" class="mes-enlace" @click="irPendiente(x)">{{ x.que }}</button><small v-if="x.detalle">{{ x.detalle }}</small></div>
                <span class="mes-estado">{{ x.quien }}</span>
              </li>
            </ul>
          </section>
          <section class="mes-panel">
            <h2>Tres primeras causas de paro</h2>
            <p v-if="!rd.causas.primeras.length" class="mes-nota">Nadie ha anotado causas en los turnos de este día.</p>
            <div v-for="x in rd.causas.primeras" :key="x.causa" class="mes-causa">
              <div><span>{{ x.causa }}</span><b>{{ tiempoDe(x.segundos) }}</b></div>
              <span class="mes-largo-causa" :style="{ width: (100 * x.segundos / rd.causas.primeras[0].segundos) + '%' }" aria-hidden="true"></span>
            </div>
            <p v-if="rd.causas.sin_anotar_s" class="mes-nota mes-aire-poco">Sin causa anotada: {{ tiempoDe(rd.causas.sin_anotar_s) }} de paro. <button type="button" class="mes-enlace" @click="ir('tiempos')">Anotar causas</button></p>
            <p class="mes-nota">Un paro de la banda y del robot a la misma hora se cuenta una sola vez.</p>
            <h3>Lotes fuera de banda</h3>
            <p v-if="!rd.fuera_de_banda.length" class="mes-nota">Ningún lote de tina de este día quedó fuera de la banda de rendimiento (de prueba).</p>
            <p v-for="x in rd.fuera_de_banda" :key="x.id" class="mes-nota"><button type="button" class="mes-enlace" @click="irARastreo(x.id)">{{ x.id }}</button> rindió {{ x.alerta === 'bajo' ? 'por debajo' : 'por encima' }}: {{ uno(x.eficiencia_pct) }} % de lo teórico.</p>
          </section>
        </div>

        <div class="mes-dos">
          <section class="mes-panel">
            <h2>Turnos del día</h2>
            <table v-if="rd.turnos.length" class="mes-tabla">
              <thead><tr><th>Turno</th><th>Responsable</th><th class="n">Buenas</th><th class="n">Rechaz.</th><th class="n">OEE</th><th>Informe</th></tr></thead>
              <tbody><tr v-for="x in rd.turnos" :key="x.id">
                <td>{{ horaDe(x.inicio) }} a {{ horaDe(x.fin) }}</td><td>{{ x.responsable || 'sin anotar' }}</td><td class="n">{{ numero(x.buenas) }}</td><td class="n">{{ numero(x.rechazadas) }}</td><td class="n">{{ fraccion(x.oee) }}</td>
                <td><button type="button" class="mes-enlace" @click="abrirInforme(x.id)">Ver</button>
                  <span :class="['mes-estado', claseAprobacion(x.aprobacion)]">{{ textoAprobacion(x.aprobacion) }}</span></td>
              </tr></tbody>
            </table>
            <p v-else class="mes-nota">Sin turnos.</p>
          </section>
          <section class="mes-panel">
            <h2>OEE de los últimos días con informes</h2>
            <p v-if="!rd.tendencia.length" class="mes-nota">Sin datos.</p>
            <div v-for="x in rd.tendencia" :key="x.dia" :class="['mes-dia', { elegido: x.dia === rd.dia }]">
              <button type="button" class="mes-enlace" @click="verDia(x.dia)">{{ diaBreve(x.dia) }}</button>
              <span class="mes-pista-dia"><span :style="{ width: (x.oee === null ? 0 : 100 * x.oee) + '%' }" aria-hidden="true"></span></span>
              <b>{{ fraccion(x.oee) }}</b>
            </div>
          </section>
        </div>

        <section class="mes-panel">
          <h2>Acciones de la reunión</h2>
          <p class="mes-nota">De cada causa que se repite debe salir una acción con una persona responsable y una fecha. Las abiertas siguen aquí hasta que se cierren.</p>
          <table v-if="rd.acciones.length" class="mes-tabla">
            <thead><tr><th>Qué hay que hacer</th><th>Responde</th><th>Para cuándo</th><th>Estado</th></tr></thead>
            <tbody><template v-for="x in rd.acciones" :key="x.num">
              <tr>
                <td>{{ x.texto }}<small class="mes-dato mes-nota">La anotó {{ x.creada_por }} al revisar el {{ diaBreve(x.dia) }}</small></td><td>{{ x.responsable_nombre }}</td>
                <td>{{ diaBreve(x.para) }} <span v-if="x.vencida" class="mes-estado RETENIDO">Vencida</span></td>
                <td>
                  <template v-if="x.resultado"><span :class="['mes-estado', x.resultado === 'HECHA' ? 'LIBERADO' : '']">{{ x.resultado === 'HECHA' ? 'Hecha' : 'Descartada' }}</span><small class="mes-dato mes-nota">{{ x.cerrada_por }}{{ x.nota ? ': ' + x.nota : '' }}</small></template>
                  <template v-else-if="x.puedo_cerrar">
                    <button type="button" class="mes-filtro" :disabled="esperando" @click="hacer('cerrar_accion', { num: x.num, resultado: 'HECHA' })">Marcar hecha</button>
                    <button type="button" class="mes-filtro" @click="descartando = x.num; notaAccion = ''">Descartar…</button>
                  </template>
                  <span v-else class="mes-estado PENDIENTE">Abierta</span>
                </td>
              </tr>
              <tr v-if="descartando === x.num && !x.resultado"><td colspan="4"><div class="mes-formulario">
                <label class="mes-campo ancho">Por qué se descarta<input v-model="notaAccion" type="text" maxlength="300" /></label>
                <button type="button" class="mes-boton" :disabled="notaAccion.trim().length < 5 || esperando" @click="hacer('cerrar_accion', { num: x.num, resultado: 'DESCARTADA', nota: notaAccion })">Descartar la acción</button>
                <button type="button" class="mes-boton" @click="descartando = null">Cancelar</button>
              </div></td></tr>
            </template></tbody>
          </table>
          <p v-else class="mes-nota">No hay acciones abiertas.</p>
          <div v-if="rd.puede_anotar" class="mes-formulario mes-aire">
            <label class="mes-campo ancho-medio">Qué hay que hacer<input v-model="fAccion.texto" type="text" maxlength="300" /></label>
            <label class="mes-campo corto">Quién responde<select v-model="fAccion.responsable"><option :value="undefined">Escoge…</option><option v-for="x in rd.personas" :key="x.id" :value="x.id">{{ x.nombre }}</option></select></label>
            <label class="mes-campo corto">Para cuándo<input v-model="fAccion.para" type="date" :min="rd.hoy" /></label>
            <button type="button" class="mes-boton principal" :disabled="!accionLista" @click="hacer('accion', { ...fAccion, dia: rd.dia })">Anotar acción</button>
          </div>
        </section>
        <p class="mes-nota">Cómo se calcula el día: se suman las piezas y los tiempos de sus turnos; no se promedian porcentajes. Un turno cuenta en el día en que empezó. Lo retenido y lo pendiente es lo de ahora.</p>
      </template>
    </div>

    <div v-else-if="pestana === 'produccion'" class="mes-peso">
      <p v-if="!produccion" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <p v-if="corrige" class="mes-panel mes-nota">¿Algo quedó mal escrito? Toca la identificación de la partida o del lote: en «Rastreo y despacho» se corrige.</p>
        <section class="mes-panel">
          <h2>Recetas</h2>
          <p class="mes-nota">Calidad debe aprobar cada receta antes de abrir un lote de ese queso. Los pasos salen de los documentos del equipo y son una propuesta: revísenlos antes.</p>
          <article v-for="r in produccion.recetas" :key="r.id" class="mes-tina">
            <div class="mes-titulo">
              <h3>{{ r.nombre }}</h3>
              <span class="mes-nota">{{ r.id }} v{{ r.version }} · {{ r.tina }}</span>
              <span :class="['mes-estado', r.estado === 'aprobada' ? 'LIBERADO' : 'PENDIENTE']">{{ r.estado === 'aprobada' ? 'Aprobada' : 'En borrador' }}</span>
            </div>
            <ol class="mes-pasos">
              <li v-for="p in r.pasos" :key="p.orden">{{ p.nombre }}<small v-if="p.estandar_min"> · {{ numero(p.estandar_min) }} min de referencia</small><small v-if="p.exige"> · pide {{ p.exige === 'CREMA' ? 'la crema' : 'pH y elasticidad' }}</small><small v-for="k in condicionesDe(r, p.nombre)" :key="k.codigo"> · {{ textoCondicion(k) }}</small></li>
            </ol>
            <p class="mes-nota">Por cada 100 L de leche: {{ textoIngredientes(r.ingredientes) }}.</p>
            <p v-if="r.en_uso && r.en_uso !== r.version" class="mes-duda ancha">Hoy los lotes nuevos salen con la versión {{ r.en_uso }}, que está aprobada y no pide las condiciones de cada paso. Con la {{ r.version }} aprobada, las pedirán.</p>
            <p v-if="r.estado === 'aprobada'" class="mes-nota">La aprobó {{ r.aprobada_por }} el {{ fecha(r.aprobada_en) }}. Aprobada ya no se cambia.</p>
            <template v-else-if="puede.aprobar">
              <button v-if="confirmarReceta !== r.id" type="button" class="mes-boton principal" @click="confirmarReceta = r.id">Aprobar receta de {{ r.queso }}…</button>
              <div v-else class="mes-confirmar" role="alert">
                <span>Una receta aprobada ya no se puede cambiar: para cambiarla hay que crear otra versión.</span>
                <button type="button" class="mes-boton principal" :disabled="esperando" @click="hacer('aprobar_receta', { receta: r.id, version: r.version })">Sí, aprobar la de {{ r.queso }}</button>
                <button type="button" class="mes-boton" @click="confirmarReceta = ''">Cancelar</button>
              </div>
            </template>
          </article>
        </section>

        <section class="mes-panel">
          <h2>1 · Leche que llega</h2>
          <p class="mes-nota">Máximo {{ coma(produccion.limites.leche_temperatura_max_c) }} °C · acidez de {{ coma(produccion.limites.leche_acidez_min_pct) }} a {{ coma(produccion.limites.leche_acidez_max_pct) }} % ·
            densidad de {{ coma3(produccion.limites.leche_densidad_min) }} a {{ coma3(produccion.limites.leche_densidad_max) }}. Si algo no cumple, la leche se anota y queda retenida.</p>
          <div v-if="puede.recibir" class="mes-formulario">
            <label class="mes-campo">Ruta o productor<input v-model="fLeche.ruta" type="text" maxlength="80" /></label>
            <label v-for="c in camposLeche" :key="c.id" class="mes-campo corto">{{ c.nombre }}<input v-model="fLeche[c.id]" type="number" :step="c.paso" /></label>
            <label class="mes-campo corto">Prueba de alcohol<select v-model="fLeche.alcohol"><option value="">Escoge…</option><option value="ESTABLE">Estable</option><option value="INESTABLE">Inestable</option></select></label>
            <label class="mes-campo corto">Antibióticos<select v-model="fLeche.antibioticos"><option value="">Escoge…</option><option value="NEGATIVO">Negativo</option><option value="POSITIVO">Positivo</option></select></label>
            <label class="mes-campo corto">Adulteración<select v-model="fLeche.adulteracion"><option value="">Escoge…</option><option value="NEGATIVO">Negativo</option><option value="POSITIVO">Positivo</option></select></label>
            <label class="mes-campo corto">Silo al que entra<select v-model="fLeche.silo"><option :value="undefined">Ninguno todavía</option><option v-for="x in produccion.silos" :key="x.id" :value="x.id">{{ x.id }} (tiene {{ numero(Math.round(x.litros)) }} L)</option></select></label>
            <label class="mes-campo">Cuándo llegó ({{ siVacia }})<input v-model="fLeche.hora" type="datetime-local" /></label>
            <button type="button" class="mes-boton principal" :disabled="!lecheLista" @click="hacer('recibir', fLeche)">Recibir leche</button>
          </div>
          <table class="mes-tabla">
            <thead><tr><th>Partida</th><th>De dónde</th><th>Llegó</th><th>Silo</th><th class="n">Litros</th><th class="n">Quedan</th><th>Estado</th></tr></thead>
            <tbody>
              <tr v-for="x in leches" :key="x.id">
                <td><button type="button" class="mes-enlace" @click="irARastreo(x.id)">{{ x.id }}</button></td><td>{{ x.referencia }}</td><td>{{ fecha(x.creada_en) }}</td><td>{{ x.silo || '—' }}</td>
                <td class="n">{{ numero(x.cantidad) }}</td><td class="n">{{ numero(x.queda) }}</td>
                <td><span :class="['mes-estado', x.impedimento ? 'RETENIDO' : 'LIBERADO']">{{ x.impedimento ? mayuscula(x.impedimento) : 'Sin retención' }}</span></td>
              </tr>
              <tr v-if="!leches.length"><td colspan="7" class="mes-vacio">Todavía no se ha recibido leche.</td></tr>
            </tbody>
          </table>

          <h3>Insumos</h3>
          <div v-if="puede.recibir" class="mes-formulario">
            <label class="mes-campo">Insumo<select v-model="fInsumo.material"><option value="">Escoge…</option><option v-for="m in materiales" :key="m.id" :value="m.id">{{ m.nombre }} ({{ m.medida }})</option></select></label>
            <label class="mes-campo corto">Cantidad<input v-model="fInsumo.cantidad" type="number" step="0.1" /></label>
            <label class="mes-campo corto">Lote del proveedor<input v-model="fInsumo.lote_proveedor" type="text" maxlength="40" /></label>
            <label class="mes-campo corto">Vence<input v-model="fInsumo.vence" type="date" /></label>
            <label v-if="hojaPapel" class="mes-campo">Cuándo llegó ({{ siVacia }})<input v-model="fInsumo.hora" type="datetime-local" /></label>
            <button type="button" class="mes-boton principal" :disabled="!insumoListo" @click="hacer('insumo', fInsumo)">Recibir insumo</button>
          </div>
          <table v-if="insumos.length" class="mes-tabla">
            <thead><tr><th>Partida</th><th>Insumo</th><th>Lote del proveedor</th><th class="n">Recibido</th><th class="n">Queda</th><th>Vence</th></tr></thead>
            <tbody>
              <tr v-for="x in insumos" :key="x.id">
                <td><button type="button" class="mes-enlace" @click="irARastreo(x.id)">{{ x.id }}</button></td><td>{{ x.nombre }}</td><td>{{ x.referencia }}</td>
                <td class="n">{{ numero(x.cantidad) }} {{ x.unidad_medida }}</td><td class="n">{{ numero(x.queda) }} {{ x.unidad_medida }}</td>
                <td>{{ x.vence }} <span v-if="x.vencida" class="mes-estado RETENIDO">Vencido</span><span v-if="x.impedimento" class="mes-estado RETENIDO">{{ mayuscula(x.impedimento) }}</span></td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="mes-panel">
          <h2>Limpieza de equipos (CIP)</h2>
          <p class="mes-nota">Sin una limpieza conforme de la tina posterior al último uso no se puede terminar «Verificar la tina». En los demás equipos solo se muestra: los documentos no dicen cada cuánto lavarlos.</p>
          <table class="mes-tabla">
            <thead><tr><th>Equipo</th><th>Última limpieza</th><th>¿Está limpio?</th></tr></thead>
            <tbody>
              <tr v-for="x in produccion.limpieza" :key="x.equipo">
                <td>{{ x.equipo }}</td>
                <td>{{ x.ultima ? fecha(x.ultima.fin) + (x.ultima.resultado === 'CONFORME' ? ' · conforme' : ' · NO conforme') : 'ninguna anotada' }}</td>
                <td><span :class="['mes-estado', x.lista ? 'LIBERADO' : x.bloquea ? 'PENDIENTE' : '']">{{ x.lista ? 'Limpio' : x.bloquea ? 'Falta limpiar' : 'Sin lavado vigente' }}</span> <small v-if="!x.lista">{{ mayuscula(x.porque) }}</small></td>
              </tr>
            </tbody>
          </table>
          <div v-if="puede.limpiar" class="mes-formulario mes-aire">
            <label class="mes-campo corto">Equipo<select v-model="fLimpieza.equipo"><option value="">Escoge…</option><option v-for="x in produccion.limpieza" :key="x.equipo" :value="x.equipo">{{ x.equipo }}</option></select></label>
            <label class="mes-campo corto">Empezó<input v-model="fLimpieza.inicio" type="datetime-local" /></label>
            <label class="mes-campo corto">Terminó<input v-model="fLimpieza.fin" type="datetime-local" /></label>
            <label class="mes-campo corto">Resultado<select v-model="fLimpieza.resultado"><option value="">Escoge…</option><option value="CONFORME">Conforme</option><option value="NO_CONFORME">No conforme</option></select></label>
            <button type="button" class="mes-boton principal" :disabled="!limpiezaLista" @click="hacer('limpieza', fLimpieza)">Anotar limpieza</button>
          </div>
        </section>

        <section v-if="puede.producir" class="mes-panel">
          <h2>2 · Abrir un lote de tina</h2>
          <div class="mes-formulario">
            <label class="mes-campo ancho-medio">Queso<select :value="fTina.producto" @change="cambiarQuesoTina($event.target.value)"><option v-for="r in produccion.recetas" :key="r.producto" :value="r.producto">{{ r.nombre }}</option></select></label>
          </div>
          <p v-if="!recetaTina || !recetaTina.en_uso" class="mes-nota">Esa receta no está aprobada: Calidad debe aprobarla primero.</p>
          <p v-else-if="!lechesUsables.length && !silosUsables.length" class="mes-nota">No hay leche disponible: la que hay está retenida, en un silo bloqueado o ya se usó.</p>
          <template v-else>
            <p v-for="x in silosBloqueados" :key="x.id" class="mes-nota"><span class="mes-no">{{ x.id }} no se puede usar:</span> su leche está mezclada con {{ x.bloqueo }}.</p>
            <div class="mes-formulario">
              <label v-for="x in silosUsables" :key="x.id" class="mes-campo">Litros de {{ x.id }} (tiene {{ numero(Math.round(x.litros)) }})<input v-model="fTina.silos[x.id]" type="number" min="0" step="10" placeholder="no usar" /></label>
              <label v-for="x in lechesUsables" :key="x.id" class="mes-campo">Litros de {{ x.id }}, sin silo (quedan {{ numero(x.queda) }})<input v-model="fTina.litros[x.id]" type="number" min="0" step="10" placeholder="no usar" /></label>
            </div>
            <p v-if="litrosTina > 0" class="mes-nota">Para {{ numero(litrosTina) }} L en {{ recetaTina.tina }}, según la receta: {{ textoIngredientes(recetaTina.ingredientes, litrosTina) }}.
              Escribe lo que de verdad usaste: se descuenta de cada partida.</p>
            <div class="mes-formulario">
              <template v-for="m in materialesDeTina" :key="m.material">
                <label class="mes-campo">{{ m.nombre }}<select v-model="fTina.insumos[m.material]"><option :value="undefined">Escoge la partida…</option><option v-for="x in usables(m.material)" :key="x.id" :value="x.id">{{ x.id }} · quedan {{ numero(x.queda) }} {{ x.unidad_medida }}</option></select></label>
                <label class="mes-campo corto">Usado ({{ m.medida }})<input v-model="fTina.cantidades[m.material]" type="number" step="0.1" :placeholder="litrosTina > 0 ? 'receta: ' + coma(m.por_100_l * litrosTina / 100) : ''" /></label>
              </template>
              <label class="mes-campo corto">Pasteurización (°C)<input v-model="fTina.pasteurizacion_c" type="number" step="0.1" /></label>
              <label class="mes-campo corto">Segundos sostenidos<input v-model="fTina.pasteurizacion_s" type="number" step="1" /></label>
              <label class="mes-campo">Cuándo se abrió ({{ siVacia }})<input v-model="fTina.hora" type="datetime-local" /></label>
              <label class="mes-campo">La leche salió del silo (opcional)<input v-model="fTina.salida_silo" type="datetime-local" /></label>
              <label class="mes-campo">Terminó de pasteurizar (opcional)<input v-model="fTina.pasteurizacion_fin" type="datetime-local" /></label>
              <label class="mes-campo corto">Grasa en la tina (%, opcional)<input v-model="fTina.grasa_tina" type="number" step="0.01" /></label>
              <label class="mes-campo corto">Proteína en la tina (%, opcional)<input v-model="fTina.proteina_tina" type="number" step="0.01" /></label>
              <button type="button" class="mes-boton principal" :disabled="!tinaLista" @click="abrirTina">Abrir lote</button>
            </div>
            <p class="mes-nota">Menos de {{ coma(produccion.limites.pasteurizacion_min_c) }} °C o de {{ coma(produccion.limites.pasteurizacion_min_s) }} s: el lote se abre y queda retenido.</p>
          </template>
        </section>

        <section class="mes-panel">
          <h2>3 · Lotes de tina</h2>
          <p v-if="!produccion.tinas.length" class="mes-nota">Todavía no hay ninguno.</p>
          <article v-for="t in produccion.tinas" :key="t.id" class="mes-tina">
            <div class="mes-titulo">
              <h3><button type="button" class="mes-enlace" @click="irARastreo(t.id)">{{ t.id }}</button></h3>
              <span class="mes-nota"><strong>{{ nombreQueso(t.producto) }}</strong> · {{ numero(t.litros) }} L · {{ t.equipo }} · receta {{ t.receta }} v{{ t.version }} · {{ fecha(t.en) }}{{ t.origen === 'SIMULADO' ? ' · SIMULADO' : '' }}</span>
              <span v-if="t.impedimento" class="mes-estado RETENIDO">{{ mayuscula(t.impedimento) }}</span>
            </div>
            <p v-if="textoOrigen(t)" class="mes-nota mes-aire-poco">{{ textoOrigen(t) }}</p>
            <ul class="mes-chips" aria-label="Pasos del lote">
              <li v-for="p in t.receta_pasos" :key="p.orden" :class="estadoPaso(t, p.nombre).clase">{{ p.nombre }}<small>{{ estadoPaso(t, p.nombre).texto }}</small></li>
            </ul>
            <div v-if="puede.producir" class="mes-formulario">
              <label v-if="pideHora(t)" class="mes-campo corto">Hora de lo que anotes ({{ siVacia }})<input v-model="horaPaso[t.id]" type="datetime-local" /></label>
              <template v-if="t.en_curso || t.siguiente">
                <template v-if="t.exige === 'PH_ELASTICIDAD'">
                  <label class="mes-campo corto">pH<input :value="(fMuestra[t.id] || {}).ph" type="number" step="0.01" @input="poner('fMuestra', t.id, 'ph', $event.target.value)" /></label>
                  <label class="mes-campo corto">Elasticidad<select :value="(fMuestra[t.id] || {}).elasticidad || ''" @change="poner('fMuestra', t.id, 'elasticidad', $event.target.value)"><option value="">Escoge…</option><option value="SATISFACTORIA">Satisfactoria</option><option value="NO_SATISFACTORIA">No satisfactoria</option></select></label>
                  <button type="button" class="mes-boton" :disabled="!(fMuestra[t.id] || {}).ph || !(fMuestra[t.id] || {}).elasticidad || esperando" @click="hacer('muestra', { lote: t.id, hora: horaPaso[t.id], ...fMuestra[t.id] })">Anotar muestra</button>
                </template>
                <template v-if="t.agrega && t.agrega.length">
                  <label class="mes-campo corto">{{ nombreAgrega(t) }}<select :value="(fCrema[t.id] || {}).partida || ''" @change="poner('fCrema', t.id, 'partida', $event.target.value)"><option value="">Escoge…</option><option v-for="x in paraAgregar(t)" :key="x.id" :value="x.id">{{ x.id }} (quedan {{ numero(x.queda) }} kg)</option></select></label>
                  <label class="mes-campo corto">Kilos usados<input :value="(fCrema[t.id] || {}).cantidad" type="number" step="0.1" @input="poner('fCrema', t.id, 'cantidad', $event.target.value)" /></label>
                  <button type="button" class="mes-boton" :disabled="!(fCrema[t.id] || {}).partida || !(fCrema[t.id] || {}).cantidad || esperando" @click="hacer('ingrediente', { lote: t.id, hora: horaPaso[t.id], ...fCrema[t.id] })">Anotar {{ nombreAgrega(t).toLowerCase() }}</button>
                </template>
                <template v-for="k in medidasPedidas(t)" :key="k.codigo">
                  <label v-if="k.tipo === 'CONFIRMACION'" class="mes-campo corto">{{ k.nombre }}<select :value="(fValores[t.id] || {})[k.codigo] || ''" @change="poner('fValores', t.id, k.codigo, $event.target.value)"><option value="">Escoge…</option><option value="SI">Sí, confirmada</option><option value="NO">Todavía no</option></select></label>
                  <label v-else class="mes-campo corto">{{ k.nombre }} ({{ k.medida }})<input :value="(fValores[t.id] || {})[k.codigo]" type="number" step="0.01" :placeholder="rangoCondicion(k)" @input="poner('fValores', t.id, k.codigo, $event.target.value)" /></label>
                </template>
                <button type="button" class="mes-boton principal" :disabled="esperando" @click="paso(t)">{{ t.en_curso ? 'Terminar «' + t.en_curso + '»' : 'Empezar «' + t.siguiente + '»' }}</button>
              </template>
              <template v-if="t.cortado && t.queso_kg === null">
                <span class="mes-salto"></span>
                <label class="mes-campo corto">Queso que salió (kg)<input :value="(fQueso[t.id] || {}).kg" type="number" step="0.1" @input="ponerQueso(t.id, 'kg', $event.target.value)" /></label>
                <label class="mes-campo corto">Humedad (%)<input :value="(fQueso[t.id] || {}).humedad_pct" type="number" step="0.1" @input="ponerQueso(t.id, 'humedad_pct', $event.target.value)" /></label>
                <template v-if="t.sin_analisis">
                  <label class="mes-campo corto">Grasa en la tina (%)<input :value="(fQueso[t.id] || {}).grasa_tina" type="number" step="0.01" placeholder="opcional" @input="ponerQueso(t.id, 'grasa_tina', $event.target.value)" /></label>
                  <label class="mes-campo corto">Proteína en la tina (%)<input :value="(fQueso[t.id] || {}).proteina_tina" type="number" step="0.01" placeholder="opcional" @input="ponerQueso(t.id, 'proteina_tina', $event.target.value)" /></label>
                </template>
                <button type="button" class="mes-boton" :disabled="!(fQueso[t.id] || {}).kg || !(fQueso[t.id] || {}).humedad_pct || esperando" @click="hacer('queso', { lote: t.id, hora: horaPaso[t.id], ...fQueso[t.id] })">Anotar queso</button>
              </template>
              <template v-if="t.cortado && (!t.suero || t.suero.sin_analisis)">
                <span class="mes-salto"></span>
                <template v-if="!t.suero">
                  <label class="mes-campo corto">Suero que salió (kg)<input :value="(fSuero[t.id] || {}).kg" type="number" step="1" @input="poner('fSuero', t.id, 'kg', $event.target.value)" /></label>
                  <label class="mes-campo corto">A dónde fue el suero<select :value="(fSuero[t.id] || {}).destino || ''" @change="poner('fSuero', t.id, 'destino', $event.target.value)"><option value="">Escoge…</option><option v-for="x in destinosSuero" :key="x.id" :value="x.id">{{ x.nombre }}</option></select></label>
                </template>
                <label class="mes-campo corto">Grasa del suero (%)<input :value="(fSuero[t.id] || {}).grasa_pct" type="number" step="0.01" :placeholder="t.suero ? '' : 'opcional'" @input="poner('fSuero', t.id, 'grasa_pct', $event.target.value)" /></label>
                <label class="mes-campo corto">Proteína del suero (%)<input :value="(fSuero[t.id] || {}).proteina_pct" type="number" step="0.01" :placeholder="t.suero ? '' : 'opcional'" @input="poner('fSuero', t.id, 'proteina_pct', $event.target.value)" /></label>
                <button type="button" class="mes-boton" :disabled="!sueroListo(t)" @click="hacer('suero', { lote: t.id, hora: horaPaso[t.id], ...fSuero[t.id] })">{{ t.suero ? 'Anotar análisis del suero' : 'Anotar suero' }}</button>
              </template>
              <template v-if="t.producto === 'Q3' && t.terminado && !t.empacados.length">
                <span class="mes-salto"></span>
                <label class="mes-campo corto">Piezas empacadas en E17<input :value="(fE17[t.id] || {}).piezas" type="number" step="1" @input="poner('fE17', t.id, 'piezas', $event.target.value)" /></label>
                <label class="mes-campo corto">Empezó el empaque<input :value="(fE17[t.id] || {}).inicio" type="datetime-local" @input="poner('fE17', t.id, 'inicio', $event.target.value)" /></label>
                <label class="mes-campo corto">Terminó el empaque<input :value="(fE17[t.id] || {}).fin" type="datetime-local" @input="poner('fE17', t.id, 'fin', $event.target.value)" /></label>
                <button type="button" class="mes-boton principal" :disabled="!e17Listo(t.id)" @click="hacer('empacar', { lote: t.id, ...fE17[t.id] })">Anotar empaque</button>
              </template>
              <template v-if="paraUnir(t).length">
                <span class="mes-salto"></span>
                <label class="mes-campo corto">{{ t.empacados.length ? 'También se empacó como' : 'Pasó a empaque como' }}<select v-model="enlace[t.id]"><option :value="undefined">Escoge…</option><option v-for="x in paraUnir(t)" :key="x.id" :value="x.id">{{ x.id }}</option></select></label>
                <button type="button" class="mes-boton" :disabled="!enlace[t.id] || esperando" @click="hacer('enlazar', { lote: t.id, empacado: enlace[t.id], hora: horaPaso[t.id] })">Unir</button>
              </template>
            </div>
            <p v-if="t.muestra" class="mes-nota">Última muestra ({{ fecha(t.muestra.en) }}): pH {{ coma(t.muestra.ph) }} · elasticidad {{ t.muestra.elasticidad === 1 ? 'satisfactoria' : 'no satisfactoria' }}.
              Para hilar: pH de {{ coma(produccion.limites.ph_hilado_min) }} a {{ coma(produccion.limites.ph_hilado_max) }} y elasticidad satisfactoria.</p>
            <p v-if="fueraDeReceta(t).length" class="mes-cambio" role="alert">Si terminas el paso así, el lote queda retenido: {{ fueraDeReceta(t).join(' · ') }}. Si todavía no cumple, no lo termines.</p>
            <p v-if="t.consumos.length" class="mes-nota">Insumos usados: <template v-for="(c, i) in t.consumos" :key="c.material">{{ i ? ' · ' : '' }}<span :class="{ 'mes-no': c.fuera }">{{ textoConsumo(c) }}</span></template>.<template v-if="t.consumos.some((c) => c.fuera)"> En rojo, más de {{ coma(produccion.limites.desviacion_dosis_pct) }} % distinto de la receta (no retiene).</template></p>
            <p v-if="t.rendimiento.por_100_l !== null" class="mes-nota"><strong>Rendimiento: {{ uno(t.rendimiento.por_100_l) }} kg por cada 100 L.</strong>
              <template v-if="t.rendimiento.eficiencia_pct !== null"> Es el {{ uno(t.rendimiento.eficiencia_pct) }} % de lo teórico ({{ uno(t.rendimiento.teorico_por_100_l) }} kg, fórmula de Van Slyke, de referencia).
                <span v-if="t.rendimiento.alerta" class="mes-estado PENDIENTE">{{ t.rendimiento.alerta === 'bajo' ? 'Por debajo' : 'Por encima' }} de la banda de prueba ({{ coma(produccion.limites.rendimiento_banda_min_pct) }} a {{ coma(produccion.limites.rendimiento_banda_max_pct) }} %)</span>
              </template>
              <template v-else> Sin comparación con lo teórico: {{ t.rendimiento.porque }}.</template></p>
            <p v-if="t.suero" class="mes-nota">{{ textoSuero(t.suero) }}<span v-if="t.suero.no_cuadra" class="mes-no"> Se habría ido más de lo que traía la leche: revisa los datos.</span></p>
            <p v-for="(texto, i) in textosOrden(t)" :key="'orden' + i" class="mes-nota">{{ texto }}</p>
            <p class="mes-nota">{{ t.queso_kg === null ? 'Sin anotar cuánto queso salió.' : 'Salieron ' + coma(t.queso_kg) + ' kg de queso.' }}
              {{ t.empacados.length ? 'Se empacó como ' + t.empacados.join(' y ') + '.' : 'Todavía no está unido a un lote empacado.' }}</p>
          </article>
        </section>

        <section v-if="v.entorno === 'pruebas' && puede.producir" class="mes-panel">
          <h2>Para probar: inventar la historia de un lote</h2>
          <p class="mes-nota">Crea, marcados como SIMULADOS, la leche, los insumos, el lote de tina y sus pasos. En campesino y doble crema se unen a un lote que ya contó el SCADA simulado;
            la mozzarella no pasa por el SCADA, así que se inventa entera hasta su empaque en E17. Las horas son inventadas.
            <strong>Si la receta de ese queso sigue en borrador, la aprueba</strong> a nombre de la persona de prueba de Calidad.</p>
          <div class="mes-formulario">
            <label class="mes-campo corto">Qué inventar<select v-model="aSimular"><option value="">Escoge…</option><option v-for="x in simulables" :key="x.id" :value="x.id">{{ x.id }} · {{ nombreQueso(x.producto) }}</option><option value="Q3-NUEVO">Una mozzarella completa</option></select></label>
            <button type="button" class="mes-boton" :disabled="!aSimular || esperando" @click="simular">Inventar historia SIMULADA</button>
          </div>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'depositos'" class="mes-peso">
      <p v-if="!depositos" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <section class="mes-panel">
          <h2>Silos de leche</h2>
          <p class="mes-nota">La leche debe estar a {{ coma(depositos.limites.silo_temp_max_c) }} °C o menos. En el silo se <strong>mezcla</strong>: cada lote de tina queda unido a todas las partidas que había, según cuánto quedaba de cada una.
            Si el silo se calienta, quedan retenidos los lotes que saquen esa leche.</p>
          <article v-for="x in depositos.silos" :key="x.id" class="mes-tina">
            <div class="mes-titulo">
              <h3>{{ x.id }}</h3>
              <span class="mes-nota">{{ numero(Math.round(x.litros)) }} de {{ numero(x.capacidad) }} L</span>
              <span v-if="x.bloqueo" class="mes-estado RETENIDO">No se puede usar: {{ x.bloqueo }}</span>
            </div>
            <table v-if="x.partidas.length" class="mes-tabla">
              <thead><tr><th>Partida</th><th>Entró</th><th class="n">Le quedan (L)</th><th>Estado</th></tr></thead>
              <tbody><tr v-for="q in x.partidas" :key="q.id">
                <td><button type="button" class="mes-enlace" @click="irARastreo(q.id)">{{ q.id }}</button></td><td>{{ fecha(q.entro) }}</td><td class="n">{{ numero(Math.round(q.queda)) }}</td>
                <td><span :class="['mes-estado', q.impedimento ? 'RETENIDO' : 'LIBERADO']">{{ q.impedimento ? mayuscula(q.impedimento) : 'Sin retención' }}</span></td>
              </tr></tbody>
            </table>
            <p v-else class="mes-nota">Según lo anotado, está vacío.</p>
            <p class="mes-nota mes-aire-poco">Temperaturas: <template v-if="!x.temperaturas.length">ninguna anotada.</template>
              <span v-for="(l, i) in x.temperaturas" :key="i" :class="{ 'mes-no': fueraDeRango(x.id, l.valor) }">{{ i ? ' · ' : '' }}{{ coma(l.valor) }} °C ({{ fecha(l.en) }}{{ l.origen === 'SIMULADO' ? ', simulada' : '' }})</span></p>
            <div v-if="puede.medir" class="mes-formulario">
              <label class="mes-campo corto">Temperatura (°C)<input :value="(fTemp[x.id] || {}).temperatura_c" type="number" step="0.1" @input="poner('fTemp', x.id, 'temperatura_c', $event.target.value)" /></label>
              <label class="mes-campo corto">Cuándo ({{ siVacia }})<input :value="(fTemp[x.id] || {}).hora" type="datetime-local" @input="poner('fTemp', x.id, 'hora', $event.target.value)" /></label>
              <button type="button" class="mes-boton" :disabled="!hay((fTemp[x.id] || {}).temperatura_c) || esperando" @click="anotarTemperatura(x.id)">Anotar temperatura de {{ x.id }}</button>
            </div>
          </article>

          <template v-if="puede.recibir">
            <h3>Pasar a un silo leche ya recibida</h3>
            <p v-if="!depositos.leche_sin_silo.length" class="mes-nota">Toda la leche con litros disponibles ya está en un silo.</p>
            <div v-else class="mes-formulario">
              <label class="mes-campo">Partida<select v-model="fASilo.partida"><option :value="undefined">Escoge…</option><option v-for="q in depositos.leche_sin_silo" :key="q.id" :value="q.id">{{ q.id }} · {{ numero(Math.round(q.queda)) }} L · {{ q.referencia }}{{ q.impedimento ? ' · ' + q.impedimento.toUpperCase() : '' }}</option></select></label>
              <label class="mes-campo corto">Silo<select v-model="fASilo.silo"><option :value="undefined">Escoge…</option><option v-for="x in depositos.silos" :key="x.id" :value="x.id">{{ x.id }}</option></select></label>
              <label class="mes-campo">Cuándo entró ({{ siVacia }})<input v-model="fASilo.hora" type="datetime-local" /></label>
              <button type="button" class="mes-boton principal" :disabled="!fASilo.partida || !fASilo.silo || esperando" @click="hacer('a_silo', fASilo)">Pasar al silo</button>
            </div>
            <p v-if="lecheRetenidaElegida" class="mes-cambio" role="alert">Esa leche está retenida: al meterla, nada de lo que haya en el silo se podrá usar. Anótalo solo si de verdad entró.</p>
          </template>
        </section>

        <section class="mes-panel">
          <h2>Cámaras de producto terminado</h2>
          <p class="mes-nota">De {{ coma(depositos.limites.camara_temp_min_c) }} a {{ coma(depositos.limites.camara_temp_max_c) }} °C. Una temperatura fuera de rango <strong>retiene los lotes que están dentro</strong>, también los ya liberados. En cada cámara, arriba sale primero lo que vence primero.</p>
          <article v-for="x in depositos.camaras" :key="x.id" class="mes-tina">
            <div class="mes-titulo"><h3>{{ x.id }}</h3><span class="mes-nota">{{ x.lotes.length }} lote(s)</span></div>
            <table v-if="x.lotes.length" class="mes-tabla">
              <thead><tr><th>Lote</th><th>Producto</th><th>Vence</th><th class="n">Piezas</th><th>Estado</th></tr></thead>
              <tbody><tr v-for="q in x.lotes" :key="q.id">
                <td><button type="button" class="mes-enlace" @click="irARastreo(q.id)">{{ q.id }}</button></td><td>{{ q.producto }}</td>
                <td>{{ q.vence ? diaCorto(q.vence) : 'sin fecha' }}<span v-if="q.vencido" class="mes-estado RETENIDO">Vencido</span></td><td class="n">{{ numero(q.quedan) }}</td>
                <td><span :class="['mes-estado', q.estado]">{{ nombreEstado(q.estado || 'SIN_DECISION') }}</span></td>
              </tr></tbody>
            </table>
            <p class="mes-nota mes-aire-poco">Temperaturas: <template v-if="!x.temperaturas.length">ninguna anotada.</template>
              <span v-for="(l, i) in x.temperaturas" :key="i" :class="{ 'mes-no': fueraDeRango(x.id, l.valor) }">{{ i ? ' · ' : '' }}{{ coma(l.valor) }} °C ({{ fecha(l.en) }}{{ l.origen === 'SIMULADO' ? ', simulada' : '' }})</span></p>
            <div v-if="puede.medir" class="mes-formulario">
              <label class="mes-campo corto">Temperatura (°C)<input :value="(fTemp[x.id] || {}).temperatura_c" type="number" step="0.1" @input="poner('fTemp', x.id, 'temperatura_c', $event.target.value)" /></label>
              <label class="mes-campo corto">Cuándo ({{ siVacia }})<input :value="(fTemp[x.id] || {}).hora" type="datetime-local" @input="poner('fTemp', x.id, 'hora', $event.target.value)" /></label>
              <button type="button" class="mes-boton" :disabled="!hay((fTemp[x.id] || {}).temperatura_c) || esperando" @click="anotarTemperatura(x.id)">Anotar temperatura de {{ x.id }}</button>
            </div>
          </article>

          <template v-if="puede.ubicar">
            <h3>Guardar o mover un lote</h3>
            <p v-if="!paraCamara.length" class="mes-nota">No hay lotes empacados con piezas por despachar.</p>
            <div v-else class="mes-formulario">
              <label class="mes-campo">Lote empacado<select v-model="fCamara.lote"><option :value="undefined">Escoge…</option><option v-for="q in paraCamara" :key="q.id" :value="q.id">{{ q.id }} · {{ q.producto }} · {{ q.donde }}</option></select></label>
              <label class="mes-campo corto">Cámara<select v-model="fCamara.camara"><option :value="undefined">Escoge…</option><option v-for="x in depositos.camaras" :key="x.id" :value="x.id">{{ x.id }}</option></select></label>
              <label class="mes-campo">Cuándo entró ({{ siVacia }})<input v-model="fCamara.hora" type="datetime-local" /></label>
              <button type="button" class="mes-boton principal" :disabled="!fCamara.lote || !fCamara.camara || esperando" @click="hacer('a_camara', fCamara)">Guardar en la cámara</button>
            </div>
          </template>
        </section>
        <p class="mes-panel mes-nota">Una temperatura mal escrita no se borra: se anota la correcta y Calidad libera lo que haya quedado retenido, explicando por qué.</p>
      </template>
    </div>

    <div v-else-if="pestana === 'rastreo'" class="mes-peso">
      <p v-if="!rastreo" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <section class="mes-panel">
          <h2>Rastreo: de qué salió y a dónde fue</h2>
          <label class="mes-campo corto ancho-medio">Lote o partida
            <select :value="buscado || ''" @change="buscar($event.target.value)">
              <option value="">Escoge…</option>
              <optgroup v-for="g in grupos" :key="g.tipo" :label="g.nombre">
                <option v-for="u in g.unidades" :key="u.id" :value="u.id">{{ u.id }} · {{ u.nombre }}</option>
              </optgroup>
            </select>
          </label>
          <template v-if="r">
            <div class="mes-titulo mes-aire"><h2>{{ r.unidad.id }}</h2>
              <span v-if="r.unidad.estado" :class="['mes-estado', r.unidad.estado]">{{ nombreEstado(r.unidad.estado) }}</span>
              <span class="mes-nota">Respondió en {{ coma(r.tardo_ms / 1000) }} s</span></div>
            <template v-for="bloque in bloques" :key="bloque.id">
              <h3 v-if="bloque.titulo">{{ bloque.titulo }}</h3>
              <table class="mes-tabla">
                <thead><tr><th>Qué</th><th>Identificación</th><th>Llegó, se abrió o se empacó</th><th>Datos anotados</th><th>Calidad</th></tr></thead>
                <tbody>
                  <tr v-for="x in bloque.filas" :key="x.id">
                    <td>{{ x.tipo_nombre }}<br /><small>{{ x.nombre }}</small></td>
                    <td><button type="button" class="mes-enlace" @click="buscar(x.id)">{{ x.id }}</button><small v-if="x.origen === 'SIMULADO'" class="mes-sim">SIMULADO</small></td>
                    <td>{{ fecha(x.cuando) }}</td>
                    <td>
                      <small v-if="x.referencia" class="mes-dato">De: {{ x.referencia }}</small>
                      <small v-if="x.receta" class="mes-dato">Receta {{ x.receta }} · {{ numero(x.litros) }} L en {{ x.equipo }}</small>
                      <small v-if="x.cantidad !== null" class="mes-dato">{{ numero(x.cantidad) }} {{ x.unidad_medida }}</small>
                      <small v-for="(q, i) in x.cargas" :key="'silo' + i" class="mes-dato">Leche sacada de {{ q.silo }}: {{ numero(q.litros) }} L el {{ fecha(q.en) }}</small>
                      <small v-if="x.sitio" class="mes-dato">{{ x.tipo === 'PARTIDA' ? 'Entró a ' : 'Guardado en ' }}{{ x.sitio.equipo }} el {{ fecha(x.sitio.en) }}</small>
                      <small v-if="x.orden" class="mes-dato">Orden {{ x.orden }} (según el SCADA)</small>
                      <small v-for="(l, i) in x.lecturas" :key="i" class="mes-dato">{{ textoLectura(l) }}</small>
                      <small v-for="(m, i) in papelDe(x.id)" :key="'papel' + i" class="mes-dato mes-de-papel">De la hoja {{ m.numero }}: {{ m.que.toLowerCase() }}{{ m.tarde ? ' (cargado tarde)' : '' }}</small>
                    </td>
                    <td>{{ x.impedimento ? mayuscula(x.impedimento) : x.estado ? nombreEstado(x.estado) : 'Sin retención' }}</td>
                  </tr>
                  <tr v-if="!bloque.filas.length"><td colspan="5" class="mes-vacio">{{ bloque.vacio }}</td></tr>
                </tbody>
              </table>
            </template>

            <h3>A quién se despachó</h3>
            <table class="mes-tabla">
              <thead><tr><th>Cuándo</th><th>Lote</th><th>Cliente</th><th>Remisión</th><th class="n">Piezas</th><th class="n">Devueltas</th><th>Quién</th><th></th></tr></thead>
              <tbody>
                <template v-for="x in r.despachos" :key="x.num">
                  <tr><td>{{ fecha(x.en) }}</td><td>{{ x.unidad }}</td><td>{{ x.cliente }}</td><td>{{ x.remision }}</td><td class="n">{{ numero(x.cantidad) }}</td><td class="n">{{ x.devueltas ? numero(x.devueltas) : '—' }}</td><td>{{ x.persona }}</td>
                    <td><button v-if="puede.devolver && x.devueltas < x.cantidad" type="button" class="mes-filtro" @click="prepararDevolucion(x.num)">Anotar devolución…</button></td></tr>
                  <tr v-for="(y, j) in (x.devoluciones || [])" :key="x.num + '-' + j"><td colspan="8" class="mes-nota">Volvieron {{ numero(y.piezas) }} piezas el {{ fecha(y.en) }} ({{ y.causa === 'VENCIDO' ? 'vencidas' : 'devueltas por el cliente' }}): {{ y.motivo }} · {{ y.persona }}</td></tr>
                  <tr v-if="fDevolucion.despacho === x.num"><td colspan="8">
                    <p class="mes-nota">Lo devuelto <strong>no vuelve a la venta</strong>. Lo que de este lote siga en la planta <strong>queda retenido</strong> hasta que Calidad lo revise. Después de anotarla, ese despacho ya no se puede anular ni corregir, y la devolución no se borra.</p>
                    <div class="mes-formulario">
                      <label class="mes-campo">Por qué volvió<select v-model="fDevolucion.causa"><option value="">Escoge…</option><option value="DEVUELTO">La devolvió el cliente</option><option value="VENCIDO">Volvió vencida</option></select></label>
                      <label class="mes-campo corto">Piezas (máximo {{ numero(x.cantidad - x.devueltas) }})<input v-model="fDevolucion.piezas" type="number" min="1" :max="x.cantidad - x.devueltas" step="1" /></label>
                      <label class="mes-campo ancho">Qué pasó<input v-model="fDevolucion.motivo" type="text" maxlength="300" /></label>
                      <label class="mes-campo corto">Cuándo volvió (vacío = ahora)<input v-model="fDevolucion.hora" type="datetime-local" /></label>
                      <button type="button" class="mes-boton principal" :disabled="!devolucionLista" @click="hacer('devolver', fDevolucion)">Sí, anotar la devolución</button>
                      <button type="button" class="mes-boton" @click="fDevolucion = {}">Cancelar</button>
                    </div>
                  </td></tr>
                </template>
                <tr v-if="!r.despachos.length"><td colspan="8" class="mes-vacio">Nada de esto se ha despachado.</td></tr>
              </tbody>
            </table>

            <div v-if="cambioR" class="mes-cambio" role="alert">
              <span>Esto cambió mientras lo veías. Revisa antes de decidir.</span>
              <button type="button" class="mes-boton" @click="baseR = rastreo.visto">Ya lo revisé</button>
            </div>
            <template v-if="rastreo.acciones.length">
              <h3>Decidir sobre {{ r.unidad.id }}</h3>
              <label class="mes-campo">Motivo<textarea v-model="motivoR" rows="2" maxlength="300" placeholder="Por qué se toma la decisión"></textarea></label>
              <div v-if="!confirmarR" class="mes-botones">
                <button v-for="a in rastreo.acciones" :key="a" type="button" :class="['mes-boton', a]" :disabled="!decisionRLista" @click="a === 'DESTRUIDO' ? confirmarR = true : decidirUnidad(a)">{{ verbo(a) }}</button>
              </div>
              <div v-else class="mes-confirmar" role="alert">
                <span>Destruir {{ r.unidad.id }} no se puede deshacer.</span>
                <button type="button" class="mes-boton DESTRUIDO" :disabled="!decisionRLista" @click="decidirUnidad('DESTRUIDO')">Sí, destruir</button>
                <button type="button" class="mes-boton" @click="confirmarR = false">Cancelar</button>
              </div>
            </template>
          </template>
        </section>

        <section v-if="r && (corrige || rastreo.correcciones.length)" class="mes-panel">
          <h2>Corregir un dato de {{ r.unidad.id }}</h2>
          <template v-if="corrige">
            <p class="mes-nota">Nada se borra: queda lo de antes, quién lo cambió y por qué. Corregir un dato nunca levanta una retención.
              {{ esCalidad ? '' : 'Los controles, la pasteurización, el vencimiento y de qué está hecho un lote solo los corrige Calidad.' }}</p>
            <p v-if="!rastreo.corregibles.length" class="mes-nota">No hay nada de esto que puedas corregir.</p>
            <template v-else>
              <div class="mes-formulario">
                <label class="mes-campo">Qué quedó mal
                  <select :value="fCorr.id || ''" @change="elegirCorreccion($event.target.value)">
                    <option value="">Escoge…</option>
                    <option v-for="x in rastreo.corregibles" :key="x.id" :value="x.id">{{ x.nombre }}</option>
                  </select>
                </label>
              </div>
              <div v-if="fCorr.id && !itemCorr" class="mes-cambio" role="alert">
                <span>Eso cambió mientras lo veías.</span><button type="button" class="mes-boton" @click="elegirCorreccion('')">Escoger de nuevo</button>
              </div>
              <template v-if="itemCorr">
                <p><strong>Hoy dice:</strong> {{ itemCorr.actual }}</p>
                <div v-if="itemCorr.actual !== fCorr.antes" class="mes-cambio" role="alert">
                  <span>Este dato cambió mientras lo veías.</span><button type="button" class="mes-boton" @click="elegirCorreccion(fCorr.id)">Revisar de nuevo</button>
                </div>
                <div class="mes-formulario">
                  <label v-if="itemCorr.entrada === 'texto'" class="mes-campo">Debe decir<input v-model="fCorr.valor" type="text" maxlength="80" /></label>
                  <label v-if="itemCorr.entrada === 'numero'" class="mes-campo corto">Debe ser<input v-model="fCorr.valor" type="number" step="any" /></label>
                  <label v-if="itemCorr.entrada === 'fecha'" class="mes-campo corto">Debe ser<input v-model="fCorr.valor" type="date" /></label>
                  <label v-if="itemCorr.entrada === 'fechahora'" class="mes-campo">Debe ser<input v-model="fCorr.valor" type="datetime-local" /></label>
                  <label v-if="itemCorr.entrada === 'opcion'" class="mes-campo corto">Debe decir<select v-model="fCorr.valor"><option v-for="o in itemCorr.opciones" :key="o.id" :value="o.id">{{ o.nombre }}</option></select></label>
                  <template v-if="itemCorr.entrada === 'despacho'">
                    <label class="mes-campo">Cliente<input v-model="fCorr.valor.cliente" type="text" maxlength="80" /></label>
                    <label class="mes-campo corto">Remisión<input v-model="fCorr.valor.remision" type="text" maxlength="40" /></label>
                    <label class="mes-campo corto">Piezas<input v-model="fCorr.valor.piezas" type="number" min="1" step="1" /></label>
                  </template>
                  <template v-if="itemCorr.entrada === 'partida'">
                    <label class="mes-campo">Partida que faltó<select v-model="fCorr.valor.partida"><option :value="undefined">Escoge…</option><option v-for="o in itemCorr.opciones" :key="o.id" :value="o.id">{{ o.nombre }}</option></select></label>
                    <label v-if="pideCantidad" class="mes-campo corto">{{ pideCantidad }}<input v-model="fCorr.valor.cantidad" type="number" min="0" step="any" /></label>
                  </template>
                  <label class="mes-campo ancho">Por qué se corrige (al menos 10 letras)<input v-model="fCorr.motivo" type="text" maxlength="300" /></label>
                  <button type="button" class="mes-boton principal" :disabled="!correccionLista" @click="guardarCorreccion">{{ itemCorr.entrada === 'ninguna' ? 'Sí, corregir: ' + itemCorr.nombre : 'Guardar corrección' }}</button>
                </div>
                <p v-if="itemCorr.id.startsWith('desunir:')" class="mes-nota">Si ese lote ya estaba liberado, o lo que se quita tenía algo retenido, vuelve a quedar retenido para que Calidad lo revise.</p>
              </template>
            </template>
          </template>
          <template v-if="rastreo.correcciones.length">
            <h3>Lo que se ha corregido en esta cadena</h3>
            <table class="mes-tabla">
              <thead><tr><th>Cuándo</th><th>Quién</th><th>De</th><th>Qué cambió</th><th>Por qué</th></tr></thead>
              <tbody><tr v-for="(x, i) in rastreo.correcciones" :key="i"><td>{{ fecha(x.en) }}</td><td>{{ x.persona }}</td><td>{{ x.unidad }}</td><td>{{ x.que }}</td><td>{{ x.motivo }}</td></tr></tbody>
            </table>
          </template>
        </section>

        <section v-if="r && rastreo.recorrido_de" class="mes-panel">
          <h2>Cuánto tardó {{ rastreo.recorrido_de }}, de la leche {{ rastreo.recorrido && rastreo.recorrido.completo ? 'al despacho' : 'en adelante' }}</h2>
          <p v-if="!rastreo.recorrido" class="mes-nota">No se puede armar su recorrido: falta unirlo a un lote de tina, anotar la leche de esa tina o saber cuándo se empacó.</p>
          <template v-else>
            <p><strong>{{ horas(rastreo.recorrido.total_s) }}</strong> desde que llegó la leche ({{ fecha(rastreo.recorrido.desde) }}) hasta
              {{ rastreo.recorrido.completo ? 'el primer despacho' : 'lo último anotado' }} ({{ fecha(rastreo.recorrido.hasta) }}).
              De eso, {{ horas(sumaTramos(false)) }} fueron pasos y empaque, y {{ horas(sumaTramos(true)) }} fueron esperas.</p>
            <p v-if="!rastreo.recorrido.completo" class="mes-nota">Todavía no se ha despachado: falta lo que pase en la cámara.</p>
            <ul v-if="rastreo.recorrido.avisos.length" class="mes-avisos"><li v-for="(a, i) in rastreo.recorrido.avisos" :key="i" class="grave">{{ a }}</li></ul>
            <table class="mes-tabla">
              <thead><tr><th>Tramo</th><th class="n">Duró</th><th class="mes-col-barra"></th><th class="n">Referencia de la receta</th></tr></thead>
              <tbody>
                <tr v-for="(t, i) in rastreo.recorrido.tramos" :key="i" :class="'mes-tr-' + t.clase">
                  <td>{{ t.nombre }}</td><td class="n">{{ horas(t.s) }}</td>
                  <td class="mes-col-barra"><span :class="['mes-largo', t.clase]" :style="{ width: largo(t) }" aria-hidden="true"></span></td>
                  <td class="n">{{ t.estandar_min ? numero(t.estandar_min) + ' min (' + conSignoMin(t.s - t.estandar_min * 60) + ')' : '' }}</td>
                </tr>
              </tbody>
            </table>
            <p class="mes-nota">Una «espera» es todo el tiempo sin un paso anotado: puede ser espera de verdad o un paso que nadie anotó. Las referencias son de diseño, no medidas en planta.</p>
          </template>
        </section>

        <section class="mes-panel">
          <h2>Despacho</h2>
          <p class="mes-nota">Ordenado por vencimiento: de cada queso, «Sale primero» marca el que se puede despachar y vence antes. La vida útil es el mínimo de los documentos; falta que Calidad la confirme.</p>
          <table class="mes-tabla">
            <thead><tr><th>Lote</th><th>Producto</th><th>Cámara</th><th>Vence</th><th>Estado</th><th class="n">Piezas</th><th class="n">Despachadas</th><th class="n">Quedan</th><th>¿Se puede despachar?</th></tr></thead>
            <tbody>
              <template v-for="x in rastreo.despachables" :key="x.id">
                <tr>
                  <td><button type="button" class="mes-enlace" @click="buscar(x.id)">{{ x.id }}</button></td><td>{{ x.producto }}</td><td>{{ x.camara || 'sin anotar' }}</td>
                  <td>{{ x.vence ? diaCorto(x.vence) : 'sin fecha' }}<span v-if="x.primero" class="mes-primero">Sale primero</span></td>
                  <td><span :class="['mes-estado', x.estado]">{{ nombreEstado(x.estado || 'SIN_DECISION') }}</span></td>
                  <td class="n">{{ numero(x.piezas) }}</td><td class="n">{{ numero(x.despachadas) }}</td><td class="n">{{ numero(x.quedan) }}</td>
                  <td>
                    <span v-if="x.porque" class="mes-no">No: {{ x.porque }}</span>
                    <button v-else-if="puede.despachar" type="button" class="mes-filtro" @click="prepararDespacho(x.id)">Despachar…</button>
                    <span v-else>Sí (tu rol no despacha)</span>
                  </td>
                </tr>
                <tr v-if="fDespacho.lote === x.id && !x.porque"><td colspan="9">
                  <div class="mes-formulario">
                    <label class="mes-campo">Cliente<input v-model="fDespacho.cliente" type="text" maxlength="80" /></label>
                    <label class="mes-campo corto">Remisión<input v-model="fDespacho.remision" type="text" maxlength="40" /></label>
                    <label class="mes-campo corto">Piezas<input v-model="fDespacho.piezas" type="number" min="1" step="1" /></label>
                    <label class="mes-campo corto">Cuándo salió ({{ siVacia }})<input v-model="fDespacho.hora" type="datetime-local" /></label>
                    <button type="button" class="mes-boton principal" :disabled="!despachoListo" @click="hacer('despachar', fDespacho)">Anotar despacho</button>
                    <button type="button" class="mes-boton" @click="sinDespacho">Cancelar</button>
                  </div>
                </td></tr>
              </template>
            </tbody>
          </table>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'pruebas'" class="mes-peso">
      <section class="mes-panel">
        <h2>Pruebas del detector de metales y del expulsor</h2>
        <p class="mes-nota">Si una prueba <strong>no pasa</strong>, el MES retiene lo producido desde la última que pasó (si no hay ninguna, todo lo anterior)
          y lo que siga hasta que otra pase. El expulsor pasa cuando la pieza de prueba <strong>llega al depósito de rechazo</strong>, no solo cuando suena la alarma.</p>
        <p class="mes-nota">Un lote de campesino o doble crema <strong>no se puede liberar</strong> sin una prueba buena del detector y otra del expulsor hechas antes de empezarlo (máximo las horas del turno que fija Calidad). Escribe la <strong>hora real en que se hizo</strong> la prueba, no la de cuando la anotas.</p>
        <div class="mes-formulario">
          <label class="mes-campo">Qué se probó
            <select v-model="prueba.equipo"><option value="">Escoge…</option><option value="DETECTOR">Detector de metales</option><option value="EXPULSOR">Expulsor</option></select>
          </label>
          <label class="mes-campo">Resultado
            <select v-model="prueba.resultado" @change="confirmarFalla = false">
              <option value="">Escoge…</option><option value="NO_CONFORME">No pasó</option><option v-if="esCalidad" value="CONFORME">Pasó</option>
            </select>
          </label>
          <label class="mes-campo">Cuándo se hizo (obligatorio)<input v-model="prueba.hecha_en" type="datetime-local" /></label>
          <label class="mes-campo ancho">Nota{{ prueba.resultado === 'NO_CONFORME' ? ' (qué falló)' : '' }}<input v-model="prueba.nota" type="text" maxlength="300" /></label>
          <button v-if="!confirmarFalla" type="button" class="mes-boton principal" :disabled="!pruebaLista" @click="anotarPrueba">Anotar prueba</button>
        </div>
        <p v-if="!esCalidad" class="mes-nota">Solo Calidad puede anotar que una prueba pasó. Una falla la puede anotar cualquiera.</p>
        <div v-if="confirmarFalla" class="mes-confirmar" role="alert">
          <span>Al anotar la falla, el MES retiene lotes ya. La anotación no se puede borrar.</span>
          <button type="button" class="mes-boton DESTRUIDO" :disabled="!pruebaLista" @click="enviarPrueba">Sí, no pasó</button>
          <button type="button" class="mes-boton" @click="confirmarFalla = false">Cancelar</button>
        </div>
        <h3>Anotadas</h3>
        <table class="mes-tabla">
          <thead><tr><th>Cuándo se hizo</th><th>Qué</th><th>Resultado</th><th>Quién la anotó</th><th>Nota</th></tr></thead>
          <tbody>
            <tr v-for="(x, i) in (verificaciones || [])" :key="i">
              <td>{{ fecha(x.hecha_en) }}</td><td>{{ x.equipo === 'DETECTOR' ? 'Detector' : 'Expulsor' }}</td>
              <td><span :class="['mes-estado', x.resultado === 'CONFORME' ? 'LIBERADO' : 'RETENIDO']">{{ x.resultado === 'CONFORME' ? 'Pasó' : 'No pasó' }}</span></td>
              <td>{{ x.persona }}<small v-if="x.hoja" class="mes-dato mes-de-papel">De la hoja {{ x.hoja }}</small></td><td>{{ x.nota || '—' }}</td>
            </tr>
            <tr v-if="verificaciones && !verificaciones.length"><td colspan="5" class="mes-vacio">Todavía no se ha anotado ninguna.</td></tr>
          </tbody>
        </table>
      </section>
    </div>

    <div v-else-if="pestana === 'tiempos'" class="mes-peso">
      <section class="mes-panel">
        <h2>¿Por qué tardó lo que tardó cada lote en el empaque?</h2>
        <p class="mes-nota">Del inicio al fin del lote en la termoformadora. Dice <strong>cuánto</strong> estuvo parada o lenta la línea, no por qué fue lenta.
          El recorrido desde la leche hasta el despacho está en «Rastreo y despacho».</p>
        <p v-if="!tiempos" class="mes-nota">Cargando…</p>
        <template v-else>
          <ul class="mes-leyenda" aria-label="Partes de la duración">
            <li v-for="p in partes" :key="p.id"><span :class="['mes-muestra', p.id]" aria-hidden="true"></span>{{ p.nombre }}</li>
          </ul>
          <div class="mes-barras">
            <button v-for="l in tiempos.lotes" :key="l.id" type="button" :class="['mes-fila', { elegida: loteT === l.id }]" @click="verTiempo(l.id)">
              <span class="mes-rotulo"><strong>{{ l.id }}</strong><small>{{ l.producto }} · {{ numero(l.piezas) }} piezas</small></span>
              <span class="mes-pista">
                <span class="mes-barra-lote" :style="{ width: ancho(l) }">
                  <span v-for="p in partesDe(l)" :key="p.id" :class="['mes-tramo', p.id]" :style="{ flexGrow: p.s }" :title="p.nombre + ': ' + minutos(p.s)"></span>
                </span>
                <span class="mes-total">{{ horas(l.duracion_s) }}</span>
              </span>
              <span class="mes-marcas">
                <span v-if="l.fuera_de_lo_normal" class="mes-estado PENDIENTE">{{ coma(Math.round(l.sobre_mediana_pct)) }} % sobre lo típico{{ l.explicado ? '' : ' · sin explicar' }}</span>
              </span>
            </button>
          </div>
          <table class="mes-tabla mes-cifras">
            <thead><tr><th>Lote</th><th class="n">Total</th><th v-for="p in partes" :key="p.id" class="n">{{ p.corto }} (min)</th></tr></thead>
            <tbody>
              <tr v-for="l in tiempos.lotes" :key="l.id" :class="{ elegido: loteT === l.id }">
                <td>{{ l.id }}</td><td class="n">{{ horas(l.duracion_s) }}</td>
                <td v-for="p in partes" :key="p.id" class="n">{{ decimal(l.partes[p.id] / 60) }}</td>
              </tr>
            </tbody>
          </table>
          <p class="mes-nota">«Típico» es la mediana de los lotes del mismo producto y tamaño; con menos de tres no se dice qué es típico.
            Se marca el que la supera en más de {{ coma(tiempos.umbral_pct) }} %. Solo aparecen los lotes terminados.</p>
        </template>
      </section>

      <section v-if="dt" class="mes-panel">
        <div class="mes-titulo"><h2>{{ dt.id }}</h2><span class="mes-nota">{{ fecha(dt.inicio) }} a {{ fecha(dt.fin) }} · orden {{ dt.orden }}{{ textoVentana(dt) }}</span></div>
        <p v-if="dt.fuera_de_lo_normal && !dt.explicaciones.length" class="mes-cambio">Este lote tardó más de lo normal: falta explicarlo.</p>
        <ul v-if="dt.avisos.length" class="mes-avisos"><li v-for="(a, i) in dt.avisos" :key="i">{{ a }}</li></ul>

        <h3>Comparado con otro lote igual</h3>
        <label v-if="dt.grupo.length > 1" class="mes-campo corto">Comparar con
          <select :value="dt.comparado_con || ''" @change="comparar($event.target.value)">
            <option v-if="!dt.comparado_con" value="">Escoge…</option>
            <option v-for="g in dt.grupo.filter((x) => x !== dt.id)" :key="g" :value="g">{{ g }}</option>
          </select>
        </label>
        <p v-else class="mes-nota">No hay otro lote del mismo producto y tamaño con qué compararlo.</p>
        <table class="mes-tabla">
          <thead><tr><th>Parte</th><th class="n">Este lote</th><th v-if="dt.diferencia" class="n">Frente a {{ dt.comparado_con }}</th></tr></thead>
          <tbody>
            <tr v-for="p in partes" :key="p.id">
              <td><span :class="['mes-muestra', p.id]" aria-hidden="true"></span>{{ p.nombre }}</td>
              <td class="n">{{ minutos(dt.partes[p.id]) }}</td>
              <td v-if="dt.diferencia" class="n">{{ conSignoMin(dt.diferencia[p.id]) }}</td>
            </tr>
            <tr><td><strong>Total</strong></td><td class="n"><strong>{{ minutos(dt.duracion_s) }}</strong></td>
              <td v-if="dt.diferencia" class="n"><strong>{{ conSignoMin(dt.total_diferencia_s) }}</strong></td></tr>
          </tbody>
        </table>
        <p v-if="textoEstados(dt)" class="mes-nota">De lo que estuvo parada: {{ textoEstados(dt) }}.</p>
        <div v-if="dt.principal" class="mes-resultado">
          <p><strong>Lo que más pesa en la demora:</strong> {{ nombreParte(dt.principal.parte).toLowerCase() }} ({{ conSignoMin(dt.principal.segundos) }}).</p>
          <p>{{ dt.principal.que }} <em>Quién: {{ dt.principal.quien.toLowerCase() }}.</em></p>
        </div>

        <h3>Paros mientras se empacaba</h3>
        <table class="mes-tabla">
          <thead><tr><th>Desde</th><th>Equipo</th><th class="n">Duró en el lote</th><th>Causa</th><th></th></tr></thead>
          <tbody>
            <template v-for="x in dt.paros" :key="x.turno + x.equipo + x.desde">
              <tr>
                <td>{{ fecha(x.desde) }}</td><td>{{ x.equipo }} · {{ estadoEquipo(x.estado) }}</td><td class="n">{{ minutos(x.dentro_s) }}</td>
                <td>{{ textoCausa(x) }}</td>
                <td><button v-if="v.sesion.anota_causa" type="button" class="mes-filtro" @click="editarParo(x)">{{ x.clasificacion ? 'Corregir' : 'Anotar causa' }}</button></td>
              </tr>
              <tr v-if="editando === claveParo(x)"><td colspan="5">
                <div class="mes-formulario">
                  <label class="mes-campo">Causa<select v-model="causaNueva"><option value="">Escoge…</option><option v-for="c in tiempos.causas" :key="c.codigo" :value="c.codigo">{{ c.nombre }}</option></select></label>
                  <label class="mes-campo">Detalle{{ causaNueva === 'OTRA' ? ' (obligatorio)' : '' }}<input v-model="detalleNuevo" type="text" maxlength="300" /></label>
                  <button type="button" class="mes-boton principal" :disabled="!causaLista" @click="anotarCausa(x)">Guardar causa</button>
                  <button type="button" class="mes-boton" @click="editando = null">Cancelar</button>
                </div>
              </td></tr>
            </template>
            <tr v-if="!dt.paros.length"><td colspan="5" class="mes-vacio">El registro no trae paros en este lote.</td></tr>
          </tbody>
        </table>

        <h3>Explicaciones del lote</h3>
        <ul class="mes-avisos">
          <li v-for="(n, i) in dt.explicaciones" :key="i">{{ n.texto }} <small>{{ n.persona }} · {{ fecha(n.en) }}</small></li>
          <li v-if="!dt.explicaciones.length">Todavía no hay ninguna.</li>
        </ul>
        <div v-if="v.sesion.explica" class="mes-formulario">
          <label class="mes-campo ancho">Qué pasó con este lote<input v-model="explicacion" type="text" maxlength="500" /></label>
          <button type="button" class="mes-boton principal" :disabled="explicacion.trim().length < 10 || esperando" @click="explicar">Anotar explicación</button>
        </div>
      </section>

      <section v-if="tiempos" class="mes-panel">
        <h2>Paros que piden causa</h2>
        <p>De {{ tiempos.resumen.largos }} paros de más de {{ coma(tiempos.resumen.umbral_min) }} min, <strong>{{ tiempos.resumen.sin_clasificar }} sin clasificar</strong>.
          <span v-if="tiempos.resumen.otra_pct !== null">«Otra» es el {{ coma(Math.round(tiempos.resumen.otra_pct)) }} % de los clasificados (la meta es no pasar de 5 %).</span></p>
        <table v-if="tiempos.pendientes.length" class="mes-tabla">
          <thead><tr><th>Desde</th><th>Equipo</th><th class="n">Duró</th><th></th></tr></thead>
          <tbody>
            <template v-for="x in tiempos.pendientes" :key="x.turno + x.equipo + x.desde">
              <tr>
                <td>{{ fecha(x.desde) }}</td><td>{{ x.equipo }} · {{ estadoEquipo(x.estado) }}</td><td class="n">{{ minutos(x.duracion_s) }}</td>
                <td><button v-if="v.sesion.anota_causa" type="button" class="mes-filtro" @click="editarParo(x, 'pendiente')">Anotar causa</button></td>
              </tr>
              <tr v-if="editando === 'pendiente|' + claveParo(x)"><td colspan="4">
                <div class="mes-formulario">
                  <label class="mes-campo">Causa<select v-model="causaNueva"><option value="">Escoge…</option><option v-for="c in tiempos.causas" :key="c.codigo" :value="c.codigo">{{ c.nombre }}</option></select></label>
                  <label class="mes-campo">Detalle{{ causaNueva === 'OTRA' ? ' (obligatorio)' : '' }}<input v-model="detalleNuevo" type="text" maxlength="300" /></label>
                  <button type="button" class="mes-boton principal" :disabled="!causaLista" @click="anotarCausa(x)">Guardar causa</button>
                  <button type="button" class="mes-boton" @click="editando = null">Cancelar</button>
                </div>
              </td></tr>
            </template>
          </tbody>
        </table>
      </section>
    </div>

    <div v-else-if="pestana === 'informes'" class="mes-peso">
      <section class="mes-panel">
        <h2>Informes de turno</h2>
        <p class="mes-nota">Cada informe que el MES ha recibido al cerrarse un turno. No se borra ninguno: si un informe llega corregido, quedan las dos versiones. Toca un turno para verlo.</p>
        <p v-if="informes" :class="['mes-nota', { 'mes-no': informes.llegada.problema || informes.llegada.existe === false }]">{{ textoLlegada(informes.llegada) }}</p>
        <p v-if="!informes" class="mes-nota">Cargando…</p>
        <p v-else-if="!informes.lista.length" class="mes-nota">El MES todavía no ha recibido ningún informe de turno.</p>
        <table v-else class="mes-tabla">
          <thead><tr><th>Turno</th><th>Responsable</th><th>Órdenes</th><th class="n">Buenas</th><th class="n">Rechaz.</th><th class="n">OEE</th><th>Estado del informe</th><th>Llegó al MES</th></tr></thead>
          <tbody>
            <tr v-for="x in informes.lista" :key="x.id" :class="{ elegido: informe === x.id }">
              <td><button type="button" class="mes-enlace" @click="verInforme(x.id)">{{ fecha(x.inicio) }}</button><small class="mes-dato">{{ x.id }}</small><small v-if="x.simulado" class="mes-sim">SIMULADO</small></td>
              <td>{{ x.responsable || 'sin anotar' }}</td>
              <td><small v-for="o in x.ordenes" :key="o" class="mes-dato">{{ o }}</small><span v-if="!x.ordenes.length">ninguna</span></td>
              <td class="n">{{ numero(x.buenas) }}</td><td class="n">{{ numero(x.rechazadas) }}</td><td class="n">{{ fraccion(x.oee) }}</td>
              <td>
                <span :class="['mes-estado', claseAprobacion(x.aprobacion)]">{{ textoAprobacion(x.aprobacion) }}</span>
                <span v-if="x.versiones > 1" class="mes-estado">{{ x.versiones }} versiones</span>
                <small v-if="!x.completo && !x.provisional">No dice si está completo</small>
                <small class="mes-dato">{{ x.pdf ? 'Con PDF' : 'Sin PDF' }}</small>
              </td>
              <td>{{ fecha(x.recibido) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section v-if="di" class="mes-panel" ref="informe">
        <div class="mes-titulo"><h2>Informe del turno del {{ fecha(di.inicio) }}</h2><span class="mes-nota">{{ di.id }}{{ di.simulado ? ' · SIMULADO' : '' }}</span></div>
        <p v-if="di.provisional" class="mes-cambio">Informe provisional: al cerrar faltó el responsable o los trabajadores.</p>
        <p v-if="di.ensayo" class="mes-cambio">Parte de estos datos se inventaron en un ensayo: este turno no entra en los indicadores ni en calidad.</p>
        <div class="mes-pdf">
          <template v-if="di.pdf">
            <span>PDF del turno, el mismo que genera el SCADA ({{ numero(Math.round(di.pdf.bytes / 1024)) }} KB).</span>
            <template v-if="pdfListo === di.id">
              <a class="mes-boton principal" :href="pdfUrl" target="_blank" rel="noopener">Abrir el PDF</a>
              <a class="mes-boton" :href="pdfUrl" :download="di.id + '.pdf'">Guardar una copia</a>
            </template>
            <button v-else type="button" class="mes-boton" :disabled="esperando" @click="pedirPdf(di.id)">Preparar el PDF</button>
          </template>
          <span v-else class="mes-nota">El MES todavía no tiene el PDF de este turno.</span>
        </div>
        <dl class="mes-datos anchos">
          <div><dt>Línea</dt><dd>{{ di.linea || 'sin dato' }}</dd></div>
          <div><dt>Horario</dt><dd>{{ fecha(di.inicio) }} a {{ fecha(di.fin) }} ({{ duracion(di.inicio, di.fin) }})</dd></div>
          <div><dt>Responsable</dt><dd>{{ di.responsable || 'sin anotar' }}</dd></div>
          <div><dt>Trabajadores</dt><dd>{{ di.trabajadores.length ? di.trabajadores.join(', ') : 'sin anotar' }}</dd></div>
          <div v-if="di.cerrado_por"><dt>Lo cerró</dt><dd>{{ di.cerrado_por }}</dd></div>
          <div><dt>Observaciones</dt><dd>{{ di.observaciones || 'ninguna escrita' }}</dd></div>
        </dl>

        <div v-if="di.revision" :class="['mes-aprobacion', { firmado: di.revision.aprobada }]">
          <h3>Aprobación del turno</h3>
          <p v-for="a in firmaVigente" :key="a.en"><span class="mes-estado LIBERADO">Aprobado</span> Lo aprobó {{ a.persona }} el {{ fecha(a.en) }}.<template v-if="a.observacion"> Observación: «{{ a.observacion }}».</template></p>
          <template v-if="!di.revision.aprobada">
            <ul class="mes-revision">
              <li v-for="(p, i) in di.revision.puntos" :key="i" :class="p.como"><i aria-hidden="true">{{ signos[p.como][0] }}</i><span><strong>{{ signos[p.como][1] }}</strong> {{ p.texto }}</span></li>
            </ul>
            <p v-if="cambioInforme" class="mes-cambio">Llegó una versión nueva del informe mientras lo veías. Revísala. <button type="button" class="mes-filtro" @click="revisarVersion">Ya la revisé</button></p>
            <template v-if="di.revision.se_puede && apruebaTurnos">
              <div class="mes-formulario">
                <label class="mes-campo ancho">{{ di.revision.observacion_minima ? 'Observación (obligatoria: al menos ' + di.revision.observacion_minima + ' letras)' : 'Observación (si hace falta)' }}<input v-model="obsAprobar" type="text" maxlength="500" /></label>
                <button type="button" class="mes-boton principal" :disabled="!aprobacionLista" @click="aprobarTurno">Aprobar el turno</button>
              </div>
              <p class="mes-nota">Al aprobar firmas esta versión del informe. Queda tu nombre y la hora, y no se puede quitar.</p>
            </template>
            <p v-else-if="di.revision.se_puede" class="mes-nota">Lo aprueba el jefe de quesería.</p>
          </template>
          <p v-for="a in firmasAnteriores" :key="a.en" class="mes-nota">Antes: {{ a.persona }} aprobó la versión {{ a.version }} el {{ fecha(a.en) }}.</p>
        </div>

        <h3>Resultado del turno</h3>
        <p><strong>OEE {{ fraccion(di.indicadores.oee) }}</strong>: disponibilidad {{ fraccion(di.indicadores.disponibilidad) }} · rendimiento {{ fraccion(di.indicadores.rendimiento) }} · calidad {{ fraccion(di.indicadores.calidad) }}.
          <template v-if="di.indicadores.sobre">Se calcula sobre {{ di.indicadores.sobre }}.</template></p>
        <table class="mes-tabla">
          <thead><tr><th class="n">Plan (piezas)</th><th class="n">Buenas</th><th class="n">Rechazadas</th><th class="n">Tiempo programado</th><th class="n">En marcha</th><th class="n">Parada con orden</th></tr></thead>
          <tbody><tr><td class="n">{{ numero(di.produccion.plan) }}</td><td class="n">{{ numero(di.produccion.buenas) }}</td><td class="n">{{ numero(di.produccion.rechazadas) }}</td>
            <td class="n">{{ tiempoDe(di.tiempos.programado) }}</td><td class="n">{{ tiempoDe(di.tiempos.en_marcha) }}</td><td class="n">{{ tiempoDe(di.tiempos.paros) }}</td></tr></tbody>
        </table>
        <p v-if="di.produccion.causas.length" class="mes-nota mes-aire-poco">Rechazos por causa: <template v-for="(c, i) in di.produccion.causas" :key="c.causa">{{ i ? ' · ' : '' }}{{ c.causa }} {{ numero(c.piezas) }}</template>.</p>
        <p v-if="di.produccion.sin_orden && (di.produccion.sin_orden.buenas || di.produccion.sin_orden.rechazadas)" class="mes-nota">Sin orden: {{ numero(di.produccion.sin_orden.buenas) }} buenas y {{ numero(di.produccion.sin_orden.rechazadas) }} rechazadas.</p>

        <h3>Órdenes del turno</h3>
        <p v-if="!di.ordenes.length" class="mes-nota">El turno no trae ninguna orden.</p>
        <table v-else class="mes-tabla">
          <thead><tr><th>Orden</th><th>Producto</th><th>Estado al cerrar</th><th class="n">Buenas en este turno</th><th class="n">Rechaz. en este turno</th><th class="n">Meta de la orden</th><th>Lotes de la orden</th></tr></thead>
          <tbody><tr v-for="o in di.ordenes" :key="o.id"><td>{{ o.id }}</td><td>{{ o.producto || 'sin dato' }}<small class="mes-dato">{{ o.receta }}</small></td><td>{{ nombreEstadoOrden(o.estado) }}</td>
            <td class="n">{{ numero(o.buenas_turno) }}</td><td class="n">{{ numero(o.rechazadas_turno) }}</td><td class="n">{{ numero(o.meta) }}</td><td>{{ o.lotes.join(', ') || 'sin dato' }}</td></tr></tbody>
        </table>

        <h3>Paros</h3>
        <p v-if="di.paros_total !== null && di.paros_total > di.paros.length" class="mes-nota">El informe trae los {{ di.paros.length }} más largos de {{ di.paros_total }}.</p>
        <table v-if="di.paros.length" class="mes-tabla">
          <thead><tr><th>Desde</th><th>Equipo</th><th class="n">Duró</th><th>Causa anotada en el MES</th></tr></thead>
          <tbody><tr v-for="(x, i) in di.paros" :key="i"><td>{{ fecha(x.desde) }}</td><td>{{ x.equipo }} · {{ estadoEquipo(x.estado) }}</td><td class="n">{{ tiempoDe(x.duracion_s) }}</td>
            <td>{{ textoCausaInforme(x) }}</td></tr></tbody>
        </table>
        <p v-else class="mes-nota">El informe no trae paros.</p>
        <p v-if="di.paros_programados.length" class="mes-nota mes-aire-poco">Paros programados: <template v-for="(x, i) in di.paros_programados" :key="i">{{ i ? ' · ' : '' }}{{ x.nombre }} {{ tiempoDe(x.duracion_s) }}{{ x.excedio ? ' (se pasó de lo previsto)' : '' }}</template>.</p>

        <h3>Peso en la inspección</h3>
        <p v-if="!di.peso" class="mes-nota">El informe no trae datos de peso.</p>
        <p v-else>{{ numero(di.peso.n) }} piezas pesadas: promedio {{ coma(di.peso.medio_g) }} g, variación {{ coma(di.peso.desviacion_g) }} g, {{ numero(di.peso.bajo_minimo) }} bajo el mínimo de {{ coma(di.peso.minimo_g) }} g<template v-if="di.peso.cpk !== null">, capacidad (Cpk) {{ coma(di.peso.cpk) }}</template>.</p>

        <h3>Alarmas</h3>
        <template v-if="di.alarmas.hay_gestion">
          <p>Sonaron {{ numero(di.alarmas.anunciadas) }}<template v-if="di.alarmas.reconocidas !== null">; reconocidas {{ numero(di.alarmas.reconocidas) }}</template>.<template v-if="di.alarmas.indicativo"> El turno fue muy corto: las tasas de alarmas solo orientan.</template></p>
          <table v-if="di.alarmas.frecuentes.length" class="mes-tabla">
            <thead><tr><th>Equipo</th><th>Alarma</th><th>Prioridad</th><th class="n">Veces</th></tr></thead>
            <tbody><tr v-for="(x, i) in di.alarmas.frecuentes" :key="i"><td>{{ x.sistema }}</td><td>{{ x.mensaje }}</td><td>{{ x.prioridad }}</td><td class="n">{{ numero(x.veces) }}</td></tr></tbody>
          </table>
        </template>
        <ul v-else-if="di.alarmas.sueltas.length" class="mes-avisos"><li v-for="(x, i) in di.alarmas.sueltas" :key="i">{{ x.hora }} · {{ x.sistema }}: {{ x.mensaje }}</li></ul>
        <p v-else class="mes-nota">El informe no trae alarmas.</p>
        <template v-if="di.alarmas.fichas.length">
          <h3>Qué hacer ante las alarmas que sonaron</h3>
          <article v-for="(x, i) in di.alarmas.fichas" :key="i" class="mes-tina">
            <p><strong>{{ x.sistema }}: {{ x.mensaje }}</strong> <small v-if="x.prioridad">· prioridad {{ x.prioridad }}</small></p>
            <p v-for="parte in partesFicha(x)" :key="parte.nombre" class="mes-nota"><strong>{{ parte.nombre }}:</strong> {{ parte.texto }}</p>
          </article>
        </template>

        <h3>Lo que el MES sabe de este turno</h3>
        <p v-if="!di.lotes.length" class="mes-nota">Ningún lote con queso quedó asociado a este turno.</p>
        <table v-else class="mes-tabla">
          <thead><tr><th>Lote</th><th>Producto</th><th>Calidad hoy</th><th>Retenido por algo de este turno</th></tr></thead>
          <tbody><tr v-for="x in di.lotes" :key="x.id"><td><button v-if="x.en_calidad" type="button" class="mes-enlace" @click="irARastreo(x.id)">{{ x.id }}</button><template v-else>{{ x.id }}</template></td><td>{{ x.producto || '—' }}</td>
            <td><span v-if="x.en_calidad" :class="['mes-estado', x.estado]">{{ nombreEstado(x.estado || 'SIN_DECISION') }}</span><span v-else>Sin terminar de empacar: todavía no entra a calidad</span></td><td><small v-for="(m, i) in x.motivos" :key="i" class="mes-dato">{{ m }}</small><span v-if="!x.motivos.length">No</span></td></tr></tbody>
        </table>

        <h3>Versiones recibidas</h3>
        <table class="mes-tabla">
          <thead><tr><th>Versión</th><th>Llegó al MES</th><th>De dónde</th><th>Qué cambió frente a la anterior</th></tr></thead>
          <tbody><tr v-for="x in di.versiones" :key="x.numero"><td>{{ x.numero }}{{ x.vigente ? ' (la que se muestra)' : '' }}</td><td>{{ fecha(x.recibido) }}</td><td>{{ x.fuente || 'sin dato' }}</td>
            <td>{{ x.numero === 1 ? 'La primera que llegó' : (x.cambios.join(', ') || 'Nada visible') }}</td></tr></tbody>
        </table>
      </section>
    </div>

    <div v-else-if="pestana === 'indicadores'" class="mes-peso">
      <p v-if="!ri" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <section class="mes-panel">
          <h2>Tableros de Power BI</h2>
          <p v-if="!ri.tableros.puede" class="mes-nota">Los tableros llevan cifras en pesos: sus datos los preparan Calidad, Costos, la jefatura o la gerencia.</p>
          <p v-else-if="!ri.tableros.disponible" class="mes-nota">En este modo el MES no tiene una carpeta para los tableros.</p>
          <template v-else>
            <p>Power BI no entra a la base: lee unos archivos que prepara el MES con los mismos cálculos de estas pantallas. Se ven tan al día como la última vez que se prepararon.</p>
            <p><strong>{{ ri.tableros.preparado ? 'Datos preparados el ' + fecha(ri.tableros.preparado) : 'Todavía no se han preparado' }}</strong></p>
            <button type="button" class="mes-boton principal" :disabled="esperando" @click="prepararTableros">{{ preparandoTableros ? 'Preparando…' : 'Preparar los datos para Power BI' }}</button>
            <ol class="mes-pasos">
              <li>Toca «Preparar los datos para Power BI».</li>
              <li>Abre <strong>tableros\Queseria.pbip</strong>, en la carpeta del MES.</li>
              <li>En Power BI toca <strong>Actualizar</strong>.</li>
            </ol>
            <p class="mes-nota">Los archivos quedan en {{ ri.tableros.carpeta }}. Llevan cifras en pesos.</p>
          </template>
        </section>
        <section class="mes-panel">
          <h2>Ficha de cada indicador</h2>
          <p class="mes-nota">Quién responde y contra qué se compara salen del diseño del MES: <strong>falta que cada área los confirme</strong>. Donde no hay una meta acordada, se dice.</p>
          <div v-for="g in gruposDeFichas" :key="g.nombre" class="mes-desliza">
            <h3>{{ g.nombre }}</h3>
            <table class="mes-tabla mes-fichas">
              <thead><tr><th>Indicador y para qué sirve</th><th>Cómo se calcula y de dónde sale</th><th>Responde · cada cuánto</th><th>Se compara con</th></tr></thead>
              <tbody><tr v-for="f in g.lista" :key="f.id">
                <td><strong>{{ f.nombre }}</strong><small class="mes-dato">{{ f.objetivo }}</small></td>
                <td>{{ f.definicion }}<small class="mes-dato">{{ f.recurso }} · se muestra: {{ f.forma.toLowerCase() }}</small></td>
                <td>{{ f.responsable }}<small class="mes-dato">{{ f.frecuencia }}</small></td>
                <td>{{ f.referencia }}</td>
              </tr></tbody>
            </table>
          </div>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'avisos'" class="mes-peso">
      <section class="mes-panel">
        <h2>Avisos y correos</h2>
        <p class="mes-nota">Cada aviso le pide algo a una persona según su cargo. Queda atendido cuando eso de verdad se hace en el MES: no se marca a mano.</p>
        <p v-if="rav" :class="['mes-nota', { 'mes-no': rav.envio.problema || rav.envio.envio === 'mal_escrito' }]">{{ textoEnvio(rav.envio) }}</p>
        <p v-if="!rav" class="mes-nota">Cargando…</p>
        <p v-else-if="!rav.lista.length" class="mes-nota">Todavía no hay avisos. Salen cuando se cierra un turno o se retiene algo.</p>
        <table v-else class="mes-tabla">
          <thead><tr><th>Cuándo</th><th>Para</th><th>Qué se pide</th><th>¿Atendido?</th><th>Correo</th></tr></thead>
          <tbody>
            <template v-for="a in rav.lista" :key="a.num">
              <tr :class="{ elegido: avisoAbierto === a.num }">
                <td>{{ fecha(a.en) }}</td><td>{{ a.para }}</td>
                <td><button type="button" class="mes-enlace" :aria-expanded="avisoAbierto === a.num" @click="avisoAbierto = avisoAbierto === a.num ? null : a.num">{{ a.asunto }}</button><small v-if="a.simulado" class="mes-sim">SIMULADO</small></td>
                <td><template v-if="a.atendido"><span class="mes-estado LIBERADO">Atendido</span><small class="mes-dato">el {{ fecha(a.atendido) }}</small></template>
                  <template v-else><span class="mes-estado PENDIENTE">Esperando</span><small class="mes-dato">hace {{ hace(a.en) }}<template v-if="a.total > 1"> · faltan {{ a.faltan }} de {{ a.total }}</template></small></template></td>
                <td><span v-if="a.correo === 'ENVIADO'">Enviado</span><span v-else-if="a.correo === 'FALLIDO'" class="mes-no">Falló el envío</span><span v-else-if="a.bandeja">En la bandeja</span><span v-else>{{ a.tipo === 'APROBAR_TURNO' ? 'Esperando el PDF' : 'Preparándose' }}</span></td>
              </tr>
              <tr v-if="avisoAbierto === a.num">
                <td colspan="5">
                  <pre class="mes-correo">{{ a.texto }}</pre>
                  <p v-if="a.correo === 'FALLIDO'" class="mes-no">{{ a.correo_detalle }}</p>
                  <p class="mes-nota"><template v-if="a.bandeja">Copia en la bandeja: {{ a.bandeja }}. </template>
                    <button v-if="a.turno" type="button" class="mes-enlace" @click="abrirInforme(a.turno)">Ver el informe del turno</button>
                    <button v-else type="button" class="mes-enlace" @click="ir('lotes')">Ver los lotes</button></p>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </section>
    </div>

    <div v-else-if="pestana === 'mensual'" class="mes-peso mes-mensual">
      <p v-if="!rm" class="mes-panel mes-nota">Calculando el mes…</p>
      <template v-else>
        <div class="mes-encabezado">
          <div>
            <h1>Informe del mes: {{ nombreMes(rm.mes) }}</h1>
            <p>Lo que pasó en la planta, dicho para el negocio<template v-if="rm.en_curso"> · mes en curso, hasta hoy</template><template v-if="rm.simulado"> · cifras SIMULADAS</template> · calculado el {{ fecha(rm.generado) }}</p>
          </div>
          <div class="mes-no-imprimir mes-encabezado-botones">
            <label class="mes-campo">Ver otro mes<select :value="rm.mes" @change="verMes($event.target.value)"><option v-for="x in rm.meses" :key="x" :value="x">{{ nombreMes(x) }}</option></select></label>
            <template v-if="pdfMes && pdfMes.mes === rm.mes">
              <a class="mes-boton principal" :href="pdfMes.url" target="_blank" rel="noopener">Abrir el PDF</a>
              <a class="mes-boton" :href="pdfMes.url" :download="pdfMes.nombre">Guardar una copia</a>
            </template>
            <button v-else type="button" :class="['mes-boton', { principal: !rm.cierre.cierres.length }]" :disabled="esperando" @click="prepararPdfMes">{{ armandoPdf ? 'Armando el PDF…' : rm.cierre.cierres.length ? 'PDF con las cifras de hoy (borrador)' : 'Preparar el informe en PDF' }}</button>
          </div>
        </div>
        <p class="mes-nota mes-no-imprimir">El PDF es el documento con código, secciones numeradas, gráficas y espacio para las firmas. Este sale marcado como <strong>borrador</strong>: el que queda fijo es el del cierre del mes.<template v-if="pdfMes && pdfMes.mes === rm.mes"> Listo: {{ pdfMes.nombre }} ({{ numero(Math.round(pdfMes.bytes / 1024)) }} KB). Para imprimirlo, ábrelo.</template></p>

        <section class="mes-panel mes-no-imprimir">
          <h2>Cierre del mes</h2>
          <template v-if="rm.cierre.cierres.length">
            <p><strong>Mes cerrado: revisión {{ dosCifras(rm.cierre.cierres[0].version) }}</strong> · {{ rm.cierre.cierres[0].persona }} · {{ fecha(rm.cierre.cierres[0].en) }}<template v-if="rm.cierre.cierres[0].ensayo"> · cierre de ensayo</template></p>
            <div class="mes-desliza"><table class="mes-tabla">
              <thead><tr><th>Revisión</th><th>Cuándo y quién</th><th>Observación</th><th>Lo que quedó guardado</th></tr></thead>
              <tbody><tr v-for="c in rm.cierre.cierres" :key="c.version">
                <td>{{ dosCifras(c.version) }}</td>
                <td>{{ fecha(c.en) }}<small class="mes-dato">{{ c.persona }}{{ c.ensayo ? ' · de ensayo' : '' }}</small></td>
                <td>{{ c.observacion || 'sin observación' }}</td>
                <td>
                  <span v-if="!c.descarga" class="mes-dato">Lleva cifras en pesos: tu cargo no lo descarga</span>
                  <template v-else-if="pdfCierre && pdfCierre.mes === rm.mes && pdfCierre.version === c.version">
                    <a class="mes-boton principal" :href="pdfCierre.url" target="_blank" rel="noopener">Abrir el PDF</a>
                    <a class="mes-boton" :href="pdfCierre.url" :download="pdfCierre.nombre">Guardar una copia</a>
                  </template>
                  <button v-else type="button" class="mes-boton" :disabled="esperando" @click="traerPdfCierre(c.version)">Traer el PDF cerrado</button>
                </td>
              </tr></tbody>
            </table></div>
            <details v-if="rm.cierre.cierres[0].descarga" class="mes-aire-poco">
              <summary>Archivos para el ERP que quedaron en la revisión {{ dosCifras(rm.cierre.cierres[0].version) }}</summary>
              <button v-for="a in rm.cierre.cierres[0].archivos" :key="a" type="button" class="mes-filtro" :disabled="esperando" @click="descargarCerrado(a)">{{ a }}</button>
            </details>
            <template v-if="rm.cierre.cambios.length">
              <p class="mes-no">⚠ Desde el cierre cambiaron estas cifras. El PDF cerrado sigue igual.</p>
              <div class="mes-desliza"><table class="mes-tabla mes-angosta">
                <thead><tr><th>Qué</th><th class="n">Al cerrar</th><th class="n">Hoy</th></tr></thead>
                <tbody><tr v-for="x in rm.cierre.cambios" :key="x.que"><td>{{ x.que }}</td><td class="n">{{ x.al_cerrar }}</td><td class="n">{{ x.hoy }}</td></tr></tbody>
              </table></div>
            </template>
            <p v-else class="mes-nota mes-aire-poco">Las cifras que se comparan siguen siendo las del cierre.</p>
          </template>
          <p v-else class="mes-nota">Este mes no se ha cerrado: el informe se calcula cada vez que se pide, y puede cambiar. Al cerrarlo, el MES guarda el PDF y los archivos de ese momento.</p>

          <p v-if="rm.cierre.porque" class="mes-nota">{{ rm.cierre.porque }}</p>
          <template v-if="rm.cierre.puede">
            <button v-if="!abiertoCierre" type="button" :class="['mes-boton', { principal: !rm.cierre.cierres.length }]" :disabled="esperando" @click="abiertoCierre = true">{{ textoBotonCierre }}</button>
            <template v-else>
              <template v-if="rm.cierre.pendientes.length">
                <p><strong>Antes de cerrar, esto está sin resolver:</strong></p>
                <ul class="mes-revision"><li v-for="x in rm.cierre.pendientes" :key="x" class="ojo"><i aria-hidden="true">⚠</i><span>{{ x }}</span></li></ul>
              </template>
              <p v-else class="mes-nota">No queda nada pendiente de este mes.</p>
              <label class="mes-campo mes-motivo">{{ rm.cierre.cierres.length ? 'Por qué se vuelve a cerrar (obligatorio)' : rm.cierre.observacion_minima ? 'Por qué se cierra así (obligatorio)' : 'Observación (opcional)' }}<textarea v-model="fCierre.observacion" rows="2" maxlength="500"></textarea></label>
              <div class="mes-formulario">
                <button type="button" class="mes-boton principal" :disabled="!cierreListo" @click="pedirConfirmacionCierre">Revisar y cerrar el mes…</button>
                <button type="button" class="mes-boton" @click="abiertoCierre = false">Cancelar</button>
              </div>
              <p v-if="!cierreListo && !esperando" class="mes-nota">Para seguir, escribe el motivo (al menos {{ rm.cierre.observacion_minima }} letras).</p>
            </template>
          </template>
        </section>
        <div v-if="confirmarCierre" class="mes-velo">
          <section class="mes-panel mes-previa" role="dialog" aria-modal="true" aria-labelledby="mes-cierre-titulo" @keydown.esc="confirmarCierre = false">
            <h2 id="mes-cierre-titulo">Revisa y confirma</h2>
            <p><strong>Vas a cerrar {{ nombreMes(rm.mes) }}{{ rm.cierre.ensayo ? ' como ensayo' : '' }}.</strong></p>
            <p>Se guardan el PDF y los archivos para el ERP con las cifras de ahora. <strong>No se podrán cambiar ni borrar:</strong> si algo está mal, se cierra otra revisión diciendo por qué. La operación sigue igual.</p>
            <p v-if="rm.cierre.pendientes.length">Quedan {{ rm.cierre.pendientes.length === 1 ? '1 asunto sin resolver' : rm.cierre.pendientes.length + ' asuntos sin resolver' }}, y quedará escrito tu motivo.</p>
            <div class="mes-formulario">
              <button type="button" class="mes-boton principal" :disabled="esperando" @click="cerrarElMes">{{ cerrando ? 'Cerrando…' : 'Sí, cerrar el mes' }}</button>
              <button type="button" ref="cancelarCierre" class="mes-boton" :disabled="cerrando" @click="confirmarCierre = false">No, cancelar</button>
            </div>
          </section>
        </div>

        <section class="mes-panel">
          <h2>El mes en una mirada</h2>
          <div class="mes-ind-fila mes-ind-cinco">
            <div><b>{{ kilos(rm.resumen.disponible.kg) }}</b><span>disponible para vender hoy</span><small>{{ varios(rm.resumen.disponible.piezas, 'pieza', 'piezas') }} en {{ varios(rm.resumen.disponible.lotes, 'lote liberado', 'lotes liberados') }}</small></div>
            <div :class="{ ojo: rm.resumen.bloqueado.lotes }"><b><i v-if="rm.resumen.bloqueado.lotes" aria-hidden="true">⚠</i>{{ kilos(rm.resumen.bloqueado.kg) }}</b><span>sin poder venderse</span><small>{{ varios(rm.resumen.bloqueado.lotes, 'lote espera', 'lotes esperan') }} a Calidad</small></div>
            <div><b>{{ rm.resumen.ordenes_cerradas ? rm.resumen.ordenes_cumplidas + ' de ' + rm.resumen.ordenes_cerradas : 'sin dato' }}</b><span>órdenes completas</span><small>de las cerradas, con todas sus piezas buenas</small></div>
            <div><b>{{ rm.resumen.perdida ? millones(rm.resumen.perdida) : (rm.ve_plata ? 'sin dato' : '—') }}</b><span>pérdida estimada</span><small>{{ !rm.ve_plata ? 'tu cargo no ve la plata' : rm.perdidas ? rm.perdidas.como_precios : '' }}</small></div>
            <div :class="{ alerta: rm.resumen.cobertura_pct !== null && rm.resumen.cobertura_pct < 100 }"><b><i v-if="rm.resumen.cobertura_pct !== null && rm.resumen.cobertura_pct < 100" aria-hidden="true">⚠</i>{{ rm.resumen.cobertura_pct === null ? numero(rm.cobertura.turnos) : Math.floor(rm.resumen.cobertura_pct) + ' %' }}</b><span>del dato completo</span><small>{{ textoCobertura(rm.cobertura) }}</small></div>
          </div>
          <p class="mes-nota mes-aire-poco">{{ textoDetalleCobertura(rm.cobertura) }}</p>
        </section>

        <section class="mes-panel">
          <h2>Lo que el ERP tendría que hacer con este mes</h2>
          <p class="mes-nota">Salen de reglas fijas sobre las cifras. <strong>El MES no ejecuta ninguna:</strong> no compra, no vende ni lleva la contabilidad.</p>
          <p v-if="!rm.tareas.length" class="mes-nota">Con los datos del mes no sale ninguna tarea.</p>
          <table v-else class="mes-tabla">
            <thead><tr><th>Área</th><th>Qué tendría que hacer</th><th>Con qué datos</th></tr></thead>
            <tbody><tr v-for="(x, i) in rm.tareas" :key="i"><td><strong>{{ x.area }}</strong><span v-if="x.prioridad === 'alta'" class="mes-estado PENDIENTE">Primero</span></td><td>{{ x.tarea }}</td><td>{{ x.datos }}</td></tr></tbody>
          </table>
        </section>

        <section class="mes-panel">
          <h2>¿Cumplimos? Órdenes del mes</h2>
          <p v-if="!rm.ordenes.length" class="mes-nota">Los informes del mes no traen órdenes.</p>
          <table v-else class="mes-tabla">
            <thead><tr><th>Orden</th><th>Producto</th><th class="n">Meta</th><th class="n">Buenas</th><th class="n">Le faltaron en buenas</th><th>A tiempo</th><th>Cómo quedó</th></tr></thead>
            <tbody><tr v-for="o in rm.ordenes" :key="o.id"><td>{{ o.id }}</td><td>{{ o.producto || 'sin dato' }}</td><td class="n">{{ numero(o.meta) }}</td><td class="n">{{ numero(o.buenas) }}</td>
              <td class="n">{{ o.cerrada && !o.anulada ? numero(o.faltan) : '—' }}</td><td>{{ o.a_tiempo === true ? 'Sí' : o.a_tiempo === false ? 'No' : 'sin dato' }}</td><td>{{ nombreEstadoOrden(o.estado) }}<small v-if="!o.cerrada" class="mes-dato">Todavía abierta</small><small v-if="o.anulada" class="mes-dato">No cuenta en el cumplimiento</small></td></tr></tbody>
          </table>
          <p class="mes-nota mes-aire-poco">El cumplimiento se mide con las piezas buenas, que son las que sirven al cliente. En los registros del SCADA anteriores al 28 de noviembre de 2026, una orden podía darse por completa contando también las rechazadas.</p>
        </section>

        <div class="mes-dos">
          <section class="mes-panel">
            <h2>¿Qué se puede vender?</h2>
            <table class="mes-tabla">
              <thead><tr><th>Lo empacado en el mes, como está hoy</th><th class="n">Lotes</th><th class="n">Piezas</th><th class="n">Kilos</th></tr></thead>
              <tbody><tr v-for="g in gruposVenta" :key="g.id"><td>{{ g.nombre }}</td><td class="n">{{ numero(rm.producto.del_mes[g.id].lotes) }}</td><td class="n">{{ numero(rm.producto.del_mes[g.id].piezas) }}</td><td class="n">{{ uno(rm.producto.del_mes[g.id].kg) }}</td></tr></tbody>
            </table>
            <p class="mes-nota mes-aire-poco"><template v-if="rm.producto.despachos.n">En el mes salieron {{ varios(rm.producto.despachos.piezas, 'pieza', 'piezas') }} en {{ varios(rm.producto.despachos.n, 'despacho', 'despachos') }} a {{ varios(rm.producto.despachos.clientes, 'cliente', 'clientes') }}</template><template v-else>No hay despachos anotados este mes</template><template v-if="rm.producto.devoluciones"> · {{ varios(rm.producto.devoluciones, 'devolución', 'devoluciones') }}</template>.</p>
          </section>
          <section class="mes-panel">
            <h2>Para despachar primero</h2>
            <p v-if="!rm.producto.vence_pronto.length" class="mes-nota">Nada de lo disponible vence en los próximos {{ rm.producto.vence_pronto_dias }} días.</p>
            <table v-else class="mes-tabla">
              <thead><tr><th>Lote</th><th>Vence</th><th class="n">Quedan</th><th>Cámara</th></tr></thead>
              <tbody><tr v-for="x in rm.producto.vence_pronto" :key="x.id"><td>{{ x.id }}<small class="mes-dato">{{ x.producto }}</small></td><td>{{ diaCorto(x.vence) }}</td><td class="n">{{ numero(x.quedan) }}</td><td>{{ x.camara || 'sin anotar' }}</td></tr></tbody>
            </table>
          </section>
        </div>

        <div class="mes-dos">
          <section class="mes-panel">
            <h2>Plata que se perdió (estimada)</h2>
            <p v-if="!rm.ve_plata" class="mes-nota">Las cifras en pesos las ven Calidad, Costos, la jefatura y la gerencia.</p>
            <template v-else>
              <table class="mes-tabla">
                <thead><tr><th>Dónde</th><th class="n">Cuánto</th></tr></thead>
                <tbody>
                  <tr><td>Piezas rechazadas<small class="mes-dato">{{ varios(rm.perdidas.rechazos.piezas, 'pieza', 'piezas') }}<template v-if="rm.perdidas.rechazos.piezas_sin_precio"> · {{ numero(rm.perdidas.rechazos.piezas_sin_precio) }} sin producto conocido, sin valorar</template></small></td><td class="n">{{ pesos(rm.perdidas.rechazos.valor) }}</td></tr>
                  <tr><td>Queso regalado por sobrepeso<small class="mes-dato">{{ rm.perdidas.sobrepeso ? 'Es un rango: no hay peso pieza por pieza' : 'Sin datos de peso suficientes' }}</small></td><td class="n">{{ rm.perdidas.sobrepeso ? pesos(rm.perdidas.sobrepeso.minimo) + ' a ' + pesos(rm.perdidas.sobrepeso.maximo) : 'sin dato' }}</td></tr>
                  <tr><td>Lotes destruidos o a otro destino<small class="mes-dato">{{ varios(rm.perdidas.desviado.lotes, 'lote', 'lotes') }}</small></td><td class="n">{{ pesos(rm.perdidas.desviado.valor) }}</td></tr>
                  <tr><td>Leche rechazada al recibirla</td><td class="n">{{ pesos(rm.perdidas.leche_rechazada) }}</td></tr>
                  <tr><td>Menos lo recuperado<small v-if="rm.perdidas.recuperado.sin_dato" class="mes-dato">{{ rm.perdidas.recuperado.sin_dato }} destinos no dicen cuánto se recuperó</small></td><td class="n">− {{ pesos(rm.perdidas.recuperado.valor) }}</td></tr>
                  <tr><td><strong>Total estimado</strong></td><td class="n"><strong>{{ pesos(rm.perdidas.total.minimo) }} a {{ pesos(rm.perdidas.total.maximo) }}</strong></td></tr>
                </tbody>
              </table>
              <p class="mes-nota mes-aire-poco">Calculado <strong>{{ rm.perdidas.como_precios }}</strong>, los que regían cuando pasó cada cosa ({{ textoTarifas(rm.perdidas.tarifas) }}). De dónde sale cada uno está en «Costo por lote». El costo contable lo lleva el ERP.</p>
            </template>
            <p v-if="rm.perdidas && rm.perdidas.rechazos.causas.length" class="mes-nota">Rechazos por causa: <template v-for="(c, i) in rm.perdidas.rechazos.causas" :key="c.causa">{{ i ? ' · ' : '' }}{{ c.causa }} {{ numero(c.piezas) }}</template>.</p>
            <p class="mes-nota">Además hubo {{ tiempoDe(rm.produccion.mes.paro_s) }} de paro. No se valoran en pesos: solo cuestan si había quien comprara lo que no se hizo, y eso lo sabe el ERP.</p>
          </section>
          <section class="mes-panel">
            <h2>Decisiones que se tomaron con los datos</h2>
            <h3>Calidad</h3>
            <p>Retenciones automáticas del MES: <strong>{{ numero(rm.decisiones.retenciones_automaticas.decisiones) }}</strong><template v-if="rm.decisiones.retenciones_automaticas.unidades">, en {{ varios(rm.decisiones.retenciones_automaticas.unidades, 'lote o partida', 'lotes o partidas') }}</template>.</p>
            <ul v-if="rm.decisiones.retenciones_automaticas.reglas.length" class="mes-avisos"><li v-for="x in rm.decisiones.retenciones_automaticas.reglas" :key="x.nombre">{{ x.nombre }}: {{ varios(x.lotes, 'lote o partida', 'lotes o partidas') }}</li></ul>
            <p>Calidad decidió: <template v-if="rm.decisiones.calidad.length"><template v-for="(x, i) in rm.decisiones.calidad" :key="x.estado">{{ i ? ' · ' : '' }}{{ x.nombre }} {{ x.n }}</template></template><template v-else>nada este mes</template>.</p>
            <p>Retenidos en el mes: {{ rm.decisiones.espera.retenidos }}. Con decisión de Calidad: {{ rm.decisiones.espera.decididos }}<template v-if="rm.decisiones.espera.horas_mediana !== null">; la mitad esperó {{ duracionHoras(rm.decisiones.espera.horas_mediana) }} o menos (el que más, {{ duracionHoras(rm.decisiones.espera.horas_maxima) }})</template>.</p>
            <h3>Turnos y paros</h3>
            <p>Turnos aprobados: <strong>{{ rm.decisiones.turnos.aprobados }} de {{ rm.decisiones.turnos.total }}</strong><template v-if="rm.decisiones.turnos.horas_mediana !== null"> (la mitad, en {{ duracionHoras(rm.decisiones.turnos.horas_mediana) }} o menos desde el cierre)</template>.</p>
            <p>Paros de más de {{ coma(rm.decisiones.paros.minimo_min) }} min con causa anotada: <strong>{{ rm.decisiones.paros.con_causa }} de {{ rm.decisiones.paros.largos }}</strong>.</p>
            <h3>Seguimiento</h3>
            <p>Acciones de la reunión: {{ rm.decisiones.acciones.creadas }} creadas, {{ rm.decisiones.acciones.hechas }} hechas, {{ rm.decisiones.acciones.vencidas }} vencidas.</p>
            <p>Avisos atendidos: {{ rm.decisiones.avisos.atendidos }} de {{ rm.decisiones.avisos.enviados }}<template v-if="rm.decisiones.avisos.horas_mediana !== null"> (la mitad en {{ duracionHoras(rm.decisiones.avisos.horas_mediana) }} o menos)</template>.</p>
            <p>Datos corregidos: {{ rm.decisiones.correcciones }} · lotes lentos explicados: {{ rm.decisiones.explicaciones }}.</p>
          </section>
        </div>

        <section class="mes-panel">
          <h2>Materia prima</h2>
          <p>Leche recibida: <strong>{{ rm.materiales.leche.litros === null ? 'sin anotar en el MES' : numero(rm.materiales.leche.litros) + ' L en ' + varios(rm.materiales.leche.partidas, 'partida', 'partidas') }}</strong><template v-if="rm.materiales.leche.litros_rechazados"> · {{ numero(rm.materiales.leche.litros_rechazados) }} L rechazados</template><template v-if="rm.perdidas && rm.perdidas.leche_recibida_valor !== null"> · vale unos {{ pesos(rm.perdidas.leche_recibida_valor) }}</template><template v-if="rm.materiales.suero.grasa_kg !== null"> · en el suero se fueron {{ uno(rm.materiales.suero.grasa_kg) }} kg de grasa<template v-if="rm.materiales.suero.proteina_kg !== null"> y {{ uno(rm.materiales.suero.proteina_kg) }} kg de proteína</template></template>.</p>
          <div class="mes-dos">
            <div>
              <h3>Rendimiento por queso</h3>
              <p v-if="!rm.materiales.rendimiento.length" class="mes-nota">No hay lotes de tina anotados este mes.</p>
              <table v-else class="mes-tabla">
                <thead><tr><th>Queso</th><th class="n">Tinas</th><th class="n">Leche (L)</th><th class="n">Queso (kg)</th><th class="n">kg por 100 L</th></tr></thead>
                <tbody><tr v-for="x in rm.materiales.rendimiento" :key="x.producto"><td>{{ x.nombre }}<small v-if="x.sin_dato" class="mes-dato">{{ x.sin_dato }} sin kilos anotados: no entran</small></td><td class="n">{{ x.tinas }}</td><td class="n">{{ numero(x.litros) }}</td><td class="n">{{ x.kg === null ? 'sin dato' : uno(x.kg) }}</td><td class="n">{{ x.por_100_l === null ? 'sin dato' : uno(x.por_100_l) }}</td></tr></tbody>
              </table>
            </div>
            <div>
              <h3>Insumos: ¿para cuántos días alcanzan?</h3>
              <p v-if="!rm.materiales.insumos.length" class="mes-nota">No hay consumos de insumos anotados este mes.</p>
              <table v-else class="mes-tabla">
                <thead><tr><th>Insumo</th><th class="n">Consumido</th><th class="n">Queda hoy</th><th class="n">Alcanza para</th></tr></thead>
                <tbody><tr v-for="x in rm.materiales.insumos" :key="x.material"><td>{{ x.nombre }}</td><td class="n">{{ x.consumido === null ? 'sin dato' : uno(x.consumido) }} {{ x.medida }}</td><td class="n">{{ uno(x.queda) }} {{ x.medida }}</td><td class="n">{{ x.alcanza_dias === null ? 'sin dato' : x.queda > 0 ? uno(x.alcanza_dias) + ' días de producción' : 'no queda anotado' }}</td></tr></tbody>
              </table>
              <p class="mes-nota">Al ritmo de {{ varios(rm.materiales.leche.dias_con_tina, 'día del mes en que se hizo queso', 'días del mes en que se hizo queso') }}.</p>
            </div>
          </div>
        </section>

        <section class="mes-panel">
          <h2>La operación, en corto</h2>
          <p class="mes-nota">No es el informe de cada turno: es el mes sumado. El día suma sus turnos y el mes suma sus días, así que un turno corto no pesa como uno largo.</p>
          <div class="mes-ind-oee">
            <div class="mes-ind-ppal"><b>{{ fraccion(rm.produccion.mes.oee) }}</b><span>OEE del mes</span></div>
            <div class="mes-ind-factores">
              <div v-for="f in factoresMes" :key="f.nombre" class="mes-ind-barra"><span>{{ f.nombre }}</span><span class="mes-ind-pista" aria-hidden="true"><span :style="{ width: f.ancho }"></span></span><b>{{ fraccion(f.valor) }}</b></div>
            </div>
          </div>
          <p v-if="rm.produccion.dia_tipico" class="mes-ind-linea">Un día típico (promedio de {{ rm.produccion.dia_tipico.dias }} días con informes): {{ numero(redondo(rm.produccion.dia_tipico.buenas)) }} piezas buenas, {{ numero(redondo(rm.produccion.dia_tipico.rechazadas)) }} rechazadas y {{ tiempoDe(rm.produccion.dia_tipico.paro_s) }} de paro.<template v-if="rm.produccion.mejor"> Mejor día: {{ diaBreve(rm.produccion.mejor.dia) }} ({{ fraccion(rm.produccion.mejor.oee) }}); el más flojo: {{ diaBreve(rm.produccion.peor.dia) }} ({{ fraccion(rm.produccion.peor.oee) }}).</template></p>
          <div class="mes-dos mes-aire-poco">
            <div>
              <h3>OEE por día</h3>
              <p v-if="!rm.produccion.dias.length" class="mes-nota">Sin informes este mes.</p>
              <div v-for="x in rm.produccion.dias" :key="x.dia" class="mes-dia"><span>{{ diaBreve(x.dia) }}</span><span class="mes-pista-dia"><span :style="{ width: (x.oee === null ? 0 : 100 * x.oee) + '%' }" aria-hidden="true"></span></span><b>{{ fraccion(x.oee) }}</b></div>
            </div>
            <div>
              <h3>Tres primeras causas de paro</h3>
              <p v-if="!rm.causas.primeras.length" class="mes-nota">Nadie ha anotado causas este mes.</p>
              <div v-for="x in rm.causas.primeras" :key="x.causa" class="mes-causa"><div><span>{{ x.causa }}</span><b>{{ tiempoDe(x.segundos) }}</b></div><span class="mes-largo-causa" :style="{ width: (100 * x.segundos / rm.causas.primeras[0].segundos) + '%' }" aria-hidden="true"></span></div>
              <p v-if="rm.causas.sin_anotar_s" class="mes-nota">Sin causa anotada: {{ tiempoDe(rm.causas.sin_anotar_s) }}.</p>
            </div>
          </div>
        </section>

        <section class="mes-panel mes-no-imprimir">
          <h2>Archivo del mes para el ERP</h2>
          <p class="mes-nota">Las tablas (CSV) abren en Excel y Power BI. El archivo JSON trae todo, para que lo lea un programa. Todavía no hay ERP: nada se envía solo.</p>
          <table class="mes-tabla">
            <thead><tr><th>Qué trae</th><th>Archivo</th><th></th></tr></thead>
            <tbody><tr v-for="x in rm.archivos" :key="x.nombre"><td>{{ x.descripcion }}</td><td>{{ x.nombre }}</td><td><button type="button" class="mes-boton" :disabled="esperando" @click="descargar(x.nombre)">Guardar</button></td></tr></tbody>
          </table>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'costos'" class="mes-peso">
      <p v-if="!rc" class="mes-panel mes-nota">{{ v.sesion.ve_peso ? 'Cargando…' : 'Tu rol no ve los costos.' }}</p>
      <template v-else>
        <section class="mes-panel">
          <h2>Costo estimado por lote de tina</h2>
          <p class="mes-nota"><strong>Es una estimación de gestión, no el costo contable</strong> (ese lo lleva el ERP). Cuenta la <strong>leche, los insumos, el empaque y la crema</strong> que entra; no la mano de obra ni la energía. Cada lote usa los precios que regían cuando se abrió. Toca un lote para ver de dónde sale cada cifra.</p>
          <p v-if="rc.sin_tina" class="mes-nota">{{ varios(rc.sin_tina, 'lote empacado no está unido', 'lotes empacados no están unidos') }} a un lote de tina: de {{ rc.sin_tina === 1 ? 'ese' : 'esos' }} no se puede saber el costo. Se unen en «Leche y tina».</p>
          <p v-if="rc.solo_recientes" class="mes-nota">Se muestran los {{ rc.solo_recientes }} lotes de tina más recientes.</p>
          <p v-if="!rc.lotes.length" class="mes-nota">Todavía no hay lotes de tina.</p>
          <div v-else class="mes-desliza"><table class="mes-tabla">
            <thead><tr><th>Lote de tina</th><th>Queso</th><th class="n">Leche (L)</th><th class="n">Queso (kg)</th><th class="n">Leche, insumos y empaque</th><th class="n">Por kg de queso</th><th class="n">Estándar por kg</th><th class="n">Piezas buenas</th></tr></thead>
            <tbody><tr v-for="x in rc.lotes" :key="x.id" :class="{ elegido: loteC === x.id }">
              <td><button type="button" class="mes-enlace" @click="verCosto(x.id)">{{ x.id }}</button><small class="mes-dato">{{ fecha(x.abierta) }}{{ x.origen === 'SIMULADO' ? ' · SIMULADO' : '' }}</small></td>
              <td>{{ nombreQueso(x.producto) }}</td>
              <td class="n">{{ x.litros === null ? 'sin dato' : numero(x.litros) }}</td>
              <td class="n">{{ x.kg === null ? 'sin anotar' : coma(x.kg) }}</td>
              <td class="n">{{ x.costo === null ? 'no disponible' : plata(x.costo) }}</td>
              <td class="n">{{ x.costo_por_kg === null ? '—' : plata(x.costo_por_kg) }}</td>
              <td class="n">{{ x.estandar_por_kg === null ? 'no disponible' : plata(x.estandar_por_kg) }}</td>
              <td class="n">{{ !x.empacado ? 'sin empacar' : x.empacado.buenas === null ? 'sin dato' : numero(x.empacado.buenas) }}<span v-if="x.no_cuadra" class="mes-estado PENDIENTE">⚠ no cuadra</span></td>
            </tr></tbody>
          </table></div>
        </section>

        <section v-if="dc" ref="detalleCosto" class="mes-panel">
          <h2>{{ dc.id }} · {{ dc.nombre }}</h2>
          <p class="mes-nota">Abierto el {{ fecha(dc.abierta) }} · receta {{ dc.receta }}{{ dc.origen === 'SIMULADO' ? ' · SIMULADO' : '' }}</p>

          <h3>Lo que costó</h3>
          <div class="mes-desliza"><table class="mes-tabla">
            <thead><tr><th>Concepto y precio que se usó</th><th class="n">Cantidad</th><th class="n">Valor</th></tr></thead>
            <tbody>
              <tr v-for="l in dc.cuenta.lineas" :key="l.concepto">
                <td>{{ l.concepto }}<small v-if="l.precio" class="mes-dato">{{ textoPrecio(l.precio) }}</small><small class="mes-dato">{{ l.de }}</small></td>
                <td class="n">{{ l.cantidad === null ? 'sin dato' : coma(l.cantidad) + ' ' + l.unidad }}</td>
                <td class="n">{{ l.valor === null ? 'no disponible' : plata(l.valor) }}<small v-if="l.porque" class="mes-dato">{{ l.porque }}</small></td>
              </tr>
              <tr><td colspan="2"><strong>Total de la materia prima y el empaque</strong><small v-if="dc.cuenta.costo_por_kg !== null" class="mes-dato">{{ plata(dc.cuenta.costo_por_kg) }} por kilo de queso</small></td>
                <td class="n"><strong>{{ dc.cuenta.costo === null ? 'no disponible' : plata(dc.cuenta.costo) }}</strong></td></tr>
            </tbody>
          </table></div>

          <h3>Frente al estándar de la receta</h3>
          <p v-if="dc.cuenta.estandar.porque">No disponible: {{ dc.cuenta.estandar.porque }}.</p>
          <p v-else>De {{ numero(dc.litros) }} L se esperaban {{ coma(dc.cuenta.estandar.kg) }} kg y salieron {{ coma(dc.kg) }} kg:
            <template v-if="Math.abs(dc.cuenta.estandar.diferencia_kg) < 0.05"><strong>justo lo esperado</strong>.</template>
            <template v-else><strong>{{ conSignoKg(dc.cuenta.estandar.diferencia_kg) }}</strong>, que a precio de venta son {{ conSigno(dc.cuenta.estandar.diferencia_valor) }}.</template>
            Cada kilo costó {{ dc.cuenta.costo_por_kg === null ? 'no disponible' : plata(dc.cuenta.costo_por_kg) }} y con el estándar habría costado {{ plata(dc.cuenta.estandar.costo_por_kg) }}.</p>
          <p class="mes-nota">El estándar son las piezas que la receta espera de cada tina: es la base de formulación del proyecto, no una línea base medida en planta.</p>

          <h3>Lo que vale lo empacado</h3>
          <p v-if="!dc.cuenta.empacado">Todavía no está unido a ningún lote empacado: no se puede saber.</p>
          <template v-else>
            <p v-if="!dc.cuenta.empacado.terminado" class="mes-nota">Todavía se está empacando: estas cifras pueden cambiar.</p>
            <ul class="mes-avisos">
              <li v-for="g in gruposValor" :key="g.id"><strong>{{ g.nombre }}:</strong> {{ g.piezas === null ? 'sin las piezas contadas' : varios(g.piezas, 'pieza buena', 'piezas buenas') }} · {{ g.valor === null ? 'valor no disponible' : g.texto + ' ' + plata(g.valor) }}<small v-if="g.porque"> {{ g.porque }}</small></li>
              <li v-if="dc.cuenta.rechazo"><strong>Rechazadas:</strong>{{ ' ' }}
                <template v-if="dc.cuenta.rechazo.porque">no disponible: {{ dc.cuenta.rechazo.porque }}</template>
                <template v-else>{{ varios(dc.cuenta.rechazo.piezas, 'pieza', 'piezas') }}, que a precio pleno serían {{ dc.cuenta.rechazo.valor === null ? 'no disponible' : plata(dc.cuenta.rechazo.valor) }}</template>
                <template v-if="dc.cuenta.rechazo.destinos"> · recuperado {{ plata(dc.cuenta.rechazo.recuperado) }}<template v-if="dc.cuenta.rechazo.sin_dato"> ({{ varios(dc.cuenta.rechazo.sin_dato, 'destino no dice', 'destinos no dicen') }} cuánto)</template></template>
                <template v-else> · todavía no se ha anotado qué se hizo con ellas</template></li>
            </ul>
            <p v-if="dc.cuenta.concesion" class="mes-nota">Hay un lote en concesión: puede venderse a otro precio y el MES no lo sabe.</p>
            <p v-if="dc.cuenta.no_cuadra" class="mes-no">⚠ Se contaron más kilos empacados que el queso que salió de la tina: algún dato está mal.</p>
            <p v-else-if="dc.cuenta.queso_sin_contar_kg !== null && Math.abs(dc.cuenta.queso_sin_contar_kg) >= 0.05" class="mes-nota">Entre el queso de la tina y las piezas contadas, a peso declarado, hay {{ uno(dc.cuenta.queso_sin_contar_kg) }} kg de diferencia. Ahí van juntos el sobrepeso, lo que escurre y lo que no se contó: el MES no puede separarlos.</p>
          </template>

          <h3>Lo que no está en esta cuenta</h3>
          <ul class="mes-avisos"><li v-for="x in dc.cuenta.falta" :key="x">{{ x }}.</li></ul>
        </section>

        <section class="mes-panel">
          <h2>Precios que usa el MES</h2>
          <p class="mes-nota">Un precio nuevo <strong>no reemplaza</strong> al anterior: vale para lo que pase desde que se registra. Lo ya calculado no cambia.</p>
          <div class="mes-desliza"><table class="mes-tabla">
            <thead><tr><th>Qué</th><th class="n">Hoy</th><th>Clase de dato</th><th>De dónde sale</th><th>Registrado</th></tr></thead>
            <tbody><tr v-for="x in rc.precios" :key="x.concepto">
              <td>{{ x.nombre }}</td><td class="n">{{ textoValor(x) }}</td><td>{{ claseDato(x.calidad_dato) }}</td><td>{{ x.fuente }}</td>
              <td>{{ x.persona ? x.persona + ' · ' + fecha(x.registrada) : 'de arranque' }}<small v-if="x.anteriores" class="mes-dato">versión {{ x.version }}</small></td>
            </tr></tbody>
          </table></div>
          <template v-if="rc.pone_precios">
            <h3>Registrar un precio nuevo</h3>
            <div class="mes-formulario">
              <label class="mes-campo">Qué precio cambió<select v-model="fPrecio.concepto"><option value="">Escoge…</option><option v-for="x in rc.precios" :key="x.concepto" :value="x.concepto">{{ x.nombre }}</option></select></label>
              <label class="mes-campo corto">Valor nuevo{{ precioElegido ? ' (' + precioElegido.unidad + ')' : '' }}<input v-model="fPrecio.valor" type="number" min="0" step="any" /></label>
              <label class="mes-campo corto">Clase de dato<select v-model="fPrecio.calidad_dato"><option value="">Escoge…</option><option value="MEDIDA">Medido</option><option value="ESTANDAR">Estándar</option><option value="SUPUESTA">Supuesto</option></select></label>
              <label class="mes-campo ancho">De dónde sale<input v-model="fPrecio.fuente" type="text" maxlength="200" /></label>
              <button type="button" class="mes-boton principal" :disabled="!precioListo" @click="registrarPrecio">Registrar precio nuevo</button>
            </div>
          </template>
          <p v-else class="mes-nota">Los precios los registra Costos.</p>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'papel'" class="mes-peso">
      <p v-if="!rp" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <section class="mes-panel">
          <h2>Pasar una hoja de papel</h2>
          <p class="mes-nota">Para lo que no se pudo anotar en el momento. Abre la hoja aquí y anota cada dato en su pantalla de siempre. Quedan marcados los datos de producción, depósitos, despacho y pruebas del detector; las decisiones, aprobaciones y correcciones no. Se pide pasarla en {{ rp.horas }} h; después se carga igual y queda señalada como <strong>tarde</strong>.</p>
          <p class="mes-nota">El papel no se salta ninguna regla: si el MES no dejaría anotar algo (por ejemplo, usar algo retenido o despachar sin liberar), tampoco entra desde una hoja. Eso hay que avisarlo a Calidad.</p>
          <template v-if="hojaPapel">
            <p><strong>Estás pasando la hoja {{ hojaPapel.numero }}</strong> ({{ hojaPapel.motivo_nombre }}; la llenó {{ hojaPapel.escrita_por }}). Anota en:</p>
            <div class="mes-formulario">
              <button type="button" class="mes-boton" @click="ir('produccion')">Leche y tina</button>
              <button type="button" class="mes-boton" @click="ir('depositos')">Silos y cámaras</button>
              <button type="button" class="mes-boton" @click="ir('rastreo')">Despacho</button>
              <button type="button" class="mes-boton" @click="ir('pruebas')">Pruebas del detector</button>
            </div>
          </template>
          <div v-else-if="rp.puede" class="mes-formulario">
            <label class="mes-campo corto">Número de la hoja<input v-model="fHoja.numero" type="text" maxlength="30" /></label>
            <label class="mes-campo">Por qué se anotó en papel<select v-model="fHoja.motivo"><option value="">Escoge…</option><option v-for="x in rp.motivos" :key="x.id" :value="x.id">{{ x.nombre }}</option></select></label>
            <label class="mes-campo">Quién la llenó a mano<input v-model="fHoja.escrita_por" type="text" maxlength="80" /></label>
            <label class="mes-campo ancho">Qué pasó {{ fHoja.motivo === 'OTRO' ? '' : '(si hace falta)' }}<input v-model="fHoja.detalle" type="text" maxlength="300" /></label>
            <button type="button" class="mes-boton principal" :disabled="!hojaLista" @click="hacer('hoja_abrir', fHoja)">Empezar a pasarla</button>
          </div>
          <p v-else class="mes-nota">Tu rol no anota datos.</p>
        </section>

        <section class="mes-panel">
          <h2>Hojas pasadas al MES</h2>
          <p v-if="!rp.hojas.length" class="mes-nota">Ninguna todavía.</p>
          <article v-for="h in rp.hojas" :key="h.id" class="mes-tina">
            <div class="mes-titulo mes-titulo-hoja">
              <h3>Hoja {{ h.numero }}</h3>
              <span class="mes-nota">{{ h.motivo_nombre }}{{ h.detalle ? ': ' + h.detalle : '' }} · la llenó {{ h.escrita_por }} · la empezó a pasar {{ h.abierta_por }} el {{ fecha(h.en) }}</span>
              <span v-if="h.tarde" class="mes-estado PENDIENTE">⚠ {{ h.tarde }} {{ h.tarde === 1 ? 'dato cargado' : 'datos cargados' }} tarde</span>
              <button v-if="rp.puede && !hojaPapel" type="button" class="mes-filtro" :disabled="esperando" @click="hacer('hoja_seguir', { id: h.id })">Seguir pasando</button>
            </div>
            <p v-if="!h.anotaciones.length" class="mes-nota">Todavía no tiene ningún dato.</p>
            <div v-else class="mes-desliza"><table class="mes-tabla">
              <thead><tr><th>Qué</th><th>De qué</th><th>Hora en la hoja</th><th>Se pasó</th><th>Quién la pasó</th></tr></thead>
              <tbody><tr v-for="a in h.anotaciones" :key="a.anotacion">
                <td>{{ a.que }}</td>
                <td><template v-for="(u, i) in a.unidades" :key="u"><template v-if="i">, </template><button type="button" class="mes-enlace" @click="irARastreo(u)">{{ u }}</button></template><template v-if="!a.unidades.length">{{ a.equipos.join(', ') || '—' }}</template></td>
                <td>{{ fecha(a.ocurrido) }}</td>
                <td>{{ fecha(a.cargado) }}<span v-if="a.tarde" class="mes-estado PENDIENTE">Tarde</span></td>
                <td>{{ a.persona }}</td>
              </tr></tbody>
            </table></div>
          </article>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'pedidos'" class="mes-peso">
      <p v-if="!pd" class="mes-panel mes-nota">Cargando…</p>
      <template v-else>
        <section :class="['mes-panel', 'mes-envio', { encendido: pd.interruptor.encendido }]">
          <h2>Envío al SCADA: {{ pd.interruptor.encendido ? 'ENCENDIDO' : 'apagado' }}</h2>
          <template v-if="pd.interruptor.encendido">
            <p>Lo encendió {{ pd.interruptor.por }} el {{ fecha(pd.interruptor.desde) }}. Se apaga al cerrar el MES o si se pierde el broker o el SCADA.</p>
            <button type="button" class="mes-boton" :disabled="esperando" @click="hacerPedido('envio_apagar', {})">Apagar el envío</button>
          </template>
          <template v-else>
            <p v-if="pd.interruptor.apagado" class="mes-nota">Se apagó el {{ fecha(pd.interruptor.apagado.en) }}: {{ pd.interruptor.apagado.porque }}.</p>
            <p class="mes-nota">Apagado, el MES no puede enviar órdenes ni paros. El acuse de recibo de los turnos sigue funcionando.</p>
            <p v-if="!pd.disponible.puede" class="mes-no">{{ pd.disponible.porque }}.</p>
            <template v-else-if="pd.permisos.encender">
              <p class="mes-cambio"><span>El SCADA actual no arranca órdenes solo. La práctica con simulador y los flujos antiguos tienen un <strong>modo automático</strong> con el que una orden puede poner en marcha la línea y el robot. El MES no puede saber cuál está corriendo ni si P1 y P2 son los de verdad.</span></p>
              <label class="mes-marcar"><input v-model="confirmoEnvio" type="checkbox" /> Sé qué SCADA está corriendo y qué equipos hay conectados</label>
              <button type="button" class="mes-boton principal" :disabled="!confirmoEnvio || esperando" @click="hacerPedido('envio_encender', { confirmo: confirmoEnvio })">Encender el envío</button>
            </template>
            <p v-else class="mes-nota">Lo enciende el jefe de quesería.</p>
          </template>
        </section>

        <!-- la confirmación sale en medio de la ventana, se esté donde se esté: antes aparecía arriba, lejos del botón,
             y no se sabía cómo enviar -->
        <div v-if="pr" class="mes-velo">
          <section class="mes-panel mes-previa" role="dialog" aria-modal="true" aria-labelledby="mes-previa-titulo" @keydown.esc="pr = null">
            <h2 id="mes-previa-titulo">Revisa y confirma</h2>
            <p v-for="(x, i) in pr.resumen" :key="'r' + i"><strong>{{ x }}</strong></p>
            <ul class="mes-revision"><li v-for="(x, i) in pr.avisos" :key="i" class="ojo"><i aria-hidden="true">⚠</i><span>{{ x }}</span></li></ul>
            <p v-if="!pd.interruptor.encendido" class="mes-no">Para enviarlo, primero enciende el envío.</p>
            <div class="mes-formulario">
              <button type="button" class="mes-boton principal" :disabled="!pd.interruptor.encendido || esperando" @click="hacerPedido('pedido_' + pr.tipo, pr.datos)">Sí, enviar al SCADA</button>
              <button type="button" ref="cancelarPedido" class="mes-boton" @click="pr = null">No, cancelar</button>
            </div>
          </section>
        </div>

        <section v-if="pd.permisos.orden" class="mes-panel">
          <h2>Programa del ERP (B2MML)</h2>
          <p class="mes-nota">Un archivo XML con lo que el sistema de gestión pide producir. El MES lo revisa contra el esquema oficial y lo muestra como <strong>propuesta</strong>: no envía ni guarda nada por su cuenta.</p>
          <label class="mes-campo mes-motivo">Archivo del programa (.xml)<input ref="archivoPrograma" type="file" accept=".xml,text/xml,application/xml" :disabled="esperando" @change="cargarPrograma" /></label>
          <p v-if="revisandoPrograma" class="mes-nota">Revisando el archivo…</p>
          <template v-if="programa">
            <p><strong>Programa {{ programa.id || 'sin número' }}</strong><template v-if="programa.archivo"> · {{ programa.archivo }}</template></p>
            <div class="mes-desliza"><table class="mes-tabla">
              <thead><tr><th>Pedido del ERP</th><th>Queso y cantidad</th><th>Listo · entrega</th><th>Qué dice el MES</th></tr></thead>
              <tbody><tr v-for="(x, i) in programa.propuestas" :key="i">
                <td>{{ x.erp || 'sin número' }}<small v-if="x.urgente" class="mes-dato">urgente</small></td>
                <td>{{ x.nombre }}<small class="mes-dato">{{ x.piezas === null ? 'cantidad sin dato' : numero(x.piezas) + ' piezas' }}{{ x.lotes ? ' · ' + varios(x.lotes, 'lote', 'lotes') : '' }}</small></td>
                <td>{{ x.inicio ? fecha(x.inicio) : 'al llegar' }}<small class="mes-dato">{{ x.fin ? 'entrega ' + fecha(x.fin) : 'sin hora de entrega' }}</small></td>
                <td>
                  <p v-for="m in x.problemas" :key="m" class="mes-no">✕ {{ m }}</p>
                  <small v-for="m in x.avisos" :key="m" class="mes-dato">⚠ {{ m }}</small>
                  <button v-if="x.formulario" type="button" class="mes-boton" :disabled="esperando" @click="usarPropuesta(x)">Pasar al formulario</button>
                </td>
              </tr></tbody>
            </table></div>
          </template>
        </section>

        <div class="mes-dos">
          <section ref="formularioOrden" class="mes-panel">
            <h2>Nueva orden para la E16</h2>
            <p v-if="delPrograma" class="mes-nota">Llenado desde el programa del ERP ({{ delPrograma }}). Revísalo y toca «Enviar la orden…»: todavía no se ha enviado.</p>
            <p v-if="!pd.permisos.orden" class="mes-nota">Las órdenes las envía el jefe de quesería.</p>
            <template v-else>
              <div class="mes-formulario">
                <label class="mes-campo">Queso<select v-model="fOrden.producto"><option v-for="x in pd.productos" :key="x.id" :value="x.id">{{ x.nombre }}{{ x.receta ? '' : ' (sin receta aprobada)' }}</option></select></label>
                <label class="mes-campo corto">Lotes<input v-model="fOrden.lotes" type="number" min="1" max="10" step="1" /></label>
              </div>
              <p v-if="productoOrden" class="mes-nota">{{ productoOrden.receta ? 'Receta aprobada ' + productoOrden.receta + ' · ' + numero(productoOrden.piezas) + ' piezas por lote' : 'Calidad todavía no ha aprobado la receta: se aprueba en «Leche y tina».' }} · peso mínimo {{ coma(productoOrden.peso_minimo_g) }} g.</p>
              <div class="mes-formulario">
                <label class="mes-campo">El queso estará listo (vacío: ahora)<input v-model="fOrden.inicio" type="datetime-local" /></label>
                <label class="mes-campo">Entregar antes de (si hace falta)<input v-model="fOrden.fin" type="datetime-local" /></label>
              </div>
              <label class="mes-marcar"><input v-model="fOrden.prueba" type="checkbox" /> Lote de prueba (pocas piezas)</label>
              <label v-if="fOrden.prueba" class="mes-campo corto">Piezas por lote<input v-model="fOrden.piezas" type="number" min="1" max="200" step="1" /></label>
              <label class="mes-marcar"><input v-model="fOrden.urgente" type="checkbox" /> Urgente: pasa adelante en la cola</label>
              <div class="mes-formulario">
                <label class="mes-campo ancho">Nota para el operador (si hace falta)<input v-model="fOrden.nota" type="text" maxlength="140" /></label>
                <button type="button" class="mes-boton" :disabled="esperando" @click="revisarPedido('orden', fOrden)">Enviar la orden…</button>
              </div>
              <p class="mes-nota">La orden entra en la cola del SCADA: nunca reemplaza a la que está en curso.</p>
            </template>
          </section>
          <section class="mes-panel">
            <h2>Paros</h2>
            <template v-if="pd.permisos.paro">
              <h3>Programar un paro</h3>
              <div class="mes-formulario">
                <label class="mes-campo">Tipo<select v-model="fParo.tipo"><option value="">Escoge…</option><option v-for="x in pd.tipos_paro" :key="x.id" :value="x.id">{{ x.nombre }}</option></select></label>
                <label class="mes-campo corto">Minutos<input v-model="fParo.duracion_min" type="number" min="1" max="480" step="1" /></label>
                <label class="mes-campo">Empieza (vacío: ahora)<input v-model="fParo.inicio" type="datetime-local" /></label>
              </div>
              <div class="mes-formulario">
                <label class="mes-campo ancho">Motivo<input v-model="fParo.motivo" type="text" maxlength="140" /></label>
                <button type="button" class="mes-boton" :disabled="esperando" @click="revisarPedido('paro', fParo)">Programar el paro…</button>
              </div>
              <p class="mes-nota">Un paro programado <strong>no detiene equipos</strong>: solo cambia cómo cuenta el tiempo en el OEE.</p>
            </template>
            <template v-if="pd.permisos.solicitud">
              <h3>Pedir que paren la línea</h3>
              <div class="mes-formulario">
                <label class="mes-campo ancho">Por qué (lo lee el operador)<input v-model="fSol.motivo" type="text" maxlength="140" /></label>
                <button type="button" class="mes-boton" :disabled="esperando" @click="revisarPedido('solicitud', fSol)">Pedir el paro…</button>
              </div>
              <p class="mes-nota">Al tocarlo se abre una confirmación. Después, el operador la acepta o la rechaza <strong>en el SCADA</strong>; la respuesta aparece abajo, en «Solicitudes de paro». El MES no detiene nada.</p>
            </template>
            <p v-if="!pd.permisos.paro && !pd.permisos.solicitud" class="mes-nota">Los paros los piden la jefatura de quesería o Calidad.</p>
          </section>
        </div>

        <section class="mes-panel">
          <h2>Órdenes enviadas por el MES</h2>
          <p class="mes-nota">«Aceptada» no es «hecha»: lo que de verdad se produjo llega en los informes.<template v-if="pd.scada_dice"> Último aviso de cola del SCADA ({{ fecha(pd.scada_dice.en) }}):{{ pd.scada_dice.vigente ? 'en curso ' + pd.scada_dice.vigente : 'ninguna en curso' }}<template v-if="pd.scada_dice.en_espera.length">; en cola {{ pd.scada_dice.en_espera.map((x) => x.id).join(', ') }}</template>.</template></p>
          <p v-if="!pd.ordenes.length" class="mes-nota">El MES todavía no ha enviado ninguna orden.</p>
          <table v-else class="mes-tabla">
            <thead><tr><th>Orden</th><th>Qué se pidió</th><th>En qué va, según el SCADA</th><th></th></tr></thead>
            <tbody><tr v-for="o in pd.ordenes" :key="o.id">
              <td>{{ o.id }}<small class="mes-dato">{{ fecha(o.en) }} · {{ o.persona }}</small></td>
              <td>{{ o.cuerpo.producto }}<small class="mes-dato">{{ o.cuerpo.lotes.length }} × {{ numero(o.cuerpo.piezas_por_lote) }} piezas · {{ o.cuerpo.lotes.join(', ') }}</small><small class="mes-dato">Queso listo: {{ fecha(o.cuerpo.inicio) }}</small></td>
              <td><span :class="['mes-estado', 'mes-estado-largo', o.clase]">{{ o.estado }}</span><small v-if="o.retiro" class="mes-dato">Retiro: {{ o.retiro.estado }}</small>
                <details class="mes-historia"><summary>Lo que pasó</summary><small v-for="(h, i) in o.historia" :key="i" class="mes-dato">{{ fecha(h.en) }} · {{ h.de === 'SCADA' ? 'el SCADA' : 'el MES' }}: {{ h.texto }}</small></details></td>
              <td>
                <template v-if="o.en_cola && pd.permisos.orden && pd.interruptor.encendido">
                  <button v-if="porRetirar !== o.id" type="button" class="mes-boton" @click="porRetirar = o.id">Sacar de la cola</button>
                  <template v-else><button type="button" class="mes-boton RETENIDO" :disabled="esperando" @click="hacerPedido('pedido_retirar_orden', { orden: o.id })">Sí, sacarla</button> <button type="button" class="mes-filtro" @click="porRetirar = null">No</button></template>
                </template>
                <template v-if="o.puede_reenviar && !o.contestada && (o.sin_respuesta || o.clase === 'RETENIDO') && pd.permisos.orden && pd.interruptor.encendido">
                  <button v-if="reenvio !== o.id" type="button" class="mes-boton" @click="reenvio = o.id; confirmoReenvio = false">Reenviar…</button>
                  <template v-else>
                    <label class="mes-marcar"><input v-model="confirmoReenvio" type="checkbox" /> Revisé en el SCADA que no la tiene ni la produjo (si se reinició, la haría otra vez desde cero)</label>
                    <button type="button" class="mes-boton RETENIDO" :disabled="!confirmoReenvio || esperando" @click="hacerPedido('pedido_reenviar', { orden: o.id, confirmo: confirmoReenvio })">Reenviar</button> <button type="button" class="mes-filtro" @click="reenvio = null">No</button>
                  </template>
                </template>
                <template v-if="o.puede_cerrar && pd.permisos.orden">
                  <button v-if="perdido !== o.id" type="button" class="mes-filtro" @click="abrirPerdido(o.id)">El SCADA la perdió…</button>
                  <div v-else class="mes-perdido">
                    <p class="mes-nota">Úsalo si el SCADA se reinició o ya no tiene esta orden. El MES no puede saberlo: revísalo allá.</p>
                    <label class="mes-marcar"><input v-model="confirmoPerdido" type="checkbox" /> Revisé en el SCADA que ya no la tiene ni la está produciendo</label>
                    <template v-if="o.puede_reenviar && o.contestada && pd.interruptor.encendido">
                      <p class="mes-nota">Si se vuelve a enviar, el SCADA la hace <strong>completa, desde cero</strong>: no descuenta lo que ya se haya producido.</p>
                      <button type="button" class="mes-boton RETENIDO" :disabled="!confirmoPerdido || esperando" @click="hacerPedido('pedido_reenviar', { orden: o.id, confirmo: confirmoPerdido, perdida: confirmoPerdido })">Volver a enviarla</button>
                    </template>
                    <label class="mes-campo mes-motivo">Qué pasó (para cerrarla)<input v-model="motivoPerdido" type="text" maxlength="300" /></label>
                    <button type="button" class="mes-boton" :disabled="!confirmoPerdido || motivoPerdido.trim().length < 10 || esperando" @click="hacerPedido('pedido_cerrar_perdido', { tipo: 'orden', pedido: o.id, motivo: motivoPerdido, confirmo: confirmoPerdido })">Cerrarla en el MES (no envía nada)</button> <button type="button" class="mes-filtro" @click="perdido = null">Dejarlo así</button>
                  </div>
                </template>
              </td>
            </tr></tbody>
          </table>
          <p class="mes-nota mes-aire-poco">Desde aquí solo se sacan órdenes <strong>de la cola</strong>. La que está en curso la cierra el operador en el SCADA.</p>
        </section>

        <div class="mes-dos">
          <section class="mes-panel">
            <h2>Paros programados enviados</h2>
            <p v-if="!pd.paros.length" class="mes-nota">Ninguno.</p>
            <table v-else class="mes-tabla">
              <thead><tr><th>Paro</th><th>En qué va</th><th></th></tr></thead>
              <tbody><tr v-for="x in pd.paros" :key="x.id">
                <td>{{ nombreTipoParo(x.cuerpo.tipo) }} · {{ x.cuerpo.duracion_min }} min<small class="mes-dato">{{ x.id }} · {{ x.cuerpo.motivo }}</small></td>
                <td><span :class="['mes-estado', 'mes-estado-largo', x.clase]">{{ x.estado }}</span><small v-if="x.retiro" class="mes-dato">Retiro: {{ x.retiro.estado }}</small></td>
                <td><template v-if="!x.terminado && x.contestado && pd.permisos.paro && pd.interruptor.encendido">
                  <button v-if="porRetirar !== x.id" type="button" class="mes-boton" @click="porRetirar = x.id">Retirar</button>
                  <template v-else><button type="button" class="mes-boton RETENIDO" :disabled="esperando" @click="hacerPedido('pedido_retirar_paro', { paro: x.id })">Sí, retirarlo</button> <button type="button" class="mes-filtro" @click="porRetirar = null">No</button></template>
                </template>
                <template v-if="x.puede_cerrar && pd.permisos.paro">
                  <button v-if="perdido !== x.id" type="button" class="mes-filtro" @click="abrirPerdido(x.id)">El SCADA lo perdió…</button>
                  <div v-else class="mes-perdido">
                    <label class="mes-marcar"><input v-model="confirmoPerdido" type="checkbox" /> Revisé en el SCADA que ya no tiene este paro</label>
                    <label class="mes-campo mes-motivo">Qué pasó<input v-model="motivoPerdido" type="text" maxlength="300" /></label>
                    <button type="button" class="mes-boton" :disabled="!confirmoPerdido || motivoPerdido.trim().length < 10 || esperando" @click="hacerPedido('pedido_cerrar_perdido', { tipo: 'paro', pedido: x.id, motivo: motivoPerdido, confirmo: confirmoPerdido })">Cerrarlo en el MES (no envía nada)</button> <button type="button" class="mes-filtro" @click="perdido = null">Dejarlo así</button>
                  </div>
                </template></td>
              </tr></tbody>
            </table>
          </section>
          <section class="mes-panel">
            <h2>Solicitudes de paro</h2>
            <p v-if="!pd.solicitudes.length" class="mes-nota">Ninguna.</p>
            <table v-else class="mes-tabla">
              <thead><tr><th>Solicitud</th><th>Respuesta</th></tr></thead>
              <tbody><tr v-for="x in pd.solicitudes" :key="x.id">
                <td>{{ x.cuerpo.motivo }}<small class="mes-dato">{{ x.id }} · {{ fecha(x.en) }} · {{ x.persona }}</small></td>
                <td><span :class="['mes-estado', 'mes-estado-largo', x.clase]">{{ x.estado }}</span></td>
              </tr></tbody>
            </table>
          </section>
        </div>
      </template>
    </div>

    <div v-else-if="pestana === 'conexion'" class="mes-peso">
      <section class="mes-panel">
        <h2>Conexión con el SCADA</h2>
        <p class="mes-nota">El MES escucha al SCADA. Por su cuenta solo le contesta una cosa: <strong>que recibió cada informe de turno</strong>, después de guardarlo. Las órdenes y los paros salen solo cuando una persona los envía, en «Producción → Órdenes y paros».</p>
        <p v-if="!con" class="mes-nota">Cargando…</p>
        <p v-else-if="con.mal_escrita" class="mes-no">La dirección del broker está mal escrita en la configuración: el MES no está escuchando.</p>
        <p v-else-if="!con.activa" class="mes-nota">La escucha está apagada en esta ejecución del MES.</p>
        <template v-else>
          <dl class="mes-datos anchos">
            <div><dt>Broker</dt><dd>{{ textoBroker(con) }} <small>({{ con.donde }}, el MES entra como «{{ con.cliente }}», {{ con.usuario ? 'con el usuario «' + con.usuario + '»' : 'sin usuario' }})</small></dd></div>
            <div><dt>SCADA</dt><dd>{{ textoScada(con) }}</dd></div>
            <div><dt>Último informe por el broker</dt><dd>{{ con.ultimo_informe ? con.ultimo_informe.que + ' ' + con.ultimo_informe.id + ', ' + con.ultimo_informe.como + ' (' + fecha(con.ultimo_informe.en) + ')' : 'ninguno desde que se abrió el MES' }}</dd></div>
            <div><dt>Mensajes recibidos</dt><dd>{{ numero(con.recibidos) }}<template v-if="con.invalidos"> · {{ numero(con.invalidos) }} que no se pudieron usar (el último en «{{ con.ultimo_invalido.topico }}»: {{ con.ultimo_invalido.porque }})</template></dd></div>
          </dl>
          <p v-if="con.claves_mal" class="mes-no">El archivo con la clave del broker no sirve ({{ con.claves_mal }}). Vuelve a ponerla con «Clave del broker del MES.cmd».</p>
          <p v-if="con.broker !== true" class="mes-nota">Si el SCADA activó las claves de su broker, el MES necesita la suya: «Clave del broker del MES.cmd», y después cerrar y volver a abrir el MES.</p>
          <p v-if="con.por_guardar" class="mes-cambio">Hay {{ con.por_guardar }} informe(s) que llegaron y no se han podido guardar en la base. El MES lo vuelve a intentar solo; si se cierra antes, quedan en la carpeta del SCADA.</p>
          <p v-if="con.otro_mes" class="mes-cambio">Llegó en «{{ con.otro_mes.topico }}» un mensaje que solo manda un MES ({{ fecha(con.otro_mes.en) }}). Este MES no lo envió: puede ser el MES simulado del SCADA<template v-if="con.otro_mes.retenido">, o uno antiguo que quedó guardado en el broker</template>.</p>
          <p class="mes-nota">Respaldo por la carpeta. {{ textoLlegada(con.carpeta) }}</p>
          <h3>Acuses de recibo</h3>
          <p v-if="!con.acuses.activo" class="mes-nota">En esta ejecución el MES no acusa recibo{{ con.cliente && con.cliente.startsWith('mes-temp-') ? ' porque es una prueba temporal' : '' }}.</p>
          <p v-else-if="con.acuses.pendientes" class="mes-nota"><strong>{{ con.acuses.pendientes }} esperan para salir.</strong> Salen cuando estén conectados el broker y el SCADA.</p>
          <table v-if="con.acuses.ultimos.length" class="mes-tabla">
            <thead><tr><th>Turno</th><th>Se guardó en el MES</th><th>Acuse al SCADA</th></tr></thead>
            <tbody><tr v-for="x in con.acuses.ultimos" :key="x.turno"><td>{{ x.turno }}</td><td>{{ fecha(x.pedido) }}</td><td>{{ x.enviado ? 'Enviado el ' + fecha(x.enviado) : 'Esperando' }}</td></tr></tbody>
          </table>
          <p v-else-if="con.acuses.activo" class="mes-nota">Todavía no ha habido que acusar ningún informe.</p>
        </template>
      </section>

      <template v-if="con && con.activa">
        <section v-if="con.cola" class="mes-panel">
          <h2>Órdenes según el SCADA</h2>
          <p>{{ con.cola.vigente ? 'En curso: ' + con.cola.vigente : 'Ninguna en curso' }}. <span class="mes-nota">Dicho el {{ fecha(con.cola.en) }}. El MES no las creó.</span></p>
          <table v-if="con.cola.en_espera.length" class="mes-tabla">
            <thead><tr><th>En cola</th><th class="n">Meta (piezas)</th></tr></thead>
            <tbody><tr v-for="x in con.cola.en_espera" :key="x.id"><td>{{ x.id }}</td><td class="n">{{ numero(x.meta) }}</td></tr></tbody>
          </table>
        </section>

        <section class="mes-panel">
          <h2>Últimos mensajes</h2>
          <p v-if="!con.ultimos.length" class="mes-nota">Todavía no ha llegado ningún mensaje.</p>
          <table v-else class="mes-tabla">
            <thead><tr><th>Cuándo</th><th>Qué dijo</th><th>Tópico</th></tr></thead>
            <tbody><tr v-for="(x, i) in con.ultimos" :key="i"><td>{{ fecha(x.en) }}</td><td>{{ x.resumen }}<small v-if="x.retenido" class="mes-dato">Ya estaba guardado en el broker</small></td><td><small>{{ x.topico }}</small></td></tr></tbody>
          </table>
          <p class="mes-nota mes-aire-poco">Se muestran los últimos 25 desde que se abrió el MES. Solo los informes se guardan en la base.</p>
        </section>
      </template>
    </div>

    <div v-else-if="pestana === 'peso'" class="mes-peso">
      <section class="mes-panel">
        <h2>Peso por turno</h2>
        <p class="mes-nota">El SCADA no manda el peso de cada pieza ni por lote. El promedio de las piezas aceptadas sale de su histograma, por eso es un intervalo.</p>
        <table v-if="peso" class="mes-tabla">
          <thead><tr><th>Turno</th><th>Queso</th><th class="n">Pesadas</th><th class="n">Todas: promedio y variación</th><th class="n">Aceptadas: promedio</th><th>Regla de peso</th><th>¿Estable?</th><th class="n">Queso regalado</th></tr></thead>
          <tbody>
            <tr v-for="t in peso.turnos" :key="t.turno">
              <td>{{ fecha(t.inicio) }}<br /><small>{{ t.turno }}</small></td>
              <td>{{ t.productos.join(' y ') || 'sin dato' }}</td>
              <template v-if="t.analisis">
                <td class="n">{{ numero(t.analisis.n) }}</td>
                <td class="n">{{ gramos(t.analisis.media_g) }} ± {{ gramos(t.analisis.desviacion_g) }}</td>
                <td class="n">{{ gramos(t.analisis.aceptadas.media_min) }} a {{ gramos(t.analisis.aceptadas.media_max) }}</td>
                <td>
                  <span :class="['mes-estado', clase(t.analisis.cumple_legal)]">{{ cumple(t.analisis.cumple_legal) }}</span>
                  <small v-if="t.analisis.tramos_bajo_minimo" class="mes-duda">{{ textoDuda(t.analisis) }}</small>
                </td>
                <td v-if="t.analisis.estable === false"><strong>No:</strong> {{ textoCambio(t.analisis.cambio_en_el_turno_g) }}. Su Cpk no sirve para predecir.</td>
                <td v-else>{{ t.analisis.estable === null ? 'sin dato' : 'Sí (Cpk ' + coma(t.analisis.cpk) + ')' }}</td>
                <td class="n">{{ pesos(t.sobrepeso.valor_min) }} a {{ pesos(t.sobrepeso.valor_max) }}</td>
              </template>
              <td v-else colspan="6">Sin datos de peso en este turno.</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="mes-nota">Cargando…</p>
      </section>

      <section v-if="peso && forma" class="mes-panel">
        <h2>Simulador: ¿qué conviene hacer con el peso?</h2>
        <p class="mes-nota">Solo calcula. No cambia ninguna regla ni el peso objetivo: eso lo deciden Calidad y Gerencia.</p>
        <p v-if="!peso.metal_sale_separado" class="mes-duda ancha">Hoy no se puede recuperar nada de lo rechazado por bajo peso, porque sale revuelto con lo de metal: por eso la partida usa 0 %.
          Las columnas de 70 % y 90 % muestran cuánto cambiaría la cuenta si el metal saliera aparte.</p>
        <h3>Situación de partida</h3>
        <div class="mes-formulario">
          <label class="mes-campo corto">Queso
            <select v-model="forma.producto" @change="cambiarProducto"><option value="Q1">Campesino</option><option value="Q2">Doble crema</option></select>
          </label>
          <label v-for="c in camposPartida" :key="c.id" class="mes-campo corto">{{ c.nombre }}<input v-model="forma[c.id]" type="number" :step="c.paso" /></label>
        </div>
        <h3>Tu opción</h3>
        <div class="mes-formulario">
          <label v-for="c in camposOpcion" :key="c.id" class="mes-campo corto">{{ c.nombre }}<input v-model="forma[c.id]" type="number" :step="c.paso" /></label>
          <button type="button" class="mes-boton principal" :disabled="esperando" @click="calcular">Calcular</button>
        </div>

        <div class="mes-resultado">
          <p><strong>Partida:</strong> {{ numero(Math.round(peso.partida.piezas)) }} piezas por lote, se rechaza {{ porciento(peso.partida.rechazo) }}, Cpk {{ coma(peso.partida.cpk) }}.
            {{ textoLegal(peso.partida.legal) }}</p>
          <p><strong>Tu opción:</strong> {{ numero(Math.round(peso.tu_opcion.piezas)) }} piezas, se rechaza {{ porciento(peso.tu_opcion.rechazo) }}, Cpk {{ coma(peso.tu_opcion.cpk) }}.
            {{ textoLegal(peso.tu_opcion.legal) }}</p>
          <p class="mes-grande" :class="peso.tu_opcion.frente_a_partida >= 0 ? 'bien' : 'mal'">
            Recuperando el {{ numero(peso.entrada.recupera_pct) }} % de cada rechazada: {{ conSigno(peso.tu_opcion.frente_a_partida) }} por lote
          </p>
          <p>{{ textoEquilibrio(peso.tu_opcion) }}</p>
        </div>

        <h3>Opciones de referencia, frente a la partida (por lote)</h3>
        <table class="mes-tabla">
          <thead><tr><th>Opción</th><th class="n">Rechazo</th><th class="n">Piezas</th><th>Regla legal (en el cálculo)</th>
            <th v-for="r in peso.recuperaciones" :key="r" class="n">Recuperando {{ numero(r * 100) }} %</th></tr></thead>
          <tbody>
            <tr v-for="o in peso.opciones" :key="o.id">
              <td><strong>{{ o.id === 'HOY' ? 'Partida' : o.id }}</strong> · {{ o.nombre }}</td>
              <td class="n">{{ porciento(o.rechazo) }}</td>
              <td class="n">{{ numero(Math.round(o.piezas)) }}</td>
              <td><span :class="['mes-estado', o.legal.cumple ? 'LIBERADO' : 'RETENIDO']">{{ o.legal.cumple ? 'Cumple' : 'No cumple' }}</span></td>
              <td v-for="(v, i) in o.frente_a_hoy" :key="i" class="n" :class="{ pierde: v < -500 }">{{ conSigno(v) }}</td>
            </tr>
          </tbody>
        </table>
        <p class="mes-nota">Supuestos: el peso sigue una curva normal y el proceso es estable; toda pieza buena vale lo mismo pese lo que pese; «recuperar» ya descuenta lo que cueste hacerlo;
          no incluye lo que cueste reducir la variación. Las opciones A a E son para quesos de 500 g. El simulador usa los precios de hoy; cada turno de la tabla, el que regía ese día. Su origen está en «Costo por lote».</p>
      </section>
    </div>

    <div v-else class="mes-cuerpo">
      <section class="mes-panel mes-lista">
        <div class="mes-filtros" role="group" aria-label="Filtrar lotes">
          <button v-for="f in filtros" :key="f.id" type="button" :class="['mes-filtro', { activo: filtro === f.id }]" @click="filtro = f.id">
            {{ f.nombre }} ({{ cuantos(f.id) }})
          </button>
        </div>
        <p class="mes-nota mes-aire-poco">Los más recientes primero.</p>
        <!-- la lista tiene su propia barra: así la ficha del lote escogido queda a la vista, aunque haya cientos -->
        <div class="mes-lista-caja"><table class="mes-tabla">
          <thead><tr><th class="mes-col-lote">Lote</th><th>Producto</th><th class="n">Piezas</th><th>Estado</th></tr></thead>
          <tbody>
            <tr v-for="l in visibles" :key="l.id" :class="{ elegido: elegido === l.id }">
              <td><button type="button" class="mes-enlace" @click="elegir(l.id)">{{ l.id }}</button><small class="mes-dato">{{ fecha(l.cuando) }}</small></td>
              <td>{{ l.producto }}</td>
              <td class="n">{{ numero(l.buenas) }}<small class="mes-dato">{{ l.rechazadas === null ? 'rechazadas: sin dato' : numero(l.rechazadas) + ' rechaz.' }}</small></td>
              <td><span :class="['mes-estado', l.estado]">{{ nombreEstado(l.estado) }}</span><small v-if="l.en_proceso"> en proceso</small><span v-if="l.alerta_metal" class="mes-metal">Alerta: metal en el turno</span></td>
            </tr>
            <tr v-if="!visibles.length"><td colspan="4" class="mes-vacio">No hay lotes en este grupo.</td></tr>
          </tbody>
        </table></div>
      </section>

      <section v-if="d" ref="fichaLote" class="mes-panel mes-detalle">
        <div class="mes-titulo">
          <h2>{{ d.id }}</h2>
          <span :class="['mes-estado', d.estado]">{{ nombreEstado(d.estado) }}</span>
        </div>
        <p :class="['mes-despacho', d.despacho.puede ? 'bien' : 'mal']">
          {{ d.despacho.puede ? 'Se puede despachar' : 'No se puede despachar: ' + d.despacho.porque }}
        </p>
        <p v-if="d.falta_tina" class="mes-despacho mal">No se sabe de qué tina salió. Para liberarlo, primero hay que unirlo con su lote de tina en Producción → Leche y tina.</p>
        <p v-if="d.falta_prueba" class="mes-despacho mal">Para liberarlo, {{ d.falta_prueba }}. Las pruebas se anotan en Calidad → Pruebas del detector, con la hora en que se hicieron.</p>
        <dl class="mes-datos">
          <div><dt>Producto</dt><dd>{{ d.producto }}</dd></div>
          <div><dt>Orden</dt><dd>{{ d.orden || 'sin dato' }} · receta {{ d.receta || 'sin dato' }}</dd></div>
          <div><dt>Piezas</dt><dd>{{ numero(d.buenas) }} buenas · {{ numero(d.rechazadas) }} rechazadas</dd></div>
          <div><dt>Se produjo</dt><dd>{{ fecha(d.inicio) }} a {{ fecha(d.fin) }} ({{ duracion(d.inicio, d.fin) }})</dd></div>
          <div><dt>Vence</dt><dd>{{ d.vence ? diaCorto(d.vence) : 'sin fecha: no se puede despachar' }}</dd></div>
        </dl>

        <template v-if="d.motivos.length">
          <h3>Por qué retuvo el MES</h3>
          <ul class="mes-avisos">
            <li v-for="(m, i) in d.motivos" :key="i" class="grave"><strong>{{ m.regla }}.</strong> {{ m.texto }} <small>{{ m.turno }}</small></li>
          </ul>
        </template>

        <template v-if="d.papel && d.papel.length">
          <h3>Datos pasados de papel</h3>
          <p class="mes-nota">Este lote, o algo de lo que salió, tiene datos que no se anotaron en el momento.</p>
          <ul class="mes-avisos">
            <li v-for="(m, i) in d.papel" :key="i" :class="{ grave: m.tarde }"><strong v-if="m.tarde">Cargado tarde. </strong>{{ m.unidad }}: {{ m.que.toLowerCase() }}, {{ fecha(m.ocurrido) }} <small>hoja {{ m.numero }}, pasada el {{ fecha(m.cargado) }}</small></li>
          </ul>
        </template>

        <h3>Qué pasó en los turnos de este lote</h3>
        <p class="mes-nota">Son datos de todo el turno: no se sabe cuáles corresponden solo a este lote.</p>
        <ul class="mes-avisos">
          <li v-for="(a, i) in d.avisos" :key="i" :class="{ grave: a.grave }"><strong v-if="a.grave">Atención. </strong>{{ a.texto }} <small>{{ a.turno }}</small></li>
          <li v-if="!d.avisos.length">Sin datos de turno para este lote.</li>
        </ul>

        <div v-if="cambio" class="mes-cambio" role="alert">
          <span>Este lote cambió mientras lo veías. Revisa la historia antes de decidir.</span>
          <button type="button" class="mes-boton" @click="revisado">Ya lo revisé</button>
        </div>

        <template v-if="v.acciones.length">
          <h3>Decidir</h3>
          <label class="mes-campo">Motivo<textarea v-model="motivo" rows="2" maxlength="300" placeholder="Por qué se toma la decisión"></textarea></label>
          <div v-if="!confirmar" class="mes-botones">
            <button v-for="a in v.acciones" :key="a" type="button" :class="['mes-boton', a]" :disabled="!listoParaDecidir" @click="pedirDecision(a)">{{ verbo(a) }}</button>
          </div>
          <div v-else class="mes-confirmar" role="alert">
            <span>Destruir el lote {{ d.id }} no se puede deshacer.</span>
            <button type="button" class="mes-boton DESTRUIDO" :disabled="!listoParaDecidir" @click="decidir('DESTRUIDO')">Sí, destruir</button>
            <button type="button" class="mes-boton" @click="confirmar = null">Cancelar</button>
          </div>
        </template>
        <p v-else class="mes-nota">{{ d.estado === 'DESTRUIDO' ? 'El lote está destruido: no admite más decisiones.' : 'Tu rol no tiene decisiones disponibles sobre este lote.' }}</p>

        <template v-if="causas.length">
          <h3>Destino de piezas rechazadas</h3>
          <p v-if="!v.metal_separado" class="mes-nota">Hay un solo actuador: lo rechazado por bajo peso sale por el mismo lado que lo que tuvo metal. Por ahora solo se puede destruir.</p>
          <p v-if="d.solo_descarte" class="mes-nota">Este lote está retenido, destruido, devuelto o vencido: solo se ofrecen destinos que no vuelven a ser alimento.</p>
          <div class="mes-formulario">
            <label class="mes-campo">Causa
              <select v-model="dispo.causa" @change="dispo.destino = ''">
                <option value="">Escoge…</option>
                <option v-for="c in causas" :key="c" :value="c">{{ nombreCausa(c) }}</option>
              </select>
            </label>
            <label class="mes-campo">Destino
              <select v-model="dispo.destino" :disabled="!dispo.causa">
                <option value="">Escoge…</option>
                <option v-for="x in (v.destinos[dispo.causa] || [])" :key="x" :value="x">{{ nombreDestino(x) }}</option>
              </select>
            </label>
            <label class="mes-campo corto">Piezas<input v-model="dispo.piezas" type="number" min="0" step="1" /></label>
            <label class="mes-campo corto">Kilos<input v-model="dispo.kg" type="number" min="0" step="0.1" /></label>
            <label class="mes-campo corto">Valor recuperado ($)<input v-model="dispo.valor_recuperado" type="number" min="0" step="100" placeholder="no se sabe" /></label>
            <label class="mes-campo ancho">Motivo<input v-model="dispo.motivo" type="text" maxlength="300" /></label>
            <button type="button" class="mes-boton principal" :disabled="!dispo.causa || !dispo.destino || dispo.motivo.trim().length < 5 || esperando" @click="disponer">Registrar destino</button>
          </div>
        </template>

        <template v-if="d.disposiciones.length">
          <h3>Destinos registrados</h3>
          <table class="mes-tabla">
            <thead><tr><th>Cuándo</th><th>Quién</th><th>Causa y destino</th><th class="n">Cantidad</th><th>Motivo</th></tr></thead>
            <tbody>
              <tr v-for="(x, i) in d.disposiciones" :key="i">
                <td>{{ fecha(x.en) }}</td><td>{{ x.persona }}</td><td>{{ nombreCausa(x.causa) }} → {{ nombreDestino(x.destino) }}</td>
                <td class="n">{{ cantidad(x) }}</td><td>{{ x.motivo }}</td>
              </tr>
            </tbody>
          </table>
        </template>

        <h3>Historia de decisiones</h3>
        <table class="mes-tabla">
          <thead><tr><th>Cuándo</th><th>Quién</th><th>Quedó</th><th>Motivo</th></tr></thead>
          <tbody>
            <tr v-for="(h, i) in d.historia" :key="i">
              <td>{{ fecha(h.en) }}</td><td>{{ h.automatica ? 'MES (automático)' : h.persona }}</td>
              <td>{{ nombreEstado(h.estado) }}</td><td>{{ h.motivo || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </section>
      <section v-else class="mes-panel mes-detalle mes-vacio">Escoge un lote de la lista.</section>
    </div>
  </div>
</template>

<script>
export default {
  data () {
    // el panel exige que el script empiece por «export default»: nada puede declararse antes
    return {
      v: this.vistaVacia(), aviso: null, usuario: '', clave: '', elegido: null, base: null, motivo: '', confirmar: null,
      dispo: this.sinDisposicion(), filtro: 'TODOS', esperando: false, reloj: null, pestana: 'hoy', peso: null, forma: null,
      rd: null, diaElegido: null, fAccion: { texto: '' }, descartando: null, notaAccion: '',
      verificaciones: null, prueba: { equipo: '', resultado: '', hecha_en: '', nota: '' }, confirmarFalla: false,
      tiempos: null, loteT: null, referencia: null, editando: null, causaNueva: '', detalleNuevo: '', explicacion: '',
      produccion: null, rastreo: null, buscado: null, baseR: undefined, motivoR: '', confirmarR: false, confirmarReceta: '', aSimular: '',
      fLeche: {}, fInsumo: { material: '' }, fTina: { producto: 'Q1', silos: {}, litros: {}, insumos: {}, cantidades: {} }, fQueso: {}, horaPaso: {}, enlace: {}, fDespacho: {}, fDevolucion: {}, fCorr: {}, fMuestra: {}, fCrema: {}, fValores: {}, fE17: {}, fLimpieza: { equipo: '', resultado: '' },
      depositos: null, fSuero: {}, fTemp: {}, fASilo: {}, fCamara: {}, informes: null, informe: null, pdfUrl: null, pdfListo: null, pdfMes: null, armandoPdf: false, programa: null, revisandoPrograma: false, delPrograma: '', abiertoCierre: false, confirmarCierre: false, cerrando: false, fCierre: { observacion: '' }, pdfCierre: null, ri: null, preparandoTableros: false,
      rav: null, avisoAbierto: null, obsAprobar: '', huellaVista: null, con: null, rm: null, mesElegido: null,
      pd: null, pr: null, confirmoEnvio: false, porRetirar: null, reenvio: null, confirmoReenvio: false,
      perdido: null, confirmoPerdido: false, motivoPerdido: '',
      fOrden: { producto: 'Q1', lotes: 1, prueba: false, piezas: 20, inicio: '', fin: '', urgente: false, nota: '' }, fParo: { tipo: '', duracion_min: '', inicio: '', motivo: '' }, fSol: { motivo: '' },
      bajarAlLote: false,
      rc: null, loteC: null, bajarAlCosto: false, fPrecio: { concepto: '', valor: '', calidad_dato: '', fuente: '' },
      hojaPapel: null, rp: null, fHoja: { numero: '', motivo: '', detalle: '', escrita_por: '' },
      gruposVenta: [{ id: 'disponible', nombre: 'Disponible para vender' }, { id: 'despachado', nombre: 'Ya despachado completo' }, { id: 'pendiente', nombre: 'Esperando revisión de Calidad' },
        { id: 'retenido', nombre: 'Retenido o vencido' }, { id: 'desviado', nombre: 'Destruido, reprocesado u otro destino' }],
      signos: { bien: ['✔', 'Bien:'], ojo: ['⚠', 'Ojo:'], no: ['✖', 'Impide:'] },
      destinosSuero: [{ id: 'PORCICULTORES', nombre: 'Porcicultores, sin enfriar' }, { id: 'ENFRIADO', nombre: 'Venta, enfriado' }, { id: 'OTRO', nombre: 'Otro destino' }],
      camposLeche: [{ id: 'litros', nombre: 'Litros', paso: 10 }, { id: 'temperatura_c', nombre: 'Temperatura (°C)', paso: 0.1 },
        { id: 'acidez_pct', nombre: 'Acidez (%)', paso: 0.01 }, { id: 'densidad', nombre: 'Densidad', paso: 0.001 },
        { id: 'grasa_pct', nombre: 'Grasa (%)', paso: 0.1 }, { id: 'proteina_pct', nombre: 'Proteína (%)', paso: 0.1 }],
      materiales: [{ id: 'CULTIVO_MESOFILO', nombre: 'Cultivo mesófilo', medida: 'L' }, { id: 'CULTIVO_TERMOFILO', nombre: 'Cultivo termófilo', medida: 'L' },
        { id: 'CACL2', nombre: 'Cloruro de calcio', medida: 'g' }, { id: 'CUAJO', nombre: 'Cuajo', medida: 'mL' }, { id: 'CREMA', nombre: 'Crema 40 %', medida: 'kg' },
        { id: 'SAL', nombre: 'Sal', medida: 'kg' }],
      // el orden es el mismo en las barras, la leyenda y las tablas; los colores se validaron en ese orden
      partes: [{ id: 'ideal', nombre: 'Tiempo ideal', corto: 'Ideal' }, { id: 'paro_no_programado', nombre: 'Paro no programado', corto: 'Paro no prog.' },
        { id: 'paro_programado', nombre: 'Paro programado', corto: 'Paro prog.' }, { id: 'sin_programa', nombre: 'Parada sin orden', corto: 'Sin orden' },
        { id: 'marcha_lenta', nombre: 'Marcha lenta', corto: 'Lenta' }, { id: 'sin_datos', nombre: 'Sin datos', corto: 'Sin datos' }],
      camposPartida: [{ id: 'masa_kg', nombre: 'Queso del lote (kg)', paso: 0.1 }, { id: 'precio_kg', nombre: 'Precio por kilo ($)', paso: 100 },
        { id: 'empaque_pct', nombre: 'Empaque (% del precio)', paso: 0.5 }, { id: 'media_g', nombre: 'Promedio (g)', paso: 0.5 },
        { id: 'desviacion_g', nombre: 'Variación (g)', paso: 0.5 }, { id: 'limite_g', nombre: 'Rechazo bajo (g)', paso: 1 },
        { id: 'recupera_pct', nombre: 'Se recupera de una rechazada (%)', paso: 5 }],
      camposOpcion: [{ id: 'otra_media_g', nombre: 'Promedio (g)', paso: 0.5 }, { id: 'otra_desviacion_g', nombre: 'Variación (g)', paso: 0.5 },
        { id: 'otra_limite_g', nombre: 'Rechazo bajo (g)', paso: 1 }],
      filtros: [{ id: 'TODOS', nombre: 'Todos' }, { id: 'PENDIENTE', nombre: 'Pendientes' }, { id: 'RETENIDO', nombre: 'Retenidos' }, { id: 'LIBERADOS', nombre: 'Liberados' }]
    }
  },
  computed: {
    d () { return this.v.detalle && this.v.detalle.id === this.elegido ? this.v.detalle : null },
    // cinco secciones según lo que se hace; cada una con sus páginas
    secciones () {
      const peso = this.v.sesion && this.v.sesion.ve_peso ? [{ id: 'peso', nombre: 'Peso y plata' }] : []
      return [
        { id: 'hoy', nombre: 'Hoy', lema: 'La hoja de la reunión de inicio de turno', paginas: [{ id: 'hoy', nombre: 'Hoy' }] },
        { id: 'calidad', nombre: 'Calidad', paginas: [{ id: 'lotes', nombre: 'Lotes' }, { id: 'pruebas', nombre: 'Pruebas del detector' }, ...peso] },
        { id: 'produccion', nombre: 'Producción', paginas: [{ id: 'produccion', nombre: 'Leche y tina' }, { id: 'depositos', nombre: 'Silos y cámaras' }, { id: 'tiempos', nombre: 'Tiempos' }, { id: 'pedidos', nombre: 'Órdenes y paros' }, { id: 'papel', nombre: 'Hojas de papel' }] },
        { id: 'trazabilidad', nombre: 'Trazabilidad', lema: 'De qué salió cada lote, a dónde fue y a quién se entregó', paginas: [{ id: 'rastreo', nombre: 'Rastreo y despacho' }] },
        { id: 'informes', nombre: 'Informes', lema: 'Lo que pasó en cada turno, con su PDF', paginas: [{ id: 'informes', nombre: 'Informes de turno' }, { id: 'mensual', nombre: 'Informe del mes' }, ...(this.v.sesion && this.v.sesion.ve_peso ? [{ id: 'costos', nombre: 'Costo por lote' }] : []), { id: 'indicadores', nombre: 'Indicadores' }, { id: 'avisos', nombre: 'Avisos y correos' }, { id: 'conexion', nombre: 'Conexión con el SCADA' }] }
      ]
    },
    cierreListo () {
      const c = this.rm && this.rm.cierre
      return !!c && c.puede && !this.esperando && (!c.observacion_minima || this.fCierre.observacion.trim().length >= c.observacion_minima)
    },
    textoBotonCierre () {
      const c = this.rm && this.rm.cierre
      if (!c) return ''
      if (c.cierres.length) return 'Volver a cerrar el mes…'
      return c.ensayo ? 'Cerrar el mes (de ensayo)…' : 'Cerrar el mes…'
    },
    gruposDeFichas () {
      const lista = (this.ri && this.ri.fichas) || []
      return [...new Set(lista.map((f) => f.grupo))].map((nombre) => ({ nombre, lista: lista.filter((f) => f.grupo === nombre) }))
    },
    seccion () { return this.secciones.find((x) => x.paginas.some((p) => p.id === this.pestana)) || this.secciones[0] },
    porDecidir () { return this.v.lotes.filter((l) => l.estado === 'RETENIDO' || l.estado === 'PENDIENTE').length },
    textoRoles () {
      const nombres = { JQ: 'Jefe de quesería', OP: 'Operación', CA: 'Calidad', MT: 'Mantenimiento', CO: 'Costos', VP: 'Ventas y planeación', GE: 'Gerencia' }
      return ((this.v.sesion && this.v.sesion.roles) || []).map((x) => nombres[x] || x).join(' · ')
    },
    textoCambioOee () {
      const a = this.rd.anterior, hoy = this.rd.indicadores.oee
      if (!a || a.oee === null || hoy === null) return 'sin un día anterior para comparar'
      const puntos = Math.round((hoy - a.oee) * 1000) / 10
      if (puntos === 0) return 'igual que el ' + this.diaBreve(a.dia)
      return (puntos > 0 ? '▲ sube ' : '▼ baja ') + this.coma(Math.abs(puntos)) + (Math.abs(puntos) === 1 ? ' punto frente al ' : ' puntos frente al ') + this.diaBreve(a.dia)
    },
    factoresDia () {
      const i = this.rd.indicadores
      return [['Disponibilidad', i.disponibilidad], ['Rendimiento', i.rendimiento], ['Calidad', i.calidad]]
        .map(([nombre, valor]) => ({ nombre, valor, ancho: (valor === null ? 0 : Math.max(0, Math.min(1, valor)) * 100) + '%' }))
    },
    accionLista () { const f = this.fAccion; return !this.esperando && (f.texto || '').trim().length >= 5 && !!f.responsable && !!f.para },
    visibles () { return this.v.lotes.filter((l) => this.entra(l, this.filtro)) },
    causas () { return Object.keys(this.v.destinos || {}) },
    esCalidad () { return !!this.v.sesion && this.v.sesion.roles.includes('CA') },
    dt () { return this.tiempos && this.tiempos.detalle && this.tiempos.detalle.id === this.loteT ? this.tiempos.detalle : null },
    di () { return this.informes && this.informes.detalle && this.informes.detalle.id === this.informe ? this.informes.detalle : null },
    factoresMes () {
      const i = this.rm.produccion.mes
      return [['Disponibilidad', i.disponibilidad], ['Rendimiento', i.rendimiento], ['Calidad', i.calidad]]
        .map(([nombre, valor]) => ({ nombre, valor, ancho: (valor === null ? 0 : Math.max(0, Math.min(1, valor)) * 100) + '%' }))
    },
    // como en el SCADA: lo normal va en gris; solo lo que pide atención cambia de color, con signo y palabras
    chipScada () {
      const e = this.v.enlace || {}
      // con el envío encendido se dice en todas las páginas
      if (e.envio) return { texto: 'Envío al SCADA ENCENDIDO', ojo: true, signo: '⚠' }
      const x = e.broker === 'sin_broker' ? { texto: 'Sin broker', ojo: true }
        : e.broker !== 'conectado' ? { texto: 'Conectando con el broker…', ojo: false }
          : e.scada === 'conectado' ? { texto: 'SCADA conectado', ojo: false }
            : e.scada === 'apagado' ? { texto: 'SCADA apagado', ojo: true }
              : { texto: 'Broker conectado, SCADA sin señal', ojo: true }
      if (e.otro_mes) return { texto: x.texto + ' · otro MES visto', ojo: true, signo: '⚠' }
      return { ...x, signo: x.ojo ? '⚠' : '●' }
    },
    dc () { return this.rc && this.rc.detalle && this.rc.detalle.id === this.loteC ? this.rc.detalle : null },
    gruposValor () {
      const v = this.dc.cuenta.vale
      return [
        { id: 'vendible', nombre: 'Liberado por Calidad', texto: 'valen', ...v.vendible },
        { id: 'esperando', nombre: 'Esperando a Calidad', texto: 'valdrían', ...v.esperando },
        { id: 'perdido', nombre: 'No se vende a precio pleno', texto: 'habrían valido', ...v.perdido, porque: v.perdido.porque.join(', ') }
      ].filter((g) => g.lotes > 0)
    },
    precioElegido () { return (this.rc && this.rc.precios.find((x) => x.concepto === this.fPrecio.concepto)) || null },
    precioListo () { const f = this.fPrecio; return !this.esperando && !!f.concepto && this.hay(f.valor) && Number(f.valor) > 0 && !!f.calidad_dato && f.fuente.trim().length >= 5 },
    siVacia () { return this.hojaPapel ? 'la que dice la hoja' : 'vacío = ahora' },
    hojaLista () { const f = this.fHoja; return !this.esperando && !!f.numero.trim() && !!f.motivo && f.escrita_por.trim().length >= 3 && (f.motivo !== 'OTRO' || f.detalle.trim().length >= 5) },
    productoOrden () { return (this.pd && this.pd.productos.find((x) => x.id === this.fOrden.producto)) || null },
    apruebaTurnos () { return !!this.v.sesion && this.v.sesion.roles.includes('JQ') },
    firmaVigente () { return this.di && this.di.revision ? this.di.revision.aprobaciones.filter((a) => a.vigente) : [] },
    firmasAnteriores () { return this.di && this.di.revision ? this.di.revision.aprobaciones.filter((a) => !a.vigente) : [] },
    // se firma la versión que la persona estaba mirando: si llega otra, tiene que decir que ya la revisó
    cambioInforme () { return !!this.di && !!this.di.revision && !!this.huellaVista && this.huellaVista.id === this.di.id && this.huellaVista.huella !== this.di.revision.huella },
    aprobacionLista () {
      const r = this.di && this.di.revision
      return !!r && r.se_puede && !!this.huellaVista && !this.cambioInforme && !this.esperando && this.obsAprobar.trim().length >= r.observacion_minima
    },
    causaLista () { return !!this.causaNueva && (this.causaNueva !== 'OTRA' || this.detalleNuevo.trim().length >= 5) && !this.esperando },
    pruebaLista () {
      const p = this.prueba
      return !!p.equipo && !!p.resultado && !!p.hecha_en && (p.resultado !== 'NO_CONFORME' || p.nota.trim().length >= 5) && !this.esperando
    },
    // alguien (o el MES) decidió algo después de lo que esta persona revisó
    cambio () { return !!this.d && this.base !== null && this.d.visto !== this.base },
    listoParaDecidir () { return this.motivo.trim().length >= 5 && !this.cambio && !this.esperando },
    puede () { return (this.v.sesion && this.v.sesion.puede) || {} },
    leches () { return this.produccion ? this.produccion.partidas.filter((x) => x.material === 'LECHE') : [] },
    insumos () { return this.produccion ? this.produccion.partidas.filter((x) => x.material !== 'LECHE') : [] },
    // la leche que está en un silo se saca del silo; aquí queda la que no pasó por ninguno anotado
    lechesUsables () { return this.leches.filter((x) => !x.silo && !x.impedimento && x.queda > 0) },
    silosUsables () { return this.produccion ? this.produccion.silos.filter((x) => !x.bloqueo && x.litros > 0.5) : [] },
    silosBloqueados () { return this.produccion ? this.produccion.silos.filter((x) => x.bloqueo) : [] },
    lecheRetenidaElegida () { return !!this.depositos && this.depositos.leche_sin_silo.some((x) => x.id === this.fASilo.partida && x.impedimento) },
    // los que no están en cámara y los que ya están, para moverlos
    paraCamara () {
      if (!this.depositos) return []
      return [...this.depositos.sin_camara.map((x) => ({ id: x.id, producto: x.producto, donde: 'sin cámara' })),
        ...this.depositos.camaras.flatMap((c) => c.lotes.map((x) => ({ id: x.id, producto: x.producto, donde: 'en ' + c.id })))]
    },
    recetaTina () { return (this.produccion && this.produccion.recetas.find((r) => r.producto === this.fTina.producto)) || null },
    materialesDeTina () { return this.recetaTina ? this.recetaTina.ingredientes.filter((i) => i.momento === 'INICIO') : [] },
    litrosTina () {
      return this.lechesUsables.reduce((s, x) => s + (Number(this.fTina.litros[x.id]) || 0), 0) + this.silosUsables.reduce((s, x) => s + (Number(this.fTina.silos[x.id]) || 0), 0)
    },
    lecheLista () {
      const f = this.fLeche
      return !this.esperando && !!(f.ruta || '').trim() && this.camposLeche.every((c) => this.hay(f[c.id])) && !!f.alcohol && !!f.antibioticos && !!f.adulteracion
    },
    insumoListo () { const f = this.fInsumo; return !this.esperando && !!f.material && this.hay(f.cantidad) && !!(f.lote_proveedor || '').trim() && !!f.vence },
    tinaLista () {
      return !this.esperando && this.litrosTina > 0 && this.materialesDeTina.every((m) => !!this.fTina.insumos[m.material] && this.hay(this.fTina.cantidades[m.material])) &&
        this.hay(this.fTina.pasteurizacion_c) && this.hay(this.fTina.pasteurizacion_s)
    },
    limpiezaLista () { const f = this.fLimpieza; return !this.esperando && !!f.equipo && !!f.inicio && !!f.fin && !!f.resultado },
    devolucionLista () { const f = this.fDevolucion; return !this.esperando && !!f.causa && this.hay(f.piezas) && (f.motivo || '').trim().length >= 5 },
    despachoListo () { const f = this.fDespacho; return !this.esperando && !!(f.cliente || '').trim() && !!(f.remision || '').trim() && this.hay(f.piezas) },
    simulables () { return this.produccion ? this.produccion.sin_tina.filter((x) => x.origen === 'SIMULADO' && x.inicio && x.producto !== 'Q3') : [] },
    r () { const x = this.rastreo && this.rastreo.resultado; return x && x.unidad.id === this.buscado ? x : null },
    bloques () {
      if (!this.r) return []
      return [{ id: 'esto', titulo: '', filas: [this.r.unidad], vacio: '' },
        { id: 'atras', titulo: 'De qué salió', filas: this.r.atras, vacio: 'No hay nada anotado antes de esto.' },
        { id: 'adelante', titulo: 'A dónde fue', filas: this.r.adelante, vacio: 'No hay nada anotado después de esto.' }]
    },
    grupos () {
      const nombres = { LOTE_PRODUCTO: 'Lotes empacados', LOTE_MATERIAL: 'Lotes de tina', PARTIDA: 'Leche e insumos', CAJA: 'Cajas' }
      return Object.entries(nombres).map(([tipo, nombre]) => ({ tipo, nombre, unidades: (this.rastreo ? this.rastreo.unidades : []).filter((u) => u.tipo === tipo) })).filter((g) => g.unidades.length)
    },
    cambioR () { return !!this.r && this.baseR !== undefined && this.rastreo.visto !== this.baseR },
    decisionRLista () { return this.motivoR.trim().length >= 5 && !this.cambioR && !this.esperando },
    corrige () { return !!this.v.sesion && this.v.sesion.roles.some((x) => x === 'CA' || x === 'JQ') },
    itemCorr () { return (this.r && this.fCorr.id && this.rastreo.corregibles.find((x) => x.id === this.fCorr.id)) || null },
    pideCantidad () { const o = this.itemCorr && this.itemCorr.entrada === 'partida' && (this.itemCorr.opciones || []).find((x) => x.id === this.fCorr.valor.partida); return (o && o.pide) || null },
    correccionLista () {
      const i = this.itemCorr, f = this.fCorr
      if (!i || this.esperando || i.actual !== f.antes || (f.motivo || '').trim().length < 10) return false
      if (i.entrada === 'ninguna') return true
      if (i.entrada === 'despacho') return !!(f.valor.cliente || '').trim() && !!(f.valor.remision || '').trim() && this.hay(f.valor.piezas)
      if (i.entrada === 'partida') return !!f.valor.partida && (!this.pideCantidad || this.hay(f.valor.cantidad))
      return this.hay(f.valor)
    }
  },
  watch: {
    // si cambia el formulario, lo que se había revisado ya no vale
    fOrden: { deep: true, handler () { if (this.pr && this.pr.tipo === 'orden') this.pr = null } },
    fParo: { deep: true, handler () { if (this.pr && this.pr.tipo === 'paro') this.pr = null } },
    fSol: { deep: true, handler () { if (this.pr && this.pr.tipo === 'solicitud') this.pr = null } },
    // lo que salió bien se quita solo; un «no» se queda hasta que la persona lo cierre
    aviso (a) {
      clearTimeout(this.relojAviso)
      if (a && a.bien) this.relojAviso = setTimeout(() => { this.aviso = null }, 8000)
    },
    msg (m) {
      const n = m && m.payload
      if (!n || !n.entorno) return
      if (n.accion !== 'refrescar') this.esperando = false
      if (n.accion === 'pdf_mes') this.armandoPdf = false
      if (n.accion === 'preparar_tableros') this.preparandoTableros = false
      if (n.accion === 'programa_b2mml') { this.revisandoPrograma = false; this.programa = n.programa || null }
      // si el cierre no pasó (cambiaron las cifras, falta el motivo), el formulario queda como estaba para corregir
      if (n.accion === 'cerrar_mes') { this.cerrando = false; this.confirmarCierre = false; if (n.hecho) { this.soltarCierre(); this.soltarPdfMes() } }
      if (n.pdf_cierre) { this.soltarPdfCierre(); this.pdfCierre = { mes: n.pdf_cierre.mes, version: n.pdf_cierre.version, nombre: n.pdf_cierre.nombre, url: this.direccionPdf(n.pdf_cierre.base64) } }
      if (n.indicadores) this.ri = n.indicadores
      if (n.pdf_mes) { this.soltarPdfMes(); this.pdfMes = { mes: n.pdf_mes.mes, nombre: n.pdf_mes.nombre, bytes: n.pdf_mes.bytes, url: this.direccionPdf(n.pdf_mes.base64) } }
      this.v = n
      if (n.aviso) this.aviso = n.aviso
      if (n.hoy) this.rd = n.hoy
      // al entrar (o al volver a conectarse) la primera página es «Hoy»
      if (n.sesion && this.pestana === 'hoy' && !this.rd && (n.accion === 'entrar' || n.accion === 'cargar')) this.pedir('hoy', { dia: this.diaElegido }, false)
      if (!n.sesion) { this.olvidar(); this.rd = null; this.diaElegido = null; this.pestana = 'hoy'; this.peso = null; this.forma = null; this.verificaciones = null; this.sinPrueba(); this.sinTiempos(); this.sinProduccion(); return }
      if (n.verificaciones) this.verificaciones = n.verificaciones
      if (n.produccion) this.produccion = n.produccion
      if (n.depositos) this.depositos = n.depositos
      if (n.pdf) this.prepararPdf(n.pdf)
      if (n.avisos) this.rav = n.avisos
      if (n.conexion) this.con = n.conexion
      if (n.pedidos) this.pd = n.pedidos
      if (n.papel) this.rp = n.papel
      if (n.costos) {
        this.rc = n.costos
        // al escoger un lote, su cuenta aparece más abajo: se lleva la vista hasta ella
        if (this.bajarAlCosto && n.costos.detalle) { this.bajarAlCosto = false; this.$nextTick(() => { if (this.$refs.detalleCosto) this.$refs.detalleCosto.scrollIntoView() }) }
      }
      // el servidor solo la manda al abrirla o al seguirla
      if (n.hoja) { this.hojaPapel = n.hoja; this.fHoja = { numero: '', motivo: '', detalle: '', escrita_por: '' } }
      if (n.previa) {
        this.pr = n.previa
        this.$nextTick(() => { if (this.$refs.cancelarPedido) this.$refs.cancelarPedido.focus() })
      }
      if (n.mensual) { this.rm = n.mensual; this.mesElegido = n.mensual.mes }
      if (n.archivo) this.guardarArchivo(n.archivo)
      if (n.informes) {
        this.informes = n.informes
        const d = this.di
        if (d && d.revision && (!this.huellaVista || this.huellaVista.id !== d.id)) this.huellaVista = { id: d.id, huella: d.revision.huella }
        // al escoger un turno de la lista, su informe aparece más abajo: se lleva la vista hasta él
        if (n.accion === 'informes' && this.bajarAlInforme && this.di) { this.bajarAlInforme = false; this.$nextTick(() => { if (this.$refs.informe) this.$refs.informe.scrollIntoView() }) }
      }
      if (n.rastreo) {
        this.rastreo = n.rastreo
        const decidido = n.accion === 'decidir' && n.aviso && n.aviso.bien
        if (n.rastreo.resultado && n.rastreo.resultado.unidad.id === this.buscado && (this.baseR === undefined || decidido)) {
          this.baseR = n.rastreo.visto
          if (decidido) { this.motivoR = ''; this.confirmarR = false }
        }
      }
      // se limpia el formulario solo si de verdad se guardó
      if (n.hecho) {
        if (n.accion === 'precio_nuevo') this.fPrecio = { concepto: '', valor: '', calidad_dato: '', fuente: '' }
        if (n.accion === 'accion') this.fAccion = { texto: '' }
        if (n.accion === 'cerrar_accion') { this.descartando = null; this.notaAccion = '' }
        if (n.accion === 'aprobar_turno') this.obsAprobar = ''
        if (n.accion === 'envio_encender' || n.accion === 'envio_apagar') this.confirmoEnvio = false
        if (n.accion.startsWith('pedido_')) { this.pr = null; this.porRetirar = null; this.reenvio = null; this.confirmoReenvio = false; this.perdido = null }
        if (n.accion === 'pedido_orden') { this.fOrden = { ...this.fOrden, inicio: '', fin: '', urgente: false, nota: '' }; this.delPrograma = '' }
        if (n.accion === 'pedido_paro') this.fParo = { tipo: '', duracion_min: '', inicio: '', motivo: '' }
        if (n.accion === 'pedido_solicitud') this.fSol = { motivo: '' }
        if (n.accion === 'recibir') this.fLeche = {}
        if (n.accion === 'insumo') this.fInsumo = { material: '' }
        if (n.accion === 'tina') this.fTina = { producto: this.fTina.producto, silos: {}, litros: {}, insumos: {}, cantidades: {} }
        if (n.accion === 'suero') { this.fSuero = {}; this.horaPaso = {} }
        if (n.accion === 'temperatura') this.fTemp = {}
        if (n.accion === 'a_silo') this.fASilo = {}
        if (n.accion === 'a_camara') this.fCamara = {}
        if (n.accion === 'muestra') { this.fMuestra = {}; this.horaPaso = {} }
        if (n.accion === 'ingrediente') { this.fCrema = {}; this.horaPaso = {} }
        if (n.accion === 'empacar') this.fE17 = {}
        if (n.accion === 'limpieza') this.fLimpieza = { equipo: '', resultado: '' }
        if (n.accion === 'paso') { this.horaPaso = {}; this.fValores = {} }
        if (n.accion === 'queso') { this.fQueso = {}; this.horaPaso = {} }
        if (n.accion === 'enlazar') { this.enlace = {}; this.horaPaso = {} }
        if (n.accion === 'aprobar_receta') this.confirmarReceta = ''
        if (n.accion === 'despachar' || n.accion === 'devolver') this.sinDespacho()
        if (n.accion === 'simular') this.aSimular = ''
        if (n.accion === 'corregir') {
          this.fCorr = {}
          // lo que se retuvo al corregir lo hizo esta misma persona: no es «cambió mientras lo veías»
          if (n.rastreo) this.baseR = n.rastreo.visto
        }
      }
      if (n.tiempos) this.tiempos = n.tiempos
      if (n.accion === 'clasificar' && n.aviso && n.aviso.bien) { this.editando = null; this.causaNueva = ''; this.detalleNuevo = '' }
      if (n.accion === 'explicar' && n.aviso && n.aviso.bien) this.explicacion = ''
      if (n.accion === 'verificar' && n.aviso && n.aviso.bien) this.sinPrueba()
      if (n.peso) { this.peso = n.peso; this.forma = { ...n.peso.entrada } }
      if (n.detalle && n.detalle.id === this.elegido) {
        // en pantallas angostas la ficha queda debajo de la lista: se lleva la vista hasta ella
        if (this.bajarAlLote && window.matchMedia('(max-width: 900px)').matches) this.$nextTick(() => { if (this.$refs.fichaLote) this.$refs.fichaLote.scrollIntoView() })
        this.bajarAlLote = false
        const propia = n.aviso && n.aviso.bien && (n.accion === 'decidir' || n.accion === 'disponer')
        if (this.base === null || propia) this.base = n.detalle.visto
        if (propia && n.accion === 'decidir') { this.motivo = ''; this.confirmar = null }
        if (propia && n.accion === 'disponer') this.dispo = this.sinDisposicion()
      }
    }
  },
  mounted () {
    // en «Órdenes y paros» las respuestas del SCADA deben verse pronto; tampoco cuenta como actividad
    this.relojPedidos = setInterval(() => { if (this.v.sesion && this.pestana === 'pedidos' && !this.esperando) this.pedir('refrescar', { vista: 'pedidos' }, false) }, 3000)
    this.$socket.on('connect', this.cargar)
    this.cargar()
    // cada 10 s se ve lo que hicieron otros; este refresco NO cuenta como actividad de la sesión
    this.reloj = setInterval(() => {
      if (this.v.sesion && !this.esperando) this.pedir('refrescar', { unidad: this.elegido, vista: this.pestana, lote: this.loteT, referencia: this.referencia, buscado: this.buscado, informe: this.informe, dia: this.diaElegido, mes: this.mesElegido, costo_lote: this.loteC }, false)
    }, 10000)
  },
  unmounted () {
    clearInterval(this.relojPedidos)
    clearInterval(this.reloj)
    clearTimeout(this.relojAviso)
    this.$socket.off('connect', this.cargar)
  },
  methods: {
    pedir (accion, datos = {}, espera = true) {
      if (espera) this.esperando = true
      this.send({ payload: { accion, ...datos, ...(this.hojaPapel ? { hoja: this.hojaPapel.id } : {}) } })
    },
    cargar () { this.pedir('cargar', {}, false) },
    vistaVacia () { return { entorno: null, sesion: null, lotes: [], detalle: null, acciones: [], destinos: {} } },
    sinDisposicion () { return { causa: '', destino: '', piezas: '', kg: '', valor_recuperado: '', motivo: '' } },
    olvidar () { this.elegido = null; this.base = null; this.motivo = ''; this.confirmar = null; this.dispo = this.sinDisposicion(); this.esperando = false },
    entrar () {
      if (!this.usuario.trim() || !this.clave) return
      this.aviso = null
      this.pedir('entrar', { usuario: this.usuario, clave: this.clave })
      this.clave = ''
    },
    salir () {
      this.pedir('salir'); this.v = { ...this.vistaVacia(), entorno: this.v.entorno }; this.usuario = ''; this.olvidar()
      this.pestana = 'hoy'; this.rd = null; this.diaElegido = null; this.fAccion = { texto: '' }; this.descartando = null
      this.peso = null; this.forma = null; this.verificaciones = null; this.sinPrueba(); this.sinTiempos(); this.sinProduccion()
    },
    prepararTableros () { this.aviso = null; this.preparandoTableros = true; this.pedir('preparar_tableros', { vista: 'indicadores' }) },
    verCosto (id) { this.loteC = id; this.aviso = null; this.bajarAlCosto = true; this.pedir('costos', { costo_lote: id }) },
    registrarPrecio () { this.aviso = null; this.pedir('precio_nuevo', { datos: { ...this.fPrecio }, vista: 'costos', costo_lote: this.loteC }) },
    // la plata de esta página: exacta si es poca (un precio por litro) y a miles si es mucha (es una estimación)
    plata (x) { const r = Math.abs(x) >= 100000 ? Math.round(x / 1000) * 1000 : Math.round(x); return (r < 0 ? '−$' : '$') + Math.abs(r).toLocaleString('es-CO') },
    conSignoKg (x) { return (x >= 0.05 ? '+' : x <= -0.05 ? '−' : '') + this.uno(Math.abs(x)) + ' kg' },
    claseDato (x) { return { MEDIDA: 'Medido', ESTANDAR: 'Estándar', SUPUESTA: 'Supuesto' }[x] || x },
    textoValor (x) {
      if (x.unidad.startsWith('fracción')) return this.coma(Math.round(x.valor * 1000) / 10) + ' %'
      return (x.unidad.startsWith('$') ? '$' + this.numero(x.valor) + x.unidad.slice(1) : this.numero(x.valor) + ' ' + x.unidad)
    },
    textoPrecio (concepto) {
      const x = this.dc.cuenta.precios.find((p) => p.concepto === concepto)
      return x ? this.textoValor(x) + ' · ' + this.claseDato(x.calidad_dato).toLowerCase() + ' · versión ' + x.version : '—'
    },
    terminarHoja () {
      const numero = this.hojaPapel.numero
      this.hojaPapel = null
      this.ir(this.pestana)
      this.aviso = { texto: 'Terminaste la hoja ' + numero + '. Lo que anotes ahora ya no queda marcado', bien: true }
    },
    // en «Leche y tina», la hora vale para los pasos, las muestras, la crema o la sal, el suero y, pasando una hoja, todo lo demás
    pideHora (t) {
      if (t.en_curso || t.siguiente || (t.cortado && (!t.suero || t.suero.sin_analisis))) return true
      // el queso y unir con el empacado toman la hora de ahora, menos cuando vienen de una hoja
      return !!this.hojaPapel && ((t.cortado && t.queso_kg === null) || this.paraUnir(t).length > 0)
    },
    papelDe (id) { return ((this.rastreo && this.rastreo.papel) || []).filter((m) => m.unidad === id) },
    sinProduccion () {
      this.rc = null; this.loteC = null; this.fPrecio = { concepto: '', valor: '', calidad_dato: '', fuente: '' }
      this.hojaPapel = null; this.rp = null; this.fHoja = { numero: '', motivo: '', detalle: '', escrita_por: '' }
      this.produccion = null; this.rastreo = null; this.buscado = null; this.baseR = undefined; this.motivoR = ''; this.confirmarR = false
      this.confirmarReceta = ''; this.aSimular = ''; this.fLeche = {}; this.fInsumo = { material: '' }; this.fTina = { producto: 'Q1', silos: {}, litros: {}, insumos: {}, cantidades: {} }
      this.depositos = null; this.fSuero = {}; this.fTemp = {}; this.fASilo = {}; this.fCamara = {}; this.informes = null; this.informe = null; this.soltarPdf(); this.soltarPdfMes(); this.soltarCierre(); this.soltarPdfCierre(); this.armandoPdf = false; this.programa = null; this.revisandoPrograma = false; this.delPrograma = ''; this.ri = null; this.preparandoTableros = false
      this.rav = null; this.avisoAbierto = null; this.obsAprobar = ''; this.huellaVista = null; this.con = null; this.rm = null; this.mesElegido = null
      this.pd = null; this.pr = null; this.confirmoEnvio = false; this.porRetirar = null; this.reenvio = null; this.perdido = null
      this.fMuestra = {}; this.fCrema = {}; this.fValores = {}; this.fE17 = {}; this.fLimpieza = { equipo: '', resultado: '' }
      this.fQueso = {}; this.horaPaso = {}; this.enlace = {}; this.fCorr = {}; this.sinDespacho()
    },
    // se guarda lo que la persona estaba viendo: si cambia antes de guardar, no se corrige a ciegas
    elegirCorreccion (id) {
      this.aviso = null
      const i = this.rastreo.corregibles.find((x) => x.id === id)
      if (!i) { this.fCorr = {}; return }
      const valor = i.entrada === 'partida' ? {} : (i.valor && typeof i.valor === 'object' ? { ...i.valor } : (i.valor === undefined ? null : i.valor))
      this.fCorr = { id, antes: i.actual, valor, motivo: '' }
    },
    guardarCorreccion () { this.hacer('corregir', { unidad: this.buscado, item: this.fCorr.id, antes: this.fCorr.antes, valor: this.fCorr.valor, motivo: this.fCorr.motivo }) },
    sinDespacho () { this.fDespacho = {}; this.fDevolucion = {} },
    hay (x) { return x !== undefined && x !== null && x !== '' },
    // todo lo que se anota viaja en «datos»; quién lo anota lo pone el servidor según la sesión
    hacer (accion, datos) { this.aviso = null; this.pedir(accion, { datos: { ...datos }, vista: this.pestana, buscado: this.buscado, dia: this.diaElegido }) },
    abrirTina () {
      const leches = this.lechesUsables.filter((x) => Number(this.fTina.litros[x.id]) > 0).map((x) => ({ id: x.id, litros: this.fTina.litros[x.id] }))
      const silos = this.silosUsables.filter((x) => Number(this.fTina.silos[x.id]) > 0).map((x) => ({ silo: x.id, litros: this.fTina.silos[x.id] }))
      this.hacer('tina', { producto: this.fTina.producto, silos, leches, pasteurizacion_fin: this.fTina.pasteurizacion_fin, insumos: this.materialesDeTina.map((m) => ({ id: this.fTina.insumos[m.material], cantidad: this.fTina.cantidades[m.material] })), pasteurizacion_c: this.fTina.pasteurizacion_c, pasteurizacion_s: this.fTina.pasteurizacion_s, hora: this.fTina.hora,
        salida_silo: this.fTina.salida_silo, grasa_tina: this.fTina.grasa_tina, proteina_tina: this.fTina.proteina_tina })
    },
    usables (material) { return this.insumos.filter((x) => x.material === material && x.queda > 0 && !x.vencida && !x.impedimento) },
    paso (t) { this.hacer('paso', { lote: t.id, paso: t.en_curso || t.siguiente, accion: t.en_curso ? 'terminar' : 'iniciar', hora: this.horaPaso[t.id], valores: t.en_curso ? { ...this.fValores[t.id] } : {} }) },
    condicionesDe (r, paso) { return r.condiciones.filter((k) => k.paso === paso) },
    rangoCondicion (k) {
      if (k.tipo === 'RANGO') return 'de ' + this.coma(k.minimo) + ' a ' + this.coma(k.maximo)
      return k.tipo === 'MAXIMO' ? 'menos de ' + this.coma(k.maximo) : 'solo se anota'
    },
    textoCondicion (k) {
      const nombre = k.nombre.toLowerCase()
      if (k.tipo === 'CONFIRMACION') return nombre
      if (k.tipo === 'INGREDIENTE') return 'la sal, con su partida'
      return nombre + (k.tipo === 'REGISTRO' ? '' : ' ' + this.rangoCondicion(k) + ' ' + k.medida)
    },
    medidasPedidas (t) { return (t.condiciones || []).filter((k) => k.tipo !== 'INGREDIENTE') },
    // se avisa ANTES de terminar; quien decide si retiene es el servidor
    fueraDeReceta (t) {
      const v = this.fValores[t.id] || {}
      return this.medidasPedidas(t).filter((k) => {
        if (k.tipo === 'CONFIRMACION' || !this.hay(v[k.codigo])) return false
        const n = Number(v[k.codigo])
        return (k.tipo === 'RANGO' && (n < k.minimo || n > k.maximo)) || (k.tipo === 'MAXIMO' && n >= k.maximo)
      }).map((k) => k.nombre.toLowerCase() + ' ' + this.coma(Number(v[k.codigo])) + ' (' + this.rangoCondicion(k) + ')')
    },
    nombreAgrega (t) { return t.agrega.map((m) => (m === 'SAL' ? 'Sal' : 'Crema')).join(' o ') },
    paraAgregar (t) { return t.agrega.flatMap((m) => this.usables(m)) },
    textoConsumo (c) {
      const nombre = c.nombre.charAt(0).toLowerCase() + c.nombre.slice(1)
      if (c.cantidad === null) return nombre + ': sin anotar cuánto'
      return nombre + ' ' + this.coma(c.cantidad) + ' ' + c.medida + (c.teorico ? ' (receta ' + this.coma(c.teorico) + ')' : '')
    },
    verDia (dia) { this.aviso = null; this.diaElegido = dia; this.pedir('hoy', { dia }) },
    abrirInforme (id) { this.pestana = 'informes'; this.verInforme(id) },
    irPendiente (x) {
      if (x.ir === 'rastreo') this.irARastreo(x.id)
      else if (x.ir === 'informes') this.abrirInforme(x.id)
      else this.ir(x.ir)
    },
    horaDe (t) { return t ? new Date(t).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : 'sin dato' },
    diaLargo (f) { const t = new Date(f + 'T12:00:00Z').toLocaleDateString('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1) },
    diaBreve (f) { return new Date(f + 'T12:00:00Z').toLocaleDateString('es-CO', { timeZone: 'UTC', day: 'numeric', month: 'short' }) },
    pedirPdf (id) { this.aviso = null; this.pedir('pdf', { informe: id, vista: 'informes' }) },
    // el PDF llega por la misma conexión de la sesión: no queda publicado en ninguna dirección
    // el PDF llega por la conexión de la sesión y vive solo en esta página: no queda publicado en ninguna dirección
    direccionPdf (base64) {
      const texto = atob(base64)
      const bytes = new Uint8Array(texto.length)
      for (let i = 0; i < texto.length; i++) bytes[i] = texto.charCodeAt(i)
      return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
    },
    prepararPdf (pdf) {
      this.soltarPdf()
      this.pdfUrl = this.direccionPdf(pdf.base64)
      this.pdfListo = pdf.id
    },
    // el archivo se lee aquí y viaja como texto; el MES lo revisa contra el esquema antes de mostrar nada
    cargarPrograma (evento) {
      const archivo = evento.target.files && evento.target.files[0]
      evento.target.value = ''
      if (!archivo) return
      this.aviso = null; this.programa = null
      if (archivo.size > 200000) { this.aviso = { texto: 'El archivo pasa de 200 kB: no se lee', bien: false, n: Date.now() }; return }
      this.revisandoPrograma = true
      archivo.text().then((xml) => this.pedir('programa_b2mml', { vista: 'pedidos', xml, archivo: archivo.name }))
    },
    usarPropuesta (x) {
      this.aviso = null; this.fOrden = { ...x.formulario }; this.delPrograma = x.erp || 'sin número'
      this.$nextTick(() => { const el = this.$refs.formularioOrden; if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }) })
    },
    dosCifras (x) { return String(x).padStart(2, '0') },
    soltarCierre () { this.abiertoCierre = false; this.confirmarCierre = false; this.cerrando = false; this.fCierre = { observacion: '' } },
    soltarPdfCierre () { if (this.pdfCierre) URL.revokeObjectURL(this.pdfCierre.url); this.pdfCierre = null },
    pedirConfirmacionCierre () {
      this.aviso = null; this.confirmarCierre = true
      this.$nextTick(() => { if (this.$refs.cancelarCierre) this.$refs.cancelarCierre.focus() })
    },
    cerrarElMes () { this.cerrando = true; this.pedir('cerrar_mes', { vista: 'mensual', datos: { mes: this.rm.mes, huella: this.rm.cierre.huella, observacion: this.fCierre.observacion, confirmo: true } }) },
    traerPdfCierre (version) { this.aviso = null; this.pedir('pdf_cierre', { mes: this.rm.mes, version }) },
    descargarCerrado (archivo) { this.aviso = null; this.pedir('exportar_cierre', { mes: this.rm.mes, version: this.rm.cierre.cierres[0].version, archivo }) },
    prepararPdfMes () { this.aviso = null; this.armandoPdf = true; this.pedir('pdf_mes', { mes: this.rm.mes }) },
    soltarPdfMes () { if (this.pdfMes) URL.revokeObjectURL(this.pdfMes.url); this.pdfMes = null },
    soltarPdf () { if (this.pdfUrl) URL.revokeObjectURL(this.pdfUrl); this.pdfUrl = null; this.pdfListo = null },
    textoLlegada (x) {
      if (!x.activo) return 'La llegada automática está apagada: los informes entran al importar sus archivos.'
      if (x.problema) return 'El MES no pudo revisar la carpeta de informes del SCADA. Lo vuelve a intentar solo.'
      if (x.existe === false) return 'El MES no encuentra la carpeta de informes del SCADA. Si la moviste, escribe su ruta en config/carpeta_scada.txt y vuelve a abrir el MES.'
      if (!x.revisada) return 'El MES va a revisar los informes del SCADA en unos segundos.'
      return 'Los informes llegan solos: el MES revisa cada ' + x.cada_s + ' s la carpeta de informes del SCADA, sin cambiar nada en ella. Última revisión: ' + this.fecha(x.revisada) + '.' +
        (x.rechazados ? ' Archivos que no se pudieron leer: ' + x.rechazados + '.' : '')
    },
    verInforme (id) {
      this.aviso = null
      if (id !== this.informe) { this.obsAprobar = ''; this.huellaVista = null }
      this.informe = id; this.bajarAlInforme = true; this.pedir('informes', { informe: id })
    },
    aprobarTurno () {
      this.aviso = null
      this.pedir('aprobar_turno', { datos: { turno: this.di.id, huella: this.huellaVista.huella, observacion: this.obsAprobar }, vista: 'informes', informe: this.informe })
    },
    revisarVersion () { this.huellaVista = { id: this.di.id, huella: this.di.revision.huella } },
    textoAprobacion (x) { return { aprobado: 'Aprobado', por_aprobar: 'Por aprobar', cambio: 'Aprobar de nuevo', provisional: 'Provisional', ensayo: 'Ensayo: no cuenta' }[x] || 'sin dato' },
    claseAprobacion (x) { return x === 'aprobado' ? 'LIBERADO' : 'PENDIENTE' },
    hace (t) {
      const s = Math.max(0, (Date.now() - new Date(t)) / 1000)
      return s >= 48 * 3600 ? Math.floor(s / 86400) + ' días' : this.horas(s)
    },
    verMes (mes) { this.aviso = null; this.mesElegido = mes; this.rm = null; this.soltarPdfMes(); this.soltarCierre(); this.soltarPdfCierre(); this.pedir('mensual', { mes }) },
    descargar (nombre) { this.aviso = null; this.pedir('exportar_mes', { mes: this.rm.mes, archivo: nombre }) },
    // el archivo llega por la conexión de la sesión y se guarda desde aquí: no queda publicado en ninguna dirección
    guardarArchivo (a) {
      const texto = atob(a.base64)
      const bytes = new Uint8Array(texto.length)
      for (let i = 0; i < texto.length; i++) bytes[i] = texto.charCodeAt(i)
      const enlace = document.createElement('a')
      enlace.href = URL.createObjectURL(new Blob([bytes], { type: a.tipo }))
      enlace.download = a.nombre
      document.body.appendChild(enlace); enlace.click(); enlace.remove()
      setTimeout(() => URL.revokeObjectURL(enlace.href), 30000)
    },
    nombreMes (m) { const t = new Date(m + '-15T12:00:00Z').toLocaleDateString('es-CO', { timeZone: 'UTC', month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1) },
    redondo (x) { return x === null || x === undefined ? null : Math.round(x) },
    kilos (x) { return x === null || x === undefined ? 'sin dato' : this.numero(Math.round(x)) + ' kg' },
    // un rango de pesos en millones, para la cifra grande
    millones (r) {
      const m = (x) => (x / 1e6).toLocaleString('es-CO', { maximumFractionDigits: x < 1e7 ? 1 : 0 })
      return '$' + (m(r.minimo) === m(r.maximo) ? m(r.minimo) : m(r.minimo) + '–' + m(r.maximo)) + ' M'
    },
    duracionHoras (h) { return h >= 48 ? Math.round(h / 24) + ' días' : this.horas(h * 3600) },
    textoCobertura (c) { return c.esperados === null ? c.turnos + ' turnos con informe' : 'llegaron ' + c.cubiertos + ' de ' + c.esperados + ' turnos esperados' },
    textoDetalleCobertura (c) {
      const partes = []
      if (c.esperados !== null) partes.push('Se esperan ' + c.turnos_por_dia + ' turnos por día de lunes a sábado (' + c.dias_habiles + ' días' + (c.en_curso ? ' hasta hoy' : '') + '); de esos, ' + c.dias_sin_informe + ' sin ningún informe')
      if (c.esperados !== null && c.turnos > c.cubiertos) partes.push('en total llegaron ' + c.turnos + ': para este porcentaje, cada día cuenta máximo ' + c.turnos_por_dia + ' y los domingos no cuentan')
      if (c.provisionales) partes.push(this.varios(c.provisionales, 'turno provisional', 'turnos provisionales'))
      if (c.sin_aprobar) partes.push(this.varios(c.sin_aprobar, 'turno sin aprobar', 'turnos sin aprobar'))
      if (c.largos.length) partes.push(this.varios(c.largos.length, 'turno de más de ', 'turnos de más de ') + c.turno_max_h + ' h')
      if (c.ensayo) partes.push(this.varios(c.ensayo, 'turno de ensayo, que no cuenta', 'turnos de ensayo, que no cuentan'))
      return partes.join(' · ') + '.'
    },
    varios (n, uno, muchos) { return this.numero(n) + ' ' + (n === 1 ? uno : muchos) },
    textoTarifas (lista) {
      const nombres = { precio_Q1: 'campesino', precio_Q2: 'doble crema', precio_Q3: 'mozzarella', leche_planta: 'leche' }
      return Object.keys(nombres).map((c) => {
        const suyas = lista.filter((x) => x.concepto === c)
        if (!suyas.length) return null
        return nombres[c] + ' ' + suyas.map((x) => '$' + this.numero(x.valor)).join(' y ') + (c === 'leche_planta' ? '/L' : '/kg') + (suyas.length > 1 ? ' (cambió en el mes)' : '')
      }).filter(Boolean).join(', ')
    },
    // la clase de pedido va aparte («que»): el formulario del paro ya tiene su propio campo «tipo»
    revisarPedido (que, formulario) { this.aviso = null; this.pr = null; this.pedir('pedido_previa', { que, datos: { ...formulario }, vista: 'pedidos' }) },
    abrirPerdido (id) { this.perdido = id; this.confirmoPerdido = false; this.motivoPerdido = '' },
    hacerPedido (accion, datos) { this.aviso = null; this.pedir(accion, { datos: { ...datos }, vista: 'pedidos' }) },
    nombreTipoParo (t) { const x = this.pd && this.pd.tipos_paro.find((y) => y.id === t); return x ? x.nombre : t },
    textoBroker (c) {
      const t = { conectado: 'Conectado', conectando: 'Conectando…', sin_broker: 'Sin conexión' }[c.broker] || 'Todavía no se ha conectado'
      return (c.broker_desde ? t + ' desde el ' + this.fecha(c.broker_desde) : t) + (c.broker === 'sin_broker' ? '. El MES lo vuelve a intentar solo' : '')
    },
    textoScada (c) {
      if (c.broker !== 'conectado') return 'No se sabe sin el broker'
      if (!c.scada) return 'Sin señal: el SCADA todavía no ha dicho si está encendido'
      return (c.scada === 'conectado' ? 'Conectado al broker' : 'Apagado o sin conexión') + (c.scada_desde ? ' (lo dijo el ' + this.fecha(c.scada_desde) + ')' : '')
    },
    textoEnvio (x) {
      if (!x.activo) return 'Los avisos están apagados en esta ejecución del MES.'
      if (x.problema) return 'El MES no pudo preparar los avisos. Lo vuelve a intentar solo.'
      if (x.envio === 'mal_escrito') return 'El archivo de configuración del correo está mal escrito: el MES no envía nada. Los avisos siguen quedando en la bandeja.'
      if (x.envio === 'encendido') return 'El envío por correo está encendido. Además, cada correo queda en la bandeja (carpeta salida_correo del MES).'
      return 'El envío por correo está apagado: no sale nada. Cada aviso queda en la bandeja (carpeta salida_correo del MES) como un archivo que se abre con Outlook o Correo.'
    },
    // una proporción de 0 a 1 como porcentaje; si no llegó, se dice
    fraccion (x) { return x === null || x === undefined ? 'sin dato' : this.uno(100 * x) + ' %' },
    tiempoDe (s) { return s === null || s === undefined ? 'sin dato' : (s < 60 ? Math.round(s) + ' s' : this.horas(s)) },
    nombreEstadoOrden (e) { return { EN_CURSO: 'En curso', CUMPLIDA: 'Cumplida', COMPLETADA: 'Completada', CERRADA_INCOMPLETA: 'Cerrada incompleta', RETIRADA: 'Retirada', REEMPLAZADA: 'Reemplazada' }[e] || e || 'sin dato' },
    textoCausaInforme (x) {
      if (x.causa) return x.causa.causa + (x.causa.detalle ? ': ' + x.causa.detalle : '') + ' (' + x.causa.persona + ')'
      const minimo = this.di && this.di.minutos_causa
      return minimo !== null && x.duracion_s > minimo * 60 ? 'Sin anotar (se anota en «Tiempos»)' : '—'
    },
    partesFicha (x) {
      return [['Qué hacer', x.que_hacer], ['Cuándo responder', x.responder], ['Causa probable', x.causa_probable], ['Si no se atiende', x.consecuencia]]
        .filter((y) => y[1].length).map((y) => ({ nombre: y[0], texto: y[1].join(' · ') }))
    },
    anotarTemperatura (equipo) { this.hacer('temperatura', { equipo, ...this.fTemp[equipo] }) },
    fueraDeRango (equipo, valor) {
      const l = this.depositos.limites
      return equipo.startsWith('SILO') ? valor > l.silo_temp_max_c : valor < l.camara_temp_min_c || valor > l.camara_temp_max_c
    },
    sueroListo (t) {
      const f = this.fSuero[t.id] || {}
      if (this.esperando || this.hay(f.grasa_pct) !== this.hay(f.proteina_pct)) return false
      return t.suero ? this.hay(f.grasa_pct) : this.hay(f.kg) && !!f.destino
    },
    // de dónde vino la leche de un lote de tina y cuándo se pasteurizó
    textoOrigen (t) {
      const partes = []
      if (t.silos.length) partes.push('Leche sacada de ' + t.silos.map((x) => x.silo + ' (' + this.numero(x.litros) + ' L)').join(' y '))
      const p = t.pasteurizacion
      if (p.desde && p.hasta) partes.push('La leche salió del silo el ' + this.fecha(p.desde) + ' y terminó de pasteurizar el ' + this.fecha(p.hasta) + ' (' + this.duracion(p.desde, p.hasta) + ' después)')
      else if (p.hasta) partes.push('Terminó de pasteurizar el ' + this.fecha(p.hasta))
      return partes.length ? partes.join('. ') + '.' : ''
    },
    textoSuero (x) {
      const destino = (this.destinosSuero.find((d) => d.id === x.destino) || { nombre: 'sin dato' }).nombre.toLowerCase()
      const parte = (nombre, v) => (v.kg === null ? '' : ' Se fueron ' + this.uno(v.kg) + ' kg de ' + nombre + (v.pct === null ? '' : ' (el ' + this.uno(v.pct) + ' % de lo que traía la leche)') + '.')
      return 'Suero: ' + this.numero(x.kg) + ' kg, ' + destino + '.' + parte('grasa', x.grasa) + parte('proteína', x.proteina) + (x.porque ? ' Cuenta incompleta: ' + x.porque + '.' : '')
    },
    // la orden la sabe el SCADA por el lote que contó; la mozzarella no pasa por él
    textosOrden (t) {
      if (!t.ordenes) return []
      const lineas = t.ordenes.lotes.map((o) => 'Orden ' + o.orden + ' (según el SCADA): el lote ' + o.lote + ' estaba programado para ' + this.numero(o.programadas) + ' piezas y el SCADA contó ' +
        this.numero(o.buenas) + ' buenas y ' + this.numero(o.rechazadas) + ' rechazadas.')
      if (t.ordenes.piezas_del_queso !== null) lineas.push('Con ' + this.coma(t.queso_kg) + ' kg de queso alcanzaban, como máximo, para ' + this.numero(t.ordenes.piezas_del_queso) + ' piezas de ' + this.numero(t.ordenes.peso_g) + ' g.')
      return lineas
    },
    ponerQueso (lote, campo, valor) { this.fQueso = { ...this.fQueso, [lote]: { ...this.fQueso[lote], [campo]: valor } } },
    // al cambiar de queso se olvidan los insumos escogidos: son otros
    cambiarQuesoTina (producto) { this.fTina = { ...this.fTina, producto, insumos: {}, cantidades: {} } },
    nombreQueso (producto) { return { Q1: 'Campesino', Q2: 'Doble crema', Q3: 'Mozzarella' }[producto] || 'Sin identificar' },
    textoIngredientes (lista, litros) {
      return lista.map((i) => i.nombre.charAt(0).toLowerCase() + i.nombre.slice(1) + ' ' + this.coma(litros ? i.por_100_l * litros / 100 : i.por_100_l) + ' ' + i.medida + (i.momento === 'HILADO' ? ' (en la hiladora)' : '')).join(' · ')
    },
    paraUnir (t) { return this.produccion.sin_tina.filter((x) => x.producto === t.producto) },
    poner (formulario, lote, campo, valor) { this[formulario] = { ...this[formulario], [lote]: { ...this[formulario][lote], [campo]: valor } } },
    e17Listo (lote) { const f = this.fE17[lote] || {}; return !!f.piezas && !!f.inicio && !!f.fin && !this.esperando },
    uno (x) { return Number(x).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) },
    // una fecha sin hora (AAAA-MM-DD): se muestra tal cual, sin que la zona horaria la corra un día
    diaCorto (f) { return new Date(f + 'T12:00:00Z').toLocaleDateString('es-CO', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) },
    estadoPaso (t, nombre) {
      const p = t.pasos.find((x) => x.fase === nombre)
      if (!p) return { clase: 'falta', texto: 'falta' }
      return p.fin ? { clase: 'hecho', texto: this.horas((new Date(p.fin) - new Date(p.inicio)) / 1000) } : { clase: 'encurso', texto: 'en curso desde ' + this.fecha(p.inicio) }
    },
    simular () { this.aviso = null; this.pedir('simular', { empacado: this.aSimular, vista: 'produccion' }) },
    irARastreo (id) { this.pestana = 'rastreo'; this.buscar(id) },
    buscar (id) {
      this.aviso = null; this.buscado = id || null; this.baseR = undefined; this.motivoR = ''; this.confirmarR = false; this.fCorr = {}
      this.pedir('rastrear', { buscado: this.buscado })
    },
    decidirUnidad (estado) { this.aviso = null; this.pedir('decidir', { unidad: this.buscado, estado, motivo: this.motivoR, visto: this.baseR, vista: 'rastreo', buscado: this.buscado }) },
    prepararDespacho (lote) { this.fDespacho = { lote } },
    prepararDevolucion (despacho) { this.fDevolucion = { despacho, causa: '' } },
    sumaTramos (esperas) { return this.rastreo.recorrido.tramos.filter((t) => (t.clase === 'espera') === esperas).reduce((s, t) => s + t.s, 0) },
    largo (t) { return (100 * t.s / Math.max(...this.rastreo.recorrido.tramos.map((x) => x.s))) + '%' },
    mayuscula (t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : t },
    coma3 (x) { return x === null || x === undefined ? 'sin dato' : Number(x).toLocaleString('es-CO', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) },
    textoLectura (l) {
      const si = l.valor === 1
      if (l.variable === 'alcohol_estable') return 'Prueba de alcohol: ' + (si ? 'estable' : 'INESTABLE')
      if (l.variable === 'antibioticos_positivo') return 'Antibióticos: ' + (si ? 'POSITIVO' : 'negativo')
      if (l.variable === 'adulteracion_positiva') return 'Adulteración: ' + (si ? 'POSITIVO' : 'negativo')
      if (l.variable === 'elasticidad') return 'Elasticidad: ' + (si ? 'satisfactoria' : 'NO satisfactoria')
      if (l.condicion) return l.condicion + ': ' + (l.tipo_condicion === 'CONFIRMACION' ? 'sí' : this.coma(l.valor) + ' ' + l.unidad_medida)
      if (l.variable === 'ph') return 'pH: ' + this.coma(l.valor)
      if (l.variable === 'salida_silo') return 'La leche salió del silo: ' + this.fecha(l.en)
      if (l.variable === 'pasteurizacion_fin') return 'Terminó de pasteurizar: ' + this.fecha(l.en)
      if (l.variable === 'suero_destino') return 'El suero fue a: ' + ((this.destinosSuero[l.valor - 1] || {}).nombre || 'sin dato').toLowerCase()
      if (l.variable === 'suero_kg') return 'Suero: ' + this.coma(l.valor) + ' kg'
      if (l.variable === 'suero_grasa') return 'Grasa del suero: ' + this.coma(l.valor) + ' %'
      if (l.variable === 'suero_proteina') return 'Proteína del suero: ' + this.coma(l.valor) + ' %'
      if (l.variable === 'grasa_tina') return 'Grasa en la tina: ' + this.coma(l.valor) + ' %'
      if (l.variable === 'proteina_tina') return 'Proteína en la tina: ' + this.coma(l.valor) + ' %'
      const nombre = { temperatura_llegada: 'Temperatura de llegada', acidez: 'Acidez', densidad: 'Densidad', grasa: 'Grasa', proteina: 'Proteína',
        pasteurizacion_temperatura: 'Pasteurizó a', pasteurizacion_retencion: 'Sostenida', queso_obtenido: 'Queso obtenido', humedad_queso: 'Humedad del queso' }[l.variable] || l.variable
      const valor = l.variable === 'densidad' ? this.coma3(l.valor) : this.coma(l.valor)
      return nombre + ': ' + valor + ' ' + (l.variable === 'acidez' || l.variable === 'densidad' ? (l.variable === 'acidez' ? '%' : '') : l.unidad_medida)
    },
    ir (pestana) {
      this.pestana = pestana; this.aviso = null
      if (pestana === 'hoy') this.pedir('hoy', { dia: this.diaElegido })
      if (pestana === 'produccion') this.pedir('produccion')
      if (pestana === 'depositos') this.pedir('depositos')
      if (pestana === 'informes') this.pedir('informes', { informe: this.informe })
      if (pestana === 'avisos') this.pedir('avisos')
      if (pestana === 'indicadores') this.pedir('indicadores')
      if (pestana === 'conexion') this.pedir('conexion')
      if (pestana === 'pedidos') this.pedir('pedidos')
      if (pestana === 'papel') this.pedir('papel')
      if (pestana === 'costos' && this.v.sesion && this.v.sesion.ve_peso) this.pedir('costos', { costo_lote: this.loteC })
      if (pestana === 'mensual') { this.soltarPdfMes(); this.soltarCierre(); this.pedir('mensual', { mes: this.mesElegido }) }
      if (pestana === 'rastreo') { this.baseR = undefined; this.pedir('rastrear', { buscado: this.buscado }) }
      if (pestana === 'peso') this.pedir('peso', { entrada: this.forma || {} })
      if (pestana === 'pruebas') this.pedir('verificaciones')
      if (pestana === 'tiempos') this.pedirTiempos()
      // al volver a los lotes se pide el detalle de nuevo: una prueba pudo haber cambiado lo que se ve
      if (pestana === 'lotes') this.pedir('cargar', { unidad: this.elegido })
    },
    sinPrueba () { this.prueba = { equipo: '', resultado: '', hecha_en: '', nota: '' }; this.confirmarFalla = false },
    sinTiempos () { this.tiempos = null; this.loteT = null; this.referencia = null; this.editando = null; this.explicacion = '' },
    pedirTiempos () { this.pedir('tiempos', { lote: this.loteT, referencia: this.referencia }) },
    verTiempo (id) { this.loteT = id; this.referencia = null; this.editando = null; this.explicacion = ''; this.aviso = null; this.pedirTiempos() },
    comparar (id) { this.referencia = id; this.pedirTiempos() },
    claveParo (x) { return x.turno + '|' + x.equipo + '|' + x.desde },
    editarParo (x, donde) {
      this.editando = (donde ? donde + '|' : '') + this.claveParo(x)
      this.causaNueva = x.clasificacion ? x.clasificacion.causa : ''
      this.detalleNuevo = x.clasificacion ? (x.clasificacion.detalle || '') : ''
    },
    anotarCausa (x) {
      this.aviso = null
      this.pedir('clasificar', { turno: x.turno, equipo: x.equipo, desde: x.desde, causa: this.causaNueva, detalle: this.detalleNuevo, lote: this.loteT, referencia: this.referencia })
    },
    explicar () { this.aviso = null; this.pedir('explicar', { lote: this.loteT, referencia: this.referencia, texto: this.explicacion }) },
    textoCausa (x) {
      const c = x.clasificacion
      return c ? c.causa_nombre + (c.detalle ? ': ' + c.detalle : '') + ' (' + c.persona + ')' : 'Sin clasificar'
    },
    estadoEquipo (e) { return { FALLA: 'en falla', DETENIDO: 'detenido', SIN_COM: 'sin comunicación', EN_MARCHA: 'en marcha' }[e] || e },
    partesDe (l) { return this.partes.map((p) => ({ ...p, s: l.partes[p.id] })).filter((p) => p.s > 0.5) },
    nombreParte (id) { return (this.partes.find((p) => p.id === id) || { nombre: id }).nombre },
    // todas las barras comparten escala: la más larga ocupa todo el ancho
    ancho (l) { return (100 * l.duracion_s / Math.max(...this.tiempos.lotes.map((x) => x.duracion_s))) + '%' },
    decimal (x) { return (Math.abs(x) < 0.05 ? 0 : x).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) },
    minutos (s) { return this.decimal(s / 60) + ' min' },
    conSignoMin (s) { const m = s / 60; return Math.abs(m) < 0.05 ? '0,0 min' : (m > 0 ? '+' : '−') + this.decimal(Math.abs(m)) + ' min' },
    horas (s) { const m = Math.round(s / 60); return (m >= 60 ? Math.floor(m / 60) + ' h ' : '') + (m % 60) + ' min' },
    textoEstados (l) {
      return Object.entries(l.parado_por_estado_s).map(([k, s]) => this.estadoEquipo(k).replace('detenido', 'detenida') + ' ' + this.minutos(s)).join(', ')
    },
    textoVentana (l) { return l.a_tiempo === true ? ' · la orden se cumplió a tiempo' : l.a_tiempo === false ? ' · la orden se cumplió TARDE' : '' },
    anotarPrueba () { if (this.prueba.resultado === 'NO_CONFORME') { this.confirmarFalla = true } else { this.enviarPrueba() } },
    enviarPrueba () { this.aviso = null; this.confirmarFalla = false; this.pedir('verificar', { ...this.prueba }) },
    calcular () { this.aviso = null; this.pedir('peso', { entrada: this.forma }) },
    // al cambiar de queso se vuelve a los valores de partida de ese queso
    cambiarProducto () { this.aviso = null; this.pedir('peso', { entrada: { producto: this.forma.producto } }) },
    gramos (x) { return this.coma(Math.round(x * 10) / 10) + ' g' },
    textoCambio (x) { return 'el promedio ' + (x < 0 ? 'bajó ' : 'subió ') + this.gramos(Math.abs(x)) },
    textoDuda (a) {
      const cuantos = a.tramos_bajo_minimo === 1 ? 'Un tramo promedió' : a.tramos_bajo_minimo + ' tramos promediaron'
      return cuantos + ' menos de lo mínimo (el peor, ' + this.gramos(a.peor_tramo_g) + ' contando todas las piezas): un lote de ese rato podría no cumplir.'
    },
    coma (x) { return x === null || x === undefined ? 'sin dato' : Number(x).toLocaleString('es-CO', { maximumFractionDigits: 2 }) },
    porciento (x) { return (100 * x).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' %' },
    pesos (x) { return '$' + (Math.round(x / 1000) * 1000).toLocaleString('es-CO') },
    conSigno (x) { const r = Math.round(x / 1000) * 1000; return (r > 0 ? '+' : r < 0 ? '−' : '') + '$' + Math.abs(r).toLocaleString('es-CO') },
    cumple (x) { return { si: 'Cumple', no: 'No cumple', no_se_sabe: 'No se puede saber' }[x] || x },
    clase (x) { return { si: 'LIBERADO', no: 'RETENIDO', no_se_sabe: 'PENDIENTE' }[x] || '' },
    textoLegal (l) {
      return l.cumple ? 'En el cálculo, lo que se vendería cumple la regla legal.'
        : 'En el cálculo, lo que se vendería NO cumple la regla legal (promedio ' + this.gramos(l.media_aceptadas_g) + ').'
    },
    textoEquilibrio (o) {
      if (o.equilibrio === null) return o.gana_sin_recuperar ? 'Gana con cualquier recuperación de las rechazadas (sin contar lo que cueste lograr el cambio).' : 'No gana con ninguna recuperación de las rechazadas.'
      const corte = this.numero(Math.round(o.equilibrio * 100))
      return 'Punto de equilibrio: ' + corte + ' %. Tu opción gana si de cada rechazada se recupera ' + (o.gana_sin_recuperar ? 'MENOS' : 'MÁS') + ' de eso.'
    },
    elegir (id) {
      if (id === this.elegido) return
      this.olvidar(); this.elegido = id; this.aviso = null
      this.bajarAlLote = true
      this.pedir('ver', { unidad: id })
    },
    revisado () { this.base = this.d.visto },
    pedirDecision (estado) { if (estado === 'DESTRUIDO') { this.confirmar = estado } else { this.decidir(estado) } },
    decidir (estado) { this.aviso = null; this.pedir('decidir', { unidad: this.elegido, estado, motivo: this.motivo, visto: this.base }) },
    disponer () { this.aviso = null; this.pedir('disponer', { unidad: this.elegido, ...this.dispo }) },
    entra (l, f) { return f === 'TODOS' || (f === 'LIBERADOS' ? ['LIBERADO', 'CONCESION'].includes(l.estado) : l.estado === f) },
    cuantos (f) { return this.v.lotes.filter((l) => this.entra(l, f)).length },
    nombreEstado (e) {
      return { PENDIENTE: 'Pendiente de calidad', LIBERADO: 'Liberado', CONCESION: 'Liberado con concesión', RETENIDO: 'Retenido', REPROCESO: 'A reproceso', OTRO_DESTINO: 'Otro destino', DESTRUIDO: 'Destruido', SIN_DECISION: 'Sin decisión' }[e] || e
    },
    verbo (e) { return { LIBERADO: 'Liberar', CONCESION: 'Liberar con concesión', RETENIDO: 'Retener', REPROCESO: 'Enviar a reproceso', OTRO_DESTINO: 'Otro destino', DESTRUIDO: 'Destruir…' }[e] || e },
    nombreCausa (c) { return { METAL: 'Metal detectado', BAJO_PESO: 'Bajo peso', PASTEURIZACION: 'Falla de pasteurización', ESPECIFICACION: 'Fuera de especificación', DEVUELTO: 'Devuelto por un cliente', VENCIDO: 'Vencido' }[c] || c },
    nombreDestino (x) { return { DESTRUCCION: 'Destrucción', REPROCESO: 'Reproceso', OTRO_CANAL: 'Otro canal, con su peso real', CONCESION: 'Concesión', LIBERACION: 'Liberación con evidencia', NO_ALIMENTO: 'Destino que no sea alimento' }[x] || x },
    numero (n) { return n === null || n === undefined ? 'sin dato' : Number(n).toLocaleString('es-CO') },
    cantidad (x) { return [x.piezas === null ? '' : this.numero(x.piezas) + ' piezas', x.kg === null ? '' : this.numero(x.kg) + ' kg'].filter(Boolean).join(' · ') },
    fecha (t) { return t ? new Date(t).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : 'sin dato' },
    duracion (a, b) {
      if (!a || !b) return 'duración sin dato'
      const m = Math.round((new Date(b) - new Date(a)) / 60000)
      return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'
    }
  }
}
</script>

<style>
/* El panel reparte la página en filas de alto fijo: esta pantalla crece con su contenido */
.nrdb-ui-page:has(.mes), .nrdb-layout-group--grid:has(.mes) { grid-template-rows: none !important; grid-auto-rows: auto !important; }
.nrdb-ui-widget:has(.mes) { grid-row-end: auto !important; height: auto !important; overflow: visible !important; }
/* La misma familia del SCADA (azul marino, cian, grises y paneles rectos con franja de título), con aspecto de informe
   de gestión: texto en Segoe UI, y Bahnschrift para la marca, los títulos y las cifras. */
.mes { --marino: #0D305A; --azul: #007AA9; --profundo: #035881; --cian: #00BCD4; --cab: #E4EAF1; --borde: #AFBDCC; --suave: #D3DCE6; --tinta: #0F2137; --tinta2: #4A5C72;
  --titulos: 'Bahnschrift', 'DIN Alternate', 'Segoe UI', Arial, sans-serif;
  width: 100%; color: var(--tinta); font-family: 'Segoe UI', Arial, sans-serif; font-size: 14px; line-height: 1.45; font-variant-numeric: tabular-nums; }
.mes h1, .mes h2, .mes h3 { font-family: var(--titulos); }
.mes h2 { font-size: 17px; margin: 0; color: var(--marino); }
.mes h3 { font-size: 14px; margin: 16px 0 6px; }
.mes-barra { display: flex; flex-wrap: wrap; align-items: stretch; gap: 0 14px; background: var(--marino); color: #fff; border-bottom: 3px solid var(--cian); padding: 0 12px; }
.mes-marca { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 0; }
.mes-marca b { display: block; font-family: var(--titulos); font-size: 16px; line-height: 1.2; }
.mes-marca span { display: block; font-size: 11.5px; color: #BFD0E4; }
.mes-secciones { display: flex; flex-wrap: wrap; }
.mes-secciones button { font: inherit; font-family: var(--titulos); font-size: 15px; color: #E7EEF7; background: transparent; border: 0; border-bottom: 3px solid transparent; margin-bottom: -3px; padding: 0 16px; min-height: 48px; cursor: pointer; }
.mes-secciones button:hover { background: #14406F; }
.mes-secciones button.activo { background: var(--profundo); border-bottom-color: #fff; color: #fff; font-weight: 700; }
.mes-quien { display: flex; align-items: center; gap: 14px; margin-left: auto; padding: 6px 0; }
.mes-por-decidir, .mes-persona { display: block; text-align: left; font: inherit; color: #fff; background: transparent; border: 0; padding: 0; }
.mes-por-decidir { cursor: pointer; }
.mes-por-decidir span, .mes-persona span { display: block; font-size: 11px; color: #BFD0E4; }
.mes-por-decidir b, .mes-persona b { display: block; font-family: var(--titulos); font-size: 15px; }
.mes-salir { font: inherit; font-size: 13px; color: #fff; background: transparent; border: 1px solid #7F9BBD; border-radius: 2px; padding: 5px 12px; cursor: pointer; }
.mes-sub { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; background: var(--cab); border: 1px solid var(--borde); border-top: 0; padding: 5px 12px; min-height: 40px; }
.mes-paginas { display: flex; flex-wrap: wrap; gap: 4px; }
.mes-paginas button { font: inherit; font-size: 13px; background: transparent; border: 1px solid transparent; border-radius: 2px; padding: 4px 12px; color: var(--marino); cursor: pointer; }
.mes-paginas button:hover { background: #fff; }
.mes-paginas button.activo { background: #fff; border-color: var(--borde); font-weight: 700; box-shadow: inset 0 -2px 0 var(--azul); }
.mes-lema { font-size: 13px; color: var(--tinta2); }
.mes-entorno { margin-left: auto; background: #fff3cd; border: 1px solid #b7791f; color: #6b4a05; font-weight: 700; font-size: 12px; padding: 2px 10px; }
.mes-aviso { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 3000; display: flex; align-items: center; gap: 14px; width: max-content; max-width: calc(100vw - 32px); box-sizing: border-box; padding: 10px 14px; border: 2px solid; border-radius: 4px; font-weight: 600; box-shadow: 0 4px 14px rgba(0, 0, 0, .25); }
.mes-peso > section > label.mes-campo { max-width: 260px; }
.mes-aviso.bien { background: #e8f5ec; border-color: #2f7d4a; color: #1e5631; }
.mes-aviso.mal { background: #fdecea; border-color: #b3261e; color: #8c1d18; }
.mes-ingreso { margin: 32px auto; max-width: 340px; background: #fff; border: 1px solid var(--borde); border-top: 4px solid var(--marino); padding: 20px; display: flex; flex-direction: column; gap: 12px; }
.mes label { display: flex; flex-direction: column; gap: 4px; font-weight: 600; font-size: 13px; }
.mes input, .mes textarea, .mes select { font: inherit; font-weight: 400; padding: 6px 8px; border: 1px solid #8696a7; border-radius: 3px; background: #fff; color: inherit; width: 100%; box-sizing: border-box; }
.mes-boton { font: inherit; font-weight: 600; padding: 7px 14px; border: 1px solid #5b6b7c; border-radius: 2px; background: #fff; color: var(--tinta); cursor: pointer; }
.mes-boton.principal { background: var(--marino); border-color: var(--marino); color: #fff; }
.mes-boton.RETENIDO { border-color: #b3261e; color: #8c1d18; }
.mes-boton.DESTRUIDO { background: #8c1d18; border-color: #8c1d18; color: #fff; }
.mes-boton:disabled { opacity: .45; cursor: not-allowed; }
.mes button:focus-visible, .mes input:focus-visible, .mes select:focus-visible, .mes textarea:focus-visible { outline: 3px solid #007aa9; outline-offset: 1px; }
.mes-cuerpo { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 8px; margin-top: 8px; align-items: start; }
@media (max-width: 900px) { .mes-cuerpo { grid-template-columns: minmax(0, 1fr); } }
.mes-panel { background: #fff; border: 1px solid var(--borde); padding: 12px; overflow-x: auto; }
/* la franja de título de cada panel, como en el SCADA */
.mes-panel > h2:first-child, .mes-panel > .mes-titulo:first-child { margin: -12px -12px 10px; padding: 7px 12px; background: var(--cab); border-bottom: 1px solid var(--borde); }
.mes-filtros { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.mes-filtro { font: inherit; padding: 4px 10px; border: 1px solid #8696a7; border-radius: 2px; background: #fff; color: var(--tinta); cursor: pointer; }
.mes-filtro.activo { background: var(--marino); border-color: var(--marino); color: #fff; }
.mes-tabla { width: 100%; border-collapse: collapse; background: #fff; }
.mes-tabla th, .mes-tabla td { border-bottom: 1px solid var(--suave); padding: 7px 8px; text-align: left; vertical-align: top; }
.mes-tabla th { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; color: var(--tinta2); background: #F1F4F8; }
.mes-tabla .n { text-align: right; font-variant-numeric: tabular-nums; }
.mes-fichas td:first-child { width: 24%; } .mes-fichas td:nth-child(2) { width: 38%; } .mes-fichas { margin-bottom: 14px; }
.mes-angosta { max-width: 620px; }
.mes .mes-motivo { display: flex; width: min(640px, 100%); margin: 8px 0; }
.mes-pasos { display: block; margin: 10px 0 6px 20px; }
.mes-tabla tr.elegido { background: #e1eef5; }
.mes-enlace { font: inherit; font-weight: 700; background: none; border: 0; padding: 0; color: #035881; text-decoration: underline; cursor: pointer; white-space: nowrap; }
.mes-estado { display: inline-block; padding: 1px 8px; border: 1px solid #8696a7; border-radius: 10px; font-size: 12px; font-weight: 700; white-space: nowrap; background: #eef1f4; }
.mes-estado.PENDIENTE { background: #fff3cd; border-color: #b7791f; color: #6b4a05; }
.mes-estado.RETENIDO, .mes-estado.DESTRUIDO { background: #fdecea; border-color: #b3261e; color: #8c1d18; }
.mes-estado.LIBERADO, .mes-estado.CONCESION { background: #e8f5ec; border-color: #2f7d4a; color: #1e5631; }
.mes-titulo { display: flex; align-items: center; gap: 12px; }
.mes-despacho { font-weight: 700; margin: 6px 0 10px; }
.mes-despacho.mal { color: #8c1d18; }
.mes-despacho.bien { color: #1e5631; }
.mes-datos { display: grid; gap: 4px; margin: 0; }
.mes-datos div { display: grid; grid-template-columns: 90px minmax(0, 1fr); gap: 8px; }
.mes-datos.anchos div { grid-template-columns: 110px minmax(0, 1fr); }
.mes-datos dt { color: #52606d; }
.mes-datos dd { margin: 0; }
.mes-nota { color: #52606d; font-size: 12px; margin: 0 0 6px; }
.mes-avisos { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.mes-avisos li { background: #fff; border-left: 4px solid #8696a7; padding: 5px 8px; }
.mes-avisos li.grave { border-left-color: #b3261e; background: #fdf3f2; }
.mes-avisos small { color: #52606d; white-space: nowrap; }
.mes-cambio, .mes-confirmar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; border: 2px solid #b7791f; background: #fff3cd; padding: 8px 10px; margin-top: 12px; font-weight: 600; }
.mes-confirmar { border-color: #b3261e; background: #fdecea; }
.mes-botones { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.mes-formulario { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
.mes-formulario .mes-campo { flex: 1 1 180px; }
.mes-formulario .mes-campo.corto { flex: 0 1 140px; }
.mes-formulario .mes-campo.ancho { flex: 1 1 100%; }
.mes-vacio { color: #52606d; }
.mes-duda { display: block; max-width: 190px; margin-top: 3px; color: #6b4a05; }
.mes-duda.ancha { max-width: none; background: #fff3cd; border: 1px solid #b7791f; padding: 6px 10px; }
.mes-leyenda { display: flex; flex-wrap: wrap; gap: 4px 16px; list-style: none; padding: 0; margin: 8px 0; font-size: 12px; }
.mes-leyenda li { display: flex; align-items: center; }
.mes-muestra { display: inline-block; width: 12px; height: 12px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
.mes-barras { display: grid; gap: 6px; margin-bottom: 14px; }
.mes-fila { display: grid; grid-template-columns: 170px minmax(0, 1fr) 190px; align-items: center; gap: 10px; text-align: left; font: inherit; background: #fff; border: 1px solid #d9dfe6; border-radius: 3px; padding: 6px 8px; cursor: pointer; color: inherit; }
.mes-fila.elegida { border-color: #00597d; box-shadow: 0 0 0 1px #00597d; }
@media (max-width: 900px) { .mes-fila { grid-template-columns: minmax(0, 1fr); } }
.mes-rotulo small { display: block; color: #52606d; font-size: 12px; }
.mes-pista { display: flex; align-items: center; gap: 8px; min-width: 0; }
.mes-barra-lote { display: flex; gap: 2px; height: 18px; flex: 0 1 auto; min-width: 0; }
.mes-tramo { flex-basis: 0; min-width: 2px; }
.mes-tramo:last-child { border-radius: 0 4px 4px 0; }
.mes-total { white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 13px; }
.mes-muestra.ideal, .mes-tramo.ideal { background: #b6c0cb; }
.mes-muestra.paro_no_programado, .mes-tramo.paro_no_programado { background: #2a78d6; }
.mes-muestra.paro_programado, .mes-tramo.paro_programado { background: #eb6834; }
.mes-muestra.sin_programa, .mes-tramo.sin_programa { background: #1baf7a; }
.mes-muestra.marcha_lenta, .mes-tramo.marcha_lenta { background: #eda100; }
.mes-muestra.sin_datos, .mes-tramo.sin_datos { background: repeating-linear-gradient(45deg, #52606d 0 2px, #fff 2px 5px); }
.mes-cifras td, .mes-cifras th { font-size: 13px; }
.mes-lista-caja { max-height: calc(100vh - 230px); min-height: 340px; overflow: auto; }
.mes-lista-caja th { position: sticky; top: 0; z-index: 1; }
.mes-lista .mes-col-lote { width: 34%; }
/* los números que pone el SCADA pueden ser largos: se parten en vez de ensanchar la columna y esconder el estado */
.mes-lista .mes-enlace { white-space: normal; text-align: left; overflow-wrap: anywhere; }
.mes-lista .mes-estado { white-space: normal; border-radius: 4px; }
.mes-lista td.n small { white-space: nowrap; }
.mes-lista .mes-tabla th, .mes-lista .mes-tabla td { padding-left: 6px; padding-right: 6px; }
.mes-metal { display: block; margin-top: 3px; font-size: 12px; font-weight: 700; color: #8c1d18; }
.mes-peso { display: grid; gap: 8px; margin-top: 8px; grid-template-columns: minmax(0, 1fr); }
.mes-resultado { background: #fff; border: 1px solid #afbdcc; padding: 4px 12px; margin-top: 12px; }
.mes-resultado p { margin: 6px 0; }
.mes-grande { font-size: 17px; font-weight: 700; }
.mes-grande.bien { color: #1e5631; }
.mes-grande.mal { color: #8c1d18; }
.mes-tabla td.pierde { color: #8c1d18; font-weight: 700; }
.mes-formulario + .mes-tabla { margin-top: 10px; }
.mes-formulario .mes-campo.corto.ancho-medio, .mes label.ancho-medio { max-width: 460px; }
.mes-aire { margin-top: 14px; }
.mes-aire-poco { margin-top: 8px; }
/* ── página «Hoy» ── */
.mes-encabezado { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 10px; padding: 6px 2px 0; }
.mes-encabezado h1 { margin: 0; font-size: 24px; line-height: 1.2; color: var(--marino); }
.mes-encabezado p { margin: 2px 0 0; color: var(--tinta2); }
.mes-encabezado .mes-campo { min-width: 260px; }
.mes-ind-oee { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 4px 34px; }
.mes-ind-ppal { min-width: 170px; }
.mes-ind-ppal b { display: block; font-family: var(--titulos); font-size: 48px; line-height: 1.05; font-variant-numeric: tabular-nums; }
.mes-ind-ppal span { color: var(--tinta2); font-size: 13px; }
.mes-ind-factores { display: grid; gap: 8px; max-width: 620px; }
.mes-ind-barra { display: grid; grid-template-columns: 110px minmax(0, 1fr) 64px; align-items: center; gap: 10px; font-size: 13px; color: var(--tinta2); }
.mes-ind-barra b { text-align: right; color: var(--tinta); font-variant-numeric: tabular-nums; }
.mes-ind-pista { display: block; height: 12px; background: #EDF1F6; border: 1px solid var(--borde); }
.mes-ind-pista span { display: block; height: 100%; background: var(--marino); }
.mes .mes-ind-linea { margin: 10px 0 0; padding-top: 7px; border-top: 1px solid var(--suave); color: var(--tinta2); font-size: 13px; }
.mes-ind-fila { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin-top: 10px; border-top: 1px solid var(--borde); padding-top: 10px; }
.mes-ind-fila > div { padding: 0 16px; border-left: 1px solid var(--borde); min-width: 0; }
.mes-ind-fila > div:first-child { border-left: 0; padding-left: 0; }
.mes-ind-fila b { display: block; font-family: var(--titulos); font-size: 34px; line-height: 1.15; font-variant-numeric: tabular-nums; }
.mes-ind-fila b i { font-style: normal; font-size: 22px; margin-right: 6px; }
.mes-ind-fila span { display: block; font-size: 14px; }
.mes-ind-fila small { display: block; color: var(--tinta2); font-size: 12px; }
.mes-ind-fila .alerta b, .mes-ind-fila .alerta small { color: #8c1d18; }
.mes-ind-fila .ojo b, .mes-ind-fila .ojo small { color: #6b4a05; }
@media (max-width: 700px) {
  .mes-ind-oee { grid-template-columns: minmax(0, 1fr); }
  .mes-ind-barra { grid-template-columns: 96px minmax(0, 1fr) 58px; }
  .mes-ind-fila { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 12px; }
  .mes-ind-fila > div:nth-child(odd) { border-left: 0; padding-left: 0; }
}
.mes-dos { display: grid; grid-template-columns: minmax(0, 6fr) minmax(0, 5fr); gap: 8px; align-items: stretch; }
@media (max-width: 900px) { .mes-dos { grid-template-columns: minmax(0, 1fr); } }
.mes-lista-pendientes { list-style: none; margin: 0; padding: 0; }
.mes-lista-pendientes li { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 7px 0 7px 10px; border-bottom: 1px solid var(--suave); border-left: 3px solid #8696a7; }
.mes-lista-pendientes li.grave { border-left-color: #b3261e; }
.mes-lista-pendientes li .mes-enlace { white-space: normal; text-align: left; }
.mes-lista-pendientes small { display: block; color: var(--tinta2); font-size: 12px; }
.mes-causa { margin-bottom: 9px; }
.mes-causa div { display: flex; justify-content: space-between; gap: 10px; }
.mes-largo-causa { display: block; height: 8px; margin-top: 3px; background: #627286; }
.mes-dia { display: grid; grid-template-columns: 70px minmax(0, 1fr) 70px; align-items: center; gap: 10px; padding: 4px 0; }
.mes-dia b { text-align: right; }
.mes-pista-dia { display: block; height: 12px; background: #EDF1F6; }
.mes-pista-dia span { display: block; height: 12px; background: #8495A8; }
.mes-dia.elegido .mes-pista-dia span { background: var(--marino); }
.mes-pdf { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 8px 0 10px; }
.mes-pdf a.mes-boton, .mes-encabezado-botones a.mes-boton { text-decoration: none; }
.mes-ind-cinco { grid-template-columns: repeat(5, minmax(0, 1fr)); border-top: 0; padding-top: 0; margin-top: 0; }
.mes-ind-cinco b { font-size: 28px; }
.mes-mensual h3 { margin: 8px 0 4px; }
.mes-mensual .mes-tabla .mes-estado { margin-left: 8px; }
.mes-encabezado-botones { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
@media (max-width: 1000px) { .mes-ind-cinco { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 12px; } .mes-ind-cinco > div:nth-child(odd) { border-left: 0; padding-left: 0; } }
/* imprimir el informe: sin menús ni botones, y dejando que la página ocupe las hojas que necesite */
@media print {
  .mes-barra, .mes-sub, .mes-aviso, .mes-no-imprimir { display: none !important; }
  html, body, #app, .v-application, .v-application__wrap, .v-main, .v-main__scroller, .nrdb-layout, .nrdb-ui-page, .nrdb-layout-group, .nrdb-ui-group, .nrdb-ui-widget, .v-card, .v-card-text, .v-container
    { height: auto !important; max-height: none !important; overflow: visible !important; position: static !important; }
  .mes-panel { overflow: visible; break-inside: avoid; }
  .mes-mensual .mes-dos { grid-template-columns: minmax(0, 1fr); }
  .mes { background: #fff; }
}
.mes-enlace-scada { font: inherit; font-size: 12px; display: inline-flex; align-items: center; gap: 6px; margin-left: auto; padding: 2px 9px; background: #fff; border: 1px solid var(--borde); border-radius: 2px; color: var(--tinta2); cursor: pointer; }
.mes-enlace-scada i { font-style: normal; }
.mes-enlace-scada.ojo { background: #fff3cd; border-color: #b7791f; color: #6b4a05; font-weight: 700; }
.mes-enlace-scada + .mes-entorno { margin-left: 0; }
.mes-envio { border-left: 4px solid var(--borde); }
.mes-envio.encendido { border-left-color: #b7791f; background: #fffaf0; }
.mes-franja-papel { position: fixed; left: 0; right: 0; bottom: 0; z-index: 20; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 14px; background: #fff3cd; border-top: 2px solid #b7791f; padding: 8px 12px; font-size: 13.5px; box-sizing: border-box; }
.mes.con-franja-papel::after { content: ''; display: block; height: 124px; }
.mes.con-franja-papel .mes-aviso { bottom: 112px; }
.mes .mes-de-papel { color: #6b4a05; font-weight: 700; }
.mes .mes-marcar { display: flex; flex-direction: row; align-items: flex-start; gap: 8px; margin: 6px 0; font-size: 13.5px; }
.mes .mes-marcar input { width: auto; margin-top: 3px; flex: none; }
.mes .mes-tabla td .mes-enlace + .mes-estado { margin-left: 8px; }
.mes .mes-perdido { margin-top: 8px; padding-top: 8px; border-top: 1px solid #c9ced6; max-width: 420px; }
.mes-velo { position: fixed; inset: 0; z-index: 2900; display: flex; align-items: center; justify-content: center; padding: 12px; background: rgba(11, 34, 63, .45); }
.mes .mes-previa { border: 2px solid var(--marino); width: min(640px, 100%); max-height: 100%; overflow: auto; box-shadow: 0 10px 40px rgba(0, 0, 0, .35); }
.mes .mes-estado-largo { white-space: normal; border-radius: 4px; display: inline-block; }
.mes-historia summary { cursor: pointer; font-size: 12px; color: var(--tinta2); }
.mes-aprobacion { border: 1px solid var(--borde); border-left: 4px solid var(--marino); padding: 4px 12px 8px; margin: 12px 0; }
.mes-aprobacion.firmado { border-left-color: #2f7d4a; }
.mes-aprobacion h3 { margin: 6px 0; }
.mes-revision { list-style: none; margin: 0 0 6px; padding: 0; }
.mes-revision li { display: flex; gap: 8px; padding: 3px 0; }
.mes-revision i { font-style: normal; width: 16px; text-align: center; flex: none; }
.mes-revision li.bien i { color: #1e5631; }
.mes-revision li.ojo i { color: #6b4a05; }
.mes-revision li.no i { color: #8c1d18; }
.mes-correo { margin: 0 0 6px; padding: 8px 10px; white-space: pre-wrap; font: inherit; font-size: 13px; background: #F8FAFC; border: 1px solid var(--suave); }
/* en la tarjeta del lote, cada cosa que se anota (paso, queso, suero, empaque) va en su renglón */
.mes-salto { flex: 0 0 100%; height: 0; }
.mes-tina > .mes-tabla { margin-top: 8px; }
.mes-primero { display: inline-block; margin-left: 8px; padding: 0 7px; border: 1px solid #00597d; border-radius: 10px; font-size: 12px; font-weight: 700; color: #00597d; white-space: nowrap; }
.mes-formulario .mes-campo.ancho-medio { flex: 0 1 320px; }
.mes-pasos { display: flex; flex-wrap: wrap; gap: 4px 22px; padding-left: 18px; margin: 8px 0; }
.mes-pasos small { color: #52606d; }
.mes-tina { background: #F8FAFC; border: 1px solid var(--suave); border-radius: 2px; padding: 8px 10px; margin-top: 8px; }
.mes-tina > .mes-tabla { background: #fff; }
.mes-tina h3 { margin: 0; }
.mes-titulo-hoja { flex-wrap: wrap; }
.mes-titulo-hoja .mes-nota { flex: 1 1 220px; }
.mes-desliza { overflow-x: auto; margin-top: 8px; background: #fff; }
.mes-chips { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; padding: 0; margin: 8px 0; }
.mes-chips li { border: 1px solid #8696a7; border-radius: 3px; padding: 3px 8px; font-size: 12px; font-weight: 600; }
.mes-chips li small { display: block; font-weight: 400; color: #52606d; }
.mes-chips li.hecho { background: #e8f5ec; border-color: #2f7d4a; }
.mes-chips li.encurso { background: #fff3cd; border-color: #b7791f; border-width: 2px; }
.mes-chips li.falta { border-style: dashed; }
.mes-dato { display: block; }
.mes-sim { display: block; font-weight: 700; color: #6b4a05; }
.mes-no { color: #8c1d18; font-weight: 600; }
.mes-col-barra { width: 34%; }
.mes-largo { display: block; height: 12px; min-width: 2px; border-radius: 0 4px 4px 0; }
.mes-largo.paso { background: #2a78d6; }
.mes-largo.empaque { background: #eb6834; }
.mes-largo.espera { background: repeating-linear-gradient(45deg, #52606d 0 2px, #fff 2px 5px); }
.mes-tr-espera td:first-child { color: #52606d; }
</style>
