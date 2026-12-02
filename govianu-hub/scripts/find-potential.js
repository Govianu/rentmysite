// One-time: the AI reads every existing WhatsApp chat (RentMySite and PMB) and moves everyone who is ready to invest
// or looking for a partner / investor to 🔴 Potential leads (the team gets an alert for each).
//   node scripts/find-potential.js
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
(async () => {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set in the hub .env – the AI is needed to read the chats');
  let offset = 0;
  const found = [];
  let total = 0;
  while (offset !== null) {
    const r = await fetch(BASE + '/ai/scan-potential', { method: 'POST', headers, body: JSON.stringify({ offset, limit: 15 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    total = j.total;
    found.push(...j.found);
    process.stdout.write(`Read ${Math.min(offset + j.scanned, total)} of ${total} chats…\r`);
    offset = j.next;
  }
  console.log(`\nDone. ${total} chats read. Potential leads: ${found.length}`);
  for (const f of found) {
    console.log(`  🔴 ${f.name || ''} +${f.phone} (${f.brand}) – ${f.already ? 'already potential' : f.funding === 'self' ? 'ready to invest' : 'looking for a partner / investor'}${f.reason && !f.already ? `: "${f.reason}"` : ''}`);
  }
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
