// Coloca pessoas num tópico privado sem o aviso "adicionou fulano ao tópico":
// menção incluída por EDIÇÃO adiciona em silêncio. Quem não entrar assim é adicionado do jeito normal.
async function addSilently(thread, users, roles = []) {
  const ids = [...new Set(users)];
  const msg = await thread.send({ content: '\u200b.', allowedMentions: { parse: [] } }).catch(() => null);
  if (msg) {
    const content = [...ids.map(u => `<@${u}>`), ...roles.map(r => `<@&${r}>`)].join(' ');
    await msg.edit({ content, allowedMentions: { users: ids, roles } }).catch(e => console.warn('[thread]', e.message));
    await new Promise(r => setTimeout(r, 1500));
  }
  const inside = await thread.members.fetch().catch(() => null);
  for (const id of ids) if (!inside?.has(id)) await thread.members.add(id).catch(() => {});
  await msg?.delete().catch(() => {});
}
module.exports = { addSilently };
