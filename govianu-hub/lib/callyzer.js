// Callyzer: call logs from the Sales team's own phones (the Callyzer app on each phone tracks the SIM calls).
// Pulled from the Callyzer API every few minutes and/or pushed by Callyzer's webhook. Kept apart from the MyOperator
// calls (data/callyzer.json), so they show only on the employee dashboard – never on the RentMySite / PMB dashboards.
// A call belongs to the employee whose dashboard profile number = the phone number registered in Callyzer.
//
// .env:
//   CALLYZER_API_TOKEN   Callyzer → Connectors → API & Webhook → API Config → Generate API Access Key
//   CALLYZER_WEBHOOK_KEY any long random text; the webhook URL is https://hub.govianu.com/crm/api/webhooks/callyzer?key=<it>
//   CALLYZER_SYNC_MIN    minutes between pulls (default 5)
//   CALLYZER_API_URL     default https://api1.callyzer.co/api/v2.2
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'callyzer.json');
const KEEP_DAYS = 120;
const PAGE = 99; // the API takes "less than 100"
let st;
try { st = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { st = {}; }
st.calls ||= {}; st.employees ||= {};
if (!st.fixedTimes) { for (const [k, c] of Object.entries(st.calls)) if (c.startedAt % 1000) delete st.calls[k]; st.fixedTimes = 1; st.lastRecheck = 0; st.backfill = 1; }
let timer;
const flush = () => { clearTimeout(timer); try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(st)); } catch (e) { console.error('[callyzer] save', e.message); } };
const save = () => { clearTimeout(timer); timer = setTimeout(flush, 1000); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (p) => require('./store').normPhone(p);
const BASE = () => String(process.env.CALLYZER_API_URL || 'https://api1.callyzer.co/api/v2.2').replace(/\/+$/, '');
const token = () => String(process.env.CALLYZER_API_TOKEN || '').trim();

// one Callyzer call log -> the same shape as a MyOperator call (lib/crm-calls.js reads both)
function toCall(x, emp) {
  const e = emp || x;
  const empPhone = norm(String(e.emp_country_code || '') + String(e.emp_number || '')) || norm(e.emp_number);
  const client = norm(String(x.client_country_code || '') + String(x.client_number || '')) || norm(x.client_number) || String(x.client_number || '').replace(/[^\d+]/g, '');
  const type = String(x.call_type || '').toLowerCase();
  const dur = Number(x.duration) || 0;
  const at = callTime(x);
  if (!at) return null; // no date we can read: left out rather than shown on the wrong day
  const out = type === 'outgoing', missed = type === 'missed' || type === 'rejected';
  return {
    id: 'cz_' + x.id, source: 'callyzer', phone: client,
    direction: out ? 'outgoing' : 'incoming',
    status: out ? (dur > 0 ? 'bridged' : 'no-answer') : missed ? 'missed' : 'bridged',
    talk: missed ? 0 : dur, startedAt: at, createdAt: at,
    legs: [{ type: 'agent', phone: empPhone, result: missed ? 'missed' : 'answered' }],
    empName: e.emp_name || '', empPhone, clientName: /^unknown$/i.test(String(x.client_name || '').trim()) ? '' : x.client_name || '', note: x.note || '', crmStatus: x.crm_status || '',
    recordingUrl: recUrl(x), callType: x.call_type || '',
  };
}
// when the call happened (IST), from Callyzer's date and time in whatever format they come; null if unreadable.
// (It used to fall back to "now", which put old calls on today at the moment they were received.)
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function callTime(x) {
  for (const k of ['call_start_time', 'start_time', 'call_timestamp', 'timestamp']) {
    const n = Number(x[k]); if (n > 1e9) return n < 1e12 ? n * 1000 : n;
  }
  let d = String(x.call_date || '').trim(), t = String(x.call_time || '').trim();
  const both = d.match(/^(.+?)[ T](\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)$/i); if (both) { d = both[1]; if (!t) t = both[2]; }
  let y, m, day, r;
  if ((r = d.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [y, m, day] = [r[1], r[2], r[3]];
  else if ((r = d.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [day, m, y] = [r[1], r[2], r[3]];
  else if ((r = d.match(/^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*,?[ -](\d{4})$/)) && MON[r[2].toLowerCase()]) [day, m, y] = [r[1], MON[r[2].toLowerCase()], r[3]];
  else return null;
  let hh = 0, mm = 0, ss = 0;
  const tm = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
  if (tm) { hh = +tm[1]; mm = +tm[2]; ss = +(tm[3] || 0); if (tm[4]) { const pm = /p/i.test(tm[4]); if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12; } }
  const p = (n) => String(n).padStart(2, '0');
  const at = Date.parse(`${y}-${p(m)}-${p(day)}T${p(hh)}:${p(mm)}:${p(ss)}+05:30`);
  return Number.isFinite(at) && at < Date.now() + 3600_000 ? at : null;
}
// the recording link: call_recording_url, or any other field with "record" in its name that holds a web link
function recUrl(x) {
  const keys = ['call_recording_url', 'recording_url', 'call_recording'].concat(Object.keys(x).filter((k) => /record/i.test(k)));
  for (const k of keys) { const v = String(x[k] || '').trim(); if (/^https?:\/\//i.test(v)) return v; }
  return '';
}
function add(list) {
  list = list.filter(Boolean);
  let n = 0;
  for (const c of list) {
    if (!c || c.id === 'cz_undefined' || c.id === 'cz_') continue;
    if (!st.calls[c.id]) n++;
    st.calls[c.id] = c;
    if (c.empPhone) st.employees[c.empPhone] = { name: c.empName, phone: c.empPhone, last: Math.max(c.startedAt, st.employees[c.empPhone]?.last || 0) };
  }
  const old = Date.now() - KEEP_DAYS * 864e5;
  for (const [k, c] of Object.entries(st.calls)) if (c.startedAt < old) delete st.calls[k];
  save();
  return n;
}
// webhook: an array of employees, each with call_logs[] (or plain call logs) – read whatever shape arrives
function fromWebhook(body) {
  const out = [];
  const walk = (o, depth = 0) => {
    if (depth > 4 || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach((x) => walk(x, depth + 1));
    if (Array.isArray(o.call_logs)) { o.call_logs.forEach((l) => out.push(toCall(l, o))); return; }
    if (o.call_type && o.id) { out.push(toCall(o)); return; }
    for (const k of ['data', 'result', 'payload', 'employees', 'records']) if (o[k]) walk(o[k], depth + 1);
  };
  walk(body);
  st.lastWebhook = Date.now();
  return add(out);
}

// pull the calls synced to Callyzer in the last 12 hours (the first time: the last 7 days)
let busy = false;
async function pull() {
  if (!token()) return { ok: false, error: 'CALLYZER_API_TOKEN is not set in the hub .env' };
  if (busy) return { ok: false, error: 'A sync is already running' };
  busy = true;
  // every pull reads 12 hours back (not only since the last pull): Callyzer's time filter may be read in IST rather
  // than UTC, and phones upload late; calls already stored are just updated, never doubled
  const to = Math.floor(Date.now() / 1000), from = st.lastSync ? Math.min(Math.floor(st.lastSync / 1000) - 1800, to - 12 * 3600) : to - 7 * 86400;
  // once an hour: re-read the last 36 hours by call time, so recordings and notes that reach Callyzer after the call
  // (the phone uploads them later) are picked up too
  const recheck = st.lastSync && Date.now() - (st.lastRecheck || 0) > 3600_000;
  const range = recheck ? { call_from: to - (st.backfill ? 7 * 86400 : 36 * 3600), call_to: to } : { synced_from: from, synced_to: to };
  let page = 1, added = 0, total = 0, tries = 0;
  try {
    for (;;) {
      const r = await fetch(BASE() + '/call-log/history', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token(), 'content-type': 'application/json' },
        body: JSON.stringify({ ...range, call_method: 'PhoneCall', call_mode: 'Voice', page_no: page, page_size: PAGE }),
      });
      if (r.status === 429 && tries++ < 5) { await sleep(5000); continue; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j && j.message) || `Callyzer answered ${r.status}`);
      const list = Array.isArray(j.result) ? j.result : [];
      total = Number(j.total_records) || list.length;
      added += add(list.map((x) => toCall(x)));
      if (!list.length || page * PAGE >= total || page >= 300) break;
      page++; await sleep(2100); // one request per two seconds
    }
    Object.assign(st, recheck ? { lastRecheck: Date.now(), lastOk: Date.now(), error: '', backfill: 0 } : { lastSync: to * 1000, lastOk: Date.now(), error: '' }); save();
    if (added) console.log(`[callyzer] ${added} new calls`);
    return { ok: true, added, total };
  } catch (e) {
    st.error = e.message; st.lastTry = Date.now(); save();
    console.error('[callyzer]', e.message);
    return { ok: false, error: e.message };
  } finally { busy = false; }
}
let started = false;
function start() {
  if (started || !token()) return false;
  started = true;
  const min = Math.max(2, Number(process.env.CALLYZER_SYNC_MIN) || 5);
  setTimeout(pull, 15_000).unref?.();
  setInterval(pull, min * 60_000).unref();
  return true;
}
const list = () => Object.values(st.calls);
const get = (id) => st.calls[id] || null;
function status(knownPhones) {
  const emps = Object.values(st.employees).sort((a, b) => b.last - a.last);
  return {
    api: Boolean(token()), webhook: Boolean(process.env.CALLYZER_WEBHOOK_KEY), lastOk: st.lastOk || null, lastWebhook: st.lastWebhook || null, error: st.error || '',
    calls: Object.keys(st.calls).length,
    // Callyzer phones that no dashboard account has as its number: their calls show for nobody yet
    unmatched: knownPhones ? emps.filter((e) => !knownPhones.has(e.phone)).map((e) => ({ name: e.name, phone: e.phone })) : [],
  };
}
const employees = () => Object.values(st.employees);
module.exports = { employees, pull, start, fromWebhook, toCall, list, get, status, flush };
