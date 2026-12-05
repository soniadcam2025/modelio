// Service worker for the Shakhira Admin design UI (tg.lovcamx.online only; served at /sw.js, scope "/").
//
// What it caches: the app shell ("/") and files under /static/design/ (CSS, JS, fonts, icons), plus the manifest.
// What it never touches: /api/* (session-cookie data stays network-only, so nothing signed-in is ever stored here),
// /vc/* join and host pages, /internal/*, non-GET requests and other origins.
//
// cloudflare/build.mjs replaces __SK_BUILD__ with a hash of the bundled design files, so every deploy that changes
// a file ships a new sw.js, installs a fresh cache and deletes the old one.

const BUILD = "__SK_BUILD__";
const CACHE = `sk-design-${BUILD}`;
const SHELL = "/";
const PRECACHE = [
  SHELL,
  "/static/design/styles.css",
  "/static/design/app.js",
  "/static/design/liveviewer.js",
  "/static/design/vcbookings.js",
  "/static/design/pwa.js",
  "/static/design/splash.css",
  "/static/design/splash.js",
  "/static/design/icons/splash-model.png",
  "/manifest.webmanifest",
  "/static/design/icons/icon-192.png",
  "/static/design/icons/modelio-symbol.png",
];
const NEVER = ["/api/", "/vc/", "/internal/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload", credentials: "same-origin" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("sk-design-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((p) => url.pathname.startsWith(p))) return; // network only, never cached
  if (req.mode === "navigate") {
    if (url.pathname === "/" || url.pathname === "/index.html") event.respondWith(shellFirstNetwork(req));
    return;
  }
  if (url.pathname.startsWith("/static/design/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(cacheFirst(req));
  }
});

// The shell HTML holds no user data (the app fetches everything from /api after it loads), so it is safe to keep a
// copy for offline starts. Network first, so a deploy is picked up on the next open.
async function shellFirstNetwork(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && res.type === "basic") await cache.put(SHELL, res.clone());
    return res;
  } catch {
    return (await cache.match(SHELL)) || Response.error();
  }
}

// Static design files are versioned by the cache name, so cache first is safe and fast.
async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") cache.put(req, res.clone());
  return res;
}

// ---------- Push ----------
// Sent by the Worker (cloudflare/src/push.js, Web Push with VAPID + aes128gcm). Payloads are small JSON such as
// {"title":"Video call booked","body":"You have a Video call request pending at 10:30am (IST)","url":"/#videocalls","tag":"vc-7"}.
// Every push shows a notification straight away (iOS revokes permission for silent pushes).
// Never put member names, usernames, amounts per person or any secret in a push payload.

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const title = String(data.title || "Modelio").slice(0, 80);
  const options = {
    body: String(data.body || "").slice(0, 240),
    icon: "/static/design/icons/icon-192.png",
    badge: "/static/design/icons/badge-96.png",
    data: { url: sameOriginPath(data.url) },
  };
  if (data.tag) options.tag = String(data.tag).slice(0, 64);
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = sameOriginPath(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const win of wins) {
      if (new URL(win.url).origin === self.location.origin) {
        if ("navigate" in win) await win.navigate(target).catch(() => {});
        return win.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

// Only paths on this site may be opened from a notification.
function sameOriginPath(raw) {
  try {
    const u = new URL(raw || "/#overview", self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : "/#overview";
  } catch {
    return "/#overview";
  }
}
