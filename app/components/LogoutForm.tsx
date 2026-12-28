import { Form, useSubmit } from "@remix-run/react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { useOfflineQueue } from "~/components/OfflineQueueProvider";

/**
 * The logout button. Asks first when items added offline haven't uploaded yet,
 * since they stay behind on this device, which may be a shared one.
 */
export default function LogoutForm({
  buttonClassName,
}: {
  buttonClassName: string;
}) {
  const queue = useOfflineQueue();
  const submit = useSubmit();
  const [isAsking, setIsAsking] = useState(false);
  const count = queue.items.length;

  async function logout({ discard }: { discard: boolean }) {
    if (discard) {
      await queue.discard(queue.items.map((item) => item.clientRequestId));
    }
    void queue.clearSignedInUser();
    submit(null, { method: "post", action: "/logout" });
  }

  const choiceClass =
    "min-h-[44px] w-full rounded-lg px-4 py-2 font-medium transition-colors";

  return (
    <>
      <Form
        action="/logout"
        method="post"
        onSubmit={(event) => {
          if (count > 0) {
            event.preventDefault();
            setIsAsking(true);
          } else {
            void queue.clearSignedInUser();
          }
        }}
      >
        <button type="submit" className={buttonClassName}>
          Logout
        </button>
      </Form>

      {isAsking
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
              <div
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="logout-title"
                aria-describedby="logout-message"
                onKeyDown={(event) => {
                  if (event.key === "Escape") setIsAsking(false);
                }}
                className="w-full max-w-md rounded-lg bg-white p-6 shadow-lg"
              >
                <h2
                  id="logout-title"
                  className="text-lg font-bold text-neutral-900"
                >
                  {count === 1
                    ? "1 item hasn't uploaded yet"
                    : `${count} items haven't uploaded yet`}
                </h2>
                <p id="logout-message" className="mt-2 text-neutral-600">
                  If you keep {count === 1 ? "it, it stays" : "them, they stay"}{" "}
                  on this device and will upload the next time you sign in here.
                  Other accounts can't see what you added.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={() => void logout({ discard: false })}
                    className={`${choiceClass} bg-primary-500 text-white hover:bg-primary-600`}
                  >
                    Keep and log out
                  </button>
                  <button
                    type="button"
                    onClick={() => void logout({ discard: true })}
                    className={`${choiceClass} text-danger-600 hover:bg-danger-50`}
                  >
                    Discard and log out
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsAsking(false)}
                    className={`${choiceClass} text-neutral-700 hover:bg-neutral-100`}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
