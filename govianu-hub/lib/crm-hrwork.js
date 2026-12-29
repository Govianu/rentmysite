// HR work, day by day, read from each HR person's own Google Sheet (and the walk-in job application form's responses):
//   professional network – rows added per day in the network / database / email-list tabs (and how many were connected)
//   interviews scheduled – the interview schedule tab, per day
//   interviews taken     – the "interviews taken" tab, per day, split by who took it (Interviewed by) and who scheduled it
//   meetings             – the meetings tab(s), per day, and how many were held
//   calling log          – a month tab of calls (Date, Contact, Status, Feedback, Remarks): calls made, connected (any
//                          status but RNR / not reachable / switched off …), interviews fixed ("will attend the interview
//                          on …"), and candidates who attended (Remarks)
// Only counts are kept (no names or numbers), so this is light to store and safe to show.
const IV = require('./crm-interviews');

const clean = (v, n = 120) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const TARGET = { pn: 200, conn: 40 };
const V = 4; // counted by this version: a sheet counted by an older one is read again

// which kind of tab this is, from its title
function kindOf(title) {
  const t = String(title || '');
  if (/interview/i.test(t) && /taken|done|conduct|held/i.test(t)) return 'taken';
  if (/interview/i.test(t) && /sched|call|line\s*up/i.test(t)) return 'sched';
  if (/meeting|\bmom\b/i.test(t) && !/^mom$/i.test(t.trim())) return 'meet';
  if (/professional|network|data\s*base|database|e-?mail\s*id|contacts?/i.test(t)) return 'pn';
  return '';
}
// the heading row (one of the first 6) and the column for each thing we need
function heads(rows, kind) {
  for (let i = 0; i < Math.min(6, rows.length); i++) {
    const r = rows[i].map((c) => clean(c, 60));
    const f = (re, not) => r.findIndex((c) => re.test(c) && !(not && not.test(c)));
    const m = {
      date: kind === 'taken' ? f(/interview\s*date|^date/i) : kind === 'sched' ? f(/^date|interview\s*date|schedul(ed)?\s*(on|for|date)|last\s*mention/i)
        : kind === 'pn' ? f(/date|latest.*call|called\s*on|^day/i, /birth|dob|join/i) : f(/date|^day/i, /birth|month/i),
      by: f(/interview(ed|er)?\s*by|taken\s*by|interviewer/i),
      phone: f(/mobile|phone|contact\s*(no|num)|whats\s*app/i),
      mail: f(/e-?mail/i),
      name: f(/name/i, /^business/i),
      det: f(/detail|agenda|purpose|company|client/i),
      sched: f(/schedul(ed)?\s*by/i),
      conn: f(/connect|call\s*status|^status|response|picked|answered/i),
      status: f(/status|out\s*come/i),
      feed: f(/feed\s*back/i),
      remark: f(/remark/i),
    };
    if (kind === 'sched' && m.date < 0) m.date = f(/first\s*mention|mention|date/i);
    if (m.date >= 0) return { hi: i, m };
  }
  return { hi: -1, m: {} };
}
const yes = (v) => /connect|yes|spoke|talked|interest|answer|picked|done|called/i.test(v) && !/not\s*(connect|interest|answer|picked|reach)|no\s*answer|\bno\b|busy|switch|unreach|wrong/i.test(v);
const notConn = (v) => !v || /\brnr\b|ring|not\s*(reach|pick|answer|connect|respond)|switch|busy|no\s*(answer|response)|unreach|^nill?$|^na$|invalid|wrong|out\s*of|disconnect/i.test(v);
// connected: the status is a call outcome (a position typed into the Status column by mistake is not)
const spoke = (v) => !notConn(v) && /in?te?rest|call\s*back|hold|reject|select|join|attend|later|think|spoke|talk|connect|^yes|follow|schedul|walk|negotiat|expect|confirm/i.test(v);
const fixed = (v) => /will\s*(attend|come|visit)|interview\s*(on|at|fixed|schedul)|schedul|line\s*d?\s*up/i.test(v) && !/not\s*(attend|come|interest)|already\s*(done|attended)/i.test(v);
const attended = (v) => /attend|came|visited|selected|rejected|on\s*hold|joined|interview\s*done/i.test(v) && !/not\s*(attend|come)|will\s*attend|didn|did\s*not/i.test(v);
const MONTH_TAB = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*'?\d{2,4}|calling|call\s*log|daily\s*call/i;
// a calling log: Date, a phone column and a Status column, in a month tab (or with RNRs in it)
function callLog(rows, title) {
  const { hi, m } = heads(rows, 'call');
  if (hi < 0 || m.phone < 0 || m.status < 0) return false;
  if (MONTH_TAB.test(title)) return true;
  return rows.slice(hi + 1).filter((r) => /\brnr\b/i.test(clean(r[m.status]))).length >= 3;
}
const held = (v) => /held|done|taken|complet|over|closed|attended/i.test(v);

// the counts for one sheet: { days: { 'YYYY-MM-DD': { pn, conn, sched, taken, meet, met } }, takenBy: { day: { name: n } }, schedBy: {...}, tabs: {kind: [titles]}, size,
//   list: [{ d, k, name, phone, note, by }] – who is behind each number (the last 45 days), to open from the dashboard }
// A database row whose date column is an interview call date counts as an interview scheduled on the day that date first
// appears (it is not "connected": connected is typed in by HR until calls are tracked).
// Professional network (a database of numbers): `seen` (kept between syncs, one entry per number: { a: day added, c: day
// connected }) gives the day each number first appeared and the day it was first connected – a database row has no
// "added on" date. A row whose date column is an interview call / meeting date counts as connected the day that date
// first appears, and as a meeting on the date itself. On the very first read, numbers already there count on their own
// date if they have one, else on no day (so the existing database is not counted as added today).
function fromTabs(tabs, todayStr, seen = {}) {
  const out = { v: V, days: {}, takenBy: {}, schedBy: {}, tabs: {}, size: 0, list: [] };
  const from45 = todayStr ? addDays(todayStr, -45) : '';
  const note = (d, k, x) => { if (d >= from45 && out.list.length < 4000) out.list.push({ d, k, ...x }); };
  const first = !seen._, present = new Set();
  const upto = (d) => (d && todayStr && d > todayStr ? todayStr : d);
  const max = todayStr ? addDays(todayStr, 60) : '9999'; // a typo'd year far ahead is ignored
  const bump = (d, k, n = 1) => { (out.days[d] ||= { pn: 0, called: 0, conn: 0, sched: 0, att: 0, taken: 0, meet: 0, met: 0 })[k] += n; };
  for (const t of tabs || []) {
    const rows = (t.values || []).map((r) => (r || []).map((c) => IV.cellText(c)));
    let kind = kindOf(t.title);
    if (!kind && callLog(rows, t.title)) kind = 'call';
    if (!kind) continue;
    const { hi, m } = heads(rows, kind);
    if (hi < 0) continue;
    (out.tabs[kind] ||= []).push(t.title);
    const callCol = kind === 'pn' && /interview|call|meet|schedul|follow/i.test(rows[hi][m.date] || '');
    let cur = '';
    for (const r of rows.slice(hi + 1)) {
      const cells = r.map((c) => clean(c));
      if (!cells.some(Boolean)) continue;
      const raw = cells[m.date] || '';
      if (kind === 'pn') {
        // a database row: no date = not called yet (never the date of the row above)
        let d = IV.day(raw); if (d && (d > max || d < '2024-01-01')) d = '';
        const ph = m.phone >= 0 ? IV.digits(cells[m.phone]).slice(-10) : '', ml = m.mail >= 0 ? (cells[m.mail] || '').toLowerCase() : '';
        const k = ph.length >= 8 ? ph : /@/.test(ml) ? ml : m.name >= 0 && cells[m.name] ? t.title + '|' + cells[m.name].toLowerCase() : '';
        if (!k || present.has(k)) continue;
        present.add(k);
        const e = seen[k] ||= { a: d && !callCol ? upto(d) : first ? upto(d) || '' : todayStr || '', c: '' };
        e.n = m.name >= 0 ? clean(cells[m.name], 60) : e.n || '';
        const hit = (callCol && d) || (m.conn >= 0 && yes(cells[m.conn] || ''));
        if (hit && !e.c) { e.c = d ? upto(d) : first ? '' : todayStr || ''; e.k = callCol ? 'sched' : 'conn'; }
        if (callCol && d) { e.dt = d; if (e.c && !e.k) e.k = 'sched'; } // counted as connected by an older version
        continue;
      }
      const d = IV.day(raw) || (raw ? '' : cur);
      if (!d) continue;
      if (raw) cur = d;
      if (d > max || d < '2024-01-01') continue;
      const who = { name: m.name >= 0 ? clean(cells[m.name], 60) : '', phone: m.phone >= 0 ? IV.digits(cells[m.phone]).slice(-10) : '' };
      if (kind === 'call') {
        bump(d, 'called');
        const st = cells[m.status] || '', fb = m.feed >= 0 ? cells[m.feed] || '' : '', rm = m.remark >= 0 ? cells.slice(m.remark).filter(Boolean).join(' ') : '';
        const said = [st, fb].filter(Boolean).join(' – ').slice(0, 140);
        note(d, 'called', { ...who, note: said });
        if (spoke(st) || fixed(fb)) { bump(d, 'conn'); note(d, 'conn', { ...who, note: said }); } // an interview fixed means they spoke, whatever the Status says
        if (fixed(fb) || fixed(st)) { bump(d, 'sched'); note(d, 'sched', { ...who, note: fb.slice(0, 140) }); }
        if (rm && attended(rm)) {
          // attended: on the interview's date when the feedback names one ("… on 02/12/2026", "today", "tomorrow"), else the call's
          const x = fb.match(/(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})/), iv = x ? IV.day(x[1]) : /tom+or+ow/i.test(fb) ? addDays(d, 1) : '';
          const ad = iv && iv <= max && iv >= d ? iv : d;
          bump(ad, 'att'); note(ad, 'att', { ...who, note: rm.slice(0, 140) });
        }
        continue;
      }
      else if (kind === 'sched') { bump(d, 'sched'); note(d, 'sched', { ...who, note: m.status >= 0 ? cells[m.status] : '', by: m.sched >= 0 ? clean(cells[m.sched], 40).toLowerCase() : '' }); const s = m.sched >= 0 ? clean(cells[m.sched], 40) : ''; if (s) ((out.schedBy[d] ||= {})[s.toLowerCase()] = ((out.schedBy[d] || {})[s.toLowerCase()] || 0) + 1); }
      else if (kind === 'taken') {
        bump(d, 'taken');
        const b = m.by >= 0 ? clean(cells[m.by], 40).toLowerCase() : '';
        note(d, 'taken', { ...who, note: m.status >= 0 ? cells[m.status] : '', by: b });
        if (b) (out.takenBy[d] ||= {})[b] = (out.takenBy[d][b] || 0) + 1;
      } else if (kind === 'meet') { bump(d, 'meet'); note(d, 'meet', { name: m.det >= 0 ? clean(cells[m.det], 80) : who.name, phone: who.phone, note: m.status >= 0 ? cells[m.status] : '' }); if (m.status >= 0 && held(cells[m.status] || '')) bump(d, 'met'); }
    }
  }
  // the network, per day, from what has been seen (a number counts once, even if it is in two tabs)
  for (const [k, e] of Object.entries(seen)) {
    if (k === '_' || !e) continue;
    if (e.a) { bump(e.a, 'pn'); note(e.a, 'pn', { name: e.n || '', phone: /^\d+$/.test(k) ? k : '' }); }
    if (e.c) { bump(e.c, e.k || 'conn'); note(e.c, e.k || 'conn', { name: e.n || '', phone: /^\d+$/.test(k) ? k : '', note: e.dt ? 'Interview call on ' + e.dt.split('-').reverse().join('-') : '' }); }
  }
  out.size = present.size;
  if (present.size || out.tabs.pn) seen._ = 1;
  return out;
}
function addDays(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

// the job application form's responses: per day, and the last few people (for the HR person who owns the form)
function fromForm(values) {
  const rows = (values || []).map((r) => (r || []).map((c) => clean(IV.cellText(c), 200)));
  const head = rows[0] || [], f = (re) => head.findIndex((c) => re.test(c));
  const col = { at: f(/timestamp/i), date: f(/^date/i), name: f(/name/i), phone: f(/phone|mobile|contact/i), role: f(/position|post|role/i), dept: f(/department/i), exp: f(/experience/i), exp2: f(/expected/i), status: f(/current\s*status/i), join: f(/join|notice/i) };
  const days = {}, list = [];
  for (const r of rows.slice(1)) {
    const g = (k) => (col[k] >= 0 ? r[col[k]] || '' : '');
    if (!g('name') && !g('phone')) continue;
    const d = IV.day(g('at').split(' ')[0]) || IV.day(g('date'));
    if (!d) continue;
    days[d] = (days[d] || 0) + 1;
    list.push({ date: d, name: g('name'), phone: IV.digits(g('phone')), role: g('role') || g('dept'), exp: g('exp'), expSal: g('exp2'), status: g('status'), join: g('join') });
  }
  // newest first (rows are usually oldest first; a stable sort keeps the sheet's order within a day, latest on top)
  return { days, list: list.reverse().sort((x, y) => y.date.localeCompare(x.date)).slice(0, 150) };
}

// someone's numbers: their own sheet's counts, plus interviews they took (or scheduled) that sit in another HR sheet
function personDays(u, sheets, form, manual) {
  const first = String(u.name || '').trim().split(/\s+/)[0].toLowerCase();
  const me = (n) => first && (n === first || n.split(/[\s,/&]+/).includes(first));
  const days = {};
  const add = (d, k, n) => { if (!n) return; (days[d] ||= { pn: 0, called: 0, conn: 0, sched: 0, att: 0, taken: 0, meet: 0, met: 0, forms: 0 })[k] += n; };
  for (const [uid, w] of Object.entries(sheets)) {
    if (!w) continue;
    const own = uid === u.id;
    for (const [d, c] of Object.entries(w.days || {})) {
      if (own) for (const k of ['pn', 'called', 'conn', 'att', 'meet', 'met']) add(d, k, c[k] || 0);
      // interviews: by name when the sheet says who; otherwise the sheet's owner
      const tb = w.takenBy?.[d], sb = w.schedBy?.[d];
      const tMine = tb ? Object.entries(tb).filter(([n]) => me(n)).reduce((a, [, n]) => a + n, 0) : 0;
      const tNamed = tb ? Object.values(tb).reduce((a, n) => a + n, 0) : 0;
      add(d, 'taken', tMine + (own ? (c.taken || 0) - tNamed : 0));
      // scheduled: the owner's schedule tab; a "Scheduled by" name in someone else's sheet counts for that person
      const sMine = !own && sb ? Object.entries(sb).filter(([n]) => me(n)).reduce((a, [, n]) => a + n, 0) : 0;
      add(d, 'sched', sMine + (own ? c.sched || 0 : 0));
    }
  }
  if (form) for (const [d, n] of Object.entries(form.days || {})) add(d, 'forms', n);
  // connected typed in by the person (until calls are tracked): that day's number is theirs
  for (const [d, n] of Object.entries(manual || {})) { add(d, 'conn', 0.0001); days[d].conn = Number(n) || 0; }
  return days;
}
// the people behind one number on one day: their own sheet's rows, and interviews someone took / scheduled in another sheet
function personList(u, sheets, d, k) {
  const first = String(u.name || '').trim().split(/\s+/)[0].toLowerCase();
  const me = (n) => first && (n === first || String(n).split(/[\s,/&]+/).includes(first));
  const out = [];
  for (const [uid, w] of Object.entries(sheets)) for (const x of (w && w.list) || []) {
    if (x.d !== d || x.k !== k) continue;
    const own = uid === u.id;
    if (k === 'taken' ? (x.by ? me(x.by) : own) : k === 'sched' && !own ? x.by && me(x.by) : own) out.push(x);
  }
  return out;
}
// today, this month, till date and the last N days as a list (newest first)
function summary(days, todayStr, n = 14) {
  const z = () => ({ pn: 0, called: 0, conn: 0, sched: 0, att: 0, taken: 0, meet: 0, met: 0, forms: 0 });
  const month = z(), total = z(), mk = todayStr.slice(0, 7);
  for (const [d, c] of Object.entries(days)) if (d <= todayStr) for (const k of Object.keys(month)) { total[k] += c[k] || 0; if (d.slice(0, 7) === mk) month[k] += c[k] || 0; }
  const list = [];
  for (let i = 0; i < n; i++) { const d = addDays(todayStr, -i); list.push({ date: d, ...z(), ...(days[d] || {}) }); }
  const ahead = Object.entries(days).filter(([d]) => d > todayStr).reduce((a, [, c]) => a + (c.sched || 0) + (c.meet || 0), 0);
  return { today: { ...z(), ...(days[todayStr] || {}) }, month, total, days: list, ahead };
}

// what each number is called (dashboard and email), in this order
const LABELS = [['pn', 'professional network added'], ['called', 'calls made'], ['conn', 'connected'], ['sched', 'interviews scheduled'], ['att', 'attended the interview'], ['taken', 'interviews taken'], ['meet', 'meetings / interview calls'], ['forms', 'walk-in applications (gate form)']];
module.exports = { personList, V, LABELS, TARGET, kindOf, fromTabs, fromForm, personDays, summary, addDays };
