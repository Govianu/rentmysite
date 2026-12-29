// Google Sheets quota guard. Google allows one key about 60 reads and 60 writes a minute; the hub's jobs (main sheet
// sync, Sales lead sheets, project sync, re-approach, potentials …) all share one key and used to read in bursts,
// so a sync sometimes failed with "Quota exceeded … Read requests per minute per user".
// Loaded once per process: every Sheets call made through google-auth-library waits for a free slot (a rolling
// one-minute window), and a "too many requests" answer is waited out and tried again instead of failing.
// The hub and its sheet worker each get part of the minute (GSHEETS_PER_MIN, set by lib/sheet-jobs.js for the worker).
const HOST = 'sheets.googleapis.com';
const WAITS = [15_000, 30_000, 60_000]; // after a "too many requests" answer

function limiter(perMin, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const at = []; let chain = Promise.resolve();
  // one at a time through the queue, so the window is never overshot by callers racing each other
  const take = () => (chain = chain.then(async () => {
    for (;;) {
      const t = now();
      while (at.length && t - at[0] >= 60_000) at.shift();
      if (at.length < perMin) { at.push(t); return; }
      await sleep(60_000 - (t - at[0]) + 50);
    }
  }));
  return { take, used: () => at.filter((t) => now() - t < 60_000).length };
}

const tooMany = (e) => {
  const s = e?.response?.status ?? e?.status ?? e?.code;
  const why = JSON.stringify(e?.response?.data || '') + ' ' + String(e?.message || '');
  return s === 429 || Number(s) === 429 || ((s === 403 || Number(s) === 403) && /rate ?limit|quota/i.test(why));
};

function urlOf(o) { return typeof o === 'string' ? o : String(o?.url || ''); }

function install({ perMin = Number(process.env.GSHEETS_PER_MIN) || 40, sleep } = {}) {
  let lib; try { lib = require('google-auth-library'); } catch { return false; }
  const proto = lib.OAuth2Client && lib.OAuth2Client.prototype;
  if (!proto || proto.__gquota) return false;
  const reads = limiter(perMin, Date.now, sleep), writes = limiter(perMin, Date.now, sleep);
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const orig = proto.request;
  proto.request = async function (opts, cb) {
    if (cb || !urlOf(opts).includes(HOST)) return orig.call(this, opts, cb);
    const write = String((opts && opts.method) || 'GET').toUpperCase() !== 'GET';
    for (let i = 0; ; i++) {
      await (write ? writes : reads).take();
      try { return await orig.call(this, opts); }
      catch (e) {
        if (!tooMany(e) || i >= WAITS.length) throw e;
        console.log(`[sheets quota] Google said too many ${write ? 'writes' : 'reads'} – waiting ${WAITS[i] / 1000}s and trying again`);
        await wait(WAITS[i]);
      }
    }
  };
  proto.__gquota = { reads, writes, perMin };
  return true;
}

module.exports = { install, limiter, tooMany };
