// Govianu employee dashboard: start clean. Every employee, attendance day, task, DPR, leave, project history and the
// sheet link are cleared, so everyone signs up again. The old data is kept as a backup file next to it, and the leads
// hub (WhatsApp, calls, leads in hub-data.json) is not touched.
//   pm2 stop govianu-hub && node scripts/crm-reset.js --yes && pm2 start govianu-hub
// Stop the hub first: a running hub would write its old data back.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'crm.json');
if (!process.argv.includes('--yes')) {
  console.log('This clears the employee dashboard (every account and all its data).');
  console.log('Stop the hub first, then run:  node scripts/crm-reset.js --yes');
  process.exit(1);
}
if (fs.existsSync(FILE)) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const backup = path.join(DATA_DIR, `crm.backup-${stamp}.json`);
  fs.copyFileSync(FILE, backup);
  console.log('Backup saved:', backup);
}
fs.writeFileSync(FILE, JSON.stringify({ users: [], attendance: [], tasks: [], dprs: [], leaves: [], compoffs: [], depts: {}, codes: [], settings: {} }));
console.log('Employee dashboard is empty. Start the hub, create the first admin with scripts/crm-user.js, and everyone else signs up.');
