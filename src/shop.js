const { StringSelectMenuBuilder, ButtonStyle } = require('discord.js');
const db = require('./store');
const { ic } = require('./icons');
const { flush, flushAtomic } = require('./persist');
const { randomUUID } = require('crypto');
const { render, base, btn, row, eph, log } = require('./ui');

async function deliverOrder(client,order) {
  const user=await client.users.fetch(order.userId);
  await user.send({embeds:[base().setTitle(`${ic('gift')} Entrega da loja`).setDescription(`Seu produto:\n\`\`\`\n${order.item}\n\`\`\``)]});
}
async function recoverOrders(client) { for(const order of db.orders.values()) { try { await deliverOrder(client,order); db.orders.delete(order.id); await flush(); } catch(e) { console.warn(`[shop] entrega pendente ${order.id}: ${e.message}`); } } }
function shopEmbed() {
  const e = render('shop'), list = [...db.products.values()];
  e.addFields(list.length
    ? list.map(p => ({ name: `${ic('package')} ${p.name}`, value: `${p.desc || '—'}\n${ic('coins')} **${p.price}** points  ·  Estoque: **${p.stock.length}**` }))
    : [{ name: 'Sem produtos', value: 'Nenhum produto disponível no momento.' }]);
  return e;
}
function shopComponents() {
  const list = [...db.products.values()];
  const rows = [];
  if (list.length) rows.push(row(new StringSelectMenuBuilder().setCustomId('shop:buy').setPlaceholder('Selecione um produto para trocar')
    .addOptions(list.map(p => ({ label: p.name.slice(0, 100), description: `${p.price} points · estoque ${p.stock.length}`, value: p.id })))));
  rows.push(row(btn('shop:bal', 'Meu saldo', ButtonStyle.Secondary, 'coins')));
  return rows;
}
async function publishShop(client) {
  const id = db.cfg.channels.shop; if (!id) return 'Defina o canal da loja primeiro.';
  const ch = await client.channels.fetch(id).catch(() => null); if (!ch) return 'Canal da loja inválido.';
  if (db.shopMsg) { const old = await client.channels.fetch(db.shopMsg.channelId).then(c => c.messages.fetch(db.shopMsg.id)).catch(() => null); old?.delete().catch(() => {}); }
  const msg = await ch.send({ embeds: [shopEmbed()], components: shopComponents() });
  db.shopMsg = { channelId: ch.id, id: msg.id }; await flush();
  return `Loja publicada em <#${ch.id}>.`;
}
async function refreshShop(client) {
  if (!db.shopMsg) return;
  const msg = await client.channels.fetch(db.shopMsg.channelId).then(c => c.messages.fetch(db.shopMsg.id)).catch(() => null);
  msg?.edit({ embeds: [shopEmbed()], components: shopComponents() }).catch(() => {});
}

async function handleShop(i) {
  if (i.customId === 'shop:bal') {
    const p = db.players.get(i.user.id);
    return i.reply(eph(`${ic('coins')} Seu saldo: **${p?.coins ?? 0}** points.`));
  }
  const prod = db.products.get(i.values[0]);
  if (!prod) return i.reply(eph('Produto indisponível.'));
  const p = db.players.get(i.user.id);
  if (!p) return i.reply(eph('Você ainda não jogou nenhuma partida ranked.'));
  if (!prod.stock.length) return i.reply(eph('Produto sem estoque no momento.'));
  if (p.coins < prod.price) return i.reply(eph(`Saldo insuficiente. Você tem **${p.coins}** e o produto custa **${prod.price}** points.`));
  const order={id:randomUUID(),userId:i.user.id,productId:prod.id,item:prod.stock[0],price:prod.price,status:'pending',createdAt:new Date().toISOString()};
  p.coins -= prod.price; prod.stock.shift(); db.orders.set(order.id,order);
  try { await flushAtomic(); } catch (e) { p.coins += prod.price; prod.stock.unshift(order.item); db.orders.delete(order.id); return i.reply(eph('Falha ao salvar no MongoDB; compra cancelada sem entrega.')); }
  try { await deliverOrder(i.client,order); } catch {
    p.coins += prod.price; prod.stock.unshift(order.item); db.orders.delete(order.id); await flush().catch(()=>{});
    return i.reply(eph('Não consegui enviar mensagem privada. Libere suas DMs e tente de novo (nada foi cobrado).'));
  }
  db.orders.delete(order.id);
  try { await flush(); } catch(e) { console.error('[shop] entrega feita; limpeza da outbox será repetida no próximo checkpoint/restart:',e.message); }
  await i.reply(eph(`${ic('check')} Troca realizada! O produto foi enviado no seu privado. Saldo: **${p.coins}** points.`));
  refreshShop(i.client);
  log(i.client, base().setTitle(`${ic('cart')} Troca na loja`).setDescription(`<@${i.user.id}> trocou **${prod.price}** points por **${prod.name}**. Estoque restante: ${prod.stock.length}`));
}
module.exports = { handleShop, publishShop, refreshShop, recoverOrders };
