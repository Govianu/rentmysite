// HR → Interviews: interview calls, the admin's rating, and onboarding of the people selected.
// Stored in db.interviews. HR (and admin) add candidates by hand or import them from a Google Sheet; HR sends a
// candidate to the admins, who rate them (1–5) and decide (select / hold / reject); selected people move to Onboarding.
const STATUS = { applied: 'Applied online', scheduled: 'Scheduled', done: 'Interview taken', noshow: 'Did not come', resched: 'Rescheduled', cancelled: 'Cancelled' };
const DECISION = { select: 'Selected', hold: 'On hold', reject: 'Not selected' };
const STEPS = [['offer', 'Offer letter sent'], ['docs', 'Documents collected'], ['joined', 'Joined'], ['account', 'Added to the dashboard']];

const clean = (v, n = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const digits = (v) => { let t = String(v || '').trim(); if (/^\d(\.\d+)?e\+?\d+$/i.test(t)) t = Number(t).toFixed(0); const d = t.replace(/\D/g, ''); /* 9.876543211E9 from a sheet = 9876543211 */ return d.length === 10 ? '91' + d : d.length >= 11 && d.length <= 13 ? d : ''; };

// a date written any common way → YYYY-MM-DD ('' when it cannot be read)
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function day(v, year = new Date().getFullYear()) {
  const s = clean(v, 40);
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3})[a-z]*\.?,?[\s-]*(\d{4})?/i);
  if (m && MON[m[2].toLowerCase()]) return `${m[3] || year}-${String(MON[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(\d{4})?/i);
  if (m && MON[m[1].toLowerCase()]) return `${m[3] || year}-${String(MON[m[1].toLowerCase()]).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (/^\d{5}$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000); return d.toISOString().slice(0, 10); } // Excel day number
  return '';
}

// which column is which, from the heading row
const COLS = [
  ['name', /candidate|^name|full\s*name|applicant/i],
  ['phone', /phone|mobile|contact|number|whats\s*app|cell/i],
  ['email', /e-?mail|mail\s*id/i],
  ['role', /role|position|post|designation|job|profile|applied/i],
  ['dept', /department|dept|team/i],
  ['date', /date|day|scheduled/i],
  ['time', /time|slot/i],
  ['mode', /mode|type|online|offline|round/i],
  ['interviewer', /interview(er|ed)?\s*by|taken\s*by|panel|interviewer/i],
  ['status', /status|result|outcome|attended|selected/i],
  ['rating', /rating|score|marks/i],
  ['notes', /remark|note|comment|feedback|summary/i],
  ['source', /source|portal|ref/i],
];
function headMap(head) {
  const map = {};
  head.forEach((h, i) => {
    const t = clean(h, 60);
    if (!t) return;
    for (const [k, re] of COLS) if (map[k] === undefined && re.test(t)) {
      if (k === 'date' && /birth|dob|join/i.test(t)) continue;
      if (k === 'phone' && /e-?mail/i.test(t)) continue;
      map[k] = i; break;
    }
  });
  return map;
}
// a cell as people see it: Excel numbers come as 1.0 / 7.679373061E9 – show 1 / 7679373061
function cellText(v) {
  let t = v == null ? '' : String(v);
  if (/^-?\d+\.0+$/.test(t)) t = t.replace(/\.0+$/, '');
  else if (/^\d(\.\d+)?e\+?\d+$/i.test(t)) { const n = Number(t); if (Number.isSafeInteger(n)) t = String(n); }
  return t;
}
// a heading row: names the candidate column and at least one of phone / date / position
const isHead = (m) => m.name !== undefined && (m.phone !== undefined || m.date !== undefined || m.role !== undefined);
// a call outcome (a calling log, not an interview list): RNR, interested, call back, not interested …
const CALL_RE = /^(rnr|r\.n\.r|in?tre?st|interest|call\s*back|not\s*(in?tre?st|interest|reach|pick)|switch|busy|no\s*response|wrong|hold|ringing)/i;
// text that says an interview is (or was) on
const IV_RE = /(will|to|shall|going\s*to)\s+(attend|come)|interview|attended|selected|joined|join\s*on|schedul/i;
const NOT_IV = /already\s*done\s*with|not\s*(in?tre?st|interest)/i;
const WD = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
// the interview day from a call note: "today", "tomorrow", "Tuesday", "24/12" – else the day of the call
function ivDay(base, text) {
  if (!base) return '';
  const t = String(text || '').toLowerCase(), d = new Date(base + 'T12:00:00Z');
  const m = t.match(/\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/);
  if (m) { const y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : base.slice(0, 4); const r = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; if (!isNaN(Date.parse(r))) return r; }
  if (/tomorrow|tmrw|tommorow|tomorow/.test(t)) d.setUTCDate(d.getUTCDate() + 1);
  else if (!/today/.test(t)) { const w = t.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*day\b/); if (w) d.setUTCDate(d.getUTCDate() + ((WD[w[1]] - d.getUTCDay() + 7) % 7)); }
  return d.toISOString().slice(0, 10);
}
// rows of a sheet tab → candidates. The heading row is the first row (of the first 6) that names a candidate column
// and a position or status column (so an email list with names is not read as interviews). A tab that is a calling
// log (most statuses are call outcomes) gives only the rows that say an interview is on. Repeated heading rows
// (a new block each day) are skipped. With the sheet row of each candidate (1-based) – for the two-way sync.
function parseRows(values, tab = '') {
  const rows = (values || []).map((r) => (r || []).map((c) => cellText(c)));
  let hi = -1, map = {};
  for (let i = 0; i < Math.min(6, rows.length); i++) { const m = headMap(rows[i]); if (isHead(m) && (m.role !== undefined || m.status !== undefined || m.time !== undefined || m.interviewer !== undefined || (/interview/i.test(tab) && !/e-?mail|mail\s*id/i.test(tab)))) { hi = i; map = m; break; } }
  if (hi < 0) return { hi, map, items: [] };
  const headName = clean(rows[hi][map.name]).toLowerCase(), last = Math.max(...Object.values(map));
  const items = [], heads = [];
  let cur = '';
  rows.forEach((r, j) => {
    if (j <= hi) return;
    const g = (k) => (map[k] === undefined ? '' : clean(r[map[k]]));
    const name = g('name');
    if (name && name.toLowerCase() === headName) { heads.push(j + 1); return; }
    if (!name || /^(total|name|candidate|candidate name|sl\.?\s*no)$/i.test(name)) return;
    const d = day(g('date')); if (d) cur = d;
    const st = g('status').toLowerCase();
    const filled = Object.keys(map).filter((k) => g(k));
    // the status column onwards (feedback, remarks and the unnamed columns after them)
    const said = r.slice(map.status !== undefined ? map.status : last + 1).map((c) => clean(c)).filter(Boolean).join(' · ');
    items.push({ row: j + 1, filled, said, c: {
      name, phone: digits(g('phone')), email: g('email').toLowerCase(), role: g('role'), dept: g('dept'), date: d || cur, time: g('time'), mode: g('mode'),
      interviewer: g('interviewer'), notes: g('notes', 600), source: g('source') || (tab ? 'Sheet: ' + tab : 'Sheet'),
      status: /not\s*(come|attend)|no\s*show|absent/.test(st) ? 'noshow' : /resched/.test(st) ? 'resched' : /cancel/.test(st) ? 'cancelled' : /attend|done|taken|complet|select|reject|hold/.test(st) ? 'done' : 'scheduled',
      hrRating: score(g('rating')),
    } });
  });
  const calls = items.length >= 5 && !/interview/i.test(tab) && map.status !== undefined && items.filter((x) => CALL_RE.test(g0(x, map, rows))).length >= Math.max(3, 0.3 * items.filter((x) => g0(x, map, rows)).length);
  if (calls) {
    const keep = [];
    for (const x of items) {
      if (!IV_RE.test(x.said) || NOT_IV.test(x.said)) continue;
      const t = x.said.toLowerCase();
      x.c.status = /not\s*(come|attend)|did\s*n.?t\s*come|no\s*show/.test(t) ? 'noshow' : /attended|selected|joined|reject|taken/.test(t) ? 'done' : 'scheduled';
      x.c.date = ivDay(x.c.date, x.said);
      x.c.notes = clean(x.said, 600);
      x.filled = x.filled.filter((k) => k !== 'status' && k !== 'notes');
      keep.push(x);
    }
    return { hi, map, items: keep, calls: true, heads, total: items.length };
  }
  return { hi, map, items, heads };
}
const g0 = (x, map, rows) => clean((rows[x.row - 1] || [])[map.status]);
// meetings someone keeps in their sheet (a tab named Meetings / Schedule with a date and a details column)
function meetings(values, tab = '') {
  if (!/meet|schedul|appoint|visit/i.test(tab)) return [];
  const rows = (values || []).map((r) => (r || []).map((c) => cellText(c)));
  let hi = -1, m = {};
  for (let i = 0; i < Math.min(6, rows.length); i++) {
    const r = rows[i].map((c) => clean(c, 60));
    const f = (re) => r.findIndex((c) => re.test(c));
    const o = { date: r.findIndex((c) => /date|day/i.test(c) && !/month|birth/i.test(c)), what: f(/meeting|detail|agenda|subject|purpose|with|client|party|title/i), status: f(/status/i), time: f(/time|slot/i), where: f(/venue|place|location|where/i), note: f(/remark|note|out\s*come/i) };
    if (o.date >= 0 && o.what >= 0) { hi = i; m = o; break; }
  }
  if (hi < 0) return [];
  const out = [];
  rows.forEach((r, j) => {
    if (j <= hi) return;
    const g = (k) => (m[k] >= 0 ? clean(r[m[k]], 300) : '');
    const what = g('what'), d = day(g('date')), st = g('status');
    if (!what || !d || /^(meeting|details)/i.test(what)) return;
    if (/taken|done|complet|cancel|closed|over|held/i.test(st)) return;
    out.push({ kind: 'meeting', date: d, time: g('time'), title: what, detail: [g('where'), st].filter(Boolean).join(' · '), tab, row: j + 1 });
  });
  return out;
}
function parse(values, tab = '') { return parseRows(values, tab).items.map((x) => x.c); }
// a CRM field → its sheet column (headMap key), and the value written back to the sheet
const SHEET_KEY = { name: 'name', phone: 'phone', email: 'email', role: 'role', dept: 'dept', date: 'date', time: 'time', mode: 'mode', interviewer: 'interviewer', notes: 'notes', status: 'status', hrRating: 'rating' };
const STATUS_TEXT = { scheduled: 'Scheduled', done: 'Attended', noshow: 'Not attended', resched: 'Rescheduled', cancelled: 'Cancelled' };
function sheetValue(f, x) {
  if (f === 'status') return STATUS_TEXT[x.status] || '';
  if (f === 'hrRating') return x.hrRating ? String(x.hrRating) : '';
  if (f === 'date') return x.date ? x.date.split('-').reverse().join('/') : '';
  if (f === 'phone') return x.phone ? String(x.phone).replace(/^91(?=\d{10}$)/, '') : '';
  return x[f] == null ? '' : String(x[f]);
}
// the same person on the same day is not added twice
const keyOf = (c) => (c.phone || c.email || c.name.toLowerCase().replace(/\s+/g, ' ')) + '|' + (c.date || '');

// HR's interview format (the message they write after each interview):
//   19/12/2026 … Interview scheduled & Taken by Deeksha
//   Name : … / Position : … / Contact No : … / Current status : … / Can Join : … / Do u have 2 wheeler : …
//   Experience : … / Previous salary : … / Expected salary : … / Language : … / Reason for change : …
//   Over all Rating (Out of 5) - 3.5 / Work knowledge (Out of 5) - 3.5 / Communication Skills … / Language (Out of 5) …
//   Note : … / Over all Feedback : …
const SCORES = [['sOverall', 'Overall'], ['sKnow', 'Work knowledge'], ['sComm', 'Communication'], ['sLang', 'Language']];
const score = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(/\s+/g, '').replace(/,/g, '.')); return Number.isFinite(n) ? Math.min(5, Math.max(0, Math.round(n * 2) / 2)) : 0; };
const FIELDS = [
  ['sOverall', /over\s*all\s*rating|overall\s*score/i], ['sKnow', /knowledge/i], ['sComm', /communication/i], ['sLang', /language.*(out\s*of|rating|\/\s*5)/i],
  ['name', /^(candidate\s*)?name/i], ['role', /position|role|post|designation|applied/i], ['phone', /contact|phone|mobile|number/i], ['email', /e-?mail/i],
  ['current', /current\s*status|working\s*status/i], ['canJoin', /can\s*join|joining|notice/i], ['wheeler', /wheeler|bike|vehicle/i], ['exp', /experience/i],
  ['expSal', /expect/i], ['prevSal', /previous|last|current\s*(salary|ctc)|salary/i], ['langs', /language/i], ['reason', /reason/i],
  ['notes', /^note/i], ['hrNotes', /feedback|remark/i],
];
function parseText(text) {
  const out = {}, lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/[*_]/g, '').trim()).filter(Boolean);
  for (const l of lines) {
    if (!out.date) { const d = day(l.split(/\s+/)[0]); if (d) { out.date = d; const by = l.match(/taken\s*by\s*[:\-]?\s*([^,]+)$/i); if (by) out.interviewer = clean(by[1], 80); continue; } }
    const m = l.match(/^(.*?)(?:\s*[:：]\s*|\)\s*[-–]\s*|\s+[-–]\s*)(.*)$/);
    if (!m) continue;
    const key = m[1].trim(), val = m[2].trim();
    const f = FIELDS.find(([, re]) => re.test(key));
    if (!f || !val || out[f[0]] !== undefined) continue;
    out[f[0]] = f[0][0] === 's' && f[0] !== 'source' ? score(val) : f[0] === 'phone' ? (digits(val) || clean(val, 20)) : f[0] === 'wheeler' ? (/^y/i.test(val) ? 'yes' : /^n/i.test(val) ? 'no' : clean(val, 40)) : clean(val, f[0] === 'hrNotes' || f[0] === 'notes' ? 1000 : 160);
  }
  if (out.sOverall) out.hrRating = out.sOverall;
  return out;
}
// the candidates of a day HR rated 3.5 or more overall go to the admins by themselves (lib/crm.js, every evening)
const GOOD = 3.5;
const overall = (x) => Number(x.sOverall || x.hrRating || 0);
function summary(x) {
  const L = [`${x.name}${x.role ? ' – ' + x.role : ''}`];
  const add = (k, v) => { if (v) L.push(`${k}: ${v}`); };
  add('Contact', x.phone); add('Current status', x.current); add('Can join', x.canJoin); add('2 wheeler', x.wheeler); add('Experience', x.exp);
  add('Previous salary', x.prevSal); add('Expected salary', x.expSal); add('Languages', x.langs); add('Reason for change', x.reason);
  const sc = SCORES.filter(([k]) => x[k]).map(([k, n]) => `${n} ${x[k]}/5`); if (sc.length) L.push('Ratings: ' + sc.join(' · ')); else if (x.hrRating) L.push(`HR rating: ${x.hrRating}/5`);
  add('Note', x.notes); add('Overall feedback', x.hrNotes); add('Interview', [x.date, x.time, x.interviewer && 'taken by ' + x.interviewer].filter(Boolean).join(' '));
  return L.join('\n');
}

// what the page shows for one candidate
function view(x) {
  const steps = x.onboarding || {}, RC = require('./crm-recruit');
  const { forms, formToken, ...rest } = x; // the answers are opened one candidate at a time; the link only from "Send forms"
  return { ...rest, formsDone: RC.done(x), formScores: RC.scores(x), formsAll: RC.allDone(x), statusText: STATUS[x.status] || x.status, decisionText: x.decision ? DECISION[x.decision] : '', stage: x.decision === 'select' ? (steps.joined ? 'joined' : 'onboarding') : x.decision ? 'decided' : x.sentAt ? 'waiting' : 'calls' };
}
module.exports = { cellText, meetings, ivDay, parseRows, SHEET_KEY, sheetValue, STATUS, DECISION, STEPS, SCORES, GOOD, parse, parseText, score, overall, summary, day, digits, keyOf, view, clean };
