// Public form handler for the plain-HTML company website (no WordPress): enquiry, brochure and joint-venture forms
// post here as ordinary HTML forms. Each one is emailed to the sales inbox and kept in DATA_DIR/site-enquiries.jsonl,
// then the visitor is sent back to the page they came from (#enquiry-sent / #enquiry-error), or, for a brochure, to
// the brochure PDF on Google Drive.
//
// Settings (.env):
//   SITE_ENQUIRY_TO  where the emails go (falls back to the CRM mailbox's own address, with a warning)
//   SITE_ORIGIN      the website; visitors are only ever sent back to pages on it (default https://govianu.com)
// Mail goes out through lib/mail with the CRM mailbox (CRM_SMTP_*), Reply-To set to the visitor when they gave an email.
const fs = require('fs');
const path = require('path');
const express = require('express');
const crypto = require('crypto');

// Spam: links, betting/crypto/SEO words or foreign scripts in the name or message never reach the inbox or the CRM
// (the bot is still told "sent", so it learns nothing). Kept in site-enquiries.jsonl with spam: true.
const SPAM_LINK = /https?:\/\/|www\.|\[url|<a\s|\.(ru|xyz|top|click|link|shop)\b/i;
const SPAM_WORDS = /\b(casino|betting|1xbet|bet365|crypto|bitcoin|forex|porn|sex|viagra|cialis|backlinks?|seo services?|promo ?code|bonus code|loan offer|telegram|whatsapp me at)\b/i;
const FOREIGN = /[\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\u0E00-\u0E7F]/;
const spamOf = (...parts) => { const t = parts.join(' '); return SPAM_LINK.test(t) ? 'link' : SPAM_WORDS.test(t) ? 'words' : FOREIGN.test(t) ? 'script' : ''; };
// a real phone number: Indian 10 digits (6-9 first, with or without 0 / 91 in front), or an international one typed with +
function phoneOk(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (/^\s*\+/.test(String(raw || '')) && !d.startsWith('91')) return d.length >= 8 && d.length <= 14;
  const ten = d.length === 10 ? d : d.length === 11 && d[0] === '0' ? d.slice(1) : d.length === 12 && d.startsWith('91') ? d.slice(2) : '';
  return /^[6-9]\d{9}$/.test(ten) && !/^(\d)\1{9}$/.test(ten);
}

const LABELS = {
  x_property_type: 'Property type', x_land_area: 'Land area', x_road_width: 'Road width', x_sharing_ratio: 'Sharing ratio',
  x_expected_advance: 'Expected advance', x_goodwill: 'Goodwill', x_site_location: 'Site location', x_maps_pin: 'Google Maps pin',
  x_loi: 'LOI requirement',
};
const DRIVE_ID = /^[A-Za-z0-9_-]{20,80}$/;
const EMAIL = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,190}\.[A-Za-z]{2,24}$/;

const clean = (v, max = 300) => String(v == null ? '' : Array.isArray(v) ? v[0] : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/\s+/g, ' ');

function createSiteForms(opts = {}) {
  const env = opts.env || process.env;
  const sendMail = opts.sendMail || require('./mail').sendMail;
  const dataDir = opts.dataDir || require('./store').DATA_DIR;
  const nowMs = opts.now || (() => Date.now());
  const origin = String(env.SITE_ORIGIN || 'https://govianu.com').replace(/\/+$/, '');
  const perIp = Number(env.SITE_FORM_PER_HOUR || 6);
  const hits = new Map(); // ip -> [times]
  let allHits = [];

  // ── Google reCAPTCHA ("I'm not a robot", with the picture puzzles when Google is unsure) once both keys are in .env:
  //   RECAPTCHA_SITE_KEY / RECAPTCHA_SECRET  (google.com/recaptcha/admin, type v2 checkbox, domain govianu.com)
  // The page asks GET /site/captcha which kind to show, so the key never has to be in the website's code.
  const rcSite = String(env.RECAPTCHA_SITE_KEY || '').trim(), rcSecret = String(env.RECAPTCHA_SECRET || '').trim();
  const recaptchaOn = Boolean(rcSite && rcSecret);
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  async function recaptchaOk(token, ip) {
    if (!token) return false;
    try {
      const r = await fetchFn('https://www.google.com/recaptcha/api/siteverify', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ secret: rcSecret, response: String(token).slice(0, 4000), remoteip: ip || '' }) });
      const j = await r.json();
      if (!j.success) console.warn('[site-forms] reCAPTCHA said no:', (j['error-codes'] || []).join(', '));
      return j.success === true;
    } catch (e) { console.error('[site-forms] reCAPTCHA check failed:', e.message); return false; }
  }

  // ── fallback security check while reCAPTCHA is not set up (our own sum, no outside service): GET /site/captcha gives a small sum and a signed key;
  // the form sends the answer back with the key. Each key works once, for 2 hours.
  const keyFile = path.join(dataDir, 'site-captcha.key');
  let secret = env.SITE_CAPTCHA_SECRET || '';
  if (!secret) { try { secret = fs.readFileSync(keyFile, 'utf8').trim(); } catch { /* first run */ } }
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(keyFile, secret, { mode: 0o600 }); } catch (e) { console.error('[site-forms] could not save the captcha key:', e.message); } }
  const sign = (x) => crypto.createHmac('sha256', secret).update(x).digest('base64url').slice(0, 32);
  const usedKeys = new Map(); // nonce -> expiry
  const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  function newCaptcha() {
    const a = 2 + crypto.randomInt(8), b = 1 + crypto.randomInt(9);
    const exp = Math.floor(nowMs() / 1000) + 7200, nonce = crypto.randomBytes(9).toString('base64url');
    return { q: `${a} + ${WORDS[b]}`, k: `${exp}.${nonce}.${sign(`${exp}.${nonce}.${a + b}`)}` };
  }
  function captchaOk(k, ans) {
    const [exp, nonce, sig] = String(k || '').split('.');
    const n = String(ans || '').trim();
    if (!exp || !nonce || !sig || !/^\d{1,3}$/.test(n) || Number(exp) < nowMs() / 1000) return false;
    const want = Buffer.from(sign(`${exp}.${nonce}.${Number(n)}`)), got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got) || usedKeys.has(nonce)) return false;
    const t = nowMs() / 1000;
    for (const [x, e] of usedKeys) if (e < t) usedKeys.delete(x);
    usedKeys.set(nonce, Number(exp));
    return true;
  }

  function inbox() {
    if (env.SITE_ENQUIRY_TO) return env.SITE_ENQUIRY_TO;
    const from = String(env.CRM_MAIL_FROM || env.CRM_SMTP_USER || env.MAIL_FROM || '');
    const addr = (from.match(/<([^>]+)>/) || [null, from])[1];
    console.warn('[site-forms] SITE_ENQUIRY_TO is not set; sending website enquiries to the CRM mailbox');
    return addr;
  }
  function limited(ip) {
    const t = nowMs(), hour = 3600e3;
    const list = (hits.get(ip) || []).filter((x) => t - x < hour);
    allHits = allHits.filter((x) => t - x < hour);
    if (list.length >= perIp || allHits.length >= 300) { hits.set(ip, list); return true; }
    list.push(t); allHits.push(t); hits.set(ip, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < hour)) hits.delete(k);
    return false;
  }
  function backUrl(v) {
    const s = clean(v, 500).split('#')[0];
    try {
      const u = new URL(s);
      if (u.origin === origin) return u.origin + u.pathname;
    } catch { /* not a URL */ }
    return origin + '/';
  }

  const router = express.Router();
  router.use(express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 60 }));

  router.get('/captcha', (req, res) => {
    const o = String(req.get('origin') || '');
    if (o === origin || o === origin.replace('://', '://www.')) { res.set('Access-Control-Allow-Origin', o); res.set('Vary', 'Origin'); }
    res.set('Cache-Control', 'no-store');
    res.json(recaptchaOn ? { recaptcha: rcSite } : newCaptcha());
  });

  router.post('/enquiry', async (req, res) => {
    const b = req.body || {};
    const back = backUrl(b.back);
    const go = (hash) => res.redirect(303, back + hash);
    // bots: the hidden "website" box is filled in, or the form was sent within 2 seconds of the page opening
    // (t is filled in by the page's script; a bot posting straight to us has none)
    const t = parseInt(b.t, 10);
    if (clean(b.website) || !t || nowMs() / 1000 - t < 3) return go('#enquiry-sent');
    if (limited(req.ip || '')) return go('#enquiry-error');
    if (!(recaptchaOn ? await recaptchaOk(b['g-recaptcha-response'], req.ip) : captchaOk(b.cap_k, b.cap_a))) return go('#enquiry-check');

    const name = oneLine(b.gv_name, 80);
    const phone = oneLine(b.gv_phone, 20);
    const digits = phone.replace(/\D/g, '');
    const email = oneLine(b.gv_email, 120);
    const okEmail = EMAIL.test(email);
    const project = oneLine(b.gv_project, 120);
    const msg = clean(b.gv_msg, 1000);
    const brochure = oneLine(b.gv_brochure, 80);
    const fileId = oneLine(b.gv_brochure_file, 100);
    const jv = clean(b.kind, 10) === 'jv';
    if (!name || digits.length < 10 || digits.length > 13 || !phoneOk(phone) || (email && !okEmail) || ((brochure || jv) && !okEmail)) return go('#enquiry-error');
    const spam = spamOf(name, msg, email, project, brochure);
    if (spam) {
      try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(path.join(dataDir, 'site-enquiries.jsonl'), JSON.stringify({ at: new Date(nowMs()).toISOString(), spam, name, phone, email, project, msg, page: back, ip: req.ip || '' }) + '\n'); } catch { /* ignore */ }
      return go('#enquiry-sent');
    }

    const kind = jv ? 'Joint venture proposal' : brochure ? 'Brochure request' : 'New website enquiry';
    const lines = [`Name: ${name}`, `Mobile: ${phone}`, `Email: ${email || '-'}`, `Project: ${project || '-'}`];
    if (brochure) lines.push(`Brochure: ${brochure}`);
    for (const [k, label] of Object.entries(LABELS)) if (b[k] != null && clean(b[k])) lines.push(`${label}: ${oneLine(b[k], 300)}`);
    lines.push(`Message: ${msg || '-'}`, `Page: ${back}`, `Time: ${new Date(nowMs()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
    const text = lines.join('\n');
    const subject = `${kind}: ${project || name}`;

    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(path.join(dataDir, 'site-enquiries.jsonl'), JSON.stringify({ at: new Date(nowMs()).toISOString(), kind, name, phone, email, project, brochure, msg, page: back, jv: jv ? Object.fromEntries(Object.keys(LABELS).map((k) => [k, oneLine(b[k], 300)])) : undefined }) + '\n');
    } catch (e) { console.error('[site-forms] could not save the enquiry:', e.message); }
    // into the CRM (Website enquiries), where it is given to someone in Sales
    if (opts.onEnquiry) Promise.resolve().then(() => opts.onEnquiry({ at: new Date(nowMs()).toISOString(), kind, name, phone, email: okEmail ? email : '', project, brochure, msg, page: back })).catch((e) => console.error('[site-forms] CRM:', e.message));
    try {
      await sendMail(inbox(), subject, text, { brand: 'crm', replyTo: okEmail ? email : undefined, fromName: 'Govianu website' });
    } catch (e) {
      console.error('[site-forms] email failed:', e.message); // the enquiry is still saved in site-enquiries.jsonl
    }
    // the visitor gets the brochure by email too (the new tab with the PDF is easy to miss or blocked on phones)
    if (brochure && okEmail) {
      const what = project || brochure.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const link = DRIVE_ID.test(fileId) ? `https://drive.google.com/file/d/${fileId}/view` : '';
      const phoneTxt = env.SITE_PHONE_TXT || '+91 80883 30330';
      const body = `Hi ${name},\n\nThank you for your interest in ${what}.\n\n` + (link ? `Here is the brochure:\n${link}\n\n` : 'Our team will send you the brochure shortly.\n\n') +
        `Our team will also call you to answer any questions or to plan a site visit. You can call us any time on ${phoneTxt}.\n\nGovianu\n${origin}`;
      sendMail(email, `Your Govianu brochure – ${what}`, body, { brand: 'crm', replyTo: inbox(), fromName: 'Govianu' }).catch((e) => console.error('[site-forms] brochure email to the visitor failed:', e.message));
    }
    if (brochure && DRIVE_ID.test(fileId)) return res.redirect(303, `https://drive.google.com/file/d/${fileId}/view`);
    return go('#enquiry-sent');
  });

  router.use((req, res) => res.status(404).type('text').send('Not found'));
  return router;
}

module.exports = { createSiteForms, spamOf, phoneOk };
