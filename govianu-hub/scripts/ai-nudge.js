// Ask the AI to write the next WhatsApp to one lead and (with "send") send it.
//   node scripts/ai-nudge.js "lakshman"                       finds the lead, shows the last messages and the AI's draft
//   node scripts/ai-nudge.js "lakshman" send                  sends the draft (only inside WhatsApp's 24-hour window)
//   node scripts/ai-nudge.js 9845012345 "ask if he can set up a washroom" send      with your own instruction
//   node scripts/ai-nudge.js 9845012345 --file msg.txt send   sends your own edited text from msg.txt exactly
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const BASE = `http://127.0.0.1:${process.env.PORT || 4100}${(process.env.BASE_PATH || "").replace(/\/$/, "")}/api`;
const headers = { 'Content-Type': 'application/json', 'X-Hub-Key': process.env.HUB_API_KEY || '', 'X-Hub-Actor': process.env.AUTOPILOT_ACTOR || 'media@govianu.com', 'X-Hub-Admin': '1' };
const args = process.argv.slice(2);
const send = args.includes('send');
// --file msg.txt: send your own (edited) text exactly, instead of a new AI draft
const fi = args.indexOf('--file');
const text = fi > -1 ? require('fs').readFileSync(args[fi + 1], 'utf8') : '';
const [q, instruction = ''] = args.filter((a, i) => a !== 'send' && (fi < 0 || (i !== fi && i !== fi + 1)));
const call = async (path, opts = {}) => { const r = await fetch(BASE + path, { headers, ...opts }).catch((e) => { throw new Error(`cannot reach the hub at ${BASE} (${e.cause?.code || e.message}) – is govianu-hub online in pm2 status, and is PORT in govianu-hub/.env the port it runs on?`); }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); return j; };
const t = (ms) => (ms ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
(async () => {
  if (!q) throw new Error('give a name or phone number, e.g. node scripts/ai-nudge.js "lakshman"');
  const { rows } = await call('/ai/find?q=' + encodeURIComponent(q));
  if (!rows.length) throw new Error('no lead matches "' + q + '"');
  if (rows.length > 1) {
    console.log('More than one lead matches – run again with the phone number:');
    for (const r of rows) console.log(`  ${r.phone}  ${r.name}  (${r.brand}, last message from them ${t(r.lastInboundAt)})`);
    return;
  }
  const r = await call('/ai/nudge', { method: 'POST', body: JSON.stringify({ phone: rows[0].phone, send, instruction, text }) });
  console.log(`\n${r.name} · ${r.phone}\n\nLast messages:`);
  for (const m of r.lastMessages) console.log(`  [${t(m.at)}] ${m.who}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 220)}`);
  console.log((text ? '\nYour message:\n' : '\nAI draft:\n') + r.draft.split('\n').map((l) => '  ' + l).join('\n'));
  console.log('\n' + (r.sent ? '✅ Sent on WhatsApp.' : !r.window ? '⚠️ Not sent: he has not written in the last 24 hours, so WhatsApp only allows an approved template. Call him, or send a template from the dashboard; when he replies, the AI continues this way on its own.' : 'Not sent. Add "send" to send it.'));
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
