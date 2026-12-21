// Timed tasks: every department (or one person) has a daily timetable – "09:00-11:00 Professional network". The person
// starts each task on My day; when a task's time is over and they have not started the next one, the dashboard asks
// why (the answer goes to the admin). Every 2 hours it also asks "what are you doing right now?". Admins see everyone
// live on the Ongoing tasks page, and every 3 hours a report of all departments is emailed.
//
// Data: db.settings.worktime = { dept: { key: text }, person: { uid: text }, grace, checkEvery, reportEvery, reportTo }
//       db.worklog = [{ id, uid, date, kind: 'start'|'reason'|'now', title, slot, text, at }]
'use strict';

let D = null; // { db, save, now, today, uid, userById, deptsOf, DEPT, DEPARTMENTS, onLeave, minOf, officeMail }
const init = (deps) => { D = deps; };

const DEF = { grace: 10, checkEvery: 120, reportEvery: 180 };
const cfg = () => ({ ...DEF, dept: {}, person: {}, reportTo: '', ...(D.db.settings.worktime || {}) });
const log = () => (D.db.worklog ||= []);
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// "09:00-11:00 Professional network", "9-11am Calls", "2:30 pm – 4 pm Site visit" → { from, to, title } (minutes)
function parseTime(t, pm) {
  const m = String(t).trim().toLowerCase().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = +m[1]; const mi = +(m[2] || 0), ap = m[3] || pm || '';
  if (h > 23 || mi > 59) return null;
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 7) h += 12; // "2-4" in an office day means 2 pm – 4 pm
  return h * 60 + mi;
}
function parse(text) {
  const out = [], bad = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\s*(?:-|–|—|to)\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\s*[:\-–]?\s*(.+)$/i);
    if (!m) { bad.push(line); continue; }
    const ap1 = /am|pm/i.test(m[1]), endAp = (m[2].match(/am|pm/i) || [''])[0].toLowerCase();
    let from = parseTime(m[1], ap1 ? '' : endAp);
    const to = parseTime(m[2]);
    // "11-1pm": the pm belongs to the end only
    if (!ap1 && endAp && from != null && to != null && from >= to) from = parseTime(m[1], endAp === 'pm' ? 'am' : '');
    if (from == null || to == null || to <= from) { bad.push(line); continue; }
    out.push({ from, to, title: m[3].trim().slice(0, 120) });
  }
  out.sort((a, b) => a.from - b.from);
  return { slots: out, bad };
}
const slotText = (s) => `${hm(s.from)}–${hm(s.to)}`;
function slotsFor(u) {
  const c = cfg();
  if (c.person[u.id]) return parse(c.person[u.id]).slots;
  for (const k of D.deptsOf(u).concat(u.role === 'hr' ? ['hrop'] : [])) if (c.dept[k]) return parse(c.dept[k]).slots;
  return [];
}

// where one person is right now
function state(u, at = D.now()) {
  const d = D.today(), c = cfg(), mins = D.minOf(at);
  const slots = slotsFor(u);
  const mine = log().filter((x) => x.uid === u.id && x.date === d).sort((a, b) => a.at - b.at);
  const starts = mine.filter((x) => x.kind === 'start');
  const active = starts[starts.length - 1] || null;
  const att = D.db.attendance.find((x) => x.uid === u.id && x.date === d) || null;
  const out = (D.db.outings || []).find((o) => o.uid === u.id && o.date === d && !o.back) || null;
  const leave = D.onLeave(u.id, d);
  const working = Boolean(att?.in && !att.out && !leave);
  const nowSlot = slots.findIndex((s) => mins >= s.from && mins < s.to);
  const done = new Set(starts.filter((x) => x.slot >= 0).map((x) => x.slot));
  // overrun: the last slot whose time (plus grace) is over, when nothing after it has been started
  let overrun = null;
  if (working && !out && slots.length) {
    let k = -1;
    slots.forEach((s, i) => { if (mins >= s.to + c.grace && Date.parse(`${d}T${hm(s.to)}:00+05:30`) > (att.in || 0)) k = i; });
    const on = active && active.slot >= 0 ? active.slot : -1;
    if (k >= 0 && on <= k) {
      const answered = mine.some((x) => x.kind === 'reason' && x.slot === k);
      const next = slots[k + 1] && !done.has(k + 1) ? k + 1 : slots.findIndex((s, i) => i > k && !done.has(i));
      overrun = { slot: k, title: slots[k].title, time: slotText(slots[k]), next, nextTitle: next >= 0 ? slots[next].title : '', answered, onTitle: active ? active.title : '' };
    }
  }
  // "what are you doing right now?" – every checkEvery minutes of the working day
  const lastAct = Math.max(att?.in || 0, ...mine.map((x) => x.at));
  const checkDue = working && !out && at - lastAct >= c.checkEvery * 60_000;
  const lastNow = [...mine].reverse().find((x) => x.kind === 'now') || null;
  const lastReason = [...mine].reverse().find((x) => x.kind === 'reason') || null;
  return {
    slots: slots.map((s, i) => ({ ...s, time: slotText(s), i, now: i === nowSlot, started: done.has(i), active: Boolean(active && active.slot === i) })),
    active: active && { title: active.title, slot: active.slot, at: active.at, time: active.slot >= 0 && slots[active.slot] ? slotText(slots[active.slot]) : '' },
    nowSlot, overrun, checkDue: Boolean(checkDue), checkEvery: c.checkEvery,
    lastNow: lastNow && { text: lastNow.text, at: lastNow.at }, lastReason: lastReason && { text: lastReason.text, at: lastReason.at, title: lastReason.title },
    working, loggedIn: Boolean(att?.in), loggedOut: Boolean(att?.out), out: out && { reason: out.reason, note: out.note || '', at: out.out }, leave: Boolean(leave),
    log: mine.map((x) => ({ kind: x.kind, title: x.title || '', text: x.text || '', at: x.at })),
  };
}

const add = (u, e) => { const x = { id: D.uid(), uid: u.id, date: D.today(), at: D.now(), ...e }; log().push(x); trim(); D.save(); return x; };
// keep 60 days
function trim() {
  const l = log(); if (l.length < 5000) return;
  const cut = new Date(D.now() - 60 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  D.db.worklog = l.filter((x) => x.date >= cut);
}
function start(u, body) {
  const slots = slotsFor(u), i = Number.isInteger(+body.slot) && body.slot !== '' && body.slot != null ? +body.slot : -1;
  const title = i >= 0 && slots[i] ? slots[i].title : String(body.title || '').trim().slice(0, 160);
  if (!title) throw Object.assign(new Error('Choose a task or write what you are starting'), { status: 400 });
  add(u, { kind: 'start', slot: i >= 0 && slots[i] ? i : -1, title });
  return state(u);
}
function reason(u, body) {
  const text = String(body.text || '').trim().slice(0, 500);
  if (text.length < 3) throw Object.assign(new Error('Please write the reason'), { status: 400 });
  const st = state(u);
  add(u, { kind: 'reason', slot: st.overrun ? st.overrun.slot : -1, title: st.overrun ? st.overrun.title : (st.active ? st.active.title : ''), text });
  return state(u);
}
function checkIn(u, body) {
  const text = String(body.text || '').trim().slice(0, 500);
  if (text.length < 2) throw Object.assign(new Error('Write what you are doing'), { status: 400 });
  add(u, { kind: 'now', title: state(u).active?.title || '', text });
  return state(u);
}

const staff = () => D.db.users.filter((u) => u.active !== false && u.role !== 'admin');
const teamOf = (u) => D.deptsOf(u)[0] || (u.role === 'hr' ? 'hrop' : '');
function statusWord(s) {
  if (s.leave) return 'On leave';
  if (!s.loggedIn) return 'Not logged in';
  if (s.loggedOut) return 'Logged out';
  if (s.out) return 'Out – ' + s.out.reason + (s.out.note ? ': ' + s.out.note : '');
  if (s.overrun && !s.overrun.answered) return 'Time over – no reason yet';
  if (s.overrun) return 'Time over – reason given';
  return 'Working';
}
function ongoing() {
  const order = D.DEPARTMENTS.map((d) => d.key);
  const rows = staff().map((u) => {
    const s = state(u), k = teamOf(u);
    return {
      uid: u.id, name: u.name, dept: k, deptName: D.DEPT[k]?.name || (k === 'hrop' ? 'HR' : 'Others'), status: statusWord(s),
      flag: s.overrun && !s.overrun.answered ? 'bad' : s.overrun || s.out ? 'warn' : s.working ? 'ok' : '',
      task: s.active ? s.active.title : '', since: s.active ? s.active.at : null, time: s.active ? s.active.time : '',
      plan: s.nowSlot >= 0 ? s.slots[s.nowSlot].title + ' (' + s.slots[s.nowSlot].time + ')' : '',
      overrun: s.overrun, reason: s.lastReason, lastNow: s.lastNow, hasSlots: s.slots.length > 0,
    };
  }).sort((a, b) => (order.indexOf(a.dept) < 0 ? 99 : order.indexOf(a.dept)) - (order.indexOf(b.dept) < 0 ? 99 : order.indexOf(b.dept)) || a.name.localeCompare(b.name));
  const d = D.today(), names = Object.fromEntries(D.db.users.map((u) => [u.id, u.name]));
  const feed = log().filter((x) => x.date === d).sort((a, b) => b.at - a.at).slice(0, 80).map((x) => ({ name: names[x.uid] || '?', kind: x.kind, title: x.title || '', text: x.text || '', at: x.at }));
  return { rows, feed, settings: settingsOut() };
}

function settingsOut() {
  const c = cfg();
  const admins = D.db.users.filter((u) => u.active !== false && u.role === 'admin').map((u) => u.email);
  return {
    dept: c.dept, person: c.person, grace: c.grace, checkEvery: c.checkEvery, reportEvery: c.reportEvery, reportTo: c.reportTo,
    defaultTo: admins, lastReport: c.lastReport || null, reportError: c.reportError || '',
    departments: D.DEPARTMENTS.map(({ key, name }) => ({ key, name })),
    people: staff().map((u) => ({ id: u.id, name: u.name, dept: teamOf(u) })),
  };
}
function saveSettings(body, by) {
  const c = cfg(), bad = [];
  const clean = (o) => {
    const r = {};
    for (const [k, v] of Object.entries(o || {})) { const t = String(v || '').trim().slice(0, 3000); if (!t) continue; const p = parse(t); bad.push(...p.bad.map((x) => `${k}: ${x}`)); r[k] = t; }
    return r;
  };
  if (body.dept) c.dept = clean(Object.fromEntries(Object.entries(body.dept).filter(([k]) => D.DEPT[k] || k === 'hrop')));
  if (body.person) c.person = clean(Object.fromEntries(Object.entries(body.person).filter(([k]) => D.userById(k))));
  const num = (v, lo, hi, d) => { const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  if (body.grace != null) c.grace = num(body.grace, 0, 120, c.grace);
  if (body.checkEvery != null) c.checkEvery = num(body.checkEvery, 30, 480, c.checkEvery);
  if (body.reportEvery != null) c.reportEvery = num(body.reportEvery, 60, 600, c.reportEvery);
  if (body.reportTo != null) {
    const list = String(body.reportTo).split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const wrong = list.filter((x) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(x));
    if (wrong.length) throw Object.assign(new Error('Not an email address: ' + wrong.join(', ')), { status: 400 });
    c.reportTo = list.join(', ');
  }
  c.by = by; c.at = D.now();
  D.db.settings.worktime = c; D.save();
  return { ...settingsOut(), bad };
}

// ───────── the every-3-hours report ─────────
function reportText(at = D.now()) {
  const o = ongoing(), since = at - cfg().reportEvery * 60_000, d = D.today();
  const t = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const L = [`Govianu – what everyone is doing (${t(at)})`, ''];
  const counts = { working: o.rows.filter((r) => r.status === 'Working').length, over: o.rows.filter((r) => r.overrun).length, off: o.rows.filter((r) => /Not logged in|On leave/.test(r.status)).length };
  L.push(`${counts.working} working on time · ${counts.over} past their task time · ${counts.off} not in / on leave`, '');
  let cur = null;
  for (const r of o.rows) {
    if (r.deptName !== cur) { cur = r.deptName; L.push('', `== ${cur} ==`); }
    L.push(`• ${r.name} – ${r.status}`);
    if (r.task) L.push(`   Now on: ${r.task}${r.time ? ' (' + r.time + ')' : ''} since ${t(r.since)}`);
    else if (r.plan) L.push(`   Should be on: ${r.plan} – not started`);
    if (r.overrun) L.push(`   Time for "${r.overrun.title}" (${r.overrun.time}) is over${r.overrun.answered && r.reason ? ` – reason: ${r.reason.text}` : ' – no reason given yet'}`);
    const ins = log().filter((x) => x.uid === r.uid && x.date === d && x.at >= since && x.kind === 'now').map((x) => `${t(x.at)} ${x.text}`);
    if (ins.length) L.push(`   Said they were doing: ${ins.join(' | ')}`);
  }
  L.push('', `Live: ${process.env.CRM_URL || 'https://hub.govianu.com/crm'} → Ongoing tasks`);
  return { subject: `Govianu – what everyone is doing (${t(at)})`, text: L.join('\n') };
}
function recipients() { const c = cfg(); return c.reportTo ? c.reportTo : settingsOut().defaultTo.join(', '); }
async function sendReport(manual = false) {
  const to = recipients();
  if (!to) throw Object.assign(new Error('Add who gets the report'), { status: 400 });
  const r = reportText();
  try {
    await D.officeMail(to, '', r.subject, r.text);
    const c = cfg(); c.lastReport = { at: D.now(), to, manual }; delete c.reportError; D.db.settings.worktime = c; D.save();
  } catch (e) {
    const c = cfg(); c.reportError = String(e.message).slice(0, 200); D.db.settings.worktime = c; D.save();
    throw e;
  }
  return { ...r, to, sentAt: D.now() };
}
// from the office start (first login of the day), every reportEvery minutes: 9:00 → 12:00, 15:00, 18:00
let timer = null;
function startTimer() {
  if (timer || String(process.env.CRM_WORKTIME_REPORT || 'on').toLowerCase() === 'off') return;
  timer = setInterval(() => {
    try {
      const d = D.today(), m = D.minOf(D.now()), every = cfg().reportEvery, first = 9 * 60;
      if (m < first + every || m > 20 * 60) return;
      const k = Math.floor((m - first) / every), key = `${d}|worktime|${k}`;
      if (D.db.notices?.[key]) return;
      if (!D.db.attendance.some((a) => a.date === d && a.in)) return;
      D.db.notices ||= {}; D.db.notices[key] = D.now(); D.save(); // once, even if the send fails
      sendReport().catch((e) => console.error('[crm worktime report]', e.message));
    } catch (e) { console.error('[crm worktime]', e.message); }
  }, 60_000);
  timer.unref?.();
}

module.exports = { init, parse, slotsFor, state, start, reason, checkIn, ongoing, settingsOut, saveSettings, reportText, sendReport, startTimer, hm };
