const CACHE = 'mydock-shell-__BUILD_HASH__';
const ROOT = new URL('./', self.location.href);
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './mydock.js',
  './dock-utils.js',
  './manifest.json',
  './js/ui.js',
  './js/storage.js',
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
  './files/samples/planning.md',
  './files/samples/welcome.html',
  './files/samples/focus-notes.md',
  './files/samples/budget.csv',
];
self.addEventListener('install', (event) =>
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(
        ASSETS.map(async (path) => {
          try {
            const response = await fetch(new URL(path, ROOT), { cache: 'reload' });
            if (response.ok) await cache.put(new URL(path, ROOT), response);
          } catch {}
        }),
      ),
    ),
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
