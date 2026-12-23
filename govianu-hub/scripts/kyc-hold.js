// "Your site is on hold": every ready potential (RentMySite and PMB – potential leads and owners who signed the CTA) who has
// not sent the complete KYC and the legal opinion yet gets one WhatsApp message saying both are mandatory.
//   node scripts/kyc-hold.js templates  -> ask Meta to approve the two messages (rms_kyc_hold, pmb_kyc_hold) – once
//   node scripts/kyc-hold.js            -> list who gets it and how (nothing is sent)
//   node scripts/kyc-hold.js send       -> send it now (each lead only once)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
(async () => {
  if (process.argv[2] === 'templates') {
    const t = await fetch(BASE + '/ai/kyc-hold/templates', { method: 'POST', headers }).then((x) => x.json());
    for (const x of Array.isArray(t) ? t : []) console.log(`  ${x.name}: ${x.ok ? 'sent to Meta for approval (or already there)' : 'ERROR ' + x.error}`);
    return console.log('Approval usually takes a few minutes to a few hours. Then run: node scripts/kyc-hold.js');
  }
  const send = process.argv[2] === 'send';
  const r = await fetch(BASE + '/ai/kyc-hold', { method: 'POST', headers, body: JSON.stringify({ send }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (!j.rows.length) return console.log('No ready potentials waiting for the KYC and legal opinion.');
  console.log(`${j.rows.length} ready potential(s) without the complete KYC + legal opinion (site on hold):`);
  for (const x of j.rows) {
    const st = x.done ? 'already sent' : x.sent ? `SENT (${x.how})` : x.error ? `ERROR ${x.error}` : x.how.startsWith('waiting') ? x.how + ' – run this again with send once it is approved' : `will be sent as ${x.how}`;
    console.log(`  🔴 ${x.name} +${x.phone} (${x.brand}) -> ${st}`);
  }
  if (!send && j.rows.some((x) => !x.done && !x.how.startsWith('waiting'))) console.log('\nTo send now: node scripts/kyc-hold.js send');
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
