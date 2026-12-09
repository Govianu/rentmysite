// Govianu (govianu.com – homes, joint ventures, investment partnerships): calls to the Govianu number 8088 330 330
// (a "govianu" line in MYOP_LINES) and WhatsApp on the Govianu WhatsApp number (GOVIANU_WA_PHONE_NUMBER_ID).
//  - A missed call: a WhatsApp from the Govianu number asks what the call was about; the assistant answers from the
//    govianu.com facts (lib/ai.js SYSTEM_GOVIANU) until a person takes over.
//  - Every Govianu caller is given to someone in the Sales team, in turn: the person with the fewest Govianu leads in
//    the last 30 days (working today and not on leave first; ties at random). They are alerted on WhatsApp and see the
//    caller, the reason and the WhatsApp chat under Calls in the employee dashboard (lib/crm.js /api/govcalls).
const { db, save, now, logActivity, normPhone } = require('./store');
const myop = require('./myop');

const BRAND = 'govianu';
// a Govianu lead, or an RMS / PMB contact who is talking to Govianu right now (called 8088 / wrote to 8069156374 last)
const isGov = (lead) => Boolean(lead && (lead.brand === BRAND || lead.govActive));
// everyone the Sales team sees under Calls: Govianu leads and anyone who ever called / wrote to Govianu
const everGov = (lead) => Boolean(lead && (lead.brand === BRAND || lead.govEver));
// An RMS / PMB contact starts talking to Govianu: the Govianu chat starts from here, with the assistant on (their
// RMS / PMB "assistant off" is kept and comes back when they go back to that number).
function setActive(lead, on) {
  if (on && (!lead.govActive || !lead.govSince)) { // (!govSince: became a Govianu caller before this was added)
    Object.assign(lead, { govActive: true, govEver: true, govSince: now(), aiPausedOther: Boolean(lead.aiPaused), aiPaused: false });
  } else if (!on && lead.govActive) {
    Object.assign(lead, { govActive: false, aiPaused: Boolean(lead.aiPausedOther) });
  }
}
// the messages of the Govianu chat (an RMS / PMB contact: only since they started talking to Govianu)
// (callers from before govSince existed: from when they were first given to Sales)
const govStart = (lead) => (lead.brand === BRAND ? 0 : lead.govSince || lead.salesAssignedAt || 0);
const govMessages = (lead, all) => all.filter((m) => (m.at || 0) >= govStart(lead));
const CRM_URL = () => (process.env.CRM_URL || 'https://hub.govianu.com/crm').replace(/\/$/, '');
const leadLink = (phone) => `${CRM_URL()}?gl=${encodeURIComponent(phone)}`;

// ── the first WhatsApp after a missed call ──
const TEMPLATE_NAME = 'govianu_call_reason';
const TEXT = 'Hi {{name}}, thank you for calling Govianu. Sorry we missed your call – our team was with other clients.\n\nSo we can help you straight away, what was your call about?\n1. Buying a home in one of our projects\n2. A joint venture for your land\n3. An investment partnership\n4. Something else\n\nJust reply here with the number or a few words, and your Govianu sales contact will call you back.';
const TEMPLATE = {
  name: TEMPLATE_NAME, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: TEXT, example: { name: 'Ravi' } }],
};
const firstName = (n) => { const f = String(n || '').trim().split(/\s+/)[0]; return f && /^[A-Za-z][A-Za-z.]{1,20}$/.test(f) ? f[0].toUpperCase() + f.slice(1).toLowerCase() : 'there'; };

let tplCache = { at: 0, status: '' };
async function templateStatus(fresh = false) {
  if (myop.DRY_RUN) return 'approved';
  if (!fresh && now() - tplCache.at < 10 * 60_000) return tplCache.status;
  const list = await myop.listTemplates(myop.sendKey(BRAND)).catch(() => null);
  if (!list) return tplCache.status;
  tplCache = { at: now(), status: String(list.find((t) => t.name === TEMPLATE_NAME)?.status || 'not created').toLowerCase() };
  return tplCache.status;
}
async function createTemplate() {
  if (!myop.waIdOf(BRAND) && !myop.DRY_RUN) throw new Error('Set GOVIANU_WA_PHONE_NUMBER_ID in the hub .env first, so the template is made for the Govianu number');
  try { await myop.createTemplate(TEMPLATE, BRAND); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
  tplCache.at = 0;
  return { name: TEMPLATE_NAME, status: await templateStatus(true) };
}

// WhatsApp the caller from the Govianu number: free text inside the 24-hour window, otherwise the approved template.
// At most once per repeatAfterHours (the same setting as the other missed-call replies).
async function missedCallReply(lead) {
  const engine = require('./engine');
  const m = db.settings.missedCall || {};
  if (m.enabled === false || !myop.configured()) return 'off';
  if (lead.missedReplyAt && now() - lead.missedReplyAt < (m.repeatAfterHours || 6) * 3_600_000) return 'already sent';
  const name = firstName(lead.name), text = TEXT.replace('{{name}}', name);
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by: 'ai' });
  else if ((await templateStatus()) === 'approved') await engine.hubSend(null, lead.phone, { template: TEMPLATE_NAME, templateBody: { name }, shownText: text, by: 'ai' });
  else { console.warn(`[govianu] template ${TEMPLATE_NAME} not approved yet – no WhatsApp to ${lead.phone}`); return 'template not approved'; }
  lead.missedReplyAt = now();
  logActivity(null, 'ai_reply', lead, 'Missed call on the Govianu number – asked on WhatsApp what the call was about');
  save();
  return 'sent';
}

// ── the Sales team (employee dashboard users in the Sales department) ──
const crm = () => require('./crm');
function salesTeam() {
  try { return crm().db.users.filter((u) => u.active !== false && u.role !== 'admin' && (u.departments || []).includes('sales')); } catch { return []; }
}
const salesById = (id) => salesTeam().find((u) => u.id === id) || null;
const salesOf = (lead) => (lead?.salesId ? salesById(lead.salesId) : null);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
// someone an alert can go to (engine.alertEmployee wants an id, a name, a phone and an email)
const asEmp = (u) => ({ id: 'crm:' + u.id, name: u.name, phone: normPhone(u.phone) || '', email: u.email || '' });
// the hub team member for this employee (same email or phone), so "assigned to" shows in the hub too
function hubIdOf(u) {
  try { return [...require('./crm-calls').identity(u).ids][0] || null; } catch { return null; }
}

// Give the lead to the next Sales person: fewest Govianu leads in the last 30 days; working today first; ties at random
function pickSales() {
  const team = salesTeam();
  if (!team.length) return null;
  const d = today();
  let working = team;
  try { const c = crm(); working = team.filter((u) => c.rules.workingFor(u.id, d) && !c.onLeave(u.id, d)); } catch { /* everyone */ }
  const pool = working.length ? working : team;
  const since = now() - 30 * 86_400_000, load = new Map(pool.map((u) => [u.id, 0]));
  for (const l of Object.values(db.leads)) if (everGov(l) && load.has(l.salesId) && (l.salesAssignedAt || 0) >= since) load.set(l.salesId, load.get(l.salesId) + 1);
  const min = Math.min(...load.values()), tied = pool.filter((u) => load.get(u.id) === min);
  return tied[Math.floor(Math.random() * tied.length)];
}

// Is the caller's Sales person (or, if nobody has them yet, the whole Sales team) off today – week off (Sales: Tuesday),
// holiday or leave? Then the assistant covers the chat, and says when they will be called.
const dayAfter = (d, n) => new Date(Date.parse(d + 'T12:00:00+05:30') + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
function working(u, d) { try { const c = crm(); return c.rules.workingFor(u.id, d) && !c.onLeave(u.id, d); } catch { return true; } }
function salesAway(lead) {
  const d = today();
  const people = salesOf(lead) ? [salesOf(lead)] : salesTeam();
  if (!people.length || people.some((u) => working(u, d))) return null;
  for (let n = 1; n <= 14; n++) {
    const nd = dayAfter(d, n);
    if (people.some((u) => working(u, nd))) return { back: nd, backDay: n === 1 ? 'tomorrow' : new Date(nd + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short' }) };
  }
  return { back: '', backDay: 'in the next few days' };
}
// the assistant answers this Govianu chat even though a person took it over: their Sales person is away today
// (not if someone switched the assistant off for this chat by hand)
// (and not if someone took the chat over today – they are covering it themselves)
const aiCovers = (lead) => Boolean(isGov(lead) && lead.aiPaused && !lead.aiPausedManual && (lead.aiPausedAt || 0) < Date.parse(today() + 'T00:00:00+05:30') && salesAway(lead));

async function assign(lead, { to, by = null, why = 'missed call' } = {}) {
  if (!isGov(lead)) return null;
  if (!to && salesOf(lead)) return salesOf(lead);
  const u = to ? salesById(to) : pickSales();
  if (!u) { console.warn('[govianu] no one in the Sales team to give', lead.phone, 'to'); return null; }
  const before = lead.salesId;
  Object.assign(lead, { salesId: u.id, salesName: u.name, salesAssignedAt: now(), salesAssignedBy: to ? by || 'HR' : 'turn' });
  const hubId = hubIdOf(u);
  if (hubId) { lead.assignedTo = hubId; lead.assignedBy = 'sales-turn'; }
  const text = `${to ? 'Given' : 'Assigned in turn'} to ${u.name} (Sales)${before && before !== u.id ? ' – was ' + (salesById(before)?.name || 'someone else') : ''}`;
  lead.notes = [...(lead.notes || []), { at: now(), by: by || 'system', text }];
  logActivity(hubId, 'assigned', lead, text);
  save();
  const engine = require('./engine');
  await engine.alertEmployee(asEmp(u), `📞 ${to ? 'Given to you' : 'New Govianu caller for you'}: ${lead.name || '+' + lead.phone} (${why}). ${lead.aiSummary ? lead.aiSummary + '\n' : ''}Our assistant is asking them on WhatsApp what the call was about – open the chat, then call them back.`, lead.phone).catch((e) => console.error('[govianu] alert', e.message));
  return u;
}

// who hears about this lead: its Sales person, or the whole Sales team if nobody has it yet
const alertees = (lead) => { const u = salesOf(lead); return u ? [asEmp(u)] : salesTeam().map(asEmp); };
async function alertSales(lead, text) {
  const engine = require('./engine');
  for (const e of alertees(lead)) await engine.alertEmployee(e, text, lead.phone).catch((x) => console.error('[govianu] alert', x.message));
}

module.exports = { salesAway, aiCovers, BRAND, isGov, everGov, setActive, govMessages, govStart, TEMPLATE, TEMPLATE_NAME, TEXT, templateStatus, createTemplate, missedCallReply, salesTeam, salesOf, salesById, pickSales, assign, alertees, alertSales, asEmp, leadLink };
