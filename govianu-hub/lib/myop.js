// MyOperator API client. Request shapes come from MyOperator's official Postman collection
// (documenter.getpostman.com/view/38426694/2sAXqy3evq).
const { randomUUID } = require('crypto');
const { db } = require('./store');
const { plainAll } = require('./plain');

const BASE = process.env.MYOP_BASE || 'https://publicapi.myoperator.co';
const CALL_BASE = 'https://developers.myoperator.co';
const DRY_RUN = String(process.env.MYOP_DRY_RUN).toLowerCase() === 'true';

function configured() {
  return Boolean(process.env.MYOP_API_KEY && process.env.MYOP_COMPANY_ID);
}

// PartnerMyBusiness can have its own WhatsApp number (PMB_WA_PHONE_NUMBER_ID). If that number is in a different
// MyOperator account, PMB_MYOP_COMPANY_ID and PMB_MYOP_API_KEY are that account's; otherwise the main ones are used.
// Govianu (govianu.com) the same way: GOVIANU_WA_PHONE_NUMBER_ID, and GOVIANU_MYOP_COMPANY_ID / GOVIANU_MYOP_API_KEY /
// GOVIANU_WABA_ID if that number is in its own MyOperator account.
const EXTRA = { pmb: 'PMB', govianu: 'GOVIANU' };
// More Govianu WhatsApp numbers for the re-approach, in the same MyOperator account as the Govianu number:
//   GOV_REACH_NUMBERS=918047136491:<phone_number_id>,918047136490:<phone_number_id>
// A number in its OWN MyOperator account (n = 1, 2, 3 …):
//   GOV_REACH_1_NUMBER=918047136491  GOV_REACH_1_WA_PHONE_NUMBER_ID=…  GOV_REACH_1_MYOP_COMPANY_ID=…  GOV_REACH_1_MYOP_API_KEY=…  (GOV_REACH_1_WABA_ID=… optional)
// Each is sent from as 'govianu@<phone_number_id>'; replies to them are Govianu leads and are answered from that number.
const ten = (n) => String(n || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
const reachNumbers = () => {
  const out = String(process.env.GOV_REACH_NUMBERS || '').split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => { const [n, id] = s.split(':').map((x) => String(x || '').trim()); return { number: ten(n), id }; });
  for (let i = 1; i <= 9; i++) {
    const e = (k) => String(process.env[`GOV_REACH_${i}_${k}`] || '').trim();
    if (e('WA_PHONE_NUMBER_ID')) out.push({ number: ten(e('NUMBER')), id: e('WA_PHONE_NUMBER_ID'), company: e('MYOP_COMPANY_ID'), key: e('MYOP_API_KEY'), waba: e('WABA_ID') });
  }
  // added by an admin in the employee dashboard (Re-approach → Add a WhatsApp number); the API key is stored encrypted
  for (const n of db.settings?.reachNumbers || []) {
    if (!n.id || out.some((x) => x.id === n.id)) continue;
    const acct = n.account === 'main' && process.env.GOVIANU_MYOP_COMPANY_ID ? { company: process.env.MYOP_COMPANY_ID, key: process.env.MYOP_API_KEY }
      : n.company && n.keyEnc ? { company: n.company, key: (() => { try { return require('./gmail').dec(n.keyEnc); } catch { return ''; } })() } : {};
    out.push({ number: ten(n.number), id: n.id, company: acct.company, key: acct.key, waba: n.waba || '', added: true });
  }
  return out.filter((x) => x.id);
};
const reachOf = (brand) => { const id = String(brand || '').split('@')[1] || ''; return id ? reachNumbers().find((x) => x.id === id) || null : null; };
const ownReach = (brand) => { const r = reachOf(brand); return r && r.company && r.key ? r : null; };
const baseOf = (brand) => String(brand || '').split('@')[0];
const reachIdOf = (brand) => { const id = String(brand || '').split('@')[1] || ''; return id && reachNumbers().some((x) => x.id === id) ? id : ''; };
const envOf = (brand, k) => (brand = baseOf(brand), EXTRA[brand] ? String(process.env[`${EXTRA[brand]}_${k}`] || '').trim() : '');
const waIdOf = (brand) => envOf(brand, 'WA_PHONE_NUMBER_ID');
const ownAccount = (brand) => Boolean(envOf(brand, 'MYOP_COMPANY_ID') && envOf(brand, 'MYOP_API_KEY'));
const pmbWaId = () => waIdOf('pmb');
const pmbOwnAccount = () => ownAccount('pmb');
const extraWaIds = () => Object.keys(EXTRA).some((b) => waIdOf(b)) || reachNumbers().length > 0;
// the brand key for sending: 'pmb' / 'govianu' when that site has its own number, '' for the main one
const sendKey = (brand) => (reachIdOf(brand) && (ownReach(brand) || waIdOf(baseOf(brand))) ? brand : EXTRA[brand] && waIdOf(brand) ? brand : '');
// which site a WhatsApp number (phone_number_id) belongs to: 'pmb', 'govianu', or '' for the main one
const brandOfWaId = (id) => (id ? Object.keys(EXTRA).find((b) => waIdOf(b) && String(id) === waIdOf(b)) || (reachNumbers().some((x) => x.id === String(id)) ? 'govianu' : '') : '');
// the exact number they wrote to, to answer from it: 'govianu@<id>' for a re-approach number, else as brandOfWaId
const viaOfWaId = (id) => (id && reachNumbers().some((x) => x.id === String(id)) ? 'govianu@' + id : brandOfWaId(id));
function account(brand) {
  const own = ownReach(brand); if (own) return { company: own.company, key: own.key };
  if (ownAccount(brand)) return { company: envOf(brand, 'MYOP_COMPANY_ID'), key: envOf(brand, 'MYOP_API_KEY') };
  return { company: process.env.MYOP_COMPANY_ID, key: process.env.MYOP_API_KEY };
}

async function waRequest(method, pathname, body, brand) {
  const acct = account(brand);
  const res = await fetch(BASE + pathname, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${acct.key}`,
      'X-MYOP-COMPANY-ID': acct.company,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok || json.status === 'error') {
    const why = json.errors ? JSON.stringify(json.errors) : json.message || text.slice(0, 200);
    throw new Error(`MyOperator ${res.status}: ${why}`);
  }
  return json;
}

function splitPhone(phone) {
  // phone is "91XXXXXXXXXX"
  return { customer_country_code: phone.slice(0, phone.length - 10), customer_number: phone.slice(-10) };
}

function phoneNumberId(brand) {
  if (reachIdOf(brand)) return reachIdOf(brand);
  if (waIdOf(brand)) return waIdOf(brand);
  const id = db.settings.waPhoneNumberId || process.env.MYOP_WA_PHONE_NUMBER_ID;
  if (!id) throw new Error('WhatsApp phone_number_id not known yet – it is learned from the first incoming WhatsApp webhook, or set it in Settings');
  return id;
}

// Returns { messageId, refId }. brand 'pmb' sends from the PartnerMyBusiness number when it is set up.
async function send(phone, data, brand) {
  data = plainAll(data); // no emojis in any WhatsApp
  if (data.type === 'text' && !String(data.context?.body || '').trim()) throw new Error('Nothing to send: the message has only emojis, and messages go without emojis');
  const refId = randomUUID();
  if (DRY_RUN) {
    console.log(`[MYOP DRY RUN] → ${phone}${waIdOf(brand) ? ` (from the ${reachIdOf(brand) ? 'Govianu re-approach ' + reachIdOf(brand) : brand} number)` : ''}: ${JSON.stringify(data).slice(0, 160)}`);
    return { messageId: `dry-${refId}`, refId, from: phoneNumberIdSafe(brand) };
  }
  const r = await waRequest('POST', '/chat/messages', {
    phone_number_id: phoneNumberId(brand),
    ...splitPhone(phone),
    data,
    reply_to: null,
    myop_ref_id: refId,
    trail: { name: null },
  }, brand);
  return { messageId: r.data?.message_id || null, refId };
}
function phoneNumberIdSafe(brand) { try { return phoneNumberId(brand); } catch { return ''; } }

function sendText(phone, body, brand) {
  return send(phone, { type: 'text', context: { body, preview_url: false } }, brand);
}

// Tap-to-reply buttons (WhatsApp interactive "button" message, MyOperator Postman: "Interactive button type").
// Up to 3 buttons, titles up to 20 characters. Only inside the 24-hour window.
function sendButtons(phone, body, titles, brand) {
  const buttons = titles.slice(0, 3).map((t, i) => ({ type: 'reply', reply: { id: 'btn-' + (i + 1), title: String(t).slice(0, 20) } }));
  return send(phone, { type: 'interactive', context: { interactive_type: 'button', body: { text: String(body).slice(0, 1024) }, action: { buttons } } }, brand);
}

function sendTemplate(phone, templateName, { language = 'en', body, headerMediaUrl, brand } = {}) {
  const context = { template_name: templateName, language };
  if (headerMediaUrl) context.header = { media_url: headerMediaUrl };
  if (body && Object.keys(body).length) context.body = body;
  return send(phone, { type: 'template', language, context }, brand);
}

function sendMedia(phone, kind, link, caption, brand) {
  const filename = link.split('/').pop().split('?')[0] || 'file';
  const mime = { video: 'video/mp4', image: 'image/jpeg', document: 'application/pdf' }[kind];
  return send(phone, { type: kind, context: { link, filename, caption, mime_type: mime } }, brand);
}

// brand 'pmb' lists the PMB account's templates when PMB is in its own MyOperator account.
// Kept 5 minutes per account and shared by every screen; creating a template refreshes it.
const tplLists = new Map();
function listTemplates(brand, { fresh = false } = {}) {
  const key = String(account(brand).company || brand || '');
  const c = tplLists.get(key);
  if (!fresh && c && (c.pending || Date.now() - c.at < 5 * 60_000)) return c.pending || Promise.resolve(c.list);
  const pending = fetchTemplates(brand).then((list) => { tplLists.set(key, { at: Date.now(), list }); return list; },
    (e) => { if (c?.list) { tplLists.set(key, { at: Date.now() - 4 * 60_000, list: c.list }); return c.list; } tplLists.delete(key); throw e; });
  tplLists.set(key, { ...(c || {}), pending });
  return pending;
}
async function fetchTemplates(brand) {
  const out = [];
  for (let offset = 0; offset < 500; offset += 20) {
    const r = await waRequest('GET', `/chat/templates?limit=20&offset=${offset}`, undefined, brand);
    const rows = r.data?.results || [];
    out.push(...rows);
    if (rows.length < 20) break; // keep paging: new templates are usually at the end
  }
  return out.map((t) => {
    const body = (t.components || []).find((c) => c.type === 'BODY')?.text || '';
    const header = (t.components || []).find((c) => c.type === 'HEADER');
    return {
      name: t.name,
      status: t.waba_template_status || t.status,
      category: t.category,
      language: t.language,
      headerFormat: header?.format || null,
      variables: [...new Set([...body.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))],
      body,
    };
  });
}

// ---- Calling APIs (need the separate "Calling API token": Developer API → Calling APIs) ----
// Several MyOperator accounts (one number each). In .env, comma separated, "number:brand:calling-token":
//   MYOP_LINES=918047136491:govianu:<token>,918103990990:rentmysite:<token>,91XXXXXXXXXX:pmb:<token>
// brand: rentmysite or pmb (shown in that website's dashboard) or any other word, e.g. govianu (employee dashboard
// only). The token (Developer API → Calling APIs of that account) plays its recordings; leave it out to use
// MYOP_CALL_TOKEN. A MyOperator company id works in place of the number.
function lines() {
  return String(process.env.MYOP_LINES || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [id, brand, ...rest] = s.split(':').map((x) => (x || '').trim());
    return { id, digits: id.replace(/\D/g, '').slice(-10), brand: (brand || '').toLowerCase(), token: rest.join(':') };
  }).filter((l) => l.id);
}
// which line a call event came through (MyOperator puts the number / account in different fields)
const unknownLines = new Set();
function lineOf(ev) {
  const p = ev?.payload || {};
  const cands = [ev?.system_identifier, p.did, p.did_number, p.display_number, p.virtual_number, p.company_number, p.public_number, ev?.company_id, p.company_id]
    .filter((x) => x != null && x !== '' && typeof x !== 'object').map(String);
  const ls = lines();
  for (const c of cands) {
    const d = c.replace(/\D/g, '').slice(-10);
    const hit = ls.find((l) => l.id === c || (d.length === 10 && l.digits === d));
    if (hit) return hit;
  }
  // the Govianu MyOperator account (GOVIANU_MYOP_COMPANY_ID): every call on it is a Govianu call, whatever line number
  // MyOperator puts on it (8088 330 330 arrives as its internal number). It uses the Govianu line's token for recordings.
  const govCo = envOf('govianu', 'MYOP_COMPANY_ID');
  if (govCo && cands.includes(govCo)) {
    const gl = ls.find((l) => l.brand === 'govianu' && l.digits === '8088330330') || ls.find((l) => l.brand === 'govianu' && l.token) || null;
    return gl || { id: cands[0], digits: cands[0].replace(/\D/g, '').slice(-10), brand: 'govianu', token: '' };
  }
  const key = cands.join(' | ');
  if (key && ls.length && !unknownLines.has(key)) { unknownLines.add(key); console.log('[call] MyOperator line not in MYOP_LINES:', key); }
  return null;
}
const tokenFor = (lineId) => lines().find((l) => l.id === lineId)?.token || process.env.MYOP_CALL_TOKEN || '';
function callingConfigured() {
  return Boolean(process.env.MYOP_CALL_TOKEN || lines().some((l) => l.token));
}

async function recordingLink(file, lineId) {
  const token = tokenFor(lineId);
  if (!token) throw new Error('Set MYOP_CALL_TOKEN, or this line\'s token in MYOP_LINES (Developer API → Calling APIs), to play recordings');
  const url = `${CALL_BASE}/search/recordings/link?token=${encodeURIComponent(token)}&file=${encodeURIComponent(file)}`;
  const res = await fetch(url);
  const text = await res.text();
  // Response shape isn't documented beyond "returns a recording link": take the first https URL in it.
  const m = text.replace(/\\\//g, '/').match(/https:\/\/[^"'\s]+/);
  if (!res.ok || !m) throw new Error(`Recording link not available (${res.status})`);
  return m[0];
}

async function listUsers() {
  if (!callingConfigured()) return [];
  const url = `${CALL_BASE}/search/user?token=${encodeURIComponent(process.env.MYOP_CALL_TOKEN)}&page-size=100`;
  const res = await fetch(url);
  const json = await res.json().catch(() => ({}));
  const rows = json?.data?.hits || json?.data || json?.users || [];
  return Array.isArray(rows) ? rows : [];
}

// The WhatsApp Business Account id (needed to create templates). MyOperator's responses carry several ids
// (internal uuid, Meta's WABA id, …) and the field name isn't documented, so collect every candidate:
// MYOP_WABA_ID first, then every waba-like id on the WhatsApp phone numbers.
const goodWaba = {}; // brand ('' main, 'pmb') -> the WhatsApp Business Account id that worked
function collectWaba(obj, out, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return;
  for (const [k, v] of Object.entries(obj)) {
    if (/waba/i.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v)) out.add(String(v));
    else if (/waba/i.test(k) && v && typeof v === 'object') {
      for (const [k2, v2] of Object.entries(v)) if (/(^id$|waba|meta|account)/i.test(k2) && (typeof v2 === 'string' || typeof v2 === 'number')) out.add(String(v2));
      collectWaba(v, out, depth + 1);
    } else if (v && typeof v === 'object') collectWaba(v, out, depth + 1);
  }
}
async function wabaCandidates(brand) {
  const b = ownReach(brand) ? brand : EXTRA[brand] ? brand : '';
  const out = new Set();
  if (goodWaba[b]) out.add(goodWaba[b]);
  const env = ownReach(b) ? ownReach(b).waba : b ? envOf(b, 'WABA_ID') : process.env.MYOP_WABA_ID;
  if (env) out.add(env);
  const p = await waRequest('GET', '/chat/phonenumbers?limit=10&offset=0&expand=waba_account', undefined, b).catch(() => null);
  for (const row of p?.data?.results || []) collectWaba(row, out);
  return [...out];
}
async function wabaId() {
  const c = await wabaCandidates();
  if (!c.length) throw new Error('Could not find the WhatsApp Business Account id – add MYOP_WABA_ID to the Hub .env');
  return c.join(' / ');
}

async function createTemplate(t, brand) {
  tplLists.clear();
  if (DRY_RUN) {
    console.log('[MYOP DRY RUN] create template', t.name);
    return { data: { id: 'dry' } };
  }
  const b = ownReach(brand) ? brand : EXTRA[brand] ? brand : '';
  const cands = await wabaCandidates(b);
  let last = new Error(`no WhatsApp Business Account id found – add ${b ? EXTRA[b] + '_WABA_ID' : 'MYOP_WABA_ID'} to the hub .env (Meta Business Suite → WhatsApp accounts → the account's ID)`);
  for (const id of cands) {
    try {
      const r = await waRequest('POST', '/chat/templates', { ...t, waba_id: id }, b);
      goodWaba[b] = id;
      console.log('[templates] created', t.name, 'waba', id, JSON.stringify(r).slice(0, 300));
      return r;
    } catch (e) {
      last = e;
      if (!/waba/i.test(e.message)) throw e; // a real error about the template itself
    }
  }
  throw new Error(`${last.message} (tried: ${cands.join(', ')})`);
}

function obdConfigured() {
  return Boolean(process.env.MYOP_OBD_API_KEY && process.env.MYOP_OBD_SECRET && process.env.MYOP_PUBLIC_IVR_ID && process.env.MYOP_COMPANY_ID);
}

// OBD API, type 1: user dialer (agent's MyOperator user id) or anonymous dialer (agent's phone number)
async function clickToCall({ customer, userId, agentPhone, reference, brand }) {
  if (!obdConfigured()) throw new Error('Click-to-call is not set up: add MYOP_OBD_API_KEY, MYOP_OBD_SECRET and MYOP_PUBLIC_IVR_ID to the Hub .env');
  if (!userId && !agentPhone) throw new Error('Your MyOperator user is not linked and no phone is saved on your profile');
  const body = {
    company_id: process.env.MYOP_COMPANY_ID,
    secret_token: process.env.MYOP_OBD_SECRET,
    type: '1',
    number: '+' + customer,
    public_ivr_id: process.env.MYOP_PUBLIC_IVR_ID,
    reference_id: reference || randomUUID(),
    max_call_duration: 1800,
    call_hold: true,
  };
  if (userId) body.user_id = userId;
  else body.number_2 = '+' + agentPhone;
  const callerId = envOf(brand, 'CALLER_ID') || process.env.MYOP_CALLER_ID;
  if (callerId) body.caller_id = callerId;
  if (DRY_RUN) {
    console.log('[MYOP DRY RUN] click-to-call', JSON.stringify({ ...body, secret_token: '***' }));
    return { status: 'success', dryRun: true };
  }
  const res = await fetch('https://obd-api.myoperator.co/obd-api-v1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.MYOP_OBD_API_KEY },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === 'error') throw new Error(`MyOperator call ${res.status}: ${json.details || json.message || JSON.stringify(json).slice(0, 200)}`);
  return json;
}

module.exports = { sendButtons, wabaCandidates, waRequest, wabaId, createTemplate, obdConfigured, clickToCall, configured, callingConfigured, sendText, sendTemplate, sendMedia, listTemplates, recordingLink, listUsers, lines, lineOf, DRY_RUN , brandOfWaId, viaOfWaId, reachNumbers, ownReach, pmbWaId, pmbOwnAccount, waIdOf, sendKey, extraWaIds };
