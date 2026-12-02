// Govianu CRM: import each department's projects and daily updates from the "ALL DEPT TASKS" Google Sheet.
//   node scripts/crm-import.js                  reads the sheet with the Google service account (GOOGLE_SERVICE_ACCOUNT_FILE)
//   node scripts/crm-import.js --file tabs.json   from a file: {"sales": [[row], [row], …], "legal": …}
// Safe to run again: project facts are refreshed, updates already imported are not doubled, DPR updates are kept.
// Restart govianu-hub afterwards (pm2 restart govianu-hub).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const crm = require('../lib/crm');
(async () => {
  const i = process.argv.indexOf('--file');
  let out = {};
  if (i > -1) {
    const tabs = JSON.parse(require('fs').readFileSync(process.argv[i + 1], 'utf8'));
    for (const [k, rows] of Object.entries(tabs)) out[k] = crm.importTab(k, rows);
  } else out = await crm.importFromSheet();
  crm.flush();
  for (const d of crm.DEPARTMENTS) if (out[d.key]) console.log(`${d.name.padEnd(22)} ${out[d.key].error ? 'ERROR ' + out[d.key].error : `${out[d.key].projects} projects, ${out[d.key].updatesAdded} new updates`}`);
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
