// Liga/desliga filas, quem pode criar e montagem manual de times (!filas e !montar).
const db = require('../store');
const { isAdmin, mention, base } = require('../ui');
const { ensurePlayer } = require('../rank');
const { flush, flushAtomic, writeAudit } = require('../persist');

const TYPES = { mob: 'mob', mobile: 'mob', emu: 'emu', emulador: 'emu', misto: 'mixed', mista: 'mixed', mixed: 'mixed', aposta: 'bet', bet: 'bet' };
const LABEL = { mob: 'Mobile', emu: 'Emulador', mixed: 'Mista', bet: 'Apostas' };
const typeOf = channelId => Object.keys(LABEL).find(t => db.cfg.channels[t].includes(channelId)) ?? null;
const allowed = member => isAdmin(member) || db.cfg.fila.users.includes(member?.id) || !!member?.roles.cache.some(r => db.cfg.fila.roles.includes(r.id));
// Motivo do bloqueio, ou null se o tipo está ligado.
const blocked = type => !db.cfg.fila.on ? 'As filas estão desligadas no momento.' : db.cfg.fila.off.includes(type) ? `As filas ${LABEL[type]} estão desligadas no momento.` : null;

const reply = (m, content) => m.reply({ content, allowedMentions: { parse: [], repliedUser: false } });

const status = () => {
  const f = db.cfg.fila;
  return `Filas: **${f.on ? 'ligadas' : 'desligadas'}**\n${Object.entries(LABEL).map(([k, v]) => `${v}: ${blocked(k) ? '🔴' : '🟢'}`).join(' · ')}\nCriação restrita a permitidos: **${f.restrict ? 'sim' : 'não'}**\nPermitidos: ${[...f.users.map(mention), ...f.roles.map(r => `<@&${r}>`)].join(' ') || '—'}\n\n\`!filas on|off [mobile|emu|misto|aposta]\`\n\`!filas permitir|remover @usuario ou @cargo\`\n\`!filas restrito on|off\`\n\`!montar 2v2 @a @b vs @c @d\``.replace(/!/g, db.cfg.prefix);
};

async function admin(m, args, client, member) {
  if (!isAdmin(member)) return reply(m, 'Somente administradores.');
  const f = db.cfg.fila, [sub = '', arg = ''] = args.toLowerCase().split(/\s+/);
  if (!sub || sub === 'status') return m.reply({ embeds: [base().setTitle('Controle de filas').setDescription(status())], allowedMentions: { parse: [], repliedUser: false } });
  let done;
  if (sub === 'on' || sub === 'off') {
    const type = TYPES[arg], on = sub === 'on';
    if (arg && !type) return reply(m, 'Tipo inválido. Use mobile, emu, misto ou aposta.');
    if (!type) { f.on = on; if (on) f.off = []; }
    else {
      f.off = f.off.filter(t => t !== type);
      if (!on) f.off.push(type); else if (!f.on) { f.on = true; f.off = Object.keys(LABEL).filter(t => t !== type); }
    }
    const closed = on ? 0 : await require('../queue').closeQueues(client, type);
    done = `${type ? `Filas ${LABEL[type]}` : 'Todas as filas'} ${on ? 'ligadas' : 'desligadas'}.${closed ? ` ${closed} fila(s) aberta(s) encerrada(s).` : ''}`;
  } else if (sub === 'permitir' || sub === 'remover') {
    const role = args.match(/<@&(\d{17,20})>/)?.[1], user = args.match(/<@!?(\d{17,20})>/)?.[1], id = role || user;
    if (!id) return reply(m, 'Marque um usuário ou cargo.');
    const key = role ? 'roles' : 'users';
    f[key] = f[key].filter(x => x !== id); if (sub === 'permitir') f[key].push(id);
    done = `${role ? `<@&${id}>` : mention(id)} ${sub === 'permitir' ? 'agora pode' : 'não pode mais'} montar filas.`;
  } else if (sub === 'restrito' && (arg === 'on' || arg === 'off')) {
    f.restrict = arg === 'on';
    done = f.restrict ? 'Agora só admins e permitidos criam filas.' : 'Qualquer jogador pode criar fila.';
  } else return reply(m, status());
  await flush(); await writeAudit({ action: 'filas', actorId: m.author.id, args: args.slice(0, 200) });
  return reply(m, done);
}

async function build(m, args, client, member) {
  const type = typeOf(m.channelId);
  if (!type) return;   // canal sem fila: silêncio
  if (!allowed(member)) return reply(m, 'Somente admins e usuários permitidos podem montar filas.');
  if (type === 'bet') return reply(m, 'Fila montada não funciona em canal de aposta.');
  if (blocked(type)) return reply(m, blocked(type));
  const match = args.match(/^(1v1|2v2|3v3|4v4)\s+([\s\S]+)$/i);
  const usage = `Use: \`${db.cfg.prefix}montar 2v2 @a @b vs @c @d\` (vagas sem marcação ficam abertas).`;
  if (!match) return reply(m, usage);
  const mode = match[1].toLowerCase(), size = db.MODES[mode];
  const sides = match[2].trim().split(/(?:^|\s+)(?:vs|x)(?:\s+|$)/i);
  if (sides.length > 2 || sides.some(s => s.replace(/<@!?\d{17,20}>/g, '').trim())) return reply(m, usage);
  const teams = [0, 1].map(i => [...(sides[i] || '').matchAll(/<@!?(\d{17,20})>/g)].map(x => x[1]));
  const all = teams.flat();
  if (!teams[0].length) return reply(m, usage);
  if (teams.some(t => t.length > size)) return reply(m, `Cada equipe em ${mode} tem no máximo ${size} jogador(es).`);
  if (new Set(all).size !== all.length) return reply(m, 'Há jogador repetido.');
  for (const id of all) {
    const target = await m.guild.members.fetch(id).catch(() => null);
    if (!target || target.user.bot) return reply(m, `${mention(id)} não é um jogador válido.`);
    ensurePlayer(target);
  }
  const { activeOf, queueView, startMatch } = require('../queue'), flow = require('./flow');
  const msg = await m.channel.send({ content: 'Montando fila...' });
  // Confere e reserva sem await no meio, para ninguém entrar em duas filas.
  const busy = all.filter(id => activeOf(id));
  if (busy.length) return msg.edit({ content: `Já em fila ou partida: ${busy.map(mention).join(' ')}`, allowedMentions: { parse: [] } });
  const full = all.length === size * 2;
  const q = { id: msg.id, channelId: m.channelId, ownerId: all.includes(m.author.id) ? m.author.id : all[0], hostId: m.author.id, custom: true, mode, type, stake: 0, size, teams, status: full ? 'started' : 'open', lastActivity: Date.now() };
  db.queues.set(q.id, q);
  await flushAtomic();
  await writeAudit({ action: 'filas:montar', actorId: m.author.id, args: args.slice(0, 200) });
  await msg.edit({ content: '', ...queueView(q) });
  if (full) await flow.launch(client, q, msg, startMatch);
}

// Retorna true quando a mensagem era um comando daqui.
async function handle(m, txt, client) {
  if (!txt.startsWith(db.cfg.prefix)) return false;
  const match = txt.slice(db.cfg.prefix.length).match(/^(filas|montar)(?:\s+([\s\S]*))?$/i);
  if (!match) return false;
  const member = await m.guild.members.fetch(m.author.id);
  await (match[1].toLowerCase() === 'filas' ? admin : build)(m, (match[2] || '').trim(), client, member);
  return true;
}

module.exports = { handle, typeOf, allowed, blocked };
