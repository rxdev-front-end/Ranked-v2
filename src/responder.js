// Responde botões, menus e formulários numa chamada só (a resposta direta da interação).
// Antes o bot fazia "confirmar e editar depois"; a segunda chamada (webhook) podia ficar minutos presa.
// Só confirma antes se o processamento estiver demorando, para não estourar o limite de 3 s do Discord.
const { MessageFlags } = require('discord.js');

const DEFER_AFTER_MS = 1800;

async function respond(i, handler, editLater, deferAfter = DEFER_AFTER_MS) {
  const canUpdate = !i.isModalSubmit?.() || !!i.isFromMessage?.();
  let ack = null;   // primeira resposta enviada (ou em envio)
  const pending = () => !ack && !i.deferred && !i.replied;
  const defer = () => (ack = canUpdate ? i.deferUpdate() : i.deferReply({ flags: MessageFlags.Ephemeral }));
  const timer = setTimeout(() => { if (pending()) defer().catch(e => console.warn(`[INT] ${i.customId}: não consegui confirmar: ${e.message}`)); }, deferAfter);
  const first = send => { clearTimeout(timer); return (ack = send()); };

  const proxy = new Proxy(i, { get(target, prop) {
    if (prop === 'reply') return async options => {
      if (pending()) return first(() => target.reply(options));
      await ack;
      return target.followUp(options);
    };
    if (prop === 'update') return async options => {
      if (pending()) return first(() => (canUpdate ? target.update(options) : target.reply({ ...options, flags: MessageFlags.Ephemeral })));
      await ack;
      return editLater(target, options);
    };
    if (prop === 'showModal') return modal => first(() => target.showModal(modal));
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});

  try {
    await handler(proxy);
    if (pending()) await defer();   // o handler não respondeu nada: só confirma o clique
    else await ack;
  } finally { clearTimeout(timer); }
}
module.exports = { respond };
