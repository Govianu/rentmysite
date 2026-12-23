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
// The new message names the number they called. Meta must approve it first; until then the earlier template is used.
const TEMPLATE_NAME = 'govianu_missed_call_8088';
const TEXT = 'Hi {{name}}, thank you for calling Govianu on 8088 330 330. Sorry we missed your call – our team was with other clients.\n\nSo we can help you straight away, what was your call about?\n1. Buying a home in one of our projects\n2. A joint venture for your land\n3. An investment partnership\n4. Something else\n\nJust reply here with the number or a few words, and your Govianu sales contact will call you back.';
const OLD_NAME = 'govianu_call_reason';
const OLD_TEXT = 'Hi {{name}}, thank you for calling Govianu. Sorry we missed your call – our team was with other clients.\n\nSo we can help you straight away, what was your call about?\n1. Buying a home in one of our projects\n2. A joint venture for your land\n3. An investment partnership\n4. Something else\n\nJust reply here with the number or a few words, and your Govianu sales contact will call you back.';
const TEMPLATE = {
  name: TEMPLATE_NAME, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: TEXT, example: { name: 'Ravi' } }],
};
const firstName = (n) => { const f = String(n || '').trim().split(/\s+/)[0]; return f && /^[A-Za-z][A-Za-z.]{1,20}$/.test(f) ? f[0].toUpperCase() + f.slice(1).toLowerCase() : 'there'; };

let tplCache = { at: 0, map: {} };

// ── WhatsApp alerts to the team about Govianu callers, from the Govianu number ──
// Plain WhatsApp text only reaches a phone that wrote to the sending number in the last 24 hours, so these alerts go
// as an approved utility template (one variable, on one line: WhatsApp refuses line breaks in a variable).
const ALERT_NAME = 'govianu_team_alert';
const ALERT_TEXT = 'Govianu Hub update for the team: {{details}}\n\nPlease open the employee dashboard to read the chat and call them back.';
const ALERT_TEMPLATE = {
  name: ALERT_NAME, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: ALERT_TEXT, example: { details: 'Missed call on 8088 330 330 from Ravi (+91 90000 00001) at 10:30 am, given to Asha' } }],
};
// The lead card, line by line: one variable per line, so it arrives in the format the team uses in its WhatsApp group.
// (WhatsApp does not approve a text that ends with a variable, hence the last line.)
const CARD_NAME = 'govianu_lead_card';
const CARD_TEMPLATE = {
  name: CARD_NAME, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT',
    text: 'Source: {{source}}\nName: {{name}}\nMobile Number: {{mobile}}\nDate: {{date}}\nProject: {{project}}\nAss to: {{person}}\n\n{{details}}\n\nCurrent status: {{status}}\n\nPlease open the Govianu dashboard to read the chat and call them.',
    example: { source: 'WhatsApp Web re-approach', name: 'Ravi', mobile: '+91 90000 00001', date: '16.12.2026', project: 'GHMT', person: '@Asha BDM', details: 'Enquired earlier, North Bengaluru only. Now interested in a 3 BHK.', status: 'Asked about RERA approval. Call to confirm and share the location.' } }],
};
const flat = (t) => String(t || '').replace(/\s*\n+\s*/g, ' · ').replace(/\s{2,}/g, ' ').trim().slice(0, 900);
let alertCache = { at: 0, status: '', card: '' };
async function alertTemplateStatus(fresh = false) {
  if (myop.DRY_RUN) return 'approved';
  if (!fresh && alertCache.at && now() - alertCache.at < 10 * 60_000) return alertCache.status;
  const list = await myop.listTemplates(myop.sendKey(BRAND)).catch(() => null);
  const st = (name) => String(list.find((t) => t.name === name)?.status || 'not created').toLowerCase();
  if (list) alertCache = { at: now(), status: st(ALERT_NAME), card: st(CARD_NAME) };
  return alertCache.status;
}
async function cardTemplateStatus(fresh = false) { const s = await alertTemplateStatus(fresh); return myop.DRY_RUN ? s : alertCache.card; }
async function createAlertTemplate() {
  if (!myop.waIdOf(BRAND) && !myop.DRY_RUN) throw new Error('Set GOVIANU_WA_PHONE_NUMBER_ID in the hub .env first');
  for (const t of [ALERT_TEMPLATE, CARD_TEMPLATE]) try { await myop.createTemplate(t, BRAND); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
  return { name: ALERT_NAME, status: await alertTemplateStatus(true) };
}
// the alerts sent to the team lately and whether WhatsApp delivered them (the dashboard shows these)
function staffNames() {
  const names = new Map();
  try { for (const u of crm().db.users) if (u.active !== false && normPhone(u.phone)) names.set(normPhone(u.phone), u.name); } catch { /* outside the server */ }
  return names;
}
function recentAlerts(n = 12) {
  const names = staffNames();
  return db.messages.filter((m) => m.internal && m.by === 'system' && m.dir === 'out' && (m.gov || m.alert || names.has(m.phone))).slice(-n).reverse()
    .map((m) => ({ to: names.get(m.phone) || m.alert?.to || '…' + String(m.phone).slice(-4), at: m.at, status: m.status || '', via: m.via || '', error: m.error ? waError(m.error) : '' }));
}
// For each person who should get alerts: are they set up (WhatsApp number, working today) and did the last ones arrive?
function alertHealth(users) {
  const d = today(), mine = new Map();
  for (const m of db.messages) if (m.internal && m.by === 'system' && m.dir === 'out') (mine.get(m.phone) || mine.set(m.phone, []).get(m.phone)).push(m);
  return users.map((u) => {
    const p = normPhone(u.phone), list = (p && mine.get(p)) || [], last = list[list.length - 1], ok = [...list].reverse().find((m) => /sent|delivered|read/.test(m.status || ''));
    const failedRow = [...list].reverse().filter((m) => m.at > (ok?.at || 0) && m.status === 'failed');
    return { id: u.id, name: u.name, phone: Boolean(p), working: working(u, d), last: last ? { at: last.at, status: last.status || '', error: last.error ? waError(last.error) : '' } : null,
      lastOk: ok ? ok.at : 0, failing: failedRow.length };
  });
}
// WhatsApp's reason for a failed message, in words
function waError(raw) {
  if (/CHAT_5001|temporarily unavailable/i.test(raw)) return 'WhatsApp was busy for a moment – try again later';
  const s = String(raw || ''), code = (s.match(/\b(13\d{4}|470|368|1013)\b/) || [])[1] || '';
  const known = {
    131049: 'WhatsApp held it back: Meta limits marketing messages to each person (they got many from businesses lately). Try again in a few days',
    131026: 'Not on WhatsApp, or cannot receive this message',
    131047: 'More than 24 hours since they last wrote – only an approved template can be sent',
    131050: 'They have turned off marketing messages from businesses',
    131048: 'Sent too fast for this number (spam limit) – it slows down by itself',
    131056: 'Too many messages to this person in a short time',
    131042: 'Payment problem on the WhatsApp account',
    132001: 'Template not found / not approved',
    132018: 'Template variable has line breaks',
    131021: 'Cannot send to our own number',
    130472: 'WhatsApp is not delivering marketing messages to this person (a WhatsApp test group)',
    131000: 'WhatsApp had a problem – try again later',
  };
  const msg = (s.match(/"(?:title|message|error_data|details)"\s*:\s*"([^"]{3,160})"/) || [])[1] || '';
  return (known[code] || msg || (s && s !== '{}' ? s.slice(0, 120) : 'no reason given')) + (code ? ` (code ${code})` : '');
}
async function statuses(fresh = false) {
  if (myop.DRY_RUN) return { [TEMPLATE_NAME]: 'approved', [OLD_NAME]: 'approved' };
  if (!fresh && now() - tplCache.at < 10 * 60_000) return tplCache.map;
  const list = await myop.listTemplates(myop.sendKey(BRAND)).catch(() => null);
  if (!list) return tplCache.map;
  const st = (n) => String(list.find((t) => t.name === n)?.status || 'not created').toLowerCase();
  tplCache = { at: now(), map: { [TEMPLATE_NAME]: st(TEMPLATE_NAME), [OLD_NAME]: st(OLD_NAME) } };
  return tplCache.map;
}
// the new template's status (the dashboard shows it, and that the earlier one is used meanwhile)
async function templateStatus(fresh = false) { return (await statuses(fresh))[TEMPLATE_NAME] || ''; }
async function templateInfo() { const s = await statuses(); return { name: TEMPLATE_NAME, status: s[TEMPLATE_NAME] || '', fallback: s[OLD_NAME] === 'approved' && s[TEMPLATE_NAME] !== 'approved' ? OLD_NAME : '' }; }
async function createTemplate() {
  if (!myop.waIdOf(BRAND) && !myop.DRY_RUN) throw new Error('Set GOVIANU_WA_PHONE_NUMBER_ID in the hub .env first, so the template is made for the Govianu number');
  try { await myop.createTemplate(TEMPLATE, BRAND); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
  tplCache.at = 0;
  return { name: TEMPLATE_NAME, status: await templateStatus(true) };
}

// WhatsApp the caller from the Govianu number: free text inside the 24-hour window, otherwise the approved template
// (the 8088 one, or the earlier one until it is approved). At most once per repeatAfterHours.
async function missedCallReply(lead) {
  const engine = require('./engine');
  const m = db.settings.missedCall || {};
  if (m.enabled === false || !myop.configured()) return 'off';
  if (lead.missedReplyAt && now() - lead.missedReplyAt < (m.repeatAfterHours || 6) * 3_600_000) return 'already sent';
  const name = firstName(lead.name), text = TEXT.replace('{{name}}', name);
  const st = engine.windowOpen(lead) ? {} : await statuses();
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by: 'ai' });
  else if (st[TEMPLATE_NAME] === 'approved') await engine.hubSend(null, lead.phone, { template: TEMPLATE_NAME, templateBody: { name }, shownText: text, by: 'ai' });
  else if (st[OLD_NAME] === 'approved') await engine.hubSend(null, lead.phone, { template: OLD_NAME, templateBody: { name }, shownText: OLD_TEXT.replace('{{name}}', name), by: 'ai' });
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
// the missed-call desk (HR / admin pick them on the dashboard): only they get new callers, and all of them get the alerts.
// Nobody picked = the whole Sales team, as before.
const deskIds = () => (db.settings.govDesk || []).filter((id) => salesById(id));
const desk = () => deskIds().map(salesById);
function setDesk(ids) { db.settings.govDesk = [...new Set((ids || []).map(String))].filter((id) => salesById(id)); save(); return desk(); }
// who is alerted about missed calls (HR / admin pick them; nobody picked = the desk, as before). Only they get the alerts and
// reminders – not the person a caller was given to, unless they are on this list – and the team list is not messaged.
const alertIds = () => (db.settings.govAlert || []).filter((id) => salesById(id));
const alertList = () => alertIds().map(salesById);
function setAlert(ids) { db.settings.govAlert = [...new Set((ids || []).map(String))].filter((id) => salesById(id)); save(); return alertList(); }
// a caller someone removed from the list (test calls): no alerts, not shown
const marks = require('./leadmark'); // marked for review / deleted: no alerts, no reminders
const removed = (lead) => Boolean(lead?.govRemoved || lead?.testNumber); // test numbers: nobody is alerted
// Re-approach potentials (an earlier enquiry who replied and looks interested): nobody has a new one until HR / admin or one
// of the people who look after them (any team; they see them all and are told on WhatsApp) gives it to someone in Sales.
const crmUser = (id) => { try { return crm().db.users.find((u) => u.id === id && u.active !== false) || null; } catch { return null; } };
const reachLeadIds = () => (db.settings.reachLeads || []).filter((id) => crmUser(id));
const reachLeads = () => reachLeadIds().map(crmUser);
function setReach({ leads } = {}) {
  if (Array.isArray(leads)) db.settings.reachLeads = [...new Set(leads.map(String))].filter((id) => crmUser(id));
  save();
  return { leads: reachLeadIds() };
}
// Missed calls reassigned by hand: these people (any team; HR / admin pick them) are told who it was given to, so they can ask
// them to call – and everyone on it is told again every GOV_GIVEN_HOURS hours until a call is made. Nobody picked = as before.
const watchIds = () => (db.settings.govWatch || []).filter((id) => crmUser(id));
function setWatch(ids) { db.settings.govWatch = [...new Set((ids || []).map(String))].filter((id) => crmUser(id)); save(); return watchIds(); }
// a re-approached lead who became a potential, given to someone or not yet (not a missed caller – those stay under the missed calls)
const isReachPot = (lead) => Boolean(lead && lead.govReach && !lead.govMissedAt && (lead.salesId || lead.reachPotAt));
// looks interested now: on the potentials list, with nobody, until someone gives it to a Sales person
async function newReachPot(lead) {
  if (lead.reachPotAt) return;
  lead.reachPotAt = now();
  const text = 'Re-approach potential – not assigned yet';
  lead.notes = [...(lead.notes || []), { at: now(), by: 'system', text }];
  logActivity(null, 'note', lead, text);
  save();
  try { await crm().reachNewNotify(lead); } catch (e) { console.error('[govianu] re-approach alert', e.message); }
}
// A missed call on 8088 (or a new Govianu WhatsApp chat) is not given out by itself any more: like re-approach potentials
// and website enquiries, the people who assign (Re-approach → Settings → Assigned by) are alerted, and one of them gives
// it to someone in Sales (Sales calls → All missed calls). Each new missed call alerts them again until it is given.
async function newMissedPot(lead, why) {
  if (lead.missedPotTold && !(lead.govMissedAt && lead.missedPotTold < lead.govMissedAt)) return;
  lead.missedPotTold = now();
  const text = `${lead.govMissedAt ? 'Missed call' : 'WhatsApp enquiry'} – not assigned yet (waiting for someone to assign it)`;
  lead.notes = [...(lead.notes || []), { at: now(), by: 'system', text }];
  logActivity(null, 'note', lead, text);
  save();
  const d = today(), all = reachLeads(), on = all.filter((u) => working(u, d)), n = lead.govMissedCount || 0;
  const msg = [`📞 New ${lead.govMissedAt ? 'missed call' : 'Govianu WhatsApp enquiry'} to assign: ${lead.name || '+' + lead.phone}`,
    `Caller: ${lead.name || 'not known'} (+${lead.phone})`,
    lead.govMissedAt ? `Called 8088 330 330: ${fmtWhen(lead.govMissedAt)}${n > 1 ? ` (${n} missed calls)` : ''}` : `Wrote to the Govianu WhatsApp (${why})`,
    ...(lead.aiSummary ? ['About: ' + lead.aiSummary] : []),
    'Current status: Not assigned yet. Please give it to someone in Sales – dashboard → Sales calls → All missed calls.'].join('\n');
  const engine = require('./engine');
  for (const u of on.length ? on : all) await engine.alertEmployee(asEmp(u), msg, lead.phone).catch((e) => console.error('[govianu] missed-call to assign', e.message));
}
// Once: potentials the hub had given out by itself (in turn, or to the one person they all went to) and nobody has called
// yet go back to "not assigned". Ones a person gave to someone, and ones already called, stay. Who had it is kept in reachWas.
function reachBlankOnce() {
  if (db.settings.reachBlanked) return 0;
  const auto = db.settings.reachOwner || '';
  let n = 0;
  for (const l of Object.values(db.leads)) {
    if (!isReachPot(l)) continue;
    l.reachPotAt ||= l.salesAssignedAt || now();
    if (!l.salesId || !(['turn', 'Re-approach'].includes(l.salesAssignedBy) || l.salesId === auto) || crm().reachCalled(l)) continue;
    l.reachWas = { salesId: l.salesId, salesName: l.salesName, salesAssignedAt: l.salesAssignedAt, salesAssignedBy: l.salesAssignedBy, assignedTo: l.assignedTo, assignedBy: l.assignedBy };
    if (l.assignedBy === 'sales-turn') { delete l.assignedTo; delete l.assignedBy; }
    for (const k of ['salesId', 'salesName', 'salesAssignedAt', 'salesAssignedBy', 'reachHeldOwner']) delete l[k];
    l.notes = [...(l.notes || []), { at: now(), by: 'system', text: `Re-approach potential – back to not assigned (was with ${l.reachWas.salesName || 'Sales'})` }];
    n++;
  }
  db.settings.reachBlanked = { at: now(), n };
  save();
  return n;
}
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
  const team = desk().length ? desk() : salesTeam();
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
  const people = salesOf(lead) ? [salesOf(lead)] : desk().length ? desk() : salesTeam();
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
// Govianu chats (8088 missed calls and every Govianu WhatsApp number): the assistant answers every message, 24/7, even after
// a team member wrote – it reads the whole chat first. Only switching it off for that person by hand stops it.
const aiCovers = (lead) => Boolean(isGov(lead) && lead.aiPaused && !lead.aiPausedManual);

async function assign(lead, { to, by = null, byId = '', why = 'missed call' } = {}) {
  if (!isGov(lead)) return null;
  if (!to && salesOf(lead)) return salesOf(lead);
  if (!to && lead.govReach && !lead.govMissedAt) { await newReachPot(lead); return null; } // never given out by itself
  if (!to && reachLeads().length) { await newMissedPot(lead, why); return null; } // the assigners give it out (no one set: in turn, as before)
  const u = to ? salesById(to) : pickSales();
  if (!u) { console.warn('[govianu] no one in the Sales team to give', lead.phone, 'to'); return null; }
  if (to) marks.clear(lead.phone, by || 'HR'); // given to someone by hand: a normal lead again
  const before = lead.salesId;
  if (lead.govReach && !lead.govMissedAt) lead.reachPotAt ||= lead.salesAssignedAt || now();
  Object.assign(lead, { salesId: u.id, salesName: u.name, salesAssignedAt: now(), salesAssignedBy: to ? by || 'HR' : 'turn' });
  const hubId = hubIdOf(u);
  if (hubId) { lead.assignedTo = hubId; lead.assignedBy = 'sales-turn'; }
  const text = `${to ? 'Given' : 'Assigned in turn'} to ${u.name} (Sales)${before && before !== u.id ? ' – was ' + (salesById(before)?.name || 'someone else') : ''}`;
  lead.notes = [...(lead.notes || []), { at: now(), by: by || 'system', text }];
  logActivity(hubId, 'assigned', lead, text);
  save();
  const engine = require('./engine');
  // a re-approach potential: only the person it was given to is alerted (the missed-call desk is not)
  // (the people who look after them are told on WhatsApp who it was given to)
  if (lead.govReach && !lead.govMissedAt) {
    let card = null; try { card = await crm().reachCardOf(lead); } catch { /* no CRM */ }
    delete lead.reachHeldNew; delete lead.reachHeldOwner;
    // their day off (Sales: Tuesday) or leave: held, sent the next working morning
    if (!working(u, today())) lead.reachHeldOwner = true;
    else await engine.alertEmployee(asEmp(u), card ? `🔥 Re-approach lead given to you\n\n${card.text}\n\nPlease call them – the hub reminds you until you do.` : `🔥 Re-approach lead for you: ${lead.name || '+' + lead.phone}. Please call them.`, lead.phone, { card }).catch((e) => console.error('[govianu] alert', e.message));
    try { await crm().reachAssignedNotify([lead], by); } catch (e) { console.error('[govianu] re-approach alert', e.message); }
    return u;
  }
  delete lead.govGiven; // an earlier reassignment ends here
  if (to && watchIds().length) {
    lead.govGiven = { at: now(), uid: u.id, by: by || 'HR', tell: [...new Set([u.id, ...watchIds(), ...alertIds()])].filter((id) => id === u.id || (id !== byId && mayHear(crmUser(id), lead))), n: 0, lastAt: 0 };
    save();
    await teamNotify(lead, assignedText(lead, u, 'given by ' + (by || 'HR')), [u, ...watchIds().map(crmUser)]);
    await tellGiven(lead);
    return u;
  }
  await teamNotify(lead, assignedText(lead, u, to ? 'given by ' + (by || 'HR') : 'in turn'), [u]);
  if (alertList().length) { // the alert list only
    for (const o of onlyOwn(alertList(), lead)) await engine.alertEmployee(asEmp(o), o.id === u.id ? `📞 ${to ? 'Given to you' : 'New Govianu caller for you'}: ${lead.name || '+' + lead.phone} (${why}). ${lead.aiSummary ? lead.aiSummary + '\n' : ''}Please call them.` : `📞 Govianu caller ${lead.name || '+' + lead.phone} (${why}) – given to ${u.name}. ${lead.aiSummary ? lead.aiSummary + '\n' : ''}Please make sure they are called back.`, lead.phone).catch((e) => console.error('[govianu] alert list', e.message));
    return u;
  }
  for (const o of onlyOwn(desk(), lead)) if (o.id !== u.id) await engine.alertEmployee(asEmp(o), `📞 Govianu caller ${lead.name || '+' + lead.phone} (${why}) – given to ${u.name}. ${lead.aiSummary ? lead.aiSummary + '\n' : ''}Either of you can call them back.`, lead.phone).catch((e) => console.error('[govianu] desk alert', e.message));
  await engine.alertEmployee(asEmp(u), `📞 ${to ? 'Given to you' : 'New Govianu caller for you'}: ${lead.name || '+' + lead.phone} (${why}). ${lead.aiSummary ? lead.aiSummary + '\n' : ''}Our assistant is asking them on WhatsApp what the call was about – open the chat, then call them back.`, lead.phone).catch((e) => console.error('[govianu] alert', e.message));
  return u;
}

// Once a lead is given to someone, the other Sales people hear nothing about it (no alert, pop-up or email): only the person it
// is with, the people who assign, and people outside Sales on the alert / watch lists (HR, admin) are told.
const mayHear = (p, lead) => Boolean(p && (!lead?.salesId || p.id === lead.salesId || !salesById(p.id) || reachLeadIds().includes(p.id)));
const onlyOwn = (list, lead) => list.filter((p) => mayHear(p, lead));
// Someone answered a caller on 8088: the caller is theirs (if nobody has them yet) and is not a missed call to assign –
// the people who assign get an email saying who picked it up.
async function pickedUp(lead, emp, c = {}) {
  if (!isGov(lead) || removed(lead) || lead.spam || marks.muted(lead.phone) || !emp) return null;
  const u = salesTeam().find((x) => { try { return [...require('./crm-calls').identity(x).ids].includes(emp.id); } catch { return false; } }) || null;
  const name = u?.name || emp.name || 'our team';
  Object.assign(lead, { govPickedAt: c.startedAt || now(), govPickedBy: name });
  if (u && !lead.salesId) {
    Object.assign(lead, { salesId: u.id, salesName: u.name, salesAssignedAt: now(), salesAssignedBy: 'picked up the call' });
    const hubId = hubIdOf(u); if (hubId) { lead.assignedTo = hubId; lead.assignedBy = 'sales-turn'; }
  }
  const text = `Call picked up by ${name}${lead.salesId && lead.salesId !== u?.id ? ' (the caller stays with ' + (lead.salesName || 'their Sales person') + ')' : ''}`;
  lead.notes = [...(lead.notes || []), { at: now(), by: 'system', text }];
  logActivity(null, 'call_in', lead, text);
  save();
  try { await crm().pickedUpMail(lead, name, c); } catch (e) { console.error('[govianu] picked-up mail', e.message); }
  return u;
}
// who hears about this lead: its Sales person, or the whole Sales team if nobody has it yet
const alertees = (lead) => { if (removed(lead)) return []; if (alertList().length) return onlyOwn(alertList(), lead).map(asEmp); const u = salesOf(lead), d = desk(); if (d.length) return [...new Map([...(u ? [u] : []), ...onlyOwn(d, lead)].map((x) => [x.id, asEmp(x)])).values()]; return u ? [asEmp(u)] : salesTeam().map(asEmp); };
async function alertSales(lead, text) {
  if (lead?.spam || lead?.govRemoved || lead?.testNumber) return; // marked as spam / test number: nobody is alerted
  const engine = require('./engine');
  for (const e of alertees(lead)) await engine.alertEmployee(e, text, lead.phone).catch((x) => console.error('[govianu] alert', x.message));
}

// ── Call-backs: WhatsApp reminders to Sales until someone calls the caller ──
// A call-back = any call we make to them (MyOperator, or a Sales mobile through Callyzer), or a call of theirs that
// someone answers, after their last missed call. Then the reminders stop and the call-back shows everywhere.
const istMin = () => { const p = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }).split(':'); return (+p[0] % 24) * 60 + +p[1]; };
// our employee on that call: a Sales person whose phone matches the MyOperator agent's phone, else the hub team
// member, else the name MyOperator has for the login
function whoTook(c) {
  if (c.source === 'callyzer') return c.empName || require('./store').employee(c.employeeId)?.name || c.agentName || '';
  const legs = (c.legs || []).filter((l) => l.type === 'agent');
  const leg = legs.find((l) => l.result === 'answered') || (c.direction === 'outgoing' ? legs[0] : null);
  const p = normPhone(leg?.agent?.contact || leg?.agent?.phone || leg?.agent?.number || '');
  let u = null; try { u = p ? crm().db.users.find((x) => x.active !== false && normPhone(x.phone) === p) : null; } catch { /* no CRM */ }
  const emp = require('./store').employee(c.employeeId);
  return u?.name || (emp && !/super\s*admin|^admin$/i.test(emp.name) ? emp.name : '') || c.agentName || emp?.name || c.empName || '';
}
function callsWith(lead) {
  let cz = []; try { cz = require('./callyzer').list(); } catch { /* no Callyzer */ }
  return [...Object.values(db.calls || {}), ...cz].filter((c) => c.phone === lead.phone)
    .map((c) => ({ at: c.startedAt || c.createdAt || 0, out: c.direction === 'outgoing', connected: c.status === 'bridged', via: c.source === 'callyzer' ? 'mobile' : 'MyOperator',
      by: whoTook(c) }))
    .sort((a, b) => a.at - b.at);
}
function calledBack(lead) {
  const since = lead.govMissedAt || 0;
  return callsWith(lead).find((c) => c.at >= since && (c.out || c.connected)) || null;
}
const REMIND_MIN = () => Math.max(10, Number(process.env.GOV_REMIND_MIN) || 30);
const OFFICE = () => { const m = istMin(); return m >= 9 * 60 + 30 && m < 19 * 60; };
async function callbackTick() {
  const engine = require('./engine');
  for (const lead of Object.values(db.leads)) {
    if (!everGov(lead) || lead.spam || lead.govRemoved || lead.testNumber || !lead.govMissedAt || (lead.govCalledBackAt || 0) >= lead.govMissedAt || staffPhone(lead)) continue;
    if (now() - lead.govMissedAt > 7 * 86_400_000) continue; // a week old: left to the list
    const cb = calledBack(lead);
    if (cb) {
      Object.assign(lead, { govCalledBackAt: cb.at, govCalledBackBy: cb.by, govCalledBackVia: cb.via });
      const text = `${cb.out ? 'Called back' : 'Their call answered'}${cb.by ? ' by ' + cb.by : ''} (${cb.via}${cb.out && !cb.connected ? ', not answered' : ''})`;
      lead.notes = [...(lead.notes || []), { at: now(), by: 'system', text }];
      logActivity(null, cb.out ? 'call_out' : 'call_in', lead, text);
      if (lead.stage === 'new' || lead.stage === 'replied') lead.stage = 'contacted';
      engine.resolvePending(lead.phone, null, 'call back');
      save();
      await teamNotify(lead, `✅ Govianu caller ${lead.name || '+' + lead.phone} – ${text.charAt(0).toLowerCase() + text.slice(1)}, ${fmtWhen(cb.at)}${lead.govMissedAt ? ` (missed call ${fmtWhen(lead.govMissedAt)}, given to ${lead.salesName || '—'})` : ''}`);
      continue;
    }
    if (!OFFICE() || marks.muted(lead.phone)) continue;
    if (givenOpen(lead)) continue; // reassigned by hand: its own 2-hour alerts (givenTick), not these as well
    if (now() - (lead.govRemindAt || lead.salesAssignedAt || lead.govMissedAt) < REMIND_MIN() * 60_000) continue;
    const d = today(), own = salesOf(lead), n = (lead.govReminders || 0) + 1;
    // their Sales person; if they are off today, or from the 3rd reminder, everyone in Sales who is working today
    let to = own && working(own, d) ? [own] : [];
    if (alertList().length) to = alertList().filter((u) => working(u, d)); // the alert list: all of them, every reminder
    else if (desk().length) to = [...new Map([...to, ...desk().filter((u) => working(u, d))].map((u) => [u.id, u])).values()]; // the desk: all of them, every reminder
    else if (!to.length || n >= 3) to = [...new Map([...to, ...salesTeam().filter((u) => working(u, d))].map((u) => [u.id, u])).values()];
    if (!own && reachLeads().length) to = reachLeads().filter((u) => working(u, d)); // not given to anyone yet: the assigners
    if (own) to = onlyOwn(to, lead); // given to someone: the other Sales people are not reminded
    if (!to.length) continue; // nobody working today: from the next working morning
    Object.assign(lead, { govRemindAt: now(), govReminders: n });
    save();
    const when = new Date(lead.govMissedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const text = `⏰ Reminder ${n}: ${lead.name || '+' + lead.phone} called 8088 330 330 (${when}) and has not been called back yet.${own ? ' Given to ' + own.name + '.' : ' Not assigned yet – please give it to someone in Sales (Sales calls → All missed calls).'}${lead.aiSummary ? '\n' + lead.aiSummary : ''}\nPlease call them now – reminders stop once someone calls.`;
    for (const u of to) await engine.alertEmployee(asEmp(u), text, lead.phone).catch((e) => console.error('[govianu] reminder', e.message));
  }
}
// ── Reassigned by hand: told now, then every 2 hours until someone calls ──
const GIVEN_MS = () => (Number(process.env.GOV_GIVEN_HOURS) || 2) * 3_600_000;
const givenCalled = (lead) => callsWith(lead).some((c) => c.at >= lead.govGiven.at && (c.out || c.connected));
const givenOpen = (lead) => Boolean(lead.govGiven && watchIds().length && lead.govGiven.uid === lead.salesId && now() - lead.govGiven.at < 7 * 86_400_000
  && !removed(lead) && !marks.muted(lead.phone) && !lead.spam && !lead.optedOut && lead.aiFlag !== 'not_interested' && !staffPhone(lead) && !givenCalled(lead));
const givenWhat = (lead) => [`Caller: ${lead.name || 'not known'} (+${lead.phone})`,
  lead.govMissedAt ? `Called 8088 330 330: ${fmtWhen(lead.govMissedAt)}${lead.govMissedCount > 1 ? ` (${lead.govMissedCount} missed calls)` : ''}` : 'Wrote to the Govianu WhatsApp',
  ...(lead.aiSummary ? ['About: ' + lead.aiSummary] : [])].join('\n');
// who it was given to – to everyone still to be told; someone off today is told on their next working day
async function tellGiven(lead) {
  const g = lead.govGiven, u = salesById(g.uid), d = today(), hrs = GIVEN_MS() / 3_600_000;
  if (!u) return;
  const what = lead.govMissedAt ? 'Missed call' : 'WhatsApp enquiry';
  for (const id of [...g.tell]) {
    const p = crmUser(id);
    if (p && !working(p, d)) continue;
    g.tell = g.tell.filter((x) => x !== id);
    if (id === u.id) g.toldAt = now();
    save();
    if (p) await require('./engine').alertEmployee(asEmp(p), id === u.id ? `📞 ${what} given to you by ${g.by}\n${givenWhat(lead)}\nPlease call them now – a reminder comes every ${hrs} hours until you do.`
      : `📞 ${what} given to ${u.name} by ${g.by}\n${givenWhat(lead)}\nPlease ask ${u.name} to call them. You will be told every ${hrs} hours until they are called.`, lead.phone).catch((e) => console.error('[govianu] given', e.message));
  }
}
async function givenTick() {
  if (!OFFICE()) return 0;
  let sent = 0;
  for (const lead of Object.values(db.leads)) {
    if (!lead.govGiven || !givenOpen(lead)) continue;
    const g = lead.govGiven, u = salesById(g.uid), d = today();
    if (!u) continue;
    if (g.tell.length) await tellGiven(lead);
    if (!working(u, d)) continue; // their day off (Sales: Tuesday) or leave: no alerts
    if (now() - Math.max(g.at, g.toldAt || 0, g.lastAt) < GIVEN_MS()) continue;
    g.n++; g.lastAt = now(); sent++; save();
    const people = [...new Set([u.id, ...watchIds(), ...alertIds()])].map(crmUser).filter((p) => p && working(p, d) && mayHear(p, lead));
    for (const p of people) await require('./engine').alertEmployee(asEmp(p), `⚠️ Not called back yet – ${p.id === u.id ? 'given to you' : 'given to ' + u.name} ${fmtWhen(g.at)} (alert ${g.n})\n${givenWhat(lead)}\n${p.id === u.id ? 'Please call them now.' : `Please ask ${u.name} to call them.`}`, lead.phone).catch((e) => console.error('[govianu] given alert', e.message));
  }
  return sent;
}
// a team member's own phone (a test call): never a missed call to chase
const staffPhone = (lead) => { try { return require('./engine').isStaffPhone(lead.phone); } catch { return false; } };
const needsCallback = (lead) => Boolean(everGov(lead) && !marks.muted(lead.phone) && !lead.spam && !lead.govRemoved && !lead.testNumber && !staffPhone(lead) && lead.govMissedAt &&(lead.govCalledBackAt || 0) < lead.govMissedAt);

// ── The team list (GOVIANU_TEAM_NOTIFY: the numbers of everyone in the Govianu calls WhatsApp group) ──
// WhatsApp's official API cannot post into a group, so the same update goes to each of them from the company number:
// who called, when, who it was given to, and later who called them back.
const teamPhones = () => [...new Set(String(process.env.GOVIANU_TEAM_NOTIFY || '').split(/[,;\n]+/).map((p) => normPhone(p)).filter(Boolean))];
const fmtWhen = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function teamNotify(lead, text, skip = []) {
  if (alertList().length || removed(lead) || lead?.spam) return; // an alert list is set: only they are told
  const engine = require('./engine');
  const not = new Set(skip.map((u) => normPhone(u?.phone)).filter(Boolean));
  for (const p of teamPhones()) if (!not.has(p)) await engine.alertEmployee({ id: 'team:' + p, name: 'Govianu team', phone: p, email: '' }, text, lead.phone).catch((e) => console.error('[govianu] team update', e.message));
}
function assignedText(lead, u, how) {
  const n = lead.govMissedCount || 0;
  return [`📞 Govianu ${lead.govMissedAt ? 'missed call' : lead.govReach ? 're-approach lead – interested' : 'WhatsApp enquiry'} – given to ${u.name}`,
    `Caller: ${lead.name || 'not known'} (+${lead.phone})`,
    lead.govReach && !lead.govMissedAt ? `Enquired earlier about ${lead.reachInterest || "our projects"}; replied to our re-approach WhatsApp` : lead.govMissedAt ? `Called 8088 330 330: ${fmtWhen(lead.govMissedAt)}${n > 1 ? ` (${n} missed calls so far)` : ''}` : `Wrote to the Govianu WhatsApp: ${fmtWhen(lead.lastInboundAt || now())}`,
    `Given to: ${u.name} – ${how} at ${fmtWhen(now())}`,
    lead.aiSummary ? `About: ${lead.aiSummary}` : 'About: our assistant is asking them on WhatsApp',
    `Status: waiting for a call back – reminders every ${REMIND_MIN()} min until someone calls`].join('\n');
}

module.exports = { pickedUp, mayHear, assignedText, alertHealth, watchIds, setWatch, givenTick, givenOpen, working, today, reachBlankOnce, reachLeadIds, reachLeads, setReach, isReachPot, crmUser, alertList, alertIds, setAlert, removed, desk, deskIds, setDesk, ALERT_NAME, ALERT_TEXT, ALERT_TEMPLATE, CARD_NAME, CARD_TEMPLATE, cardTemplateStatus, flat, alertTemplateStatus, createAlertTemplate, recentAlerts, waError, whoTook, teamNotify, teamPhones, callbackTick, calledBack, needsCallback, callsWith, salesAway, aiCovers, BRAND, isGov, everGov, setActive, govMessages, govStart, TEMPLATE, TEMPLATE_NAME, TEXT, templateStatus, templateInfo, createTemplate, missedCallReply, salesTeam, salesOf, salesById, pickSales, assign, alertees, alertSales, asEmp, leadLink };
