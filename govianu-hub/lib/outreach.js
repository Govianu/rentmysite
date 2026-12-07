// PartnerMyBusiness first approach on WhatsApp, from the PMB number, to lists we upload: academies and
// institutions (abacus, chess, dance, martial arts, spoken English, yoga & fitness, colleges …).
// Each kind gets its own first message, written for how it runs (an academy is full after school and on weekends
// and empty in the mornings; an evening college is free in the daytime). Money: no investment or site readiness
// from them; whatever they earn through us, PMB takes 25%. When they reply, the AI takes over (lib/ai.js).
const { parse } = require('csv-parse/sync');
const { db, save, normPhone } = require('./store');
const myop = require('./myop');

const MONEY = 'Nothing to invest: partners bring their own equipment and stock, you approve every partner, booking and timing, and we handle the bookings and payments. Whatever you earn through us, 75% is yours and our share is 25%.';
const CLOSE = 'Reply YES and we will send you a free plan for your space, or STOP if you would rather not hear from us.';
// v2 (the host pitch): the hours their space sits empty, then everything that space could earn from, then the money
const opener = (hook, uses) => `Hello {{name}},\n\nGreetings from PartnerMyBusiness.ai, Bengaluru. We came across {{centre}} in {{area}}.\n\n${hook} You already pay rent for those hours.\n\nWe partner with you to make that space earn: ${uses}\n\n${MONEY}\n\n${CLOSE}`;

// how each kind runs and what fits it; the first match on category + name wins
const KINDS = [
  { key: 'abacus', label: 'Abacus & Vedic Maths', test: (t) => /abacus|vedic/i.test(t), template: 'pmb_abacus_intro_v2',
    runs: 'kids\' batches after school and on weekends; the classroom is often empty in the mornings and early afternoons',
    text: opener('Your centre is full after school and on weekends, but the classroom is often empty in the mornings and early afternoons.', 'tuition, coding, art and language batches by vetted teachers, parent and teacher workshops, interviews and training sessions for companies, day bookings as a quiet office or meeting room, and small events and exams.') },
  { key: 'chess', label: 'Chess academies', test: (t) => /chess/i.test(t), template: 'pmb_chess_intro_v2',
    runs: 'classes in the evenings and on weekends; the hall is often free in the daytime',
    text: opener('Your academy is busy in the evenings and on weekends, but the hall is often empty in the daytime.', 'tuition, coding, art and language batches by vetted teachers, meetings, interviews and training sessions for companies, day bookings as a shared office, board-game and hobby clubs, and tournaments and small events.') },
  { key: 'dance', label: 'Dance', test: (t) => /dance|bharatanatyam|kathak|kuchipudi|odissi|hip.?hop|salsa|ballet/i.test(t) && !/zumba|fitness/i.test(t), template: 'pmb_dance_intro_v2',
    runs: 'classes in the evenings and on weekends; the studio floor is often empty in the mornings',
    text: opener('Your studio is full in the evenings and on weekends, but the floor is often empty in the mornings and afternoons.', 'fitness, Zumba and aerobics batches by vetted trainers, rehearsals for weddings, sangeet and stage shows, photo, video and reel shoots, auditions and workshops, and birthday parties and small events.') },
  { key: 'martial', label: 'Karate & martial arts', test: (t) => /karate|martial|taekwondo|jiu|judo|kung fu|kickbox|self.?defen[cs]e|mma/i.test(t), template: 'pmb_martial_intro_v2',
    runs: 'classes in the evenings and on weekends, often in school halls, grounds or apartments',
    text: opener('Your dojo is full in the evenings and on weekends, but the hall sits empty most mornings and afternoons.', 'yoga, fitness and kids\' activity batches by vetted trainers, corporate team-building and self-defence workshops, birthday parties and small community events, photo and video shoots, and day bookings for meetings, interviews and trainings.') },
  { key: 'spoken', label: 'Spoken English & public speaking', test: (t) => /spoken|english|speaking|ielts|toastmaster|soft skill|personality|communication/i.test(t), template: 'pmb_spoken_intro_v2',
    runs: 'batches peak in the evenings and on weekends; classrooms are often free in the daytime',
    text: opener('Your classes peak in the evenings and on weekends, but the classroom is often empty in the daytime.', 'tuition, exam-coaching and language batches by vetted teachers, corporate trainings, interviews and recruitment drives, day bookings as a meeting room or shared office, and online-exam and assessment sessions.') },
  { key: 'yoga', label: 'Yoga & fitness', test: (t) => /yoga|fitness|gym|zumba|crossfit|functional|pilates|aerobic|wellness/i.test(t), template: 'pmb_yoga_intro_v2',
    runs: 'busy early mornings and evenings; often empty from late morning to afternoon',
    text: opener('Your studio is busy early in the morning and in the evening, but often empty from late morning to the afternoon.', 'physio, Zumba, prenatal and senior-fitness sessions by vetted partners, corporate wellness sessions and offsites, workshops, talks and small events, photo and video shoots, and day bookings for meetings and trainings.') },
  // colleges and other institutions (generic first message, the AI tailors the rest)
  { key: 'evening', label: 'Evening colleges', test: (t) => /evening college/i.test(t), template: 'pmb_institution_intro_v2', runs: 'classes in the evening; the campus is free in the mornings and daytime and on Sundays' },
  { key: 'engineering', label: 'Engineering colleges', test: (t) => /engineering|institute of technology/i.test(t), template: 'pmb_institution_intro_v2', runs: 'labs, seminar halls and grounds free on evenings, weekends and semester breaks' },
  { key: 'law', label: 'Law colleges', test: (t) => /\blaw\b|legal/i.test(t), template: 'pmb_institution_intro_v2', runs: 'moot court and auditorium free on evenings and weekends' },
  { key: 'business', label: 'Management colleges & B-schools', test: (t) => /\bmba\b|pgdm|business school|b-school|management/i.test(t), template: 'pmb_institution_intro_v2', runs: 'auditorium and classrooms free on evenings and weekends' },
  { key: 'school', label: 'Schools', test: (t) => /\bschool\b|vidyalaya/i.test(t), template: 'pmb_institution_intro_v2', runs: 'campus free after 3:30 pm, on weekends and in the holidays' },
  { key: 'college', label: 'Colleges & institutions', test: () => true, template: 'pmb_institution_intro_v2', runs: 'campus free after classes, on Sundays and in the vacations' },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));
const kindOf = (text) => KINDS.find((k) => k.test(String(text || '')));

const GENERIC = {
  template: 'pmb_institution_intro_v2',
  text:
    'Hello {{name}},\n\n' +
    'Greetings from PartnerMyBusiness.ai, Bengaluru. We came across {{centre}} in {{area}}.\n\n' +
    'Your classrooms, halls, labs and grounds sit empty outside teaching hours: evenings, weekends and holidays, or the daytime if you teach in the evening.\n\n' +
    'We partner with you to make that space earn: courses and coaching batches, corporate trainings and offsites, recruitment drives and exam-centre bookings, conferences, events and exhibitions, sports academies and tournaments, and film and ad shoots.\n\n' +
    `${MONEY}\n\n${CLOSE}`,
};
const templateOf = (kind) => (KIND[kind]?.text ? { template: KIND[kind].template, text: KIND[kind].text } : GENERIC);
const TEMPLATES = [...KINDS.filter((k) => k.text).map((k) => ({ template: k.template, text: k.text })), GENERIC].map((t) => ({
  name: t.template, language: 'en', category: 'marketing', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Priya', centre: 'Bright Minds Academy', area: 'Jayanagar' }, text: t.text }],
}));

function settings() {
  const o = (db.settings.outreach ||= {});
  const def = { autopilot: false, dailyCap: 50, startHour: 10, endHour: 18, gapSec: 120 };
  for (const [k, v] of Object.entries(def)) if (o[k] === undefined) o[k] = v;
  return o;
}
const isOutreach = (l) => Boolean(l && l.brand === 'pmb' && l.segment === 'institution');

// "Vishal / Mukesh" -> "Vishal"; names that are not a person ("-", "Not listed") -> Sir/Madam
const personName = (s) => {
  const n = String(s || '').split(/[\/,&]| and /i)[0].replace(/\(.*?\)/g, '').trim();
  return !n || /not (listed|named|found)|^-+$|^n\/?a$|reviews/i.test(n) ? '' : n.slice(0, 40);
};
function firstMessage(lead) {
  const t = templateOf(lead.kind);
  const vars = { name: personName(lead.contactName) || 'Sir/Madam', centre: String(lead.name || 'your centre').slice(0, 70), area: String(lead.area || 'Bengaluru').slice(0, 40) };
  return { template: t.template, body: vars, text: t.text.replace('{{name}}', vars.name).replace(/\{\{centre\}\}/g, vars.centre).replace('{{area}}', vars.area) };
}

const cache = { at: 0, list: [] };
// the last known status (no network): the send loop checks it every second
const approvedNow = (lead) => myop.DRY_RUN || cache.list.find((x) => x.name === templateOf(lead.kind).template)?.status === 'approved';
async function templateStatus() {
  if (Date.now() - cache.at > 10 * 60_000) {
    cache.list = await myop.listTemplates('pmb').catch(() => cache.list);
    cache.at = Date.now();
  }
  const out = {};
  for (const t of TEMPLATES) out[t.name] = cache.list.find((x) => x.name === t.name)?.status || 'not created';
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

// ── import a list (.xlsx as it is, or CSV): finds the header row, reads each centre and what we know about it
const COL = {
  leadId: /^lead\s*id$/i, phone: /phone|mobile|contact\s*number/i, area: /^area$|locality/i, address: /address/i,
  person: /coach|guru|trainer|founder|faculty|centre head|principal|contact person/i, category: /^category$|^programs?$/i, styles: /styles/i,
  chain: /chain|brand/i, rating: /^rating$/i, reviews: /reviews/i, remarks: /^remarks$|^notes$/i, email: /^e-?mail$/i, size: /^size$/i,
  students: /student (segment|strength)/i,
};
const NAME_HEAD = (h) => /name|academy|school|institute|studio|centre|center|professional|institution/i.test(h) && !/coach|guru|trainer|founder|faculty|head|reviews|lead id|chain|brand/i.test(h);

function importList(input, fileName = '') {
  const isZip = Buffer.isBuffer(input) && input[0] === 0x50 && input[1] === 0x4b;
  const rows = isZip ? require('./xlsx').readXlsx(input) : parse(String(input || ''), { relax_column_count: true, bom: true });
  const hi = rows.findIndex((r) => r.some((c) => COL.phone.test(String(c))) && r.some((c) => NAME_HEAD(String(c))) && r.filter((c) => String(c).trim()).length >= 3);
  if (hi < 0) throw new Error('Could not find the header row (it needs a name column and a Phone / Mobile column)');
  const head = rows[hi].map((h) => String(h).trim());
  const title = rows.slice(0, hi).map((r) => r.join(' ')).join(' ') + ' ' + fileName;
  const col = { name: head.findIndex(NAME_HEAD) };
  for (const [k, re] of Object.entries(COL)) col[k] = head.findIndex((h) => re.test(h) && !(k === 'person' && NAME_HEAD(h)));
  const listKind = kindOf(title.replace(/partnermybusiness\.ai/i, '')) || null;
  const res = { added: 0, updated: 0, noPhone: 0, duplicates: 0, otherBrand: 0, list: '', kinds: {} };
  for (const r of rows.slice(hi + 1)) {
    const g = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    const name = g('name');
    if (!name || /^s\.?\s*no/i.test(name)) continue;
    const phone = normPhone(g('phone'));
    if (!phone) { res.noPhone++; continue; }
    const kind = (kindOf(`${g('category')} ${g('styles')} ${name}`) || {}).key;
    // the list says what it is ("PMB_Karate_Professionals…"): that wins; otherwise the row's own category
    const k = listKind?.text ? listKind.key : kind;
    const label = KIND[k]?.label || 'Institutions';
    res.list = res.list || (listKind?.label || label);
    const existing = db.leads[phone];
    if (existing && existing.brand !== 'pmb') { res.otherBrand++; continue; } // already a RentMySite contact: left there
    if (existing && existing.segment === 'institution' && existing.sheetLeadId && existing.sheetLeadId !== g('leadId')) {
      // a chain with one number for several branches: one message, the other branches noted
      if (!String(existing.remarks || '').includes(name)) existing.remarks = `${existing.remarks || ''} · also: ${name}${g('area') ? ' (' + g('area') + ')' : ''}`.slice(0, 900);
      res.duplicates++;
      continue;
    }
    const facts = [
      g('category') && g('category') + (g('styles') && g('styles') !== g('category') ? ` (${g('styles')})` : ''),
      g('chain') && !/^independent$/i.test(g('chain')) ? `chain: ${g('chain')}` : '',
      g('size') ? `size: ${g('size')}` : '',
      g('reviews') || g('rating') ? `Google: ${g('reviews') ? g('reviews') + ' reviews' : ''}${g('rating') ? ' ' + g('rating') + '★' : ''}` : '',
      g('students') ? `students: ${g('students')}` : '',
      g('person') ? `contact: ${g('person')}` : '',
      g('address') ? `address: ${g('address')}` : '',
      g('remarks') ? `note: ${g('remarks')}` : '',
    ].filter(Boolean).join(' · ');
    const lead = existing || require('./leads').upsertLead(phone, {}, { brand: 'pmb' }).lead;
    Object.assign(lead, {
      name, area: g('area') || lead.area || '', address: g('address'), contactName: g('person'), category: g('category') + (g('styles') ? ` / ${g('styles')}` : ''),
      kind: k, segment: 'institution', sheetLeadId: g('leadId'), source: `PMB outreach – ${label}`, remarks: facts.slice(0, 900),
    });
    if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(g('email')) && !lead.email) lead.email = g('email');
    if (!existing) require('./leads').autoAssign(lead);
    res.kinds[label] = (res.kinds[label] || 0) + 1;
    existing ? res.updated++ : res.added++;
  }
  save();
  return res;
}

function stats() {
  const out = {};
  for (const l of Object.values(db.leads)) {
    if (!isOutreach(l)) continue;
    const label = KIND[l.kind]?.label || 'Institutions';
    const c = (out[label] ||= { kind: l.kind, template: templateOf(l.kind).template, leads: 0, queued: 0, sent: 0, replied: 0, failed: 0, optedOut: 0, potential: 0, signed: 0 });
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
  return out;
}

// once a list's template is approved, queue its centres (lists uploaded later are picked up too)
async function autopilotTick(skipReason) {
  const o = settings();
  if (!o.autopilot) return;
  if (db.outreachPausedReason) return void (db.outreachStatus = `paused: ${db.outreachPausedReason}`);
  const status = await templateStatus();
  const ok = (l) => myop.DRY_RUN || status[templateOf(l.kind).template] === 'approved';
  let n = 0;
  const waiting = new Set();
  for (const l of Object.values(db.leads)) {
    if (!isOutreach(l) || (l.campaign?.state || 'none') !== 'none' || l.optedOut || skipReason(l)) continue;
    if (!ok(l)) { waiting.add(templateOf(l.kind).template); continue; }
    l.campaign = { state: 'queued' };
    n++;
  }
  const inQueue = Object.values(db.leads).filter((l) => isOutreach(l) && l.campaign?.state === 'queued');
  for (const l of inQueue) if (!ok(l)) waiting.add(templateOf(l.kind).template);
  const queued = inQueue.filter(ok).length;
  db.outreachRunning = inQueue.length > 0;
  db.outreachStatus = [queued ? `sending – ${queued} in the queue, up to ${o.dailyCap} a day (${o.startHour}:00–${o.endHour}:00)` : '',
    waiting.size ? `waiting for Meta to approve: ${[...waiting].join(', ')}` : '', !queued && !waiting.size ? 'everyone on the lists has been messaged – new uploads are picked up automatically' : '']
    .filter(Boolean).join(' · ');
  if (n) console.log(`[outreach] queued ${n} PMB leads`);
  save();
}

const OPT_OUT = /^\s*(stop|unsubscribe|not interested|no thanks|not now|remove me)[\s.!]*$/i;

module.exports = { approvedNow, KINDS, KIND, kindOf, TEMPLATES, templateOf, settings, isOutreach, firstMessage, templateStatus, createTemplates, importList, stats, autopilotTick, OPT_OUT, personName };
