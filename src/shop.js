const { StringSelectMenuBuilder, ButtonStyle, ButtonBuilder } = require('discord.js');
const db = require('./store');
const { ic } = require('./icons');
const { flush, flushAtomic } = require('./persist');
const { randomUUID } = require('crypto');
const { render, base, btn, row, eph, log } = require('./ui');
const logSale = async (client, embed) => {
  const id = db.cfg.channels.saleLogs; if (!id) return log(client, embed);
  const ch = await client.channels.fetch(id).catch(() => null);
  if (ch) await ch.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(e => console.warn('[shop] log de troca:', e.message));
  else await log(client, embed);
};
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
// Tira o "•" e os espaços invisíveis do começo do nome, que empurravam e quebravam as linhas.
const cleanTitle = s => String(s).replace(/[\u3164\u2800\u115F\u1160\uFFA0\u200B-\u200D\u2060]/g, ' ').replace(/^[\s•・·|]+/, '').replace(/\s+/g, ' ').trim() || String(s);
function block(p) {
  const pct = economy.offerPct(p.id), price = Math.max(1, Math.round(p.price * (100 - pct) / 100));
  const desc = p.desc ? `\n-# ${p.desc.replace(/\s+/g, ' ').slice(0, 80)}` : '';
  const gives = p.roleId ? `● <@&${p.roleId}>` : p.stock.length ? `● Estoque: **${p.stock.length}**` : '○ Esgotado';
  return `**${cleanTitle(p.name)}** · ${price} points${pct ? ` 🔥 -${pct}%` : ''}\n${gives}${desc}`;
}
// Tudo visível de uma vez. O Discord limita uma embed a 4096 caracteres (e 4 menus de 25 itens),
// então o que passar disso continua numa embed logo abaixo, sem páginas.
function shopMessages() {
  const first = render('shop'), intro = (first.data.description || '').slice(0, 1000);
  const chunks = [{ text: intro, items: [] }];
  for (const p of listProducts()) {
    let c = chunks[chunks.length - 1];
    const b = block(p);
    if (c.items.length >= 100 || c.text.length + b.length + 2 > 4096) chunks.push(c = { text: '', items: [] });
    c.text += `${c.text ? '\n\n' : ''}${b}`;
    c.items.push(p);
  }
  if (!db.products.size) chunks[0].text = `${intro}\n\nNenhum produto disponível no momento.`.trim();
  let from = 0;
  return chunks.map((c, n) => {
    const embed = n ? base().setColor(first.data.color) : first;
    embed.setDescription(c.text || '—');
    const components = [];
    for (let k = 0; k * 25 < c.items.length; k++) {
      const part = c.items.slice(k * 25, k * 25 + 25);
      components.push(row(new StringSelectMenuBuilder().setCustomId(`shop:buy:${k}`)
        .setPlaceholder(db.products.size > 25 ? `Trocar: produtos ${from + 1} a ${from + part.length}` : 'Selecione um produto para trocar')
        .addOptions(part.map(p => ({ label: cleanTitle(p.name).slice(0, 100), description: `${p.price} points · ${p.roleId ? 'ganha um cargo' : `estoque ${p.stock.length}`}`, value: p.id })))));
      from += part.length;
    }
    if (n === chunks.length - 1) components.push(row(btn('shop:bal', 'Meu saldo', ButtonStyle.Secondary, 'coins')));
    return { embeds: [embed], components };
  });
}
// Anuncia a troca no canal público e no canal de logs (ambos definidos no painel).
async function announceSale(i, prod, price, order, fromStock) {
  const vars = { user: `<@${i.user.id}>`, userId: i.user.id, produto: cleanTitle(prod.name), preco: price,
    quando: `<t:${Math.floor(Date.now() / 1000)}:R>`, entrega: fromStock ? `Item enviado por DM (estoque restante: ${prod.stock.length})` : `Cargo <@&${order.item.slice(6)}>` };
  const avatar = i.user.displayAvatarURL({ size: 256 });
  const name = i.member?.displayName ?? i.user.globalName ?? i.user.username;
  const pub = render('sale', vars).setAuthor({ name, iconURL: avatar }).setTimestamp(); if (!db.cfg.embeds.sale.thumb) pub.setThumbnail(avatar);
  const lg = render('saleLog', vars); if (!db.cfg.embeds.saleLog.thumb) lg.setThumbnail(avatar);
  const sid = db.cfg.channels.sales;
  if (sid) {
    const ch = await i.client.channels.fetch(sid).catch(() => null);
    const buttons = [btn(`shop:invite:${i.user.id}`, 'Trocar meus points também', ButtonStyle.Success, 'gift')];
    if (db.shopMsg?.channelId && db.shopMsg.id && i.guildId) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Abrir a loja').setURL(`https://discord.com/channels/${i.guildId}/${db.shopMsg.channelId}/${db.shopMsg.id}`));
    await ch?.send({ embeds: [pub], components: [row(...buttons)], allowedMentions: { users: [i.user.id] } }).catch(e => console.warn('[shop] anúncio público:', e.message));
  }
  await logSale(i.client, lg);
}
const shopIds = () => db.shopMsg?.ids ?? (db.shopMsg ? [db.shopMsg.id] : []);
async function publishShop(client) {
  const id = db.cfg.channels.shop; if (!id) return 'Defina o canal da loja primeiro.';
  const ch = await client.channels.fetch(id).catch(() => null); if (!ch) return 'Canal da loja inválido.';
  if (db.shopMsg) {
    const oldChannel = await client.channels.fetch(db.shopMsg.channelId).catch(() => null);
    for (const old of shopIds()) await oldChannel?.messages.fetch(old).then(m => m.delete()).catch(() => {});
  }
  const ids = [];
  for (const view of shopMessages()) ids.push((await ch.send(view)).id);
  db.shopMsg = { channelId: ch.id, id: ids[0], ids }; await flush();
  return `Loja publicada em <#${ch.id}>.`;
}
async function updateShop(client) {
  if (!db.shopMsg) return;
  const ch = await client.channels.fetch(db.shopMsg.channelId).catch(() => null); if (!ch) return;
  const views = shopMessages(), old = shopIds(), ids = [];
  for (const [n, view] of views.entries()) {
    const msg = old[n] ? await ch.messages.fetch(old[n]).catch(() => null) : null;
    ids.push(msg ? (await msg.edit(view)).id : (await ch.send(view)).id);
  }
  for (const extra of old.slice(views.length)) await ch.messages.fetch(extra).then(m => m.delete()).catch(() => {});
  db.shopMsg = { channelId: ch.id, id: ids[0], ids }; await flush();
}
// Uma atualização por vez, para não duplicar mensagens.
let queue = Promise.resolve();
const refreshShop = client => (queue = queue.then(() => updateShop(client)).catch(e => console.error('[shop refresh]', e.message)));

async function handleShop(i) {
  if (i.customId.startsWith('shop:invite:')) {
    const buyer = i.customId.split(':')[2], me = db.players.get(i.user.id), shopCh = db.cfg.channels.shop;
    const where = shopCh ? ` Vá até <#${shopCh}> e escolha um produto no menu.` : '';
    if (i.user.id === buyer) return i.reply(eph(`${ic('check')} Essa troca foi sua! Seu saldo: **${me?.coins ?? 0}** points.${where}`));
    if (!me) return i.reply(eph(`Jogue partidas ranked para ganhar points e trocar por prêmios também.${where}`));
    return i.reply(eph(`${ic('coins')} Você tem **${me.coins}** points disponíveis.${where}`));
  }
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
  await announceSale(i, prod, price, order, fromStock).catch(e => console.warn('[shop] anúncio:', e.message));
}
module.exports = { cleanTitle, listProducts, moveProduct, handleShop, publishShop, refreshShop, recoverOrders };
