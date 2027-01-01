// !diag: mostra no Discord o que o bot está recebendo, sem precisar abrir o log do servidor.
const db = require('./store');
const persist = require('./persist');

const boot = Date.now(), instance = Math.random().toString(36).slice(2, 7);
const state = { click: null, error: null, limit: null };
const ago = t => `há ${Math.round((Date.now() - t) / 1000)}s`;
const short = e => String(e?.message ?? e).slice(0, 200);

function clicked(i) { state.click = { id: i.customId ?? i.commandName, at: Date.now(), delay: Date.now() - (i.createdTimestamp ?? Date.now()), result: 'sem resposta até agora' }; return state.click; }
const failed = e => { state.error = { text: short(e), at: Date.now() }; };
const watch = client => client.rest?.on('rateLimited', r => { state.limit = { text: `${r.method} ${r.route} (${Math.round((r.retryAfter ?? r.timeToReset ?? 0) / 1000)}s)`, at: Date.now() }; });

async function handle(m, txt, client, isAdmin) {
  if (txt.toLowerCase() !== `${db.cfg.prefix}diag` || !isAdmin(m.member)) return false;
  const app = await client.rest.get('/applications/@me').catch(() => null);
  const s = persist.status, c = state.click;
  const lines = [
    `Instância \`${instance}\` · ligada ${ago(boot)} · ping ${client.ws.ping}ms`,
    `Último clique: ${c ? `\`${c.id}\` ${ago(c.at)} · atraso ${c.delay}ms · ${c.result}` : '**nenhum recebido desde que ligou**'}`,
    `Endpoint de interações: ${!app ? 'não consegui consultar' : app.interactions_endpoint_url ? '**PREENCHIDO (apague no Developer Portal)**' : 'vazio (certo)'}`,
    `MongoDB: ${s.saving ? `salvando ${ago(s.saving)}` : 'parado'} · último salvamento ${s.ok ? ago(s.ok) : 'nenhum'}${s.error ? ` · erro: ${s.error}` : ''}`,
    `Limite do Discord: ${state.limit ? `${state.limit.text} ${ago(state.limit.at)}` : 'nenhum'}`,
    `Último erro: ${state.error ? `${state.error.text} (${ago(state.error.at)})` : 'nenhum'}`,
  ];
  await m.reply({ content: lines.join('\n'), allowedMentions: { parse: [], repliedUser: false } });
  return true;
}
module.exports = { clicked, failed, watch, handle };
