// The Sales team's calls, one line per person and number, for the All Leads tab of the project-wise sheet
// (lib/crm-sheetsync.js): calls to re-approach leads, calls from their own phones (Callyzer) and calls on the Govianu
// number (MyOperator). Calls they made or answered; a missed call is not one of theirs until they call back.
// India time, worked out by hand: formatting thousands of dates with toLocaleString is slow
const ist = (ms) => new Date(ms + 5.5 * 3_600_000), two = (n) => String(n).padStart(2, '0');
const day = (ms) => { const d = ist(ms); return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`; };
const clock = (ms) => { const d = ist(ms), h = d.getUTCHours(); return `${h % 12 || 12}:${two(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`; };
const talk = (s) => (s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`);
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// what happened, the way the team writes it: the latest call first
function words(list, since) {
  const c = list[list.length - 1], when = `${day(c.at)} ${clock(c.at)}`;
  const one = c.manual ? `Called – marked on the CRM${c.by ? ' by ' + c.by : ''}, ${day(c.at)}` : c.out ? (c.ok ? `Called ${when} – picked up${c.sec ? ` (${talk(c.sec)})` : ''}` : `RNR – called ${when}`) : `Client called ${when} – answered${c.sec ? ` (${talk(c.sec)})` : ''}`;
  const spoke = !c.ok && [...list].reverse().find((x) => x.ok), note = [...list].reverse().find((x) => x.note)?.note;
  return [one, spoke ? `spoke on ${day(spoke.at)}` : '', list.length > 1 ? `${list.length} calls since ${day(since)}` : '', note ? `Note: ${note}` : ''].filter(Boolean).join(' · ');
}

function rows({ team, from, staff = new Set() }) {
  const { db } = require('./store'), calls = require('./crm-calls'), gov = require('./govianu'), marks = require('./leadmark');
  const since = Date.parse(from + 'T00:00:00+05:30'), people = team.map((u) => ({ id: u.id, me: calls.identity(u) }));
  const byPhone = new Map(); for (const p of people) for (const n of p.me.phones) if (!byPhone.has(n)) byPhone.set(n, p);
  // a call from someone's own phone is theirs by that phone's number (quick: there are thousands of these)
  const whose = (c) => (c.source === 'callyzer' ? (c.direction === 'outgoing' || c.status === 'bridged' ? byPhone.get(c.legs?.[0]?.phone) : null) : people.find((x) => calls.partIn(c, x.me) === 'talked'));
  const ours = new Set([...staff].map(ten)), by = new Map();
  const skip = (phone, lead) => !/^(91)?[6-9]\d{9}$/.test(String(phone || '').replace(/\D/g, '')) || ours.has(ten(phone)) || marks.muted(phone)
    || Boolean(lead && (lead.spam || lead.govRemoved || lead.testNumber || lead.staffChat));
  const add = (uid, phone, x) => { const k = uid + '|' + ten(phone); if (!by.has(k)) by.set(k, { uid, phone, list: [] }); by.get(k).list.push(x); };
  for (const c of calls.since(since)) {
    const lead = db.leads[c.phone], brand = c.lineBrand || c.brand || lead?.brand || '';
    if (skip(c.phone, lead) || (brand && brand !== gov.BRAND && !gov.everGov(lead))) continue; // RentMySite / PMB calls stay out
    const p = whose(c);
    if (p) add(p.id, c.phone, { at: c.startedAt || c.createdAt, out: c.direction === 'outgoing', ok: c.status === 'bridged', sec: Number(c.talk) || 0, note: String(c.note || '').replace(/\s+/g, ' ').trim().slice(0, 300), name: c.clientName || '', mo: c.source !== 'callyzer' });
  }
  // "Called" pressed on the CRM (they called from another number)
  for (const l of Object.values(db.leads)) if ((l.reachCalledAt || 0) >= since && people.some((p) => p.id === l.salesId) && !skip(l.phone, l)) add(l.salesId, l.phone, { at: l.reachCalledAt, out: true, ok: true, sec: 0, manual: true, by: l.reachCalledBy || '' });
  return [...by.values()].map(({ uid, phone, list }) => {
    list.sort((a, b) => a.at - b.at);
    const lead = db.leads[phone] || {}, reach = Boolean(lead.govReach && !lead.govMissedAt);
    const known = reach ? require('./govreach').rowOf(phone) : null;
    return {
      uid, phone: ten(phone), at: list[list.length - 1].at, text: words(list, since),
      name: lead.name || [...list].reverse().find((x) => x.name)?.name || '',
      source: reach ? 'Whatsapp approach' : lead.govMissedAt ? 'MO Missed Call' : list.some((x) => x.mo) ? 'MO CALL' : '', // '' = a call from their own phone
      project: (known?.projects || []).join('/') || (reach ? lead.reachInterest || '' : ''),
    };
  });
}
module.exports = { rows, words };
