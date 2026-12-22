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

  router.post('/enquiry', async (req, res) => {
    const b = req.body || {};
    const back = backUrl(b.back);
    const go = (hash) => res.redirect(303, back + hash);
    // bots: the hidden "website" box is filled in, or the form was sent within 2 seconds of the page opening
    const t = parseInt(b.t, 10);
    if (clean(b.website) || (t && nowMs() / 1000 - t < 2)) return go('#enquiry-sent');
    if (limited(req.ip || '')) return go('#enquiry-error');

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
    if (!name || digits.length < 10 || digits.length > 13 || (email && !okEmail) || ((brochure || jv) && !okEmail)) return go('#enquiry-error');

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

module.exports = { createSiteForms };
