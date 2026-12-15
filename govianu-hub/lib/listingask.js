// PMB space providers who became potential (signed the CTA): ask them, on WhatsApp, to put their space up in their
// dashboard: photos, price, the hours it's free and basic amenities. Whatever they add is published on
// partnermybusiness.ai/find straight away for space seekers. Sent once per provider: automatically when they sign the
// CTA, and from Setup for the ones who were potential already (the admin presses the button).
const { db, save, logActivity } = require('./store');
const myop = require('./myop');

const LIST_URL = 'https://partnermybusiness.ai/login?next=business%23spaces';
const ASK = 'pmb_provider_listing_v1';
const ASK_TEXT = 'Hi {{name}}, thanks for coming on board with PartnerMyBusiness!\n\nNext step is putting your space up for people looking for one. In your dashboard (Spaces, then Add a space) add:\n- a few good photos (daylight, wide angle, tidy room)\n- your price\n- the days and hours it\'s free\n- basic amenities like AC, parking, washrooms, Wi-Fi\n\nWhatever you add goes live for space seekers straight away, so make it look nice. When someone books, it all goes through us.\n\n' + LIST_URL;
const TEMPLATES = [{ name: ASK, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: ASK_TEXT, example: { name: 'Ramesh' } }] }];

const isProvider = (l) => Boolean(l && l.brand === 'pmb' && l.segment !== 'seeker');
const first = (l) => (String(l.name || '').trim().split(/\s+/)[0] || 'there').replace(/[^\p{L}\p{N}.'-]/gu, '').slice(0, 30) || 'there';
const due = (l) => isProvider(l) && require('./engine').isHot(l) && !l.listingAskAt && !l.listingAt && !l.optedOut && !l.dnd && !require('./engine').ignored(l);

const cache = { at: 0, list: [] };
const approvedNow = () => myop.DRY_RUN || cache.list.find((x) => x.name === ASK)?.status === 'approved';
async function templateStatus() {
  if (Date.now() - cache.at > 10 * 60_000) { cache.list = await myop.listTemplates('pmb').catch(() => cache.list); cache.at = Date.now(); }
  return { [ASK]: cache.list.find((x) => x.name === ASK)?.status || 'not created' };
}
async function createTemplates() {
  const out = [];
  for (const t of TEMPLATES) {
    try { await myop.createTemplate(t, 'pmb'); out.push({ name: t.name, ok: true }); } catch (e) { out.push({ name: t.name, ok: /exist/i.test(e.message), error: e.message }); }
  }
  cache.at = 0;
  return out;
}

// one provider: as text inside the 24-hour window, else the approved template
async function ask(lead, by = 'ai') {
  if (!due(lead)) return 'skipped';
  if (!myop.configured() && !myop.DRY_RUN) return 'WhatsApp not set up';
  const engine = require('./engine');
  const name = first(lead);
  const text = ASK_TEXT.replace('{{name}}', name);
  await templateStatus();
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by });
  else if (approvedNow()) await engine.hubSend(null, lead.phone, { template: ASK, templateBody: { name }, shownText: text, by });
  else return 'template not approved yet';
  lead.listingAskAt = Date.now();
  logActivity(null, 'ai_reply', lead, 'Asked for photos, price, hours and amenities for their space listing');
  save();
  return 'sent';
}

function pending() { return Object.values(db.leads).filter(due); }
function stats() {
  const all = Object.values(db.leads).filter((l) => isProvider(l) && require('./engine').isHot(l));
  return { potential: all.length, asked: all.filter((l) => l.listingAskAt).length, listed: all.filter((l) => l.listingAt).length, toAsk: all.filter(due).length };
}
// the Setup button: everyone potential who wasn't asked yet (a short gap between messages)
async function askAll() {
  const out = { sent: 0, skipped: 0, errors: [] };
  for (const l of pending()) {
    try { const r = await ask(l, 'admin'); if (r === 'sent') out.sent++; else { out.skipped++; if (r === 'template not approved yet') { out.reason = r; break; } } }
    catch (e) { out.errors.push(`${l.name || l.phone}: ${e.message}`); }
    await new Promise((r) => setTimeout(r, myop.DRY_RUN ? 0 : 1500));
  }
  return { ...out, ...stats() };
}

// the provider published (or updated) a space on the website
function listed(lead, ev) {
  const first = !lead.listingAt;
  lead.listingAt = Date.now();
  const what = `🏷️ ${first ? 'Published' : 'Updated'} their space "${String(ev.title || 'a space').slice(0, 100)}" on the website${ev.photos !== undefined ? ` (${Number(ev.photos) || 0} photos)` : ''}`;
  lead.notes = [...(lead.notes || []), { at: Date.now(), by: 'website', text: what }];
  logActivity(null, 'note', lead, what);
  save();
}

module.exports = { ASK, ASK_TEXT, LIST_URL, TEMPLATES, isProvider, due, ask, askAll, pending, stats, templateStatus, createTemplates, approvedNow, listed };
