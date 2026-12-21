// Tasks and daily activity from each person's own linked sheets (My sheets).
// - A "task tab" has a column headed Task (not Task ID / Task allotted by) and usually a Status column. Its open rows and
//   the rows finished today are the person's "My tasks today"; a row whose status says Done / Completed / Closed … is ticked.
// - Any other dated tab is an activity log (Professional Network, Interviews taken, Meetings …): the rows dated today are
//   counted for the end-of-day report.
// Pure functions: crm.js reads the sheets and keeps what was seen in db.sheetSeen (to know when a row turned done).
'use strict';

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const norm = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// "20-12-2026", "20/12/26", "20-Dec", "21 Dec 26", "Dec 20, 2026", "2026-12-20", an Excel day number → yyyy-mm-dd
// (a date without a year gets the year that puts it nearest to today)
function dateOf(v, today) {
  const t = clean(v); if (!t) return '';
  const ty = +today.slice(0, 4);
  const near = (d, m) => {
    let best = '', gap = Infinity;
    for (const y of [ty - 1, ty, ty + 1]) { const s = `${y}-${pad(m)}-${pad(d)}`, g = Math.abs(Date.parse(s) - Date.parse(today)); if (g < gap) { gap = g; best = s; } }
    return best;
  };
  const ok = (d, m) => d >= 1 && d <= 31 && m >= 1 && m <= 12;
  let m;
  if (/^\d{5}(\.\d+)?$/.test(t)) { const n = Math.round(+t); if (n > 30000 && n < 60000) return new Date(Date.UTC(1899, 11, 30) + n * 864e5).toISOString().slice(0, 10); }
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return ok(+m[3], +m[2]) ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : '';
  if ((m = t.match(/^(\d{1,2})\s*[-./]+\s*(\d{1,2})\s*[-./]+\s*(\d{2,4})\b/))) { let y = +m[3]; if (y < 100) y += 2000; return ok(+m[1], +m[2]) && y > 2000 && y < 2100 ? `${y}-${pad(m[2])}-${pad(m[1])}` : ''; }
  const mon = (w) => MON[w.toLowerCase().slice(0, 4)] || MON[w.toLowerCase().slice(0, 3)] || 0;
  if ((m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-./]*([a-z]{3,9})\.?(?:[\s\-./,']*(\d{2,4}))?\b/i)) && mon(m[2])) {
    const mo = mon(m[2]);
    if (!ok(+m[1], mo)) return '';
    if (m[3]) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(mo)}-${pad(m[1])}`; }
    return near(+m[1], mo);
  }
  if ((m = t.match(/^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/i))) {
    const mo = mon(m[1]);
    if (!mo || !ok(+m[2], mo)) return '';
    return m[3] ? `${m[3]}-${pad(mo)}-${pad(m[2])}` : near(+m[2], mo);
  }
  return '';
}

const DONE = /^(done|completed?|closed|finished|over|yes|y|taken|submitted|resolved|ok|okay|delivered|sent|paid|cleared|achieved|✓|✔|☑)\b|\b(done|completed|finished|closed|resolved)\b|[✓✔☑]/i;
const NOT_DONE = /not\s*(yet\s*)?(done|complete|finish)|pending|partial|in\s*progress|ongoing|waiting|hold|scheduled|planned|tomorrow|re-?schedul|postpon|cancel/i;
const isDone = (s) => Boolean(s) && DONE.test(s) && !NOT_DONE.test(s);

// the columns of one tab (head = header cells)
function columns(head) {
  const h = head.map(clean);
  const find = (re, not) => h.findIndex((c) => re.test(c) && !(not && not.test(c)));
  const task = (() => {
    const a = find(/\btasks?\b/i, /\bid\b|no\.?$|\bnum|allot|assign|\bby\b|date|status|type|categor|count/i);
    return a > -1 ? a : find(/^(to\s*-?\s*do|work|work\s*details|activity|action\s*items?|description|particulars|job)$/i);
  })();
  return {
    task, status: find(/status|done\??$|complet|progress/i), date: find(/date|\bday\b/i, /due|deadline|target|birth|join/i),
    due: find(/due|deadline|target/i), id: find(/task\s*id|ref/i), detail: find(/detail|remark|description|note|summary/i, /status/i), by: find(/allot|assign|given\s*by|\bby\b/i),
  };
}

// one person's sheets (userSheetReader output: [{ title, tabs: [{ title, head, rows }] }]) → today's tasks and activity
// seen: { [key]: { first, doneAt } } from earlier reads (rows that turned done today count as done today)
function extract(sheets, today, seen = {}) {
  const tasks = [], activity = [], week = { done: 0, items: [] };
  const weekAgo = new Date(Date.parse(today) - 6 * 864e5).toISOString().slice(0, 10);
  for (const sh of sheets || []) {
    for (const tab of sh.tabs || []) {
      const head = tab.head || [], rows = tab.rows || [], c = columns(head);
      const name = clean(tab.title);
      if (c.task > -1) {
        for (const r of rows) {
          const title = clean(r[c.task]); if (!title || title.length < 2) continue;
          const date = c.date > -1 ? dateOf(r[c.date], today) : '';
          if (date && date > today) continue; // planned for later
          const status = c.status > -1 ? clean(r[c.status]) : '';
          const done = isDone(status);
          // finished in the last 7 days (by the row's date), for "Done this week"
          if (done && date && date >= weekAgo && date <= today) { week.done++; if (week.items.length < 8) week.items.push({ title: title.slice(0, 120), date }); }
          const idv = c.id > -1 ? clean(r[c.id]) : '';
          const key = 's:' + norm(name).slice(0, 20) + ':' + (idv ? norm(idv) : norm(title).slice(0, 40) + ':' + date);
          const was = seen[key];
          const doneToday = done && (date === today || (was && was.doneAt && was.doneDay === today) || (was && !was.done));
          const old = date && Date.parse(today) - Date.parse(date) > 30 * 864e5;
          if (done ? !doneToday : old) continue; // finished earlier, or an open row older than a month
          const detail = c.detail > -1 && c.detail !== c.task ? clean(r[c.detail]) : '';
          tasks.push({ key, title: title.slice(0, 160), detail: detail.slice(0, 200), status: status.slice(0, 60), done, date, tab: name, sheet: clean(sh.title), by: c.by > -1 ? clean(r[c.by]).slice(0, 40) : '' });
        }
      } else if (c.date > -1 || (tab.dates || []).some(Boolean)) {
        // an activity log: count today's rows
        const n = rows.filter((r, i) => (c.date > -1 ? dateOf(r[c.date], today) : dateOf(tab.dates[i], today)) === today && r.filter((x) => clean(x)).length >= 2).length;
        if (n) activity.push({ tab: name, sheet: clean(sh.title), n });
      }
    }
  }
  // newest first; open ones first, then finished; at most 20
  tasks.sort((a, b) => (a.done - b.done) || (b.date || '').localeCompare(a.date || ''));
  const seenKeys = new Set();
  return { tasks: tasks.filter((t) => !seenKeys.has(t.key) && seenKeys.add(t.key)).slice(0, 20), activity, week };
}

// what changed since the last read: rows that turned done (for the tick log), and the new "seen" record
function diff(tasks, today, seen = {}, now = Date.now()) {
  const next = { ...seen }, turned = [];
  for (const t of tasks) {
    const was = seen[t.key];
    if (t.done && !(was && was.done)) { turned.push(t); next[t.key] = { done: true, doneAt: now, doneDay: today, first: was?.first || now }; }
    else if (!was) next[t.key] = { done: t.done, first: now, ...(t.done ? { doneAt: now, doneDay: today } : {}) };
    else if (!t.done && was.done) next[t.key] = { done: false, first: was.first };
  }
  // forget rows not seen for 45 days
  for (const [k, v] of Object.entries(next)) if (now - (v.doneAt || v.first || now) > 45 * 864e5 && !tasks.some((t) => t.key === k)) delete next[k];
  return { seen: next, turned };
}

module.exports = { dateOf, columns, extract, diff, isDone };
