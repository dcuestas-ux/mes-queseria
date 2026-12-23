// PANTALLA DE CALIDAD. Este nodo solo pasa el mensaje a src/pantalla.js (probado aparte) y devuelve la respuesta
// SOLO al navegador que preguntó. La identidad de la conexión la escribe el servidor del panel, no el navegador.
const mes = global.get('mes');
if (!mes) { node.error('El MES no está cargado: arranca con «Iniciar MES.cmd»'); return null; }
const conexion = msg._client && typeof msg._client.socketId === 'string' ? msg._client.socketId : null;
if (!conexion) return null;                       // sin saber a quién responder, no se hace nada
const pedido = msg.payload;
const respuesta = await mes.atender(conexion, pedido);
if (pedido && typeof pedido === 'object') { delete pedido.clave; delete pedido.usuario; }   // la contraseña no sigue a ninguna parte
// mensaje NUEVO: nada de lo que mandó el navegador vuelve
return { payload: respuesta, _client: { socketId: conexion } };
