// Govianu re-approach: enquiries of the last few months (the "Enquiry" tab of the projects sheet, GOV_REACH_SOURCE_ID)
// are messaged again on WhatsApp from the Govianu number, with what they asked about last time. Their status is kept
// in a separate Google Sheet (GOV_REACH_SHEET_ID): queued → sent → delivered / read → replied → potential (given to a
// Sales person, and then on the employee dashboard) → called back; or not interested / opted out.
// The Govianu assistant answers their replies with their earlier enquiry in mind (lib/ai.js). Nothing is sent until
// someone presses Start in the employee dashboard; then at most perDay a day, spread over office hours.
const fs = require('fs');
const { db, save, now, normPhone, logActivity } = require('./store');
const myop = require('./myop');

const TAB = 'Re-approach', SUMMARY = 'Re-approach Summary', PROJECTS = 'Re-approach Project names'; // unique names: this may share a file with other tabs
const TEMPLATE_NAME = 'govianu_reconnect_v1';
const TEXT = 'Hello {{name}}, greetings from Govianu Wealth Management, Bengaluru. Some time ago you had enquired with us about {{interest}}. Are you still looking? We have new options and offers that may suit you.\n\nJust reply here and we will share the latest details, or reply STOP if you would rather not hear from us.';
const TEMPLATE = {
  name: TEMPLATE_NAME, language: 'en', category: 'marketing', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: TEXT, example: { name: 'Ravi', interest: 'a 3BHK in Govianu Nakshatra' } }],
};
// project codes in the sheet → how we name them to the customer (the team can add more in the Projects tab)
const PROJECT_NAMES = {
  GAG: 'Govianu Ace Grand, Yeshwanthpur', GGOVI: 'Govianu Nakshatra', GJA: 'Govianu Jodidhar Atlantis, Sahakaranagar',
  GGL: 'Govianu Gurikar Luxuria, Mysuru', GRAJ: 'our Rajajinagar project', GCHIK: 'our Chikkamagaluru estate project',
  GYEL: 'our Yelahanka project', GGOK: 'Govianu Gokulam',
};
const SKIP_STATUS = /not\s*interested|\bdnd\b|do not (call|disturb)|wrong\s*(no|number)|invalid|booked|already (bought|purchased)|purchased|spam/i;

const st = () => (db.govReach ||= { settings: { on: false, perDay: 100, months: 6 }, rows: {}, day: { date: '', n: 0 }, sync: {} });
const settings = () => st().settings;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const istMin = () => { const p = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }).split(':'); return (+p[0] % 24) * 60 + +p[1]; };
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const isReach = (lead) => Boolean(lead && lead.govReach);
// not given to anyone yet: the sheet only – no dashboard list, no alerts (they come once they look like a buyer)
const quiet = (lead) => Boolean(isReach(lead) && !lead.salesId && !lead.govMissedAt);

// ── Google Sheets (the service account; replaced in tests) ──
let api = null;
async function sheets(id) {
  if (api) return api(id);
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw new Error('GOOGLE_SERVICE_ACCOUNT_FILE is not set in the hub .env');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }).getClient();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
  return {
    titles: async () => ((await c.request({ url: base + '?fields=sheets.properties.title' })).data.sheets || []).map((s) => s.properties.title),
    addTab: (title) => c.request({ url: base + ':batchUpdate', method: 'POST', data: { requests: [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }] } }),
    get: async (range) => (await c.request({ url: `${base}/values/${encodeURIComponent(range)}` })).data.values || [],
    clear: (range) => c.request({ url: `${base}/values/${encodeURIComponent(range)}:clear`, method: 'POST', data: {} }),
    update: (range, values) => c.request({ url: `${base}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, method: 'PUT', data: { values } }),
    batch: (requests) => c.request({ url: base + ':batchUpdate', method: 'POST', data: { requests } }),
    meta: async (fields, ranges = []) => (await c.request({ url: `${base}?fields=${encodeURIComponent(fields)}${ranges.map((r) => '&ranges=' + encodeURIComponent(r)).join('')}` })).data,
  };
}
const sourceId = () => String(process.env.GOV_REACH_SOURCE_ID || '').trim();
const sheetId = () => String(process.env.GOV_REACH_SHEET_ID || '').trim();
const serviceEmail = () => { try { return JSON.parse(fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8')).client_email || ''; } catch { return ''; } };

// ── reading the Enquiry tab ──
function parseDate(v) {
  const m = String(v || '').match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!m) return 0;
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  const t = Date.parse(`${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}T12:00:00+05:30`);
  return Number.isFinite(t) ? t : 0;
}
const phoneIn = (cells) => { for (const c of cells) { const p = normPhone(String(c || '').replace(/[^\d+]/g, '')); if (p) return p; } return ''; };
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const personName = (s) => { const n = clean(s).replace(/\(\d+\)|^(mr|mrs|ms|dr)\.?\s+/gi, '').trim(); return /^(na|n\/a|not mentioned|unknown|-|\.)$/i.test(n) || !/[a-z]/i.test(n) ? '' : n; };

function columns(head) {
  const h = head.map((x) => clean(x).toLowerCase());
  const find = (re, from = 0) => h.findIndex((x, i) => i >= from && re.test(x));
  const status1 = find(/present status/);
  return {
    date: find(/^date/), owner: find(/lead owner/), name: find(/client name/), phone: find(/^number|^phone|mobile/), source: find(/^source/), project: find(/^projects?$/),
    status: status1, status2: status1 >= 0 ? find(/present status/, status1 + 1) : -1,
    notes: h.map((x, i) => (/feedback|update as on|new remarks|^notes?$|^f1$|^remarks?/.test(x) ? i : -1)).filter((i) => i >= 0),
  };
}

// one entry per phone, from rows of the last `months` months; newest first
function pick(rows, { months = 6, dnd = new Set(), staff = new Set() } = {}) {
  const col = columns(rows[0] || []);
  const since = now() - months * 30.44 * 86_400_000;
  const by = new Map(), skipped = { old: 0, noPhone: 0, dnd: 0, notInterested: 0, staff: 0 };
  for (const r of rows.slice(1)) {
    const at = parseDate(r[col.date]);
    if (!at || at < since) { skipped.old++; continue; }
    const phone = phoneIn([r[col.phone], ...r]);
    if (!phone) { skipped.noPhone++; continue; }
    const status = clean(r[col.status2]) || clean(r[col.status]);
    const notes = col.notes.map((i) => clean(r[i])).filter(Boolean).join(' / ');
    const e = by.get(phone) || { phone, rows: [] };
    e.rows.push({ at, owner: clean(r[col.owner]), name: personName(r[col.name]), source: clean(r[col.source]), project: clean(r[col.project]).toUpperCase(), status, notes });
    by.set(phone, e);
  }
  const out = [];
  for (const e of by.values()) {
    e.rows.sort((a, b) => b.at - a.at);
    const last = e.rows[0];
    if (dnd.has(e.phone)) { skipped.dnd++; continue; }
    if (staff.has(e.phone)) { skipped.staff++; continue; }
    if (SKIP_STATUS.test(last.status) || /\bdnd\b|wrong number|do not call/i.test(last.notes)) { skipped.notInterested++; continue; }
    const projects = [...new Set(e.rows.map((x) => x.project).filter(Boolean).flatMap((p) => p.split(/[\s/\\,&]+/)).filter((p) => /^G[A-Z0-9-]{1,10}$/.test(p) || /^[A-Z]{2,8}$/.test(p)))];
    out.push({
      phone: e.phone, name: e.rows.map((x) => x.name).find(Boolean) || '', at: last.at, owner: last.owner, source: last.source, projects, status: last.status,
      context: e.rows.slice(0, 4).map((x) => `${new Date(x.at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}${x.owner ? ' (' + x.owner + ')' : ''}${x.project ? ' [' + x.project + ']' : ''}${x.status ? ' ' + x.status : ''}: ${x.notes || '–'}`).join('\n').slice(0, 1500),
    });
  }
  out.sort((a, b) => b.at - a.at);
  return { leads: out, skipped };
}

// what they asked about, in words: "a 3BHK in Govianu Nakshatra", "a joint venture for your land", "our projects"
function interestOf(r, names = PROJECT_NAMES) {
  if (/\bjv\b|joint venture/i.test(r.status) || /\bjv\b|joint venture/i.test(r.context.split('\n')[0] || '')) return 'a joint venture for your land';
  const proj = r.projects.map((p) => names[p] || names[p.replace(/[^A-Z0-9]/g, '')]).find(Boolean);
  const bhk = (r.context.match(/(\d(?:\.5)?)\s*bhk/i) || [])[1];
  if (proj) return `${bhk ? 'a ' + bhk + 'BHK in ' : ''}${proj}`;
  return bhk ? `a ${bhk}BHK home in one of our projects` : 'a home in one of our projects';
}
const firstName = (n) => { const f = String(n || '').trim().split(/\s+/)[0]; return f && /^[A-Za-z][A-Za-z.]{1,20}$/.test(f) ? f[0].toUpperCase() + f.slice(1).toLowerCase() : 'there'; };

async function projectNames() {
  const names = { ...PROJECT_NAMES };
  if (!sheetId()) return names;
  try { for (const [code, name] of (await (await sheets(sheetId())).get(`${PROJECTS}!A2:B300`))) if (clean(code) && clean(name)) names[clean(code).toUpperCase()] = clean(name); } catch { /* tab not there yet */ }
  return names;
}

// Read the Enquiry tab (and the DND Sheet tab) and add new leads to the re-approach list (existing rows keep their status)
async function importLeads() {
  if (!sourceId()) throw new Error('Set GOV_REACH_SOURCE_ID (the projects spreadsheet) in the hub .env');
  const src = await sheets(sourceId());
  const tab = process.env.GOV_REACH_SOURCE_TAB || 'Enquiry';
  const rows = await src.get(`'${tab}'!A1:AB`);
  const dnd = new Set();
  try { for (const r of await src.get("'DND Sheet'!A1:Z3000")) for (const c of r) { const p = normPhone(String(c || '').replace(/[^\d+]/g, '')); if (p) dnd.add(p); } } catch { /* no DND tab */ }
  const staff = new Set([...(db.employees || []).map((e) => normPhone(e.phone)), ...(() => { try { return require('./crm').db.users.flatMap((u) => [u.phone, ...(u.phones || [])].map(normPhone)); } catch { return []; } })()].filter(Boolean));
  const { leads, skipped } = pick(rows, { months: settings().months, dnd, staff });
  const names = await projectNames();
  const s = st();
  let added = 0, busy = 0;
  for (const r of leads) {
    const lead = db.leads[r.phone];
    if (s.rows[r.phone]) { Object.assign(s.rows[r.phone], { context: r.context, projects: r.projects, enquiryAt: r.at, interest: interestOf(r, names) }); continue; }
    // someone we are already talking to (any business) or who asked us to stop: not re-approached
    if (lead && (lead.optedOut || lead.dnd || Math.max(lead.lastInboundAt || 0, lead.lastOutboundAt || 0) > now() - 30 * 86_400_000)) { busy++; continue; }
    s.rows[r.phone] = { phone: r.phone, name: r.name, enquiryAt: r.at, owner: r.owner, source: r.source, projects: r.projects, earlierStatus: r.status, context: r.context, interest: interestOf(r, names), status: 'queued', addedAt: now() };
    added++;
  }
  s.importedAt = now();
  s.lastImport = { added, busy, found: leads.length, ...skipped };
  save();
  return s.lastImport;
}

// ── sending ──
async function templateStatus() {
  if (myop.DRY_RUN) return 'approved';
  const list = await myop.listTemplates(myop.sendKey('govianu')).catch(() => null);
  return list ? String(list.find((t) => t.name === TEMPLATE_NAME)?.status || 'not created').toLowerCase() : 'unknown';
}
async function createTemplate() {
  try { await myop.createTemplate(TEMPLATE, 'govianu'); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
  return { name: TEMPLATE_NAME, status: await templateStatus() };
}
const OFFICE = () => { const m = istMin(); return m >= 10 * 60 && m < 19 * 60; };
let tplOk = { at: 0, ok: false };
async function sendTick() {
  const s = st(), set = settings();
  if (!set.on || !OFFICE() || !myop.configured()) return null;
  if (s.day.date !== today()) s.day = { date: today(), n: 0 };
  if (s.day.n >= set.perDay) return null;
  const gap = Math.floor((9 * 60 * 60_000) / Math.max(1, set.perDay)); // spread over the 9 office hours
  if (now() - (s.lastSentAt || 0) < gap) return null;
  if (now() - tplOk.at > 15 * 60_000) tplOk = { at: now(), ok: (await templateStatus()) === 'approved' };
  if (!tplOk.ok) return null;
  const r = Object.values(s.rows).filter((x) => x.status === 'queued').sort((a, b) => b.enquiryAt - a.enquiryAt)[0];
  if (!r) return null;
  return sendOne(r);
}
async function sendOne(r) {
  const s = st(), engine = require('./engine'), gov = require('./govianu');
  let lead = db.leads[r.phone];
  if (lead && (lead.optedOut || lead.dnd)) { r.status = 'skipped: opted out'; save(); return r; }
  if (!lead) lead = require('./leads').upsertLead(r.phone, { name: r.name, source: 'Re-approach' }, { brand: gov.BRAND }).lead;
  else if (lead.brand !== gov.BRAND) gov.setActive(lead, true);
  Object.assign(lead, { govReach: true, govEver: true, reachContext: r.context, reachInterest: r.interest, reachEnquiryAt: r.enquiryAt });
  if (!lead.name && r.name) lead.name = r.name;
  const name = firstName(lead.name || r.name);
  try {
    await engine.hubSend(null, r.phone, { template: TEMPLATE_NAME, templateBody: { name, interest: r.interest }, shownText: TEXT.replace('{{name}}', name).replace('{{interest}}', r.interest), by: 'campaign' });
    Object.assign(r, { status: 'sent', sentAt: now() });
    s.lastSentAt = now(); s.day.n++;
    logActivity(null, 'campaign', lead, `Re-approach WhatsApp sent (enquired ${new Date(r.enquiryAt).toLocaleDateString('en-IN')} about ${r.interest})`);
  } catch (e) {
    Object.assign(r, { status: 'failed', error: String(e.message).slice(0, 120) });
    s.lastSentAt = now();
    // WhatsApp limiting the number: stop and say so
    if (/limit|quality|spam|blocked|131048|131056|368/i.test(e.message)) Object.assign(settings(), { on: false, pausedReason: 'WhatsApp limited the Govianu number: ' + String(e.message).slice(0, 100) });
  }
  save();
  return r;
}

// ── status of each row (from the chat, the AI and the calls) ──
function statusOf(r) {
  const lead = db.leads[r.phone];
  if (!lead || !r.sentAt) return { text: r.status === 'failed' ? 'Failed: ' + (r.error || '') : r.status.startsWith('skipped') ? 'Skipped (' + r.status.slice(9) + ')' : 'Queued' };
  const msgs = db.messages.filter((m) => m.phone === r.phone && m.at >= r.sentAt - 60_000);
  const first = msgs.find((m) => m.dir === 'out');
  const ins = msgs.filter((m) => m.dir === 'in'), lastIn = ins[ins.length - 1];
  const gov = require('./govianu'), cb = lead.govCalledBackAt && lead.govCalledBackAt >= r.sentAt ? lead : null;
  let text = first?.status === 'failed' ? 'Failed – ' + require('./govianu').waError(first.error) : first?.status === 'read' ? 'Read' : first?.status === 'delivered' ? 'Delivered' : 'Sent';
  if (ins.length) text = 'Replied';
  if (lead.salesId) text = 'Potential – given to ' + (lead.salesName || 'Sales');
  if (cb) text = 'Called back' + (lead.govCalledBackBy ? ' by ' + lead.govCalledBackBy : '');
  if (lead.aiFlag === 'not_interested' || lead.stage === 'lost') text = 'Not interested';
  if (lead.optedOut) text = 'Opted out (STOP)';
  void gov;
  return { text, lastIn, lead };
}
// The Re-approach tab looks like the Enquiry tab (same first 10 columns, formats, drop-downs and colours, copied from
// it), one row per person messaged, newest first; then the earlier context.
const BASE_COLS = 10;
const HEAD = () => ['DATE', 'Lead Owner Name', 'Client Name', 'NUMBER', 'Source', 'Projects', 'PRESENT STATUS', 'Feedback', `Present Status(${ddmmyyyy(now())})`, 'Assigned To',
  'Enquired on', 'Earlier status', 'Earlier feedback', 'Last reply', 'Rating', 'Updated'];
const ddmmyyyy = (ms) => (ms ? new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }).replace(/\//g, '.') : '');
const tenDigits = (p) => String(p || '').replace(/^91(?=\d{10}$)/, '');
let lists = { owner: [], source: [], project: [], status: [], assigned: [] }; // the Enquiry tab's drop-down options
function inList(list, v) {
  v = clean(v); if (!v || !list.length) return v;
  const lc = v.toLowerCase(), first = lc.split(/\s+/)[0];
  return list.find((x) => x.trim().toLowerCase() === lc) || list.find((x) => x.trim().toLowerCase().startsWith(lc) || lc.startsWith(x.trim().toLowerCase())) || list.find((x) => { const w = x.trim().toLowerCase().split(/\s+/); return w[0] === first && (w.length === 1 || !lc.includes(' ')); }) || v;
}
// PRESENT STATUS (the Enquiry drop-down) and the words for Feedback / Present Status
function sheetStatus(r, text, lead) {
  const jv = /joint venture/.test(r.interest || '');
  if (/^Opted out|^Not interested/.test(text)) return 'NOT INTERESTED';
  if (/^Potential|^Called back/.test(text)) return jv && lists.status.includes('JV') ? 'JV' : 'INTERESTED';
  if (/^Replied/.test(text)) return lead?.rating >= 4 ? 'INTERESTED' : 'FOLLOW UP';
  return 'RNR';
}
function feedback(r, text, lastIn, lead) {
  const parts = [`WhatsApp re-approach from 806 on ${ddmmyyyy(r.sentAt)} about ${r.interest || 'our projects'}.`];
  if (/^Failed/.test(text)) parts.push(`Not delivered – ${text.replace(/^Failed\s*[–:-]\s*/, '')}.`);
  else if (text === 'Sent') parts.push('Sent, not delivered yet.');
  else if (text === 'Delivered') parts.push('Delivered, no reply yet.');
  else if (text === 'Read') parts.push('Read, no reply yet.');
  if (/^Opted out/.test(text)) parts.push('They replied STOP – no more messages.');
  else if (lastIn) parts.push(`They replied: "${String(lastIn.text || '').slice(0, 160)}".`);
  if (lead?.aiSummary) parts.push(`Assistant: ${lead.aiSummary}`);
  if (lead?.salesId) parts.push(`Interested – given to ${lead.salesName || 'Sales'} on ${ddmmyyyy(lead.salesAssignedAt)}.`);
  if (lead?.govCalledBackAt && lead.govCalledBackAt >= (r.sentAt || 0)) parts.push(`Called back${lead.govCalledBackBy ? ' by ' + lead.govCalledBackBy : ''} on ${ddmmyyyy(lead.govCalledBackAt)}.`);
  return parts.join(' ');
}
function tableRows() {
  return Object.values(st().rows).filter((r) => r.sentAt || r.status === 'failed').sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0)).map((r) => {
    const { text, lastIn, lead } = statusOf(r);
    const given = lead?.salesName ? inList(lists.assigned.length ? lists.assigned : lists.owner, lead.salesName) : '';
    return [ddmmyyyy(r.sentAt || r.addedAt), inList(lists.owner, r.owner) || given, lead?.name || r.name || 'NA', tenDigits(r.phone), inList(lists.source, 'Whatsapp approach'),
      inList(lists.project, r.projects[0] || ''), sheetStatus(r, text, lead), feedback(r, text, lastIn, lead), text, given,
      ddmmyyyy(r.enquiryAt), r.earlierStatus || '', r.context.split('\n')[0].replace(/^[^:]*:\s*/, '').slice(0, 300), lastIn ? String(lastIn.text || '').slice(0, 200) : '', lead?.rating || '', fmt(now())];
  });
}
// copy the Enquiry tab's look (header, cell formats, drop-downs, colour rules, column widths) to the Re-approach tab
async function enquiryLook() {
  const src = await sheets(sourceId());
  if (!src.meta) return null; // (tests)
  const tabName = process.env.GOV_REACH_SOURCE_TAB || 'Enquiry';
  const m = await src.meta('sheets(properties(sheetId,title),conditionalFormats,data(rowData(values(userEnteredFormat,dataValidation)),columnMetadata(pixelSize)))', [`'${tabName}'!A1:J2`]);
  const s0 = (m.sheets || [])[0]; if (!s0) return null;
  const d = (s0.data || [])[0] || {}, rd = d.rowData || [], head = (rd[0]?.values) || [], body = (rd[1]?.values) || [];
  const opts = (i) => (body[i]?.dataValidation?.condition?.values || []).map((v) => v.userEnteredValue).filter(Boolean);
  lists = { owner: opts(1), source: opts(4), project: opts(5), status: opts(6), assigned: opts(9) };
  return { s0, d, head, body };
}
async function styleTab(sh, rowsNeeded, look) {
  if (!sh.batch || !sh.meta || !look) return; // (tests)
  const { s0, d, head, body } = look;
  const dm = await sh.meta('sheets(properties(sheetId,title),conditionalFormats)');
  const dt = (dm.sheets || []).find((x) => x.properties.title === TAB); if (!dt) return;
  const id = dt.properties.sheetId, n = Math.max(rowsNeeded + 300, 1000), cols = HEAD().length;
  const req = [];
  for (let k = (dt.conditionalFormats || []).length - 1; k >= 0; k--) req.push({ deleteConditionalFormatRule: { sheetId: id, index: k } });
  req.push({ updateSheetProperties: { properties: { sheetId: id, gridProperties: { frozenRowCount: 1, rowCount: Math.max(n, rowsNeeded + 2), columnCount: Math.max(cols, 26) } }, fields: 'gridProperties(frozenRowCount,rowCount,columnCount)' } });
  for (let i = 0; i < cols; i++) {
    const hi = i < BASE_COLS ? i : 2, bi = i < BASE_COLS ? i : 7; // extra columns look like Client Name / Feedback
    req.push({ repeatCell: { range: { sheetId: id, startRowIndex: 0, endRowIndex: 1, startColumnIndex: i, endColumnIndex: i + 1 }, cell: { userEnteredFormat: head[hi]?.userEnteredFormat || {} }, fields: 'userEnteredFormat' } });
    const cell = { userEnteredFormat: body[bi]?.userEnteredFormat || {} };
    if (i < BASE_COLS && body[i]?.dataValidation) cell.dataValidation = { ...body[i].dataValidation, strict: false };
    req.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1, endRowIndex: n, startColumnIndex: i, endColumnIndex: i + 1 }, cell, fields: 'userEnteredFormat,dataValidation' } });
    const w = (d.columnMetadata || [])[i < BASE_COLS ? i : 7]?.pixelSize;
    req.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: i < BASE_COLS ? w || 140 : i === 12 ? 320 : 150 }, fields: 'pixelSize' } });
  }
  // the colour rules of the first 10 columns (drop-down chip colours are colour rules), on the same columns here
  let at = 0;
  for (const rule of s0.conditionalFormats || []) {
    const ranges = (rule.ranges || []).filter((r) => (r.startColumnIndex || 0) < BASE_COLS).map((r) => ({ sheetId: id, startRowIndex: Math.max(1, r.startRowIndex || 0), endRowIndex: n, startColumnIndex: r.startColumnIndex || 0, endColumnIndex: Math.min(BASE_COLS, r.endColumnIndex || BASE_COLS) }));
    if (!ranges.length) continue;
    req.push({ addConditionalFormatRule: { rule: { ...rule, ranges }, index: at++ } });
  }
  await sh.batch(req);
  st().styled = { v: 1, rows: n, at: now() };
}
function counts() {
  const c = {};
  for (const r of Object.values(st().rows)) { const t = statusOf(r).text.replace(/ – given to .*| by .*|: .*| \(.*/, ''); c[t] = (c[t] || 0) + 1; }
  return c;
}

// Write everything to the re-approach sheet (whole tabs; a few thousand rows)
async function syncSheet() {
  if (!sheetId()) return null;
  const sh = await sheets(sheetId());
  const tabs = await sh.titles();
  for (const t of [TAB, SUMMARY, PROJECTS]) if (!tabs.includes(t)) await sh.addTab(t);
  if (!tabs.includes(PROJECTS)) await sh.update(`${PROJECTS}!A1`, [['Code', 'Name we use in the message (edit or add codes)'], ...Object.entries(PROJECT_NAMES)]);
  const look = await enquiryLook().catch((e) => { console.error('[re-approach sheet] Enquiry look', e.message); return null; });
  const rows = tableRows();
  const sty = st().styled;
  if (look && (!sty || sty.v !== 1 || rows.length + 2 > sty.rows)) await styleTab(sh, rows.length, look).catch((e) => console.error('[re-approach sheet] style', e.message));
  await sh.clear(`${TAB}!A:Z`);
  await sh.update(`${TAB}!A1`, [HEAD(), ...rows]);
  const c = counts(), s = st(), set = settings();
  await sh.clear(`${SUMMARY}!A:C`);
  await sh.update(`${SUMMARY}!A1`, [['Govianu re-approach (enquiries of the last ' + set.months + ' months)', ''], ['Updated', fmt(now())], ['Sending', set.on ? `ON – up to ${set.perDay} a day, 10 am – 7 pm` : 'OFF' + (set.pausedReason ? ' – ' + set.pausedReason : '')],
    ['Sent today', String(s.day.date === today() ? s.day.n : 0)], ['Total in the list', String(Object.keys(s.rows).length)], ['Messaged so far', String(rows.length)], ['', ''], ['Status', 'People'], ...Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)])]);
  s.sync = { at: now(), ok: true, error: '' };
  save();
  return { rows: rows.length };
}

// everyone messaged so far, latest first (the dashboard lists them with their chat)
function sentList(n = 200) {
  return Object.values(st().rows).filter((r) => r.sentAt || r.status === 'failed').sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0)).slice(0, n).map((r) => {
    const { text, lastIn, lead } = statusOf(r);
    return { phone: r.phone, name: lead?.name || r.name || '', interest: r.interest, sentAt: r.sentAt || null, status: text, lastIn: lastIn ? { text: String(lastIn.text || '').slice(0, 140), at: lastIn.at } : null, salesName: lead?.salesName || '', rating: lead?.rating || '' };
  });
}
function failReasons() {
  const c = {};
  for (const x of sentList(100000)) if (/^Failed/.test(x.status)) { const k = x.status.replace(/^Failed\s*[–:-]\s*/, ''); c[k] = (c[k] || 0) + 1; }
  return c;
}
function stats() {
  const s = st();
  return { settings: settings(), counts: counts(), total: Object.keys(s.rows).length, sentToday: s.day.date === today() ? s.day.n : 0, importedAt: s.importedAt || null, lastImport: s.lastImport || null,
    sync: s.sync, sheet: sheetId() ? `https://docs.google.com/spreadsheets/d/${sheetId()}/edit` : '', source: Boolean(sourceId()), serviceEmail: serviceEmail(), template: TEMPLATE_NAME, sent: sentList(), failReasons: failReasons() };
}
function setOn(on, perDay) {
  const set = settings();
  set.on = Boolean(on);
  if (on) delete set.pausedReason;
  if (perDay) set.perDay = Math.max(1, Math.min(500, Math.round(perDay)));
  save();
  return stats();
}

let started = false;
function start() {
  if (started) return;
  started = true;
  setInterval(() => sendTick().catch((e) => console.error('[re-approach]', e.message)), 60_000).unref();
  setInterval(() => syncSheet().catch((e) => { st().sync = { at: now(), ok: false, error: String(e.message).slice(0, 160) }; console.error('[re-approach sheet]', e.message); }), 10 * 60_000).unref();
  // new enquiries in the sheet join the list once a day
  setInterval(() => { if (sourceId() && now() - (st().importedAt || 0) > 20 * 3600_000) importLeads().catch((e) => console.error('[re-approach import]', e.message)); }, 60 * 60_000).unref();
}

module.exports = { isReach, quiet, pick, interestOf, parseDate, importLeads, sendTick, sendOne, syncSheet, tableRows, counts, stats, setOn, templateStatus, createTemplate, start, TEMPLATE, TEMPLATE_NAME, TEXT, HEAD, setApi: (f) => { api = f; } };
