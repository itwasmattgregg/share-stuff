import { useEffect, useState } from "react";

import { useOnlineStatus } from "~/utils/use-online-status";

type BlockedAction = "link" | "form";

const MESSAGES: Record<BlockedAction | "idle", string> = {
  idle: "You're offline. ShareStuff will work again once you reconnect.",
  link: "You're offline, so that page can't be opened right now.",
  form: "You're offline, so that wasn't sent. What you entered is still here.",
};

/** The clicked link, if the browser would turn the click into an in-app load. */
function findInAppLink(event: MouseEvent) {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  ) {
    return null;
  }

  const link = event.target.closest<HTMLAnchorElement>("a[href]");
  if (!link || link.hasAttribute("download")) return null;
  if (link.target && link.target !== "_self") return null;
  if (link.origin !== window.location.origin) return null;

  const isSamePageAnchor =
    link.hash !== "" &&
    link.pathname === window.location.pathname &&
    link.search === window.location.search;
  return isSamePageAnchor ? null : link;
}

/** Forms marked with this save to the device themselves while offline. */
export const SAVES_OFFLINE_ATTRIBUTE = "data-saves-offline";

/**
 * Says so when the device is offline, and stops in-app links and form submits
 * from starting. Left alone, a failed navigation replaces the current page with
 * an error screen, taking anything typed into a form with it.
 *
 * Adding an item is the exception. Its form marks itself as saving offline, and
 * links to it load the page afresh, which the service worker answers with the
 * offline page and its own add-item form.
 */
export default function OfflineBanner() {
  const isOnline = useOnlineStatus();
  const [blocked, setBlocked] = useState<BlockedAction | null>(null);

  useEffect(() => {
    if (isOnline) {
      setBlocked(null);
      return;
    }

    function block(event: Event, action: BlockedAction) {
      if (navigator.onLine) return;
      event.preventDefault();
      event.stopPropagation();
      setBlocked(action);
    }
    function onClick(event: MouseEvent) {
      const link = findInAppLink(event);
      if (!link) return;
      block(event, "link");
      if (
        event.defaultPrevented &&
        link.pathname === "/items/new" &&
        window.location.pathname !== "/items/new" &&
        navigator.serviceWorker?.controller
      ) {
        window.location.assign(link.href);
      }
    }
    function onSubmit(event: SubmitEvent) {
      const form = event.target instanceof Element ? event.target : null;
      if (form?.hasAttribute(SAVES_OFFLINE_ATTRIBUTE)) return;
      block(event, "form");
    }

    // Capturing on window runs before React's own handlers on the document.
    window.addEventListener("click", onClick, true);
    window.addEventListener("submit", onSubmit, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("submit", onSubmit, true);
    };
  }, [isOnline]);

  return (
    <>
      {/* Room to scroll the end of the page clear of the fixed banner. */}
      {isOnline ? null : <div className="h-16" aria-hidden="true" />}
      <div role="status" className="fixed inset-x-0 bottom-0 z-50">
        {isOnline ? null : (
          <p className="bg-neutral-800 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 text-center text-sm font-medium text-white">
            {MESSAGES[blocked ?? "idle"]}
          </p>
        )}
      </div>
    </>
  );
}
