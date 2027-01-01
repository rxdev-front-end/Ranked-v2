// Conexão com o Discord sem loop de reinício: o servidor HTTP continua no ar e mostra o motivo da falha.
const estado = { texto: 'iniciando', desde: Date.now(), pronto: false };
const definir = (texto, log = true) => { estado.texto = texto; estado.desde = Date.now(); if (log) console.log(`[CONEXAO] ${texto}`); };
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function conectar(client, token, { fetchFn = fetch, sleep = dormir, exit = process.exit, limiteMs = 120000 } = {}) {
  client.once('clientReady', () => { estado.pronto = true; definir('conectado'); });
  // 1) Pergunta ao Discord se dá para conectar, antes de gastar um login.
  let espera = 60000;
  for (;;) {
    let falha, aguardar = espera;
    try {
      const r = await fetchFn('https://discord.com/api/v10/gateway/bot', { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const s = (await r.json()).session_start_limit;
        if (!s || s.remaining > 0) { definir(`entrando no Discord (logins restantes hoje: ${s ? `${s.remaining}/${s.total}` : '?'})`); break; }
        falha = 'limite diário de logins esgotado (bot reiniciando demais ou o mesmo TOKEN em vários serviços)';
        aguardar = s.reset_after + 5000;
      } else if (r.status === 401) { falha = 'TOKEN inválido (gere outro no Developer Portal e atualize no Render)'; aguardar = 30 * 60000; }
      else {
        const retry = Number(r.headers.get('retry-after')) * 1000 || 0;
        falha = r.status === 429 ? 'Discord bloqueou este servidor por excesso de requisições (HTTP 429)' : `Discord respondeu HTTP ${r.status}`;
        aguardar = Math.max(retry, espera);
      }
    } catch (e) { falha = `sem acesso ao Discord: ${e.message}`; }
    definir(`${falha}. Nova tentativa em ${Math.round(aguardar / 1000)}s`);
    await sleep(aguardar);
    espera = Math.min(espera * 2, 15 * 60000);
  }
  // 2) Login. Se falhar ou travar, espera 5 min (com o HTTP no ar) antes de reiniciar.
  let timer;
  try {
    await Promise.race([client.login(token).then(() => new Promise(r => (estado.pronto ? r() : client.once('clientReady', r)))),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('o gateway não respondeu')), limiteMs); })]);
  } catch (e) {
    definir(`falha no login: ${e.message}. Reiniciando em 5 min`);
    await sleep(5 * 60000);
    exit(1);
  } finally { clearTimeout(timer); }
}

// Só reinicia se o bot JÁ tinha conectado e ficou 5 min sem conexão.
function vigiar(client, exit = process.exit) {
  let caiu = null;
  setInterval(() => {
    if (!estado.pronto) return;
    if (client.ws.status === 0) { if (caiu) definir('conectado'); caiu = null; return; }
    if (!caiu) { caiu = Date.now(); definir('conexão com o Discord caiu, reconectando'); }
    else if (Date.now() - caiu > 5 * 60000) { console.error('[WATCHDOG] 5 min sem Discord. Reiniciando.'); exit(1); }
  }, 30000).unref();
}
module.exports = { estado, definir, conectar, vigiar };
