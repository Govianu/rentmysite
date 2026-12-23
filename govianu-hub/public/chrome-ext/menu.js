const m = document.getElementById('m');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
chrome.storage.local.get(['key', 'base', 'name', 'state'], (s) => {
  if (!s.key) { m.innerHTML = '<h2>Govianu pop-ups</h2><p>Not connected yet. Open the Govianu dashboard and sign in – this laptop connects by itself.</p><button id="o">Open the dashboard</button>'; document.getElementById('o').onclick = () => chrome.tabs.create({ url: 'https://hub.govianu.com/crm/' }); return; }
  const st = s.state || {};
  m.innerHTML = `<h2>${esc(st.name || s.name || 'Govianu')}</h2><p>Pop-ups are on – ${esc(st.line || 'checking…')}</p><button id="c">Check now</button><button class="ghost" id="o">Open the dashboard</button><button class="ghost" id="x">Switch off on this laptop</button>`;
  document.getElementById('c').onclick = () => chrome.runtime.sendMessage({ op: 'check' }, () => window.close());
  document.getElementById('o').onclick = () => chrome.tabs.create({ url: s.base + '/' });
  document.getElementById('x').onclick = () => chrome.storage.local.remove(['key', 'state'], () => { chrome.action.setBadgeText({ text: 'off' }); window.close(); });
});
