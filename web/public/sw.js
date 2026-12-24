// ClinicQueue service worker: shows phone notifications and keeps the app shell available offline.
const VERSION = "cq-__BUILD__";
const SHELL = ["/", "/app.css?v=__BUILD__", "/js/main.js?v=__BUILD__", "/vendor/preact.mjs", "/vendor/hooks.mjs", "/vendor/jsxRuntime.mjs", "/fonts/inter.woff2", "/fonts/fraunces.woff2", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// network first (live data must be fresh); fall back to cache only when offline
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/ws") return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && (url.pathname.startsWith("/js/") || url.pathname.startsWith("/vendor/") || url.pathname.startsWith("/fonts/") || url.pathname.startsWith("/icons/") || url.pathname === "/app.css")) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match("/") : Response.error()))),
  );
});

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { title: "ClinicQueue", body: e.data ? e.data.text() : "" }; }
  const urgent = data.kind === "called" || data.kind === "next";
  e.waitUntil(self.registration.showNotification(data.title || "ClinicQueue", {
    body: data.body || "",
    tag: data.tag || "clinicqueue",
    renotify: true,
    requireInteraction: data.kind === "called",
    vibrate: urgent ? [300, 120, 300, 120, 500] : [150],
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: data.url || "/" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if (new URL(c.url).pathname === url && "focus" in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
