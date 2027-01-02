// Office rules for the employee dashboard: office hours, late login / early logout, the morning "you have not logged
// in" email, the evening DPR + priority-task check, and the DPR email to support.
//   CRM_START_TIME=09:00  CRM_OUT_TIME=18:00       office hours (India time)
//   CRM_IN_TIME=09:15                               login buffer: logging in after this is late
//   CRM_NOLOGIN_AT=09:30                            "you have not logged in today" email to the person, list to HR
//   CRM_DPR_CHECK_AT=23:55                          DPRs can be sent until midnight; then HR gets the list of who has not
//   CRM_WEEK_OFF=0                                  days with no rules (0 = Sunday; "0,6" = Sunday and Saturday)
//   CRM_DPR_TO=support@govianu.com  CRM_DPR_CC=maheshgovianu@gmail.com
// A person on leave (approved, or ticked "On leave" by HR) gets no emails and HR gets none about them. A late login or
// early logout with HR's permission is fine; without it, it shows in red and HR is emailed.
const { minText } = require('./mintext');
const hm = (s, d) => { const m = String(s || d).match(/^(\d{1,2}):(\d{2})$/) || String(d).match(/^(\d{1,2}):(\d{2})$/); return +m[1] * 60 + +m[2]; };
const START = hm(process.env.CRM_START_TIME, '09:00');
const IN = hm(process.env.CRM_IN_TIME, '09:15');
const OUT = hm(process.env.CRM_OUT_TIME, '18:00');
const NOLOGIN_AT = hm(process.env.CRM_NOLOGIN_AT, '09:30');
const DPR_CHECK_AT = hm(process.env.CRM_DPR_CHECK_AT, '23:55');
const WEEK_OFF = String(process.env.CRM_WEEK_OFF ?? '0').split(',').map((x) => x.trim()).filter(Boolean).map(Number);
const DPR_TO = process.env.CRM_DPR_TO || 'support@govianu.com';
const DPR_CC = process.env.CRM_DPR_CC || 'maheshgovianu@gmail.com';
const HUB_URL = process.env.CRM_URL || 'https://hub.govianu.com/crm';
// A team's own week off and day-wise hours, from a date. Sales: Tuesday is the week off and Sunday is a working day,
// 10 AM – 6 PM (same 15-minute login buffer). Someone's own week off set on Employees → Edit still wins.
// all: the hours on every working day (a team without weekOff keeps the office's week off).
// Until 31 December 2026: everyone else 9 AM – 6 PM (log in by 9:15); HR, Architecture and Site Engineer 8:30 – 5:30.
// From 1 January 2027: everyone 8:30 AM – 5:30 PM (log in by 8:45); Architecture and Site Engineer 8:30 AM – 6 PM;
// Sales on Sunday 10:30 AM – 6:30 PM.
// later: a team's hours that change from a date (the last one whose date has come wins).
const NEW_HOURS_FROM = '2027-01-01';
const NEW_HOURS = { start: '08:30', out: '17:30' };
const TEAM_RULES = {
  sales: { from: '2026-12-07', name: 'Sales', weekOff: [2], hours: { 0: { start: '10:00', out: '18:00' } }, later: [{ from: NEW_HOURS_FROM, hours: { 0: { start: '10:30', out: '18:30' } } }] },
  architecture: { from: '2026-12-10', name: 'Architecture', all: { start: '08:30', out: '17:30' }, later: [{ from: NEW_HOURS_FROM, all: { start: '08:30', out: '18:00' } }] },
  siteeng: { from: '2026-12-15', name: 'Site Engineer', all: { start: '08:30', out: '17:30' }, later: [{ from: NEW_HOURS_FROM, all: { start: '08:30', out: '18:00' } }] },
  hrop: { from: '2026-12-10', name: 'HR', all: { start: '08:30', out: '17:30' } },
};
// a team's all-day hours on a date, after any later change
const teamAll = (t, date) => (t?.later || []).filter((x) => date >= x.from).reduce((a, x) => x.all || a, t?.all);
const teamHours = (t, date) => (t?.later || []).filter((x) => date >= x.from).reduce((a, x) => x.hours || a, t?.hours);
// the office's own hours on a date (everyone not in a team with its own hours)
const baseHours = (date) => (date >= NEW_HOURS_FROM ? { start: hm(NEW_HOURS.start, '08:30'), out: hm(NEW_HOURS.out, '17:30') } : { start: START, out: OUT });
const BUFFER = IN - START, NOLOGIN_GAP = NOLOGIN_AT - START;
const weekday = (date) => new Date(date + 'T12:00:00+05:30').getUTCDay();
const teamOf = (u, date) => {
  for (const k of [...(u?.departments || []), ...(u?.role === 'hr' ? ['hrop'] : [])]) { const t = TEAM_RULES[k]; if (t && date >= t.from) return t; }
  return null;
};
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// minutes since midnight, India time
const minOf = (ms) => { const p = new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }).split(':'); return (+p[0] % 24) * 60 + +p[1]; };
const clock = (min) => { const h = Math.floor(min / 60), m = min % 60; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const longDate = (d) => new Date(d + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const plural = (n, w) => (w === 'person' ? `${n} ${n === 1 ? 'person' : 'people'}` : `${n} ${w}${n === 1 ? '' : 's'}`);

function createRules(ctx) {
  const { db, save, now, today, uid, onLeave, DEPT } = ctx;
  const mail = (...a) => Promise.resolve(ctx.mailer()(...a)).catch((e) => console.error('[crm rules] mail:', e.message));
  db.permissions ||= [];
  db.notices ||= {};
  db.settings ||= {};

  const isHoliday = (date) => (db.settings.holidays || []).includes(date);
  const workingDay = (date) => !WEEK_OFF.includes(new Date(date + 'T12:00:00+05:30').getUTCDay()) && !isHoliday(date);
  // week-off days: set by hand on Employees → Edit, else the team's (Sales: Tuesday), else from the attendance Excel,
  // else the office's (CRM_WEEK_OFF)
  const own = (u) => Array.isArray(u?.weekOff) && u.weekOff.length;
  const offDays = (u, date = today()) => (own(u) && u.weekOffOwn ? u.weekOff : teamOf(u, date)?.weekOff || (own(u) ? u.weekOff : WEEK_OFF));
  const teamOffDays = (u, date = today()) => teamOf(u, date)?.weekOff || WEEK_OFF;
  const workingFor = (id, date) => !isHoliday(date) && !offDays(ctx.userById?.(id), date).includes(weekday(date));
  // the hours for a person on a day (Sales on Sunday: 10–6); in = log in by, nologin = when the reminder goes
  function shift(u, date = today()) {
    const t = teamOf(u, date);
    const b = baseHours(date), h = teamHours(t, date)?.[weekday(date)] || teamAll(t, date), start = h ? hm(h.start, '09:00') : b.start, out = h ? hm(h.out, '18:00') : b.out;
    return { start, in: start + BUFFER, out, nologin: start + NOLOGIN_GAP, absent: null };
  }
  // everyone the rules apply to: active people except admins
  const staff = () => db.users.filter((u) => u.active !== false && u.role !== 'admin');
  const permitted = (id, date, kind) => db.permissions.some((p) => p.uid === id && p.date === date && p.status === 'approved' && (p.kind === kind || p.kind === 'both'));
  const pendingPerm = (id, date, kind) => db.permissions.some((p) => p.uid === id && p.date === date && p.status === 'pending' && (p.kind === kind || p.kind === 'both'));
  const once = (key) => { if (db.notices[key]) return false; db.notices[key] = now(); return true; };

  // late / early for one attendance row, and whether it is allowed
  function flags(a) {
    if (!a) return {};
    const who = ctx.userById?.(a.uid), sh = shift(who, a.date);
    const late = a.in ? Math.max(0, minOf(a.in) - sh.in) : 0, early = a.out ? Math.max(0, sh.out - minOf(a.out)) : 0;
    // the day someone's account is made does not count (they were not on the dashboard yet)
    const joined = who?.createdAt, first = joined && dayOf(joined) === a.date;
    const leave = onLeave(a.uid, a.date) || first, work = workingFor(a.uid, a.date);
    // marked Absent (no login by 2 hours after the start): stays so after a late login, unless HR allows it or fixes the day
    const absent = Boolean(a.absent) && !leave && work && !permitted(a.uid, a.date, 'late');
    return {
      late, early, absent,
      lateOk: !late || leave || !work || permitted(a.uid, a.date, 'late'),
      earlyOk: !early || leave || !work || permitted(a.uid, a.date, 'early'),
      latePending: Boolean(late) && pendingPerm(a.uid, a.date, 'late'),
      earlyPending: Boolean(early) && pendingPerm(a.uid, a.date, 'early'),
    };
  }
  const withFlags = (a) => (a ? { ...a, ...flags(a) } : a);

  // the first visit of the day checks the person in (before office closing time only)
  function autoCheckIn(u, dept) {
    if (!u || u.role === 'admin') return null;
    const d = today();
    let a = db.attendance.find((x) => x.uid === u.id && x.date === d);
    if (a?.in || minOf(now()) >= shift(u, d).out) return a || null;
    if (!a) { a = { id: uid(), uid: u.id, date: d }; db.attendance.push(a); }
    a.in = now(); a.auto = true; a.dept = dept && dept !== 'all' ? dept : '';
    save();
    afterCheckIn(u, a);
    return a;
  }
  function afterCheckIn(u, a) {
    const f = flags(a);
    if (!f.late || f.lateOk || !once(`${a.date}|late|${u.id}`)) return;
    save();
    mail(ctx.HR_EMAIL, `Late login: ${u.name} at ${clock(minOf(a.in))} (${minText(f.late)} late)`,
      `${u.name} logged in at ${clock(minOf(a.in))} today, ${f.late} minutes after ${clock(shift(u, a.date).in)}.\n\n` +
      (f.latePending ? 'They have asked for permission – approve or reject it under Approvals.\n' : 'No permission was approved for today. It shows in red on the dashboard until you approve it under Approvals.\n') +
      `\n${HUB_URL}`);
  }
  function afterCheckOut(u, a) {
    const f = flags(a);
    if (!f.early || f.earlyOk || !once(`${a.date}|early|${u.id}`)) return;
    save();
    mail(ctx.HR_EMAIL, `Early logout: ${u.name} at ${clock(minOf(a.out))} (${minText(f.early)} early)`,
      `${u.name} ended the day at ${clock(minOf(a.out))}, ${f.early} minutes before ${clock(shift(u, a.date).out)}.\n\n` +
      (f.earlyPending ? 'They have asked for permission – approve or reject it under Approvals.\n' : 'No permission was approved for today. It shows in red on the dashboard until you approve it under Approvals.\n') +
      `\n${HUB_URL}`);
  }

  // what a person still owes today
  const dprToday = (id, d) => db.dprs.some((x) => x.uid === id && x.date === d);
  const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const tasksToday = (id, d) => (db.poas || []).some((p) => p.uid === id && p.date === d) || db.tasks.some((t) => t.uid === id && (dayOf(t.createdAt || 0) === d || dayOf(t.dueAt || 0) === d || (t.doneAt && dayOf(t.doneAt) === d)));

  // runs every minute
  function tick() {
    const d = today(), m = minOf(now());
    if (isHoliday(d)) return;
    let changed = false;
    // "not logged in" goes at each person's own time (9:30 AM, Sales on Sunday 10:30 AM): one run per time
    const groups = new Map();
    for (const u of staff()) { const sh = shift(u, d); if (m >= sh.nologin && m < sh.out) groups.set(sh.nologin, [...(groups.get(sh.nologin) || []), u]); }
    for (const [nl, people] of groups) {
      if (!once(nl === NOLOGIN_AT ? `${d}|nologin-run` : `${d}|nologin-run|${nl}`)) continue;
      changed = true;
      const missing = people.filter((u) => workingFor(u.id, d) && !onLeave(u.id, d) && !db.attendance.some((a) => a.uid === u.id && a.date === d && a.in));
      for (const u of missing) {
        db.notices[`${d}|nologin|${u.id}`] = now();
        const sh = shift(u, d);
        mail(u.email, 'You have not logged in today',
          `Hi ${u.name.split(' ')[0]},\n\nYou have not logged in to the Govianu employee dashboard today (${longDate(d)}). Office starts at ${clock(sh.start)} – please log in by ${clock(sh.in)}.\n\n` +
          `Log in here: ${HUB_URL}\n\nOn leave or out on work? Tell HR so they can mark it – then these emails stop.\n\nGovianu HR`);
      }
      if (missing.length) mail(ctx.HR_EMAIL, `Not logged in by ${clock(nl)}: ${plural(missing.length, 'person')}`,
        `These people have not logged in today (${longDate(d)}):\n\n${missing.map((u) => '• ' + u.name + deptText(u)).join('\n')}\n\n` +
        `Each of them got a "you have not logged in" email. If someone is on leave, tick "On leave" for them on the dashboard Overview – they will not be emailed again today.\n\n${HUB_URL}`);
    }
    // no login 2 hours after the start (from 1 Jan 2027): marked Absent, HR gets the list once per start time
    const late2 = new Map();
    for (const u of staff()) { const sh = shift(u, d); if (sh.absent != null && m >= sh.absent && m < sh.out) late2.set(sh.absent, [...(late2.get(sh.absent) || []), u]); }
    for (const [at, people] of late2) {
      if (!once(`${d}|absent-run|${at}`)) continue;
      changed = true;
      const gone = people.filter((u) => workingFor(u.id, d) && !onLeave(u.id, d) && !db.attendance.some((a) => a.uid === u.id && a.date === d && (a.in || a.absent)));
      for (const u of gone) db.attendance.push({ id: uid(), uid: u.id, date: d, absent: true, absentAt: now() });
      if (gone.length) mail(ctx.HR_EMAIL, `Marked absent (no login by ${clock(at)}): ${plural(gone.length, 'person')}`,
        `These people had not logged in by ${clock(at)} today (${longDate(d)}) and are marked Absent:\n\n${gone.map((u) => '• ' + u.name + deptText(u)).join('\n')}\n\n` +
        `If they log in later the day stays Absent. To change it, approve a late-login permission under Approvals, mark leave, or fix the day under Attendance.\n\n${HUB_URL}`);
    }
    if (m >= DPR_CHECK_AT && once(`${d}|dpr-run`)) {
      changed = true;
      const rows = staff().filter((u) => workingFor(u.id, d) && !onLeave(u.id, d)).map((u) => {
        const here = db.attendance.some((a) => a.uid === u.id && a.date === d && a.in);
        const miss = [!dprToday(u.id, d) && 'DPR', !tasksToday(u.id, d) && 'POA'].filter(Boolean);
        return { u, here, miss };
      }).filter((r) => r.miss.length);
      if (rows.length) mail(ctx.HR_EMAIL, `Not done today: DPR / POA – ${plural(rows.length, 'person')}`,
        `By the end of today (${longDate(d)}) these people have not sent:\n\n` +
        rows.map((r) => `• ${r.u.name}${deptText(r.u)} – no ${r.miss.join(' and no ')}${r.here ? '' : ' (did not log in today)'}`).join('\n') +
        `\n\n${HUB_URL}`);
    }
    // forget notices older than two weeks
    const cut = now() - 14 * 86_400_000;
    for (const [k, v] of Object.entries(db.notices)) if (v < cut) { delete db.notices[k]; changed = true; }
    if (changed) save();
  }
  const deptText = (u) => { const n = (u.departments || []).map((k) => DEPT[k]?.name).filter(Boolean); return n.length ? ` (${n.join(', ')})` : ''; };

  // The DPR goes by email to support, copy to Mahesh. It is sent by the dashboard's mailbox on the person's behalf:
  // their name is the sender name and replies go to their own email.
  function dprMail(r, u, again) {
    const d = r.date, a = db.attendance.find((x) => x.uid === u.id && x.date === d);
    const projName = (id) => (db.depts[r.dept]?.projects || []).find((p) => p.id === id)?.name?.replace(/\s+/g, ' ').trim() || '';
    const tasks = db.tasks.filter((t) => t.uid === u.id && (dayOf(t.createdAt || 0) === d || dayOf(t.dueAt || 0) === d || (t.doneAt && dayOf(t.doneAt) === d)));
    const calls = ctx.callsFor ? ctx.callsFor(u, d) : null;
    const lines = [
      `Daily progress report – ${u.name}`, `${DEPT[r.dept]?.name || ''} · ${longDate(d)}`, '',
      'Summary of the day', r.summary || '—', '',
    ];
    if ((r.items || []).length) lines.push('Project updates', ...r.items.map((i) => `• ${projName(i.projectId) ? projName(i.projectId) + ': ' : ''}${i.text}`), '');
    const poa = (db.poas || []).find((p) => p.uid === u.id && p.date === d);
    if (poa?.items?.length) lines.push('Plan for the day (POA)', ...poa.items.map((x, i) => `${i + 1}. ${x}`), '');
    // with the time each task was given (from Jan 2027 every own task has one) and how far it ran over
    const over = (t) => { if (!t.mins) return ''; const end = (t.createdAt || 0) + t.mins * 60_000, o = Math.round(((t.doneAt || now()) - end) / 60_000); return ` [${minText(t.mins)}${o > 0 ? `, ran over by ${minText(o)}` : t.doneAt ? ', on time' : ''}]`; };
    if (tasks.length) lines.push('Tasks', ...tasks.map((t) => `• ${t.title}${t.project ? ' (' + t.project + ')' : ''} – ${t.doneAt ? '✓ done' + (t.doneAt > t.dueAt ? ' (on a later day)' : '') : 'not done yet'}${over(t)}`), '');
    if (a?.in) lines.push(`Logged in ${clock(minOf(a.in))}${a.out ? ' · logged out ' + clock(minOf(a.out)) : ''}`);
    if (calls?.totals?.calls || calls?.totals?.missed) lines.push(`Calls: ${calls.totals.calls} (${calls.totals.connected} connected), missed ${calls.totals.missed}, leads reached ${calls.totals.leadsApproached}`);
    const outs = (db.outings || []).filter((o) => o.uid === u.id && o.date === d);
    if (outs.length) lines.push('', 'Out of office', ...outs.map((o) => `• ${clock(minOf(o.out))}–${o.back ? clock(minOf(o.back)) : 'not back yet'} ${o.reason}${o.note ? ': ' + o.note : ''}`));
    lines.push('', `Sent from the Govianu employee dashboard by ${u.name} <${u.email}>. Reply to this email to answer ${u.name.split(' ')[0]}.`);
    const real = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.email);
    // "DPR – Meena – 04-12-2026 – Sales" (no rating in the email). Sent in the person's name, replies go to their own email,
    // and they get a copy (a mail server cannot send as someone else's Gmail without their password)
    const subject = [again ? 'DPR (updated)' : 'DPR', u.name, d.split('-').reverse().join('-'), DEPT[r.dept]?.name || ''].join(' – ');
    const cc = [DPR_CC, real ? u.email : ''].filter(Boolean).join(', ');
    // asUser: sent from the person's own Gmail when they have connected it (My profile → Connect my Gmail)
    return mail(DPR_TO, subject, lines.join('\n'), { cc, replyTo: real ? u.email : undefined, fromName: u.name, asUser: u.id });
  }

  // The POA goes the same way as the DPR: to support, copy to Mahesh and the person, from their own Gmail when connected
  function poaMail(p, u, again) {
    const real = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.email);
    const lines = [`Plan of action – ${u.name}`, `${DEPT[p.dept]?.name || ''} · ${longDate(p.date)}`, '', 'Today I will:', ...p.items.map((x, i) => `${i + 1}. ${x}`), ''];
    const a = db.attendance.find((x) => x.uid === u.id && x.date === p.date);
    if (a?.in) lines.push(`Logged in ${clock(minOf(a.in))}`, '');
    lines.push(`Sent from the Govianu employee dashboard by ${u.name} <${u.email}>. Reply to this email to answer ${u.name.split(' ')[0]}.`);
    const subject = [again ? 'POA (updated)' : 'POA', u.name, p.date.split('-').reverse().join('-'), DEPT[p.dept]?.name || ''].join(' – ');
    const cc = [DPR_CC, real ? u.email : ''].filter(Boolean).join(', ');
    return mail(DPR_TO, subject, lines.join('\n'), { cc, replyTo: real ? u.email : undefined, fromName: u.name, asUser: u.id });
  }

  let timer;
  function start() { clearInterval(timer); timer = setInterval(() => { try { tick(); } catch (e) { console.error('[crm rules]', e.message); } }, 60_000); timer.unref?.(); }

  return {
    IN, OUT, NOLOGIN_AT, DPR_CHECK_AT, DPR_TO, DPR_CC, WEEK_OFF, clock, minOf, flags, withFlags, workingDay, workingFor, offDays, teamOffDays, shift, isHoliday, permitted,
    autoCheckIn, afterCheckIn, afterCheckOut, tick, start, dprMail, poaMail, dprToday, tasksToday, staff,
    // the office's hours, or a person's own for today (Sales on Sunday: 10–6)
    info: (u) => {
      const d = today(), b = baseHours(d), sh = u ? shift(u) : { start: b.start, in: b.start + BUFFER, out: b.out, nologin: b.start + NOLOGIN_GAP };
      const teams = Object.values(TEAM_RULES).filter((t) => d >= t.from).map((t) => [t, teamAll(t, d)]).filter(([t, all]) => t.weekOff || teamHours(t, d) || !all || hm(all.start, '09:00') !== b.start || hm(all.out, '18:00') !== b.out).map(([t, all]) => `${t.name}: ${t.weekOff ? t.weekOff.map((x) => DAYS[x]).join(', ') + ' off' : ''}${all ? ` ${clock(hm(all.start, '09:00'))} – ${clock(hm(all.out, '18:00'))}` : ''}${Object.entries(teamHours(t, d) || {}).map(([k, h]) => `, ${DAYS[k]} ${clock(hm(h.start, '09:00'))} – ${clock(hm(h.out, '18:00'))}`).join('')}`);
      return { startTime: clock(sh.start), inMin: sh.in, outMin: sh.out, inTime: clock(sh.in), outTime: clock(sh.out), noLoginAt: clock(sh.nologin), dprCheckAt: clock(DPR_CHECK_AT), weekOff: u ? offDays(u) : WEEK_OFF, teams: teams.join(' · '), dprTo: DPR_TO, dprCc: DPR_CC };
    },
  };
}

module.exports = { createRules, minOf, clock };
