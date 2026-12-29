/* Keeps the app itself on the device so it opens with no signal. Raise V with every change to the files. */
const V = "notes-4", FILES = ["./", "index.html", "app.css", "app.js", "manifest.json", "icon-180.png", "icon-192.png", "icon-512.png", "lib/marked.js", "lib/purify.js", "lib/qrcode.js", "lib/rubik.woff2", "lib/rubik-ext.woff2"];
self.addEventListener("install", e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("notes-") && x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(V).then(async c => await c.match(e.request, { ignoreSearch: true }) || (e.request.mode === "navigate" && await c.match("index.html")) || fetch(e.request)));
});
