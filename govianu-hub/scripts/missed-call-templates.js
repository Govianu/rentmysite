// Creates the WhatsApp templates for missed calls (RentMySite, PartnerMyBusiness) and the re-approach "Hi" without an
// emoji, shows their approval status, and lists templates that still have an emoji in them. Run it again to see the status.
//   node scripts/missed-call-templates.js
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), override: true });
const myop = require('../lib/myop');
const { hasEmoji } = require('../lib/plain');
const { TEMPLATES } = require('../lib/missedcall');
const reach = require('../lib/govreach');

(async () => {
  const accounts = [{ key: '', name: 'RentMySite (main)', make: TEMPLATES }];
  if (myop.waIdOf('pmb')) accounts.push({ key: 'pmb', name: 'PartnerMyBusiness', make: TEMPLATES, always: !myop.pmbOwnAccount() }); // same MyOperator account: the list cannot tell the two numbers apart
  for (const key of reach.accounts()) accounts.push({ key, name: key === 'govianu' || !key ? 'Govianu' : 'Govianu re-approach ' + key.split('@')[1], make: [reach.HI] });
  // the lead card for the team goes from the Govianu number
  const gov = require('../lib/govianu'), main = accounts.find((a) => a.key === gov.BRAND);
  if (main) main.make = [...main.make, gov.CARD_TEMPLATE];
  else if (myop.waIdOf(gov.BRAND)) accounts.push({ key: gov.BRAND, name: 'Govianu', make: [gov.CARD_TEMPLATE] });
  for (const a of accounts) {
    console.log(`\n${a.name}`);
    let list;
    try { list = await myop.listTemplates(a.key, { fresh: true }); } catch (e) { console.log('  cannot read this account:', e.message); continue; }
    for (const t of a.make) {
      if (!a.always && list.some((x) => x.name === t.name)) continue;
      try { await myop.createTemplate(t, a.key); console.log(`  ${t.name}: sent to WhatsApp for approval`); } catch (e) { console.log(`  ${t.name}: ${/exist/i.test(e.message) ? 'already there' : 'ERROR ' + e.message}`); }
    }
    list = await myop.listTemplates(a.key, { fresh: true }).catch(() => list);
    for (const t of a.make) console.log(`  ${t.name}: ${list.find((x) => x.name === t.name)?.status || 'not listed yet'}`);
    const bad = list.filter((x) => hasEmoji(x.body)).map((x) => `${x.name} (${x.status})`);
    console.log(bad.length ? `  Templates with an emoji in their text – do not pick these for a campaign: ${bad.join(', ')}` : '  No template here has an emoji in its text.');
  }
  const ls = myop.lines();
  console.log(`\nCall lines (MYOP_LINES): ${['rentmysite', 'pmb', 'govianu'].map((b) => `${b} ${ls.some((l) => l.brand === b) ? 'yes' : 'NOT SET'}`).join(', ')}`);
  process.exit(0);
})().catch((e) => { console.log('ERROR:', e.message); process.exit(1); });
