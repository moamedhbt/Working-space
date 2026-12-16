// Service worker : affiche les notifications push et gère le clic.
// Vibration demandée explicitement (sur Android, sans « vibrate » le téléphone peut rester silencieux).
const VIBRATION = [220, 120, 220];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch {}
  const title = typeof data.title === 'string' ? data.title.slice(0, 80) : 'Atelier Manager';
  const body = typeof data.body === 'string' ? data.body.slice(0, 200) : 'Une activité a été signalée.';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/icons/atelier-192-v2.png',
    badge: '/icons/atelier-192-v2.png',
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
    silent: false,
    vibrate: VIBRATION,
    // Une notification par événement : remplace l'ancienne du même type au lieu d'en empiler dix,
    // et re-vibre à chaque nouvelle alerte (renotify) même si elle remplace la précédente.
    tag: title,
    renotify: true,
    requireInteraction: false
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
