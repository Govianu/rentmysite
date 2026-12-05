// PartnerMyBusiness first-approach outreach: we message a list first (schools now; students, event managers and
// professionals later – one segment each). The first message is a Meta-approved template sent from the PMB number;
// when they reply, the AI takes over (lib/ai.js, "PartnerMyBusiness – schools") and works towards the CTA.
// Runs alongside the RentMySite campaign with its own switch, daily limit and hours (lib/engine.js campaignTick).
const { db, save } = require('./store');
const myop = require('./myop');

const SEGMENTS = {
  school: {
    label: 'Schools',
    source: 'PMB outreach – schools',
    template: 'pmb_school_intro_v1',
    fallbackName: 'Sir/Madam',
    text:
      'Hello {{name}},\n\n' +
      'Greetings from PartnerMyBusiness.ai, Bengaluru.\n\n' +
      'School ends at 3:30. Your campus doesn\'t have to. Your classrooms, hall, ground and terrace sit empty in the evenings, on weekends and in the holidays, and that space can earn for your school every month.\n\n' +
      'What schools host with us: evening coaching and skill classes, sports academies on the ground, weekend events and exhibitions, summer camps, exam-centre bookings, corporate trainings and film shoots. You approve every partner and every booking, and the school timetable does not change.\n\n' +
      'We bring the partners, run the marketing and handle the payments, with a live revenue dashboard for your school.\n\n' +
      'Reply YES to see what your campus could earn, or STOP if you would rather not hear from us.',
  },
};

const TEMPLATES = Object.values(SEGMENTS).map((s) => ({
  name: s.template,
  language: 'en',
  category: 'marketing',
  type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Green Valley School' }, text: s.text }],
}));

function settings() {
  return (db.settings.outreach ||= { autopilot: false, segments: ['school'], dailyCap: 50, startHour: 10, endHour: 18, gapSec: 120 });
}
const isOutreach = (l) => Boolean(l && l.brand === 'pmb' && SEGMENTS[l.segment]);

// the first message for one lead: template name, its variable and the text shown in the chat
function firstMessage(lead) {
  const s = SEGMENTS[lead.segment];
  const name = String(lead.name || '').trim().slice(0, 60) || s.fallbackName;
  return { template: s.template, body: { name }, text: s.text.replace('{{name}}', name) };
}

const cache = { at: 0, list: [] };
async function templateStatus() {
  if (Date.now() - cache.at > 10 * 60_000) {
    cache.list = await myop.listTemplates('pmb').catch(() => cache.list);
    cache.at = Date.now();
  }
  const out = {};
  for (const [k, s] of Object.entries(SEGMENTS)) out[k] = cache.list.find((t) => t.name === s.template)?.status || 'not created';
  return out;
}

async function createTemplates() {
  const out = [];
  for (const t of TEMPLATES) {
    try {
      await myop.createTemplate(t, 'pmb');
      out.push({ name: t.name, ok: true });
    } catch (e) {
      out.push({ name: t.name, ok: /exist/i.test(e.message), error: e.message });
    }
  }
  cache.at = 0;
  return out;
}

// counts per segment for the hub card
function stats() {
  const out = {};
  for (const k of Object.keys(SEGMENTS)) out[k] = { leads: 0, queued: 0, sent: 0, replied: 0, failed: 0, optedOut: 0, potential: 0, signed: 0 };
  for (const l of Object.values(db.leads)) {
    if (!isOutreach(l)) continue;
    const c = out[l.segment];
    c.leads++;
    const st = l.campaign?.state;
    if (st === 'queued') c.queued++;
    if (['sent', 'replied'].includes(st)) c.sent++;
    if (st === 'replied' || l.lastInboundAt) c.replied++;
    if (st === 'failed') c.failed++;
    if (l.optedOut) c.optedOut++;
    if (l.potential === true || ['self', 'investor'].includes(l.funding)) c.potential++;
    if (l.ctaSignedAt) c.signed++;
  }
  return out;
}

// Autopilot: once the template is approved, queue every new lead of the switched-on segments (uploads later included)
async function autopilotTick(skipReason) {
  const o = settings();
  if (!o.autopilot) return;
  if (db.outreachPausedReason) return void (db.outreachStatus = `paused: ${db.outreachPausedReason}`);
  const status = await templateStatus();
  const on = (o.segments || []).filter((k) => SEGMENTS[k]);
  const ready = on.filter((k) => status[k] === 'approved' || myop.DRY_RUN);
  if (!ready.length) {
    db.outreachStatus = `waiting for Meta to approve: ${on.map((k) => SEGMENTS[k].template + ' (' + status[k] + ')').join(', ')}`;
    return save();
  }
  let n = 0;
  for (const l of Object.values(db.leads)) {
    if (!isOutreach(l) || !ready.includes(l.segment) || (l.campaign?.state || 'none') !== 'none' || l.optedOut || skipReason(l)) continue;
    l.campaign = { state: 'queued' };
    n++;
  }
  const queued = Object.values(db.leads).filter((l) => isOutreach(l) && l.campaign?.state === 'queued').length;
  db.outreachRunning = queued > 0;
  db.outreachStatus = queued ? `sending – ${queued} in the queue, up to ${o.dailyCap} a day (${o.startHour}:00–${o.endHour}:00)` : 'everyone on the list has been messaged – new uploads are picked up automatically';
  if (n) console.log(`[outreach] queued ${n} PMB leads`);
  save();
}

// "STOP" / "not interested" as the whole reply: no more messages to them
const OPT_OUT = /^\s*(stop|unsubscribe|not interested|no thanks|not now|remove me)[\s.!]*$/i;

module.exports = { SEGMENTS, TEMPLATES, settings, isOutreach, firstMessage, templateStatus, createTemplates, stats, autopilotTick, OPT_OUT };
