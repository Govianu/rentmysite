// Saves a big JSON file without holding the server up: the data is turned into text a small piece at a time (the server
// answers requests in between) and goes to a temporary file that replaces the old one only when it is complete.
// save() = soon, in pieces; flush() = now, in one go (before the process stops).
const fs = require('fs');

// the JSON text of `obj` in pieces; long lists and big maps are split up
function* pieces(obj, skip = []) {
  let first = true;
  yield '{';
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (skip.includes(k) || v === undefined || typeof v === 'function') continue;
    const lead = (first ? '' : ',') + JSON.stringify(k) + ':'; first = false;
    if (Array.isArray(v) && v.length > 500) {
      const all = v.slice(); // (the list may be added to or cut while it is being written)
      yield lead + '[';
      for (let i = 0; i < all.length; i += 500) yield (i ? ',' : '') + JSON.stringify(all.slice(i, i + 500)).slice(1, -1);
      yield ']';
    } else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.toJSON !== 'function' && Object.keys(v).length > 300) {
      const keys = Object.keys(v);
      yield lead + '{';
      let any = false;
      for (let i = 0; i < keys.length; i += 300) {
        const part = {};
        for (const x of keys.slice(i, i + 300)) if (v[x] !== undefined) part[x] = v[x];
        const t = JSON.stringify(part).slice(1, -1);
        if (t) { yield (any ? ',' : '') + t; any = true; }
      }
      yield '}';
    } else yield lead + JSON.stringify(v);
  }
  yield '}';
}

// a map with a "__proto__" key or the like is not expected here; the result is the same text JSON.stringify would give
function create(file, get, { wait = 1000, most = 5000, skip = [], before = () => {}, name = 'data' } = {}) {
  let timer = null, firstAt = 0, writing = null, round = 0, dirty = false, took = 0, endAt = 0;
  function save() {
    dirty = true;
    const t = Date.now();
    if (!firstAt) firstAt = t;
    clearTimeout(timer);
    // a big file is written less often: at most a tenth of the time goes into saving
    const rest = Math.max(0, endAt + Math.min(30_000, took * 10) - t);
    timer = setTimeout(write, Math.max(rest, t - firstAt > most ? 0 : wait));
  }
  async function write() {
    clearTimeout(timer);
    if (writing) return writing.then(() => { if (dirty) save(); });
    const mine = ++round, tmp = file + '.new', t0 = Date.now();
    firstAt = 0; dirty = false;
    writing = (async () => {
      let fd = null;
      try {
        before();
        fd = await fs.promises.open(tmp, 'w');
        let buf = [], size = 0, at = Date.now();
        for (const p of pieces(get(), skip)) {
          buf.push(p); size += p.length;
          if (size > 500_000) { await fd.write(buf.join('')); buf = []; size = 0; }
          if (Date.now() - at > 15) { await new Promise((r) => setImmediate(r)); at = Date.now(); }
          if (mine !== round) break; // flush() wrote the file meanwhile
        }
        if (buf.length) await fd.write(buf.join(''));
        await fd.close(); fd = null;
        if (mine === round) fs.renameSync(tmp, file);
      } catch (e) {
        console.error(`[${name}] save`, e.message); dirty = true;
        setTimeout(() => { if (dirty) save(); }, 5000).unref?.();
      } finally {
        if (fd) await fd.close().catch(() => {});
        took = Date.now() - t0; endAt = Date.now(); writing = null;
      }
    })();
    return writing;
  }
  function flush() {
    clearTimeout(timer); round++; firstAt = 0; dirty = false;
    before();
    const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w');
    try { for (const p of pieces(get(), skip)) fs.writeSync(fd, p); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  }
  return { save, flush, write, dirty: () => dirty || Boolean(writing) };
}
module.exports = { create, pieces };
