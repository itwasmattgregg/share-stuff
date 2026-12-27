/*
 * Push notifications for the ShareStuff service worker, loaded by sw.js with
 * importScripts(). The server sends JSON: { title, body, url, tag }.
 *
 * Wrapped in a function because both scripts share one global scope, where a
 * name declared twice would stop the whole worker from loading.
 */
(() => {
  const PUSH_FALLBACK_URL = "/notifications";
  const PUSH_SUBSCRIBE_URL = "/push/subscribe";

  /** Only paths within this site are opened; anything else goes to the inbox. */
  function safeNotificationUrl(url) {
    const fallback = new URL(PUSH_FALLBACK_URL, self.location.origin).href;
    if (typeof url !== "string" || !url.startsWith("/")) return fallback;
    try {
      // Resolving also catches "//host" and "/\host", which leave the site.
      const resolved = new URL(url, self.location.origin);
      return resolved.origin === self.location.origin
        ? resolved.href
        : fallback;
    } catch {
      return fallback;
    }
  }

  function readPushPayload(data) {
    try {
      const payload = data ? data.json() : null;
      return payload && typeof payload === "object" ? payload : {};
    } catch {
      return {};
    }
  }

  self.addEventListener("push", (event) => {
    const { title, body, url, tag } = readPushPayload(event.data);

    // Browsers require every push to show something, even an unreadable one.
    event.waitUntil(
      self.registration.showNotification(title || "ShareStuff", {
        body: body || "You have a new notification.",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: tag || undefined,
        data: { url: safeNotificationUrl(url) },
      })
    );
  });

  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data;
    event.waitUntil(openUrl((data && data.url) || safeNotificationUrl()));
  });

  async function openUrl(url) {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    const existing =
      windows.find((client) => client.focused) ||
      windows.find((client) => client.visibilityState === "visible") ||
      windows[0];

    if (existing) {
      try {
        // Navigate first: focusing uses up the click's permission to open a
        // window, which is still needed if this window can't be navigated.
        const navigated = await existing.navigate(url);
        if (navigated) {
          await navigated.focus();
          return;
        }
      } catch {
        // Not controlled by this worker, or closed meanwhile.
      }
    }

    await self.clients.openWindow(url);
  }

  // The browser replaced or expired this device's subscription.
  self.addEventListener("pushsubscriptionchange", (event) => {
    event.waitUntil(renewSubscription(event));
  });

  async function renewSubscription(event) {
    let subscription = event.newSubscription;

    if (!subscription) {
      const response = await fetch(PUSH_SUBSCRIBE_URL);
      if (!response.ok) return;
      const { publicKey } = await response.json();
      if (!publicKey) return;
      subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      });
    }

    await fetch(PUSH_SUBSCRIBE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription),
    });
  }

  /*
   * Signing out: stop this device from showing the previous person's
   * notifications. Dropping the subscription here covers every logout button;
   * the server deletes its row when the push service next reports it gone. The
   * request itself is only observed, never answered.
   */
  self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "POST") return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.pathname !== "/logout")
      return;
    // Offline, the logout fails too and the person stays signed in.
    if (!self.navigator.onLine) return;

    event.waitUntil(
      self.registration.pushManager
        .getSubscription()
        .then((subscription) => subscription && subscription.unsubscribe())
        .catch(() => {})
    );
  });
})();
