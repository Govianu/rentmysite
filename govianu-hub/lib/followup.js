// Personal follow-ups for the WhatsApp campaign.
// For each lead: the AI reads the sheet notes (size, road, address, status, remarks) → the RentMySite estimate engine
// (../../utils/feasibility.js, the same one behind rentmysite.ai's estimate and owner reports) picks the best uses and
// the monthly figure → the values fill an approved WhatsApp template with variables.
//   "plan" template  – size known:   name, when, property, plan, amount, link
//   "hello" template – size unknown: name, when, property
// Variables are matched to the template by name, or by position when the template numbers them ({{1}}, {{2}} …).
const { db, save } = require('./store');
const myop = require('./myop');
const { extractProperty, aiConfigured } = require('./ai');

let feasibilityFor = null;
try {
  ({ feasibilityFor } = require('../../utils/feasibility'));
} catch {
  console.warn('[followup] RentMySite estimate engine not found (../../utils/feasibility.js) – plan messages disabled');
}

const ORDER = { plan: ['name', 'when', 'property', 'plan', 'amount', 'link'], hello: ['name', 'when', 'property'] };

// Approved templates and their variables (refreshed every 30 minutes)
const cache = { at: 0, list: [] };
async function templates() {
  if (Date.now() - cache.at > 30 * 60_000) {
    cache.list = await myop.listTemplates().catch(() => cache.list);
    cache.at = Date.now();
  }
  return cache.list;
}

const firstName = (n) => {
  const w = String(n || '').trim().split(/\s+/)[0] || '';
  return /[a-z]/i.test(w) && !/^\d/.test(w) ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : 'Sir/Madam';
};

// "17.09.2026", "2026-09-17", Date → ms
function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) return new Date(Number(m[3].length === 2 ? '20' + m[3] : m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function whenText(ms) {
  if (!ms) return 'some time ago';
  const days = Math.round((Date.now() - ms) / 86400000);
  if (days < 10) return 'a few days ago';
  if (days < 25) return 'a few weeks ago';
  if (days < 45) return 'a month ago';
  const months = Math.round(days / 30);
  const words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  return months <= 12 ? `${words[months]} months ago` : 'over a year ago';
}

const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
// WhatsApp rejects variables with new lines, tabs or more than 4 spaces in a row
const clean = (v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 300);

function fillText(body, vars, keys) {
  let i = 0;
  return String(body || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) => (k in vars ? vars[k] : vars[keys[i++]] ?? all));
}

// Map our values onto the template's own variable names (named, or numbered in order)
function bodyFor(tplVars, vars, kind) {
  const ours = ORDER[kind];
  const out = {};
  tplVars.forEach((v, i) => {
    out[v] = clean(v in vars ? vars[v] : vars[ours[i]]);
  });
  return out;
}

async function details(lead) {
  if (lead.followup?.ext && lead.followup.extFrom === (lead.remarks || '') + (lead.landSize || '')) return lead.followup.ext;
  const ext = aiConfigured() ? await extractProperty(lead) : null;
  lead.followup = { ...(lead.followup || {}), ext, extFrom: (lead.remarks || '') + (lead.landSize || '') };
  save();
  return ext;
}

/** Builds the follow-up for one lead: { kind, template, body, text, vars } (throws if the templates are not set up) */
async function build(lead) {
  const c = db.settings.campaign;
  const list = await templates();
  const ext = await details(lead);
  const vars = {
    name: firstName(lead.name),
    when: whenText(parseDate(lead.sheetDate) || lead.createdAt),
    property: ext?.property || (lead.area ? `property in ${lead.area}` : 'property'),
  };
  let kind = 'hello';
  if (feasibilityFor && ext && ext.sizeSqft >= 1000) {
    const f = feasibilityFor({ space: { type: ext.type === 'Other' ? '' : ext.type, size: ext.sizeSqft, road: ext.road === 'unknown' ? 'main' : ext.road, location: ext.place } });
    if (f.core.length && f.totals.core > 0) {
      kind = 'plan';
      vars.plan = f.core.slice(0, 3).map((x) => x.name).join(' + ');
      vars.amount = inr(Math.round(f.totals.core / 1000) * 1000);
      vars.link = lead.driveLink || 'https://rentmysite.ai';
    }
  }
  const name = kind === 'plan' ? c.planTemplate : c.helloTemplate;
  const tpl = list.find((t) => t.name === name);
  if (!name || !tpl) throw new Error(`Set the approved "${kind}" follow-up template in Campaign settings (template "${name || '—'}" not found)`);
  const body = bodyFor(tpl.variables, vars, kind);
  const text = fillText(tpl.body, { ...vars, ...body }, ORDER[kind]);
  lead.followup = { ...(lead.followup || {}), kind, template: name, text, at: Date.now() };
  return { kind, template: name, body, text, vars };
}

// The two templates the personal follow-up uses, submitted to Meta through MyOperator (approval: minutes to hours)
const TEMPLATES = [
  {
    name: 'rms_followup_plan',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{
      type: 'BODY',
      format: 'TEXT',
      text: 'Hi {{name}}, Greetings from RentMySite.ai.\n\nThis is a follow-up message since we connected {{when}}.\nWe studied your {{property}} and prepared a free earning plan: {{plan}}, up to {{amount}}/month site revenue.\n\nReport and details here: {{link}}\n\nReply YES to discuss your plan.',
      example: {
        name: 'Venkateshappa', when: 'two months ago', property: '10,000 sq ft plot at KIADB, Airport Road',
        plan: 'Food kiosk court + EV and fleet parking + Car care and detailing', amount: '₹1,81,000',
        link: 'https://drive.google.com/drive/folders/example',
      },
    }],
  },
  {
    name: 'rms_followup_hello',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{
      type: 'BODY',
      format: 'TEXT',
      text: 'Hi {{name}}, Greetings from RentMySite.ai.\n\nThis is a follow-up message since we connected {{when}} about your {{property}}.\nWe turn dormant space into multiple monthly revenue streams – you keep the title, with no upfront cost.\n\nCould you share the size and location of the space so we can prepare your free earning plan?',
      example: { name: 'Ravi', when: 'two months ago', property: 'property in Whitefield' },
    }],
  },
  {
    // sent automatically after a missed call (engine.missedCallReply)
    name: 'govianu_missed_call',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for calling Govianu (RentMySite.ai and PartnerMyBusiness.ai). We could not take your call right now as our team is busy with other clients. We will call you back as soon as possible.\n\nMeanwhile, you can reply here with your question or the details of your space or business.' }],
  },
  {
    // first WhatsApp to a website enquiry from a space owner (lib/site.js)
    name: 'rms_enquiry_owner',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi', link: 'https://rentmysite.ai/list-plot?phone=9845012345&src=web' }, text: 'Hi {{name}}, thank you for your enquiry on RentMySite.ai.\n\nTo prepare your free earning plan, please upload your plot or space details, photos and documents here (takes about 5 minutes): {{link}}\n\nOur team will review it and take it forward with you. You can also reply here with any questions.' }],
  },
  {
    // first WhatsApp to a website enquiry from someone looking for space (lib/site.js)
    name: 'rms_enquiry_seeker',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Asha', link: 'https://rentmysite.ai/find#plots' }, text: 'Hi {{name}}, thank you for your enquiry on RentMySite.ai.\n\nYou can see the plots and spaces available right now here: {{link}}\n\nTell us what you need – the use, the area and the size – and we will shortlist the right sites for you.' }],
  },
  {
    // first WhatsApp to a RentMySite owner who enquired on the website: a question, no link yet (lib/site.js)
    name: 'rms_enquiry_intro',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for your enquiry on RentMySite.ai. We help owners earn every month from dormant space – you keep the title, with no upfront cost.\n\nCould you tell me a little about your space: what it is, where it is and roughly how big?' }],
  },
  {
    // first WhatsApp to a PartnerMyBusiness enquiry (lib/site.js)
    name: 'pmb_enquiry_intro',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for your enquiry on PartnerMyBusiness.ai. We help businesses and professionals add new income with the right partners, usually with no upfront cost.\n\nCould you tell me a little about your business or profession, where you are, and which space or hours are free?' }],
  },
  {
    // potential leads: basic site readiness + sign the CTA (lib/site.js askReadiness)
    name: 'rms_site_readiness',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for your interest in earning from your space with RentMySite.ai.\n\nBefore our team plans the setup, please tell us about the basic readiness of the site:\n1. Is there a power connection?\n2. Water connection or borewell?\n3. A washroom on or near the site?\n4. Road access for vehicles, and is the site clean and presentable?\n\nPlease also sign in to your free dashboard at rentmysite.ai/login and sign the mandate (CTA) – it is the first tab. Once it is signed, our team takes it forward with you.' }],
  },
  {
    name: 'pmb_site_readiness',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for your interest in adding new income with PartnerMyBusiness.ai.\n\nBefore our team plans it, please tell us about the basic readiness of your place:\n1. Is the space or counter free and presentable for a partner?\n2. Power and water available?\n3. A washroom customers can use?\n4. Licences in place (trade licence, FSSAI if food)?\n\nPlease also sign in to your free dashboard at partnermybusiness.ai/login and sign your CTA – it is the first tab. Once it is signed, our team takes it forward with you.' }],
  },
  {
    // missed call: busy, will call back, which project? (engine.missedCallReply)
    name: 'govianu_missed_call_project',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for calling Govianu. We could not take your call right now as our team is busy with other clients, and we will call you back as soon as possible.\n\nSo we call you back with the right details, which project did you call about?\n1. RentMySite.ai – earn from your dormant space\n2. PartnerMyBusiness.ai – new income for your business\n\nYou can also reply here with your question.' }],
  },
  // RMS potential leads: site readiness + the investment, reply YES to go ahead (lib/site.js askReadiness)
  {
    name: 'rms_readiness_invest_v2',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for your interest in RentMySite.ai. To start earning from your site, two things come first.\n\n1. Site readiness (your part, done your way): a washroom, a power connection, a clean site, basic concreting and a gate. Please tell us what is already there.\n\n2. The investment is small to start: car parking and one-day events need little setup, and you get 50% of the site profit every month, far more than rent. Your free feasibility report shows the figures for your plot. How it works: rentmysite.ai/investment.html\n\nReply YES to go ahead. You then sign the agreement in your free dashboard (first tab), and once it is signed we create a WhatsApp group with your relationship manager to share your investment plan.' }],
  },
  // four "missed opportunity" messages for potential leads who go quiet (lib/site.js opportunityTick)
  {
    name: 'rms_opportunity_courts',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, an opportunity for your site: a pickleball court investment of about ₹20 lakh, with the site ready, can bring about ₹1.5 lakh a month in income. Your net profit share is about ₹50,000 a month, almost 25% return a year, against 2–3% from plain rent.\n\nCourts near you are filling up fast. You snooze, you lose.\n\nReply YES and we will share the plan for your site.' }],
  },
  {
    name: 'rms_opportunity_parking',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, did you know your site can start earning with car parking? Each car needs about 300–500 sq ft, so a 60×40 ft site holds about 6 cars, and parking needs only site readiness: basic concreting, a gate and lighting.\n\n9 out of 10 owners start with parking and add more streams later. Every month the site stays empty is income lost.\n\nReply YES and we will share the plan for your site.' }],
  },
  {
    name: 'rms_opportunity_hoarding',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, a site on a busy road can earn from advertising: a 20 ft hoarding costs about ₹2 lakh to put up, and brands pay every month to be seen there, on top of parking or other uses on the same site.\n\nThe best road spots go first. You snooze, you lose.\n\nReply YES and we will check your site for a hoarding.' }],
  },
  {
    name: 'rms_opportunity_ev',
    language: 'en',
    category: 'marketing',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, EV charging is growing fast in Bengaluru. Charging companies install 2–4 charging points on a site like yours and pay every month, and it fits next to parking, courts or a café.\n\nThe first sites in each area get the charging partners. Don\'t miss yours.\n\nReply YES and we will share the plan for your site.' }],
  },
  {
    // ready potentials without the complete KYC + legal opinion: the site is on hold (lib/site.js kycHold)
    name: 'rms_kyc_hold',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for going ahead with RentMySite.ai.\n\nTo take your site forward, two things are mandatory:\n1. Complete KYC in your dashboard (Profile & KYC): Aadhaar, PAN, bank details and a photo of each.\n2. A legal opinion on your property from your lawyer, uploaded in the same place.\n\nUntil you upload your KYC and legal opinion, your site will be on hold. When everything is in, press "All filled, send to RentMySite".\n\nDashboard: https://rentmysite.ai/login?next=business%23profile' }],
  },
  {
    // ready potentials without the complete KYC + legal opinion: the space is on hold (lib/site.js kycHold)
    name: 'pmb_kyc_hold',
    language: 'en',
    category: 'utility',
    type: 'template',
    components: [{ type: 'BODY', format: 'TEXT', example: { name: 'Ravi' }, text: 'Hi {{name}}, thank you for going ahead with PartnerMyBusiness.ai.\n\nTo take your space forward, two things are mandatory:\n1. Complete KYC in your dashboard (Profile & KYC): Aadhaar, PAN, bank details and a photo of each.\n2. A legal opinion on your property from your lawyer, uploaded in the same place.\n\nUntil you upload your KYC and legal opinion, your space will be on hold. When everything is in, press "All filled, send to PMB".\n\nDashboard: https://partnermybusiness.ai/login?next=business%23profile' }],
  },
];

async function createTemplates() {
  const out = [];
  for (const t of TEMPLATES) {
    try {
      await myop.createTemplate(t);
      out.push({ name: t.name, ok: true });
    } catch (e) {
      out.push({ name: t.name, ok: /exist/i.test(e.message), error: e.message });
    }
  }
  const c = db.settings.campaign;
  c.planTemplate = 'rms_followup_plan';
  c.helloTemplate = 'rms_followup_hello';
  cache.at = 0; // re-read the template list next time
  save();
  return out;
}

async function approvedNames() {
  cache.at = 0;
  return new Set((await templates()).filter((t) => t.status === 'approved').map((t) => t.name));
}

module.exports = { build, whenText, parseDate, createTemplates, approvedNames, TEMPLATES };
