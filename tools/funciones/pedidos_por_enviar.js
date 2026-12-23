// Cada segundo: los pedidos que una persona acaba de enviar. Cada uno sale por la salida de su tópico y UNA sola vez.
// El MES decide si todavía se pueden publicar (envío encendido, SCADA conectado y sin pasarse del tiempo).
for (const p of await global.get('mes').pedidos.porEnviar()) {
    const salidas = [null, null, null];
    salidas[p.salida] = { envio: p.envio, payload: p.payload };
    node.send(salidas);
}
return null;
