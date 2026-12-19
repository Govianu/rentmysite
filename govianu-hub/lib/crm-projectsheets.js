// Each project's own Google Sheet (one per project folder in Drive): the same new leads and site visits the sync puts in
// the project-wise sheet are copied into it – its leads tab and its "Site Visits" tab. Used by lib/crm-sheetsync.js.
//
// These sheets were made by hand over the years and their headings often do not say what is under them (a NUMBER
// heading over the project, BDM over the client, the header on row 2…). So the columns of a leads tab are learnt from the
// team's own rows: where the dates are, where the mobile numbers are, where the project codes are, and so on. When that is
// not clear, the sheet is left alone and the reason is shown on the dashboard.

const STATUS_WORD = /^(not\s*)?interested$|^rnr$|^jv$|^follow\s*-?\s*ups?$|^call\s*back$|^busy$|^not\s*(reachable|responding)$|^switch(ed)?\s*off$|^partial+y\s*interested$|^site\s*visit/i;
const SOURCE_WORD = /network|old\s*data|old\s*lead|mo\s*(call|missed)|missed\s*call|walk|whats\s*app|watsapp|meta|facebook|insta|referr?al|\bref\b|^cp$|channel|direct|outreach|website|magic\s*bricks|99\s*acres|housing|google|hoarding|board|re-?approach|individual\s*call|p-?n$/i;

// "GAG = https://docs.google.com/spreadsheets/d/…/edit" (or the bare id), one per line → [{ code, id }]
function parseList(text, projectsIn = (x) => [x]) {
  const out = [], seen = new Set();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([^=#]+?)\s*=\s*(\S+)/);
    if (!m) continue;
    const id = (m[2].match(/\/d\/([A-Za-z0-9_-]{20,})/) || m[2].match(/^([A-Za-z0-9_-]{20,})$/) || [])[1];
    if (!id) continue;
    const codes = projectsIn(m[1]), code = codes.length === 1 ? codes[0] : m[1].trim().toUpperCase();
    if (seen.has(code)) continue;
    seen.add(code); out.push({ code, id });
  }
  return out;
}

// the columns of a leads tab, from the team's own rows. h: { clean, phones10, dayKey, projectsIn }
function learnLead(values, h) {
  const rows = (values || []).map((r) => (r || []).map(h.clean));
  const W = 12, top = rows.slice(0, 120);
  const isDay = (v) => { const k = h.dayKey(v); return /^(201[5-9]|202\d|203[0-5])-\d\d-\d\d$/.test(k); };
  const sample = top.filter((r) => r.slice(0, W).some((v) => h.phones10(v).length) && r.slice(0, W).some(isDay));
  if (sample.length < 3) return { error: 'too few rows with a date and a mobile number to tell the columns' };
  const share = (c, f) => sample.filter((r) => f(r[c] || '')).length / sample.length;
  const best = (f, min, not = []) => { let b = -1, s = min; for (let c = 0; c < W; c++) { if (not.includes(c)) continue; const x = share(c, f); if (x > s) { s = x; b = c; } } return b; };
  const phone = best((v) => h.phones10(v).length > 0, 0.5);
  const date = best(isDay, 0.5, [phone]);
  const project = best((v) => h.projectsIn(v).length > 0, 0.4, [phone, date]);
  if (phone < 0 || date < 0 || project < 0) return { error: `could not tell the ${phone < 0 ? 'mobile number' : date < 0 ? 'date' : 'project'} column` };
  const taken = [phone, date, project];
  const status = best((v) => STATUS_WORD.test(v), 0.4, taken);
  if (status >= 0) taken.push(status);
  const source = best((v) => SOURCE_WORD.test(v), 0.3, taken);
  if (source >= 0) taken.push(source);
  // owner and client: the two columns right after the date (the team's template: DATE, OWNER, CLIENT, …); the owner column
  // repeats a handful of names, the client column hardly repeats at all
  const free = [date + 1, date + 2].filter((c) => !taken.includes(c) && c < W);
  if (free.length < 2) return { error: 'could not tell the owner and client columns' };
  // names by their first word ("Ramya" and "Ramya S" are one person)
  const distinct = (c) => { const v = sample.map((r) => (r[c] || '').toLowerCase().split(/[\s.]+/)[0]).filter(Boolean); return v.length ? new Set(v).size / v.length : 1; };
  let [owner, client] = free;
  if (distinct(owner) > distinct(client)) [owner, client] = [client, owner];
  if (distinct(owner) > 0.6 || (sample.length >= 6 && distinct(owner) >= distinct(client))) return { error: 'the owner column is not clear (too many different names)' };
  taken.push(owner, client);
  // the note: the first column after the project / status that mostly holds sentences
  let feedback = -1;
  for (let c = Math.max(project, status) + 1; c < W && feedback < 0; c++) if (!taken.includes(c) && share(c, (v) => v.length > 12 && !h.phones10(v).length) >= 0.3) feedback = c;
  // the header: the row above the first row of data
  const first = rows.findIndex((r) => isDay(r[date]) && h.phones10(r[phone]).length);
  if (first < 1 || first > 8) return { error: 'the header row was not found' };
  const hi = first - 1;
  return { hi, head: rows[hi], rows, col: { date, owner, client, phone, source, project, status, feedback } };
}

module.exports = { parseList, learnLead, STATUS_WORD, SOURCE_WORD };
