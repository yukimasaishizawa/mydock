const CACHE = 'mydock-shell-__BUILD_HASH__-v5';
const ROOT = new URL('./', self.location.href);
const APP_URL = new URL('./index.html#tasks', ROOT).href;
const ASSETS = [
  './index.html',
  './style.css',
  './script.js',
  './mydock.js',
  './dock-utils.js',
  './notification-config.js',
  './manifest.json',
  './js/ui.js',
  './js/storage.js',
  './js/legacy-migration.js',
  './js/cloud-sync.js',
  './js/tasks.js',
  './js/dashboard.js',
  './js/date-picker.js',
  './js/files.js',
  './js/notifications.js',
  './files/logo.png',
  './files/applogo.png',
  './files/applogo192.png',
  './files/dashboard.png',
  './files/task_management.png',
  './files/expense_manager.png',
  './files/work_time_tracker.png',
  './files/file.png',
  './tools/tool.css',
  './tools/expense_manager/expense_manager.html',
  './tools/expense_manager/expense_manager.js',
  './tools/work_time_tracker/work_time_tracker.html',
  './tools/work_time_tracker/work_time_tracker.js',
  './tools/work_time_tracker/work_time_logic.js',
  './tools/work_time_tracker/attendance.js',
  './tools/work_time_tracker/bulk_shift.js',
];

self.addEventListener('install', (event) =>
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      try {
        await cache.addAll(ASSETS.map((path) => new URL(path, ROOT).href));
      } catch (error) {
        await caches.delete(CACHE);
        throw error;
      }
    }),
  ),
);

self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('mydock-shell-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let payload = {};
      try {
        payload = event.data?.json() || {};
      } catch {
        payload = { body: event.data?.text() || '' };
      }
      const data = payload.data || payload;
      const icon = data.icon || new URL('files/applogo.png', ROOT).href;
      const destination = safeNotificationUrl(data.url);
      await self.registration.showNotification(data.title || 'My Dock', {
        body: data.body || payload.notification?.body || '',
        icon,
        badge: icon,
        tag: data.tag || 'mydock-task-notification',
        data: { url: destination },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destination = safeNotificationUrl(event.notification.data?.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (typeof client.navigate === 'function') {
          await client.navigate(destination);
        }
        await client.focus();
        return;
      }
      await self.clients.openWindow(destination);
    })(),
  );
});

function safeNotificationUrl(value) {
  try {
    const url = new URL(value || APP_URL, ROOT);
    if (url.origin === ROOT.origin && url.pathname.startsWith(ROOT.pathname)) {
      return url.href;
    }
  } catch {
    // Use the app's task view for malformed or external destinations.
  }
  return APP_URL;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== ROOT.origin ||
    !url.pathname.startsWith(ROOT.pathname)
  ) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(async () =>
        (await caches.match(new URL('./index.html', ROOT))) ||
        new Response('My Dock has not been cached on this device yet. Open it online once first.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      ),
    );
    return;
  }

  if (!ASSETS.some((path) => new URL(path, ROOT).pathname === url.pathname)) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, clone)));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then(
          (cached) =>
            cached ||
            new Response('This page is not available offline yet. Open My Dock once while connected.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain' },
            }),
        ),
      ),
  );
});
