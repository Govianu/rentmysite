// Two-way sync between the Govianu CRM and the "ALL DEPT TASKS" Google Sheet.
//
// 1. DAILY REPORTS tab (made by the CRM if it is missing): one row per person, per day, per department.
//    A DPR saved in the dashboard is written to its row; a row typed or changed in the sheet becomes that person's
//    DPR in the dashboard. Sales rows also carry the day's calls (made, picked up, missed, leads approached, talk
//    time, recordings), filled in by the CRM.
// 2. Department tabs (SALES.2027, LEGAL.2027, …): project updates from a DPR are written into the project's row,
//    in today's date column ("3.12"); updates typed in those tabs come into the project history (crm.importTab).
//
// Needs GOOGLE_SERVICE_ACCOUNT_FILE in .env and the sheet shared with the service account's email as an Editor.
// Runs every CRM_SHEET_SYNC_MIN minutes (default 10) and when HR presses "Sync now".
const fs = require('fs');
const crypto = require('crypto');

const TAB = process.env.CRM_DPR_TAB || 'DAILY REPORTS';
const HEAD = ['Date', 'Name', 'Email', 'Department', 'Summary of the day', 'Project updates (one per line: Project: update)', 'Calls made', 'Picked up', 'Missed calls', 'Leads approached', 'Talk time (min)', 'Recordings', 'Last updated', 'Updated from'];
const C = { date: 0, name: 1, email: 2, dept: 3, summary: 4, updates: 5, calls: 6, picked: 7, missed: 8, leads: 9, talk: 10, recs: 11, updated: 12, from: 13 };
const q = (tab) => `'${tab.replace(/'/g, "''")}'`;
const colName = (i) => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const hash = (...xs) => crypto.createHash('sha1').update(xs.map((x) => String(x || '').replace(/\r/g, '').trim()).join('\u0001')).digest('hex').slice(0, 16);
const toDmy = (iso) => iso.split('-').reverse().join('-');
const letters = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
const istNow = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// The Google Sheets API (replaced in tests)
let sheetsApi = null;
async function realApi(sheetId) {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) return null;
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }).getClient();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}`;
  return {
    titles: async () => ((await c.request({ url: base + '?fields=sheets.properties.title' })).data.sheets || []).map((s) => s.properties.title),
    addTab: (title) => c.request({ url: base + ':batchUpdate', method: 'POST', data: { requests: [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }] } }),
    get: async (range) => (await c.request({ url: `${base}/values/${encodeURIComponent(range)}` })).data.values || [],
    update: (data) => c.request({ url: `${base}/values:batchUpdate`, method: 'POST', data: { valueInputOption: 'RAW', data } }),
    append: (range, values) => c.request({ url: `${base}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, method: 'POST', data: { values } }),
  };
}

// ctx: { db, save, uid, now, today, SHEET_ID, DEPARTMENTS, DEPT, userById, nameKeys, keyOf, applyDpr, callsFor }
function createSync(ctx) {
  const { db, save, uid, now, DEPARTMENTS, DEPT } = ctx;
  const state = () => (db.sheetSync ||= { at: 0, ok: null, error: '', pulled: 0, pushed: 0, cells: 0 });
  const deptByText = (t) => DEPARTMENTS.find((d) => letters(d.name) === letters(t) || letters(d.key) === letters(t) || letters(d.tab) === letters(t)) || null;
  const userFor = (email, name) => {
    email = String(email || '').trim().toLowerCase();
    const active = db.users.filter((u) => u.active !== false);
    if (email) { const u = active.find((x) => x.email === email); if (u) return u; }
    const k = letters(name);
    return k ? active.find((u) => letters(u.name) === k) || active.find((u) => ctx.nameKeys(u).includes(k)) || null : null;
  };
  const projName = (dept, id) => (db.depts[dept]?.projects || []).find((p) => p.id === id)?.name?.replace(/\s+/g, ' ').trim() || '';
  const updatesText = (r) => (r.items || []).map((i) => (i.projectId && projName(r.dept, i.projectId) ? projName(r.dept, i.projectId) + ': ' : '') + i.text).join('\n');
  const dprHash = (r) => hash(r.summary, updatesText(r));
  // "Parkview: Khata papers submitted" -> { projectId, text } when the project exists in that department
  function parseUpdates(dept, cell) {
    const projects = db.depts[dept]?.projects || [];
    return String(cell || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((line) => {
      const m = line.match(/^([^:]{2,80}):\s*(.+)$/);
      const p = m && projects.find((x) => ctx.keyOf(x.name) === ctx.keyOf(m[1]));
      return p ? { projectId: p.id, text: m[2].trim() } : { projectId: '', text: line };
    }).slice(0, 30);
  }
  const anyDate = (v) => {
    const s = String(v || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})$/);
    if (!m) return null;
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    return +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31 ? `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  };

  function rowFor(r, u, calls) {
    const t = calls?.totals;
    const row = new Array(HEAD.length).fill('');
    Object.assign(row, { [C.date]: toDmy(r.date), [C.name]: u.name, [C.email]: u.email, [C.dept]: DEPT[r.dept]?.name || r.dept, [C.summary]: r.summary || '', [C.updates]: updatesText(r) });
    if (t) Object.assign(row, { [C.calls]: t.calls, [C.picked]: t.connected, [C.missed]: t.missed, [C.leads]: t.leadsApproached, [C.talk]: Math.round(t.talkSec / 60), [C.recs]: t.recordings });
    row[C.from] = r.source === 'sheet' ? 'Sheet' : 'Dashboard';
    return row.map((x) => (x === undefined || x === null ? '' : x));
  }
  const same = (a, b) => HEAD.every((_, i) => i === C.updated || String(a[i] ?? '').trim() === String(b[i] ?? '').trim());

  // DPR project updates -> the department tab, in the project's row under today's date column
  async function writeProjectCells(api, jobs) {
    let cells = 0;
    const byDept = {};
    for (const j of jobs) (byDept[j.dept] ||= []).push(j);
    for (const [dept, list] of Object.entries(byDept)) {
      const tab = DEPT[dept]?.tab;
      if (!tab) continue;
      const rows = await api.get(`${q(tab)}!A1:AZ400`);
      const head = (rows[0] || []).map((h) => String(h || '').trim());
      if (!head.length || /^date$/i.test(head[0])) continue; // task-log tabs keep their own format
      const data = [];
      for (const j of list) {
        const [, mo, d] = j.date.split('-').map(Number);
        let col = head.findIndex((h) => { const m = h.match(/^(\d{1,2})\.(\d{1,2})$/); return m && +m[1] === d && +m[2] === mo; });
        if (col < 0) { col = Math.max(head.length, 1); head[col] = `${d}.${mo}`; data.push({ range: `${q(tab)}!${colName(col)}1`, values: [[head[col]]] }); }
        const ri = rows.findIndex((r, i) => i > 0 && ctx.keyOf(r[0] || '') === j.key);
        if (ri < 0) continue;
        const cur = String(rows[ri][col] || '').trim();
        if (cur.split(' | ').some((part) => part.trim() === j.text.trim())) continue;
        const next = cur ? cur + ' | ' + j.text : j.text;
        (rows[ri] ||= [])[col] = next;
        data.push({ range: `${q(tab)}!${colName(col)}${ri + 1}`, values: [[next]] });
        cells++;
      }
      if (data.length) await api.update(data);
    }
    return cells;
  }

  let running = null;
  async function sync() {
    if (running) return running;
    running = (async () => {
      const s = state();
      const api = sheetsApi || (await realApi(ctx.SHEET_ID));
      if (!api) { Object.assign(s, { ok: false, error: 'Google Sheet is not connected: set GOOGLE_SERVICE_ACCOUNT_FILE in the hub .env and share the sheet with that account as an Editor.' }); save(); return s; }
      try {
        const titles = await api.titles();
        if (!titles.includes(TAB)) { await api.addTab(TAB); await api.update([{ range: `${q(TAB)}!A1`, values: [HEAD] }]); }
        const rows = await api.get(`${q(TAB)}!A1:${colName(HEAD.length - 1)}5000`);
        if (!rows.length || String(rows[0][0] || '').trim() !== HEAD[0]) await api.update([{ range: `${q(TAB)}!A1`, values: [HEAD] }]);
        const index = new Map(); // date|email|dept -> sheet row number (1-based)
        let pulled = 0, pushed = 0;
        const touched = new Set();

        // 1. sheet -> dashboard
        rows.forEach((row, i) => {
          if (i === 0) return;
          const date = anyDate(row[C.date]), d = deptByText(row[C.dept]), u = userFor(row[C.email], row[C.name]);
          if (!date || !d || !u) return;
          index.set(`${date}|${u.id}|${d.key}`, i + 1);
          const summary = String(row[C.summary] || '').trim(), upd = String(row[C.updates] || '').trim();
          if (!summary && !upd) return;
          const h = hash(summary, upd);
          let r = db.dprs.find((x) => x.uid === u.id && x.date === date && x.dept === d.key);
          if (r && (r.sheetHash === h || hash(r.summary, updatesText(r)) === h)) { r.sheetHash = h; return; }
          if (r && r.at > (r.syncedAt || 0)) return; // changed in the dashboard since the last sync: the dashboard wins
          if (!r) { r = { id: uid(), uid: u.id, date, dept: d.key }; db.dprs.push(r); }
          Object.assign(r, { summary, items: parseUpdates(d.key, upd), at: now(), source: 'sheet' });
          ctx.applyDpr(r, u, true, { fromSheet: true });
          r.syncedAt = r.at; r.sheetHash = h;
          touched.add(r.id); pulled++;
        });

        // 2. dashboard -> sheet: changed DPRs, and today's / yesterday's Sales rows (their call numbers change)
        const recent = new Set([ctx.today(), ctx.dayBefore(ctx.today())]);
        const toUpdate = [], toAppend = [], cellJobs = [];
        const want = [];
        for (const r of db.dprs) {
          if (touched.has(r.id)) continue;
          const u = ctx.userById(r.uid);
          if (!u) continue;
          const sales = r.dept === 'sales' && recent.has(r.date);
          if (r.at > (r.syncedAt || 0) || sales) want.push({ r, u });
        }
        // Sales people who made calls today but have not written a DPR yet: a row with their numbers
        for (const u of db.users.filter((x) => x.active !== false && (x.departments || []).includes('sales'))) {
          for (const date of recent) {
            if (db.dprs.some((x) => x.uid === u.id && x.date === date && x.dept === 'sales')) continue;
            const calls = ctx.callsFor(u, date);
            if (calls && (calls.totals.calls || calls.totals.missed)) want.push({ r: { id: '', uid: u.id, date, dept: 'sales', summary: '', items: [], at: 0 }, u, calls });
          }
        }
        for (const w of want) {
          const { r, u } = w;
          const calls = w.calls || (r.dept === 'sales' ? ctx.callsFor(u, r.date) : null);
          const row = rowFor(r, u, calls);
          const key = `${r.date}|${u.id}|${r.dept}`, at = index.get(key);
          const old = at ? rows[at - 1] || [] : null;
          if (old && same(old, row)) { if (r.id) { r.syncedAt = Math.max(r.at, r.syncedAt || 0); r.sheetHash = dprHash(r); } continue; }
          row[C.updated] = istNow();
          if (at) toUpdate.push({ range: `${q(TAB)}!A${at}`, values: [row] });
          else { toAppend.push(row); index.set(key, -1); }
          if (r.id) {
            if (r.at > (r.syncedAt || 0)) for (const i of r.items || []) { const p = (db.depts[r.dept]?.projects || []).find((x) => x.id === i.projectId); if (p) cellJobs.push({ dept: r.dept, key: p.key, date: r.date, text: i.text }); }
            r.syncedAt = Math.max(r.at, now()); r.sheetHash = dprHash(r);
          }
          pushed++;
        }
        if (toUpdate.length) await api.update(toUpdate);
        if (toAppend.length) await api.append(`${q(TAB)}!A1`, toAppend);
        const cells = cellJobs.length ? await writeProjectCells(api, cellJobs) : 0;
        Object.assign(s, { at: now(), ok: true, error: '', pulled, pushed, cells });
      } catch (e) {
        const msg = e.response?.data?.error?.message || e.message;
        Object.assign(s, { at: now(), ok: false, error: /permission|caller does not have/i.test(msg) ? 'The service account cannot edit the sheet: share the sheet with it as an Editor. (' + msg + ')' : msg });
        console.error('[crm sheet]', msg);
      }
      save();
      return s;
    })().finally(() => { running = null; });
    return running;
  }
  return { sync, state, TAB, HEAD };
}

module.exports = { createSync, setSheetsApi: (a) => { sheetsApi = a; }, TAB, HEAD };
