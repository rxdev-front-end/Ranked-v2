// Diária, transferências, ofertas, cupons, palpites e sorteios.
const { db, box, fail, pay, num } = require('./util');
const { today } = require('./progress');

function daily(p) {
  if (p.dailyDay === today()) fail('Você já pegou a recompensa de hoje.');
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  p.dailyRun = p.dailyDay === yesterday ? (p.dailyRun ?? 0) + 1 : 1;
  p.dailyDay = today();
  const value = db.cfg.x.daily + Math.min(p.dailyRun - 1, 6) * 10;
  p.coins += value;
  return `+${value} points (dia ${p.dailyRun} seguido). Saldo: ${p.coins}.`;
}

function transfer(from, to, value) {
  if (from.id === to.id) fail('Você não pode enviar para si mesmo.');
  if (!from.totalMatches && !from.matches) fail('Jogue pelo menos uma partida antes de transferir.');
  pay(from, value); to.coins += value;
}

// ── Ofertas e cupons ──
function offerPct(productId) {
  const o = db.extra.offers[productId];
  return o && o.until > Date.now() ? o.pct : 0;
}
function priceFor(prod, userId) {
  const coupon = db.extra.coupons[db.extra.applied[userId]];
  const pct = Math.max(offerPct(prod.id), coupon?.uses > 0 ? coupon.pct : 0);
  return Math.max(1, Math.round(prod.price * (100 - pct) / 100));
}
function consumeCoupon(userId, prod) {
  const code = db.extra.applied[userId], coupon = db.extra.coupons[code];
  if (!coupon || coupon.uses < 1 || coupon.pct <= offerPct(prod.id)) return;
  coupon.uses--; coupon.users.push(userId); delete db.extra.applied[userId];
}
function applyCoupon(userId, code) {
  const c = db.extra.coupons[code];
  if (!c || c.uses < 1) fail('Cupom inválido ou esgotado.');
  if (c.users.includes(userId)) fail('Você já usou este cupom.');
  db.extra.applied[userId] = code;
  return `Cupom aplicado: ${c.pct}% na sua próxima compra.`;
}

// ── Palpites (bolo dividido entre quem acerta) ──
function predict(p, n, team, value) {
  const m = [...db.matches.values()].find(x => x.n === n);
  if (!m || m.closing || m.settled) fail('Partida não encontrada ou já encerrada.');
  if (m.teams.flat().includes(p.id)) fail('Quem está jogando não pode palpitar.');
  if (m.winner !== null || m.pending.win || Date.now() - (m.createdAt ?? 0) > db.cfg.x.predictMinutes * 60000) fail('Os palpites desta partida já fecharam.');
  const list = db.extra.preds[n] ??= {};
  if (list[p.id]) fail('Você já palpitou nesta partida.');
  pay(p, value); list[p.id] = { team, value };
}
function settlePredictions(n, winner) {
  const list = Object.entries(db.extra.preds[n] ?? {});
  delete db.extra.preds[n];
  if (!list.length) return null;
  const pot = list.reduce((s, [, x]) => s + x.value, 0);
  const winners = list.filter(([, x]) => x.team === winner);
  const stake = winners.reduce((s, [, x]) => s + x.value, 0);
  // sem vencedor (cancelada) ou ninguém acertou: devolve
  if (winner === null || !stake) { for (const [id, x] of list) db.players.get(id).coins += x.value; return 'Palpites devolvidos.'; }
  return winners.map(([id, x]) => { const prize = Math.floor(pot * x.value / stake); db.players.get(id).coins += prize; return `<@${id}> +${prize}`; }).join(' · ');
}

// ── Sorteios ──
async function createRaffle(channel, minutes, price, prize) {
  const msg = await channel.send({ embeds: [box('Sorteio', `**${prize}**\nEntrada: ${price} points\nEncerra <t:${Math.floor(Date.now() / 1000 + minutes * 60)}:R>\n\nUse \`${db.cfg.prefix}sorteio entrar\``)] });
  db.extra.raffles[msg.id] = { channelId: channel.id, prize, price, ends: Date.now() + minutes * 60000, users: [] };
}
function joinRaffle(p, channelId) {
  const r = Object.values(db.extra.raffles).find(x => x.channelId === channelId);
  if (!r) fail('Não há sorteio neste canal.');
  if (r.users.includes(p.id)) fail('Você já está participando.');
  pay(p, r.price); r.users.push(p.id);
  return `Você entrou no sorteio de **${r.prize}** (${r.users.length} participantes).`;
}
async function drawRaffles(client) {
  for (const [id, r] of Object.entries(db.extra.raffles)) {
    if (r.ends > Date.now()) continue;
    delete db.extra.raffles[id];
    const winner = r.users[Math.floor(Math.random() * r.users.length)];
    // prêmio "N points" é creditado sozinho; outros a staff entrega
    const points = r.prize.match(/^(\d+)\s*points?$/i);
    if (winner && points) db.players.get(winner).coins += Number(points[1]);
    const channel = await client.channels.fetch(r.channelId).catch(() => null);
    await channel?.send({ content: winner ? `<@${winner}>` : '', embeds: [box('Sorteio encerrado', winner ? `<@${winner}> ganhou **${r.prize}**!` : 'Ninguém participou.')] }).catch(() => {});
  }
}

module.exports = { daily, transfer, priceFor, offerPct, consumeCoupon, applyCoupon, predict, settlePredictions, createRaffle, joinRaffle, drawRaffles };
