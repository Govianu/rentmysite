// Ask every 🔴 potential lead (RentMySite and PMB) about basic site readiness and to sign the CTA in their dashboard.
//   node scripts/ask-readiness.js          -> list who gets it and how
//   node scripts/ask-readiness.js send     -> send it now (each lead only once)
// New potential leads get it automatically; leads waiting for Meta to approve the template get it once approved.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
(async () => {
  const send = process.argv[2] === 'send';
  const r = await fetch(BASE + '/ai/ask-readiness', { method: 'POST', headers, body: JSON.stringify({ send }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (!j.rows.length) return console.log('No potential leads waiting for the CTA. (Run node scripts/find-potential.js first.)');
  console.log(`${j.rows.length} potential lead(s) without a signed CTA:`);
  for (const x of j.rows) {
    const st = x.done ? 'already asked' : x.sent ? `SENT (${x.how})` : x.error ? `ERROR ${x.error}` : x.how.startsWith('waiting') ? x.how + ' – goes out automatically once approved' : `will be sent as ${x.how}`;
    console.log(`  🔴 ${x.name} +${x.phone} (${x.brand}) -> ${st}`);
  }
  if (!send && j.rows.some((x) => !x.done && !x.how.startsWith('waiting'))) console.log('\nTo send now: node scripts/ask-readiness.js send');
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
