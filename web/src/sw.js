// Keeps the app itself in the browser, so it opens without a connection. Items are never kept here: the worker
// keeps those, locked. vite.config.ts fills in the list of files and a name that changes with them.
const NAME = "__NAME__";
const FILES = __FILES__;

addEventListener("install", (e) => {
  e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => skipWaiting()));
});
addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((n) => n !== NAME).map((n) => caches.delete(n)))).then(() => clients.claim()));
});
addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Signing in, sessions and sync always go to the server.
  if (e.request.method !== "GET" || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  e.respondWith(caches.match(url.pathname, { cacheName: NAME }).then((kept) => kept ?? fetch(e.request)));
});
