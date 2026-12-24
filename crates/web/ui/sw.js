const CACHE = "hop-__VERSION__";
const FILES = __FILES__;
const PAGE = "/";

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(
        FILES.map(async (path) => {
          const known = path.startsWith("/assets/") && (await caches.match(path));
          await (known ? cache.put(path, known) : cache.add(path));
        }),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = request.mode === "navigate" && !url.pathname.startsWith("/api/") ? PAGE : url.pathname;
  if (!FILES.includes(path)) return;
  event.respondWith(caches.match(path).then((known) => known ?? fetch(request)));
});
