// PartnerMyBusiness: approaching SPACE SEEKERS on WhatsApp, from the PMB number – event managers, yoga and fitness
// trainers, dance, martial arts, music, kids' classes, tuition, workshops, corporate offsites and trainings, sports
// coaches (the "All Space Seekers" sheet). The first message is informal and only asks about what they do ("what
// kind of events do you plan?") – no pitch. When they reply, the assistant builds up the conversation, learns what
// they need and – once they are interested – asks them to sign up (the "Need a space" form makes their free
// dashboard) and sign the CTA there. They become potential when they sign the CTA; then the team shares pictures
// of the spaces. Sending shares the PMB stream with the institution
// outreach (lib/outreach.js: same number, same daily limit and hours), on its own on/off switch.
const { parse } = require('csv-parse/sync');
const { db, save, normPhone, now, logActivity } = require('./store');
const myop = require('./myop');

const FORM_URL = 'https://partnermybusiness.ai/find';   // the sign-up pop-up opens with #request (old /need-space links redirect here)
// what each kind is looking for ({{need}}), the options we can offer ({{options}}), and the word that pre-picks the
// form's "What do you need the space for?" (formNeed)
const KINDS = [
  { key: 'events', label: 'Event managers & planners', test: (s) => /event|wedding|party|exhibition|flea|pop.?up|decorat|entertain/i.test(s),
    need: 'venues for your client events', options: 'banquet halls, lawns, apartment clubhouses, rooftops and terraces, resorts and farmhouses', formNeed: 'event',
    ask: "what kind of events do you mostly plan – weddings, birthdays, corporate events or something else? And roughly how many guests on a typical one?" },
  { key: 'corporate', label: 'Corporate offsites, trainings & wellness', test: (s) => /corporate|team.?building|offsite|soft.?skill/i.test(s),
    need: 'spaces for corporate trainings, offsites or team events', options: 'training rooms and conference halls by the day, resorts and farmhouses for offsites, turfs, terraces and halls', formNeed: 'corporate',
    ask: "what kind of team events or trainings do you usually run – offsites, workshops, team outings? And for how many people?" },
  { key: 'yoga', label: 'Yoga & fitness', test: (s) => /yoga|fitness|gym|wellness|life coach|pilates/i.test(s),
    need: 'a space for your yoga or fitness batches', options: 'apartment clubhouses, halls, terraces and studios that are free in the mornings and evenings', formNeed: 'yoga',
    ask: "what kind of batches do you run – yoga, Zumba, fitness? And are they mostly mornings or evenings?" },
  { key: 'dance', label: 'Dance, Zumba & choreography', test: (s) => /dance|zumba|choreograph/i.test(s),
    need: 'a studio or hall for your dance classes or rehearsals', options: 'studios with mirror walls, halls and clubhouses for classes, rehearsals and sangeet practice', formNeed: 'dance',
    ask: "which dance styles do you teach, and are your classes mostly weekday evenings or weekends?" },
  { key: 'martial', label: 'Martial arts & self-defence', test: (s) => /martial|karate|taekwondo|kung fu|self.?defen|mma|judo|kalari|silambam/i.test(s),
    need: 'a hall or ground for your martial arts batches', options: 'halls, school grounds and apartment clubhouses for evening and weekend batches', formNeed: 'martial',
    ask: "what do you teach, and how big are your batches usually?" },
  { key: 'music', label: 'Music teachers & academies', test: (s) => /music|guitar|keyboard|vocal|carnatic|hindustani|piano|drum/i.test(s),
    need: 'a quiet room for your music classes', options: 'quiet classrooms and studios, and small halls for recitals and exam batches', formNeed: 'music',
    ask: "what do you teach – vocals or instruments – and are your classes one-on-one or in small groups?" },
  { key: 'kids', label: 'Kids\' classes, camps & activities', test: (s) => /kid|camp|abacus|chess|robotic|coding|skill class|phonics|art for/i.test(s),
    need: 'space for your kids\' classes or holiday camps', options: 'school classrooms after 3:30, apartment clubhouses and halls for weekend classes and holiday camps', formNeed: 'kids',
    ask: "what kind of classes or camps do you run for kids, and for which age group?" },
  { key: 'tuition', label: 'Tuition, coaching & spoken English', test: (s) => /tuition|coaching|language|spoken|english|ielts|communication|public speaking|toastmaster/i.test(s),
    need: 'classrooms for your batches', options: 'classrooms and seminar rooms for evening batches, weekend crash courses and workshops', formNeed: 'tuition',
    ask: "which subjects or courses do you teach, and how big are your batches?" },
  { key: 'workshops', label: 'Workshops, art, shoots & food', test: (s) => /art|craft|potter|theatre|workshop|photograph|videograph|baker|kitchen/i.test(s),
    need: 'a space for your workshops or shoots', options: 'studios, cafes, halls and kitchens for weekend workshops, shows and shoots', formNeed: 'workshop',
    ask: "what kind of workshops or shoots do you usually run, and how often?" },
  { key: 'sports', label: 'Sports coaches', test: (s) => /sport|badminton|swim|skat|cricket|football|tennis|pickleball/i.test(s),
    need: 'courts, grounds or pools for your coaching', options: 'courts, turfs, school grounds, pools and open spaces', formNeed: 'sports',
    ask: "which sport do you coach, and how many players in a batch?" },
  { key: 'brokers', label: 'Commercial space brokers (referral partners)', test: (s) => /broker|realtor|real estate|property consult/i.test(s),
    need: 'spaces for your clients (offices, shops, event venues)', options: 'halls, studios, classrooms, event venues and shared spaces from our partner businesses', formNeed: '',
    ask: "what kind of spaces do your clients usually ask you for – event venues, classrooms, offices or shops?" },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));
const kindOf = (text) => KINDS.find((k) => k.test(String(text || ''))) || null;

// The first message reads like a person texting: one short, casual line about a space they could use, written for
// what they do (and their sub-category: wedding planners get a different line from corporate-event planners), ending
// in a question. {{line}} carries it (no line breaks inside a variable).
const HELLO = 'pmb_seeker_hello_v3';
const HELLO_TEXT = 'Hi {{centre}}, {{line}}\n\nThis is PartnerMyBusiness, Bengaluru. Reply STOP if you\'d rather not get these.';
// event VENDORS (performers, decorators …) don't book venues – they want gigs: we offer to suggest them to the families
// and companies who book halls through us (and, for performers who can teach, a hall to run a kids' class)
const VENDORS = [
  ['magician', /magic|illusion/i], ['puppet show artist', /puppet/i], ['comedian', /comed|stand.?up/i], ['DJ', /\bdj\b|disc jockey/i],
  ['anchor', /\banchor|emcee|\bmc\b|host for/i], ['live band', /\bband\b|live music|singer/i], ['caricature artist', /caricatur/i],
  ['tattoo and face-painting artist', /tattoo|face.?paint/i], ['mehendi artist', /mehendi|mehndi|henna/i], ['bubble show artist', /bubble/i],
  ['photographer', /photograph|videograph|candid/i], ['balloon decorator', /balloon/i], ['decorator', /decor|florist/i],
  ['entertainer', /entertain|perform|artist|game|clown|kids show|tambola/i],
];
const vendorOf = (lead) => { if (lead?.kind && lead.kind !== 'events') return ''; const s = `${lead?.name || ''} ${lead?.category || ''} ${lead?.remarks || ''}`; return (VENDORS.find(([, re]) => re.test(s)) || [''])[0]; };
const LINES = {
  events: [
    [/wedding|mandap|bridal|sangeet|marriage/i, 'when your clients need a banquet hall or lawn around {area}, book it through us and earn a share on every booking. Want me to send the options?'],
    [/birthday|kid|party|baby/i, 'when your clients need a party hall or clubhouse around {area}, book it through us and earn a share on every booking. Want me to send the options?'],
    [/corporate|mice|conference|launch|exhibit|flea|pop.?up/i, 'when your clients need a hall or rooftop around {area} for an event or launch, book it through us and earn a share on every booking. Want the options?'],
    [/./, 'when your clients need a venue around {area}, banquet halls, rooftops, lawns, book it through us and earn a share on every booking. Want me to send the options?'],
  ],
  corporate: [
    [/offsite|outing|team.?building|resort|retreat/i, 'planning a team offsite soon? Got resorts and farmhouses near Bengaluru open on weekdays. Interested?'],
    [/wellness|yoga|meditat|fitness/i, 'have halls and terraces open in the mornings around {area}, good for corporate wellness sessions. Interested?'],
    [/train|workshop|soft skill|l&d|learning/i, 'got training rooms and halls available around {area} for your next training or session. Interested?'],
    [/./, 'instead of renting a whole place, we have training rooms and halls free around {area} that you can use for your sessions. Interested?'],
  ],
  yoga: [[/./, 'got a couple of halls and clubhouses available around {area} in the mornings and evenings, right for batches. Looking for a space by any chance?']],
  dance: [[/./, 'have a studio with mirrors available around {area} in the mornings and afternoons. Need one for classes or rehearsals?']],
  martial: [[/./, 'got school halls and clubhouses available around {area} in the evenings and on weekends. Need a space for your batches?']],
  music: [[/./, 'have a few quiet rooms available around {area} after school hours. Need one for your classes?']],
  kids: [[/./, 'got school classrooms available around {area} after 3:30 and on weekends, good for classes and holiday camps. Interested?']],
  tuition: [[/./, 'have classrooms available around {area} in the evenings and on weekends. Need one for your batches?']],
  workshops: [[/./, 'got a couple of studios and cafes available around {area} on weekdays for workshops or shoots. Interested?']],
  sports: [[/./, 'have courts and grounds with open slots around {area}, mornings and evenings. Need one for coaching?']],
  brokers: [[/./, 'we have halls, studios and offices available across Bengaluru. Any clients looking right now?']],
};
// the line for this lead: their kind, then the first sub-category match (category and sheet remarks)
function lineFor(lead) {
  const list = LINES[lead.kind] || LINES.events;
  const about = `${lead.category || ''} ${lead.name || ''} ${lead.remarks || ''}`;
  const area = one(lead.area || '').slice(0, 40);
  const v = (!lead.kind || lead.kind === 'events') && vendorOf(lead);
  const line = v ? (/decorator|photographer/.test(v)
      ? `families book party halls around {area} through us, and they need a good ${v}. Can we add you to the ones we suggest? A few photos and your rates is all we need.`
      : `families book party halls around {area} through us, and we'd like a good ${v} to suggest to them. Can we add you to our list? Just send your rates.`)
    : (list.find(([re]) => re.test(about)) || list[list.length - 1])[1];
  return area ? line.replace('{area}', area) : line.replace(' around {area}', ' near you').replace('{area}', 'Bengaluru');
}
// for someone who filled the Need a space form without talking to us first
const THANKS = 'pmb_seeker_thanks_v2';
const THANKS_TEXT = 'Hi {{name}}, thank you for telling us about the space you need on PartnerMyBusiness.ai. Your dashboard is ready.\n\nOne last step: sign your CTA in the dashboard (My CTA, takes two minutes). As soon as you sign, we share pictures of the spaces that fit you, right here.\n\nAny must-haves we should know, like parking, AC, sound or a mirror wall, or a start date?';
// what we need to know before the CTA (and keep asking for after it): the space brief, built up from the chat
const BRIEF = [['space', 'kind of space'], ['area', 'area(s)'], ['when', 'days and timings, or the event date'], ['people', 'how many people'],
  ['mustHaves', 'must-haves (AC, parking, sound, mirror wall …)'], ['budget', 'budget'], ['start', 'when they want to start']];
const BRIEF_NEEDED = ['space', 'area', 'when', 'people'];   // these four before we ask for the CTA
function mergeBrief(lead, b) {
  if (!b || typeof b !== 'object') return;
  const cur = lead.seekerBrief || {};
  let changed = false;
  for (const [k] of BRIEF) { const v = one(b[k]).slice(0, 160); if (v && v !== cur[k] && !/^(unknown|not (said|known|given)|n\/?a|none yet|-)$/i.test(v)) { cur[k] = v; changed = true; } }
  if (changed) { lead.seekerBrief = cur; lead.seekerBriefAt = now(); }
}
const briefMissing = (lead, keys = BRIEF.map(([k]) => k)) => keys.filter((k) => !one(lead?.seekerBrief?.[k]));
const briefReady = (lead) => briefMissing(lead, BRIEF_NEEDED).length === 0;
const briefText = (lead) => BRIEF.filter(([k]) => one(lead?.seekerBrief?.[k])).map(([k, label]) => `${label}: ${one(lead.seekerBrief[k])}`).join('; ');
// a WhatsApp for seekers who are potential already (CTA signed) but whose brief is not complete
const DETAILS = 'pmb_seeker_details_v1';
const DETAILS_TEXT = 'Hi {{name}}, thanks for signing up with PartnerMyBusiness. So we can shortlist the right spaces for you, could you tell us a bit more?\n\n- what kind of space (hall, studio, classroom, terrace, lawn …)\n- the area you prefer\n- days and timings, or the event date\n- how many people\n- must-haves like AC, parking, sound or a mirror wall\n- your budget and when you want to start\n\nJust reply here, a line or two is fine. The more you tell us, the better the options we send.';
// thank-you for the Need a space form: the details first, then the CTA
const THANKS3 = 'pmb_seeker_thanks_v3';
const THANKS3_TEXT = 'Hi {{name}}, thank you for telling us about the space you need on PartnerMyBusiness.ai. Your dashboard is ready.\n\nSo we can shortlist the right spaces, tell us a bit more here: what kind of space, the days and timings (or the event date), how many people, must-haves like AC, parking or sound, and your budget.\n\nThen sign your CTA in the dashboard (My CTA, two minutes) and we share pictures of the spaces that fit you.';
const TEMPLATES = [
  { name: DETAILS, language: 'en', category: 'utility', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: DETAILS_TEXT, example: { name: 'Kavya' } }] },
  { name: THANKS3, language: 'en', category: 'utility', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: THANKS3_TEXT, example: { name: 'Kavya' } }] },
  { name: HELLO, language: 'en', category: 'marketing', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: HELLO_TEXT, example: { centre: 'Troyce Events', line: LINES.events[3][1].replace('{area}', 'Jayanagar') } }] },
  { name: THANKS, language: 'en', category: 'utility', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: THANKS_TEXT, example: { name: 'Kavya' } }] },
];

const isSeeker = (l) => Boolean(l && l.brand === 'pmb' && l.segment === 'seeker');
const one = (x) => String(x || '').replace(/\s+/g, ' ').trim();
// "Troyce Events - Corporate Events & Mice Planners" -> "Troyce Events"
const shortName = (s) => one(String(s || '').split(/\s[-|–]\s|\|/)[0]).slice(0, 50) || 'there';
function firstMessage(lead) {
  const vars = { centre: shortName(lead.name), line: lineFor(lead) };
  return { template: HELLO, body: vars, text: HELLO_TEXT.replace(/\{\{(\w+)\}\}/g, (m, x) => vars[x] ?? m) };
}
// the form link for this person: their number, what they need and the area filled in already
function formLink(lead) {
  const q = new URLSearchParams();
  if (lead?.phone) q.set('phone', String(lead.phone).slice(-10));
  const k = KIND[lead?.kind];
  if (k?.formNeed) q.set('need', k.formNeed);
  if (lead?.area) q.set('area', one(lead.area).slice(0, 40));
  return `${FORM_URL}${q.toString() ? '?' + q : ''}#request`;
}

const cache = { at: 0, list: [] };
const approvedNow = (name = HELLO) => myop.DRY_RUN || cache.list.find((x) => x.name === name)?.status === 'approved';
async function templateStatus() {
  if (Date.now() - cache.at > 10 * 60_000) { cache.list = await myop.listTemplates('pmb').catch(() => cache.list); cache.at = Date.now(); }
  return Object.fromEntries(TEMPLATES.map((t) => [t.name, cache.list.find((x) => x.name === t.name)?.status || 'not created']));
}
async function createTemplates() {
  const out = [];
  for (const t of TEMPLATES) {
    try { await myop.createTemplate(t, 'pmb'); out.push({ name: t.name, ok: true }); } catch (e) { out.push({ name: t.name, ok: /exist/i.test(e.message), error: e.message }); }
  }
  cache.at = 0;
  return out;
}

// ── import the sheet (.xlsx / CSV upload, or rows read from Google Sheets): the header row names Lead ID, Name,
// Segment and Phone. Landline numbers are skipped (no WhatsApp); a number we already message as a space provider
// (an academy from the institution lists) or a RentMySite contact is left alone.
const COL = { leadId: /^lead\s*id$/i, name: /^name$/i, segment: /^segment$/i, sub: /sub.?category/i, area: /^area$/i, address: /address/i, phone: /^phone|mobile/i,
  numType: /number\s*type/i, why: /why.*need|need.*space/i, also: /also\s*listed/i, remarks: /^remarks$/i };
function importRows(rows) {
  const hi = rows.findIndex((r) => r.some((c) => COL.segment.test(String(c).trim())) && r.some((c) => COL.phone.test(String(c).trim())));
  if (hi < 0) throw new Error('Could not find the header row (it needs Segment and Phone columns)');
  const head = rows[hi].map((h) => String(h).trim());
  const col = Object.fromEntries(Object.entries(COL).map(([k, re]) => [k, head.findIndex((h) => re.test(h))]));
  const res = { added: 0, updated: 0, noPhone: 0, landline: 0, provider: 0, otherBrand: 0, duplicates: 0, kinds: {} };
  const seen = new Set();
  for (const r of rows.slice(hi + 1)) {
    const g = (k) => (col[k] >= 0 ? one(r[col[k]]) : '');
    const name = g('name');
    if (!name) continue;
    if (/landline/i.test(g('numType'))) { res.landline++; continue; }
    const phone = normPhone(g('phone'));
    if (!phone) { res.noPhone++; continue; }
    if (seen.has(phone)) { res.duplicates++; continue; }
    seen.add(phone);
    const existing = db.leads[phone];
    if (existing && existing.brand !== 'pmb') { res.otherBrand++; continue; }
    if (existing && existing.segment && existing.segment !== 'seeker') { res.provider++; continue; }
    const k = kindOf(g('segment')) || kindOf(g('sub')) || kindOf(name) || KIND.events;   // the segment first ('soft skills' under Spoken English stays Spoken English)
    const facts = [g('segment') + (g('sub') ? ` (${g('sub')})` : ''), g('why') && `needs: ${g('why')}`, g('address') && `address: ${g('address')}`,
      g('also') && `also listed as: ${g('also')}`, g('remarks') && `note: ${g('remarks')}`].filter(Boolean).join(' · ');
    const lead = existing || require('./leads').upsertLead(phone, {}, { brand: 'pmb' }).lead;
    Object.assign(lead, { name, area: g('area') || lead.area || '', address: g('address'), category: g('segment') + (g('sub') ? ` / ${g('sub')}` : ''),
      kind: k.key, segment: 'seeker', sheetLeadId: g('leadId'), source: `PMB space seekers – ${k.label}`, remarks: facts.slice(0, 900) });
    if (!existing) require('./leads').autoAssign(lead);
    res.kinds[k.label] = (res.kinds[k.label] || 0) + 1;
    existing ? res.updated++ : res.added++;
  }
  save();
  return res;
}
function importList(input) {
  const isZip = Buffer.isBuffer(input) && input[0] === 0x50 && input[1] === 0x4b;
  return importRows(isZip ? require('./xlsx').readXlsx(input) : parse(String(input || ''), { relax_column_count: true, bom: true }));
}
// straight from a Google Sheet link (the sheet shared with the hub's service account)
async function importSheet(link, tab = 'All Space Seekers') {
  const id = (String(link).match(/\/d\/([\w-]{20,})/) || [])[1] || (/^[\w-]{20,}$/.test(String(link).trim()) ? String(link).trim() : '');
  if (!id) throw new Error('Paste the Google Sheet link');
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_FILE) throw new Error('The Google service account is not set up on the hub – upload the .xlsx instead');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: process.env.GOOGLE_SERVICE_ACCOUNT_FILE, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
  try {
    const r = await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}` });
    return importRows(r.data.values || []);
  } catch (e) {
    if (e.response?.status === 403 || e.response?.status === 404) throw new Error(`The hub can't open that sheet: share it (Viewer) with ${require(process.env.GOOGLE_SERVICE_ACCOUNT_FILE).client_email || 'the service account'}, or upload the .xlsx`);
    throw e;
  }
}

// where each seeker stands
function stage(l) {
  if (l.optedOut || l.aiFlag === 'not_interested' || l.stage === 'lost' || require('./leadmark').muted(l.phone)) return 'stopped';
  if (l.ctaSignedAt || l.potential === true) return 'potential';
  if (l.seekerFormAt || l.agreedAt) return 'interested';
  if (l.lastInboundAt || l.campaign?.state === 'replied') return 'replied';
  if (['queued', 'sent'].includes(l.campaign?.state)) return 'approaching';
  if (l.campaign?.state === 'failed') return 'failed';
  return 'new';
}
const STAGES = { new: 'Not messaged yet', approaching: 'Approaching (messaged, no reply yet)', replied: 'Replied – talking', interested: '🙋 Interested – sign-up / CTA pending', potential: '🔴 Potential – CTA signed: share pictures', stopped: 'Not interested / stopped', failed: 'Failed to send' };

function stats() {
  const out = {};
  for (const l of Object.values(db.leads)) {
    if (!isSeeker(l)) continue;
    const label = KIND[l.kind]?.label || 'Other';
    const c = (out[label] ||= { kind: l.kind, leads: 0, new: 0, approaching: 0, replied: 0, interested: 0, potential: 0, form: 0, stopped: 0, failed: 0 });
    c.leads++; c[stage(l)]++;
    if (l.seekerFormAt) c.form++;
  }
  return out;
}
function list({ view = 'approaching', kind = '' } = {}) {
  return Object.values(db.leads).filter((l) => isSeeker(l) && (!kind || l.kind === kind) && (view === 'all' || stage(l) === view))
    .sort((a, b) => (b.lastInboundAt || b.campaign?.sentAt || 0) - (a.lastInboundAt || a.campaign?.sentAt || 0) || String(a.name).localeCompare(String(b.name)))
    .slice(0, 500)
    .map((l) => ({ phone: l.phone, name: l.name, kind: KIND[l.kind]?.label || '', area: l.area || '', stage: stage(l), sentAt: l.campaign?.sentAt || null, repliedAt: l.lastInboundAt || null,
      agreed: Boolean(l.agreedAt), brief: briefText(l), briefMissing: briefMissing(l, BRIEF_NEEDED).length, formAt: l.seekerFormAt || null, ctaAt: l.ctaSignedAt || null, need: l.seekerNeed || '', summary: l.aiSummary || '', assigned: l.assignedTo || null, error: l.campaign?.error || '' }));
}

const settings = () => require('./outreach').settings();
// queue the seekers once the first-message template is approved (only while the switch is on)
function queue(skipReason) {
  if (!settings().seekerAutopilot || !approvedNow()) return 0;
  let n = 0;
  for (const l of Object.values(db.leads)) {
    if (!isSeeker(l) || (l.campaign?.state || 'none') !== 'none' || l.optedOut || l.lastInboundAt || skipReason(l)) continue;
    l.campaign = { state: 'queued' };
    n++;
  }
  return n;
}
// switched off: the ones still waiting go back to "not messaged yet"
function unqueue() {
  let n = 0;
  for (const l of Object.values(db.leads)) if (isSeeker(l) && l.campaign?.state === 'queued') { l.campaign = { state: 'none' }; n++; }
  return n;
}

// They filled the Need a space form on partnermybusiness.ai (lib/site.js): signed up – next they sign the CTA in
// their dashboard (that makes them potential)
async function formFilled(lead, ev) {
  if (!lead.segment) lead.segment = 'seeker';
  if (lead.segment === 'seeker' && !lead.kind) lead.kind = (kindOf(ev.details) || KIND.events).key;
  lead.seekerFormAt = now();
  lead.seekerNeed = String(ev.details || '').slice(0, 600);
  const what = `📝 Signed up with the "Need a space" form${lead.seekerNeed ? ': ' + lead.seekerNeed : ''} – next: they sign the CTA in their dashboard`;
  lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
  logActivity(null, 'note', lead, what);
  if (['none', 'queued', undefined].includes(lead.campaign?.state)) lead.campaign = { state: 'skipped', reason: 'filled the need-space form' };
  save();
}
// a thank-you WhatsApp for someone new who filled the form (inside the 24-hour window as text, else the template)
async function sendThanks(lead) {
  const engine = require('./engine');
  if (lead.welcomeSentAt || !myop.configured()) return 'skipped';
  if (lead.lastInboundAt || lead.lastOutboundAt || (db.messages || []).some((m) => m.phone === lead.phone && !m.internal)) { lead.welcomeSentAt = now(); return 'skipped – already in a conversation'; }
  const name = (String(lead.name || '').trim().split(/\s+/)[0] || 'there').slice(0, 30);
  await templateStatus();
  const v3 = engine.windowOpen(lead) || approvedNow(THANKS3);
  const tpl = v3 ? THANKS3 : THANKS;
  const text = (v3 ? THANKS3_TEXT : THANKS_TEXT).replace('{{name}}', name);
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by: 'ai' });
  else if (approvedNow(tpl)) await engine.hubSend(null, lead.phone, { template: tpl, templateBody: { name }, shownText: text, by: 'ai' });
  else return 'template not approved yet';
  lead.welcomeSentAt = now();
  logActivity(null, 'ai_reply', lead, 'Need a space form – sent the thank-you WhatsApp');
  return 'sent';
}

// potential seekers (CTA signed) whose brief is incomplete: ask once for the details
const detailsDue = (l) => isSeeker(l) && stage(l) === 'potential' && !l.seekerDetailsAskAt && !briefReady(l) && !l.optedOut && !l.dnd;
async function askDetails(lead, by = 'ai') {
  if (!detailsDue(lead)) return 'skipped';
  if (!myop.configured() && !myop.DRY_RUN) return 'WhatsApp not set up';
  const engine = require('./engine');
  const name = (String(lead.name || '').trim().split(/\s+/)[0] || 'there').replace(/[^\p{L}\p{N}.'-]/gu, '').slice(0, 30) || 'there';
  const text = DETAILS_TEXT.replace('{{name}}', name);
  await templateStatus();
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by });
  else if (approvedNow(DETAILS)) await engine.hubSend(null, lead.phone, { template: DETAILS, templateBody: { name }, shownText: text, by });
  else return 'template not approved yet';
  lead.seekerDetailsAskAt = now();
  logActivity(null, 'ai_reply', lead, 'Asked for the space details (kind of space, area, timings, people, must-haves, budget)');
  save();
  return 'sent';
}
async function askDetailsAll() {
  const out = { sent: 0, skipped: 0, errors: [] };
  for (const l of Object.values(db.leads).filter(detailsDue)) {
    try { const r = await askDetails(l, 'admin'); if (r === 'sent') out.sent++; else { out.skipped++; if (r === 'template not approved yet') { out.reason = r; break; } } }
    catch (e) { out.errors.push(`${l.name || l.phone}: ${e.message}`); }
    await new Promise((r) => setTimeout(r, myop.DRY_RUN ? 0 : 1500));
  }
  return out;
}
const detailsCount = () => Object.values(db.leads).filter(detailsDue).length;

module.exports = { BRIEF, mergeBrief, briefMissing, briefReady, briefText, DETAILS, DETAILS_TEXT, detailsDue, askDetails, askDetailsAll, detailsCount, vendorOf, lineFor, KINDS, KIND, kindOf, TEMPLATES, HELLO, THANKS, FORM_URL, isSeeker, firstMessage, formLink, approvedNow, templateStatus, createTemplates,
  importRows, importList, importSheet, stage, STAGES, stats, list, queue, unqueue, formFilled, sendThanks };
