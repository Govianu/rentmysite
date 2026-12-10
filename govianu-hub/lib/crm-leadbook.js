// Each Sales person's own lead sheet (the numbers they call and the status they keep), linked as a Google Sheet or
// uploaded as .xlsx / .csv on their dashboard. The hub reads every tab, finds the number and status columns by their
// headings, and keeps { phone -> name, status, feedback } per person. Their connected calls are then matched to it:
// a connected call to a number whose status says interested / JV / hot / site visit … is a potential lead.
//
// A Google Sheet must be shared with the service account (GOOGLE_SERVICE_ACCOUNT_FILE) as a Viewer; it is read again
// every LEADBOOK_SYNC_MIN minutes (default 30) and when the person presses Sync.
const fs = require('fs');
const store = require('./store');

const POTENTIAL = /interest|potential|\bhot\b|\bwarm\b|site\s*visit|visit\s*(fixed|done|planned)|meeting|negotiat|\bjv\b|joint\s*venture|qualified|ready\s*to|deal|token|booking/i;
const NOT = /not\s*-?\s*interest|no\s*interest|uninterest|dis\s*interest|not\s*potential|not\s*ready|dropped|lost|\bdnd\b|wrong/i;
const isPotential = (status) => Boolean(status && POTENTIAL.test(status) && !NOT.test(status));

const book = () => (store.db.leadBook ||= {});
const clean = (x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
// "98450 12345", "+91-98450-12345", 9845012345.0 → 919845012345 (Indian mobiles); other numbers as digits
function phoneOf(v) {
  let s = clean(v); if (/^\d(\.\d+)?e\+?\d+$/i.test(s)) s = Number(s).toFixed(0); // Excel: 9.845012345E9
  let d = s.replace(/\.0+$/, '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10 && /^[6-9]/.test(d)) return '91' + d;
  if (d.length === 12 && d.startsWith('91')) return d;
  return d.length >= 10 && d.length <= 13 ? store.normPhone(d) || d : '';
}

// one tab: find the heading row, then the number / status / name / feedback columns
function readTab(rows) {
  rows = (rows || []).map((r) => (r || []).map(clean));
  const isPhoneHead = (c) => /phone|mobile|number|contact|\bno\b|whats\s*app|cell/i.test(c) && !/s\.?\s*no|sl\.?\s*no|serial|^no\.?$|sr\.?\s*no/i.test(c);
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) if (rows[i].some(isPhoneHead) && rows[i].filter(Boolean).length >= 2) { hi = i; break; }
  const head = hi > -1 ? rows[hi] : [];
  const col = (re, not) => head.findIndex((c) => re.test(c) && !(not && not.test(c)));
  let cPhone = hi > -1 ? head.findIndex(isPhoneHead) : -1;
  const body = rows.slice(hi + 1);
  // no heading: the column where most cells look like phone numbers
  if (cPhone < 0) {
    const score = {};
    for (const r of body.slice(0, 200)) r.forEach((c, i) => { if (phoneOf(c)) score[i] = (score[i] || 0) + 1; });
    const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    if (!best || best[1] < 3) return { leads: [], statusCol: '' };
    cPhone = +best[0];
  }
  // the status column: "Present status", "Status", "Lead status"…; the newest dated status column wins if there are several
  let cStatus = -1;
  head.forEach((c, i) => { if (/status|stage|lead\s*type|category|disposition/i.test(c) && !/date|earlier|previous|old/i.test(c)) cStatus = cStatus < 0 || /present|current|latest/i.test(c) ? i : cStatus; });
  const cName = col(/name|client|customer/i, /lead\s*owner|owner|assigned|employee|project/i);
  const cFeed = col(/feedback|remark|note|comment|response|discussion/i);
  const leads = [];
  for (const r of body) {
    const phone = phoneOf(r[cPhone]);
    if (!phone) continue;
    leads.push({ phone, name: cName > -1 ? r[cName] || '' : '', status: cStatus > -1 ? r[cStatus] || '' : '', feedback: cFeed > -1 ? (r[cFeed] || '').slice(0, 300) : '' });
  }
  return { leads, statusCol: cStatus > -1 ? head[cStatus] : '' };
}

// every tab of a file → this person's lead book (later rows win: the newest status of a number)
function save(uid, tabs, from) {
  const map = {}, statuses = {}, cols = [];
  for (const t of tabs) {
    const r = readTab(t.rows);
    if (r.statusCol) cols.push(t.name ? `${t.name}: ${r.statusCol}` : r.statusCol);
    for (const l of r.leads) {
      const old = map[l.phone];
      map[l.phone] = { name: l.name || old?.name || '', status: l.status || old?.status || '', feedback: l.feedback || old?.feedback || '', tab: t.name || '' };
    }
  }
  const all = Object.values(map);
  if (!all.length) throw Object.assign(new Error('No phone numbers found. The sheet needs a column headed Phone / Number / Mobile with the numbers in it.'), { status: 400 });
  for (const l of all) if (l.status) statuses[l.status] = (statuses[l.status] || 0) + 1;
  const prev = book()[uid] || {};
  book()[uid] = { ...prev, ...from, at: Date.now(), error: '', map, numbers: all.length, potential: all.filter((l) => isPotential(l.status)).length,
    statusCols: cols.slice(0, 6), statuses: Object.entries(statuses).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([s, n]) => ({ s, n, potential: isPotential(s) })) };
  store.save();
  return info(uid);
}

// .xlsx (every tab) or .csv
function fromUpload(uid, buf, name = '') {
  if (!Buffer.isBuffer(buf) || !buf.length) throw Object.assign(new Error('Choose your leads file (.xlsx or .csv)'), { status: 400 });
  let tabs;
  if (buf[0] === 0x50 && buf[1] === 0x4b) tabs = require('./xlsx').readXlsxSheets(buf).map((s) => ({ name: s.name, rows: s.rows }));
  else {
    const text = buf.toString('utf8').replace(/^﻿/, '');
    if (/[\x00-\x08]/.test(text.slice(0, 2000))) throw Object.assign(new Error('Please save the file as .xlsx or .csv (Excel: File → Save as)'), { status: 400 });
    tabs = [{ name: '', rows: require('csv-parse/sync').parse(text, { relax_column_count: true, skip_empty_lines: true, bom: true }) }];
  }
  return save(uid, tabs, { source: 'upload', file: String(name).slice(0, 120), sheetId: '' });
}

// a Google Sheet shared with the service account
let api = null; // replaced in tests: async (sheetId) => [{ name, rows }]
async function readGoogle(sheetId) {
  if (api) return api(sheetId);
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw Object.assign(new Error('Google Sheets is not set up on the server – upload the file instead'), { status: 400 });
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}`;
  let titles;
  try { titles = ((await c.request({ url: base + '?fields=sheets.properties(title,hidden)' })).data.sheets || []).filter((s) => !s.properties.hidden).map((s) => s.properties.title); }
  catch (e) { throw Object.assign(new Error(/403|permission/i.test(e.message) ? `Share the sheet with ${serviceEmail() || 'the hub'} (as a Viewer), then press Sync` : /404/.test(e.message) ? 'That sheet was not found – check the link' : 'Could not read the sheet: ' + e.message), { status: 400 }); }
  const out = [];
  for (const t of titles.slice(0, 12)) {
    const r = await c.request({ url: `${base}/values/${encodeURIComponent(`'${t.replace(/'/g, "''")}'!A1:Z6000`)}` });
    out.push({ name: t, rows: r.data.values || [] });
  }
  return out;
}
const serviceEmail = () => { try { return JSON.parse(fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8')).client_email || ''; } catch { return ''; } };
const sheetIdFrom = (link) => { const s = String(link || '').trim(); const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/); return m ? m[1] : /^[a-zA-Z0-9_-]{30,}$/.test(s) ? s : ''; };

async function link(uid, url) {
  const id = sheetIdFrom(url);
  if (!id) throw Object.assign(new Error('Paste the link of your Google Sheet (docs.google.com/spreadsheets/d/…)'), { status: 400 });
  book()[uid] = { ...(book()[uid] || {}), sheetId: id, source: 'google' };
  store.save();
  return sync(uid);
}
async function sync(uid) {
  const b = book()[uid];
  if (!b?.sheetId) throw Object.assign(new Error('Link your Google Sheet first, or upload the file'), { status: 400 });
  try { return save(uid, await readGoogle(b.sheetId), { source: 'google', sheetId: b.sheetId, file: '' }); }
  catch (e) { b.error = e.message; b.triedAt = Date.now(); store.save(); throw e; }
}
function remove(uid) { delete book()[uid]; store.save(); return info(uid); }

function info(uid) {
  const b = book()[uid];
  if (!b) return { linked: false, serviceEmail: serviceEmail() };
  return { linked: Boolean(b.map), source: b.source || '', sheetUrl: b.sheetId ? `https://docs.google.com/spreadsheets/d/${b.sheetId}/edit` : '', file: b.file || '', at: b.at || null,
    error: b.error || '', numbers: b.numbers || 0, potential: b.potential || 0, statuses: b.statuses || [], statusCols: b.statusCols || [], serviceEmail: serviceEmail() };
}
const entry = (uid, phone) => book()[uid]?.map?.[phone] || null;

// Google Sheets linked: read again every LEADBOOK_SYNC_MIN minutes
function start() {
  const min = Math.max(10, Number(process.env.LEADBOOK_SYNC_MIN) || 30);
  setInterval(async () => {
    for (const [uid, b] of Object.entries(book())) if (b.sheetId) await sync(uid).catch(() => {});
  }, min * 60_000).unref();
}

module.exports = { isPotential, readTab, fromUpload, link, sync, remove, info, entry, start, phoneOf, setApi: (f) => { api = f; } };
