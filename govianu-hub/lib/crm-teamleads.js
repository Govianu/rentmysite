// "Team Wise Leads" and the project filters in All leads (read-only views of the Govianu leads workbook).
//  - Team Wise: one button per active Sales employee; their Enquiry rows (Lead Owner Name), Potential Leads (BDM Name)
//    and Site Visits (Visit + TUMKUR Site Visits). A row shared by two people ("Fana & Revanth") counts for both.
//  - Project filter on Enquiry and Sales.Meetings2026: one option per project, spellings merged ("GGovi" = "GGOVI").
//  - Data check (HR / admin): every project spelling and name spelling found and what it maps to, and dates that look
//    wrong, so the mapping can be approved and the sheet corrected.
// Everyone who sees All leads sees these, read straight from the sheet (no approval step).
const { dateOfCell } = require('./crm-leadsdata');

// proposed project codes: CODE | name = spellings (words, any case; punctuation ignored)
const DEFAULT_PROJECTS = `GGOVI | Nakshathra = GGOVI, GG0VI, G-NAKSHATRA, Nakshatra, Nakshathra
GCHIK | Svaasa, Chikmagalur = GCHIK, GCHIKK, GCHK, Svaasa, Chikmagalur, Chikkamagaluru, Chikamagalur
GRAJ | Rajajinagar = GRAJ, GRAJ (NEW), Rajajinagar, Govianu Rajajinagar, Rajkumar Road
GSESH | GM Govianu, Seshadripuram = GSESH, GSHESH, GSHESHA, GM, GM Govianu, Seshadripuram
GJA | Jodidhar Atlantis, Sahakar Nagar = GJA, GJASaha, Jodidhar, Jodhidhar, Atlantis
GD21 | GD21 = GD21, GD 21
GGOK | Gokulam = GGOK, Gokulam
GBOUG | Bougainvilla = GBOUG, Bougainvilla, Bougainvillea
GSANG | Sangam = GSANG, GSANGAM, GSGM, Sangam
GAG | Ace Grand, Yeshwanthpur = GAG, Ace Grand
GGG | Grace Garden, Benson Town = GGG, 2024GGG, Grace Garden
GGL | Gurikar Luxuria, Mysuru = GGL, GGLMys, Gurikar
GYEL | Parkview, Yelahanka = GYEL, Parkview, Park View, Yelahanka, Yelhanka
GHMT | Earthis = GHMT, Earthis
GSAMP | Sampigehalli = GSAMP, GSAMPIGE, Sampigehalli, GAMPIGEHALLI
GPALANI | G3240 Palani, Sahakar Nagar = GPALANI, G PALANI, Palani, G3240
GDPRO | Design Pro = GDPRO, Design Pro, DesignPro, G DESIGN PRO
GCUN | Cunningham = GCUN, Cunningham, Cunnigham, G-CUNNIGHAM
GSRIRAMPURA | Srirampura, Mysuru = GSRIRAMPURA, Srirampura
BELAGUMBA | Sri Sai Layout, Belagumba (Tumakuru) = GBEL, Belagumba, Belgumba, Sri Sai Layout
JAGANATHPURA | Jaganathapura (Tumakuru) = Jaganathpura, Jagannathpura, Jaganathapura, Jagannathapura, Jaganathpur
ANTHARASANAHALLI | Antharasanahalli (Tumakuru) = Antharasanahalli, Antrasanahalli, Anthrasanahalli, Anthrasanalli
TUMKUR | Tumakuru (project not named) = Tumkur, Tumakuru
NOMAD | Nomad Living = Nomad Living, Nomad
GSWATHI | Swathi = GSWATHI, Swathi
GPANT | Pantheon = GPANT, Pantheon
GMAR | Margosa = GMAR, Margosa
GSUBH | Subhram = GSUBH, Subhram
GJUD | GJUD = GJUD
GMD | Madre Divina = GMD, Madre Divina`;
// people whose name is written in more than one way: Name in the dashboard = other spellings
const DEFAULT_NAMES = ``;
// a project used only when no other project in the cell matched
const FALLBACK = new Set(['TUMKUR']);

const norm = (s) => ` ${String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()} `;
const HONOR = /\b(sir|madam|mam|mr|mrs|ms|miss|dr|ji|shri|sri)\b\.?/gi;

function parseProjects(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([A-Za-z0-9_-]{2,30})\s*(?:\|\s*([^=]*))?=\s*(.+)$/);
    if (!m) continue;
    const code = m[1].toUpperCase();
    const aliases = [...new Set([code, ...m[3].split(',')].map((a) => norm(a)).filter((a) => a.trim()))].sort((a, b) => b.length - a.length);
    out.push({ code, label: (m[2] || '').trim(), aliases });
  }
  return out;
}
function parseNames(text) {
  const map = new Map(); // spelling (lower) -> dashboard name (lower)
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([^=]+?)\s*=\s*(.+)$/);
    if (!m) continue;
    for (const a of m[2].split(',')) if (a.trim()) map.set(a.trim().toLowerCase().replace(HONOR, '').replace(/\s+/g, ' ').trim(), m[1].trim().toLowerCase());
  }
  return map;
}

function create({ leadsData, db, save, users, potOf = () => null, allOf = () => null, hidden = () => false }) {
  // Potential Leads of a person whose own sheet has a potential-leads tab: that tab as it is (read every 30 min), not the project-wise copy
  const ownPot = (uid) => { const p = potOf(uid); return p && Array.isArray(p.rows) && p.rows.length ? p : null; };
  const ownRows = (uid) => { const p = ownPot(uid); return p ? p.rows.map((r, i) => ({ tab: p.tab || 'sales potential leads', r, head: p.head, rowNo: null, ids: [uid], at: 0, i })) : null; };
  // All Leads of a person with a linked Google Sheet: the "All leads" tab of their own sheet, not the project-wise copy
  const ownAllRows = (uid) => { const o = allOf(uid); return o ? o.rows.map((r, i) => ({ tab: o.tab, r, head: o.head, rowNo: o.rowNos[i] || null, ids: [uid], at: 0, i })) : null; };
  const everyRow = (kind, uid) => (kind === 'pot' && ownRows(uid)) || (kind === 'all' && ownAllRows(uid)) || indexed(kind).filter((x) => x.ids.includes(uid));
  const rowsOf = (kind, uid) => everyRow(kind, uid).filter((x) => !hidden(x.r, x.head)); // deleted leads are not shown
  // is this number (last 10 digits) on one of this person's rows, deleted or not?
  // (every number of a person's rows, worked out at most once a minute)
  const numsOf = new Map();
  function owns(uid, ten) {
    if (!ten || !team().some((m) => m.id === uid)) return false;
    let x = numsOf.get(uid);
    if (!x || Date.now() - x.at > 60_000) {
      x = { at: Date.now(), set: new Set() };
      for (const k of Object.keys(SOURCES)) for (const row of everyRow(k, uid)) for (const c of row.r) for (const d of String(c || '').replace(/[\s\-().+]/g, '').match(/\d{10,13}/g) || []) x.set.add(d.slice(-10));
      numsOf.set(uid, x);
    }
    return x.set.has(ten);
  }
  const cfg = () => (db.settings.teamLeads ||= {});
  const projectsText = () => cfg().projects || DEFAULT_PROJECTS;
  const namesText = () => cfg().names ?? DEFAULT_NAMES;
  // the active Sales team, from the dashboard (not hard-coded)
  const team = () => users().filter((u) => u.active !== false && (u.departments || []).includes('sales')).map((u) => ({ id: u.id, name: String(u.name || '').trim() })).filter((u) => u.name).sort((a, b) => a.name.localeCompare(b.name));

  let memo = { key: '', projects: null, names: null, rows: new Map() };
  let quick = null; // within one piece of work nothing here changes: the key is worked out once, not for every row
  function ctx() {
    if (quick) return quick;
    setImmediate(() => { quick = null; });
    return (quick = ctxNow());
  }
  function ctxNow() {
    const key = `${leadsData.rev ? leadsData.rev() : leadsData.at()}|${projectsText().length}:${projectsText().slice(-40)}|${namesText()}|${team().map((m) => m.id + m.name).join(',')}`;
    if (memo.key !== key) memo = { key, projects: parseProjects(projectsText()), names: parseNames(namesText()), rows: new Map() };
    return memo;
  }

  // which projects a cell names ("GSESH/GRAJ", "GD21 & GJA", "Design Pro – Commercial") → codes
  function projectsIn(cell) {
    const t = norm(cell);
    if (!t.trim()) return [];
    const hit = [];
    for (const p of ctx().projects) if (p.aliases.some((a) => t.includes(a))) hit.push(p.code);
    const real = hit.filter((c) => !FALLBACK.has(c));
    return real.length ? real : hit;
  }

  // which team members a name cell means ("Fana & Revanth Sir", "Manoj Agarwal", "SIDDHARTH") → ids; unclear ones are left out
  function splitNames(cell) {
    return String(cell || '').split(/&|\/|,|\+|\band\b|\n/i).map((x) => x.replace(HONOR, '').replace(/[^A-Za-z .]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').trim()).filter((x) => x.length >= 2);
  }
  function whoIs(token) {
    const members = team(), low = token.toLowerCase();
    const alias = ctx().names.get(low);
    if (alias) { const m = members.find((x) => x.name.toLowerCase() === alias); return m ? { id: m.id } : { none: true }; }
    const exact = members.filter((x) => x.name.toLowerCase() === low);
    if (exact.length === 1) return { id: exact[0].id };
    const [first, ...rest] = low.split(' ');
    const same = members.filter((x) => x.name.toLowerCase().split(' ')[0] === first);
    if (!same.length) return { none: true };
    if (rest.length) { // "Manoj Agarwal": the surname (or its initial) must fit
      const fit = same.filter((x) => { const s = x.name.toLowerCase().split(' ').slice(1).join(' '); return s && (s === rest.join(' ') || s.startsWith(rest.join(' ')) || (rest[0].length === 1 && s[0] === rest[0])); });
      return fit.length === 1 ? { id: fit[0].id } : { none: true, unclear: fit.length > 1 };
    }
    return same.length === 1 ? { id: same[0].id } : { none: true, unclear: true }; // two people with this first name
  }
  const idsIn = (cell) => [...new Set(splitNames(cell).map(whoIs).filter((w) => w.id).map((w) => w.id))];

  // the sheets these views read
  const col = (head, re) => head.findIndex((h) => re.test(String(h).trim()));
  const OWNER_IN_REPORT = /Lead\s*Owner\s*(?:Name)?\s*[:–-]\s*([^\n]+)/i;
  const VISIT_BY_IN_REPORT = /(?:Site\s*)?Visit\s*(?:Done|Taken|Conducted)\s*By\s*[:–-]\s*([^\n]+)/i;
  const visitWho = () => cfg().visitWho || 'owner+by'; // owner | by | owner+by
  const SOURCES = {
    all: ['All Leads', 'Enquiry'].map((tab) => ({ tab, who: (head) => { const c = col(head, /^lead\s*owner/i); return (r) => r[c]; } })),
    pot: [{ tab: 'Potential Leads', who: (head) => { const c = col(head, /^bdm/i); return (r) => r[c]; } }],
    visits: ['Visit', 'TUMKUR Site Visits'].map((tab) => ({ tab, who: (head) => {
      const byCol = tab === 'Visit' ? col(head, /^column 5$|^ass(igned)?\s*to$/i) : col(head, /^lead\s*owner/i);
      const assCol = tab === 'Visit' ? col(head, /^ass(igned)?\s*to$/i) : -1;
      return (r) => {
        const report = r.find((c) => OWNER_IN_REPORT.test(c) || VISIT_BY_IN_REPORT.test(c)) || '';
        const owner = (report.match(OWNER_IN_REPORT) || [])[1] || '';
        const by = (report.match(VISIT_BY_IN_REPORT) || [])[1] || (byCol >= 0 ? r[byCol] : '');
        const w = visitWho();
        return [w !== 'by' ? owner : '', w !== 'owner' ? by : '', w !== 'by' && assCol >= 0 ? r[assCol] : ''].filter(Boolean).join(' & ');
      };
    } })),
  };
  // every row of a source with the members it belongs to (worked out once per sync / mapping change)
  function indexed(kind) {
    const c = ctx();
    if (c.rows.has(kind)) return c.rows.get(kind);
    const out = [];
    // All leads = the All Leads tab and the Enquiry tab together, in the Enquiry columns; the same person's lead on both
    // (same number, same day) is shown once
    const main = kind === 'all' ? leadsData.head('Enquiry') : null, had = kind === 'visits' ? new Map() : new Set();
    for (const s of SOURCES[kind]) {
      const t = leadsData.tab(s.tab);
      if (!t) continue;
      const who = s.who(t.head);
      const dc = t.dateCol;
      if (main) {
        const pick = main.map((h) => t.head.indexOf(h)), same = t.head.length === main.length && pick.every((c, i) => t.head[i] === main[i]), nc = col(t.head, /^number$/i);
        t.rows.forEach((r, i) => {
          const ids = idsIn(who(r)), at = dc >= 0 ? dateOfCell(r[dc]) : 0, ph = nc >= 0 ? String(r[nc] || '').replace(/\D/g, '').slice(-10) : '';
          const keys = ph.length === 10 && at ? ids.map((id) => `${id}|${ph}|${at}`) : [];
          if (s.tab === 'Enquiry' && keys.some((k) => had.has(k))) return;
          if (s.tab !== 'Enquiry') keys.forEach((k) => had.add(k));
          if (!ids.length) return; // nobody in the team: on no list
          out.push({ tab: s.tab, r: same ? r : pick.map((c) => (c >= 0 ? r[c] : '')), head: main, rowNo: (t.rowNos || [])[i] || null, ids, at, i });
        });
        continue;
      }
      // visits: a Tumakuru visit is on the Visit tab and on TUMKUR Site Visits – counted once (same number within 3 days)
      const nc = kind === 'visits' ? col(t.head, /number|mobile/i) : -1;
      t.rows.forEach((r, i) => {
        if (nc >= 0 && dc >= 0) {
          const ph = ((String(r[nc] || '').replace(/[\s\-().]/g, '').match(/\d{10,13}/) || [''])[0]).slice(-10), at = dateOfCell(r[dc]);
          if (ph && at) {
            if (s.tab === 'Visit') { if (!had.has(ph)) had.set(ph, []); had.get(ph).push(at); }
            else if ((had.get(ph) || []).some((a) => Math.abs(a - at) <= 3 * 86_400_000)) return;
          }
        }
        const ids = idsIn(who(r)); if (ids.length) out.push({ tab: s.tab, r, head: t.head, rowNo: (t.rowNos || [])[i] || null, ids, at: dc >= 0 ? dateOfCell(r[dc]) : 0, i }); });
    }
    if (SOURCES[kind].length > 1) out.sort((a, b) => (b.at || -1) - (a.at || -1) || a.i - b.i); // two tabs: newest first together
    c.rows.set(kind, out);
    return out;
  }

  function members() {
    const k = { all: indexed('all'), pot: indexed('pot'), visits: indexed('visits') };
    return team().map((m) => ({ ...m, counts: Object.fromEntries(Object.entries(k).map(([kind, rows]) => [kind, kind === 'pot' && ownPot(m.id) ? rowsOf('pot', m.id).length : rows.filter((x) => x.ids.includes(m.id) && !hidden(x.r, x.head)).length])) }));
  }
  const matchQ = (q) => { const s = String(q || '').trim().toLowerCase(), dg = s.replace(/\D/g, ''); return (r) => !s || r.some((c) => { const lc = String(c).toLowerCase(); return lc.includes(s) || (dg.length >= 4 && dg === s.replace(/[\s+-]/g, '') && String(c).replace(/\D/g, '').includes(dg)); }); };
  // one member's records of one kind, a page at a time
  const VHEAD = ['Date', 'Project', 'Client', 'Number', 'Lead owner', 'Visit by', 'Status', 'Tab'];
  function visitRow(x) {
    const h = x.head, r = x.r, pick = (re) => { const c = col(h, re); return c >= 0 ? r[c] : ''; };
    const report = r.find((c) => OWNER_IN_REPORT.test(c)) || '';
    const byCol = x.tab === 'Visit' ? col(h, /^column 5$/i) : col(h, /^lead\s*owner/i);
    const status = pick(/status/i) || String(report).split('\n').find((l) => /status|outcome/i.test(l)) || '';
    return [pick(/date/i), pick(/^projects?$/i), pick(/client|cx\s*name/i), pick(/number|mobile/i), ((report.match(OWNER_IN_REPORT) || [])[1] || '').trim(), (((report.match(VISIT_BY_IN_REPORT) || [])[1]) || (byCol >= 0 ? r[byCol] : '')).trim(), status.trim().slice(0, 160), x.tab];
  }
  function member(uid, kind, { q = '', page = 1, per = 50 } = {}) {
    if (!SOURCES[kind]) throw Object.assign(new Error('Choose All leads, Potential leads or Site visits'), { status: 400 });
    const m = team().find((x) => x.id === uid);
    if (!m) throw Object.assign(new Error('Not in the Sales team'), { status: 404 });
    const mine = rowsOf(kind, uid);
    const own = kind === 'pot' ? ownPot(uid) : kind === 'all' ? allOf(uid) : null;
    const rows = mine.filter((x) => matchQ(q)(x.r));
    per = Math.max(10, Math.min(200, Number(per) || 50));
    const pages = Math.max(1, Math.ceil(rows.length / per));
    page = Math.max(1, Math.min(pages, Number(page) || 1));
    const slice = rows.slice((page - 1) * per, page * per);
    const head = kind === 'visits' ? VHEAD : own ? own.head : (leadsData.head(kind === 'all' ? 'Enquiry' : SOURCES[kind][0].tab) || leadsData.head(SOURCES[kind][0].tab) || []);
    return {
      member: m, kind, head, found: rows.length, total: mine.length, page, pages, per,
      rows: slice.map((x) => (kind === 'visits' ? visitRow(x) : x.r)),
      full: slice.map((x) => ({ tab: x.tab, head: x.head, row: x.r, rowNo: x.rowNo })),
      counts: Object.fromEntries(Object.keys(SOURCES).map((k) => [k, rowsOf(k, uid).length])),
      missing: own ? [] : SOURCES[kind].filter((s) => !leadsData.head(s.tab)).map((s) => s.tab),
      from: own ? `${m.name}'s own sheet – "${own.tab}" tab` : '',
    };
  }

  // project filter on these tabs (the first column called Project / Projects)
  const FILTER_TABS = ['Enquiry', 'Sales.Meetings2026'];
  const projectCol = (head) => col(head, /^projects?$/i);
  function projectOptions(title) {
    if (!FILTER_TABS.includes(title)) return null;
    const m = ctx(); if (m.rows.has('opt|' + title)) return m.rows.get('opt|' + title); // worked out once per change of the sheet
    const t = leadsData.tab(title); if (!t) return null;
    const c = projectCol(t.head); if (c < 0) return null;
    const n = new Map(); let other = 0;
    for (const r of t.rows) { const codes = projectsIn(r[c]); if (!codes.length && r[c]) other++; for (const k of codes) n.set(k, (n.get(k) || 0) + 1); }
    const label = new Map(ctx().projects.map((p) => [p.code, p.label]));
    const out = [...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, count]) => ({ value: code, label: label.get(code) ? `${code} – ${label.get(code)}` : code, count }))
      .concat(other ? [{ value: '__other', label: 'Other / not recognised', count: other }] : []);
    m.rows.set('opt|' + title, out);
    return out;
  }
  function projectFilter(title, value) {
    if (!value || !FILTER_TABS.includes(title)) return null;
    return (r, head) => { const c = projectCol(head); if (c < 0) return true; const codes = projectsIn(r[c]); return value === '__other' ? !codes.length && Boolean(r[c]) : codes.includes(value); };
  }

  // HR / admin: what the mapping does with the real data, and dates that look wrong
  const PROJECT_COLS = [['Enquiry', /^projects?$/i], ['Sales.Meetings2026', /^projects?$/i], ['Potential Leads', /^projects?$/i], ['Visit', /^projects?$/i], ['TUMKUR Site Visits', /^projects?$/i]];
  const NAME_COLS = [['Enquiry', /^lead\s*owner/i], ['Potential Leads', /^bdm/i], ['Sales.Meetings2026', /^taken\s*by/i], ['Visit', /^ass(igned)?\s*to$/i], ['Visit', /^column 5$/i], ['TUMKUR Site Visits', /^lead\s*owner/i]];
  const DATE_TABS = ['Enquiry', 'Visit', 'Sales.Meetings2026', 'TUMKUR Site Visits', 'Potential Leads', 'Meeting response', 'Visit response', 'ENQTUMKUR', 'Tumkur site visit', 'META Leads'];
  function check() {
    const proj = new Map(), names = new Map(), dates = [];
    for (const [tab, re] of PROJECT_COLS) {
      const t = leadsData.tab(tab); if (!t) continue; const c = col(t.head, re); if (c < 0) continue;
      for (const r of t.rows) { const raw = String(r[c] || '').trim(); if (!raw) continue; const k = raw.toUpperCase().replace(/\s+/g, ' '); const e = proj.get(k) || { raw, count: 0, tabs: new Set(), codes: projectsIn(raw) }; e.count++; e.tabs.add(tab); proj.set(k, e); }
    }
    const addName = (tab, raw) => { for (const tok of splitNames(raw)) { const k = tok.toLowerCase(); const e = names.get(k) || { raw: tok, count: 0, tabs: new Set(), w: whoIs(tok) }; e.count++; e.tabs.add(tab); names.set(k, e); } };
    for (const [tab, re] of NAME_COLS) {
      const t = leadsData.tab(tab); if (!t) continue; const c = col(t.head, re); if (c < 0) continue;
      for (const r of t.rows) if (r[c]) addName(tab, r[c]);
    }
    for (const tab of ['Visit', 'TUMKUR Site Visits']) { const t = leadsData.tab(tab); if (!t) continue; for (const r of t.rows) { const rep = r.find((x) => OWNER_IN_REPORT.test(x)); if (rep) addName(tab + ' (report: Lead Owner)', rep.match(OWNER_IN_REPORT)[1]); } }
    const today = Date.now(), soon = today + 2 * 86_400_000, early = Date.UTC(2015, 0, 1);
    for (const tab of DATE_TABS) {
      const t = leadsData.tab(tab); if (!t || t.dateCol < 0) continue;
      t.rows.forEach((r, i) => {
        const v = String(r[t.dateCol] || '').trim(); if (!v) return;
        const at = dateOfCell(v), y = at ? new Date(at).getUTCFullYear() : 0;
        const why = !at ? (/\d/.test(v) ? 'not a date' : '') : at > soon ? `in the future (${y})` : at < early ? `too old (${y})` : '';
        if (why) dates.push({ tab, row: (t.rowNos || [])[i] || null, col: t.head[t.dateCol], value: v.slice(0, 40), why });
      });
    }
    const label = new Map(ctx().projects.map((p) => [p.code, p.label]));
    const byId = new Map(team().map((m) => [m.id, m.name]));
    return {
      at: leadsData.at() || null, team: team(), projectsText: projectsText(), namesText: namesText(), visitWho: visitWho(),
      approved: cfg().approved || null, live: Boolean(cfg().live),
      projects: [...proj.values()].sort((a, b) => b.count - a.count).slice(0, 600).map((e) => ({ raw: e.raw, count: e.count, tabs: [...e.tabs], codes: e.codes.map((c) => ({ code: c, label: label.get(c) || '' })) })),
      names: [...names.values()].sort((a, b) => b.count - a.count).slice(0, 400).map((e) => ({ raw: e.raw, count: e.count, tabs: [...e.tabs], member: e.w.id ? byId.get(e.w.id) : '', unclear: Boolean(e.w.unclear) })),
      dates: dates.slice(0, 2000), datesTotal: dates.length,
      missingTabs: [...new Set([...PROJECT_COLS, ...NAME_COLS].map((x) => x[0]))].filter((t) => !leadsData.head(t)),
    };
  }
  function setMapping({ projects, names, visitWho: vw }, by) {
    const c = cfg();
    if (projects != null) { const p = parseProjects(projects); if (!p.length) throw Object.assign(new Error('Write at least one project line: CODE | name = spelling, spelling'), { status: 400 }); c.projects = String(projects).slice(0, 20000); }
    if (names != null) c.names = String(names).slice(0, 10000);
    if (vw != null) { if (!['owner', 'by', 'owner+by'].includes(vw)) throw Object.assign(new Error('Choose who a site visit belongs to'), { status: 400 }); c.visitWho = vw; }
    c.approved = null; // a changed mapping needs approving again
    c.editedBy = by; c.editedAt = Date.now();
    save(); quick = null; return check();
  }
  function approve(by) { cfg().approved = { by, at: Date.now() }; save(); return check(); }
  function setLive(on, by) {
    if (on && !cfg().approved) throw Object.assign(new Error('Approve the mapping on the Data check page first'), { status: 400 });
    cfg().live = Boolean(on); cfg().liveBy = by; cfg().liveAt = Date.now(); save(); return { live: cfg().live };
  }
  const live = () => true; // shown to everyone straight from the sheet – no approval step
  return { owns, members, member, projectOptions, projectFilter, check, setMapping, approve, setLive, live, projectsIn, idsIn, team, FILTER_TABS };
}

module.exports = { create, parseProjects, parseNames, DEFAULT_PROJECTS };
