// Public project pages for customers (hub /projects/<slug>), made from the assistant's project facts
// (lib/govianu-projects.md, or the version HR edited on the dashboard). Only customer-facing facts; no codes.
const BASE = (process.env.BASE_PATH || '').replace(/\/$/, '');
const root = () => (process.env.PROJECTS_URL || ((process.env.APP_URL || 'https://hub.govianu.com').replace(/\/$/, '') + BASE + '/projects')).replace(/\/$/, '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const slugify = (s) => String(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70).replace(/-$/, '');
const cleanTitle = (t) => t.replace(/\s*\(code[^)]*\)\s*$/i, '').trim();
const MAP = /(?:\(map:\s*|Map pin:\s*)(https:\/\/[^\s)]+)\)?\.?/;

function parse(text) {
  const out = [];
  for (const block of String(text || '').split(/\n(?=### )/)) {
    if (!block.startsWith('### ')) continue;
    const [head, ...rest] = block.split('\n');
    const title = cleanTitle(head.slice(4));
    let map = '';
    const facts = [];
    for (const line of rest) {
      const m = line.match(/^- ([^:]{2,40}):\s*(.+)$/);
      if (!m) continue;
      let v = m[2];
      const pin = v.match(MAP);
      if (pin) { map ||= pin[1].replace(/[.,]$/, ''); v = v.replace(MAP, '').replace(/\s+\./g, '.').trim(); }
      v = v.replace(/[.;,\s]+$/, '');
      if (!v || /^to be confirmed$/i.test(v)) continue;
      facts.push({ label: m[1], value: v.charAt(0).toUpperCase() + v.slice(1) });
    }
    out.push({ slug: slugify(title), title, map, facts });
  }
  return out;
}
const knowledge = () => require('./ai').projectKnowledge();
const all = () => parse(knowledge());
const url = (slug) => `${root()}/${slug}`;

// the facts the assistant reads, with each project's page link under its heading
function withLinks(text) {
  return String(text || '').replace(/^### (.+)$/gm, (h, t) => `${h}\n- Project page to share: ${url(slugify(cleanTitle(t)))}`);
}

const CSS = `*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f3ec;color:#1d1d1b;line-height:1.5;overflow-wrap:anywhere}
header{background:#111;color:#e9c46a;padding:1rem 1.25rem;font-weight:700;letter-spacing:.08em}header a{color:inherit;text-decoration:none}
main{max-width:760px;margin:0 auto;padding:1.25rem}h1{font-size:1.6rem;margin:.25rem 0 1rem;line-height:1.25}
.card{background:#fff;border-radius:14px;padding:1rem 1.1rem;margin:.6rem 0;box-shadow:0 1px 3px rgba(0,0,0,.06)}.card b{display:block;font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:#8a6d1f;margin-bottom:.2rem}
.btns{display:flex;flex-wrap:wrap;gap:.6rem;margin:1rem 0}.btn{display:inline-block;padding:.7rem 1.1rem;border-radius:999px;background:#111;color:#fff;text-decoration:none;font-weight:600}.btn.alt{background:#e9c46a;color:#111}
.list a{display:block;padding:.85rem 1rem;background:#fff;border-radius:12px;margin:.5rem 0;color:#111;text-decoration:none;box-shadow:0 1px 3px rgba(0,0,0,.06)}
footer{color:#6b6b6b;font-size:.85rem;padding:1rem 1.25rem 2rem;max-width:760px;margin:0 auto}`;
const shell = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex"><style>${CSS}</style></head><body><header><a href="${esc(root())}">GOVIANU</a></header><main>${body}</main><footer>Prices, sizes and availability can change – our sales executive confirms the latest on the call. Govianu, Bengaluru · 8088 330 330</footer></body></html>`;
const ACTIONS = (p) => `<div class="btns"><a class="btn" href="tel:+918088330330">Call 8088 330 330</a>${p?.map ? `<a class="btn alt" href="${esc(p.map)}" target="_blank" rel="noopener">Open in Google Maps</a>` : ''}</div>`;

function page(slug) {
  const p = all().find((x) => x.slug === slug);
  if (!p) return null;
  return shell(`${p.title} – Govianu`, `<h1>${esc(p.title)}</h1>${ACTIONS(p)}${p.facts.map((f) => `<div class="card"><b>${esc(f.label)}</b>${esc(f.value)}</div>`).join('')}${ACTIONS(p)}`);
}
function index() {
  return shell('Govianu projects', `<h1>Our projects</h1><div class="list">${all().map((p) => `<a href="${esc(url(p.slug))}">${esc(p.title)}</a>`).join('')}</div>${ACTIONS(null)}`);
}
module.exports = { parse, all, url, slugify, withLinks, page, index };
