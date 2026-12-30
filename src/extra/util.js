const db = require('../store');
const { base } = require('../ui');
const { ensurePlayer } = require('../rank');

const quiet = { allowedMentions: { parse: [], repliedUser: false } };
const say = (m, content) => m.reply({ content: String(content).slice(0, 2000), ...quiet });
const box = (title, text) => base().setTitle(title.slice(0, 256)).setDescription((text || 'Nada por aqui ainda.').slice(0, 4000));
const show = (m, title, text) => m.reply({ embeds: [box(title, text)], ...quiet });
const fail = msg => { const e = new Error(msg); e.user = true; throw e; };
const num = (v, min = 1) => { const n = Number(v); if (!/^\d{1,9}$/.test(String(v)) || n < min) fail('Informe um número válido.'); return n; };
const pay = (p, value) => { if (p.coins < value) fail(`Saldo insuficiente: você tem ${p.coins} points.`); p.coins -= value; };
async function getPlayer(guild, id) {
  const member = await guild.members.fetch(id).catch(() => null);
  if (!member || member.user.bot) fail('Usuário não encontrado.');
  return ensurePlayer(member);
}
const userId = s => String(s || '').match(/\d{17,20}/)?.[0] ?? fail('Marque o usuário.');
module.exports = { db, quiet, say, box, show, fail, num, pay, getPlayer, userId };
