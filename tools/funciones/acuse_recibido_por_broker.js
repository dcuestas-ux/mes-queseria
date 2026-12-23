// El nodo que publica terminó: el broker recibió ese acuse
await global.get('mes').escucha.acuseEnviado(msg.envio);
return null;
