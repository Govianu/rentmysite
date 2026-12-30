const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const time = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
let S = {};
async function call(path, body) {
  const r = await fetch(S.base + path, { method: body ? 'POST' : 'GET', headers: { 'X-Helper-Key': S.key, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not reach the dashboard – check the internet');
  return j;
}
async function load() {
  S = await chrome.storage.local.get(['key', 'base', 'shown']);
  if (!S.key) { $('app').innerHTML = '<main><p>This laptop is not connected. Open the Govianu dashboard and sign in – it connects by itself.</p></main>'; return; }
  let st; try { st = await call('/api/helper/state'); } catch (e) { const c = await chrome.storage.local.get('state'); st = c.state; if (!st) { $('app').innerHTML = '<main><p>' + esc(e.message) + '</p></main>'; return; } }
  await chrome.storage.local.set({ state: st, shown: [...new Set([...(S.shown || []), ...st.alerts.map((a) => a.id)])] });
  if (st.checkDue) return check(st);
  if (st.alerts.length) return alerts(st);
  window.close();
}
function check(st) {
  const hrs = Math.round((st.checkEvery || 180) / 60);
  $('app').innerHTML = `<header class="red"><h1>GO UPDATE YOUR ${hrs}-HOUR CHECK</h1><p>For <b>${esc(st.name || '')}</b> – write what you did and what you will do next. It goes to HR.</p></header>
  <main><label for="did">What did you do in the last ${hrs} hours?</label><textarea id="did" placeholder="e.g. Called 18 Kengeri leads, 4 interested, fixed 1 site visit"></textarea>
  <label for="next">What will you do next?</label><textarea id="next" placeholder="e.g. Follow up the 4 interested leads on WhatsApp"></textarea>
  <p class="err" id="err"></p><div class="row"><button id="send">Send</button><button class="ghost" id="later">Remind me in 10 min</button><button class="ghost" id="notme">Not ${esc(st.name || 'me')} – stop here</button></div></main>`;
  $('did').focus();
  $('send').onclick = async () => {
    const did = $('did').value.trim(), next = $('next').value.trim();
    if (did.length < 3) { $('err').textContent = 'Write what you did.'; $('did').focus(); return; }
    if (next.length < 3) { $('err').textContent = 'Write what you will do next.'; $('next').focus(); return; }
    $('send').disabled = true;
    try { await call('/api/helper/now', { did, next }); await chrome.storage.local.set({ snooze: 0 }); chrome.action.setBadgeText({ text: '' }); load(); }
    catch (e) { $('send').disabled = false; $('err').textContent = e.message; }
  };
  // not this person's laptop: unlink only this laptop's key
  $('notme').onclick = async () => {
    if (!confirm('These pop-ups are for ' + (st.name || 'another account') + '. Stop them on this laptop?')) return;
    try { await call('/api/helper/forget', {}); } catch { /* key removed below anyway */ }
    await chrome.storage.local.remove(['key', 'state']); chrome.action.setBadgeText({ text: 'off' }); window.close();
  };
  $('later').onclick = async () => { await chrome.storage.local.set({ snooze: Date.now() + 10 * 60_000 }); window.close(); };
}
// people who assign leads: give the newest caller to someone in Sales, then send the card on WhatsApp
const asgOf = (st) => [...st.alerts].reverse().find((a) => a.assign && a.phone);
function asgBox(st) {
  const a = asgOf(st), team = st.team || [];
  if (!a || !team.length) return '';
  return `<div class="asg"><label for="to">Give ${esc(a.who || 'this lead')} to:</label><div class="row"><select id="to"><option value="">Choose…</option>${team.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select><button class="go" id="asg">Assign and send on WhatsApp</button></div><p class="err" id="aerr"></p></div>`;
}
async function assign(st) {
  const a = asgOf(st), to = $('to').value;
  if (!to) { $('aerr').textContent = 'Choose who gets this lead.'; $('to').focus(); return; }
  $('asg').disabled = true; $('aerr').textContent = '';
  try {
    const r = await call('/api/helper/assign', { phone: a.phone, uid: to, enq: a.enq || '' });
    if (r.card) chrome.tabs.create({ url: 'https://wa.me/?text=' + encodeURIComponent(r.card) });
    $('aerr').style.color = '#1b8a55'; $('aerr').textContent = 'Given to ' + (r.given || 'them') + '.';
    setTimeout(load, 1500);
  } catch (e) { $('asg').disabled = false; $('aerr').textContent = e.message; }
}
function alerts(st) {
  const lab = st.alerts.every((a) => /^Good worker/.test(a.title || ''));
  const n = st.alerts.length;
  $('app').innerHTML = `<header class="${lab ? 'green' : 'blue'}"><h1>${lab ? (n === 1 ? 'GOOD WORKER FOUND' : n + ' GOOD WORKERS FOUND') : n === 1 ? 'NEW LEAD ALERT' : n + ' NEW LEAD ALERTS'}</h1><p>${st.email ? 'Also in your email – ' + esc(st.email) : 'Open the dashboard for details'}</p></header>
  <main>${st.alerts.slice(-5).reverse().map((a) => `<div class="card"><small>${time(a.at)}${a.title ? ' · ' + esc(a.title) : ''}${a.givenTo ? ' · given to ' + esc(a.givenTo) : ''}</small><pre>${esc(a.text)}</pre></div>`).join('')}
  ${asgBox(st)}<div class="row"><button id="ok">${lab ? 'OK, I’ll follow up' : 'OK, I’ll call them'}</button><button class="ghost" id="open">Open the dashboard</button></div></main>`;
  if ($('asg')) $('asg').onclick = () => assign(st);
  $('ok').onclick = async () => { try { await call('/api/helper/seen', {}); } catch { /* next minute */ } chrome.action.setBadgeText({ text: '' }); window.close(); };
  $('open').onclick = () => chrome.tabs.create({ url: S.base + '/' });
}
load();
