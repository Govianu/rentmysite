// Automatic sync: each Sales person's own Google Sheet → the project-wise leads sheet → the CRM.
//  - The Sales team's calls on the CRM (re-approach, own phones, Govianu number) → the All Leads tab, also when the
//    person did not write the lead in their own sheet.
//  - "All leads" tab of a personal sheet (every row) → the Enquiry tab, the All Leads tab AND the project's own tab (GD21 → "GD21", GGOVI →
//    "G-NAKSHATRA /GG0VI", … – the list is editable on the Sheet sync page).
//  - "Site Visits" tab → the Visit tab: every visit (Tumakuru projects also go to "TUMKUR Site Visits").
//  - "sales potential leads" tab → the Potential Leads tab (BDM Name = the lead owner).
//  - "Sales meeting" tab → the meetings tab ("Sales.Meetings2026"): new meetings only, newest on top.
//  Other tabs of the personal sheets (professional network, REA, DND, …) are never read.
//
// Safety first – this sheet is the heart of the company:
//  - New leads are inserted under the header (newest on top, like the team does). Later edits (status / feedback /
//    response) go into its own "CRM sync" columns at the far right of the tab. A cell the team typed is never
//    overwritten, and no row is ever deleted. Rows from the start date on are kept latest date first (whole rows are moved).
//  - Same lead = same mobile number + same project (a project tab: same number). Another project is another record.
//    A site visit = number + project + date. A lead without a project goes to Enquiry only; the
//    project is filled in there (and its own tab gets the lead) once it is written. Potentials and visits wait for it.
//  - Before every write every tab about to change is saved to DATA_DIR/sheet-backups (gzip JSON; Google's own version
//    history keeps every change too). All changes of a run go to Google in one atomic request.
//  - Header rows are checked before writing and every written row's number is read back after; anything unexpected,
//    or more changes in one run than MAX_NEW / MAX_UPDATES, stops the automatic updates and emails the admins.
//  - It starts in preview: nothing is written until an admin presses Start. Then every lead in a personal sheet that is
//    not in the project-wise sheet yet is added – at most MAX_NEW rows a run (oldest first), the rest in the next runs.
//  - Deleting a row anywhere never deletes it elsewhere; it is noted in the history.
// Every change is written to the "CRM Sync Log" tab of the same sheet and kept in the dashboard's history.
const fs = require('fs');
const { statusOf } = require('./crm-status');
const path = require('path');
const zlib = require('zlib');
const { dateOfCell, retry } = require('./crm-leadsdata');
const PS = require('./crm-projectsheets');

const ENQ = 'Enquiry';
const ALL = 'All Leads'; // every lead of every Sales person (potential or not), from allFrom() on
const VISIT = 'Visit';
const POT = 'Potential Leads';
const TUMKUR_VISIT = 'TUMKUR Site Visits';
const TUMKUR_CODES = new Set(['BELAGUMBA', 'JAGANATHPURA', 'ANTHARASANAHALLI', 'TUMKUR']);
const LOG_TAB = 'CRM Sync Log';
const SYNC_COLS = ['CRM sync: status', 'CRM sync: feedback', 'CRM sync: from', 'CRM sync: updated'];
const MAX_NEW = Number(process.env.SHEETSYNC_MAX_NEW) || 150;
const MAX_ALL = Number(process.env.SHEETSYNC_MAX_ALL) || 500; // All Leads rows per run (its own limit, so potentials never wait for them)
const MAX_UPDATES = Number(process.env.SHEETSYNC_MAX_UPDATES) || 600;
const LEAD_TAB = /^\s*all\s*leads?\s*$/i;
const VISIT_TAB = /^\s*site\s*visi?te?s?\s*$/i; // "Site Visits", "SITE VISITE", "Site visit"…
const POT_TAB = /^\s*(sales\s*)?potential\s*leads?\s*$/i;
const MEET_TAB = /^\s*sales\s*meetings?\s*$/i; // a personal sheet's "Sales meeting" tab
const MEETS_TAB = /sales\W*meetings?/i; // the project-wise sheet's meetings tab ("Sales.Meetings2026")
// a "Sales meeting" tab: DATE, Meeting made by, CUSTOMER NAME, NUMBER, PROJECT, SUMMARY, STATUS, RESPONSE (any order)
function readMeetings(rows) {
  rows = rows || [];
  const hi = rows.findIndex((r, i) => i < 10 && r.some((v) => /^\s*date\s*$/i.test(v)) && r.some((v) => /number|mobile|phone|contact/i.test(v)));
  if (hi < 0) return { rows: [], error: 'no DATE / NUMBER header' };
  const h = rows[hi].map((v) => clean(v).toLowerCase()), at = (re) => h.findIndex((v) => re.test(v));
  const col = { date: at(/^date/), by: at(/made\s*by|taken\s*by|meeting\s*by|^by$/), name: at(/customer|client\s*name|^name$/), phone: at(/number|mobile|phone|contact/), project: at(/project/), summary: at(/summary/), status: at(/status/), response: at(/response/) };
  const out = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i], v = (k) => (col[k] >= 0 ? clean(r[col[k]]) : '');
    const ph = phones10(v('phone'));
    if (!ph.length || !dateOfCell(v('date'))) continue;
    out.push({ date: v('date'), day: dayKey(v('date')), by: v('by'), name: v('name'), phone: ph[0], phoneRaw: v('phone'), project: v('project'), summary: v('summary'), status: String(col.status >= 0 ? r[col.status] || '' : '').trim(), response: v('response') });
  }
  return { rows: out };
}
// project code = its tab in the project-wise sheet
const DEFAULT_TABS = `GGOVI = G-NAKSHATRA /GG0VI
GCHIK = GCHIK
GRAJ = GRAJ
GSESH = GSHESHA/GM
GJA = GJASaha
GD21 = GD21
GGOK = GGOK/GOKULAM
GBOUG = GBOUG
GSANG = GSGM/SANGAM
GAG = GAG
GGG = 2024GGG
GGL = GGL
GYEL = GYEL/PARKVIEW
GHMT = GHMT
GSAMP = GSAMPIGE
GPALANI = G PALANI
GDPRO = G DESIGN PRO
GCUN = G-CUNNIGHAM
GSRIRAMPURA = GSRIRAMPURA
GSWATHI = GSWATHI
GPANT = GPANT
GMAR = GMAR
GSUBH = GSUBH
GJUD = GJUD/GMD/
GMD = GJUD/GMD/
BELAGUMBA = ENQTUMKUR
JAGANATHPURA = ENQTUMKUR
ANTHARASANAHALLI = ENQTUMKUR
TUMKUR = ENQTUMKUR`;
const CALLS = '(CRM calls)'; // "CRM sync: from" of a row that came from the calls
const clean = (c) => String(c ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1');
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

// every mobile number in a cell, as its last 10 digits ("96206 10807 / 9916511222" → two)
function phones10(v) {
  const s = String(v || '').replace(/[\s\-().]/g, '');
  const runs = (s.match(/\d{10,13}/g) || []).map((d) => d.slice(-10));
  if (runs.length) return [...new Set(runs)];
  const all = String(v || '').replace(/\D/g, '');
  return all.length >= 10 && all.length <= 13 ? [all.slice(-10)] : [];
}
// how the team writes sources in the project-wise sheet
const SOURCE_NAMES = [[/^p[\s.-]*(network|n)$|^pn$|^prof+es+ional\s*network$/i, 'Professional Network'], [/^old\s*(data|leads?)$/i, 'Old Data'], [/^mo\s*call$/i, 'MO CALL'], [/^mo\s*missed\s*call$/i, 'MO Missed Call']];
const sourceName = (v) => { const t = clean(v); const m = SOURCE_NAMES.find(([re]) => re.test(t)); return m ? m[1] : t; };
const ddmmyyyy = (ms) => new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }).replace(/\//g, '.');
const stamp = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '');
const dayKey = (v) => { const t = dateOfCell(v); return t ? new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10) : clean(v).replace(/\D/g, ''); };

// a personal sheet's tab: the header (first 6 rows) and every row with a phone number
const PFIELD = {
  lead: {
    phone: (h) => /number|mobile|phone|contact|whats/i.test(h) && !/lead\s*id|alternate|\balt\b/i.test(h),
    name: (h) => /customer|client|\bcx\b|^name$|business\s*names?/i.test(h),
    owner: (h) => /owner/i.test(h),
    project: (h) => /project/i.test(h),
    source: (h) => /source/i.test(h),
    status: (h) => /^status$|present\s*status/i.test(h),
    feedback: (h) => /feedback|remark|comment|^responses?$/i.test(h),
    date: (h) => /^date$/i.test(h),
  },
  visit: {
    phone: (h) => /number|mobile|phone|contact/i.test(h),
    name: (h) => /customer|client|\bcx\b|^name$/i.test(h),
    project: (h) => /project/i.test(h),
    summary: (h) => /summary|report/i.test(h),
    status: (h) => /status/i.test(h),
    response: (h) => /response|feedback|remark/i.test(h),
    by: (h) => /visit\s*(made|done|taken|conducted)?\s*by|visited\s*by/i.test(h),
    source: (h) => /^source$/i.test(h),
    date: (h) => /^date$/i.test(h),
  },
};
// since (YYYY-MM-DD): only rows dated on/after it – years of old rows are passed over without keeping them in memory
// also: numbers whose rows are kept whatever their date
function readPersonalTab(rows, kind = 'lead', since = '', also = null) {
  const F = PFIELD[kind];
  rows = rows || [];
  const top = rows.slice(0, 6).map((r) => (r || []).map(clean));
  let hi = -1, best = 0;
  top.forEach((r, i) => { const n = r.filter((h) => h && Object.values(F).some((f) => f(h))).length; if (n > best) { best = n; hi = i; } });
  if (hi < 0) return { rows: [], why: 'no header row' };
  const head = top[hi];
  const cols = {};
  for (const [k, f] of Object.entries(F)) { const i = head.findIndex((h) => h && f(h)); if (i >= 0) cols[k] = i; }
  if (cols.phone == null) return { rows: [], why: 'no NUMBER column' };
  // follow-up columns F1, F2, … : the latest written one (highest number) is the latest feedback
  const fcols = head.map((h, i) => ({ n: Number((h.match(/^f\s*(\d+)$/i) || [])[1]), i })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  const out = [];
  rows.slice(hi + 1).forEach((r, i) => {
    if (since && !(cols.date != null && r && dateOfCell(r[cols.date]) && dayKey(r[cols.date]) >= since) && !(also && r && phones10(r[cols.phone]).some((p) => also.has(p)))) return;
    r = (r || []).map(clean);
    const ph = phones10(r[cols.phone]);
    if (!ph.length) return;
    const g = (k) => (cols[k] != null ? r[cols[k]] || '' : '');
    const x = { rowNo: hi + 2 + i, phone: ph[0], phoneRaw: r[cols.phone], name: g('name'), project: g('project'), date: g('date'), status: g('status') };
    if (kind === 'lead') {
      const fs2 = fcols.filter((c) => r[c.i] && r[c.i] !== x.status);
      const f = fs2.slice().sort((a, b) => (dateOfCell(r[b.i]) || 0) - (dateOfCell(r[a.i]) || 0) || b.n - a.n)[0];
      Object.assign(x, { owner: g('owner'), source: g('source'), feedback: f ? r[f.i] : g('feedback') });
    } else {
      // some sheets keep the source (OLD DATA, P-Network…) in the SUMMARY column of Site Visits
      const sum = g('summary');
      Object.assign(x, !g('source') && sum && sum.length <= 25 ? { summary: '', source: sum } : { summary: sum, source: g('source') }, { feedback: g('response'), by: g('by') });
    }
    out.push(x);
  });
  return { rows: out };
}

// the columns of a tab in the project-wise sheet
const TFIELD = {
  lead: { date: /^date$/i, owner: /^(lead\s*)?owner(\s*name)?$/i, client: /^(client|customer)\s*name$/i, phone: /^number$/i, source: /^source$/i, project: /^projects?$/i, status: /present\s*status|^interested$/i, feedback: /^(feedback|comments?)$|^f\s*1$/i },
  pot: { owner: /^bdm(\s*name)?$|^(lead\s*)?owner/i, client: /^(client|customer)\s*name$/i, phone: /^(client\s*)?(number|mobile)/i, project: /^projects?$/i, status: /current\s*status|^status$/i },
  visit: { project: /^projects?$/i, date: /^date$/i, client: /^cx\s*name$|^(client|customer)\s*name$/i, phone: /^mobile(\s*no)?$|^number$/i, source: /^source$/i, report: /^report$|site\s*visit\s*report/i, status: /^status$/i, by: /^lead\s*owner|^visit\s*(by|done)/i },
};
const NEED = { lead: ['owner', 'client', 'phone', 'project'], pot: ['owner', 'client', 'phone', 'project', 'status'], visit: ['project', 'client', 'phone', 'report'] };

function create({ DATA_DIR, db, save, now = Date.now, leadsData, teamLeads, users, leadBook, mail, onAllLeads = () => {}, calls = () => [], remote = null }) {
  const FILE = path.join(DATA_DIR, 'sheet-sync.json');
  const BK = path.join(DATA_DIR, 'sheet-backups');
  let st = { seen: {}, history: [], runs: [] };
  const load = () => { try { st = { seen: {}, history: [], runs: [], ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ } };
  load();
  const keep = () => { st.history = st.history.slice(-5000); st.runs = st.runs.slice(-60); fs.writeFileSync(FILE, JSON.stringify(st)); };
  // forget "added to <tab> earlier" for rows an Undo removed, so the next run may add them again (rows the team deletes stay out)
  const forgetAdded = (tab, phones) => { for (const k of Object.keys(st.autoStatus || {})) { const [t, p] = k.split('|'); if (t === tab && phones.has(p)) delete st.autoStatus[k]; } for (const [id, v] of Object.entries(st.seen)) if (v.ins?.[tab] && id.split('|').some((x) => phones.has(x))) { delete v.ins[tab]; if (v.missing) delete v.missing[tab]; } };
  // All leads rows that were only looked at (not added by us) need no memory of their own
  for (const [id, v] of Object.entries(st.seen)) if (/^[AC]$/.test(id.split('|')[1]) && !v.ins) delete st.seen[id];
  // one-time: every run so far was undone before Undo did this itself
  if (!st.undoForgets) { for (const v of Object.values(st.seen)) { delete v.ins; delete v.missing; delete v.goneNoted; } st.undoForgets = true; try { keep(); } catch { /* no data dir yet */ } }
  const cfg = () => (db.settings.sheetSync ||= {});
  const targetId = () => leadsData.sheetId();
  // rows dated before this day (or with no readable date) are never added or updated
  const fromDay = () => cfg().from || process.env.SHEET_SYNC_FROM || '2026-12-12';
  const allFrom = () => cfg().allFrom || process.env.SHEET_SYNC_ALL_FROM || '2026-12-14';
  const fromOk = (s) => { const t = dateOfCell(s.date); return Boolean(t) && dayKey(s.date) >= (s.kind === 'all' ? allFrom() : fromDay()); };
  // the All Leads tab fills by itself from everyone's linked sheet, also while the rest of the sync is off or a person is not ticked
  const allOn = () => cfg().allOn !== false;
  const tabsText = () => cfg().tabs || DEFAULT_TABS;
  const tabMap = () => { const m = new Map(); for (const l of tabsText().split('\n')) { const [c, ...t] = l.split('='); if (c && t.length && clean(t.join('='))) m.set(clean(c).toUpperCase(), clean(t.join('='))); } return m; };

  // Google Sheets (needs Editor access on the project-wise sheet; Viewer on personal sheets)
  let api = null; // (tests)
  async function g() {
    if (api) return api;
    const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    if (!f || !fs.existsSync(f)) throw new Error('GOOGLE_SERVICE_ACCOUNT_FILE is not set in the hub .env');
    const { GoogleAuth } = require('google-auth-library');
    const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }).getClient();
    const base = (id) => `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
    const R = (o) => retry(() => c.request(o)); // waits and tries again when Google says "too many reads"
    return {
      batchGet: async (id, ranges) => ((await R({ url: `${base(id)}/values:batchGet?valueRenderOption=FORMATTED_VALUE&${ranges.map((r) => 'ranges=' + encodeURIComponent(r)).join('&')}` })).data.valueRanges || []).map((v) => v.values || []),
      meta: async (id) => ((await R({ url: base(id) + '?fields=sheets.properties(sheetId,title,hidden,gridProperties)' })).data.sheets || []).map((s) => s.properties),
      get: async (id, range) => (await R({ url: `${base(id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE` })).data.values || [],
      batch: async (id, requests) => (await R({ url: base(id) + ':batchUpdate', method: 'POST', data: { requests } })).data,
      // the look of a few rows: each cell's format and data validation (dropdown), as Google keeps them
      look: async (id, range) => {
        const d = (await R({ url: `${base(id)}?ranges=${encodeURIComponent(range)}&fields=sheets.data.rowData.values(userEnteredFormat,dataValidation)` })).data;
        return ((d.sheets?.[0]?.data?.[0]?.rowData) || []).map((r) => r.values || []);
      },
      dropdowns: async (id, range) => {
        const d = (await R({ url: `${base(id)}?ranges=${encodeURIComponent(range)}&fields=sheets.data.rowData.values.dataValidation` })).data;
        return ((d.sheets?.[0]?.data?.[0]?.rowData) || []).map((r) => (r.values || []).map((v) => (v.dataValidation?.condition?.type === 'ONE_OF_LIST' ? (v.dataValidation.condition.values || []).map((x) => x.userEnteredValue) : null)));
      },
      append: async (id, range, values) => (await R({ url: `${base(id)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, method: 'POST', data: { values } })).data,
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
      return { id: m.id, name: m.name, owner: String(u.sheetName || '').split(',')[0].trim() || m.name, sheetId: b.sheetId || '', file: b.file || '', on: (cfg().people || []).includes(m.id) };
    });
  }
  // only the sheets an admin has ticked on the Sheet sync page are read (nobody until ticked)
  const chosen = () => people().filter((p) => p.on);
  function setPeople(ids, by) {
    const all = new Set(people().map((p) => p.id));
    cfg().people = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => all.has(x)); save();
    st.history.push({ at: now(), who: by, action: 'people', text: 'sheets synced: ' + (people().filter((p) => p.on).map((p) => p.name).join(', ') || 'nobody') }); keep();
    return status();
  }

  // a tab of the project-wise sheet, fresh from Google
  // Project tabs whose headings do not match what is typed under them (older headings; the team pastes rows in the Enquiry
  // order): the columns come from the team's own rows from before the start date. Returns null when those do not say either.
  const STATUS_WORD = /^(interested|not interested|rnr|jv|follow\s*up)$/i;
  function byRows(rows) {
    const hi = rows.slice(0, 6).findIndex((r) => r.some((h) => /number|mobile|phone/i.test(h)) && r.some((h) => /^projects?$/i.test(h)));
    if (hi < 0) return null;
    const head = rows[hi], old = rows.slice(hi + 1).filter((r) => { const k = dayKey(r[0]); return /^\d{4}-\d\d-\d\d$/.test(k) && k < fromDay() && [3, 4].some((c) => phones10(r[c]).length); }).slice(0, 8);
    if (!old.length) return null;
    const most = (f) => old.filter(f).length * 2 > old.length, isPhone = (c) => (r) => phones10(r[c]).length > 0;
    const base = { date: 0, owner: 1, client: 2 };
    // the number is typed twice, the second time under NUMBER, with its own SOURCE and PROJECT headings after it: the headings are right
    if (/^source$/i.test(head[3]) && /^number$/i.test(head[4]) && /^source$/i.test(head[5]) && /^projects?$/i.test(head[6]) && most(isPhone(3)) && most(isPhone(4)))
      return { hi, also: 3, col: { ...base, phone: 4, source: 5, project: 6, status: -1, feedback: 7 } };
    if (most(isPhone(3))) {
      // G: the status, with the feedback in H – or the feedback itself
      const g = old.map((r) => r[6] || '').filter(Boolean), words = g.filter((v) => STATUS_WORD.test(v)).length;
      return { hi, col: { ...base, phone: 3, source: 4, project: 5, ...(!g.length || words * 2 >= g.length ? { status: 6, feedback: 7 } : { status: -1, feedback: 6 }) } };
    }
    if (most(isPhone(4))) return { hi, col: { ...base, phone: 4, source: 3, project: 5, status: -1, feedback: 7 } };
    return null;
  }
  function readTarget(title, kind, values) {
    const T = readHead(title, kind, values);
    if (!T.error || kind !== 'lead' || [ENQ, ALL].some((t) => same(t, title))) return T;
    const rows = values.map((r) => (r || []).map(clean)), L = byRows(rows);
    return L ? tabOf(title, kind, rows, L.hi, L.col, L.also) : T;
  }
  function readHead(title, kind, values) {
    const rows = values.map((r) => (r || []).map(clean));
    const T = TFIELD[kind];
    const hi = rows.slice(0, 6).findIndex((r) => r.some((h) => T.phone.test(h)) && r.some((h) => T.client.test(h)));
    if (hi < 0) return { error: `The "${title}" tab's header row was not found – nothing written` };
    const head = rows[hi];
    const col = {};
    for (const [k, re] of Object.entries(T)) col[k] = head.findIndex((h) => re.test(h));
    if (kind === 'visit' && col.by < 0 && col.phone >= 0 && !head[col.phone + 1]) col.by = col.phone + 1; // Visit: the unnamed column after the number
    for (const k of NEED[kind]) if (col[k] < 0) return { error: `The "${title}" tab has no ${k} column – nothing written` };
    return tabOf(title, kind, rows, hi, col);
  }
  function tabOf(title, kind, rows, hi, col, also = -1) {
    const head = rows[hi], sync = SYNC_COLS.map((h) => head.findIndex((x) => x === h));
    const byPhone = new Map();
    rows.forEach((r, i) => {
      if (i <= hi) return;
      for (const p of new Set([...phones10(r[col.phone]), ...(also >= 0 ? phones10(r[also]) : [])])) { if (!byPhone.has(p)) byPhone.set(p, []); byPhone.get(p).push({ i, codes: teamLeads.projectsIn(r[col.project]), raw: String(r[col.project] || '').toUpperCase().trim(), day: col.date >= 0 ? dayKey(r[col.date]) : '' }); }
    });
    return { title, kind, rows, hi, head, col, also, sync, byPhone, width: Math.max(head.length, ...rows.map((r) => r.length)) };
  }
  // which row of a target tab is this lead / visit
  function match(T, s, how) {
    let c = T.byPhone.get(s.phone) || [];
    // a lead row from before the start date is an old enquiry: today's call on that number ("OLD DATA") is a new dated row, as the team does
    if (T.kind === 'lead' && T.col.date >= 0) c = c.filter((x) => /^\d{4}-\d\d-\d\d$/.test(x.day) && x.day >= fromDay());
    if (!c.length) return { none: true };
    if (how === 'phone') return { i: c[0].i };
    // All Leads: each Sales person's own row for this number (two people with the same client = two rows); a project written later is the same lead
    if (how === 'mine') {
      const key = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const m = c.filter((x) => { const o = key(T.rows[x.i][T.col.owner]); return (!o || o === key(s.owner)) && (!x.raw || !s.project || x.raw === s.project.toUpperCase().trim() || x.codes.some((k) => s.codes.includes(k))); });
      return m.length ? { i: m[0].i } : { none: true };
    }
    const codes = s.codes;
    let m = codes.length ? c.filter((x) => x.codes.some((k) => codes.includes(k))) : s.project ? c.filter((x) => x.raw === s.project.toUpperCase().trim()) : null;
    // the same person's row still without a project is this lead: the project is filled in
    if (m && !m.length && codes.length && T.kind === 'lead') m = c.filter((x) => !x.raw && same(T.rows[x.i][T.col.owner], s.owner));
    if (!m) return c.length === 1 && how !== 'visit' ? { i: c[0].i } : { unclear: 'no project written and this number has several rows' };
    const dms = (d) => (/^\d{4}-\d\d-\d\d$/.test(d) ? Date.parse(d) : NaN);
    if (how === 'visit' && s.day) m = m.filter((x) => !x.day || x.day === s.day || Math.abs(dms(x.day) - dms(s.day)) <= 3 * 86_400_000);
    return m.length ? { i: m[0].i } : { none: true };
  }
  // where a personal row goes
  function targetsOf(s) {
    if (s.kind === 'all') return [{ tab: ALL, kind: 'lead', how: 'mine' }];
    if (s.kind === 'pot') return [{ tab: POT, kind: 'pot', how: 'project' }];
    // every visit goes to the main Visit tab; a Tumakuru visit also to its own tab
    if (s.kind === 'visit') return [VISIT, ...(s.codes.length && s.codes.every((k) => TUMKUR_CODES.has(k)) ? [TUMKUR_VISIT] : [])].map((tab) => ({ tab, kind: 'visit', how: 'visit' }));
    const out = [{ tab: ENQ, kind: 'lead', how: 'project' }];
    const tm = tabMap();
    for (const t of new Set(s.codes.map((k) => tm.get(k)).filter(Boolean))) out.push({ tab: t, kind: 'lead', how: 'phone' });
    return out;
  }

  // read the two tabs of every personal sheet
  async function readPeople(onlyAll = false) {
    const src = [], problems = [], meets = [];
    const G = await g();
    const called = new Map(), book = new Map(); // person → their calls by number; person|number → the row in their own sheet
    if (onlyAll || allOn()) for (const c of calls()) { if (!called.has(c.uid)) called.set(c.uid, new Map()); called.get(c.uid).set(c.phone, c); }
    for (const p of people()) {
      const justAll = onlyAll || !p.on; // not ticked: only their All leads rows, for the All Leads tab
      if (justAll && !onlyAll && !allOn()) continue;
      const error = p.on; // a sheet nobody ticked never stops or alarms the sync
      if (!p.sheetId) { problems.push({ who: p.name, why: p.file ? 'uploaded a file, not a Google Sheet – cannot sync' : 'no sheet linked' }); continue; }
      try {
        const titles = (await G.meta(p.sheetId)).filter((x) => !x.hidden).map((x) => x.title);
        const leadT = titles.find((t) => LEAD_TAB.test(t)), visitT = titles.find((t) => VISIT_TAB.test(t)), potT = titles.find((t) => POT_TAB.test(t));
        if (!leadT) problems.push({ who: p.name, why: 'no "All leads" tab in their sheet' });
        const meetT = titles.find((t) => MEET_TAB.test(t));
        const want = [[leadT, '!A1:Z8000'], [visitT, '!A1:Z4000'], [potT, '!A1:Z4000'], [meetT, '!A1:Z3000']].filter((x) => x[0] && (!justAll || x[0] === leadT));
        if (!want.length) continue;
        const got = G.batchGet ? await G.batchGet(p.sheetId, want.map(([t, r]) => q(t) + r)) : await Promise.all(want.map(([t, r]) => G.get(p.sheetId, q(t) + r)));
        const vals = (t) => (t ? got[want.findIndex((x) => x[0] === t)] : null);
        if (leadT) try { onAllLeads(p.id, { tab: leadT, sheetId: p.sheetId, values: vals(leadT), at: now() }); } catch (e) { console.error('[own leads]', p.name, e.message); }
        const leads = leadT ? readPersonalTab(vals(leadT), 'lead', justAll ? allFrom() : '', called.get(p.id)).rows : [];
        const visits = visitT && !justAll ? readPersonalTab(vals(visitT), 'visit').rows : [];
        const pots = potT && !justAll ? readPersonalTab(vals(potT), 'lead').rows : [];
        if (meetT && !justAll) for (const m of readMeetings(vals(meetT)).rows) if (m.day >= fromDay()) meets.push({ ...m, uid: p.id, who: p.name });
        // columns in another order than the template (DATE, LEAD OWNER, CUSTOMER NAME, NUMBER, SOURCE, PROJECT…) would put
        // every value in the wrong column of the project-wise sheet: such a tab is not synced at all. Only the rows the sync
        // would copy (dated from the start day) are looked at – older rows further down in another layout do not matter.
        const odd = (all, name) => {
          const first = [fromDay(), allFrom()].sort()[0], rows = all.filter((r) => dateOfCell(r.date) && dayKey(r.date) >= first);
          const withP = rows.filter((r) => r.project);
          if (withP.length >= 3 && withP.filter((r) => teamLeads.projectsIn(r.project).length).length < withP.length * 0.6) return `the PROJECT column of "${name}" mostly has no project code (e.g. "${withP.find((r) => !teamLeads.projectsIn(r.project).length).project}")`;
          const owners = new Set(rows.map((r) => String(r.owner || '').toLowerCase()).filter(Boolean));
          if (rows.length >= 10 && owners.size > Math.max(6, rows.length * 0.3)) return `the LEAD OWNER column of "${name}" has ${owners.size} different names – it looks like customer names`;
          return '';
        };
        const bad = [leadT && odd(leads, leadT), potT && odd(pots, potT)].filter(Boolean);
        if (bad.length) { problems.push({ who: p.name, error, why: bad.join('; ') + ' – the columns do not match the template, so this sheet is not synced. Put the columns in the template order.' }); continue; }
        const byPh = new Map(leads.map((l) => [l.phone, l]));
        for (const l of leads) if (called.get(p.id)?.has(l.phone)) { const k = p.id + '|' + l.phone, had = book.get(k); if (!had || (dateOfCell(l.date) || 0) >= (dateOfCell(had.date) || 0)) book.set(k, l); }
        const mine = new Map();
        const add = (x) => { x.codes = teamLeads.projectsIn(x.project); const pk = x.codes.length ? x.codes.slice().sort().join('+') : x.project ? 'RAW:' + x.project.toUpperCase() : ''; x.key = x.kind === 'visit' ? `V|${x.phone}|${pk}|${x.day}` : x.kind === 'pot' ? `P|${x.phone}|${pk}` : x.kind === 'all' ? `A|${x.phone}|${pk}` : `${x.phone}|${pk}`; const had = mine.get(x.key); if (had && (dateOfCell(had.date) || 0) > (dateOfCell(x.date) || 0)) return; mine.set(x.key, x); }; // the same lead twice: the newest row
        const potPh = new Set(pots.map((l) => l.phone));
        // every row of All leads goes to the project-wise sheet, and a potential lead that is missing there as well
        const onlyPot = cfg().onlyPotential === true;
        if (!justAll) for (const l of leads) if (!onlyPot || potPh.has(l.phone)) add({ ...l, source: sourceName(l.source), potential: true, kind: 'lead', uid: p.id, who: p.name, owner: l.owner || p.owner, tab: leadT });
        if (!justAll) for (const l of pots) if (!byPh.has(l.phone)) add({ ...l, source: sourceName(l.source), potential: true, kind: 'lead', uid: p.id, who: p.name, owner: l.owner || p.owner, tab: potT });
        for (const l of pots) add({ ...l, source: sourceName(l.source), potential: true, kind: 'pot', uid: p.id, who: p.name, owner: l.owner || byPh.get(l.phone)?.owner || p.owner, tab: potT });
        if (onlyAll || allOn()) for (const l of leads) if (fromOk({ date: l.date, kind: 'all' })) add({ ...l, source: sourceName(l.source), kind: 'all', uid: p.id, who: p.name, owner: l.owner || p.owner, tab: leadT });
        for (const v of visits) { const l = byPh.get(v.phone) || {}; add({ ...v, kind: 'visit', uid: p.id, who: p.name, owner: l.owner || p.owner, source: sourceName(v.source || l.source || ''), day: dayKey(v.date), tab: visitT }); }
        // the same lead once without and once with a project: the one with the project
        const full = new Set([...mine.values()].filter((x) => x.project).map((x) => x.kind + '|' + x.phone));
        src.push(...[...mine.values()].filter((x) => x.project || !/^(lead|all)$/.test(x.kind) || !full.has(x.kind + '|' + x.phone)));
      } catch (e) {
        const m = e.message + ' ' + JSON.stringify(e.response?.data || '');
        problems.push({ who: p.name, error, why: /403|permission/i.test(m) ? `share this sheet with ${serviceEmail() || 'the service account'} (Viewer is enough)` : /Office file|not supported for this document|FAILED_PRECONDITION/i.test(m) ? 'this is an Excel file in Drive – File → Save as Google Sheets and link the new sheet' : String(e.message).slice(0, 160) });
      }
    }
    // calls on the CRM → All Leads: a lead they wrote in their sheet keeps their own words (the call only when they wrote
    // nothing), every other number they called gets a row
    const sheetRow = new Map(src.filter((s) => s.kind === 'all').map((s) => [s.uid + '|' + s.phone, s]));
    for (const p of people()) for (const c of called.get(p.id)?.values() || []) {
      const k = p.id + '|' + c.phone, own = sheetRow.get(k), l = book.get(k) || {};
      if (own) { if (!own.status && !own.feedback) own.feedback = c.text; continue; }
      const project = l.project || (teamLeads.projectsIn(c.project).length ? c.project : '');
      src.push({ kind: 'all', call: true, uid: p.id, who: p.name, owner: l.owner || p.owner, phone: c.phone, phoneRaw: c.raw || c.phone, name: l.name || c.name, project, codes: teamLeads.projectsIn(project), source: c.source || sourceName(l.source) || 'Individual call', date: ddmmyyyy(c.at), status: '', feedback: c.text, key: `C|${c.phone}|`, tab: '' });
    }
    return { src, problems, meets };
  }

  // what a run would change, against fresh copies of the target tabs
  function plan(TT, src, { older = 0 } = {}) {
    const base = st.baselineAt || 0;
    const add = [], upd = [], olderMissing = [], skipped = [], gone = [];
    let tooOld = 0;
    const seenNow = new Set();
    for (const s of src) {
      const id = s.uid + '|' + s.key; seenNow.add(id);
      let prev = st.seen[id];
      if (!fromOk(s)) { tooOld++; continue; } // only rows dated on/after the start date are ever touched
      if (!s.project && !/^(all|lead)$/.test(s.kind)) { skipped.push({ ...s, why: 'no project written yet – waits until it is' }); continue; }
      for (const t of targetsOf(s)) {
        const T = TT.get(t.tab);
        if (!T || T.error) { skipped.push({ ...s, target: t.tab, why: T?.error || `tab "${t.tab}" not found in the project-wise sheet` }); continue; }
        const m = match(T, s, t.how);
        if (m.unclear) { skipped.push({ ...s, target: t.tab, why: m.unclear }); continue; }
        if (m.none) {
          if (prev?.ins?.[t.tab]) { if (!prev.missing?.[t.tab]) gone.push({ ...s, target: t.tab, why: `was added to ${t.tab} earlier but is not there now – not added again` }); continue; }
          add.push({ ...s, target: t.tab });
          continue;
        }
        const row = T.rows[m.i] || [], ours = T.sync[3] >= 0 && clean(row[T.sync[3]]); // a row the sync wrote
        if (T.kind === 'lead' && ours) { // its blanks are filled once the person writes them
          if (s.project && !clean(row[T.col.project])) upd.push({ ...s, target: t.tab, i: m.i, field: 'project', old: '', value: s.project });
          if (s.name && /^(na)?$/i.test(clean(row[T.col.client])) && !/^na$/i.test(s.name)) upd.push({ ...s, target: t.tab, i: m.i, field: 'name', old: '', value: s.name });
        }
        // it came from a call, now the person wrote it in their sheet: their words follow
        if (s.kind === 'all' && !s.call && ours && clean(row[T.sync[2]]).endsWith(CALLS)) prev = { f: { status: clean(row[T.sync[0]]), feedback: clean(row[T.sync[1]]) } };
        if (!prev || (!base && s.kind !== 'all')) continue; // first time seen: remembered, nothing to write
        const n0 = upd.length;
        for (const f of ['status', 'feedback']) if (s[f] && s[f] !== (prev.f?.[f] || '')) upd.push({ ...s, target: t.tab, i: m.i, field: f, old: prev.f?.[f] || '', value: s[f] });
        // a row the sync wrote whose note cell is still empty while the sheet has a note now: fill it
        const nc = T.kind === 'lead' ? T.col.feedback : T.col.status;
        const note = T.kind === 'pot' ? [s.status, s.feedback].filter(Boolean).join(' – ') : T.kind === 'lead' ? s.status || s.feedback : s.status;
        if (T.kind === 'visit' && s.by && T.col.by >= 0 && !clean(row[T.col.by]) && T.sync[3] >= 0 && clean(row[T.sync[3]])) upd.push({ ...s, target: t.tab, i: m.i, field: 'by', old: '', value: s.by });
        if (upd.length === n0 && nc >= 0 && note && !clean(row[nc]) && T.sync[3] >= 0 && clean(row[T.sync[3]])) upd.push({ ...s, target: t.tab, i: m.i, field: 'note', old: '', value: note });
      }
    }
    const alive = new Set(src.filter((s) => /^(lead|all)$/.test(s.kind)).map((s) => `${s.uid}|${s.kind === 'all' ? 'A|' : ''}${s.phone}`));
    // a call that is in their sheet now, or a lead that got its project: not gone
    const moved = (id) => id.split('|')[1] === 'C' || (id.endsWith('|') && alive.has(id.slice(0, -1)));
    const part = (uid, all) => uid + (all ? '|A' : '');
    const readOk = new Set(src.map((s) => part(s.uid, s.kind === 'all')));
    for (const [id, v] of Object.entries(st.seen)) if (!seenNow.has(id) && !moved(id) && !v.goneNoted && readOk.has(part(v.uid, id.split('|')[1] === 'A')) && v.ins && Object.keys(v.ins).length) gone.push({ who: v.who, phone: (id.split('|').find((x) => /^\d{10}$/.test(x)) || ''), project: v.project || '', why: `no longer synced from ${v.who}'s sheet (removed there, or not a potential lead any more) – kept in the project-wise sheet`, id });
    // the project tabs and potentials first, then All Leads; newest first
    add.sort((a, b) => (a.kind === 'all') - (b.kind === 'all') || (dateOfCell(b.date) || 0) - (dateOfCell(a.date) || 0));
    const cap = older > 0 ? Math.min(older, MAX_NEW) : MAX_NEW;
    const alls = add.filter((s) => s.kind === 'all'), rest = add.filter((s) => s.kind !== 'all');
    add.length = 0; add.push(...rest.splice(0, cap), ...alls.splice(0, MAX_ALL));
    olderMissing.push(...rest, ...alls);
    return { add, upd, olderMissing, skipped, gone, tooOld, from: fromDay(), allFrom: allFrom() };
  }

  function backup(tabs, why, sheet = targetId()) {
    fs.mkdirSync(BK, { recursive: true });
    const name = `${new Date(now()).toISOString().replace(/[:.]/g, '-')}.json.gz`;
    fs.writeFileSync(path.join(BK, name), zlib.gzipSync(JSON.stringify({ at: now(), sheet, why, tabs })));
    const all = fs.readdirSync(BK).filter((f) => f.endsWith('.json.gz')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - 200))) fs.unlinkSync(path.join(BK, f));
    return name;
  }
  const backups = () => { try { return fs.readdirSync(BK).filter((f) => f.endsWith('.json.gz')).sort().reverse().slice(0, 20).map((f) => ({ file: f, size: fs.statSync(path.join(BK, f)).size })); } catch { return []; } };

  const lastAlert = {};
  async function alert(subject, text) {
    st.lastError = { at: now(), text: subject + (text ? ' – ' + text : '') }; keep();
    if (now() - (lastAlert[subject] || 0) < 2 * 3_600_000) return; lastAlert[subject] = now();
    const to = users().filter((u) => u.role === 'admin' && u.active !== false && u.email).map((u) => u.email);
    for (const e of to) await Promise.resolve(mail(e, `Govianu sheet sync: ${subject}`, `${subject}\n\n${text || ''}\n\nAll leads → Sheet sync on the dashboard shows the details.`)).catch(() => {});
  }
  function stopAll(why) { cfg().allOn = false; cfg().allWhy = why; cfg().allStoppedAt = now(); save(); }
  function stopWriting(why) { cfg().write = false; cfg().stoppedAt = now(); cfg().stoppedWhy = why; save(); }
  const fromText = (s) => s.call ? `${s.who} ${CALLS}` : `${s.who}'s sheet${s.tab ? ' (' + s.tab + ')' : ''}`;
  function report(s) {
    const long = String(s.feedback || '').length > 200 || /\n/.test(s.feedback || '');
    return [`Lead Owner: ${s.owner}`, s.by ? `Site Visit Done By: ${s.by}` : '', s.date ? `Dated: ${s.date}` : '', s.status ? `Status: ${s.status}` : '', s.feedback && !long ? `Response: ${s.feedback}` : '', '', long ? s.feedback : '', s.summary || ''].filter((x, i) => x || i === 5).join('\n').trim();
  }

  // the first row the team made by hand (from before the sync): the one with the coloured dropdown chips
  const teamRow = (T) => T.rows.findIndex((r, i) => i > T.hi && (!(T.also >= 0) || teamLeads.projectsIn(r[T.col.project]).length) && r.some((v) => v) && !(T.sync[3] >= 0 && clean(r[T.sync[3]])) && (!(T.col.date >= 0) || (/^\d{4}-/.test(dayKey(r[T.col.date])) && dayKey(r[T.col.date]) < fromDay())));
  async function enquiry(G, id, metaOf, have) {
    const m = metaOf(ENQ), M = have.get(ENQ) || (m && { ...readTarget(m.title, 'lead', await G.get(id, q(m.title))), sheetId: m.sheetId });
    return M && !M.error ? M : null;
  }
  // Colours: Google only keeps the chips of a dropdown when a cell is copied inside the sheet, not when it is written. So
  // after the rows are in (and checked), the team's own row is copied onto them – look and dropdowns, no values. Apart from
  // the writing, because Google refuses it on a tab with a filter on: then only the colours are missing.
  async function paint(G, id, metaOf, tabs, placed) {
    const runsOf = (rows) => { const out = []; for (const r of [...new Set(rows)].sort((a, b) => a - b)) { const l = out[out.length - 1]; if (l && l[1] === r) l[1]++; else out.push([r, r + 1]); } return out; };
    const listOf = (v) => (v?.dataValidation?.condition?.type === 'ONE_OF_LIST' ? (v.dataValidation.condition.values || []).map((x) => x.userEnteredValue) : null);
    for (const [t, T] of tabs) {
      try {
        if (!G.look) return;
        let M = T, mi = teamRow(T);
        if (mi < 0 && same(t, ALL)) { // All Leads has no look of its own: the Enquiry tab's
          M = await enquiry(G, id, metaOf, tabs);
          if (!M) continue;
          mi = teamRow(M);
        }
        if (mi < 0) continue;
        const cells = (await G.look(id, `${q(M.title)}!A${mi + 1}:${mi + 1}`))[0] || [];
        const end = Math.min(...[M.width, ...M.sync].filter((c) => c >= 0)), reqs = [];
        // [from column, to column] pairs: the whole row in the same tab, field by field into another one
        const pairs = M === T ? Array.from({ length: end }, (_, c) => [c, c]) : Object.keys(T.col).filter((k) => T.col[k] >= 0 && M.col[k] >= 0).map((k) => [M.col[k], T.col[k]]);
        const copy = (sr, sc, dc, n, rows, type) => { for (const [a, b] of runsOf(rows)) reqs.push({ copyPaste: { source: { sheetId: M.sheetId, startRowIndex: sr, endRowIndex: sr + 1, startColumnIndex: sc, endColumnIndex: sc + n }, destination: { sheetId: T.sheetId, startRowIndex: a, endRowIndex: b, startColumnIndex: dc, endColumnIndex: dc + n }, pasteType: type, pasteOrientation: 'NORMAL' } }); };
        const fresh = placed.filter((p) => p.t === t && p.isNew).map((p) => p.row), isNew = new Set(fresh);
        // once per tab: the rows written before this existed
        let older = [], bare = [];
        if (!st.painted?.[t]) {
          older = T.rows.map((_, i) => i).filter((i) => i > T.hi && !isNew.has(i) && phones10(T.rows[i][T.col.phone]).length && (M !== T || clean(T.rows[i][T.sync[3]])));
          if (M !== T && older.length) { const L = await G.look(id, `${q(T.title)}!A1:${T.rows.length}`); bare = older.filter((i) => !(L[i] || []).some((v) => v.userEnteredFormat?.backgroundColor)); } // a row someone coloured keeps its colour
        }
        if (M === T) copy(mi, 0, 0, end, fresh, 'PASTE_FORMAT'); else for (const [sc, dc] of pairs) copy(mi, sc, dc, 1, [...fresh, ...bare], 'PASTE_FORMAT');
        const other = new Map(); // a value the team's dropdown does not have (e.g. "Old Data"): a row whose dropdown has it, with its colour
        for (const [sc, dc] of pairs) {
          const list = listOf(cells[sc]), chip = [], by = new Map();
          if (!list) { if (cells[sc]?.dataValidation) copy(mi, sc, dc, 1, fresh, 'PASTE_DATA_VALIDATION'); continue; }
          for (const i of [...fresh, ...older]) {
            const v = clean(T.rows[i][dc]);
            if (!v || list.some((x) => clean(x) === v)) { chip.push(i); continue; }
            const k = sc + '|' + v;
            if (!other.has(k)) {
              let hit = -1;
              const had = other.size < 20 ? M.rows.map((_, r) => r).filter((r) => r > M.hi && !(M === T && isNew.has(r)) && clean(M.rows[r][sc]) === v).slice(0, 1) : [];
              for (const r of had) if ((listOf(((await G.look(id, `${q(M.title)}!A${r + 1}:${r + 1}`))[0] || [])[sc]) || []).some((x) => clean(x) === v)) hit = r;
              other.set(k, hit);
            }
            if (other.get(k) >= 0) { if (!by.has(other.get(k))) by.set(other.get(k), []); by.get(other.get(k)).push(i); }
            else if (isNew.has(i) || M !== T) chip.push(i);
          }
          copy(mi, sc, dc, 1, chip, 'PASTE_DATA_VALIDATION');
          for (const [r, rows] of by) copy(r, sc, dc, 1, rows.filter((i) => M !== T || i !== r), 'PASTE_DATA_VALIDATION');
        }
        if (reqs.length) await G.batch(id, reqs);
        (st.painted ||= {})[t] = now();
      } catch (e) { console.error('[sheet sync] colours', t, String(e.message).slice(0, 200)); }
    }
  }

  // Latest first: the rows at the top, down to the first one from before the start date, by date; the same day keeps its
  // order and a row without a date stays under the one above it. Returns the moves that get there (whole blocks of rows).
  function movesOf(T) {
    if (T.error || T.kind !== 'lead' || !(T.col.date >= 0)) return [];
    const top = T.hi + 1, keys = [];
    for (let i = top; i < T.rows.length; i++) {
      const k = dayKey(T.rows[i][T.col.date]), ok = /^\d{4}-\d\d-\d\d$/.test(k);
      if (ok && k < fromDay()) break;
      keys.push(ok ? k : keys.length ? keys[keys.length - 1] : '9999');
    }
    const want = keys.map((_, i) => i).sort((a, b) => (keys[a] < keys[b] ? 1 : keys[a] > keys[b] ? -1 : a - b)), cur = keys.map((_, i) => i), out = [];
    for (let i = 0; i < want.length; i++) {
      if (cur[i] === want[i]) continue;
      const j = cur.indexOf(want[i], i);
      let n = 1; while (i + n < want.length && j + n < cur.length && cur[j + n] === want[i + n]) n++;
      cur.splice(i, 0, ...cur.splice(j, n));
      out.push([top + j, top + j + n, top + i]);
      i += n - 1;
    }
    return out;
  }
  // Present Status from the Feedback, for the same rows: only an empty one, or one written here that the feedback no longer
  // matches. A status the team chose (or emptied) stays theirs. st.autoStatus: what was written, per tab + number + person + date.
  function statusesOf(T, t) {
    const c = T.col || {};
    if (T.error || T.kind !== 'lead' || !(c.status >= 0 && c.feedback >= 0 && c.date >= 0)) return [];
    const out = [], had = st.autoStatus || {};
    for (let i = T.hi + 1; i < T.rows.length; i++) {
      const r = T.rows[i], k = dayKey(r[c.date]);
      if (!/^\d{4}-\d\d-\d\d$/.test(k)) continue;
      if (k < fromDay()) break;
      const ph = phones10(r[c.phone])[0], v = ph && statusOf(r[c.feedback]);
      if (!v) continue;
      const id = [t, ph, clean(r[c.owner]).toLowerCase(), k].join('|'), is = clean(r[c.status]), was = had[id];
      if (same(is, v) || (is ? !was || !same(is, was) : was && same(was, v))) continue;
      out.push({ i, id, v });
    }
    return out;
  }
  async function fillStatus(G, id, tabs) {
    let n = 0;
    for (const [t, T] of tabs) {
      try {
        if ((!T.sheetId && T.sheetId !== 0) || !statusesOf(T, t).length) continue;
        const N = readTarget(T.title, T.kind, await G.get(id, q(T.title))), todo = statusesOf(N, t); // as it is right now
        if (!todo.length) continue;
        // the column's dropdown says what may be written there, and how it is spelt
        let list = null;
        if (G.look) for (const at of new Set([todo[0].i, teamRow(N)].filter((x) => x >= 0))) {
          const d = ((await G.look(id, `${q(T.title)}!A${at + 1}:${at + 1}`))[0] || [])[N.col.status]?.dataValidation?.condition;
          if (d) { list = d.type === 'ONE_OF_LIST' ? (d.values || []).map((x) => x.userEnteredValue) : []; break; }
        }
        const word = (v) => String(v).toLowerCase().replace(/[^a-z]/g, '');
        const put = todo.map((x) => ({ ...x, v: list ? list.find((o) => word(o) === word(x.v)) : x.v })).filter((x) => x.v);
        if (!put.length) continue;
        await G.batch(id, put.map((x) => ({ updateCells: { start: { sheetId: T.sheetId, rowIndex: x.i, columnIndex: N.col.status }, rows: [{ values: [{ userEnteredValue: { stringValue: x.v } }] }], fields: 'userEnteredValue' } })));
        for (const x of put) (st.autoStatus ||= {})[x.id] = x.v;
        n += put.length;
      } catch (e) { console.error('[sheet sync] status', t, String(e.message).slice(0, 200)); }
    }
    const keys = Object.keys(st.autoStatus || {});
    for (const k of keys.slice(0, Math.max(0, keys.length - 30000))) delete st.autoStatus[k];
    return n;
  }
  async function latestFirst(G, id, tabs) {
    for (const [t, T] of tabs) {
      try {
        if (!T.sheetId && T.sheetId !== 0 || !movesOf(T).length) continue;
        const vals = await G.get(id, q(T.title)), mv = movesOf(readTarget(T.title, T.kind, vals)); // as it is right now
        if (!mv.length) continue;
        backup({ [t]: vals }, `before putting ${t} in date order`);
        await G.batch(id, mv.map(([a, b, to]) => ({ moveDimension: { source: { sheetId: T.sheetId, dimension: 'ROWS', startIndex: a, endIndex: b }, destinationIndex: to } })));
      } catch (e) { console.error('[sheet sync] date order', t, String(e.message).slice(0, 200)); }
    }
  }

  // ── each project's own sheet (lib/crm-projectsheets.js) ──
  // The same leads and site visits that go to the project-wise sheet are copied into the project's own sheet: its leads
  // tab and its "Site Visits" tab. Only new rows (a number already there from the start date on is never added twice),
  // inserted under the header in the team's own look; nothing there is ever changed or deleted. Preview until an admin
  // presses Start; a backup of the tab before every write; every row is checked after writing.
  const projText = () => cfg().projSheets || '';
  const projList = () => PS.parseList(projText(), (x) => teamLeads.projectsIn(x));
  const hp = { clean, phones10, dayKey, projectsIn: (v) => teamLeads.projectsIn(v) };
  const OTHER_TAB = /site\s*visit|meeting|network|activit|informal|template|response|\bdnd\b|\brea\b|copy of/i;
  const isDay = (v) => /^\d{4}-\d\d-\d\d$/.test(dayKey(v));
  async function mirror({ src, write, by }) {
    const list = projList(), on = Boolean(write && cfg().projWrite);
    const out = { at: now(), by, write: on, sheets: [], add: [], gone: 0, problems: [], left: 0 };
    if (!list.length) { st.projPreview = out; return out; }
    const G = await g();
    const wanted = src.filter((s) => (s.kind === 'lead' || s.kind === 'visit') && s.codes?.length && fromOk(s));
    let room = MAX_NEW;
    const when = stamp(now()), log = [];
    const ins = (st.projIns ||= {});
    for (const p of list) {
      const info = { code: p.code, leadTab: '', visitTab: '', cols: '', add: 0, have: 0, note: '' };
      out.sheets.push(info);
      const mine = wanted.filter((s) => s.codes.includes(p.code));
      try {
        const tabs = (await G.meta(p.id)).filter((x) => !x.hidden);
        const leadM = tabs.find((t) => hp.projectsIn(t.title).includes(p.code) && !OTHER_TAB.test(t.title)) || tabs.find((t) => !OTHER_TAB.test(t.title));
        const visitM = tabs.find((t) => VISIT_TAB.test(t.title));
        const want = [leadM, visitM].filter(Boolean);
        const vals = G.batchGet ? await G.batchGet(p.id, want.map((t) => q(t.title))) : await Promise.all(want.map((t) => G.get(p.id, q(t.title))));
        const valsOf = (m) => vals[want.indexOf(m)] || [];
        const L = leadM ? PS.learnLead(valsOf(leadM), hp) : { error: 'no leads tab' };
        const V = visitM ? readTarget(visitM.title, 'visit', valsOf(visitM)) : { error: 'no "Site Visits" tab' };
        info.leadTab = leadM ? leadM.title : ''; info.visitTab = visitM ? visitM.title : '';
        if (!L.error) { const nm = ['date', 'owner', 'client', 'phone', 'source', 'project', 'status', 'feedback']; info.cols = nm.filter((k) => L.col[k] >= 0).map((k) => `${k} ${String.fromCharCode(65 + L.col[k])}`).join(', '); }
        const notes = [];
        if (L.error && mine.some((s) => s.kind === 'lead')) notes.push(`leads tab "${info.leadTab}": ${L.error} – no leads copied`);
        if (V.error && mine.some((s) => s.kind === 'visit')) notes.push(`${V.error} – no visits copied`);
        // what is there already: a lead = the number on a row dated from the start date on; a visit = the number within 3 days
        const dms = (d) => (/^\d{4}-\d\d-\d\d$/.test(d) ? Date.parse(d) : NaN);
        const there = (T, s) => {
          for (let i = T.hi + 1; i < T.rows.length; i++) {
            const r = T.rows[i];
            if (!phones10(r[T.col.phone]).includes(s.phone)) continue;
            const d = T.col.date >= 0 ? dayKey(r[T.col.date]) : '';
            if (s.kind === 'lead' ? !isDay(r[T.col.date]) || d >= fromDay() : !isDay(r[T.col.date]) || !s.day || Math.abs(dms(d) - dms(s.day)) <= 3 * 86_400_000) return true;
          }
          return false;
        };
        const add = { lead: [], visit: [] }, now1 = new Set();
        for (const s of mine.sort((a, b) => (dateOfCell(b.date) || 0) - (dateOfCell(a.date) || 0))) {
          const T = s.kind === 'lead' ? L : V;
          if (T.error) continue;
          const k = `${p.code}|${s.kind}|${s.phone}|${s.kind === 'visit' ? s.day : ''}`;
          if (now1.has(k)) continue; // two people with the same client: once
          now1.add(k);
          if (there(T, s)) { info.have++; continue; }
          if (ins[k]) { out.gone++; continue; } // added earlier and removed by the team since: not again
          if (room <= 0) { out.left++; continue; }
          room--; add[s.kind].push(s);
        }
        info.add = add.lead.length + add.visit.length;
        for (const s of [...add.lead, ...add.visit]) out.add.push({ code: p.code, tab: s.kind === 'lead' ? info.leadTab : info.visitTab, who: s.who, name: s.name, phone: s.phoneRaw || s.phone, project: s.project, kind: s.kind, date: s.date, status: s.status });
        info.note = notes.join('; ');
        if (notes.length) out.problems.push({ who: p.code, why: info.note });
        if (!on || !info.add) continue;

        // write: one request for the whole spreadsheet, rows under the header in the look of the team's first row
        const file = backup(Object.fromEntries(want.map((m) => [`${p.code} › ${m.title}`, valsOf(m)])), `before copying ${info.add} rows into the ${p.code} sheet`, p.id);
        const reqs = [], placed = [];
        const cell = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
        const listOf = (v) => (v?.dataValidation?.condition?.type === 'ONE_OF_LIST' ? (v.dataValidation.condition.values || []).map((x) => x.userEnteredValue) : null);
        const key = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        for (const [kind, T, M] of [['lead', L, leadM], ['visit', V, visitM]]) {
          const rows = add[kind];
          if (!rows.length) continue;
          let model = [];
          try { model = G.look ? ((await G.look(p.id, `${q(M.title)}!A${T.hi + 2}:${T.hi + 2}`))[0] || []) : []; } catch (e) { console.error('[project sheets] row look', e.message); }
          const fit = (c, v) => {
            const o = listOf(model[c]); if (!o || !v) return v;
            const k = teamLeads.projectsIn(v);
            return o.find((x) => x === v) || o.find((x) => key(x) === key(v)) || (c === T.col.project && k.length === 1 && o.find((x) => { const y = teamLeads.projectsIn(x); return y.length === 1 && y[0] === k[0]; })) || v;
          };
          const width = Math.max(model.length, ...Object.values(T.col).filter((c) => c >= 0).map((c) => c + 1));
          reqs.push({ insertDimension: { range: { sheetId: M.sheetId, dimension: 'ROWS', startIndex: T.hi + 1, endIndex: T.hi + 1 + rows.length }, inheritFromBefore: false } });
          rows.forEach((s, n) => {
            const r = new Array(width).fill(null);
            const set = (c, v) => { if (c >= 0 && v && r[c] == null) r[c] = fit(c, v); };
            set(T.col.date, ddmmyyyy(dateOfCell(s.date) || now()));
            set(T.col.client, s.name || 'NA'); set(T.col.phone, s.phoneRaw || s.phone);
            set(T.col.source, s.source); set(T.col.project, s.project);
            if (kind === 'lead') {
              set(T.col.owner, s.owner);
              // the status dropdown only gets a word it has; the person's own words go to the note column
              const word = statusOf(s.status || s.feedback), o = listOf(model[T.col.status]);
              if (T.col.status >= 0 && word) { const hit = o ? o.find((x) => key(x) === key(word)) : word; if (hit) set(T.col.status, hit); }
              set(T.col.feedback, s.feedback || s.status);
            } else { set(T.col.report, report(s)); set(T.col.status, s.status); set(T.col.by, s.by); }
            const look = (v, c) => { const m = model[c] || {}; const o = v == null ? {} : cell(v); if (m.userEnteredFormat) o.userEnteredFormat = m.userEnteredFormat; if (m.dataValidation) o.dataValidation = m.dataValidation; return o; };
            reqs.push({ updateCells: { start: { sheetId: M.sheetId, rowIndex: T.hi + 1 + n, columnIndex: 0 }, rows: [{ values: r.map(look) }], fields: model.length ? 'userEnteredValue,userEnteredFormat,dataValidation' : 'userEnteredValue' } });
            placed.push({ kind, M, T, row: T.hi + 1 + n, s });
          });
        }
        try { await G.batch(p.id, reqs); }
        catch (e) {
          const m = e.message + JSON.stringify(e.response?.data || '');
          const why = /403|permission|PERMISSION_DENIED/i.test(m) ? `cannot edit the ${p.code} sheet – share it with ${serviceEmail() || 'the service account'} as an Editor` : `${p.code} sheet: ${String(e.message).slice(0, 160)}`;
          info.note = why; out.problems.push({ who: p.code, why }); info.add = 0; continue;
        }
        // read back: every new row must carry the number meant for it
        const back = G.batchGet ? await G.batchGet(p.id, want.map((t) => q(t.title))) : await Promise.all(want.map((t) => G.get(p.id, q(t.title))));
        const bad = placed.filter((x) => !phones10(((back[want.indexOf(x.M)] || [])[x.row] || [])[x.T.col.phone]).includes(x.s.phone));
        if (bad.length) {
          const why = `After copying into the ${p.code} sheet these rows do not show the expected number: ${bad.slice(0, 8).map((x) => `${x.M.title} row ${x.row + 1}`).join(', ')}. The tabs as they were are in backup ${file}; Google's version history has them too.`;
          cfg().projWrite = false; cfg().projStoppedWhy = why; cfg().projStoppedAt = now(); save();
          out.problems.push({ who: p.code, why }); await alert('stopped copying to the project sheets – a check after writing failed', why);
          break;
        }
        for (const x of placed) {
          ins[`${p.code}|${x.kind}|${x.s.phone}|${x.kind === 'visit' ? x.s.day : ''}`] = when;
          log.push([when, x.s.who, x.s.name, x.s.phoneRaw || x.s.phone, x.s.project, `${p.code} sheet › ${x.M.title}`, x.kind === 'visit' ? 'site visit copied to the project sheet' : 'lead copied to the project sheet', '', x.s.status || x.s.feedback || '', fromText(x.s)]);
          st.history.push({ at: now(), who: x.s.who, name: x.s.name, phone: x.s.phone, project: x.s.project, action: 'copied', text: `to the ${p.code} sheet (${x.M.title})` });
        }
        info.written = true;
      } catch (e) {
        const m = e.message + JSON.stringify(e.response?.data || '');
        info.note = /403|permission/i.test(m) ? `share this sheet with ${serviceEmail() || 'the service account'} as an Editor` : /404|not found/i.test(m) ? 'sheet not found – check the link' : String(e.message).slice(0, 160);
        out.problems.push({ who: p.code, why: info.note });
      }
    }
    if (log.length) {
      try { const id = targetId(); if (id) await G.append(id, q(LOG_TAB) + '!A1', log); } catch (e) { console.error('[project sheets] log tab', e.message); }
      out.written = log.length;
    }
    const keys = Object.keys(ins); for (const k of keys.slice(0, Math.max(0, keys.length - 50000))) delete ins[k];
    out.add = out.add.slice(0, 300);
    st.projPreview = out;
    return out;
  }
  function setProjSheets(text, by) {
    cfg().projSheets = String(text || '').trim().slice(0, 12000); save();
    st.history.push({ at: now(), who: by, action: 'project sheets', text: `project sheet list changed (${projList().length} sheets)` }); keep();
    return status();
  }
  function projOn(on, by) {
    if (on && !projList().length) throw Object.assign(new Error('Add the project sheets first (CODE = link, one per line)'), { status: 400 });
    Object.assign(cfg(), on ? { projWrite: true, projStoppedWhy: '', projStartedBy: by, projStartedAt: now() } : { projWrite: false, projStoppedWhy: `switched off by ${by}`, projStoppedAt: now() }); save();
    st.history.push({ at: now(), who: by, action: on ? 'started' : 'stopped', text: on ? 'copying to the project sheets switched on' : 'copying to the project sheets switched off' }); keep();
    return status();
  }

  let running = null, lastSrc = null, lastMeets = null;

  // ── each person's "Sales meeting" tab → the project-wise sheet's meetings tab ("Sales.Meetings2026") ──
  // Only new meetings (dated from the start day on) are added, newest on top under the header, in the look of the
  // team's first row. A meeting already there (same number within 3 days) is never added twice, one the team deleted
  // is not added again, and nothing there is ever changed or deleted. Backup before writing; rows checked after.
  async function meetings({ rows, write, by }) {
    const out = { at: now(), by, write, tab: '', add: [], have: 0, gone: 0, problems: [] };
    const id = targetId();
    if (!id || !rows) { st.meetPreview = out; return out; }
    const G = await g();
    const tabs = (await G.meta(id)).filter((x) => !x.hidden && MEETS_TAB.test(x.title));
    const yr = String(new Date(now()).getFullYear());
    const M = tabs.find((t) => t.title.includes(yr)) || tabs[0];
    if (!M) { out.problems.push({ who: 'meetings', why: 'no "Sales meetings" tab in the project-wise sheet' }); st.meetPreview = out; return out; }
    out.tab = M.title;
    const vals = await G.get(id, q(M.title));
    const hi = vals.findIndex((r, i) => i < 10 && r.some((v) => /^\s*date\s*$/i.test(v)));
    if (hi < 0) { out.problems.push({ who: M.title, why: 'no DATE header in its first rows' }); st.meetPreview = out; return out; }
    const h = vals[hi].map((v) => clean(v).toLowerCase()), at = (re) => h.findIndex((v) => re.test(v));
    const col = { date: at(/^date/), name: at(/client\s*name|customer/), phone: at(/client\s*number|number|mobile|phone|contact/), by: at(/taken\s*by|made\s*by/), project: at(/^project/), location: at(/location|venue/), comment: at(/^comments?$/) };
    if (col.phone < 0 || col.date < 0) { out.problems.push({ who: M.title, why: 'no date / number column' }); st.meetPreview = out; return out; }
    const dms = (d) => Date.parse(d);
    const there = (m) => vals.some((r, i) => i > hi && phones10(r[col.phone]).includes(m.phone) && (!dateOfCell(r[col.date]) || Math.abs(dms(dayKey(r[col.date])) - dms(m.day)) <= 3 * 86_400_000));
    const ins = (st.meetIns ||= {}), seen = new Set(), add = [];
    for (const m of rows.slice().sort((a, b) => (dateOfCell(b.date) || 0) - (dateOfCell(a.date) || 0))) {
      const k = `${m.phone}|${m.day}`;
      if (seen.has(k)) continue; // the same meeting in two people's sheets: once
      seen.add(k);
      if (there(m)) { out.have++; continue; }
      if (ins[k]) { out.gone++; continue; }
      if (add.length < MAX_NEW) add.push(m);
    }
    out.add = add.map((m) => ({ who: m.who, name: m.name, phone: m.phoneRaw || m.phone, project: m.project, date: m.date, by: m.by }));
    if (!write || !add.length) { st.meetPreview = out; return out; }
    const file = backup({ [M.title]: vals }, `before adding ${add.length} meetings to ${M.title}`);
    let model = [];
    try { model = G.look ? ((await G.look(id, `${q(M.title)}!A${hi + 2}:${hi + 2}`))[0] || []) : []; } catch (e) { console.error('[sheet sync] meetings look', e.message); }
    const width = Math.max(model.length, ...Object.values(col).filter((c) => c >= 0).map((c) => c + 1));
    const cell = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
    const reqs = [{ insertDimension: { range: { sheetId: M.sheetId, dimension: 'ROWS', startIndex: hi + 1, endIndex: hi + 1 + add.length }, inheritFromBefore: false } }];
    add.forEach((m, n) => {
      const r = new Array(width).fill(null), set = (c, v) => { if (c >= 0 && v && r[c] == null) r[c] = v; };
      set(col.date, ddmmyyyy(dateOfCell(m.date))); set(col.name, m.name || 'NA'); set(col.phone, m.phoneRaw || m.phone);
      set(col.by, m.by || m.who); set(col.project, m.project); set(col.location, m.summary);
      set(col.comment, [m.status, m.response && `Response: ${m.response}`].filter(Boolean).join('\n\n') || (col.location < 0 ? m.summary : ''));
      const look = (v, c) => { const x = model[c] || {}; const o = v == null ? {} : cell(v); if (x.userEnteredFormat) o.userEnteredFormat = x.userEnteredFormat; if (x.dataValidation) o.dataValidation = x.dataValidation; return o; };
      reqs.push({ updateCells: { start: { sheetId: M.sheetId, rowIndex: hi + 1 + n, columnIndex: 0 }, rows: [{ values: r.map(look) }], fields: model.length ? 'userEnteredValue,userEnteredFormat,dataValidation' : 'userEnteredValue' } });
    });
    try { await G.batch(id, reqs); }
    catch (e) { out.problems.push({ who: M.title, why: /403|permission/i.test(e.message + JSON.stringify(e.response?.data || '')) ? `cannot edit the project-wise sheet – share it with ${serviceEmail() || 'the service account'} as an Editor` : String(e.message).slice(0, 160) }); st.meetPreview = out; return out; }
    const back = await G.get(id, q(M.title));
    const bad = add.filter((m, n) => !phones10((back[hi + 1 + n] || [])[col.phone]).includes(m.phone));
    if (bad.length) { const why = `After adding meetings to ${M.title} some rows do not show the expected number. The tab as it was is in backup ${file}; Google's version history has it too.`; out.problems.push({ who: M.title, why }); await alert('a check after adding meetings failed', why); }
    const when = stamp(now()), log = [];
    for (const m of add) {
      ins[`${m.phone}|${m.day}`] = when;
      log.push([when, m.who, m.name, m.phoneRaw || m.phone, m.project, M.title, 'new sales meeting', '', m.response || m.summary || '', `${m.who} › Sales meeting`]);
      st.history.push({ at: now(), who: m.who, name: m.name, phone: m.phone, project: m.project, action: 'meeting added', text: `added to ${M.title}` });
    }
    try { await G.append(id, q(LOG_TAB) + '!A1', log); } catch (e) { console.error('[sheet sync] log tab', e.message); }
    out.written = add.length;
    st.meetPreview = out;
    return out;
  }
  // only: 'all' = fill the All Leads tab and touch nothing else
  async function run({ write = Boolean(cfg().write), older = 0, by = 'auto', only = '', reread = true } = {}) {
    const justAll = only === 'all';
    if (running) return running;
    const body = async () => {
      const id = targetId();
      if (!id) throw new Error('No project-wise leads sheet connected (All leads → Connect the leads sheet)');
      const G = await g();
      const { src, problems, meets } = await readPeople(justAll);
      lastSrc = src; lastMeets = meets;
      const halt = justAll ? stopAll : stopWriting;
      const meta = await G.meta(id);
      const metaOf = (t) => meta.find((x) => same(x.title, t));
      // the tabs this run may touch, read fresh
      const want = new Map();
      for (const s of src) if (s.kind === 'all' ? fromOk(s) : s.project || s.kind === 'lead') for (const t of targetsOf(s)) want.set(t.tab, t.kind);
      if (justAll) want.set(ALL, 'lead'); else if (!want.size) want.set(ENQ, 'lead');
      const TT = new Map(), raw = {};
      const found = [...want.keys()].filter((t) => metaOf(t));
      for (let i = 0; i < found.length; i += 8) {
        const part = found.slice(i, i + 8);
        const vals = G.batchGet ? await G.batchGet(id, part.map((t) => q(metaOf(t).title))) : await Promise.all(part.map((t) => G.get(id, q(metaOf(t).title))));
        part.forEach((t, k) => { raw[t] = vals[k] || []; });
      }
      for (const [t, kind] of want) {
        const m = metaOf(t);
        if (!m) { TT.set(t, { error: `tab "${t}" not found in the project-wise sheet` }); continue; }
        TT.set(t, { ...readTarget(m.title, kind, raw[t]), sheetId: m.sheetId, cols: m.gridProperties?.columnCount || 0 });
      }
      if (TT.get(ENQ)?.error) { if (write) { stopWriting(TT.get(ENQ).error); await alert('stopped – the Enquiry tab looks different', TT.get(ENQ).error); } throw new Error(TT.get(ENQ).error); }
      if (justAll && TT.get(ALL)?.error) throw new Error(TT.get(ALL).error);
      const P = plan(TT, src, { older });
      const noteAll = (error = '') => { st.lastAll = { at: now(), by, add: error ? 0 : P.add.filter((s) => s.kind === 'all').length, upd: error ? 0 : P.upd.filter((s) => s.kind === 'all').length, left: P.olderMissing.filter((s) => s.kind === 'all').length, problems: problems.map((x) => ({ who: x.who, why: x.why })), error }; };
      const result = { at: now(), by, write, only, people: justAll ? people().filter((p) => p.sheetId).length : chosen().length, rows: src.length, add: P.add.length, upd: P.upd.length, olderMissing: P.olderMissing.length, skipped: P.skipped.length, problems, written: false };
      const slim = (x) => ({ who: x.who, name: x.name, phone: x.phone, phoneRaw: x.phoneRaw, project: x.project, kind: x.kind, target: x.target, status: x.status, field: x.field, old: x.old, value: x.value, why: x.why, date: x.date });
      if (!justAll) st.preview = { at: now(), add: P.add.slice(0, 300).map(slim), upd: P.upd.slice(0, 300).map(slim), olderMissing: P.olderMissing.slice(0, 300).map(slim), olderTotal: P.olderMissing.length, skipped: P.skipped.slice(0, 200).map(slim), gone: P.gone.slice(0, 200).map(slim), problems, tooOld: P.tooOld, from: P.from, allFrom: P.allFrom };
      if (problems.some((p) => p.error)) await alert('some personal sheets could not be read', problems.filter((p) => p.error).map((p) => `${p.who}: ${p.why}`).join('\n'));
      const remember = () => {
        for (const s of src) { const k = s.uid + '|' + s.key; const prev = st.seen[k]; st.seen[k] = { ...(prev || {}), uid: s.uid, who: s.who, project: s.project, f: { status: s.status, feedback: s.feedback }, at: prev?.at || now(), fresh: prev ? prev.fresh : Boolean(st.baselineAt) }; }
        for (const x of P.gone) {
          if (x.id) { if (st.seen[x.id]) st.seen[x.id].goneNoted = true; }
          else { const k = x.uid + '|' + x.key; if (st.seen[k]) (st.seen[k].missing ||= {})[x.target] = true; }
          st.history.push({ at: now(), who: x.who, phone: x.phone, project: x.project, action: 'noted', text: x.why });
        }
      };
      if (!write || (!P.add.length && !P.upd.length)) {
        if (write) { remember(); noteAll(); result.statuses = await fillStatus(G, id, TT); await latestFirst(G, id, TT); }
        st.runs.push(result); if (!justAll) st.lastRun = result; if (write && !justAll && !problems.some((p) => p.error)) st.lastError = null; keep();
        return result;
      }
      if (P.upd.length > MAX_UPDATES) {
        const why = `${P.upd.length} updates in one run (limit ${MAX_UPDATES}) – nothing written. Check Sheet sync, then press Start again.`;
        halt(why); noteAll(why); await alert('stopped – too many changes at once', why);
        result.error = why; st.runs.push(result); keep(); return result;
      }
      // 1. backup of every tab about to change
      const touched = [...new Set([...P.add, ...P.upd].map((x) => x.target))];
      const file = backup(Object.fromEntries(touched.map((t) => [t, raw[t]])), `before ${P.add.length} new rows, ${P.upd.length} updates in ${touched.join(', ')}`);
      // 2. one atomic request: per tab – sync column headers (once), new rows under the header, sync cells of edited rows
      const reqs = [], when = stamp(now()), placed = [];
      const cell = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
      for (const t of touched) {
        const T = TT.get(t), sid = T.sheetId;
        const adds = P.add.filter((x) => x.target === t).sort((a, b) => (dateOfCell(b.date) || 0) - (dateOfCell(a.date) || 0));
        const ups = P.upd.filter((x) => x.target === t);
        let w = T.width;
        const syncCol = SYNC_COLS.map((h, k) => (T.sync[k] >= 0 ? T.sync[k] : w++));
        const need = Math.max(...syncCol) + 1;
        if (need > T.cols) reqs.push({ appendDimension: { sheetId: sid, dimension: 'COLUMNS', length: need - T.cols } });
        const put = (row, c, vals) => reqs.push({ updateCells: { start: { sheetId: sid, rowIndex: row, columnIndex: c }, rows: [{ values: vals.map(cell) }], fields: 'userEnteredValue' } });
        SYNC_COLS.forEach((h, k) => { if (T.sync[k] < 0) put(T.hi, syncCol[k], [h]); });
        const n = adds.length;
        // the team's own first row: its look (colours, fonts, bold dates, dropdown chips) is copied onto new rows,
        // and its dropdown lists say how a value must be spelt
        const first = T.rows.findIndex((r, i) => i > T.hi && r.some((v) => v));
        const model = teamRow(T) > 0 ? teamRow(T) : first;
        const opts = [];
        let modelCells = null; // format + dropdown of each cell of the team's row, put on the new rows (works with filters on)
        const listOf = (v) => (v?.dataValidation?.condition?.type === 'ONE_OF_LIST' ? (v.dataValidation.condition.values || []).map((x) => x.userEnteredValue) : null);
        if (model > 0) {
          try {
            for (const at of new Set([model, first])) {
              const range = `${q(T.title)}!A${at + 1}:${at + 5}`;
              const take = (r) => r.forEach((o, c) => { if (o) opts[c] = [...new Set([...(opts[c] || []), ...o])]; });
              if (G.look) { const rows = await G.look(id, range); modelCells ||= rows[0] || []; for (const r of rows) take(r.map(listOf)); }
              else if (G.dropdowns) for (const r of await G.dropdowns(id, range)) take(r);
            }
          } catch (e) { console.error('[sheet sync] row look', e.message); }
        }
        if (same(t, ALL) && teamRow(T) < 0 && G.look) { // All Leads has no dropdowns of its own: the Enquiry tab's lists
          try {
            const M = await enquiry(G, id, metaOf, TT), mi = M ? teamRow(M) : -1;
            if (mi > 0) for (const r of await G.look(id, `${q(M.title)}!A${mi + 1}:${mi + 1}`)) for (const k of ['owner', 'source', 'project']) { const o = listOf(r[M.col[k]]); if (o && T.col[k] >= 0) opts[T.col[k]] = [...new Set([...(opts[T.col[k]] || []), ...o])]; }
          } catch (e) { console.error('[sheet sync] row look', e.message); }
        }
        const key = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        // the dropdown's own spelling; a project by any of its names ("NAKSHATRA" → GGOVI)
        const byCode = (o, v) => { const k = teamLeads.projectsIn(v); return k.length === 1 ? o.find((x) => { const y = teamLeads.projectsIn(x); return y.length === 1 && y[0] === k[0]; }) : null; };
        const fit = (c, v) => { const o = opts[c]; if (!o || !v) return v; return o.find((x) => x === v) || o.find((x) => key(x) === key(v)) || (c === T.col.project && byCode(o, v)) || v; };
        if (n) {
          reqs.push({ insertDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: T.hi + 1, endIndex: T.hi + 1 + n }, inheritFromBefore: false } });
          T.fit = fit;
          adds.forEach((s, k) => {
            const r = new Array(need).fill(null);
            const set = (c, v) => { if (c >= 0 && v && r[c] == null) r[c] = T.fit(c, v); };
            set(T.col.date, ddmmyyyy(dateOfCell(s.date) || now())); // one way of writing dates: 16.12.2026
            set(T.col.client, s.name || 'NA'); set(T.col.phone, s.phoneRaw || s.phone); if (T.also >= 0) set(T.also, s.phoneRaw || s.phone);
            set(T.col.source, s.source); set(T.col.project, s.project);
            // "Status" written as a sentence is a comment: it goes to Feedback / Comments, not into the status dropdown
            if (T.kind === 'pot') { set(T.col.owner, s.owner); set(T.col.status, [s.status, s.feedback].filter(Boolean).join(' – ')); }
            else if (T.kind === 'lead') {
              // Present Status: fillStatus, from the feedback. Their Status note → Comments / Feedback, like the team does
              set(T.col.owner, s.owner);
              set(T.col.feedback, s.status || s.feedback);
            }
            else { set(T.col.report, report(s)); set(T.col.status, s.status); set(T.col.by, s.by); } // "Visit made by" → the visit-taker column
            set(syncCol[0], s.status); set(syncCol[1], s.feedback); set(syncCol[2], fromText(s)); set(syncCol[3], when);
            const look = (v, c) => { const m = (modelCells && c < T.width && modelCells[c]) || {}; const o = v == null ? {} : cell(v); if (m.userEnteredFormat) o.userEnteredFormat = m.userEnteredFormat; if (m.dataValidation) o.dataValidation = m.dataValidation; return o; };
            reqs.push({ updateCells: { start: { sheetId: sid, rowIndex: T.hi + 1 + k, columnIndex: 0 }, rows: [{ values: r.map(look) }], fields: modelCells ? 'userEnteredValue,userEnteredFormat,dataValidation' : 'userEnteredValue' } });
            placed.push({ t, row: T.hi + 1 + k, phone: s.phone, isNew: true });
          });
        }
        const at = (i) => (i > T.hi ? i + n : i);
        for (const u of ups) {
          const own = { by: T.col.by, project: T.col.project, name: T.col.client }[u.field];
          if (own != null) put(at(u.i), own, [fit(own, u.value)]);
          else if (u.field !== 'note') put(at(u.i), syncCol[u.field === 'status' ? 0 : 1], [u.value]);
          put(at(u.i), syncCol[2], [fromText(u), when]);
          placed.push({ t, row: at(u.i), phone: u.phone });
        }
        // the note column (Feedback / Comments, Current Status, visit STATUS) follows a new note only while it is empty
        // or still holds exactly what the sync wrote there – text the team typed is never replaced
        const noteCol = T.kind === 'lead' ? T.col.feedback : T.col.status;
        const noteOf = (st, fb) => (T.kind === 'pot' ? [st, fb].filter(Boolean).join(' – ') : T.kind === 'lead' ? st || fb : st);
        if (noteCol >= 0) for (const i of new Set(ups.map((u) => u.i))) {
          const u = ups.find((x) => x.i === i), row = T.rows[i] || [];
          const now = clean(row[noteCol]), was = noteOf(clean(row[syncCol[0]]), clean(row[syncCol[1]]));
          const next = noteOf(u.status, u.feedback);
          if (next && next !== now && (!now || now === clean(was))) put(at(i), noteCol, [fit(noteCol, next)]);
        }
      }
      try { await G.batch(id, reqs); }
      catch (e) {
        const why = /403|permission|PERMISSION_DENIED/i.test(e.message + JSON.stringify(e.response?.data || '')) ? `The dashboard cannot edit the project-wise sheet. Share it with ${serviceEmail() || 'the service account'} as an Editor.` : String(e.message).slice(0, 200);
        halt(why); noteAll(why); await alert('stopped – could not write to the sheet', why); throw new Error(why);
      }
      // 3. read back: every written row must carry the number we meant
      const bad = [], now2 = new Map();
      const back = G.batchGet ? await G.batchGet(id, touched.map((t) => q(TT.get(t).title))) : await Promise.all(touched.map((t) => G.get(id, q(TT.get(t).title))));
      for (const [ti, t] of touched.entries()) {
        const A = readTarget(TT.get(t).title, TT.get(t).kind, back[ti]);
        if (A.error) { bad.push(A.error); continue; }
        now2.set(t, Object.assign(A, { sheetId: TT.get(t).sheetId }));
        for (const p of placed.filter((x) => x.t === t)) if (!phones10(A.rows[p.row]?.[A.col.phone]).includes(p.phone)) bad.push(`${t} row ${p.row + 1} (${p.phone})`);
      }
      if (bad.length) {
        const why = `After writing, these rows do not show the expected number: ${bad.slice(0, 10).join(', ')}. The tabs as they were are saved in backup ${file}; Google Sheets version history also has them.`;
        halt(why); await alert('stopped – a check after writing failed', why);
      }
      else { const all = new Map([...TT, ...now2]); await paint(G, id, metaOf, now2, placed); result.statuses = await fillStatus(G, id, all); await latestFirst(G, id, all); }
      // 4. history: in the sheet's "CRM Sync Log" tab and in the dashboard
      const log = [...P.add.map((s) => [when, s.who, s.name, s.phoneRaw || s.phone, s.project, s.target, s.kind === 'visit' ? 'new site visit' : s.kind === 'pot' ? 'new potential lead' : 'new lead', '', s.status || s.feedback || '', fromText(s)]),
        ...P.upd.map((u) => [when, u.who, u.name, u.phoneRaw || u.phone, u.project, u.target, u.field, u.old, u.value, fromText(u)])];
      try {
        if (!meta.some((s) => s.title === LOG_TAB)) {
          await G.batch(id, [{ addSheet: { properties: { title: LOG_TAB } } }]);
          await G.append(id, q(LOG_TAB) + '!A1', [['When', 'Sales person', 'Client', 'Number', 'Project', 'Tab', 'Change', 'Earlier value', 'New value', 'From']]);
        }
        await G.append(id, q(LOG_TAB) + '!A1', log);
      } catch (e) { console.error('[sheet sync] log tab', e.message); }
      for (const s of P.add) st.history.push({ at: now(), who: s.who, name: s.name, phone: s.phone, project: s.project, action: s.kind === 'visit' ? 'site visit added' : s.kind === 'pot' ? 'potential lead added' : 'added', text: `added to ${s.target}` });
      for (const u of P.upd) st.history.push({ at: now(), who: u.who, name: u.name, phone: u.phone, project: u.project, action: `${u.field} (${u.target})`, old: u.old, text: u.value });
      remember();
      for (const s of P.add) { const k = s.uid + '|' + s.key; if (st.seen[k]) (st.seen[k].ins ||= {})[s.target] = true; }
      Object.assign(result, { written: true, backup: file, tabs: touched, checkFailed: bad.length > 0 });
      noteAll();
      st.runs.push(result); if (!justAll) st.lastRun = result; if (!bad.length && !justAll) st.lastError = null; keep();
      if (reread) leadsData.sync({ fresh: true }).catch(() => {}); // the CRM shows it straight away (in the worker: the hub does it)
      return result;
    };
    running = (async () => {
      const r = await body();
      // then each project's own sheet gets the same leads and visits (never stops the main sync)
      if (!justAll && r && !r.error && !r.checkFailed && lastSrc) {
        try { r.proj = await mirror({ src: lastSrc, write, by }); }
        catch (e) { console.error('[project sheets]', e.message); st.projPreview = { ...(st.projPreview || {}), at: now(), error: String(e.message).slice(0, 200) }; }
        keep();
      }
      if (!justAll && r && !r.error && !r.checkFailed && lastMeets) {
        try { r.meet = await meetings({ rows: lastMeets, write, by }); }
        catch (e) { console.error('[sheet sync] meetings', e.message); st.meetPreview = { at: now(), error: String(e.message).slice(0, 200) }; }
        keep();
      }
      return r;
    })().finally(() => { running = null; lastSrc = null; lastMeets = null; });
    return running;
  }

  // admin: start – the personal sheets as they are now are the baseline; from now on new leads and edits are written
  async function startWriting(by) {
    if (!st.baselineAt) {
      const r = await run({ write: false, by });
      if (r.problems.some((p) => p.error)) throw Object.assign(new Error('Some personal sheets could not be read – fix them first: ' + r.problems.filter((p) => p.error).map((p) => p.who).join(', ')), { status: 400 });
      const { src } = await readPeople();
      for (const s of src) st.seen[s.uid + '|' + s.key] = { ...(st.seen[s.uid + '|' + s.key] || {}), uid: s.uid, who: s.who, project: s.project, f: { status: s.status, feedback: s.feedback }, at: now() };
      st.baselineAt = now();
    }
    Object.assign(cfg(), { allOn: true, allWhy: '', write: true, startedBy: by, startedAt: now(), stoppedWhy: '' }); save();
    st.history.push({ at: now(), who: by, action: 'started', text: 'automatic updates switched on' }); keep();
    return status();
  }
  // fill the All Leads tab now (all of it, in lots of MAX_ALL), and keep it filled every 15 minutes
  async function fillAll(by) {
    cfg().allOn = true; cfg().allWhy = ''; save();
    let n = 0;
    for (let k = 0; k < 10; k++) {
      while (running) await running.catch(() => {});
      const r = await run({ write: true, by, only: 'all', reread: false }); // the caller reads the sheet once, at the end
      n += r.written ? r.add : 0;
      if (r.error || r.checkFailed || !r.olderMissing) break;
    }
    return { ...allStatus(), added: n };
  }
  const allStatus = () => ({ on: allOn(), why: cfg().allWhy || '', from: allFrom(), last: st.lastAll || null, people: people().map((p) => ({ name: p.name, linked: Boolean(p.sheetId) })) });
  function stop(by) { stopAll(`switched off by ${by}`); stopWriting(`switched off by ${by}`); st.history.push({ at: now(), who: by, action: 'stopped', text: 'automatic updates switched off' }); keep(); return status(); }
  async function addOlder(by, count) {
    if (!cfg().write) throw Object.assign(new Error('Start the automatic updates first'), { status: 400 });
    return run({ write: true, older: Math.max(1, Math.min(MAX_NEW, Number(count) || MAX_NEW)), by });
  }
  function setTabs(text, by) {
    const t = String(text || '').trim();
    cfg().tabs = t && t !== DEFAULT_TABS ? t.slice(0, 8000) : ''; save();
    st.history.push({ at: now(), who: by, action: 'project tabs', text: 'project → tab list changed' }); keep();
    return status();
  }

  // the runs that added rows, from the "CRM Sync Log" tab (one read)
  async function runs() {
    const id = targetId(); if (!id) return [];
    const G = await g();
    if (!(await G.meta(id)).some((x) => x.title === LOG_TAB)) return [];
    const log = await G.get(id, q(LOG_TAB));
    const H = (log[0] || []).map(clean), c = (n) => H.indexOf(n);
    const m = new Map();
    for (const r of log.slice(1)) {
      const w = clean(r[c('When')]), ch = clean(r[c('Change')]);
      if (!w) continue;
      const e = m.get(w) || { when: w, added: 0, undone: false, people: new Set(), tabs: new Set() };
      if (/^new /.test(ch)) { e.added++; e.people.add(clean(r[c('Sales person')])); e.tabs.add(clean(r[c('Tab')])); }
      if (/^removed \(undo of /.test(ch)) { const u = m.get(ch.replace(/^removed \(undo of |\)$/g, '')); if (u) u.undone = true; }
      m.set(w, e);
    }
    return [...m.values()].filter((e) => e.added).reverse().slice(0, 30).map((e) => ({ ...e, people: [...e.people], tabs: [...e.tabs] }));
  }
  async function undo(when, by) {
    when = clean(when);
    const id = targetId();
    const G = await g();
    const meta = await G.meta(id);
    const metaOf = (t) => meta.find((x) => same(x.title, t));
    const log = await G.get(id, q(LOG_TAB));
    const H = (log[0] || []).map(clean), c = (n) => H.indexOf(n);
    const mine = log.slice(1).filter((r) => clean(r[c('When')]) === when && /^new /.test(clean(r[c('Change')])));
    if (!mine.length) throw Object.assign(new Error(`No rows were added by the sync at ${when}`), { status: 400 });
    const byTab = new Map();
    for (const r of mine) { const t = clean(r[c('Tab')]); if (!byTab.has(t)) byTab.set(t, new Set()); for (const p of phones10(r[c('Number')])) byTab.get(t).add(p); }
    const tabs = [...byTab.keys()].filter((t) => metaOf(t));
    const vals = G.batchGet ? await G.batchGet(id, tabs.map((t) => q(metaOf(t).title))) : await Promise.all(tabs.map((t) => G.get(id, q(metaOf(t).title))));
    const del = [], raw = {}, notes = [];
    tabs.forEach((t, k) => {
      const kind = same(t, POT) ? 'pot' : same(t, VISIT) || same(t, TUMKUR_VISIT) ? 'visit' : 'lead';
      const T = readTarget(metaOf(t).title, kind, vals[k] || []);
      if (T.error) { notes.push(T.error); return; }
      const uc = T.head.indexOf(SYNC_COLS[3]);
      if (uc < 0) return;
      raw[t] = vals[k];
      // only a row that carries this run's time stamp AND one of the numbers it added
      for (let i = T.hi + 1; i < T.rows.length; i++) if (clean(T.rows[i][uc]) === when && phones10(T.rows[i][T.col.phone]).some((p) => byTab.get(t).has(p))) del.push({ t, sid: metaOf(t).sheetId, i, phone: phones10(T.rows[i][T.col.phone])[0] });
    });
    if (!del.length) throw Object.assign(new Error('Those rows are not in the sheet any more' + (notes.length ? ' (' + notes.join('; ') + ')' : '')), { status: 400 });
    if (del.length > mine.length) throw Object.assign(new Error(`Found ${del.length} rows for ${mine.length} added – nothing removed, to be safe`), { status: 400 });
    const file = backup(raw, `before undo of ${when}: removing ${del.length} rows`);
    // bottom-up, so the row numbers do not move while deleting
    const reqs = del.slice().sort((a, b) => b.i - a.i).map((d) => ({ deleteDimension: { range: { sheetId: d.sid, dimension: 'ROWS', startIndex: d.i, endIndex: d.i + 1 } } }));
    await G.batch(id, reqs);
    for (const t of new Set(del.map((d) => d.t))) forgetAdded(t, new Set(del.filter((d) => d.t === t).map((d) => d.phone)));
    const w = stamp(now());
    try { await G.append(id, q(LOG_TAB) + '!A1', del.map((d) => [w, by, '', d.phone, '', d.t, `removed (undo of ${when})`, '', '', 'undo on the dashboard'])); } catch (e) { console.error('[sheet sync] log tab', e.message); }
    st.history.push({ at: now(), who: by, action: 'undo', text: `removed the ${del.length} rows added at ${when} (backup ${file})` }); keep();
    leadsData.sync({ fresh: true }).catch(() => {});
    const per = {}; for (const d of del) per[d.t] = (per[d.t] || 0) + 1;
    return { removed: del.length, tabs: per, backup: file };
  }

  function status() {
    return {
      all: allStatus(), write: Boolean(cfg().write), baselineAt: st.baselineAt || null, startedBy: cfg().startedBy || '', startedAt: cfg().startedAt || null, stoppedWhy: cfg().stoppedWhy || '', stoppedAt: cfg().stoppedAt || null,
      lastRun: st.lastRun || null, lastError: st.lastError || null, preview: st.preview || null, history: st.history.slice(-200).reverse(), backups: backups(),
      serviceEmail: serviceEmail(), people: people().map((p) => ({ id: p.id, name: p.name, owner: p.owner, linked: Boolean(p.sheetId), file: p.file, on: p.on })), limits: { MAX_NEW, MAX_UPDATES }, cols: SYNC_COLS, logTab: LOG_TAB, tabsText: tabsText(),
      meet: st.meetPreview || null,
      proj: { text: projText(), count: projList().length, on: Boolean(cfg().projWrite), startedBy: cfg().projStartedBy || '', startedAt: cfg().projStartedAt || null, stoppedWhy: cfg().projStoppedWhy || '', stoppedAt: cfg().projStoppedAt || null, last: st.projPreview || null },
    };
  }

  let started = false;
  function start(run) {
    if (started || !process.env.GOOGLE_SERVICE_ACCOUNT_FILE) return;
    started = true;
    const min = Math.max(10, Number(process.env.CRM_SHEETSYNC_MIN) || 15);
    const tick = () => { if (cfg().write || allOn()) (cfg().write ? run() : run({ write: true, only: 'all' })).catch((e) => { console.error('[sheet sync]', e.message); alert('a sync run failed', e.message).catch(() => {}); }); };
    setTimeout(tick, 3 * 60_000).unref?.();
    setInterval(tick, min * 60_000).unref?.();
  }
  // In the hub the long jobs run in a separate process (remote): it keeps the same state file, which is read again when it
  // is done, and tells which settings it changed (e.g. the sync stopped itself).
  let busy = 0, auto = null;
  async function far(fn, params) {
    busy++;
    try {
      const r = await remote(fn, params);
      load(); if (Object.keys(r.cfg || {}).length) { Object.assign(cfg(), r.cfg); save(); }
      if (fn !== 'fillAll' && (r.value?.written || r.value?.removed)) leadsData.sync({ fresh: true }).catch(() => {});
      return r.value;
    } catch (e) { load(); if (Object.keys(e.cfg || {}).length) { Object.assign(cfg(), e.cfg); save(); } throw e; }
    finally { busy--; }
  }
  const via = (fn, here) => (...a) => (remote && !api ? far(fn, a) : here(...a));
  const runs1 = via('run', run);
  // the same automatic run is not queued twice
  const runAny = (o = {}) => { if (!remote || api || (o.by && o.by !== 'auto')) return runs1(o); return (auto ||= runs1(o).finally(() => { auto = null; })); };
  return { fillAll: via('fillAll', fillAll), allStatus, run: runAny, startWriting: via('startWriting', startWriting), stop, addOlder: via('addOlder', addOlder), setTabs, setPeople, setProjSheets, projOn, runs, undo: via('undo', undo), status, start: () => start(runAny), busy: () => busy > 0 || Boolean(running), setApi: (a) => { api = a; }, _state: () => st };
}

module.exports = { create, readPersonalTab, phones10, SYNC_COLS, DEFAULT_TABS };
