// HR → Interviews: interview calls, the admin's rating, and onboarding of the people selected.
// Stored in db.interviews. HR (and admin) add candidates by hand or import them from a Google Sheet; HR sends a
// candidate to the admins, who rate them (1–5) and decide (select / hold / reject); selected people move to Onboarding.
const STATUS = { scheduled: 'Scheduled', done: 'Interview taken', noshow: 'Did not come', resched: 'Rescheduled', cancelled: 'Cancelled' };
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
// rows of a sheet tab → candidates. The heading row is the first row (of the first 6) that names a candidate column.
function parse(values, tab = '') {
  const rows = (values || []).map((r) => (r || []).map((c) => (c == null ? '' : String(c))));
  let hi = -1, map = {};
  for (let i = 0; i < Math.min(6, rows.length); i++) { const m = headMap(rows[i]); if (m.name !== undefined && (m.phone !== undefined || m.date !== undefined || m.role !== undefined)) { hi = i; map = m; break; } }
  if (hi < 0) return [];
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const g = (k) => (map[k] === undefined ? '' : clean(r[map[k]]));
    const name = g('name');
    if (!name || /^(total|name|candidate)$/i.test(name)) continue;
    const st = g('status').toLowerCase();
    out.push({
      name, phone: digits(g('phone')), email: g('email').toLowerCase(), role: g('role'), dept: g('dept'), date: day(g('date')), time: g('time'), mode: g('mode'),
      interviewer: g('interviewer'), notes: g('notes', 600), source: g('source') || (tab ? 'Sheet: ' + tab : 'Sheet'),
      status: /not\s*(come|attend)|no\s*show|absent/.test(st) ? 'noshow' : /resched/.test(st) ? 'resched' : /cancel/.test(st) ? 'cancelled' : /attend|done|taken|complet|select|reject|hold/.test(st) ? 'done' : 'scheduled',
      hrRating: Math.min(5, Math.max(0, Math.round(parseFloat(g('rating')) || 0))),
    });
  }
  return out;
}
// the same person on the same day is not added twice
const keyOf = (c) => (c.phone || c.email || c.name.toLowerCase().replace(/\s+/g, ' ')) + '|' + (c.date || '');

// what the page shows for one candidate
function view(x) {
  const steps = x.onboarding || {};
  return { ...x, statusText: STATUS[x.status] || x.status, decisionText: x.decision ? DECISION[x.decision] : '', stage: x.decision === 'select' ? (steps.joined ? 'joined' : 'onboarding') : x.decision ? 'decided' : x.sentAt ? 'waiting' : 'calls' };
}
module.exports = { STATUS, DECISION, STEPS, parse, day, digits, keyOf, view, clean };
