// KYC in the Profile: Aadhaar, PAN and bank account details plus their documents (utils/kyc.js)
const router = require('express').Router();
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const { fail } = require('../utils/http');
const rateLimit = require('../utils/rateLimit');
const { uploadMiddleware } = require('../utils/mediaUpload');
const kyc = require('../utils/kyc');

router.use(requireAuth('business', 'associate', 'buyer', 'admin'));

router.get('/', (req, res) => res.json({ kyc: kyc.kycSummary(req.user) }));

router.post('/details', rateLimit(20, 60 * 60 * 1000), async (req, res) => {
  const u = req.user;
  const changes = kyc.cleanDetails(req.body || {});
  if (!Object.keys(changes).length) throw fail('Fill in at least one detail');
  u.kyc = { ...(u.kyc || {}), ...changes };
  delete u.kyc.verifiedAt;
  delete u.kyc.submittedAt;   // changed after sending: they send it again
  await u.save();
  res.json({ kyc: kyc.kycSummary(u) });
});

router.post('/docs/:kind', rateLimit(20, 60 * 60 * 1000), uploadMiddleware, async (req, res) => {
  await kyc.storeDoc(req.user, req.params.kind, req.file);
  if (req.user.kyc.submittedAt) { delete req.user.kyc.submittedAt; await req.user.save(); }
  res.json({ kyc: kyc.kycSummary(req.user) });
});

// "All filled, send to RentMySite": everything goes to info@rentmysite.ai with the documents attached
router.post('/submit', rateLimit(10, 60 * 60 * 1000), async (req, res) => {
  const u = req.user;
  // the KYC goes only when Aadhaar, PAN, their cards and (space owners) the legal opinion are in – bank details come later
  if (!kyc.readyComplete(u)) throw fail(`Fill in these first: ${kyc.kycSummary(u).readyMissing.join(', ')}.`);
  const result = await kyc.sendTeamKyc(u);
  if (result?.error) {
    const { sendFailureMessage } = require('../utils/mailer');
    throw fail(sendFailureMessage(result.error, 'info@rentmysite.ai').replace('the code', 'your KYC'), 503);
  }
  u.kyc.submittedAt = new Date().toISOString();
  await u.save();
  // the Hub: KYC sent is one of the three steps (site ready, CTA signed, KYC) before an owner is a potential lead
  if (u.phone) require('../utils/hubNotify').notifyHub({ type: 'kyc', complete: true, legal: kyc.needsLegal(u.role), phone: u.phone, name: u.name, email: u.email });
  res.json({ kyc: kyc.kycSummary(u) });
});

// The document itself: its owner, or the RentMySite team (?user=<id>)
router.get('/docs/:kind', async (req, res) => {
  const who = req.user.role === 'admin' && req.query.user ? await User.findById(String(req.query.user)) : req.user;
  const doc = kyc.docPath(who, req.params.kind);
  if (!doc) throw fail('Document not found', 404);
  res.set({ 'Content-Type': doc.mime, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
  if (doc.mime === 'application/pdf') res.set('Content-Security-Policy', 'sandbox');
  res.sendFile(doc.file);
});

// RentMySite team: everyone who has started KYC, newest first (KYC tab in the team dashboard)
router.get('/all', requireAuth('admin'), async (req, res) => {
  const users = (await User.find({})).filter(u => u.kyc && u.role !== 'admin');
  const latest = u => Math.max(0, ...Object.values(u.kyc.docs || {}).map(d => new Date(d.uploadedAt || 0).getTime()));
  users.sort((a, b) => latest(b) - latest(a));
  res.json({ partners: users.map(u => ({ _id: u._id, name: u.name, business: u.business?.businessName || '', role: u.role,
    email: u.email, phone: u.phone || '', leadId: u.leadId || '', kyc: kyc.kycTeamView(u) })) });
});

// RentMySite team: see a partner's KYC (masked) and mark it checked
router.get('/user/:id', requireAuth('admin'), async (req, res) => {
  const u = await User.findById(req.params.id);
  if (!u) throw fail('Not found', 404);
  res.json({ kyc: kyc.kycSummary(u) });
});
router.post('/user/:id/verify', requireAuth('admin'), async (req, res) => {
  const u = await User.findById(req.params.id);
  if (!u) throw fail('Not found', 404);
  if (!kyc.idComplete(u)) throw fail('Aadhaar and PAN are not complete yet');
  u.kyc.idVerifiedAt = new Date().toISOString();
  if (kyc.kycComplete(u)) u.kyc.verifiedAt = u.kyc.idVerifiedAt;   // bank details too: fully verified
  u.kyc.verifiedBy = String(req.user._id);
  await u.save();
  res.json({ kyc: kyc.kycSummary(u) });
});

module.exports = router;
