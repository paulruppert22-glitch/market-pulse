/* Market Pulse service worker: caches the app shell and shows web push alerts. */
const CACHE_NAME = 'market-pulse-shell-v3';
const CORE_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => undefined).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Live market data, news, alerts, and search must always go to the network.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => caches.match('/').then((cached) => cached || caches.match(request)))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => cached);
    })
  );
});

function safeAlertPath(value) {
  if (typeof value !== 'string') return '/alerts';
  // Only same-origin absolute paths are allowed. Reject protocol-relative URLs like //example.com.
  return value.startsWith('/') && !value.startsWith('//') ? value : '/alerts';
}

// A push arrives from the Market Pulse server even when no app window is open.
// Safari requires every push to show a visible notification immediately.
self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      try {
        data = { body: event.data.text() };
      } catch {
        data = {};
      }
    }
  }
  if (!data || typeof data !== 'object') data = {};

  const title = typeof data.title === 'string' && data.title.trim() ? data.title : 'Market Pulse alert';
  const body =
    typeof data.body === 'string' && data.body.trim() ? data.body : 'Open Market Pulse to see your alerts.';
  const notificationId = typeof data.notificationId === 'string' ? data.notificationId : null;
  const options = {
    body,
    icon: typeof data.icon === 'string' && data.icon ? data.icon : '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: typeof data.tag === 'string' && data.tag ? data.tag : `market-pulse-${notificationId || Date.now()}`,
    data: {
      url: safeAlertPath(data.url),
      notificationId,
    },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

// If the browser rotates a push subscription, register the new one on the server.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const oldSubscription = event.oldSubscription;
      let newSubscription = event.newSubscription;
      if (!newSubscription && oldSubscription?.options?.applicationServerKey) {
        newSubscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: oldSubscription.options.applicationServerKey,
        });
      }
      if (!newSubscription) return;
      const payload = {
        subscription: typeof newSubscription.toJSON === 'function' ? newSubscription.toJSON() : newSubscription,
      };
      if (oldSubscription?.endpoint) payload.previousEndpoint = oldSubscription.endpoint;
      const response = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    })().catch((err) => console.warn('[sw] Could not refresh the push subscription:', err))
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = safeAlertPath(event.notification.data && event.notification.data.url);
  const targetUrl = new URL(targetPath, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus().then((focused) => {
            if (focused && 'navigate' in focused) return focused.navigate(targetUrl);
            return focused;
          }).catch(() => undefined);
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    })
  );
});
