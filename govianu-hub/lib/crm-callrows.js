// The Sales team's calls, one line per person and number, for the All Leads tab of the project-wise sheet
// (lib/crm-sheetsync.js): every call the Sales calls page shows for them – made, answered or missed, from their own phones
// (Callyzer) and on the company numbers (MyOperator). Only spam and leads marked For review / Delete stay out.
// India time, worked out by hand: formatting thousands of dates with toLocaleString is slow
const ist = (ms) => new Date(ms + 5.5 * 3_600_000), two = (n) => String(n).padStart(2, '0');
const day = (ms) => { const d = ist(ms); return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`; };
const clock = (ms) => { const d = ist(ms), h = d.getUTCHours(); return `${h % 12 || 12}:${two(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`; };
const talk = (s) => (s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`);
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// what happened, the way the team writes it: the latest call first
function words(list, since) {
  const c = list[list.length - 1], when = `${day(c.at)} ${clock(c.at)}`;
  const one = c.missed ? `Missed call ${when} – ${c.back ? 'called back' : 'not called back yet'}` : c.manual ? `Called – marked on the CRM${c.by ? ' by ' + c.by : ''}, ${day(c.at)}` : c.out ? (c.ok ? `Called ${when} – picked up${c.sec ? ` (${talk(c.sec)})` : ''}` : `RNR – called ${when}`) : `Client called ${when} – answered${c.sec ? ` (${talk(c.sec)})` : ''}`;
  const spoke = !c.ok && [...list].reverse().find((x) => x.ok), note = [...list].reverse().find((x) => x.note)?.note;
  return [one, spoke ? `spoke on ${day(spoke.at)}` : '', list.length > 1 ? `${list.length} calls since ${day(since)}` : '', note ? `Note: ${note}` : ''].filter(Boolean).join(' · ');
}

function rows({ team, from }) {
  const { db } = require('./store'), calls = require('./crm-calls'), marks = require('./leadmark');
  const since = Date.parse(from + 'T00:00:00+05:30'), people = team.map((u) => ({ id: u.id, me: calls.identity(u) }));
  const byPhone = new Map(); for (const p of people) for (const n of p.me.phones) if (!byPhone.has(n)) byPhone.set(n, p);
  // a call from someone's own phone is theirs by that phone's number (quick: there are thousands of these)
  const whose = (c) => (c.source === 'callyzer' ? [byPhone.get(c.legs?.[0]?.phone)].filter(Boolean).map((p) => [p, c.direction === 'outgoing' || c.status === 'bridged' ? 'talked' : 'missed']) : people.map((p) => [p, calls.partIn(c, p.me)]).filter((x) => x[1]));
  const by = new Map(), all = calls.since(since), back = new Map(); // number → the last call to them, or one that was answered
  for (const c of all) if (c.direction === 'outgoing' || c.status === 'bridged') back.set(ten(c.phone), Math.max(back.get(ten(c.phone)) || 0, c.startedAt || c.createdAt));
  const skip = (phone, lead) => !/^\d{10,13}$/.test(String(phone || '').replace(/\D/g, '')) || marks.muted(phone) || Boolean(lead && (lead.spam || lead.govRemoved || lead.testNumber));
  const add = (uid, phone, x) => { const k = uid + '|' + ten(phone); if (!by.has(k)) by.set(k, { uid, phone, list: [] }); by.get(k).list.push(x); };
  for (const c of all) {
    if (skip(c.phone, db.leads[c.phone])) continue;
    const at = c.startedAt || c.createdAt;
    for (const [p, part] of whose(c)) add(p.id, c.phone, { at, missed: part === 'missed', back: part === 'missed' && (back.get(ten(c.phone)) || 0) > at, out: c.direction === 'outgoing', ok: part === 'talked' && c.status === 'bridged', sec: Number(c.talk) || 0, note: String(c.note || '').replace(/\s+/g, ' ').trim().slice(0, 300), name: c.clientName || '', mo: c.source !== 'callyzer' });
  }
  // "Called" pressed on the CRM (they called from another number)
  for (const l of Object.values(db.leads)) if ((l.reachCalledAt || 0) >= since && people.some((p) => p.id === l.salesId) && !skip(l.phone, l)) add(l.salesId, l.phone, { at: l.reachCalledAt, out: true, ok: true, sec: 0, manual: true, by: l.reachCalledBy || '' });
  return [...by.values()].map(({ uid, phone, list }) => {
    list.sort((a, b) => a.at - b.at);
    const lead = db.leads[phone] || {}, reach = Boolean(lead.govReach && !lead.govMissedAt);
    const known = reach ? require('./govreach').rowOf(phone) : null;
    return {
      uid, phone: ten(phone), raw: /^91\d{10}$/.test(phone) ? ten(phone) : phone, at: list[list.length - 1].at, text: words(list, since),
      name: lead.name || [...list].reverse().find((x) => x.name)?.name || '',
      source: reach ? 'Whatsapp approach' : lead.govMissedAt || list.some((x) => x.mo && x.missed) ? 'MO Missed Call' : list.some((x) => x.mo) ? 'MO CALL' : '', // '' = a call from their own phone
      project: (known?.projects || []).join('/') || (reach ? lead.reachInterest || '' : ''),
    };
  });
}
module.exports = { rows, words };
