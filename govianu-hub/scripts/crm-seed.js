// Employee dashboard: create many accounts at once from a roster file kept on the server (never in git).
//   pm2 stop govianu-hub && node scripts/crm-seed.js /path/roster.json [--sheet <Google Sheet link>]; pm2 start govianu-hub
// roster.json: [{ "name": "Asha", "email": "asha@example.com", "departments": ["sales"], "role": "employee",
//                 "sheetName": "Asha, Asha K" }]   (sheetName = every spelling of the name used in the sheet)
// New people get a random first password, printed once here. They change it in "My profile".
// People who already have an account keep their password; only their departments / sheet names are updated.
// People with no email get no account: they go on HR's "Not signed up yet" list (Sheet page) with the rows found
// for them. When they sign up with that name, the departments, sheet spellings and rows become theirs.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs'), net = require('net'), crypto = require('crypto');

const args = process.argv.slice(2);
const sheetAt = args.indexOf('--sheet');
const sheetLink = sheetAt >= 0 ? args.splice(sheetAt, 2)[1] : '';
const file = args[0];
if (!file) { console.error('Usage: node scripts/crm-seed.js roster.json [--sheet <link>]'); process.exit(1); }

const port = Number(process.env.PORT || 4100);
const probe = net.connect(port, '127.0.0.1');
probe.on('connect', () => { probe.destroy(); console.error(`The hub is running on port ${port}. Stop it first: pm2 stop govianu-hub`); process.exit(1); });
probe.on('error', () => run());

function password() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'Gv-' + Array.from(crypto.randomBytes(8), (b) => abc[b % abc.length]).join('');
}

function run() {
  const crm = require('../lib/crm');
  const { sheetIdFrom } = require('../lib/crm-sheet');
  const roster = JSON.parse(fs.readFileSync(file, 'utf8'));
  const made = [], updated = [], waiting = [], already = [];
  for (const p of roster) {
    const email = String(p.email || '').trim().toLowerCase();
    if (!email) {
      const r = crm.addExpected({ name: p.name, sheetName: p.sheetName, departments: p.departments || [] });
      (r.status === 'has-account' ? already : waiting).push(p.name);
      continue;
    }
    const depts = (p.departments || []).filter((d) => crm.DEPARTMENTS.some((x) => x.key === d));
    let u = crm.db.users.find((x) => x.email === email);
    if (u) {
      if (depts.length) u.departments = depts;
      if (p.sheetName) u.sheetName = p.sheetName;
      updated.push(u);
      continue;
    }
    const pw = password();
    try {
      u = crm.addUser({ name: p.name, email, role: p.role || 'employee', departments: depts, password: pw });
      if (p.sheetName) u.sheetName = p.sheetName;
      made.push([u, pw]);
    } catch (e) { console.error(`Skipped ${p.name}: ${e.message}`); }
  }
  if (sheetLink) {
    const id = sheetIdFrom(sheetLink);
    if (!id) { console.error('That sheet link was not understood; connect it from the Sheet page instead.'); }
    else if (crm.db.settings.sheetId !== id) { crm.db.settings.sheetId = id; crm.db.sheetRows = null; crm.db.sheetSync = null; }
  }
  crm.flush();
  const pad = (s, n) => String(s).padEnd(n);
  if (made.length) {
    console.log('\nNew accounts (login at https://hub.govianu.com/crm, then change the password in My profile):\n');
    console.log(pad('Name', 16) + pad('Login email', 36) + pad('Role', 10) + 'First password');
    for (const [u, pw] of made) console.log(pad(u.name, 16) + pad(u.email, 36) + pad(u.role, 10) + pw);
  }
  if (waiting.length) console.log(`\nNo email – listed for HR as "not signed up yet" (${waiting.length}): ${waiting.join(', ')}`);
  if (already.length) console.log(`\nNo email but already signed up (left as they are): ${already.join(', ')}`);
  if (updated.length) console.log(`\nAlready had an account (password unchanged, details updated): ${updated.map((u) => u.name).join(', ')}`);
  if (sheetLink) console.log('\nSheet connected. Share it with the service account (Editor) – the email is shown on the Sheet page.');
  console.log('\nNow start the hub: pm2 start govianu-hub');
  process.exit(0);
}
