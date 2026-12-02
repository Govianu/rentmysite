// Re-approach campaign report: of all the leads, how many were sent the follow-up WhatsApp, delivered, read, replied,
// failed (and why) or skipped (and why). Read-only: it only reads data/hub-data.json.
//   node scripts/campaign-report.js            summary
//   node scripts/campaign-report.js --csv      also writes campaign-failed.csv (name, phone, reason) next to this script
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const file = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data', 'hub-data.json');
const db = JSON.parse(fs.readFileSync(file, 'utf8'));
const leads = Object.values(db.leads || {});
const msgs = db.messages || [];

// Meta / MyOperator error codes in plain words
const CODES = {
  131026: 'Not on WhatsApp, or the number cannot receive messages',
  131049: 'Meta limited marketing messages to this person (they got too many marketing messages)',
  131047: 'Outside the 24-hour window (needed a template)',
  131051: 'Message type not supported',
  131056: 'Too many messages to this number in a short time',
  131048: 'Spam rate limit: too many people blocked or reported our number',
  131050: 'The person stopped marketing messages from us',
  132000: 'Template variables did not match',
  132001: 'Template does not exist or is not approved',
  132015: 'Template paused by Meta (low quality)',
  132016: 'Template disabled by Meta',
  130472: "Meta's experiment: the person is in a group that does not get marketing messages",
  131000: 'Unknown Meta error',
  131042: 'Payment problem on the WhatsApp Business account',
  368: 'Our number is temporarily blocked for policy reasons',
};
function reason(err) {
  const t = String(err || 'no error text');
  const code = (t.match(/\b(13\d{4}|368|1300\d\d)\b/) || [])[1];
  if (code && CODES[code]) return `${CODES[code]} (${code})`;
  if (/invalid|not a valid|phone/i.test(t) && /number|phone/i.test(t)) return 'Invalid phone number';
  if (/timeout|ETIMEDOUT|ECONN|fetch failed|network/i.test(t)) return 'Network error reaching MyOperator';
  if (/not approved|template/i.test(t)) return 'Template problem: ' + t.slice(0, 80);
  if (/token|unauthor|401|403/i.test(t)) return 'MyOperator login / token problem';
  return t.replace(/\s+/g, ' ').slice(0, 110);
}
const group = (rows, key) => {
  const m = new Map();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
};
const pct = (n, d) => (d ? ` (${Math.round(n / d * 100)}%)` : '');
const tail = (p) => '…' + String(p).slice(-4);

// The last campaign WhatsApp to each person, for delivered / read
const lastCampaignMsg = {};
for (const m of msgs) if (m.by === 'campaign' && m.channel !== 'email' && m.dir === 'out') lastCampaignMsg[m.phone] = m;

const st = (s) => leads.filter((l) => (l.campaign?.state || 'none') === s);
const sent = st('sent'), replied = st('replied'), failed = st('failed'), skipped = st('skipped'), queued = st('queued'), never = st('none');
const reached = [...sent, ...replied];
const delivered = reached.filter((l) => ['delivered', 'read'].includes(lastCampaignMsg[l.phone]?.status)).length;
const read = reached.filter((l) => lastCampaignMsg[l.phone]?.status === 'read').length;
const repliedAny = leads.filter((l) => l.lastInboundAt && l.campaign?.sentAt && l.lastInboundAt > l.campaign.sentAt).length;

console.log(`\nRE-APPROACH CAMPAIGN – ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
console.log(`Leads in the hub: ${leads.length}  (RentMySite ${leads.filter((l) => l.brand !== 'pmb').length}, PartnerMyBusiness ${leads.filter((l) => l.brand === 'pmb').length})`);
console.log('By source: ' + group(leads, (l) => l.source || 'unknown').map(([k, v]) => `${k} ${v.length}`).join(', '));
console.log('\nFollow-up WhatsApp');
console.log(`  Re-approached (sent):        ${reached.length}${pct(reached.length, leads.length)}`);
console.log(`    delivered:                 ${delivered}${pct(delivered, reached.length)}`);
console.log(`    read:                      ${read}${pct(read, reached.length)}`);
console.log(`    replied:                   ${Math.max(replied.length, repliedAny)}${pct(Math.max(replied.length, repliedAny), reached.length)}`);
console.log(`  Failed:                      ${failed.length}${pct(failed.length, leads.length)}`);
console.log(`  Skipped:                     ${skipped.length}${pct(skipped.length, leads.length)}`);
console.log(`  Still in the queue:          ${queued.length}`);
console.log(`  Never queued:                ${never.length}`);
if (failed.length) {
  console.log('\nWhy they failed');
  for (const [k, v] of group(failed, (l) => reason(l.campaign?.error))) console.log(`  ${String(v.length).padStart(5)}  ${k}   e.g. ${v.slice(0, 3).map((l) => tail(l.phone)).join(', ')}`);
}
if (skipped.length) {
  console.log('\nWhy they were skipped');
  for (const [k, v] of group(skipped, (l) => l.campaign?.note || l.campaign?.reason || 'no reason saved')) console.log(`  ${String(v.length).padStart(5)}  ${k}`);
}
const undelivered = reached.filter((l) => lastCampaignMsg[l.phone]?.status === 'failed');
if (undelivered.length) {
  console.log('\nSent but Meta did not deliver');
  for (const [k, v] of group(undelivered, (l) => reason(lastCampaignMsg[l.phone]?.error))) console.log(`  ${String(v.length).padStart(5)}  ${k}`);
}
if (process.argv.includes('--csv')) {
  const out = path.join(__dirname, 'campaign-failed.csv');
  const q = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
  fs.writeFileSync(out, 'name,phone,state,reason\n' + [...failed, ...undelivered].map((l) => [q(l.name), q(l.phone), q(l.campaign?.state), q(reason(l.campaign?.error || lastCampaignMsg[l.phone]?.error))].join(',')).join('\n'));
  console.log(`\nList written to ${out}`);
}
console.log('');
