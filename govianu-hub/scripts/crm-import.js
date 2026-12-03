// Govianu CRM: import each department's projects and daily updates from the "ALL DEPT TASKS" Google Sheet.
//   node scripts/crm-import.js                  reads the sheet with the Google service account (GOOGLE_SERVICE_ACCOUNT_FILE)
//   node scripts/crm-import.js --file tabs.json   from a file: {"SALES.2027": [[row], …], "DIG.MARKETING": …} (tab names)
//                                                 or {"sales": [[row], …]} (department keys, one tab each)
// Safe to run again: project facts are refreshed, updates already imported are not doubled, DPR updates are kept.
// Restart govianu-hub afterwards (pm2 restart govianu-hub).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const crm = require('../lib/crm');
(async () => {
  const i = process.argv.indexOf('--file');
  let out = {};
  if (i > -1) {
    const tabs = JSON.parse(require('fs').readFileSync(process.argv[i + 1], 'utf8'));
    const byDept = Object.keys(tabs).every((k) => crm.DEPARTMENTS.some((d) => d.key === k));
    if (byDept) for (const [k, rows] of Object.entries(tabs)) out[k] = crm.importTab(k, rows);
    else out = crm.importAll(tabs);
  } else out = await crm.importFromSheet();
  crm.flush();
  for (const d of crm.DEPARTMENTS) if (out[d.key]) console.log(`${d.name.padEnd(22)} ${out[d.key].error ? 'ERROR ' + out[d.key].error : `${out[d.key].projects} projects, ${out[d.key].updatesAdded} new updates` + Object.entries(out[d.key].tables || {}).map(([t, n]) => `, ${t} ${n} rows`).join('')}`);
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
