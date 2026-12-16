// "For review" and "Deleted" marks on a lead, by mobile number (the lead may be a missed call, a re-approach potential or
// only a row of the leads sheet). While a number carries either mark nobody gets an alert or reminder about it.
//  - review: still shown, with a "For review" label; the assistant keeps answering.
//  - delete: not shown on the dashboard, and the assistant stops. Nothing is erased – the sheet row, messages and calls
//    stay, and "Marked leads" brings it back.
const store = require('./store');
const { db } = store;

const ten = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const all = () => (db.settings.leadMarks ||= {});
const get = (phone) => (db.settings.leadMarks || {})[ten(phone)] || null;
const muted = (phone) => Boolean(get(phone));
const deleted = (phone) => get(phone)?.m === 'delete';
const leadOf = (phone) => db.leads[store.normPhone(ten(phone))] || db.leads[String(phone)] || null;
const KEEP = ['govRemoved', 'govRemovedBy', 'govRemovedAt', 'aiPaused', 'aiPausedManual', 'aiPausedBy'];

function restore(x, lead) { if (x?.was && lead) for (const k of KEEP) { if (x.was[k] === undefined) delete lead[k]; else lead[k] = x.was[k]; } }
function note(lead, by, text) {
  if (!lead) return;
  lead.notes = [...(lead.notes || []), { at: Date.now(), by, text }];
  store.logActivity(null, 'note', lead, `${text} (${by})`);
}
function set(phone, m, { by = '', byId = '', name = '' } = {}) {
  const k = ten(phone);
  if (!k) throw Object.assign(new Error('This lead has no mobile number'), { status: 400 });
  if (!['review', 'delete'].includes(m)) throw Object.assign(new Error('Choose For review or Delete'), { status: 400 });
  const lead = leadOf(phone), old = all()[k];
  if (old?.m === m) return old;
  if (old) restore(old, lead);
  const x = { m, by, byId, at: Date.now(), name: name || lead?.name || old?.name || '' };
  if (m === 'delete' && lead) {
    x.was = Object.fromEntries(KEEP.map((f) => [f, lead[f]]));
    Object.assign(lead, { govRemoved: true, govRemovedBy: by, govRemovedAt: Date.now(), aiPaused: true, aiPausedManual: true, aiPausedBy: byId ? 'crm:' + byId : null });
  }
  all()[k] = x;
  if (lead) { require('./engine').resolvePending(lead.phone, null, m === 'delete' ? 'deleted' : 'marked for review'); note(lead, by, m === 'delete' ? 'Deleted – no more alerts or reminders' : 'Marked for review – no alerts or reminders'); }
  store.save();
  return x;
}
// back to a normal lead
function clear(phone, by = '') {
  const k = ten(phone), x = (db.settings.leadMarks || {})[k];
  if (!x) return false;
  const lead = leadOf(phone);
  restore(x, lead);
  delete db.settings.leadMarks[k];
  note(lead, by || 'system', x.m === 'delete' ? 'Brought back (was deleted)' : 'Review finished – a normal lead again');
  store.save();
  return true;
}
// the mark only (the caller sets the lead's other fields itself)
function drop(phone) { if (db.settings.leadMarks) delete db.settings.leadMarks[ten(phone)]; }
const list = () => Object.entries(db.settings.leadMarks || {}).map(([k, x]) => ({ phone: '91' + k, m: x.m, by: x.by, byId: x.byId, at: x.at, name: x.name })).sort((a, b) => b.at - a.at);

module.exports = { ten, get, muted, deleted, set, clear, drop, list };
