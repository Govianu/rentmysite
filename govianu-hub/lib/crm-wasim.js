// WhatsApp messages sent from the Sales team's own SIMs (WhatsApp Business app), counted for the CRM.
// Each SIM is linked once through Zernio ("coexistence": the person keeps chatting on the phone as before) and Zernio
// sends a copy of every message to our webhook. Only COUNTS are kept – no message text, no media:
//   - message.sent with source "whatsapp_business_app"  → a message typed on the phone (sent +1, that client messaged)
//   - message.received                                   → a client wrote to that SIM (received +1, that client replied)
//   - messages sent by an API / broadcast tool are not counted (only what the person typed on the phone)
// Zernio gives each linked number an account id; an admin says once on the Sales calls page whose SIM it is.
// The webhook address carries a secret key (made here, shown only to admins); a wrong key is refused.
const crypto = require('crypto');

let D = null; // { db, save, now, today, userById }
const KEEP_DAYS = 120;
const init = (deps) => { D = deps; };
const store = () => (D.db.waSim ||= { accounts: {}, days: {}, seen: {} });
const cfg = () => (D.db.settings.waSim ||= {});
const E = (status, message) => Object.assign(new Error(message), { status });
const digits = (v) => String(v || '').replace(/\D/g, '');
const ten = (v) => { const d = digits(v); return d.length >= 10 ? d.slice(-10) : ''; };

function key() {
  if (!cfg().key) { cfg().key = crypto.randomBytes(24).toString('hex'); D.save(); }
  return cfg().key;
}
function keyOk(got) {
  const want = key(); got = String(got || '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
function newKey() { cfg().key = crypto.randomBytes(24).toString('hex'); D.save(); return cfg().key; }

// India day of a time
const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// one webhook delivery (one event, or a list of them)
function take(body) {
  const list = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : [body];
  let n = 0;
  for (const ev of list) if (one(ev)) n++;
  if (n) D.save();
  return n;
}
function one(ev) {
  if (!ev || typeof ev !== 'object') return false;
  const type = String(ev.event || ev.type || '');
  const data = ev.data && typeof ev.data === 'object' && !ev.message ? ev.data : ev; // v2 puts the body under data
  const m = data.message || {};
  if (m.platform && m.platform !== 'whatsapp') return false;
  if (ev.test || type === 'webhook.test') { cfg().testAt = D.now(); return true; }
  const s = store();
  const id = String(ev.id || data.id || m.platformMessageId || m.id || '');
  if (id) { if (s.seen[id]) return false; s.seen[id] = D.now(); }
  const acct = String(data.account?.accountId || data.account?.id || (type === 'message.sent' ? m.sender?.id : '') || '');
  if (!acct) return false;
  let kind = '';
  if (type === 'message.sent' || (!type && m.direction === 'outgoing')) {
    if (m.source && m.source !== 'whatsapp_business_app') return false; // only what was typed on the phone
    kind = 'sent';
  } else if (type === 'message.received' || (!type && m.direction === 'incoming')) kind = 'recv';
  else return false;
  const c = data.conversation || {};
  const client = kind === 'recv'
    ? ten(m.sender?.phoneNumber) || ten(m.sender?.id) || String(m.sender?.businessScopedUserId || c.participantId || '')
    : ten(c.participantPhoneNumber) || ten(c.participantId) || ten(c.participantUsername) || String(c.participantId || c.businessScopedUserId || '');
  const at = Date.parse(m.sentAt || ev.timestamp || data.timestamp || '') || D.now();
  const a = (s.accounts[acct] ||= { uid: '', number: '', firstAt: D.now() });
  a.lastAt = D.now();
  if (!a.number && data.account?.username) a.number = ten(data.account.username);
  const day = (s.days[dayOf(at)] ||= {}), x = (day[acct] ||= { sent: 0, recv: 0, clients: [], replied: [] });
  if (kind === 'sent') { x.sent++; if (client && !x.clients.includes(client)) x.clients.push(client); }
  else { x.recv++; if (client && !x.replied.includes(client)) x.replied.push(client); }
  return true;
}
// old days and old event ids go
function tidy() {
  const s = store(), cut = dayOf(D.now() - KEEP_DAYS * 86_400_000);
  for (const d of Object.keys(s.days)) if (d < cut) delete s.days[d];
  const old = D.now() - 3 * 86_400_000;
  for (const [k, t] of Object.entries(s.seen)) if (t < old) delete s.seen[k];
}

// admin: whose SIM is this linked number
function setAccount(body) {
  const s = store(), id = String(body.accountId || '');
  if (!id) throw E(400, 'Which number?');
  const a = (s.accounts[id] ||= { uid: '', number: '', firstAt: D.now() });
  if (body.uid !== undefined) { if (body.uid && !D.userById(body.uid)) throw E(400, 'Unknown person'); a.uid = String(body.uid || ''); }
  if (body.number !== undefined) { const n = ten(body.number); if (body.number && !n) throw E(400, 'Write the 10-digit mobile number'); a.number = n; }
  if (body.remove) delete s.accounts[id];
  D.save();
  return list();
}
function addAccount(body) {
  const id = String(body.accountId || '').trim();
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw E(400, 'Paste the account id Zernio shows for this number');
  return setAccount({ ...body, accountId: id });
}

// per person, per SIM, for a day or a few days up to `date`
function summary(date, days = 1) {
  const s = store(), out = new Map(), dates = [];
  for (let i = 0; i < days; i++) dates.push(dayOf(Date.parse(date + 'T12:00:00+05:30') - i * 86_400_000));
  for (const [acct, a] of Object.entries(s.accounts)) {
    let sent = 0, recv = 0; const clients = new Set(), replied = new Set();
    for (const d of dates) { const x = s.days[d]?.[acct]; if (!x) continue; sent += x.sent; recv += x.recv; x.clients.forEach((c) => clients.add(c)); x.replied.forEach((c) => replied.add(c)); }
    const k = a.uid || '';
    if (!out.has(k)) out.set(k, { uid: k, name: k ? D.userById(k)?.name || '(left)' : 'Not matched to a person yet', sent: 0, recv: 0, clients: new Set(), replied: new Set(), sims: [] });
    const p = out.get(k);
    p.sent += sent; p.recv += recv; clients.forEach((c) => p.clients.add(c)); replied.forEach((c) => p.replied.add(c));
    p.sims.push({ accountId: acct, number: a.number, sent, recv, clients: clients.size, replied: [...replied].filter((c) => clients.has(c)).length, lastAt: a.lastAt || null });
  }
  return [...out.values()].map((p) => ({ uid: p.uid, name: p.name, sent: p.sent, recv: p.recv, clients: p.clients.size, replied: [...p.replied].filter((c) => p.clients.has(c)).length, sims: p.sims }))
    .sort((a, b) => (!a.uid) - (!b.uid) || b.sent - a.sent || a.name.localeCompare(b.name));
}
const forPerson = (uid, date) => summary(date, 1).find((p) => p.uid === uid) || null;
function list() {
  const s = store();
  return Object.entries(s.accounts).map(([id, a]) => ({ accountId: id, uid: a.uid, name: a.uid ? D.userById(a.uid)?.name || '' : '', number: a.number, firstAt: a.firstAt, lastAt: a.lastAt || null }));
}
function info(base) {
  return { hook: `${base}/api/webhooks/wa-sim?key=${key()}`, testAt: cfg().testAt || null, accounts: list() };
}

module.exports = { init, take, tidy, keyOk, newKey, setAccount, addAccount, summary, forPerson, list, info, _store: store };
