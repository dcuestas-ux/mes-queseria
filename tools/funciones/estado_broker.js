// El color del nodo que recibe dice si hay conexión con el broker
if (msg.status) global.get('mes').escucha.broker(msg.status.fill);
return null;
