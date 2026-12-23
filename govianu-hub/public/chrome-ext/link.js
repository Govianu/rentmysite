// On the Govianu dashboard: the page and this extension say hello; the page hands over this laptop's key (made when the
// person is signed in), so the pop-ups work without any setup file. Only the dashboard's own page can talk to it.
const reply = (m) => window.postMessage({ gh: 'ext', ...m }, location.origin);
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.gh !== 'page') return;
  const d = e.data;
  if (d.op === 'hello') chrome.storage.local.get(['key', 'uid'], (s) => reply({ op: 'hello', paired: Boolean(s.key), uid: s.uid || '' }));
  if (d.op === 'pair' && typeof d.key === 'string' && /^https:\/\/hub\.govianu\.com(\/|$)/.test(String(d.base || ''))) {
    chrome.storage.local.set({ key: d.key, base: String(d.base).replace(/\/+$/, ''), uid: String(d.uid || ''), name: String(d.name || ''), snooze: 0, shown: [] }, () => {
      chrome.runtime.sendMessage({ op: 'check' }).catch(() => {});
      reply({ op: 'paired' });
    });
  }
  if (d.op === 'off') chrome.storage.local.remove(['key', 'uid', 'state'], () => reply({ op: 'hello', paired: false, uid: '' }));
});
reply({ op: 'here' });
