const db = require('./store');
const { ic } = require('./icons');
const { base } = require('./ui');
const { position, ranking } = require('./rank');
const { divisionName } = require('./extra/progress');

function profileEmbed(user, member) {
  const p = db.players.get(user.id);
  const name = p?.base ?? member?.displayName ?? user.username;
  const pos = p ? position(p.id) : null;
  const wr = p && p.matches ? Math.round((p.wins / p.matches) * 100) : 0;
  const e = base().setTitle(`${ic('user')} ${name}`).setThumbnail(user.displayAvatarURL({ size: 256 })).addFields(
    { name: `${ic('medal')} Rank`, value: pos ? `**#${pos}**` : '`sem rank`', inline: true },
    { name: 'Divisão', value: p ? divisionName(p) : '`—`', inline: true },
    { name: 'ELO', value: `${p?.elo ?? 1000}`, inline: true },
    { name: 'ID do jogo', value: p?.gameId ? `\`${p.gameId}\`` : '`não informado`', inline: true },
    { name: 'Time', value: p?.teamId || '`não definido`', inline: true },
    { name: `${ic('swords')} Kills`, value: `${p?.kills ?? 0}`, inline: true },
    { name: `${ic('star')} Pontos de rank`, value: `${p?.points ?? 0}`, inline: true },
    { name: `${ic('coins')} Points (loja)`, value: `${p?.coins ?? 0}`, inline: true },
    { name: `${ic('trophy')} Vitórias`, value: `${p?.wins ?? 0}`, inline: true },
    { name: `${ic('x')} Derrotas`, value: `${p?.losses ?? 0}`, inline: true },
    { name: `${ic('chart')} Aproveitamento`, value: `${wr}%`, inline: true },
    { name: `${ic('swords')} Partidas`, value: `${p?.matches ?? 0}`, inline: true },
    { name: `${ic('crown')} MVPs`, value: `${p?.mvps ?? 0}`, inline: true },
    { name: `${ic('flag')} W.O.`, value: `${p?.wo ?? 0}`, inline: true },
    { name: `${ic('warn')} Advertências`, value: `${p?.warnings?.filter(w => w.status !== 'removed').length ?? 0}`, inline: true },
  );
  if (!p) e.setDescription('Este jogador ainda não jogou nenhuma fila ranked.');
  return e;
}
function topEmbed() {
  const top = ranking().slice(0, 10);
  return base().setTitle(`${ic('podium')} Top 10 do Ranking`).setDescription(top.length
    ? top.map((p, i) => `**${i + 1}.** <@${p.id}> · **${p.points}** pts · ${p.wins}V ${p.losses}D`).join('\n')
    : 'Ninguém no ranking ainda. Jogue uma fila para aparecer aqui.');
}
module.exports = { profileEmbed, topEmbed };
