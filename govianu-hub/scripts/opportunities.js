// "You snooze, you lose": the four missed-opportunity WhatsApps (courts, parking, hoarding, EV) to RentMySite potential
// leads who went quiet after the site readiness + investment message. One every 3 days, max 4, stops once they reply
// YES (WhatsApp group), sign the CTA or a person takes over. Runs by itself every 30 minutes; this shows or sends now.
//   node scripts/opportunities.js          -> who is due and how
//   node scripts/opportunities.js send     -> send the due ones now
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
(async () => {
  const send = process.argv[2] === 'send';
  const r = await fetch(BASE + '/ai/opportunities', { method: 'POST', headers, body: JSON.stringify({ send }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (!j.rows.length) return console.log('Nobody is due a missed-opportunity message right now.');
  for (const x of j.rows) console.log(`  ${x.name} +${x.phone} -> ${x.template}: ${x.sent ? 'SENT (' + x.how + ')' : x.error ? 'ERROR ' + x.error : x.how}`);
  if (!send) console.log('\nTo send now: node scripts/opportunities.js send');
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
