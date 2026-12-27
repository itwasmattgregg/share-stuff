import { useEffect, useState } from "react";

import type { PushStatus } from "~/utils/push-client";
import { disablePush, enablePush, getPushStatus } from "~/utils/push-client";
import { submitButtonClassName } from "~/utils/form-submission";

const EXPLANATIONS: Record<PushStatus, string> = {
  on: "This device shows a notification when something needs your attention.",
  off: "Get a notification on this device, even when ShareStuff is closed.",
  blocked:
    "Notifications are blocked for ShareStuff. Allow them in your browser or device settings, then reload this page.",
  unsupported: "This browser doesn't support push notifications.",
  "needs-install":
    "On iPhone and iPad, add ShareStuff to your Home Screen first: tap Share, then “Add to Home Screen”. Open it from there and return to this page.",
};

export default function PushNotificationSettings({
  publicKey,
  endpoints,
}: {
  publicKey: string;
  endpoints: string[];
}) {
  // Unknown until mounted: it depends on this browser, not on the account.
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    getPushStatus(publicKey, endpoints)
      .catch((): PushStatus => "unsupported")
      .then((nextStatus) => {
        if (isCurrent) setStatus(nextStatus);
      });
    return () => {
      isCurrent = false;
    };
    // `endpoints` is a new array on every load, so compare its contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicKey, endpoints.join("\n")]);

  async function run(change: () => Promise<PushStatus>, failure: string) {
    setIsBusy(true);
    setError(null);
    try {
      setStatus(await change());
    } catch (cause) {
      console.error(failure, cause);
      setError(failure);
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div>
      <h3 className="font-medium text-gray-900">Push notifications</h3>
      <p className="mt-1 text-sm text-gray-600" aria-live="polite">
        {status ? EXPLANATIONS[status] : "Checking this device…"}
      </p>
      {error ? (
        <p
          role="alert"
          className="mt-3 rounded-md bg-danger-50 p-3 text-sm text-danger-700"
        >
          {error}
        </p>
      ) : null}
      {status === "off" ? (
        <button
          type="button"
          disabled={isBusy}
          onClick={() =>
            run(
              () => enablePush(publicKey),
              "Push notifications couldn't be turned on. Please try again."
            )
          }
          className={submitButtonClassName(
            "mt-3 rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white shadow-md transition-colors hover:bg-primary-600"
          )}
        >
          {isBusy ? "Turning on…" : "Enable push notifications on this device"}
        </button>
      ) : null}
      {status === "on" ? (
        <button
          type="button"
          disabled={isBusy}
          onClick={() =>
            run(
              disablePush,
              "Push notifications couldn't be turned off. Please try again."
            )
          }
          className={submitButtonClassName(
            "mt-3 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
          )}
        >
          {isBusy ? "Turning off…" : "Turn off on this device"}
        </button>
      ) : null}
    </div>
  );
}
