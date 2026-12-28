// Daily targets per department (the MD's non-negotiables, Dec 2026): each person's numbers for today against the
// target – shown on My day, to HR on Ongoing tasks, and in the evening on the dashboard.
// A target is one line "Label = number = source" in the department's list (editable by HR / admin):
//   calls            connected calls from the call logs (MyOperator / Callyzer) – Sales only
//   any other word   rows dated today in a tab of the person's own linked sheet whose name has that word
//                    ("meeting" → the Sales meeting tab, "network" → Professional network / Network per day)
//   manual           only what the person types
// A person can always type today's number by hand (e.g. meetings outside their sheet); the higher one counts.
const DEFAULTS = {
  sales: 'Connected calls = 40 = calls\nProfessional network = 200 = network\nMeetings = 2 = meeting',
  _all: 'Professional network = 200 = network\nMeetings = 2 = meeting',
};

function parse(text) {
  return String(text || '').split('\n').map((l) => l.split('=').map((x) => x.trim())).filter((p) => p[0] && Number(p[1]) > 0)
    .slice(0, 8).map(([label, n, src]) => ({ key: label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30), label: label.slice(0, 40), n: Math.round(Number(n)), src: (src || 'manual').toLowerCase().slice(0, 30) }));
}

function create({ db, save, today, deptsOf, DEPT, callsFor, activityOf, staff }) {
  const cfg = () => (db.settings.targets ||= {});
  const log = () => (db.targetLog ||= []);
  const textFor = (k) => cfg()[k] ?? DEFAULTS[k] ?? DEFAULTS._all;
  const deptOf = (u) => deptsOf(u)[0] || (u.role === 'hr' ? 'hrop' : '');
  const listFor = (u) => parse(textFor(deptOf(u)));

  // one person's targets for a day
  function forUser(u, d = today()) {
    const act = activityOf(u) || [], typed = log().filter((x) => x.uid === u.id && x.date === d);
    return listFor(u).map((t) => {
      let auto = null;
      if (t.src === 'calls') { const c = callsFor(u, d); auto = c ? c.totals.connected || 0 : null; }
      else if (t.src !== 'manual') { const re = new RegExp(t.src.replace(/[^a-z0-9 ]/g, ''), 'i'); const hit = act.filter((a) => re.test(a.tab)); auto = hit.length ? hit.reduce((s, a) => s + a.n, 0) : null; }
      const hand = typed.find((x) => x.key === t.key)?.n ?? null;
      const actual = Math.max(auto ?? 0, hand ?? 0);
      return { ...t, auto, hand, actual, met: actual >= t.n };
    });
  }
  function setMine(u, key, n) {
    const t = listFor(u).find((x) => x.key === key);
    if (!t) throw Object.assign(new Error('Unknown target'), { status: 400 });
    const v = Math.max(0, Math.min(10000, Math.round(Number(n) || 0))), d = today();
    const l = log(), i = l.findIndex((x) => x.uid === u.id && x.date === d && x.key === key);
    if (i >= 0) l[i].n = v; else l.push({ uid: u.id, date: d, key, n: v });
    // keep 60 days
    const cut = new Date(Date.parse(d) - 60 * 864e5).toISOString().slice(0, 10);
    db.targetLog = l.filter((x) => x.date >= cut);
    save();
    return forUser(u);
  }
  // everyone, for HR
  function team(d = today()) {
    return staff().map((u) => { const items = forUser(u, d); return { uid: u.id, name: u.name, dept: DEPT[deptOf(u)]?.name || 'Others', items, met: items.filter((x) => x.met).length, total: items.length }; })
      .filter((r) => r.total).sort((a, b) => a.dept.localeCompare(b.dept) || a.name.localeCompare(b.name));
  }
  function settings() {
    const keys = [...Object.keys(DEPT), 'hrop'].filter((k, i, a) => a.indexOf(k) === i);
    return { depts: keys.map((k) => ({ key: k, name: DEPT[k]?.name || (k === 'hrop' ? 'HR' : k), text: textFor(k), custom: k in cfg() })), help: 'One target per line: Label = number = source. Source: calls (connected calls, Sales), a word from the tab name in their own sheet (meeting, network…), or manual.' };
  }
  function saveSettings(key, text) {
    if (!key) throw Object.assign(new Error('Choose the department'), { status: 400 });
    const t = String(text || '').trim();
    if (t && !parse(t).length) throw Object.assign(new Error('Write each target as: Label = number = source'), { status: 400 });
    if (t) cfg()[key] = t; else delete cfg()[key];
    save();
    return settings();
  }
  return { forUser, setMine, team, settings, saveSettings, parse };
}

module.exports = { create, parse, DEFAULTS };
