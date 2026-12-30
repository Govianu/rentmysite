// Daily tasks and activity tracking.
// - Every department has 10 tasks for the day; each person ticks them off on My day.
// - Every 3 hours (from the time they log in for the day) everyone is asked what they did in the last 3 hours and what they will do next – as a
//   phone / laptop notification even when the dashboard is closed (web push), and as a pop-up when it is open.
// - "Log in for the day" works only at the office (within the set distance of the office location).
// - HR and admins see everyone live (Team activity / Ongoing tasks): who has not logged in, who is not answering,
//   every answer and every ticked task. HR gets a notification when someone has not logged in or stops answering.
// - Every 3 hours a report of all departments is emailed.
//
// db.settings.worktime = { tasks: { deptKey: text }, checkEvery, noAnswer, reportEvery, reportTo, office: { lat, lng, radius }, anywhere: [uid] }
// db.worklog = [{ id, uid, date, kind: 'tick'|'now', task, title, text, at }]
// db.settings.push = { jwk } (the VAPID key, made on first use) · db.pushSubs = [{ uid, endpoint, at }]
'use strict';
const crypto = require('crypto');

let D = null; // { db, save, now, today, uid, userById, deptsOf, DEPT, DEPARTMENTS, onLeave, minOf, officeMail, shift, workingFor }
// the check moved from every 3 hours to every 3 (Dec 2026): a saved 120 becomes 180 once
const init = (deps) => { D = deps; const w = D.db?.settings?.worktime; if (w && w.checkEvery === 120 && !w.every3) { w.checkEvery = 180; w.every3 = true; D.save?.(); } };
const E = (status, message) => Object.assign(new Error(message), { status });

const TASKS = {
  sales: ['Call back all new enquiries from yesterday and today', 'Follow up at least 10 interested leads', 'Confirm today’s site visits with the clients', 'Send brochures / project details on WhatsApp to new leads', 'Update every call outcome in the CRM / lead sheet', 'Call old leads from the Re-approach list', 'Do or attend a site visit / client walk-through', 'Collect documents for pending bookings', 'Ask happy buyers and partners for referrals', 'Send the POA in the morning and the DPR before leaving', 'Add contacts to your Professional Network tab (200 a day)'],
  hrop: ['Check today’s attendance and call anyone not logged in', 'Call the candidates scheduled for interview today', 'Rate today’s interviews and share the shortlisted names', 'Post or refresh the job openings', 'Screen new applications and resumes', 'Schedule tomorrow’s interviews', 'Follow up leave and permission requests', 'Joining formalities and documents for new hires', 'Check the team’s 3-hourly updates and follow up', 'Update HR records and send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  legal: ['Check today’s court case dates and hearings', 'Follow up pending acquisition / land meetings', 'Review documents for the ongoing projects', 'Follow up with the sub-registrar / government offices', 'Update the case tracker', 'Draft or check agreements (JV, sale, rental)', 'Call advocates / associates on pending matters', 'Check the status of approvals and licences (govt works)', 'Share legal updates with the project teams', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  digital: ['Post on Instagram and Facebook as per the content plan', 'Reply to comments, messages and enquiries on social media', 'Check the ads: spend, leads and cost per lead', 'Pass new leads from ads to Sales', 'Create posts / reels for the coming week', 'Update the website / project pages if needed', 'Check the Google Business profile and reviews', 'Collect photos / videos from the sites', 'Report today’s leads and ad results', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  architecture: ['Work on today’s drawings / designs', 'Make the drawing changes clients asked for', 'Answer site queries with the site engineers', 'Prepare / update approval drawings', 'Check material and finish selections', 'Client or consultant meeting', 'Update the architects’ log', 'Prepare 3D views / presentations', 'Check issued drawings against site progress', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  webdev: ['Fix bugs reported on the websites / dashboard', 'Work on the feature planned for today', 'Check all websites are up and the forms work', 'Update project pages with new photos / details', 'Check enquiries reach the team', 'Back up the code and data', 'Check site speed and errors', 'Test changes on phone and laptop', 'Write down what changed for the team', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  siteeng: ['Visit the site(s) planned for today', 'Check work progress against the schedule', 'Take progress photos and share them', 'Check material received and stock', 'Check the quality of work (concrete, masonry, finishes)', 'Coordinate with contractors and labour', 'Sort out site queries with the architect', 'Update the engineers’ log', 'Report safety issues and delays', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
  accounts: ['Record today’s payments received and made', 'Update the bank and funds sheet', 'Follow up pending payments from customers', 'Pay approved vendor / contractor bills', 'Check GST and TDS entries', 'Reconcile the bank statements', 'Prepare salary / expense details as needed', 'File invoices and receipts', 'Share the daily cash position with management', 'Send the POA / DPR', 'Add contacts to your Professional Network tab (200 a day)'],
};
const GENERIC = ['Plan the day and send the POA', 'Finish the most important task of the day', 'Follow up pending work', 'Reply to messages and calls', 'Update the CRM / sheets', 'Coordinate with your team', 'Work on the department’s projects', 'Help a colleague / other department', 'Learn or improve one thing', 'Send the DPR before leaving', 'Add contacts to your Professional Network tab (200 a day)'];

const DEF = { checkEvery: 180, noAnswer: 30, reportEvery: 180, office: null, anywhere: [] };
const cfg = () => ({ ...DEF, tasks: {}, reportTo: '', ...(D.db.settings.worktime || {}) });
const log = () => (D.db.worklog ||= []);
// a length of time: minutes under an hour, otherwise hours to the nearest half ("5.5 hrs")
const dur = (min) => require('./mintext').minText(min);
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const lines = (t) => String(t || '').split('\n').map((x) => x.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim()).filter(Boolean).slice(0, 15);
const teamOf = (u) => D.deptsOf(u)[0] || (u.role === 'hr' ? 'hrop' : '');
const taskText = (k) => cfg().tasks[k] || (TASKS[k] || GENERIC).join('\n');
const tasksFor = (u) => lines(taskText(teamOf(u)));
const staff = () => D.db.users.filter((u) => u.active !== false && u.role !== 'admin');
const T = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

// where one person is right now
function state(u, at = D.now()) {
  const d = D.today(), c = cfg();
  const mine = log().filter((x) => x.uid === u.id && x.date === d).sort((a, b) => a.at - b.at);
  const list = tasksFor(u), ticks = new Map(mine.filter((x) => x.kind === 'tick').map((x) => [x.task, x]));
  // tasks from the person's own linked sheets (lib/crm-sheettasks.js) replace the department's standard list
  const fromSheet = (D.sheetTasks && D.sheetTasks(u)) || null;
  const att = D.db.attendance.find((x) => x.uid === u.id && x.date === d) || null;
  const out = (D.db.outings || []).find((o) => o.uid === u.id && o.date === d && !o.back) || null;
  const leave = D.onLeave(u.id, d);
  const working = Boolean(att?.in && !att.out && !leave);
  const nows = mine.filter((x) => x.kind === 'now');
  const lastNow = nows[nows.length - 1] || null;
  const base = Math.max(att?.in || 0, lastNow?.at || 0);
  // no check after their shift ends (or when the next one would fall after it)
  const endMin = D.shift ? D.shift(u, d)?.out : null, inShift = (ms) => endMin == null || D.minOf(ms) < endMin;
  const dueAt = base + c.checkEvery * 60_000, dueOk = inShift(dueAt) && new Date(dueAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === d;
  const checkDue = working && dueOk && at >= dueAt && inShift(at);
  const lateBy = checkDue ? Math.floor((at - dueAt) / 60_000) : 0;
  return {
    ...(fromSheet && fromSheet.tasks.length
      ? (() => { const t = fromSheet.tasks.map((x) => ({ i: x.key, title: x.title, detail: x.detail, status: x.status, tab: x.tab, sheet: x.sheet, date: x.date, src: 'sheet', fromSheet: x.done, done: x.done || ticks.has(x.key), at: ticks.get(x.key)?.at || null }));
        return { tasks: t, done: t.filter((x) => x.done).length, total: t.length, source: 'sheet', sheetAt: fromSheet.at }; })()
      : { tasks: list.map((title, i) => ({ i, title, done: ticks.has(i), at: ticks.get(i)?.at || null })), done: list.filter((_, i) => ticks.has(i)).length, total: list.length, source: 'standard', sheetAt: fromSheet ? fromSheet.at : null }),
    activity: fromSheet ? fromSheet.activity : [],
    checkDue, dueAt: working && dueOk ? dueAt : null, lateBy, noAnswer: checkDue && lateBy >= c.noAnswer, checkEvery: c.checkEvery,
    lastNow: lastNow && { id: lastNow.id, text: lastNow.text, at: lastNow.at },
    working, loggedIn: Boolean(att?.in), loggedOut: Boolean(att?.out), inAt: att?.in || null, inGeo: att?.geo || null, out: out && { reason: out.reason, note: out.note || '', at: out.out }, leave: Boolean(leave),
    updates: nows.map((x) => ({ text: x.text, at: x.at })),
  };
}

const add = (u, e) => { const x = { id: D.uid(), uid: u.id, date: D.today(), at: D.now(), ...e }; log().push(x); trim(); D.save(); return x; };
function trim() {
  const l = log(); if (l.length < 8000) return;
  const cut = new Date(D.now() - 60 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  D.db.worklog = l.filter((x) => x.date >= cut);
}
function tick(u, body) {
  if (typeof body.task === 'string' && body.task.startsWith('s:')) {
    const t = ((D.sheetTasks && D.sheetTasks(u)) || { tasks: [] }).tasks.find((x) => x.key === body.task);
    if (!t) throw E(400, 'That task is no longer in your sheet – press Refresh');
    const d = D.today(), l = log(), at = l.findIndex((x) => x.uid === u.id && x.date === d && x.kind === 'tick' && x.task === t.key);
    if (body.done === false) { if (t.done) throw E(400, 'Your sheet says this is done – change the status in the sheet'); if (at >= 0) { l.splice(at, 1); D.save(); } }
    else if (at < 0) add(u, { kind: 'tick', task: t.key, title: t.title, src: 'sheet' });
    return state(u);
  }
  const list = tasksFor(u), i = Number(body.task);
  if (!Number.isInteger(i) || !list[i]) throw E(400, 'Unknown task');
  const d = D.today(), l = log();
  const at = l.findIndex((x) => x.uid === u.id && x.date === d && x.kind === 'tick' && x.task === i);
  if (body.done === false) { if (at >= 0) { l.splice(at, 1); D.save(); } }
  else if (at < 0) add(u, { kind: 'tick', task: i, title: list[i] });
  return state(u);
}
// a sheet row turned done: logged as a tick (once a day), so Ongoing tasks and the end-of-day report show it
function sheetTick(u, t, at = D.now()) {
  const d = D.today();
  if (log().some((x) => x.uid === u.id && x.date === d && x.kind === 'tick' && x.task === t.key)) return false;
  add(u, { kind: 'tick', task: t.key, title: t.title, src: 'sheet', at });
  return true;
}
// take back a 3-hourly update (sent from the wrong account): the person themselves, HR or the admin
function removeUpdate(u, id) {
  const l = log(), i = l.findIndex((x) => x.id === id && x.kind === 'now');
  if (i < 0) throw E(404, 'That update is not there any more');
  if (l[i].uid !== u.id && u.role !== 'admin' && u.role !== 'hr') throw E(403, 'Only your own updates');
  l.splice(i, 1); D.save();
  return { ok: true };
}
function checkIn(u, body) {
  // the 3-hourly update: what they did in the last 3 hours and what they will do next, both typed by hand
  const did = String(body.did || '').trim().slice(0, 400), next = String(body.next || '').trim().slice(0, 400);
  let text = String(body.text || '').trim().slice(0, 500);
  if (body.did != null || body.next != null) {
    if (did.length < 3) throw E(400, 'Write what you did in the last 3 hours');
    if (next.length < 3) throw E(400, 'Write what you will do next');
    text = `Did: ${did} · Next: ${next}`;
  }
  if (text.length < 2) throw E(400, 'Write what you did and what you will do next');
  add(u, { kind: 'now', text, did, next });
  return state(u);
}

// ───────── "Log in for the day" only at the office ─────────
const toRad = (x) => (x * Math.PI) / 180;
function metres(a, b) {
  const R = 6371000, dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}
// phones and laptops are rarely accurate to 10 m indoors: the reported accuracy (up to 50 m) is allowed on top
// "Log in for the day" no longer needs the office: where they were is noted (distance from the office) for HR and WhatsApp
function geoNote(body) {
  const o = cfg().office, lat = Number(body.lat), lng = Number(body.lng), acc = Math.max(0, Number(body.acc) || 0);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { off: body.err === 'timeout' || body.err === 'unavailable' ? 'not found' : 'off' };
  return { lat, lng, acc: Math.round(acc), ...(o ? { dist: metres(o, { lat, lng }) } : {}) };
}
function geoCheck(u, body) {
  const c = cfg(), o = c.office;
  if (!o || u.role === 'admin' || (c.anywhere || []).includes(u.id)) return null;
  const lat = Number(body.lat), lng = Number(body.lng), acc = Math.max(0, Number(body.acc) || 0);
  if (body.err === 'timeout' || body.err === 'unavailable') throw E(400, 'Your phone could not find its location just now. In a lift or a basement? Step out, near a window, and press “Log in for the day” again.');
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw E(400, 'Allow location for the dashboard – “Log in for the day” works only at the office.');
  const dist = metres(o, { lat, lng }), slack = Math.min(acc, 50);
  if (dist > o.radius + slack && acc > 150) throw E(400, `Your phone’s location is not exact right now (only to about ${acc >= 1000 ? (acc / 1000).toFixed(1) + ' km' : Math.round(acc) + ' m'}). In a lift or a basement? Step out, near a window, wait a few seconds and press “Log in for the day” again.`);
  if (dist > o.radius + slack) throw E(400, `You are about ${dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : dist + ' m'} from the office. “Log in for the day” works only at the office (within ${o.radius} m). Out on work? Ask HR.`);
  return { lat, lng, acc: Math.round(acc), dist };
}

// ───────── HR / admin view ─────────
function statusOf(u, s, m) {
  if (s.leave) return ['On leave', ''];
  if (!s.loggedIn) return m >= D.shift(u, D.today()).in && D.workingFor(u.id, D.today()) ? ['Not logged in', 'bad'] : ['Not logged in yet', ''];
  if (s.loggedOut) return ['Logged out', ''];
  if (s.noAnswer) return [`Not answering – ${dur(s.lateBy)}`, 'bad'];
  if (s.checkDue) return ['Update due now', 'warn'];
  if (s.out) return ['Out – ' + s.out.reason + (s.out.note ? ': ' + s.out.note : ''), 'warn'];
  return ['Working', 'ok'];
}
function ongoing() {
  const d = D.today(), m = D.minOf(D.now()), order = D.DEPARTMENTS.map((x) => x.key);
  const rows = staff().map((u) => {
    const s = state(u), k = teamOf(u), [status, flag] = statusOf(u, s, m);
    return { uid: u.id, name: u.name, phone: u.phone || '', dept: k, deptName: D.DEPT[k]?.name || 'Others', status, flag, done: s.done, total: s.total, doneList: s.tasks.filter((t) => t.done).map((t) => t.title), updates: s.updates || [], lastNow: s.lastNow, dueAt: s.dueAt, inAt: s.inAt, inGeo: s.inGeo, noAnswer: s.noAnswer };
  }).sort((a, b) => (order.indexOf(a.dept) < 0 ? 99 : order.indexOf(a.dept)) - (order.indexOf(b.dept) < 0 ? 99 : order.indexOf(b.dept)) || a.name.localeCompare(b.name));
  const names = Object.fromEntries(D.db.users.map((u) => [u.id, u.name]));
  const feed = log().filter((x) => x.date === d).sort((a, b) => b.at - a.at).slice(0, 100).map((x) => ({ name: names[x.uid] || '?', kind: x.kind, title: x.title || '', text: x.text || '', at: x.at }));
  return { rows, feed, notIn: rows.filter((r) => r.status === 'Not logged in'), notAnswering: rows.filter((r) => r.noAnswer), settings: settingsOut() };
}

function settingsOut() {
  const c = cfg();
  return {
    tasks: Object.fromEntries(D.DEPARTMENTS.map((x) => [x.key, taskText(x.key)])), checkEvery: c.checkEvery, noAnswer: c.noAnswer, reportEvery: c.reportEvery, reportTo: c.reportTo,
    office: c.office, anywhere: c.anywhere || [],
    defaultTo: D.db.users.filter((u) => u.active !== false && u.role === 'admin').map((u) => u.email), lastReport: c.lastReport || null, reportError: c.reportError || '',
    departments: D.DEPARTMENTS.map(({ key, name }) => ({ key, name })),
    people: staff().map((u) => ({ id: u.id, name: u.name, dept: teamOf(u) })),
  };
}
function saveSettings(body, by) {
  const c = cfg();
  if (body.tasks) {
    const t = {};
    for (const [k, v] of Object.entries(body.tasks)) { if (!D.DEPT[k]) continue; const l = lines(v); if (l.length && l.join('\n') !== (TASKS[k] || GENERIC).join('\n')) t[k] = l.join('\n'); }
    c.tasks = t;
  }
  const num = (v, lo, hi, d) => { const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  if (body.checkEvery != null) c.checkEvery = num(body.checkEvery, 30, 480, c.checkEvery);
  if (body.noAnswer != null) c.noAnswer = num(body.noAnswer, 5, 240, c.noAnswer);
  if (body.reportEvery != null) c.reportEvery = num(body.reportEvery, 60, 600, c.reportEvery);
  if (body.reportTo != null) {
    const list = String(body.reportTo).split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const wrong = list.filter((x) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(x));
    if (wrong.length) throw E(400, 'Not an email address: ' + wrong.join(', '));
    c.reportTo = list.join(', ');
  }
  if (body.office === null) c.office = null;
  else if (body.office) {
    const lat = Number(body.office.lat), lng = Number(body.office.lng), radius = num(body.office.radius, 5, 2000, 200);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw E(400, 'Office location is not valid');
    c.office = { lat, lng, radius, by, at: D.now() };
  }
  if (Array.isArray(body.anywhere)) c.anywhere = body.anywhere.filter((id) => D.userById(id));
  c.by = by; c.at = D.now();
  D.db.settings.worktime = c; D.save();
  return settingsOut();
}

// ───────── web push (no library: VAPID-signed empty pushes; the service worker asks what to show) ─────────
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function vapid() {
  const p = (D.db.settings.push ||= {});
  if (!p.jwk) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    p.jwk = privateKey.export({ format: 'jwk' }); D.save();
  }
  const pub = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(p.jwk.x, 'base64'), Buffer.from(p.jwk.y, 'base64')]));
  return { pub, key: crypto.createPrivateKey({ key: p.jwk, format: 'jwk' }) };
}
const pushKey = () => vapid().pub;
const subs = () => (D.db.pushSubs ||= []);
function subscribe(u, body) {
  const ep = String(body?.endpoint || '');
  if (!/^https:\/\/[^\s]+$/.test(ep) || ep.length > 1000) throw E(400, 'Not a push subscription');
  // pop = this device takes the pop-ups as notifications (an Android laptop such as a Primebook, where Chrome has no
  // extensions): lead alerts and the 3-hour check come here too. A plain re-subscribe keeps what was set.
  const old = subs().find((s) => s.endpoint === ep), pop = body.pop === true ? true : body.pop === false ? false : Boolean(old?.pop && old.uid === u.id);
  const l = subs().filter((s) => s.endpoint !== ep);
  l.push({ uid: u.id, endpoint: ep, at: D.now(), ...(pop ? { pop: true } : {}) });
  D.db.pushSubs = l; D.save();
  return { ok: true, devices: l.filter((s) => s.uid === u.id).length };
}
const pending = new Map(); // uid → [{ title, body, tag, at }]
function nextMsg(u) {
  const q = (pending.get(u.id) || []).filter((x) => D.now() - x.at < 2 * 3600_000); // one message per push, oldest first
  const m = q.shift(); if (q.length) pending.set(u.id, q); else pending.delete(u.id);
  if (m) return m;
  const s = state(u);
  return s.checkDue ? { title: 'Your 3-hour update', body: 'What did you do in the last 3 hours, and what will you do next? Tap to write it.', tag: 'wt-now', url: './' } : { title: 'Govianu', body: 'Open the dashboard', tag: 'wt', url: './' };
}
let sendPush = async (endpoint, headers) => fetch(endpoint, { method: 'POST', headers });
async function pushTo(uid, msg, { pop = false } = {}) {
  const list = subs().filter((s) => s.uid === uid && (!pop || s.pop));
  if (!list.length) return 0;
  const q = pending.get(uid) || []; q.push({ ...msg, url: msg.url || './', at: D.now() }); pending.set(uid, q.slice(-5));
  const { pub, key } = vapid(); let ok = 0;
  for (const s of list) {
    try {
      const aud = new URL(s.endpoint).origin;
      const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })), claims = b64u(JSON.stringify({ aud, exp: Math.floor(D.now() / 1000) + 12 * 3600, sub: (process.env.CRM_PUBLIC_URL || 'https://hub.govianu.com').replace(/\/$/, '') }));
      const sig = b64u(crypto.sign('sha256', Buffer.from(head + '.' + claims), { key, dsaEncoding: 'ieee-p1363' }));
      const r = await sendPush(s.endpoint, { TTL: '3600', Urgency: 'high', Authorization: `vapid t=${head}.${claims}.${sig}, k=${pub}`, 'Content-Length': '0' });
      if (r.status === 404 || r.status === 410) { D.db.pushSubs = subs().filter((x) => x.endpoint !== s.endpoint); D.save(); }
      else if (r.status < 300) ok++;
      else console.error('[crm push]', r.status, new URL(s.endpoint).host);
    } catch (e) { console.error('[crm push]', e.message); }
  }
  return ok;
}
const REPEAT_MIN = 15, REPEATS = 4;
const hrPeople = () => D.db.users.filter((u) => u.active !== false && u.role === 'hr');

// every minute: ask people for their update, tell HR who has not logged in / is not answering
function pushTick(at = D.now()) {
  const d = D.today(), m = D.minOf(at), n = (D.db.notices ||= {}), once = (k) => (n[k] ? false : (n[k] = at, true));
  let changed = false;
  for (const u of staff()) {
    const s = state(u, at);
    // the 3-hour question: when it falls due, then again every 15 min (4 in all) until they answer – a missed push
    // (phone asleep, browser closed, alerts turned on only after it was due) gets another chance
    if (s.checkDue) {
      const k = Math.min(REPEATS - 1, Math.floor(s.lateBy / REPEAT_MIN));
      // devices with pop-ups as notifications (no extension possible) get it like the extension's red pop-up
      if (subs().some((x) => x.uid === u.id && x.pop) && once(`${d}|wtpop|${u.id}|${s.dueAt}|${k}`)) {
        changed = true;
        pushTo(u.id, { title: 'Your 3-hour update', body: 'What did you do in the last 3 hours, and what will you do next? Tap to write it.', tag: 'wt-now', url: './' }, { pop: true });
      }
      // no push notification for the 3-hour check – the big pop-up on the dashboard / keep-on-top window asks instead
    }
    if (s.noAnswer && once(`${d}|wtnoans|${u.id}|${s.dueAt}`)) {
      changed = true;
      for (const h of hrPeople()) if (h.id !== u.id) pushTo(h.id, { title: `${u.name} is not answering`, body: `No update for ${dur(s.lateBy)} after their 3-hour check. Please check on them.`, tag: 'wt-hr-' + u.id, url: './#activity' });
    }
  }
  // not logged in by their log-in-by time (one notification per group)
  const late = staff().filter((u) => D.workingFor(u.id, d) && !D.onLeave(u.id, d) && m >= D.shift(u, d).in && m < D.shift(u, d).out && !D.db.attendance.some((a) => a.uid === u.id && a.date === d && a.in));
  const fresh = late.filter((u) => once(`${d}|wtnotin|${u.id}`));
  if (fresh.length) {
    changed = true;
    for (const h of hrPeople()) pushTo(h.id, { title: `${fresh.length === 1 ? fresh[0].name + ' has' : fresh.length + ' people have'} not logged in`, body: fresh.map((u) => u.name).join(', ').slice(0, 180) + ' – please check on them.', tag: 'wt-notin', url: './#activity' });
  }
  if (changed) D.save();
}

// ───────── the every-3-hours report ─────────
function reportText(at = D.now()) {
  const o = ongoing(), since = at - cfg().reportEvery * 60_000, d = D.today();
  const L = [`Govianu – what everyone is doing (${T(at)})`, ''];
  const c = (f) => o.rows.filter(f).length;
  L.push(`${c((r) => r.flag === 'ok')} working · ${o.notAnswering.length} not answering · ${o.notIn.length} not logged in · ${c((r) => r.status === 'On leave')} on leave`);
  if (o.notIn.length) L.push('', 'Not logged in: ' + o.notIn.map((r) => r.name).join(', '));
  if (o.notAnswering.length) L.push('Not answering their 3-hour check: ' + o.notAnswering.map((r) => r.name).join(', '));
  let cur = null;
  for (const r of o.rows) {
    if (r.deptName !== cur) { cur = r.deptName; L.push('', `== ${cur} ==`); }
    // what they wrote in their 3-hour updates (not task ticks – not everyone ticks): the ones since the last report,
    // or else their latest of today
    L.push(`• ${r.name} – ${r.status}`);
    const today = log().filter((x) => x.uid === r.uid && x.date === d && x.kind === 'now'), recent = today.filter((x) => x.at >= since);
    const show = recent.length ? recent : today.slice(-1);
    for (const x of show) L.push(`   ${T(x.at)}${recent.length ? '' : ' (last update)'} – ${String(x.text || '').replace(/\s*\n+\s*/g, ' ')}`);
  }
  L.push('', `Live: ${process.env.CRM_URL || 'https://hub.govianu.com/crm'} → Ongoing tasks`);
  return { subject: `Govianu – what everyone is doing (${T(at)})`, text: L.join('\n') };
}
function recipients() { const c = cfg(); return c.reportTo ? c.reportTo : settingsOut().defaultTo.join(', '); }
async function sendReport(manual = false) {
  const to = recipients();
  if (!to) throw E(400, 'Add who gets the report');
  const r = reportText();
  try {
    await D.officeMail(to, '', r.subject, r.text);
    const c = cfg(); c.lastReport = { at: D.now(), to, manual }; delete c.reportError; D.db.settings.worktime = c; D.save();
  } catch (e) { const c = cfg(); c.reportError = String(e.message).slice(0, 200); D.db.settings.worktime = c; D.save(); throw e; }
  return { ...r, to, sentAt: D.now() };
}
let timer = null;
function startTimer() {
  if (timer) return;
  timer = setInterval(() => {
    try { pushTick(); } catch (e) { console.error('[crm worktime push]', e.message); }
    try {
      if (String(process.env.CRM_WORKTIME_REPORT || 'on').toLowerCase() === 'off') return;
      const d = D.today(), m = D.minOf(D.now()), every = cfg().reportEvery, first = 9 * 60;
      if (m < first + every || m > 20 * 60) return;
      const key = `${d}|worktime|${Math.floor((m - first) / every)}`;
      if (D.db.notices?.[key] || !D.db.attendance.some((a) => a.date === d && a.in)) return;
      D.db.notices ||= {}; D.db.notices[key] = D.now(); D.save();
      sendReport().catch((e) => console.error('[crm worktime report]', e.message));
    } catch (e) { console.error('[crm worktime]', e.message); }
  }, 60_000);
  timer.unref?.();
}

// office location from a Google Maps link (short maps.app.goo.gl links are followed) or from "lat, lng" typed in
const MAP_HOST = /(^|\.)(goo\.gl|google\.[a-z.]+|g\.co)$/i;
function mapCoords(s) {
  s = decodeURIComponent(String(s || ''));
  const pats = [/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/, /[?&](?:q|ll|query|center|destination)=(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/, /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/, /\/(?:place|search)\/(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/, /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/];
  for (const re of pats) { const m = s.match(re); if (m) { const lat = +m[1], lng = +m[2]; if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }; } }
  return null;
}
async function mapLink(raw) {
  let url = String(raw || '').trim(), got = mapCoords(url);
  if (got) return got;
  for (let i = 0; i < 6; i++) {
    let u; try { u = new URL(url); } catch (e) { throw E(400, 'Paste a Google Maps link, or the two numbers like 12.97, 77.59'); }
    if (!/^https?:$/.test(u.protocol) || !MAP_HOST.test(u.hostname)) throw E(400, 'Only Google Maps links can be read');
    const r = await fetch(u.href, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'en' }, signal: AbortSignal.timeout(10000) });
    const next = r.headers.get('location');
    if (next && r.status >= 300 && r.status < 400) { url = new URL(next, u.href).href; got = mapCoords(url); if (got) return got; continue; }
    const html = (await r.text()).slice(0, 400000);
    got = mapCoords(html.match(/https:\/\/www\.google\.[a-z.]+\/maps\/[^"'\s\\]+/)?.[0] || '') || mapCoords((html.match(/center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/) || []).slice(1).join(',')) || mapCoords((html.match(/\[null,null,(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/) || []).slice(1).join(','));
    if (got) return got;
    break;
  }
  throw E(400, 'Could not read the place from that link. In Google Maps, press and hold the office pin, copy the two numbers shown at the top and paste them here instead.');
}

module.exports = { removeUpdate, geoNote, mapLink, mapCoords, tasksOfDept: (k) => lines(taskText(k)), dur, sheetTick, init, TASKS, tasksFor, state, tick, checkIn, geoCheck, metres, ongoing, settingsOut, saveSettings, reportText, sendReport, startTimer, pushTick, pushKey, subscribe, nextMsg, pushTo, popOn: (uid) => subs().some((s) => s.uid === uid && s.pop), setSendPush: (fn) => { sendPush = fn; }, hm };
