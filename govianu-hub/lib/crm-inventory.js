// The sales inventory sheet (Projects → Inventory and Flowchart): what is left to sell in every project.
// The sheet has a block per stage – a title row ("Completed Project", "On-Going Project", "Pre-Launch Projects"),
// a heading row (Project Name, Location, Total units to be sold, Total unit Area, Total value, rate per sqft,
// Configuration, Total visits done, Total meetings done) and one row per unit or unit type. A row with no project name
// belongs to the project above it. Rows with only a total in them are skipped. Pure functions; crm.js reads the sheet.
'use strict';

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const num = (v) => { const m = clean(v).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? +m[0] : 0; };
const STAGE = [[/pre\s*-?\s*launch|upcoming/i, 'prelaunch', 'Pre-launch'], [/on\s*-?\s*going|ongoing|under\s*construction/i, 'ongoing', 'On-going'], [/complet|ready/i, 'completed', 'Completed']];

// "12 CR( 3 CR PER UNIT)" → 12 · "99L-2BHK & 1.65 CR-3BHK" → 0.99 (the first amount) · "5.5" → 5.5 (crores)
function crores(v) {
  const t = clean(v).replace(/,/g, '');
  const m = t.match(/(\d+(?:\.\d+)?)\s*(cr|crore|crores|l|lakh|lakhs|lac)?\b/i);
  if (!m) return 0;
  const n = +m[1], u = (m[2] || '').toLowerCase();
  return u.startsWith('l') ? n / 100 : n;
}

function parse(rows, tabTitle = '') {
  rows = (rows || []).map((r) => (r || []).map(clean));
  const stages = [], byKey = new Map();
  let stage = null, col = null, last = null;
  const find = (h, re, not) => h.findIndex((c) => re.test(c) && !(not && not.test(c)));
  for (const r of rows) {
    const filled = r.filter(Boolean);
    if (!filled.length) continue;
    const st = new Set(filled).size <= 2 && !/project\s*name/i.test(filled.join(' ')) && STAGE.find(([re]) => re.test(filled[0]));
    if (st) { stage = { key: st[1], name: st[2], title: filled[0], projects: [] }; stages.push(stage); col = null; last = null; continue; }
    if (r.some((c) => /project\s*name/i.test(c))) {
      col = { name: find(r, /project\s*name/i), loc: find(r, /location|place|area\s*name/i), units: find(r, /units?/i, /area|value/i), area: find(r, /area|sq\.?\s*ft|sft/i, /name/i),
        value: find(r, /value|price|cost/i, /per/i), rate: find(r, /rate|per\s*sq/i), config: find(r, /config|bhk|type/i), visits: find(r, /visit/i), meetings: find(r, /meeting/i) };
      // no title row above: the tab's name says the stage ("Completed Project", "On-Going", "Pre-Launch")
      if (!stage) { const t = STAGE.find(([re]) => re.test(tabTitle)); stage = t ? { key: t[1], name: t[2], title: tabTitle, projects: [] } : { key: 'other', name: tabTitle || 'Projects', title: '', projects: [] }; stages.push(stage); }
      last = null; continue;
    }
    if (!col || !stage) continue;
    const g = (k) => (col[k] > -1 ? r[col[k]] || '' : '');
    const name = g('name');
    if (!name && !g('loc') && !g('units') && !g('config')) continue; // a total row
    let p = last;
    if (name || !p) {
      const key = stage.key + '|' + (name || g('loc')).toUpperCase();
      p = byKey.get(key);
      if (!p) { p = { code: name || '(no name)', location: g('loc'), stage: stage.key, stageName: stage.name, units: 0, value: 0, valueText: [], plain: true, rate: '', configs: [], areas: [], visits: 0, meetings: 0, rows: 0, list: [] }; byKey.set(key, p); stage.projects.push(p); }
    }
    last = p;
    p.rows++;
    // every row is a unit (or a group of units) still to sell: shown when the project's "3 left" is tapped
    if (num(g('units')) > 0 || g('config') || g('area')) p.list.push({ units: num(g('units')), config: g('config'), area: g('area'), value: g('value'), rate: g('rate') });
    p.units += num(g('units'));
    // a plain number is crores for that row; anything else ("12 CR( 3 CR PER UNIT)") is shown as written
    if (g('value')) { if (/^\d+(\.\d+)?$/.test(g('value').replace(/,/g, ''))) p.value += +g('value').replace(/,/g, ''); else { p.plain = false; p.value += crores(g('value')); } }
    if (g('value') && !p.valueText.includes(g('value'))) p.valueText.push(g('value'));
    if (!p.location && g('loc')) p.location = g('loc');
    if (!p.rate && g('rate')) p.rate = g('rate');
    if (g('config') && !p.configs.includes(g('config'))) p.configs.push(g('config'));
    if (g('area') && !p.areas.includes(g('area'))) p.areas.push(g('area'));
    // visits / meetings are written on every row of a project: keep the largest, not the sum
    p.visits = Math.max(p.visits, num(g('visits'))); p.meetings = Math.max(p.meetings, num(g('meetings')));
  }
  for (const s of stages) {
    s.units = s.projects.reduce((n, p) => n + p.units, 0);
    s.value = +s.projects.reduce((n, p) => n + p.value, 0).toFixed(2);
    s.visits = s.projects.reduce((n, p) => n + p.visits, 0);
    s.meetings = s.projects.reduce((n, p) => n + p.meetings, 0);
    for (const p of s.projects) p.value = +p.value.toFixed(2);
  }
  const all = stages.flatMap((s) => s.projects);
  return {
    stages: stages.filter((s) => s.projects.length),
    totals: { projects: all.length, units: all.reduce((n, p) => n + p.units, 0), value: +all.reduce((n, p) => n + p.value, 0).toFixed(2), visits: all.reduce((n, p) => n + p.visits, 0), meetings: all.reduce((n, p) => n + p.meetings, 0) },
  };
}

// every tab of the file: the tab with the most project rows wins (or all tabs that have a Project Name heading)
function parseTabs(tabs) {
  const got = (tabs || []).map((t) => ({ tab: t.title || t.name || '', ...parse(t.values || t.rows, t.title || t.name || '') })).filter((x) => x.totals.projects);
  if (!got.length) return { stages: [], totals: { projects: 0, units: 0, value: 0, visits: 0, meetings: 0 }, tabs: [] };
  if (got.length === 1) return { ...got[0], tabs: [got[0].tab] };
  const stages = got.flatMap((g) => g.stages), all = stages.flatMap((s) => s.projects);
  return { stages, tabs: got.map((g) => g.tab), totals: { projects: all.length, units: all.reduce((n, p) => n + p.units, 0), value: +all.reduce((n, p) => n + p.value, 0).toFixed(2), visits: all.reduce((n, p) => n + p.visits, 0), meetings: all.reduce((n, p) => n + p.meetings, 0) } };
}

module.exports = { parse, parseTabs, crores };
