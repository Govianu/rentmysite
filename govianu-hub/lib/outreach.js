// PartnerMyBusiness first-approach outreach to institutions (colleges, evening colleges, engineering, law,
// architecture, universities, schools, academies …). We contact them first; the pitch fits how each kind runs –
// an evening college is free in the daytime, a degree college after 4 pm, a hotel-management college has a
// training kitchen. Money: no investment or site readiness from them; whatever they earn through us, PMB takes 25%.
//
// Two channels:
//  - Email (lists with emails, e.g. the "Institution" sheet): one personal email each from the PMB mailbox, a few a
//    day. It invites them to reply or WhatsApp the PMB number with a reference (PMB-XXXXX), so the WhatsApp chat is
//    linked to the institution and the AI takes over there.
//  - WhatsApp (lists with mobile numbers): a Meta-approved template from the PMB number, then the AI.
const crypto = require('crypto');
const { parse } = require('csv-parse/sync');
const { db, save, now } = require('./store');
const myop = require('./myop');

const PMB_PHONE = '+91 80 4013 8141';
const PMB_WA = '918040138141';
const hubUrl = () => String(process.env.HUB_PUBLIC_URL || 'https://hub.govianu.com').replace(/\/$/, '');

// ── how each kind of institution runs, and what fits it (first match wins)
const KINDS = [
  { key: 'evening', label: 'evening college', test: (n) => /evening/i.test(n),
    hook: 'You teach in the evening. Your campus can earn all day.',
    idle: 'classrooms, halls and grounds in the mornings and daytime before your classes start, and on Sundays',
    opps: ['Daytime skill and certification courses', 'Corporate training and workshops', 'Competitive-exam coaching batches', 'Exam-centre bookings on weekends', 'Film, ad and photo shoots'],
    partners: 'training companies, coaching institutes, exam bodies and production houses' },
  { key: 'hotel', label: 'hotel-management college', test: (n) => /hotel management|catering|culinary/i.test(n),
    hook: 'Students cook all week. Let the public taste it.',
    idle: 'the training kitchen, restaurant and halls on weekends and in the breaks',
    opps: ['Public cooking workshops', 'A weekend restaurant for the public', 'Event catering and staffing', 'Chef certification courses', 'Corporate catering'],
    partners: 'event managers, food brands and corporates' },
  { key: 'design', label: 'design / fine-arts institute', test: (n) => /design|fashion|fine arts|chitrakala|pearl academy/i.test(n),
    hook: 'Studios full of skill, empty on Sundays.',
    idle: 'studios, labs and display spaces on evenings, weekends and in the breaks',
    opps: ['Short weekend courses for the public', 'Exhibitions and fashion shows', 'Studio rental and shoots', 'Design services for small businesses', 'Corporate design-thinking workshops'],
    partners: 'brands, small businesses, creators and corporates' },
  { key: 'architecture', label: 'architecture college', test: (n, c) => /architect/i.test(n + ' ' + c),
    hook: 'Studios full of skill, empty on Sundays.',
    idle: 'studios, the model workshop and exhibition space on evenings, weekends and in the breaks',
    opps: ['Weekend design and sketching courses', 'Design exhibitions and pop-ups', 'Photo, film and ad shoots in your studios', 'Studio and workshop rental for designers', 'Corporate design-thinking workshops'],
    partners: 'designers, brands, production houses and corporates' },
  { key: 'law', label: 'law college', test: (n, c) => /\blaw\b|legal/i.test(n + ' ' + c),
    hook: 'Your moot court can hold more than mock trials.',
    idle: 'the moot court hall, classrooms and auditorium on evenings and weekends',
    opps: ['Judiciary and CLAT coaching batches', 'Legal-awareness workshops for businesses and startups', 'Conferences and seminars', 'Exam-centre bookings', 'Mediation and arbitration sessions'],
    partners: 'coaching institutes, law firms, startups and exam bodies' },
  { key: 'engineering', label: 'engineering college', test: (n, c) => /engineering/i.test(c) || /engineering|institute of technology|technolog/i.test(n),
    hook: 'Your labs and halls are built for more than one shift.',
    idle: 'computer labs, seminar halls, the auditorium and grounds on evenings, weekends and in the semester breaks',
    opps: ['Online-exam centre bookings in your computer labs', 'Corporate training and certification courses', 'Hackathons, tech events and conferences', 'Weekend coding and robotics courses for school students', 'Sports academies on your ground'],
    partners: 'exam bodies, tech companies, training companies and sports academies' },
  { key: 'university', label: 'university', test: (n) => /university/i.test(n),
    hook: 'Weekends locked. Weekends booked.',
    idle: 'auditoriums, halls, grounds and hostels on weekends and in the vacations',
    opps: ['Conferences and corporate events', 'Exam-centre bookings', 'Sports academies and tournaments', 'Cultural events and exhibitions', 'Film and ad shoots'],
    partners: 'event managers, corporates, exam bodies and sports academies' },
  { key: 'business', label: 'management college', test: (n) => /management|business|\bmba\b|b-school/i.test(n),
    hook: 'A campus built for business, empty on weekends.',
    idle: 'the auditorium and classrooms on evenings and weekends',
    opps: ['Executive education programmes', 'Startup events and pitch days', 'Corporate training', 'Conferences and seminars', 'Placement and career fairs'],
    partners: 'corporates, startups, training companies and event managers' },
  { key: 'pu', label: 'PU college', test: (n) => /\bp\.?u\.?\b|pre[- ]university/i.test(n),
    hook: 'Classrooms that rest on Sundays.',
    idle: 'classrooms and grounds on evenings and weekends',
    opps: ['Entrance-exam coaching', 'Weekend skill courses', 'Exam-centre bookings', 'Sports coaching', 'Career fairs'],
    partners: 'coaching institutes, exam bodies and coaches' },
  { key: 'school', label: 'school', test: (n) => /school|vidyalaya|vidya mandir/i.test(n),
    hook: 'School ends at 3:30. Your campus doesn\'t have to.',
    idle: 'classrooms, the hall, ground and terrace after 3:30 pm, on weekends and in the holidays',
    opps: ['Evening coaching and skill classes', 'Sports academies on your ground', 'Weekend events and exhibitions', 'Summer camps', 'Exam-centre bookings'],
    partners: 'coaching institutes, coaches, event managers and exam bodies' },
  { key: 'academy', label: 'academy / coaching centre', test: (n) => /academy|coaching|classes|tuition|training cent/i.test(n),
    hook: 'Classrooms empty between batches.',
    idle: 'classrooms between your batches and on the days you do not teach',
    opps: ['Rent slots to other courses', 'Weekend workshops', 'Online test series', 'Study-material sales', 'Hostel and PG tie-ups'],
    partners: 'course creators, publishers, trainers and PGs' },
  { key: 'college', label: 'degree college', test: () => true,
    hook: 'Classes end at 4. Your campus doesn\'t have to.',
    idle: 'classrooms, the auditorium and grounds after 4 pm, on Sundays and in the vacations',
    opps: ['Evening skill and certification courses', 'Competitive-exam and language coaching', 'Exam-centre bookings for online and competitive exams', 'Weekend events, fests and exhibitions', 'Sports academies on your ground'],
    partners: 'training companies, coaching institutes, exam bodies, event managers and sports academies' },
];
const kindOf = (name, category = '') => KINDS.find((k) => k.test(String(name), String(category)));
const KIND_BY_KEY = Object.fromEntries(KINDS.map((k) => [k.key, k]));

// ── WhatsApp first message (lists with mobile numbers)
const SEGMENTS = {
  institution: {
    label: 'Institutions',
    source: 'PMB outreach – institutions',
    template: 'pmb_institution_intro_v1',
    fallbackName: 'Sir/Madam',
    text:
      'Hello {{name}},\n\n' +
      'Greetings from PartnerMyBusiness.ai, Bengaluru.\n\n' +
      'Your classrooms, halls, labs and grounds sit idle outside your teaching hours: evenings, weekends and holidays, or the daytime if you teach in the evening. That space can earn for you every month, without changing how you run.\n\n' +
      'What institutions host with us: skill and certification courses, coaching batches, corporate trainings, exam-centre bookings, events and exhibitions, sports academies and film shoots. You approve every partner and every booking.\n\n' +
      'We bring the partners, run the marketing and handle the payments, with a live revenue dashboard. No investment from your side: you keep 75% of what you earn, our share is 25%.\n\n' +
      'Reply YES to see what your campus could earn, or STOP if you would rather not hear from us.',
  },
};
const TEMPLATES = Object.values(SEGMENTS).map((s) => ({
  name: s.template, language: 'en', category: 'marketing', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Green Valley College' }, text: s.text }],
}));

function settings() {
  const o = (db.settings.outreach ||= {});
  const def = { autopilot: false, segments: ['institution'], dailyCap: 50, startHour: 10, endHour: 18, gapSec: 120 };
  for (const [k, v] of Object.entries(def)) if (o[k] === undefined) o[k] = v;
  if ((o.segments || []).includes('school')) o.segments = ['institution'];
  o.email ||= { on: false, dailyCap: 40, startHour: 10, endHour: 18 };
  return o;
}
const isOutreach = (l) => Boolean(l && l.brand === 'pmb' && SEGMENTS[l.segment]);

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

// ── email prospects (keyed by email; no phone yet)
const prospects = () => (db.prospects ||= {});
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;
const SKIP_ROLE = /placement|career|\bhr\b|\binterns?(hips?)?\b|\bjobs?\b|resume/i;
const roleRank = (email, label) => {
  const s = `${String(email).split('@')[0]} ${label}`.toLowerCase();
  if (/principal/.test(s)) return 0;
  if (/director|dean|manager|secretary|correspondent|chairman/.test(s)) return 1;
  if (/office|info|contact|enquir|college|^[a-z]+$/.test(s)) return 2;
  if (/admission/.test(s)) return 3;
  if (/registrar/.test(s)) return 4;
  return 5;
};
// "Surana College – Peenya Admissions" -> base "Surana College – Peenya", role words dropped
const ROLE_WORDS = /\s*[–-]\s*(?:(?:main\s+)?(?:admissions?|principal(?:\s+office)?|placements?(?:\s+(?:officer|head|assistant))?|office|registrar|alternate|manager|careers|general enquiry|enquiry|placement officer)\s*)$/i;
const cleanName = (n) => String(n || '').replace(/\s*\((?:[^)]*(?:verification|verify|status)[^)]*)\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();
const TRAIL_ROLE = /\s+(?:admissions?|principal(?:\s+office)?|office|registrar|alternate|careers|placements?)$/i;
const baseName = (n) => cleanName(n).replace(ROLE_WORDS, '').replace(TRAIL_ROLE, '').trim();
// the same campus written two ways ("… South End Campus" / "… South End Admissions") gets one key
const keyOf = (n) => baseName(n).toLowerCase().replace(/\b(campus|main|admissions?|principal|office|registrar|alternate|manager|careers|enquiry|general)\b/g, '').replace(/[^a-z0-9]/g, '');
const refOf = (email) => 'PMB-' + crypto.createHash('sha1').update(String(email).toLowerCase()).digest('hex').slice(0, 6).toUpperCase();

// The sheet has several tables, each with its own header row ("Institution Name" …): every header row sets the columns
function importProspects(csvText) {
  const rows = parse(String(csvText || ''), { relax_column_count: true, bom: true, skip_empty_lines: false });
  const res = { added: 0, updated: 0, noEmail: 0, skippedRole: 0, duplicates: 0 };
  let col = null;
  const best = new Map(); // institution base name -> row
  for (const r of rows) {
    const cells = r.map((c) => String(c ?? '').trim());
    if (cells.some((c) => /^institution\s*name$/i.test(c))) {
      const f = (re) => cells.findIndex((c) => re.test(c));
      col = { name: f(/^institution\s*name$/i), cat: f(/^category$/i), area: f(/area|location/i), email: f(/e-?mail|gmail/i), notes: f(/^notes$|remarks|verification/i) };
      continue;
    }
    if (!col || !cells.some(Boolean)) continue;
    const g = (k) => (col[k] >= 0 ? cells[col[k]] || '' : '');
    const label = cleanName(g('name'));
    if (!label) continue;
    const email = g('email').toLowerCase();
    if (!EMAIL.test(email)) { res.noEmail++; continue; }
    if (SKIP_ROLE.test(label) || SKIP_ROLE.test(email.split('@')[0])) { res.skippedRole++; continue; } // placement / HR contacts: for the student outreach
    const base = baseName(label);
    const row = { name: base, label, email, category: g('cat'), area: g('area'), rank: roleRank(email, label) };
    const prev = best.get(keyOf(label));
    if (prev) { res.duplicates++; if (row.rank < prev.rank) best.set(keyOf(label), { ...row, name: row.name.length <= prev.name.length ? row.name : prev.name, category: row.category || prev.category, area: row.area || prev.area }); }
    else best.set(keyOf(label), row);
  }
  const P = prospects();
  for (const row of best.values()) {
    if (Object.values(P).some((p) => p.email !== row.email && p.name && keyOf(p.name) === keyOf(row.name))) { res.duplicates++; continue; }
    const k = kindOf(row.name, row.category);
    const p = P[row.email];
    if (p) { Object.assign(p, { name: row.name, category: row.category || p.category, area: row.area || p.area, kind: k.key }); res.updated++; }
    else { P[row.email] = { email: row.email, name: row.name, category: row.category, area: row.area, kind: k.key, ref: refOf(row.email), state: 'new', addedAt: now() }; res.added++; }
  }
  save();
  return res;
}

const unsubSig = (email) => crypto.createHmac('sha256', String(process.env.JWT_SECRET || 'hub')).update('unsub:' + String(email).toLowerCase()).digest('hex').slice(0, 24);
const unsubLink = (email) => `${hubUrl()}/api/outreach/unsubscribe?e=${encodeURIComponent(email)}&s=${unsubSig(email)}`;

function emailFor(p) {
  const k = KIND_BY_KEY[p.kind] || kindOf(p.name, p.category);
  const where = p.area ? ` in ${p.area}` : '';
  const wa = `https://wa.me/${PMB_WA}?text=${encodeURIComponent(`Hi, this is ${p.name}. Please share the feasibility report for our campus. (Ref ${p.ref})`)}`;
  const subject = `New income from ${p.name}'s campus – PartnerMyBusiness.ai`;
  const text = [
    `Dear ${p.name} Team,`,
    'Greetings from PartnerMyBusiness.ai, Bengaluru!',
    'PartnerMyBusiness.ai helps institutions and businesses earn more from what they already have – idle hours, space and reach. We bring the right partners, set up a clear agreement, run the marketing, and track every rupee on a live dashboard.',
    `For ${p.name}${where}, the opportunity is clear – "${k.hook}" What sits idle today (${k.idle}) can become a steady new income stream, without touching your teaching schedule.`,
    'Opportunities we see:\n' + k.opps.map((o) => `• ${o}`).join('\n'),
    'How we work:\n' + [
      'We assess your idle hours and spaces',
      `We bring the right partners – ${k.partners}`,
      'One clear agreement; you approve every partner and every booking',
      'Payments through Razorpay, with a live revenue dashboard',
      'Your space is used as it is – no investment or setup from your side',
    ].map((x) => `• ${x}`).join('\n'),
    'The money: whatever your campus earns through us, 75% is yours and our share is 25%. A first pilot can go live in 2–4 weeks.',
    `We would be glad to prepare a feasibility report for ${p.name}. Simply reply to this email, or message us on WhatsApp at ${PMB_PHONE}:\n${wa}`,
    'Warm regards,\nTeam PartnerMyBusiness.ai\nwww.partnermybusiness.ai | ' + PMB_PHONE,
    `If you would rather not receive emails from us: ${unsubLink(p.email)}`,
  ].join('\n\n');
  return { subject, text, kind: k.label };
}

function unsubscribe(email, sig) {
  const e = String(email || '').toLowerCase();
  if (!e || sig !== unsubSig(e)) return false;
  const p = prospects()[e];
  if (p) { p.state = 'unsubscribed'; p.unsubAt = now(); }
  else prospects()[e] = { email: e, name: '', state: 'unsubscribed', unsubAt: now(), ref: refOf(e) };
  save();
  return true;
}

// one email per tick, within the hours and the daily limit (the PMB mailbox's own limits are low – keep it gentle)
let nextEmailAt = 0, emailFails = 0;
async function emailTick(sendMail) {
  const e = settings().email;
  if (!e.on || Date.now() < nextEmailAt) return;
  const h = new Date().getHours();
  if (h < e.startHour || h >= e.endHour) return;
  const today = new Date().toISOString().slice(0, 10);
  if (db.emailedToday?.date !== today) db.emailedToday = { date: today, count: 0 };
  if (db.emailedToday.count >= e.dailyCap) return;
  const p = Object.values(prospects()).find((x) => x.state === 'new');
  if (!p) { db.outreachEmailStatus = 'every institution on the list has been emailed – new uploads go out automatically'; return; }
  nextEmailAt = Date.now() + Math.max(60, Math.floor(((e.endHour - e.startHour) * 3600) / e.dailyCap)) * 1000;
  const m = emailFor(p);
  try {
    await sendMail(p.email, m.subject, m.text, { brand: 'pmb', fromName: 'PartnerMyBusiness.ai' });
    Object.assign(p, { state: 'emailed', emailedAt: now() });
    db.emailedToday.count++;
    emailFails = 0;
    db.outreachEmailStatus = `sending – up to ${e.dailyCap} a day (${e.startHour}:00–${e.endHour}:00)`;
  } catch (err) {
    Object.assign(p, { state: 'failed', error: String(err.message).slice(0, 200) });
    if (++emailFails >= 3) { e.on = false; db.outreachEmailStatus = `paused after 3 failed emails: ${err.message}`; }
  }
  save();
}

// a WhatsApp that carries a reference from our email: link the chat to that institution
function linkReply(lead, text) {
  const m = String(text || '').match(/\bPMB-([0-9A-F]{6})\b/i);
  if (!m || !lead) return null;
  const p = Object.values(prospects()).find((x) => x.ref === 'PMB-' + m[1].toUpperCase());
  if (!p) return null;
  // the chat is with the institution: its name on the lead, the person's WhatsApp name kept as the contact
  if (lead.name && lead.name !== p.name && !lead.contactName) lead.contactName = lead.name;
  lead.name = p.name;
  if (!lead.email) lead.email = p.email;
  if (!lead.area && p.area) lead.area = p.area;
  Object.assign(lead, { segment: 'institution', kind: p.kind, category: p.category || '' });
  if (!lead.brandLocked) lead.brand = 'pmb';
  if (!lead.source || lead.source === 'WhatsApp') lead.source = 'PMB outreach – institutions (email)';
  if (p.state !== 'unsubscribed') Object.assign(p, { state: 'replied', repliedAt: now(), phone: lead.phone });
  save();
  return p;
}

function stats() {
  const wa = {};
  for (const k of Object.keys(SEGMENTS)) wa[k] = { leads: 0, queued: 0, sent: 0, replied: 0, failed: 0, optedOut: 0, potential: 0, signed: 0 };
  for (const l of Object.values(db.leads)) {
    if (l.brand !== 'pmb' || !wa[l.segment]) continue;
    const c = wa[l.segment];
    c.leads++;
    const st = l.campaign?.state;
    if (st === 'queued') c.queued++;
    if (['sent', 'replied'].includes(st)) c.sent++;
    if (st === 'replied' || l.lastInboundAt) c.replied++;
    if (st === 'failed') c.failed++;
    if (l.optedOut) c.optedOut++;
    if (l.potential === true || l.agreedAt) c.potential++;
    if (l.ctaSignedAt) c.signed++;
  }
  const em = { total: 0, new: 0, emailed: 0, replied: 0, unsubscribed: 0, failed: 0, kinds: {} };
  for (const p of Object.values(prospects())) {
    em.total++;
    em[p.state] = (em[p.state] || 0) + 1;
    if (p.kind) em.kinds[KIND_BY_KEY[p.kind]?.label || p.kind] = (em.kinds[KIND_BY_KEY[p.kind]?.label || p.kind] || 0) + 1;
  }
  return { whatsapp: wa, email: em };
}

// WhatsApp autopilot: once the template is approved, queue every new lead of the switched-on segments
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

const OPT_OUT = /^\s*(stop|unsubscribe|not interested|no thanks|not now|remove me)[\s.!]*$/i;

module.exports = { KINDS, kindOf, SEGMENTS, TEMPLATES, settings, isOutreach, firstMessage, templateStatus, createTemplates, stats, autopilotTick, OPT_OUT,
  importProspects, emailFor, emailTick, unsubscribe, linkReply, prospects, refOf };
