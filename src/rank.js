const db = require('./store');
const { flush } = require('./persist');

const cleanName = n => n.replace(/^RANK\s*\d+\s*\|\s*/i, '');

function ensurePlayer(member) {
  let p = db.players.get(member.id);
  if (!p) {
    const custom = member.nickname ? cleanName(member.nickname) : null;
    p = { id: member.id, discordId: member.id, base: cleanName(member.displayName), custom, points: 0, elo: 1000, coins: 0, kills: 0, wins: 0, losses: 0, mvps: 0, matches: 0, history: [], warnings: [], gameId: null, teamId: null, banned: false, registeredAt: new Date().toISOString(),
      joined: db.players.size, hideRank: false, lastNick: member.nickname ?? null, seenMatches: 0 };
    db.players.set(member.id, p);
  }
  p.discordId ??= p.id; p.elo ??= 1000; p.kills ??= 0; p.history ??= []; p.warnings ??= []; p.gameId ??= null; p.teamId ??= null; p.banned ??= false; p.registeredAt ??= new Date().toISOString();
  return p;
}

// Ranking: mais pontos = melhor posição (desempate: mais vitórias, depois quem entrou primeiro).
// Só entra no ranking quem já ganhou ou perdeu uma partida.
const ranking = () => [...db.players.values()].filter(p => p.matches > 0).sort((a, b) => b.points - a.points || b.wins - a.wins || a.joined - b.joined);
const position = id => ranking().findIndex(p => p.id === id) + 1;

function nickFor(p, pos) {
  if (p.hideRank || !pos) return p.custom;   // nome normal (null = sem apelido)
  const prefix = `RANK ${pos} | `;
  return (prefix + p.base.slice(0, 32 - prefix.length));
}

// Marca quem precisa trocar de apelido. Quem acabou de jogar vai primeiro da fila.
function markNicks() {
  const prio = [], rest = [];
  ranking().forEach((p, i) => {
    if (p.hideRank) return;
    const changed = p.matches !== p.seenMatches;
    if (changed || p.lastNick !== nickFor(p, i + 1)) (changed ? prio : rest).push(p.id);
  });
  db.pendingNick = new Set([...prio, ...[...db.pendingNick].filter(id => !prio.includes(id)), ...rest.filter(id => !db.pendingNick.has(id))]);
}

// persist=false: usado pelo worker de apelidos, que deixa o checkpoint periódico gravar (evita um salvamento por apelido).
async function applyNick(client, id, persist = true) {
  const p = db.players.get(id), guild = client.guilds.cache.get(db.guildId);
  if (!p || !guild) return { ok: false, error: 'jogador ou servidor não encontrado' };
  try {
    const m = await guild.members.fetch(id);
    // A pessoa mudou o próprio apelido desde a última vez? Então esse passa a ser o nome dela.
    if ((m.nickname ?? null) !== p.lastNick) {
      p.custom = m.nickname ? cleanName(m.nickname) : null;
      p.base = p.custom ?? cleanName(m.user.displayName);
    }
    const nick = nickFor(p, position(id));
    if ((m.nickname ?? null) !== nick) await m.setNickname(nick, 'Fa1th Ranked');
    p.lastNick = nick; p.seenMatches = p.matches; if (persist) await flush();
    return { ok: true };
  } catch (e) {
    console.warn(`[nick] não consegui renomear ${id}: ${e.message} (o bot precisa de "Gerenciar Apelidos" e de um cargo ACIMA do jogador)`);
    if (persist) await flush().catch(()=>{});
    return { ok: false, error: e.message };
  }
}

// 1 apelido a cada 1,2s para respeitar o rate limit do Discord.
function startNickWorker(client) {
  let busy = false;   // não começa outro apelido enquanto o anterior não terminou (antes as chamadas se sobrepunham)
  setInterval(async () => {
    if (busy) return;
    const id = db.pendingNick.values().next().value; if (!id) return;
    busy = true;
    try { db.pendingNick.delete(id); await applyNick(client, id, false); }
    catch (e) { console.warn('[nick worker]', e.message); }
    finally { busy = false; }
  }, 1200);
}

module.exports = { cleanName, ensurePlayer, ranking, position, markNicks, applyNick, startNickWorker };
