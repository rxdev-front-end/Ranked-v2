// Vigia em thread separada. Se o bot principal parar de dar sinal de vida (event loop travado),
// um setInterval comum dentro dele não consegue fazer nada, mas esta thread consegue:
// ela encerra o processo e o Render sobe o bot de novo sozinho.
const { workerData } = require('worker_threads');
const fs = require('fs');

const beat = new Int32Array(workerData.sab);
const limitMs = workerData.limitMs;
let lastValue = Atomics.load(beat, 0), lastChange = Date.now();

// fs.writeSync escreve direto no log; console.log passaria pela thread principal, que está travada.
const say = text => { try { fs.writeSync(1, `${text}\n`); } catch {} };

setInterval(() => {
  const value = Atomics.load(beat, 0);
  if (value !== lastValue) { lastValue = value; lastChange = Date.now(); return; }
  const stuck = Date.now() - lastChange;
  if (stuck < limitMs) return;
  say(`[WATCHDOG] o bot ficou ${Math.round(stuck / 1000)}s sem responder (event loop travado). Reiniciando o processo.`);
  try { process.kill(process.pid, 'SIGKILL'); } catch {}
  process.exit(1);
}, 5000);
