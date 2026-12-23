// Govianu employee dashboard – notifications. The server sends an empty push; this asks the dashboard what to show
// (the 2-hourly "What are you doing right now?", or HR's "… has not logged in"), and opening it brings the dashboard up.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  e.waitUntil(fetch('./api/push/next', { credentials: 'include', cache: 'no-store' }).then((r) => r.json()).catch(() => ({})).then((m) =>
    self.registration.showNotification(m.title || 'Govianu', { body: m.body || 'Open the dashboard', tag: m.tag || 'govianu', renotify: true, requireInteraction: true, vibrate: [200, 100, 200], icon: 'icon-180.png', badge: 'icon-32.png', data: { url: m.url || './' } })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(self.registration.scope)) { c.postMessage({ wt: 'check', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
