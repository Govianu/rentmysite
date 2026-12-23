// Every minute: ask the dashboard what is due for this laptop's person (/api/helper/state, with this laptop's key).
// The 3-hour check (red) or new alerts (blue) open a pop-up window on top of the screen; nothing before they log in for
// the day or after they log out (the dashboard decides that).
const tickEvery = () => chrome.alarms.create('tick', { periodInMinutes: 1 });
chrome.runtime.onInstalled.addListener(tickEvery);
chrome.runtime.onStartup.addListener(tickEvery);
chrome.alarms.onAlarm.addListener(() => tick());
chrome.runtime.onMessage.addListener((m, _s, send) => { if (m && m.op === 'check') tick({ force: true }).then(() => send({ ok: true })); return true; });

function badge(text, color = '#c62828') { chrome.action.setBadgeText({ text }); if (text) chrome.action.setBadgeBackgroundColor({ color }); }
async function tick({ force = false } = {}) {
  const s = await chrome.storage.local.get(['key', 'base', 'snooze', 'shown']);
  if (!s.key || !s.base) { badge('off', '#6b7280'); return; }
  let st;
  try {
    const r = await fetch(s.base + '/api/helper/state', { headers: { 'X-Helper-Key': s.key }, cache: 'no-store' });
    if (r.status === 401) { await chrome.storage.local.remove(['key', 'state']); badge('off', '#6b7280'); return; }
    if (!r.ok) return;
    st = await r.json();
  } catch { return; } // offline: try again next minute
  await chrome.storage.local.set({ state: st, stateAt: Date.now() });
  badge(st.checkDue ? '!' : st.alerts.length ? String(st.alerts.length) : '');
  const shown = s.shown || [];
  const fresh = st.alerts.some((a) => !shown.includes(a.id));
  if ((st.checkDue && (force || !(s.snooze > Date.now()))) || fresh) await openPop(fresh);
}
async function openPop(focus) {
  const { popId } = await chrome.storage.session.get('popId');
  if (popId) {
    try { await chrome.windows.update(popId, focus ? { focused: true, drawAttention: true } : { drawAttention: true }); return; } catch { /* closed */ }
  }
  const w = await chrome.windows.create({ url: 'pop.html', type: 'popup', width: 580, height: 680, focused: true });
  await chrome.storage.session.set({ popId: w.id });
}
// closed without sending the 3-hour check: it comes back in 10 minutes
chrome.windows.onRemoved.addListener(async (id) => {
  const { popId } = await chrome.storage.session.get('popId');
  if (id !== popId) return;
  await chrome.storage.session.remove('popId');
  const { state } = await chrome.storage.local.get('state');
  if (state && state.checkDue) await chrome.storage.local.set({ snooze: Date.now() + 10 * 60_000 });
});
