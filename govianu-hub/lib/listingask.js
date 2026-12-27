// PMB space providers who became potential (signed the CTA): ask them, on WhatsApp, to put their space up in their
// dashboard: photos, price, the hours it's free and basic amenities. Whatever they add is published on
// partnermybusiness.ai/find straight away for space seekers. Sent once per provider: automatically when they sign the
// CTA, and from Setup for the ones who were potential already (the admin presses the button).
const { db, save, logActivity } = require('./store');
const myop = require('./myop');

const LIST_URL = 'https://partnermybusiness.ai/login?next=business%23spaces';
const ASK = 'pmb_provider_listing_v1';
const ASK_TEXT = 'Hi {{name}}, thanks for coming on board with PartnerMyBusiness!\n\nNext step is putting your space up for people looking for one. In your dashboard (Spaces, then Add a space) add:\n- a few good photos (daylight, wide angle, tidy room)\n- your price\n- the days and hours it\'s free\n- basic amenities like AC, parking, washrooms, Wi-Fi\n\nWhatever you add goes live for space seekers straight away, so make it look nice. When someone books, it all goes through us.\n\n' + LIST_URL;
// the reminder, every few days until the space is up with photos (at most REMIND_MAX times)
const REMIND = 'pmb_provider_photos_v1';
const REMIND_TEXT = 'Hi {{name}}, a quick reminder from PartnerMyBusiness: your space is not showing to people looking for one yet, because it has no photos.\n\nPlease add 4 to 10 photos in your dashboard (Spaces, then Add a space): daylight, wide angle from a corner, tidy room, best one first. Or just send the photos here and our team will put them up for you.\n\n' + LIST_URL;
const REMIND_EVERY = 3 * 86400_000, REMIND_MAX = 3;
const TEMPLATES = [{ name: ASK, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: ASK_TEXT, example: { name: 'Ramesh' } }] },
  { name: REMIND, language: 'en', category: 'utility', type: 'template',
  components: [{ type: 'BODY', format: 'TEXT', text: REMIND_TEXT, example: { name: 'Ramesh' } }] }];

const isProvider = (l) => Boolean(l && l.brand === 'pmb' && l.segment !== 'seeker');
const first = (l) => (String(l.name || '').trim().split(/\s+/)[0] || 'there').replace(/[^\p{L}\p{N}.'-]/gu, '').slice(0, 30) || 'there';
const due = (l) => isProvider(l) && require('./engine').isHot(l) && !l.listingAskAt && !l.listingAt && !l.optedOut && !l.dnd && !require('./engine').ignored(l);

const cache = { at: 0, list: [] };
const approvedNow = (name = ASK) => myop.DRY_RUN || cache.list.find((x) => x.name === name)?.status === 'approved';
async function templateStatus() {
  if (Date.now() - cache.at > 10 * 60_000) { cache.list = await myop.listTemplates('pmb').catch(() => cache.list); cache.at = Date.now(); }
  return Object.fromEntries(TEMPLATES.map((t) => [t.name, cache.list.find((x) => x.name === t.name)?.status || 'not created']));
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
  return { potential: all.length, asked: all.filter((l) => l.listingAskAt).length, listed: all.filter((l) => l.listingAt).length, noPhotos: all.filter(noPhotos).length,
    reminded: all.filter((l) => l.photoReminders).length, toAsk: all.filter(due).length };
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

// potential providers asked already, but the space is still not up with photos: remind every few days (10:00–19:00 IST)
const noPhotos = (l) => !l.listingAt || l.listingPhotos === 0;
const remindDue = (l, t = Date.now()) => isProvider(l) && require('./engine').isHot(l) && l.listingAskAt && noPhotos(l) && (l.photoReminders || 0) < REMIND_MAX
  && t - (l.photoRemindedAt || l.listingAskAt) >= REMIND_EVERY && !l.optedOut && !l.dnd && !require('./engine').ignored(l);
async function remind(lead, by = 'ai') {
  if (!remindDue(lead)) return 'skipped';
  if (!myop.configured() && !myop.DRY_RUN) return 'WhatsApp not set up';
  const engine = require('./engine');
  const name = first(lead);
  const text = REMIND_TEXT.replace('{{name}}', name);
  await templateStatus();
  if (engine.windowOpen(lead)) await engine.hubSend(null, lead.phone, { text, by });
  else if (approvedNow(REMIND)) await engine.hubSend(null, lead.phone, { template: REMIND, templateBody: { name }, shownText: text, by });
  else return 'template not approved yet';
  lead.photoReminders = (lead.photoReminders || 0) + 1;
  lead.photoRemindedAt = Date.now();
  logActivity(null, 'ai_reply', lead, `Reminded them to add photos of their space (${lead.photoReminders} of ${REMIND_MAX})`);
  save();
  return 'sent';
}
async function remindTick() {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  if (h < 10 || h >= 19) return;
  for (const l of Object.values(db.leads).filter((x) => remindDue(x))) {
    const r = await remind(l).catch((e) => { console.error('[photo reminder]', e.message); return 'error'; });
    if (r === 'template not approved yet') break;
    await new Promise((res) => setTimeout(res, myop.DRY_RUN ? 0 : 1500));
  }
}

// the provider published (or updated) a space on the website
function listed(lead, ev) {
  const first = !lead.listingAt;
  lead.listingAt = Date.now();
  if (ev.photos !== undefined) lead.listingPhotos = Number(ev.photos) || 0;
  const what = `🏷️ ${first ? 'Published' : 'Updated'} their space "${String(ev.title || 'a space').slice(0, 100)}" on the website${ev.photos !== undefined ? ` (${Number(ev.photos) || 0} photos)` : ''}`;
  lead.notes = [...(lead.notes || []), { at: Date.now(), by: 'website', text: what }];
  logActivity(null, 'note', lead, what);
  save();
}

module.exports = { REMIND, REMIND_TEXT, remindDue, remind, remindTick, ASK, ASK_TEXT, LIST_URL, TEMPLATES, isProvider, due, ask, askAll, pending, stats, templateStatus, createTemplates, approvedNow, listed };
