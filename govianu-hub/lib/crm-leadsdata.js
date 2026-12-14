// "Leads data": the Govianu leads workbook (Enquiry, Visit, every project tab, DND, Re-approach …) read into the
// dashboard, every tab kept as a table, grouped and searchable. Read-only: nothing is written back to the sheet.
// The sheet: HR / admin paste its link on the Leads data page; else CRM_LEADS_SHEET_ID, else GOV_REACH_SOURCE_ID
// (the same projects sheet the re-approach reads). It is read again every CRM_LEADS_SYNC_MIN minutes (15).
// A tab whose name looks like credentials / passwords is never read.
const fs = require('fs');
const path = require('path');

const SECRET = /credential|password|passwd|secret|login|otp|\bpin\b/i;
const MAX_ROWS = 40000, MAX_CELL = 3000;
const clean = (c) => String(c ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1').slice(0, MAX_CELL);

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
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3], mo = +m[2], d = +m[1];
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

function create({ DATA_DIR, db, save, now }) {
  const FILE = path.join(DATA_DIR, 'crm-leads.json');
  let book = { at: 0, error: '', tabs: [] };
  try { book = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  const sheetId = () => String(db.settings.leadsSheetId || process.env.CRM_LEADS_SHEET_ID || process.env.GOV_REACH_SOURCE_ID || '').trim();
  const url = () => (sheetId() ? `https://docs.google.com/spreadsheets/d/${sheetId()}/edit` : '');

  let api = null; // (tests)
  async function client(id) {
    if (api) return api(id);
    const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    if (!f || !fs.existsSync(f)) throw new Error('GOOGLE_SERVICE_ACCOUNT_FILE is not set in the hub .env');
    const { GoogleAuth } = require('google-auth-library');
    const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
    const base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
    return {
      titles: async () => ((await c.request({ url: base + '?fields=sheets.properties(title,hidden)' })).data.sheets || []).filter((s) => !s.properties.hidden).map((s) => s.properties.title),
      get: async (range) => (await c.request({ url: `${base}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE` })).data.values || [],
    };
  }

  let running = null;
  async function sync() {
    if (running) return running;
    running = (async () => {
      const id = sheetId();
      if (!id) throw new Error('No leads sheet yet – paste its link on the Leads data page');
      const sh = await client(id);
      const titles = (await sh.titles()).filter((t) => !SECRET.test(t));
      const tabs = [];
      for (const title of titles) {
        try {
          const t = parse(await sh.get(`'${title.replace(/'/g, "''")}'`));
          // newest first when the tab has dates (rows without a date keep their place at the end)
          let order = t.rows.map((_, i) => i);
          if (t.dates) order = order.sort((a, b) => (t.dates[b] || -1) - (t.dates[a] || -1) || a - b);
          tabs.push({ title, group: groupOf(title), head: t.head, rows: order.map((i) => t.rows[i]), rowNos: order.map((i) => t.rowNos[i]), total: t.total, dateCol: t.dateCol, cut: t.total > t.rows.length });
        } catch (e) { tabs.push({ title, group: groupOf(title), head: [], rows: [], total: 0, error: String(e.message).slice(0, 160) }); }
      }
      book = { at: now(), error: '', id, tabs };
      fs.writeFileSync(FILE, JSON.stringify(book));
      return summary();
    })().catch((e) => { book.error = String(e.message).slice(0, 200); book.errorAt = now(); throw e; }).finally(() => { running = null; });
    return running;
  }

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
    let rows = t.rows;
    if (filter) rows = rows.filter((r) => filter(r, t.head));
    const s = String(q || '').trim().toLowerCase(), dg = s.replace(/\D/g, '');
    if (s) rows = rows.filter((r) => r.some((c) => { const lc = c.toLowerCase(); return lc.includes(s) || (dg.length >= 4 && dg === s.replace(/[\s+-]/g, '') && c.replace(/\D/g, '').includes(dg)); }));
    per = Math.max(10, Math.min(200, Number(per) || 50));
    const pages = Math.max(1, Math.ceil(rows.length / per));
    p = Math.max(1, Math.min(pages, Number(p) || 1));
    return { title: t.title, group: t.group, head: t.head, rows: rows.slice((p - 1) * per, p * per), total: t.total, found: rows.length, page: p, pages, per, dateCol: t.dateCol, at: book.at, error: t.error || '' };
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
    setTimeout(() => sync().catch((e) => console.error('[leads data]', e.message)), 60_000).unref?.();
    setInterval(() => sync().catch((e) => console.error('[leads data]', e.message)), min * 60_000).unref?.();
  }

  const tab = (title) => (book.tabs || []).find((x) => x.title === title) || null;
  const tabs = () => (book.id && book.id !== sheetId() ? [] : book.tabs || []);
  return { sync, summary, page, link, start, sheetId, tab, tabs, at: () => book.at || 0, setApi: (f) => { api = f; } };
}

module.exports = { create, parse, groupOf, SECRET, dateOfCell };
