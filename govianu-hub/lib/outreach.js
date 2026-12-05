// PartnerMyBusiness first approach on WhatsApp, from the PMB number, to lists we upload: academies and
// institutions (abacus, chess, dance, martial arts, spoken English, yoga & fitness, colleges …).
// Each kind gets its own first message, written for how it runs (an academy is full after school and on weekends
// and empty in the mornings; an evening college is free in the daytime). Money: no investment or site readiness
// from them; whatever they earn through us, PMB takes 25%. When they reply, the AI takes over (lib/ai.js).
const { parse } = require('csv-parse/sync');
const { db, save, normPhone } = require('./store');
const myop = require('./myop');

const MONEY = 'No investment from your side: whatever you earn through us, 75% is yours and our share is 25%.';
const CLOSE = 'Reply YES to know more, or STOP if you would rather not hear from us.';
const opener = (body) => `Hello {{name}},\n\nGreetings from PartnerMyBusiness.ai, Bengaluru. We came across {{centre}} in {{area}}.\n\n${body}\n\nWe bring the partners and the students, and handle the payments. ${MONEY}\n\n${CLOSE}`;

// how each kind runs and what fits it; the first match on category + name wins
const KINDS = [
  { key: 'abacus', label: 'Abacus & Vedic Maths', test: (t) => /abacus|vedic/i.test(t), template: 'pmb_abacus_intro_v1',
    runs: 'kids\' batches after school and on weekends; the classroom is often empty in the mornings and early afternoons',
    text: opener('Abacus centres are full after school and on weekends, but the classroom is often empty in the mornings and early afternoons. We help centres like yours earn more from those hours and reach new students: abacus and Vedic maths programmes in partner schools and apartments, summer camps, parent workshops, and other trainers using your room in the mornings.') },
  { key: 'chess', label: 'Chess academies', test: (t) => /chess/i.test(t), template: 'pmb_chess_intro_v1',
    runs: 'classes in the evenings and on weekends; the hall is often free in the daytime',
    text: opener('Chess academies are busy in the evenings and on weekends, and the hall is often free in the daytime. We help academies like yours earn more and find new students: chess programmes in partner schools and apartments, rated and open tournaments in partner halls, summer camps, corporate chess events, and other trainers using your space in the daytime.') },
  { key: 'dance', label: 'Dance', test: (t) => /dance|bharatanatyam|kathak|kuchipudi|odissi|hip.?hop|salsa|ballet/i.test(t) && !/zumba|fitness/i.test(t), template: 'pmb_dance_intro_v1',
    runs: 'classes in the evenings and on weekends; the studio floor is often empty in the mornings',
    text: opener('Dance studios are busy in the evenings and on weekends, and the floor is often empty in the mornings. We help studios like yours earn more: wedding and sangeet choreography through event managers, performances at events, workshops in partner schools and corporates, summer camps, and fitness or Zumba batches using your studio in the mornings.') },
  { key: 'martial', label: 'Karate & martial arts', test: (t) => /karate|martial|taekwondo|jiu|judo|kung fu|kickbox|self.?defen[cs]e|mma/i.test(t), template: 'pmb_martial_intro_v1',
    runs: 'classes in the evenings and on weekends, often in school halls, grounds or apartments',
    text: opener('Martial-arts classes run in the evenings and on weekends. We help academies like yours earn more and reach new students: self-defence workshops for corporates, colleges and women\'s groups, karate programmes in partner schools and apartments, belt gradings and tournaments in partner halls, and summer camps.') },
  { key: 'spoken', label: 'Spoken English & public speaking', test: (t) => /spoken|english|speaking|ielts|toastmaster|soft skill|personality|communication/i.test(t), template: 'pmb_spoken_intro_v1',
    runs: 'batches peak in the evenings and on weekends; classrooms are often free in the daytime',
    text: opener('Spoken English and soft-skills classes peak in the evenings and on weekends. We help institutes like yours earn more: corporate communication training, placement and interview preparation in partner colleges, weekend workshops, and other trainers using your classroom in the daytime.') },
  { key: 'yoga', label: 'Yoga & fitness', test: (t) => /yoga|fitness|gym|zumba|crossfit|functional|pilates|aerobic|wellness/i.test(t), template: 'pmb_yoga_intro_v1',
    runs: 'busy early mornings and evenings; often empty from late morning to afternoon',
    text: opener('Studios are busy early in the morning and in the evening, and often empty from late morning to afternoon. We help studios like yours earn more: corporate wellness programmes, classes in partner apartments and offices, weekend workshops and retreats, and dance, Zumba or physio partners using your studio in the quiet hours.') },
  // colleges and other institutions (generic first message, the AI tailors the rest)
  { key: 'evening', label: 'Evening colleges', test: (t) => /evening college/i.test(t), template: 'pmb_institution_intro_v1', runs: 'classes in the evening; the campus is free in the mornings and daytime and on Sundays' },
  { key: 'engineering', label: 'Engineering colleges', test: (t) => /engineering|institute of technology/i.test(t), template: 'pmb_institution_intro_v1', runs: 'labs, seminar halls and grounds free on evenings, weekends and semester breaks' },
  { key: 'law', label: 'Law colleges', test: (t) => /\blaw\b|legal/i.test(t), template: 'pmb_institution_intro_v1', runs: 'moot court and auditorium free on evenings and weekends' },
  { key: 'business', label: 'Management colleges & B-schools', test: (t) => /\bmba\b|pgdm|business school|b-school|management/i.test(t), template: 'pmb_institution_intro_v1', runs: 'auditorium and classrooms free on evenings and weekends' },
  { key: 'school', label: 'Schools', test: (t) => /\bschool\b|vidyalaya/i.test(t), template: 'pmb_institution_intro_v1', runs: 'campus free after 3:30 pm, on weekends and in the holidays' },
  { key: 'college', label: 'Colleges & institutions', test: () => true, template: 'pmb_institution_intro_v1', runs: 'campus free after classes, on Sundays and in the vacations' },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));
const kindOf = (text) => KINDS.find((k) => k.test(String(text || '')));

const GENERIC = {
  template: 'pmb_institution_intro_v1',
  text:
    'Hello {{name}},\n\n' +
    'Greetings from PartnerMyBusiness.ai, Bengaluru. We came across {{centre}} in {{area}}.\n\n' +
    'Your classrooms, halls, labs and grounds sit idle outside your teaching hours: evenings, weekends and holidays, or the daytime if you teach in the evening. That space can earn for you every month, without changing how you run: skill and certification courses, coaching batches, corporate trainings, exam-centre bookings, events and sports academies. You approve every partner and every booking.\n\n' +
    `We bring the partners and handle the payments. ${MONEY}\n\n${CLOSE}`,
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
  const queued = Object.values(db.leads).filter((l) => isOutreach(l) && l.campaign?.state === 'queued').length;
  db.outreachRunning = queued > 0;
  db.outreachStatus = [queued ? `sending – ${queued} in the queue, up to ${o.dailyCap} a day (${o.startHour}:00–${o.endHour}:00)` : '',
    waiting.size ? `waiting for Meta to approve: ${[...waiting].join(', ')}` : '', !queued && !waiting.size ? 'everyone on the lists has been messaged – new uploads are picked up automatically' : '']
    .filter(Boolean).join(' · ');
  if (n) console.log(`[outreach] queued ${n} PMB leads`);
  save();
}

const OPT_OUT = /^\s*(stop|unsubscribe|not interested|no thanks|not now|remove me)[\s.!]*$/i;

module.exports = { KINDS, KIND, kindOf, TEMPLATES, templateOf, settings, isOutreach, firstMessage, templateStatus, createTemplates, importList, stats, autopilotTick, OPT_OUT, personName };
