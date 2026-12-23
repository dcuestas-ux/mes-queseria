// Uno de los nodos que publican pedidos terminó: el broker recibió ese pedido
await global.get('mes').pedidos.confirmado(msg.envio);
return null;
