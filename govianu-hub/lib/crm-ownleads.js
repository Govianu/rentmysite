// The "All leads" tab of each Sales person's own Google Sheet, as it is (every row, their columns), for their All Leads list.
// The sheet sync hands over the tab each time it reads it (every 15 minutes). One small file per person on disk, not in the
// hub's data file; only the last few people looked at are kept in memory.
const fs = require('fs');
const path = require('path');
const { parse } = require('./crm-leadsdata');

function create({ DATA_DIR }) {
  const DIR = path.join(DATA_DIR, 'own-leads'), KEEP = 4;
  const cache = new Map(); // uid -> { tab, sheetId, at, head, rows, rowNos } or null
  const file = (uid) => path.join(DIR, String(uid).replace(/[^\w-]/g, '_') + '.json');
  const saved = new Map(); // a fill reads the sheets several times in a row: saved once a minute at most
  function put(uid, { tab, sheetId, values, at }) {
    if (saved.get(uid)?.sheetId === sheetId && at - saved.get(uid).at < 60_000) return;
    const t = parse(values);
    if (!t.head.length || !t.rows.length) return;
    let order = t.rows.map((_, i) => i);
    if (t.dates) order = order.sort((a, b) => (t.dates[b] || -1) - (t.dates[a] || -1) || a - b); // newest first
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file(uid) + '.tmp', JSON.stringify({ tab, sheetId, at, head: t.head, rows: order.map((i) => t.rows[i]), rowNos: order.map((i) => t.rowNos[i]) }));
    fs.renameSync(file(uid) + '.tmp', file(uid));
    saved.set(uid, { sheetId, at });
    cache.delete(uid);
  }
  // null until it was read once, or when another sheet is linked now
  function get(uid, sheetId) {
    if (!sheetId) return null;
    let at = 0; try { at = fs.statSync(file(uid)).mtimeMs; } catch { /* not read yet */ } // (the sync's own process writes the file)
    let c = cache.get(uid);
    if (!c || c.at !== at) { let d = null; if (at) try { d = JSON.parse(fs.readFileSync(file(uid), 'utf8')); } catch { /* unreadable: as if not read yet */ } c = { at, d }; }
    const d = c.d;
    cache.delete(uid); cache.set(uid, c);
    while (cache.size > KEEP) cache.delete(cache.keys().next().value);
    return d && d.sheetId === sheetId ? d : null;
  }
  return { put, get };
}
module.exports = { create };
