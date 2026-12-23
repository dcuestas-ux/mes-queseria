// Cada 2 s: los acuses que ya se pueden publicar (informe guardado, broker y SCADA conectados)
for (const m of await global.get('mes').escucha.acusesPorEnviar()) node.send(m);
return null;
