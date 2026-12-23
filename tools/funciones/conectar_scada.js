// Al arrancar: si la escucha está activada, el nodo que recibe se suscribe y se conecta. Si no, no pasa nada.
const mes = global.get('mes');
for (const orden of mes.escucha.ordenesDeConexion()) node.send(orden);
return null;
