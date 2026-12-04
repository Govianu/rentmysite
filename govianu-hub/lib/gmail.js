// "Connect my Gmail": an employee allows the dashboard to send email as them (Google sign-in, gmail.send only – the
// dashboard can never read their mail). Their DPR then goes from their own Gmail address and lands in their Sent folder.
// Setup (once, by an admin): GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in .env – see README.
const crypto = require('crypto');

const SCOPE_SEND = 'https://www.googleapis.com/auth/gmail.send';
const configured = () => Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);

// refresh tokens are stored encrypted (AES-256-GCM, key from JWT_SECRET)
const key = () => crypto.createHash('sha256').update(String(process.env.JWT_SECRET || 'dev-only-secret-change-me') + '|gmail').digest();
function enc(s) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(s), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}
function dec(s) {
  const [iv, tag, ct] = String(s).split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

// state = uid.time.signature, so the answer from Google can only finish the connection for the person who started it
const sign = (x) => crypto.createHmac('sha256', key()).update(x).digest('base64url').slice(0, 32);
const makeState = (uid) => { const x = `${uid}.${Date.now()}`; return `${x}.${sign(x)}`; };
function checkState(state, uid) {
  const [u, t, s] = String(state || '').split('.');
  return u === uid && s === sign(`${u}.${t}`) && Date.now() - Number(t) < 15 * 60_000;
}

function authUrl({ redirectUri, state, hint }) {
  const q = new URLSearchParams({ client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code',
    scope: `openid email ${SCOPE_SEND}`, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
  if (hint) q.set('login_hint', hint);
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}

async function token(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET, ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error_description || j.error || 'Google said no'); e.code = j.error; throw e; }
  return j;
}

// the code Google sends back → { email, refresh } (throws if the "send email" box was not ticked)
async function exchange(code, redirectUri) {
  const j = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!String(j.scope || '').split(' ').includes(SCOPE_SEND)) { const e = new Error('noscope'); e.code = 'noscope'; throw e; }
  if (!j.refresh_token) { const e = new Error('norefresh'); e.code = 'norefresh'; throw e; }
  let email = '';
  try { email = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()).email || ''; } catch { /* no id token */ }
  return { email, refresh: j.refresh_token };
}

const access = new Map(); // refresh token → { token, exp }
async function accessToken(refresh) {
  const hit = access.get(refresh);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const j = await token({ grant_type: 'refresh_token', refresh_token: refresh });
  access.set(refresh, { token: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 });
  return j.access_token;
}

// send a plain-text email as the person. Throws err.lost = true when the connection no longer works (they removed it
// in their Google account, changed password…) so the caller can ask them to connect again.
let sender = async ({ refresh, from, fromName, to, cc, replyTo, subject, text }) => {
  let tk;
  try { tk = await accessToken(refresh); } catch (e) { if (e.code === 'invalid_grant') e.lost = true; throw e; }
  const MailComposer = require('nodemailer/lib/mail-composer');
  const raw = await new MailComposer({ from: fromName ? { name: String(fromName).replace(/["<>]/g, ''), address: from } : from, to, cc, replyTo, subject, text }).compile().build();
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST',
    headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' }, body: JSON.stringify({ raw: raw.toString('base64url') }) });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const e = new Error('Gmail: ' + (j.error?.message || r.status));
    if (r.status === 401 || r.status === 403) { e.lost = true; access.delete(refresh); }
    throw e;
  }
  return r.json();
};

async function revoke(refresh) {
  try { await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(refresh), { method: 'POST' }); } catch { /* best effort */ }
  access.delete(refresh);
}

module.exports = { configured, enc, dec, makeState, checkState, authUrl, exchange, send: (m) => sender(m), revoke, setSender: (fn) => { sender = fn; } };
