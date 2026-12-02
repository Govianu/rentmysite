// Govianu CRM: employee dashboard for the Govianu departments (Sales, Legal, Govt works, Digital, …).
// Employees sign in with email + password and choose their department. Each day: attendance (check in / out),
// up to 5 priority tasks with a completion time (done on time = rating 5), the daily progress report (DPR), leave
// requests and comp-off (extra days worked that can be taken as leave). Each department keeps its projects and every
// update (imported from the "ALL DEPT TASKS" sheet, then added from DPRs), so a new joinee can read what happened.
// Admin and HR see every department: team overview, approvals, attendance register, employees, import.
// Data: data/crm.json (separate from the leads hub).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'crm.json');
const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const COOKIE = 'crm_session';
const SHEET_ID = process.env.CRM_SHEET_ID || '1OAmtvZhfx1B_FNAb1u8jDA2JMke9oy9kYp7bzZRgT6o';
const MAX_TASKS = 5;

// The departments, the sheet tab each one is imported from, and its folders in the Govianu Drive
// ("2027 ALL DEPT" folder). The first folder is the department's main folder; its files are listed on the Department page.
const F = (name, id) => ({ name, id, url: 'https://drive.google.com/drive/folders/' + id });
const DEPARTMENTS = [
  { key: 'sales', name: 'Sales', tab: 'SALES.2027', drive: [F('Govianu.sales', '1zTfQjnjisu5ZCwNNRcEsBTh9LhTU94lD'), F('2026.Sales', '1OtVDONJzdXLscuFT9vVqO1_A4Vq_S5wd')] },
  { key: 'legal', name: 'Legal', tab: 'LEGAL.2027', drive: [F('Govianu.legal', '1UqFYS8PY81ciBH2h_5Hg-ljTfQPsljPW'), F('2027 legal projects', '1GioXGe8liAZcn74Vn5yF9zo6UA121scg'), F('2027 court case', '186__Y2Go0hiZ3klNbBwlq22O4fQI-j4P'), F('2026 Legal team', '1Mxb_UG_Fn61OS2-sBBiGkZwM9RkSS5uM'), F('Empanelled associates', '1Fd8c8M--MXO5DwLnKxV8JFBWNBKNoIA3')] },
  { key: 'cases', name: 'Cases', tab: 'CASE.2027', drive: [F('2027 court case', '186__Y2Go0hiZ3klNbBwlq22O4fQI-j4P')] },
  { key: 'govtworks', name: 'Govt works', tab: 'GOVTWRKS.2027', drive: [F('2027 Govt works', '1SrWSXsjeNpunUyYHp_UKpS0IHHBOgvvq')] },
  { key: 'docproject', name: 'Documents & projects', tab: 'DOCPROJECT.2027' },
  { key: 'digital', name: 'Digital marketing', tab: 'DIGITAL.2027', drive: [F('2027 digital govianu', '16uI9-FfGHHeiEjwLXYcPHOfFjhk4gm_c'), F('Govianu.Digitalmarketing', '1AEnSPaZJCK67YcV6JjDvkx1uGz_14H77'), F('2026 Digital marketing', '1c1tk1d71GQzg-r8fARYvEbZXsHDryXOu')] },
  { key: 'architecture', name: 'Architecture', tab: 'ARCHITECTS', drive: [F('2027 Govianu.Architect', '1CzKnjxcR3Lp-jVhKkIiPMokbntW-_PAq'), F('2027 projects', '1PGU5I6nw6qirOLkYYdpvWKxc-5_hy8YG'), F('Onboarded', '1bGwPFshDaJCb_ooKKldiymt2YoQxeXSC'), F('2027 Architect', '1svb3CdH42-9IYwn4HOX_tAhSK8jqd7MI')] },
  { key: 'funds', name: 'Funds', tab: 'FUNDS.2027' },
  { key: 'execution', name: 'Execution', tab: 'EXECUTION.2027' },
  { key: 'hrop', name: 'HR & operations', tab: 'HR.OP2027', drive: [F('2027 HR operations', '1-zUInTEeAXAcNHwVNiJCDG-uhS3pq1i9'), F('2026 HR', '1NIqVxYRWbKUubGs1tS2HfpOp2oBpty5L')] },
  { key: 'accounts', name: 'Accounts', tab: 'ACCOUNTS', drive: [F('2027 govianu.accounts', '1T1x4XTxb0WI669V409kePmBkegEAXGKD')] },
];
const ALL_DEPT_FOLDER = F('2027 ALL DEPT (all departments)', process.env.CRM_DRIVE_FOLDER || '1PEx6rPZ4Zb48G53EaTN9SdxsYD9XttKh');
const DEPT = Object.fromEntries(DEPARTMENTS.map((d) => [d.key, d]));

// ───────── store ─────────
fs.mkdirSync(DATA_DIR, { recursive: true });
const empty = () => ({ users: [], attendance: [], tasks: [], dprs: [], leaves: [], compoffs: [], depts: {} });
let db;
try { db = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { db = empty(); }
let timer;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
    fs.renameSync(FILE + '.tmp', FILE);
  }, 200);
}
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
const isManager = (u) => u && (u.role === 'admin' || u.role === 'hr');
const pub = (u) => u && { id: u.id, name: u.name, email: u.email, phone: u.phone || '', role: u.role, departments: u.departments || [], active: u.active !== false, joinedAt: u.joinedAt || u.createdAt };
const userById = (id) => db.users.find((u) => u.id === id);

function addUser({ name, email, phone, role = 'employee', departments = [], password }) {
  email = String(email || '').trim().toLowerCase();
  if (!name || !/^[^@\s]+@[^@\s]+$/.test(email)) throw err(400, 'Name and a valid email are needed');
  if (db.users.some((u) => u.email === email)) throw err(400, 'An employee with this email already exists');
  if (!password || String(password).length < 6) throw err(400, 'Password must be at least 6 characters');
  if (!['employee', 'hr', 'admin'].includes(role)) throw err(400, 'Role must be employee, hr or admin');
  const u = { id: uid(), name: String(name).trim(), email, phone: String(phone || ''), role, departments: departments.filter((d) => DEPT[d]), pw: hashPw(password), active: true, createdAt: now(), joinedAt: now() };
  db.users.push(u);
  save();
  return u;
}

// ───────── rules ─────────
// Done by the completion time = 5. Late: within a day 4, within 3 days 3, within a week 2, later 1.
function ratingFor(t) {
  if (!t.doneAt) return null;
  const late = t.doneAt - t.dueAt;
  if (late <= 0) return 5;
  const d = late / 86_400_000;
  return d <= 1 ? 4 : d <= 3 ? 3 : d <= 7 ? 2 : 1;
}
const taskOut = (t) => ({ ...t, rating: ratingFor(t), overdue: !t.doneAt && now() > t.dueAt, userName: userById(t.uid)?.name || '' });
const days = (from, to) => { const out = []; for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10)); return out; };
function compoffBalance(id) {
  const earned = db.compoffs.filter((c) => c.uid === id && c.status === 'approved').reduce((s, c) => s + c.days, 0);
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
function parseTab(rows) {
  const head = (rows[0] || []).map((h) => String(h || '').trim());
  if (/^date$/i.test(head[0] || '')) return parseTaskLog(rows);
  const col = (re) => head.findIndex((h, i) => i > 0 && re.test(h));
  const ci = { pin: col(/GMAP|PIN/i), revenue: col(/REVENUE/i), rating: col(/RATING/i), details: col(/DETAILS/i) };
  const dateCols = head.map((h, i) => ({ i, date: dateFromLabel(h) })).filter((x) => x.date);
  const fieldCols = head.map((h, i) => ({ i, h })).filter((x) => x.i > 0 && x.h && !Object.values(ci).includes(x.i) && !dateFromLabel(x.h));
  const projects = [];
  let section = '';
  for (const r of rows.slice(1)) {
    const name = String(r[0] || '').trim();
    if (!name) continue;
    if (/PROJECTS/i.test(name) && r.slice(1).every((c) => !String(c || '').trim())) { section = name.replace(/GOVIANU/i, '').trim(); continue; }
    const get = (i) => (i >= 0 ? String(r[i] || '').trim() : '');
    const fields = {};
    for (const f of fieldCols) if (get(f.i)) fields[f.h] = get(f.i);
    projects.push({
      key: keyOf(name), name, section, pin: get(ci.pin), revenue: get(ci.revenue), rating: get(ci.rating), details: get(ci.details), fields,
      // "N/A", "NA", "0", "-" in a day column mean nothing happened that day
      updates: dateCols.filter((c) => get(c.i) && !/^(n\/?a|-+|0|nil|none)$/i.test(get(c.i))).map((c) => ({ date: c.date, text: get(c.i), by: 'Sheet', source: 'sheet' })),
    });
  }
  return projects;
}
// Merge into the department: keeps DPR updates, replaces sheet facts, adds sheet updates not seen before
function importTab(deptKey, rows) {
  const dept = (db.depts[deptKey] ||= { projects: [] });
  let added = 0;
  for (const p of parseTab(rows)) {
    let cur = dept.projects.find((x) => x.key === p.key);
    if (!cur) { cur = { id: uid(), updates: [] }; dept.projects.push(cur); }
    const keep = cur.updates || [];
    Object.assign(cur, { ...p, updates: keep });
    for (const u of p.updates) if (!keep.some((k) => k.source === 'sheet' && k.date === u.date && k.text === u.text)) { keep.push({ id: uid(), at: now(), ...u }); added++; }
  }
  dept.importedAt = now();
  save();
  return { projects: dept.projects.length, updatesAdded: added };
}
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
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.files;
  const files = await driveLister(main.id).catch((e) => { console.error('[crm] drive', key, e.message); return null; });
  if (files) driveCache[key] = { at: Date.now(), files };
  return files;
}
async function importFromSheet() {
  const f = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!f || !fs.existsSync(f)) throw err(400, 'GOOGLE_SERVICE_ACCOUNT_FILE is not set in .env – share the sheet with the service account, or use scripts/crm-import.js --file');
  const { GoogleAuth } = require('google-auth-library');
  const c = await new GoogleAuth({ keyFile: f, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] }).getClient();
  const out = {};
  for (const d of DEPARTMENTS) {
    try {
      const r = await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(d.tab + '!A1:AZ400')}` });
      out[d.key] = importTab(d.key, r.data.values || []);
    } catch (e) { out[d.key] = { error: e.message }; }
  }
  return out;
}

// ───────── HTTP ─────────
const router = express.Router();
const h = (fn) => async (req, res) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out ?? { ok: true }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
};
router.get('/', (req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(__dirname, '..', 'public', 'crm.html')));
router.get('/api/departments', (req, res) => res.json({ departments: DEPARTMENTS.map(({ key, name }) => ({ key, name })), setup: !db.users.length }));

const tries = new Map();
router.post('/api/login', h((req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const t = tries.get(email) || { n: 0, at: 0 };
  if (t.n >= 8 && now() - t.at < 15 * 60_000) throw err(429, 'Too many tries. Wait 15 minutes or ask HR to reset your password.');
  const u = db.users.find((x) => x.email === email && x.active !== false);
  if (!u || !checkPw(req.body.password, u.pw)) { tries.set(email, { n: t.n + 1, at: now() }); throw err(401, 'Wrong email or password'); }
  tries.delete(email);
  const dept = String(req.body.dept || '');
  if (dept === 'all' ? !isManager(u) : !DEPT[dept] || (!isManager(u) && !(u.departments || []).includes(dept))) throw err(403, dept === 'all' ? 'Only HR and admin can open all departments' : 'You are not in this department. Choose your department, or ask HR to add you.');
  u.lastLoginAt = now();
  save();
  res.cookie(COOKIE, jwt.sign({ uid: u.id, dept }, SECRET, { expiresIn: '12h' }), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 12 * 3600_000, path: '/' });
  return { ok: true };
}));
router.post('/api/logout', (req, res) => { res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });

// Everything below needs a signed-in employee
router.use('/api', (req, res, next) => {
  try {
    const s = jwt.verify(req.cookies?.[COOKIE] || '', SECRET);
    const u = userById(s.uid);
    if (!u || u.active === false) throw new Error('signed out');
    req.u = u; req.dept = s.dept; req.mgr = isManager(u);
    next();
  } catch { res.status(401).json({ error: 'Please sign in' }); }
});
const mgr = (req, res, next) => (req.mgr ? next() : res.status(403).json({ error: 'HR or admin only' }));
// Whose data: managers may pass ?uid=; employees always get their own
const whoFor = (req) => (req.mgr && req.query.uid ? req.query.uid : req.u.id);
const inDept = (req, list) => (req.dept === 'all' ? list : list.filter((x) => !x.dept || x.dept === req.dept));

router.get('/api/me', h((req) => ({
  me: pub(req.u), dept: req.dept, deptName: req.dept === 'all' ? 'All departments' : DEPT[req.dept]?.name, manager: req.mgr, today: today(),
  compoffBalance: compoffBalance(req.u.id), maxTasks: MAX_TASKS,
  departments: DEPARTMENTS.map(({ key, name }) => ({ key, name })),
  people: req.mgr ? db.users.filter((u) => u.active !== false).map((u) => ({ id: u.id, name: u.name, departments: u.departments })) : undefined,
})));
router.post('/api/password', h((req) => {
  if (!checkPw(req.body.old, req.u.pw)) throw err(400, 'Current password is wrong');
  if (String(req.body.new || '').length < 6) throw err(400, 'New password must be at least 6 characters');
  req.u.pw = hashPw(req.body.new); save();
}));

// Attendance
router.post('/api/attendance/in', h((req) => {
  const d = today();
  let a = db.attendance.find((x) => x.uid === req.u.id && x.date === d);
  if (a?.in) throw err(400, 'Already checked in today');
  if (!a) { a = { id: uid(), uid: req.u.id, date: d }; db.attendance.push(a); }
  a.in = now(); a.dept = req.dept === 'all' ? '' : req.dept; save();
  return a;
}));
router.post('/api/attendance/out', h((req) => {
  const a = db.attendance.find((x) => x.uid === req.u.id && x.date === today());
  if (!a?.in) throw err(400, 'Check in first');
  a.out = now(); save();
  return a;
}));
router.get('/api/attendance', h((req) => {
  const month = String(req.query.month || today().slice(0, 7));
  const all = req.mgr && req.query.all;
  const rows = db.attendance.filter((a) => a.date.startsWith(month) && (all || a.uid === whoFor(req)));
  const leaves = db.leaves.filter((l) => l.status === 'approved' && (all || l.uid === whoFor(req)) && (l.from.startsWith(month) || l.to.startsWith(month)));
  return { month, rows, leaves };
}));
// HR fixes a day (forgot to check out, worked from site, absent…)
router.post('/api/attendance/fix', mgr, h((req) => {
  const { uid: who, date, inTime, outTime, note } = req.body;
  if (!userById(who) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw err(400, 'Choose the employee and the date');
  let a = db.attendance.find((x) => x.uid === who && x.date === date);
  if (!a) { a = { id: uid(), uid: who, date }; db.attendance.push(a); }
  const at = (t) => (t ? new Date(`${date}T${t}:00+05:30`).getTime() : undefined);
  if (inTime !== undefined) a.in = at(inTime);
  if (outTime !== undefined) a.out = at(outTime);
  a.fixedBy = req.u.name; a.note = String(note || ''); save();
  return a;
}));

// Priority tasks (max 5 open per employee)
router.get('/api/tasks', h((req) => {
  let list = db.tasks.filter((t) => (req.mgr && req.query.all ? true : t.uid === whoFor(req)));
  if (req.mgr && req.query.all) list = inDept(req, list);
  return { tasks: list.sort((a, b) => Boolean(a.doneAt) - Boolean(b.doneAt) || a.dueAt - b.dueAt).slice(0, 300).map(taskOut) };
}));
router.post('/api/tasks', h((req) => {
  const who = req.mgr && req.body.uid ? req.body.uid : req.u.id;
  if (!userById(who)) throw err(400, 'Unknown employee');
  const title = String(req.body.title || '').trim();
  const dueAt = Date.parse(req.body.dueAt);
  if (!title || !dueAt) throw err(400, 'Write the task and its completion time');
  if (db.tasks.filter((t) => t.uid === who && !t.doneAt).length >= MAX_TASKS) throw err(400, `Only ${MAX_TASKS} priority tasks at a time – finish one first`);
  const t = { id: uid(), uid: who, title, project: String(req.body.project || ''), dept: req.dept === 'all' ? (userById(who).departments || [])[0] || '' : req.dept, dueAt, createdAt: now(), by: req.u.name };
  db.tasks.push(t); save();
  return taskOut(t);
}));
router.patch('/api/tasks/:id', h((req) => {
  const t = db.tasks.find((x) => x.id === req.params.id);
  if (!t || (t.uid !== req.u.id && !req.mgr)) throw err(404, 'Task not found');
  if (req.body.done !== undefined) t.doneAt = req.body.done ? now() : undefined;
  if (req.mgr) {
    if (req.body.title) t.title = String(req.body.title);
    if (req.body.dueAt) t.dueAt = Date.parse(req.body.dueAt) || t.dueAt;
  }
  save();
  return taskOut(t);
}));
router.delete('/api/tasks/:id', h((req) => {
  const i = db.tasks.findIndex((x) => x.id === req.params.id && (req.mgr || (x.uid === req.u.id && !x.doneAt)));
  if (i < 0) throw err(404, 'Task not found');
  db.tasks.splice(i, 1); save();
}));

// DPR: one per employee per day; project lines also go into the department's project history
router.get('/api/dpr', h((req) => {
  let list = db.dprs.filter((d) => (req.mgr && req.query.all ? true : d.uid === whoFor(req)));
  if (req.mgr && req.query.all) list = inDept(req, list);
  if (req.query.date) list = list.filter((d) => d.date === req.query.date);
  return { dprs: list.sort((a, b) => b.at - a.at).slice(0, 200).map((d) => ({ ...d, userName: userById(d.uid)?.name || '', deptName: DEPT[d.dept]?.name || '' })) };
}));
router.post('/api/dpr', h((req) => {
  const dept = req.dept === 'all' ? String(req.body.dept || '') : req.dept;
  if (!DEPT[dept]) throw err(400, 'Choose the department for this report');
  const summary = String(req.body.summary || '').trim();
  const items = (Array.isArray(req.body.items) ? req.body.items : []).filter((i) => i && String(i.text || '').trim()).slice(0, 30);
  if (!summary && !items.length) throw err(400, 'Write what you did today');
  const d = today();
  let r = db.dprs.find((x) => x.uid === req.u.id && x.date === d && x.dept === dept);
  if (!r) { r = { id: uid(), uid: req.u.id, date: d, dept }; db.dprs.push(r); }
  Object.assign(r, { summary, items: items.map((i) => ({ projectId: String(i.projectId || ''), text: String(i.text).trim() })), at: now() });
  const projects = db.depts[dept]?.projects || [];
  for (const p of projects) p.updates = (p.updates || []).filter((u) => u.dprId !== r.id);
  for (const i of r.items) {
    const p = projects.find((x) => x.id === i.projectId);
    if (p) p.updates.push({ id: uid(), date: d, at: now(), text: i.text, by: req.u.name, source: 'dpr', dprId: r.id });
  }
  save();
  return r;
}));

// Department knowledge: projects and every update, newest first
router.get('/api/dept/:key', h(async (req) => {
  const key = req.params.key;
  if (!DEPT[key]) throw err(404, 'Unknown department');
  if (!req.mgr && req.dept !== key && !(req.u.departments || []).includes(key)) throw err(403, 'Not your department');
  const d = db.depts[key] || { projects: [] };
  const members = db.users.filter((u) => (u.departments || []).includes(key) && u.active !== false).map((u) => ({ name: u.name, role: u.role }));
  const drive = { folders: DEPT[key].drive || [], all: ALL_DEPT_FOLDER, sheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, tab: DEPT[key].tab, files: await driveFiles(key) };
  return { key, name: DEPT[key].name, importedAt: d.importedAt || null, members, drive, projects: d.projects.map((p) => ({ ...p, updates: [...(p.updates || [])].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0)) })) };
}));

// Leave and comp-off
router.get('/api/leaves', h((req) => {
  const all = req.mgr && req.query.all;
  const mine = (x) => all || x.uid === whoFor(req);
  const name = (x) => ({ ...x, userName: userById(x.uid)?.name || '' });
  return { leaves: db.leaves.filter(mine).sort((a, b) => b.at - a.at).map(name), compoffs: db.compoffs.filter(mine).sort((a, b) => b.at - a.at).map(name), balance: compoffBalance(whoFor(req)) };
}));
router.post('/api/leaves', h((req) => {
  const { from, to = from, type = 'casual', reason = '' } = req.body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || to < from) throw err(400, 'Choose the leave dates');
  if (!['casual', 'sick', 'comp-off', 'unpaid'].includes(type)) throw err(400, 'Unknown leave type');
  if (type === 'comp-off' && days(from, to).length > compoffBalance(req.u.id)) throw err(400, `Not enough comp-off: you have ${compoffBalance(req.u.id)} day(s)`);
  const l = { id: uid(), uid: req.u.id, from, to, type, reason: String(reason), status: 'pending', at: now() };
  db.leaves.push(l); save();
  return l;
}));
router.post('/api/compoffs', h((req) => {
  const { date, hours, reason = '' } = req.body;
  const hrs = Number(hours);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !(hrs > 0 && hrs <= 16)) throw err(400, 'Give the date you worked and the hours');
  const c = { id: uid(), uid: req.u.id, date, hours: hrs, days: hrs >= 8 ? 1 : hrs >= 4 ? 0.5 : 0, reason: String(reason), status: 'pending', at: now() };
  db.compoffs.push(c); save();
  return c;
}));
router.patch('/api/leaves/:id', mgr, h((req) => {
  const l = db.leaves.find((x) => x.id === req.params.id) || db.compoffs.find((x) => x.id === req.params.id);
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
      in: a?.in || null, out: a?.out || null, onLeave: onLeave(u.id, d),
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

// HR / admin: employees
router.get('/api/users', mgr, h(() => ({ users: db.users.map((u) => ({ ...pub(u), lastLoginAt: u.lastLoginAt || null })) })));
router.post('/api/users', mgr, h((req) => {
  if (req.body.role === 'admin' && req.u.role !== 'admin') throw err(403, 'Only an admin can add an admin');
  return pub(addUser(req.body));
}));
router.patch('/api/users/:id', mgr, h((req) => {
  const u = userById(req.params.id);
  if (!u) throw err(404, 'Not found');
  if ((u.role === 'admin' || req.body.role === 'admin') && req.u.role !== 'admin') throw err(403, 'Only an admin can change an admin');
  if (req.body.name) u.name = String(req.body.name);
  if (req.body.phone !== undefined) u.phone = String(req.body.phone);
  if (req.body.role && ['employee', 'hr', 'admin'].includes(req.body.role)) u.role = req.body.role;
  if (Array.isArray(req.body.departments)) u.departments = req.body.departments.filter((d) => DEPT[d]);
  if (req.body.active !== undefined) u.active = Boolean(req.body.active);
  if (req.body.password) { if (String(req.body.password).length < 6) throw err(400, 'Password must be at least 6 characters'); u.pw = hashPw(req.body.password); }
  save();
  return pub(u);
}));
router.post('/api/import', mgr, h(() => importFromSheet()));

module.exports = { router, setDriveLister: (fn) => { driveLister = fn; }, addUser, importTab, importFromSheet, DEPARTMENTS, db, save, flush: () => { clearTimeout(timer); fs.writeFileSync(FILE, JSON.stringify(db)); } };
