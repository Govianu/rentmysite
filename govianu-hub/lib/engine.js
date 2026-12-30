const { db, save, normPhone, fill, uid, now, employee, logActivity, notify, BRANDS } = require('./store');
const myop = require('./myop');
const { minText } = require('./mintext');
const { plain, hasEmoji } = require('./plain');
const { draftReply, aiConfigured } = require('./ai');
const { sendMail, mailConfigured } = require('./mail');
const { upsertLead, autoAssign, skipReason } = require('./leads');
const gov = require('./govianu');

const MIN = 60_000;
const HUMAN = (by) => by && !['ai', 'campaign', 'api', 'myop-campaign', 'unknown', 'system'].includes(by);
const fmtPhone = (p) => (p ? `+${p}` : '');

// staff phones: the Hub team list, and every number of everyone in the employee dashboard (their test calls are not customers)
function employeePhones() {
  const out = new Set(db.employees.map((e) => normPhone(e.phone)).filter(Boolean));
  try { for (const p of require('./crm').staffPhones()) out.add(p); } catch { /* employee dashboard not loaded */ }
  return out;
}
const isStaffPhone = (phone) => Boolean(phone && employeePhones().has(normPhone(phone) || phone));
// Shared logins (e.g. support@) never get leads assigned and don't receive customer alerts.
const SHARED = (process.env.TEAM_EXCLUDE_EMAILS ?? 'support@govianu.com').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
const isShared = (e) => !e || SHARED.includes(String(e.email).toLowerCase());
// Everyone who should hear about an unanswered customer of this business
function alertTeam(brand) {
  return db.employees.filter((e) => e.active !== false && !isShared(e) && (!brand || (e.brands || []).includes(brand)));
}
function admins() {
  return db.employees.filter((e) => e.role === 'admin' && e.active !== false);
}
function byMyopUser(userId) {
  return userId ? db.employees.find((e) => e.myopUserId && e.myopUserId === userId) || null : null;
}
function trackUnmapped(userId, info = {}) {
  if (!userId) return;
  const u = (db.unmappedAgents[userId] ||= { name: '', email: '', count: 0 });
  Object.assign(u, Object.fromEntries(Object.entries(info).filter(([, v]) => v)));
  u.count++;
  u.lastAt = now();
}
// Record which team member contacted the lead: the first one stays as "contacted by", the latest as "last contact".
function markContact(lead, empId, how, at = now()) {
  if (!lead || !empId || !employee(empId)) return;
  // shared logins (support@) are recorded as "last contact" but never as "contacted by" or "assigned to"
  if (!lead.contactedBy && !isShared(employee(empId))) {
    lead.contactedBy = empId;
    lead.contactedAt = at;
    lead.contactedHow = how;
    logActivity(empId, 'contacted', lead, `Contacted ${lead.name || fmtPhone(lead.phone)} first (${how})`);
  }
  const emp = employee(empId);
  if (!isShared(emp) && !['manual', 'first-contact', 'sales-turn'].includes(lead.assignedBy)) {
    lead.assignedTo = empId;
    lead.assignedBy = 'first-contact';
    logActivity(empId, 'assigned', lead, `Assigned to ${emp.name} (replied first)`);
  }
  lead.lastContactBy = empId;
  lead.lastContactAt = at;
  lead.lastContactHow = how;
  advance(lead, 'contacted');
}

const advance = (lead, to) => {
  const order = ['new', 'contacted', 'replied', 'qualified', 'meeting', 'cta_sent', 'signed'];
  if (lead.stage === 'lost') return;
  if (order.indexOf(to) > order.indexOf(lead.stage)) lead.stage = to;
};

// ───────────────────────── staff alerts ─────────────────────────
const HUB_URL = () => (process.env.APP_URL || 'https://hub.govianu.com').replace(/\/$/, '');
// The team dashboard of the lead's business, where WhatsApp & Calls lives
const teamDash = (phone) => {
  if (gov.isGov(db.leads[phone])) return gov.leadLink(phone);
  const site = BRANDS[db.leads[phone]?.brand]?.site || BRANDS.rentmysite.site;
  try { return new URL(site).origin + '/team?next=comms'; } catch { return site; }
};
// 🔴 Ready: they shared the Google pin of their space AND chose how to fund it (invest themselves or our investing partner)
// …or a team member marked them as a potential lead by hand (potential: true); potential: false takes them out
// RentMySite: a potential lead only once the agreement (CTA) is signed. Before that they are "interested" (chose a plan
// or agreed): the AI keeps asking them to sign, and the readiness / opportunity messages go to them.
const isInterested = (lead) => Boolean(lead && lead.potential !== false && (['self', 'investor'].includes(lead.funding) || lead.agreedAt));
// PMB institutions we approached: no investment involved, so agreeing to go ahead makes them a potential lead
// RentMySite: potential only when all three are done – the site is ready (site readiness from the owner's end is
// mandatory; there is no plan 2 right now), the CTA is signed and the KYC is sent (Aadhaar and PAN with
// their cards, and the legal opinion on the property – until then the site is on hold; bank details come later)
const rmsSteps = (lead) => ({ ready: Boolean(lead.siteReadyAt), cta: Boolean(lead.ctaSignedAt), kyc: Boolean(lead.kycFullAt) });
const rmsDone = (lead) => { const s = rmsSteps(lead); return s.ready && s.cta && s.kyc; };
const isHot = (lead) => Boolean(lead && lead.potential !== false && (lead.potential === true
  || (lead.brand === 'pmb' ? (lead.segment === 'seeker' ? lead.ctaSignedAt   // space seekers: potential once they sign the CTA
    // PMB space providers: also only once the complete KYC and the legal opinion are in (until then their space is on hold)
    : (lead.ctaSignedAt || ['self', 'investor'].includes(lead.funding) || (lead.segment && lead.agreedAt)) && Boolean(lead.kycFullAt)) : rmsDone(lead))));
// Interested: send the readiness + investment message (once) shortly after
const nurture = () => setTimeout(() => require('./site').askReadiness({ send: true }).catch((e) => console.error('[readiness]', e.message)), 30_000);
// The AI is answering this chat (no person has taken over): then the team is only alerted for ready leads
// stopped for this chat (a person took over) – unless it's a Govianu chat whose Sales person is off today
const aiStopped = (lead) => Boolean(lead.aiPaused && !gov.aiCovers(lead));
const aiHandles = (lead) => Boolean(db.settings.ai.enabled && aiConfigured() && lead && !aiStopped(lead));
// re-approached leads nobody has been given yet: no alerts (they come once the assistant finds them interested)
// marked as spam or removed from the Sales list on the dashboard (test numbers): never a missed call, alert or reminder
// test numbers: the assistant still answers them
// marked for review / deleted (lib/leadmark.js): no alerts or reminders either
const marks = require('./leadmark');
const ignored = (lead) => Boolean(lead?.spam || lead?.govRemoved || lead?.testNumber || marks.muted(lead?.phone));
const shouldAlert = (lead) => !ignored(lead) && !reach().quiet(lead) && (isHot(lead) || !aiHandles(lead));
const reach = () => require('./govreach');
async function alertLeadTeam(lead, text) {
  if (reach().quiet(lead)) return;
  if (gov.isGov(lead)) return gov.alertSales(lead, text);
  const owner = employee(lead.assignedTo);
  for (const e of owner && !isShared(owner) ? [owner] : alertTeam(lead.brand)) await alertEmployee(e, text, lead.phone, { email: true });
}
async function markHot(lead, { quiet = false } = {}) {
  if (!isHot(lead) || lead.hot) return;
  lead.hot = true;
  lead.hotAt = now();
  advance(lead, 'qualified');
  const how = lead.segment === 'seeker' ? `signed the CTA – share pictures of spaces that fit${lead.seekerNeed ? ` (${String(lead.seekerNeed).split('\n')[0].slice(0, 120)})` : ''} on WhatsApp now`
    : lead.brand !== 'pmb' && rmsDone(lead) ? 'site ready, signed the agreement (CTA) and sent the complete KYC and legal opinion' : lead.ctaSignedAt ? `signed the agreement (CTA)${lead.kycFullAt ? ' and sent the complete KYC and legal opinion' : ''}` : lead.potential === true && !lead.funding ? 'was marked as a potential lead by the team'
    : lead.funding === 'self' ? 'is ready to invest' : lead.funding === 'investor' ? 'is looking for a partner / investor – prepare the investment & infrastructure plan' : 'is ready to go ahead';
  lead.notes = [...(lead.notes || []), { at: now(), by: 'ai', text: `🔴 Potential lead: ${lead.mapPin ? 'shared the Google pin and ' : ''}${how}` }];
  logActivity(null, 'note', lead, `🔴 Potential lead${lead.funding ? ` (${lead.funding === 'self' ? 'will invest' : 'investor-funded'})` : ''}`);
  const owner = employee(lead.assignedTo);
  if (quiet) { save(); return; }
  for (const e of owner && !isShared(owner) ? [owner] : alertTeam(lead.brand)) {
    await alertEmployee(e, `🔴 POTENTIAL LEAD: ${lead.name || fmtPhone(lead.phone)} (${lead.brand}) ${lead.mapPin ? 'shared the Google pin and ' : ''}${how}.${lead.mapPin ? `\nPin: ${lead.mapPin} (approve the site in Approvals)` : ''}\n${lead.aiSummary || ''}\nReply or call now to take over.`, lead.phone, { email: true });
  }
  save();
}
// They signed the agreement (CTA): the CRM team creates a WhatsApp group (client, relationship manager,
// the CRM number) and shares the investment plan there. WhatsApp's API cannot create groups from our number, so the
// team gets everything ready to copy and marks "Group created" on the lead.
const TYPE_NAMES = { rent_only: 'Rent only, as it is', share_no_infra: 'Revenue share, no infrastructure', ready_readiness: 'Ready for site readiness', no_readiness: 'Won\'t do site readiness', no_money: 'No money – lease / joint development' };
async function requestGroup(lead, by = 'ai') {
  if (lead.groupStatus) return;
  lead.groupStatus = 'requested';
  lead.groupRequestedAt = now();
  if (!lead.funding || lead.funding === 'undecided') lead.funding = lead.customerType === 'no_money' ? 'investor' : 'self';
  const brand = lead.brand === 'pmb' ? 'PartnerMyBusiness' : 'RentMySite';
  const place = lead.chatSpace?.place || lead.area || '';
  const crm = process.env.CRM_WHATSAPP || db.settings.crmNumber || '';
  lead.notes = [...(lead.notes || []), { at: now(), by, text: '👥 Signed the agreement – create the WhatsApp group and share the investment plan' }];
  logActivity(null, 'note', lead, '👥 Signed the agreement – WhatsApp group requested');
  await markHot(lead, { quiet: true });
  await alertLeadTeam(lead, `✅👥 SIGNED – CREATE WHATSAPP GROUP: ${lead.name || fmtPhone(lead.phone)} signed the agreement (${lead.funding === 'investor' ? 'plan 2: we fund, 25%, 5 years' : 'plan 1: they invest, 50%'}${TYPE_NAMES[lead.customerType] ? ' · ' + TYPE_NAMES[lead.customerType] : ''}).
Group name: ${brand} · ${lead.name || fmtPhone(lead.phone)}${place && !/^https?:/.test(place) ? ' · ' + place : ''}
Add: the client ${fmtPhone(lead.phone)}${crm ? ', the CRM number ' + crm : ''} and the relationship manager.
Post first: the investment plan – https://rentmysite.ai/investment.html – and their feasibility report.
${lead.mapPin ? 'Pin: ' + lead.mapPin + '\n' : ''}${lead.aiSummary || ''}
Then mark "Group created" on the lead.`);
  save();
}

// card: a lead card ({ text, fields }) – sent line by line instead of the text (the text stays in the dashboard alerts)
async function alertEmployee(emp, text, phone, { email = false, card = null, again = null, noOpen = false } = {}) {
  if (!emp) return;
  if (phone && marks.muted(phone)) return; // marked for review or deleted: nobody is alerted or reminded
  const note = again ? null : notify(emp.id, text, phone);
  // a CRM team member's lead alert (MyOperator call, website enquiry, re-approach) goes as the lead card
  if (!card && !again && phone && String(emp.id || '').startsWith('crm:')) { try { const c = require('./crm').alertCard(text, phone); if (c) { card = c; text = c.text; } } catch (e) { console.error('[alert] card', e.message); } }
  const alert = { to: emp.name, raw: text, lead: phone || '', tries: again ? (again.tries || 0) : 0, ...(note ? { nid: note.id } : {}) }; // kept so a failed alert can be sent again
  // On the phone the alert opens the lead itself (or the "waiting for reply" list for a reminder about several)
  if (!noOpen) text = `${text}\n\n👉 Open: ${phone ? teamDash(phone) : BRANDS.rentmysite.site}`;
  text = plain(text); // WhatsApp goes without emojis
  const p = normPhone(emp.phone);
  if (p && card && myop.configured() && await sendCard(p, emp, card, alert)) return;
  if (p && myop.configured()) {
    const { templateName, variable } = db.settings.staffAlert;
    const govLead = phone && gov.everGov(db.leads[phone]);
    try {
      // the Govianu alert template whenever it is approved and there is no other template: plain text only reaches a
      // team member who wrote to the number in the last 24 hours (WhatsApp's rule) – that is why alerts were failing
      const govTpl = (govLead || !templateName) && (await gov.alertTemplateStatus().catch(() => '')) === 'approved';
      const r = govTpl
        ? await myop.sendTemplate(p, gov.ALERT_NAME, { body: { details: gov.flat(text) }, brand: gov.BRAND })
        : templateName
        ? await myop.sendTemplate(p, templateName, { body: { [variable || 'details']: text.slice(0, 900) } })
        : await myop.sendText(p, text);
      if (again) { again.retried = true; again.status = 'resent'; }
      db.messages.push({ id: uid(), alert, myopId: r.messageId, refId: r.refId, phone: p, dir: 'out', by: 'system', internal: true, text, at: now(), status: 'queued', gov: Boolean(govLead), via: govTpl ? 'Govianu number (template)' : templateName ? 'RMS number (template)' : 'RMS number (plain text)' });
    } catch (e) {
      if (again) again.error = e.message; // a retry that failed again: the same row, no new one
      else db.messages.push({ id: uid(), alert, phone: p, dir: 'out', by: 'system', internal: true, text, at: now(), status: 'failed', gov: Boolean(govLead), error: e.message });
      console.error(`[alert] WhatsApp to ${emp.name} failed: ${e.message}`);
    }
  }
  // a team member added from MyOperator has a made-up address (…@myoperator.local) – no email to that
  if (email && mailConfigured() && /@[^@\s]+\.[a-z]{2,}$/i.test(emp.email || '') && !/\.local$/i.test(emp.email)) await sendMail(emp.email, 'Govianu Hub alert', `${text}\n\n${process.env.APP_URL || ''}`).catch(() => {});
}

// Alerts that failed for a passing reason (no balance on MyOperator, WhatsApp busy, network) go again by themselves every
// 10 minutes for 12 hours – so after a recharge the team still gets what they missed. Template / number problems are not retried.
const PASSING = /balance|insufficient|recharge|credit|wallet|payment|131042|CHAT_5001|temporarily|busy|MyOperator (402|429|5\d\d)|ECONN|ETIMEDOUT|EAI_AGAIN|socket|fetch failed|network|timeout/i;
async function retryAlerts() {
  if (!myop.configured()) return 0;
  const since = now() - 12 * 60 * MIN;
  const due = db.messages.filter((m) => m.alert && m.status === 'failed' && !m.retried && m.at > since && (m.alert.tries || 0) < 8 && PASSING.test(m.error || '')).slice(-30);
  let n = 0;
  for (const m of due) {
    m.alert.tries = (m.alert.tries || 0) + 1;
    await alertEmployee({ id: '', name: m.alert.to, phone: m.phone }, m.alert.raw, m.alert.lead || null, { again: m }).catch(() => {});
    if (m.retried) n++;
  }
  if (due.length) { save(); console.log(`[alert] resent ${n} of ${due.length} failed alerts`); }
  return n;
}

// A lead card from the Govianu number: a plain message when their chat with it is open (only the card, nothing else),
// otherwise the approved card template. False = neither possible: the caller sends the one-line alert instead.
async function sendCard(p, emp, card, alert = null) {
  const open = (db.leads[p]?.govWindowUntil || 0) - now() > 5 * MIN, text = plain(card.text);
  const ways = [...(open ? ['text'] : []), ...((await gov.cardTemplateStatus().catch(() => '')) === 'approved' ? ['template'] : [])];
  for (const way of ways) {
    try {
      const r = way === 'text' ? await myop.sendText(p, text, gov.BRAND) : await myop.sendTemplate(p, gov.CARD_NAME, { body: Object.fromEntries(Object.entries(card.fields).map(([k, v]) => [k, plain(gov.flat(v)) || '-'])), brand: gov.BRAND });
      db.messages.push({ id: uid(), ...(alert ? { alert: { ...alert, card: true } } : {}), myopId: r?.messageId, refId: r?.refId, phone: p, dir: 'out', by: 'system', internal: true, text, at: now(), status: 'queued', gov: true, via: `Govianu number (lead card${way === 'template' ? ', template' : ''})` });
      return true;
    } catch (e) { console.error(`[alert] lead card to ${emp.name} (${way}) failed: ${e.message}`); }
  }
  return false;
}

// ───────────────────────── pending (awaiting a human) ─────────────────────────
function openPending(lead, kind, text, at) {
  const p = db.pending[lead.phone];
  if (p && p.status === 'open') {
    p.lastAt = at;
    p.lastText = text;
    p.count++;
    if (kind === 'missed_call') p.kind = 'missed_call';
    return p;
  }
  return (db.pending[lead.phone] = {
    phone: lead.phone,
    brand: lead.brand,
    assignedTo: lead.assignedTo,
    kind,
    firstAt: at,
    lastAt: at,
    lastText: text,
    count: 1,
    remindersSent: 0,
    lastReminderAt: 0,
    escalated: false,
    status: 'open',
  });
}

function resolvePending(phone, byId, how) {
  const p = db.pending[phone];
  if (!p || p.status !== 'open') return;
  p.status = 'resolved';
  p.resolvedAt = now();
  p.resolvedBy = byId || null;
  p.how = how;
  p.assignedTo = db.leads[phone]?.assignedTo || p.assignedTo;
  db.pendingLog ||= [];
  db.pendingLog.push({ phone, brand: p.brand, assignedTo: p.assignedTo, kind: p.kind, firstAt: p.firstAt, resolvedAt: p.resolvedAt, resolvedBy: p.resolvedBy, how, escalated: p.escalated, remindersSent: p.remindersSent });
  if (db.pendingLog.length > 50000) db.pendingLog.splice(0, db.pendingLog.length - 50000);
  clearTimeout(aiTimers.get(phone));
  if (byId) logActivity(byId, 'replied', db.leads[phone], `Responded (${how}) after ${minText((p.resolvedAt - p.firstAt) / MIN)}`, { responseMs: p.resolvedAt - p.firstAt });
  save();
}

// ───────────────────────── webhook: entry ─────────────────────────
async function handleWebhook(ev) {
  if (!ev || typeof ev !== 'object' || !ev.event_type) return;
  if (ev.event_id) {
    if (db.seenEvents.includes(ev.event_id)) return;
    db.seenEvents.push(ev.event_id);
  }
  const t = String(ev.event_type);
  if (String(ev.channel).toLowerCase() === 'whatsapp' || t.startsWith('message.') || t.startsWith('conversation.')) await handleWhatsApp(ev);
  else await handleCall(ev);
  save();
}

function textOf(data) {
  if (!data) return '';
  const c = data.context || {};
  if (data.type === 'text') return c.body || '';
  if (data.type === 'template') return `[template] ${c.template_name || ''}`.trim();
  // A tapped reply button or list row: keep the button's words, so the AI and the team read it as a typed answer
  const tapped = c.button_reply || c.interactive?.button_reply || c.list_reply || c.interactive?.list_reply || c.button || data.button || data.interactive?.button_reply;
  if (tapped || data.type === 'interactive' || data.type === 'button') {
    const t = tapped?.title || tapped?.text || tapped?.payload || c.title || c.text || c.body;
    if (t) return String(typeof t === 'object' ? t.body || '' : t);
  }
  // A shared WhatsApp location: keep it as a Google Maps link the team and the AI can use
  const lat = c.latitude ?? c.location?.latitude, lng = c.longitude ?? c.location?.longitude;
  if (data.type === 'location' || (lat != null && lng != null)) return `[location pin] https://maps.google.com/?q=${lat},${lng}${c.name ? ' ' + c.name : ''}${c.address ? ', ' + c.address : ''}`.trim();
  if (c.caption) return `${c.caption} [${data.type}]`;
  if (c.body) return c.body;
  return `[${data.type || 'message'}]`;
}

// ───────────────────────── WhatsApp events ─────────────────────────
async function handleWhatsApp(ev) {
  const p = ev.payload || {};
  const conv = p.conversation || {};
  const phone = normPhone(ev.customer_identifier || `${conv.customer_country_code || ''}${conv.customer_contact || ''}`);
  // which of our WhatsApp numbers this is about: the PMB number (PMB_WA_PHONE_NUMBER_ID) or the main one
  const lineBrand = myop.brandOfWaId(p.phone_number_id || ev.system_identifier);
  { const wid = String(p.phone_number_id || ev.system_identifier || ''); // each WhatsApp number id is logged once, to help set PMB_WA_PHONE_NUMBER_ID
    const seen = wid + (lineBrand ? ':' + lineBrand : ''); if (wid && !(db.settings.waSeenIds ||= []).includes(seen)) { db.settings.waSeenIds.push(seen); console.log(`[myop] WhatsApp message on number id ${wid}${lineBrand ? ' (' + lineBrand + ' number)' : db.settings.waPhoneNumberId && db.settings.waPhoneNumberId !== wid ? ' (not the main number – is this the PMB number?)' : ' (main number)'}`); } }
  if (!lineBrand && !db.settings.waPhoneNumberId && (p.phone_number_id || ev.system_identifier)) {
    db.settings.waPhoneNumberId = String(p.phone_number_id || ev.system_identifier);
    console.log(`[myop] learned WhatsApp phone_number_id ${db.settings.waPhoneNumberId}`);
  }
  if (!phone) return;
  const isStaff = employeePhones().has(phone);
  const find = () => db.messages.find((m) => (p.id && m.myopId === p.id) || (p.metadata?.myop_ref_id && m.refId === p.metadata.myop_ref_id));
  // a worker from the labour network list (lib/labour.js): their chat is kept there, away from Sales
  if (!isStaff && require('./labour').handle(ev.event_type, phone, { p, conv, text: () => textOf(p.data), wid: String(p.phone_number_id || ev.system_identifier || '') })) return save();

  switch (ev.event_type) {
    case 'message.received': {
      try { reach().fixTestNumbers(); } catch (e) { console.error('[govianu] test numbers', e.message); }
      const staffChat = (isStaff || Boolean(db.leads[phone]?.testNumber)) && lineBrand === gov.BRAND; // a colleague writing to a Govianu number: the assistant answers them too
      if (lineBrand) console.log(`[${lineBrand}] WhatsApp received on the ${lineBrand} number${p.phone_number_id ? ' (id ' + p.phone_number_id + ')' : ''} from …${String(phone).slice(-4)}${staffChat ? ' – a staff phone: the assistant answers, not given to Sales' : isStaff ? ' – a staff phone, so not added as a lead' : ''}`);
      else console.log(`[whatsapp] received on number id ${p.phone_number_id || ev.system_identifier || '?'} (not a Govianu / PMB number in the settings) from …${String(phone).slice(-4)}`);
      if (isStaff && !staffChat) return; // staff replying to an alert on the main number
      const text = textOf(p.data);
      // deleted from the sheet list before they ever wrote to us: kept like any other deleted contact
      if (!db.leads[phone] && marks.deleted(phone)) Object.assign(upsertLead(phone, { name: conv.customer_name, source: 'WhatsApp' }, { brand: lineBrand || undefined }).lead, { govRemoved: true, aiPaused: true, aiPausedManual: true });
      if (db.leads[phone]?.spam || db.leads[phone]?.govRemoved || marks.deleted(phone)) { // spam / removed: the message is kept, nothing else happens
        const l = db.leads[phone];
        db.messages.push({ id: uid(), myopId: p.id, phone, brand: l.brand, dir: 'in', by: 'customer', text, at: Date.parse(p.created || ev.timestamp) || now(), status: 'received' });
        console.log(`[whatsapp] …${String(phone).slice(-4)} is marked as spam / removed: no alerts, no reply`);
        resolvePending(phone, null, 'marked as spam');
        return save();
      }
      // someone we approached first answers STOP / not interested: no more messages, no AI reply
      if ((require('./outreach').isOutreach(db.leads[phone]) || reach().isReach(db.leads[phone])) && require('./outreach').OPT_OUT.test(String(text))) {
        const l = db.leads[phone];
        Object.assign(l, { optedOut: true, dnd: true, lastInboundAt: Date.parse(p.created || ev.timestamp) || now(), waWindowUntil: Date.parse(conv.expire_at) || now() + 24 * 60 * MIN });
        if (l.campaign?.state === 'queued' || l.campaign?.state === 'sent') l.campaign.state = 'replied';
        db.messages.push({ id: uid(), myopId: p.id, phone, brand: l.brand, dir: 'in', by: 'customer', text, at: l.lastInboundAt, status: 'received' });
        l.stage = 'lost';
        await hubSend(null, phone, { text: 'Understood, we will not message you again. Thank you for your time.', by: 'system' }).catch(() => {});
        return save();
      }
      const at = Date.parse(p.created || ev.timestamp) || now();
      const { lead } = upsertLead(phone, { name: conv.customer_name, source: db.leads[phone] ? undefined : 'WhatsApp' }, { brand: lineBrand || undefined });
      // someone who writes to the PMB number is a PMB lead (unless the team fixed the site by hand)
      if (lineBrand && lineBrand !== gov.BRAND && lead.brand !== lineBrand && !lead.brandLocked) lead.brand = lineBrand;
      if (lead.brand !== gov.BRAND) gov.setActive(lead, lineBrand === gov.BRAND);
      // WhatsApp's 24-hour window belongs to the number they wrote to, so replies go from that number
      if (myop.extraWaIds()) lead.waVia = myop.viaOfWaId(p.phone_number_id || ev.system_identifier) || 'main';
      if (staffChat) lead.staffChat = true;
      if (!staffChat) autoAssign(lead);
      if (!staffChat && gov.isGov(lead) && !gov.salesOf(lead) && !reach().quiet(lead)) await gov.assign(lead, { why: 'WhatsApp message' });
      lead.lastInboundAt = at;
      const pin = String(text).match(/https?:\/\/(?:maps\.google\.[a-z.]+\/\S*|(?:www\.)?google\.[a-z.]+\/maps\S*|maps\.app\.goo\.gl\/\S+|goo\.gl\/maps\/\S+)/i);
      if (pin) { lead.mapPin = pin[0]; lead.mapPinAt = at; }
      lead.waWindowUntil = Date.parse(conv.expire_at) || at + 24 * 60 * MIN;
      if (lineBrand === gov.BRAND) lead.govWindowUntil = lead.waWindowUntil;
      // a colleague wrote to the Govianu number: lead cards waiting for them now go line by line (for their WhatsApp group)
      const cardsWaiting = Boolean(staffChat && lineBrand === gov.BRAND && (db.settings.groupCards || {})[phone]?.length);
      if (cardsWaiting) require('./crm').flushGroupCards(phone).catch((e) => console.error('[group card]', e.message));
      // a report (leave / late, HR day) waiting for them: now line by line
      if (staffChat && lineBrand === gov.BRAND && (db.settings.staffTexts || {})[phone]?.length) require('./crm').flushStaffTexts(phone).catch((e) => console.error('[staff report]', e.message));
      lead.myopConversationId = conv.id || lead.myopConversationId;
      advance(lead, 'replied');
      if (lead.campaign?.state === 'sent') lead.campaign.state = 'replied';
      db.messages.push({ id: uid(), myopId: p.id, phone, brand: lead.brand, dir: 'in', by: 'customer', text, at, status: 'received' });
      const pend = openPending(lead, 'message', text, at);
      const emp = employee(lead.assignedTo);
      if (pin) await markHot(lead);
      if (staffChat) { /* a colleague: no alerts */ }
      else if (pend.count === 1 && shouldAlert(lead) && gov.isGov(lead)) await gov.alertSales(lead, `💬 ${lead.name || fmtPhone(phone)} messaged the Govianu WhatsApp: "${text.slice(0, 120)}"`);
      else if (pend.count === 1 && shouldAlert(lead)) {
        const who = emp && !isShared(emp) ? [emp] : alertTeam(lead.brand);
        const head = emp && !isShared(emp) ? '💬' : '💬 NEW – first to reply gets this lead:';
        for (const e of who) await alertEmployee(e, `${head} ${lead.name || fmtPhone(phone)} messaged on WhatsApp (${lead.brand}): "${text.slice(0, 120)}"`, phone);
      }
      if (cardsWaiting) { resolvePending(phone, null, 'lead cards sent'); return save(); } // they replied to get the cards: no assistant reply
      scheduleAi(phone);
      return;
    }
    case 'message.sent': {
      const mine = find();
      if (mine) {
        mine.status = 'sent';
        mine.myopId ||= p.id;
        return;
      }
      if (isStaff) return;
      // Sent outside the Hub: MyOperator chat panel ("lc"), MyOperator campaign ("cmp") or another API client.
      const emp = p.source === 'lc' ? byMyopUser(p.message_by) : null;
      if (p.source === 'lc' && !emp) trackUnmapped(p.message_by);
      const by = emp ? emp.id : p.source === 'cmp' ? 'myop-campaign' : p.source === 'lc' ? `myop:${p.message_by || '?'}` : 'api';
      const { lead } = upsertLead(phone, { name: conv.customer_name, source: db.leads[phone] ? undefined : 'WhatsApp' }, { brand: lineBrand || undefined });
      autoAssign(lead);
      const text = textOf(p.data);
      db.messages.push({ id: uid(), myopId: p.id, phone, brand: lead.brand, dir: 'out', by, via: 'myoperator', text, at: Date.parse(p.created || ev.timestamp) || now(), status: 'sent' });
      lead.lastOutboundAt = now();
      advance(lead, 'contacted');
      if (emp) {
        logActivity(emp.id, 'wa_sent', lead, `WhatsApp (MyOperator panel): ${text.slice(0, 80)}`);
        markContact(lead, emp.id, 'WhatsApp');
        humanTookOver(lead, emp.id);
        resolvePending(phone, emp.id, 'WhatsApp');
      } else if (p.source === 'lc') {
        resolvePending(phone, null, 'WhatsApp from MyOperator panel (user not mapped)');
        humanTookOver(lead, null);
        if (db.pending[phone]) db.pending[phone].myopUser = p.message_by;
      }
      return;
    }
    case 'message.delivered':
    case 'message.read':
    case 'message.failed': {
      const m = find();
      if (m) {
        m.status = ev.event_type.split('.')[1];
        if (m.status === 'failed') m.error = JSON.stringify(p.metadata?.errors || {}).slice(0, 300);
        const lead = db.leads[phone];
        if (m.status === 'failed' && lead && m.by === 'campaign') lead.campaign = { ...lead.campaign, state: 'failed', error: m.error };
      }
      return;
    }
    case 'conversation.assign': {
      const emp = byMyopUser(p.activity?.action_to || conv.assigned_to);
      const lead = db.leads[phone];
      if (emp && lead && lead.assignedTo !== emp.id) {
        lead.assignedTo = emp.id;
        logActivity(emp.id, 'assigned', lead, 'Assigned in MyOperator');
      }
      return;
    }
    default:
      return;
  }
}

// Credit everything a MyOperator user did before they were linked to an employee.
function linkMyopUser(emp, userId) {
  if (!emp || !userId) return;
  emp.myopUserId = userId;
  delete db.unmappedAgents[userId];
  for (const m of db.messages) {
    if (m.by !== `myop:${userId}`) continue;
    m.by = emp.id;
    logActivity(emp.id, 'wa_sent', db.leads[m.phone], `WhatsApp (MyOperator panel): ${String(m.text).slice(0, 80)}`);
    db.activity[db.activity.length - 1].at = m.at;
    markContact(db.leads[m.phone], emp.id, 'WhatsApp', m.at);
  }
  for (const p of Object.values(db.pending)) if (p.how === 'WhatsApp from MyOperator panel (user not mapped)' && p.myopUser === userId) p.resolvedBy = emp.id;
  save();
}

// ───────────────────────── call events ─────────────────────────
function agentToEmployee(agent) {
  if (!agent) return null;
  let emp = byMyopUser(agent.uuid);
  if (!emp && agent.email) {
    emp = db.employees.find((e) => e.email.toLowerCase() === String(agent.email).toLowerCase()) || null;
    if (emp && agent.uuid && !emp.myopUserId) linkMyopUser(emp, agent.uuid); // auto-link by email
  }
  if (!emp && agent.contact) {
    const p = normPhone(agent.contact);
    emp = db.employees.find((e) => normPhone(e.phone) === p) || null;
    if (emp && agent.uuid && !emp.myopUserId) linkMyopUser(emp, agent.uuid);
  }
  // Not known yet: add the MyOperator agent as a team member (name, email and phone from MyOperator), so their
  // calls are credited, the lead is assigned to them and alerts reach their phone. Their own sign-in joins this
  // record later (same email, or same first name – see lib/auth.js).
  if (!emp && agent.uuid && agent.name) {
    emp = {
      id: uid(),
      email: String(agent.email || `myop-${agent.uuid}@myoperator.local`).toLowerCase(),
      name: String(agent.name).trim(),
      role: 'employee',
      phone: normPhone(agent.contact) || '',
      myopUserId: agent.uuid,
      brands: ['rentmysite', 'pmb'],
      active: true,
      source: 'myoperator',
      createdAt: now(),
    };
    db.employees.push(emp);
    delete db.unmappedAgents[agent.uuid];
    console.log(`[hub] added MyOperator agent ${emp.name} as a team member`);
  }
  if (emp && !emp.phone && agent.contact) emp.phone = normPhone(agent.contact) || '';
  if (!emp) trackUnmapped(agent.uuid, { name: agent.name, email: agent.email });
  return emp;
}

// Calls that came in before their agent was known: credit them now and assign the lead (first contact)
function backfillAgents() {
  let n = 0;
  for (const c of Object.values(db.calls)) {
    if (c.employeeId || !c.legs) continue;
    const agents = c.legs.filter((l) => l.type === 'agent');
    const answered = agents.find((l) => l.result === 'answered') || (c.direction === 'outgoing' ? agents[0] : null);
    const emp = answered?.agent ? agentToEmployee(answered.agent) : null;
    if (!emp) continue;
    c.employeeId = emp.id;
    for (const a of db.activity) if (a.callId === c.id && !a.employeeId) a.employeeId = emp.id;
    const lead = db.leads[c.phone];
    if (lead && (c.direction === 'outgoing' || c.status === 'bridged')) markContact(lead, emp.id, c.direction === 'outgoing' ? 'call' : 'answered call', c.startedAt || c.createdAt);
    n++;
  }
  for (const c of Object.values(db.calls)) {
    if (!c.legs || c.missedByIds?.length) continue;
    const ids = c.legs.filter((l) => l.type === 'agent' && l.result !== 'answered' && l.agent).map((l) => agentToEmployee(l.agent)?.id).filter((x) => x && x !== c.employeeId);
    if (ids.length) c.missedByIds = [...new Set(ids)];
  }
  if (n) console.log(`[hub] credited ${n} earlier calls to their agents`);
  save();
}

const finalizeTimers = new Map();

async function handleCall(ev) {
  const p = ev.payload || {};
  const sid = ev.session_id || p.id;
  if (!sid) return;
  const phone = normPhone(p.customer_number || ev.customer_identifier);
  if (phone && employeePhones().has(phone)) { if (ev.event_type === 'call.summary') console.log(`[call] from a staff phone …${phone.slice(-4)} – not a customer, ignored`); return; }
  const c = (db.calls[sid] ||= { id: sid, phone, createdAt: now(), events: [] });
  c.phone ||= phone;
  c.events.push(ev.event_type);
  for (const k of ['direction', 'status', 'category', 'duration', 'recording_filename', 'location']) if (p[k] != null && p[k] !== '') c[k] = p[k];
  c.direction ||= ev.direction;
  if (p.started_at) c.startedAt = Date.parse(p.started_at);
  if (p.ended_at) c.endedAt = Date.parse(p.ended_at);
  if (ev.system_identifier) c.did = ev.system_identifier;
  // which MyOperator account / number: decides whose dashboard the call belongs to (MYOP_LINES)
  if (!c.line) { const ln = myop.lineOf(ev); if (ln) { c.line = ln.id; c.lineBrand = ln.brand; } }
  if (Array.isArray(p.legs)) {
    c.legs = p.legs.map((l) => ({ type: l.type, result: l.result, dial: l.dial_status, talk: l.talk_duration, ring: l.ring_duration, agent: l.agent || null, phone: l.phone_number }));
  }
  if (ev.event_type === 'disposition' || ev.event_type === 'call.disposition') {
    c.dispositions = p.dispositions || [];
    c.comments = p.comments || c.comments;
  }
  if (p.comments?.length) c.comments = p.comments;

  if (ev.event_type === 'call.summary' || ev.event_type === 'call.end') console.log(`[call] ${ev.event_type} ${c.direction || '?'} ${c.status || '?'} line=${c.lineBrand || 'unknown'} caller=…${String(c.phone || '').slice(-4)}`);
  if (ev.event_type === 'call.summary') {
    clearTimeout(finalizeTimers.get(sid));
    await finalizeCall(c);
  } else if (ev.event_type === 'call.end') {
    // call.summary normally follows; finalize anyway if it never arrives
    clearTimeout(finalizeTimers.get(sid));
    finalizeTimers.set(sid, setTimeout(() => finalizeCall(c).then(save).catch((e) => console.error('[call]', e.message)), 3 * MIN));
  }
}

async function finalizeCall(c) {
  if (c.finalized || !c.phone) return;
  c.finalized = true;
  const legs = c.legs || [];
  const agents = legs.filter((l) => l.type === 'agent');
  const answered = agents.find((l) => l.result === 'answered') || (c.direction === 'outgoing' ? agents[0] : null);
  const emp = answered ? agentToEmployee(answered.agent) : null;
  for (const l of agents) if (l !== answered && l.agent) agentToEmployee(l.agent); // record tried agents too
  c.employeeId = emp?.id || null;
  c.agentName = answered?.agent?.name || '';
  c.talk = answered?.talk || (c.status === 'bridged' ? c.duration : 0) || 0;
  c.missedBy = agents.filter((l) => l.result !== 'answered').map((l) => l.agent?.name).filter(Boolean);
  c.missedByIds = [...new Set(agents.filter((l) => l.result !== 'answered' && l !== answered).map((l) => agentToEmployee(l.agent)?.id).filter(Boolean))];

  // a new caller on a PMB / RMS / Govianu line becomes a lead of that business
  const { lead } = upsertLead(c.phone, { source: db.leads[c.phone] ? undefined : 'Call' }, { brand: c.lineBrand || undefined });
  // An RMS / PMB contact who calls the Govianu number (8088) stays that business's lead; while they talk to Govianu
  // (until they next call or write to an RMS / PMB number) the Govianu flow handles them, from the Govianu number.
  if (lead.brand !== gov.BRAND && c.lineBrand) gov.setActive(lead, c.lineBrand === gov.BRAND);
  autoAssign(lead);
  c.brand = c.lineBrand || lead.brand;
  const connected = c.status === 'bridged';
  const out = c.direction === 'outgoing';
  logActivity(
    emp?.id,
    out ? 'call_out' : 'call_in',
    lead,
    `${out ? 'Called' : 'Incoming call from'} ${lead.name || fmtPhone(lead.phone)} – ${connected ? `${c.talk || c.duration}s talk` : c.status}`,
    { callId: c.id },
  );
  if (out) {
    lead.lastOutboundAt = now();
    advance(lead, 'contacted');
  }
  if (emp && (out || connected)) markContact(lead, emp.id, out ? (connected ? 'call' : 'call, not answered') : 'answered call', c.startedAt || now());
  if (connected) {
    lead.lastCallAt = now();
    if (emp) humanTookOver(lead, emp.id);
    resolvePending(lead.phone, emp?.id, out ? 'call' : 'answered call');
    // someone picked up a call to 8088: theirs, not on the missed calls; the assigners are emailed who took it
    if (!out && gov.isGov(lead) && emp) await gov.pickedUp(lead, emp, c).catch((e) => console.error('[govianu picked up]', e.message));
  } else if (!out) {
    if (lead.spam || lead.govRemoved || lead.testNumber || marks.deleted(lead.phone)) { resolvePending(lead.phone, null, 'marked as spam'); return; } // marked as spam / removed on the dashboard: kept in the call log, no WhatsApp, no alerts
    openPending(lead, 'missed_call', `Missed call (${c.status})`, c.startedAt || now());
    if (gov.isGov(lead)) {
      lead.govMissedAt = c.startedAt || now(); lead.govMissedCount = (lead.govMissedCount || 0) + 1;
      Object.assign(lead, { govReminders: 0, govRemindAt: now() }); // the assignment alert is the first; reminders follow
      const had = gov.salesOf(lead);
      await gov.assign(lead, { why: 'missed call on 8088 330 330' });
      await gov.missedCallReply(lead).catch((e) => console.error('[govianu missed-call reply]', lead.phone, e.message));
      if (had) await gov.alertSales(lead, `📞 ${lead.name || fmtPhone(lead.phone)} called the Govianu number again and we missed it. Please call back.`);
      return;
    }
    await missedCallReply(lead, c.lineBrand || lead.brand).catch((e) => console.error('[missed-call reply]', lead.phone, e.message));
    const owner = employee(lead.assignedTo);
    if (shouldAlert(lead)) for (const e of owner && !isShared(owner) ? [owner] : alertTeam(lead.brand)) await alertEmployee(e, `📞 Missed call from ${lead.name || fmtPhone(lead.phone)} (${lead.brand}). Please call back${owner && !isShared(owner) ? '' : ' – first to call gets this lead'}.`, lead.phone);
  }
}

// WhatsApp to a caller we missed: what was the call about? – by the number they called (RentMySite / PartnerMyBusiness,
// lib/missedcall.js). Until WhatsApp approves that template: "busy right now, which project did you call about?".
// Free text inside the 24-hour window, otherwise the approved template. At most once per repeatAfterHours.
async function missedCallReply(lead, brand) {
  const m = db.settings.missedCall || {};
  if (!m.enabled || !myop.configured()) return;
  if (lead.missedReplyAt && now() - lead.missedReplyAt < (m.repeatAfterHours || 6) * 60 * MIN) return;
  const first = String(lead.name || '').trim().split(/\s+/)[0];
  const name = first && /^[A-Za-z][A-Za-z.]{1,20}$/.test(first) ? first[0].toUpperCase() + first.slice(1).toLowerCase() : 'there';
  const own = require('./missedcall'), q = own.ASK[brand];
  if (q && (windowOpen(lead) || await own.approved(q.name, waBrandOf(lead)))) {
    const shown = q.text.replace('{{name}}', name);
    await hubSend(null, lead.phone, windowOpen(lead) ? { text: shown, by: 'ai' } : { template: q.name, templateBody: { name }, shownText: shown, by: 'ai' });
    lead.missedReplyAt = now();
    logActivity(null, 'ai_reply', lead, `Missed call on the ${BRANDS[brand]?.name || brand} number – asked on WhatsApp what the call was about`);
    return save();
  }
  const text = String(m.text || '').replace(/^Hi,/, 'Hi {{name}},').replace(/\{\{name\}\}/g, name);
  if (windowOpen(lead) && text) {
    await hubSend(null, lead.phone, { text, by: 'ai' });
  } else if (m.template) {
    const { approvedNames } = require('./followup');
    const ok = await approvedNames().catch(() => new Set());
    const tpl = ok.has(m.template) ? m.template : ok.has('govianu_missed_call') ? 'govianu_missed_call' : '';
    if (!tpl) {
      console.warn(`[missed-call reply] template ${m.template} not approved yet – skipped ${lead.phone}`);
      return;
    }
    await hubSend(null, lead.phone, { template: tpl, templateBody: { name }, shownText: tpl === m.template ? text : `[template] ${tpl}`, by: 'ai' });
  } else return;
  lead.missedReplyAt = now();
  logActivity(null, 'ai_reply', lead, 'Missed call – sent "busy, will call back – which project?" WhatsApp');
  save();
}

// Clients the AI sent the office location to (before that was switched off): a correction asking them to upload
// their plot first. WhatsApp can't delete delivered messages, so this follows up instead. Text only works inside
// the 24-hour window; the others are listed for the team (or reached by the follow-up campaign).
function locationMessage(m) {
  const a = db.settings.ai || {};
  const t = String(m.text || '');
  return m.dir === 'out' && m.by === 'ai' && (/sadashiv/i.test(t) || (a.officeMap && t.includes(a.officeMap)) || /13th Cross|share\.google|office address/i.test(t));
}
async function locationFix(send) {
  const phones = [...new Set(db.messages.filter(locationMessage).map((m) => m.phone))];
  const out = [];
  for (const phone of phones) {
    const lead = db.leads[phone];
    if (!lead) continue;
    const row = { phone, name: lead.name || '', window: Boolean(windowOpen(lead)), done: Boolean(lead.locationFixAt), sent: false, error: '' };
    if (send && !row.done && row.window) {
      const first = String(lead.name || '').trim().split(/\s+/)[0];
      const hi = first && /^[A-Za-z]{2,20}$/.test(first) ? `Hi ${first[0].toUpperCase()}${first.slice(1).toLowerCase()},` : 'Hi,';
      const link = `${(db.settings.ai && db.settings.ai.plotFormUrl) || 'https://rentmysite.ai/list-plot'}?phone=${phone.slice(-10)}&src=wa`;
      const text = `${hi} a small correction to our earlier message: please ignore the office location we shared for now.

As the first step, please upload your plot details, photos and documents here (takes about 5 minutes):
${link}

Our team will review it and take it forward with you once it is approved.`;
      try {
        await hubSend(null, phone, { text, by: 'ai' });
        lead.locationFixAt = now();
        row.sent = true;
        logActivity(null, 'ai_reply', lead, 'Sent correction: ignore office location, upload the plot first');
      } catch (e) { row.error = e.message; }
    }
    out.push(row);
  }
  save();
  return out;
}

// ───────────────────────── sending from the Hub ─────────────────────────
function windowOpen(lead) {
  // an RMS / PMB contact talking to Govianu: WhatsApp's 24 hours count on the Govianu number only
  if (lead?.govActive && lead.brand !== gov.BRAND) return Boolean(lead.govWindowUntil && lead.govWindowUntil > now());
  return lead?.waWindowUntil && lead.waWindowUntil > now();
}

// the number a lead is written to from: the one they last messaged, else their site's (PMB leads -> PMB number)
function waBrandOf(lead) {
  // Govianu callers are written to from the Govianu number (8069156374) only – never from the RMS number
  if (lead.govActive || (lead.brand === gov.BRAND && lead.waVia !== 'main')) {
    // a re-approach number (they were written to / wrote from it): stay on it
    if (String(lead.waVia || '').startsWith(gov.BRAND + '@') && myop.sendKey(lead.waVia)) return lead.waVia;
    const k = myop.sendKey(gov.BRAND);
    if (!k) throw new Error('The Govianu WhatsApp number is not set up yet – add GOVIANU_WA_PHONE_NUMBER_ID to the hub .env');
    return k;
  }
  return lead.waVia ? (lead.waVia === 'main' ? '' : myop.sendKey(lead.waVia)) : myop.sendKey(lead.brand);
}
// an emoji inside a template's own text cannot be taken out here: such a template is not sent
async function noEmojiTemplate(name, via) {
  if (myop.DRY_RUN) return;
  const list = await Promise.resolve().then(() => myop.listTemplates(via)).catch(() => []);
  if (hasEmoji((list || []).find((t) => t.name === name)?.body)) throw new Error(`The template "${name}" has emojis in its text – choose one without emojis`);
}
async function hubSend(user, phone, { text, template, templateBody, headerMediaUrl, by, shownText, buttons }) {
  const lead = db.leads[phone];
  if (!lead) throw new Error('Unknown lead');
  const via = waBrandOf(lead);
  // no emojis in what goes out; the chat shows what was sent
  if (text && !template && !plain(text)) throw new Error('Messages go without emojis – please write a few words');
  text = plain(text); shownText = plain(shownText); buttons = (buttons || []).map((b) => plain(String(b)));
  let r;
  let shown;
  if (template) {
    await noEmojiTemplate(template, via);
    r = await myop.sendTemplate(phone, template, { body: templateBody, headerMediaUrl, brand: via });
    shown = shownText || `[template] ${template}`;
  } else {
    if (!windowOpen(lead)) throw new Error('24-hour WhatsApp window is closed for this contact – send an approved template instead');
    const opts = (buttons || []).map((b) => String(b).trim()).filter(Boolean).slice(0, 3);
    if (opts.length >= 2) {
      // tap-to-reply buttons; if WhatsApp refuses them, send the same words as text with the options written out
      shown = `${text}
[buttons: ${opts.join(' | ')}]`;
      r = await myop.sendButtons(phone, text, opts, via).catch((e) => {
        console.error('[buttons]', e.message);
        shown = `${text}

Reply: ${opts.join(' / ')}`;
        return myop.sendText(phone, shown, via);
      });
    } else {
      r = await myop.sendText(phone, text, via);
      shown = text;
    }
  }
  const sender = by || user?.id || 'system';
  db.messages.push({ id: uid(), myopId: r.messageId, refId: r.refId, phone, brand: lead.brand, dir: 'out', by: sender, via: 'hub', text: shown, at: now(), status: 'queued' });
  lead.lastOutboundAt = now();
  advance(lead, 'contacted');
  if (HUMAN(sender)) {
    logActivity(sender, 'wa_sent', lead, `WhatsApp: ${shown.slice(0, 80)}`);
    markContact(lead, sender, 'WhatsApp');
    humanTookOver(lead, sender);
    resolvePending(phone, sender, 'WhatsApp');
  }
  save();
  return r;
}

// ───────────────────────── AI meanwhile-reply ─────────────────────────
const aiTimers = new Map();
function scheduleAi(phone) {
  if (!db.settings.ai.enabled || !aiConfigured()) { console.log(`[ai] not answering …${String(phone).slice(-4)}: ${!db.settings.ai.enabled ? 'AI replies are switched off in the Hub settings' : 'no ANTHROPIC_API_KEY in the hub .env'}`); return; }
  clearTimeout(aiTimers.get(phone));
  aiTimers.set(phone, setTimeout(() => aiReply(phone).catch((e) => console.error('[ai]', e.message)), db.settings.ai.delaySec * 1000));
}

function humanTookOver(lead, empId) {
  if (!lead || lead.aiPaused) return;
  lead.aiPaused = true;
  lead.aiPausedAt = now();
  lead.aiPausedBy = empId || null;
  clearTimeout(aiTimers.get(lead.phone));
  logActivity(empId, 'ai_paused', lead, `AI stopped – ${employee(empId)?.name || 'a team member'} took over the chat`);
}

// Approved template texts, so the AI sees what our templates actually said (refreshed hourly)
const tplCache = { at: 0, bodies: {} };
async function templateBodies() {
  if (Date.now() - tplCache.at < 3600_000 || !myop.configured()) return tplCache.bodies;
  tplCache.at = Date.now();
  try {
    for (const t of await myop.listTemplates()) tplCache.bodies[t.name] = t.body;
  } catch (e) {
    console.warn('[ai] could not load templates:', e.message);
  }
  return tplCache.bodies;
}

const nameOfSender = (by) => {
  if (by === 'ai') return 'US (assistant)';
  if (by === 'campaign' || by === 'myop-campaign') return 'US (campaign message)';
  const e = employee(by);
  return e ? `US (${e.name})` : 'US';
};

// The feasibility numbers the AI may quote: the space read from the chat (cached until the customer writes again)
async function feasibilityText(lead, timeline) {
  const { spaceFromChat } = require('./ai');
  if (!lead.chatSpace || lead.chatSpace.at !== lead.lastInboundAt) {
    const sp = await spaceFromChat({ timeline, lead });
    if (sp) lead.chatSpace = { ...sp, at: lead.lastInboundAt };
  }
  const sp = lead.chatSpace;
  if (!sp || !sp.sizeSqft) return '';
  // Start small: car parking, one-day events and a hoarding or shoots on this plot (the same as the website and the report)
  const S = require('../../public/js/starters');
  const st = S.startersFor(sp.sizeSqft, sp.road === 'unknown' ? 'main' : sp.road);
  const startLines = st ? [
    'START SMALL – lead with these (far more than rent). Monthly earnings only – NEVER quote a setup cost or investment amount:',
    ...st.items.map((i) => `- ${i.name} (${i.how}): about ${S.money(i.own)} a month to the owner (50%)`),
    `- Together: about ${S.money(st.own)} a month to the owner (50%), against 2–3% a year from plain rent`,
  ] : [];
  if (!sp.type || sp.type === 'Other') return startLines.join('\n');
  const f = require('../../utils/feasibility').feasibilityFor({ space: { type: sp.type, size: sp.sizeSqft, road: sp.road === 'unknown' ? 'main' : sp.road, location: sp.place } });
  const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
  const lines = [...startLines, 'BIGGER BUSINESSES they can add later (only if they ask; name them – NEVER quote their setup cost or investment, it scares owners):', `Space: ${sp.property || sp.type} (${sp.sizeSqft.toLocaleString('en-IN')} sq ft, ${sp.road} road${sp.place ? ', ' + sp.place : ''})`];
  for (const c of f.core.filter((x) => x.monthly)) {
    lines.push(`- ${c.name}: about ${inr(c.monthly)} a month site revenue; feasibility ${c.feasibility}`);
  }
  for (const a of f.addOns.slice(0, 3)) lines.push(`- Add-on ${a.name}: ${inr(a.low)}–${inr(a.high)} a month; the brand or operator pays this setup (${a.funding})`);
  const more = require('../../public/js/streams').forText(`${sp.property || ''} ${sp.type}`, { road: sp.road }).slice(0, 15).map((x) => x.name);
  if (more.length) lines.push(`Other streams from our library of 100+ that fit this kind of space (suggest 2–3 relevant ones, no figures): ${more.join(', ')}`);
  return lines.join('\n');
}

async function timelineFor(phone) {
  const bodies = await templateBodies();
  return [
    ...require('./store').messagesOf(phone).filter((m) => !m.internal).slice(-60).map((m) => {
      let text = m.text || '';
      const tpl = text.match(/^\[template\]\s*(\S+)/);
      if (tpl && bodies[tpl[1]]) text = `(template) ${bodies[tpl[1]]}`;
      if (m.channel === 'email') return { at: m.at, who: 'US (email)', text };
      return { at: m.at, who: m.dir === 'in' ? 'CUSTOMER' : nameOfSender(m.by), text };
    }),
  ].sort((a, b) => a.at - b.at);
}

// One-time: read every existing chat and move people who are ready to invest or looking for a partner to Potential
async function scanPotential({ offset = 0, limit = 15 } = {}) {
  const { readIntent } = require('./ai');
  const withChats = [...new Set(db.messages.filter((m) => m.dir === 'in').map((m) => m.phone))]
    .map((p) => db.leads[p]).filter((l) => l && l.potential !== false).sort((a, b) => String(a.phone).localeCompare(String(b.phone)));
  const batch = withChats.slice(offset, offset + limit);
  const found = [];
  for (const lead of batch) {
    if (isHot(lead)) { found.push({ phone: lead.phone, name: lead.name, brand: lead.brand, funding: lead.funding || 'marked', reason: 'already potential', already: true }); continue; }
    const r = await readIntent({ timeline: await timelineFor(lead.phone), lead });
    if (r && ['self', 'investor'].includes(r.funding)) {
      lead.funding = r.funding;
      lead.notes = [...(lead.notes || []), { at: now(), by: 'ai', text: `Chat scan: ${r.funding === 'self' ? 'ready to invest' : 'looking for a partner / investor'} – "${r.reason}"` }];
      await markHot(lead);
      found.push({ phone: lead.phone, name: lead.name, brand: lead.brand, funding: r.funding, reason: r.reason });
    }
  }
  save();
  return { total: withChats.length, scanned: batch.length, next: offset + limit < withChats.length ? offset + limit : null, found };
}

async function aiTimeline(phone) {
  const bodies = await templateBodies();
  return [
    ...require('./store').messagesOf(phone).filter((m) => !m.internal).slice(-60).map((m) => {
      let text = m.text || '';
      const tpl = text.match(/^\[template\]\s*(\S+)/);
      if (tpl && bodies[tpl[1]]) text = `(template) ${bodies[tpl[1]]}`;
      if (m.channel === 'email') return { at: m.at, who: 'US (email)', text };
      return { at: m.at, who: m.dir === 'in' ? 'CUSTOMER' : nameOfSender(m.by), text };
    }),
    ...Object.values(db.calls).filter((c) => c.phone === phone).map((c) => ({
      at: c.startedAt || c.createdAt,
      who: 'CALL',
      text: `${c.direction === 'outgoing' ? 'We called them' : 'They called us'} – ${c.status === 'bridged' ? `talked ${c.talk || c.duration || 0}s with ${employee(c.employeeId)?.name || c.agentName || 'our team'}` : 'not answered'}`,
    })),
  ].sort((a, b) => a.at - b.at);
}

// The team asks the AI to move one conversation forward now (e.g. "ask about the washroom"). Inside the 24-hour
// window it can send the draft; outside it, WhatsApp needs a template first, so it only shows the draft.
async function aiNudge(phone, { send = false, instruction = '', text = '' } = {}) {
  const lead = db.leads[phone];
  if (!lead) throw new Error('lead not found');
  const timeline = await aiTimeline(phone);
  // The team edited the draft: send exactly this text (as the assistant, so the AI keeps handling the chat)
  if (text.trim()) {
    const open = Boolean(windowOpen(lead));
    const res = { phone, name: lead.name || '', window: open, lastMessages: timeline.slice(-8), draft: text.trim(), sent: false };
    if (send && open) { await hubSend(null, phone, { text: res.draft, by: 'ai' }); logActivity(null, 'ai_reply', lead, 'Edited AI follow-up sent on the team\x27s request'); res.sent = true; save(); }
    return res;
  }
  const notes = [...(lead.notes || []).slice(-10).map((n) => ({ at: n.at, by: employee(n.by)?.name || 'team', text: n.text })),
    { at: now(), by: 'team (instruction for this message)', text: instruction || 'Move this conversation forward now, following the site readiness flow, towards choosing a plan and signing the agreement. Write as a natural follow-up to the last messages.' }];
  const feasibility = ['pmb', 'govianu'].includes(lead.brand) ? '' : await feasibilityText(lead, timeline).catch(() => '');
  const out = await draftReply({ timeline, lead, notes, feasibility });
  if (!out) throw new Error('the AI did not answer – check ANTHROPIC_API_KEY');
  const open = Boolean(windowOpen(lead));
  const res = { phone, name: lead.name || '', window: open, lastMessages: timeline.slice(-8), draft: out.reply.trim(), summary: out.summary, sent: false };
  if (send && open && res.draft) {
    await hubSend(null, phone, { text: res.draft, by: 'ai' });
    logActivity(null, 'ai_reply', lead, 'AI follow-up sent on the team\'s request');
    res.sent = true;
  }
  lead.aiSummary = out.summary || lead.aiSummary;
  save();
  return res;
}

async function aiReply(phone) {
  const pend = db.pending[phone];
  const lead = db.leads[phone];
  if (!pend || pend.status !== 'open' || !lead || !windowOpen(lead) || aiStopped(lead)) {
    const why = !lead ? 'no such contact' : !pend || pend.status !== 'open' ? 'a team member already answered' : !windowOpen(lead) ? 'their 24-hour WhatsApp window is closed' : lead.spam ? 'marked as spam / wrong number' + (lead.spamBy ? ' by ' + lead.spamBy : '') : lead.govRemoved ? 'removed from the Sales list' + (lead.govRemovedBy ? ' by ' + lead.govRemovedBy : '') + ' (turn it back on: Re-approach → Turn the assistant back on)' : lead.aiPausedManual ? 'the assistant was switched off for them by hand' + ' (turn it back on in their chat, or Re-approach → Turn the assistant back on)' : 'a team member took over the chat';
    console.log(`[ai] not answering …${String(phone).slice(-4)}: ${why}`);
    return;
  }
  // remembered, so the sweep below can try again if this attempt is lost (restart) or fails (AI error)
  pend.aiTriedAt = now(); pend.aiTries = (pend.aiTriedFor === lead.lastInboundAt ? pend.aiTries || 0 : 0) + 1; pend.aiTriedFor = lead.lastInboundAt;
  // an RMS / PMB contact talking to Govianu: the Govianu assistant reads only the Govianu part of the chat
  const timeline = gov.isGov(lead) ? gov.govMessages(lead, await aiTimeline(phone)) : await aiTimeline(phone);
  const notes = (lead.notes || []).slice(-10).map((n) => ({ at: n.at, by: employee(n.by)?.name || 'team', text: n.text }));
  const feasibility = lead.brand === 'pmb' || gov.isGov(lead) ? '' : await feasibilityText(lead, timeline).catch((e) => { console.error('[ai] feasibility:', e.message); return ''; });
  const out = await draftReply({ timeline, lead, notes, feasibility });
  const hl = (db.aiHealth ||= { fails: 0 });
  if (!out) { console.log(`[ai] no reply for …${String(phone).slice(-4)}: ${require('./ai').aiLastError() || 'the AI did not answer'}`); hl.fails++; hl.lastFailAt = now(); hl.lastError = require('./ai').aiLastError() || 'the AI did not answer'; pend.aiError = hl.lastError; save(); return; }
  Object.assign(hl, { fails: 0, lastOkAt: now() });
  delete pend.aiError;
  pend.aiRepliedFor = lead.lastInboundAt; // handled (a reply, or the AI decided none is needed)
  if ( db.pending[phone]?.status !== 'open' || aiStopped(lead)) return;
  const isGov = gov.isGov(lead);
  if (!isGov && !['unknown', 'govianu'].includes(out.brand) && !lead.brandLocked && lead.stage === 'replied' && !lead.campaign?.sentAt) lead.brand = out.brand;
  lead.aiSummary = out.summary; lead.aiSummaryAt = now();
  if (lead.segment === 'seeker' && out.seekerBrief) require('./seekers').mergeBrief(lead, out.seekerBrief);
  if (isGov) {
    if (out.rating >= 1 && out.rating <= 5) lead.rating = Math.round(out.rating);
    if (plain(out.reply).trim() && out.stage !== 'no_reply_needed') { await hubSend(null, phone, { text: out.reply.trim(), by: 'ai', buttons: out.buttons }); pend.aiReplied = true; console.log(`[ai] answered …${String(phone).slice(-4)} from ${lead.waVia || 'govianu'}`); }
    else console.log(`[ai] …${String(phone).slice(-4)}: no reply needed (${out.stage})`);
    if (lead.staffChat) return save(); // a colleague testing: never given to Sales
    // a re-approached lead who looks like a buyer: on the potentials list, not assigned – the people who look after them are told
    if (reach().quiet(lead) && (['qualified', 'needs_human'].includes(out.stage) || out.rating >= 4)) {
      await gov.assign(lead, { why: 're-approach – interested' });
      if (out.stage === 'qualified') { advance(lead, 'qualified'); lead.aiQualifiedAlerted = true; }
      return save();
    }
    if (out.stage === 'qualified' && !lead.aiQualifiedAlerted) { advance(lead, 'qualified'); lead.aiQualifiedAlerted = true; await gov.alertSales(lead, `🔥 Govianu caller ready for you: ${lead.name || fmtPhone(phone)}\n${out.summary}\nCall them now.`); }
    if (out.stage === 'needs_human') await gov.alertSales(lead, `🙋 Wants a person: ${lead.name || fmtPhone(phone)} (Govianu)\n${out.summary}\nThe assistant is chatting with them – reply or call to take over.`);
    if (out.stage === 'not_interested') { lead.aiFlag = 'not_interested'; resolvePending(phone, null, 'AI: not interested'); }
    if (out.stage === 'no_reply_needed') resolvePending(phone, null, 'AI: no reply needed');
    return save();
  }
  if (out.customerType && out.customerType !== 'unknown') lead.customerType = out.customerType;
  if (out.rating >= 1 && out.rating <= 5) lead.rating = Math.round(out.rating);
  // Agreed: ask them to sign. The CRM WhatsApp group is created only after the agreement is signed.
  if (out.agreed && !lead.agreedAt) {
    lead.agreedAt = now();
    const what = lead.segment === 'seeker' ? '🙋 Interested in a space – asked to sign up and sign the CTA (then we share pictures)' : '✍️ Agreed to go ahead – asked to sign the agreement (CTA). WhatsApp group only after they sign.';
    lead.notes = [...(lead.notes || []), { at: now(), by: 'ai', text: what }];
    logActivity(null, 'note', lead, what);
    nurture();
  }
  // Site readiness is mandatory: they confirmed the site is ready (washroom, power, clean and level, gate)
  if (out.siteReady && !lead.siteReadyAt) {
    lead.siteReadyAt = now();
    const what = '🏗️ Site ready – confirmed the site readiness basics in the chat';
    lead.notes = [...(lead.notes || []), { at: now(), by: 'ai', text: what }];
    logActivity(null, 'note', lead, what);
  }
  if (lead.ctaSignedAt && !lead.groupStatus && lead.brand !== 'pmb') await requestGroup(lead).catch((e) => console.error('[group]', e.message));
  // They want our investing partner to fund the setup: the team prepares the investment + infrastructure plan
  if (out.funding && out.funding !== 'undecided' && lead.funding !== out.funding && !(lead.brand === 'pmb' && lead.segment)) {
    lead.funding = out.funding;
    const what = out.funding === 'investor' ? 'Cannot invest – plan 2 explained (we do readiness + setup, 25%, 5-year agreement to sign)' : 'Will invest themselves – plan 1 (50%)';
    lead.notes = [...(lead.notes || []), { at: now(), by: 'ai', text: what }];
    logActivity(null, 'note', lead, what);
    nurture();
  }
  await markHot(lead);
  if (plain(out.reply).trim() && out.stage !== 'no_reply_needed') {
    await hubSend(null, phone, { text: out.reply.trim(), by: 'ai', buttons: out.buttons });
    pend.aiReplied = true;
  }
  if (out.stage === 'qualified' && !lead.aiQualifiedAlerted) {
    advance(lead, 'qualified');
    lead.aiQualifiedAlerted = true;
  }
  // the team hears about hot or tricky chats; the AI keeps the conversation going until someone takes over
  if (out.stage === 'needs_human') {
    if (out.stage === 'qualified') lead.aiQualifiedSent = true;
    const owner = employee(lead.assignedTo);
    const msg = `${out.stage === 'qualified' ? '🔥 HOT LEAD' : '🙋 Wants a person'}: ${lead.name || fmtPhone(phone)} (${lead.brand})\n${out.summary}\nThe assistant is chatting with them – reply or call to take over.`;
    for (const e of owner && !isShared(owner) ? [owner] : alertTeam(lead.brand)) await alertEmployee(e, msg, phone, { email: true });
  }
  if (out.stage === 'not_interested') {
    lead.aiFlag = 'not_interested';
    resolvePending(phone, null, 'AI: not interested');
  }
  if (out.stage === 'no_reply_needed') resolvePending(phone, null, 'AI: no reply needed');
  save();
}

// Is the AI answering? Shown as a red banner on WhatsApp & Calls when it is not: switched off, no key, failing, or
// customers waiting more than 10 minutes with no reply while it should be answering
function aiHealth(brand) {
  const problems = [];
  if (!db.settings.ai.enabled) problems.push('The AI replies are switched off in the Hub settings.');
  else if (!aiConfigured()) problems.push('The AI key (ANTHROPIC_API_KEY) is missing in the Hub .env.');
  const hl = db.aiHealth || {};
  if (hl.fails >= 2 && hl.lastFailAt > (hl.lastOkAt || 0)) problems.push(`The AI failed its last ${hl.fails} replies: ${hl.lastError || 'no answer'}.`);
  const t = now(), lastOut = {}, stuck = [];
  for (const m of db.messages) if (m.dir === 'out' && m.phone && !m.internal && m.at > (lastOut[m.phone] || 0)) lastOut[m.phone] = m.at;
  for (const p of Object.values(db.pending)) {
    const lead = db.leads[p.phone];
    if (p.status !== 'open' || !lead || (brand && lead.brand !== brand) || aiStopped(lead) || !windowOpen(lead) || !lead.lastInboundAt) continue;
    if ((lastOut[p.phone] || 0) >= lead.lastInboundAt || p.aiRepliedFor === lead.lastInboundAt || t - lead.lastInboundAt < 10 * MIN) continue;
    stuck.push({ phone: p.phone, name: lead.name || '', waitingMin: Math.round((t - lead.lastInboundAt) / MIN), closesInMin: Math.round((lead.waWindowUntil - t) / MIN), error: p.aiError || '' });
  }
  stuck.sort((a, b) => a.closesInMin - b.closesInMin);
  if (db.settings.ai.enabled && aiConfigured() && stuck.length) problems.push(`${stuck.length} customer${stuck.length === 1 ? ' is' : 's are'} waiting for a reply the AI has not sent.`);
  return { ok: !problems.length, problems, stuck: stuck.slice(0, 20) };
}
// Customer messages the AI never answered – the 20-second timer was lost in a restart, or the AI call failed:
// try again (up to 3 times per customer message, 5 minutes apart) while their WhatsApp window is open
function aiSweep() {
  if (!db.settings.ai.enabled || !aiConfigured()) return;
  const t = now();
  const open = Object.values(db.pending).filter((p) => p.status === 'open');
  if (!open.length) return;
  // the last message we sent each customer: anyone answered after their message = nothing to do
  const lastOut = {};
  for (const m of db.messages) if (m.dir === 'out' && m.phone && !m.internal && m.at > (lastOut[m.phone] || 0)) lastOut[m.phone] = m.at;
  for (const p of open) {
    const lead = db.leads[p.phone];
    if (p.status !== 'open' || !lead || aiStopped(lead) || !windowOpen(lead) || !lead.lastInboundAt) continue;
    if (p.aiRepliedFor === lead.lastInboundAt || (lastOut[p.phone] || 0) >= lead.lastInboundAt) continue;
    if (t - lead.lastInboundAt < 2 * MIN || aiTimers.has(p.phone) && t - lead.lastInboundAt < 5 * MIN) continue;
    const tries = p.aiTriedFor === lead.lastInboundAt ? p.aiTries || 0 : 0;
    if (tries >= 3 || t - (p.aiTriedAt || 0) < 5 * MIN) continue;
    aiReply(p.phone).catch((e) => console.error('[ai sweep]', e.message));
  }
}
// ───────────────────────── reminders & escalation ─────────────────────────
async function reminderTick() {
  const r = db.settings.reminders;
  if (!r.enabled) return;
  for (const p of Object.values(db.pending)) if (p.status === 'open' && ignored(db.leads[p.phone])) resolvePending(p.phone, null, 'marked as spam'); // spam / test numbers: nothing left waiting
  const open = Object.values(db.pending).filter((p) => p.status === 'open' && shouldAlert(db.leads[p.phone]) && !ignored(db.leads[p.phone]) && !gov.needsCallback(db.leads[p.phone]));
  const overdue = open.filter((p) => now() - p.firstAt >= r.firstAfterMin * MIN);
  if (!overdue.length) return;

  // decide once per round which customers are due, so every recipient gets this round's reminder
  const dueNow = new Set(overdue.filter((p) => now() - (p.lastReminderAt || 0) >= r.repeatEveryMin * MIN));
  const byEmp = new Map();
  for (const p of overdue) {
    const lead = db.leads[p.phone];
    p.assignedTo = lead?.assignedTo || p.assignedTo;
    const owner = employee(p.assignedTo);
    const targets = gov.isGov(lead) ? gov.alertees(lead).map((a) => a.id) : owner && !isShared(owner) ? [owner.id] : alertTeam(p.brand).map((a) => a.id);
    for (const t of targets) {
      if (!byEmp.has(t)) byEmp.set(t, []);
      byEmp.get(t).push(p);
    }
  }
  for (const [empId, items] of byEmp) {
    if (!items.some((p) => dueNow.has(p))) continue;
    const lines = items
      .sort((a, b) => a.firstAt - b.firstAt)
      .slice(0, 15)
      .map((p, i) => {
        const l = db.leads[p.phone] || {};
        return `${i + 1}. ${l.name || fmtPhone(p.phone)} – ${p.kind === 'missed_call' ? 'missed call' : `"${(p.lastText || '').slice(0, 50)}"`} – ${minText((now() - p.firstAt) / MIN)}`;
      });
    await alertEmployee(employee(empId) || (String(empId).startsWith('crm:') && gov.salesById(String(empId).slice(4)) ? gov.asEmp(gov.salesById(String(empId).slice(4))) : null), `⏰ ${items.length} customer(s) waiting for you:\n${lines.join('\n')}\nReply/call from the Hub or MyOperator.`, items.length === 1 ? items[0].phone : null);
  }
  for (const p of dueNow) {
    p.lastReminderAt = now();
    p.remindersSent++;
  }
  for (const p of overdue.filter((x) => !x.escalated && now() - x.firstAt >= r.escalateAfterMin * MIN)) {
    p.escalated = true;
    const l = db.leads[p.phone] || {};
    const who = employee(p.assignedTo)?.name || 'nobody';
    for (const a of gov.isGov(l) ? (gov.alertList().length ? [] : gov.desk().length ? gov.desk() : gov.salesTeam()).map(gov.asEmp).filter((x) => x.id !== 'crm:' + l.salesId) : alertTeam(p.brand)) if (a.id !== p.assignedTo) await alertEmployee(a, `🚨 Not attended for ${r.escalateAfterMin}+ min: ${l.name || fmtPhone(p.phone)} (${p.brand}) – assigned to ${who}. Anyone can reply.`, p.phone);
  }
  save();
}

// ───────────────────────── campaign ─────────────────────────
// two streams, each with its own timer: the main campaign must never use up PMB outreach's turns (or the other way)
const nextAt = { main: 0, pmb: 0 };
async function campaignTick() {
  const c = db.settings.campaign;
  const out = require('./outreach'), o = out.settings();
  if (!db.campaignRunning && !db.outreachRunning) return;
  if (now() < nextAt.main && now() < nextAt.pmb) return;
  // sending hours and the daily count are India time, whatever the server's clock is set to
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false })) % 24;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (db.sentToday.date !== today) db.sentToday = { date: today, count: 0, pmb: 0 };
  // PMB outreach (schools …) runs on its own switch, hours and daily limit; everything else is the main campaign
  const sentPmb = db.sentToday.pmb || 0;
  const can = (l) => (out.isOutreach(l)
    ? db.outreachRunning && h >= o.startHour && h < o.endHour && sentPmb < o.dailyCap && out.approvedNow(l)
    : db.campaignRunning && h >= c.startHour && h < c.endHour && db.sentToday.count - sentPmb < c.dailyCap);
  const queued = Object.values(db.leads).filter((l) => l.campaign?.state === 'queued');
  if (db.campaignRunning && !queued.some((l) => !out.isOutreach(l))) { db.campaignRunning = false; save(); }
  if (db.outreachRunning && !queued.some(out.isOutreach)) { db.outreachRunning = false; save(); }
  const due = (l) => now() >= nextAt[out.isOutreach(l) ? 'pmb' : 'main'] && can(l);
  // PMB first when both are due, so neither waits on the other
  // space seekers and space providers take turns on the PMB number, so neither list waits for the other to finish
  const pmb = queued.filter((l) => out.isOutreach(l) && due(l));
  const lead = pmb.find((l) => l.segment !== (db.outreachLast || 'institution')) || pmb[0] || queued.find(due);
  if (!lead) return;
  const isOut = out.isOutreach(lead), stream = isOut ? 'pmb' : 'main';
  nextAt[stream] = now() + (isOut ? o.gapSec : c.gapSec) * 1000;
  const why = skipReason(lead);
  if (why) {
    lead.campaign = { state: 'skipped', note: why };
    nextAt[stream] = now();
    return save();
  }
  try {
    let used = c.templateName;
    if (isOut) {
      const f = out.firstMessage(lead);
      await hubSend(null, lead.phone, { template: f.template, templateBody: f.body, shownText: f.text, by: 'campaign' });
      used = f.template;
      db.sentToday.pmb = sentPmb + 1;
      db.outreachLast = lead.segment;
    } else if (c.mode === 'personal') {
      const f = await require('./followup').build(lead);
      await hubSend(null, lead.phone, { template: f.template, templateBody: f.body, shownText: f.text, by: 'campaign' });
      used = `${f.template} (${f.kind})`;
    } else {
      await hubSend(null, lead.phone, { template: c.templateName, headerMediaUrl: c.headerMediaUrl || undefined, by: 'campaign' });
    }
    lead.campaign = { state: 'sent', sentAt: now(), template: used };
    db.sentToday.count++;
    failStreak = 0;
    if (!isOut && lead.email && mailConfigured(lead.brand)) {
      const subject = fill(c.emailSubject, lead);
      await sendMail(lead.email, subject, fill(c.emailBody, lead), lead.brand)
        .then(() => {
          lead.campaign.emailedAt = now();
          db.messages.push({ id: uid(), phone: lead.phone, brand: lead.brand, channel: 'email', dir: 'out', by: 'campaign', text: `Email to ${lead.email}: ${subject}`, at: now(), status: 'sent' });
          logActivity(null, 'email_sent', lead, `Campaign email to ${lead.email}`);
        })
        .catch((e) => (lead.campaign.emailError = e.message));
    }
  } catch (e) {
    if (isOut) db.outreachLast = lead.segment; // a list that cannot be sent does not hold up the other one
    const emoji = /has emojis in its text/.test(e.message); // the template, not this person: they stay in the queue
    lead.campaign = emoji ? { state: 'queued' } : { state: 'failed', error: e.message };
    failStreak++;
    // Something is wrong for everyone (number id, template, account): stop instead of failing the whole list.
    if (emoji || /phone_number_id/.test(e.message) || failStreak >= 3) {
      if (isOut) {
        db.outreachRunning = false;
        db.outreachPausedReason = `Paused after ${failStreak} failed sends: ${e.message}`;
        for (const a of admins()) notify(a.id, `⚠️ PMB outreach paused – ${e.message}`);
        return save();
      }
      db.campaignRunning = false;
      db.campaignPausedReason = `Paused after ${failStreak} failed sends: ${e.message}`;
      for (const a of admins()) notify(a.id, `⚠️ Campaign paused – ${e.message}`);
    }
  }
  save();
}
let failStreak = 0;

// Leads contacted before "contacted by" existed: fill it in from the activity log.
function backfillContacts() {
  const kinds = { call_out: 'call', call_in: 'answered call', wa_sent: 'WhatsApp' };
  const acts = db.activity.filter((a) => a.employeeId && a.phone && kinds[a.type]).sort((a, b) => a.at - b.at);
  let n = 0;
  for (const a of acts) {
    const lead = db.leads[a.phone];
    if (!lead || (lead.contactedBy && lead.lastContactAt >= a.at)) continue;
    if (!lead.contactedBy) {
      Object.assign(lead, { contactedBy: a.employeeId, contactedAt: a.at, contactedHow: kinds[a.type] });
      n++;
    }
    Object.assign(lead, { lastContactBy: a.employeeId, lastContactAt: a.at, lastContactHow: kinds[a.type] });
  }
  if (n) {
    console.log(`[hub] filled in "contacted by" for ${n} earlier leads`);
    save();
  }
}

function syncSites() {
  const { syncFromSite } = require('./leads');
  for (const brand of ['rentmysite', 'pmb']) {
    try {
      const r = syncFromSite(brand);
      if (r.added) console.log(`[hub] ${r.added} new website leads from ${brand}`);
    } catch (e) {
      // data file not configured or not readable: skip quietly, it is logged once at start
      if (!syncSites.warned?.[brand]) {
        syncSites.warned = { ...(syncSites.warned || {}), [brand]: true };
        console.warn(`[hub] website sync ${brand}: ${e.message}`);
      }
    }
  }
}

function unassignAutoAssigned() {
  if (db.migratedFirstContact) return;
  let n = 0;
  for (const l of Object.values(db.leads)) {
    if (l.contactedBy || l.assignedBy || !l.assignedTo) continue;
    const src = String(l.source || '').toLowerCase();
    const fromSheet = src && !src.startsWith('site') && src !== 'whatsapp' && src !== 'call';
    if (!fromSheet || isShared(employee(l.assignedTo))) {
      l.assignedTo = null;
      n++;
    }
  }
  for (const l of Object.values(db.leads)) if (l.contactedBy && !l.assignedBy && !isShared(employee(l.contactedBy))) {
    l.assignedTo = l.contactedBy;
    l.assignedBy = 'first-contact';
  }
  db.migratedFirstContact = true;
  console.log(`[hub] first-reply assignment on: ${n} untouched leads unassigned`);
  save();
}

function backfillPins() {
  const re = /https?:\/\/(?:maps\.google\.[a-z.]+\/\S*|(?:www\.)?google\.[a-z.]+\/maps\S*|maps\.app\.goo\.gl\/\S+|goo\.gl\/maps\/\S+)/i;
  let n = 0;
  for (const m of db.messages) {
    if (m.dir !== 'in') continue;
    const lead = db.leads[m.phone];
    const pin = lead && !lead.mapPin && String(m.text || '').match(re);
    if (pin) { lead.mapPin = pin[0]; lead.mapPinAt = m.at; n++; }
  }
  if (n) { console.log(`[hub] picked up ${n} Google pins from earlier messages`); save(); }
}

// leads who signed the CTA but were left on "cta sent" (the old code set that stage on signing)
function fixSignedStages() {
  let n = 0;
  for (const l of Object.values(db.leads)) if (l.ctaSignedAt && !['signed', 'lost'].includes(l.stage)) { l.stage = 'signed'; n++; }
  if (n) { console.log(`[engine] ${n} CTA-signed leads moved to stage "signed"`); save(); }
}
function startEngine() {
  fixSignedStages();
  backfillPins();
  backfillAgents();
  backfillContacts();
  unassignAutoAssigned();
  syncSites();
  setInterval(syncSites, 5 * 60_000);
  setInterval(() => campaignTick().catch((e) => console.error('[campaign]', e.message)), 1000);
  setInterval(aiSweep, 60_000);
  setInterval(() => reminderTick().catch((e) => console.error('[reminders]', e.message)), 60_000);
  setInterval(() => retryAlerts().catch((e) => console.error('[alert retry]', e.message)), 10 * 60_000);
  setInterval(() => gov.callbackTick().then(() => gov.givenTick()).catch((e) => console.error('[govianu call-backs]', e.message)), 60_000);
  reach().start();
  require('./labour').start();
  setInterval(() => autopilotTick().catch((e) => console.error('[autopilot]', e.message)), 5 * 60_000);
  setInterval(() => require('./outreach').autopilotTick(require('./leads').skipReason).catch((e) => console.error('[outreach]', e.message)), 5 * 60_000);
  setInterval(() => require('./site').retryPendingWelcomes().catch((e) => console.error('[site]', e.message)), 10 * 60_000);
  setInterval(() => require('./site').askReadiness({ send: true }).catch((e) => console.error('[readiness]', e.message)), 15 * 60_000);
  setInterval(() => require('./site').opportunityTick({ send: true }).catch((e) => console.error('[opportunity]', e.message)), 30 * 60_000);
  setInterval(() => require('./listingask').remindTick().catch((e) => console.error('[photo reminders]', e.message)), 30 * 60_000);
  setTimeout(() => autopilotTick().catch(() => {}), 15_000);
}

// Autopilot: once switched on, it waits for Meta to approve the follow-up templates, then queues every eligible
// lead of the business (including leads uploaded later) and keeps the campaign running within the daily limit.
async function autopilotTick() {
  const c = db.settings.campaign;
  if (!c.autopilot) return;
  if (db.campaignPausedReason) {
    db.autopilotStatus = `paused: ${db.campaignPausedReason}`;
    return save();
  }
  if (c.mode === 'personal') {
    const ok = await require('./followup').approvedNames().catch(() => new Set());
    const missing = [c.planTemplate, c.helloTemplate].filter((t) => !ok.has(t));
    if (missing.length) {
      db.autopilotStatus = `waiting for Meta to approve: ${missing.join(', ')}`;
      return save();
    }
  }
  let n = 0;
  for (const l of Object.values(db.leads)) {
    if (l.brand !== (c.autopilotBrand || 'rentmysite') || (l.campaign?.state || 'none') !== 'none' || skipReason(l)) continue;
    l.campaign = { state: 'queued' };
    n++;
  }
  const queued = Object.values(db.leads).filter((l) => l.campaign?.state === 'queued').length;
  if (queued && !db.campaignRunning) db.campaignRunning = true;
  db.autopilotStatus = queued ? `sending – ${queued} in the queue, up to ${c.dailyCap} a day (${c.startHour}:00–${c.endHour}:00)` : 'everyone has been messaged – new uploads are picked up automatically';
  if (n) console.log(`[autopilot] queued ${n} leads`);
  save();
}

function setCampaignRunning(on) {
  db.campaignRunning = Boolean(on);
  if (on) {
    failStreak = 0;
    db.campaignPausedReason = '';
  }
  save();
}

module.exports = { retryAlerts, sendCard, finalizeCall, rmsSteps, ignored, isStaffPhone, employeePhones, alertEmployee, aiHealth, campaignTick, aiNudge, requestGroup, isInterested, TYPE_NAMES, alertLeadTeam, scanPotential, isHot, markHot, feasibilityText, locationFix, autopilotTick, scheduleAi, setCampaignRunning, handleWebhook, hubSend, resolvePending, startEngine, windowOpen, reminderTick, linkMyopUser, HUMAN };
