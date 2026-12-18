// "Leads data": the Govianu leads workbook (Enquiry, Visit, every project tab, DND, Re-approach …) read into the
// dashboard, every tab kept as a table, grouped and searchable. Read-only: nothing is written back to the sheet.
// The sheet: HR / admin paste its link on the Leads data page; else CRM_LEADS_SHEET_ID, else GOV_REACH_SOURCE_ID
// (the same projects sheet the re-approach reads). It is read again every CRM_LEADS_SYNC_MIN minutes (15).
// A tab whose name looks like credentials / passwords is never read.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SECRET = /credential|password|passwd|secret|login|otp|\bpin\b/i;
const MAX_ROWS = 40000, MAX_CELL = 3000;
const tidy = (c) => String(c ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1').slice(0, MAX_CELL);
// most cells are already tidy: looked over once, without the replacements (a workbook has about a million of them)
function clean(c) {
  if (c == null || c === '') return '';
  if (typeof c !== 'string' || c.length > MAX_CELL) return tidy(c);
  let was = 32;
  for (let i = 0; i < c.length; i++) {
    const k = c.charCodeAt(i);
    if (k === 13 || k === 9 || k === 0xa0 || (k === 32 && was === 32) || k === 0xfeff) return tidy(c);
    was = k;
  }
  const first = c.charCodeAt(0);
  return first < 33 || first > 126 || was < 33 || was > 126 || c.endsWith('.0') ? tidy(c) : c;
}

// which group a tab belongs to (the order the groups are shown in)
const GROUPS = ['Leads', 'Projects', 'Re-approach', 'Lists & info'];
function groupOf(title) {
  const t = String(title).trim();
  if (/re-?approach/i.test(t)) return 'Re-approach';
  if (/^copy of|^sheet\d*$|^dnd|^projects?$|^info$|analysis/i.test(t)) return 'Lists & info';
  if (/enquir|visit|meeting|potential|lead|^rea$|report|response/i.test(t)) return 'Leads';
  return 'Projects';
}

// a date in a cell: 11.12.2026, 11/12/26, 12-Dec-2026, 12 December 2026 → UTC ms (0 if none)
function dateOfCell(v) {
  let m = String(v || '').match(/(\d{1,2})\s*[./-]+\s*(\d{1,2})\s*[./-]+\s*(\d{2,5})/);
  if (!m) {
    const w = String(v || '').match(/(\d{1,2})(?:st|nd|rd|th)?[\s./-]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s.,/-]*(\d{2,5})/i);
    if (!w) return 0;
    m = [w[0], w[1], String('janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(w[2].toLowerCase()) / 3 + 1), w[3]];
  }
  let y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  // a year typed with one digit too many (22024, 20226): the year it becomes without that digit, if only one fits
  if (m[3].length === 5) { const fit = [...new Set([...m[3]].map((_, i) => +(m[3].slice(0, i) + m[3].slice(i + 1))))].filter((x) => x >= 2000 && x <= new Date().getUTCFullYear() + 1); y = fit.length === 1 ? fit[0] : 0; }
  if (y < 1900 || y > 2200) return 0;
  const mo = +m[2], d = +m[1];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  return Date.UTC(y, mo - 1, d);
}
// header: of the first 6 rows, the one with the most plain-text cells; empty rows and columns dropped
function parse(raw) {
  const rows = (raw || []).map((r) => (r || []).map(clean));
  let hi = 0, best = -1;
  rows.slice(0, 6).forEach((r, i) => { const n = r.filter((c) => c && !/^https?:\/\//.test(c) && !/^[\d.,/ -]+$/.test(c)).length; if (n > best) { best = n; hi = i; } });
  const width = Math.max(0, ...rows.map((r) => r.length));
  const head0 = Array.from({ length: width }, (_, i) => (rows[hi] || [])[i] || '');
  const body0 = rows.slice(hi + 1).map((r, i) => ({ r, n: hi + 2 + i })).filter((x) => x.r.some(Boolean)); // n = the row number in the sheet
  const body = body0.map((x) => x.r);
  const keep = head0.map((h, i) => Boolean(h) || body.some((r) => r[i]));
  const pick = (r) => r.filter((_, i) => keep[i]);
  const head = pick(head0).map((h, i) => h.replace(/\n+/g, ' ') || 'Column ' + (i + 1));
  const out = body.slice(0, MAX_ROWS).map((r) => { const x = pick(r); while (x.length < head.length) x.push(''); return x; });
  // the date column: a header with "date", else the column where most cells are dates; used to show newest first
  const dateOf = dateOfCell;
  let dateCol = head.findIndex((h) => /^date|date$|\bdate\b/i.test(h));
  if (dateCol < 0 || out.filter((r) => dateOf(r[dateCol])).length < out.length / 3) {
    const n = head.map((_, i) => out.filter((r) => dateOf(r[i])).length);
    const m = Math.max(0, ...n);
    dateCol = m && m >= out.length / 3 ? n.indexOf(m) : -1;
  }
  const dates = dateCol >= 0 ? out.map((r) => dateOf(r[dateCol])) : null;
  return { head, rows: out, total: body.length, dateCol, dates, rowNos: body0.slice(0, MAX_ROWS).map((x) => x.n) };
}

// Google allows about 60 reads a minute: when it says "too many", wait and try again (twice)
const isQuota = (e) => /quota|rate limit|429|RESOURCE_EXHAUSTED/i.test(String(e?.message) + ' ' + JSON.stringify(e?.response?.data || ''));
async function retry(fn, waits = [35_000, 65_000]) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= waits.length || !isQuota(e)) throw e; await new Promise((r) => setTimeout(r, waits[i])); }
  }
}

// ── reading the workbook ──
// Each tab is a small file in data/leads-tabs (its rows); what there is to know about the tabs is in data/crm-leads-index.json.
// So the workbook (about a million cells) is never all in memory: a tab is opened when somebody looks at it.
const DIR = (d) => path.join(d, 'leads-tabs'), INDEX = (d) => path.join(d, 'crm-leads-index.json');
const sha = (t) => crypto.createHash('sha1').update(t).digest('hex').slice(0, 12);
async function google(id) {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw new Error('GOOGLE_SERVICE_ACCOUNT_FILE is not set in the hub .env');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
  return {
    titles: async () => ((await c.request({ url: base + '?fields=sheets.properties(title,hidden)' })).data.sheets || []).filter((s) => !s.properties.hidden).map((s) => s.properties.title),
    get: async (range) => (await c.request({ url: `${base}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE` })).data.values || [],
    // several tabs in one read
    batch: async (ranges) => ((await c.request({ url: `${base}/values:batchGet?valueRenderOption=FORMATTED_VALUE&${ranges.map((r) => 'ranges=' + encodeURIComponent(r)).join('&')}` })).data.valueRanges || []).map((v) => v.values || []),
  };
}
// prev: the index as it is now (a tab that could not be read keeps its last good copy). Gives the new index.
async function readBook({ DATA_DIR, id, prev = [], sh = null, now = Date.now }) {
  sh ||= await google(id);
  const titles = (await retry(() => sh.titles())).filter((t) => !SECRET.test(t));
  const rng = (t) => `'${t.replace(/'/g, "''")}'`;
  const old = new Map(prev.map((t) => [t.title, t])), made = new Map();
  fs.mkdirSync(DIR(DATA_DIR), { recursive: true });
  const none = (title, error) => ({ title, group: groupOf(title), head: [], total: 0, dateCol: -1, file: '', error });
  const keep = (title, values) => {
    try {
      const t = parse(values);
      // newest first when the tab has dates (rows without a date keep their place at the end)
      let order = t.rows.map((_, i) => i);
      // a date after tomorrow is a typing mistake in the sheet (14.11.2027): at the end, with the rows without a date
      const soon = Date.now() + 2 * 86_400_000, at = (i) => (t.dates[i] && t.dates[i] <= soon ? t.dates[i] : -1);
      if (t.dates) order = order.sort((a, b) => at(b) - at(a) || a - b);
      const text = JSON.stringify({ rows: order.map((i) => t.rows[i]), rowNos: order.map((i) => t.rowNos[i]) });
      const name = `${sha(title)}-${sha(text)}.json`, f = path.join(DIR(DATA_DIR), name);
      if (!fs.existsSync(f)) { fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f); } // unchanged: not written again
      made.set(title, { title, group: groupOf(title), head: t.head, total: t.total, dateCol: t.dateCol, cut: t.total > t.rows.length, file: name });
    } catch (e) { made.set(title, none(title, String(e.message).slice(0, 160))); }
  };
  // read 8 tabs per request (48 tabs = 6 reads instead of 48), each put away before the next ones are read
  for (let i = 0; i < titles.length; i += 8) {
    const part = titles.slice(i, i + 8);
    try {
      if (sh.batch) { const vals = await retry(() => sh.batch(part.map(rng))); part.forEach((t, k) => { keep(t, vals[k] || []); vals[k] = null; }); }
      else for (const t of part) keep(t, await retry(() => sh.get(rng(t))));
    } catch (e) {
      const why = String(e.message).slice(0, 160);
      for (const t of part) if (!made.has(t)) { const o = old.get(t); made.set(t, o?.file ? { ...o, stale: why } : none(t, why)); }
    }
  }
  const book = { at: now(), error: '', id, tabs: titles.map((t) => made.get(t)) };
  fs.writeFileSync(INDEX(DATA_DIR) + '.tmp', JSON.stringify(book));
  fs.renameSync(INDEX(DATA_DIR) + '.tmp', INDEX(DATA_DIR));
  return book;
}

// remote: reads the workbook in a separate process (lib/sheet-jobs.js) – the dashboard does not wait for it
function create({ DATA_DIR, db, save, now, remote = null, reads = true }) {
  let book = { at: 0, error: '', tabs: [] };
  try { book = JSON.parse(fs.readFileSync(INDEX(DATA_DIR), 'utf8')); } catch { /* first run */ }
  const sheetId = () => String(db.settings.leadsSheetId || process.env.CRM_LEADS_SHEET_ID || process.env.GOV_REACH_SOURCE_ID || '').trim();
  const url = () => (sheetId() ? `https://docs.google.com/spreadsheets/d/${sheetId()}/edit` : '');

  let api = null; // (tests)
  let running = null;
  // fresh: after a write – a read already under way may have the rows from before it, so read once more after that one
  async function sync({ fresh = false } = {}) {
    if (!reads) return null;
    if (running) return fresh ? running.catch(() => {}).then(() => sync()) : running;
    running = (async () => {
      const id = sheetId();
      if (!id) throw new Error('No leads sheet yet – paste its link on the Leads data page');
      const prev = book.id === id ? book.tabs || [] : [];
      book = remote && !api ? await remote({ DATA_DIR, id, prev }) : await readBook({ DATA_DIR, id, prev, now, sh: api ? await api(id) : null });
      tidyUp();
      return summary();
    })().catch((e) => { book.error = String(e.message).slice(0, 200); book.errorAt = now(); throw e; }).finally(() => { running = null; });
    return running;
  }
  // files of tabs as they were before
  function tidyUp() {
    const used = new Set(book.tabs.map((t) => t.file));
    try { for (const f of fs.readdirSync(DIR(DATA_DIR))) if (!used.has(f)) fs.unlinkSync(path.join(DIR(DATA_DIR), f)); } catch (e) { console.error('[leads data] old files', e.message); }
    for (const f of open.keys()) if (!used.has(f)) open.delete(f);
    fs.rm(path.join(DATA_DIR, 'crm-leads.json'), { force: true }, () => {}); // the one big file used before
  }
  // the tabs looked at last, at most about 400,000 cells together
  const open = new Map();
  function rowsOf(t) {
    if (!t.file) return { rows: [], rowNos: [] };
    let d = open.get(t.file);
    if (!d) {
      try { d = JSON.parse(fs.readFileSync(path.join(DIR(DATA_DIR), t.file), 'utf8')); } catch (e) { console.error('[leads data]', t.title, e.message); return { rows: [], rowNos: [] }; }
      d.cells = d.rows.length * (t.head.length || 1);
    }
    open.delete(t.file); open.set(t.file, d);
    let sum = 0; for (const x of open.values()) sum += x.cells;
    for (const [f, x] of open) { if (sum <= 400_000 || f === t.file) break; open.delete(f); sum -= x.cells; }
    return d;
  }
  const full = (t) => { const d = rowsOf(t); return { ...t, rows: d.rows, rowNos: d.rowNos }; };

  function summary() {
    return {
      connected: Boolean(sheetId()), url: url(), at: book.at || null, error: book.error || '', groups: GROUPS,
      tabs: (book.id && book.id !== sheetId() ? [] : book.tabs || []).map((t) => ({ title: t.title, group: t.group, total: t.total, cols: t.head.length, error: t.error || '', sorted: t.dateCol >= 0, cut: Boolean(t.cut) })),
    };
  }

  // one tab, a page at a time; q searches every cell (and phone numbers by their digits)
  function page(title, { q = '', page: p = 1, per = 50, filter = null } = {}) {
    const t = (book.tabs || []).find((x) => x.title === title);
    if (!t) { const e = new Error('This tab is not in the dashboard yet – press Sync now'); e.status = 404; throw e; }
    let rows = rowsOf(t).rows;
    if (filter) rows = rows.filter((r) => filter(r, t.head));
    const s = String(q || '').trim().toLowerCase(), dg = s.replace(/\D/g, '');
    if (s) rows = rows.filter((r) => r.some((c) => { const lc = c.toLowerCase(); return lc.includes(s) || (dg.length >= 4 && dg === s.replace(/[\s+-]/g, '') && c.replace(/\D/g, '').includes(dg)); }));
    per = Math.max(10, Math.min(200, Number(per) || 50));
    const pages = Math.max(1, Math.ceil(rows.length / per));
    p = Math.max(1, Math.min(pages, Number(p) || 1));
    return { title: t.title, group: t.group, head: t.head, rows: rows.slice((p - 1) * per, p * per), total: t.total, found: rows.length, page: p, pages, per, dateCol: t.dateCol, at: book.at, error: t.error || '', stale: t.stale || '' };
  }

  function link(raw) {
    const m = String(raw || '').match(/\/d\/([a-zA-Z0-9_-]{20,})/) || String(raw || '').match(/^([a-zA-Z0-9_-]{20,})$/);
    if (!m) { const e = new Error('Paste the Google Sheet link'); e.status = 400; throw e; }
    db.settings.leadsSheetId = m[1];
    save();
    return m[1];
  }

  let started = false;
  function start() {
    if (started || !process.env.GOOGLE_SERVICE_ACCOUNT_FILE) return;
    started = true;
    const min = Math.max(5, Number(process.env.CRM_LEADS_SYNC_MIN) || 15);
    setTimeout(() => sync().catch((e) => console.error('[leads data]', e.message)), book.at ? 45_000 : 4_000).unref?.();
    setInterval(() => sync().catch((e) => console.error('[leads data]', e.message)), min * 60_000).unref?.();
  }

  const tab = (title) => { const t = (book.tabs || []).find((x) => x.title === title); return t ? full(t) : null; };
  // only the header row (without opening the tab); null when there is no such tab
  const head = (title) => (book.tabs || []).find((x) => x.title === title)?.head || null;
  // changes only when something in the sheet changed
  let revOf = null, revIs = '';
  const rev = () => { if (revOf !== book) { revOf = book; revIs = sha(JSON.stringify((book.tabs || []).map((t) => [t.title, t.file, t.head]))); } return revIs; };
  return { sync, summary, page, link, start, sheetId, tab, head, rev, at: () => book.at || 0, setApi: (f) => { api = f; } };
}

module.exports = { clean, tidy, create, readBook, parse, groupOf, SECRET, dateOfCell, retry, isQuota };
