// PartnerMyBusiness: approaching SPACE SEEKERS on WhatsApp, from the PMB number – event managers, yoga and fitness
// trainers, dance, martial arts, music, kids' classes, tuition, workshops, corporate offsites and trainings, sports
// coaches (the "All Space Seekers" sheet). The first message is informal ("are you looking for a space for …? we
// have many options"); when they reply, the assistant takes over, turns formal, learns what they need and – once
// they are interested – sends them to the "Need a space" form on partnermybusiness.ai (their free dashboard).
// They become potential when they agree, or fill the form. Sending shares the PMB stream with the institution
// outreach (lib/outreach.js: same number, same daily limit and hours), on its own on/off switch.
const { parse } = require('csv-parse/sync');
const { db, save, normPhone, now, logActivity } = require('./store');
const myop = require('./myop');

const FORM_URL = 'https://partnermybusiness.ai/need-space';
// what each kind is looking for ({{need}}), the options we can offer ({{options}}), and the word that pre-picks the
// form's "What do you need the space for?" (formNeed)
const KINDS = [
  { key: 'events', label: 'Event managers & planners', test: (s) => /event|wedding|party|exhibition|flea|pop.?up|decorat|entertain/i.test(s),
    need: 'venues for your client events', options: 'banquet halls, lawns, apartment clubhouses, rooftops and terraces, resorts and farmhouses', formNeed: 'event' },
  { key: 'corporate', label: 'Corporate offsites, trainings & wellness', test: (s) => /corporate|team.?building|offsite|soft.?skill/i.test(s),
    need: 'spaces for corporate trainings, offsites or team events', options: 'training rooms and conference halls by the day, resorts and farmhouses for offsites, turfs, terraces and halls', formNeed: 'corporate' },
  { key: 'yoga', label: 'Yoga & fitness', test: (s) => /yoga|fitness|gym|wellness|life coach|pilates/i.test(s),
    need: 'a space for your yoga or fitness batches', options: 'apartment clubhouses, halls, terraces and studios that are free in the mornings and evenings', formNeed: 'yoga' },
  { key: 'dance', label: 'Dance, Zumba & choreography', test: (s) => /dance|zumba|choreograph/i.test(s),
    need: 'a studio or hall for your dance classes or rehearsals', options: 'studios with mirror walls, halls and clubhouses by the hour, for classes, rehearsals and sangeet practice', formNeed: 'dance' },
  { key: 'martial', label: 'Martial arts & self-defence', test: (s) => /martial|karate|taekwondo|kung fu|self.?defen|mma|judo|kalari|silambam/i.test(s),
    need: 'a hall or ground for your martial arts batches', options: 'halls, school grounds and apartment clubhouses for evening and weekend batches', formNeed: 'martial' },
  { key: 'music', label: 'Music teachers & academies', test: (s) => /music|guitar|keyboard|vocal|carnatic|hindustani|piano|drum/i.test(s),
    need: 'a quiet room for your music classes', options: 'quiet classrooms and studios by the hour, and small halls for recitals and exam batches', formNeed: 'music' },
  { key: 'kids', label: 'Kids\' classes, camps & activities', test: (s) => /kid|camp|abacus|chess|robotic|coding|skill class|phonics|art for/i.test(s),
    need: 'space for your kids\' classes or holiday camps', options: 'school classrooms after 3:30, apartment clubhouses and halls for weekend classes and holiday camps', formNeed: 'kids' },
  { key: 'tuition', label: 'Tuition, coaching & spoken English', test: (s) => /tuition|coaching|language|spoken|english|ielts|communication|public speaking|toastmaster/i.test(s),
    need: 'classrooms for your batches', options: 'classrooms and seminar rooms for evening batches, weekend crash courses and workshops', formNeed: 'tuition' },
  { key: 'workshops', label: 'Workshops, art, shoots & food', test: (s) => /art|craft|potter|theatre|workshop|photograph|videograph|baker|kitchen/i.test(s),
    need: 'a space for your workshops or shoots', options: 'studios, cafes, halls and kitchens for weekend workshops, shows and shoots', formNeed: 'workshop' },
  { key: 'sports', label: 'Sports coaches', test: (s) => /sport|badminton|swim|skat|cricket|football|tennis|pickleball/i.test(s),
    need: 'courts, grounds or pools for your coaching', options: 'courts, turfs, school grounds, pools and open spaces by the hour', formNeed: 'sports' },
  { key: 'brokers', label: 'Commercial space brokers (referral partners)', test: (s) => /broker|realtor|real estate|property consult/i.test(s),
    need: 'spaces for your clients (offices, shops, event venues)', options: 'halls, studios, classrooms, event venues and shared spaces from our partner businesses', formNeed: '' },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));
const kindOf = (text) => KINDS.find((k) => k.test(String(text || ''))) || null;

// one informal first message for every kind; only {{need}} and {{options}} change (no line breaks inside a variable)
const HELLO = 'pmb_seeker_hello_v1';
const HELLO_TEXT = 'Hi {{centre}} team 👋\n\nThis is PartnerMyBusiness.ai from Bengaluru. Quick one: are you looking for {{need}} around {{area}}?\n\nWe have quite a few options – {{options}} – by the hour, the day or for regular batches.\n\nShall I share a few that suit you? Reply YES, or STOP if you don\'t need this.';
// for someone who filled the Need a space form without talking to us first
const THANKS = 'pmb_seeker_thanks_v1';
const THANKS_TEXT = 'Hi {{name}}, thank you for telling us about the space you need on PartnerMyBusiness.ai. Our team is now shortlisting spaces that fit your timings, size and budget, and will share the options here, usually within two working days.\n\nAny must-haves we should know, like parking, AC, sound or a mirror wall, or a start date?';
const TEMPLATES = [
  { name: HELLO, language: 'en', category: 'marketing', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: HELLO_TEXT, example: { centre: 'Troyce Events', need: KIND.events.need, area: 'Jayanagar', options: KIND.events.options } }] },
  { name: THANKS, language: 'en', category: 'utility', type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', text: THANKS_TEXT, example: { name: 'Kavya' } }] },
];

const isSeeker = (l) => Boolean(l && l.brand === 'pmb' && l.segment === 'seeker');
const one = (x) => String(x || '').replace(/\s+/g, ' ').trim();
// "Troyce Events - Corporate Events & Mice Planners" -> "Troyce Events"
const shortName = (s) => one(String(s || '').split(/\s[-|–]\s|\|/)[0]).slice(0, 50) || 'there';
function firstMessage(lead) {
  const k = KIND[lead.kind] || KIND.events;
  const vars = { centre: shortName(lead.name), need: k.need, area: one(lead.area || 'Bengaluru').slice(0, 40), options: k.options };
  return { template: HELLO, body: vars, text: HELLO_TEXT.replace(/\{\{(\w+)\}\}/g, (m, x) => vars[x] ?? m) };
}
// the form link for this person: their number, what they need and the area filled in already
function formLink(lead) {
  const q = new URLSearchParams();
  if (lead?.phone) q.set('phone', String(lead.phone).slice(-10));
  const k = KIND[lead?.kind];
  if (k?.formNeed) q.set('need', k.formNeed);
  if (lead?.area) q.set('area', one(lead.area).slice(0, 40));
  return `${FORM_URL}${q.toString() ? '?' + q : ''}`;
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
  if (l.optedOut || l.aiFlag === 'not_interested' || l.stage === 'lost') return 'stopped';
  if (l.seekerFormAt || l.agreedAt || l.potential === true) return 'potential';
  if (l.lastInboundAt || l.campaign?.state === 'replied') return 'replied';
  if (['queued', 'sent'].includes(l.campaign?.state)) return 'approaching';
  if (l.campaign?.state === 'failed') return 'failed';
  return 'new';
}
const STAGES = { new: 'Not messaged yet', approaching: 'Approaching (messaged, no reply yet)', replied: 'Replied – talking', potential: '🔴 Potential (interested / form filled)', stopped: 'Not interested / stopped', failed: 'Failed to send' };

function stats() {
  const out = {};
  for (const l of Object.values(db.leads)) {
    if (!isSeeker(l)) continue;
    const label = KIND[l.kind]?.label || 'Other';
    const c = (out[label] ||= { kind: l.kind, leads: 0, new: 0, approaching: 0, replied: 0, potential: 0, form: 0, stopped: 0, failed: 0 });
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
      agreed: Boolean(l.agreedAt), formAt: l.seekerFormAt || null, need: l.seekerNeed || '', summary: l.aiSummary || '', assigned: l.assignedTo || null, error: l.campaign?.error || '' }));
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

// They filled the Need a space form on partnermybusiness.ai (lib/site.js): potential, and the team is told
async function formFilled(lead, ev) {
  if (!lead.segment) lead.segment = 'seeker';
  if (lead.segment === 'seeker' && !lead.kind) lead.kind = (kindOf(ev.details) || KIND.events).key;
  lead.seekerFormAt = now();
  lead.seekerNeed = String(ev.details || '').slice(0, 600);
  const what = `📝 Filled the "Need a space" form on the website${lead.seekerNeed ? ': ' + lead.seekerNeed : ''} – shortlist spaces and share options`;
  lead.notes = [...(lead.notes || []), { at: now(), by: 'website', text: what }];
  logActivity(null, 'note', lead, what);
  if (['none', 'queued', undefined].includes(lead.campaign?.state)) lead.campaign = { state: 'skipped', reason: 'filled the need-space form' };
  await require('./engine').markHot(lead);
  save();
}
// a thank-you WhatsApp for someone new who filled the form (inside the 24-hour window as text, else the template)
async function sendThanks(lead) {
  const engine = require('./engine');
  if (lead.welcomeSentAt || !myop.configured()) return 'skipped';
  if (lead.lastInboundAt || lead.lastOutboundAt || (db.messages || []).some((m) => m.phone === lead.phone && !m.internal)) { lead.welcomeSentAt = now(); return 'skipped – already in a conversation'; }
  const name = (String(lead.name || '').trim().split(/\s+/)[0] || 'there').slice(0, 30);
  const text = THANKS_TEXT.replace('{{name}}', name);
  await templateStatus();
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by: 'ai' });
  else if (approvedNow(THANKS)) await engine.hubSend(null, lead.phone, { template: THANKS, templateBody: { name }, shownText: text, by: 'ai' });
  else return 'template not approved yet';
  lead.welcomeSentAt = now();
  logActivity(null, 'ai_reply', lead, 'Need a space form – sent the thank-you WhatsApp');
  return 'sent';
}

module.exports = { KINDS, KIND, kindOf, TEMPLATES, HELLO, THANKS, FORM_URL, isSeeker, firstMessage, formLink, approvedNow, templateStatus, createTemplates,
  importRows, importList, importSheet, stage, STAGES, stats, list, queue, unqueue, formFilled, sendThanks };
