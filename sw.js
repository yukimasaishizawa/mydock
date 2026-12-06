const CACHE = 'mydock-shell-__BUILD_HASH__-v4';
const ROOT = new URL('./', self.location.href);
const ASSETS = [
  './index.html',
  './style.css',
  './script.js',
  './mydock.js',
  './dock-utils.js',
  './manifest.json',
  './js/ui.js',
  './js/storage.js',
  './js/legacy-migration.js',
  './js/cloud-sync.js',
  './js/tasks.js',
  './js/dashboard.js',
  './js/files.js',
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
            .filter((k) => k.startsWith('mydock-shell-') && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== ROOT.origin ||
    !url.pathname.startsWith(ROOT.pathname)
  )
    return;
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
        caches
          .match(event.request)
          .then(
            (cached) =>
              cached ||
              new Response(
                'This page is not available offline yet. Open My Dock once while connected.',
                { status: 503, headers: { 'Content-Type': 'text/plain' } },
              ),
          ),
      ),
  );
});
