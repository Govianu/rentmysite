// Automatic sync: each Sales person's own Google Sheet → the project-wise leads sheet (Enquiry tab) → the CRM.
//
// Safety first – this sheet is the heart of the company:
//  - It only ever writes to the Enquiry tab: new leads are inserted under the header (newest on top, like the team
//    does), and edits (status / feedback / follow-up) go into its own "CRM sync" columns at the far right. A cell the
//    team typed is never overwritten, and no row is ever deleted or moved.
//  - Same lead = same mobile number + same project. Another project is a separate record.
//  - Before every write the whole Enquiry tab is saved to DATA_DIR/sheet-backups (gzip JSON; Google's own version
//    history keeps every change too).
//  - The header row is checked before writing and every written row's number is read back after; anything unexpected,
//    or more changes in one run than MAX_NEW / MAX_UPDATES, stops the automatic updates and emails the admins.
//  - It starts in preview: nothing is written until an admin presses Start. Rows already in the personal sheets at that
//    moment are the baseline – only leads added later are inserted (older missing ones can be added by hand, in batches).
//  - Deleting a row anywhere never deletes it elsewhere; it is noted in the history.
// Every change is written to the "CRM Sync Log" tab of the same sheet and kept in the dashboard's history.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TARGET = 'Enquiry';
const LOG_TAB = 'CRM Sync Log';
const SYNC_COLS = ['CRM sync: status', 'CRM sync: feedback', 'CRM sync: follow-up', 'CRM sync: from', 'CRM sync: updated'];
const MAX_NEW = Number(process.env.SHEETSYNC_MAX_NEW) || 150;
const MAX_UPDATES = Number(process.env.SHEETSYNC_MAX_UPDATES) || 600;
const SECRET = /credential|password|passwd|secret|login|otp|\bbank|social\s*media|\bpin\b/i;
const clean = (c) => String(c ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1');

// every mobile number in a cell, as its last 10 digits ("96206 10807 / 9916511222" → two)
function phones10(v) {
  const s = String(v || '').replace(/[\s\-().]/g, '');
  const runs = (s.match(/\d{10,13}/g) || []).map((d) => d.slice(-10));
  if (runs.length) return [...new Set(runs)];
  const all = String(v || '').replace(/\D/g, '');
  return all.length >= 10 && all.length <= 13 ? [all.slice(-10)] : [];
}
const ddmmyyyy = (ms) => new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }).replace(/\//g, '.');
const stamp = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '');

// the columns of a personal sheet tab (header found in the first 6 rows)
const FIELD = {
  phone: (h) => /mobile|phone|number|contact|cell|whats/i.test(h) && !/lead\s*id|alternate|alt\b/i.test(h),
  name: (h) => /client|customer|\bcx\b|^name|lead\s*name|full\s*name/i.test(h),
  project: (h) => /project/i.test(h),
  source: (h) => /source/i.test(h),
  status: (h) => /status/i.test(h),
  feedback: (h) => /feedback|remark|comment|notes?\b/i.test(h),
  followup: (h) => /follow/i.test(h),
  date: (h) => /date/i.test(h) && !/follow/i.test(h),
};
const RIGHTMOST = new Set(['status', 'feedback', 'followup']); // several dated columns: the newest is the right-most one
function readPersonalTab(rows) {
  rows = (rows || []).map((r) => (r || []).map(clean));
  let hi = -1, best = 0;
  rows.slice(0, 6).forEach((r, i) => { const n = r.filter((h) => h && Object.values(FIELD).some((f) => f(h))).length; if (n > best) { best = n; hi = i; } });
  if (hi < 0) return { rows: [], why: 'no header row' };
  const head = rows[hi];
  const cols = {};
  for (const [k, f] of Object.entries(FIELD)) {
    const idx = head.map((h, i) => (h && f(h) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    if (k === 'phone') cols[k] = idx.sort((a, b) => rows.slice(hi + 1).filter((r) => phones10(r[b]).length).length - rows.slice(hi + 1).filter((r) => phones10(r[a]).length).length)[0];
    else cols[k] = RIGHTMOST.has(k) ? idx[idx.length - 1] : idx[0];
  }
  if (cols.phone == null) return { rows: [], why: 'no phone / number column' };
  const out = [];
  rows.slice(hi + 1).forEach((r, i) => {
    const ph = phones10(r[cols.phone]);
    if (!ph.length) return;
    const g = (k) => (cols[k] != null ? r[cols[k]] || '' : '');
    out.push({ rowNo: hi + 2 + i, phone: ph[0], phoneRaw: r[cols.phone], name: g('name'), project: g('project'), source: g('source'), status: g('status'), feedback: g('feedback'), followup: g('followup'), date: g('date') });
  });
  return { rows: out, cols: Object.fromEntries(Object.entries(cols).map(([k, i]) => [k, head[i]])) };
}

function create({ DATA_DIR, db, save, now = Date.now, leadsData, teamLeads, users, leadBook, mail }) {
  const FILE = path.join(DATA_DIR, 'sheet-sync.json');
  const BK = path.join(DATA_DIR, 'sheet-backups');
  let st = { seen: {}, history: [], runs: [] };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }
  const keep = () => { st.history = st.history.slice(-5000); st.runs = st.runs.slice(-60); fs.writeFileSync(FILE, JSON.stringify(st)); };
  const cfg = () => (db.settings.sheetSync ||= {});
  const targetId = () => leadsData.sheetId();

  // Google Sheets: read with the reader the lead sheets use; write with its own client (needs Editor access)
  let api = null; // (tests)
  async function g() {
    if (api) return api;
    const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    if (!f || !fs.existsSync(f)) throw new Error('GOOGLE_SERVICE_ACCOUNT_FILE is not set in the hub .env');
    const { GoogleAuth } = require('google-auth-library');
    const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }).getClient();
    const base = (id) => `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
    return {
      meta: async (id) => ((await c.request({ url: base(id) + '?fields=sheets.properties(sheetId,title,hidden,gridProperties)' })).data.sheets || []).map((s) => s.properties),
      get: async (id, range) => (await c.request({ url: `${base(id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE` })).data.values || [],
      batch: async (id, requests) => (await c.request({ url: base(id) + ':batchUpdate', method: 'POST', data: { requests } })).data,
      append: async (id, range, values) => (await c.request({ url: `${base(id)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, method: 'POST', data: { values } })).data,
    };
  }
  const q = (t) => `'${t.replace(/'/g, "''")}'`;
  const serviceEmail = () => { try { return JSON.parse(fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8')).client_email || ''; } catch { return ''; } };

  // the people whose sheets are read: the active Sales team with a linked Google Sheet
  function people() {
    const lb = leadBook() || {};
    return teamLeads.team().map((m) => {
      const u = users().find((x) => x.id === m.id) || {};
      const b = lb[m.id] || {};
      return { id: m.id, name: m.name, owner: String(u.sheetName || '').split(',')[0].trim() || m.name, sheetId: b.sheetId || '', file: b.file || '' };
    });
  }

  // the Enquiry tab, fresh from Google: header row, columns, every row with its numbers and projects
  function readTarget(values) {
    const rows = values.map((r) => (r || []).map(clean));
    let hi = rows.slice(0, 6).findIndex((r) => r.some((h) => /^lead\s*owner/i.test(h)) && r.some((h) => /^number$/i.test(h)));
    if (hi < 0) return { error: 'The Enquiry tab header row was not found (needs "Lead Owner Name" and "NUMBER") – nothing written' };
    const head = rows[hi];
    const c = (re) => head.findIndex((h) => re.test(h));
    const col = { date: c(/^date$/i), owner: c(/^lead\s*owner/i), client: c(/^client\s*name/i), phone: c(/^number$/i), source: c(/^source$/i), project: c(/^projects?$/i), feedback: c(/^feedback/i) };
    for (const k of ['owner', 'client', 'phone', 'project']) if (col[k] < 0) return { error: `The Enquiry tab has no "${k}" column any more – nothing written` };
    const sync = SYNC_COLS.map((h) => head.findIndex((x) => x === h));
    const byPhone = new Map();
    rows.forEach((r, i) => {
      if (i <= hi) return;
      for (const p of phones10(r[col.phone])) { if (!byPhone.has(p)) byPhone.set(p, []); byPhone.get(p).push({ i, codes: teamLeads.projectsIn(r[col.project]), raw: String(r[col.project] || '').toUpperCase().trim() }); }
    });
    return { rows, hi, head, col, sync, byPhone, width: Math.max(head.length, ...rows.map((r) => r.length)) };
  }
  const keyOf = (s) => { const codes = teamLeads.projectsIn(s.project); return `${s.phone}|${codes.length ? codes.sort().join('+') : s.project ? 'RAW:' + s.project.toUpperCase().trim() : ''}`; };
  function match(T, s) {
    const c = T.byPhone.get(s.phone) || [];
    if (!c.length) return { none: true };
    const codes = teamLeads.projectsIn(s.project);
    if (codes.length) { const m = c.filter((x) => x.codes.some((k) => codes.includes(k))); return m.length ? { i: m[0].i } : { none: true }; }
    if (s.project) { const m = c.filter((x) => x.raw === s.project.toUpperCase().trim()); return m.length ? { i: m[0].i } : { none: true }; }
    return c.length === 1 ? { i: c[0].i } : { unclear: 'no project written and this number has several projects in Enquiry' };
  }

  // read every personal sheet → rows keyed by number + project (the latest row wins within one sheet)
  async function readPeople() {
    const src = [], problems = [];
    for (const p of people()) {
      if (!p.sheetId) { problems.push({ who: p.name, why: p.file ? 'uploaded a file, not a Google Sheet – cannot sync' : 'no sheet linked' }); continue; }
      try {
        const G = await g();
        const tabs = [];
        for (const t of (await G.meta(p.sheetId)).filter((x) => !x.hidden && !SECRET.test(x.title || '')).slice(0, 25)) tabs.push({ name: t.title, rows: await G.get(p.sheetId, q(t.title) + '!A1:Z6000') });
        const mine = new Map();
        for (const t of tabs) {
          if (SECRET.test(t.name || '')) continue;
          const r = readPersonalTab(t.rows);
          if (!r.rows.length) continue;
          for (const s of r.rows) { const x = { ...s, uid: p.id, who: p.name, owner: p.owner, tab: t.name || '' }; x.key = keyOf(x); mine.set(x.key, x); }
        }
        if (!mine.size) problems.push({ who: p.name, why: 'no rows with a phone number found' });
        src.push(...mine.values());
      } catch (e) {
        const m = e.message + ' ' + JSON.stringify(e.response?.data || '');
        problems.push({ who: p.name, error: true, why: /403|permission/i.test(m) ? `share this sheet with ${serviceEmail() || 'the service account'} (Viewer is enough)` : /Office file|not supported for this document|FAILED_PRECONDITION/i.test(m) ? 'this is an Excel file in Drive – File → Save as Google Sheets and link the new sheet' : String(e.message).slice(0, 160) });
      }
    }
    return { src, problems };
  }

  // what a run would change, against a fresh copy of Enquiry
  function plan(T, src, { older = 0 } = {}) {
    const base = st.baselineAt || 0;
    const add = [], upd = [], olderMissing = [], skipped = [], gone = [];
    const seenNow = new Set();
    for (const s of src) {
      const id = s.uid + '|' + s.key; seenNow.add(id);
      const prev = st.seen[id];
      const m = match(T, s);
      if (m.unclear) { skipped.push({ ...s, why: m.unclear }); continue; }
      if (m.none) {
        if (prev?.inserted) { if (!prev.missingNoted) gone.push({ ...s, why: 'was added to Enquiry earlier but is not there now – not added again' }); continue; }
        if (base && !prev) add.push(s); else olderMissing.push(s);
        continue;
      }
      if (!prev || !base) continue; // first time seen: remembered, nothing to write
      for (const f of ['status', 'feedback', 'followup']) {
        if ((s[f] || '') !== (prev.f?.[f] || '') && s[f]) upd.push({ ...s, i: m.i, field: f, old: prev.f?.[f] || '', value: s[f] });
      }
    }
    for (const [id, v] of Object.entries(st.seen)) if (!seenNow.has(id) && !v.goneNoted && v.uid && src.some((s) => s.uid === v.uid)) gone.push({ who: v.who, phone: id.split('|')[1], project: v.project || '', why: `no longer in ${v.who}'s sheet – kept in Enquiry` , id });
    const extra = older > 0 ? olderMissing.slice(0, older) : [];
    return { add: add.concat(extra), upd, olderMissing, skipped, gone };
  }

  function backup(values, why) {
    fs.mkdirSync(BK, { recursive: true });
    const name = `${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${TARGET}.json.gz`;
    fs.writeFileSync(path.join(BK, name), zlib.gzipSync(JSON.stringify({ at: now(), sheet: targetId(), tab: TARGET, why, values })));
    const all = fs.readdirSync(BK).filter((f) => f.endsWith('.json.gz')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - 200))) fs.unlinkSync(path.join(BK, f));
    return name;
  }
  const backups = () => { try { return fs.readdirSync(BK).filter((f) => f.endsWith('.json.gz')).sort().reverse().slice(0, 20).map((f) => ({ file: f, size: fs.statSync(path.join(BK, f)).size })); } catch { return []; } };

  let lastAlert = {};
  async function alert(subject, text) {
    st.lastError = { at: now(), text: subject + (text ? ' – ' + text : '') }; keep();
    const k = subject; if (now() - (lastAlert[k] || 0) < 2 * 3_600_000) return; lastAlert[k] = now();
    const to = users().filter((u) => u.role === 'admin' && u.active !== false && u.email).map((u) => u.email);
    for (const e of to) await Promise.resolve(mail(e, `Govianu sheet sync: ${subject}`, `${subject}\n\n${text || ''}\n\nAll leads → Sheet sync on the dashboard shows the details.`)).catch(() => {});
  }
  function stopWriting(why) { cfg().write = false; cfg().stoppedAt = now(); cfg().stoppedWhy = why; save(); }

  let running = null;
  // one run: read everything, work out the changes, and (when switched on) write them safely
  async function run({ write = Boolean(cfg().write), older = 0, by = 'auto' } = {}) {
    if (running) return running;
    running = (async () => {
      const id = targetId();
      if (!id) throw new Error('No project-wise leads sheet connected (All leads → Connect the leads sheet)');
      const G = await g();
      const sheet = (await G.meta(id)).find((s) => s.title === TARGET);
      if (!sheet) throw new Error(`The ${TARGET} tab was not found in the project-wise sheet`);
      const { src, problems } = await readPeople();
      const values = await G.get(id, q(TARGET));
      const T = readTarget(values);
      if (T.error) { if (write) { stopWriting(T.error); await alert('stopped – the Enquiry tab looks different', T.error); } throw new Error(T.error); }
      const P = plan(T, src, { older });
      const result = { at: now(), by, write, people: people().length, rows: src.length, add: P.add.length, upd: P.upd.length, olderMissing: P.olderMissing.length, skipped: P.skipped.length, problems, written: false };
      st.preview = { at: now(), add: P.add.slice(0, 300), upd: P.upd.slice(0, 300), olderMissing: P.olderMissing.slice(0, 300), olderTotal: P.olderMissing.length, skipped: P.skipped.slice(0, 200), gone: P.gone.slice(0, 200), problems };
      if (problems.some((p) => p.error)) await alert('some personal sheets could not be read', problems.filter((p) => p.error).map((p) => `${p.who}: ${p.why}`).join('\n'));
      const remember = () => {
        for (const s of src) { const k = s.uid + '|' + s.key; const prev = st.seen[k] || {}; st.seen[k] = { ...prev, uid: s.uid, who: s.who, project: s.project, f: { status: s.status, feedback: s.feedback, followup: s.followup }, at: prev.at || now() }; }
        for (const x of P.gone) { if (x.id && st.seen[x.id]) st.seen[x.id].goneNoted = true; else { const k = x.uid + '|' + x.key; if (st.seen[k]) st.seen[k].missingNoted = true; } }
        for (const x of P.gone) st.history.push({ at: now(), who: x.who, phone: x.phone, project: x.project, action: 'noted', text: x.why });
      };
      if (!write || (!P.add.length && !P.upd.length)) {
        if (write) remember();
        st.runs.push(result); st.lastRun = result; if (write) st.lastError = null; keep();
        return result;
      }
      if (P.add.length > MAX_NEW || P.upd.length > MAX_UPDATES) {
        const why = `${P.add.length} new rows and ${P.upd.length} updates in one run (limit ${MAX_NEW} / ${MAX_UPDATES}) – nothing written. Check Sheet sync, then press Start again.`;
        stopWriting(why); await alert('stopped – too many changes at once', why);
        result.error = why; st.runs.push(result); keep(); return result;
      }
      // 1. backup of the whole tab as it is right now
      const file = backup(values, `before ${P.add.length} new rows, ${P.upd.length} updates`);
      // 2. one atomic change: sync column headers (once), new rows under the header, sync cells of edited rows
      const reqs = [], n = P.add.length, sid = sheet.sheetId;
      let syncCol = T.sync.slice();
      let width = T.width;
      const missing = SYNC_COLS.filter((_, k) => syncCol[k] < 0);
      if (missing.length) {
        syncCol = SYNC_COLS.map((h, k) => (syncCol[k] >= 0 ? syncCol[k] : width + SYNC_COLS.filter((_, j) => j < k && T.sync[j] < 0).length));
        width += missing.length;
      }
      const need = Math.max(...syncCol) + 1;
      if (need > (sheet.gridProperties?.columnCount || 0)) reqs.push({ appendDimension: { sheetId: sid, dimension: 'COLUMNS', length: need - (sheet.gridProperties?.columnCount || 0) } });
      const cell = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
      const put = (row, colIdx, vals) => reqs.push({ updateCells: { start: { sheetId: sid, rowIndex: row, columnIndex: colIdx }, rows: [{ values: vals.map(cell) }], fields: 'userEnteredValue' } });
      SYNC_COLS.forEach((h, k) => { if (T.sync[k] < 0) put(T.hi, syncCol[k], [h]); });
      const when = stamp(now());
      if (n) {
        reqs.push({ insertDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: T.hi + 1, endIndex: T.hi + 1 + n }, inheritFromBefore: false } });
        P.add.forEach((s, k) => {
          const r = new Array(Math.max(width, need)).fill(null);
          const set = (c, v) => { if (c >= 0 && v) r[c] = v; };
          set(T.col.date, s.date || ddmmyyyy(now())); set(T.col.owner, s.owner); set(T.col.client, s.name); set(T.col.phone, s.phoneRaw || s.phone);
          set(T.col.source, s.source); set(T.col.project, s.project); set(T.col.feedback, s.feedback);
          set(syncCol[0], s.status); set(syncCol[1], s.feedback); set(syncCol[2], s.followup); set(syncCol[3], `${s.who}'s sheet${s.tab ? ' (' + s.tab + ')' : ''}`); set(syncCol[4], when);
          reqs.push({ updateCells: { start: { sheetId: sid, rowIndex: T.hi + 1 + k, columnIndex: 0 }, rows: [{ values: r.map((v) => (v == null ? {} : cell(v))) }], fields: 'userEnteredValue' } });
        });
      }
      const at = (i) => (i > T.hi ? i + n : i);
      const FI = { status: 0, feedback: 1, followup: 2 };
      for (const u of P.upd) { put(at(u.i), syncCol[FI[u.field]], [u.value]); put(at(u.i), syncCol[3], [`${u.who}'s sheet${u.tab ? ' (' + u.tab + ')' : ''}`, when]); }
      try { await G.batch(id, reqs); }
      catch (e) {
        const why = /403|permission|PERMISSION_DENIED/i.test(e.message + JSON.stringify(e.response?.data || '')) ? `The dashboard cannot edit the project-wise sheet. Share it with ${serviceEmail() || 'the service account'} as an Editor.` : String(e.message).slice(0, 200);
        stopWriting(why); await alert('stopped – could not write to the sheet', why); throw new Error(why);
      }
      // 3. read back: every written row must carry the number we meant
      const after = readTarget(await G.get(id, q(TARGET)));
      const bad = [];
      if (after.error) bad.push(after.error);
      else {
        P.add.forEach((s, k) => { if (!phones10(after.rows[T.hi + 1 + k]?.[after.col.phone]).includes(s.phone)) bad.push(`new row ${T.hi + 2 + k} (${s.phone})`); });
        for (const u of P.upd) if (!phones10(after.rows[at(u.i)]?.[after.col.phone]).includes(u.phone)) bad.push(`row ${at(u.i) + 1} (${u.phone})`);
      }
      if (bad.length) {
        const why = `After writing, these rows do not show the expected number: ${bad.slice(0, 10).join(', ')}. The sheet as it was is saved in backup ${file}; Google Sheets version history also has it.`;
        stopWriting(why); await alert('stopped – a check after writing failed', why);
      }
      // 4. history: in the sheet's "CRM Sync Log" tab and in the dashboard
      const log = [...P.add.map((s) => [when, s.who, s.name, s.phoneRaw || s.phone, s.project, 'new lead', '', s.status || s.feedback || '', `${s.who}'s sheet ${s.tab}`]),
        ...P.upd.map((u) => [when, u.who, u.name, u.phoneRaw || u.phone, u.project, u.field, u.old, u.value, `${u.who}'s sheet ${u.tab}`])];
      try {
        const all = await G.meta(id);
        if (!all.some((s) => s.title === LOG_TAB)) {
          await G.batch(id, [{ addSheet: { properties: { title: LOG_TAB } } }]);
          await G.append(id, q(LOG_TAB) + '!A1', [['When', 'Sales person', 'Client', 'Number', 'Project', 'Change', 'Earlier value', 'New value', 'From']]);
        }
        await G.append(id, q(LOG_TAB) + '!A1', log);
      } catch (e) { console.error('[sheet sync] log tab', e.message); }
      for (const s of P.add) st.history.push({ at: now(), who: s.who, name: s.name, phone: s.phone, project: s.project, action: 'added', text: 'new lead added to Enquiry' });
      for (const u of P.upd) st.history.push({ at: now(), who: u.who, name: u.name, phone: u.phone, project: u.project, action: u.field, old: u.old, text: u.value });
      remember();
      for (const s of P.add) { const k = s.uid + '|' + s.key; st.seen[k] = { ...(st.seen[k] || {}), inserted: true }; }
      Object.assign(result, { written: true, backup: file, checkFailed: bad.length > 0 });
      st.runs.push(result); st.lastRun = result; if (!bad.length) st.lastError = null; keep();
      leadsData.sync().catch(() => {}); // the CRM shows it straight away
      return result;
    })().finally(() => { running = null; });
    return running;
  }

  // admin: start – the personal sheets as they are now are the baseline; from now on new leads and edits are written
  async function startWriting(by) {
    if (!st.baselineAt) {
      const r = await run({ write: false, by });
      if (r.problems.some((p) => p.error)) throw Object.assign(new Error('Some personal sheets could not be read – fix them first: ' + r.problems.filter((p) => p.error).map((p) => p.who).join(', ')), { status: 400 });
      const { src } = await readPeople();
      for (const s of src) { const k = s.uid + '|' + s.key; st.seen[k] = { uid: s.uid, who: s.who, project: s.project, f: { status: s.status, feedback: s.feedback, followup: s.followup }, at: now() }; }
      st.baselineAt = now();
    }
    Object.assign(cfg(), { write: true, startedBy: by, startedAt: now(), stoppedWhy: '' }); save();
    st.history.push({ at: now(), who: by, action: 'started', text: 'automatic updates switched on' }); keep();
    return status();
  }
  function stop(by) { stopWriting(`switched off by ${by}`); st.history.push({ at: now(), who: by, action: 'stopped', text: 'automatic updates switched off' }); keep(); return status(); }
  // admin: add older leads that are in personal sheets but not in Enquiry, up to MAX_NEW at a time
  async function addOlder(by, count) {
    if (!cfg().write) throw Object.assign(new Error('Start the automatic updates first'), { status: 400 });
    return run({ write: true, older: Math.max(1, Math.min(MAX_NEW, Number(count) || MAX_NEW)), by });
  }

  function status() {
    return {
      write: Boolean(cfg().write), baselineAt: st.baselineAt || null, startedBy: cfg().startedBy || '', startedAt: cfg().startedAt || null, stoppedWhy: cfg().stoppedWhy || '', stoppedAt: cfg().stoppedAt || null,
      lastRun: st.lastRun || null, lastError: st.lastError || null, preview: st.preview || null, history: st.history.slice(-200).reverse(), backups: backups(),
      serviceEmail: serviceEmail(), people: people().map((p) => ({ name: p.name, owner: p.owner, linked: Boolean(p.sheetId), file: p.file })), limits: { MAX_NEW, MAX_UPDATES }, cols: SYNC_COLS, target: TARGET, logTab: LOG_TAB,
    };
  }

  let started = false;
  function start() {
    if (started || !process.env.GOOGLE_SERVICE_ACCOUNT_FILE) return;
    started = true;
    const min = Math.max(10, Number(process.env.CRM_SHEETSYNC_MIN) || 15);
    const tick = () => { if (cfg().write) run().catch((e) => { console.error('[sheet sync]', e.message); alert('a sync run failed', e.message).catch(() => {}); }); };
    setTimeout(tick, 3 * 60_000).unref?.();
    setInterval(tick, min * 60_000).unref?.();
  }
  return { run, startWriting, stop, addOlder, status, start, setApi: (a) => { api = a; }, _state: () => st };
}

module.exports = { create, readPersonalTab, phones10, SYNC_COLS };
