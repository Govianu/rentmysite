require('dotenv').config({ path: require('path').join(__dirname, '.env') });
// Google Sheets: stay under the per-minute quota (the sheet worker gets the rest of the minute – lib/sheet-jobs.js)
require('./lib/gquota').install({ perMin: Number(process.env.GSHEETS_PER_MIN) || 35 });
const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const { db, save, flush, now, employee, logActivity, BRANDS, STAGES } = require('./lib/store');
const auth = require('./lib/auth');
const myop = require('./lib/myop');
const { aiConfigured } = require('./lib/ai');
const { mailConfigured } = require('./lib/mail');
const leadsLib = require('./lib/leads');
const engine = require('./lib/engine');
const metrics = require('./lib/metrics');

const BASE = (process.env.BASE_PATH || '').replace(/\/$/, ''); // e.g. "/hub" for govianu.com/hub
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
// one failed background job (a sheet, WhatsApp, an email) must not stop the dashboard for everybody: it is written to the log
let up = false; // (a mistake while starting still stops it)
process.on('unhandledRejection', (e) => console.error('[hub] not handled:', e?.stack || e));
process.on('uncaughtException', (e) => { console.error('[hub] error:', e?.stack || e); if (!up) process.exit(1); });
app.use(express.text({ limit: '25mb', type: 'text/*' }));
app.use(cookieParser());

const r = express.Router();
const h = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
};
const brandOf = (req) => (BRANDS[req.query.brand || req.body?.brand] ? req.query.brand || req.body.brand : '');
const publicEmp = (e) => e && { id: e.id, name: e.name, email: e.email, role: e.role, phone: e.phone, myopUserId: e.myopUserId, brands: e.brands, active: e.active !== false, lastLoginAt: e.lastLoginAt };
const nameOf = (by) => {
  const e = employee(by);
  if (e) return e.name;
  if (String(by).startsWith('myop:')) return 'MyOperator panel (unmapped user)';
  return { ai: 'AI assistant', campaign: 'Campaign', customer: '', 'myop-campaign': 'MyOperator campaign', api: 'API', system: 'System' }[by] || by;
};

// ───── MyOperator webhook (no login; protected by a shared token header) ─────
r.post('/api/webhooks/myoperator', (req, res) => {
  const want = process.env.MYOP_WEBHOOK_TOKEN;
  const got = req.get('x-webhook-token') || req.query.token;
  if (!want && process.env.NODE_ENV === 'production') return res.status(503).json({ error: 'MYOP_WEBHOOK_TOKEN not set' });
  if (want && got !== want) return res.status(401).json({ error: 'bad token' });
  res.json({ ok: true }); // answer fast; process after
  const events = Array.isArray(req.body) ? req.body : [req.body];
  (async () => {
    for (const ev of events) await engine.handleWebhook(ev).catch((e) => console.error('[webhook]', e.message));
  })();
});

// ───── website events (server to server, X-Hub-Key): new enquiry → Leads + welcome WhatsApp; plot uploads ─────
r.post('/api/site-event', h(async (req) => {
  const key = process.env.HUB_API_KEY;
  const got = String(req.get('x-hub-key') || '');
  const crypto = require('crypto');
  if (!key || got.length !== key.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(key))) throw Object.assign(new Error('Hub key not accepted'), { status: 401 });
  return require('./lib/site').handleSiteEvent(req.body || {});
}));

// ───── Govianu CRM (employees: attendance, DPR, priority tasks, leave, departments) – its own login ─────
const crm = require('./lib/crm');
r.use('/crm', crm.router);

// ───── forms on the plain-HTML company website (enquiry, brochure, joint venture): no login, emailed to the sales inbox ─────
r.use('/site', require('./lib/site-forms').createSiteForms({ onEnquiry: (e) => crm.webEnquiry(e) }));

// ───── public project pages (the Govianu assistant sends these links to customers) ─────
const projects = require('./lib/govprojects');
r.get('/projects', (req, res) => res.set('Cache-Control', 'no-store').type('html').send(projects.index()));
r.get('/projects/:slug', (req, res) => { const html = projects.page(String(req.params.slug)); res.set('Cache-Control', 'no-store').status(html ? 200 : 404).type('html').send(html || projects.index()); });

// ───── hub.govianu.com website: off unless HUB_WEB=on ─────
// The team works in WhatsApp & Calls inside the RentMySite and PartnerMyBusiness dashboards. The engine keeps running
// for them (MyOperator webhook, website events and the sites' server-to-server calls with X-Hub-Key); only the hub's
// own pages and email sign-in are switched off; visitors see two boards that open the RentMySite and PMB team dashboards.
const HUB_WEB = String(process.env.HUB_WEB || 'off').toLowerCase() === 'on';
const teamUrl = (site) => { try { return new URL(site).origin + '/team'; } catch { return site; } };
const BOARDS = () => fs.readFileSync(path.join(__dirname, 'public', 'boards.html'), 'utf8')
  .replace('{{RMS_URL}}', teamUrl(process.env.RMS_DASHBOARD_URL || 'https://rentmysite.ai'))
  .replace('{{PMB_URL}}', teamUrl(process.env.PMB_DASHBOARD_URL || 'https://partnermybusiness.ai'));
if (!HUB_WEB) {
  r.use((req, res, next) => {
    if (req.path.startsWith('/api/webhooks') || req.path === '/api/site-event' || req.get('x-hub-key')) return next();
    if (req.path.startsWith('/api/')) return res.status(410).json({ error: 'The Govianu Hub website is switched off. Use WhatsApp & Calls in the RentMySite or PartnerMyBusiness team dashboard.' });
    res.set('Cache-Control', 'no-store').type('html').send(BOARDS());
  });
}

// ───── auth ─────
r.post('/api/auth/request', h((req) => auth.requestCode(req.body.email)));
r.post('/api/auth/verify', h((req, res) => {
  auth.setCookie(res, auth.verifyCode(req.body.email, req.body.code));
  return { ok: true };
}));
r.post('/api/auth/logout', h((req, res) => {
  res.clearCookie(auth.COOKIE, { path: '/' });
  return { ok: true };
}));

r.use('/api', auth.requireUser);
const admin = auth.requireAdmin;

// One shared dashboard: every team member sees every lead, chat, call and recording. Whoever contacts a lead
// is recorded on it ("contacted by X") and every action is kept in the activity log under their name.
// The admin view (admin code on the websites, or a Hub admin) adds everyone's performance numbers and timelines,
// reassigning, imports and the campaign.
function leadFor(req, phone) {
  const lead = db.leads[phone];
  if (!lead) throw Object.assign(new Error('Not found'), { status: 404 });
  return lead;
}

r.get('/api/me', h((req) => ({
  me: { ...publicEmp(req.user), role: req.isAdmin ? 'admin' : 'employee' },
  adminView: Boolean(req.isAdmin),
  brands: BRANDS,
  stages: STAGES,
  employees: db.employees.filter((e) => e.active !== false).map((e) => ({ id: e.id, name: e.name, brands: e.brands })),
  configured: { obd: myop.obdConfigured(), myop: myop.configured(), dryRun: myop.DRY_RUN, waNumberId: Boolean(db.settings.waPhoneNumberId), calling: myop.callingConfigured(), ai: aiConfigured(), email: mailConfigured(), sheets: leadsLib.sheetsConfigured(), webhookToken: Boolean(process.env.MYOP_WEBHOOK_TOKEN) },
  settings: req.isAdmin ? db.settings : undefined,
  campaignRunning: db.campaignRunning,
  campaignPausedReason: db.campaignPausedReason || '',
  autopilot: { on: Boolean(db.settings.campaign.autopilot), status: db.autopilotStatus || '', perDay: db.settings.campaign.dailyCap },
  sentToday: db.sentToday,
  aiHealth: engine.aiHealth(brandOf(req)),
  unread: db.notifications.filter((n) => n.employeeId === req.user.id && !n.read).length,
})));

r.get('/api/overview', h((req) => metrics.overview(brandOf(req), req.query.range)));

// Hub home: both websites together
r.get('/api/overview-all', h((req) => metrics.overviewAll(req.query.range)));
// Per-employee report for one website. Team members see their own row; admins see everyone.
r.get('/api/report', h((req) => {
  const rep = metrics.report(brandOf(req), req.query.range);
  if (!req.isAdmin) rep.rows = rep.rows.filter((x) => x.id === req.user.id);
  return rep;
}));
// Every lead activity, newest first (admins: everyone's; team members: their own)
r.get('/api/activity', h((req) => metrics.activityFeed(brandOf(req), Math.min(Number(req.query.limit) || 100, 500), req.isAdmin ? req.query.employee || null : req.user.id)
  .map((a) => ({ ...a, byName: nameOf(a.employeeId) || 'System', leadName: db.leads[a.phone]?.name || '', brandName: BRANDS[a.brand]?.name || '' }))));

// ───── leads ─────
r.get('/api/leads', h((req) => {
  const brand = brandOf(req);
  const { q, stage, assigned, campaign } = req.query;
  let list = Object.values(db.leads).filter((l) => !brand || l.brand === brand);
  // PMB space seekers have their own tab (Space seekers): kept out of the potential / re-approaching lists unless searched for
  // segment=seeker: only seekers; segment=all: both (Potential leads); otherwise space providers only
  if (req.query.segment === 'seeker') list = list.filter((l) => l.segment === 'seeker');
  else if (req.query.segment !== 'all' && !q) list = list.filter((l) => l.segment !== 'seeker');
  if (stage) list = list.filter((l) => l.stage === stage);
  if (campaign) list = list.filter((l) => (l.campaign?.state || 'none') === campaign);
  if (req.query.origin) list = list.filter((l) => metrics.origin(l) === req.query.origin);
  if (req.query.notHot) list = list.filter((l) => !engine.isHot(l));
  if (req.query.contactedBy === 'me') list = list.filter((l) => l.contactedBy === req.user.id || l.lastContactBy === req.user.id);
  else if (req.query.contactedBy === 'none') list = list.filter((l) => !l.contactedBy);
  else if (req.query.contactedBy) list = list.filter((l) => l.contactedBy === req.query.contactedBy || l.lastContactBy === req.query.contactedBy);
  if (assigned === 'me') list = list.filter((l) => l.assignedTo === req.user.id);
  else if (assigned === 'none') list = list.filter((l) => !l.assignedTo);
  else if (assigned) list = list.filter((l) => l.assignedTo === assigned);
  if (q) {
    const s = String(q).toLowerCase();
    list = list.filter((l) => `${l.name} ${l.phone} ${l.email} ${l.area} ${l.sheetStatus} ${l.remarks}`.toLowerCase().includes(s));
  }
  if (req.query.created && req.query.created !== 'all') {
    const from = metrics.rangeStart(req.query.created);
    list = list.filter((l) => l.createdAt >= from);
  }
  // Status tabs (lead-CRM style), counted before the tab itself is applied
  const late = (db.settings.reminders?.firstAfterMin || 10) * 60000;
  const isWaiting = (l) => db.pending[l.phone]?.status === 'open';
  const VIEWS = {
    active: (l) => !['signed', 'lost'].includes(l.stage),
    new: (l) => l.stage === 'new' && !l.contactedBy,
    waiting: isWaiting,
    hot: (l) => engine.isHot(l),
    reapproach: (l) => !engine.isHot(l),
    overdue: (l) => (isWaiting(l) && Date.now() - db.pending[l.phone].firstAt >= late) || (l.stage === 'new' && !l.contactedBy && Date.now() - l.createdAt >= 86400000),
    contacted: (l) => ['contacted', 'replied'].includes(l.stage),
    qualified: (l) => ['qualified', 'meeting', 'cta_sent'].includes(l.stage),
    closed: (l) => ['signed', 'lost'].includes(l.stage),
  };
  const counts = { all: list.length };
  for (const [k, f] of Object.entries(VIEWS)) counts[k] = list.filter(f).length;
  if (VIEWS[req.query.view]) list = list.filter(VIEWS[req.query.view]);
  list.sort((a, b) => Math.max(b.lastInboundAt || 0, b.lastOutboundAt || 0, b.createdAt) - Math.max(a.lastInboundAt || 0, a.lastOutboundAt || 0, a.createdAt));
  // Potential leads: the highest rating first (5 = ready to invest in infrastructure)
  if (req.query.view === 'hot') list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const page = list.slice(offset, offset + Math.min(Number(req.query.limit) || 300, 5000));
  // latest activity per lead on this page (one pass over the log)
  const want = new Set(page.map((l) => l.phone));
  const lastAct = {};
  for (const a of db.activity) if (a.phone && want.has(a.phone) && (!lastAct[a.phone] || a.at > lastAct[a.phone].at)) lastAct[a.phone] = a;
  return {
    total: list.length,
    counts,
    offset,
    rows: page.map((l) => ({
      phone: l.phone, name: l.name, email: l.email, area: l.area, brand: l.brand, stage: l.stage, sheetStatus: l.sheetStatus,
      segment: l.segment === 'seeker' ? 'seeker' : 'provider', kind: l.kind || '', seekerNeed: l.seekerNeed || '', seekerFormAt: l.seekerFormAt || null,
      assignedTo: l.assignedTo, assignedName: employee(l.assignedTo)?.name || '', campaign: l.campaign?.state || 'none',
      lastInboundAt: l.lastInboundAt, lastOutboundAt: l.lastOutboundAt, aiSummary: l.aiSummary || '', waiting: db.pending[l.phone]?.status === 'open',
      skip: l.campaign?.state === 'none' ? leadsLib.skipReason(l) : null,
      origin: metrics.origin(l), source: l.source || '',
      contactedBy: l.contactedBy || null, contactedByName: employee(l.contactedBy)?.name || '', contactedAt: l.contactedAt || null, contactedHow: l.contactedHow || '',
      lastContactBy: l.lastContactBy || null, lastContactByName: employee(l.lastContactBy)?.name || '', lastContactAt: l.lastContactAt || null, lastContactHow: l.lastContactHow || '',
      createdAt: l.createdAt, remarks: l.remarks || '',
      hot: engine.isHot(l), potential: l.potential ?? null, mapPin: l.mapPin || '', funding: l.funding || '', siteStatus: l.siteStatus || '', siteNote: l.siteNote || '',
      customerType: l.customerType || '', typeName: engine.TYPE_NAMES[l.customerType] || '', rating: l.rating || null, groupStatus: l.groupStatus || '', agreed: Boolean(l.agreedAt), interested: engine.isInterested(l), ctaSigned: Boolean(l.ctaSignedAt), investAsked: Boolean(l.investAskedAt), opportunitiesSent: l.opportunitiesSent || 0,
      waitingSince: db.pending[l.phone]?.status === 'open' ? db.pending[l.phone].firstAt : null, waitingKind: db.pending[l.phone]?.status === 'open' ? db.pending[l.phone].kind : null,
      lastNote: l.notes?.length ? { text: l.notes[l.notes.length - 1].text, by: nameOf(l.notes[l.notes.length - 1].by), at: l.notes[l.notes.length - 1].at } : null,
      lastActivity: lastAct[l.phone] ? { text: lastAct[l.phone].text, by: nameOf(lastAct[l.phone].employeeId) || 'System', at: lastAct[l.phone].at } : null,
    })),
  };
}));

r.get('/api/leads/:phone', h((req) => {
  const lead = leadFor(req, req.params.phone);
  return {
    lead: { ...lead, assignedName: employee(lead.assignedTo)?.name || '', contactedByName: employee(lead.contactedBy)?.name || '', lastContactByName: employee(lead.lastContactBy)?.name || '' },
    windowOpen: engine.windowOpen(lead),
    pending: db.pending[lead.phone] || null,
    messages: require('./lib/store').messagesOf(lead.phone).filter((m) => !m.internal).slice(-200).map((m) => ({ ...m, byName: nameOf(m.by) })),
    calls: Object.values(db.calls).filter((c) => c.phone === lead.phone).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).map((c) => ({ ...c, employeeName: employee(c.employeeId)?.name || c.agentName || '' })),
    activity: db.activity.filter((a) => a.phone === lead.phone).slice(-100).reverse().map((a) => ({ ...a, byName: nameOf(a.employeeId) || 'System' })),
  };
}));

r.patch('/api/leads/:phone', h((req) => {
  const lead = leadFor(req, req.params.phone);
  const b = req.body;
  if (b.assignedTo !== undefined && b.assignedTo !== lead.assignedTo) {
    if (!req.isAdmin) throw Object.assign(new Error('Only the admin view can reassign leads'), { status: 403 });
    leadsLib.assign(lead, b.assignedTo, req.user.id);
  }
  if (b.stage && STAGES.includes(b.stage) && b.stage !== lead.stage) {
    logActivity(req.user.id, 'stage', lead, `Stage ${lead.stage} → ${b.stage}`);
    lead.stage = b.stage;
  }
  if (b.brand && BRANDS[b.brand]) {
    lead.brand = b.brand;
    lead.brandLocked = true;
  }
  for (const k of ['name', 'email', 'area']) if (typeof b[k] === 'string') lead[k] = b[k].trim();
  if (typeof b.aiPaused === 'boolean' && b.aiPaused !== Boolean(lead.aiPaused)) {
    lead.aiPaused = b.aiPaused;
    logActivity(req.user.id, b.aiPaused ? 'ai_paused' : 'ai_resumed', lead, b.aiPaused ? 'AI paused by hand' : 'Chat handed back to the AI');
    if (!b.aiPaused && db.pending[lead.phone]?.status === 'open') engine.scheduleAi(lead.phone);
  }
  if (typeof b.potential === 'boolean') {
    lead.potential = b.potential;
    if (!b.potential) lead.hot = false;
    logActivity(req.user.id, 'note', lead, b.potential ? 'Marked as a potential lead' : 'Moved back to re-approaching leads');
    if (b.potential) engine.markHot(lead).catch((e) => console.error('[potential]', e.message));
  }
  if (b.groupStatus === 'requested' && !lead.groupStatus && (lead.ctaSignedAt || lead.brand === 'pmb')) engine.requestGroup(lead, req.user.id).catch((e) => console.error('[group]', e.message));
  else if (['created', ''].includes(b.groupStatus)) {
    lead.groupStatus = b.groupStatus;
    if (b.groupStatus === 'created') lead.groupCreatedAt = now();
    logActivity(req.user.id, 'note', lead, b.groupStatus === 'created' ? '👥 WhatsApp group created' : 'WhatsApp group status cleared');
  }
  if (Number(b.rating) >= 1 && Number(b.rating) <= 5) lead.rating = Math.round(Number(b.rating));
  if (typeof b.mapPin === 'string' && /^https?:\/\//.test(b.mapPin.trim())) lead.mapPin = b.mapPin.trim().slice(0, 500);
  if (['approved', 'rejected', ''].includes(b.siteStatus)) {
    lead.siteStatus = b.siteStatus;
    lead.siteNote = String(b.siteNote || '').slice(0, 500);
    lead.siteReviewedBy = req.user.id;
    lead.siteReviewedAt = now();
    logActivity(req.user.id, 'note', lead, b.siteStatus === 'approved' ? 'Site approved from its Google pin' : b.siteStatus === 'rejected' ? `Site not suitable${lead.siteNote ? ': ' + lead.siteNote : ''}` : 'Site review reset');
  }
  if (b.note) {
    lead.notes = lead.notes || [];
    lead.notes.push({ at: now(), by: req.user.id, text: String(b.note).slice(0, 2000) });
    logActivity(req.user.id, 'note', lead, `Note: ${String(b.note).slice(0, 80)}`);
  }
  save();
  return { ok: true };
}));

// 📞 Call: MyOperator rings the team member first, then connects the customer from the company number
r.post('/api/leads/:phone/call', h(async (req) => {
  const lead = leadFor(req, req.params.phone);
  const { normPhone } = require('./lib/store');
  const r2 = await myop.clickToCall({ customer: lead.phone, userId: req.user.myopUserId || '', agentPhone: normPhone(req.user.phone) || '', reference: `hub-${lead.phone}-${Date.now()}`, brand: lead.brand });
  logActivity(req.user.id, 'call_click', lead, `Started a call to ${lead.name || '+' + lead.phone} through MyOperator`);
  return { ok: true, dryRun: Boolean(r2.dryRun) };
}));

r.post('/api/leads/:phone/send', h(async (req) => {
  const { text, template, templateBody, headerMediaUrl } = req.body;
  if (!text && !template) throw new Error('Type a message or choose a template');
  leadFor(req, req.params.phone);
  await engine.hubSend(req.user, req.params.phone, { text, template, templateBody, headerMediaUrl });
  return { ok: true };
}));

// ───── inbox (customers waiting for a human) ─────
r.get('/api/inbox', h((req) => {
  const brand = brandOf(req);
  return Object.values(db.pending)
    .filter((p) => p.status === 'open' && (!brand || p.brand === brand))
    .map((p) => {
      const l = db.leads[p.phone] || {};
      return { ...p, name: l.name, assignedTo: l.assignedTo, assignedName: employee(l.assignedTo)?.name || '', aiSummary: l.aiSummary || '', stage: l.stage };
    })
    .filter((p) => req.query.mine !== '1' || p.assignedTo === req.user.id)
    .sort((a, b) => a.firstAt - b.firstAt);
}));
r.post('/api/inbox/:phone/done', h((req) => {
  leadFor(req, req.params.phone);
  return engine.resolvePending(req.params.phone, req.user.id, 'marked done');
}));

// ───── calls ─────
r.get('/api/calls', h((req) => {
  const brand = brandOf(req);
  const from = metrics.rangeStart(req.query.range || '7d');
  let list = Object.values(db.calls).filter((c) => (c.startedAt || c.createdAt) >= from && (!brand || c.brand === brand));
  if (req.query.employee) list = list.filter((c) => c.employeeId === req.query.employee);
  return list
    .sort((a, b) => (b.startedAt || b.createdAt) - (a.startedAt || a.createdAt))
    .slice(0, 500)
    .map((c) => ({ id: c.id, phone: c.phone, name: db.leads[c.phone]?.name || '', direction: c.direction, status: c.status, duration: c.duration, talk: c.talk, startedAt: c.startedAt || c.createdAt, employeeId: c.employeeId, employeeName: employee(c.employeeId)?.name || c.agentName || '', missedBy: c.missedBy || [], hasRecording: Boolean(c.recording_filename), brand: c.brand }));
}));
// ▶ Play: MyOperator's link to this call's recording, or MyOperator's call logs when that isn't available
const MYOP_LOGS = 'https://in.app.myoperator.com/logs';
r.get('/api/calls/:id/recording', h(async (req, res) => {
  const c = db.calls[req.params.id];
  if (!c?.recording_filename || !myop.callingConfigured()) return res.redirect(MYOP_LOGS);
  try {
    res.redirect(await myop.recordingLink(c.recording_filename, c.line));
  } catch (e) {
    console.warn('[recording]', e.message);
    res.redirect(MYOP_LOGS);
  }
}));

// ───── team ─────
r.get('/api/team', h((req) => {
  const t = metrics.team(brandOf(req), req.query.range);
  if (!req.isAdmin) return { rows: t.rows.filter((x) => x.id === req.user.id), unattributed: {}, unmappedAgents: {} };
  return t;
}));
r.get('/api/team/:id/timeline', h((req) => {
  if (!req.isAdmin && req.params.id !== req.user.id) throw Object.assign(new Error('Admin view only'), { status: 403 });
  return metrics.employeeTimeline(req.params.id).map((a) => ({ ...a, leadName: db.leads[a.phone]?.name || '' }));
}));

// ───── employees ─────
r.get('/api/employees', h(() => db.employees.map(publicEmp)));
r.patch('/api/employees/:id', h((req) => {
  const e = employee(req.params.id);
  if (!e) throw Object.assign(new Error('Not found'), { status: 404 });
  const self = e.id === req.user.id;
  if (!self && !req.isAdmin) throw Object.assign(new Error('Admins only'), { status: 403 });
  const b = req.body;
  if (typeof b.name === 'string' && b.name.trim()) e.name = b.name.trim();
  if (typeof b.phone === 'string') e.phone = b.phone.trim();
  if (req.isAdmin) {
    if (typeof b.myopUserId === 'string' && b.myopUserId.trim() !== e.myopUserId) {
      if (b.myopUserId.trim()) engine.linkMyopUser(e, b.myopUserId.trim());
      else e.myopUserId = '';
    }
    if (Array.isArray(b.brands)) e.brands = b.brands.filter((x) => BRANDS[x]);
    if (['admin', 'employee'].includes(b.role) && !(self && b.role !== 'admin')) e.role = b.role;
    if (typeof b.active === 'boolean' && !self) e.active = b.active;
  }
  save();
  return publicEmp(e);
}));

// ───── notifications ─────
r.get('/api/notifications', h((req) => db.notifications.filter((n) => n.employeeId === req.user.id).slice(-50).reverse()));
r.post('/api/notifications/read', h((req) => {
  for (const n of db.notifications) if (n.employeeId === req.user.id) n.read = true;
  save();
}));

// ───── imports & campaign (admin) ─────
r.post('/api/import/csv', admin, h((req) => leadsLib.importCsv(req.body, { brand: brandOf(req) || 'rentmysite', tab: req.query.tab || 'csv' })));
r.post('/api/import/sheet', admin, h(async (req) => {
  if (!leadsLib.sheetsConfigured()) throw new Error('Google service account not set up – use CSV upload, or see README');
  return leadsLib.importSheet(req.body.tab || 'Enq - Owner', brandOf(req) || 'rentmysite', req.body.segment || undefined);
}));
r.post('/api/import/dnd', admin, h((req) => leadsLib.importDnd(req.body?.tab)));
r.post('/api/import/site', admin, h((req) => leadsLib.syncFromSite(brandOf(req) || 'rentmysite')));

r.get('/api/templates', admin, h(async (req) => (await myop.listTemplates(brandOf(req) || undefined)).filter((t) => !require('./lib/plain').hasEmoji(t.body)))); // no emojis in messages
r.post('/api/campaign/queue', admin, h((req) => {
  const brand = brandOf(req) || 'rentmysite';
  const pool = Object.values(db.leads).filter((l) => l.brand === brand && (l.campaign?.state || 'none') === 'none' && !leadsLib.skipReason(l));
  const n = req.body.all ? pool.length : Math.min(pool.length, Number(req.body.count) || 25);
  for (const l of pool.slice(0, n)) l.campaign = { state: 'queued' };
  save();
  return { queued: n };
}));
// Send the campaign template to ONE number (your own) to check the WhatsApp setup before a real run.
r.post('/api/campaign/test', admin, h(async (req) => {
  const phone = require('./lib/store').normPhone(req.body.phone);
  if (!phone) throw new Error('Enter a valid Indian mobile number');
  const c = db.settings.campaign;
  const r2 = await myop.sendTemplate(phone, req.body.template || c.templateName, { headerMediaUrl: c.headerMediaUrl || undefined });
  logActivity(req.user.id, 'test_send', null, `Test template "${req.body.template || c.templateName}" to +${phone}`);
  return { ok: true, messageId: r2.messageId, dryRun: myop.DRY_RUN };
}));
// The next personal follow-ups exactly as they would be sent (nothing is sent)
r.post('/api/campaign/preview', admin, h(async (req) => {
  const brand = brandOf(req) || 'rentmysite';
  const n = Math.min(Number(req.body.count) || 5, 10);
  const pool = Object.values(db.leads).filter((l) => l.brand === brand && ['queued', 'none'].includes(l.campaign?.state || 'none') && !leadsLib.skipReason(l))
    .sort((a, b) => (a.campaign?.state === 'queued' ? 0 : 1) - (b.campaign?.state === 'queued' ? 0 : 1));
  const out = [];
  for (const l of pool.slice(0, n)) {
    try {
      const f = await require('./lib/followup').build(l);
      out.push({ name: l.name, phone: l.phone, kind: f.kind, template: f.template, text: f.text });
    } catch (e) {
      out.push({ name: l.name, phone: l.phone, error: e.message });
    }
  }
  save();
  return out;
}));
// Autopilot: personal follow-ups, N a day between 10:00 and 19:00, starting as soon as Meta approves the templates
r.post('/api/campaign/autopilot', admin, h(async (req) => {
  const c = db.settings.campaign;
  const perDay = Math.min(Math.max(Number(req.body.perDay) || 100, 10), 250);
  Object.assign(c, { mode: 'personal', dailyCap: perDay, startHour: 10, endHour: 19, gapSec: Math.max(60, Math.floor((9 * 3600) / perDay)), autopilot: true, autopilotBrand: brandOf(req) || 'rentmysite' });
  db.campaignPausedReason = '';
  const templatesResult = await require('./lib/followup').createTemplates();
  await engine.autopilotTick();
  return { templates: templatesResult, perDay, gapSec: c.gapSec, status: db.autopilotStatus, running: db.campaignRunning };
}));
// Potential leads: ask about site readiness and to sign the CTA (send=false lists who would get it)
r.post('/api/ai/opportunities', admin, h(async (req) => ({ rows: await require('./lib/site').opportunityTick({ send: Boolean(req.body.send) }) })));
// Find leads by name or phone (for the nudge script)
r.get('/api/ai/find', admin, h((req) => {
  const q = String(req.query.q || '').toLowerCase().trim(), digits = q.replace(/\D/g, '');
  return { rows: Object.values(db.leads).filter((l) => (digits.length >= 6 && String(l.phone).includes(digits)) || (q.length >= 3 && String(l.name || '').toLowerCase().includes(q))).slice(0, 20).map((l) => ({ phone: l.phone, name: l.name || '', brand: l.brand, lastInboundAt: l.lastInboundAt || null })) };
}));
r.post('/api/ai/nudge', admin, h((req) => engine.aiNudge(String(req.body.phone || ''), { send: Boolean(req.body.send), instruction: String(req.body.instruction || '').slice(0, 1000), text: String(req.body.text || '').slice(0, 4000) })));
r.post('/api/ai/ask-readiness', admin, h(async (req) => ({ rows: await require('./lib/site').askReadiness({ send: Boolean(req.body.send) }) })));
// Ready potentials without the complete KYC + legal opinion: "your site is on hold" (send=false lists who would get it)
r.post('/api/ai/kyc-hold/templates', admin, h(() => require('./lib/site').kycHoldTemplates()));
r.post('/api/ai/kyc-hold', admin, h(async (req) => ({ rows: await require('./lib/site').kycHold({ send: Boolean(req.body.send) }) })));
// One-time: read every existing chat and move people ready to invest / looking for a partner to Potential (in batches)
r.post('/api/ai/scan-potential', admin, h((req) => engine.scanPotential({ offset: Number(req.body.offset) || 0, limit: Math.min(Number(req.body.limit) || 15, 40) })));
// Clients who were sent the office location: list them (send=false) or send the "upload first" correction
r.post('/api/ai/location-fix', admin, h(async (req) => ({ rows: await engine.locationFix(Boolean(req.body.send)) })));
r.post('/api/campaign/autopilot/stop', admin, h(() => {
  db.settings.campaign.autopilot = false;
  db.autopilotStatus = 'off';
  engine.setCampaignRunning(false);
  return { ok: true };
}));
r.post('/api/templates/followups', admin, h(() => require('./lib/followup').createTemplates()));
r.post('/api/campaign/clear', admin, h(() => {
  let n = 0;
  for (const l of Object.values(db.leads)) if (l.campaign?.state === 'queued') (l.campaign = { state: 'none' }), n++;
  save();
  return { cleared: n };
}));
r.post('/api/campaign/:action', admin, h((req) => {
  if (req.params.action === 'start' && !db.settings.waPhoneNumberId && !myop.DRY_RUN) throw new Error('WhatsApp number id not known yet: set the MyOperator webhook first and let one customer message come in, or enter it in Settings');
  engine.setCampaignRunning(req.params.action === 'start');
}));

// ───── PMB outreach on WhatsApp: academies and institutions from the lists we upload ─────
r.get('/api/outreach', admin, h(async () => {
  const out = require('./lib/outreach');
  const today = new Date().toISOString().slice(0, 10);
  const lists = out.stats();
  const samples = {};
  for (const [label, c] of Object.entries(lists)) {
    const l = Object.values(db.leads).find((x) => out.isInstitution(x) && x.kind === c.kind && (x.campaign?.state || 'none') === 'none') || Object.values(db.leads).find((x) => out.isInstitution(x) && x.kind === c.kind);
    if (l) samples[label] = { to: l.name, text: out.firstMessage(l).text };
  }
  return { settings: out.settings(), lists, samples, templates: await out.templateStatus(), running: Boolean(db.outreachRunning), status: `${db.outreachStatus || 'off'}. ${out.todayText()}`, pausedReason: db.outreachPausedReason || '',
    sentToday: db.sentToday.date === today ? db.sentToday.pmb || 0 : 0, pmbNumber: Boolean(myop.pmbWaId()) };
}));
// upload a list: the .xlsx as it is (or a CSV)
r.post('/api/outreach/import', admin, express.raw({ type: () => true, limit: '25mb' }), h((req) => require('./lib/outreach').importList(req.body, String(req.query.file || ''))));
r.post('/api/outreach/templates', admin, h(() => require('./lib/outreach').createTemplates()));
r.post('/api/outreach/test', admin, h(async (req) => {
  const out = require('./lib/outreach');
  const phone = require('./lib/store').normPhone(req.body.phone);
  if (!phone) throw new Error('Enter a valid Indian mobile number');
  const sample = Object.values(db.leads).find((x) => out.isInstitution(x) && x.kind === req.body.kind) || { kind: req.body.kind, name: 'Your Academy', area: 'Bengaluru', contactName: '' };
  const f = out.firstMessage(sample);
  const r2 = await myop.sendTemplate(phone, f.template, { body: f.body, brand: 'pmb' });
  logActivity(req.user.id, 'test_send', null, `Test PMB outreach "${f.template}" (${sample.name}) to +${phone}`);
  return { ok: true, template: f.template, as: sample.name, messageId: r2.messageId, dryRun: myop.DRY_RUN };
}));
r.post('/api/outreach/start', admin, h(async (req) => {
  const out = require('./lib/outreach'), o = out.settings();
  if (!myop.pmbWaId() && !myop.DRY_RUN) throw new Error('Set PMB_WA_PHONE_NUMBER_ID in the hub .env first, so these go from the PMB number');
  const perDay = Math.min(Math.max(Number(req.body.perDay) || 50, 10), 250);
  Object.assign(o, { autopilot: true, dailyCap: perDay, startHour: 10, endHour: 18, gapSec: Math.max(60, Math.floor((8 * 3600) / perDay)) });
  db.outreachPausedReason = '';
  await out.autopilotTick(leadsLib.skipReason);
  return { status: db.outreachStatus, running: Boolean(db.outreachRunning) };
}));
r.post('/api/outreach/stop', admin, h(() => {
  const out = require('./lib/outreach');
  out.settings().autopilot = false;
  // the institutions still waiting go back to "not messaged yet" (the space seekers keep their own switch)
  for (const l of Object.values(db.leads)) if (out.isInstitution(l) && l.campaign?.state === 'queued') l.campaign = { state: 'none' };
  db.outreachRunning = Object.values(db.leads).some((l) => out.isOutreach(l) && l.campaign?.state === 'queued');
  db.outreachStatus = 'off';
  save();
  return { ok: true };
}));

// ───── PMB: approaching SPACE SEEKERS (event managers, yoga, dance, corporate …) – lib/seekers.js ─────
r.get('/api/seekers', h(async (req) => {   // everyone on the team sees the lists; starting, importing and templates need the admin view
  const sk = require('./lib/seekers'), out = require('./lib/outreach');
  const today = new Date().toISOString().slice(0, 10);
  const samples = {};
  for (const k of sk.KINDS) {
    const l = Object.values(db.leads).find((x) => sk.isSeeker(x) && x.kind === k.key);
    if (l) samples[k.label] = { to: l.name, text: sk.firstMessage(l).text };
  }
  return { settings: out.settings(), on: Boolean(out.settings().seekerAutopilot), status: `${db.seekerStatus || 'off'}. ${out.todayText()}`, pausedReason: db.outreachPausedReason || '',
    stats: sk.stats(), stages: sk.STAGES, kinds: sk.KINDS.map((k) => ({ key: k.key, label: k.label })), samples, templates: await sk.templateStatus(), detailsDue: sk.detailsCount(), detailsText: sk.DETAILS_TEXT,
    list: sk.list({ view: String(req.query.view || 'approaching'), kind: String(req.query.kind || '') }),
    sentToday: db.sentToday.date === today ? db.sentToday.pmb || 0 : 0, pmbNumber: Boolean(myop.pmbWaId()), formUrl: sk.FORM_URL };
}));
r.post('/api/seekers/import', admin, express.raw({ type: () => true, limit: '25mb' }), h((req) => require('./lib/seekers').importList(req.body)));
r.post('/api/seekers/import-sheet', admin, h((req) => require('./lib/seekers').importSheet(String(req.body.link || ''), String(req.body.tab || 'All Space Seekers'))));
r.post('/api/seekers/templates', admin, h(() => require('./lib/seekers').createTemplates()));
r.post('/api/seekers/ask-details', admin, h(async (req) => {
  const r2 = await require('./lib/seekers').askDetailsAll();
  logActivity(req.user.id, 'note', null, `Asked ${r2.sent} potential space seekers for their space details`);
  return r2;
}));
// PMB space providers who are potential: ask for photos, price, hours and amenities (lib/listingask.js)
r.get('/api/listing-ask', h(async () => { const la = require('./lib/listingask'); return { ...la.stats(), templates: await la.templateStatus(), text: la.ASK_TEXT, remindText: la.REMIND_TEXT }; }));
r.post('/api/listing-ask/templates', admin, h(() => require('./lib/listingask').createTemplates()));
r.post('/api/listing-ask/send', admin, h(async (req) => {
  const la = require('./lib/listingask');
  const r2 = await la.askAll();
  logActivity(req.user.id, 'note', null, `Asked ${r2.sent} potential space providers for their listing details`);
  return r2;
}));
r.post('/api/seekers/test', admin, h(async (req) => {
  const sk = require('./lib/seekers');
  const phone = require('./lib/store').normPhone(req.body.phone);
  if (!phone) throw new Error('Enter a valid Indian mobile number');
  const sample = Object.values(db.leads).find((x) => sk.isSeeker(x) && x.kind === req.body.kind) || { kind: req.body.kind, name: 'Your Company', area: 'Bengaluru' };
  const f = sk.firstMessage(sample);
  const r2 = await myop.sendTemplate(phone, f.template, { body: f.body, brand: 'pmb' });
  logActivity(req.user.id, 'test_send', null, `Test PMB space-seeker message (${sample.name}) to +${phone}`);
  return { ok: true, template: f.template, as: sample.name, messageId: r2.messageId, dryRun: myop.DRY_RUN };
}));
r.post('/api/seekers/start', admin, h(async (req) => {
  const out = require('./lib/outreach'), o = out.settings();
  if (!myop.pmbWaId() && !myop.DRY_RUN) throw new Error('Set PMB_WA_PHONE_NUMBER_ID in the hub .env first, so these go from the PMB number');
  const perDay = Math.min(Math.max(Number(req.body.perDay) || o.dailyCap || 50, 10), 250);
  // the PMB number's daily limit is shared with the institution outreach
  Object.assign(o, { seekerAutopilot: true, dailyCap: perDay, startHour: 10, endHour: 18, gapSec: Math.max(60, Math.floor((8 * 3600) / perDay)) });
  db.outreachPausedReason = '';
  await out.autopilotTick(leadsLib.skipReason);
  return { status: db.seekerStatus, running: Boolean(db.outreachRunning) };
}));
r.post('/api/seekers/stop', admin, h(() => {
  const out = require('./lib/outreach'), sk = require('./lib/seekers');
  out.settings().seekerAutopilot = false;
  const n = sk.unqueue();
  db.outreachRunning = Object.values(db.leads).some((l) => out.isOutreach(l) && l.campaign?.state === 'queued');
  db.seekerStatus = 'off';
  save();
  return { ok: true, unqueued: n };
}));

r.post('/api/settings', admin, h((req) => {
  const s = req.body;
  for (const k of ['campaign', 'reminders', 'ai', 'staffAlert']) if (s[k] && typeof s[k] === 'object') Object.assign(db.settings[k], s[k]);
  for (const k of ['waPhoneNumberId', 'waNumberLabel', 'defaultBrand']) if (typeof s[k] === 'string') db.settings[k] = s[k].trim();
  save();
}));

r.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
// The dashboard is one HTML file: never let browsers keep an old copy after an update.
r.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));
app.use(BASE || '/', r);
if (BASE) app.get('/', (req, res) => res.redirect(BASE + '/'));

const PORT = Number(process.env.PORT || 4100);
app.listen(PORT, '127.0.0.1', () => {
  up = true;
  setInterval(() => { const m = process.memoryUsage(); if (m.rss > 380e6) console.log(`[hub] memory ${Math.round(m.rss / 1e6)} MB (data ${Math.round(m.heapUsed / 1e6)} MB)`); }, 5 * 60_000).unref();
  console.log(`Govianu Hub on http://localhost:${PORT}${BASE}/ ${myop.DRY_RUN ? '(MYOP_DRY_RUN – nothing is sent to MyOperator)' : ''}`);
  engine.startEngine();
  crm.startRules();
  if (crm.startSheetSync()) console.log('[crm] Google Sheet sync on (DAILY REPORTS tab and department tabs)');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (flush(), crm.flush(), process.exit(0)));
