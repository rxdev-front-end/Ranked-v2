const { StringSelectMenuBuilder, ButtonStyle } = require('discord.js');
const db = require('./store');
const { ic } = require('./icons');
const { flush, flushAtomic } = require('./persist');
const { randomUUID } = require('crypto');
const { render, base, btn, row, eph, log } = require('./ui');
const economy = require('./extra/economy');

// Ordem definida no painel (p.pos); produtos antigos seguem a ordem de criação.
const listProducts = () => [...db.products.values()].sort((a, b) => (a.pos ?? Number(a.id)) - (b.pos ?? Number(b.id)));
function moveProduct(id, dir) {
  const list = listProducts(), from = list.findIndex(p => p.id === id);
  if (from < 0) return;
  const to = dir === 'top' ? 0 : Math.min(list.length - 1, Math.max(0, from + (dir === 'up' ? -1 : 1)));
  list.splice(to, 0, ...list.splice(from, 1));
  list.forEach((p, n) => { p.pos = n + 1; });
}

async function deliverOrder(client,order) {
  // item de estoque "cargo:ID_DO_CARGO" entrega o cargo automaticamente
  const role = order.item.match(/^cargo:(\d{17,20})$/i)?.[1];
  if (role) { const guild = client.guilds.cache.get(db.guildId); const member = await guild.members.fetch(order.userId); await member.roles.add(role); return; }
  const user=await client.users.fetch(order.userId);
  await user.send({embeds:[base().setTitle(`${ic('gift')} Entrega da loja`).setDescription(`Seu produto:\n\`\`\`\n${order.item}\n\`\`\``)]});
}
async function recoverOrders(client) { for(const order of db.orders.values()) { try { await deliverOrder(client,order); db.orders.delete(order.id); await flush(); } catch(e) { console.warn(`[shop] entrega pendente ${order.id}: ${e.message}`); } } }
function shopEmbed() {
  const e = render('shop'), list = listProducts();
  e.addFields(list.length
    ? list.map(p => ({ name: `${ic('package')} ${p.name}`, value: `${p.desc || '—'}\n${economy.offerPct(p.id) ? `🔥 **-${economy.offerPct(p.id)}%** · ` : ''}${ic('coins')} **${Math.max(1, Math.round(p.price * (100 - economy.offerPct(p.id)) / 100))}** points  ·  ${p.roleId ? `Cargo: <@&${p.roleId}>` : `Estoque: **${p.stock.length}**`}` }))
    : [{ name: 'Sem produtos', value: 'Nenhum produto disponível no momento.' }]);
  return e;
}
function shopComponents() {
  const list = listProducts();
  const rows = [];
  if (list.length) rows.push(row(new StringSelectMenuBuilder().setCustomId('shop:buy').setPlaceholder('Selecione um produto para trocar')
    .addOptions(list.map(p => ({ label: p.name.slice(0, 100), description: `${p.price} points · ${p.roleId ? 'ganha um cargo' : `estoque ${p.stock.length}`}`, value: p.id })))));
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
  if (prod.roleId) {
    const member = await i.guild.members.fetch({ user: i.user.id, force: true });
    if (member.roles.cache.has(prod.roleId)) return i.reply(eph('Você já tem esse cargo. Nada foi cobrado.'));
    if ([...db.orders.values()].some(o => o.userId === i.user.id && o.productId === prod.id)) return i.reply(eph('Essa troca já está em andamento.'));
  } else if (!prod.stock.length) return i.reply(eph('Produto sem estoque no momento.'));
  const price = economy.priceFor(prod, i.user.id);
  if (p.coins < price) return i.reply(eph(`Saldo insuficiente. Você tem **${p.coins}** e o produto custa **${price}** points.`));
  const order={id:randomUUID(),userId:i.user.id,productId:prod.id,item:prod.roleId ? `cargo:${prod.roleId}` : prod.stock[0],price,status:'pending',createdAt:new Date().toISOString()};
  const fromStock = !prod.roleId;
  const giveBack = () => { p.coins += price; if (fromStock) prod.stock.unshift(order.item); db.orders.delete(order.id); };
  p.coins -= price; if (fromStock) prod.stock.shift(); db.orders.set(order.id,order);
  try { await flushAtomic(); } catch (e) { giveBack(); return i.reply(eph('Falha ao salvar no MongoDB; compra cancelada sem entrega.')); }
  try { await deliverOrder(i.client,order); } catch {
    giveBack(); await flush().catch(()=>{});
    return i.reply(eph('Não consegui entregar. Libere suas DMs (ou, para cargos, peça à staff para checar a permissão Gerenciar Cargos). Nada foi cobrado.'));
  }
  db.orders.delete(order.id);
  try { await flush(); } catch(e) { console.error('[shop] entrega feita; limpeza da outbox será repetida no próximo checkpoint/restart:',e.message); }
  economy.consumeCoupon(i.user.id, prod); await flush().catch(() => {});
  await i.reply(eph(`${ic('check')} Troca realizada! ${order.item.startsWith('cargo:') ? 'Seu cargo foi entregue.' : 'O produto foi enviado no seu privado.'} Saldo: **${p.coins}** points.`));
  refreshShop(i.client);
  log(i.client, base().setTitle(`${ic('cart')} Troca na loja`).setDescription(`<@${i.user.id}> trocou **${price}** points por **${prod.name}**. ${fromStock ? `Estoque restante: ${prod.stock.length}` : `Cargo: <@&${order.item.slice(6)}>`}`));
}
module.exports = { listProducts, moveProduct, handleShop, publishShop, refreshShop, recoverOrders };
