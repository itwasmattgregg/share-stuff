/**
 * By default, Remix will handle hydrating your app on the client for you.
 * You are free to delete this file if you'd like to, but if you ever want it revealed again, you can run `npx remix reveal` ✨
 * For more information, see https://remix.run/docs/en/main/file-conventions/entry.client
 */

import { RemixBrowser } from "@remix-run/react";
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";

import { readTimeZoneCookie, setClientTimeZone } from "~/utils/time-zone";

// Hydrate with the zone the server rendered with (it read the same cookie).
setClientTimeZone(readTimeZoneCookie(document.cookie));

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <RemixBrowser />
    </StrictMode>
  );
});

if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
  const registerServiceWorker = () => {
    navigator.serviceWorker
      // public/ is served with max-age=3600; "none" keeps the browser's HTTP
      // cache out of update checks so a new worker is picked up straight away.
      .register("/sw.js", { updateViaCache: "none" })
      .catch((error) => {
        console.error("Service worker registration failed", error);
      });
  };

  // Wait for load so precaching doesn't compete with the page itself.
  if (document.readyState === "complete") {
    registerServiceWorker();
  } else {
    window.addEventListener("load", registerServiceWorker, { once: true });
  }
}
