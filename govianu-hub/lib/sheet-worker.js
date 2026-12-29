// A separate, short-lived process for the heavy Google Sheets work (reading and writing thousands of rows): while it runs
// the dashboard keeps answering, and its memory is given back when it ends. Started by lib/sheet-jobs.js, one at a time.
// It never opens the hub's own data: it gets the few settings it needs and sends back the result.
require('./gquota').install(); // its share of the Google Sheets quota (GSHEETS_PER_MIN from lib/sheet-jobs.js)
const JOBS = {
  // read the whole leads workbook into one small file per tab
  async leads({ DATA_DIR, id, prev }) {
    return require('./crm-leadsdata').readBook({ DATA_DIR, id, prev });
  },
  // Sales sheets → the project-wise sheet (lib/crm-sheetsync.js)
  async sheetsync({ DATA_DIR, fn, params, settings, users, leadBook, calls = [] }) {
    const db = { settings }, was = JSON.stringify(settings.sheetSync || {});
    const leadsData = require('./crm-leadsdata').create({ DATA_DIR, db, save() {}, now: Date.now, reads: false });
    const teamLeads = require('./crm-teamleads').create({ leadsData, db, save() {}, users: () => users });
    const own = require('./crm-ownleads').create({ DATA_DIR });
    const ss = require('./crm-sheetsync').create({ DATA_DIR, db, save() {}, leadsData, teamLeads, users: () => users, leadBook: () => leadBook, calls: () => calls, onAllLeads: own.put, mail: async (to, subject, text) => { process.send({ mail: [to, subject, text] }); } });
    const changed = () => { const a = JSON.parse(was), b = db.settings.sheetSync || {}, out = {}; for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = b[k]; return out; };
    try { return { value: await ss[fn](...params), cfg: changed() }; }
    catch (e) { e.cfg = changed(); throw e; }
  },
};
process.once('message', async (m) => {
  let out;
  try { out = { ok: true, value: await JOBS[m.job](m.args) }; }
  catch (e) { out = { ok: false, error: { message: String(e.message || e).slice(0, 2000), status: e.status, code: e.code, http: e.response?.status, data: e.response?.data ? JSON.stringify(e.response.data).slice(0, 2000) : '', cfg: e.cfg } }; }
  process.send(out, () => process.exit(0));
});
process.on('disconnect', () => process.exit(0)); // the hub stopped
