// Calls for the Govianu CRM: each employee's MyOperator calls, missed calls, leads approached and recordings,
// day by day. The calls come from the hub (lib/store.js, filled by the MyOperator webhook). A CRM employee is
// matched to them by the phone number they add on their profile (the number MyOperator rings) or by their email.
const IST = 'Asia/Kolkata';
const hub = () => require('./store');
// MyOperator calls (hub store) and the Sales team's own-phone calls from Callyzer (lib/callyzer.js)
const allCalls = () => Object.values(hub().db.calls).concat(require('./callyzer').list());
const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: IST });
const startOf = (date) => new Date(date + 'T00:00:00+05:30').getTime();
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

// Phone numbers and hub team members that belong to this CRM employee
function identity(u) {
  const { db, normPhone } = hub();
  const phones = new Set([u.phone, ...(u.phones || [])].map(normPhone).filter(Boolean));
  const email = String(u.email || '').toLowerCase();
  const ids = new Set(db.employees.filter((e) => (email && String(e.email || '').toLowerCase() === email) || (phones.size && phones.has(normPhone(e.phone)))).map((e) => e.id));
  for (const e of db.employees) if (ids.has(e.id) && normPhone(e.phone)) phones.add(normPhone(e.phone));
  return { phones, ids, uid: u.id };
}
const linked = (u) => { const x = identity(u); return x.phones.size > 0 || x.ids.size > 0; };

// How this person was part of a call: 'talked' (they spoke to the customer), 'missed' (it rang on their phone and
// they did not pick up) or null (not theirs)
function partIn(c, me) {
  const { normPhone, db } = hub();
  // A missed call on the Govianu number (8088) belongs to the Sales person it was given to, not to everyone whose
  // phone it rang on. Whoever answers a Govianu call still gets it as theirs (below).
  const lead = db.leads[c.phone];
  const skipMiss = Boolean(lead?.spam || lead?.govRemoved || lead?.testNumber || require('./leadmark').muted(c.phone)); // spam / test numbers removed on the dashboard: never a missed call
  const govMiss = c.lineBrand === 'govianu' && c.direction !== 'outgoing' && c.status !== 'bridged';
  if (govMiss) return !skipMiss && lead?.salesId === me.uid ? 'missed' : null;
  const legs = (c.legs || []).filter((l) => l.type === 'agent');
  const mine = (l) => (l.agent?.contact && me.phones.has(normPhone(l.agent.contact))) || (l.phone && me.phones.has(normPhone(l.phone)));
  if (me.ids.has(c.employeeId) || legs.some((l) => mine(l) && l.result === 'answered')) return 'talked';
  if (c.direction === 'outgoing' && legs.some(mine)) return 'talked';
  // The line rings on several phones at once: if anyone picked it up, it is not a missed call for the others
  const answered = c.status === 'bridged' || legs.some((l) => l.result === 'answered');
  if (answered) return null;
  if (skipMiss) return null;
  if ((c.missedByIds || []).some((id) => me.ids.has(id)) || legs.some((l) => mine(l) && l.result !== 'answered')) return 'missed';
  return null;
}

function callOut(c, part) {
  const { db } = hub();
  const lead = db.leads[c.phone];
  const out = c.direction === 'outgoing', connected = c.status === 'bridged';
  return {
    id: c.id, at: c.startedAt || c.createdAt, direction: out ? 'out' : 'in', part, connected,
    // in plain words, for the list
    what: out ? (connected ? 'You called – they picked up' : 'You called – no answer') : part === 'missed' ? (c.lineBrand === 'govianu' ? 'Missed call on 8088 – given to you' : 'Rang on your phone – missed') : 'They called – you answered',
    talkSec: part === 'talked' ? Number(c.talk) || 0 : 0,
    phone: c.phone, name: lead?.name || c.clientName || '', brand: c.source === 'callyzer' ? '' : c.brand || lead?.brand || '', stage: lead?.stage || '',
    via: c.source === 'callyzer' ? 'phone' : 'myoperator', note: c.note || '', crmStatus: c.crmStatus || '',
    hasRecording: Boolean(c.recording_filename || c.recordingUrl) && part === 'talked',
    calledBack: part === 'missed' ? calledBackAfter(c) : undefined,
  };
}
// Did anyone call this customer back after the missed call?
function calledBackAfter(c) {
  const { db } = hub();
  const at = c.startedAt || c.createdAt;
  return allCalls().some((x) => x.phone === c.phone && x.id !== c.id && (x.startedAt || x.createdAt) > at && (x.direction === 'outgoing' || x.status === 'bridged'));
}

// every call from a moment on, without the copies a forwarded company line leaves on a phone (see summary)
function since(ms) {
  const { db } = hub(), ourLines = new Set();
  for (const c of Object.values(db.calls)) if (c.did) ourLines.add(String(c.did).replace(/\D/g, '').slice(-10));
  for (const l of require('./myop').lines()) if (l.digits) ourLines.add(l.digits);
  return allCalls().filter((c) => (c.startedAt || c.createdAt) >= ms && !(c.source === 'callyzer' && ourLines.has(String(c.phone || '').replace(/\D/g, '').slice(-10))));
}

// One person's day (or days): the numbers and every call
function summary(u, from, to = from) {
  if (!isDate(from) || !isDate(to)) throw Object.assign(new Error('Choose a date'), { status: 400 });
  const { db } = hub();
  const me = identity(u), a = startOf(from), b = startOf(to) + 86_400_000;
  const calls = [];
  // A company line forwarded to a Sales mobile shows on the phone (Callyzer) as a call from the line's own number
  // ("MO Call +91 80454 13765"). MyOperator already has that call, with the real customer: skip the copy.
  const ourLines = new Set();
  for (const c of Object.values(db.calls)) if (c.did) ourLines.add(String(c.did).replace(/\D/g, '').slice(-10));
  for (const l of require('./myop').lines()) if (l.digits) ourLines.add(l.digits);
  for (const c of allCalls()) {
    const at = c.startedAt || c.createdAt;
    if (!(at >= a && at < b)) continue;
    if (c.source === 'callyzer' && ourLines.has(String(c.phone || '').replace(/\D/g, '').slice(-10))) continue;
    const part = partIn(c, me);
    if (part) calls.push(callOut(c, part));
  }
  calls.sort((x, y) => y.at - x.at);
  // leads approached: everyone they called or answered, and everyone they sent a WhatsApp message to
  const approached = new Set(calls.filter((c) => c.part === 'talked').map((c) => c.phone));
  for (const m of db.messages) if (m.dir === 'out' && !m.internal && me.ids.has(m.by) && m.at >= a && m.at < b) approached.add(m.phone);
  const firstContacts = Object.values(db.leads).filter((l) => me.ids.has(l.contactedBy) && (l.contactedAt || 0) >= a && l.contactedAt < b).length;
  const talked = calls.filter((c) => c.part === 'talked'), missed = calls.filter((c) => c.part === 'missed');
  // potential leads: connected calls to numbers their own lead sheet marks as interested / JV / hot …
  // With a SALES POTENTIAL LEADS tab: the leads dated in these days, each matched by number to a connected call on the same
  // day (`call`), and connected calls to potential leads added on other days (followUps).
  const lb = require('./crm-leadbook'), pot = new Map(), followUps = [];
  const dayKey = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const conn = talked.filter((c) => c.connected);
  // prefer a connected call on the day the lead was added, else the latest one in these days
  const callOf = (phone, day) => conn.filter((c) => c.phone === phone).sort((x, y) => (+(dayKey(y.at) === day) - +(dayKey(x.at) === day)) || y.at - x.at)[0] || null;
  if (lb.mode(u.id) === 'tab') {
    for (const e of lb.addedBetween(u.id, from, to)) {
      if (pot.has(e.phone)) continue;
      const c = callOf(e.phone, e.date);
      pot.set(e.phone, { phone: e.phone, name: e.name || c?.name || '', status: e.status, feedback: e.feedback || '', date: e.date, at: c?.at || null, callId: c?.id || null, hasRecording: Boolean(c?.hasRecording), matched: Boolean(c) });
    }
    const seen = new Set();
    for (const c of conn) {
      if (pot.has(c.phone) || seen.has(c.phone)) continue;
      const e = lb.entry(u.id, c.phone);
      if (e?.pot) { seen.add(c.phone); followUps.push({ phone: c.phone, name: e.name || c.name || '', status: e.status, feedback: e.feedback || '', date: (e.dates || []).slice(-1)[0] || '', at: c.at, callId: c.id, hasRecording: c.hasRecording, matched: true }); }
    }
  } else {
    for (const c of conn) {
      if (pot.has(c.phone)) continue;
      const e = lb.entry(u.id, c.phone);
      if (e && lb.isPotential(e.status)) pot.set(c.phone, { phone: c.phone, name: e.name || c.name || '', status: e.status, feedback: e.feedback || '', at: c.at, callId: c.id, hasRecording: c.hasRecording, matched: true });
    }
  }
  return {
    from, to, linked: me.phones.size > 0 || me.ids.size > 0,
    totals: {
      calls: talked.length,
      callsOut: talked.filter((c) => c.direction === 'out').length,
      callsIn: talked.filter((c) => c.direction === 'in').length,
      connected: talked.filter((c) => c.connected).length,
      notPicked: talked.filter((c) => c.direction === 'out' && !c.connected).length,
      missed: missed.length,
      missedNotCalledBack: missed.filter((c) => !c.calledBack).length,
      talkSec: talked.reduce((s, c) => s + c.talkSec, 0),
      recordings: talked.filter((c) => c.hasRecording).length,
      leadsApproached: approached.size,
      newLeads: firstContacts,
      potential: pot.size,
      potentialMatched: [...pot.values()].filter((p) => p.matched).length,
      potentialFollowUps: followUps.length,
    },
    potential: [...pot.values()],
    potentialFollowUps: followUps,
    sheet: (({ linked, at, numbers, error, mode }) => ({ linked, at, numbers, error, mode }))(lb.info(u.id)),
    calls,
  };
}

// Can this CRM user open this call (theirs, or HR / admin)?
function canOpen(u, callId, manager) {
  const c = hub().db.calls[callId] || require('./callyzer').get(callId);
  if (!c) return null;
  return manager || partIn(c, identity(u)) === 'talked' ? c : null;
}

module.exports = { since, partIn, summary, linked, identity, canOpen, dayOf, isDate };
