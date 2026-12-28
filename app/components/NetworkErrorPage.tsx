import { useEffect, useState } from "react";

import ShareStuffLogo from "~/components/ShareStuffLogo";
import { NETWORK_ERROR_COPY, OFFLINE_ERROR_COPY } from "~/utils/error-copy";
import { rescueLostSubmit } from "~/utils/offline-draft";
import { useOnlineStatus } from "~/utils/use-online-status";

/**
 * Shown when a page or submit never reached the server. Reloading asks for the
 * current URL again; if that fails too, the service worker answers with the
 * offline page, which keeps retrying by itself.
 *
 * If what got lost was a new item, it is saved on the device instead.
 *
 * Unlike ErrorPage this offers no links, since they would fail the same way.
 */
export default function NetworkErrorPage() {
  const isOnline = useOnlineStatus();
  const copy = isOnline ? NETWORK_ERROR_COPY : OFFLINE_ERROR_COPY;

  const [rescuedName, setRescuedName] = useState<string | null>(null);

  useEffect(() => {
    void rescueLostSubmit().then((name) => {
      if (name) setRescuedName(name);
    });
  }, []);

  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-neutral-50">
      <div className="border-b border-neutral-200 bg-white px-4 py-4 sm:px-6">
        <ShareStuffLogo />
      </div>

      <main className="flex flex-1 items-center justify-center px-4 py-16">
        <div className="w-full max-w-lg rounded-lg border border-neutral-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-2xl font-bold text-neutral-900">{copy.title}</h1>
          <p className="mt-4 text-neutral-600">{copy.message}</p>
          {rescuedName ? (
            <p
              role="status"
              className="mt-4 rounded-md border border-success-200 bg-success-50 px-4 py-3 text-sm text-success-800"
            >
              <span className="font-medium">{rescuedName}</span> is saved on this
              device and will upload when ShareStuff can be reached.
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-8 flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary-500 px-4 py-3 font-medium text-white transition-colors hover:bg-primary-600"
          >
            Try again
          </button>
        </div>
      </main>
    </div>
  );
}
