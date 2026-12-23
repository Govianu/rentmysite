// Govianu re-approach: enquiries and site visits of the last few months (the "Enquiry" and "Visit" tabs of the projects
// sheet, GOV_REACH_SOURCE_ID) are messaged again on WhatsApp – a casual "Hi" first; the assistant then reminds them what
// they asked about / visited. Sent from the Govianu number and the extra numbers in GOV_REACH_NUMBERS, perDay each. Their status is kept
// in a separate Google Sheet (GOV_REACH_SHEET_ID): queued → sent → delivered / read → replied → potential (given to a
// Sales person, and then on the employee dashboard) → called back; or not interested / opted out.
// The Govianu assistant answers their replies with their earlier enquiry in mind (lib/ai.js). Nothing is sent until
// someone presses Start in the employee dashboard; then at most perDay a day, spread over office hours.
const fs = require('fs');
const { db, save, now, normPhone, logActivity, messagesOf } = require('./store');
const myop = require('./myop');

const TAB = 'Re-approach', SUMMARY = 'Re-approach Summary', PROJECTS = 'Re-approach Project names'; // unique names: this may share a file with other tabs
const TEMPLATE_NAME = 'govianu_reconnect_v1';
const TEXT = 'Hello {{name}}, greetings from Govianu Wealth Management, Bengaluru. Some time ago you had enquired with us about {{interest}}. Are you still looking? We have new options and offers that may suit you.\n\nJust reply here and we will share the latest details, or reply STOP if you would rather not hear from us.';
const TEMPLATE = {
  name: TEMPLATE_NAME, language: 'en', category: 'marketing', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: TEXT, example: { name: 'Ravi', interest: 'a 3BHK in Govianu Nakshatra' } }],
};
// the casual opener (used once approved; until then the one above)
// v3 drops "it's Govianu here"; v2 is still sent until v3 is approved (WhatsApp templates can't be edited, only replaced)
const HI_NAME = 'govianu_hi_v3', HI_PREV = 'govianu_hi_v2', HI_OLD = 'govianu_hi_v1'; // v1 had an emoji: no longer sent
const HI_TEXT = 'Hi {{name}}, how have you been?';
const HI_PREV_TEXT = 'Hi {{name}}, it\'s Govianu here – how have you been?';
const HI = { name: HI_NAME, language: 'en', category: 'marketing', type: 'template', components: [{ type: 'BODY', format: 'TEXT', text: HI_TEXT, example: { name: 'Ravi' } }] };
const MAIN_NUMBER = () => String(process.env.GOVIANU_WA_NUMBER || '8069156374').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
// project codes in the sheet → how we name them to the customer (the team can add more in the Projects tab)
const PROJECT_NAMES = {
  GAG: 'Govianu Ace Grand, Yeshwanthpur', GGOVI: 'Govianu Nakshatra', GJA: 'Govianu Jodidhar Atlantis, Sahakaranagar',
  GGL: 'Govianu Gurikar Luxuria, Mysuru', GRAJ: 'our Rajajinagar project', GCHIK: 'our Chikkamagaluru estate project',
  GYEL: 'Govianu Parkview, Yelahanka', GGOK: 'Govianu Gokulam, Sanjaynagar', GBOUG: 'Govianu Bougainvilla, Dollars Colony', GSANG: 'Govianu Sangam, Yelahanka',
  GDPRO: 'Govianu Design Pro, Yeshwanthpur', GPALANI: 'our Sahakar Nagar commercial project', GD21: 'Govianu GD21, Dollars Colony', GHMT: 'Govianu Earthis, HMT Main Road',
  GSAMP: 'Govianu Sampigehalli, Yelahanka', GSESH: 'one of our projects',
};
const SKIP_STATUS = /booking\s*(done|confirmed)|token\s*(paid|received|advance)|registration\s*done|not\s*interested|\bdnd\b|do not (call|disturb)|wrong\s*(no|number)|invalid|booked|already (bought|purchased)|purchased|spam/i;

const st = () => (db.govReach ||= { settings: { on: false, perDay: 100, months: 6 }, rows: {}, day: { date: '', n: 0 }, sync: {} });
// the numbers we send from: the Govianu number and GOV_REACH_NUMBERS; each can be switched off in the dashboard
function senders() {
  const off = settings().off || {}, out = [];
  if (myop.sendKey('govianu') || myop.DRY_RUN) out.push({ key: 'govianu', number: MAIN_NUMBER() });
  const labour = db.labour?.settings?.from || ''; // the labour network's own number: workers only, never customers
  for (const n of myop.reachNumbers()) if ('govianu@' + n.id !== labour) out.push({ key: 'govianu@' + n.id, number: n.number });
  return out.map((x) => ({ ...x, on: !off[x.key], paused: (settings().pausedNumbers || {})[x.key] || '' }));
}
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
const phoneIn = (cells) => { for (const c of cells) for (const part of String(c || '').split(/[/,;|]|\bor\b/)) { const p = normPhone(part.replace(/[^\d+]/g, '')); if (p) return p; } return ''; };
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
  const by = new Map(), skipped = { old: 0, noPhone: 0, dnd: 0, notInterested: 0, staff: 0 }, dropped = new Map();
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
    if (SKIP_STATUS.test(last.status) || /\bdnd\b|wrong number|do not call/i.test(last.notes)) { skipped.notInterested++; dropped.set(e.phone, last.at); continue; }
    const projects = [...new Set(e.rows.map((x) => x.project).filter(Boolean).flatMap((p) => p.split(/[\s/\\,&]+/)).filter((p) => /^G[A-Z0-9-]{1,10}$/.test(p) || /^[A-Z]{2,8}$/.test(p)))];
    out.push({
      phone: e.phone, name: e.rows.map((x) => x.name).find(Boolean) || '', at: last.at, owner: last.owner, source: last.source, projects, status: last.status,
      context: e.rows.slice(0, 4).map((x) => `${new Date(x.at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}${x.owner ? ' (' + x.owner + ')' : ''}${x.project ? ' [' + x.project + ']' : ''}${x.status ? ' ' + x.status : ''}: ${x.notes || '–'}`).join('\n').slice(0, 1500),
    });
  }
  out.sort((a, b) => b.at - a.at);
  return { leads: out, skipped, dropped };
}

// ── the Visit tab: Project | Date | Cx name | Mobile no | (visit done by) | Source | Report | … | Ass to ──
// The status is in the report ("Current Status:", "Final Visit Outcome") or a short note in a later column.
function visitColumns(head) {
  const h = head.map((x) => clean(x).toLowerCase());
  const find = (re) => h.findIndex((x) => re.test(x));
  const phone = find(/mobile|^number|phone/);
  return { project: find(/^project/), date: find(/^date/), name: find(/name/), phone, by: phone >= 0 && !h[phone + 1] ? phone + 1 : -1, source: find(/^source/), report: find(/report/), assigned: find(/ass(igned)?\s*to/) };
}
function reportBits(text) {
  const t = String(text || '').replace(/\r/g, '');
  const outcome = (t.match(/(?:current status|final (?:visit )?outcome|visit outcome)\s*:?\s*\n*\s*([^\n]{3,200})/i) || [])[1] || '';
  const fb = (t.match(/client feedback[^\n]*\n+([\s\S]{20,700}?)(?:\n\s*\n[A-Z][^\n]{0,40}\n|$)/i) || [])[1] || '';
  const need = ['budget', 'specific requirements?', 'requirement', 'preferred location'].map((k) => (t.match(new RegExp('(?:client\'?s? )?' + k + '\\s*:\\s*([^\\n]{2,120})', 'i')) || [])[1]).filter(Boolean);
  const desc = fb || t.split('\n').filter((l) => l.trim() && !/^(site visit report|dated?|date|follow-up|project name|client name|number|mobile|source|lead owner|site visit done|decision maker|loan)/i.test(l.trim())).join(' ');
  return { outcome: clean(outcome), summary: clean([need.length ? 'Needs: ' + need.join('; ') + '.' : '', desc].join(' ')).slice(0, 700) };
}
function pickVisits(rows, { months = 6, dnd = new Set(), staff = new Set() } = {}) {
  const col = visitColumns(rows[0] || []);
  const since = now() - months * 30.44 * 86_400_000;
  const by = new Map(), skipped = { old: 0, noPhone: 0, dnd: 0, notInterested: 0, staff: 0 }, dropped = new Map();
  for (const r of rows.slice(1)) {
    const at = parseDate(r[col.date]);
    if (!at || at < since) { skipped.old++; continue; }
    const phone = phoneIn([r[col.phone]]);
    if (!phone) { skipped.noPhone++; continue; }
    const rep = reportBits(r[col.report]);
    const notes = r.map((c, i) => (i > col.report && i !== col.assigned && clean(c).length > 2 && clean(c).length < 60 && !/^https?:/.test(clean(c)) ? clean(c) : '')).filter(Boolean);
    const e = by.get(phone) || { phone, rows: [] };
    e.rows.push({ at, owner: clean(r[col.assigned]) || clean(r[col.by]), by: clean(r[col.by]), name: personName(r[col.name]), source: clean(r[col.source]), project: clean(r[col.project]).toUpperCase(), status: [rep.outcome, ...notes].filter(Boolean).join(' / '), summary: rep.summary });
    by.set(phone, e);
  }
  const out = [];
  for (const e of by.values()) {
    e.rows.sort((a, b) => b.at - a.at);
    const last = e.rows[0];
    if (dnd.has(e.phone)) { skipped.dnd++; continue; }
    if (staff.has(e.phone)) { skipped.staff++; continue; }
    if (SKIP_STATUS.test(last.status)) { skipped.notInterested++; dropped.set(e.phone, last.at); continue; }
    const projects = [...new Set(e.rows.map((x) => x.project).filter(Boolean).flatMap((p) => p.split(/[\s/\\,&]+/)).map((p) => p.replace(/^GCHICK$/, 'GCHIK')).filter((p) => /^G[A-Z0-9-]{1,10}$/.test(p)))];
    out.push({
      phone: e.phone, name: e.rows.map((x) => x.name).find(Boolean) || '', at: last.at, owner: last.owner, source: last.source, projects, status: last.status, kind: 'Visit',
      context: e.rows.slice(0, 3).map((x) => `Site visit ${new Date(x.at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}${x.project ? ' [' + x.project + ']' : ''}${x.by ? ' shown by ' + x.by : ''}${x.status ? ' – ' + x.status : ''}: ${x.summary || '–'}`).join('\n').slice(0, 1800),
    });
  }
  out.sort((a, b) => b.at - a.at);
  return { leads: out, skipped, dropped };
}
// Enquiry + Visit, one entry per phone. Someone whose latest status (in either tab) is not interested / booked is left out.
function merge(enq, vis) {
  const map = new Map(enq.leads.map((r) => [r.phone, { ...r, kind: 'Enquiry' }]));
  for (const v of vis.leads) {
    const e = map.get(v.phone);
    map.set(v.phone, e ? { ...v, kind: 'Visit + Enquiry', name: v.name || e.name, at: Math.max(v.at, e.at), projects: [...new Set([...v.projects, ...e.projects])], context: (v.context + '\n' + e.context).slice(0, 2400) } : v);
  }
  let dropped = 0;
  for (const [phone, r] of map) {
    const d = Math.max(enq.dropped.get(phone) || 0, vis.dropped.get(phone) || 0);
    if (d && d >= r.at) { map.delete(phone); dropped++; }
  }
  return { leads: [...map.values()].sort((a, b) => b.at - a.at), dropped };
}

// what they asked about, in words: "a 3BHK in Govianu Nakshatra", "a joint venture for your land", "our projects"
function interestOf(r, names = PROJECT_NAMES) {
  if (/Visit/.test(r.kind || '')) { const p = r.projects.map((x) => names[x] || names[x.replace(/[^A-Z0-9]/g, '')]).find(Boolean); return p || 'one of our projects'; }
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
  const vtab = process.env.GOV_REACH_VISIT_TAB || 'Visit';
  let vrows = [];
  try { vrows = await src.get(`'${vtab}'!A1:T`); } catch (e) { console.error('[re-approach] Visit tab', e.message); }
  const dnd = new Set();
  try { for (const r of await src.get("'DND Sheet'!A1:Z3000")) for (const c of r) { const p = normPhone(String(c || '').replace(/[^\d+]/g, '')); if (p) dnd.add(p); } } catch { /* no DND tab */ }
  const staff = new Set([...(db.employees || []).map((e) => normPhone(e.phone)), ...(() => { try { return require('./crm').db.users.flatMap((u) => [u.phone, ...(u.phones || [])].map(normPhone)); } catch { return []; } })()].filter(Boolean));
  const enq = pick(rows, { months: settings().months, dnd, staff }), vis = pickVisits(vrows, { months: settings().months, dnd, staff });
  const { leads, dropped } = merge(enq, vis);
  const skipped = {}; for (const k of Object.keys(enq.skipped)) skipped[k] = enq.skipped[k] + vis.skipped[k];
  skipped.notInterested += dropped; skipped.visits = vis.leads.length;
  const names = await projectNames();
  const s = st();
  let added = 0, busy = 0;
  for (const r of leads) {
    const lead = db.leads[r.phone];
    if (s.rows[r.phone]) { Object.assign(s.rows[r.phone], { context: r.context, projects: r.projects, enquiryAt: r.at, interest: interestOf(r, names), kind: r.kind }); continue; }
    // someone we are already talking to (any business) or who asked us to stop: not re-approached
    if (lead && (lead.optedOut || lead.dnd || Math.max(lead.lastInboundAt || 0, lead.lastOutboundAt || 0) > now() - 30 * 86_400_000)) { busy++; continue; }
    s.rows[r.phone] = { phone: r.phone, kind: r.kind, name: r.name, enquiryAt: r.at, owner: r.owner, source: r.source, projects: r.projects, earlierStatus: r.status, context: r.context, interest: interestOf(r, names), status: 'queued', addedAt: now() };
    added++;
  }
  s.importedAt = now();
  s.lastImport = { added, busy, found: leads.length, ...skipped };
  save();
  return s.lastImport;
}

// ── sending ──
// Templates are per WhatsApp account: a number in its own MyOperator account needs them created and approved there too.
const acctOf = (key) => (myop.ownReach(key) ? key : myop.sendKey('govianu'));
async function templateStatus(name = HI_NAME, key = 'govianu') {
  if (myop.DRY_RUN) return tplTest[key + ':' + name] || tplTest[name] || 'approved';
  const list = await myop.listTemplates(acctOf(key)).catch(() => null);
  return list ? String(list.find((t) => t.name === name)?.status || 'not created').toLowerCase() : 'unknown';
}
const tplTest = {}; // (tests)
// each number's Hi-template status: { key: 'approved' | 'pending' | … }
async function templateStatuses() {
  const out = {};
  for (const x of senders()) out[x.key] = await templateStatus(HI_NAME, x.key).catch(() => 'unknown');
  return out;
}
async function createTemplate() {
  const errors = [], done = new Set();
  for (const x of senders()) {
    const acct = acctOf(x.key); if (done.has(acct)) continue; done.add(acct);
    for (const t of [HI, TEMPLATE]) { try { await myop.createTemplate(t, acct); } catch (e) { if (!/exist/i.test(e.message)) errors.push(x.number + ': ' + String(e.message).slice(0, 120)); } }
  }
  if (errors.length && errors.length >= done.size * 2) throw new Error(errors.join(' · '));
  tplOk = {};
  return { name: HI_NAME, status: await templateStatus(), statuses: await templateStatuses(), errors };
}
const OFFICE = () => { const m = istMin(); return m >= 10 * 60 && m < 19 * 60; };
let tplOk = {}; // per number: { at, use }
const hiAsked = {};
// which opener for this number: the casual "Hi" once approved in its account, until then the older one
async function opener(key = 'govianu') {
  const c = tplOk[key];
  if (c && now() - c.at < 15 * 60_000) return c.use;
  const st3 = await templateStatus(HI_NAME, key);
  // the new Hi is sent to WhatsApp for approval by itself, once per account
  if (st3 === 'not created' && !hiAsked[acctOf(key)]) { hiAsked[acctOf(key)] = now(); myop.createTemplate(HI, acctOf(key)).catch((e) => console.error('[govreach] new Hi template:', e.message)); }
  const use = st3 === 'approved' ? HI_NAME : (await templateStatus(HI_PREV, key)) === 'approved' ? HI_PREV : (await templateStatus(TEMPLATE_NAME, key)) === 'approved' ? TEMPLATE_NAME : '';
  tplOk[key] = { at: now(), use };
  return use;
}
// site visits first, then enquiries; newest first
const RETRY_WAIT = 3 * 24 * 3600_000; // Meta: a person held back for too many marketing messages can be tried again after a few days
const RETRY_OK = /held it back|had a problem|was busy/i;
const NO_BALANCE = /insufficient\s*balance|low\s*balance|no\s*balance|recharge/i; // the account's wallet, not the person // temporary refusals worth one more try
const ready = (x) => x.status === 'queued' && !(x.notBefore > now());
const nextQueued = () => Object.values(st().rows).filter(ready).sort((a, b) => (/Visit/.test(b.kind || '') - /Visit/.test(a.kind || '')) || b.enquiryAt - a.enquiryAt)[0];
function queueRetries() {
  const s = st(); let n = 0;
  for (const r of Object.values(s.rows)) {
    if (r.retried || !r.sentAt || r.status !== 'sent') continue;
    const { text, lead } = statusOf(r);
    if (!/^Failed/.test(text) || !RETRY_OK.test(text) || lead?.optedOut || lead?.dnd) continue;
    Object.assign(r, { status: 'queued', retried: 1, firstTryAt: r.sentAt, firstError: text, notBefore: r.sentAt + RETRY_WAIT });
    n++;
  }
  if (n) { logActivity(null, 'campaign', null, 'Re-approach: ' + n + ' people WhatsApp held back get one more try (each 3 days after their first message)'); save(); }
  return n;
}
async function sendTick() {
  const s = st(), set = settings();
  const idle = (why) => { s.why = why ? { at: now(), text: why } : null; return null; };
  if (!set.on) return idle('');
  if (!OFFICE()) return idle('');
  if (!myop.configured()) return idle('The WhatsApp (MyOperator) connection is not set up on the hub');
  if (s.day.date !== today()) s.day = { date: today(), n: 0, by: {} };
  s.day.by ||= {}; s.lastBy ||= {};
  const gap = Math.floor((9 * 60 * 60_000) / Math.max(1, set.perDay)); // each number: spread over the 9 office hours
  const on = senders().filter((x) => x.on);
  if (!on.length) return idle('No number is ticked to send from');
  if (!nextQueued()) {
    const later = Object.values(s.rows).filter((x) => x.status === 'queued' && x.notBefore > now()).map((x) => x.notBefore).sort((a, b) => a - b);
    return idle(later.length ? later.length + ' second tries are waiting – the next one can go on ' + new Date(later[0]).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'Everyone in the list has been messaged – press "Import from the Enquiry and Visit tabs" to add new people');
  }
  let first = null, waiting = 0; const full = [], noTpl = [];
  for (const snd of on) {
    if ((s.day.by[snd.key] || 0) >= set.perDay) { full.push(snd.number); continue; }
    if (now() - (s.lastBy[snd.key] || 0) < gap) { waiting++; continue; }
    const tpl = await opener(snd.key);
    if (!tpl) { const why = 'template ' + ((await templateStatus(HI_NAME, snd.key).catch(() => '')) || 'unknown'); noTpl.push(snd.number + ' (' + why + ')'); (s.whyBy ||= {})[snd.key] = { at: now(), text: 'cannot use the message template (' + why + ')' }; continue; } // this number's template is not approved / WhatsApp did not answer
    const r = nextQueued(); if (!r) break;
    await sendOne(r, snd, tpl);
    first ||= r;
  }
  if (first || waiting) return (s.why = null, first);
  const bits = [];
  if (noTpl.length) bits.push('WhatsApp will not let these numbers use the message template right now: ' + noTpl.join(', '));
  if (full.length) bits.push('today\'s limit reached on ' + full.join(', '));
  return idle(bits.join(' · ') || 'Nothing could be sent – check the numbers below');
}
async function sendOne(r, snd = { key: 'govianu', number: MAIN_NUMBER() }, tpl = HI_NAME) {
  const s = st(), engine = require('./engine'), gov = require('./govianu');
  let lead = db.leads[r.phone];
  if (lead && (lead.optedOut || lead.dnd)) { r.status = 'skipped: opted out'; save(); return r; }
  if (require('./leadmark').muted(r.phone)) { r.status = 'skipped: marked for review / deleted'; save(); return r; }
  if (!lead) lead = require('./leads').upsertLead(r.phone, { name: r.name, source: 'Re-approach' }, { brand: gov.BRAND }).lead;
  else if (lead.brand !== gov.BRAND) gov.setActive(lead, true);
  const casual = tpl === HI_NAME || tpl === HI_PREV;
  Object.assign(lead, { govReach: true, govEver: true, reachContext: r.context, reachInterest: r.interest, reachEnquiryAt: r.enquiryAt, reachVisited: /Visit/.test(r.kind || ''), reachCasual: casual, waVia: snd.key });
  if (!lead.name && r.name) lead.name = r.name;
  const name = firstName(lead.name || r.name);
  s.day.by ||= {}; s.lastBy ||= {};
  try {
    if (casual) await engine.hubSend(null, r.phone, { template: tpl, templateBody: { name }, shownText: (tpl === HI_NAME ? HI_TEXT : HI_PREV_TEXT).replace('{{name}}', name), by: 'campaign' });
    else await engine.hubSend(null, r.phone, { template: TEMPLATE_NAME, templateBody: { name, interest: r.interest }, shownText: TEXT.replace('{{name}}', name).replace('{{interest}}', r.interest), by: 'campaign' });
    Object.assign(r, { status: 'sent', sentAt: now(), from: snd.number, via: snd.key, template: tpl });
    s.lastSentAt = now(); s.day.n++; s.lastBy[snd.key] = now(); s.day.by[snd.key] = (s.day.by[snd.key] || 0) + 1;
    if (s.whyBy) delete s.whyBy[snd.key];
    logActivity(null, 'campaign', lead, `Re-approach WhatsApp sent from ${snd.number} (${r.kind === 'Visit' ? 'visited' : 'enquired'} ${new Date(r.enquiryAt).toLocaleDateString('en-IN')} – ${r.interest})`);
  } catch (e) {
    // no money left on that number's WhatsApp account: the person was not messaged – they stay in the queue, and the
    // number stops until it is recharged and ticked again
    if (NO_BALANCE.test(e.message)) {
      const set = settings(), why = 'MyOperator WhatsApp balance is empty for ' + snd.number + ' – recharge it, then tick the number again and press Save';
      s.lastBy[snd.key] = now();
      set.off = { ...(set.off || {}), [snd.key]: true }; set.pausedNumbers = { ...(set.pausedNumbers || {}), [snd.key]: why };
      (s.whyBy ||= {})[snd.key] = { at: now(), text: why };
      if (!senders().some((x) => x.on)) Object.assign(set, { on: false, pausedReason: 'No WhatsApp balance on any number' });
      logActivity(null, 'campaign', null, 'Re-approach: ' + why);
      save();
      return r;
    }
    Object.assign(r, { status: 'failed', error: String(e.message).slice(0, 120), from: snd.number, via: snd.key });
    s.lastSentAt = now(); s.lastBy[snd.key] = now();
    s.day.fail ||= {}; s.day.fail[snd.key] = (s.day.fail[snd.key] || 0) + 1; // shown next to the number
    (s.whyBy ||= {})[snd.key] = { at: now(), text: 'last message failed: ' + String(e.message).slice(0, 140) };
    // WhatsApp limiting this number: stop sending from it and say so (the others carry on)
    const perPerson = /131049|131026|131050|131047|131056|healthy ecosystem|each person|not on whatsapp|turned off marketing|this person/i.test(e.message);
    if (!perPerson && /131048|\b368\b|130429|quality|spam|blocked|rate limit/i.test(e.message)) {
      const set = settings(); set.off = { ...(set.off || {}), [snd.key]: true }; set.pausedNumbers = { ...(set.pausedNumbers || {}), [snd.key]: 'WhatsApp limited ' + snd.number + ': ' + String(e.message).slice(0, 100) };
      if (!senders().some((x) => x.on)) Object.assign(set, { on: false, pausedReason: 'WhatsApp limited every number' });
    }
  }
  save();
  return r;
}

// ── status of each row (from the chat, the AI and the calls) ──
function statusOf(r) {
  const lead = db.leads[r.phone];
  if (r.status === 'queued' && r.retried) return { text: 'Second try queued' + (r.notBefore > now() ? ' (from ' + new Date(r.notBefore).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }) + ')' : ''), lead };
  if (!lead || !r.sentAt) return { text: r.status === 'failed' ? 'Failed: ' + (r.error || '') : r.status.startsWith('skipped') ? 'Skipped (' + r.status.slice(9) + ')' : 'Queued' };
  const msgs = messagesOf(r.phone).filter((m) => m.at >= r.sentAt - 60_000);
  const first = msgs.find((m) => m.dir === 'out');
  const ins = msgs.filter((m) => m.dir === 'in'), lastIn = ins[ins.length - 1];
  const gov = require('./govianu'), cb = lead.govCalledBackAt && lead.govCalledBackAt >= r.sentAt ? lead : null;
  let text = first?.status === 'failed' ? 'Failed – ' + require('./govianu').waError(first.error) : first?.status === 'read' ? 'Read' : first?.status === 'delivered' ? 'Delivered' : 'Sent';
  if (ins.length) text = 'Replied';
  if (lead.salesId) text = 'Potential – given to ' + (lead.salesName || 'Sales');
  else if (lead.reachPotAt) text = 'Potential – not assigned yet';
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
  'Enquired / visited on', 'Earlier status', 'Earlier feedback', 'Last reply', 'Rating', 'Updated', 'Lead from', 'Sent from'];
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
  const parts = [`WhatsApp re-approach from ${r.from || MAIN_NUMBER()} on ${ddmmyyyy(r.sentAt)}${[HI_NAME, HI_PREV, HI_OLD].includes(r.template) ? ' ("Hi")' : ''} – ${/Visit/.test(r.kind || '') ? 'visited' : 'enquired about'} ${r.interest || 'our projects'}.`];
  if (/^Failed/.test(text)) parts.push(`Not delivered – ${text.replace(/^Failed\s*[–:-]\s*/, '')}.`);
  else if (text === 'Sent') parts.push('Sent, not delivered yet.');
  else if (text === 'Delivered') parts.push('Delivered, no reply yet.');
  else if (text === 'Read') parts.push('Read, no reply yet.');
  if (/^Opted out/.test(text)) parts.push('They replied STOP – no more messages.');
  else if (lastIn) parts.push(`They replied: "${String(lastIn.text || '').slice(0, 160)}".`);
  if (lead?.aiSummary) parts.push(`Assistant: ${lead.aiSummary}`);
  if (lead?.salesId) parts.push(`Interested – given to ${lead.salesName || 'Sales'} on ${ddmmyyyy(lead.salesAssignedAt)}.`);
  else if (lead?.reachPotAt) parts.push('Interested – not assigned yet.');
  if (lead?.govCalledBackAt && lead.govCalledBackAt >= (r.sentAt || 0)) parts.push(`Called back${lead.govCalledBackBy ? ' by ' + lead.govCalledBackBy : ''} on ${ddmmyyyy(lead.govCalledBackAt)}.`);
  return parts.join(' ');
}
function tableRows() {
  return Object.values(st().rows).filter((r) => r.sentAt || r.status === 'failed').sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0)).map((r) => {
    const { text, lastIn, lead } = statusOf(r);
    const given = lead?.salesName ? inList(lists.assigned.length ? lists.assigned : lists.owner, lead.salesName) : '';
    return [ddmmyyyy(r.sentAt || r.addedAt), inList(lists.owner, r.owner) || given, lead?.name || r.name || 'NA', tenDigits(r.phone), inList(lists.source, 'Whatsapp approach'),
      inList(lists.project, r.projects[0] || ''), sheetStatus(r, text, lead), feedback(r, text, lastIn, lead), text, given,
      ddmmyyyy(r.enquiryAt), r.earlierStatus || '', r.context.split('\n')[0].replace(/^[^:]*:\s*/, '').slice(0, 300), lastIn ? String(lastIn.text || '').slice(0, 200) : '', lead?.rating || '', fmt(now()), r.kind || 'Enquiry', r.from || MAIN_NUMBER()];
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
  st().styled = { v: 2, rows: n, at: now() };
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
  if (look && (!sty || sty.v !== 2 || rows.length + 2 > sty.rows)) await styleTab(sh, rows.length, look).catch((e) => console.error('[re-approach sheet] style', e.message));
  await sh.clear(`${TAB}!A:Z`);
  await sh.update(`${TAB}!A1`, [HEAD(), ...rows]);
  const c = counts(), s = st(), set = settings();
  await sh.clear(`${SUMMARY}!A:C`);
  await sh.update(`${SUMMARY}!A1`, [['Govianu re-approach (enquiries and site visits of the last ' + set.months + ' months)', ''], ['Updated', fmt(now())], ['Sending', set.on ? `ON – up to ${set.perDay} a day from each number, 10 am – 7 pm` : 'OFF' + (set.pausedReason ? ' – ' + set.pausedReason : '')],
    ...senders().map((x) => [`From ${x.number}`, `${x.on ? 'on' : 'off'}${x.paused ? ' – ' + x.paused : ''} · sent today ${s.day.date === today() ? (s.day.by || {})[x.key] || 0 : 0}`]),
    ['Sent today', String(s.day.date === today() ? s.day.n : 0)], ['Total in the list', String(Object.keys(s.rows).length)], ['Messaged so far', String(rows.length)], ['', ''], ['Status', 'People'], ...Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)])]);
  s.sync = { at: now(), ok: true, error: '' };
  save();
  return { rows: rows.length };
}

// everyone messaged so far, latest first (the dashboard lists them with their chat)
function sentList(n = 200) {
  return Object.values(st().rows).filter((r) => r.sentAt || r.status === 'failed').sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0)).slice(0, n).map((r) => {
    const { text, lastIn, lead } = statusOf(r);
    return { phone: r.phone, name: lead?.name || r.name || '', interest: r.interest, kind: r.kind || 'Enquiry', from: r.from || '', sentAt: r.sentAt || null, status: text, lastIn: lastIn ? { text: String(lastIn.text || '').slice(0, 140), at: lastIn.at } : null, salesName: lead?.salesName || '', rating: lead?.rating || '' };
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
    senders: senders().map((x) => ({ ...x, today: s.day.date === today() ? (s.day.by || {})[x.key] || 0 : 0, failed: s.day.date === today() ? (s.day.fail || {})[x.key] || 0 : 0, why: (s.whyBy || {})[x.key] || null })), opener: HI_TEXT, oldTemplate: TEMPLATE_NAME,
    numbers: numbersList(), unlinkedIds: unlinkedIds(), aiOff: aiOff().length, spamList: spamList(),
    sync: s.sync, sheet: sheetId() ? `https://docs.google.com/spreadsheets/d/${sheetId()}/edit` : '', source: Boolean(sourceId()), serviceEmail: serviceEmail(), template: HI_NAME, sent: sentList(), failReasons: failReasons(), why: s.why && now() - s.why.at < 10 * 60_000 ? s.why.text : '' };
}
// ── WhatsApp numbers added in the dashboard (db.settings.reachNumbers) ──
const digits10 = (s) => String(s || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
// MyOperator lists the WhatsApp numbers of an account (/chat/phonenumbers); the row that carries this number gives its id
function idIn(rows, ten) {
  const has = (o, d = 0) => o && typeof o === 'object' && d < 4 && Object.values(o).some((v) => (typeof v === 'string' || typeof v === 'number') ? String(v).replace(/\D/g, '').endsWith(ten) && String(v).replace(/\D/g, '').length <= 13 : has(v, d + 1));
  for (const r of rows || []) if (has(r)) { const id = r.phone_number_id || r.phoneNumberId || r.wa_phone_number_id || r.id; if (id) return String(id); }
  return '';
}
async function findWaId(number) {
  const ten = digits10(number);
  const tries = [['govianu', 'govianu'], ['', 'main']];
  for (const [b, account] of tries) {
    const p = await myop.waRequest('GET', '/chat/phonenumbers?limit=50&offset=0', undefined, b).catch(() => null);
    const id = idIn(p?.data?.results || p?.data || [], ten);
    if (id) return { id, account };
  }
  return null;
}
// WhatsApp number ids that messages arrived on but that are not linked to any number yet (to pick from)
const unlinkedIds = () => (db.settings.waSeenIds || []).filter((x) => !x.includes(':')).filter((id) => id !== db.settings.waPhoneNumberId && !myop.reachNumbers().some((n) => n.id === id));
function numbersList() {
  const env = new Set(String(process.env.GOV_REACH_NUMBERS || '').split(',').map((s) => s.split(':')[1]).filter(Boolean).map((s) => s.trim()));
  for (let i = 1; i <= 9; i++) if (process.env['GOV_REACH_' + i + '_WA_PHONE_NUMBER_ID']) env.add(String(process.env['GOV_REACH_' + i + '_WA_PHONE_NUMBER_ID']).trim());
  return [{ number: MAIN_NUMBER(), id: '', from: 'main', ready: true },
    ...myop.reachNumbers().map((n) => ({ number: n.number, id: n.id, from: env.has(n.id) ? 'server' : 'dashboard', ready: true })),
    ...(db.settings.reachNumbers || []).filter((n) => !n.id).map((n) => ({ number: digits10(n.number), id: '', from: 'dashboard', ready: false }))];
}
async function addNumber({ number, id, company, key, waba } = {}, by = '') {
  const ten = digits10(number);
  if (!/^\d{10}$/.test(ten)) throw new Error('Enter the 10-digit WhatsApp number');
  if (ten === MAIN_NUMBER() || myop.reachNumbers().some((n) => n.number === ten)) throw new Error(ten + ' is already one of the numbers');
  id = String(id || '').trim(); company = String(company || '').trim(); key = String(key || '').trim();
  if ((company && !key) || (key && !company)) throw new Error('For a number in its own MyOperator account, give both the company id and the API key');
  let account = company ? 'own' : '';
  if (!id && !company) { const f = await findWaId(ten).catch(() => null); if (f) { id = f.id; account = f.account; } }
  if (id && myop.reachNumbers().some((n) => n.id === id)) throw new Error('That WhatsApp number id is already used by another number');
  const list = (db.settings.reachNumbers ||= []).filter((n) => digits10(n.number) !== ten);
  list.push({ number: ten, id, account, company: company || undefined, keyEnc: key ? require('./gmail').enc(key) : undefined, waba: String(waba || '').trim() || undefined, at: now(), by });
  db.settings.reachNumbers = list; save();
  return { number: ten, id, found: Boolean(id) };
}
function removeNumber(number) {
  const ten = digits10(number), before = (db.settings.reachNumbers || []).length;
  db.settings.reachNumbers = (db.settings.reachNumbers || []).filter((n) => digits10(n.number) !== ten);
  if (db.settings.reachNumbers.length === before) throw new Error('Only numbers added here can be removed here (the others are in the server settings)');
  save();
}
// Govianu chats where the assistant was switched off by hand (stopped in the chat, or removed from the Sales list) – not spam
const aiOff = () => Object.values(db.leads).filter((l) => require('./govianu').everGov(l) && l.aiPausedManual && !l.spam);
// Govianu contacts marked as spam, removed from the Sales list, or test numbers – shown so they can be changed
const spamList = () => (fixTestNumbers(), Object.values(db.leads).filter((l) => l.testNumber || (require('./govianu').everGov(l) && (l.spam || l.govRemoved))))
  .sort((a, b) => (b.lastInboundAt || b.spamAt || b.govRemovedAt || 0) - (a.lastInboundAt || a.spamAt || a.govRemovedAt || 0)).slice(0, 200)
  .map((l) => ({ phone: l.phone, name: l.name || '', test: Boolean(l.testNumber), spam: Boolean(l.spam), by: l.spamBy || l.govRemovedBy || '', at: l.spamAt || l.govRemovedAt || null, lastIn: l.lastInboundAt || null }));
// A test number: the assistant answers it, but it is never a missed call, alert or reminder, and never given to Sales
function makeTest(phone, by) {
  const p = normPhone(phone);
  if (!p) throw new Error('Type a valid phone number');
  let l = db.leads[p];
  if (!l) l = require('./leads').upsertLead(p, { name: '', source: 'Test number' }, { brand: 'govianu' }).lead;
  Object.assign(l, { testNumber: true, testBy: by || '', testAt: now(), staffChat: true, spam: false, spamBy: '', spamAt: null, govRemoved: false, govRemovedBy: '', govRemovedAt: null, aiPaused: false, aiPausedManual: false, aiPausedBy: null });
  require('./leadmark').drop(l.phone);
  require('./engine').resolvePending(l.phone, null, 'test number');
  logActivity(null, 'gov_test', l, (by || 'Someone') + ' made this a test number – the assistant answers, no alerts or reminders');
  save();
  return { phone: l.phone, name: l.name || '' };
}
// one time: the spam / removed numbers were all test numbers – the assistant answers them, still no alerts
function fixTestNumbers() {
  if (db.settings.spamToTestDone) return 0;
  const gov = require('./govianu'); let n = 0;
  for (const l of Object.values(db.leads)) if (gov.everGov(l) && (l.spam || l.govRemoved)) { makeTest(l.phone, 'system'); n++; }
  db.settings.spamToTestDone = Date.now(); save();
  if (n) console.log('[govianu] ' + n + ' spam / removed numbers are now test numbers: the assistant answers them, no alerts');
  return n;
}
function bringBack(phone, by) {
  const l = db.leads[normPhone(phone) || phone];
  if (!l || !(l.spam || l.govRemoved || l.testNumber)) throw new Error('Not in the spam / test list');
  Object.assign(l, { testNumber: false, spam: false, spamBy: '', spamAt: null, govRemoved: false, govRemovedBy: '', govRemovedAt: null, aiPaused: false, aiPausedManual: false, aiPausedBy: null });
  require('./leadmark').drop(l.phone);
  logActivity(null, 'ai_resumed', l, (by || 'Someone') + ' brought this contact back (not spam) – the assistant answers them again');
  save();
  return { phone: l.phone, name: l.name || '' };
}
function aiOnAll(by) {
  const list = aiOff();
  for (const l of list) Object.assign(l, { aiPaused: false, aiPausedManual: false, aiPausedAt: now(), aiPausedBy: null });
  if (list.length) { logActivity(null, 'ai_resumed', null, (by || 'Someone') + ' turned the assistant back on for ' + list.length + ' Govianu chats'); save(); }
  return list.length;
}
function setOn(on, perDay, numbers) {
  const set = settings();
  set.on = Boolean(on);
  if (on) delete set.pausedReason;
  if (numbers && typeof numbers === 'object') {
    set.off = {}; set.pausedNumbers = set.pausedNumbers || {};
    for (const x of senders()) { if (numbers[x.key] === false) set.off[x.key] = true; else delete set.pausedNumbers[x.key]; }
  }
  if (perDay) set.perDay = Math.max(1, Math.min(500, Math.round(perDay)));
  save();
  return stats();
}

let started = false;
function start() {
  if (started) return;
  started = true;
  {
    const set = settings(), wrong = /131049|131026|131050|131047|131056|healthy ecosystem|each person|not on whatsapp|turned off marketing|this person/i;
    let fixed = 0;
    for (const [k, why] of Object.entries(set.pausedNumbers || {})) if (wrong.test(why)) { delete set.pausedNumbers[k]; if (set.off) delete set.off[k]; fixed++; }
    if (fixed && set.pausedReason === 'WhatsApp limited every number') { set.on = true; delete set.pausedReason; }
    if (fixed) { console.log('[re-approach] switched back on ' + fixed + ' number(s) that were paused for a one-person WhatsApp refusal'); save(); }
  }
  // 19.12.2026: the first 6 months are done – widen to 12 months, so the enquiries and visits of the 6 months before
  // join the list (people already in it keep their status and are not messaged again)
  if (!st().widened12) {
    settings().months = Math.max(12, settings().months || 6); st().widened12 = now(); save();
    setTimeout(() => importLeads().then((r) => { console.log('[re-approach] now 12 months: ' + r.added + ' more people added'); return syncSheet(); }).catch((e) => console.error('[re-approach import]', e.message)), 30_000).unref();
  }
  // 21.12.2026: people who "failed" only because the number had no WhatsApp balance were never messaged – back in the queue
  if (!st().balanceFix) {
    let n = 0;
    for (const r of Object.values(st().rows)) if (r.status === 'failed' && NO_BALANCE.test(r.error || '')) { r.status = 'queued'; delete r.error; delete r.from; delete r.via; n++; }
    st().balanceFix = now(); save();
    if (n) console.log('[re-approach] ' + n + ' people back in the queue (no balance on the number when they were tried)');
  }
  if (!st().retry1Done) { const n = queueRetries(); st().retry1Done = now(); save(); console.log('[re-approach] second try queued for ' + n + ' people'); }
  setInterval(() => sendTick().catch((e) => console.error('[re-approach]', e.message)), 60_000).unref();
  setInterval(() => syncSheet().catch((e) => { st().sync = { at: now(), ok: false, error: String(e.message).slice(0, 160) }; console.error('[re-approach sheet]', e.message); }), 10 * 60_000).unref();
  // new enquiries in the sheet join the list once a day
  setInterval(() => { if (sourceId() && now() - (st().importedAt || 0) > 20 * 3600_000) importLeads().catch((e) => console.error('[re-approach import]', e.message)); }, 60 * 60_000).unref();
}

// the WhatsApp accounts the re-approach sends from (scripts/missed-call-templates.js)
const accounts = () => [...new Set(senders().map((x) => acctOf(x.key)))];
module.exports = { sheets, serviceEmail, queueRetries, HI, accounts, rowOf: (phone) => st().rows[phone] || null, makeTest, fixTestNumbers, spamList, bringBack, aiOff, aiOnAll, addNumber, removeNumber, findWaId, numbersList, unlinkedIds, templateStatuses, senders, pickVisits, merge, HI_NAME, HI_TEXT, tplTest, isReach, quiet, pick, interestOf, parseDate, importLeads, sendTick, sendOne, syncSheet, tableRows, counts, stats, setOn, templateStatus, createTemplate, start, TEMPLATE, TEMPLATE_NAME, TEXT, HEAD, setApi: (f) => { api = f; } };
