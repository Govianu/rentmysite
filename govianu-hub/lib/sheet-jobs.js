// Runs the heavy Google Sheets work in lib/sheet-worker.js, one job after another.
const path = require('path');
const { fork } = require('child_process');
const MAX_MS = 15 * 60_000;
let last = Promise.resolve();
function one(job, args, onMail) {
  return new Promise((resolve, reject) => {
    const p = fork(path.join(__dirname, 'sheet-worker.js'), [], { execArgv: ['--max-old-space-size=700'], env: { ...process.env, GSHEETS_PER_MIN: '20' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    let done = false;
    const end = (f, v) => { if (done) return; done = true; clearTimeout(t); f(v); };
    const t = setTimeout(() => { end(reject, new Error('Reading the sheets took too long – it is tried again in a few minutes')); p.kill('SIGKILL'); }, MAX_MS);
    p.on('message', (m) => {
      if (m.mail) return onMail?.(...m.mail);
      if (m.ok) return end(resolve, m.value);
      const x = m.error || {};
      end(reject, Object.assign(new Error(x.message || 'The sheets could not be read'), { status: x.status, code: x.code, cfg: x.cfg, response: x.http || x.data ? { status: x.http, data: x.data } : undefined }));
    });
    p.on('error', (e) => end(reject, e));
    p.on('exit', (code, sig) => end(reject, new Error(`Reading the sheets stopped early (${sig || code}) – it is tried again in a few minutes`)));
    p.send({ job, args }, (e) => { if (e) end(reject, e); });
  });
}
function run(job, args, onMail) { // args: a value, or a function giving it when the job's turn comes
  const r = last.then(() => one(job, typeof args === 'function' ? args() : args, onMail));
  last = r.catch(() => {});
  return r;
}
module.exports = { run };
