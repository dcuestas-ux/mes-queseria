// Todo lo que llega del broker se le entrega al MES. Aquí no se decide nada y no se publica nada.
global.get('mes').escucha.recibir(msg.topic, msg.payload, msg.retain === true);
return null;
