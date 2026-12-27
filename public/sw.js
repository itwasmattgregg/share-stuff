/*
 * ShareStuff service worker (hand-written, no build step).
 *
 * ShareStuff is about private communities and devices get shared, so this
 * worker only ever stores public, user-independent files: the offline page, a
 * few icons and the content-hashed bundles under /build/. Page HTML, Remix
 * `?_data=` responses, item photos and anything cross-origin are never cached.
 *
 * Bump VERSION whenever offline.html or one of the PRECACHE_URLS changes: those
 * are served from the cache until the version (and so the cache name) changes.
 */
self.importScripts("/sw-push.js");
const VERSION = "v2";
const CACHE_PREFIX = "sharestuff-static-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [
  OFFLINE_URL,
  "/offline-store.js",
  "/offline-add.js",
  "/favicon.svg",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
];

// Every deploy adds newly hashed bundles, so drop the oldest entries past this.
const MAX_BUILD_ENTRIES = 200;

// Items added while offline: see app/utils/offline-queue.ts.
self.importScripts("/offline-store.js");

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // "reload" skips the HTTP cache, where these can be up to an hour stale.
      await cache.addAll(
        PRECACHE_URLS.map((url) => new Request(url, { cache: "reload" }))
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(
            (name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME
          )
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkWithOfflineFallback(request));
  } else if (url.pathname.startsWith("/build/")) {
    event.respondWith(buildAsset(event));
  } else if (PRECACHE_URLS.includes(url.pathname)) {
    event.respondWith(precachedAsset(request, url.pathname));
  }
  // Everything else (loader data, photos, lookups) goes straight to the network.
});

// Background Sync, where supported: uploads items added offline even if the app
// has been closed since. The app does the same itself whenever it is open.
self.addEventListener("sync", (event) => {
  const offline = self.ShareStuffOffline;
  if (event.tag !== offline.SYNC_TAG) return;
  event.waitUntil(
    offline.syncInBackground().then((shouldRetry) => {
      // Rejecting makes the browser fire this event again later.
      if (shouldRetry && !event.lastChance) {
        throw new Error("Some items could not be uploaded yet");
      }
    })
  );
});

async function networkWithOfflineFallback(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(OFFLINE_URL)) ?? Response.error();
  }
}

async function precachedAsset(request, pathname) {
  const cache = await caches.open(CACHE_NAME);
  return (await cache.match(pathname)) ?? fetch(request);
}

async function buildAsset(event) {
  const { request } = event;
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  // A missing bundle falls through to the app's HTML 404, which must not stick.
  const isHtml = response.headers.get("Content-Type")?.includes("text/html");
  if (response.status === 200 && response.type === "basic" && !isHtml) {
    const copy = response.clone();
    // Storage can be full or blocked; the page still gets its file.
    event.waitUntil(
      cache
        .put(request, copy)
        .then(() => trimBuildEntries(cache))
        .catch(() => {})
    );
  }
  return response;
}

async function trimBuildEntries(cache) {
  const buildRequests = (await cache.keys()).filter((request) =>
    new URL(request.url).pathname.startsWith("/build/")
  );
  // keys() is in insertion order, so the front of the list is the oldest.
  const excess = buildRequests.slice(
    0,
    Math.max(0, buildRequests.length - MAX_BUILD_ENTRIES)
  );
  await Promise.all(excess.map((request) => cache.delete(request)));
}
