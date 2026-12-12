// Email via SMTP (Zoho / Gmail / Brevo SMTP relay), from each business's own mailbox:
//   RentMySite (and sign-in codes, staff alerts): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM
//   PartnerMyBusiness leads:                      PMB_SMTP_HOST, PMB_SMTP_PORT, PMB_SMTP_USER, PMB_SMTP_PASS, PMB_MAIL_FROM
//                                                 (falls back to the RentMySite mailbox when not set)
//   Govianu employee dashboard (reset codes, DPRs, HR alerts): CRM_SMTP_HOST, CRM_SMTP_PORT, CRM_SMTP_USER, CRM_SMTP_PASS,
//                                                 CRM_MAIL_FROM, e.g. "Govianu <support@govianu.com>" (same fallback)
// Without SMTP settings, emails go to data/outbox/ (dev only).
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const { DATA_DIR } = require('./store');

const transports = {};

function settings(brand) {
  const p = brand === 'pmb' && process.env.PMB_SMTP_HOST ? 'PMB_' : brand === 'crm' && process.env.CRM_SMTP_HOST ? 'CRM_' : '';
  const s = {
    key: p || 'default',
    host: process.env[`${p}SMTP_HOST`],
    port: Number(process.env[`${p}SMTP_PORT`] || 465),
    user: process.env[`${p}SMTP_USER`],
    pass: process.env[`${p}SMTP_PASS`],
  };
  s.from = process.env[`${p}MAIL_FROM`] || s.user;
  return s;
}

function mailConfigured(brand) {
  const s = settings(brand);
  return Boolean(s.host && s.user && s.pass);
}

// opts: a brand string ('pmb'), or { brand, cc, replyTo, fromName } – fromName shows as the sender's name
// (the address stays the mailbox's own, so the mail is not rejected as spoofed)
async function sendMail(to, subject, text, opts) {
  const o = typeof opts === 'object' && opts ? opts : { brand: opts };
  const s = settings(o.brand);
  if (!(s.host && s.user && s.pass)) {
    const dir = path.join(DATA_DIR, 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${Date.now()}-${String(to).replace(/[^\w.@-]/g, '_')}.txt`), `${o.fromAddress ? 'From: ' + o.fromAddress + '\n' : ''}To: ${to}\n${o.cc ? 'Cc: ' + o.cc + '\n' : ''}${o.replyTo ? 'Reply-To: ' + o.replyTo + '\n' : ''}Subject: ${subject}\n\n${text}`);
    return;
  }
  transports[s.key] ||= nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, auth: { user: s.user, pass: s.pass } });
  const addr = (String(s.from).match(/<([^>]+)>/) || [null, s.from])[1];
  // fromAddress: another address of the same mailbox (an alias such as info@) – the mailbox must allow sending as it
  const from = o.fromName || o.fromAddress ? { name: String(o.fromName || '').replace(/["<>]/g, ''), address: o.fromAddress || addr } : s.from;
  await transports[s.key].sendMail({ from, to, cc: o.cc, replyTo: o.replyTo, subject, text });
}

module.exports = { sendMail, mailConfigured };
