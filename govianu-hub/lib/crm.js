// Govianu CRM: employee dashboard for the Govianu departments (Sales, Legal, Govt works, Digital Marketing, …).
// Employees sign in with their own email + password and choose their department. New employees sign up themselves:
// the one-time code goes to HR (CRM_HR_EMAIL), HR passes it on, and the employee sets their password (same for
// "forgot password"). Each day: attendance (check in / out),
// up to 5 priority tasks with a completion time (done on time = rating 5), the daily progress report (DPR), leave
// requests and comp-off (extra days worked that can be taken as leave). Each department keeps its projects and every
// update (imported from the "ALL DEPT TASKS" sheet, then added from DPRs), so a new joinee can read what happened.
// Admin and HR see every department: team overview, approvals, attendance register, employees, import.
// Data: data/crm.json (separate from the leads hub).
const { minText } = require('./mintext');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'crm.json');
// The Google service-account key: GOOGLE_SERVICE_ACCOUNT_FILE in .env, or pasted once by an admin on the Sheet page
// (saved as data/google-sa.json – data/ is never in git).
const KEY_FILE = path.join(DATA_DIR, 'google-sa.json');
if (!process.env.GOOGLE_SERVICE_ACCOUNT_FILE && fs.existsSync(KEY_FILE)) process.env.GOOGLE_SERVICE_ACCOUNT_FILE = KEY_FILE;
const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const COOKIE = 'crm_session';
// The Google Sheet: HR or admin pastes its link in the dashboard (Sheet page); CRM_SHEET_ID in .env is the fallback
const sheetId = () => db.settings?.sheetId || process.env.CRM_SHEET_ID || '';
const sheetUrl = () => (sheetId() ? `https://docs.google.com/spreadsheets/d/${sheetId()}/edit` : '');
const MAX_TASKS = 10;
const HR_EMAIL = process.env.CRM_HR_EMAIL || 'hrgovianuwealth@gmail.com';
const CODE_HOURS = 12;

// The departments, the sheet tab each one is imported from, and its folders in the Govianu Drive
// ("2027 ALL DEPT" folder). The first folder is the department's main folder; its files are listed on the Department page.
const F = (name, id) => ({ name, id, url: 'https://drive.google.com/drive/folders/' + id });
const DEPARTMENTS = [
  // own: the column naming who handles each project – an employee sees only the projects with their name in it
  // tab: the main project tab (DPR updates are written back there); more: other project tabs merged into the same
  // project cards; tables: the department's other tabs (trackers, task logs), shown as they are under "Sheet tabs"
  { key: 'sales', name: 'Sales', tab: 'SALES.2027', tables: ['SALES POTENTIALS', 'ONBOARD.JV', 'JV potentials', 'JV'], own: /employee.*handled|handled\s*by/i, drive: [F('Govianu.sales', '1zTfQjnjisu5ZCwNNRcEsBTh9LhTU94lD'), F('2026.Sales', '1OtVDONJzdXLscuFT9vVqO1_A4Vq_S5wd')] },
  { key: 'hrop', name: 'HR', tab: 'HR.OP2027', tables: ['HR', 'OPERATIONS', 'COMMON TASK'], drive: [F('2027 HR operations', '1-zUInTEeAXAcNHwVNiJCDG-uhS3pq1i9'), F('2026 HR', '1NIqVxYRWbKUubGs1tS2HfpOp2oBpty5L')] },
  { key: 'legal', name: 'Legal', tab: 'LEGAL.2027', more: ['GOVTWRKS.2027', 'CASE.2027', 'DOCPROJECT.2027'], tables: ['CASE.LEGAL', 'GOVTWORKS', 'LIASON'], drive: [F('Govianu.legal', '1UqFYS8PY81ciBH2h_5Hg-ljTfQPsljPW'), F('2027 legal projects', '1GioXGe8liAZcn74Vn5yF9zo6UA121scg'), F('2027 court case', '186__Y2Go0hiZ3klNbBwlq22O4fQI-j4P'), F('2027 Govt works', '1SrWSXsjeNpunUyYHp_UKpS0IHHBOgvvq'), F('2026 Legal team', '1Mxb_UG_Fn61OS2-sBBiGkZwM9RkSS5uM'), F('Empanelled associates', '1Fd8c8M--MXO5DwLnKxV8JFBWNBKNoIA3')] },
  { key: 'digital', name: 'Digital Marketing', tab: 'DIGITAL.2027', tables: ['DIG.MARKETING'], drive: [F('2027 digital govianu', '16uI9-FfGHHeiEjwLXYcPHOfFjhk4gm_c'), F('Govianu.Digitalmarketing', '1AEnSPaZJCK67YcV6JjDvkx1uGz_14H77'), F('2026 Digital marketing', '1c1tk1d71GQzg-r8fARYvEbZXsHDryXOu')] },
  { key: 'architecture', name: 'Architecture', tab: 'ARCHITECTS', more: ['EXECUTION.2027'], tables: ['ENGINEERS'], drive: [F('2027 Govianu.Architect', '1CzKnjxcR3Lp-jVhKkIiPMokbntW-_PAq'), F('2027 projects', '1PGU5I6nw6qirOLkYYdpvWKxc-5_hy8YG'), F('Onboarded', '1bGwPFshDaJCb_ooKKldiymt2YoQxeXSC'), F('2027 Architect', '1svb3CdH42-9IYwn4HOX_tAhSK8jqd7MI')] },
  // no tab in the department sheet yet: tasks, DPRs, POAs and attendance only
  { key: 'webdev', name: 'Web Development', drive: [] },
  // a copy of Architecture's ENGINEERS tab (its tasks are counted once, under Architecture)
  { key: 'siteeng', name: 'Site Engineer', tables: ['ENGINEERS'], drive: [] },
  { key: 'accounts', name: 'Accounts', tab: 'FUNDS.2027', tables: ['funds(acc)', 'ACCOUNTS'], drive: [F('2027 govianu.accounts', '1T1x4XTxb0WI669V409kePmBkegEAXGKD')] },
];
// Friendly names for the tabs. A tab whose name contains "credential" or "password" is never read.
const TAB_LABEL = { 'SALES.2027': 'Sales projects', 'HR.OP2027': 'HR projects', 'LEGAL.2027': 'Legal projects', 'GOVTWRKS.2027': 'Govt works', 'CASE.2027': 'Court cases', 'DOCPROJECT.2027': 'Documents', 'DIGITAL.2027': 'Digital Marketing projects', 'ARCHITECTS': 'Architects log', 'EXECUTION.2027': 'Execution', 'FUNDS.2027': 'Funds projects', 'SALES POTENTIALS': 'Leads & potentials', 'ONBOARD.JV': 'Onboarded JVs', 'JV potentials': 'JV potentials', 'JV': 'JV tasks', 'HR': 'HR task log', 'OPERATIONS': 'Operations', 'COMMON TASK': 'Common tasks', 'CASE.LEGAL': 'Case tracker', 'GOVTWORKS': 'Govt works tracker', 'LIASON': 'Liaison', 'DIG.MARKETING': 'Digital Marketing task log', 'ENGINEERS': 'Engineers log', 'funds(acc)': 'Bank & funds', 'ACCOUNTS': 'Accounts tasks' };
const tabLabel = (t) => TAB_LABEL[t] || t;
const SECRET_TAB = /credential|password|secret/i;
const ALL_DEPT_FOLDER = F('2027 ALL DEPT (all departments)', process.env.CRM_DRIVE_FOLDER || '1PEx6rPZ4Zb48G53EaTN9SdxsYD9XttKh');
const DEPT = Object.fromEntries(DEPARTMENTS.map((d) => [d.key, d]));

// ───────── store ─────────
fs.mkdirSync(DATA_DIR, { recursive: true });
const empty = () => ({ users: [], attendance: [], tasks: [], dprs: [], leaves: [], compoffs: [], depts: {}, codes: [], settings: {}, expected: [], permissions: [], notices: {}, outings: [], poas: [] });
let db;
try { db = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { db = empty(); }
const dbFile = require('./jsonfile').create(FILE, () => db, { name: 'crm data', wait: 200, most: 2000 });
const save = () => dbFile.save();
const uid = () => crypto.randomBytes(6).toString('hex');
const now = () => Date.now();
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const err = (status, message) => Object.assign(new Error(message), { status });

// ───────── passwords and sessions ─────────
function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function checkPw(pw, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const got = crypto.scryptSync(String(pw), salt, 32);
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
// Only admins manage (all departments, approvals, attendance register, employees, calls, leads). HR people use the
// dashboard like any other department: the HR department is theirs even if it is not ticked on their record.
const isManager = (u) => Boolean(u && u.role === 'admin');
// the web developer (Web Development department): in Developer mode they work as the admin – every setting lives there
const isDev = (u) => Boolean(u && u.role !== 'admin' && u.active !== false && (u.departments || []).includes('webdev'));
const memberOf = (u, dept) => (u.departments || []).includes(dept) || (u.role === 'hr' && dept === 'hrop');
const homeDept = (u) => (u.departments || []).find((k) => DEPT[k]) || (u.role === 'hr' ? 'hrop' : 'all');
const pub = (u) => u && { id: u.id, name: u.name, email: u.email, phone: u.phone || '', phones: (u.phones || []).map((p) => fmtPhone(p)), sheetName: u.sheetName || '', role: u.role, departments: u.departments || [], active: u.active !== false, removedAt: u.removedAt || null, removedBy: u.removedBy || '', joinedAt: u.joinedAt || u.createdAt, hasSheet: Boolean(u.taskSheet || u.taskSheets?.length), gmail: u.gmail?.email || '', empId: u.empId || '', designation: u.designation || '', reportsTo: u.reportsTo || '', doj: u.doj || '', weekOff: Array.isArray(u.weekOff) ? u.weekOff : [], offDays: rules.offDays(u) };
const userById = (id) => db.users.find((u) => u.id === id);
// Tasks people wrote for themselves are now a daily POA (plan of action) with no ticking. Open ones from before move into
// that day's POA once, so they don't stay "overdue" forever; tasks HR gives someone stay as tasks.
(function poaMove() {
  const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const own = (t) => !t.doneAt && userById(t.uid) && t.by === userById(t.uid).name;
  const move = db.tasks.filter(own);
  if (!move.length) return;
  db.poas ||= [];
  for (const t of move) {
    const date = dayOf(t.createdAt || t.dueAt || 0);
    let p = db.poas.find((x) => x.uid === t.uid && x.date === date);
    if (!p) { p = { id: crypto.randomBytes(6).toString('hex'), uid: t.uid, date, dept: t.dept || '', items: [], at: t.createdAt || 0, moved: true }; db.poas.push(p); }
    p.items.push(t.title);
  }
  db.tasks = db.tasks.filter((t) => !own(t));
  save();
})();

function addUser({ name, email, phone, role = 'employee', departments = [], password }) {
  email = String(email || '').trim().toLowerCase();
  if (!name || !/^[^@\s]+@[^@\s]+$/.test(email)) throw err(400, 'Name and a valid email are needed');
  if (db.users.some((u) => u.email === email)) throw err(400, 'An employee with this email already exists');
  if (!password || String(password).length < 6) throw err(400, 'Password must be at least 6 characters');
  if (!['employee', 'hr', 'admin'].includes(role)) throw err(400, 'Role must be employee, hr or admin');
  const u = { id: uid(), name: String(name).trim(), email, phone: String(phone || ''), role, departments: departments.filter((d) => DEPT[d]), pw: hashPw(password), active: true, createdAt: now(), joinedAt: now() };
  db.users.push(u);
  claimExpected(u);
  claimWaiting(u);
  save();
  return u;
}
// HR's attendance Excel lists people who may not have signed up yet: kept in db.attWaiting until they do (matched by
// name), or until HR types their Employee ID on the account
const nameKey = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
function waitingFor(u, empId) {
  const list = db.attWaiting || [];
  if (empId) return list.find((w) => w.empId && w.empId.toUpperCase() === String(empId).trim().toUpperCase()) || null;
  const k = nameKey(u.name), ks = u.sheetName ? nameKey(u.sheetName) : '';
  const exact = list.find((w) => nameKey(w.name) === k || (ks && nameKey(w.name) === ks));
  if (exact) return exact;
  const c = list.filter((w) => k.startsWith(nameKey(w.name)) || nameKey(w.name) === nameKey(u.name.split(/\s+/)[0]));
  return c.length === 1 ? c[0] : null;
}
function claimWaiting(u, empId) {
  if (u.role === 'admin') return null;
  const w = waitingFor(u, empId);
  if (!w) return null;
  if (w.empId) u.empId = w.empId;
  if (w.designation && !u.designation) u.designation = w.designation;
  if (w.doj && !u.doj) u.doj = w.doj;
  if (w.weekOff?.length && !(u.weekOff || []).length) u.weekOff = w.weekOff;
  db.attWaiting = db.attWaiting.filter((x) => x !== w);
  return w;
}

// ───────── people in the sheet who have no account yet ─────────
// HR sees them as "not signed up yet". When they sign up (or HR adds them) with a matching name, they get the
// departments and sheet spellings kept here, and the rows already found for them move to their dashboard.
const aliasesOf = (x) => [x.name, ...String(x.sheetName || '').split(/[,/&]| and /i)].map(letters).filter((k) => k.length >= 3);
function expectedFor(u) {
  const list = db.expected || [], mine = new Set(aliasesOf(u));
  let hit = list.filter((x) => aliasesOf(x).some((k) => mine.has(k)));
  if (!hit.length) { const f = letters(String(u.name || '').trim().split(/\s+/)[0]); if (f.length >= 4) hit = list.filter((x) => aliasesOf(x).includes(f)); }
  return hit.length === 1 ? hit[0] : null;
}
function claimExpected(u) {
  const x = expectedFor(u);
  if (!x) return null;
  u.departments = [...new Set([...(u.departments || []), ...(x.departments || [])])].filter((d) => DEPT[d]);
  const names = [...new Set([u.name, x.name, ...String(x.sheetName || '').split(',')].map((n) => String(n).trim()).filter(Boolean))];
  if (names.length > 1 || x.sheetName) u.sheetName = names.join(', ');
  const by = db.sheetRows?.byUser;
  if (by?.['x:' + x.id]) { by[u.id] = [...(by[u.id] || []), ...by['x:' + x.id]]; delete by['x:' + x.id]; }
  db.expected = db.expected.filter((y) => y !== x);
  u.claimed = x.name;
  if (typeof syncSoon === 'function' && db.settings?.sheetId) syncSoon();
  return x;
}
function addExpected({ name, sheetName = '', departments = [] }) {
  name = String(name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) throw err(400, 'Enter the name as it is written in the sheet');
  const probe = { name, sheetName };
  const keys = new Set(aliasesOf(probe));
  const user = db.users.find((u) => u.active !== false && aliasesOf(u).some((k) => keys.has(k)));
  if (user) return { status: 'has-account', user: pub(user) };
  db.expected ||= [];
  let x = db.expected.find((y) => letters(y.name) === letters(name));
  const status = x ? 'updated' : 'added';
  if (!x) { x = { id: uid(), name, addedAt: now() }; db.expected.push(x); }
  if (sheetName) x.sheetName = String(sheetName).trim();
  x.departments = departments.filter((d) => DEPT[d]);
  save();
  return { status, expected: x };
}

// ───────── who handles a project ─────────
const letters = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
function nameKeys(u) {
  if (u.sheetName) return String(u.sheetName).split(/[,/&]| and /i).map(letters).filter(Boolean);
  const w = String(u.name || '').trim().split(/\s+/).filter(Boolean);
  return [...new Set([letters(u.name), letters(w[0]), w[1] ? letters(w[0]) + letters(w[1]).charAt(0) : ''].filter(Boolean))];
}
function handlers(p, re) {
  const k = Object.keys(p.fields || {}).find((f) => re.test(f));
  return k ? String(p.fields[k]).split(/[,/&]| and /i).map((x) => x.trim()).filter((x) => letters(x)) : [];
}
const handledBy = (p, re, u) => { const keys = nameKeys(u); return handlers(p, re).some((h) => keys.includes(letters(h))); };
const num = (v) => Number(String(v || '').replace(/[^\d.]/g, '')) || 0;

// ───────── rules ─────────
// Priority tasks are for the day they are written: ticked the same day = 5. Later: next day 4, within 3 days 3,
// within a week 2, later 1. (dueAt = the end of the day the task was written.)
function ratingFor(t) {
  if (!t.doneAt) return null;
  const late = t.doneAt - t.dueAt;
  if (late <= 0) return 5;
  const d = late / 86_400_000;
  return d <= 1 ? 4 : d <= 3 ? 3 : d <= 7 ? 2 : 1;
}
// a task with the time it needs (minutes): due that long after it was added; overMin = how far past that it ran
const taskTime = (t) => { if (!t.mins) return {}; const endBy = (t.createdAt || 0) + t.mins * 60_000, end = t.doneAt || now(); return { endBy, overMin: end > endBy ? Math.round((end - endBy) / 60_000) : 0 }; };
const taskOut = (t) => ({ ...t, ...taskTime(t), rating: ratingFor(t), overdue: !t.doneAt && now() > t.dueAt, userName: userById(t.uid)?.name || '' });
const minsOf = (v) => { const n = Math.round(Number(v)); return n >= 5 && n <= 600 ? n : 0; };
const days = (from, to) => { const out = []; for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10)); return out; };
// A day worked (logged in and out) on one's own week off or a public holiday earns comp-off by itself – 8 h or more =
// 1 day, 4 h or more = half a day – from 7 Dec 2026, unless a comp-off claim was made for that day.
const AUTO_COMPOFF_FROM = '2026-12-07';
const coDays = (ms) => { const h = ms / 3_600_000; return h >= 8 ? 1 : h >= 4 ? 0.5 : 0; };
function autoCompoffs(id) {
  const claimed = new Set(db.compoffs.filter((c) => c.uid === id).map((c) => c.date));
  return db.attendance.filter((a) => a.uid === id && a.in && a.out && a.date >= AUTO_COMPOFF_FROM && !claimed.has(a.date) && !rules.workingFor(id, a.date))
    .map((a) => ({ date: a.date, hours: Math.round((a.out - a.in) / 360_000) / 10, days: coDays(a.out - a.in), auto: true })).filter((x) => x.days).sort((a, b) => (a.date < b.date ? 1 : -1));
}
function compoffBalance(id) {
  const earned = db.compoffs.filter((c) => c.uid === id && c.status === 'approved').reduce((s, c) => s + c.days, 0) + autoCompoffs(id).reduce((s, c) => s + c.days, 0);
  const used = db.leaves.filter((l) => l.uid === id && l.type === 'comp-off' && l.status !== 'rejected').reduce((s, l) => s + days(l.from, l.to).length, 0);
  return earned - used;
}
const onLeave = (id, date) => db.leaves.some((l) => l.uid === id && l.status === 'approved' && l.from <= date && l.to >= date);

// ───────── import the department sheet ─────────
// Each tab: header row (PROJECT NAME, GMAP PIN, REVENUE(CR), RATINGS, DETAILS, then date columns like "5.12" and
// other columns), section rows ("GOVIANU COMPLETED PROJECTS"), then one row per project.
function dateFromLabel(label) {
  const m = String(label).trim().match(/^(\d{1,2})\.(\d{1,2})$/);
  if (!m) return null;
  const d = +m[1], mo = +m[2], t = new Date(), cur = t.getMonth() + 1;
  const y = mo > cur + 1 ? t.getFullYear() - 1 : t.getFullYear();
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
// "06-07-2026", "18.11.2025", "14.09.25", "25/08/25", "19/7/2025" -> "2026-07-06"
function anyDate(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})$/);
  if (!m) return null;
  let y = +m[3]; if (y < 100) y += 2000; if (y < 2000) y = new Date().getFullYear();
  if (+m[2] < 1 || +m[2] > 12 || +m[1] < 1 || +m[1] > 31) return null;
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
// Task-log tabs (ARCHITECTS): one row per dated task. Site rows (a stage like "uc", "Finishing stage", "On boarding"
// and a site name) become one project per site; task rows (a task id like "SAKSHI:NOV:03") are grouped per person.
function parseTaskLog(rows) {
  const head = (rows[0] || []).map((h) => String(h || '').trim());
  const col = (re, d) => { const i = head.findIndex((h) => re.test(h)); return i < 0 ? d : i; };
  const c = { by: col(/ASSIGN\s*BY/i, 1), to: col(/ASSIGNED\s*TO/i, 2), done: col(/RATING/i, 3), proj: col(/PROJECT/i, 4), id: col(/TASK\s*ID/i, 5), sum: col(/SUMMARY/i, 6), status: col(/STATUS/i, 7), next: col(/NEXT/i, 8), chall: col(/CHALLENGE/i, 9) };
  const byKey = new Map();
  const get = (r, i) => String(r[i] ?? '').replace(/\s+/g, ' ').trim();
  const title = (x) => x.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
  for (const r of rows.slice(1)) {
    const date = anyDate(r[0]);
    if (!date) continue;
    const taskId = /^[A-Z]+\s*:\s*[A-Z]{3,4}\s*:/i.test(get(r, c.proj)) ? get(r, c.proj) : '';
    let name, section, text, fields = {};
    if (taskId) {
      // task row: the TASK ID sits in the project column, the summary in the next one
      name = 'Tasks – ' + title(get(r, c.to) || 'Unassigned');
      section = 'Task log (who did what)';
      const summary = get(r, c.id) || get(r, c.sum);
      if (!summary) continue;
      const status = get(r, c.status), finished = anyDate(r[c.done]);
      text = [taskId + ': ' + summary, status && '– ' + status, finished && finished !== date && '(done ' + finished.split('-').reverse().join('.') + ')', get(r, c.by) && '· assigned by ' + title(get(r, c.by))].filter(Boolean).join(' ');
    } else {
      name = get(r, c.id);
      if (!name) continue;
      const stage = get(r, c.proj);
      section = /^uc$|under\s*constr/i.test(stage) ? 'Under construction' : /finish/i.test(stage) ? 'Finishing stage' : /on\s*board/i.test(stage) ? 'Onboarding' : stage || 'Projects';
      text = [get(r, c.sum), get(r, c.next) && 'Next: ' + get(r, c.next)].filter(Boolean).join(' · ');
      if (!text) continue;
      fields = Object.fromEntries([['Team', get(r, c.to)], ['Assigned by', get(r, c.by)], ['Status', get(r, c.status)], ['Next step', get(r, c.next)], ['Challenges', get(r, c.chall)]].filter((x) => x[1]));
    }
    const key = keyOf(name);
    let p = byKey.get(key);
    if (!p) { p = { key, name, section, pin: '', revenue: '', rating: '', details: '', fields: {}, updates: [] }; byKey.set(key, p); }
    if (!taskId) { p.section = section; p.details = p.details || get(r, c.sum); Object.assign(p.fields, fields); }
    if (!p.updates.some((u) => u.date === date && u.text === text)) p.updates.push({ date, text, by: 'Sheet', source: 'sheet' });
  }
  return [...byKey.values()];
}
const keyOf = (name) => String(name).toUpperCase().replace(/^\d{4}\s*/, '').replace(/[^A-Z0-9]/g, '');
const URL_RE = /^https?:\/\//i;
// a link cell with no header ("calude updates" / "drive updates" columns): name it by where it points
const linkLabel = (url, header) => {
  if (header && !/^(calude|claude|drive)\s*updates?$/i.test(header)) return header;
  return /claude\.ai/i.test(url) ? 'Claude chat' : /drive\.google\.com\/drive\/(u\/\d+\/)?folders/i.test(url) ? 'Drive folder' : /drive\.google/i.test(url) ? 'Drive file' : /spreadsheets/i.test(url) ? 'Sheet' : /document/i.test(url) ? 'Doc' : 'Link';
};
function parseTab(rows) {
  const head = (rows[0] || []).map((h) => String(h || '').replace(/\s+/g, ' ').trim());
  if (/^date$/i.test(head[0] || '')) return parseTaskLog(rows);
  // the project name is usually in column A, but some tabs (DIGITAL.2027) start with link columns
  let nc = head.findIndex((h) => /PROJECT\s*NAME/i.test(h));
  if (nc < 0) nc = 0;
  const col = (re) => head.findIndex((h, i) => i !== nc && re.test(h));
  const ci = { pin: col(/GMAP|PIN/i), revenue: col(/REVENUE/i), rating: col(/RATING/i), details: col(/DETAILS/i) };
  const dateCols = head.map((h, i) => ({ i, date: dateFromLabel(h) })).filter((x) => x.date);
  const fieldCols = head.map((h, i) => ({ i, h })).filter((x) => x.i !== nc && !Object.values(ci).includes(x.i) && !dateFromLabel(x.h));
  const projects = [];
  let section = '';
  for (const r of rows.slice(1)) {
    const name = String(r[nc] || '').replace(/\s+/g, ' ').trim();
    if (!name || URL_RE.test(name)) continue;
    const after = (r || []).slice(nc + 1).filter((c) => String(c || '').trim());
    if ((/PROJECTS?\s*$/i.test(name) && !after.length) || (/^ONLY\b|HANDOVER/i.test(name) && !URL_RE.test(String(after[0] || '')))) { section = name.replace(/GOVIANU/i, '').trim(); continue; }
    const get = (i) => (i >= 0 ? String(r[i] || '').trim().replace(/^[.\-]+$/, '') : '');
    const fields = {};
    for (const f of fieldCols) {
      const v = get(f.i);
      if (!v) continue;
      if (URL_RE.test(v)) fields[linkLabel(v, f.h)] = v; // claude / drive links: an "Open" link on the project
      else if (f.h) fields[f.h] = v;
    }
    projects.push({
      key: keyOf(name), name, section, pin: get(ci.pin), revenue: get(ci.revenue), rating: get(ci.rating), details: get(ci.details), fields,
      // "N/A", "NA", "0", "-" in a day column mean nothing happened that day
      updates: dateCols.filter((c) => get(c.i) && !/^(n\/?a|-+|0|nil|none)$/i.test(get(c.i))).map((c) => ({ date: c.date, text: get(c.i), by: 'Sheet', source: 'sheet' })),
    });
  }
  return projects;
}
// Merge into the department: keeps DPR updates, replaces sheet facts, adds sheet updates not seen before
function importTab(deptKey, rows) { return applyProjects(deptKey, parseTab(rows)); }
// Several project tabs of one department (LEGAL.2027 + GOVTWRKS.2027 + CASE.2027 …): the same project in two tabs
// becomes one card. Updates from the other tabs carry the tab's name ("Govt works"), and so do their extra columns.
function importTabs(deptKey, list) {
  const byKey = new Map();
  list.forEach(({ tab, rows }, n) => {
    const label = tabLabel(tab);
    for (const p of parseTab(rows)) {
      if (n > 0) {
        p.updates.forEach((u) => { u.tab = label; });
        p.fields = Object.fromEntries(Object.entries(p.fields).map(([k, v]) => [label + ' · ' + k, v]));
      }
      const cur = byKey.get(p.key);
      if (!cur) { byKey.set(p.key, { ...p, tabs: [label] }); continue; }
      cur.tabs.push(label);
      for (const k of ['section', 'pin', 'revenue', 'rating', 'details']) if (!cur[k] && p[k]) cur[k] = p[k];
      Object.assign(cur.fields, p.fields);
      cur.updates.push(...p.updates);
    }
  });
  return applyProjects(deptKey, [...byKey.values()]);
}
function applyProjects(deptKey, parsed) {
  const dept = (db.depts[deptKey] ||= { projects: [] });
  let added = 0;
  for (const p of parsed) {
    let cur = dept.projects.find((x) => x.key === p.key);
    if (!cur) { cur = { id: uid(), updates: [] }; dept.projects.push(cur); }
    const keep = cur.updates || [];
    Object.assign(cur, { ...p, updates: keep });
    for (const u of p.updates) {
      // the CRM writes DPR project updates into the sheet ("old text | DPR text"): do not bring those back twice
      const fromDpr = keep.filter((k) => k.source === 'dpr' && k.date === u.date).map((k) => k.text.trim());
      const text = u.text.split(' | ').filter((part) => !fromDpr.includes(part.trim())).join(' | ').trim();
      if (!text) continue;
      const sameTab = (k) => (k.tab || '') === (u.tab || '');
      if (keep.some((k) => k.source === 'sheet' && k.date === u.date && sameTab(k) && k.text === text)) continue;
      // the same day's sheet cell was edited: replace the earlier copy instead of adding another
      const old = keep.find((k) => k.source === 'sheet' && k.date === u.date && sameTab(k) && (text.startsWith(k.text) || k.text.startsWith(text)));
      if (old) { old.text = text; continue; }
      keep.push({ id: uid(), at: now(), ...u, text }); added++;
    }
  }
  dept.importedAt = now();
  save();
  return { projects: dept.projects.length, updatesAdded: added };
}
// The department's other tabs (trackers, task logs, leads), kept as tables: header + rows, empty rows and columns
// dropped. Stored in data/crm-tables.json, apart from crm.json, because some tabs have a thousand rows.
const TABLES_FILE = path.join(DATA_DIR, 'crm-tables.json');
let tables = {};
try { tables = JSON.parse(fs.readFileSync(TABLES_FILE, 'utf8')); } catch { tables = {}; }
const MAX_TABLE_ROWS = 5000;
function parseTable(raw) {
  const rows = (raw || []).map((r) => (r || []).map((c) => String(c ?? '').replace(/\s+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1').slice(0, 20000)));
  // the header: of the first 6 rows, the one with the most plain-text cells (some tabs have links above the header)
  let hi = 0, best = -1;
  rows.slice(0, 6).forEach((r, i) => { const n = r.filter((c) => c && !URL_RE.test(c) && !/^[\d.,]+$/.test(c)).length; if (n > best) { best = n; hi = i; } });
  const width = Math.max(0, ...rows.map((r) => r.length));
  const head = Array.from({ length: width }, (_, i) => rows[hi][i] || rows.slice(0, hi).map((r) => r[i]).find((c) => c && !URL_RE.test(c)) || '');
  const body = rows.slice(hi + 1).filter((r) => r.some(Boolean));
  const keepCol = head.map((h, i) => Boolean(h) || body.some((r) => r[i]));
  const pick = (r) => r.filter((_, i) => keepCol[i]);
  return { head: pick(head).map((h, i) => h || 'Column ' + (i + 1)), rows: body.slice(0, MAX_TABLE_ROWS).map((r) => { const x = pick(r); while (x.length < pick(head).length) x.push(''); return x; }), total: body.length };
}
function importTable(deptKey, tab, raw) {
  const t = parseTable(raw);
  (tables[deptKey] ||= {})[tab] = { tab, label: tabLabel(tab), ...t, at: now() };
  return t.total;
}
const saveTables = () => fs.writeFileSync(TABLES_FILE, JSON.stringify(tables));

// ───────── The SUMMARY tab ("SUMMARY.All.Proj.Tasks"): one row per project, under COMPLETED / ONGOING / UPCOMING /
// HANDOVER headings, with its links, revenue, rating, details and one column per department (SALES, GOVT WORKS, LEGAL,
// CASES, FUNDS, ACCOUNTS, EXECUTION, DIGITAL MARKETING, WEB DEVELOPMENT, HR.OP). Every cell is kept exactly as written
// (only extra spaces are removed); "0", "N/A", "-" mean nothing to report.
const SUMMARY_TAB = /^\s*SUMMARY/i;
const NOTHING = /^(0|n\s*\/?\s*a\.?|-+|\.+|nil|none)$/i;
const cleanCell = (c) => String(c ?? '').replace(/[\s\u00a0]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1');
// which dashboard department a summary column belongs to
function deptOfCol(h) {
  const s = String(h).toUpperCase();
  return /SALES/.test(s) ? 'sales' : /GOVT|LEGAL|CASE|LIAS/.test(s) ? 'legal' : /FUND|ACCOUNT/.test(s) ? 'accounts' : /EXECUTION|ARCHITECT|ENGINEER/.test(s) ? 'architecture' : /DIGITAL|WEB|MARKETING/.test(s) ? 'digital' : /\bHR|OPERATION/.test(s) ? 'hrop' : '';
}
// "SALES..COUNT" -> "Sales count", "LEGAL(OPINION 2)" -> "Legal (opinion 2)", "FUNDS()" -> "Funds"
function headLabel(h) {
  const s = String(h).replace(/\(\s*\)/g, '').replace(/\.{2,}/g, ' ').replace(/[.\s]+$/, '').replace(/\s*\(\s*/g, ' (').replace(/\s+/g, ' ').trim();
  if (s !== s.toUpperCase()) return s;
  const low = s.toLowerCase().replace(/webdevelopment/g, 'web development').replace(/\b(hr|op|gmap|jv|oc)\b/g, (w) => w.toUpperCase());
  return low.charAt(0).toUpperCase() + low.slice(1);
}
function summaryStatus(sec) {
  return /COMPLET|DONE|CLOSED/i.test(sec) ? 'completed' : /ONGOING|CURRENT|RUNNING/i.test(sec) ? 'ongoing' : /UPCOMING|FUTURE|PIPELINE/i.test(sec) ? 'upcoming' : /HANDOVER/i.test(sec) ? 'handover' : 'other';
}
function parseSummary(raw, tab) {
  const rows = (raw || []).map((r) => (r || []).map(cleanCell));
  const width = Math.max(0, ...rows.map((r) => r.length));
  const isSection = (r) => { const n = r[0] || ''; return /\bPROJECTS?$/i.test(n) || /^ONLY\b/i.test(n) || (/HANDOVER/i.test(n) && !r.slice(1, 5).some((c) => URL_RE.test(c))); };
  const first = rows.findIndex((r, i) => i > 0 && r[0] && !isSection(r) && r.slice(1).some(Boolean));
  const headRows = rows.slice(0, first < 0 ? rows.length : first).concat(rows.filter(isSection));
  // a column's name: the first plain text above the projects (row 1 has the department columns, the section row the links)
  const head = Array.from({ length: width }, (_, i) => (i === 0 ? 'Project' : headRows.map((r) => r[i]).find((c) => c && !URL_RE.test(c) && !/^[\d.]+$/.test(c)) || ''));
  const roleOf = (h) => (/cl[ao]?ude|calude/i.test(h) ? 'claude' : /project.*page|artifact/i.test(h) ? 'page' : /drive/i.test(h) ? 'drive' : /gmap|\bpin\b|map/i.test(h) ? 'map' : /revenue/i.test(h) ? 'revenue' : /rating/i.test(h) ? 'rating' : /detail/i.test(h) ? 'details' : '');
  const cols = head.map((h, i) => ({ i, head: h, label: i === 0 ? 'Project' : headLabel(h) || 'Column ' + (i + 1), role: i === 0 ? 'name' : roleOf(h) || 'work', dept: i === 0 || roleOf(h) ? '' : deptOfCol(h) }));
  const projects = [], sections = [];
  let section = { name: '', status: 'other', note: [] };
  rows.forEach((r, ri) => {
    const name = r[0] || '';
    if (!name || /^x+c*$/i.test(name)) return;
    if (isSection(r)) {
      section = { name: name.replace(/^GOVIANU\s+/i, '').trim(), status: summaryStatus(name), note: cols.filter((c) => c.role === 'work' && r[c.i] && !NOTHING.test(r[c.i])).map((c) => ({ label: c.label, dept: c.dept, text: r[c.i] })) };
      sections.push(section);
      return;
    }
    if (first < 0 || ri < first) return;
    const p = { key: keyOf(name), row: ri + 1, name, section: section.name, status: section.status, links: {}, place: '', revenue: '', rating: '', details: '', work: [] };
    for (const c of cols.slice(1)) {
      const v = r[c.i] || '';
      if (!v || NOTHING.test(v)) continue;
      if (['claude', 'page', 'drive', 'map'].includes(c.role)) { if (URL_RE.test(v)) p.links[c.role] = v.split(/\s+/)[0]; else if (c.role === 'map') p.place = v; continue; }
      if (c.role === 'revenue' || c.role === 'rating' || c.role === 'details') { p[c.role] = v; continue; }
      p.work.push({ col: c.i, label: c.label, dept: c.dept, text: v });
    }
    projects.push(p);
  });
  return { tab, at: now(), cols: cols.filter((c) => c.role === 'work').map(({ i, label, head: h, dept }) => ({ i, label, head: h, dept, deptName: DEPT[dept]?.name || '' })), sections, projects };
}
// ───────── Tasks from the sheet: every task-log tab (DATE | ASSIGN BY | ASSIGNED TO | … | TASK ID | TASK NAME/SUMMARY |
// DETAILS | PRESENT STATUS | NEXT STEP …). Each person sees the rows assigned to them in their department; HR / admin see all.
function sheetTasks(dept, tab, raw) {
  // the header row is the one naming ASSIGN… and TASK / WORK… (some tabs have a number or links above it)
  const clean = (raw || []).map((r) => (r || []).map((c) => String(c ?? '').replace(/[\s\u00a0]+/g, ' ').trim().replace(/^(\d+)\.0$/, '$1')));
  const hi = clean.slice(0, 10).findIndex((r) => r.some((c) => /ASSIGN|REQUESTED/i.test(c)) && r.some((c) => /TASK|WORK/i.test(c)));
  const t = hi > -1 ? { head: clean[hi], rows: clean.slice(hi + 1).filter((r) => r.some(Boolean)) } : parseTable(raw);
  const width = Math.max(t.head.length, ...t.rows.map((r) => r.length));
  // every column keeps the sheet's own heading ("Column 12" when it has none; a repeated heading gets "(2)")
  const seen = {};
  const H = Array.from({ length: width }, (_, i) => { let h = String(t.head[i] || '').trim() || 'Column ' + (i + 1); if (seen[h]) h += ' (' + ++seen[h] + ')'; else seen[h] = 1; return h; });
  const col = (re, not) => H.findIndex((h) => re.test(h) && !(not && not.test(h)));
  const c = { by: col(/ASSIGN(ED)?\s*BY/i), to: col(/ASSIGNED\s*TO|REQUESTED\s*TO|WORK\s*ASSIGNED|ASSIGNED/i, /BY/i), id: col(/TASK\s*ID/i),
    title: [col(/TASK\s*(NAME|SUMMARY)/i), col(/WORK\s*TO\s*BE\s*DONE/i), col(/^TASK$/i), col(/TASK\s*DETAIL/i), col(/PROJECT\s*NAME/i)].find((i) => i > -1) ?? -1,
    status: col(/PRESENT|STATUS|STAGE/i), date: col(/^DATE$|^DATE\b/i) };
  if (c.to < 0 || !H.some((h) => /TASK|WORK/i.test(h))) return [];
  const g = (r, i) => (i > -1 ? String(r[i] || '').trim() : '');
  const out = [];
  let lastDate = ''; // a date written once covers the rows under it
  t.rows.forEach((r, i) => {
    if (r.filter(Boolean).length < 2) return;
    // the title: the task name / summary; else the first longer text in the row
    const title = g(r, c.title) || g(r, c.id) || r.find((x, k) => k !== c.to && k !== c.by && x && x.length > 3 && !anyDate(x) && !URL_RE.test(x)) || '';
    if (!title) return;
    const status = g(r, c.status);
    const fields = H.map((h, k) => [h, g(r, k)]).filter((f) => f[1] && !/^[-.]+$/.test(f[1]));
    out.push({ id: crypto.createHash('sha1').update([dept, tab, i, title, r[0]].join('|')).digest('hex').slice(0, 16), dept, tab, label: tabLabel(tab),
      date: (lastDate = anyDate(g(r, c.date > -1 ? c.date : 0)) || anyDate(r.find((x) => anyDate(x)) || '') || lastDate), by: g(r, c.by), to: g(r, c.to), taskId: g(r, c.id), title, status, fields,
      done: /\b(done|completed?|closed|finished|resolved|received|submitted)\b/i.test(status) && !/\bnot\s+(yet\s+)?(done|completed?)|pending/i.test(status) });
  });
  return out;
}
let lastSheetPull = 0;

// the department project card with the same name (for its day-by-day history): "G.PALANI" = "Govianu Palani\"
const looseKey = (k) => String(k || '').replace(/^(GOVIANU|G)(?=[A-Z0-9])/, '');
function summaryLinks(p) {
  const out = [];
  for (const d of DEPARTMENTS) for (const x of db.depts[d.key]?.projects || []) if (x.key === p.key || looseKey(x.key) === looseKey(p.key)) out.push({ dept: d.key, deptName: d.name, id: x.id });
  return out;
}
// Whose row is it: the "Lead owner" / "Handled by" / "Assigned to" / "Updated by" columns. A tab without such a column:
// any cell with the person's name. (Plain "Owner" is the land owner, not ours.)
const OWNER_COL = /lead\s*own|handled|assigned|updated\s*by|employee|requested\s*to|done\s*by|^\s*by\s*$/i;
function nameHit(cell, keys) {
  return String(cell || '').split(/[,/&+]|\s-\s| and /i).some((part) => {
    const words = part.trim().split(/\s+/).map(letters).filter((w) => w.length > 2);
    return keys.includes(letters(part)) || words.some((w) => keys.includes(w)) || (words.length > 1 && keys.includes(words[0] + words[1]));
  });
}
function ownRows(t, u) {
  const keys = nameKeys(u), cols = t.head.map((h, i) => (OWNER_COL.test(h) ? i : -1)).filter((i) => i > -1);
  const rows = t.rows.filter((r) => r.filter(Boolean).length > 1 && (cols.length ? cols.some((i) => nameHit(r[i], keys)) : r.some((c) => c.length < 60 && nameHit(c, keys))));
  return { ...t, rows, total: rows.length, mineOnly: true };
}
// the department's own rows only for a non-manager in a department that splits work by person (Sales)
const tableFor = (key, t, req) => (DEPT[key].own && !req.mgr ? ownRows(t, req.u) : t);
// Files in the department's main Drive folder (newest first). Needs GOOGLE_SERVICE_ACCOUNT_FILE and the folder shared
// with the service account's email; without it the Department page still shows the folder links.
const driveCache = {};
let driveLister = async (folderId) => {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) return null;
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/drive.readonly'] }).getClient();
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const r = await c.request({ url: `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime%20desc&pageSize=50&fields=files(id,name,mimeType,modifiedTime,webViewLink)&supportsAllDrives=true&includeItemsFromAllDrives=true` });
  return (r.data.files || []).map((x) => ({ name: x.name, folder: x.mimeType === 'application/vnd.google-apps.folder', modified: x.modifiedTime, url: x.webViewLink }));
};
async function driveFiles(key) {
  const main = DEPT[key]?.drive?.[0];
  if (!main) return null;
  const hit = driveCache[key];
  const load = () => driveLister(main.id).then((files) => { if (files) driveCache[key] = { at: Date.now(), files }; return files; }, (e) => { console.error('[crm] drive', key, e.message); if (hit) hit.busy = false; return null; });
  if (hit?.files) { if (Date.now() - hit.at > 10 * 60_000 && !hit.busy) { hit.busy = true; load(); } return hit.files; }
  return load();
}
// ───────── My drive: each person's own Drive folders, read through the service account ─────────
// The person shares their folder with the service account (Viewer) and pastes its link once. We also list the files
// they own anywhere the service account can see (the shared "2027 ALL DEPT" folder), newest first.
let driveClient = null;
let driveSearch = async (q) => {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) return null;
  if (!driveClient) { const { GoogleAuth } = require('google-auth-library'); driveClient = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/drive.readonly'] }).getClient(); }
  const r = await driveClient.request({ url: `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=folder,modifiedTime%20desc&pageSize=100&fields=files(id,name,mimeType,modifiedTime,webViewLink,iconLink)&supportsAllDrives=true&includeItemsFromAllDrives=true` });
  return (r.data.files || []).map((x) => ({ id: x.id, name: x.name, folder: x.mimeType === 'application/vnd.google-apps.folder', type: x.mimeType, modified: x.modifiedTime, url: x.webViewLink }));
};
const driveMemo = new Map();
async function driveQuery(q) {
  const hit = driveMemo.get(q);
  const load = () => driveSearch(q).then((files) => { if (files) driveMemo.set(q, { at: Date.now(), files }); return files; }, (e) => { if (hit) hit.busy = false; throw e; });
  if (hit?.files) { if (Date.now() - hit.at > 3 * 60_000 && !hit.busy) { hit.busy = true; load().catch(() => {}); } return hit.files; }
  return load();
}
const driveIdFrom = (link) => { const s = String(link || '').trim(); const m = s.match(/\/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{20,})$/); return m ? m[1] : ''; };
const driveSeen = new Map(); // user id -> folder ids they may open (their folders and what is inside them)
const seen = (u) => { if (!driveSeen.has(u.id)) driveSeen.set(u.id, new Set((u.driveFolders || []).map((f) => f.id))); return driveSeen.get(u.id); };
async function myDrive(u) {
  const ok = Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_FILE) || driveSearchSet;
  const shareWith = require('./crm-sheet').serviceEmail();
  const folders = [];
  for (const f of u.driveFolders || []) {
    const files = await driveQuery(`'${f.id}' in parents and trashed = false`).catch((e) => ({ error: e.message }));
    if (Array.isArray(files)) files.filter((x) => x.folder).forEach((x) => seen(u).add(x.id));
    folders.push({ ...f, files: Array.isArray(files) ? files : null, error: files?.error ? 'Could not open this folder – share it with ' + (shareWith || 'the service account') + ' as a Viewer.' : '' });
  }
  let owned = null;
  if (/^[^@\s']+@[^@\s']+\.[^@\s']+$/.test(u.email)) {
    owned = await driveQuery(`'${u.email}' in owners and trashed = false`).catch(() => null);
    if (owned) owned.filter((x) => x.folder).forEach((x) => seen(u).add(x.id));
  }
  return { ready: ok, shareWith, folders, owned, at: now() };
}
let driveSearchSet = false;

async function importFromSheet() {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw err(400, 'GOOGLE_SERVICE_ACCOUNT_FILE is not set in .env – share the sheet with the service account, or use scripts/crm-import.js --file');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
  if (!sheetId()) return { skipped: 'No Google Sheet connected yet' };
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId()}`;
  // one request for the tab names, one for every department tab (the Sheets API allows 60 reads a minute)
  const titles = new Set(((await c.request({ url: base + '?fields=sheets.properties.title' })).data.sheets || []).map((s) => s.properties.title));
  const sumTab = [...titles].find((t) => SUMMARY_TAB.test(t) && !SECRET_TAB.test(t));
  const wanted = [...new Set(DEPARTMENTS.flatMap((d) => [d.tab, ...(d.more || []), ...(d.tables || [])]).concat(sumTab || []))].filter((t) => titles.has(t) && !SECRET_TAB.test(t));
  const q = (t) => `'${t.replace(/'/g, "''")}'!A1:CZ${MAX_TABLE_ROWS + 10}`;
  const r = await c.request({ url: `${base}/values:batchGet?${wanted.map((t) => 'ranges=' + encodeURIComponent(q(t))).join('&')}` });
  const got = {}; wanted.forEach((t, i) => { got[t] = r.data.valueRanges?.[i]?.values || []; });
  return importAll(got);
}
// { 'SALES.2027': rows, … } -> every department's projects and tables (also used by scripts/crm-import.js --file)
function importAll(got) {
  const out = {};
  const taskList = [];
  // a tab shown under two departments (ENGINEERS): its tasks only once, under the first
  const taskTabs = new Set();
  for (const d of DEPARTMENTS) for (const t of [d.tab, ...(d.more || []), ...(d.tables || [])]) if (got[t] && !SECRET_TAB.test(t) && !taskTabs.has(t) && taskTabs.add(t)) { try { taskList.push(...sheetTasks(d.key, t, got[t])); } catch (e) { console.error('[crm] tasks', t, e.message); } }
  tables._tasks = { at: now(), list: taskList.slice(-12000) };
  out.tasks = taskList.length;
  const sumTab = Object.keys(got).find((t) => SUMMARY_TAB.test(t) && !SECRET_TAB.test(t));
  if (sumTab) { try { tables._summary = parseSummary(got[sumTab], sumTab); out.summary = { projects: tables._summary.projects.length }; } catch (e) { out.summary = { error: e.message }; } }
  for (const d of DEPARTMENTS) {
    try {
      // no project tab of its own (Web Development, Site Engineer): only its other tabs, if any
      const list = [d.tab, ...(d.more || [])].filter((t) => t && got[t]).map((tab) => ({ tab, rows: got[tab] }));
      out[d.key] = !d.tab ? {} : list.length ? importTabs(d.key, list) : { error: d.tab + ' tab not found' };
      out[d.key].tables = {};
      for (const t of d.tables || []) if (got[t] && !SECRET_TAB.test(t)) out[d.key].tables[t] = importTable(d.key, t, got[t]);
    } catch (e) { out[d.key] = { error: e.message }; }
  }
  saveTables();
  return out;
}

// ───────── HTTP ─────────
const router = express.Router();
// Speed: answers over ~1.4 KB go compressed (brotli / gzip – a JSON list shrinks 5–10×), and any request slower than
// 0.8 s is written to the log ("[slow api] GET /api/… 1234 ms") so the slow ones can be found
const zlib = require('zlib');
const encOf = (req) => { const ae = String(req.get('accept-encoding') || ''); return /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : ''; };
router.use((req, res, next) => {
  const t0 = Date.now(), enc = encOf(req);
  if (req.method !== 'GET') govRowsCache.clear(); // a change: lists worked out ahead are thrown away
  if (enc) {
    const json = res.json.bind(res);
    res.json = (obj) => {
      const body = JSON.stringify(obj);
      if (body === undefined || body.length < 1400 || res.headersSent) return json(obj);
      const buf = enc === 'br' ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(body) } }) : zlib.gzipSync(body, { level: 6 });
      res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': enc, 'Content-Length': String(buf.length), Vary: 'Accept-Encoding' });
      return res.end(buf);
    };
  }
  res.on('finish', () => { const ms = Date.now() - t0; if (ms > 800 && !/\/(events|stream)\b/.test(req.path)) console.log(`[slow api] ${req.method} ${req.originalUrl.split('?')[0]} ${ms} ms`); });
  next();
});
// the page (650 KB): compressed once at start (it changes only with an update + restart, which also changes its tag);
// an open browser that already has it gets "not changed" (304) instead of the whole page again
const PAGE = (() => {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'public', 'crm.html'));
    return { raw, br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }), gz: zlib.gzipSync(raw, { level: 9 }), tag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20) + '"' };
  } catch { return null; }
})();
const h = (fn) => async (req, res) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out ?? { ok: true }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
};
router.get('/', (req, res) => {
  if (!PAGE) return res.set('Cache-Control', 'no-store').sendFile(path.join(__dirname, '..', 'public', 'crm.html'));
  res.set({ 'Cache-Control': 'no-cache', ETag: PAGE.tag, Vary: 'Accept-Encoding', 'Content-Type': 'text/html; charset=utf-8' });
  if (String(req.get('if-none-match') || '').split(/\s*,\s*/).includes(PAGE.tag)) return res.status(304).end();
  const enc = encOf(req), buf = enc === 'br' ? PAGE.br : enc === 'gzip' ? PAGE.gz : PAGE.raw;
  if (enc) res.set('Content-Encoding', enc);
  res.set('Content-Length', String(buf.length)).end(buf);
});
// the "How the dashboard works" video, served next to the page (whatever the hub's base path is)
router.get('/govianu-works.mp4', (req, res) => res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(__dirname, '..', 'public', 'govianu-works.mp4'), (e) => { if (e && !res.headersSent) res.status(404).end(); }));
router.get('/how-it-works.mp4', (req, res) => res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(__dirname, '..', 'public', 'how-it-works.mp4')));
router.get('/privacy', (req, res) => res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(__dirname, '..', 'public', 'privacy.html')));
// the dashboard's icon (browser tab, bookmarks, phone home screen)
// the notification worker (3-hourly "what are you doing?" even when the dashboard is closed) and the home-screen app file
router.get('/sw.js', (req, res) => res.set({ 'Cache-Control': 'no-cache', 'Content-Type': 'text/javascript; charset=utf-8' }).sendFile(path.join(__dirname, '..', 'public', 'crm-sw.js')));
router.get('/manifest.webmanifest', (req, res) => res.set('Content-Type', 'application/manifest+json').send(JSON.stringify({ name: 'Govianu Employees', short_name: 'Govianu', start_url: './', scope: './', display: 'standalone', background_color: '#ffffff', theme_color: '#0b5d63', icons: [{ src: 'icon-180.png', sizes: '180x180', type: 'image/png' }, { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml' }] })));
for (const f of ['favicon.svg', 'icon-180.png', 'icon-32.png']) router.get('/' + f, (req, res) => res.set('Cache-Control', 'public, max-age=86400').sendFile(path.join(__dirname, '..', 'public', f)));
router.get('/tour/:file', (req, res) => { const f = String(req.params.file); if (!/^[a-z]+\.(mp3|png|jpg)$/.test(f)) return res.status(404).end(); res.set('Cache-Control', 'public, max-age=86400').sendFile(path.join(__dirname, '..', 'public', 'tour', f), (e) => { if (e && !res.headersSent) res.status(404).end(); }); });
router.get('/how-it-works.jpg', (req, res) => res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(__dirname, '..', 'public', 'how-it-works.jpg')));
router.get('/api/departments', (req, res) => res.json({ departments: DEPARTMENTS.map(({ key, name }) => ({ key, name })), setup: !db.users.length }));

const tries = new Map();
// ───────── Two accounts on one device: each login is remembered (signed, httpOnly cookie, same 12 h as the login
// itself) so the person can switch between them without typing the password again. At most MAX_ACCOUNTS.
const ACCOUNTS = 'crm_accounts', MAX_ACCOUNTS = 2, SESSION_MS = 12 * 3600_000;
const cookieOpts = (req, ms) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: ms, path: '/' });
function readAccounts(req) {
  try { return (jwt.verify(req.cookies?.[ACCOUNTS] || '', SECRET).list || []).filter((a) => a && a.uid && a.exp > now()); } catch { return []; }
}
function writeAccounts(req, res, list) {
  list = list.filter((a, i) => list.findIndex((b) => b.uid === a.uid) === i).slice(0, MAX_ACCOUNTS);
  if (!list.length) return res.clearCookie(ACCOUNTS, { path: '/' });
  const ms = Math.max(...list.map((a) => a.exp)) - now();
  res.cookie(ACCOUNTS, jwt.sign({ list }, SECRET, { expiresIn: Math.ceil(ms / 1000) }), cookieOpts(req, ms));
}
function currentSession(req) {
  try { const p = jwt.verify(req.cookies?.[COOKIE] || '', SECRET); return { uid: p.uid, dept: p.dept, exp: p.exp * 1000 }; } catch { return null; }
}
function setSessionCookie(req, res, a) {
  const ms = a.exp - now();
  res.cookie(COOKIE, jwt.sign({ uid: a.uid, dept: a.dept }, SECRET, { expiresIn: Math.ceil(ms / 1000) }), cookieOpts(req, ms));
}
function startSession(req, res, u, dept) {
  const a = { uid: u.id, dept, exp: now() + SESSION_MS };
  setSessionCookie(req, res, a);
  const cur = currentSession(req), list = readAccounts(req);
  if (cur && cur.uid !== u.id && !list.some((x) => x.uid === cur.uid)) list.unshift(cur);
  writeAccounts(req, res, [a, ...list.filter((x) => x.uid !== u.id)]);
}
const accountsOut = (req, curId) => readAccounts(req).map((a) => ({ a, u: userById(a.uid) })).filter((x) => x.u && x.u.active !== false)
  .map(({ a, u }) => ({ id: u.id, name: u.name, email: u.email, dept: a.dept === 'all' ? 'All departments' : DEPT[a.dept]?.name || '', current: u.id === curId }));
router.post('/api/accounts/switch', h((req, res) => {
  const list = readAccounts(req), a = list.find((x) => x.uid === String(req.body.id || ''));
  const u = a && userById(a.uid);
  if (!u || u.active === false) throw err(400, 'That account is signed out on this device – log in to it again');
  setSessionCookie(req, res, a);
  writeAccounts(req, res, [a, ...list.filter((x) => x !== a)]);
  return { ok: true, dept: a.dept };
}));

router.post('/api/login', h((req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const t = tries.get(email) || { n: 0, at: 0 };
  if (t.n >= 8 && now() - t.at < 15 * 60_000) throw err(429, 'Too many tries. Wait 15 minutes or ask HR to reset your password.');
  const u = db.users.find((x) => x.email === email && x.active !== false);
  if (!u || !checkPw(req.body.password, u.pw)) { tries.set(email, { n: t.n + 1, at: now() }); throw err(401, 'Wrong email or password'); }
  tries.delete(email);
  const dept = String(req.body.dept || '');
  if (dept === 'all' ? !isManager(u) : !DEPT[dept] || (!isManager(u) && !memberOf(u, dept))) throw err(403, dept === 'all' ? 'Only admin can open all departments' : 'You are not in this department. Choose your department, or ask HR to add you.');
  u.lastLoginAt = now();
  save();
  startSession(req, res, u, dept);
  return { ok: true };
}));

// Sign-up / forgot password. The code is emailed to HR, who checks the person works at Govianu and passes it on.
// every dashboard email goes from the Govianu mailbox (CRM_SMTP_* / CRM_MAIL_FROM in .env), else the hub's default one
let mailer = async (to, subject, text, opts) => require('./mail').sendMail(to, subject, text, { ...(typeof opts === 'object' && opts ? opts : {}), brand: 'crm' });
let mailReady = () => require('./mail').mailConfigured('crm');
// office hours, late / early, "not logged in" and "no DPR" emails, the DPR email to support
// Mail that should come from the employee (the DPR): from their own Gmail when they have connected it, otherwise from the
// dashboard's mailbox in their name. If Gmail stops working (they removed access), the dashboard's mailbox sends it
// and they are asked to connect again.
const gmail = require('./gmail');
async function deliver(to, subject, text, opts) {
  const o = typeof opts === 'object' && opts ? opts : {};
  const u = o.asUser && userById(o.asUser);
  if (u?.gmail?.rt && gmail.configured()) {
    const me = u.gmail.email.toLowerCase();
    const cc = String(o.cc || '').split(',').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== me && x.toLowerCase() !== String(u.email).toLowerCase()).join(', ');
    try {
      await gmail.send({ refresh: gmail.dec(u.gmail.rt), from: u.gmail.email, fromName: o.fromName, to, cc: cc || undefined, subject, text });
      u.gmail.lastSent = now(); delete u.gmail.error; save();
      return;
    } catch (e) {
      console.error('[crm] gmail send for', u.id, e.message);
      if (e.lost) { u.gmail = { email: u.gmail.email, lost: true, error: 'Gmail access was removed – connect again', at: now() }; } else u.gmail.error = e.message;
      save();
    }
  }
  const { asUser, ...rest } = o;
  return mailer(to, subject, text, rest);
}
const rules = require('./crm-rules').createRules({ db, save, now, today, uid, onLeave, DEPT, HR_EMAIL, userById, mailer: () => deliver, callsFor: (u, d) => callsFor(u, d), ratingFor: (t) => ratingFor(t) });
const mask = (e) => e.replace(/^(.{2}).*(@.*)$/, '$1•••$2');
const codeTries = new Map();
router.post('/api/code', h(async (req) => {
  const kind = req.body.kind === 'reset' ? 'reset' : 'join';
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err(400, 'Enter your own email address');
  const key = (req.ip || '') + '|' + email, t = codeTries.get(key) || { n: 0, at: now() };
  if (now() - t.at > 3600_000) { t.n = 0; t.at = now(); }
  if (++t.n > 3) throw err(429, 'Too many codes asked for. Try again in an hour, or call HR.');
  codeTries.set(key, t);
  const user = db.users.find((u) => u.email === email);
  let c;
  if (kind === 'join') {
    const name = String(req.body.name || '').trim().replace(/\s+/g, ' '), dept = String(req.body.dept || ''), phone = String(req.body.phone || '').trim();
    if (name.length < 2) throw err(400, 'Enter your full name');
    if (!DEPT[dept]) throw err(400, 'Choose your department');
    if (user) throw err(400, 'You already have an account. Log in, or use "Forgot password".');
    c = { kind, email, name, phone, dept };
  } else {
    if (!user || user.active === false) throw err(400, 'No active account with this email. Create your account, or ask HR.');
    c = { kind, email, name: user.name, dept: (user.departments || [])[0] || '' };
  }
  db.codes = (db.codes || []).filter((x) => x.exp > now() && !(x.email === email && x.kind === kind));
  // forgot password: the code goes to the person's own email (valid 15 minutes); sign-up codes still go to HR
  const RESET_MIN = 15;
  Object.assign(c, { id: uid(), code: String(crypto.randomInt(100000, 1000000)), exp: now() + (kind === 'reset' ? RESET_MIN * 60_000 : CODE_HOURS * 3600_000), tries: 0, at: now() });
  db.codes.push(c); save();
  if (kind === 'reset') {
    if (!mailReady()) { console.error('[crm] reset code not sent: no SMTP settings (CRM_SMTP_* or SMTP_*) in .env'); throw err(503, 'Password reset emails are not set up yet. Please ask HR to reset your password.'); }
    await mailer(email, `Your Govianu dashboard code: ${c.code}`,
      `Hi ${c.name.split(' ')[0]},\n\nYour code to set a new password on the Govianu employee dashboard is:\n\n    ${c.code}\n\nIt works for ${RESET_MIN} minutes. If you did not ask for it, ignore this email – your password stays the same.\n\nGovianu`)
      .catch((e) => { console.error('[crm] reset mail:', e.message); throw err(502, 'Could not send the email right now – try again in a minute.'); });
    return { ok: true, sentTo: mask(email), minutes: RESET_MIN };
  }
  const dn = DEPT[c.dept]?.name || '—';
  await mailer(HR_EMAIL, `Govianu CRM ${kind === 'join' ? 'sign-up' : 'password reset'} code for ${c.name} (${dn}): ${c.code}`,
    (kind === 'join' ? `${c.name} wants to join the Govianu CRM.\n\nEmail: ${email}\nPhone: ${c.phone || '—'}\nDepartment: ${dn}\n\n` : `${c.name} (${email}) asked to reset their Govianu CRM password.\n\n`) +
    `If this person works with Govianu, give them this code: ${c.code}\nIt works for ${CODE_HOURS} hours. If you do not know them, ignore this email.\n\nThe code is also shown to HR in the CRM under Approvals.`)
    .catch((e) => { console.error('[crm] code mail:', e.message); });
  return { ok: true, sentTo: mask(HR_EMAIL), hours: CODE_HOURS };
}));
// First time: the employee creates their own account and password and is signed in straight away.
// HR gets an email for every new account (and sees it under Employees) so anyone who is not staff can be deactivated.
const signupTries = new Map();
router.post('/api/signup', h(async (req, res) => {
  const ip = req.ip || '', t = signupTries.get(ip) || { n: 0, at: now() };
  if (now() - t.at > 3600_000) { t.n = 0; t.at = now(); }
  if (++t.n > 5) throw err(429, 'Too many accounts from here. Try again in an hour, or ask HR.');
  signupTries.set(ip, t);
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' '), dept = String(req.body.dept || ''), phone = String(req.body.phone || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (name.length < 2) throw err(400, 'Enter your full name');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err(400, 'Enter your own email address');
  if (!DEPT[dept]) throw err(400, 'Choose your department');
  if (pw.length < 8) throw err(400, 'Choose a password of at least 8 characters');
  if (db.users.some((u) => u.email === email)) throw err(400, 'You already have an account. Log in, or use "Forgot password".');
  const p = require('./store').normPhone(phone);
  const u = addUser({ name, email, phone: p ? fmtPhone(p) : phone, departments: [dept], password: pw });
  u.selfSignup = true; u.lastLoginAt = now(); save();
  mailer(HR_EMAIL, `New employee on the Govianu dashboard: ${u.name} (${DEPT[dept].name})`,
    `${u.name} created their account on the Govianu employee dashboard.\n\nEmail: ${email}\nPhone: ${u.phone || '—'}\nDepartment: ${DEPT[dept].name}\n\nIf this person does not work with Govianu, open the dashboard → Employees and press Deactivate.`)
    .catch((e) => console.error('[crm] signup mail:', e.message));
  startSession(req, res, u, dept);
  return { ok: true, dept };
}));
router.post('/api/code/verify', h((req, res) => {
  const kind = req.body.kind === 'reset' ? 'reset' : 'join';
  const email = String(req.body.email || '').trim().toLowerCase();
  const c = (db.codes || []).find((x) => x.email === email && x.kind === kind && x.exp > now());
  if (!c) throw err(400, 'No valid code for this email – ask for a new one');
  if (c.tries >= 5) { db.codes = db.codes.filter((x) => x !== c); save(); throw err(400, 'Too many wrong codes – ask for a new one'); }
  if (String(req.body.code || '').trim() !== c.code) { c.tries++; save(); throw err(400, 'Wrong code'); }
  const pw = String(req.body.password || '');
  if (pw.length < 8) throw err(400, 'Choose a password of at least 8 characters');
  let u;
  if (kind === 'join') u = addUser({ name: c.name, email, phone: c.phone, departments: [c.dept], password: pw });
  else { u = db.users.find((x) => x.email === email); if (!u) throw err(400, 'Account not found'); u.pw = hashPw(pw); }
  db.codes = db.codes.filter((x) => x !== c);
  u.lastLoginAt = now(); save();
  const dept = isManager(u) && !(u.departments || []).length ? 'all' : homeDept(u);
  startSession(req, res, u, dept);
  return { ok: true, dept };
}));
router.post('/api/logout', (req, res) => {
  const as = String(req.get('x-crm-as') || ''), cur = (as && readAccounts(req).find((a) => a.uid === as)) || currentSession(req);
  const rest = req.body?.all ? [] : readAccounts(req).filter((a) => a.uid !== cur?.uid && userById(a.uid)?.active !== false);
  if (rest.length) { setSessionCookie(req, res, rest[0]); writeAccounts(req, res, rest); return res.json({ ok: true, switched: true, dept: rest[0].dept }); }
  res.clearCookie(COOKIE, { path: '/' }); res.clearCookie(ACCOUNTS, { path: '/' });
  res.json({ ok: true });
});

// Callyzer webhook: Callyzer → Connectors → API & Webhook → Webhook Config, URL
//   https://hub.govianu.com/crm/api/webhooks/callyzer?key=<CALLYZER_WEBHOOK_KEY>
router.post('/api/webhooks/callyzer', express.json({ limit: '10mb' }), (req, res) => {
  const want = String(process.env.CALLYZER_WEBHOOK_KEY || '');
  const got = String(req.query.key || req.get('x-webhook-key') || req.get('secret') || req.get('x-secret') || '').replace(/^Bearer\s+/i, '');
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.status(401).json({ error: 'Key not accepted' });
  const n = callyzer.fromWebhook(req.body);
  res.json({ ok: true, added: n });
});

// WhatsApp from the Sales team's own SIMs (Zernio, WhatsApp Business app coexistence) – counts only, see lib/crm-wasim.js.
// Zernio → Webhooks → URL: the address shown to admins on Sales calls (it carries the secret key)
const wasim = require('./crm-wasim');
wasim.init({ db, save: () => save(), now, today, userById });
let wasimTidy = 0;
router.post('/api/webhooks/wa-sim', express.json({ limit: '2mb' }), (req, res) => {
  if (!wasim.keyOk(req.query.key)) return res.status(401).json({ error: 'Key not accepted' });
  let n = 0;
  try { n = wasim.take(req.body); if (now() - wasimTidy > 3600_000) { wasimTidy = now(); wasim.tidy(); } } catch (e) { console.error('[wa-sim]', e.message); }
  res.json({ ok: true, counted: n });
});

// ───────── Govianu pop-up helper (Windows tray program, public/govianu-helper.ps1). Each laptop gets its own key when
// the person downloads the setup file from My day; only a hash of the key is kept (db.helpers). The helper asks
// /api/helper/state every minute and shows the 3-hour check (red) and new lead alerts (blue) on top of every app.
const helperHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
function helperUser(req) {
  const k = String(req.get('x-helper-key') || '');
  const d = k.length > 20 && (db.helpers || []).find((x) => x.hash === helperHash(k));
  const u = d && userById(d.uid);
  if (!u || u.active === false) { const e = new Error('This laptop is switched off – get the helper again from the dashboard'); e.status = 401; throw e; }
  if (now() - (d.seen || 0) > 600_000) { d.seen = now(); save(); }
  return u;
}
// who gets the big NEW LEAD pop-up (dashboard + pop-up helper): the people HR ticks under Re-approach → Settings
// (db.settings.leadPopup) – until then, the people who assign re-approach potentials. Everyone else gets only the email.
const popupIds = () => (Array.isArray(db.settings.leadPopup) ? db.settings.leadPopup : govOf().reachLeadIds()).filter((id) => userById(id));
// pop-ups only while the person is logged in for the day (attendance in, not out) – and only for alerts since that login
// a lead alert / good worker as a notification on the devices that take the pop-ups that way; tap → the dashboard pop-up
function popPush(u, title) {
  worktime.pushTo(u.id, { title: title || 'New lead alert', body: 'Tap to open it on the dashboard.', tag: 'lead-pop', url: './' }, { pop: true }).catch(() => null);
}
function myAlerts(u) {
  const leads = popupIds().includes(u.id); // lead alerts: only the people picked; a good worker from the labour network: whoever it was sent to
  const s = u.role === 'admin' ? null : worktime.state(u);
  return (db.alertInbox?.[u.id] || []).filter((x) => !x.seenAt && (leads || x.kind === 'labour') && (!s || (s.working && x.at >= s.inAt)));
}
// the setup file: a plain, readable Windows batch file – writes this laptop's key, fetches the installer and runs it
function helperSetup(base, key) {
  return ['@echo off', 'echo Setting up Govianu pop-ups on this laptop...', 'set "D=%LOCALAPPDATA%\\GovianuHelper"', 'if not exist "%D%" mkdir "%D%"',
    `>"%D%\\config.txt" echo ${base}`, `>>"%D%\\config.txt" echo ${key}`,
    `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest -UseBasicParsing -Uri '${base}/helper-install.ps1' -OutFile (Join-Path $env:LOCALAPPDATA 'GovianuHelper\\install.ps1')"`,
    'if errorlevel 1 goto bad',
    'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%D%\\install.ps1"',
    'if errorlevel 1 goto bad',
    'echo.', 'echo Done! A green G appears near the clock in a few seconds.', 'echo The 3-hour check and new lead alerts will now pop up on top of your screen.', 'echo You can close this window.', 'timeout /t 15 >nul', 'exit /b 0',
    ':bad', 'echo.', 'echo Something went wrong - check the internet, then send a screenshot of this window to the admin.', 'pause', 'exit /b 1', ''].join('\r\n');
}
const T12 = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
router.get('/helper.ps1', (req, res) => res.set('Cache-Control', 'no-store').type('text/plain; charset=utf-8').sendFile(path.join(__dirname, '..', 'public', 'govianu-helper.ps1')));
// the Chrome extension (every laptop): a zip to load in chrome://extensions, until it is on the Chrome Web Store
router.get('/govianu-popups.zip', (req, res) => res.set('Cache-Control', 'no-store').type('application/zip').sendFile(path.join(__dirname, '..', 'public', 'govianu-popups.zip')));
router.get('/helper-install.ps1', (req, res) => res.set('Cache-Control', 'no-store').type('text/plain; charset=utf-8').sendFile(path.join(__dirname, '..', 'public', 'govianu-helper-install.ps1')));
// the Windows program compares this with its own copy and restarts itself (start.ps1 fetches the new one) when it changed
let hv = { at: 0, ver: '' };
function helperVer() {
  try { const f = path.join(__dirname, '..', 'public', 'govianu-helper.ps1'), m = require('fs').statSync(f).mtimeMs; if (m !== hv.at) hv = { at: m, ver: crypto.createHash('sha256').update(require('fs').readFileSync(f)).digest('hex') }; } catch { /* no file */ }
  return hv.ver;
}
router.get('/api/helper/state', h((req) => {
  const u = helperUser(req), s = worktime.state(u);
  const line = s.loggedOut ? 'logged out for the day' : !s.working ? 'not logged in for the day' : s.checkDue ? '3-hour check due' : s.dueAt ? 'next check ' + T12(s.dueAt) : 'on';
  const al = alertsFor(u);
  return { name: u.name, email: u.email || '', working: s.working, loggedOut: s.loggedOut, checkDue: Boolean(s.checkDue), checkEvery: s.checkEvery || 180, dueAt: s.dueAt, line,
    alerts: al.items.slice(-10).map((x) => ({ id: x.id, at: x.at, title: x.title, text: x.text, phone: x.phone || '', assign: Boolean(x.assign), who: x.who || '', givenTo: x.givenTo || '', enq: x.enq || '' })), team: al.team, ver: helperVer() };
}));
router.post('/api/helper/assign', express.json(), h(async (req) => popupAssign(helperUser(req), String(req.body?.phone || ''), String(req.body?.uid || ''), String(req.body?.enq || ''))));
router.post('/api/helper/now', express.json(), h((req) => { const u = helperUser(req); worktime.checkIn(u, { did: req.body?.did, next: req.body?.next }); return { ok: true }; }));
// 'Not me' on a pop-up: unlink only this laptop's key (the account's other laptops stay on)
router.post('/api/helper/forget', h((req) => { const k = String(req.get('x-helper-key') || ''); if (k.length > 20) { const hs = helperHash(k); db.helpers = (db.helpers || []).filter((x) => x.hash !== hs); save(); } return { ok: true }; }));
router.post('/api/helper/seen', h((req) => { const u = helperUser(req); for (const x of db.alertInbox?.[u.id] || []) x.seenAt ||= now(); save(); return { ok: true }; }));

// ───────── Careers: the 3 recruitment forms candidates fill on their phone (lib/crm-recruit.js) – public, no login.
// /careers/apply?dept=sales – the open link (govianu.com → Careers); /careers/f/<token> – a candidate's own link from HR.
const RC = require('./crm-recruit');
const careersBase = () => String(process.env.CRM_URL || 'https://hub.govianu.com/crm').replace(/\/+$/, '');
const careersPage = (req, res) => res.set('Cache-Control', 'no-store').type('html').sendFile(path.join(__dirname, '..', 'public', 'careers.html'));
router.get('/careers', (req, res) => res.redirect(302, careersBase() + '/careers/apply'));
router.get('/careers/apply', careersPage);
router.get('/careers/f/:t', careersPage);
const rcHits = new Map();
function rcLimit(req) {
  const ip = String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim(), t = now(), list = (rcHits.get(ip) || []).filter((x) => t - x < 3600e3);
  if (list.length >= 40) throw err(429, 'Too many tries – please wait a while and try again');
  list.push(t); if (rcHits.size > 5000) rcHits.clear(); rcHits.set(ip, list);
}
const rcByToken = (t) => (t && t.length >= 8 ? ivList().find((x) => x.formToken === t) : null);
const RC_GONE = 'This link is not valid any more – please ask Govianu HR for a new one';
const RC_INTRO = { background: 'About you, your education and work, and what you know about our field.', self: 'Rate your own skills for the team you are applying to – be honest, it helps us plan your training.', network: 'Who you know in the industry and how you would use your network.' };
router.get('/careers/api/def', h((req) => {
  const t = String(req.query.t || ''), x = rcByToken(t);
  if (t && !x) throw err(404, RC_GONE);
  const dept = x ? RC.candDept(x) : RC.deptKey(req.query.dept);
  return { depts: RC.DEPTS, dept, forms: RC.defs(dept || 'other'), intro: RC_INTRO, done: x ? RC.done(x) : {}, cand: x ? { name: x.name } : null,
    prefill: x ? { name: x.name || '', email: x.email || '', phone: String(x.phone || '').slice(-10), role: x.role || '', dept: RC.DEPT_NAME[dept] || '' } : dept ? { dept: RC.DEPT_NAME[dept] } : {} };
}));
router.post('/careers/api/submit', h((req) => {
  const b = req.body || {};
  if (b.website) return { ok: true }; // the hidden field only robots fill
  rcLimit(req);
  const form = String(b.form || '');
  if (!RC.FORM_KEYS.includes(form)) throw err(400, 'Unknown form');
  let x = rcByToken(String(b.t || ''));
  if (b.t && !x) throw err(404, RC_GONE);
  if (!x && form !== 'background') throw err(400, 'Please fill form 1 first');
  const dept = form === 'self' ? RC.candDept(x) : '';
  const ans = RC.check(form, dept, b.answers);
  let fresh = false;
  if (!x) { // an application from the Careers page: a new candidate every HR person sees
    const ph = RC.digits(ans.phone), before = ivList().find((y) => ph && y.phone === ph);
    x = { id: uid(), status: 'applied', hrRating: 0, at: now(), by: 'Website', byId: '', web: true, source: 'Careers page', formToken: RC.token(), forms: {}, ...(before ? { dupOf: before.id } : {}) };
    ivList().push(x); fresh = true;
  }
  const wasAll = RC.allDone(x);
  x.forms ||= {};
  x.forms[form] = { at: now(), answers: ans, ...(form === 'self' ? { dept } : {}) };
  if (form === 'background') RC.cardFields(ans, Boolean(x.web))(x);
  save();
  const hr = x.byId ? [x.byId] : db.users.filter((u) => u.active !== false && u.role === 'hr').map((u) => u.id);
  const line = `${x.name}${x.dept ? ' – ' + x.dept : ''}`;
  if (fresh) for (const id of hr) worktime.pushTo(id, { title: 'New job application', body: `${line} applied on the website. Open Interviews.`, tag: 'iv-' + x.id, url: './' }).catch(() => null);
  if (!wasAll && RC.allDone(x)) {
    const to = x.formsSentBy && userById(x.formsSentBy) ? [x.formsSentBy] : hr; // whoever sent the link (website applicants: HR)
    for (const id of to) worktime.pushTo(id, { title: `${x.name} filled all 3 forms`, body: 'Open Interviews to read the answers.', tag: 'ivf-' + x.id, url: './' }).catch(() => null);
    const text = RC.summaryText(x, careersBase());
    for (const id of to) { const u = userById(id); if (u?.phone) require('./engine').alertEmployee(govOf().asEmp(u), text).catch((e) => console.error('[forms] whatsapp', e.message)); }
  }
  return { ok: true, t: x.formToken, done: RC.done(x) };
}));

// Everything below needs a signed-in employee
// the page's version: changes when crm.html changes (an update + restart) – open pages reload themselves
const HUB_BUILD = (() => { try { return String(Math.round(fs.statSync(path.join(__dirname, '..', 'public', 'crm.html')).mtimeMs)); } catch { return String(Date.now()); } })();
router.use('/api', (req, res, next) => {
  res.set('X-Hub-Build', HUB_BUILD);
  try {
    let s = jwt.verify(req.cookies?.[COOKIE] || '', SECRET);
    const as = String(req.get('x-crm-as') || '');
    if (as && as !== s.uid) {
      const a = readAccounts(req).find((x) => x.uid === as);
      if (!a) return res.status(409).json({ error: 'This tab was showing an account that is signed out on this device – reloading', asGone: true });
      s = { uid: a.uid, dept: a.dept };
    }
    const u = userById(s.uid);
    if (!u || u.active === false) throw new Error('signed out');
    // Developer mode: the web developer is seen as the admin (reads and writes still go to their own record)
    req.dev = isDev(u) && req.get('x-gv-dev') === '1';
    req.u = req.dev ? new Proxy(u, { get: (t, k) => (k === 'role' ? 'admin' : t[k]) }) : u; req.mgr = isManager(req.u);
    // a session from before HR stopped being a manager may still say "all departments"
    req.dept = req.dev ? 'all' : s.dept === 'all' && !req.mgr ? homeDept(u) : s.dept;
    next();
  } catch { res.status(401).json({ error: 'Please sign in' }); }
});
const mgr = (req, res, next) => (req.mgr ? next() : res.status(403).json({ error: 'HR or admin only' }));

// ───────── Connect my Gmail (DPRs go from the person's own address). The page opens /api/gmail/connect → Google's
// "allow" screen → back to /api/gmail/callback → the dashboard, with ?gmail=ok or ?gmail=<problem>.
const publicBase = (req) => (process.env.CRM_PUBLIC_URL || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const gmailRedirect = (req) => `${publicBase(req)}${req.baseUrl}/api/gmail/callback`;
router.get('/api/gmail/connect', (req, res) => {
  if (!gmail.configured()) return res.redirect(`${req.baseUrl}/?gmail=notready`);
  res.redirect(gmail.authUrl({ redirectUri: gmailRedirect(req), state: gmail.makeState(req.u.id), hint: req.u.email }));
});
router.get('/api/gmail/callback', async (req, res) => {
  const back = (x) => res.redirect(`${req.baseUrl}/?gmail=${x}`);
  if (req.query.error) return back(req.query.error === 'access_denied' ? 'cancelled' : 'failed');
  if (!gmail.checkState(req.query.state, req.u.id)) return back('expired');
  try {
    const { email, refresh } = await gmail.exchange(String(req.query.code || ''), gmailRedirect(req));
    if (req.u.gmail?.rt) gmail.revoke(gmail.dec(req.u.gmail.rt)).catch(() => {});
    req.u.gmail = { email: email || req.u.email, rt: gmail.enc(refresh), at: now() };
    save();
    back('ok');
  } catch (e) { console.error('[crm] gmail connect:', e.message); back(e.code === 'noscope' ? 'noscope' : 'failed'); }
});
router.post('/api/gmail/disconnect', h(async (req) => {
  if (req.u.gmail?.rt) await gmail.revoke(gmail.dec(req.u.gmail.rt));
  delete req.u.gmail; save();
  return { ok: true };
}));
// Whose data: managers may pass ?uid=; employees always get their own
const whoFor = (req) => (req.mgr && req.query.uid ? req.query.uid : req.u.id);
const inDept = (req, list) => (req.dept === 'all' ? list : list.filter((x) => !x.dept || x.dept === req.dept));
// HR's DPR & tasks page: ?uid= one person, ?dept= one department (when signed in to all), ?from= / ?to= dates (yyyy-mm-dd)
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
function hrFilter(req, list, dayOf) {
  const uidQ = String(req.query.uid || ''), dept = req.dept === 'all' ? String(req.query.dept || '') : '', from = isoDay(req.query.from), to = isoDay(req.query.to);
  return list.filter((x) => (!uidQ || x.uid === uidQ) && (!dept || x.dept === dept) && (!from || dayOf(x) >= from) && (!to || dayOf(x) <= to));
}
const filtered = (req) => Boolean(req.query.uid || req.query.from || req.query.to || req.query.dept);

router.get('/api/me', h((req) => ({
  chromeExt: String(process.env.GOVIANU_CHROME_EXT_URL || ''), // the extension's Chrome Web Store page, once it is there
  me: pub(req.u), dev: isDev(userById(req.u.id)), devOn: Boolean(req.dev), accounts: accountsOut(req, req.u.id), maxAccounts: MAX_ACCOUNTS, gmail: { ready: gmail.configured(), email: req.u.gmail?.rt ? req.u.gmail.email : '', lost: Boolean(req.u.gmail?.lost), error: req.u.gmail?.error || '' }, dept: req.dept, deptName: req.dept === 'all' ? 'All departments' : DEPT[req.dept]?.name, manager: req.mgr, today: today(),
  // the day starts when the person presses "Log in for the day" (and ends with "Log out for the day")
  attendance: rules.withFlags(db.attendance.find((x) => x.uid === req.u.id && x.date === today()) || null),
  onLeave: onLeave(req.u.id, today()), workingDay: rules.workingFor(req.u.id, today()), office: rules.info(req.u),
  dprToday: rules.dprToday(req.u.id, today()), tasksToday: rules.tasksToday(req.u.id, today()), poa: (db.poas || []).find((p) => p.uid === req.u.id && p.date === today()) || null, waGroups: db.settings.waGroups || {},
  compoffBalance: compoffBalance(req.u.id), maxTasks: MAX_TASKS,
  outings: (db.outings || []).filter((o) => o.uid === req.u.id && o.date === today()).sort((a, b) => a.out - b.out), outReasons: OUT_REASONS,
  departments: DEPARTMENTS.map(({ key, name }) => ({ key, name })),
  people: req.mgr ? db.users.filter((u) => u.active !== false).map((u) => ({ id: u.id, name: u.name, departments: u.departments })) : undefined,
  // calls show for Sales and for anyone whose phone number is linked to MyOperator
  // My calls shows only for people whose calls come through the company MyOperator number (810); own-SIM phones are not visible to us
  calls: { show: isSales(req.u) && calls.linked(req.u), linked: isSales(req.u) && calls.linked(req.u), sales: isSales(req.u) },
  leadsData: true,
  reachPots: req.mgr || reachMgr(req.u) || isSales(req.u), reachMgr: reachMgr(req.u),
})));
router.post('/api/password', h((req) => {
  if (!checkPw(req.body.old, req.u.pw)) throw err(400, 'Current password is wrong');
  if (String(req.body.new || '').length < 6) throw err(400, 'New password must be at least 6 characters');
  req.u.pw = hashPw(req.body.new); save();
}));

// Attendance
// the road / area for a location (OpenStreetMap), kept for an hour – a few words for the WhatsApp message
const placeMemo = new Map();
async function placeName(lat, lng) {
  if (typeof fetch !== 'function') return '';
  const k = lat.toFixed(4) + ',' + lng.toFixed(4), hit = placeMemo.get(k);
  if (hit && now() - hit.at < 3600e3) return hit.v;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${lat}&lon=${lng}`, { headers: { 'User-Agent': 'OfficeAttendance/1.0', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(4000) });
    const j = await r.json(), a = j.address || {};
    const v = [a.road || a.pedestrian || a.neighbourhood, a.suburb || a.quarter || a.city_district || a.village || a.town].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(', ');
    placeMemo.set(k, { at: now(), v }); return v;
  } catch { return ''; }
}
router.post('/api/attendance/in', h(async (req) => {
  const d = today();
  let a = db.attendance.find((x) => x.uid === req.u.id && x.date === d);
  if (a?.in) throw err(400, 'You are already logged in for today');
  const geo = worktime.geoNote(req.body || {}); // noted, not checked
  if (geo.lat !== undefined) geo.place = await placeName(geo.lat, geo.lng);
  a = db.attendance.find((x) => x.uid === req.u.id && x.date === d); // (while the road name was looked up)
  if (a?.in) throw err(400, 'You are already logged in for today');
  if (!a) { a = { id: uid(), uid: req.u.id, date: d }; db.attendance.push(a); }
  a.in = now(); a.geo = geo; a.dept = req.dept === 'all' ? '' : req.dept; save();
  rules.afterCheckIn(req.u, a);
  return rules.withFlags(a);
}));
router.post('/api/attendance/out', h((req) => {
  const a = db.attendance.find((x) => x.uid === req.u.id && x.date === today());
  if (!a?.in) throw err(400, 'Log in for the day first');
  a.out = now();
  for (const o of db.outings || []) if (o.uid === req.u.id && o.date === a.date && !o.back) { o.back = a.out; o.autoBack = true; }
  save();
  rules.afterCheckOut(req.u, a);
  return rules.withFlags(a);
}));
router.get('/api/attendance', h((req) => {
  const month = String(req.query.month || today().slice(0, 7));
  const all = req.mgr && req.query.all;
  const rows = db.attendance.filter((a) => a.date.startsWith(month) && (all || a.uid === whoFor(req))).map(rules.withFlags);
  const leaves = db.leaves.filter((l) => l.status === 'approved' && (all || l.uid === whoFor(req)) && (l.from.startsWith(month) || l.to.startsWith(month)));
  return { month, rows, leaves, holidays: (db.settings.holidays || []).filter((d) => d.startsWith(month)), office: rules.info() };
}));
// ───────── Attendance register (HR / admin): the month the way HR keeps it in Excel – two rows per person (log in,
// log out), a column per day with its weekday, Week Off / Public Holiday / leave codes, and the month's totals.
// Ordered by date of joining. Also as an .xlsx in the same layout, and HR can fill Employee ID, designation, DOJ and
// week-off days from that Excel file.
const LEAVE_TYPES = ['casual', 'sick', 'earned', 'ml', 'optional', 'comp-off', 'unpaid', 'exam', 'other'];
const LEAVE_CODE = { casual: 'CL', sick: 'SL', earned: 'EL', ml: 'ML', optional: 'Optional Leave', 'comp-off': 'Comp Off', unpaid: 'LOP', exam: 'Exam Leave', other: 'Other Leave', leave: 'Leave' };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function attendanceRegister(month) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw err(400, 'Choose the month');
  const [y, mo] = month.split('-').map(Number), n = new Date(Date.UTC(y, mo, 0)).getUTCDate(), d0 = month + '-01', dEnd = `${month}-${String(n).padStart(2, '0')}`, t = today();
  const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const days = []; for (let i = 1; i <= n; i++) { const date = `${month}-${String(i).padStart(2, '0')}`; days.push({ date, d: i, weekday: WEEKDAYS[new Date(date + 'T12:00:00+05:30').getUTCDay()], holiday: rules.isHoliday(date) }); }
  const people = db.users.filter((u) => u.role !== 'admin' && (u.active !== false || (u.removedAt && dayOf(u.removedAt) >= d0)) && (u.doj || dayOf(u.createdAt || 0)) <= dEnd);
  const rows = people.map((u) => {
    const start = u.doj || dayOf(u.createdAt || now()), end = u.active === false && u.removedAt ? dayOf(u.removedAt) : null, off = (date) => rules.offDays(u, date);
    const auto = autoCompoffs(u.id);
    const tot = { late: 0, early: 0, absent: 0, missedIn: 0, missedOut: 0, leaves: 0, dprs: db.dprs.filter((x) => x.uid === u.id && x.date.startsWith(month)).reduce((set, x) => set.add(x.date), new Set()).size };
    const cells = days.map(({ date }) => {
      if (date > t) return {};
      if (date < start || (end && date > end)) return { code: 'NA' };
      const a = db.attendance.find((x) => x.uid === u.id && x.date === date), f = a ? rules.flags(a) : {};
      const lv = db.leaves.find((l) => l.uid === u.id && l.status === 'approved' && l.from <= date && l.to >= date);
      if (a?.in) {
        const c = { in: rules.minOf(a.in), out: a.out ? rules.minOf(a.out) : null, late: Boolean(f.late && !f.lateOk), early: Boolean(f.early && !f.earlyOk), absent: Boolean(f.absent) };
        if (c.absent) tot.absent++;
        const co = auto.find((x) => x.date === date); if (co) c.co = co.days; // worked on the week off / a holiday: comp-off earned
        if (c.late) tot.late++;
        if (c.early) tot.early++;
        if (!a.out && date < t) { c.missedOut = true; tot.missedOut++; }
        return c;
      }
      if (lv) { tot.leaves++; return { code: LEAVE_CODE[lv.type] || String(lv.type).toUpperCase(), kind: 'leave' }; }
      if (rules.isHoliday(date)) return { code: 'Public Holiday', kind: 'hol' };
      if (a?.absent && f.absent) { tot.absent++; return { code: 'Absent', kind: 'miss' }; }
      if (off(date).includes(new Date(date + 'T12:00:00+05:30').getUTCDay())) return { code: 'Week Off', kind: 'wo' };
      if (date < t) { tot.missedIn++; return { code: 'No login', kind: 'miss' }; }
      return {};
    });
    return { id: u.id, empId: u.empId || '', name: u.name, designation: u.designation || '', doj: u.doj || '', since: dayOf(u.createdAt || now()), removed: u.active === false, cells, ...tot };
  });
  const key = (r) => (r.doj || r.since || '9999') + '|' + (r.empId || 'ZZZ') + '|' + r.name.toLowerCase();
  rows.sort((a, b) => key(a).localeCompare(key(b)));
  return { month, days, rows, title: new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}
router.get('/api/attendance/register', mgr, h((req) => ({ ...attendanceRegister(String(req.query.month || today().slice(0, 7))), nextId: nextEmpId(), waiting: (db.attWaiting || []).map((w) => ({ empId: w.empId, name: w.name })), noId: db.users.filter((u) => u.active !== false && u.role !== 'admin' && !u.empId).map((u) => ({ id: u.id, name: u.name })) })));
router.get('/api/attendance/register.xlsx', mgr, h((req, res) => {
  const r = attendanceRegister(String(req.query.month || today().slice(0, 7)));
  const { writeXlsx, colName } = require('./xlsx');
  const dmy = (d) => (d ? d.split('-').reverse().join('/') : '');
  const nd = r.days.length, TOT = ['Late Login', 'Early Logout', 'Absent', 'Missed Login', 'Missed Logout', 'Leaves', 'Total Dpr'];
  const head1 = [{ v: 'Employee ID', s: 'head' }, { v: 'Employee Name', s: 'head' }, { v: 'Designation', s: 'head' }, { v: 'DOJ', s: 'head' }, { v: 'Access Status', s: 'head' }, ...r.days.map((d) => ({ v: d.d, s: 'head' })), ...TOT.map((x) => ({ v: x, s: 'head' }))];
  const head2 = [{ s: 'head' }, { s: 'head' }, { s: 'head' }, { s: 'head' }, { s: 'head' }, ...r.days.map((d) => ({ v: d.weekday, s: 'head' })), ...TOT.map(() => ({ s: 'head' }))];
  const rows = [head1, head2], merges = ['A1:A2', 'B1:B2', 'C1:C2', 'D1:D2', 'E1:E2', ...TOT.map((_, i) => `${colName(5 + nd + i)}1:${colName(5 + nd + i)}2`)];
  const codeCell = (c) => ({ v: c.code, s: c.kind === 'wo' ? 'wo' : c.kind === 'hol' ? 'hol' : c.kind === 'leave' || c.kind === 'miss' ? 'leave' : 'na' });
  for (const p of r.rows) {
    const i = rows.length + 1, nm = p.removed ? 'nameGone' : 'name';
    rows.push([{ v: p.empId, s: nm }, { v: p.name, s: nm }, { v: p.designation, s: nm }, { v: dmy(p.doj), s: nm }, { v: 'LogIn', s: 'headIn' },
      ...p.cells.map((c) => (c.code ? codeCell(c) : c.in != null ? { v: c.in / 1440, s: c.late || c.absent ? 'timeRed' : 'time' } : { s: '' })),
      ...[p.late, p.early, p.absent, p.missedIn, p.missedOut, p.leaves, p.dprs].map((v) => ({ v, s: 'num' }))]);
    rows.push([{ s: nm }, { s: nm }, { s: nm }, { s: nm }, { v: 'LogOut', s: 'headOut' },
      ...p.cells.map((c) => (c.code ? codeCell(c) : c.in != null ? (c.out != null ? { v: c.out / 1440, s: c.early ? 'timeRed' : 'time' } : c.missedOut ? { v: 'Missed', s: 'red' } : { s: '' }) : { s: '' })),
      ...TOT.map(() => ({ s: 'num' }))]);
    for (const col of ['A', 'B', 'C', 'D']) merges.push(`${col}${i}:${col}${i + 1}`);
    TOT.forEach((_, k) => merges.push(`${colName(5 + nd + k)}${i}:${colName(5 + nd + k)}${i + 1}`));
  }
  const buf = writeXlsx({ name: r.title, cols: [13, 24, 22, 12, 13, ...r.days.map(() => 10.5), 11, 12, 12, 13, 9, 10], rows, merges, freeze: 'F3' });
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="Attendance ${r.title}.xlsx"`);
  res.send(buf);
}));
// HR uploads their attendance Excel once: Employee ID, designation, DOJ and week-off days are filled for the people
// it can match by name (nothing else is read or kept)
router.post('/api/attendance/import-details', mgr, express.raw({ type: () => true, limit: '15mb' }), h((req) => {
  if (!Buffer.isBuffer(req.body) || req.body[0] !== 0x50) throw err(400, 'Choose the attendance .xlsx file');
  const sheets = require('./xlsx').readXlsxSheets(req.body);
  if (!sheets.length) throw err(400, 'No sheets in this file');
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
  const doj = (v) => {
    v = String(v || '').trim();
    if (/^\d{5}(\.\d+)?$/.test(v)) return new Date(Date.UTC(1899, 11, 30) + Math.round(+v) * 864e5).toISOString().slice(0, 10);
    const m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
    if (m) { const yy = m[3].length === 2 ? '20' + m[3] : m[3]; return `${yy}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
  };
  // the people in the newest tab; week-off days from every tab
  const found = new Map();
  sheets.forEach((sh, si) => {
    const hi = sh.rows.findIndex((r) => r.some((c) => /employee\s*name/i.test(c)));
    if (hi < 0) return;
    const head = sh.rows[hi].map((c) => String(c).trim()), col = (re) => head.findIndex((c) => re.test(c));
    const cId = col(/employee\s*id/i), cName = col(/employee\s*name/i), cDes = col(/designation/i), cDoj = col(/^doj|date of joining/i), cAcc = col(/access/i);
    const dayCols = head.map((c, i) => (/^\d{1,2}$/.test(c) ? i : -1)).filter((i) => i > -1);
    const wk = sh.rows[hi + 1] || [];
    for (const r of sh.rows.slice(hi + 2)) {
      const name = String(r[cName] || '').trim();
      if (!name || (cAcc > -1 && /out/i.test(r[cAcc] || ''))) continue;
      const k = norm(name), p = found.get(k) || { name, offs: {} };
      if (si === sheets.length - 1 || !p.seenLast) {
        if (cId > -1 && String(r[cId] || '').trim()) p.empId = String(r[cId]).trim();
        if (cDes > -1 && String(r[cDes] || '').trim()) p.designation = String(r[cDes]).trim();
        if (cDoj > -1 && doj(r[cDoj])) p.doj = doj(r[cDoj]);
        if (si === sheets.length - 1) p.seenLast = true;
      }
      for (const i of dayCols) if (/^\s*(w\/?o|week\s*-?off)\s*$/i.test(r[i] || '')) { const wd = WEEKDAYS.findIndex((w) => w.toLowerCase() === String(wk[i] || '').trim().toLowerCase()); if (wd > -1) p.offs[wd] = (p.offs[wd] || 0) + 1; }
      found.set(k, p);
    }
  });
  const users = db.users.filter((u) => u.role !== 'admin');
  const matched = [], unmatched = [];
  const waiting = [];
  for (const [k, p] of found) {
    if (!p.seenLast) continue; // left before the newest month
    let u = users.find((x) => norm(x.name) === k || (x.sheetName && norm(x.sheetName) === k));
    if (!u) { const c = users.filter((x) => norm(x.name.split(/\s+/)[0]) === k || norm(x.name).startsWith(k)); if (c.length === 1) u = c[0]; }
    const top = Object.entries(p.offs).sort((a, b) => b[1] - a[1]), weekOff = top.length && top[0][1] >= 2 ? top.filter((x) => x[1] >= Math.max(2, top[0][1] / 2)).map((x) => +x[0]).sort() : null;
    if (!u) { unmatched.push(p.name); waiting.push({ empId: p.empId ? String(p.empId).toUpperCase() : '', name: p.name, designation: p.designation || '', doj: p.doj || '', weekOff: weekOff || [] }); continue; }
    if (p.empId) u.empId = String(p.empId).toUpperCase();
    if (p.designation) u.designation = p.designation;
    if (p.doj) u.doj = p.doj;
    if (weekOff) u.weekOff = weekOff;
    matched.push({ sheet: p.name, name: u.name, empId: u.empId || '', designation: u.designation || '', doj: u.doj || '', weekOff: (weekOff || []).map((d) => WEEKDAYS[d]) });
  }
  db.attWaiting = waiting;
  save();
  return { matched, unmatched, nextId: nextEmpId() };
}));
// the next free Employee ID (GV102 → GV103), for a new employee
function nextEmpId() {
  const ids = [...db.users.map((u) => u.empId), ...(db.attWaiting || []).map((w) => w.empId)].filter(Boolean);
  const nums = ids.map((x) => { const m = String(x).match(/^([A-Z]+)(\d+)$/i); return m ? { p: m[1].toUpperCase(), n: +m[2], w: m[2].length } : null; }).filter(Boolean);
  if (!nums.length) return '';
  const top = nums.sort((a, b) => b.n - a.n)[0];
  return top.p + String(top.n + 1).padStart(top.w, '0');
}

// Going out during the day (site visit, lunch…): the reason and time out, then the time back. HR sees them under Attendance.
const OUT_REASONS = ['Site visit', 'Lunch', 'Client meeting', 'Bank / government office', 'Personal work', 'Other'];
const outOut = (o) => ({ ...o, name: userById(o.uid)?.name || '', mins: o.back ? Math.round((o.back - o.out) / 60000) : null });
router.get('/api/outings', h((req) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today();
  const all = req.mgr && req.query.all;
  let list = (db.outings || []).filter((o) => o.date === date && (all || o.uid === whoFor(req)));
  if (all) list = list.filter((o) => req.dept === 'all' || (userById(o.uid)?.departments || []).includes(req.dept));
  return { date, reasons: OUT_REASONS, outings: list.sort((a, b) => a.out - b.out).map(outOut) };
}));
router.post('/api/outings', h((req) => {
  const reason = String(req.body.reason || '').trim(), note = String(req.body.note || '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (!OUT_REASONS.includes(reason)) throw err(400, 'Choose why you are going out');
  if (['Site visit', 'Client meeting', 'Other'].includes(reason) && !note) throw err(400, reason === 'Site visit' ? 'Write which site you are going to' : 'Write a few words – where, or why');
  const a = db.attendance.find((x) => x.uid === req.u.id && x.date === today());
  if (!a?.in) throw err(400, 'Log in for the day first');
  if (a.out) throw err(400, 'You have already logged out for the day');
  if ((db.outings ||= []).some((o) => o.uid === req.u.id && o.date === today() && !o.back)) throw err(400, 'You are already out – press “I’m back” first');
  const o = { id: uid(), uid: req.u.id, date: today(), reason, note, out: now() };
  db.outings.push(o); save();
  return outOut(o);
}));
router.post('/api/outings/:id/back', h((req) => {
  const o = (db.outings || []).find((x) => x.id === req.params.id && x.uid === req.u.id);
  if (!o) throw err(404, 'Not found');
  if (!o.back) { o.back = now(); save(); }
  return outOut(o);
}));

// Permission to come late / leave early on a day (HR approves it under Approvals)
router.post('/api/permissions', h((req) => {
  const { date, kind = 'late', reason = '' } = req.body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw err(400, 'Choose the day');
  if (!['late', 'early', 'both'].includes(kind)) throw err(400, 'Late coming, early leaving or both');
  if (!String(reason).trim()) throw err(400, 'Write the reason');
  const p = { id: uid(), uid: req.u.id, date, kind, reason: String(reason).trim(), status: 'pending', at: now() };
  db.permissions.push(p); save();
  mailer(HR_EMAIL, `Permission asked: ${req.u.name} – ${kind === 'late' ? 'late coming' : kind === 'early' ? 'early leaving' : 'late coming and early leaving'} on ${date.split('-').reverse().join('-')}`,
    `${req.u.name}: ${p.reason}\n\nApprove or reject it on the dashboard under Approvals.`).catch((e) => console.error('[crm] permission mail:', e.message));
  return p;
}));
// HR ticks "On leave" for someone today (or another day): no emails for that day, and it counts as leave
router.post('/api/leaves/mark', mgr, h((req) => {
  const who = userById(req.body.uid), date = String(req.body.date || today());
  if (!who || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw err(400, 'Choose the employee and the day');
  db.leaves = db.leaves.filter((l) => !(l.uid === who.id && l.source === 'hr' && l.from === date));
  if (req.body.on) db.leaves.push({ id: uid(), uid: who.id, from: date, to: date, type: String(req.body.type || 'leave'), reason: 'Marked by ' + req.u.name, status: 'approved', source: 'hr', decidedBy: req.u.name, decidedAt: now(), at: now() });
  save();
  return { ok: true, onLeave: onLeave(who.id, date) };
}));
// HR marks a day as an office holiday: no reminders, no late / absent marks
router.post('/api/holiday', mgr, h((req) => {
  const date = String(req.body.date || today());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw err(400, 'Choose the day');
  const set = new Set(db.settings.holidays || []);
  if (req.body.on) set.add(date); else set.delete(date);
  db.settings.holidays = [...set].sort(); save();
  return { ok: true, holidays: db.settings.holidays };
}));
// HR fixes a day (forgot to check out, worked from site, absent…)
router.post('/api/attendance/fix', mgr, h((req) => {
  const { uid: who, date, inTime, outTime, note } = req.body;
  if (!userById(who) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw err(400, 'Choose the employee and the date');
  // only the times filled in change: a blank box keeps what is saved (the form used to send 09:30 / 18:30 by default,
  // which logged people out at 6:30 when only the in time was fixed); outTime null = not logged out yet
  const tm = (t) => (/^\d{2}:\d{2}$/.test(String(t || '')) ? String(t) : '');
  const at = (t) => new Date(`${date}T${t}:00+05:30`).getTime();
  if (!tm(inTime) && !tm(outTime) && outTime !== null && !String(note || '').trim()) throw err(400, 'Fill the in or out time to change');
  let a = db.attendance.find((x) => x.uid === who && x.date === date);
  const inMs = tm(inTime) ? at(tm(inTime)) : a?.in, outMs = outTime === null ? undefined : tm(outTime) ? at(tm(outTime)) : a?.out;
  if (inMs && outMs && outMs <= inMs) throw err(400, 'The out time must be after the in time');
  if (!a) { a = { id: uid(), uid: who, date }; db.attendance.push(a); }
  if (inMs) a.in = inMs;
  if (tm(inTime) || String(note || '').trim()) { delete a.absent; delete a.absentAt; } // HR fixed the day: no longer Absent
  if (outTime === null) { delete a.out; delete a.early; delete a.earlyOk; } else if (outMs) a.out = outMs;
  a.fixedBy = req.u.name; a.note = String(note || ''); save();
  return a;
}));

// Priority tasks (max 5 open per employee)
router.get('/api/tasks', h((req) => {
  let list = db.tasks.filter((t) => (req.mgr && req.query.all ? true : t.uid === whoFor(req)));
  if (req.mgr && req.query.all) {
    list = inDept(req, list);
    if (filtered(req)) {
      const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const from = isoDay(req.query.from), to = isoDay(req.query.to), inRange = (ms) => ms && (!from || dayOf(ms) >= from) && (!to || dayOf(ms) <= to);
      list = hrFilter(req, list, () => from || '').filter((t) => !t.doneAt || inRange(t.doneAt) || inRange(t.createdAt));
    }
  }
  return { tasks: list.sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || a.dueAt - b.dueAt).slice(0, 300).map(taskOut) };
}));
router.post('/api/tasks', h((req) => {
  const who = req.mgr && req.body.uid ? req.body.uid : req.u.id;
  if (!userById(who)) throw err(400, 'Unknown employee');
  // one task, or several at once (one per line, like writing the DPR)
  const titles = (Array.isArray(req.body.titles) ? req.body.titles : String(req.body.title || '').split('\n'))
    .map((x) => String(x || '').replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim().slice(0, 300)).filter(Boolean);
  if (!titles.length) throw err(400, 'Write at least one task');
  const open = db.tasks.filter((t) => t.uid === who && !t.doneAt).length;
  if (open + titles.length > MAX_TASKS) throw err(400, `You can have ${MAX_TASKS} open tasks at a time – you have ${open}. Tick off the finished ones first.`);
  const dueAt = Date.parse(req.body.dueAt) || Date.parse(today() + 'T23:59:59+05:30');
  const dept = req.dept === 'all' ? (userById(who).departments || [])[0] || '' : req.dept;
  // the MD's rule: a task you add for yourself says how long it takes (it is flagged when it runs over)
  const mins = minsOf(req.body.mins);
  if (!mins && who === req.u.id && !req.mgr) throw err(400, 'Choose how long the task will take');
  const made = titles.map((title) => ({ id: uid(), uid: who, title, project: String(req.body.project || ''), dept, dueAt, createdAt: now(), by: req.u.name, ...(mins ? { mins } : {}) }));
  db.tasks.push(...made); save();
  return made.length === 1 ? taskOut(made[0]) : { tasks: made.map(taskOut) };
}));
const canAssign = (u) => u && (u.role === 'admin' || u.role === 'hr');
router.get('/api/assign', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const people = db.users.filter((u) => u.active !== false && u.id !== req.u.id).map((u) => ({ id: u.id, name: u.name, email: u.email || '', depts: (u.departments || []).filter((k) => DEPT[k]).length ? (u.departments || []).filter((k) => DEPT[k]) : [homeDept(u)] }));
  const given = db.tasks.filter((t) => t.assigned && t.byId === req.u.id).sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || b.createdAt - a.createdAt).slice(0, 30).map(taskOut);
  return { people, depts: Object.values(DEPT).map((d) => ({ key: d.key, name: d.name })), given };
}));
router.post('/api/assign', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const u = userById(String(req.body.uid || ''));
  if (!u || u.active === false) throw err(400, 'Pick the person');
  const title = String(req.body.title || '').trim().slice(0, 300), detail = String(req.body.detail || '').trim().slice(0, 1000);
  if (!title) throw err(400, 'Write the task');
  const dueAt = Date.parse(String(req.body.due || '') + 'T23:59:59+05:30') || Date.parse(today() + 'T23:59:59+05:30');
  const mins = minsOf(req.body.mins);
  const t = { id: uid(), uid: u.id, title, detail, project: '', dept: (u.departments || [])[0] || homeDept(u), dueAt, createdAt: now(), by: req.u.name, byId: req.u.id, assigned: true, ...(mins ? { mins } : {}) };
  db.tasks.push(t); save();
  const due = new Date(dueAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
  worktime.pushTo(u.id, { title: `New task from ${req.u.name}`, body: `${title}${detail ? ' – ' + cut(detail, 80) : ''} (due ${due})`, tag: 'task-' + t.id, url: './' }).catch(() => null);
  if (u.email) deliver(u.email, `New task from ${req.u.name}: ${cut(title, 60)}`, `${req.u.name} has given you a task on the Govianu dashboard.\n\nTask: ${title}${detail ? '\nDetails: ' + detail : ''}\nDue: ${due}\n\nOpen Department → My tasks to see it, and tick it when it is done: https://hub.govianu.com/crm`).catch(() => null);
  return taskOut(t);
}));
// ── HR → Interviews: interview calls, the admin's rating (1–5 and a decision), onboarding of the people selected ──
const IV = require('./crm-interviews');
const ivList = () => (db.interviews ||= []);
const ivFind = (id) => { const x = ivList().find((y) => y.id === id); if (!x) throw err(404, 'Candidate not found'); return x; };
const ivFields = (b, x = {}) => {
  const c = IV.clean, out = {};
  if ('name' in b) { out.name = c(b.name, 120); if (!out.name) throw err(400, 'Write the candidate’s name'); }
  if ('phone' in b) out.phone = IV.digits(b.phone) || c(b.phone, 20);
  for (const k of ['email', 'role', 'dept', 'time', 'mode', 'interviewer', 'source', 'current', 'canJoin', 'exp', 'prevSal', 'expSal', 'langs', 'reason']) if (k in b) out[k] = c(b[k], 160);
  if ('wheeler' in b) out.wheeler = ['yes', 'no'].includes(b.wheeler) ? b.wheeler : '';
  for (const [k] of IV.SCORES) if (k in b) out[k] = IV.score(b[k]);
  if ('sOverall' in out) out.hrRating = out.sOverall;
  if ('notes' in b) out.notes = c(b.notes, 1000);
  if ('hrNotes' in b) out.hrNotes = c(b.hrNotes, 1000);
  if ('date' in b) out.date = IV.day(b.date) || '';
  if ('status' in b) { if (!IV.STATUS[b.status]) throw err(400, 'Unknown status'); out.status = b.status; }
  if ('hrRating' in b && !('sOverall' in b)) out.hrRating = IV.score(b.hrRating);
  if ('doj' in b) out.doj = IV.day(b.doj) || '';
  if (b.onboarding && typeof b.onboarding === 'object') out.onboarding = { ...(x.onboarding || {}), ...Object.fromEntries(IV.STEPS.filter(([k]) => k in b.onboarding).map(([k]) => [k, b.onboarding[k] ? now() : 0])) };
  return out;
};
const admins = () => db.users.filter((u) => u.active !== false && u.role === 'admin');
// whose candidate: the HR person who added or imported it (older rows: by their name)
const ivMine = (x, u) => (x.byId ? x.byId === u.id : String(x.by || '').replace(/ \(import\)$/, '').trim().toLowerCase() === String(u.name || '').trim().toLowerCase());
const ivSees = (x, u) => (u.role === 'admin' ? Boolean(x.sentAt) : ivMine(x, u) || Boolean(x.web)); // website applicants: every HR person
const ivGet = (id, u) => { const x = ivFind(id); if (!ivSees(x, u)) throw err(404, 'Candidate not found'); return x; };
router.get('/api/interviews', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  // the admin sees only the candidates HR has sent for their rating (and what came after)
  const rows = ivList().filter((x) => ivSees(x, req.u)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.at - a.at).map(IV.view);
  const src = ivSrc()[req.u.id];
  if (src && now() - (src.at || 0) > 3 * 60e3) ivSyncOne(req.u.id).catch(() => {});
  return { src: src ? { link: src.link, title: src.title || '', at: src.at || 0, error: src.error || '' } : null, rows, statuses: IV.STATUS, decisions: IV.DECISION, steps: IV.STEPS, admin: req.u.role === 'admin', sheet: (db.settings.interviewSheets || {})[req.u.id] || '', imported: ivList().filter((x) => ivMine(x, req.u) && / \(import\)$/.test(x.by || '') && !x.sentAt && !x.hrRating).length, mailTo: db.settings.interviewMailTo || '', good: IV.GOOD, sendAt: '6:00 PM' };
}));
router.post('/api/interviews', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const x = { id: uid(), status: 'scheduled', hrRating: 0, at: now(), by: req.u.name, byId: req.u.id, ...ivFields({ name: '', ...req.body }) };
  ivList().push(x); save();
  return IV.view(x);
}));
router.patch('/api/interviews/:id', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const x = ivGet(req.params.id, req.u), oldName = x.name, ch = ivFields(req.body, x);
  Object.assign(x, ch, { editedAt: now(), editedBy: req.u.name }); save();
  const sheetWarn = await ivPush(x, Object.keys(ch), oldName); save();
  return { ...IV.view(x), sheetWarn };
}));
router.delete('/api/interviews/:id', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  ivGet(req.params.id, req.u); db.interviews = ivList().filter((y) => y.id !== req.params.id); save();
  return { ok: true };
}));
// take out the candidates this person imported from a sheet that are not rated or sent yet (a wrong sheet)
router.post('/api/interviews/clear-import', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const gone = (x) => ivMine(x, req.u) && / \(import\)$/.test(x.by || '') && !x.sentAt && !x.hrRating;
  const n = ivList().filter(gone).length; db.interviews = ivList().filter((x) => !gone(x)); save();
  return { removed: n };
}));
// HR pastes the interview message they write (Name : … / Over all Rating (Out of 5) - 3.5 …) → the form's fields
router.post('/api/interviews/parse', h((req) => { if (!canAssign(req.u)) throw err(403, 'HR or admin only'); return IV.parseText((req.body || {}).text); }));
// who gets the evening email with the day's good candidates (empty = the admins)
router.post('/api/interviews/settings', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const list = String((req.body || {}).mailTo || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const wrong = list.filter((x) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(x));
  if (wrong.length) throw err(400, 'Not an email address: ' + wrong.join(', '));
  db.settings.interviewMailTo = list.join(', '); save();
  return { mailTo: db.settings.interviewMailTo };
}));
// every evening (6 PM): the candidates interviewed in the last few days whom HR rated 3.5 or more overall and has not
// sent yet go to the admins – a notification each, and one email listing all of them
const IV_SEND_AT = 18 * 60;
async function ivSendGood(by = 'Auto (rated 3.5+)', byId = '') {
  const from = new Date(Date.now() - 3 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const list = ivList().filter((x) => !x.sentAt && !x.decision && (x.date || '') >= from && (x.date || '') <= today() && IV.overall(x) >= IV.GOOD);
  if (!list.length) return { sent: 0 };
  for (const x of list) Object.assign(x, { sentAt: now(), sentBy: by, sentById: byId || x.sentById || '', rating: 0 });
  save();
  for (const a of admins()) worktime.pushTo(a.id, { title: `${list.length} candidate${list.length === 1 ? '' : 's'} to rate`, body: list.map((x) => `${x.name} (${IV.overall(x)}/5)`).join(', ').slice(0, 180), tag: 'iv-day', url: './' }).catch(() => null);
  const to = (db.settings.interviewMailTo || admins().map((a) => a.email).filter(Boolean).join(', '));
  if (to) await deliver(to, `Interviews: ${list.length} candidate${list.length === 1 ? '' : 's'} rated ${IV.GOOD}+ for your rating`, `These candidates were rated ${IV.GOOD} or more by HR and are waiting for your rating on the Govianu dashboard (Interviews → Waiting for your rating).\n\n` + list.map((x, i) => `${i + 1}. ${IV.summary(x)}`).join('\n\n') + '\n\nDashboard: https://hub.govianu.com/crm').catch((e) => console.error('[interviews mail]', e.message));
  return { sent: list.length, to };
}
// ── Lead alerts by email too. Every alert about a MyOperator call, a re-approach potential or a website enquiry is also
// emailed to the person (one email per person every 2 minutes) in the WhatsApp lead-card format, and their dashboard
// shows a pop-up until they press OK. Any other alert is emailed only when WhatsApp could not deliver it.
// The source is the dashboard alert (db.notifications – every alert makes one, whatever WhatsApp does);
// the WhatsApp row that went with it says whether it arrived.
const ALERT_START = Date.now();
const KIND_NAME = { mo: 'MyOperator call', reach: 'Re-approach', web: 'Website enquiry', other: 'Other alert' };
const alertKind = (t) => { t = String(t || ''); return /website enquiry/i.test(t) ? 'web' : /re-approach|lead card|not called yet/i.test(t) ? 'reach' : /^\W*📞|missed call|not called back yet|govianu caller/iu.test(t) ? 'mo' : 'other'; };
const noEmoji = (t) => String(t || '').replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{2BFF}\u{FE0F}\u{200D}]/gu, '').replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, '').trim();
const tail10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
// the WhatsApp rows that went to staff since a time, by phone
function waIndex(since) {
  const by = new Map(), M = hubDb().messages || []; let old = 0;
  for (let i = M.length - 1; i >= 0; i--) {
    const m = M[i];
    if (m.at < since) { if (++old > 500) break; continue; }
    if (m.internal && m.by === 'system' && m.dir === 'out') (by.get(m.phone) || by.set(m.phone, []).get(m.phone)).push(m);
  }
  return by;
}
// the WhatsApp row for a dashboard alert: linked by id, or the same person within two minutes
function waOf(n, u, idx) {
  let best = null, bd = Infinity;
  for (const p of u ? phonesOf(u) : []) for (const m of idx.get(p) || []) {
    if (m.alert?.nid) { if (m.alert.nid === n.id) return m; continue; }
    if (m.alert && (m.alert.lead || '') !== (n.phone || '')) continue;
    const d = m.at - n.at; if (d < -5000 || d > 120000) continue;
    if (Math.abs(d) < bd) { bd = Math.abs(d); best = m; }
  }
  return best;
}
const waStatus = (m, u, n) => !m ? (u && phonesOf(u).length ? (now() - n.at > 10 * 60e3 ? 'Not sent on WhatsApp' : 'Sending') : 'Not sent – no WhatsApp number on their profile')
  : m.status === 'failed' ? 'Failed – ' + govOf().waError(m.error || '') : m.status === 'resent' ? 'Sent again later' : m.status === 'read' ? 'Read' : m.status === 'delivered' ? 'Delivered' : 'Sent (not confirmed yet)';
const waFailed = (m, u, n) => (m ? m.status === 'failed' : !(u && phonesOf(u).length) || now() - n.at > 10 * 60e3);
const personText = (id) => { const u = id && userById(id); return u ? cut(`@${u.name}${u.designation ? ' ' + u.designation : ''}`, 80) : 'not assigned yet'; };
// the alert as a WhatsApp lead card (the format the team uses in its WhatsApp group)
// the lead card for an alert's text: { text } when the alert already carries one (re-approach), else { fields, text }
function cardFor(raw0, phone, at) {
  const raw = noEmoji(raw0), head = raw.split('\n')[0], kind = alertKind(raw0), lead = phone ? hubDb().leads[phone] : null, n = { phone, at };
  if (/^Source: /m.test(raw)) { const s = raw.slice(raw.indexOf('Source: ')), m = s.match(/^[\s\S]*?^Current status: .*$/m); return { text: (m ? m[0] : s).trim() }; }
  let f;
  if (kind === 'web') {
    const e = (db.webEnq || []).filter((x) => tail10(x.phone) === tail10(n.phone)).sort((x, y) => Math.abs(x.at - n.at) - Math.abs(y.at - n.at))[0];
    f = { source: 'Website enquiry (govianu.com)', name: cut(e?.name || lead?.name, 60) || 'Not given', mobile: n.phone ? phoneText(n.phone) : '-', date: ddmmyy(e?.at || n.at), project: cut(e?.project, 80) || 'Not said yet', person: personText(e?.salesId),
      details: [e?.msg && cut(e.msg, 300), e?.brochure && 'Asked for the brochure: ' + e.brochure, e?.email && 'Email: ' + e.email].filter(Boolean).join('\n') || 'Filled the enquiry form on the website.', status: e ? webenq.STATUS[e.status || ''] : 'Not called yet' };
  } else if (lead) {
    f = reachFields(lead);
    if (kind !== 'reach') Object.assign(f, { source: kind === 'mo' ? 'MyOperator call' : 'WhatsApp', date: ddmmyy(n.at), person: personText(lead.salesId), details: cut(lead.aiSummary, 300) || head, status: cut(head, 350) });
  } else f = { source: KIND_NAME[kind], name: 'Not given', mobile: n.phone ? phoneText(n.phone) : '-', date: ddmmyy(n.at), project: 'Not said yet', person: '-', details: cut(raw, 300), status: cut(head, 350) };
  return { fields: f, text: cardText(f) };
}
// the card plus the dashboard link (the potentials sheet)
function waCard(n, m) {
  const open = (String(m?.text || '').match(/Open: (\S+)/) || [])[1] || 'https://hub.govianu.com/crm';
  return `${cardFor(n.text, n.phone, n.at).text}\n\nOpen: ${open}`;
}
// engine.alertEmployee: a MyOperator / website / re-approach alert without a card goes as the lead card too
const alertCard = (raw, phone) => { if (!phone || /^Source: /m.test(noEmoji(raw)) || alertKind(raw) === 'other') return null; const c = cardFor(raw, phone, now()); return c.fields ? c : null; };
const custName = (n) => cut((n.phone && (hubDb().leads[n.phone]?.name || (db.webEnq || []).find((x) => tail10(x.phone) === tail10(n.phone))?.name)) || '', 60);
const istWhen = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
async function alertMailSweep() {
  const since = now() - 24 * 3600e3, cutoff = now() - 60e3, byUser = new Map(), ns = hubDb().notifications || [], idx = waIndex(since - 5 * 60e3);
  let touched = false;
  for (let i = ns.length - 1; i >= 0; i--) {
    const n = ns[i];
    if (n.at < since) break;
    if (n.mailedAt || n.at > cutoff || !String(n.employeeId || '').startsWith('crm:')) continue;
    const u = userById(n.employeeId.slice(4));
    if (!u || u.active === false) { n.mailedAt = now(); touched = true; continue; }
    const kind = alertKind(n.text), m = waOf(n, u, idx);
    if (m?.mailedAt) { n.mailedAt = m.mailedAt; touched = true; continue; } // already emailed (earlier version)
    const failed = waFailed(m, u, n);
    if (kind === 'other' ? !failed : (n.at < ALERT_START && !failed)) continue; // other alerts: only when WhatsApp failed; no backlog of delivered ones
    n.mailedAt = now(); if (m) m.mailedAt = n.mailedAt; touched = true;
    (byUser.get(u) || byUser.set(u, []).get(u)).push({ n, m, kind, failed });
  }
  if (touched) require('./store').save();
  if (!byUser.size) return 0;
  db.alertInbox ||= {};
  for (const [u, list] of byUser) {
    list.reverse();
    const items = list.map(({ n, m, kind, failed }) => ({ id: n.id, at: n.at, kind, failed, phone: n.phone || '', title: `${KIND_NAME[kind]}${custName(n) ? ' – ' + custName(n) : n.phone ? ' – ' + phoneText(n.phone) : ''}`, text: cardFor(n.text, n.phone, n.at).text.slice(0, 3000) }));
    const bad = items.filter((x) => x.failed).length;
    db.alertInbox[u.id] = [...(db.alertInbox[u.id] || []).filter((x) => now() - x.at < 3 * 864e5), ...items].slice(-30);
    // no phone/browser notification – the big pop-up on the dashboard (and the keep-on-top window) is the alert –
    // except on a device that takes the pop-ups as notifications (Android laptop): tapping it opens that pop-up
    if (myAlerts(u).length) popPush(u, items.length === 1 ? items[0].title : `${items.length} new lead alerts`);
    if (u.email) deliver(u.email, items.length === 1 ? `Govianu alert: ${items[0].title}` : `${items.length} Govianu lead alerts`,
      items.map((x) => x.text).join('\n\n──────────────────────\n\n') +
      `\n\n\n${bad ? `(WhatsApp could not deliver ${bad === items.length ? (items.length === 1 ? 'this' : 'these') : bad + ' of these'} – sent by email.) ` : ''}Dashboard: https://hub.govianu.com/crm`).catch((e) => console.error('[alert mail]', e.message));
  }
  save(); require('./store').save();
  return byUser.size;
}
setInterval(() => { alertMailSweep().catch((e) => console.error('[alert mail]', e.message)); }, 2 * 60e3).unref();
// HR / admin: every lead alert of yesterday and today (by default), for a sheet – each as its WhatsApp lead card
router.get('/api/alerts/sheet', mgr, h((req) => {
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 2));
  const from = new Date(now() - (days - 1) * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const start = Date.parse(from + 'T00:00:00+05:30'), idx = waIndex(start - 5 * 60e3);
  const rows = (hubDb().notifications || []).filter((n) => n.at >= start && n.phone && String(n.employeeId || '').startsWith('crm:')).map((n) => {
    const u = userById(n.employeeId.slice(4)), m = waOf(n, u, idx), kind = alertKind(n.text);
    return { at: n.at, kind: KIND_NAME[kind], to: u?.name || '', name: custName(n), lead: phoneText(n.phone), wa: waStatus(m, u, n), emailed: Boolean(n.mailedAt || m?.mailedAt), text: waCard(n, m) };
  });
  return { from, rows };
}));

// ── Potentials sheet: every MyOperator caller, re-approach potential and website enquiry gets one row (per type) in a
// Google Sheet (tab POTENTIALS, made if missing), in the WhatsApp lead-card format. The link is pasted by HR / admin in
// the settings and the sheet is shared with the service account as an Editor. On the first run yesterday's and today's
// potentials are written too. Every 3 minutes.
const POT_TAB = 'POTENTIALS';
const POT_HEAD = ['Date', 'Time', 'Type', 'Name', 'Mobile Number', 'Project', 'Ass to', 'Details', 'Current status', 'Lead card (WhatsApp format)', 'Open in dashboard'];
const cardLine = (t, k) => ((String(t).match(new RegExp('^' + k + ': (.*)$', 'm')) || [])[1] || '').trim();
function potRows(since) {
  const H = hubDb(), st = db.settings.potSheetState, out = [], ns = H.notifications || [], idx = waIndex(since - 5 * 60e3);
  for (let i = ns.length - 1; i >= 0 && ns[i].at >= since; i--) {
    const n = ns[i];
    if (!n.phone || !String(n.employeeId || '').startsWith('crm:')) continue;
    const kind = alertKind(n.text); if (kind === 'other') continue;
    const key = kind + '|' + tail10(n.phone);
    if (st.done[key]) continue;
    out.push({ key, n, kind });
  }
  // oldest first, one per lead and type
  const seen = new Set();
  return out.reverse().filter((x) => !seen.has(x.key) && seen.add(x.key)).map(({ key, n, kind }) => {
    const card = waCard(n, waOf(n, userById(n.employeeId.slice(4)), idx)), body = card.slice(card.indexOf('Source: '));
    const details = (body.split(/^Ass to: .*$/m)[1] || '').split(/^Current status: /m)[0].trim();
    const d = new Date(n.at);
    return { key, row: [d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }).replace(/\//g, '.'), d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }), KIND_NAME[kind],
      cardLine(body, 'Name'), cardLine(body, 'Mobile Number'), cardLine(body, 'Project'), cardLine(body, 'Ass to'), details, cardLine(body, 'Current status'), body.replace(/\n*Open: \S+\s*$/, ''), cardLine(card, 'Open')] };
  });
}
async function potSheetTick() {
  const id = require('./crm-sheet').sheetIdFrom(db.settings.potSheet || '');
  if (!id) return { added: 0 };
  const st = (db.settings.potSheetState ||= { done: {}, since: 0 });
  if (!st.since) st.since = Date.parse(new Date(now() - 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) + 'T00:00:00+05:30');
  for (const [k, t] of Object.entries(st.done)) if (now() - t > 45 * 864e5) delete st.done[k];
  const rows = potRows(Math.max(st.since, now() - 3 * 864e5));
  try {
    const api = await require('./crm-sheet').sheetApi(id);
    if (!api) throw new Error('Google access is not set up on the server');
    if (!(await api.titles()).includes(POT_TAB)) { await api.addTab(POT_TAB); await api.append(`'${POT_TAB}'!A1`, [POT_HEAD]); }
    if (rows.length) await api.append(`'${POT_TAB}'!A1`, rows.map((x) => x.row));
    for (const x of rows) st.done[x.key] = now();
    Object.assign(st, { at: now(), error: '', total: (st.total || 0) + rows.length }); save();
    return { added: rows.length };
  } catch (e) {
    const msg = /403|permission/i.test(e.message) ? 'The sheet is not shared with ' + (require('./crm-sheet').serviceEmail() || 'the service account') + ' as an Editor' : /404|not found/i.test(e.message) ? 'That sheet was not found – check the link' : e.message;
    Object.assign(st, { at: now(), error: String(msg).slice(0, 200) }); save();
    throw err(400, msg);
  }
}
setInterval(() => { potSheetTick().catch(() => {}); }, 3 * 60e3).unref();
router.get('/api/potsheet', mgr, h(() => { const st = db.settings.potSheetState || {}; return { link: db.settings.potSheet || '', email: require('./crm-sheet').serviceEmail(), at: st.at || 0, error: st.error || '', total: st.total || 0 }; }));
router.post('/api/potsheet', mgr, h(async (req) => {
  const link = String(req.body.link || '').trim();
  if (link && !require('./crm-sheet').sheetIdFrom(link)) throw err(400, 'Paste the Google Sheet link');
  if (link !== (db.settings.potSheet || '')) { db.settings.potSheet = link; db.settings.potSheetState = { done: {}, since: 0 }; save(); }
  return link ? potSheetTick() : { added: 0 };
}));
// pop-ups only while the person is logged in for the day (attendance in, not out) – and only for alerts since that login
// for the people who assign: a caller nobody has yet gets an Assign box in the pop-up (dashboard, Windows program, Chrome)
const webEnqFor = (phone, at) => (db.webEnq || []).filter((e) => !e.hidden && tail10(e.phone) === tail10(phone)).sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
function alertsFor(u) {
  const can = isManager(u) || reachMgr(u), seen = new Set();
  const items = myAlerts(u).map((x) => {
    if (can && x.kind === 'web' && x.phone) { // a website enquiry: its own list (Website enquiries), given out the same way
      const e = webEnqFor(x.phone, x.at);
      if (!e) return x;
      if (e.salesId) return { ...x, givenTo: userById(e.salesId)?.name || 'someone' };
      if (seen.has('w' + e.id)) return x; seen.add('w' + e.id);
      return { ...x, assign: true, who: e.name || phoneText(e.phone), enq: e.id };
    }
    const lead = x.phone && hubDb().leads[x.phone];
    if (!lead || !can || x.kind === 'labour' || !govOf().everGov(lead) || lead.spam || lead.govRemoved) return x;
    if (lead.salesId) return { ...x, givenTo: lead.salesName || 'someone' };
    if (seen.has(lead.phone)) return x; seen.add(lead.phone);
    return { ...x, assign: true, who: lead.name || phoneText(lead.phone) };
  });
  return { items, team: items.some((x) => x.assign) ? govOf().salesTeam().map((t) => ({ id: t.id, name: t.name })) : [] };
}
// give a caller to someone in Sales from a pop-up; the lead card comes back, to send to a WhatsApp group
// given from a pop-up: the card by email to the person it was given to and to the people who assign
async function givenMail(by, toId, card, name) {
  const to = userById(toId) || govOf().salesById(toId);
  const list = [...new Map([to, ...govOf().reachLeads()].filter((x) => x?.email).map((x) => [String(x.email).toLowerCase(), x.email])).values()];
  if (!list.length || !card) return 0;
  await deliver(list.join(', '), `Govianu lead given to ${to?.name || 'Sales'} by ${by.name}: ${name}`, `${card}\n\nDashboard: https://hub.govianu.com/crm`).catch((e) => console.error('[given mail]', e.message));
  return list.length;
}
async function popupAssign(u, phone, to, enq) {
  if (!isManager(u) && !reachMgr(u)) throw err(403, 'Only the people who assign leads can do this');
  if (enq) {
    const e = (db.webEnq || []).find((x) => x.id === enq);
    if (!e || e.hidden) throw err(404, 'This enquiry is not on the list any more');
    if (e.salesId) throw err(409, `Already given to ${userById(e.salesId)?.name || 'someone'}`);
    const r = await webenq.assign(e.id, to, u.name), card = cardFor('website enquiry', e.phone, e.at).text;
    await givenMail(u, to, card, e.name || phoneText(e.phone));
    return { ok: true, given: r.salesName, card };
  }
  const lead = hubDb().leads[require('./store').normPhone(phone) || phone];
  if (!lead || !govOf().everGov(lead)) throw err(404, 'This lead is not on the list any more');
  if (lead.salesId) throw err(409, `Already given to ${lead.salesName || 'someone'}`);
  if (!govOf().salesById(to)) throw err(400, 'Choose someone in the Sales team');
  await govOf().assign(lead, { to, by: u.name, byId: u.id, why: 'given by ' + u.name });
  if (govOf().isReachPot(lead)) await sendGroupCard(u, [lead]).catch((e) => console.error('[group card]', e.message));
  const card = await assignCardText(lead, govOf().salesById(to), u.name).catch(() => '');
  await givenMail(u, to, card, lead.name || phoneText(lead.phone));
  return { ok: true, given: lead.salesName, card };
}
router.get('/api/my-alerts', h((req) => ({ email: req.u.email || '', ...alertsFor(req.u) })));
router.post('/api/my-alerts/assign', h((req) => popupAssign(req.u, String(req.body?.phone || ''), String(req.body?.uid || ''), String(req.body?.enq || ''))));
// the pop-up helper's setup file for this person: a .cmd that writes the key, fetches the helper and starts it with Windows
router.post('/api/helper/new', h((req, res) => {
  // the dashboard's address as the person's browser sees it (behind the web server this app only sees 127.0.0.1):
  // the page sends it; it must be on the same site the request came from
  const fromPage = String(req.body?.base || '').trim().replace(/\/+$/, ''), origin = String(req.get('origin') || '');
  const fwd = String(req.get('x-forwarded-host') || '').split(',')[0].trim();
  let base = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(fromPage) && (!origin || fromPage.startsWith(origin)) ? fromPage
    : fwd && !/^(localhost|127\.)/.test(fwd) ? `https://${fwd}${req.baseUrl}` : '';
  if (!base) throw err(400, 'Open the dashboard at its normal https address and try again');
  const key = 'gh_' + crypto.randomBytes(24).toString('hex');
  db.helpers = [...(db.helpers || []).filter((x) => userById(x.uid)), { id: crypto.randomBytes(6).toString('hex'), uid: req.u.id, hash: helperHash(key), at: now() }];
  save();
  if (req.body?.json) return res.json({ key, base }); // the Chrome extension: the page hands it the key
  res.type('text/plain').send(helperSetup(base, key));
}));
router.get('/api/helper/mine', h((req) => ({ devices: (db.helpers || []).filter((x) => x.uid === req.u.id).map((x) => ({ id: x.id, at: x.at, seen: x.seen || null })) })));
router.post('/api/helper/off', h((req) => { db.helpers = (db.helpers || []).filter((x) => x.uid !== req.u.id); for (const s of db.pushSubs || []) if (s.uid === req.u.id) delete s.pop; save(); return { ok: true }; }));
router.get('/api/push/pop', h((req) => ({ on: worktime.popOn(req.u.id) })));
router.post('/api/my-alerts/seen', h((req) => { for (const x of db.alertInbox?.[req.u.id] || []) x.seenAt ||= now(); save(); return { ok: true }; }));
router.post('/api/interviews/send-good', h(async (req) => { if (!canAssign(req.u)) throw err(403, 'HR or admin only'); return ivSendGood(req.u.name + ' (rated 3.5+)', req.u.id); }));
setInterval(() => {
  const d = today();
  if (require('./crm-rules').minOf(now()) < IV_SEND_AT || db.notices?.[`${d}|ivgood`]) return;
  db.notices ||= {}; db.notices[`${d}|ivgood`] = now(); save();
  ivSendGood().catch((e) => console.error('[interviews]', e.message));
}, 60_000).unref();
// HR → admin: please rate this candidate (a notification and an email to each admin)
router.post('/api/interviews/:id/send', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const x = ivFind(req.params.id);
  Object.assign(x, { sentAt: now(), sentBy: req.u.name, sentById: req.u.id, decision: '', rating: 0 }); save();
  const line = `${x.name}${x.role ? ' – ' + x.role : ''}${IV.overall(x) ? ` (HR rating ${IV.overall(x)}/5)` : ''}`;
  for (const a of admins()) worktime.pushTo(a.id, { title: 'Candidate to rate', body: `${req.u.name} sent ${line}. Open Interviews to rate.`, tag: 'iv-' + x.id, url: './' }).catch(() => null);
  const to = db.settings.interviewMailTo || admins().map((a) => a.email).filter(Boolean).join(', ');
  if (to) deliver(to, `Candidate to rate: ${cut(x.name, 60)}`, `${req.u.name} has sent a candidate for your rating on the Govianu dashboard.\n\n${IV.summary(x)}\n\nOpen Interviews → Waiting for your rating.`).catch(() => null);
  return IV.view(x);
}));
// the candidate's personal link to the 3 forms (made the first time), with the WhatsApp message HR sends
router.post('/api/interviews/:id/forms', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const x = ivGet(req.params.id, req.u);
  if (!x.formToken) x.formToken = RC.token();
  Object.assign(x, { formsSentBy: req.u.id, formsSentAt: now() }); save(); // their WhatsApp gets the answers when all 3 are in
  const url = `${careersBase()}/careers/f/${x.formToken}`, left = RC.missing(x);
  const msg = `Hi ${String(x.name || '').split(' ')[0] || 'there'}, thank you for your interest in Govianu.\n\nPlease fill ${left.length === 3 ? 'these 3 short forms' : 'the remaining form' + (left.length > 1 ? 's' : '') + ' (' + left.join(', ') + ')'} before your interview – about 10 minutes on your phone:\n${url}\n\n– Govianu HR`;
  return { url, msg, done: RC.done(x), phone: x.phone || '', email: x.email || '' };
}));
router.get('/api/interviews/:id/answers', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const x = ivGet(req.params.id, req.u);
  return { name: x.name, dept: RC.DEPT_NAME[RC.candDept(x)], forms: RC.answers(x), missing: RC.missing(x), scores: RC.scores(x) };
}));
// the forms and the open links (per department) – for the "Forms & links" tab
router.get('/api/recruit', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  return { depts: RC.DEPTS, names: RC.FORM_NAME, forms: Object.fromEntries(RC.DEPTS.map(([k]) => [k, RC.defs(k)])), apply: careersBase() + '/careers/apply', site: 'https://govianu.com/careers/' };
}));
// admin: rating 1–5 and the decision; the person who sent it is told
router.post('/api/interviews/:id/rate', h((req) => {
  if (req.u.role !== 'admin') throw err(403, 'Only an admin rates candidates');
  const x = ivFind(req.params.id), rating = Math.round(Number(req.body.rating) || 0), decision = String(req.body.decision || '');
  if (rating < 1 || rating > 5) throw err(400, 'Choose a rating from 1 to 5');
  if (!IV.DECISION[decision]) throw err(400, 'Choose Select, Hold or Not selected');
  if (decision === 'select' && !RC.allDone(x)) throw err(400, `All 3 forms must be filled before selecting – still missing: ${RC.missing(x).join(', ')}. HR can send the link from the candidate’s card.`);
  Object.assign(x, { rating, decision, adminNotes: IV.clean(req.body.notes, 1000), ratedBy: req.u.name, ratedAt: now() });
  if (decision === 'select') x.onboarding ||= {};
  save();
  if (x.sentById) worktime.pushTo(x.sentById, { title: `${x.name}: ${IV.DECISION[decision]}`, body: `${req.u.name} rated ${rating}/5${x.adminNotes ? ' – ' + cut(x.adminNotes, 80) : ''}`, tag: 'iv-' + x.id, url: './' }).catch(() => null);
  return IV.view(x);
}));
// import from a Google Sheet (or an .xlsx in Drive): every tab with a candidate heading row; the same person on the same day is skipped
// ── Interviews ⇄ the HR person's Google Sheet. After "Import from sheet" the sheet stays linked: every 10 minutes (and on
// "Sync now", and when the page opens) new rows come in and changed rows update their candidate; a change made in the
// dashboard is written back to the same row (the sheet must be shared with the service account as an Editor).
// db.settings.ivSources[uid] = { id, link, title, at, error, tabs: { [tab]: { hi, map } } }; a candidate's x.src = { sheet, tab, row }
const ivSrc = () => (db.settings.ivSources ||= {});
const colA = (i) => { let t = ''; for (i++; i; i = Math.floor((i - 1) / 26)) t = String.fromCharCode(65 + ((i - 1) % 26)) + t; return t; };
const qTab = (t) => `'${String(t).replace(/'/g, "''")}'`;
const ivSheetErr = (e) => (/403|permission/i.test(e.message) ? `Saved in the dashboard, but the sheet was not changed – share the sheet with ${require('./crm-sheet').serviceEmail() || 'the service account'} as an Editor`
  : /not supported|Office file|FAILED_PRECONDITION/i.test(e.message) ? 'Saved in the dashboard. This is an Excel (.xlsx) file, which the dashboard can only read – open it and use File → Save as Google Sheets, then import that link to edit both ways.'
  : 'Saved in the dashboard, but the sheet was not changed: ' + e.message);
async function ivSyncOne(id) {
  const src = ivSrc()[id], u = userById(id);
  if (!src?.id || !u) return null;
  let raw;
  try { raw = await userSheetFetch(src.id); } catch (e) { Object.assign(src, { at: now(), error: e.message }); save(); throw e; }
  const mine = ivList().filter((x) => ivMine(x, u)), byKey = new Map(mine.map((x) => [IV.keyOf(x), x]));
  let added = 0, updated = 0; const tabs = {}, seen = new Set(), meets = [];
  for (const t of raw.tabs || []) {
    if (SECRET_TAB.test(t.title)) continue;
    meets.push(...IV.meetings(t.values, t.title));
    const p = IV.parseRows(t.values, t.title);
    if (p.hi < 0) continue;
    tabs[t.title] = { hi: p.hi, map: p.map, calls: Boolean(p.calls) };
    // a calling log goes back months: only its last 45 days become interview cards (the whole sheet is under My sheet)
    const cut = p.calls ? new Date(Date.now() - 45 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '';
    for (const { row, filled, c } of p.items) {
      if (cut && (c.date || '') < cut) continue;
      const k = IV.keyOf(c), at = { sheet: src.id, tab: t.title, row };
      let x = byKey.get(k) || mine.find((y) => y.src && y.src.sheet === src.id && y.src.tab === t.title && y.src.row === row && y.name.toLowerCase() === c.name.toLowerCase());
      if (!x) { x = { id: uid(), ...c, at: now(), by: u.name + ' (import)', byId: u.id, src: at }; ivList().push(x); mine.push(x); byKey.set(k, x); seen.add(x.id); added++; continue; }
      x.src = at; seen.add(x.id);
      if (x.sheetDirty) continue; // a dashboard change not in the sheet yet: the dashboard's stays
      let ch = false;
      for (const [f, col] of Object.entries(IV.SHEET_KEY)) {
        if (!filled.includes(col) || String(x[f] ?? '') === String(c[f] ?? '')) continue;
        x[f] = c[f]; if (f === 'hrRating') x.sOverall = c[f]; ch = true;
      }
      if (ch) { x.syncedAt = now(); updated++; }
    }
  }
  // rows that came from this sheet before but are no longer interviews there (an older import read every call, or an
  // email list, as an interview): gone, unless someone has worked on them in the dashboard
  const before = ivList().length;
  db.interviews = ivList().filter((x) => !(x.byId === u.id && x.src?.sheet === src.id && / \(import\)$/.test(x.by || '') && !seen.has(x.id) && !x.sentAt && !x.decision && !x.hrRating && !x.sheetDirty && !x.editedAt));
  const removed = before - ivList().length;
  // what is scheduled: interviews still to happen (from the candidate tabs) and meetings (a Meetings tab)
  const from = new Date(Date.now() - 7 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const ivs = ivList().filter((x) => ivMine(x, u) && x.src?.sheet === src.id && x.status === 'scheduled' && x.date >= from)
    .map((x) => ({ kind: 'interview', id: x.id, date: x.date, time: x.time || '', title: x.name, detail: [x.role, x.phone && '+' + x.phone].filter(Boolean).join(' · '), tab: x.src.tab, row: x.src.row }));
  const sched = [...ivs, ...meets.filter((m) => m.date >= from)].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 300);
  // pnSeen: each network number and the day it first appeared / was first connected (kept between syncs)
  const work = HW.fromTabs((raw.tabs || []).filter((t) => !SECRET_TAB.test(t.title)), today(), (src.pnSeen ||= {}));
  Object.assign(src, { at: now(), error: '', title: raw.title || src.title || '', tabs, sched, work, office: Boolean(raw.office) });
  save();
  schedMail(u, sched).catch((e) => console.error('[sched mail]', e.message));
  return { added, updated, removed, tabs: Object.keys(tabs).length, meetings: meets.length, scheduled: sched.filter((x) => x.date >= today()).length };
}
// ── Scheduled interviews and meetings → one email (to db.settings.schedMailTo, else the interview list, else the admins)
// as soon as they appear in the person's sheet – only ones today or later, each once.
const schedKey = (uid, x) => [uid, x.kind, String(x.title).toLowerCase().replace(/\s+/g, ' '), x.date].join('|');
async function schedMail(u, sched) {
  const sent = (db.settings.schedMailed ||= {}), t = today();
  for (const [k, at] of Object.entries(sent)) if (now() - at > 40 * 864e5) delete sent[k];
  const fresh = sched.filter((x) => x.date >= t && !sent[schedKey(u.id, x)]);
  if (!fresh.length) return 0;
  const to = db.settings.schedMailTo || db.settings.interviewMailTo || admins().map((a) => a.email).filter(Boolean).join(', ');
  for (const x of fresh) sent[schedKey(u.id, x)] = now();
  save();
  if (!to) return 0;
  const nI = fresh.filter((x) => x.kind === 'interview').length, nM = fresh.length - nI;
  const what = [nI && `${nI} interview${nI === 1 ? '' : 's'}`, nM && `${nM} meeting${nM === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
  const dayText = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const L = [`${u.name} has scheduled ${what}:`, ''];
  for (const x of fresh) L.push(`• ${dayText(x.date)}${x.time ? ' ' + x.time : ''} – ${x.kind === 'interview' ? 'Interview: ' : 'Meeting: '}${x.title}${x.detail ? ' (' + x.detail + ')' : ''}`);
  L.push('', `From ${u.name}'s sheet. Today's list is on the dashboard (My day): https://hub.govianu.com/crm`);
  await deliver(to, `${u.name}: ${what} scheduled`, L.join('\n'));
  return fresh.length;
}
// a change made in the dashboard → the candidate's row in the sheet
async function ivPush(x, fields, oldName) {
  const s = x.src; if (!s) return '';
  const src = Object.values(ivSrc()).find((v) => v.id === s.sheet), t = src?.tabs?.[s.tab];
  if (!t) return '';
  if (t.calls) return ''; // a calling log: its Status / Feedback columns are call notes – not overwritten from here
  const keys = fields.filter((f) => IV.SHEET_KEY[f] && t.map[IV.SHEET_KEY[f]] !== undefined);
  if (!keys.length) return '';
  try {
    const api = await require('./crm-sheet').sheetApi(s.sheet);
    if (!api) throw new Error('Google access is not set up on the server');
    const nc = colA(t.map.name), names = await api.get(`${qTab(s.tab)}!${nc}1:${nc}3000`);
    const want = String(oldName || x.name).trim().toLowerCase(), at = (r) => String((names[r - 1] || [])[0] || '').trim().toLowerCase();
    let row = s.row;
    if (at(row) !== want) { const i = names.findIndex((r, j) => j > t.hi && String((r || [])[0] || '').trim().toLowerCase() === want); if (i < 0) { x.sheetDirty = true; return 'Saved in the dashboard, but this candidate’s row was not found in the sheet'; } row = i + 1; s.row = row; }
    await api.update(keys.map((f) => ({ range: `${qTab(s.tab)}!${colA(t.map[IV.SHEET_KEY[f]])}${row}`, values: [[IV.sheetValue(f, x)]] })));
    delete x.sheetDirty; return '';
  } catch (e) { x.sheetDirty = true; return ivSheetErr(e); }
}
setInterval(() => { (async () => { for (const id of Object.keys(ivSrc())) await ivSyncOne(id).catch(() => {}); await hrFormSync().catch(() => {}); })(); }, 10 * 60e3).unref();

// ── HR work, day by day (lib/crm-hrwork.js): professional network added / connected, interviews scheduled / taken,
// meetings, and walk-in job applications (the gate Google Form's responses sheet, linked in db.settings.hrForm =
// { id, link, owner, data, at, error }). A summary for every HR person goes out once a day at 5 pm (Mon–Sat).
const HW = require('./crm-hrwork');
const hrPeople = () => db.users.filter((u) => u.active !== false && u.role === 'hr');
async function hrFormSync() {
  const f = db.settings.hrForm;
  if (!f?.id) return null;
  try {
    const raw = await userSheetFetch(f.id);
    const t = (raw.tabs || []).find((x) => /response/i.test(x.title) && !SECRET_TAB.test(x.title)) || (raw.tabs || []).find((x) => !SECRET_TAB.test(x.title));
    Object.assign(f, { data: HW.fromForm(t?.values || []), title: raw.title || '', at: now(), error: '' });
  } catch (e) { Object.assign(f, { at: now(), error: e.message }); }
  save();
  return f;
}
const hrFormOwner = () => db.settings.hrForm?.owner || '';
// fallback: nothing in their sheet for that day (no date was picked) → their last day with something, so it is never blank
function hrWorkOf(u, d = today(), fallback = false) {
  const sheets = Object.fromEntries(Object.entries(ivSrc()).map(([id, s]) => [id, s.work || null]));
  const f = db.settings.hrForm, form = f?.data && hrFormOwner() === u.id ? f.data : null;
  const days = HW.personDays(u, sheets, form, (db.settings.hrConn || {})[u.id]);
  const has = (c) => c && HW.LABELS.some(([k]) => c[k] >= 1);
  if (fallback && !has(days[d])) { const last = Object.keys(days).filter((x) => x < d && x >= HW.addDays(d, -60) && has(days[x])).sort().pop(); if (last) d = last; }
  const s = HW.summary(days, d);
  let cl = null; try { const t = calls.summary(u, d).totals; cl = { calls: t.calls, connected: t.connected, out: t.callsOut }; } catch { /* no calls linked */ }
  const src = ivSrc()[u.id];
  return { id: u.id, name: u.name, date: d, ...s, calls: cl, sheet: src ? { title: src.title || '', link: src.link, at: src.at || 0, error: src.error || '', tabs: src.work?.tabs || {}, size: src.work?.size || 0 } : null,
    form: form ? { today: form.list.filter((x) => x.date === d), recent: form.list.slice(0, 30) } : null };
}
router.get('/api/hr-work', h(async (req) => {
  if (req.u.role !== 'admin' && req.u.role !== 'hr') throw err(403, 'HR or admin only');
  const d = calls.isDate(String(req.query.date || '')) ? String(req.query.date) : today();
  // ?fresh=1 reads the sheets now; a linked sheet not counted yet (just after an update) is read the first time
  const ids = (req.u.role === 'admin' ? Object.keys(ivSrc()) : [req.u.id]).filter((id) => ivSrc()[id] && (req.query.fresh || ivSrc()[id].work?.v !== HW.V));
  for (const id of ids) await ivSyncOne(id).catch(() => {});
  if (req.query.fresh || (db.settings.hrForm?.id && !db.settings.hrForm.data)) await hrFormSync();
  const people = req.u.role === 'admin' ? hrPeople() : [req.u];
  const f = db.settings.hrForm || {};
  return { date: d, today: today(), labels: HW.LABELS, conn: Object.fromEntries(people.map((u) => [u.id, (db.settings.hrConn || {})[u.id] || {}])), people: people.map((u) => hrWorkOf(u, d, !req.query.date)),
    responses: f.id ? { title: f.title || '', link: f.link || '', at: f.at || 0, error: f.error || '', owner: userById(f.owner)?.name || '', list: f.data?.list || [] } : null,
    settings: req.u.role === 'admin' ? { formLink: f.link || '', formOwner: f.owner || '', formTitle: f.title || '', formAt: f.at || 0, formError: f.error || '', summaryTo: db.settings.hrSummaryTo || '', leaveTo: db.settings.leaveReportTo || '', hr: hrPeople().map((u) => ({ id: u.id, name: u.name })) } : null };
}));
// connected calls, typed in by the HR person for a day (the admin can fix anyone's) – until calls are tracked from the phone
router.post('/api/hr-work/connected', h((req) => {
  const id = String(req.body?.uid || req.u.id), d = String(req.body?.date || today()), n = req.body?.n;
  if (id !== req.u.id && req.u.role !== 'admin') throw err(403, 'Only your own');
  const u = userById(id); if (!u || u.role !== 'hr') throw err(400, 'Not an HR person');
  if (!calls.isDate(d) || d > today()) throw err(400, 'Choose a day up to today');
  const m = ((db.settings.hrConn ||= {})[id] ||= {});
  if (n === '' || n == null) delete m[d];
  else { const v = Math.round(Number(n)); if (!(v >= 0 && v < 2000)) throw err(400, 'Type a number'); m[d] = v; }
  for (const k of Object.keys(m)) if (k < HW.addDays(today(), -120)) delete m[k];
  save();
  return { ok: true, n: m[d] ?? null };
}));
// who is behind a number on the day table (their name, phone and what the sheet says)
router.get('/api/hr-work/list', h((req) => {
  const id = String(req.query.uid || req.u.id);
  if (id !== req.u.id && req.u.role !== 'admin') throw err(403, 'Only your own');
  const u = userById(id), d = String(req.query.date || ''), k = String(req.query.k || '');
  if (!u || !calls.isDate(d)) throw err(400, 'Choose a day');
  const sheets = Object.fromEntries(Object.entries(ivSrc()).map(([x, s]) => [x, s.work || null]));
  if (k === 'forms') { const f = db.settings.hrForm; return { items: (f?.data?.list || []).filter((x) => x.date === d).map((x) => ({ name: x.name, phone: x.phone, note: [x.role, x.exp && x.exp + ' experience'].filter(Boolean).join(', ') })) }; }
  return { items: HW.personList(u, sheets, d, k).slice(0, 500) };
}));
router.post('/api/hr-work/settings', h(async (req) => {
  if (req.u.role !== 'admin' && req.u.role !== 'hr') throw err(403, 'HR or admin only');
  const b = req.u.role === 'admin' ? req.body || {} : { formLink: req.body?.formLink }; // HR may link the form's sheet
  if (b.summaryTo !== undefined) {
    const list = String(b.summaryTo || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (list.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw err(400, 'Check the email address');
    db.settings.hrSummaryTo = list.join(', ');
  }
  if (b.formLink !== undefined) {
    const link = String(b.formLink || '').trim();
    if (!link) delete db.settings.hrForm;
    else {
      const m = link.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || link.match(/^([a-zA-Z0-9_-]{25,})$/);
      if (!m) throw err(400, 'Paste the link of the form’s responses Google Sheet (not the form itself)');
      const old = db.settings.hrForm;
      db.settings.hrForm = { ...(old?.id === m[1] ? old : {}), id: m[1], link, owner: String(b.formOwner || old?.owner || (req.u.role === 'hr' ? req.u.id : '')) };
    }
  }
  if (b.formOwner !== undefined && db.settings.hrForm) db.settings.hrForm.owner = String(b.formOwner || '');
  save();
  const f = db.settings.hrForm ? await hrFormSync() : null;
  if (f?.error) throw err(400, /403|permission/i.test(f.error) ? `Saved, but the sheet could not be read – share it with ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer` : 'Saved, but the sheet could not be read: ' + f.error);
  return { ok: true, forms: f ? Object.values(f.data?.days || {}).reduce((a, n) => a + n, 0) : 0 };
}));
// read every HR sheet and the gate form again (before the HR WhatsApp and the end-of-day report)
async function hrFresh() { for (const id of Object.keys(ivSrc())) await ivSyncOne(id).catch(() => {}); await hrFormSync().catch(() => {}); }
// the HR part of the end-of-day report: each HR person's day from their sheet (only what was done)
function hrEodLines(u, d) {
  const w = hrWorkOf(u, d), t = w.today, out = HW.LABELS.filter(([k]) => t[k]).map(([k, l]) => `${Math.round(t[k])} ${l}`);
  if (w.calls?.calls) out.push(`${w.calls.calls} phone calls (${w.calls.connected} connected)`);
  const L = [`  • ${u.name}: ${out.length ? out.join(', ') : 'nothing in their sheet for today'}`];
  if (w.ahead) L.push(`      Coming up: ${w.ahead} interviews / meetings`);
  if (w.form?.today.length) L.push(`      Walk-ins: ${w.form.today.slice(0, 15).map((x) => x.name + (x.role ? ' (' + x.role + ')' : '')).join(', ')}`);
  return L;
}
// the HR work text (Developer mode preview)
function hrSummaryText(d = today()) {
  const L = [], line = (c) => HW.LABELS.filter(([k]) => c[k]).map(([k, label]) => `${c[k]} ${label}`);
  const dayText = new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  L.push(`HR work for ${dayText}`, '');
  for (const u of hrPeople()) {
    const w = hrWorkOf(u, d), t = { ...w.today };
    if (w.calls?.calls) t.phone = w.calls.calls;
    const today = line(t).concat(w.calls?.calls ? [`${w.calls.calls} phone calls (${w.calls.connected} connected)`] : []);
    L.push(u.name);
    if (today.length) for (const x of today) L.push(`  • ${x}`);
    else L.push('  Nothing recorded in the sheet for this day.');
    const month = line(w.month);
    if (month.length) L.push(`  This month so far: ${month.join(', ')}`);
    if (w.ahead) L.push(`  Coming up: ${w.ahead} interviews / meetings`);
    if (w.form?.today.length) { L.push('  Walk-ins:'); for (const x of w.form.today.slice(0, 20)) L.push(`    – ${x.name}${x.role ? ', ' + x.role : ''}${x.exp ? ', ' + x.exp + ' experience' : ''}`); }
    L.push('');
  }
  L.push('Day by day on the dashboard (Interviews): https://hub.govianu.com/crm');
  return L.join('\n');
}
// the HR work goes to the office only in the end-of-day report; HR get only the 10 am leave / late report
// ── 10 am: who is on leave and who came late today (lib/crm-leavereport.js), by email and WhatsApp. Leave or late
// emails to the support mailbox from people who did not put it on the dashboard are added (read once a day, kept).
const LR = require('./crm-leavereport');
async function mailLeaves(d, fresh = false) {
  const store = (db.settings.mailLeaves ||= {});
  for (const k of Object.keys(store)) if (k < HW.addDays(today(), -10)) delete store[k];
  if (!fresh && store[d]) return store[d];
  const v = { at: now(), items: [], error: '' };
  try {
    const since = new Date(HW.addDays(d, -1) + 'T17:00:00+05:30').getTime(); // from 5 pm the day before
    const mails = await LR.readMailbox(since, d, db.users.filter((u) => u.active !== false && u.email).map((u) => u.email.toLowerCase()));
    const staff = db.users.filter((u) => u.active !== false && u.role !== 'admin');
    v.mails = mails.length;
    v.items = await LR.extract(d, mails, staff);
  } catch (e) { v.error = e.message; console.error('[leave report] mailbox', e.message); }
  store[d] = v; save();
  return v;
}
// designation for the report: the one HR filled in, else the person's department(s) in the CRM
const desigOf = (u) => (u && (u.designation || (u.departments || []).map((k) => DEPT[k]?.name).filter(Boolean).join(', '))) || '';
async function leaveReport(d = today(), fresh = false) {
  const staff = db.users.filter((u) => u.active !== false && u.role !== 'admin');
  const byName = (n) => { const k = String(n || '').trim().toLowerCase(); return k && (staff.find((u) => u.name.toLowerCase() === k) || staff.find((u) => u.name.toLowerCase().split(/\s+/)[0] === k.split(/\s+/)[0])); };
  const rows = [], seen = new Set();
  for (const l of db.leaves.filter((x) => x.from <= d && x.to >= d && (x.status === 'approved' || x.status === 'pending'))) {
    const u = userById(l.uid); if (!u || u.active === false || seen.has(u.id)) continue; seen.add(u.id);
    rows.push({ name: u.name, designation: desigOf(u), reason: LEAVE_CODE[l.type] || String(l.type || 'Leave').toUpperCase(), compOff: l.type === 'comp-off' ? 'Yes' : 'NA', task: l.handover || 'NA', note: [l.type === 'unpaid' ? 'LOP' : '', l.status === 'pending' ? 'Approval pending' : ''].filter(Boolean).join(', ') });
  }
  const m = await mailLeaves(d, fresh), mailLate = new Set();
  for (const x of m.items || []) {
    const u = staff.find((y) => y.email && y.email.toLowerCase() === x.from) || byName(x.staff) || byName(x.name);
    if (x.kind === 'late') { if (u) mailLate.add(u.id); continue; }
    if (u && seen.has(u.id)) continue;
    if (u) seen.add(u.id);
    rows.push({ name: u?.name || x.name, designation: desigOf(u), reason: x.reason || 'NA', compOff: x.compOff || 'NA', task: x.task || 'NA', note: 'Informed by email' });
  }
  const late = [];
  for (const a of db.attendance.filter((x) => x.date === d && x.in)) {
    const u = userById(a.uid); if (!u || u.role === 'admin' || seen.has(u.id)) continue;
    const f = rules.flags(a); if (!f.late) continue;
    late.push({ name: u.name, informed: Boolean(f.lateOk || f.latePending || mailLate.has(u.id)), at: a.in });
  }
  // told by email they will be late but not in yet
  for (const id of mailLate) if (!late.some((x) => x.name === userById(id)?.name) && !seen.has(id)) { const u = userById(id); if (u) late.push({ name: u.name, informed: true, at: Infinity }); }
  late.sort((a, b) => a.at - b.at);
  return { text: LR.format(d, rows, late), mail: { at: m.at, error: m.error || '', mails: m.mails || 0, found: (m.items || []).length }, rows: rows.length, late: late.length };
}
async function sendLeaveReport(d = today()) {
  const r = await leaveReport(d);
  // HR only (not the admins), unless other addresses are set in Developer mode
  const to = db.settings.leaveReportTo || hrPeople().map((u) => u.email).filter(Boolean).join(', ');
  if (to) await deliver(to, `Employees on leave and late in – ${LR.dmy(d)}`, r.text);
  // WhatsApp: HR only
  const people = hrPeople().filter((u) => u.phone);
  for (const u of people) await staffReport(u, `Leave and late-in report (${LR.dmy(d)})`, r.text).catch((e) => console.error('[leave report] whatsapp', u.name, e.message));
  return { to, whatsapp: people.map((u) => u.name), ...r };
}
setInterval(() => {
  const d = today(), m = require('./crm-rules').minOf(now());
  if (new Date(d + 'T12:00:00Z').getUTCDay() === 0 || (db.settings.holidays || []).includes(d) || m < 10 * 60 || m > 13 * 60 || db.notices?.[`${d}|leaverep`]) return;
  db.notices ||= {}; db.notices[`${d}|leaverep`] = now(); save(); // once, even if the send fails
  sendLeaveReport(d).catch((e) => console.error('[leave report]', e.message));
}, 60_000).unref();
router.get('/api/leave-report', h(async (req) => { if (req.u.role !== 'admin' && req.u.role !== 'hr') throw err(403, 'HR or admin only'); const d = calls.isDate(String(req.query.date || '')) ? String(req.query.date) : today(); return { date: d, to: db.settings.leaveReportTo || '', ...(await leaveReport(d, Boolean(req.query.fresh))) }; }));
router.post('/api/leave-report/send', h(async (req) => { if (req.u.role !== 'admin') throw err(403, 'Admin only'); return sendLeaveReport(today()); }));
router.post('/api/leave-report/settings', h((req) => {
  if (req.u.role !== 'admin') throw err(403, 'Admin only');
  const list = String(req.body?.to || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (list.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw err(400, 'Check the email address');
  db.settings.leaveReportTo = list.join(', '); save();
  return { to: db.settings.leaveReportTo };
}));
router.get('/api/hr-work/preview', h((req) => { if (req.u.role !== 'admin') throw err(403, 'Admin only'); const d = calls.isDate(String(req.query.date || '')) ? String(req.query.date) : today(); return { text: hrSummaryText(d) }; }));
// whose sheet: your own – or, for the admin, an HR person's (?uid= / body.uid)
const ivWho = (req) => {
  const id = String(req.body?.uid || req.query?.uid || '');
  if (!id || id === req.u.id) return req.u;
  const u = req.u.role === 'admin' && userById(id);
  if (!u || !canAssign(u)) throw err(403, 'Only the admin can do this for someone else');
  return u;
};
router.post('/api/interviews/import', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const who = ivWho(req);
  const link = String(req.body.url || ivSrc()[who.id]?.link || (db.settings.interviewSheets || {})[who.id] || '').trim(), m = link.match(/\/d\/([a-zA-Z0-9_-]{20,})/) || link.match(/^([a-zA-Z0-9_-]{25,})$/);
  if (!m) throw err(400, 'Paste the Google Sheet link');
  const before = ivSrc()[who.id];
  ivSrc()[who.id] = { ...(before?.id === m[1] ? before : {}), id: m[1], link };
  let r;
  try { r = await ivSyncOne(who.id); } catch (e) { if (before) ivSrc()[who.id] = before; else delete ivSrc()[who.id]; save(); throw e; }
  if (!r.tabs && !r.meetings) { if (before) ivSrc()[who.id] = before; else delete ivSrc()[who.id]; save(); throw err(400, 'No interview tab (Name with Position or Status) or Meetings tab (Date and Meeting details) was found in that sheet'); }
  (db.settings.interviewSheets ||= {})[who.id] = link; save();
  return { added: r.added, skipped: r.updated, updated: r.updated, removed: r.removed, tabs: r.tabs, meetings: r.meetings, scheduled: r.scheduled };
}));
// the admin: every HR person and their linked sheet
router.get('/api/interviews/sheets', h((req) => {
  if (req.u.role !== 'admin') throw err(403, 'Admin only');
  return { people: db.users.filter((u) => u.active !== false && u.role === 'hr').map((u) => { const s = ivSrc()[u.id]; return { id: u.id, name: u.name, sheet: s ? { title: s.title || '', link: s.link, at: s.at || 0, error: s.error || '', office: Boolean(s.office), scheduled: (s.sched || []).filter((x) => x.date >= today()).length } : null }; }), mailTo: db.settings.schedMailTo || '' };
}));
// today's (and coming) interviews and meetings from the sheets: your own – the admin sees everyone's
router.get('/api/schedule', h((req) => {
  const t = today(), all = req.u.role === 'admin';
  const formsOf = (x) => { const c = x.kind === 'interview' && x.id && ivList().find((y) => y.id === x.id); return c ? { ...x, formsDone: RC.done(c) } : x; };
  const people = Object.entries(ivSrc()).filter(([id]) => all || id === req.u.id).map(([id, s]) => ({ id, name: userById(id)?.name || '', items: (s.sched || []).filter((x) => x.date >= t).slice(0, 60).map(formsOf) })).filter((p) => p.name && p.items.length);
  return { today: t, people, all };
}));
router.post('/api/schedule/settings', h((req) => {
  if (req.u.role !== 'admin') throw err(403, 'Admin only');
  const list = String(req.body?.mailTo || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (list.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw err(400, 'Check the email address');
  db.settings.schedMailTo = list.join(', '); save();
  return { mailTo: db.settings.schedMailTo };
}));
router.post('/api/interviews/sync', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const who = ivWho(req);
  if (!ivSrc()[who.id]) throw err(400, 'Import the sheet first');
  return ivSyncOne(who.id);
}));
// the sheet as it is (every tab), to show and edit like Google Sheets
router.get('/api/interviews/sheetview', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const who = ivWho(req), src = ivSrc()[who.id]; if (!src) throw err(400, 'Import the sheet first');
  const raw = await userSheetFetch(src.id);
  const tabs = (raw.tabs || []).filter((t) => !SECRET_TAB.test(t.title)).map((t) => {
    let last = '';
    const all = (t.values || []).slice(0, 3000).map((r) => (r || []).slice(0, 40).map((c) => IV.cellText(c).trim()));
    const head = all[0] || [], rows = [];
    all.forEach((r, i) => {
      while (r.length && !r[r.length - 1]) r.pop();
      if (!r.length) return;
      const isHead = i > 0 && head.length && r.length > 2 && r.every((c, j) => !c || c.toLowerCase() === String(head[j] || '').toLowerCase());
      rows.push({ n: i + 1, v: r, head: i === 0 || isHead });
      for (const c of r.slice(0, 4)) { const d = /\d{4}|[a-z]{3}/i.test(c) ? IV.day(c) : ''; if (d && d <= today() && d > last) last = d; }
    });
    return { title: t.title, rows: rows.slice(0, 1500), cols: Math.min(40, Math.max(1, ...rows.map((r) => r.v.length))), last };
  }).filter((t) => t.rows.length);
  // open on the tab with the newest dates (this month's) – else the first
  const latest = tabs.reduce((b, t, i) => (t.last > (tabs[b]?.last || '') ? i : b), 0);
  return { who: who.name, title: raw.title || src.title || '', link: src.link, office: Boolean(raw.office), latest, tabs: tabs.map(({ last, ...t }) => t) };
}));
router.post('/api/interviews/sheetcell', h(async (req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const src = ivSrc()[ivWho(req).id]; if (!src) throw err(400, 'Import the sheet first');
  const tab = String(req.body.tab || ''), row = Math.floor(Number(req.body.row)), col = Math.floor(Number(req.body.col)), value = String(req.body.value ?? '').slice(0, 2000);
  if (!tab || SECRET_TAB.test(tab) || !(row >= 1 && row <= 5000) || !(col >= 0 && col < 200)) throw err(400, 'That cell cannot be changed');
  try {
    const api = await require('./crm-sheet').sheetApi(src.id);
    if (!api) throw new Error('Google access is not set up on the server');
    await api.update([{ range: `${qTab(tab)}!${colA(col)}${row}`, values: [[value]] }]);
  } catch (e) { throw err(400, ivSheetErr(e).replace(/^Saved in the dashboard, but the sheet was not changed[ –:]*/, 'Not saved – ').replace(/^Saved in the dashboard\. /, 'Not saved. ')); }
  const r = await ivSyncOne(ivWho(req).id).catch(() => null);
  return { ok: true, ...(r || {}) };
}));
router.patch('/api/tasks/:id', h((req) => {
  const t = db.tasks.find((x) => x.id === req.params.id);
  if (!t || (t.uid !== req.u.id && !req.mgr)) throw err(404, 'Task not found');
  if (req.body.done !== undefined) {
    const was = t.doneAt; t.doneAt = req.body.done ? now() : undefined;
    // the person who gave the task hears when it is done
    if (t.assigned && t.byId && !was && t.doneAt && t.byId !== req.u.id) worktime.pushTo(t.byId, { title: `${userById(t.uid)?.name || 'A task'} finished a task`, body: cut(t.title, 120), tag: 'task-done-' + t.id, url: './' }).catch(() => null);
  }
  if (req.mgr) {
    if (req.body.title) t.title = String(req.body.title);
    if (req.body.dueAt) t.dueAt = Date.parse(req.body.dueAt) || t.dueAt;
  }
  save();
  return taskOut(t);
}));
router.delete('/api/tasks/:id', h((req) => {
  const i = db.tasks.findIndex((x) => x.id === req.params.id && (req.mgr || (x.assigned && x.byId === req.u.id) || (x.uid === req.u.id && !x.doneAt && !x.assigned)));
  if (i < 0) throw err(404, 'Task not found');
  db.tasks.splice(i, 1); save();
}));

// POA (plan of action): what the person will do today, one line each. One per person per day – sending again updates it.
// Emailed like the DPR (from their own Gmail when connected) and also shareable on WhatsApp from the page.
router.get('/api/poa', h((req) => {
  let list = (db.poas || []).filter((p) => (req.mgr && req.query.all ? true : p.uid === whoFor(req)));
  if (req.mgr && req.query.all) list = hrFilter(req, inDept(req, list), (x) => x.date);
  if (req.query.date) list = list.filter((p) => p.date === req.query.date);
  return { poas: list.sort((a, b) => b.at - a.at).slice(0, filtered(req) ? 3000 : 200).map((p) => ({ ...p, userName: userById(p.uid)?.name || '', deptName: DEPT[p.dept]?.name || '' })) };
}));
router.post('/api/poa', h((req) => {
  const items = (Array.isArray(req.body.items) ? req.body.items : String(req.body.text || '').split('\n'))
    .map((x) => String(x || '').replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  if (!items.length) throw err(400, 'Write at least one thing you will do today');
  const dept = req.dept === 'all' ? String(req.body.dept || (req.u.departments || [])[0] || '') : req.dept;
  const d = today();
  let p = (db.poas ||= []).find((x) => x.uid === req.u.id && x.date === d);
  const again = Boolean(p?.mailedAt);
  if (!p) { p = { id: uid(), uid: req.u.id, date: d }; db.poas.push(p); }
  Object.assign(p, { dept, items, at: now(), mailedAt: now() }); delete p.moved;
  save();
  rules.poaMail(p, req.u, again);
  return p;
}));

// DPR: one per employee per day; project lines also go into the department's project history
router.get('/api/dpr', h((req) => {
  let list = db.dprs.filter((d) => (req.mgr && req.query.all ? true : d.uid === whoFor(req)));
  if (req.mgr && req.query.all) list = hrFilter(req, inDept(req, list), (x) => x.date);
  if (req.query.date) list = list.filter((d) => d.date === req.query.date);
  return { dprs: list.sort((a, b) => b.at - a.at).slice(0, filtered(req) ? 3000 : 200).map((d) => ({ ...d, userName: userById(d.uid)?.name || '', deptName: DEPT[d.dept]?.name || '' })) };
}));
router.post('/api/dpr', h((req) => {
  const dept = req.dept === 'all' ? String(req.body.dept || '') : req.dept;
  if (!DEPT[dept]) throw err(400, 'Choose the department for this report');
  const summary = String(req.body.summary || '').trim();
  const items = (Array.isArray(req.body.items) ? req.body.items : []).filter((i) => i && String(i.text || '').trim());
  if (!summary && !items.length) throw err(400, 'Write what you did today');
  const d = today();
  let r = db.dprs.find((x) => x.uid === req.u.id && x.date === d && x.dept === dept);
  const again = Boolean(r?.mailedAt);
  if (!r) { r = { id: uid(), uid: req.u.id, date: d, dept }; db.dprs.push(r); }
  Object.assign(r, { summary, items: items.map((i) => ({ projectId: String(i.projectId || ''), text: String(i.text).trim() })), at: now(), source: 'dashboard' });
  applyDpr(r, req.u, req.mgr);
  // the DPR is emailed to support (copy to Mahesh) every time it is sent
  r.mailedAt = now(); r.mailedTo = rules.DPR_TO; r.mailedCc = rules.DPR_CC;
  save();
  rules.dprMail(r, req.u, again);
  syncSoon();
  return r;
}));
// A DPR's project lines become updates in those projects' history (replacing what the same DPR said before)
function applyDpr(r, u, manager) {
  const projects = db.depts[r.dept]?.projects || [];
  for (const p of projects) p.updates = (p.updates || []).filter((x) => x.dprId !== r.id);
  for (const i of r.items || []) {
    const p = projects.find((x) => x.id === i.projectId);
    if (!p || (DEPT[r.dept]?.own && !manager && !handledBy(p, DEPT[r.dept].own, u))) continue;
    p.updates.push({ id: uid(), date: r.date, at: now(), text: i.text, by: u.name, source: 'dpr', dprId: r.id });
  }
}

// ───────── calls (MyOperator, through the hub) and the Google Sheet ─────────
const calls = require('./crm-calls');
const callyzer = require('./callyzer');
// calls belong to Sales only: nobody else gets a calls card, call numbers in the DPR email or in the sheet
const isSales = (u) => Boolean(u && (u.departments || []).includes('sales'));
const callsFor = (u, date) => { if (!isSales(u)) return null; try { return calls.summary(u, date); } catch { return null; } };
const sheet = require('./crm-sheet').createSync({ db, save, uid, now, today, dayBefore: (d) => dayBefore(d), sheetId, DEPARTMENTS, DEPT, userById, nameKeys, keyOf, applyDpr, callsFor });
let syncTimer;
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(() => sheet.sync().catch(() => {}), 5000); }
// Every few minutes: department tabs -> project history, then the DAILY REPORTS tab both ways
let syncStarted = false;
function startSheetSync() {
  if (syncStarted) return true;
  const min = Math.max(2, Number(process.env.CRM_SHEET_SYNC_MIN) || 5);
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_FILE || String(process.env.CRM_SHEET_SYNC || 'on').toLowerCase() === 'off') return false;
  const run = async () => { await importFromSheet().catch((e) => console.error('[crm import]', e.message)); await sheet.sync().catch(() => {}); };
  syncStarted = true;
  setTimeout(run, 20_000);
  setInterval(run, min * 60_000).unref();
  require('./crm-leadbook').start(); // Sales lead sheets (Google): read again every 15 min
  leadsData.start(); // the Govianu leads workbook (Leads data tab): read again every 15 min
  sheetSync.start(); // Sales sheets → Enquiry tab every 15 min, only once an admin has pressed Start
  return true;
}

const fmtPhone = (p) => String(p || '').replace(/^91(\d{5})(\d{5})$/, '+91 $1 $2');
// Every number a person uses (main + extra SIMs): calls from any of them are theirs (MyOperator and Callyzer)
const phonesOf = (u) => [...new Set([u.phone, ...(u.phones || [])].map((p) => require('./store').normPhone(p)).filter(Boolean))];
// the extra numbers from a box ("98765 43210, 91234 56789" or a list); none may belong to someone else
function extraPhones(raw, u) {
  const list = (Array.isArray(raw) ? raw : String(raw || '').split(/[,;\n/]+/)).map((x) => String(x).trim()).filter(Boolean);
  const out = [];
  for (const x of list) {
    const p = require('./store').normPhone(x);
    if (!p) throw err(400, `"${x}" is not a 10-digit Indian mobile number`);
    const other = db.users.find((y) => y !== u && y.active !== false && phonesOf(y).includes(p));
    if (other) throw err(400, `${fmtPhone(p)} is already ${other.name}’s number`);
    if (!out.includes(p) && p !== require('./store').normPhone(u.phone)) out.push(p);
  }
  return out.slice(0, 5);
}
// Profile: everyone sets their own name and the phone number MyOperator rings (so their calls show up)
router.patch('/api/me', h((req) => {
  const name = req.body.name !== undefined ? String(req.body.name).trim().replace(/\s+/g, ' ') : null;
  if (name !== null) { if (name.length < 2) throw err(400, 'Enter your full name'); req.u.name = name; }
  if (req.body.phone !== undefined) {
    const raw = String(req.body.phone || '').trim();
    const p = require('./store').normPhone(raw);
    if (raw && !p) throw err(400, 'Enter a 10-digit Indian mobile number');
    if (p && db.users.some((x) => x !== req.u && x.active !== false && phonesOf(x).includes(p))) throw err(400, 'Another employee already uses this number');
    req.u.phone = p ? fmtPhone(p) : '';
  }
  if (req.body.phones !== undefined) req.u.phones = extraPhones(req.body.phones, req.u);
  save();
  return pub(req.u);
}));

// Calls: my day (or ?uid= for HR / admin)
router.get('/api/calls', h((req) => {
  const u = userById(whoFor(req));
  if (!u) throw err(404, 'Not found');
  if (!isSales(u)) throw err(403, 'Calls are only for the Sales team');
  return { user: { id: u.id, name: u.name, phone: u.phone || '' }, ...calls.summary(u, String(req.query.date || today()), String(req.query.to || req.query.date || today())) };
}));
// HR / admin: everyone's calls for a day
router.get('/api/calls/team', mgr, h((req) => {
  const date = String(req.query.date || today());
  const people = db.users.filter((u) => u.active !== false && u.role !== 'admin' && isSales(u)); // only the Sales team is monitored
  const missedIds = new Set(), openIds = new Set(); // a call that rang on several phones is one missed call in the team total
  const rows = people.map((u) => { const s = calls.summary(u, date); for (const c of s.calls) if (c.part === 'missed') { missedIds.add(c.id); if (!c.calledBack) openIds.add(c.id); } return { sheet: s.sheet.linked, id: u.id, name: u.name, email: u.email || '', phone: u.phone || '', departments: deptsOf(u).map((k) => DEPT[k].name), linked: s.linked, ...s.totals, dpr: db.dprs.some((x) => x.uid === u.id && x.date === date) }; })
    .sort((a, b) => b.calls - a.calls || b.missed - a.missed || a.name.localeCompare(b.name));
  // two accounts with the same number see the same calls: flag them, and count those calls once in the team total
  const np = require('./store').normPhone, seenPh = new Set();
  for (const r of rows) {
    const p = np(r.phone);
    r.samePhone = p ? rows.filter((x) => x !== r && phonesOf(userById(x.id) || {}).includes(p)).map((x) => x.name + (x.email ? ' (' + x.email + ')' : '')) : [];
    r.counted = !(p && seenPh.has(p)); if (p) seenPh.add(p);
  }
  const sum = (k) => rows.reduce((n, r) => n + (r.counted ? r[k] || 0 : 0), 0);
  const totals = Object.fromEntries(['calls', 'callsOut', 'callsIn', 'connected', 'notPicked', 'missed', 'missedNotCalledBack', 'talkSec', 'recordings', 'leadsApproached', 'newLeads', 'potential', 'potentialMatched', 'potentialFollowUps'].map((k) => [k, sum(k)]));
  Object.assign(totals, { missed: missedIds.size, missedNotCalledBack: openIds.size });
  return { date, rows, totals };
}));
// ▶ a call recording: MyOperator's link (only for your own calls, or HR / admin)
router.get('/api/calls/:id/recording', h(async (req, res) => {
  if (!req.mgr && !isSales(req.u)) throw err(403, 'Calls are only for the Sales team');
  const c = calls.canOpen(req.u, req.params.id, req.mgr);
  if (!c) throw err(404, 'Recording not found');
  if (c.recordingUrl) return res.redirect(c.recordingUrl); // Callyzer: its own link
  const myop = require('./myop');
  if (!c.recording_filename) throw err(404, 'This call has no recording');
  if (!myop.callingConfigured()) throw err(503, 'Recordings are not switched on yet: set MYOP_CALL_TOKEN (or the tokens in MYOP_LINES) in the hub .env');
  res.redirect(await myop.recordingLink(c.recording_filename, c.line));
}));

// Callyzer (Sales phones): status for HR, and "Sync now"
const salesPhones = () => new Set(db.users.filter((u) => u.active !== false && isSales(u)).flatMap(phonesOf));
// One person, two phones in Callyzer (e.g. a personal and an office SIM): HR / admin link the second phone to that person
// on Sales calls ("Not linked to anyone yet" → pick the employee). It becomes an extra number on their profile, so all
// their calls (past ones too) show under one name. Never by name alone – two people can share a first name.
// (An earlier version linked same-name phones by itself: those links are undone once, so nobody is joined by mistake.)
function undoNameLinks() {
  if (db.settings.czNameLinksUndone) return [];
  const undone = [];
  for (const u of db.users) for (const a of u.phonesAuto || []) if (/same name/.test(a.why || '')) { u.phones = (u.phones || []).filter((p) => p !== a.phone); undone.push(u.name + ' ' + fmtPhone(a.phone)); }
  for (const u of db.users) delete u.phonesAuto;
  db.settings.czNameLinksUndone = Date.now(); save();
  if (undone.length) console.log('[callyzer] undid same-name links:', undone.join(', '));
  return undone;
}
function linkCallyzerPhone(phone, uid, by) {
  const p = require('./store').normPhone(phone), u = db.users.find((x) => x.id === uid && x.active !== false);
  if (!p) throw err(400, 'Not a valid number');
  if (!u) throw err(404, 'No such employee');
  if (!callyzer.employees().some((e) => e.phone === p)) throw err(400, 'That number is not in Callyzer');
  if (!phonesOf(u).includes(p)) u.phones = extraPhones([...(u.phones || []), p], u);
  (u.phonesLinked ||= []).push({ phone: p, at: Date.now(), by: by || '' });
  save();
  return { name: u.name, phone: fmtPhone(p) };
}
router.get('/api/callyzer', mgr, h(() => { undoNameLinks(); return { ...callyzer.status(salesPhones()), people: db.users.filter((u) => u.active !== false && u.role !== 'admin').map((u) => ({ id: u.id, name: u.name })).sort((a, b) => a.name.localeCompare(b.name)) }; }));
router.post('/api/callyzer/sync', mgr, h(async () => ({ ...(await callyzer.pull()), ...callyzer.status(salesPhones()) })));
router.post('/api/callyzer/link', mgr, h((req) => linkCallyzerPhone(req.body.phone, String(req.body.uid || ''), req.u.name)));

// ───────── Govianu missed calls (8088 330 330): the caller, who has them, and the WhatsApp chat ─────────
// Sales sees the callers given to them; HR / admin see all and can move one to someone else.
const hubDb = () => require('./store').db;
const govOf = () => require('./govianu');
// on the missed-call desk (or the alert list): sees every desk caller, so whoever is free can call back and the others see it
const onDesk = (u) => Boolean(u && (govOf().deskIds().includes(u.id) || govOf().alertIds().includes(u.id)));
const deskSees = (u, lead) => onDesk(u) && (!lead.salesId || govOf().deskIds().includes(lead.salesId) || govOf().alertIds().includes(lead.salesId));
// looks after the re-approach potentials (HR / admin pick them; any team): sees them all and can give them to anyone in Sales
const reachMgr = (u) => Boolean(u && govOf().reachLeadIds().includes(u.id));
const reachSees = (u, lead) => reachMgr(u) && Boolean(lead.govReach) && !lead.govMissedAt;
const marks = require('./leadmark');
function govLead(req) {
  const lead = hubDb().leads[require('./store').normPhone(req.params.phone) || String(req.params.phone)];
  if (!lead || !govOf().everGov(lead)) throw err(404, 'Caller not found');
  if (!req.mgr && lead.salesId !== req.u.id && !deskSees(req.u, lead) && !reachSees(req.u, lead) && !reachMgr(req.u)) throw err(403, 'This caller is with someone else in Sales');
  return lead;
}
// every call with this caller (MyOperator lines and Sales phones through Callyzer), oldest first
// For a whole list of leads, withCalls() sorts the calls by number once instead of going through all of them for every lead.
let callsBy = null;
function withCalls(fn) {
  if (callsBy) return fn();
  callsBy = new Map();
  for (const l of [Object.values(hubDb().calls || {}), callyzer.list()]) for (const c of l) { const a = callsBy.get(c.phone); if (a) a.push(c); else callsBy.set(c.phone, [c]); }
  try { return fn(); } finally { callsBy = null; }
}
function govCalls(lead) {
  const st = require('./store');
  return (callsBy ? callsBy.get(lead.phone) || [] : [...Object.values(hubDb().calls || {}), ...callyzer.list()].filter((c) => c.phone === lead.phone))
    .map((c) => ({ at: c.startedAt || c.createdAt || 0, direction: c.direction, status: c.status, talk: c.talk || 0, line: c.lineBrand || c.brand || '',
      who: c.agentName || st.employee(c.employeeId)?.name || c.empName || (c.missedBy || []).join(', ') || '' }))
    .sort((a, b) => a.at - b.at);
}
// called back / picked up: a connected call (they rang and someone answered, or we rang them) after their last missed call
function calledBackAt(lead, list = govCalls(lead)) {
  const since = lead.govMissedAt || 0;
  const after = list.filter((c) => c.at >= since);
  const outs = after.filter((c) => c.direction === 'outgoing');
  const ok = after.filter((c) => c.status === 'bridged');
  const pick = ok[ok.length - 1] || null;
  return { at: outs.length ? outs[outs.length - 1].at : null, triedBy: outs.length ? outs[outs.length - 1].who : '', connected: Boolean(pick), by: pick?.who || '', pickedAt: pick?.at || null, how: pick ? (pick.direction === 'outgoing' ? 'called back' : 'answered') : '' };
}
function govRow(lead) {
  const msgs = govOf().govMessages(lead, require('./store').messagesOf(lead.phone).filter((m) => !m.internal));
  const last = msgs[msgs.length - 1] || null;
  const lastIn = [...msgs].reverse().find((m) => m.dir === 'in') || null;
  const lastHuman = [...msgs].reverse().find((m) => m.dir === 'out' && !['ai', 'campaign', 'api', 'myop-campaign', 'unknown', 'system'].includes(m.by)) || null;
  const calls = govCalls(lead), cb = calledBackAt(lead, calls);
  const ins = calls.filter((c) => c.direction !== 'outgoing');
  const pend = hubDb().pending[lead.phone];
  const status = lead.spam ? 'spam' : cb.connected ? 'called' : cb.at ? 'tried' : lastHuman && (!lastIn || lastHuman.at > lastIn.at) ? 'replied' : lastIn ? 'waiting' : lead.missedReplyAt ? 'asked' : 'new';
  return {
    phone: lead.phone, name: lead.name || '', salesId: lead.salesId || '', salesName: lead.salesName || '', assignedAt: lead.salesAssignedAt || null,
    mark: marks.get(lead.phone)?.m || '', markBy: marks.get(lead.phone)?.by || '',
    missedAt: lead.govMissedAt || null, missedCount: lead.govMissedCount || 0, calledBackAt: cb.at, calledBack: cb.connected, triedBy: cb.triedBy, spam: Boolean(lead.spam), spamBy: lead.spamBy || '',
    assignedBy: lead.salesAssignedBy === 'turn' ? 'in turn' : lead.salesAssignedBy ? 'by ' + lead.salesAssignedBy : '',
    pickedBy: cb.by, pickedAt: cb.pickedAt, pickedHow: cb.how, calledAt: ins.length ? ins[ins.length - 1].at : lead.govMissedAt || null, callsIn: ins.length, callsMissed: ins.filter((c) => c.status !== 'bridged').length,
    last: last ? { dir: last.dir, text: String(last.text || '').slice(0, 160), at: last.at } : null, lastInAt: lastIn?.at || null,
    waiting: pend?.status === 'open', status, summary: (lead.aiSummaryAt || 0) >= govOf().govStart(lead) ? lead.aiSummary || '' : '', aiPaused: Boolean(lead.aiPaused),
    windowOpen: Boolean(require('./engine').windowOpen(lead)), stage: lead.stage || '', createdAt: lead.createdAt || null,
  };
}
// what MyOperator says about a template, without making the screen wait for it: its last answer when it takes over 2 seconds
const lastSaid = {};
function soon(key, p, none) {
  p = Promise.resolve(p).then((v) => (lastSaid[key] = v), () => lastSaid[key] ?? none);
  return Promise.race([p, new Promise((r) => setTimeout(() => r(lastSaid[key] ?? none), 2000).unref?.())]);
}
const govRowsCache = new Map();
router.get('/api/govcalls', h(async (req) => {
  const all = req.mgr || (reachMgr(req.u) && req.query.all === '1');
  if (!all && !isSales(req.u)) throw err(403, 'Govianu calls are for the Sales team');
  const ck = all ? 'all' : req.u.id, ch = govRowsCache.get(ck);
  const staff = staffPhones();
  const rows = ch && now() - ch.at < 20_000 ? ch.rows : withCalls(() => Object.values(hubDb().leads).filter((l) => govOf().everGov(l) && !l.govRemoved && !l.spam && !l.testNumber && !l.staffChat && !staff.has(l.phone) && !require('./govreach').quiet(l) && !govOf().isReachPot(l) && (all || l.salesId === req.u.id)).map(govRow).filter((r) => !all || r.missedAt || !r.callsIn || r.callsMissed))
    .sort((a, b) => Math.max(b.lastInAt || 0, b.calledAt || 0, b.createdAt || 0) - Math.max(a.lastInAt || 0, a.calledAt || 0, a.createdAt || 0)).slice(0, 300);
  if (!ch || ch.rows !== rows) govRowsCache.set(ck, { at: now(), rows });
  const out = { rows, mgr: req.mgr, all };
  if (all && !req.mgr) out.team = govOf().salesTeam().map((u) => ({ id: u.id, name: u.name }));
  if (req.mgr) {
    out.team = govOf().salesTeam().map((u) => ({ id: u.id, name: u.name }));
    out.desk = govOf().deskIds();
    out.alertTo = govOf().alertIds();
    out.watch = govOf().watchIds();
    out.people = db.users.filter((u) => u.active !== false && (u.role !== 'admin' || out.watch.includes(u.id))).map((u) => ({ id: u.id, name: u.name, phone: Boolean(u.phone) })).sort((a, b) => a.name.localeCompare(b.name));
    out.template = await soon('missed', govOf().templateInfo(), { name: govOf().TEMPLATE_NAME, status: '' });
    out.alertTemplate = { name: govOf().ALERT_NAME, status: await soon('alert', govOf().alertTemplateStatus(), '') };
    out.alerts = govOf().recentAlerts();
  }
  return out;
}));
router.get('/api/govcalls/:phone', h((req) => {
  const lead = govLead(req);
  const msgs = govOf().govMessages(lead, require('./store').messagesOf(lead.phone).filter((m) => !m.internal)).slice(-200).map((m) => ({ dir: m.dir, text: m.text || '', at: m.at, by: m.dir === 'out' ? (m.by === 'ai' ? 'Assistant' : HUMANS(m.by)) : '', status: m.status || '' }));
  const callsOf = govCalls(lead).slice(-50);
  return { ...govRow(lead), msgs, calls: callsOf, notes: (lead.notes || []).slice(-20) };
}));
function HUMANS(by) {
  if (!by) return '';
  if (String(by).startsWith('crm:')) return userById(String(by).slice(4))?.name || 'Sales';
  return require('./store').employee(by)?.name || 'Team';
}
// reply on WhatsApp from the Govianu number (the assistant stops for this chat)
router.post('/api/govcalls/:phone/reply', h(async (req) => {
  const lead = govLead(req);
  const text = String(req.body.text || '').trim();
  if (!text) throw err(400, 'Type a message');
  if (text.length > 3000) throw err(400, 'Message is too long');
  const engine = require('./engine');
  if (!govOf().isGov(lead)) throw err(400, 'They are now talking to our ' + (lead.brand === 'pmb' ? 'PartnerMyBusiness' : 'RentMySite') + ' number, so WhatsApp from there. Please call them instead.');
  if (!engine.windowOpen(lead)) throw err(400, 'They have not written in the last 24 hours, so WhatsApp only allows approved templates. Please call them instead.');
  await engine.hubSend(null, lead.phone, { text, by: 'crm:' + req.u.id });
  return govRow(lead);
}));
// let the assistant carry on (or stop it)
router.post('/api/govcalls/:phone/ai', h((req) => {
  const lead = govLead(req);
  lead.aiPaused = !req.body.on; lead.aiPausedManual = lead.aiPaused; // switched off by hand: stays off, even on the Sales person's day off
  lead.aiPausedAt = Date.now(); lead.aiPausedBy = lead.aiPaused ? 'crm:' + req.u.id : null;
  require('./store').logActivity(null, lead.aiPaused ? 'ai_paused' : 'ai_resumed', lead, `${req.u.name} ${lead.aiPaused ? 'stopped' : 'turned on'} the assistant for this chat`);
  require('./store').save();
  return govRow(lead);
}));
// spam / wrong number: no more WhatsApp, reminders or alerts for this caller (their Sales person or HR / admin; can be undone)
router.post('/api/govcalls/:phone/spam', h((req) => {
  const lead = govLead(req), on = req.body.on !== false, st = require('./store');
  Object.assign(lead, { spam: on, spamBy: on ? req.u.name : '', spamAt: on ? Date.now() : null });
  if (on) {
    Object.assign(lead, { aiPaused: true, aiPausedManual: true, aiPausedAt: Date.now(), aiPausedBy: 'crm:' + req.u.id });
    require('./engine').resolvePending(lead.phone, null, 'marked as spam');
  }
  lead.notes = [...(lead.notes || []), { at: Date.now(), by: req.u.name, text: on ? 'Marked as spam – no more WhatsApp or reminders' : 'Spam mark removed' }];
  st.logActivity(null, on ? 'gov_spam' : 'gov_unspam', lead, `${req.u.name} ${on ? 'marked this caller as spam' : 'removed the spam mark'}`);
  st.save();
  return govRow(lead);
}));
// HR / admin: who gets the missed calls (none ticked = the whole Sales team in turn)
router.post('/api/govcalls/desk', mgr, h((req) => ({ desk: govOf().setDesk(Array.isArray(req.body.ids) ? req.body.ids : []).map((u) => u.id), alertTo: Array.isArray(req.body.alert) ? govOf().setAlert(req.body.alert).map((u) => u.id) : govOf().alertIds() })));
// HR / admin: who is told when a missed call is reassigned (any team)
router.post('/api/govcalls/watch', mgr, h((req) => ({ watch: govOf().setWatch(Array.isArray(req.body.ids) ? req.body.ids : []) })));
// HR / admin: take callers off the list (test calls) – no alerts, not shown; their messages stay in the hub
router.post('/api/govcalls/remove', mgr, h((req) => {
  const phones = (Array.isArray(req.body.phones) ? req.body.phones : []).map(String);
  const st = require('./store'); let n = 0;
  for (const p of phones) {
    const lead = hubDb().leads[st.normPhone(p) || p];
    if (!lead || !govOf().everGov(lead)) continue;
    Object.assign(lead, { govRemoved: true, govRemovedBy: req.u.name, govRemovedAt: Date.now(), aiPaused: true, aiPausedManual: true });
    require('./engine').resolvePending(lead.phone, null, 'removed from the list');
    n++;
  }
  st.save();
  return { removed: n };
}));
// someone picked up a call to 8088: the people who assign are emailed (not a missed call – nothing to assign)
async function pickedUpMail(lead, name, c = {}) {
  const to = govOf().reachLeads().map((u) => u.email).filter(Boolean);
  if (!to.length) return 0;
  const talk = Number(c.talk) || 0, at = c.startedAt || Date.now();
  const text = [`Govianu call – picked up by ${name}`, `Caller: ${lead.name || 'not known'} (${phoneText(lead.phone)})`,
    `Called 8088 330 330: ${istWhen(at)} – answered by ${name}${talk ? ` (${talk >= 60 ? Math.floor(talk / 60) + ' min ' : ''}${talk % 60} s)` : ''}`,
    `Given to: ${lead.salesName || name} – ${lead.salesAssignedBy === 'picked up the call' ? 'picked up the call' : 'already theirs'} at ${istWhen(Date.now())}`,
    lead.aiSummary ? `About: ${lead.aiSummary}` : '', 'Status: they talked on the call – nothing to assign.'].filter(Boolean).join('\n');
  await deliver(to.join(', '), `Govianu call picked up by ${name}: ${lead.name || phoneText(lead.phone)}`, text + '\n\nDashboard: https://hub.govianu.com/crm');
  return to.length;
}
// the message to send to a WhatsApp group after giving a lead to someone (the format the team uses)
// one card format for all three (missed calls, re-approach, website enquiries): the WhatsApp group message and the email
function callCard(lead) {
  const f = reachFields(lead), miss = lead.govMissedAt;
  Object.assign(f, { source: 'MyOperator call (8088 330 330)', date: ddmmyy(miss || lead.salesAssignedAt || Date.now()),
    details: cut(lead.aiSummary, 300) || (miss ? 'Called 8088 330 330 and we missed the call.' : 'Called 8088 330 330.'),
    status: miss ? `Missed call ${istWhen(miss)} – please call them back` : 'Please call them.' });
  return cardText(f);
}
async function assignCardText(lead, u, by) {
  if (govOf().isReachPot(lead)) { try { const c = await reachCardOf(lead); if (c?.text) return noEmoji(c.text); } catch { /* the call card */ } }
  return noEmoji(callCard(lead));
}
// HR / admin: give the caller to someone else in Sales
router.post('/api/govcalls/:phone/assign', h(async (req) => {
  const lead = govLead(req);
  if (!req.mgr && !reachMgr(req.u)) throw err(403, 'HR, admin or the people who assign potentials only');
  const to = String(req.body.uid || '');
  if (!govOf().salesById(to)) throw err(400, 'Choose someone in the Sales team');
  await govOf().assign(lead, { to, by: req.u.name, byId: req.u.id, why: 'given by ' + req.u.name });
  if (govOf().isReachPot(lead)) await sendGroupCard(req.u, [lead]).catch((e) => console.error('[group card]', e.message));
  return { ...govRow(lead), card: await assignCardText(lead, govOf().salesById(to), req.u.name).catch(() => '') };
}));
// ── Potentials from re-approaches: their own list (not the missed calls). Sales sees the ones given to them; HR / admin and
// the people who look after them see all and give them to someone in Sales – until then they are with nobody.
const reachPotRows = (u, all) => withCalls(() => Object.values(hubDb().leads).filter((l) => govOf().isReachPot(l) && !l.govRemoved && !l.spam && !l.testNumber && !l.staffChat && (all || l.salesId === u.id))
  .map((l) => { const c = reachCalled(l); return { ...govRow(l), interest: l.reachInterest || '', context: l.reachContext || '', rating: l.rating || 0, enquiryAt: l.reachEnquiryAt || null, potAt: l.reachPotAt || l.salesAssignedAt || null, reachCalled: c, reminders: l.reachRemindFor === l.salesAssignedAt ? l.reachRemindN || 0 : 0 }; })
  .sort((a, b) => (b.potAt || 0) - (a.potAt || 0)));
const canReach = (req) => req.mgr || reachMgr(req.u);
// the lead card (the format the team uses in WhatsApp): sent when a potential is given to someone, and in the reminders
const ddmmyy = (ms) => new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '.');
const phoneText = (p) => (/^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : '+' + p);
const cut = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…'; };
const inMsgs = (lead) => require('./store').messagesOf(lead.phone).filter((m) => m.dir === 'in' && m.text);
// the AI's two paragraphs are kept on the lead and written again only when they wrote again or the summary changed
const cardKey = (lead) => [inMsgs(lead).length, lead.aiSummary || '', lead.reachContext || ''].join('|');
// note: what comes first in the status (a reminder says how long they have waited)
function reachFields(lead, note = '') {
  const u = userById(lead.salesId), row = require('./govreach').rowOf(lead.phone) || {};
  const codes = (row.projects || []).join(' / '), ins = inMsgs(lead), last = ins[ins.length - 1];
  const ai = lead.reachCardAi?.key === cardKey(lead) ? lead.reachCardAi : null;
  const status = ai?.status || `${last ? `Replied "${cut(last.text, 160)}". ` : ''}${lead.aiSummary || ''}`.trim() || 'Replied to our WhatsApp.';
  return { source: 'WhatsApp Web re-approach', name: cut(lead.name, 60) || 'Not given', mobile: phoneText(lead.phone), date: ddmmyy(lead.salesAssignedAt || lead.reachPotAt || Date.now()),
    project: cut(codes || lead.reachInterest, 80) || 'Not said yet', person: lead.salesId ? cut(`@${u?.name || lead.salesName || 'Sales'}${u?.designation ? ' ' + u.designation : ''}`, 80) : 'not assigned yet',
    details: cut(ai?.details || String(lead.reachContext || '').split('\n')[0], 300) || 'Enquired with us earlier.', status: cut([note, status].filter(Boolean).join(' '), 350) };
}
const cardText = (f) => [`Source: ${f.source}`, `Name: ${f.name}`, `Mobile Number: ${f.mobile}`, `Date: ${f.date}`, `Project: ${f.project}`, `Ass to: ${f.person}`, '', f.details, '', `Current status: ${f.status}`].join('\n');
const reachCard = (lead, note) => cardText(reachFields(lead, note));
// the card as it is sent: the AI writes the two paragraphs first (without it: the notes and the summary as they are)
async function reachCardOf(lead, note = '') {
  const key = cardKey(lead);
  if (lead.reachCardAi?.key !== key) {
    const timeline = require('./store').messagesOf(lead.phone).filter((m) => m.text && !m.internal).map((m) => ({ who: m.dir === 'in' ? 'CUSTOMER' : 'US', text: m.text }));
    const out = await require('./ai').leadCard({ lead, timeline }).catch(() => null);
    if (out?.details && out?.status) lead.reachCardAi = { key, details: out.details, status: out.status };
  }
  const fields = reachFields(lead, note);
  return { fields, text: cardText(fields) };
}
// WhatsApp to the people who look after the re-approach potentials (no email)
// (only those working today: on their day off – Sales: Tuesday – or leave they get nothing)
const workingToday = (u) => govOf().working(u, govOf().today());
const reachTell = async (text, phone, skip = [], card = null) => { const g = govOf(); let n = 0; const ps = g.reachLeads().filter((p) => p.phone && !skip.includes(p.id) && !skip.includes(p.name)), on = ps.filter(workingToday); for (const p of on.length ? on : ps) { await require('./engine').alertEmployee(g.asEmp(p), text, phone, { card }).catch((e) => console.error('[reachpots] alert', e.message)); n++; } return n; };
// a new potential came in: they are told on WhatsApp so they can give it to the right person
async function reachNewNotify(lead) {
  if (!govOf().reachLeads().some(workingToday)) { lead.reachHeldNew = true; return 0; } // everyone off today: sent the next working morning
  delete lead.reachHeldNew;
  const card = await reachCardOf(lead, 'New, please assign it to someone in Sales.');
  return reachTell(`🆕 New re-approach potential – please assign it to someone in Sales (dashboard → Re-approach potentials). Nobody has it until you do.\n\n${reachCard(lead)}\n\n${require('./govianu').leadLink(lead.phone)}`, lead.phone, [], card);
}
// a potential was given to someone: they get the card on WhatsApp (not the person it was given to – they get their own)
async function reachAssignedNotify(list, by = '') {
  if (!list.length) return 0;
  const who = list[0].salesName || 'Sales', skip = [list[0].salesId, by].filter(Boolean); // not the person it was given to, nor whoever gave it
  const card = list.length === 1 ? await reachCardOf(list[0]) : null;
  if (card) return reachTell(`📋 Re-approach lead given to ${who}${by ? ' by ' + by : ''}. You will be told if they do not call.\n\n${card.text}`, list[0].phone, skip, card);
  return reachTell(`📋 ${list.length} re-approach leads given to ${who}${by ? ' by ' + by : ''}: ${list.slice(0, 15).map((l) => l.name || phoneText(l.phone)).join(', ')}${list.length > 15 ? ' …' : ''}. You will be told about any they do not call.`, list[0].phone, skip);
}
// the person who assigned a lead gets the card on its own, to forward to their WhatsApp group. Line by line (a plain
// message) when their chat with the Govianu number is open; otherwise WhatsApp only allows the template, which joins the
// lines – then they reply anything to the Govianu number and the cards come again line by line.
const groupWindow = (p) => { const c = hubDb().leads[p]; return Boolean(c && c.govWindowUntil && c.govWindowUntil - now() > 5 * 60_000); };
async function groupCardText(p, lead) {
  const myop = require('./myop'), text = require('./plain').plain((await reachCardOf(lead)).text);
  const r = await myop.sendText(p, text, 'govianu');
  hubDb().messages.push({ id: 'gc' + now() + Math.random().toString(36).slice(2, 6), myopId: r?.messageId, phone: p, dir: 'out', by: 'system', internal: true, text, at: now(), status: 'queued', gov: true, via: 'Govianu number (lead card)' });
}
async function sendGroupCard(user, list) {
  const st = require('./store'), p = st.normPhone(user?.phone || '');
  if (!p || !list.length) return 0;
  if (groupWindow(p)) {
    let ok = 0;
    for (const l of list) { try { await groupCardText(p, l); ok++; } catch (e) { console.error('[group card]', e.message); } }
    if (ok === list.length) { st.save(); return ok; }
  }
  // the card template is approved: the card itself arrives line by line, nothing to reply to
  if (list.length === 1 && (await govOf().cardTemplateStatus().catch(() => '')) === 'approved') {
    const card = await reachCardOf(list[0]);
    if (await require('./engine').sendCard(p, user, card)) { st.save(); return 1; }
  }
  const pend = (st.db.settings.groupCards ||= {});
  pend[p] = [...new Set([...(pend[p] || []), ...list.map((l) => l.phone)])].slice(-30);
  st.save();
  const g = govOf();
  if (list.length === 1) await require('./engine').alertEmployee(g.asEmp(user), `📋 Lead card for the group – reply "ok" here to get it line by line, ready to forward:\n\n${reachCard(list[0])}`, list[0].phone).catch((e) => console.error('[group card]', e.message));
  else await require('./engine').alertEmployee(g.asEmp(user), `📋 ${list.length} lead cards for the group (${list.slice(0, 10).map((l) => l.name || phoneText(l.phone)).join(', ')}${list.length > 10 ? ' …' : ''}) – reply "ok" here to get them line by line, ready to forward.`, list[0].phone).catch((e) => console.error('[group card]', e.message));
  return 0;
}
// A report (10 am leave / late, 5 pm HR day) to a colleague's WhatsApp, line by line: as a plain message when their chat
// with the Govianu number is open (they wrote to it in the last 24 hours); otherwise WhatsApp allows only the template,
// which joins the lines – so the template says the report is ready, and the moment they reply anything, it comes line
// by line (kept for them until then, up to 2 days).
async function staffReport(u, title, text) {
  const st = require('./store'), p = st.normPhone(u?.phone || '');
  if (!p) return 'no phone';
  const myop = require('./myop'), plainText = require('./plain').plain(text);
  if (groupWindow(p)) {
    try {
      const r = await myop.sendText(p, plainText, 'govianu');
      hubDb().messages.push({ id: 'sr' + now() + Math.random().toString(36).slice(2, 6), myopId: r?.messageId, phone: p, dir: 'out', by: 'system', internal: true, text: plainText, at: now(), status: 'queued', gov: true, via: 'Govianu number (report)' });
      st.save(); return 'sent';
    } catch (e) { console.error('[staff report]', u.name, e.message); }
  }
  const pend = (st.db.settings.staffTexts ||= {});
  pend[p] = [...(pend[p] || []).filter((x) => x.title !== title && now() - x.at < 2 * 864e5), { title, text: plainText, at: now() }].slice(-5);
  st.save();
  // WhatsApp joins a template's lines, so only the notice goes now; the report itself comes line by line after "ok"
  await require('./engine').alertEmployee(govOf().asEmp(u), `${title} is ready – reply "ok" here to get it line by line.`, null, { noOpen: true }).catch((e) => console.error('[staff report]', u.name, e.message));
  return 'template';
}
async function flushStaffTexts(p) {
  const st = require('./store'), pend = st.db.settings.staffTexts || {}, list = (pend[p] || []).filter((x) => now() - x.at < 2 * 864e5);
  if (!list.length) return 0;
  delete pend[p]; st.save();
  const myop = require('./myop');
  for (const x of list) { try { const r = await myop.sendText(p, x.text, 'govianu'); hubDb().messages.push({ id: 'sr' + now() + Math.random().toString(36).slice(2, 6), myopId: r?.messageId, phone: p, dir: 'out', by: 'system', internal: true, text: x.text, at: now(), status: 'queued', gov: true, via: 'Govianu number (report)' }); } catch (e) { console.error('[staff report]', e.message); } }
  st.save();
  return list.length;
}
async function flushGroupCards(p) {
  const st = require('./store'), pend = st.db.settings.groupCards || {}, list = (pend[p] || []).map((x) => hubDb().leads[x]).filter(Boolean);
  if (!list.length) return 0;
  delete pend[p]; st.save();
  let n = 0;
  for (const l of list) { try { await groupCardText(p, l); n++; } catch (e) { console.error('[group card]', e.message); } }
  st.save();
  return n;
}
// called since it was given to this person? (a call out to them, or one of theirs someone answered; or marked by hand)
function reachCalled(lead) {
  if (!lead.salesId) return null;
  const since = lead.salesAssignedAt || 0;
  if ((lead.reachCalledAt || 0) >= since) return { at: lead.reachCalledAt, by: lead.reachCalledBy || '', manual: true };
  const c = govCalls(lead).find((x) => x.at >= since && (x.direction === 'outgoing' || x.status === 'bridged'));
  return c ? { at: c.at, by: c.who || '' } : null;
}
// not called yet: WhatsApp reminders to the person it was given to and to the people who look after them – first after
// REACH_REMIND_FIRST hours, then every REACH_REMIND_EVERY hours, 10:00–19:00 India time, up to REACH_REMIND_MAX times
const RR_FIRST = (Number(process.env.REACH_REMIND_FIRST) || 2) * 3_600_000, RR_EVERY = (Number(process.env.REACH_REMIND_EVERY) || 3) * 3_600_000, RR_MAX = Number(process.env.REACH_REMIND_MAX) || 6;
const agoText = (ms) => { const h = Math.floor(ms / 3_600_000); return h >= 48 ? Math.floor(h / 24) + ' days ago' : h >= 1 ? h + (h === 1 ? ' hour ago' : ' hours ago') : Math.max(1, Math.round(ms / 60_000)) + ' min ago'; };
async function reachRemindTick() {
  const g = govOf(), st = require('./store'), m = require('./crm-rules').minOf(now());
  if (m < 600 || m > 1140) return 0;
  const from = (st.db.settings.reachRemindFrom ||= now()); // only potentials given from when this started (not every old one at once)
  let n = 0;
  for (const l of Object.values(hubDb().leads)) {
    if (!g.isReachPot(l) || marks.muted(l.phone) || l.govRemoved || l.spam || l.testNumber || l.staffChat || l.optedOut || l.aiFlag === 'not_interested' || l.stage === 'lost') continue;
    // alerts held on a day off, sent now that they are back
    if (l.reachHeldNew && g.reachLeads().some(workingToday)) { await reachNewNotify(l); n++; }
    if (!l.salesId) continue; // not assigned yet
    const owner = g.salesById(l.salesId);
    if (l.reachHeldOwner && owner && workingToday(owner)) {
      delete l.reachHeldOwner; l.reachReleasedAt = now(); n++; // first reminder counted from now, not from the day off
      await require('./engine').alertEmployee(g.asEmp(owner), `🔥 Re-approach lead for you\n\n${reachCard(l)}\n\nPlease call them – the hub reminds you until you do.`, l.phone, { card: await reachCardOf(l) }).catch((e) => console.error('[reachpots] alert', e.message));
    }
    if (owner && !workingToday(owner)) continue; // the person who has it is off today (Sales: Tuesday): no reminders
    const since = l.salesAssignedAt || 0;
    if (since < from) continue;
    if (l.reachRemindFor !== since) Object.assign(l, { reachRemindFor: since, reachRemindN: 0, reachRemindAt: 0 });
    if (l.reachRemindN >= RR_MAX || now() < (l.reachRemindN ? l.reachRemindAt + RR_EVERY : Math.max(since, l.reachReleasedAt || 0) + RR_FIRST) || reachCalled(l)) continue;
    l.reachRemindN++; l.reachRemindAt = now(); n++;
    const u = g.salesById(l.salesId), card = await reachCardOf(l, `Not called yet, given ${agoText(now() - since)} (reminder ${l.reachRemindN}).`), who = u?.name || l.salesName || 'Sales';
    const people = [...new Map([...(u ? [u] : []), ...g.reachLeads()].map((x) => [x.id, x])).values()].filter(workingToday);
    for (const p of people) await require('./engine').alertEmployee(g.asEmp(p), `⚠️ Not called yet – ${p.id === l.salesId ? 'given to you' : 'given to ' + who} ${agoText(now() - since)} (reminder ${l.reachRemindN}). Please call them now.\n\n${reachCard(l)}`, l.phone, { card }).catch((e) => console.error('[reachpots] reminder', e.message));
  }
  if (n) st.save();
  return n;
}
router.post('/api/reachpots/:phone/called', h((req) => {
  const lead = govLead(req);
  if (!canReach(req) && lead.salesId !== req.u.id) throw err(403, 'Not yours');
  if (!lead.salesId) throw err(400, 'Assign it to someone first');
  const on = req.body.on !== false, st = require('./store');
  Object.assign(lead, { reachCalledAt: on ? Date.now() : 0, reachCalledBy: on ? req.u.name : '' });
  lead.notes = [...(lead.notes || []), { at: Date.now(), by: req.u.name, text: on ? 'Marked as called' : 'Called mark removed' }];
  st.save();
  return { ok: true };
}));
router.get('/api/reachpots', h((req) => {
  if (!canReach(req) && !isSales(req.u)) throw err(403, 'For the Sales team');
  const all = canReach(req), g = govOf();
  const out = { rows: reachPotRows(req.u, all), all, canGive: all, mgr: req.mgr, leads: g.reachLeadIds(), popup: req.mgr ? popupIds() : [] };
  if (all) out.health = g.alertHealth(g.reachLeads()); // are their WhatsApp alerts getting through?
  if (all) out.team = g.salesTeam().map((u) => ({ id: u.id, name: u.name }));
  if (req.mgr) out.people = db.users.filter((u) => u.active !== false && u.role !== 'admin').map((u) => ({ id: u.id, name: u.name, phone: Boolean(u.phone) })).sort((a, b) => a.name.localeCompare(b.name));
  if (all) { const m = reachMail(); out.mail = { at: REACH_MAIL_LABEL, to: m.to, lastSent: db.notices?.[today() + '|reachpots'] || db.settings.reachMailLast || null }; }
  return out;
}));
router.post('/api/reachpots/settings', mgr, h((req) => govOf().setReach({ leads: req.body.leads })));
router.post('/api/leadpopup', mgr, h((req) => { db.settings.leadPopup = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))].filter((id) => userById(id)); save(); return { ids: db.settings.leadPopup }; }));
// ── Website enquiries (lib/crm-webenq.js): the company website's forms → assigned to Sales like the re-approach potentials ──
const webenq = require('./crm-webenq');
// ── Holiday list 2027 (Karnataka, from HR): public holidays are office holidays (no late / absent marks, comp-off if
// worked); restricted holidays (RH) can be taken with approval – as Optional leave
const HOLIDAYS_2027 = [['2027-01-01', 'New Year’s Day'], ['2027-01-15', 'Makara Sankranti'], ['2027-01-26', 'Republic Day'], ['2027-04-07', 'Ugadi Festival'], ['2027-04-14', 'Dr. B. R. Ambedkar Jayanti'],
  ['2027-05-01', 'May Day / Labour Day'], ['2027-08-13', 'Varamahalakshmi Vrata'], ['2027-08-15', 'Independence Day'], ['2027-10-02', 'Gandhi Jayanti'], ['2027-10-09', 'Ayudha Pooja'], ['2027-10-10', 'Vijayadashami'],
  ['2027-10-28', 'Naraka Chaturdashi'], ['2027-10-30', 'Deepavali'], ['2027-11-01', 'Kannada Rajyotsava'], ['2027-12-25', 'Christmas']];
const RH_2027 = [['2027-03-06', 'Maha Shivaratri'], ['2027-03-10', 'Khutub-E-Ramzan'], ['2027-05-17', 'Bakrid'], ['2027-06-16', 'Last Day of Moharam'], ['2027-09-04', 'Varasiddhi Vinayaka Vrata']];
if (!db.settings.hol2027) {
  db.settings.holidays = [...new Set([...(db.settings.holidays || []), ...HOLIDAYS_2027.map((x) => x[0])])].sort();
  db.settings.holidayNames = { ...(db.settings.holidayNames || {}), ...Object.fromEntries(HOLIDAYS_2027) };
  db.settings.rh = [...(db.settings.rh || []).filter((x) => !RH_2027.some((y) => y[0] === x[0])), ...RH_2027];
  db.settings.hol2027 = Date.now(); save();
}
router.get('/api/holidays', h(() => {
  const names = db.settings.holidayNames || {};
  return { holidays: (db.settings.holidays || []).map((d) => ({ date: d, name: names[d] || 'Office holiday' })), rh: (db.settings.rh || []).map(([date, name]) => ({ date, name })) };
}));
webenq.init({ db, save: () => save(), now, uid, userById, jsonl: require('path').join(require('./store').DATA_DIR, 'site-enquiries.jsonl'),
  salesTeam: () => govOf().salesTeam(),
  assigners: () => { const all = govOf().reachLeads().filter((u) => u.phone), on = all.filter(workingToday); return on.length ? on : all; },
  alert: (u, text, phone) => require('./engine').alertEmployee(govOf().asEmp(u), text, phone),
  crmUrl: () => process.env.CRM_URL || 'https://hub.govianu.com/crm',
  // every logged call (MyOperator + Callyzer) by the last 10 digits of the number, read once per list
  callIndex: () => {
    const st = require('./store'), m = new Map();
    for (const l of [Object.values(hubDb().calls || {}), callyzer.list()]) for (const c of l) { const k = tail10(c.phone); if (k) (m.get(k) || m.set(k, []).get(k)).push(c); }
    return (phone) => (m.get(tail10(phone)) || []).map((c) => ({ at: c.startedAt || c.createdAt || 0, direction: c.direction, status: c.status, talk: c.talk || 0,
      who: c.agentName || st.employee(c.employeeId)?.name || c.empName || '' }));
  } });
router.get('/api/webenq', h((req) => {
  if (!canReach(req) && !isSales(req.u)) throw err(403, 'For the Sales team');
  const all = canReach(req), days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 60));
  return { rows: webenq.rows(req.u, all, days), all, canGive: all, days, statuses: webenq.STATUS, team: all ? govOf().salesTeam().map((u) => ({ id: u.id, name: u.name })) : undefined };
}));
router.post('/api/webenq/:id/assign', h((req) => { if (!canReach(req)) throw err(403, 'HR or admin only'); return webenq.assign(req.params.id, req.body.uid, req.u.name); }));
router.post('/api/webenq/:id/status', h((req) => { if (!canReach(req) && !isSales(req.u)) throw err(403, 'For the Sales team'); return webenq.setStatus(req.params.id, req.body.status, req.u, canReach(req)); }));
router.post('/api/webenq/:id/hide', h((req) => { if (!canReach(req)) throw err(403, 'HR or admin only'); return webenq.hide(req.params.id, req.body.on !== false); }));

// give every potential nobody has yet to one person (one WhatsApp alert for all of them, not one each)
router.post('/api/reachpots/giveall', h(async (req) => {
  if (!canReach(req)) throw err(403, 'HR or admin only');
  const g = govOf(), u = g.salesById(String(req.body.uid || ''));
  if (!u) throw err(400, 'Choose someone in the Sales team');
  const st = require('./store'), list = Object.values(hubDb().leads).filter((l) => g.isReachPot(l) && !l.govRemoved && !l.spam && !l.testNumber && !l.staffChat && !l.salesId && !marks.muted(l.phone));
  for (const l of list) {
    delete l.reachHeldNew;
    Object.assign(l, { salesId: u.id, salesName: u.name, salesAssignedAt: Date.now(), salesAssignedBy: req.u.name });
    l.notes = [...(l.notes || []), { at: Date.now(), by: req.u.name, text: `Re-approach potential given to ${u.name}` }];
    st.logActivity(null, 'assigned', l, `${req.u.name} gave this re-approach potential to ${u.name}`);
  }
  st.save();
  await reachAssignedNotify(list, req.u.name).catch((e) => console.error('[reachpots] alert', e.message));
  await sendGroupCard(req.u, list).catch((e) => console.error('[group card]', e.message));
  if (list.length) await require('./engine').alertEmployee(g.asEmp(u), `🔥 ${list.length} re-approach potential${list.length === 1 ? ' was' : 's were'} given to you by ${req.u.name}. They enquired earlier, replied to our WhatsApp and look interested – open the dashboard (My calls → Re-approach potentials), read each chat and call them.\n${process.env.CRM_URL || 'https://hub.govianu.com/crm'}`, list[0].phone).catch((e) => console.error('[reachpots] alert', e.message));
  return { given: list.length, to: u.name };
}));
// the daily summary on WhatsApp (no email): who responded, new potentials, who is not called yet – to the people who look after them
const REACH_MAIL_AT = (() => { const m = String(process.env.REACH_MAIL_AT || '19:00').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : 1140; })();
const REACH_MAIL_LABEL = `${String(Math.floor(REACH_MAIL_AT / 60)).padStart(2, '0')}:${String(REACH_MAIL_AT % 60).padStart(2, '0')}`;
function reachMail(date = today()) {
  const g = govOf(), hdb = hubDb(), start = Date.parse(date + 'T00:00:00+05:30'), end = start + 86_400_000;
  const to = g.reachLeads().filter((u) => u.phone).map((u) => u.name);
  const reach = Object.values(hdb.leads).filter((l) => l.govReach && !l.testNumber && !l.staffChat && !l.spam && !l.govRemoved);
  const reachSet = new Set(reach.map((l) => l.phone));
  const ins = hdb.messages.filter((m) => m.dir === 'in' && reachSet.has(m.phone));
  const repliedEver = new Set(ins.map((m) => m.phone)), repliedToday = new Set(ins.filter((m) => m.at >= start && m.at < end).map((m) => m.phone));
  const rows = reachPotRows(null, true).filter((r) => !r.mark), newToday = rows.filter((r) => r.potAt >= start && r.potAt < end), blank = rows.filter((r) => !r.salesId), notCalled = rows.filter((r) => r.salesId && !r.reachCalled);
  const who = (r) => `${r.name || phoneText(r.phone)} (${r.salesId ? 'given to ' + r.salesName : 'not assigned yet'})`;
  const text = [`📊 Re-approach – ${longDay(date)}`,
    `Today: ${repliedToday.size} responded · ${newToday.length} new potential${newToday.length === 1 ? '' : 's'}${newToday.length ? ': ' + newToday.slice(0, 8).map(who).join(', ') + (newToday.length > 8 ? ' …' : '') : ''}`,
    `Not assigned yet: ${blank.length}${blank.length ? ' – ' + blank.slice(0, 10).map((r) => r.name || phoneText(r.phone)).join(', ') + (blank.length > 10 ? ' …' : '') + ' – please assign them' : ''}`,
    `Not called yet: ${notCalled.length}${notCalled.length ? ' – ' + notCalled.slice(0, 10).map(who).join(', ') + (notCalled.length > 10 ? ' …' : '') : ''}`,
    `So far: ${reach.length} messaged · ${repliedEver.size} responded · ${rows.length} potential${rows.length === 1 ? '' : 's'}`,
    `Dashboard: ${process.env.CRM_URL || 'https://hub.govianu.com/crm'}`].join('\n');
  return { date, to, text, responded: repliedToday.size, potentials: rows.length, newToday: newToday.length, notAssigned: blank.length, notCalled: notCalled.length };
}
async function sendReachMail(date = today()) {
  const r = reachMail(date);
  if (!r.to.length) throw err(400, 'Nobody to message – tick who looks after the re-approach potentials (they need a WhatsApp number in their profile)');
  await reachTell(r.text);
  db.settings.reachMailLast = Date.now(); save();
  return { ...r, sentAt: Date.now() };
}
router.get('/api/reachpots/mail', h((req) => { if (!canReach(req)) throw err(403, 'HR or admin only'); return reachMail(String(req.query.date || today())); }));
router.post('/api/reachpots/mail', h(async (req) => { if (!canReach(req)) throw err(403, 'HR or admin only'); return sendReachMail(); }));
let reachMailTimer = null;
function startReachMail() {
  setTimeout(() => { try { const n = govOf().reachBlankOnce(); if (n) console.log(`[reachpots] ${n} back to not assigned`); } catch (e) { console.error('[reachpots]', e.message); } }, 20_000).unref?.();
  if (reachMailTimer || String(process.env.REACH_MAIL || 'on').toLowerCase() === 'off') return;
  let lastRemind = 0;
  reachMailTimer = setInterval(() => {
    if (now() - lastRemind >= 5 * 60_000) { lastRemind = now(); reachRemindTick().catch((e) => console.error('[reachpots remind]', e.message)); }
    const d = today();
    if (require('./crm-rules').minOf(now()) < REACH_MAIL_AT || db.notices?.[`${d}|reachpots`]) return;
    if (!govOf().reachLeads().some((u) => u.phone && workingToday(u))) return; // all off today (Sales: Tuesday): no summary
    db.notices ||= {}; db.notices[`${d}|reachpots`] = now(); save(); // once, even if the send fails
    sendReachMail(d).catch((e) => console.error('[reachpots mail]', e.message));
  }, 60_000);
  reachMailTimer.unref?.();
}
// ── Re-approach (enquiries of the last months, lib/govreach.js): HR / admin start, pause and watch it ──
const reachOf = () => require('./govreach');
router.get('/api/govreach', mgr, h(async () => ({ ...reachOf().stats(), templateStatus: await soon('reach', reachOf().templateStatus(), 'checking…'), templates: await soon('reachAll', reachOf().templateStatuses(), {}), team: govOf().salesTeam().map((u) => ({ id: u.id, name: u.name })) })));
router.post('/api/govreach/import', mgr, h(async () => { try { const r = await reachOf().importLeads(); reachOf().syncSheet().catch(() => {}); return { ...r, ...reachOf().stats() }; } catch (e) { throw err(400, e.message); } }));
router.post('/api/govreach/template', mgr, h(async () => { try { return await reachOf().createTemplate(); } catch (e) { throw err(400, e.message); } }));
router.post('/api/govreach/run', mgr, h((req) => reachOf().setOn(Boolean(req.body.on), Number(req.body.perDay) || 0, req.body.numbers)));
const reachAdmin = (req, res, next) => (req.u.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' }));
router.post('/api/govreach/numbers', reachAdmin, h(async (req) => { try { const r = await reachOf().addNumber(req.body || {}, req.u.name); return { ...r, ...reachOf().stats() }; } catch (e) { throw err(400, e.message); } }));
router.delete('/api/govreach/numbers/:n', reachAdmin, h((req) => { try { reachOf().removeNumber(req.params.n); return reachOf().stats(); } catch (e) { throw err(400, e.message); } }));
router.post('/api/govreach/test', mgr, h((req) => { try { return { ...reachOf().makeTest(String(req.body.phone || ''), req.u.name), ...reachOf().stats() }; } catch (e) { throw err(400, e.message); } }));
router.post('/api/govreach/bring-back', mgr, h((req) => { try { return { ...reachOf().bringBack(String(req.body.phone || ''), req.u.name), ...reachOf().stats() }; } catch (e) { throw err(400, e.message); } }));
router.post('/api/govreach/ai-on', mgr, h((req) => ({ turnedOn: reachOf().aiOnAll(req.u.name), ...reachOf().stats() })));
// ── Labour network (lib/labour.js): workers from the labour sheet are messaged; good ones go to the site teams ──
const labourOf = () => require('./labour');
const LABOUR_DEPTS = ['architecture', 'siteeng'];
const labourTeam = () => db.users.filter((u) => u.active !== false && (u.departments || []).some((k) => LABOUR_DEPTS.includes(k)));
const labourSees = (u) => isManager(u) || labourTeam().some((x) => x.id === u.id);
const labourOk = (req, res, next) => (labourSees(req.u) ? next() : res.status(403).json({ error: 'Architecture, Site Engineer, HR or admin only' }));
const labourWho = () => { const ids = labourOf().stats().settings.notify || []; const picked = ids.map(userById).filter((u) => u && u.active !== false); return picked.length ? picked : admins(); };
const labourText = (x) => [`${x.name || 'Name not given'} – ${x.trade}${x.score ? ` (rated ${x.score}/5 by the assistant)` : ''}`, `Phone: ${phoneText(x.phone)}`,
  ...[['Experience', x.details.experience], ['Team', x.details.team], ['Rate', x.details.rate || x.rate], ['Area', x.details.area || x.area], ['Can start', x.details.start], ['Past work', x.details.projects]].filter((f) => f[1]).map((f) => `${f[0]}: ${f[1]}`),
  x.verdict ? `\n${x.verdict}` : '', `From the "${x.tab}" tab of the labour sheet.`].filter(Boolean).join('\n');
labourOf().setHooks({ good: async (r) => {
  const x = labourOf().view(r), text = labourText(x), title = `Good worker – ${x.name || phoneText(x.phone)} (${x.trade})`;
  const mailTo = labourWho().map((u) => u.email).filter(Boolean);
  if (mailTo.length) await deliver(mailTo.join(', '), `Labour network: ${title}`, `The WhatsApp assistant found a worker who wants to work with us and looks good.\n\n${text}\n\nArchitecture / site team: please call them and follow up.\nThe whole chat: Govianu dashboard → Department → Labour network (admin: Interviews → Labour network).\nhttps://hub.govianu.com/crm`).catch((e) => console.error('[labour mail]', e.message));
  db.alertInbox ||= {};
  for (const u of new Map([...labourWho(), ...labourTeam()].map((u) => [u.id, u])).values()) { db.alertInbox[u.id] = [...(db.alertInbox[u.id] || []).filter((y) => now() - y.at < 3 * 864e5), { id: 'lab-' + r.phone, at: now(), kind: 'labour', title, text: text + '\n\nPlease call them and follow up (Department → Labour network).' }].slice(-30); if (myAlerts(u).length) popPush(u, title); }
  save();
} });
const labourErr = (fn) => h(async (req) => { try { return await fn(req); } catch (e) { throw e.status ? e : err(400, e.message); } });
router.get('/api/labour', labourOk, labourErr(async (req) => {
  const mgrView = isManager(req.u), st = labourOf().stats();
  return { manager: mgrView, ...(mgrView ? { ...st, templateStatus: await soon('labourTpl', labourOf().templateStatus(), 'checking…'), people: db.users.filter((u) => u.active !== false).map((u) => ({ id: u.id, name: u.name, email: Boolean(u.email) })), team: labourTeam().map((u) => u.name) } : { counts: st.counts }), rows: labourOf().list({ all: mgrView || req.query.all === '1' }) };
}));
router.post('/api/labour/link', mgr, labourErr(async (req) => ({ import: await labourOf().link(String(req.body.link || '')), ...labourOf().stats() })));
router.post('/api/labour/import', mgr, labourErr(async () => ({ import: await labourOf().importRows(), ...labourOf().stats() })));
router.post('/api/labour/settings', mgr, labourErr((req) => labourOf().setSettings(req.body || {})));
router.post('/api/labour/template', mgr, labourErr(() => labourOf().createTemplate()));
router.post('/api/labour/run', mgr, labourErr((req) => labourOf().setOn(Boolean(req.body.on))));
router.get('/api/labour/chat/:phone', labourOk, labourErr((req) => { const r = labourOf().row(req.params.phone); if (!r) throw err(404, 'Not in the labour list'); return labourOf().view(r, { chat: true }); }));
router.post('/api/labour/reply', labourOk, labourErr((req) => labourOf().reply(String(req.body.phone || ''), String(req.body.text || ''), req.u.id)));
router.post('/api/labour/ai', labourOk, labourErr((req) => labourOf().setAi(String(req.body.phone || ''), Boolean(req.body.on))));
router.post('/api/labour/followed', labourOk, labourErr((req) => labourOf().followed(String(req.body.phone || ''), req.u.name)));
// what the assistant knows about our projects (HR / admin edit it; empty = the default file)
router.get('/api/govknowledge', mgr, h(() => { const ai = require('./ai'); return { text: ai.projectKnowledge(), own: Boolean(String(require('./store').db.settings.govKnowledge || '').trim()) }; }));
router.post('/api/govknowledge', mgr, h((req) => { const st = require('./store'); st.db.settings.govKnowledge = String(req.body.text || '').slice(0, 60000); st.save(); return { ok: true, text: require('./ai').projectKnowledge() }; }));
router.post('/api/govreach/sync', mgr, h(async () => { try { await reachOf().syncSheet(); return reachOf().stats(); } catch (e) { throw err(400, e.message); } }));
// HR / admin: make the WhatsApp template the first message uses (Meta approves it, usually within minutes)
router.post('/api/govcalls/alert-template', mgr, h(async () => { try { return await govOf().createAlertTemplate(); } catch (e) { throw err(400, e.message); } }));
router.post('/api/govcalls/template', mgr, h(async () => {
  try { return await govOf().createTemplate(); } catch (e) { throw err(400, e.message); }
}));

// Google Sheet: status, and "Sync now" for HR / admin
const sheetLib = require('./crm-sheet');
router.get('/api/sheet', h((req) => ({ ...sheet.state(), keySet: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_FILE && fs.existsSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE)), tab: sheet.TAB, url: sheetUrl(), connected: Boolean(sheetId()), auto: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_FILE), shareWith: req.mgr ? sheetLib.serviceEmail() : undefined, tabs: req.mgr ? db.sheetRows?.tabs || [] : undefined, scannedAt: db.sheetRows?.at || null })));
// HR / admin connects the sheet by pasting its link
router.post('/api/sheet/connect', mgr, h(async (req) => {
  const id = sheetLib.sheetIdFrom(req.body.link);
  if (!id) throw err(400, 'Paste the link of the Google Sheet (it looks like docs.google.com/spreadsheets/d/…)');
  db.settings ||= {};
  if (db.settings.sheetId !== id) { db.settings.sheetId = id; db.sheetRows = null; db.sheetSync = null; }
  db.settings.sheetBy = req.u.name; db.settings.sheetAt = now(); save();
  return { ...(await sheet.sync()), url: sheetUrl() };
}));
// The rows of the sheet that carry this person's name, as they are in the sheet (grouped by tab in the dashboard)
router.get('/api/sheet/rows', h((req) => {
  const u = userById(whoFor(req));
  if (!u) throw err(404, 'Not found');
  return { user: { id: u.id, name: u.name, sheetName: u.sheetName || '' }, at: db.sheetRows?.at || null, connected: Boolean(sheetId()), url: sheetUrl(), rows: db.sheetRows?.byUser?.[u.id] || [],
    edits: (db.sheetEdits || []).filter((e) => e.uid === u.id).slice(0, 30) };
}));
router.put('/api/sheet/rows', h(async (req) => {
  const u = userById(req.mgr && req.body.uid ? req.body.uid : req.u.id);
  if (!u) throw err(404, 'Not found');
  if (!Array.isArray(req.body.values)) throw err(400, 'Nothing to save');
  return sheet.editRow(u, req.u, req.mgr, String(req.body.tab || ''), Number(req.body.row), req.body.values.slice(0, 52));
}));
// HR: how much of the sheet belongs to each person, and every change made from the dashboard
router.get('/api/sheet/team', mgr, h(() => {
  const by = db.sheetRows?.byUser || {};
  const people = db.users.filter((u) => u.active !== false).map((u) => {
    const rows = by[u.id] || [], tabs = {};
    for (const r of rows) tabs[r.tab] = (tabs[r.tab] || 0) + 1;
    return { id: u.id, name: u.name, sheetName: u.sheetName || '', departments: deptsOf(u).map((k) => DEPT[k].name), rows: rows.length, tabs };
  }).sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  const waiting = (db.expected || []).map((x) => {
    const rows = by['x:' + x.id] || [], tabs = {};
    for (const r of rows) tabs[r.tab] = (tabs[r.tab] || 0) + 1;
    return { id: x.id, name: x.name, sheetName: x.sheetName || '', departments: (x.departments || []).map((k) => DEPT[k]?.name).filter(Boolean), rows: rows.length, tabs };
  }).sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  return { at: db.sheetRows?.at || null, tabs: db.sheetRows?.tabs || [], people, waiting, edits: (db.sheetEdits || []).slice(0, 100).map((e) => ({ ...e, whose: userById(e.uid)?.name || '' })) };
}));
router.post('/api/sheet/sync', mgr, h(async () => {
  const projects = await importFromSheet().catch((e) => ({ error: e.message }));
  return { ...(await sheet.sync()), projects };
}));

// ───────── Leads data: the whole Govianu leads workbook (every tab), read-only, for HR / admin and Sales
const leadsData = require('./crm-leadsdata').create({ DATA_DIR, db, save, now, remote: (args) => require('./sheet-jobs').run('leads', args) });
const ldOk = () => {}; // everyone signed in sees All leads
const ownLeads = require('./crm-ownleads').create({ DATA_DIR });
const sheetJobs = require('./sheet-jobs');
const teamLeads = require('./crm-teamleads').create({ allOf: (uid) => ownLeads.get(uid, require('./store').db.leadBook?.[uid]?.sheetId), leadsData, db, save, users: () => db.users, potOf: (uid) => require('./store').db.leadBook?.[uid]?.potRows || null, hidden: (r, head) => rowMark(r, head).mark === 'delete' });
// the mobile numbers of a row of the leads sheet, and its mark (For review / deleted)
const numCols = new WeakMap();
const numCol = (head) => { if (!numCols.has(head)) numCols.set(head, head.findIndex((h) => /number|mobile|phone|contact\s*no|^no\s*:?$/i.test(String(h).trim()) && !/lead\s*id|alternate|\balt\b/i.test(h))); return numCols.get(head); };
const rowPhones = (r, head) => { const c = numCol(head); return c >= 0 ? require('./crm-sheetsync').phones10(r[c]) : []; };
const rowMark = (r, head) => {
  const book = hubDb().settings.leadMarks; if (!book) return { mark: '' };
  for (const p of rowPhones(r, head)) if (book[p]) return { mark: book[p].m, by: book[p].by };
  return { mark: '' };
};
const withMarks = (rows) => rows.map(([r, head]) => ({ phones: rowPhones(r, head), ...rowMark(r, head) }));
// individual Sales sheets → the project-wise sheet (Enquiry tab) → the CRM; preview until an admin presses Start
// (the reading and writing happens in a separate process, lib/sheet-worker.js, which gets only the settings it needs)
// the team's calls on the CRM → the All Leads tab; a problem here never holds up the sheets
const callRows = () => {
  try { const ids = new Set(teamLeads.team().map((m) => m.id)); return require('./crm-callrows').rows({ team: db.users.filter((u) => ids.has(u.id)), from: sheetSync.allStatus().from }); }
  catch (e) { console.error('[sheet sync] calls', e.message); return []; }
};
const syncRemote = (fn, params) => sheetJobs.run('sheetsync', () => ({
  DATA_DIR, fn, params,
  settings: { leadsSheetId: db.settings.leadsSheetId, sheetSync: db.settings.sheetSync || {}, teamLeads: db.settings.teamLeads || {} },
  users: db.users.map(({ id, name, sheetName, departments, active, role, email }) => ({ id, name, sheetName, departments, active, role, email })),
  leadBook: Object.fromEntries(Object.entries(require('./store').db.leadBook || {}).map(([k, b]) => [k, { sheetId: b.sheetId, file: b.file }])),
  calls: ['run', 'fillAll', 'startWriting', 'addOlder'].includes(fn) ? callRows() : [],
}), (to, subject, text) => { Promise.resolve(mailer(to, subject, text)).catch((e) => console.error('[sheet sync] mail', e.message)); });
const sheetSync = require('./crm-sheetsync').create({ remote: syncRemote, calls: () => callRows(), onAllLeads: ownLeads.put, DATA_DIR, db, save, now, leadsData, teamLeads, users: () => db.users, leadBook: () => require('./store').db.leadBook, mail: (to, subject, text) => mailer(to, subject, text) });
const adminOnly = (req) => { if (req.u.role !== 'admin') throw err(403, 'Admins only'); };
router.get('/api/sheetsync', mgr, h(() => sheetSync.status()));
// long work: the answer comes after 25 seconds at the latest (a browser waiting longer gets a proxy error); it carries on by itself
const LATE = Symbol('late');
const inTime = async (p, ms = 25_000) => { p.catch(() => {}); let t; const r = await Promise.race([p, new Promise((x) => { t = setTimeout(() => x(LATE), ms); })]); clearTimeout(t); return r; };
const still = { still: true };
router.post('/api/sheetsync/preview', mgr, h(async (req) => { const r = await inTime(sheetSync.run({ write: false, by: req.u.name })); return { ...sheetSync.status(), ...(r === LATE ? still : {}) }; }));
router.post('/api/sheetsync/now', mgr, h(async (req) => { adminOnly(req); const r = await inTime(sheetSync.run({ by: req.u.name })); return { ...sheetSync.status(), ...(r === LATE ? still : {}) }; }));
router.post('/api/sheetsync/start', mgr, h(async (req) => { adminOnly(req); const r = await inTime(sheetSync.startWriting(req.u.name)); return r === LATE ? { ...sheetSync.status(), ...still } : r; }));
router.post('/api/sheetsync/tabs', mgr, h((req) => { adminOnly(req); return sheetSync.setTabs(req.body?.text, req.u.name); }));
router.post('/api/sheetsync/people', mgr, h((req) => { adminOnly(req); return sheetSync.setPeople(req.body?.ids, req.u.name); }));
router.post('/api/sheetsync/projects', mgr, h((req) => { adminOnly(req); return sheetSync.setProjSheets(req.body?.text, req.u.name); }));
router.post('/api/sheetsync/projects/on', mgr, h((req) => { adminOnly(req); return sheetSync.projOn(true, req.u.name); }));
router.post('/api/sheetsync/projects/off', mgr, h((req) => sheetSync.projOn(false, req.u.name)));
router.get('/api/sheetsync/runs', mgr, h(() => sheetSync.runs()));
router.post('/api/sheetsync/undo', mgr, h(async (req) => { adminOnly(req); const r = await inTime(sheetSync.undo(req.body?.when, req.u.name)); return r === LATE ? still : r; }));
router.post('/api/sheetsync/stop', mgr, h((req) => sheetSync.stop(req.u.name)));
router.post('/api/sheetsync/older', mgr, h(async (req) => { adminOnly(req); const r = await inTime(sheetSync.addOlder(req.u.name, req.body?.count)); return { ...sheetSync.status(), ...(r === LATE ? still : {}) }; }));
const teamSees = (req) => Boolean(req.mgr || teamLeads.live()); // until it is switched live only HR / admin see it (preview)
router.get('/api/leadsdata', h((req) => { ldOk(req); return { ...leadsData.summary(), team: { show: teamSees(req), live: teamLeads.live(), preview: Boolean(req.mgr && !teamLeads.live()), admin: req.u.role === 'admin' } }; }));
router.get('/api/leadsdata/tab', h((req) => {
  ldOk(req);
  const title = String(req.query.title || ''), on = teamSees(req);
  const project = on ? String(req.query.project || '') : '';
  const byProject = teamLeads.projectFilter(title, project);
  const out = leadsData.page(title, { q: req.query.q, page: req.query.page, per: req.query.per, filter: (r, head) => (!byProject || byProject(r, head)) && rowMark(r, head).mark !== 'delete' });
  Object.assign(out, { marks: withMarks(out.rows.map((r) => [r, out.head])), canMark: Boolean(req.mgr) && numCol(out.head) >= 0 });
  if (req.mgr && title === 'All Leads') out.fill = { ...sheetSync.allStatus(), admin: req.u.role === 'admin' };
  return on ? { ...out, projects: teamLeads.projectOptions(title), project } : out;
}));
// Team Wise Leads: the Sales team (from the dashboard), then one person's All leads / Potential leads / Site visits
const teamOk = (req) => { if (!teamSees(req)) throw err(403, 'Team Wise Leads is not switched on yet'); };
router.get('/api/teamleads', h((req) => { teamOk(req); return { live: teamLeads.live(), members: teamLeads.members(), at: leadsData.at() || null }; }));
router.get('/api/teamleads/data-check', mgr, h(() => teamLeads.check()));
router.post('/api/teamleads/mapping', mgr, h((req) => teamLeads.setMapping(req.body || {}, req.u.name)));
router.post('/api/teamleads/approve', mgr, h((req) => teamLeads.approve(req.u.name)));
router.post('/api/teamleads/live', mgr, h((req) => { if (req.u.role !== 'admin') throw err(403, 'Admins only'); return teamLeads.setLive(req.body.on !== false, req.u.name); }));
// the sheets the automatic two-way sync would connect (for approval – nothing is connected or written yet)
router.get('/api/teamleads/sync-plan', mgr, h(() => {
  const lb = require('./crm-leadbook');
  return {
    workbook: { url: leadsData.summary().url, tabs: leadsData.summary().tabs.map((t) => ({ title: t.title, group: t.group, rows: t.total })) },
    people: teamLeads.team().map((m) => { const i = lb.info(m.id); return { name: m.name, linked: i.linked, source: i.source, sheetUrl: i.sheetUrl, file: i.file, tabs: i.tabs || [], error: i.error || '' }; }),
  };
}));
router.get('/api/teamleads/:uid', h((req) => {
  teamOk(req);
  const out = teamLeads.member(String(req.params.uid), String(req.query.kind || 'all'), { q: req.query.q, page: req.query.page, per: req.query.per });
  return { ...out, marks: withMarks(out.full.map((x) => [x.row, x.head])), canMark: Boolean(req.mgr || (isSales(req.u) && req.u.id === String(req.params.uid))) };
}));
// For review / Delete on any lead, by its number(s): while marked nobody gets an alert or reminder about it.
// HR / admin: every lead. Sales: the ones given to them or on their own lists. The re-approach people: those potentials.
const mayMark = (req, phone) => {
  if (req.mgr) return true;
  const ten = marks.ten(phone), lead = hubDb().leads[require('./store').normPhone(ten)];
  if (marks.get(ten)?.byId === req.u.id) return true;
  if (lead && (lead.salesId === req.u.id || reachSees(req.u, lead))) return true;
  return isSales(req.u) && teamLeads.owns(req.u.id, ten);
};
router.post('/api/leadmark', h((req) => {
  const phones = [...new Set((Array.isArray(req.body.phones) ? req.body.phones : [req.body.phone]).map(marks.ten).filter(Boolean))].slice(0, 5), m = String(req.body.mark || '');
  if (!phones.length) throw err(400, 'This lead has no mobile number');
  if (!phones.every((p) => mayMark(req, p))) throw err(403, 'This lead is with someone else in Sales');
  for (const p of phones) if (m) marks.set(p, m, { by: req.u.name, byId: req.u.id, name: String(req.body.name || '').slice(0, 80) }); else marks.clear(p, req.u.name);
  return { ok: true, mark: m };
}));
router.get('/api/leadmarks', h((req) => ({ rows: marks.list().filter((x) => mayMark(req, x.phone)).slice(0, 500).map(({ byId, ...x }) => x) })));
router.post('/api/allleads/fill', mgr, h(async (req) => {
  adminOnly(req);
  const all = sheetSync.fillAll(req.u.name).then(async (out) => { await leadsData.sync({ fresh: true }).catch(() => {}); return out; });
  let out;
  try { out = await inTime(all); } catch (e) { throw err(400, e.message); }
  return out === LATE ? still : out;
}));
router.post('/api/leadsdata/sync', mgr, h(async (req) => { ldOk(req); try { const r = await inTime(leadsData.sync()); return r === LATE ? { ...leadsData.summary(), ...still } : r; } catch (e) { const code = e.response?.status || e.code; throw err(400, code === 403 || code === 404 ? `The dashboard can’t open this sheet yet. In Google Sheets press Share and add ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer, then press Sync now.` : e.message); } }));
router.post('/api/leadsdata/link', mgr, h(async (req) => { leadsData.link(req.body.link); const r = await inTime(leadsData.sync().catch(() => leadsData.summary())); return r === LATE ? { ...leadsData.summary(), ...still } : r; }));

// ───────── End-of-day report: one email for the whole office – each team's DPRs summed up in 2-3 lines (AI), one line
// for each person, and each Sales person's calls and potential leads – from info@govianu.com (CRM_EOD_FROM) to support with Mahesh in copy. Goes at CRM_EOD_AT (21:00 India time) on any day
// someone in Sales worked; HR / admin can preview it or send it again from Sales calls.
const EOD_AT = (() => { const m = String(process.env.CRM_EOD_AT || '21:00').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : 1170; })();
const mins = (sec) => { const m = Math.round((sec || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
// one email for the whole office: every team, and every person in it
const EOD_FROM = process.env.CRM_EOD_FROM || 'info@govianu.com';
async function eodReport(date = today()) {
  const staff = db.users.filter((u) => u.active !== false && u.role !== 'admin');
  const projName = (d, i) => (db.depts[d.dept]?.projects || []).find((x) => x.id === i.projectId)?.name;
  // each person once, under their first team (HR without a team goes under HR)
  const teamKey = (u) => deptsOf(u)[0] || (u.role === 'hr' ? 'hrop' : '');
  const order = DEPARTMENTS.map((d) => d.key);
  const teams = new Map();
  for (const u of staff) { const k = teamKey(u) || 'other'; if (!teams.has(k)) teams.set(k, []); teams.get(k).push(u); }
  const keys = [...teams.keys()].sort((x, y) => (order.indexOf(x) < 0 ? 99 : order.indexOf(x)) - (order.indexOf(y) < 0 ? 99 : order.indexOf(y)));
  const person = (u) => {
    const a = db.attendance.find((x) => x.uid === u.id && x.date === date), leave = onLeave(u.id, date);
    let c = null; if (isSales(u)) { try { c = calls.summary(u, date); } catch { /* no calls */ } }
    return { u, present: Boolean(a?.in), leave, c, dprs: db.dprs.filter((x) => x.uid === u.id && x.date === date) };
  };
  const all = keys.map((k) => ({ k, name: DEPT[k]?.name || 'Others', people: teams.get(k).map(person).sort((x, y) => (y.c?.totals.calls || 0) - (x.c?.totals.calls || 0) || x.u.name.localeCompare(y.u.name)) }));
  // the day's DPRs, team by team -> 2-3 lines each (AI); without the AI, the first lines of the DPRs
  const dprText = (d) => [String(d.summary || '').trim(), ...(d.items || []).map((i) => (projName(d, i) ? projName(d, i) + ': ' : '') + i.text)].filter(Boolean).join('; ');
  const withDprs = all.map((t) => ({ team: t.name, dprs: t.people.flatMap((p) => p.dprs.map((d) => ({ by: p.u.name, text: dprText(d) }))).filter((x) => x.text) })).filter((t) => t.dprs.length);
  const ai = await require('./ai').summariseDprs(withDprs).catch(() => null);
  const summaryOf = (name) => {
    const t = withDprs.find((x) => x.team === name);
    if (!t) return '';
    if (ai?.teams?.[name]) return ai.teams[name];
    return t.dprs.slice(0, 3).map((x) => x.text.split(/\n|; /)[0].slice(0, 160)).join('\n');
  };
  const everyone = all.flatMap((t) => t.people), cnt = (f) => everyone.filter(f).length;
  const sales = everyone.filter((p) => p.c), st = (k) => sales.reduce((n, p) => n + (p.c.totals[k] || 0), 0);
  const missedIds = new Set(), openIds = new Set();
  for (const p of sales) for (const c of p.c.calls) if (c.part === 'missed') { missedIds.add(c.id); if (!c.calledBack) openIds.add(c.id); }
  const longD = new Date(date + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const L = [];
  L.push('GOVIANU – END OF DAY REPORT', longD, '');
  // messages sent, as each Sales person wrote it in their DPR ("sent 25 WhatsApp messages", "msgs: 30")
  const msgsOf = (p) => {
    if (!p.dprs.length) return null;
    const v = ai?.messages?.[p.u.name];
    if (typeof v === 'number') return v;
    let n = 0, found = false;
    const text = p.dprs.map(dprText).join(' ');
    for (const m of text.matchAll(/(\d+)\s*(?:whats\s?app|wa|sms|text)?\s*(?:messages?|msgs?|texts?|whatsapps?)\b|(?:messages?|msgs?|whatsapps?)\s*(?:sent|done)?\s*[:=-]?\s*(\d+)/gi)) { n += +(m[1] || m[2]); found = true; }
    return found ? n : 0;
  };
  for (const p of sales) p.msgs = msgsOf(p);
  // the other two sources: the boxes each person ticked today and their 3-hourly "what are you doing" updates
  const wl = (db.worklog || []).filter((x) => x.date === date);
  const ist = (ms) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
  const cut = (x, n) => { x = String(x || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : x; };
  for (const p of everyone) {
    let list = []; try { list = worktime.tasksFor(p.u); } catch { /* no list */ }
    const sd = db.sheetDay?.[date]?.[p.u.id];
    p.total = sd && sd.total ? sd.total : list.length;
    p.sheetAct = sd?.activity || [];
    p.ticks = wl.filter((x) => x.uid === p.u.id && x.kind === 'tick').sort((a, b) => a.task - b.task).map((x) => x.title || list[x.task]).filter(Boolean);
    p.ups = wl.filter((x) => x.uid === p.u.id && x.kind === 'now').sort((a, b) => a.at - b.at);
  }
  // Sales: which projects each person worked on – the project picked on a DPR line, and any project code / name written in the DPR or the updates
  const salesProj = db.depts.sales?.projects || [];
  const projectsOf = (p) => {
    const out = new Set();
    for (const d of p.dprs) for (const i of d.items || []) { const n = projName(d, i); if (n) out.add(n); }
    const text = [...p.dprs.map(dprText), ...p.ups.map((x) => x.text)].join(' \n ');
    if (text.trim()) {
      const low = text.toLowerCase();
      for (const x of salesProj) if (x.name && x.name.length >= 4 && low.includes(x.name.toLowerCase())) out.add(x.name);
      try { for (const c of teamLeads.projectsIn(text)) if (![...out].some((n) => n.toUpperCase().includes(c))) out.add(c); } catch { /* no project list */ }
    }
    return [...out];
  };
  for (const p of everyone) if (p.c || teamKey(p.u) === 'sales') p.projects = projectsOf(p);
  const nTicks = everyone.reduce((n, p) => n + p.ticks.length, 0), nUps = everyone.reduce((n, p) => n + p.ups.length, 0), nDpr = cnt((p) => p.dprs.length);
  L.push(`Today in numbers: ${cnt((p) => p.present)} logged in · ${nTicks} task${nTicks === 1 ? '' : 's'} ticked · ${nUps} 3-hourly update${nUps === 1 ? '' : 's'} · ${nDpr} DPR${nDpr === 1 ? '' : 's'}`);
  if (sales.length) L.push(`Sales today: ${st("calls")} call${st("calls") === 1 ? "" : "s"} (${st('connected')} connected, talk time ${mins(st('talkSec'))}) · ${sales.reduce((n, p) => n + (p.msgs || 0), 0)} messages sent · missed ${missedIds.size}, ${openIds.size} not called back · potential leads ${st('potential')}`);
  // every other team: one line for each person, from their own DPR
  const workOf = (t, p) => {
    const own = p.dprs.map(dprText).filter(Boolean).join('; ');
    if (own) { const s = String(ai?.people?.[t.name + '|' + p.u.name] || own).replace(/\s*\n\s*/g, '; ').replace(/\s+/g, ' ').trim(); return s.length > 220 ? s.slice(0, 219).replace(/\s+\S*$/, '') + '…' : s; }
    if (p.leave) return 'on leave';
    let works = true; try { works = rules.workingFor(p.u.id, date); } catch { /* as a working day */ }
    return works || p.present ? 'no DPR' : 'day off';
  };
  for (const t of all) {
    L.push('', `■ ${t.name.toUpperCase()}`);
    const others = t.people.filter((p) => !p.c);
    // a team where only one person wrote a DPR: their own line says it, no summary above it
    const sum = others.length && !t.people.some((p) => p.c) && others.filter((p) => p.dprs.length).length < 2 ? null : summaryOf(t.name);
    if (sum) for (const x of sum.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 3)) L.push('  ' + x.replace(/^[-•*]\s*/, ''));
    else if (sum !== null) L.push('  No DPRs today.');
    // how many people did each of the team's tasks today ("Professional network – 3 of 4")
    const tally = new Map();
    for (const p of t.people) for (const x of p.ticks) tally.set(x, (tally.get(x) || 0) + 1);
    if (tally.size) {
      L.push('', '  Tasks done today:');
      for (const [x, n] of [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) L.push(`  • ${x} – ${n} of ${t.people.length}`);
    }
    if (others.length) L.push(...(sum === null ? [] : ['', '  Work by person:']), ...others.map((p) => `  • ${p.u.name}: ${workOf(t, p)}`));
    // each person: tasks ticked and what they said every 3 hours
    const active = t.people.filter((p) => p.ticks.length || p.ups.length || p.sheetAct.length);
    if (active.length) {
      L.push('', '  Tasks and 3-hourly updates by person:');
      for (const p of active) {
        L.push(`  • ${p.u.name}: ${p.ticks.length}/${p.total || 10} tasks${p.ticks.length ? ' – ' + p.ticks.join(', ') : ''}`);
        if (p.sheetAct.length) L.push(`      From their sheet today: ${p.sheetAct.map((a) => `${a.tab} ${a.n}`).join(' · ')}`);
        for (const x of p.ups.slice(-6)) L.push(`      ${ist(x.at)}  ${cut(x.text, 110)}`);
      }
    }
    // HR: interviews, professional network, meetings and walk-ins from their own sheets
    const hrIds = new Set(hrPeople().map((u) => u.id)), hp = t.people.filter((p) => hrIds.has(p.u.id));
    if (hp.length) { L.push('', '  Interviews and professional network (from their sheets):'); for (const p of hp) { try { L.push(...hrEodLines(p.u, date)); } catch { /* sheet not read */ } } }
    const wp = t.people.filter((p) => p.projects?.length);
    if (wp.length) {
      const by = new Map();
      for (const p of wp) for (const x of p.projects) { if (!by.has(x)) by.set(x, []); by.get(x).push(p.u.name); }
      L.push('', '  Projects worked on:');
      for (const [x, names] of [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) L.push(`  • ${x} – ${names.join(', ')}`);
    }
    const sp = t.people.filter((p) => p.c);
    if (sp.length) {
      L.push('', '  Calls and messages by person:');
      for (const p of sp) {
        const x = p.c.totals, pots = p.c.potential.map((q) => q.name || q.phone);
        L.push(`  • ${p.u.name}: ${x.calls} call${x.calls === 1 ? "" : "s"}, ${x.connected} connected, talk ${mins(x.talkSec)}, ${p.msgs == null ? 'no DPR' : p.msgs + ' messages'}${x.missedNotCalledBack ? `, ${x.missedNotCalledBack} missed not called back` : ''} · ${x.potential} potential lead${x.potential === 1 ? '' : 's'}${pots.length ? ' (' + pots.slice(0, 5).join(', ') + (pots.length > 5 ? ' …' : '') + ')' : ''}${(() => { let w = null; try { w = wasim.forPerson(p.u.id, date); } catch { /* not set up */ } return w && w.sent + w.recv ? ` · WhatsApp from their phone: ${w.sent} sent to ${w.clients} client${w.clients === 1 ? '' : 's'}, ${w.replied} replied` : ''; })()}${p.projects?.length ? ' · projects: ' + p.projects.join(', ') : ''}`);
      }
    }
  }
  L.push('', `Dashboard: ${process.env.CRM_URL || 'https://hub.govianu.com/crm'}`);
  return { date, from: db.settings.reportMail?.email || EOD_FROM, autoAt: `${String(Math.floor(EOD_AT / 60)).padStart(2, '0')}:${String(EOD_AT % 60).padStart(2, '0')}`, autoSent: db.notices?.[`${date}|eod`] || null, to: rules.DPR_TO, cc: rules.DPR_CC, ai: Boolean(ai), subject: `Govianu end of day report – ${longD}`, text: L.join('\n'), people: everyone.length, sentAt: db.notices?.[`${date}|eod`] || db.notices?.[`${date}|eod-manual`] || null };
}
// The report's own email account (admin connects it on Sales calls → End of day report): any SMTP mailbox – Zoho, Gmail,
// Outlook. The password is kept encrypted; the account is checked before it is saved.
const SMTP_HOSTS = { zoho_in: 'smtp.zoho.in', zoho: 'smtp.zoho.com', gmail: 'smtp.gmail.com', outlook: 'smtp.office365.com' };
let smtpSend = async (cfg, mail, verifyOnly) => {
  const t = require('nodemailer').createTransport({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, requireTLS: cfg.port !== 465, auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 15_000, greetingTimeout: 15_000 });
  if (verifyOnly) return t.verify();
  return t.sendMail(mail);
};
const reportMail = () => { const c = db.settings.reportMail; if (!c?.pass) return null; try { return { ...c, pass: gmail.dec(c.pass) }; } catch { return null; } };
const reportMailOut = () => { const c = db.settings.reportMail; return c ? { email: c.email, host: c.host, port: c.port, at: c.at, by: c.by || '', error: c.error || '', lastSent: c.lastSent || null } : null; };
const admin = (req, res, next) => (req.u.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' }));
router.get('/api/reportmail', mgr, h(() => ({ account: reportMailOut(), hosts: SMTP_HOSTS })));
router.post('/api/reportmail', admin, h(async (req) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pass = String(req.body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) throw err(400, 'Enter the email address');
  if (!pass) throw err(400, 'Enter the password (or app password)');
  const host = SMTP_HOSTS[req.body.provider] || String(req.body.host || '').trim();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) throw err(400, 'Choose the email provider');
  // port 465 (SSL) first, then 587 (STARTTLS): many servers' hosts block one of them
  const first = Number(req.body.port) || 465, ports = [first, ...[465, 587].filter((p) => p !== first)];
  let port = null, e = null;
  for (const p of ports) {
    try { await smtpSend({ host, port: p, user: email, pass }, null, true); port = p; break; } catch (x) {
      e = x;
      if (!/ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|timeout|Greeting never received/i.test(x.code + ' ' + x.message)) break; // a login error: no point trying another port
    }
  }
  if (!port) {
    if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|timeout|Greeting never received/i.test(e.code + ' ' + e.message)) throw err(400, `The server could not reach ${host} on port 465 or 587 – the server's hosting provider is blocking outgoing email ports. Ask them to open port 587 (or 465) for outgoing mail. (${e.message})`);
    throw err(400, /auth|535|credential|password|login/i.test(e.message) ? 'The email or password was not accepted. For Zoho with two-step login, use an app password (Zoho → My Account → Security → App passwords). Also check the provider (Zoho India accounts use smtp.zoho.in).' : 'Could not connect to the mail server: ' + e.message);
  }
  db.settings.reportMail = { email, host, port, user: email, pass: gmail.enc(pass), at: now(), by: req.u.name };
  save();
  return { account: reportMailOut() };
}));
router.delete('/api/reportmail', admin, h(() => { delete db.settings.reportMail; save(); return { account: null }; }));

// office email: 1. the report's own account (admin connected it); 2. a connected Gmail for info@; 3. the dashboard's mailbox
async function officeMail(to, cc, subject, text) {
  const acct = reportMail();
  if (acct) {
    try {
      await smtpSend(acct, { from: { name: 'Govianu', address: acct.email }, to, cc: cc || undefined, subject, text });
      db.settings.reportMail.lastSent = now(); delete db.settings.reportMail.error; save();
      return acct.email;
    } catch (e) {
      console.error('[crm mail] report account', acct.email, 'failed:', e.message);
      db.settings.reportMail.error = 'Last send failed: ' + String(e.message).slice(0, 160) + ' – sent from the dashboard’s email instead';
      save();
    }
  }
  // from info@: through its connected Gmail when someone connected it, else the dashboard's mailbox sending as info@
  const g = db.users.find((u) => u.gmail?.rt && String(u.gmail.email).toLowerCase() === EOD_FROM.toLowerCase());
  if (g) await deliver(to, subject, text, { cc, asUser: g.id, fromName: 'Govianu' });
  else {
    try { await mailer(to, subject, text, { cc, fromName: 'Govianu', fromAddress: EOD_FROM }); }
    catch (e) { console.error('[crm mail] sending as', EOD_FROM, 'failed:', e.message, '– sending from the dashboard mailbox, replies to', EOD_FROM); await mailer(to, subject, text, { cc, fromName: 'Govianu', replyTo: EOD_FROM }); }
  }
  return null;
}
async function sendEod(date = today(), manual = false) {
  await hrFresh().catch(() => {}); // the HR sheets as they are now
  const r = await eodReport(date);
  const from = await officeMail(r.to, r.cc, r.subject, r.text);
  db.notices ||= {}; db.notices[`${date}|eod${manual ? '-manual' : ''}`] = now(); save();
  return { ...r, ...(from ? { from } : {}), sentAt: now() };
}
let eodTimer = null;
function startEod() {
  if (eodTimer || String(process.env.CRM_EOD || 'on').toLowerCase() === 'off') return;
  eodTimer = setInterval(() => {
    const d = today(), m = require('./crm-rules').minOf(now());
    if (m < EOD_AT || db.notices?.[`${d}|eod`]) return;
    const anyone = db.attendance.some((a) => a.date === d && a.in) || db.dprs.some((x) => x.date === d);
    if (!anyone) return;
    db.notices ||= {}; db.notices[`${d}|eod`] = now(); save(); // once, even if the send fails
    sendEod(d).catch((e) => console.error('[crm eod]', e.message));
  }, 60_000);
  eodTimer.unref?.();
}
router.get('/api/eod', mgr, h(async (req) => eodReport(String(req.query.date || today()))));
router.post('/api/eod/send', mgr, h(async (req) => { const d = String(req.body.date || today()); if (!calls.isDate(d)) throw err(400, 'Choose a date'); return sendEod(d, true); }));

// Daily tasks and activity (lib/crm-worktime.js): 10 tasks per department to tick, the 3-hourly "what are you doing
// now?" (also as a phone / laptop notification), HR's live view, the 3-hourly report, and push notifications
const worktime = require('./crm-worktime');
// ── tasks and activity from each person's linked sheets (lib/crm-sheettasks.js) → My tasks today, Ongoing tasks, end-of-day report
const sheetTaskLib = require("./crm-sheettasks");
const sheetWork = new Map(); // uid → { at, tasks, activity, error }
// one reading of a person's sheets at a time (a second ask waits for the same one)
const sheetWorkRun = new Map();
function sheetWorkOnce(u, fresh = false) {
  if (sheetWorkRun.has(u.id)) return sheetWorkRun.get(u.id);
  const p = refreshSheetWork(u, fresh).catch(() => null).finally(() => sheetWorkRun.delete(u.id));
  sheetWorkRun.set(u.id, p); return p;
}
async function refreshSheetWork(u, fresh = false) {
  if (!hasSources(u)) { sheetWork.delete(u.id); return null; }
  const d = today(), read = [];
  let error = '';
  try {
    const { sheets } = await sheetsOf(u, fresh);
    for (const sh of sheets) { try { read.push(await userSheetReader(sh.sid, fresh)); } catch (e) { error = e.message; } }
  } catch (e) { error = e.message; }
  if (!read.length && error) { const old = sheetWork.get(u.id); const v = { ...(old || { tasks: [], activity: [] }), error, at: old?.at || now() }; sheetWork.set(u.id, v); return v; }
  db.sheetSeen ||= {};
  const seen = db.sheetSeen[u.id] || {};
  const x = sheetTaskLib.extract(read, d, seen), df = sheetTaskLib.diff(x.tasks, d, seen, now());
  db.sheetSeen[u.id] = df.seen;
  for (const t of df.turned) worktime.sheetTick(u, t);
  // the day's numbers from their sheet, kept for the end-of-day report (30 days)
  db.sheetDay ||= {}; (db.sheetDay[d] ||= {})[u.id] = { total: x.tasks.length, done: x.tasks.filter((t) => t.done).length, activity: x.activity };
  for (const k of Object.keys(db.sheetDay)) if (k < new Date(now() - 30 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) delete db.sheetDay[k];
  save();
  const v = { at: now(), tasks: x.tasks, activity: x.activity, week: x.week, error };
  sheetWork.set(u.id, v);
  return v;
}
// every 10 minutes in office hours: everyone who has linked a sheet (one after the other)
let sheetWorkBusy = false;
setInterval(async () => {
  const m = require('./crm-rules').minOf(now());
  if (sheetWorkBusy || m < 8 * 60 || m > 21 * 60) return;
  sheetWorkBusy = true;
  try { for (const u of db.users.filter((x) => x.active !== false && x.role !== 'admin' && hasSources(x))) await refreshSheetWork(u).catch((e) => console.error('[sheet tasks]', u.name, e.message)); }
  finally { sheetWorkBusy = false; }
}, 10 * 60_000).unref?.();
worktime.init({ sheetTasks: (u) => sheetWork.get(u.id) || null, db, save: () => save(), now, today, uid, userById, deptsOf: (u) => deptsOf(u), DEPT, DEPARTMENTS, onLeave: (id, d) => onLeave(id, d), minOf: (ms) => require('./crm-rules').minOf(ms), officeMail: (to, cc, subject, text) => officeMail(to, cc, subject, text), shift: (u, d) => rules.shift(u, d), workingFor: (id, d) => rules.workingFor(id, d) });
const hrOrAdmin = (req, res, next) => (req.u.role === 'admin' || req.u.role === 'hr' ? next() : res.status(403).json({ error: 'HR or admin only' }));
router.get('/api/worktime/me', h(async (req) => {
  // their sheet is read again when they open My tasks (at most every 2 minutes, or now with ?fresh=1), waiting up to 8 seconds
  // the last copy is shown at once and read again in the background; only the very first time (or ?fresh=1) waits
  const w = sheetWork.get(req.u.id), fresh = req.query.fresh === '1';
  if (hasSources(req.u)) {
    if (fresh || !w) await Promise.race([sheetWorkOnce(req.u, fresh), new Promise((r) => setTimeout(r, fresh ? 8000 : 5000))]);
    else if (now() - w.at > 120_000) sheetWorkOnce(req.u, false);
  }
  const assigned = db.tasks.filter((t) => t.uid === req.u.id && t.assigned && (!t.doneAt || new Date(t.doneAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today())).sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || a.dueAt - b.dueAt).map(taskOut);
  const doneToday = (t) => !t.doneAt || new Date(t.doneAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today();
  const own = db.tasks.filter((t) => t.uid === req.u.id && !t.assigned && doneToday(t)).sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || a.createdAt - b.createdAt).map(taskOut);
  return { ...worktime.state(req.u), assigned, own, sheetError: sheetWork.get(req.u.id)?.error || '', hasSheets: hasSources(req.u), sheetWeek: sheetWork.get(req.u.id)?.week || null };
}));
router.post('/api/worktime/tick', h((req) => worktime.tick(req.u, req.body || {})));
router.post('/api/worktime/now', h((req) => worktime.checkIn(req.u, req.body || {})));
router.delete('/api/worktime/update/:id', h((req) => worktime.removeUpdate(req.u, String(req.params.id))));
router.get('/api/worktime/ongoing', hrOrAdmin, h(() => worktime.ongoing()));
// ── Daily targets per department (lib/crm-targets.js): connected calls, professional network, meetings …
const targets = require('./crm-targets').create({ db, save: () => save(), today, deptsOf: (u) => deptsOf(u), DEPT, callsFor: (u, d) => callsFor(u, d), activityOf: (u) => sheetWork.get(u.id)?.activity || [], staff: () => rules.staff() });
router.get('/api/targets/me', h((req) => ({ items: targets.forUser(req.u) })));
router.post('/api/targets/me', h((req) => ({ items: targets.setMine(req.u, String(req.body.key || ''), req.body.n) })));
router.get('/api/targets/team', hrOrAdmin, h(() => ({ rows: targets.team() })));
router.get('/api/targets/settings', hrOrAdmin, h(() => targets.settings()));
router.post('/api/targets/settings', hrOrAdmin, h((req) => targets.saveSettings(String(req.body.key || ''), req.body.text)));
// a department page: each member's status, tasks ticked today and 3-hourly updates
router.get('/api/worktime/team', mgr, h(() => ({ rows: worktime.ongoing().rows })));
router.post('/api/worktime/settings', admin, h((req) => worktime.saveSettings(req.body || {}, req.u.name)));
router.post('/api/worktime/maplink', admin, h((req) => worktime.mapLink((req.body || {}).url)));
router.get('/api/worktime/report', hrOrAdmin, h(() => worktime.reportText()));
router.post('/api/worktime/report/send', admin, h(async () => worktime.sendReport(true)));
router.get('/api/push/key', h(() => ({ key: worktime.pushKey() })));
router.post('/api/push/subscribe', h((req) => worktime.subscribe(req.u, req.body || {})));
router.get('/api/push/next', h((req) => worktime.nextMsg(req.u)));
// alerts just turned on while the 3-hour update is already due: that question comes instead of the test message
router.post('/api/push/test', h(async (req) => ({ sent: await worktime.pushTo(req.u.id, worktime.state(req.u).checkDue ? { title: 'Your 3-hour update', body: 'Alerts are on. What did you do in the last 3 hours, and what will you do next? Tap to write it.', tag: 'wt-now' } : { title: 'Govianu alerts are on', body: 'You will get the 3-hourly “what are you doing?” here.', tag: 'wt-test' }) })));

const crmBase = () => (process.env.CRM_URL || 'https://hub.govianu.com/crm').replace(/\/$/, '');
router.get('/api/wa-sim', h((req) => { adminOnly(req); return { ...wasim.info(crmBase()), summary: wasim.summary(String(req.query.date || today()).slice(0, 10), Math.min(31, Math.max(1, Number(req.query.days) || 1))) }; }));
router.post('/api/wa-sim/account', h((req) => { adminOnly(req); return { accounts: req.body.add ? wasim.addAccount(req.body) : wasim.setAccount(req.body) }; }));
router.post('/api/wa-sim/newkey', h((req) => { adminOnly(req); wasim.newKey(); return wasim.info(crmBase()); }));

// Sales: their own lead sheet (numbers + status) – linked Google Sheet or uploaded .xlsx / .csv; HR / admin can do it for them (?uid=)
const leadbook = () => require('./crm-leadbook');
const lbUser = (req) => { const u = userById(req.mgr && (req.query.uid || req.body?.uid) ? req.query.uid || req.body.uid : req.u.id); if (!u) throw err(404, 'Not found'); if (!req.mgr && !isSales(u)) throw err(403, 'Lead sheets are for the Sales team'); return u; };
router.get('/api/leadbook', h((req) => leadbook().info(lbUser(req).id)));
router.post('/api/leadbook/link', h(async (req) => leadbook().link(lbUser(req).id, req.body.link)));
router.post('/api/leadbook/sync', h(async (req) => leadbook().sync(lbUser(req).id)));
router.post('/api/leadbook/upload', express.raw({ type: () => true, limit: '15mb' }), h((req) => leadbook().fromUpload(lbUser(req).id, req.body, req.query.name)));
router.delete('/api/leadbook', h((req) => leadbook().remove(lbUser(req).id)));
// Department knowledge: projects and every update, newest first
router.get('/api/dept/:key', h(async (req) => {
  const key = req.params.key;
  if (!DEPT[key]) throw err(404, 'Unknown department');
  if (!req.mgr && req.dept !== key && !(req.u.departments || []).includes(key)) throw err(403, 'Not your department');
  const d = db.depts[key] || { projects: [] };
  const own = DEPT[key].own;
  let projects = d.projects;
  let mine = null, byPerson = null;
  const stats = (list) => ({ projects: list.length, potentials: list.reduce((s, p) => s + num(p.fields?.['Daily New Potentials']), 0), visits: list.reduce((s, p) => s + num(p.fields?.['Total Visits']), 0), meetings: list.reduce((s, p) => s + num(p.fields?.['Total Meetings']), 0) });
  let showingAll = false;
  if (own && !req.mgr) {
    const handled = projects.filter((p) => handledBy(p, own, req.u));
    mine = stats(handled);
    // not named in the sheet yet: show the whole department's projects, so the person still sees what is going on
    if (handled.length) projects = handled; else showingAll = true;
  }
  if (own && req.mgr) {
    const m = new Map();
    for (const p of projects) for (const n of handlers(p, own)) { const k = letters(n); if (!m.has(k)) m.set(k, { name: n, list: [] }); m.get(k).list.push(p); }
    const users = db.users.filter((u) => u.active !== false && (u.departments || []).includes(key));
    byPerson = [...m.values()].map((x) => ({ name: x.name, account: users.find((u) => nameKeys(u).includes(letters(x.name)))?.name || '', ...stats(x.list) })).sort((a, b) => b.projects - a.projects);
  }
  const members = db.users.filter((u) => (u.departments || []).includes(key) && u.active !== false).map((u) => ({ id: u.id, name: u.name, role: u.role }));
  const drive = { folders: DEPT[key].drive || [], all: ALL_DEPT_FOLDER, sheet: sheetUrl(), tab: DEPT[key].tab, files: await driveFiles(key) };
  const status = {}; for (const p of d.projects) { const k = statusKey(p); if (k !== 'people') status[k] = (status[k] || 0) + 1; }
  const tabList = (DEPT[key].tables || []).map((t) => tables[key]?.[t]).filter(Boolean).map((t) => tableFor(key, t, req)).map((t) => ({ tab: t.tab, label: t.label, total: t.total, at: t.at, mineOnly: Boolean(t.mineOnly) }));
  return { key, name: DEPT[key].name, own: Boolean(own), mine, showingAll, status, byPerson, importedAt: d.importedAt || null, members, drive, tables: tabList, projectTabs: [DEPT[key].tab, ...(DEPT[key].more || [])].map(tabLabel), projects: projects.map((p) => ({ ...p, updates: [...(p.updates || [])].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0)) })) };
}));

// one of the department's other tabs, as a table
router.get('/api/dept/:key/table', h((req) => {
  const key = req.params.key;
  if (!DEPT[key]) throw err(404, 'Unknown department');
  if (!req.mgr && req.dept !== key && !(req.u.departments || []).includes(key)) throw err(403, 'Not your department');
  const t = tables[key]?.[String(req.query.tab || '')];
  if (!t || !(DEPT[key].tables || []).includes(t.tab)) throw err(404, 'This tab has not been read from the sheet yet – HR can press “Sync now” on the Overview');
  return tableFor(key, t, req);
}));

// ───────── My sheet: each person's own Google Sheet (they share it with the service account, like a My drive folder).
// Every tab and column is shown on Department → Tasks; read again every two minutes or on "Sync now". HR / admin can open anyone's.
const userSheetCache = new Map();
// a personal sheet tab: like parseTable, but line breaks inside a cell are kept (numbered lists stay readable), the header
// row that people copy above every day is dropped, and the date and rating columns are found for the activity view
const BR = '\uE000';
function parseMine(raw) {
  const t = parseTable((raw || []).map((r) => (r || []).map((c) => String(c ?? '').replace(/\r?\n/g, BR))));
  const fix = (c) => c.split(BR).map((x) => x.trim()).filter(Boolean).join('\n');
  const head = t.head.map((h) => fix(h).replace(/\n/g, ' '));
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const rows = t.rows.map((r) => r.map(fix)).filter((r) => {
    const filled = r.filter(Boolean).length, same = r.filter((c, i) => c && norm(c) === norm(head[i])).length;
    return !(same >= 2 && same >= filled / 2);
  });
  // a date column kept as plain numbers (46375) is shown as a date (20 Dec 2026)
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const serial = (v) => { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 864e5); return `${d.getUTCDate()} ${MO[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const isSerial = (v) => /^\d{5}(\.\d+)?$/.test(v) && +v > 36000 && +v < 60000;
  head.forEach((h, i) => { if (isSerial(h)) head[i] = serial(h); });
  head.forEach((h, i) => {
    const vals = rows.map((r) => r[i]).filter(Boolean);
    if (vals.length && (/date|\bday\b|month/i.test(h) ? vals.filter(isSerial).length >= vals.length / 2 : vals.every(isSerial))) rows.forEach((r) => { if (isSerial(r[i])) r[i] = serial(r[i]); });
  });
  const isDate = (v) => anyDate(v) || (/[a-z]{3}/i.test(v) && /\d{4}/.test(v) && !isNaN(Date.parse(v)) ? new Date(Date.parse(v) + 43200000).toISOString().slice(0, 10) : null);
  let dateCol = head.findIndex((h) => /date/i.test(h));
  if (dateCol < 0) { const n = head.map((_, i) => rows.filter((r) => isDate(r[i])).length); const m = Math.max(0, ...n); dateCol = m && m >= rows.length / 3 ? n.indexOf(m) : -1; }
  return { head, rows, total: rows.length, dateCol, ratingCol: head.findIndex((h) => /rating|score/i.test(h)), dates: rows.map((r) => (dateCol > -1 && isDate(r[dateCol])) || '') };
}
// reads the sheet's tabs as they are (replaced in tests): { title, tabs: [{ title, values }] }
let userSheetFetch = async (id) => {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw err(400, 'Google is not connected on the server yet – ask HR to add the Google key.');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly', 'https://www.googleapis.com/auth/drive.readonly'] }).getClient();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${id}`;
  let meta;
  try { meta = (await c.request({ url: base + '?fields=properties.title,sheets.properties(title,hidden)' })).data; } catch (e) {
    const code = e.response?.status;
    // an Excel file kept in Drive (.xlsx, link ends in rtpof=true): the Sheets API cannot open it – download it from Drive
    if (/not supported for this document|must not be an Office file|FAILED_PRECONDITION/i.test(e.message + ' ' + JSON.stringify(e.response?.data || ''))) return officeFetch(c, id);
    throw err(400, code === 403 || code === 404 ? `The dashboard can’t open this sheet yet. In Google Sheets press Share and add ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer, then try again.` : 'Could not read the sheet: ' + e.message);
  }
  const titles = (meta.sheets || []).map((x) => x.properties).filter((p) => !p.hidden && !SECRET_TAB.test(p.title)).map((p) => p.title).slice(0, 30);
  const r = titles.length ? await c.request({ url: `${base}/values:batchGet?${titles.map((t) => 'ranges=' + encodeURIComponent(`'${t.replace(/'/g, "''")}'!A1:CZ3000`)).join('&')}` }) : { data: {} };
  return { title: meta.properties?.title || '', tabs: titles.map((t, i) => ({ title: t, values: r.data.valueRanges?.[i]?.values || [] })) };
};
async function officeFetch(c, id) {
  let name = '', r;
  try {
    name = (await c.request({ url: `https://www.googleapis.com/drive/v3/files/${id}?fields=name&supportsAllDrives=true` })).data.name || '';
    r = await c.request({ url: `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, responseType: 'arraybuffer' });
  } catch (e) {
    const t = e.message + ' ' + JSON.stringify(e.response?.data || '');
    throw err(400, /has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(t) ? 'This is an Excel (.xlsx) file in Drive. To read it, the Google Drive API must be switched on for the hub’s Google project (one time, by the admin) – or open the file and use File → Save as Google Sheets, then add the new sheet.'
      : /403|404|permission|not found/i.test(t) ? `This is an Excel (.xlsx) file in Drive. Share it with ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer, then try again.` : 'Could not download the Excel file: ' + e.message);
  }
  const buf = Buffer.from(r.data);
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw err(400, 'This Drive file is not an .xlsx sheet – add a Google Sheet instead');
  const tabs = require('./xlsx').readXlsxSheets(buf).filter((t) => !SECRET_TAB.test(t.name)).slice(0, 30).map((t) => ({ title: t.name, values: (t.rows || []).slice(0, 3000) }));
  return { title: name.replace(/\.xlsx?$/i, ''), tabs, office: true };
}
const userSheetReader = async (id, fresh) => {
  const hit = userSheetCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < 120_000) return hit.data;
  const raw = await userSheetFetch(id);
  const data = { title: raw.title || '', at: now(), tabs: (raw.tabs || []).filter((t) => !SECRET_TAB.test(t.title)).map((t) => ({ title: t.title, ...parseMine(t.values) })).filter((t) => t.head.length || t.rows.length) };
  userSheetCache.set(id, { at: Date.now(), data });
  return data;
};
// the newest dated entry of a sheet, for the HR list
function lastEntry(d) {
  let last = null, n = 0;
  for (const t of d.tabs || []) { t.rows.forEach((r, i) => { const dt = t.dates[i]; if (dt) n++; if (dt && (!last || dt >= last.date)) last = { date: dt, rating: t.ratingCol > -1 ? r[t.ratingCol] : '', tab: t.title }; }); }
  return { last, entries: n };
}
// Each person can add several sources: a Google Sheet link, or a Drive folder link (every sheet in it and in its
// sub-folders is shown). Stored as u.taskSheets = [{ id, kind: 'sheet' | 'folder', url, title, at }]; the older single
// u.taskSheet is moved into the list the first time it is used.
const MAX_SOURCES = 20, MAX_SHEETS = 40;
function sourcesOf(u) {
  if (u.taskSheet) { (u.taskSheets ||= []).unshift({ kind: 'sheet', ...u.taskSheet }); delete u.taskSheet; save(); }
  return u.taskSheets || [];
}
const hasSources = (u) => Boolean(u.taskSheet || u.taskSheets?.length);
function folderIdFrom(link) {
  const t = String(link || '').trim();
  const m = t.match(/\/folders\/([a-zA-Z0-9_-]{15,})/) || t.match(/drive\.google\.com\/.*[?&]id=([a-zA-Z0-9_-]{15,})/);
  return m ? m[1] : '';
}
// the spreadsheets in a folder and its sub-folders (two levels down) – replaced in tests
const folderCache = new Map();
let folderLister = async (folderId) => {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw err(400, 'Google is not connected on the server yet – ask HR to add the Google key.');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/drive.readonly'] }).getClient();
  const opts = '&supportsAllDrives=true&includeItemsFromAllDrives=true';
  let meta;
  try { meta = (await c.request({ url: `https://www.googleapis.com/drive/v3/files/${folderId}?fields=name,mimeType${opts}` })).data; } catch (e) {
    const code = e.response?.status;
    throw err(400, code === 403 || code === 404 ? `The dashboard can’t open this folder yet. In Google Drive press Share on the folder and add ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer, then try again.` : 'Could not read the folder: ' + e.message);
  }
  if (meta.mimeType !== 'application/vnd.google-apps.folder') throw err(400, 'That link is not a folder');
  const sheets = [];
  const walk = async (id, path, depth) => {
    const q = encodeURIComponent(`'${id}' in parents and trashed = false and (mimeType = 'application/vnd.google-apps.spreadsheet' or mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' or mimeType = 'application/vnd.google-apps.folder')`);
    const r = await c.request({ url: `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=name&pageSize=200&fields=files(id,name,mimeType)${opts}` });
    for (const x of r.data.files || []) {
      if (sheets.length >= MAX_SHEETS) return;
      if (x.mimeType === 'application/vnd.google-apps.folder') { if (depth < 2) await walk(x.id, path ? `${path} › ${x.name}` : x.name, depth + 1); }
      else if (!SECRET_TAB.test(x.name)) sheets.push({ id: x.id, name: x.name, path });
    }
  };
  await walk(folderId, '', 0);
  return { title: meta.name, sheets };
};
async function folderSheets(id, fresh) {
  const hit = folderCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < 300_000) return hit.data;
  const data = await folderLister(id);
  folderCache.set(id, { at: Date.now(), data });
  return data;
}
// every sheet a person has added, folders opened up: [{ sid, title, url, from }]
async function sheetsOf(u, fresh) {
  const out = [], seen = new Set(), problems = [];
  for (const s of sourcesOf(u)) {
    if (s.kind === 'folder') {
      try {
        const f = await folderSheets(s.id, fresh);
        if (f.title && f.title !== s.title) { s.title = f.title; save(); }
        for (const x of f.sheets) if (!seen.has(x.id)) { seen.add(x.id); out.push({ sid: x.id, title: x.name, url: `https://docs.google.com/spreadsheets/d/${x.id}/edit`, from: s.title + (x.path ? ' › ' + x.path : '') }); }
      } catch (e) { problems.push({ id: s.id, error: e.message }); }
    } else if (!seen.has(s.id)) { seen.add(s.id); out.push({ sid: s.id, title: s.title || 'Sheet', url: s.url, from: '' }); }
  }
  return { sheets: out.slice(0, MAX_SHEETS), problems };
}
const sourceOut = (s, problems) => ({ id: s.id, kind: s.kind || 'sheet', title: s.title || (s.kind === 'folder' ? 'Folder' : 'Sheet'), url: s.url, at: s.at, error: problems.find((p) => p.id === s.id)?.error || '' });
router.get('/api/my-sheet', h(async (req) => {
  const u = req.mgr && req.query.uid ? userById(req.query.uid) : req.u;
  if (!u) throw err(404, 'Not found');
  const fresh = req.query.fresh === '1';
  const out = { user: { id: u.id, name: u.name }, shareWith: require('./crm-sheet').serviceEmail(), sources: [], sheets: [], sheet: null };
  if (!hasSources(u)) return out;
  const { sheets, problems } = await sheetsOf(u, fresh);
  out.sources = sourcesOf(u).map((s) => sourceOut(s, problems));
  out.sheets = sheets;
  out.sheet = sheets.find((x) => x.sid === req.query.sid) || sheets[0] || null;
  if (!out.sheet) return out;
  try { return { ...out, ...(await userSheetReader(out.sheet.sid, fresh)) }; } catch (e) { return { ...out, error: e.message }; }
}));
// add a sheet or a folder
// ── Department → Induction (lib/crm-induction.js): how the department works, for new employees ──
const induction = require('./crm-induction');
const indCache = new Map(); // key → { at, m } – the team's sheets are read at most every 10 minutes
async function inductionMaterial(key, fresh) {
  const hit = indCache.get(key);
  if (!fresh && hit) {
    if (now() - hit.at > 600_000 && !hit.busy) { hit.busy = true; inductionBuild(key).then((m) => indCache.set(key, { at: now(), m }), () => { hit.busy = false; }); }
    return hit.m;
  }
  const m = await inductionBuild(key); indCache.set(key, { at: now(), m }); return m;
}
async function inductionBuild(key) {
  const d = DEPT[key]; if (!d) throw err(404, 'No such department');
  const members = db.users.filter((u) => u.active !== false && u.role !== 'admin' && deptsOf(u).includes(key));
  const sheets = [];
  const work = (async () => {
    await Promise.all(members.filter(hasSources).slice(0, 8).map(async (u) => {
      try {
        const { sheets: list } = await sheetsOf(u);
        await Promise.all(list.slice(0, 3).map(async (sh) => {
          try {
            const data = await userSheetReader(sh.sid);
            sheets.push({ person: u.name, title: data.title || sh.title, tabs: data.tabs.map((t) => ({ title: t.title, head: t.head, total: t.total, last: (t.dates || []).filter(Boolean).sort().pop() || '' })) });
          } catch { /* a sheet that cannot be opened is left out */ }
        }));
      } catch { /* left out */ }
    }));
  })();
  await Promise.race([work, new Promise((r) => setTimeout(r, 20_000))]);
  return {
    key, name: d.name, tasks: worktime.tasksOfDept(key),
    trackers: [d.tab, ...(d.more || []), ...(d.tables || [])].filter(Boolean).map((t) => tables[key]?.[t]).filter(Boolean).map((t) => ({ tab: t.tab, label: t.label, head: t.head || [], total: t.total || 0 })),
    sheets, projects: (db.depts[key]?.projects || []).map((p) => ({ name: p.name, status: statusKey(p) })).filter((p) => p.status !== 'people').slice(0, 80),
    people: members.map((u) => u.name),
    hr: db.users.filter((u) => u.active !== false && u.role === 'hr').map((u) => u.name),
  };
}
router.get('/api/induction/:key', h(async (req) => {
  const key = String(req.params.key), saved = db.settings.induction?.[key];
  if (!DEPT[key]) throw err(404, 'No such department');
  const m = await inductionMaterial(key, req.query.fresh === '1'), video = db.settings.inductionVideo?.[key] || '';
  const base = { key, name: DEPT[key].name, parts: induction.parts(m), video, canEdit: Boolean(req.mgr) };
  if (saved?.text) return { ...base, text: saved.text, at: saved.at, by: saved.by, ai: Boolean(saved.ai) };
  return { ...base, text: induction.plain(m), auto: true };
}));
// a video for the department's induction (YouTube, Google Drive or a direct .mp4 link); empty = the built-in narrated tour
router.post('/api/induction/:key/video', h((req) => {
  if (!canAssign(req.u)) throw err(403, 'HR or admin only');
  const key = String(req.params.key); if (!DEPT[key]) throw err(404, 'No such department');
  const url = String(req.body.url || '').trim();
  if (url && !/^https:\/\/(www\.)?(youtube\.com|youtu\.be|drive\.google\.com|vimeo\.com|[^\s/]+\/[^\s]+\.mp4(\?|$))/i.test(url)) throw err(400, 'Paste a YouTube, Google Drive or Vimeo link, or a link ending in .mp4');
  db.settings.inductionVideo ||= {};
  if (url) db.settings.inductionVideo[key] = url.slice(0, 500); else delete db.settings.inductionVideo[key];
  save(); return { video: url };
}));
router.post('/api/induction/:key/ai', mgr, h(async (req) => {
  const key = String(req.params.key); if (!DEPT[key]) throw err(404, 'No such department');
  const text = await induction.writeWithAi(await inductionMaterial(key, true));
  (db.settings.induction ||= {})[key] = { text, at: now(), by: req.u.name, ai: true }; save();
  return { text, at: now(), by: req.u.name, ai: true };
}));
router.post('/api/induction/:key', mgr, h((req) => {
  const key = String(req.params.key); if (!DEPT[key]) throw err(404, 'No such department');
  const text = String(req.body.text || '').slice(0, 60000);
  db.settings.induction ||= {};
  if (!text.trim()) delete db.settings.induction[key]; else db.settings.induction[key] = { text, at: now(), by: req.u.name, ai: false };
  save(); return { ok: true };
}));
// ── Projects → Inventory and Flowchart: the sales inventory sheet (lib/crm-inventory.js); HR / admin link it once ──
const inventory = require('./crm-inventory');
let invCache = null; // { at, sid, data }
async function inventoryData(fresh) {
  const inv = db.settings.inventory;
  if (!inv?.sid) return null;
  if (!fresh && invCache && invCache.sid === inv.sid) {
    // older than 10 minutes: shown at once, and read again in the background for next time
    if (Date.now() - invCache.at > 10 * 60_000 && !invCache.busy) { invCache.busy = true; inventoryData(true).catch(() => { if (invCache) invCache.busy = false; }); }
    return invCache.data;
  }
  const raw = await userSheetFetch(inv.sid);
  const data = { ...inventory.parseTabs(raw.tabs), title: raw.title || inv.title || '', at: now() };
  if (raw.title && raw.title !== inv.title) { inv.title = raw.title; save(); }
  invCache = { at: Date.now(), sid: inv.sid, data };
  return data;
}
// a minute after a restart the inventory and every department's induction are read once, so the tabs open at once
if (process.env.NODE_ENV !== 'test') setTimeout(async () => {
  await inventoryData().catch(() => null);
  for (const k of Object.keys(DEPT)) await inductionMaterial(k).catch(() => null);
}, 60_000).unref?.();
router.get('/api/inventory', h(async (req) => {
  const inv = db.settings.inventory, out = { linked: Boolean(inv?.sid), url: inv?.url || '', canLink: Boolean(req.mgr), shareWith: require('./crm-sheet').serviceEmail() };
  if (!out.linked) return out;
  try { return { ...out, ...(await inventoryData(req.query.fresh === '1')) }; } catch (e) { return { ...out, error: e.message }; }
}));
router.post('/api/inventory', mgr, h(async (req) => {
  const link = String(req.body.link || '').trim();
  if (!link) { delete db.settings.inventory; invCache = null; save(); return { linked: false }; }
  const sid = require('./crm-sheet').sheetIdFrom(link) || (link.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([A-Za-z0-9_-]{20,})/) || [])[1];
  if (!sid) throw err(400, 'Paste the link of the inventory sheet (docs.google.com/spreadsheets/d/… or a Drive file link)');
  const raw = await userSheetFetch(sid); // tells them to share it if the dashboard cannot open it
  const data = inventory.parseTabs(raw.tabs);
  if (!data.totals.projects) throw err(400, 'No projects found in that sheet – it needs a heading row with “Project Name”.');
  db.settings.inventory = { sid, url: link, title: raw.title || '', by: req.u.name, at: now() }; invCache = null; save();
  return { linked: true, projects: data.totals.projects };
}));
router.post('/api/my-sheet', h(async (req) => {
  const list = sourcesOf(req.u);
  if (list.length >= MAX_SOURCES) throw err(400, `You can add up to ${MAX_SOURCES} sheets and folders – remove one first`);
  const folder = folderIdFrom(req.body.link), id = folder || require('./crm-sheet').sheetIdFrom(req.body.link);
  if (!id) throw err(400, 'Paste the link of a Google Sheet (docs.google.com/spreadsheets/d/…) or a Drive folder (drive.google.com/drive/folders/…)');
  if (list.some((s) => s.id === id)) throw err(400, 'You have already added this one');
  let src;
  if (folder) {
    const f = await folderSheets(id, true); // tells them to share it if the dashboard can't open it
    src = { id, kind: 'folder', url: `https://drive.google.com/drive/folders/${id}`, title: f.title, at: now() };
    list.push(src); req.u.taskSheets = list; save();
    return { ok: true, source: src, sheets: f.sheets.length };
  }
  const data = await userSheetReader(id, true);
  src = { id, kind: 'sheet', url: `https://docs.google.com/spreadsheets/d/${id}/edit`, title: data.title, at: now() };
  list.push(src); req.u.taskSheets = list; save();
  return { ok: true, source: src, sheets: 1 };
}));
router.delete('/api/my-sheet/:id', h((req) => {
  req.u.taskSheets = sourcesOf(req.u).filter((s) => s.id !== req.params.id); save();
  return { ok: true };
}));
router.delete('/api/my-sheet', h((req) => { delete req.u.taskSheet; delete req.u.taskSheets; save(); return { ok: true }; }));
// HR / admin: who has added sheets, with their latest entry across all of them
router.get('/api/my-sheet/people', mgr, h(async (req) => {
  const list = db.users.filter((u) => hasSources(u) && u.active !== false && (!req.query.dept || req.query.dept === 'all' || (u.departments || []).includes(String(req.query.dept))));
  const people = await Promise.all(list.map(async (u) => {
    const p = { id: u.id, name: u.name, keys: u.departments || [], depts: (u.departments || []).map((k) => DEPT[k]?.name || k), last: null, entries: 0 };
    try {
      const { sheets, problems } = await sheetsOf(u);
      p.sheets = sheets.length;
      const errs = [...problems.map((x) => x.error)];
      for (const s of sheets) {
        try { const e = lastEntry(await userSheetReader(s.sid)); p.entries += e.entries; if (e.last && (!p.last || e.last.date > p.last.date)) p.last = { ...e.last, sheet: s.title }; } catch (e) { errs.push(e.message); }
      }
      if (errs.length && !sheets.length) p.error = errs[0]; else if (errs.length) p.warn = `${errs.length} could not be opened`;
    } catch (e) { p.error = e.message; }
    return p;
  }));
  return { people: people.sort((a, b) => a.name.localeCompare(b.name)) };
}));

// HR / admin: the department's board – everyone in it with their tasks, DPRs, POA and sheets at a glance
// (Department → Tasks; tapping a name opens their whole board)
const boardSheets = new Map(), boardBusy = new Set();
function refreshBoardSheets(u) {
  if (boardBusy.has(u.id)) return;
  boardBusy.add(u.id);
  (async () => {
    const info = { sheets: 0, last: null, entries: 0 };
    try {
      const { sheets, problems } = await sheetsOf(u);
      info.sheets = sheets.length;
      let errs = problems.length;
      for (const sh of sheets) { try { const e = lastEntry(await userSheetReader(sh.sid)); info.entries += e.entries; if (e.last && (!info.last || e.last.date > info.last.date)) info.last = e.last; } catch { errs++; } }
      if (errs && !sheets.length) info.sheetError = true;
    } catch { info.sheetError = true; }
    boardSheets.set(u.id, { at: Date.now(), info });
  })().finally(() => boardBusy.delete(u.id));
}
router.get('/api/team-board', mgr, h(async (req) => {
  const key = String(req.query.dept || '');
  const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const d = today(), d7 = dayBefore(d, 6);
  const list = db.users.filter((u) => u.active !== false && u.role !== 'admin' && (!DEPT[key] || (u.departments || []).includes(key)));
  const people = await Promise.all(list.map(async (u) => {
    const ts = db.tasks.filter((t) => t.uid === u.id).map(taskOut);
    const dprs = db.dprs.filter((x) => x.uid === u.id).map((x) => x.date).sort().reverse();
    const p = {
      id: u.id, name: u.name, keys: u.departments || [], depts: deptsOf(u).map((k) => DEPT[k].name),
      tasks: { open: ts.filter((t) => !t.doneAt).length, overdue: ts.filter((t) => t.overdue).length, done7: ts.filter((t) => t.doneAt && dayOf(t.doneAt) >= d7).length },
      lastDpr: dprs[0] || null, dprs7: dprs.filter((x) => x >= d7).length, poaToday: (db.poas || []).some((x) => x.uid === u.id && x.date === d),
      sheets: 0, last: null, entries: 0,
    };
    if (hasSources(u)) {
      // the sheets are slow to open, so the board never waits for them: it shows the last check (kept 15 min) and refreshes in the background
      const c = boardSheets.get(u.id);
      if (!c || Date.now() - c.at > 15 * 60_000) refreshBoardSheets(u);
      if (c) Object.assign(p, c.info); else p.sheetPending = true;
    }
    return p;
  }));
  return { people: people.sort((x, y) => x.name.localeCompare(y.name)) };
}));

// Tasks from the department's sheet tabs: your own rows (HR / admin: everyone's)
router.get('/api/sheet-tasks', h((req) => {
  const key = String(req.query.dept || '');
  if (!DEPT[key]) throw err(400, 'Choose the department');
  if (!req.mgr && req.dept !== key && !(req.u.departments || []).includes(key)) throw err(403, 'Not your department');
  const all = (tables._tasks?.list || []).filter((t) => t.dept === key);
  const keys = nameKeys(req.u);
  const list = req.mgr ? all : all.filter((t) => nameHit(t.to, keys));
  list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { at: tables._tasks?.at || null, mineOnly: !req.mgr, tabs: [...new Set(all.map((t) => t.label))], tasks: list.slice(0, 2000) };
}));
// "Sync from the sheet": anyone can ask for a fresh read (at most once a minute for everybody)
router.post('/api/sheet-sync', h(async () => {
  if (Date.now() - lastSheetPull < 60_000) return { ok: true, at: tables._tasks?.at || null, recent: true };
  lastSheetPull = Date.now();
  const r = await importFromSheet();
  if (r && r.skipped) throw err(400, r.skipped);
  return { ok: true, at: tables._tasks?.at || null };
}));

// The SUMMARY tab: every project with its status in each department (Projects → Summary, and each Department)
router.get('/api/summary', h(() => {
  const s = tables._summary;
  if (!s) return { projects: [], cols: [], sections: [], tab: '', at: null };
  return { ...s, projects: s.projects.map((p) => ({ ...p, history: summaryLinks(p) })) };
}));

// Every project of every department in one place (the Projects tab): upcoming, ongoing, completed
router.get('/api/projects', h((req) => {
  const out = [];
  for (const d of DEPARTMENTS) {
    for (const p of db.depts[d.key]?.projects || []) {
      const k = statusKey(p);
      if (k === 'people') continue;
      const ups = [...(p.updates || [])].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0));
      const f = p.fields || {};
      out.push({ id: p.id, dept: d.key, deptName: d.name, name: p.name, section: p.section || '', status: k, revenue: p.revenue || '', details: p.details || '', pin: p.pin || '',
        who: f['Employee: Handled'] || f.Team || f['Assigned to'] || '', fields: f, tabs: p.tabs || [], updates: ups.slice(0, 40), count: ups.length,
        // "My projects": handled by this person in the sheet, or they have written updates on it
        mine: Boolean(d.own && handledBy(p, d.own, req.u)) || ups.some((u) => u.by === req.u.name) });
    }
  }
  return { projects: out, importedAt: Math.max(0, ...DEPARTMENTS.map((d) => db.depts[d.key]?.importedAt || 0)) || null };
}));

// My drive
router.get('/api/drive', h(async (req) => {
  const u = userById(whoFor(req));
  if (!u) throw err(404, 'Not found');
  return { user: { id: u.id, name: u.name }, ...(await myDrive(u)) };
}));
router.get('/api/drive/folder/:id', h(async (req) => {
  const u = userById(whoFor(req));
  if (!u || !/^[\w-]{10,}$/.test(req.params.id) || !(seen(u).has(req.params.id) || req.mgr)) throw err(404, 'Folder not found');
  const files = await driveQuery(`'${req.params.id}' in parents and trashed = false`);
  if (!files) throw err(400, 'Google Drive is not connected on the server');
  files.filter((x) => x.folder).forEach((x) => seen(u).add(x.id));
  return { files };
}));
router.post('/api/drive', h(async (req) => {
  const u = req.mgr && req.body.uid ? userById(req.body.uid) : req.u;
  if (!u) throw err(404, 'Not found');
  const id = driveIdFrom(req.body.link);
  if (!id) throw err(400, 'Paste the link of a Google Drive folder (it has /folders/ in it)');
  u.driveFolders ||= [];
  if (u.driveFolders.some((f) => f.id === id)) throw err(400, 'This folder is already connected');
  if (u.driveFolders.length >= 8) throw err(400, 'Up to 8 folders – remove one first');
  const files = await driveSearch(`'${id}' in parents and trashed = false`).catch(() => undefined);
  if (files === undefined) throw err(400, `Could not open this folder. In Google Drive, share it with ${require('./crm-sheet').serviceEmail() || 'the service account'} as a Viewer, then try again.`);
  u.driveFolders.push({ id, name: String(req.body.name || '').trim().slice(0, 60) || 'My folder', url: 'https://drive.google.com/drive/folders/' + id, at: now() });
  seen(u).add(id); driveMemo.clear(); save();
  return { ok: true, folders: u.driveFolders };
}));
router.delete('/api/drive/:id', h((req) => {
  const u = req.mgr && req.query.uid ? userById(req.query.uid) : req.u;
  if (!u) throw err(404, 'Not found');
  u.driveFolders = (u.driveFolders || []).filter((f) => f.id !== req.params.id); save();
  return { ok: true };
}));

// Leave and comp-off
router.get('/api/leaves', h((req) => {
  const all = req.mgr && req.query.all;
  const mine = (x) => all || x.uid === whoFor(req);
  const name = (x) => ({ ...x, userName: userById(x.uid)?.name || '' });
  return { leaves: db.leaves.filter(mine).sort((a, b) => b.at - a.at).map(name), compoffs: db.compoffs.filter(mine).sort((a, b) => b.at - a.at).map(name), autoCompoffs: all ? [] : autoCompoffs(whoFor(req)), permissions: db.permissions.filter(mine).sort((a, b) => b.at - a.at).slice(0, 200).map(name), balance: compoffBalance(whoFor(req)) };
}));
router.post('/api/leaves', h((req) => {
  const { from, to = from, type = 'casual', reason = '' } = req.body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || to < from) throw err(400, 'Choose the leave dates');
  if (!LEAVE_TYPES.includes(type)) throw err(400, 'Unknown leave type');
  if (type === 'other' && !String(reason).trim()) throw err(400, 'Write the reason for this leave');
  if (type === 'comp-off' && days(from, to).length > compoffBalance(req.u.id)) throw err(400, `Not enough comp-off: you have ${compoffBalance(req.u.id)} day(s)`);
  const t = (v) => String(v || '').trim().slice(0, 300);
  const l = { id: uid(), uid: req.u.id, from, to, type, reason: String(reason), handover: t(req.body.handover), pending: t(req.body.pending), reachable: t(req.body.reachable), status: 'pending', at: now() };
  db.leaves.push(l); save();
  return l;
}));
router.post('/api/compoffs', h((req) => {
  const { date, hours, reason = '' } = req.body;
  const hrs = Number(hours);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !(hrs > 0 && hrs <= 16)) throw err(400, 'Give the date you worked and the hours');
  if (autoCompoffs(req.u.id).some((x) => x.date === date)) throw err(400, 'That day is already counted – comp-off for a week off or holiday you logged in on is added by itself');
  const c = { id: uid(), uid: req.u.id, date, hours: hrs, days: hrs >= 8 ? 1 : hrs >= 4 ? 0.5 : 0, reason: String(reason), status: 'pending', at: now() };
  db.compoffs.push(c); save();
  return c;
}));
const emailTries = new Map();
// The request email in the office's format: employee details, this month's attendance, the request, the handover
const LEAVE_NAME = (t) => ({ casual: 'Casual Leave', sick: 'Sick Leave', earned: 'Earned Leave', ml: 'Menstrual Leave', optional: 'Optional Leave', 'comp-off': 'Comp-off Leave', unpaid: 'Unpaid Leave (LOP)', exam: 'Exam Leave', other: 'Other Leave' }[t] || 'Leave');
const longDay = (d) => new Date(d + 'T12:00:00+05:30').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
function monthFigures(u) {
  const t = today(), month = t.slice(0, 7), row = attendanceRegister(month).rows.find((r) => r.id === u.id) || {};
  const start = u.doj || new Date(u.createdAt || now()).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  let dprMissed = 0;
  for (const d of days(month + '-01', t)) if (d < t && d >= start && rules.workingFor(u.id, d) && !onLeave(u.id, d) && !db.dprs.some((x) => x.uid === u.id && x.date === d)) dprMissed++;
  return { late: row.late || 0, early: row.early || 0, leaves: row.leaves || 0, dprMissed };
}
// menstrual / sick leave: the opening line says why, and a reason is filled in when none was typed
const OPENING_WHY = { ml: 'as I am experiencing menstrual discomfort and am unable to attend work', sick: 'as I am unwell and unable to attend work' };
const DEFAULT_REASON = { ml: 'Menstrual discomfort / Health reasons', sick: 'Health reasons', exam: 'Examination' };
function formalRequest(kind, x, u, depts) {
  const na = (v) => (v || v === 0 ? (v === 0 ? 'NA' : String(v)) : 'NA'), f = monthFigures(u), desig = u.designation || 'NA';
  const span = (a, b) => (a === b ? longDay(a) : `${longDay(a)} to ${longDay(b)}`);
  const L = ['Dear Sir/Ma\'am,', ''];
  const why = String(x.reason || '').trim() || DEFAULT_REASON[x.type] || '';
  const because = OPENING_WHY[x.type] || (why ? `due to ${why.charAt(0).toLowerCase() + why.slice(1).replace(/\.$/, '')}` : '');
  if (kind === 'leave') L.push(`I would like to formally request approval for ${LEAVE_NAME(x.type).toLowerCase().replace('(lop)', '(LOP)')} on ${span(x.from, x.to)}${because ? ', ' + because : ''}.`, '', 'Please find my leave details below:', '');
  else if (kind === 'permission') L.push(`I would like to formally request permission to ${x.kind === 'late' ? 'come late' : x.kind === 'early' ? 'leave early' : 'come late and leave early'} on ${longDay(x.date)}.`, '', 'Please find the details below:', '');
  else L.push(`I would like to request comp-off for working on ${longDay(x.date)}.`, '', 'Please find the details below:', '');
  L.push('1. Employee Details:', '', `Employee Name: ${u.name}`, '', `Department: ${depts || 'NA'}`, '', `Designation: ${desig}`, '', `Reporting Manager: ${u.reportsTo || 'NA'}`, '',
    '2. Monthly Attendance Details:', '', `Total Monthly Late Logins: ${na(f.late)}`, '', `Total Monthly Early Log-Offs: ${na(f.early)}`, '', `Total Monthly Leaves Taken: ${na(f.leaves)}`, '', `Total DPR/IPS Missed: ${na(f.dprMissed)}`, '');
  if (kind === 'leave') {
    const n = days(x.from, x.to).length;
    L.push('3. Leave Details:', '', `Leave Date: ${span(x.from, x.to)}`, '', `Total Leave Days: ${n} Day${n === 1 ? '' : 's'}`, '', `Type of Leave: ${LEAVE_NAME(x.type)}`, '', `Reason for Leave: ${why || 'NA'}`, '',
      'Work Delegation During Absence: I will ensure that all pending tasks and responsibilities are addressed and completed without affecting the ongoing workflow.', '',
      '4. Work Management & Coordination:', '', `Task Assigned Team Member: ${x.handover || 'NA'}`, '', `Pending Activities: ${x.pending || 'NA'}`, '', `Availability During Leave: ${x.reachable || u.phone || 'NA'}`, '',
      'Compensation Commitment:', '',
      x.type === 'comp-off' ? `I am using ${n} day${n === 1 ? '' : 's'} of my comp-off balance for this leave. I will ensure that my pending work and responsibilities are brought up to date upon resuming work.`
        : 'I would like to inform you that I am requesting this leave without any compensatory off. I will ensure that my pending work and responsibilities are brought up to date upon resuming work.', '');
  } else if (kind === 'permission') {
    L.push('3. Permission Details:', '', `Date: ${longDay(x.date)}`, '', `Permission For: ${x.kind === 'late' ? 'Coming late' : x.kind === 'early' ? 'Leaving early' : 'Coming late and leaving early'}`, '', `Reason: ${x.reason || 'NA'}`, '',
      'I will ensure that my work for the day is completed without affecting the ongoing workflow.', '');
  } else {
    L.push('3. Comp-off Details:', '', `Date Worked: ${longDay(x.date)}`, '', `Hours Worked: ${x.hours}`, '', `Comp-off Requested: ${x.days} Day${x.days === 1 ? '' : 's'}`, '', `Work Done: ${x.reason || 'NA'}`, '');
  }
  L.push('Thank you for your understanding and consideration.', '', 'Regards,', u.name, desig === 'NA' ? '' : desig);
  return L.join('\n').trim();
}
router.post('/api/requests/:id/email', h(async (req) => {
  const id = String(req.params.id);
  let kind = 'leave', x = db.leaves.find((l) => l.id === id);
  if (!x) { kind = 'permission'; x = db.permissions.find((l) => l.id === id); }
  if (!x) { kind = 'compoff'; x = db.compoffs.find((l) => l.id === id); }
  if (!x || x.uid !== req.u.id) throw err(404, 'Request not found');
  if (now() - (emailTries.get(id) || 0) < 60_000) throw err(429, 'Already emailed – wait a minute before sending it again');
  emailTries.set(id, now());
  const u = req.u, dmy = (d) => String(d || '').split('-').reverse().join('-');
  const title = { leave: 'Leave request', permission: 'Permission request', compoff: 'Comp-off claim' }[kind];
  const _what = kind === 'leave' ? `${x.type === 'leave' ? 'Leave' : x.type.charAt(0).toUpperCase() + x.type.slice(1) + ' leave'}: ${dmy(x.from)}${x.to !== x.from ? ' to ' + dmy(x.to) : ''}`
    : kind === 'permission' ? `${x.kind === 'late' ? 'Coming late' : x.kind === 'early' ? 'Leaving early' : 'Coming late and leaving early'} on ${dmy(x.date)}`
    : `Worked ${x.hours} h on ${dmy(x.date)} – ${x.days} day${x.days === 1 ? '' : 's'} of comp-off`;
  const depts = deptsOf(u).map((k) => DEPT[k].name).join(', ');
  const real = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.email);
  const text = formalRequest(kind, x, u, depts);
  const subject = [title + (kind === 'leave' ? ' – ' + LEAVE_NAME(x.type) : ''), u.name, kind === 'leave' ? dmy(x.from) : dmy(x.date)].join(' – ');
  const viaGmail = !!(u.gmail?.rt && gmail.configured());
  try { await deliver(rules.DPR_TO, subject, text, { cc: [rules.DPR_CC, real ? u.email : ''].filter(Boolean).join(', ') || undefined, replyTo: real ? u.email : undefined, fromName: u.name, asUser: u.id }); }
  catch (e) { emailTries.delete(id); throw err(400, 'Could not send the email: ' + e.message); }
  x.emailedAt = now(); save();
  return { ok: true, to: rules.DPR_TO, from: viaGmail && !u.gmail?.error ? u.gmail.email : '', emailedAt: x.emailedAt };
}));
router.patch('/api/leaves/:id', mgr, h((req) => {
  const l = db.leaves.find((x) => x.id === req.params.id) || db.compoffs.find((x) => x.id === req.params.id) || db.permissions.find((x) => x.id === req.params.id);
  if (!l) throw err(404, 'Not found');
  if (!['approved', 'rejected'].includes(req.body.status)) throw err(400, 'approved or rejected');
  Object.assign(l, { status: req.body.status, decidedBy: req.u.name, decidedAt: now(), note: String(req.body.note || '') }); save();
  return l;
}));

// HR / admin: today's team view
router.get('/api/overview', mgr, h((req) => {
  const d = today(), month = d.slice(0, 7), since = now() - 30 * 86_400_000;
  const people = db.users.filter((u) => u.active !== false && (req.dept === 'all' || (u.departments || []).includes(req.dept)));
  const rows = people.map((u) => {
    const a = db.attendance.find((x) => x.uid === u.id && x.date === d);
    const ts = db.tasks.filter((t) => t.uid === u.id);
    const rated = ts.filter((t) => t.doneAt && t.doneAt >= since).map(ratingFor);
    return {
      id: u.id, name: u.name, role: u.role, departments: (u.departments || []).map((k) => DEPT[k]?.name || k),
      in: a?.in || null, out: a?.out || null, geo: a?.geo || null, onLeave: onLeave(u.id, d),
      dprToday: db.dprs.some((x) => x.uid === u.id && x.date === d),
      open: ts.filter((t) => !t.doneAt).length, overdue: ts.filter((t) => !t.doneAt && now() > t.dueAt).length,
      doneMonth: ts.filter((t) => t.doneAt && new Date(t.doneAt).toISOString().startsWith(month)).length,
      rating: rated.length ? Math.round(rated.reduce((s, x) => s + x, 0) / rated.length * 10) / 10 : null,
      daysPresent: db.attendance.filter((x) => x.uid === u.id && x.date.startsWith(month) && x.in).length,
      compoff: compoffBalance(u.id),
    };
  });
  return { date: d, rows, pendingLeaves: db.leaves.filter((l) => l.status === 'pending').length, pendingCompoffs: db.compoffs.filter((c) => c.status === 'pending').length };
}));

// ───────── HR overview: everything in one place ─────────
// Project status from the sheet section ("ONGOING PROJECTS", "uc", "Finishing stage", "COMPLETED PROJECTS", …)
const STATUS_RE = [['people', /task log/i], ['ongoing', /ongoing|under\s*constr|^uc$|progress|running|active/i], ['finishing', /finish/i], ['onboarding', /on\s*board|pipeline|potential/i], ['upcoming', /upcoming/i], ['handover', /handover/i], ['completed', /complete|done|closed|handed/i]];
const statusKey = (p) => (STATUS_RE.find(([, re]) => re.test(p.section || '')) || ['other'])[0];
const dayBefore = (d, n = 1) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 10) / 10 : null);
const deptsOf = (u) => (u.departments || []).filter((k) => DEPT[k]);

router.get('/api/hr', mgr, h((req) => {
  const d = today(), yest = dayBefore(d), range = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  const from = dayBefore(d, range - 1), fromMs = new Date(from + 'T00:00:00+05:30').getTime();
  const staff = db.users.filter((u) => u.active !== false && u.role !== 'admin');
  const att = (u, day) => db.attendance.find((x) => x.uid === u.id && x.date === day);
  const name = (id) => userById(id)?.name || '';
  // what was done in the period: tasks completed, project updates from DPRs and from the sheet, DPR summaries
  const feed = [];
  for (const t of db.tasks) if (t.doneAt && t.doneAt >= fromMs) feed.push({ type: 'task', at: t.doneAt, date: new Date(t.doneAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), uid: t.uid, who: name(t.uid), dept: t.dept, project: t.project || '', text: t.title, rating: ratingFor(t), late: t.doneAt > t.dueAt });
  for (const [key, dp] of Object.entries(db.depts)) {
    if (!DEPT[key]) continue;
    for (const p of dp.projects || []) for (const u of p.updates || []) if ((u.date || '') >= from && u.date <= d) feed.push({ type: u.source === 'dpr' ? 'update' : 'sheet', at: u.at || 0, date: u.date, uid: db.users.find((x) => x.name === u.by)?.id || '', who: u.by, dept: key, project: p.name.trim(), projectId: p.id, text: u.text });
  }
  for (const r of db.dprs) if (r.date >= from && r.summary) feed.push({ type: 'dpr', at: r.at, date: r.date, uid: r.uid, who: name(r.uid), dept: r.dept, text: r.summary });
  feed.sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at);

  const people = staff.map((u) => {
    const a = att(u, d), ts = db.tasks.filter((t) => t.uid === u.id), done = ts.filter((t) => t.doneAt && t.doneAt >= fromMs);
    const lastDpr = db.dprs.filter((x) => x.uid === u.id).sort((x, y) => y.date.localeCompare(x.date))[0];
    const handled = deptsOf(u).reduce((n, k) => n + (DEPT[k].own ? (db.depts[k]?.projects || []).filter((p) => handledBy(p, DEPT[k].own, u)).length : 0), 0);
    return {
      id: u.id, name: u.name, role: u.role, departments: deptsOf(u).map((k) => DEPT[k].name), deptKeys: deptsOf(u),
      today: onLeave(u.id, d) ? 'leave' : a?.in ? (a.out ? 'out' : 'in') : 'absent', in: a?.in || null, out: a?.out || null, geo: a?.geo || null,
      flags: a ? rules.flags(a) : {}, markedLeave: db.leaves.some((l) => l.uid === u.id && l.source === 'hr' && l.from === d), tasksToday: rules.tasksToday(u.id, d),
      dprToday: db.dprs.some((x) => x.uid === u.id && x.date === d), lastDpr: lastDpr?.date || null,
      open: ts.filter((t) => !t.doneAt).length, overdue: ts.filter((t) => !t.doneAt && now() > t.dueAt).length,
      done: done.length, onTime: done.filter((t) => t.doneAt <= t.dueAt).length, rating: avg(done.map(ratingFor)),
      updates: feed.filter((f) => f.uid === u.id && (f.type === 'update' || f.type === 'task')).length,
      daysPresent: db.attendance.filter((x) => x.uid === u.id && x.date >= from && x.in).length, handled, compoff: compoffBalance(u.id),
    };
  });
  // what HR should look at now
  const attention = [];
  for (const t of db.tasks) if (!t.doneAt && now() > t.dueAt) attention.push({ kind: 'overdue', uid: t.uid, who: name(t.uid), text: t.title, project: t.project || '', since: t.dueAt });
  for (const u of staff) {
    const t = att(u, d), f = t ? rules.flags(t) : {};
    if (f.late && !f.lateOk) attention.push({ kind: 'late', uid: u.id, who: u.name, text: `Logged in ${minText(f.late)} late today${f.latePending ? ' – permission asked' : ' – no permission'}`, since: t.in });
    if (f.early && !f.earlyOk) attention.push({ kind: 'early', uid: u.id, who: u.name, text: `Logged out ${minText(f.early)} early today${f.earlyPending ? ' – permission asked' : ' – no permission'}`, since: t.out });
    const y = att(u, yest);
    if (y?.in && !y.out) attention.push({ kind: 'nocheckout', uid: u.id, who: u.name, text: 'Did not check out yesterday', since: y.in });
    if (y?.in && !db.dprs.some((x) => x.uid === u.id && x.date === yest)) attention.push({ kind: 'nodpr', uid: u.id, who: u.name, text: 'Worked yesterday but sent no DPR' });
  }
  const order = ['late', 'early', 'overdue', 'nodpr', 'nocheckout'];
  attention.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.since || 0) - (b.since || 0));
  const depts = DEPARTMENTS.map((x) => {
    const ps = (db.depts[x.key]?.projects || []).filter((p) => statusKey(p) !== 'people'), mem = people.filter((p) => p.deptKeys.includes(x.key));
    const status = {}; for (const p of ps) { const k = statusKey(p); status[k] = (status[k] || 0) + 1; }
    const last = feed.find((f) => f.dept === x.key && f.project);
    return {
      key: x.key, name: x.name, staff: mem.length, present: mem.filter((p) => p.today === 'in' || p.today === 'out').length, dprToday: mem.filter((p) => p.dprToday).length,
      open: mem.reduce((n, p) => n + p.open, 0), overdue: mem.reduce((n, p) => n + p.overdue, 0), done: feed.filter((f) => f.dept === x.key && f.type === 'task').length,
      updates: feed.filter((f) => f.dept === x.key && (f.type === 'update' || f.type === 'sheet')).length,
      projects: ps.length, status, last: last ? { date: last.date, project: last.project, text: last.text, who: last.who } : null,
    };
  });
  const codes = (db.codes || []).filter((c) => c.exp > now() && c.kind !== 'reset').length;
  return {
    date: d, days: range, from, people, attention: attention.slice(0, 40), depts, feed: feed.slice(0, 300),
    office: rules.info(), holiday: rules.isHoliday(d), workingDay: rules.workingDay(d),
    kpi: {
      staff: people.length, present: people.filter((p) => p.today === 'in' || p.today === 'out').length, onLeave: people.filter((p) => p.today === 'leave').length,
      dprToday: people.filter((p) => p.dprToday).length, overdue: people.reduce((n, p) => n + p.overdue, 0), done: feed.filter((f) => f.type === 'task').length,
      updates: feed.filter((f) => f.type === 'update' || f.type === 'sheet').length,
      waiting: db.leaves.filter((l) => l.status === 'pending').length + db.compoffs.filter((c) => c.status === 'pending').length + db.permissions.filter((p) => p.status === 'pending').length + codes, codes,
      late: people.filter((p) => (p.flags.late && !p.flags.lateOk) || (p.flags.early && !p.flags.earlyOk)).length,
    },
  };
}));
// One person: attendance, tasks, DPRs and projects
router.get('/api/hr/person/:id', mgr, h((req) => {
  const u = userById(req.params.id);
  if (!u) throw err(404, 'Not found');
  const d = u.active === false && u.removedAt ? new Date(u.removedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : today(), from = dayBefore(d, 29);
  const ts = db.tasks.filter((t) => t.uid === u.id).sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || (b.doneAt || b.dueAt) - (a.doneAt || a.dueAt)).slice(0, req.query.all ? 300 : 40).map(taskOut);
  const many = req.query.all ? 60 : 10;
  const done = ts.filter((t) => t.doneAt);
  const days = []; for (let i = 13; i >= 0; i--) { const day = dayBefore(d, i), a = db.attendance.find((x) => x.uid === u.id && x.date === day), f = a ? rules.flags(a) : {}; days.push({ date: day, in: a?.in || null, out: a?.out || null, geo: a?.geo || null, leave: onLeave(u.id, day), dpr: db.dprs.some((x) => x.uid === u.id && x.date === day), red: Boolean((f.late && !f.lateOk) || (f.early && !f.earlyOk)), off: !rules.workingFor(u.id, day) }); }
  const projects = [];
  for (const k of Object.keys(db.depts)) {
    if (!DEPT[k]) continue;
    for (const p of db.depts[k].projects || []) {
      const mine = (DEPT[k].own && handledBy(p, DEPT[k].own, u)), ups = (p.updates || []).filter((x) => x.by === u.name);
      if (mine || ups.length) projects.push({ id: p.id, dept: DEPT[k].name, name: p.name.trim(), status: statusKey(p), handled: Boolean(mine), updates: ups.length, last: ups.sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0] || null });
    }
  }
  return {
    user: pub(u), departments: deptsOf(u).map((k) => DEPT[k].name), compoff: compoffBalance(u.id),
    stats: { daysPresent: db.attendance.filter((x) => x.uid === u.id && x.date >= from && x.in).length, dprs: db.dprs.filter((x) => x.uid === u.id && x.date >= from).length, done: done.length, onTime: done.filter((t) => t.rating === 5).length, rating: avg(done.map((t) => t.rating)), open: ts.filter((t) => !t.doneAt).length, overdue: ts.filter((t) => t.overdue).length },
    days, tasks: ts, projects,
    dprs: db.dprs.filter((x) => x.uid === u.id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, many).map((x) => ({ date: x.date, dept: DEPT[x.dept]?.name || '', summary: x.summary, items: x.items })),
    poas: (db.poas || []).filter((x) => x.uid === u.id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, many).map((x) => ({ date: x.date, dept: DEPT[x.dept]?.name || '', items: x.items })),
    leaves: db.leaves.filter((l) => l.uid === u.id).sort((a, b) => b.at - a.at).slice(0, 5),
  };
}));

router.get('/api/hr/person/:id/sheets', mgr, h(async (req) => {
  const u = userById(req.params.id);
  if (!u) throw err(404, 'Not found');
  if (!hasSources(u)) return { sheets: [], more: 0, problems: [] };
  const { sheets, problems } = await sheetsOf(u);
  const d7 = dayBefore(today(), 6), d30 = dayBefore(today(), 29), MAX = 12;
  const out = await Promise.all(sheets.slice(0, MAX).map(async (s) => {
    try { return { title: s.title, url: s.url, from: s.from, ...sheetSummary(await userSheetReader(s.sid), d7, d30) }; } catch (e) { return { title: s.title, url: s.url, from: s.from, error: e.message }; }
  }));
  return { sheets: out, more: Math.max(0, sheets.length - MAX), problems: problems.map((p) => p.error) };
}));
// what a person's sheet says, in short: entries this week / month, the average rating, the latest lines
function sheetSummary(d, d7, d30) {
  const r = { tabs: d.tabs.length, rows: 0, entries: 0, week: 0, month: 0, rating: null, last: null, recent: [] };
  const ratings = [], dated = [];
  const line = (t, row) => row.filter((c, j) => c && j !== t.dateCol && j !== t.ratingCol).join(' · ').replace(/\n/g, ' ').slice(0, 220);
  for (const t of d.tabs) {
    r.rows += t.rows.length;
    t.rows.forEach((row, i) => {
      const dt = t.dates[i];
      if (!dt) return;
      r.entries++;
      if (dt >= d7) r.week++;
      const rt = t.ratingCol > -1 ? parseFloat(row[t.ratingCol]) : NaN;
      if (dt >= d30) { r.month++; if (rt >= 1 && rt <= 5) ratings.push(rt); }
      dated.push({ date: dt, tab: t.title, text: line(t, row), rating: rt >= 1 && rt <= 5 ? rt : null });
    });
  }
  dated.sort((a, b) => b.date.localeCompare(a.date));
  r.last = dated[0]?.date || null;
  r.rating = ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null;
  r.recent = dated.slice(0, 5);
  if (!r.recent.length) { // no dates in the sheet: its last rows (people add at the bottom)
    const t = [...d.tabs].sort((a, b) => b.rows.length - a.rows.length)[0];
    if (t) r.recent = t.rows.slice(-3).reverse().map((row) => ({ date: null, tab: t.title, text: line(t, row), rating: null })).filter((x) => x.text);
  }
  return r;
}

// HR / admin: sign-up and reset codes waiting to be passed on
router.get('/api/codes', mgr, h(() => ({ codes: (db.codes || []).filter((c) => c.exp > now() && c.kind !== 'reset').map((c) => ({ id: c.id, kind: c.kind, name: c.name, email: c.email, phone: c.phone || '', dept: DEPT[c.dept]?.name || '', code: c.code, at: c.at, exp: c.exp })) })));
router.delete('/api/codes/:id', mgr, h((req) => { db.codes = (db.codes || []).filter((c) => c.id !== req.params.id); save(); }));

// HR / admin: employees
router.get('/api/users', mgr, h(() => ({ users: db.users.map((u) => ({ ...pub(u), lastLoginAt: u.lastLoginAt || null })), nextId: nextEmpId() })));
router.post('/api/users', mgr, h((req) => {
  if (req.body.role === 'admin' && req.u.role !== 'admin') throw err(403, 'Only an admin can add an admin');
  const b = req.body, id = String(b.empId || '').trim().toUpperCase();
  if (id && db.users.some((x) => String(x.empId || '').toUpperCase() === id)) throw err(400, `${id} is already someone’s Employee ID`);
  if (b.doj && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.doj))) throw err(400, 'Date of joining: pick a date');
  const u = addUser(b);
  setDetails(u, Object.fromEntries(['empId', 'designation', 'doj', 'weekOff'].filter((k) => b[k] !== undefined && b[k] !== '').map((k) => [k, b[k]])));
  save();
  return pub(u);
}));
// the attendance register's details – Employee ID (no two people share one), designation, DOJ, week-off days
function setDetails(u, b) {
  if (b.empId !== undefined) {
    const id = String(b.empId).trim().toUpperCase().slice(0, 20);
    const other = id && db.users.find((x) => x !== u && String(x.empId || '').toUpperCase() === id);
    if (other) throw err(400, `${id} is already ${other.name}’s Employee ID`);
    u.empId = id;
    if (id) claimWaiting(u, id);
  }
  if (b.designation !== undefined) u.designation = String(b.designation).trim().slice(0, 60);
  if (b.reportsTo !== undefined) u.reportsTo = String(b.reportsTo).trim().slice(0, 60);
  if (b.doj !== undefined) { const d = String(b.doj || ''); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw err(400, 'Date of joining: pick a date'); u.doj = d; }
  if (b.weekOff !== undefined) {
    const w = [...new Set((Array.isArray(b.weekOff) ? b.weekOff : []).map(Number).filter((n) => n >= 0 && n <= 6))].sort();
    const team = rules.teamOffDays(b.departments ? { ...u, departments: b.departments } : u);
    if (!w.length || w.join() === [...team].sort().join()) { u.weekOff = []; delete u.weekOffOwn; } else if (w.join() !== (u.weekOff || []).join() || u.weekOffOwn) { u.weekOff = w; u.weekOffOwn = true; }
  }
}
router.patch('/api/users/:id', mgr, h((req) => {
  const u = userById(req.params.id);
  if (!u) throw err(404, 'Not found');
  if ((u.role === 'admin' || req.body.role === 'admin') && req.u.role !== 'admin') throw err(403, 'Only an admin can change an admin');
  if (req.body.name) u.name = String(req.body.name);
  if (req.body.email !== undefined) {
    const e = String(req.body.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw err(400, 'Enter a valid email');
    if (db.users.some((x) => x !== u && x.email === e)) throw err(400, 'An employee with this email already exists');
    u.email = e;
  }
  if (req.body.sheetName !== undefined) u.sheetName = String(req.body.sheetName).trim();
  setDetails(u, req.body);
  if (req.body.phone !== undefined) {
    const raw = String(req.body.phone || '').trim(), p = require('./store').normPhone(raw);
    if (raw && !p) throw err(400, 'Enter a 10-digit Indian mobile number');
    const other = p && db.users.find((x) => x !== u && x.active !== false && phonesOf(x).includes(p));
    if (other) throw err(400, `${fmtPhone(p)} is already ${other.name}’s number`);
    u.phone = p ? fmtPhone(p) : '';
  }
  if (req.body.phones !== undefined) u.phones = extraPhones(req.body.phones, u);
  if (req.body.role && ['employee', 'hr', 'admin'].includes(req.body.role)) {
    if (u.role === 'admin' && req.body.role !== 'admin' && !db.users.some((x) => x !== u && x.role === 'admin' && x.active !== false)) throw err(400, 'Keep at least one admin – make someone else admin first');
    u.role = req.body.role;
  }
  if (Array.isArray(req.body.departments)) u.departments = req.body.departments.filter((d) => DEPT[d]);
  if (req.body.active !== undefined) {
    // "Remove": they can't sign in and nothing new is tracked (no rules, no emails, no call matching); everything they
    // did stays in the records under their name, and HR can open it under Employees → Removed employees
    const on = Boolean(req.body.active);
    if (!on && u === req.u) throw err(400, 'You can’t remove yourself');
    if (!on && u.active !== false) { u.removedAt = now(); u.removedBy = req.u.name; }
    if (on) { delete u.removedAt; delete u.removedBy; }
    u.active = on;
  }
  if (req.body.password) { if (String(req.body.password).length < 6) throw err(400, 'Password must be at least 6 characters'); u.pw = hashPw(req.body.password); }
  save();
  return pub(u);
}));
// Delete permanently: only someone already removed. Their account and everything recorded under them (attendance,
// DPRs, POAs, leave, permissions, tasks, outings …) is erased and can't be brought back.
router.delete('/api/users/:id', mgr, h((req) => {
  const u = userById(req.params.id);
  if (!u) throw err(404, 'Not found');
  if (u === req.u) throw err(400, 'You can’t delete yourself');
  if (u.active !== false) throw err(400, 'Remove them first – only removed employees can be deleted permanently');
  if (u.role === 'admin' && req.u.role !== 'admin') throw err(403, 'Only an admin can delete an admin');
  if (String(req.body?.confirm || '').trim().toLowerCase() !== String(u.name).trim().toLowerCase()) throw err(400, 'Type their name exactly to confirm');
  let records = 0;
  for (const [k, v] of Object.entries(db)) {
    if (k === 'users' || !Array.isArray(v)) continue;
    const keep = v.filter((x) => !(x && typeof x === 'object' && x.uid === u.id));
    records += v.length - keep.length;
    db[k] = keep;
  }
  db.users = db.users.filter((x) => x !== u);
  save();
  console.log(`[crm] ${req.u.name} permanently deleted employee ${u.id} (${records} records)`);
  return { ok: true, records };
}));
router.post('/api/import', mgr, h(() => importFromSheet()));
// The WhatsApp group names shown on the buttons: attendance (login, logout, going out, leave) and reports (POA, DPR).
// WhatsApp opens with the message already written and the person picks that group – a website can't post into a group
// by itself, and a group link opens the group with an empty message box.
router.post('/api/settings/wa', mgr, h((req) => {
  const out = {};
  for (const k of ['attendance', 'reports']) {
    const v = String(req.body[k] || '').trim().replace(/\s+/g, ' ');
    if (/^https?:\/\//i.test(v)) throw err(400, 'Type the group’s name as it shows in WhatsApp (for example 666.govianu), not a link');
    if (v.length > 60) throw err(400, 'That group name is too long');
    if (v) out[k] = v;
  }
  db.settings.waGroups = out; save();
  return out;
}));
// Admin pastes the service-account key (the .json from Google Cloud) once; it is saved on the server only
router.post('/api/google-key', mgr, h((req) => {
  if (req.u.role !== 'admin') throw err(403, 'Only an admin can set the Google key');
  let k;
  try { k = typeof req.body.key === 'string' ? JSON.parse(req.body.key) : req.body.key; } catch { throw err(400, 'That is not the .json key file – open it in Notepad, copy everything and paste it'); }
  if (!k || k.type !== 'service_account' || !/@.+\.iam\.gserviceaccount\.com$/.test(k.client_email || '') || !/BEGIN PRIVATE KEY/.test(k.private_key || '')) throw err(400, 'This is not a service-account key. In Google Cloud: IAM & Admin → Service Accounts → your account → Keys → Add key → JSON.');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, JSON.stringify(k), { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch {}
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_SERVICE_ACCOUNT_FILE === KEY_FILE || !fs.existsSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE)) process.env.GOOGLE_SERVICE_ACCOUNT_FILE = KEY_FILE;
  driveClient = null; for (const x of Object.keys(driveCache)) delete driveCache[x]; driveMemo.clear();
  startSheetSync();
  return { ok: true, email: k.client_email };
}));
router.post('/api/expected', mgr, h((req) => { const r = addExpected(req.body || {}); if (r.status !== 'has-account') syncSoon(); return r; }));
router.delete('/api/expected/:id', mgr, h((req) => { db.expected = (db.expected || []).filter((x) => x.id !== req.params.id); if (db.sheetRows?.byUser) delete db.sheetRows.byUser['x:' + req.params.id]; save(); return { ok: true }; }));

// every number of everyone in the employee dashboard (main + extra SIMs): their calls / WhatsApps to Govianu are tests, not customers
const staffPhones = () => new Set(db.users.filter((u) => u.active !== false).flatMap(phonesOf));
// ── Kept across restarts (every update restarts the server): the copies of Google data – each person's sheet, Drive
// lists, the inductions, the inventory – so the first visits after an update open at once instead of waiting for Google.
// They are read again in the background as usual.
const WARM = path.join(DATA_DIR, 'crm-warm.json');
function warmSave() {
  try {
    const o = { at: now(), sheetWork: [...sheetWork], driveCache: Object.fromEntries(Object.entries(driveCache).map(([k, v]) => [k, { at: v.at, files: v.files }])), driveMemo: [...driveMemo].map(([k, v]) => [k, { at: v.at, files: v.files }]),
      indCache: [...indCache].map(([k, v]) => [k, { at: v.at, m: v.m }]), invCache: invCache ? { at: invCache.at, sid: invCache.sid, data: invCache.data } : null };
    fs.writeFileSync(WARM + '.tmp', JSON.stringify(o)); fs.renameSync(WARM + '.tmp', WARM);
  } catch (e) { console.error('[crm warm]', e.message); }
}
(() => {
  try {
    const o = JSON.parse(fs.readFileSync(WARM, 'utf8'));
    if (!o || now() - o.at > 24 * 3600_000) return; // a day old: read fresh
    for (const [k, v] of o.sheetWork || []) if (!sheetWork.has(k)) sheetWork.set(k, v);
    for (const [k, v] of Object.entries(o.driveCache || {})) if (!driveCache[k]) driveCache[k] = v;
    for (const [k, v] of o.driveMemo || []) if (!driveMemo.has(k)) driveMemo.set(k, v);
    for (const [k, v] of o.indCache || []) if (!indCache.has(k)) indCache.set(k, v);
    if (!invCache && o.invCache) invCache = o.invCache;
  } catch { /* first start */ }
})();
setInterval(warmSave, 5 * 60_000).unref();
module.exports = { alertCard, webEnquiry: (r) => webenq.add(r), leadsData, teamLeads, sheetSync, staffPhones, linkCallyzerPhone, undoNameLinks, router, addExpected, rules, onLeave, startRules: () => { rules.start(); startEod(); worktime.startTimer(); startReachMail(); if (callyzer.start()) console.log('[crm] Callyzer call sync on'); }, setDriveSearch: (fn) => { driveSearch = fn; driveSearchSet = true; driveMemo.clear(); }, setDriveLister: (fn) => { driveLister = fn; }, setMailer: (fn) => { mailer = fn; mailReady = () => true; }, gmail, setUserSheetFetch: (fn) => { userSheetFetch = fn; userSheetCache.clear(); }, setFolderLister: (fn) => { folderLister = fn; folderCache.clear(); }, parseMine, addUser, importTab, importTabs, importAll, importFromSheet, startSheetSync, sheet, eodReport, sendEod, reachMail, sendReachMail, reachCard, reachCardOf, reachAssignedNotify, reachNewNotify, sendGroupCard, flushGroupCards, flushStaffTexts, reachRemindTick, reachCalled, pickedUpMail, leadsData, setSmtpSend: (fn) => { smtpSend = fn; }, DEPARTMENTS, db, save, flush: () => { dbFile.flush(); callyzer.flush(); warmSave(); } };
