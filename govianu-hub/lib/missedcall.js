// The first WhatsApp after a missed call on the RentMySite or PartnerMyBusiness number: what was the call about?
// (the Govianu number has its own, lib/govianu.js). Meta must approve each template in the account it is sent from;
// inside the 24-hour window the same words go as plain text.
const myop = require('./myop');
const END = '\n\nJust reply here with the number or a few words, and our team will call you back.';
const ask = (site, options) => `Hi {{name}}, thank you for calling ${site}. Sorry we missed your call – our team was with other clients.\n\nSo we can help you straight away, what was your call about?\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}${END}`;
const ASK = {
  rentmysite: { name: 'rms_missed_call_reason', text: ask('RentMySite.ai', ['Earning from my space', 'Looking for a space to rent', 'An existing enquiry or site', 'Something else']) },
  pmb: { name: 'pmb_missed_call_reason', text: ask('PartnerMyBusiness.ai', ['Adding income to my business', 'Offering my place or free hours', 'Looking for a space for my business', 'Something else']) },
};
const TEMPLATES = Object.values(ASK).map((a) => ({ name: a.name, language: 'en', category: 'utility', type: 'template', components: [{ type: 'BODY', format: 'TEXT', text: a.text, example: { name: 'Ravi' } }] }));
async function approved(name, via) {
  if (myop.DRY_RUN) return true;
  const list = await myop.listTemplates(via).catch(() => []);
  return String((list.find((t) => t.name === name) || {}).status || '').toLowerCase() === 'approved';
}
module.exports = { ASK, TEMPLATES, approved };
