// Website enquiries (the forms on the company website, lib/site-forms.js) inside the CRM, run like the re-approach
// potentials: each new enquiry waits under "Website enquiries" until HR / admin or one of the people who assign the
// re-approach potentials gives it to someone in Sales. The person it is given to gets it on WhatsApp and sees it in
// their dashboard (My calls → Website enquiries), where they mark how the call went.
//
// db.webEnq = [{ id, at, kind, name, phone, email, project, msg, page, brochure, n, salesId, assignedAt, assignedBy,
//               status, statusAt, hidden }]   newest first
const fs = require('fs');

const KEEP = 3000;
const SAME_MS = 24 * 3600e3; // the same number again within a day is the same enquiry
const STATUS = { '': 'Not called yet', called: 'Called', noanswer: 'No answer', interested: 'Interested', visit: 'Site visit fixed', notint: 'Not interested' };

let C = null; // { db, save, now, uid, userById, salesTeam, assigners, alert, crmUrl }
const list = () => (C.db.webEnq ||= []);
const normPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '91' + d : d.length === 12 && d.startsWith('91') ? d : d.length === 11 && d.startsWith('0') ? '91' + d.slice(1) : d; };
const tail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const showPhone = (p) => String(p || '').replace(/^91(\d{5})(\d{5})$/, '+91 $1 $2');

function card(e) {
  return [`Name: ${e.name || '-'}`, `Mobile: ${showPhone(e.phone)}`, e.email ? `Email: ${e.email}` : '', e.project ? `Project: ${e.project}` : '', e.brochure ? `Asked for the brochure: ${e.brochure}` : '', e.msg ? `Message: ${e.msg.slice(0, 400)}` : '']
    .filter(Boolean).join('\n');
}
async function tell(people, text, phone) {
  let n = 0;
  for (const u of people) {
    if (!u || !u.phone) continue;
    await C.alert(u, text, phone).catch((er) => console.error('[webenq] alert', er.message));
    n++;
  }
  return n;
}

function init(ctx) {
  C = ctx;
  if (!C.db.settings.webEnqImported && C.jsonl) {
    // once: bring in the enquiries of the last 30 days that came before this (no alerts for these)
    C.db.settings.webEnqImported = C.now();
    try {
      const since = C.now() - 30 * 86400e3, rows = [];
      for (const line of fs.readFileSync(C.jsonl, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const r = JSON.parse(line); if (Date.parse(r.at) >= since) rows.push(r); } catch { /* skip a bad line */ }
      }
      for (const r of rows) put(r, false);
      if (rows.length) console.log(`[webenq] ${rows.length} earlier website enquiries brought in`);
    } catch (er) { if (er.code !== 'ENOENT') console.error('[webenq] import', er.message); }
    C.save();
  }
}

// a new website enquiry → stored (or added to the same number's enquiry of the last day); returns { e, isNew }
function put(r, live = true) {
  const at = Date.parse(r.at) || C.now(), phone = normPhone(r.phone);
  if (tail(phone).length < 10) return null;
  const L = list();
  const same = L.find((x) => tail(x.phone) === tail(phone) && Math.abs(at - x.at) < SAME_MS);
  const cut = (v, n) => String(v || '').trim().slice(0, n);
  if (same) {
    same.n = (same.n || 1) + 1;
    if (r.project && !same.project) same.project = cut(r.project, 120);
    if (r.email && !same.email) same.email = cut(r.email, 120);
    if (r.brochure) same.brochure = cut(r.brochure, 80);
    const m = cut(r.msg, 1000); if (m && !String(same.msg || '').includes(m)) same.msg = cut([same.msg, m].filter(Boolean).join(' / '), 1500);
    if (live) C.save();
    return { e: same, isNew: false };
  }
  const e = { id: C.uid(), at, kind: cut(r.kind, 40) || 'New website enquiry', name: cut(r.name, 80), phone, email: cut(r.email, 120), project: cut(r.project, 120), msg: cut(r.msg, 1000), page: cut(r.page, 300), brochure: cut(r.brochure, 80), n: 1, salesId: '', status: '' };
  L.unshift(e);
  if (L.length > KEEP) L.length = KEEP;
  if (live) C.save();
  return { e, isNew: true };
}

// from the website form handler: store it and tell the people who assign
async function add(r) {
  const got = put(r, true);
  if (!got || !got.isNew) return got;
  const who = C.assigners();
  await tell(who, `🌐 New website enquiry – please give it to someone in Sales (dashboard → Website enquiries). Nobody has it until you do.\n\n${card(got.e)}\n\n${C.crmUrl()}`, got.e.phone);
  return got;
}

const byId = (id) => list().find((x) => x.id === String(id));
function rowOut(e) {
  const u = e.salesId ? C.userById(e.salesId) : null;
  return { id: e.id, at: e.at, kind: e.kind, name: e.name, phone: e.phone, email: e.email, project: e.project, msg: e.msg, page: e.page, brochure: e.brochure, n: e.n || 1,
    salesId: e.salesId || '', salesName: u ? u.name : '', assignedAt: e.assignedAt || null, assignedBy: e.assignedBy || '', status: e.status || '', statusText: STATUS[e.status || ''], statusAt: e.statusAt || null, statusBy: e.statusBy || '', statusAuto: Boolean(e.statusAuto) };
}
// all = HR / admin / assigners: everything; otherwise only the ones given to this person
function rows(u, all, days = 60) {
  const since = C.now() - days * 86400e3, out = list().filter((e) => !e.hidden && e.at >= since && (all || e.salesId === u.id));
  autoMark(out);
  return out.map(rowOut);
}
// a call to their number after the enquiry came in (MyOperator or the Callyzer app on the Sales phones) marks the call
// result by itself, like the missed calls and the re-approach: picked up / talked = Called, rang out = No answer.
// A result chosen by hand is never changed; an automatic "No answer" moves to "Called" when a later call connects.
function autoMark(es) {
  if (!C.callIndex) return 0;
  let callsOf = null, n = 0;
  for (const e of es) {
    if (!e.phone || (e.status && !e.statusAuto)) continue;
    callsOf ||= C.callIndex();
    const tried = callsOf(e.phone).filter((c) => c.at >= e.at - 60e3 && (c.direction === 'outgoing' || c.status === 'bridged')).sort((a, b) => a.at - b.at);
    if (!tried.length) continue;
    const ok = tried.filter((c) => c.status === 'bridged' || c.talk > 0).pop(), c = ok || tried[tried.length - 1], s = ok ? 'called' : 'noanswer';
    if (e.status === s && e.statusAt === c.at) continue;
    Object.assign(e, { status: s, statusAt: c.at, statusBy: c.who || 'call log', statusAuto: true });
    n++;
  }
  if (n) C.save();
  return n;
}

async function assign(id, toId, byName) {
  const e = byId(id); if (!e) throw Object.assign(new Error('That enquiry is not there any more'), { status: 404 });
  const u = C.userById(String(toId || ''));
  if (!u || !C.salesTeam().some((x) => x.id === u.id)) throw Object.assign(new Error('Choose someone in Sales'), { status: 400 });
  if (e.salesId === u.id) return rowOut(e);
  e.salesId = u.id; e.assignedAt = C.now(); e.assignedBy = byName || ''; if (!e.statusAuto) { e.status = ''; e.statusAt = null; }
  C.save();
  await tell([u], `🌐 Website enquiry given to you by ${byName || 'the office'}\n\n${card(e)}\n\nPlease call them today and mark how it went in the dashboard (My calls → Website enquiries).\n${C.crmUrl()}`, e.phone);
  return rowOut(e);
}
function setStatus(id, status, u, all) {
  const e = byId(id); if (!e) throw Object.assign(new Error('That enquiry is not there any more'), { status: 404 });
  if (!all && e.salesId !== u.id) throw Object.assign(new Error('This enquiry is not given to you'), { status: 403 });
  const s = String(status || ''); if (!(s in STATUS)) throw Object.assign(new Error('Unknown status'), { status: 400 });
  e.status = s; e.statusAt = s ? C.now() : null; e.statusBy = u.name; delete e.statusAuto; C.save();
  return rowOut(e);
}
function hide(id, on = true) {
  const e = byId(id); if (!e) throw Object.assign(new Error('That enquiry is not there any more'), { status: 404 });
  e.hidden = Boolean(on); C.save(); return { ok: true };
}

module.exports = { init, add, put, rows, autoMark, assign, setStatus, hide, STATUS, normPhone };
