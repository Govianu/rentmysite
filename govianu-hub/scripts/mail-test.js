// Checks the employee dashboard's email settings and says in plain words what is wrong. Never prints the password.
//   node scripts/mail-test.js                 – connect and log in only
//   node scripts/mail-test.js you@gmail.com   – also send a test email there
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const nodemailer = require('nodemailer');

const p = process.env.CRM_SMTP_HOST ? 'CRM_' : '';
const host = process.env[`${p}SMTP_HOST`], port = Number(process.env[`${p}SMTP_PORT`] || 465);
const user = process.env[`${p}SMTP_USER`], pass = process.env[`${p}SMTP_PASS`] || '';
const from = process.env[`${p}MAIL_FROM`] || user;
const to = process.argv[2];

console.log(`Using the ${p ? 'CRM_SMTP_*' : 'SMTP_* (no CRM_SMTP_HOST set)'} settings`);
console.log(`  host ${host || '(missing)'}  port ${port}  user ${user || '(missing)'}  password ${pass ? pass.length + ' characters' : '(missing)'}`);
console.log(`  from ${from || '(missing)'}`);
if (!host || !user || !pass) { console.log('\n✗ Settings are missing in .env – add the host, user and password.'); process.exit(1); }
const fromAddr = (String(from).match(/<([^>]+)>/) || [null, from])[1];
if (fromAddr && user && fromAddr.toLowerCase() !== user.toLowerCase()) console.log(`\n! The "from" address (${fromAddr}) is not the login (${user}). Zoho and Gmail refuse that unless it is an alias of the same mailbox.`);

const hint = (e) => {
  const m = `${e.code || ''} ${e.responseCode || ''} ${e.message}`;
  if (/EAUTH|535|534|Invalid login|authentication/i.test(m) && /zoho\.in$/i.test(host)) return 'Zoho refused the login on smtp.zoho.in. govianu.com mail is on Zoho\'s .com servers, so set CRM_SMTP_HOST=smtp.zoho.com and try again. If that also fails, the password must be a Zoho app password (Settings → Security → App passwords).';
  if (/EAUTH|535|534|Invalid login|authentication/i.test(m)) return 'The mail server refused the user / password. For Zoho with two-step login, and for Gmail, the password must be an app-specific password (Zoho: Settings → Security → App passwords; Google: myaccount.google.com/apppasswords), not the normal login password.';
  if (/ETIMEDOUT|ECONNECTION|ECONNREFUSED|ESOCKET|timeout/i.test(m)) return `Could not reach ${host}:${port}. The VPS may block this port – try ${port === 465 ? 'SMTP_PORT=587' : 'SMTP_PORT=465'} (CRM_SMTP_PORT), or ask the hosting company to open outgoing mail ports.`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return `The host name "${host}" does not exist. For govianu.com (Zoho) it is smtp.zoho.com; for Gmail smtp.gmail.com.`;
  if (/553|relay|not allowed|sender/i.test(m)) return 'The mail server will not send "from" that address. Set CRM_MAIL_FROM to the same mailbox as CRM_SMTP_USER, e.g. Govianu <support@govianu.com>.';
  if (/certificate|self.signed|SSL|wrong version/i.test(m)) return 'An SSL problem – port 465 needs SSL, port 587 uses STARTTLS. Check the port matches what your mail provider says.';
  return 'See the message above.';
};

(async () => {
  const t = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass }, connectionTimeout: 15000 });
  try { await t.verify(); console.log('\n✓ Connected and logged in to the mail server.'); }
  catch (e) { console.log(`\n✗ ${e.message}\n→ ${hint(e)}`); process.exit(1); }
  if (!to) { console.log('Add an email address after the command to send a test email.'); return; }
  try { const r = await t.sendMail({ from, to, subject: 'Govianu dashboard – test email', text: 'If you can read this, the dashboard can send email (password reset codes, DPRs, HR alerts).' }); console.log(`✓ Test email sent to ${to} (${r.response}). Check the inbox and the spam folder.`); }
  catch (e) { console.log(`\n✗ Sending failed: ${e.message}\n→ ${hint(e)}`); process.exit(1); }
})();
