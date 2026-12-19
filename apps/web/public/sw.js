// CareConnect's service worker: Web Push, and an offline page. Registered
// by components/toast-provider.tsx and components/push-notifications.tsx.
//
// Offline: only a page that couldn't load at all (no connection) gets
// /offline.html instead of the browser's error. Nothing else is cached:
// pages hold medical details, and a phone is often shared, so a page is
// always fetched fresh and never kept on the device.
const OFFLINE_CACHE = "careconnect-offline-v1";
const OFFLINE_URL = "/offline.html";

// skipWaiting + clients.claim: an updated sw.js takes over at once, rather
// than waiting until every tab using the old one closes (so a change here
// reaches people already registered).
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(OFFLINE_CACHE).then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" }))));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      // Older offline pages (a later version renames the cache).
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((key) => key.startsWith("careconnect-offline-") && key !== OFFLINE_CACHE).map((key) => caches.delete(key))),
        ),
      // Starts each page's request while this worker wakes up, so having a
      // fetch handler doesn't slow navigation down.
      self.registration.navigationPreload?.enable(),
    ]),
  );
});

// Page loads only (not data, images or scripts): the network as usual, and
// the offline page if there's no connection.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") {
    return;
  }
  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        return preloaded || (await fetch(event.request));
      } catch {
        return (await caches.match(OFFLINE_URL)) || Response.error();
      }
    })(),
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "CareConnect", body: "You have a new notification." };
  try {
    if (event.data) {
      data = { ...data, ...event.data.json() };
    }
  } catch {
    // Non-JSON payload — fall back to the default text above.
  }

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title, {
        body: data.body,
        tag: "careconnect-notification",
      }),
      // Also hand the payload to any open tab so it can render an in-page
      // toast — the OS notification above depends on browser/OS settings
      // (site permission, Focus Assist, the browser running at all) that
      // this page has no visibility into or control over; a toast in an
      // already-open tab doesn't share those failure modes.
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((clients) => {
          for (const client of clients) {
            client.postMessage({ type: "careconnect-push", ...data });
          }
        }),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow("/");
      }
    }),
  );
});
