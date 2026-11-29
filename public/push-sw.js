/* ─── Amer Group · push-only Service Worker ───
 *
 * This is the ONLY service worker the app registers, and it deliberately does
 * nothing but receive Web Push notifications:
 *   • no fetch handler, no cache, never serves the app shell;
 *   • so it cannot resurrect a stale build (the reason index.html removes every
 *     other worker aggressively).
 *
 * Registered lazily from src/lib/push.ts when the user enables Web Push.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'Amer Group';
  const options = {
    body: data.body || 'تذكير من Amer Group',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    tag: data.tag || 'amer-reminder',
    renotify: true,
    requireInteraction: true,
    dir: 'rtl',
    lang: 'ar',
    data: { url: data.url || '/' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) {
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })(),
  );
});
