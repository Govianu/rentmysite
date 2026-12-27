// Events from the websites (server to server, X-Hub-Key):
//   enquiry – someone filled the website enquiry form: add them to Leads straight away and send the first WhatsApp
//             (owners: upload your plot; space seekers: see the plots), then the AI carries the conversation.
//   plot    – an owner uploaded a plot on /list-plot (or the team approved / rejected it): noted on the lead, so the
//             team and the AI know.
const { db, save, normPhone, now, logActivity } = require('./store');
const myop = require('./myop');
const { upsertLead, autoAssign } = require('./leads');

const FORM = () => (db.settings.ai && db.settings.ai.plotFormUrl) || 'https://rentmysite.ai/list-plot';
const FIND = () => FORM().replace(/\/list-plot.*$/, '/find#plots');

function firstName(name) {
  const f = String(name || '').trim().split(/\s+/)[0];
  return f && /^[A-Za-z]{2,20}$/.test(f) ? f[0].toUpperCase() + f.slice(1).toLowerCase() : 'there';
}

function welcome(lead, role) {
  const name0 = firstName(lead.name);
  if (lead.brand === 'pmb') {
    return { template: 'pmb_enquiry_intro', body: { name: name0 }, text: `Hi ${name0}, thank you for your enquiry on PartnerMyBusiness.ai. We help businesses and professionals add new income with the right partners, usually with no upfront cost.\n\nCould you tell me a little about your business or profession, where you are, and which space or hours are free?` };
  }
  if (role !== 'brand') {
    // Owners: start a conversation; the AI sends the upload link only once they are clearly interested
    return { template: 'rms_enquiry_intro', body: { name: name0 }, text: `Hi ${name0}, thank you for your enquiry on RentMySite.ai. We help owners earn every month from dormant space – you keep the title.\n\nCould you tell me a little about your space: what it is, where it is and roughly how big?` };
  }
  const seeker = true;
  const name = firstName(lead.name);
  const link = seeker ? FIND() : `${FORM()}?phone=${lead.phone.slice(-10)}&src=web`;
  const template = seeker ? 'rms_enquiry_seeker' : 'rms_enquiry_owner';
  const text = seeker
    ? `Hi ${name}, thank you for your enquiry on RentMySite.ai.\n\nYou can see the plots and spaces available right now here: ${link}\n\nTell us what you need – the use, the area and the size – and we will shortlist the right sites for you.`
    : `Hi ${name}, thank you for your enquiry on RentMySite.ai.\n\nTo prepare your free earning plan, please upload your plot or space details, photos and documents here (takes about 5 minutes): ${link}\n\nOur team will review it and take it forward with you. You can also reply here with any questions.`;
  return { template, body: { name, link }, text };
}

async function sendWelcome(lead, role) {
  const engine = require('./engine');
  if (lead.welcomeSentAt || !myop.configured()) return 'skipped';
  // Already talking with us (a WhatsApp either way, or a call)? No "thank you for your enquiry" on top of that chat –
  // e.g. when someone the team asked to sign up on the website does so: the conversation simply carries on.
  if (lead.lastInboundAt || lead.lastOutboundAt || lead.lastCallAt || (db.messages || []).some((m) => m.phone === lead.phone && !m.internal)) {
    lead.welcomeSentAt = now(); lead.welcomeSkipped = 'already in a conversation';
    delete lead.welcomePending;
    return 'skipped – already in a conversation';
  }
  const w = welcome(lead, role);
  if (engine.windowOpen(lead)) {
    await engine.hubSend(null, lead.phone, { text: w.text, by: 'ai' });
  } else {
    const ok = await require('./followup').approvedNames().catch(() => new Set());
    if (!ok.has(w.template)) {
      console.warn(`[site] template ${w.template} not approved yet – no welcome WhatsApp for ${lead.phone}`);
      lead.welcomePending = w.template;
      lead.welcomeRole = role || '';
      return 'template not approved yet';
    }
    await engine.hubSend(null, lead.phone, { template: w.template, templateBody: w.body, shownText: w.text, by: 'ai' });
  }
  lead.welcomeSentAt = now();
  delete lead.welcomePending;
  logActivity(null, 'ai_reply', lead, 'Website enquiry – sent the welcome WhatsApp');
  return 'sent';
}

async function handleSiteEvent(ev) {
  const phone = normPhone(ev.phone);
  if (!phone) throw new Error('phone missing or not valid');
  const brand = ev.brand === 'pmb' ? 'pmb' : 'rentmysite';
  if (ev.type === 'enquiry') {
    const { lead, isNew } = upsertLead(phone, { name: ev.name, email: ev.email, area: ev.area, source: 'Website enquiry', siteLeadId: ev.leadId }, { brand });
    if (isNew) lead.brand = brand;
    autoAssign(lead);
    lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: `Website enquiry (${ev.roleName || ev.role || 'enquiry'})${ev.details ? ': ' + String(ev.details).slice(0, 400) : ''}` }];
    logActivity(null, 'imported', lead, `New website enquiry${ev.roleName ? ` – ${ev.roleName}` : ''}`);
    // Never also put them in the 100-a-day follow-up: they get the website welcome instead
    if (['none', 'queued', undefined].includes(lead.campaign?.state)) lead.campaign = { state: 'skipped', reason: 'website enquiry – welcomed directly' };
    // PartnerMyBusiness "Need a space" form: a space seeker – potential, and a thank-you (unless we are already talking)
    if (brand === 'pmb' && ev.role === 'seeker') {
      const sk = require('./seekers');
      await sk.formFilled(lead, ev);
      const thanks = await sk.sendThanks(lead).catch((e) => `error: ${e.message}`);
      save();
      return { ok: true, phone, isNew, welcome: thanks };
    }
    save();
    const welcomeResult = ev.welcome === false ? 'not needed' : await sendWelcome(lead, ev.role).catch((e) => `error: ${e.message}`);
    save();
    return { ok: true, phone, isNew, welcome: welcomeResult };
  }
  if (ev.type === 'plot') {
    const { lead, isNew } = upsertLead(phone, { name: ev.name, email: ev.email, area: ev.area, source: 'Plot upload' }, { brand });
    if (isNew) lead.brand = brand;
    autoAssign(lead);
    const what = {
      submitted: `Uploaded plot ${ev.plotId}: ${ev.title} (${ev.photos || 0} photos, ${ev.documents || 0} documents) – waiting for team approval`,
      approved: `Plot ${ev.plotId} approved and published for space seekers – the team takes it forward now`,
      rejected: `Plot ${ev.plotId} not approved yet${ev.note ? ': ' + ev.note : ''} – ask the owner for what is missing`,
    }[ev.status] || `Plot ${ev.plotId}: ${ev.status}`;
    lead.plots = [...(lead.plots || []).filter((p) => p.plotId !== ev.plotId), { plotId: ev.plotId, title: ev.title, status: ev.status, at: now() }];
    lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
    logActivity(null, 'note', lead, what);
    save();
    return { ok: true, phone, isNew };
  }
  // The owner answered "Is your site ready, and can you invest?" in their feasibility report
  if (ev.type === 'plan') {
    const lead = db.leads[phone] || upsertLead(phone, { name: ev.name, email: ev.email, source: 'Website' }, { brand }).lead;
    if (!lead.brand) lead.brand = brand;
    const funding = ev.choice === 'investor' ? 'investor' : 'self';
    if (lead.funding !== funding || (lead.planChoice || '') !== ev.choice) {
      lead.funding = funding; lead.planChoice = ev.choice;
      const what = ev.choice === 'payus' ? 'Report: will pay RentMySite to get the setup done – option 2 (50%)' : funding === 'self' ? 'Report: will do the setup themselves – option 1 (50%)' : 'Report: our investing partner – option 3 (we do readiness + setup with our investing partner, 25%, 5-year agreement)';
      lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
      logActivity(null, 'note', lead, what);
      await require('./engine').markHot(lead, { quiet: true }).catch(() => {});
    }
    save();
    return { ok: true, phone };
  }
  if (ev.type === 'cta') {
    const lead = db.leads[phone] || upsertLead(phone, { name: ev.name, email: ev.email, source: 'Website' }, { brand }).lead;
    if (!lead.brand) lead.brand = brand;
    lead.ctaSignedAt = now();
    // PartnerMyBusiness: signing makes them potential. RentMySite: only once the site is ready AND the KYC is sent too
    if (lead.brand === 'pmb') lead.potential = true;
    if (lead.stage !== 'lost') lead.stage = 'signed';
    const what = `✅ Signed the CTA on the website${ev.signedAs ? ` (as ${ev.signedAs})` : ''} – take it forward`;
    lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
    logActivity(null, 'note', lead, what);
    const engine = require('./engine');
    // PMB space seeker: potential now – the team shares pictures of spaces that fit
    if (lead.brand === 'pmb' && (ev.role === 'seeker' || lead.segment === 'seeker')) {
      if (!lead.segment) lead.segment = 'seeker';
      if (ev.need && !lead.seekerNeed) lead.seekerNeed = String(ev.need).slice(0, 600);
      await engine.markHot(lead);
      // signed without telling us enough: ask for the space details so the shortlist fits (WhatsApp, once)
      require('./seekers').askDetails(lead).catch((e) => console.error('[seeker details]', e.message));
      save();
      return { ok: true, phone };
    }
    // RentMySite: signing starts the CRM WhatsApp group; potential once the site is ready and the KYC is sent as well
    if (lead.brand !== 'pmb') { await engine.requestGroup(lead, 'website'); await engine.markHot(lead); save(); return { ok: true, phone }; }
    await engine.markHot(lead, { quiet: true });
    // next for a PMB space provider: photos, price, hours and amenities for their listing (WhatsApp, once)
    require('./listingask').ask(lead).catch((e) => console.error('[listing ask]', e.message));
    await engine.alertLeadTeam(lead, `✅ CTA SIGNED: ${lead.name || '+' + phone} (${lead.brand}) signed the CTA. Site readiness: ${lead.aiSummary || 'see the chat'}\nTake it forward now.`);
    save();
    return { ok: true, phone };
  }
  // The owner sent their KYC (Aadhaar + PAN) from the Profile of their dashboard
  if (ev.type === 'kyc') {
    const lead = db.leads[phone] || upsertLead(phone, { name: ev.name, email: ev.email, source: 'Website' }, { brand }).lead;
    if (!lead.brand) lead.brand = brand;
    if (!lead.kycAt) lead.kycAt = now();
    // the website sends the KYC only when Aadhaar, PAN, their cards and, for space owners, the legal opinion are in: only then is the site off hold and the team takes it forward
    if (ev.complete && !lead.kycFullAt) {
      lead.kycFullAt = now();
      const what = `🪪 Sent the complete KYC${ev.legal ? ' and the legal opinion' : ''} from the dashboard – off hold`;
      lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
      logActivity(null, 'note', lead, what);
    } else if (!ev.complete && !(lead.notes || []).some((n) => /Sent the KYC/.test(n.text))) {
      const what = '🪪 Sent the KYC (Aadhaar + PAN) from the dashboard – still on hold until the complete KYC and the legal opinion are in';
      lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
      logActivity(null, 'note', lead, what);
    }
    await require('./engine').markHot(lead);
    save();
    return { ok: true, phone };
  }
  // PMB space provider published or updated a space (photos, price, hours, amenities) on the website
  if (ev.type === 'listing') {
    const lead = db.leads[phone] || upsertLead(phone, { name: ev.name, email: ev.email, source: 'Website' }, { brand }).lead;
    if (!lead.brand) lead.brand = brand;
    require('./listingask').listed(lead, ev);
    return { ok: true, phone };
  }
  // PMB space seeker pressed "Book this" on a space our team shared in their dashboard
  if (ev.type === 'booking') {
    const lead = db.leads[phone] || upsertLead(phone, { name: ev.name, email: ev.email, source: 'Website' }, { brand }).lead;
    if (!lead.brand) lead.brand = brand;
    const what = `🗓️ Wants to book "${String(ev.title || 'a space').slice(0, 120)}"${ev.when ? ` (${String(ev.when).slice(0, 120)})` : ''} from their dashboard – confirm with the owner`;
    lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
    logActivity(null, 'note', lead, what);
    await require('./engine').alertLeadTeam(lead, `🗓️ BOOKING REQUEST: ${lead.name || '+' + phone} (${lead.brand}) wants to book "${ev.title || 'a space'}"${ev.when ? ` – ${ev.when}` : ''}. Confirm with the owner, then mark it Booked on the website team dashboard.`).catch(() => {});
    save();
    return { ok: true, phone };
  }
  throw new Error('unknown event type');
}

// Welcome WhatsApps that were waiting for Meta to approve the template: send them once it is approved
async function retryPendingWelcomes() {
  const waiting = Object.values(db.leads).filter((l) => l.welcomePending && !l.welcomeSentAt && now() - (l.createdAt || 0) < 7 * 24 * 3600_000);
  for (const l of waiting) {
    const r = await sendWelcome(l, l.welcomeRole || (l.welcomePending === 'rms_enquiry_seeker' ? 'brand' : 'owner')).catch(() => 'error');
    if (r === 'template not approved yet') continue;
  }
  if (waiting.length) save();
}

// Potential leads: ask about basic site readiness and to sign the CTA (once per lead). Inside WhatsApp's 24-hour
// window as normal text, otherwise the approved template; leads still waiting for the template are retried.
function readinessMessage(lead) {
  const name = firstName(lead.name);
  if (lead.brand === 'pmb') return { template: 'pmb_site_readiness', body: { name }, text: `Hi ${name}, thank you for your interest in adding new income with PartnerMyBusiness.ai.\n\nBefore our team plans it, please tell us about the basic readiness of your place:\n1. Is the space or counter free and presentable for a partner?\n2. Power and water available?\n3. A washroom customers can use?\n4. Licences in place (trade licence, FSSAI if food)?\n\nPlease also sign in to your free dashboard at partnermybusiness.ai/login and sign your CTA – it is the first tab. Once it is signed, our team takes it forward with you.` };
  return { template: 'rms_readiness_invest_v2', key: 'investAskedAt', body: { name }, text: `Hi ${name}, thank you for your interest in RentMySite.ai. To start earning from your site, two things come first.\n\n1. Site readiness (your part, done your way): a washroom, a power connection, a clean site, basic concreting and a gate. Please tell us what is already there.\n\n2. The investment is small to start: car parking and one-day events need little setup, and you get 50% of the site profit every month, far more than rent. Your free feasibility report shows the figures for your plot. How it works: rentmysite.ai/investment.html\n\nReply YES to go ahead. You then sign the agreement in your free dashboard (first tab), and once it is signed we create a WhatsApp group with your relationship manager to share your investment plan.` };
}
// (the earlier RentMySite readiness-only message, kept for reference)
function readinessOnly(lead) {
  const name = firstName(lead.name);
  return { template: 'rms_site_readiness', body: { name }, text: `Hi ${name}, thank you for your interest in earning from your space with RentMySite.ai.\n\nBefore our team plans the setup, please tell us about the basic readiness of the site:\n1. Is there a power connection?\n2. Water connection or borewell?\n3. A washroom on or near the site?\n4. Road access for vehicles, and is the site clean and presentable?\n\nPlease also sign in to your free dashboard at rentmysite.ai/login and sign the mandate (CTA) – it is the first tab. Once it is signed, our team takes it forward with you.` };
}
async function askReadiness({ send = false } = {}) {
  const engine = require('./engine');
  const approved = await require('./followup').approvedNames().catch(() => new Set());
  const rows = [];
  // space seekers are not asked about site readiness (that is for people with a space)
  for (const lead of Object.values(db.leads).filter((l) => engine.isInterested(l) && !l.ctaSignedAt && l.segment !== 'seeker')) {
    const m = readinessMessage(lead);
    const key = m.key || 'readinessAskedAt';
    const row = { phone: lead.phone, name: lead.name || '', brand: lead.brand, done: Boolean(lead[key]), how: '', sent: false, error: '' };
    if (!row.done) {
      row.how = engine.windowOpen(lead) ? 'text' : approved.has(m.template) ? 'template' : 'waiting for Meta to approve ' + m.template;
      if (send && row.how !== '' && !row.how.startsWith('waiting')) {
        try {
          if (row.how === 'text') await engine.hubSend(null, lead.phone, { text: m.text, by: 'ai' });
          else await engine.hubSend(null, lead.phone, { template: m.template, templateBody: m.body, shownText: m.text, by: 'ai' });
          lead[key] = now();
          if (key !== 'readinessAskedAt') lead.readinessAskedAt = lead.readinessAskedAt || now();
          logActivity(null, 'ai_reply', lead, key === 'investAskedAt' ? 'Sent site readiness + how the investment works (reply YES for a WhatsApp group)' : 'Asked about site readiness and to sign the CTA');
          row.sent = true;
        } catch (e) { row.error = e.message; }
      }
    }
    rows.push(row);
  }
  save();
  return rows;
}

// "You snooze, you lose": four opportunity messages, one every 3 days, to RentMySite potential leads who went
// quiet (no reply for 2 days) after the readiness + investment message, until they sign the CTA or agree.
// only the messages without big investment figures (courts ₹20 lakh and a ₹2 lakh hoarding scared owners off)
const OPPORTUNITIES = ['rms_opportunity_parking', 'rms_opportunity_ev'];
async function opportunityTick({ send = false } = {}) {
  const engine = require('./engine');
  const { TEMPLATES, approvedNames } = require('./followup');
  const approved = await approvedNames().catch(() => new Set());
  const DAY = 24 * 3600_000, t = now();
  const rows = [];
  for (const lead of Object.values(db.leads)) {
    if (lead.brand === 'pmb' || !engine.isInterested(lead) || lead.ctaSignedAt || lead.groupStatus || lead.aiPaused || lead.stage === 'lost') continue;
    const n = lead.opportunitiesSent || 0;
    if (!lead.investAskedAt || n >= OPPORTUNITIES.length) continue;
    const last = Math.max(lead.investAskedAt, lead.opportunityAt || 0);
    if (t - last < (n ? 3 : 2) * DAY || t - (lead.lastInboundAt || 0) < 2 * DAY) continue;
    const name = OPPORTUNITIES[n];
    const text = (TEMPLATES.find((x) => x.name === name)?.components[0].text || '').replace(/\{\{name\}\}/g, firstName(lead.name));
    const row = { phone: lead.phone, name: lead.name || '', template: name, how: engine.windowOpen(lead) ? 'text' : approved.has(name) ? 'template' : 'waiting for Meta to approve ' + name, sent: false, error: '' };
    if (send && !row.how.startsWith('waiting')) {
      try {
        if (row.how === 'text') await engine.hubSend(null, lead.phone, { text, by: 'ai' });
        else await engine.hubSend(null, lead.phone, { template: name, templateBody: { name: firstName(lead.name) }, shownText: text, by: 'ai' });
        lead.opportunitiesSent = n + 1;
        lead.opportunityAt = t;
        logActivity(null, 'ai_reply', lead, `Missed-opportunity message ${n + 1} of ${OPPORTUNITIES.length} (${name.replace('rms_opportunity_', '')})`);
        row.sent = true;
      } catch (e) { row.error = e.message; }
    }
    rows.push(row);
  }
  if (send) save();
  return rows;
}

// "Your site is on hold": the KYC (Aadhaar and PAN with their cards) and the legal opinion are mandatory
// before the team takes a site forward. Sent once to every ready potential (potential leads and owners who signed the
// CTA) who has not sent them yet – inside WhatsApp's 24-hour window as a message, otherwise as the approved template.
// send=false only lists who would get it (scripts/kyc-hold.js).
const holdUrl = (lead) => (lead.brand === 'pmb' ? 'https://partnermybusiness.ai' : 'https://rentmysite.ai') + '/login?next=business%23profile';
function holdMessage(lead) {
  const name = firstName(lead.name), pmb = lead.brand === 'pmb', what = pmb ? 'space' : 'site';
  return { template: pmb ? 'pmb_kyc_hold' : 'rms_kyc_hold', body: { name },
    text: `Hi ${name}, thank you for going ahead with ${pmb ? 'PartnerMyBusiness.ai' : 'RentMySite.ai'}.\n\nTo take your ${what} forward, two things are mandatory:\n1. KYC in your dashboard (Profile & KYC): Aadhaar and PAN with a photo of each card.\n2. A legal opinion on your property from your lawyer, uploaded in the same place.\n\nUntil you upload your KYC and legal opinion, your ${what} will be on hold. When everything is in, press "All filled, send to ${pmb ? 'PMB' : 'RentMySite'}".\n\nDashboard: ${holdUrl(lead)}` };
}
const holdWaiting = (lead, engine) => Boolean(lead && ['rentmysite', 'pmb', undefined, ''].includes(lead.brand) && lead.segment !== 'seeker' && !lead.kycFullAt
  && lead.stage !== 'lost' && lead.potential !== false && !engine.ignored(lead) && (lead.hot || lead.potential === true || lead.ctaSignedAt));
async function kycHold({ send = false } = {}) {
  const engine = require('./engine');
  const approved = await require('./followup').approvedNames().catch(() => new Set());
  const rows = [];
  for (const lead of Object.values(db.leads).filter((l) => holdWaiting(l, engine))) {
    const m = holdMessage(lead);
    const row = { phone: lead.phone, name: lead.name || '', brand: lead.brand || 'rentmysite', done: Boolean(lead.kycHoldAt), how: '', sent: false, error: '' };
    if (!row.done) {
      row.how = engine.windowOpen(lead) ? 'text' : approved.has(m.template) ? 'template' : 'waiting for Meta to approve ' + m.template;
      if (send && !row.how.startsWith('waiting')) {
        try {
          if (row.how === 'text') await engine.hubSend(null, lead.phone, { text: m.text, by: 'ai' });
          else await engine.hubSend(null, lead.phone, { template: m.template, templateBody: m.body, shownText: m.text, by: 'ai' });
          lead.kycHoldAt = now();
          logActivity(null, 'ai_reply', lead, '⏸ Site on hold: asked for the complete KYC and the legal opinion');
          row.sent = true;
        } catch (e) { row.error = e.message; }
      }
    }
    rows.push(row);
  }
  save();
  return rows;
}

// ask Meta to approve just the two "on hold" messages
async function kycHoldTemplates() {
  const myop = require('./myop'), out = [];
  for (const t of require('./followup').TEMPLATES.filter((x) => /_kyc_hold$/.test(x.name))) {
    try { await myop.createTemplate(t); out.push({ name: t.name, ok: true }); } catch (e) { out.push({ name: t.name, ok: /exist/i.test(e.message), error: e.message }); }
  }
  return out;
}

module.exports = { handleSiteEvent, retryPendingWelcomes, welcome, askReadiness, opportunityTick, readinessOnly, kycHold, kycHoldTemplates, holdMessage, holdWaiting };
