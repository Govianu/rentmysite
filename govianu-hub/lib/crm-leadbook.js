// Each Sales person's own lead sheet, linked as a Google Sheet or uploaded as .xlsx / .csv on their dashboard.
// If it has a "SALES POTENTIAL LEADS" tab (any tab with "potential" in its name), only that tab is read: every row is a
// potential lead, its Date column is the day it was added, and the dashboard shows, for each day, the leads added that
// day matched by number to that day's connected calls (plus calls to older potential leads). Without such a tab the
// other tabs are read and a status like interested / JV / site visit marks a potential lead.
// Tabs named like credentials / passwords / secrets / social media are never read.
//
// A Google Sheet must be shared with the service account (GOOGLE_SERVICE_ACCOUNT_FILE) as a Viewer; it is read again
// every LEADBOOK_SYNC_MIN minutes (default 15, one sheet at a time with a pause between) and when the person presses Sync.
const fs = require('fs');
const store = require('./store');

const POTENTIAL = /interest|potential|\bhot\b|\bwarm\b|site\s*visit|visit\s*(fixed|done|planned)|meeting|negotiat|\bjv\b|joint\s*venture|qualified|ready\s*to|deal|token|booking/i;
const NOT = /not\s*-?\s*interest|no\s*interest|uninterest|dis\s*interest|not\s*potential|not\s*ready|dropped|lost|\bdnd\b|wrong/i;
const isPotential = (status) => Boolean(status && POTENTIAL.test(status) && !NOT.test(status));

const SENSITIVE = /credential|password|passwd|secret|login|otp|\bbank|social\s*media|\bpin\b/i;
const POT_TAB = /potential|^\s*sales\s*p\.?\s*$/i; // "Sales P" = sales potentials
// a tab with nothing under its heading row is skipped (an empty "JV Potential listing" must not hide the real one)
const hasData = (rows) => (rows || []).filter((r) => (r || []).some((c) => String(c == null ? '' : c).trim())).length >= 2;
// which tabs to read: the potential-leads tab(s) if there are any, else every other tab (never sensitive ones)
function pickTabs(names) {
  const ok = names.filter((n) => !SENSITIVE.test(n));
  const pot = ok.filter((n) => POT_TAB.test(n) && !/jv|bulk|wa\b/i.test(n));
  const pot2 = pot.length ? pot : ok.filter((n) => POT_TAB.test(n));
  return pot2.length ? { mode: 'tab', tabs: pot2.slice(0, 3) } : { mode: 'status', tabs: ok.slice(0, 12) };
}
// "07.11.2026", "16..11.2026", "15/11/2026.", "7-11-26", Excel day numbers → 2026-11-07
function dateOf(v) {
  const t = clean(v);
  if (/^\d{5}(\.\d+)?$/.test(t)) { const n = Math.round(+t); if (n > 30000 && n < 60000) return new Date(Date.UTC(1899, 11, 30) + n * 864e5).toISOString().slice(0, 10); }
  const m = t.match(/(\d{1,2})\D{1,3}(\d{1,2})\D{1,3}(\d{2,4})/);
  if (m) { const d = +m[1], mo = +m[2], y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y > 2000 && y < 2100) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
  const iso = t.match(/(\d{4})-(\d{2})-(\d{2})/); return iso ? iso[0] : '';
}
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
  const cPhones = hi > -1 ? head.map((c, i) => (isPhoneHead(c) ? i : -1)).filter((i) => i > -1) : [];
  const cDate = head.findIndex((c) => /date/i.test(c) && !/last|interaction|follow|next|visit|birth|dob/i.test(c));
  const cFollow = head.map((c, i) => (/^f\d$|follow\s*up/i.test(c) ? i : -1)).filter((i) => i > -1);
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
  head.forEach((c, i) => { if (/status|stage|lead\s*type|category|disposition/i.test(c) && !/date|earlier|previous|old|^\(/i.test(c)) cStatus = cStatus < 0 || /present|current|latest/i.test(c) ? i : cStatus; });
  const cName = col(/name|client|customer/i, /lead\s*owner|owner|assigned|employee|project|group/i);
  const cFeed = col(/feedback|remark|note|comment|response|discussion/i);
  const leads = [];
  for (const r of body) {
    let phone = phoneOf(r[cPhone]);
    for (const i of cPhones) if (!phone) phone = phoneOf(r[i]);
    if (!phone) continue;
    // the newest follow-up note ("29/11-He will visit"): the one with the latest dd/mm
    const notes = cFollow.map((i) => r[i]).filter(Boolean), dm = (x) => { const m = String(x).match(/^(\d{1,2})\/(\d{1,2})/); return m ? +m[2] * 100 + +m[1] : 0; };
    const last = notes.sort((a, b) => dm(b) - dm(a))[0] || '';
    leads.push({ phone, name: cName > -1 ? r[cName] || '' : '', status: cStatus > -1 ? (r[cStatus] || '').slice(0, 400) : '', feedback: (cFeed > -1 ? r[cFeed] || '' : last).slice(0, 300),
      date: cDate > -1 ? dateOf(r[cDate]) : '', rawDate: cDate > -1 ? r[cDate] || '' : '' });
  }
  fixYears(leads);
  return { leads, statusCol: cStatus > -1 ? head[cStatus] : '', dateCol: cDate > -1 ? head[cDate] : '', phoneCol: head[cPhone] || '' };
}

// Rows are added at the bottom, so a date far behind the rows above it (or in the future) with the wrong year is a typo:
// "18/12/2025" typed under "17/12/2026" means 18/12/2026. Only the year is changed, and only when the fixed date
// falls between the date above (less a week) and tomorrow.
function fixYears(leads, today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) {
  const DAY = 864e5, t = Date.parse(today), ms = (d) => Date.parse(d);
  let prev = '';
  for (const l of leads) {
    if (!l.date) continue;
    const d = ms(l.date);
    const behind = prev && ms(prev) - d > 30 * DAY, ahead = d > t + DAY;
    if (behind || ahead) {
      const lo = (prev ? ms(prev) : t - 60 * DAY) - 7 * DAY, base = +(prev || today).slice(0, 4);
      const fix = [base, base + 1, base - 1].map((y) => y + l.date.slice(4)).find((c) => ms(c) >= lo && ms(c) <= t + DAY);
      if (fix) l.date = fix;
    }
    if (!prev || l.date > prev) prev = l.date;
  }
  return leads;
}

// the chosen tabs of a file → this person's lead book
function save(uid, tabs, from) {
  tabs = tabs.filter((t) => hasData(t.rows));
  const pick = pickTabs(tabs.map((t) => t.name || ''));
  const use = tabs.filter((t) => pick.tabs.includes(t.name || ''));
  const map = {}, statuses = {}, cols = [], byDate = {};
  let noDate = 0, potRows = null;
  // A new row in the potential tab often has no date yet (the date is typed in later, or only on the first row of a day).
  // It counts from the day the hub first saw it, so it shows under My calls that day. On the first read after this
  // was added, only undated rows at the top or bottom edge of the tab (where new rows go) count as today's.
  const prevB = book()[uid] || {}, firstRun = !prevB.seen, seenPrev = prevB.seen || {}, seen = {};
  const todayK = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  for (const t of use) {
    // the potential-leads tab as it is (all columns), for the Team Wise view
    if (pick.mode === 'tab' && !potRows) {
      const rows = (t.rows || []).map((r) => (r || []).map(clean));
      const hi = rows.slice(0, 15).findIndex((r) => r.filter(Boolean).length >= 3);
      if (hi > -1) { const head = rows[hi]; potRows = { tab: t.name || '', head, rows: rows.slice(hi + 1).filter((r) => r.some(Boolean)).slice(0, 5000).map((r) => head.map((_, i) => r[i] || '')) }; }
    }
    const r = readTab(t.rows);
    cols.push((t.name ? t.name + ': ' : '') + [r.phoneCol && 'numbers from ' + r.phoneCol, r.dateCol && 'dates from ' + r.dateCol, pick.mode === 'status' && r.statusCol && 'status from ' + r.statusCol].filter(Boolean).join(', '));
    const dIdx = r.leads.map((l, i) => (l.date ? i : -1)).filter((i) => i > -1), firstD = dIdx.length ? dIdx[0] : -1, lastD = dIdx.length ? dIdx[dIdx.length - 1] : -1;
    r.leads.forEach((l, i) => {
      if (pick.mode !== 'tab' || l.date) return;
      const d = seenPrev[l.phone] || (firstRun ? (firstD > -1 && (i < firstD || i > lastD) ? todayK : '') : prevB.map?.[l.phone] ? '' : todayK);
      if (d) { seen[l.phone] = d; l.seenDate = d; }
    });
    for (const l of r.leads) {
      const old = map[l.phone];
      const pot = pick.mode === 'tab' || isPotential(l.status);
      const dates = [...new Set([...(old?.dates || []), ...(l.date ? [l.date] : [])])].sort();
      map[l.phone] = { name: l.name || old?.name || '', status: l.status || old?.status || '', feedback: l.feedback || old?.feedback || '', tab: t.name || '', pot: pot || Boolean(old?.pot), dates };
      if (pick.mode === 'tab' && !l.date) noDate++;
      if (l.date || l.seenDate) (byDate[l.date || l.seenDate] ||= new Set()).add(l.phone);
    }
  }
  const all = Object.values(map);
  if (!all.length) throw Object.assign(new Error(pick.mode === 'tab' ? `No phone numbers found in the ${pick.tabs.join(', ')} tab. It needs a column headed Lead number / Phone / Mobile.` : 'No phone numbers found. The sheet needs a column headed Phone / Number / Mobile with the numbers in it.'), { status: 400 });
  if (pick.mode === 'status') for (const l of all) if (l.status) statuses[l.status] = (statuses[l.status] || 0) + 1;
  const prev = book()[uid] || {};
  book()[uid] = { ...prev, ...from, at: Date.now(), error: '', mode: pick.mode, tabs: pick.tabs, map, potRows, seen, byDate: Object.fromEntries(Object.entries(byDate).map(([d, set]) => [d, [...set]])), noDate,
    numbers: all.length, potential: all.filter((l) => l.pot).length, statusCols: cols.filter(Boolean).slice(0, 6),
    statuses: Object.entries(statuses).sort((x, y) => y[1] - x[1]).slice(0, 25).map(([st, n]) => ({ s: st, n, potential: isPotential(st) })) };
  store.saveBook();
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
let client = null; // one Google client, made once
let api = null; // replaced in tests: async (sheetId) => [{ name, rows }]
async function readGoogle(sheetId) {
  if (api) return api(sheetId);
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw Object.assign(new Error('Google Sheets is not set up on the server – upload the file instead'), { status: 400 });
  if (!client) { const { GoogleAuth } = require('google-auth-library'); client = new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly', 'https://www.googleapis.com/auth/drive.readonly'] }).getClient(); }
  const c = await client.catch((e) => { client = null; throw e; });
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}`;
  let titles;
  try { titles = ((await c.request({ url: base + '?fields=sheets.properties(title,hidden)' })).data.sheets || []).filter((s) => !s.properties.hidden).map((s) => s.properties.title); }
  catch (e) {
    // an Excel file kept in Drive (the link ends in rtpof=true): the Sheets API cannot open it, so download it from Drive
    if (/not supported for this document|must not be an Office file|FAILED_PRECONDITION/i.test(e.message + ' ' + JSON.stringify(e.response?.data || ''))) return fromDrive(c, sheetId);
    throw Object.assign(new Error(/403|permission/i.test(e.message) ? `Share the sheet with ${serviceEmail() || 'the hub'} (as a Viewer), then press Sync` : /404/.test(e.message) ? 'That sheet was not found – check the link' : 'Could not read the sheet: ' + e.message), { status: 400 }); }
  // the chosen tabs; when they are all empty, choose again without them (a few rounds at most)
  const out = [], empty = new Set();
  for (let round = 0; round < 3; round++) {
    const left = titles.filter((t) => !empty.has(t));
    if (!left.length) break;
    let got = false;
    for (const t of pickTabs(left).tabs) {
      const r = await c.request({ url: `${base}/values/${encodeURIComponent(`'${t.replace(/'/g, "''")}'!A1:Z6000`)}` });
      const rows = r.data.values || [];
      if (hasData(rows)) { out.push({ name: t, rows }); got = true; } else empty.add(t);
    }
    if (got) break;
  }
  return out;
}
async function fromDrive(c, id) {
  let r;
  try { r = await c.request({ url: `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, responseType: 'arraybuffer' }); }
  catch (e) { throw Object.assign(new Error(/403|404|permission|not found/i.test(e.message) ? `This is an Excel file in Drive. Share it with ${serviceEmail() || 'the hub'} (as a Viewer) and press Sync – or open it and use File → Save as Google Sheets, then link the new sheet.` : 'Could not download the Excel file: ' + e.message), { status: 400 }); }
  const buf = Buffer.from(r.data);
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw Object.assign(new Error('This Drive file is not an .xlsx sheet – link a Google Sheet or upload the file'), { status: 400 });
  return require('./xlsx').readXlsxSheets(buf).map((t) => ({ name: t.name, rows: t.rows }));
}
const serviceEmail = () => { try { return JSON.parse(fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8')).client_email || ''; } catch { return ''; } };
const sheetIdFrom = (link) => { const s = String(link || '').trim(); const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/); return m ? m[1] : /^[a-zA-Z0-9_-]{30,}$/.test(s) ? s : ''; };

async function link(uid, url) {
  const id = sheetIdFrom(url);
  if (!id) throw Object.assign(new Error('Paste the link of your Google Sheet (docs.google.com/spreadsheets/d/…)'), { status: 400 });
  book()[uid] = { ...(book()[uid] || {}), sheetId: id, source: 'google' };
  store.saveBook();
  return sync(uid);
}
async function sync(uid) {
  const b = book()[uid];
  if (!b?.sheetId) throw Object.assign(new Error('Link your Google Sheet first, or upload the file'), { status: 400 });
  try { return save(uid, await readGoogle(b.sheetId), { source: 'google', sheetId: b.sheetId, file: '' }); }
  catch (e) { b.error = e.message; b.triedAt = Date.now(); store.saveBook(); throw e; }
}
function remove(uid) { delete book()[uid]; store.saveBook(); return info(uid); }

function info(uid) {
  const b = book()[uid];
  if (!b) return { linked: false, serviceEmail: serviceEmail() };
  return { linked: Boolean(b.map), source: b.source || '', sheetUrl: b.sheetId ? `https://docs.google.com/spreadsheets/d/${b.sheetId}/edit` : '', file: b.file || '', at: b.at || null,
    error: b.error || '', numbers: b.numbers || 0, potential: b.potential || 0, statuses: b.statuses || [], statusCols: b.statusCols || [], serviceEmail: serviceEmail(),
    mode: b.mode || 'status', tabs: b.tabs || [], noDate: b.noDate || 0, today: (b.byDate?.[new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })] || []).length };
}
const entry = (uid, phone) => book()[uid]?.map?.[phone] || null;
const mode = (uid) => book()[uid]?.mode || '';
// numbers added to the potential tab on these days (from..to, yyyy-mm-dd)
function addedBetween(uid, from, to) {
  const b = book()[uid]; if (!b?.byDate) return [];
  const out = [];
  for (const [d, phones] of Object.entries(b.byDate)) if (d >= from && d <= to) for (const p of phones) out.push({ phone: p, date: d, ...b.map[p] });
  return out.sort((x, y) => (x.date < y.date ? 1 : -1));
}

// Google Sheets linked: read again every LEADBOOK_SYNC_MIN minutes
function start() {
  // no burst at start-up (the other sheet syncs read then too – together they pushed the hub over its memory limit);
  // one sheet at a time, a few seconds apart, so Google's per-minute read limit is never hit
  const min = Math.max(10, Number(process.env.LEADBOOK_SYNC_MIN) || 15);
  let busy = false;
  const all = async () => {
    if (busy) return; busy = true;
    try { for (const [uid, b] of Object.entries(book())) if (b.sheetId) { await sync(uid).catch(() => {}); await new Promise((r) => setTimeout(r, 4000)); } } finally { busy = false; }
  };
  setInterval(all, min * 60_000).unref();
}

module.exports = { isPotential, readTab, pickTabs, dateOf, mode, addedBetween, fromUpload, link, sync, remove, info, entry, start, phoneOf, setApi: (f) => { api = f; } };
