// Mark leads as 🔴 potential by name or phone (the team gets the potential-lead alert), or move them back.
//   node scripts/mark-potential.js "Lakshman"          -> finds matching leads and marks them potential
//   node scripts/mark-potential.js 9845012345           -> by phone
//   node scripts/mark-potential.js "Lakshman" off       -> back to re-approaching
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
const call = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
(async () => {
  const [who, off] = process.argv.slice(2);
  if (!who) throw new Error('Give a name or phone, e.g. node scripts/mark-potential.js "Lakshman"');
  const found = [];
  for (const brand of ['rentmysite', 'pmb']) {
    const r = await call('GET', `/leads?brand=${brand}&q=${encodeURIComponent(who)}&limit=20`);
    found.push(...(r.rows || []));
  }
  if (!found.length) return console.log(`No lead matches "${who}".`);
  for (const l of found) {
    await call('PATCH', `/leads/${l.phone}`, { potential: off !== 'off' });
    console.log(`${off === 'off' ? 'Moved back to re-approaching' : '🔴 Marked potential'}: ${l.name || ''} +${l.phone} (${l.brand || ''})${l.mapPin ? `  pin: ${l.mapPin}` : '  (no Google pin yet)'}`);
  }
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
