import { useState } from "react";

import { useOfflineQueue } from "~/components/OfflineQueueProvider";
import type { QueuedItem } from "~/utils/offline-queue";
import { dedupeTagNames, validateTagNames } from "~/utils/tag";
import { useOnlineStatus } from "~/utils/use-online-status";

const BUTTON_CLASS =
  "min-h-[44px] rounded-md px-3 text-sm font-medium transition-colors disabled:opacity-60";

/**
 * Items saved on this device that haven't reached the server. Reads browser
 * storage, so it renders nothing on the server or during hydration.
 */
export default function PendingUploads({
  className = "",
}: {
  className?: string;
}) {
  const queue = useOfflineQueue();
  const isOnline = useOnlineStatus();
  const { items, othersCount, isSyncing, needsSignIn } = queue;

  if (items.length === 0 && othersCount === 0) return null;

  return (
    <div className={`space-y-4 ${className}`}>
      {items.length > 0 ? (
        <section
          aria-labelledby="pending-uploads-heading"
          className="rounded-lg border border-warning-200 bg-warning-50 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="pending-uploads-heading"
              className="text-base font-semibold text-neutral-900"
            >
              Waiting to upload ({items.length})
            </h2>
            {isOnline && !needsSignIn ? (
              <button
                type="button"
                onClick={queue.syncNow}
                disabled={isSyncing}
                className={`${BUTTON_CLASS} bg-primary-500 text-white hover:bg-primary-600`}
              >
                {isSyncing ? "Syncing…" : "Sync now"}
              </button>
            ) : null}
          </div>
          {needsSignIn ? (
            <p className="mt-2 text-sm text-neutral-700" role="alert">
              You've been signed out. Your items are safe on this device.{" "}
              <a
                href="/login?redirectTo=/items"
                className="font-medium text-primary-700 underline"
              >
                Sign in to upload them
              </a>
            </p>
          ) : (
            <p className="mt-1 text-sm text-neutral-600">
              Saved on this device only.{" "}
              {isOnline
                ? "Others can see them once they've uploaded."
                : "They'll upload when you're back online."}
            </p>
          )}
          <ul className="mt-3 divide-y divide-warning-200">
            {items.map((item) => (
              <PendingItem key={item.clientRequestId} item={item} />
            ))}
          </ul>
        </section>
      ) : null}

      {othersCount > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2 text-sm text-neutral-600">
          <p>
            {othersCount} {othersCount === 1 ? "item" : "items"} saved by
            another account on this device.
          </p>
          <button
            type="button"
            className={`${BUTTON_CLASS} text-danger-600 hover:bg-danger-50`}
            onClick={() => {
              if (
                window.confirm(
                  "Discard them? They haven't been uploaded, and their owner won't be able to get them back."
                )
              ) {
                void queue.discardOthers();
              }
            }}
          >
            Discard
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PendingItem({ item }: { item: QueuedItem }) {
  const queue = useOfflineQueue();
  const isOnline = useOnlineStatus();
  const [isEditing, setIsEditing] = useState(false);
  const isSending = queue.sendingId === item.clientRequestId;

  const status = isSending
    ? "Uploading…"
    : item.lastError ?? (isOnline ? "Waiting" : "Waiting for a connection");
  const details = [item.category, ...item.tags, item.photo && "Photo attached"]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="py-3">
      {isEditing ? (
        <EditPendingItem item={item} onDone={() => setIsEditing(false)} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium text-neutral-900">
              {item.name}
            </p>
            {details ? (
              <p className="text-sm text-neutral-600">{details}</p>
            ) : null}
            <p
              className={`text-sm ${
                item.needsAttention ? "text-danger-700" : "text-neutral-500"
              }`}
            >
              {status}
            </p>
          </div>
          <div className="flex">
            {item.lastError && isOnline ? (
              <button
                type="button"
                disabled={queue.isSyncing}
                onClick={() => void queue.retry(item.clientRequestId)}
                className={`${BUTTON_CLASS} text-primary-700 hover:bg-white`}
              >
                Retry
              </button>
            ) : null}
            <button
              type="button"
              disabled={isSending}
              onClick={() => setIsEditing(true)}
              aria-label={`Edit ${item.name}`}
              className={`${BUTTON_CLASS} text-primary-700 hover:bg-white`}
            >
              Edit
            </button>
            <button
              type="button"
              disabled={isSending}
              onClick={() => {
                if (
                  window.confirm(
                    `Discard ${item.name}? It hasn't been uploaded.`
                  )
                ) {
                  void queue.discard([item.clientRequestId]);
                }
              }}
              aria-label={`Discard ${item.name}`}
              className={`${BUTTON_CLASS} text-danger-600 hover:bg-white`}
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function EditPendingItem({
  item,
  onDone,
}: {
  item: QueuedItem;
  onDone: () => void;
}) {
  const queue = useOfflineQueue();
  const [error, setError] = useState<string | null>(null);
  const inputClass =
    "mt-1 min-h-[44px] w-full rounded-md border border-neutral-300 px-3 text-base";

  // Not a <form>: OfflineBanner holds those back while offline.
  const [name, setName] = useState(item.name);
  const [tags, setTags] = useState(item.tags.join(", "));

  async function save() {
    const tagNames = dedupeTagNames(tags.split(","));
    const problem = name.trim()
      ? validateTagNames(tagNames)
      : "Item name is required";
    if (problem) {
      setError(problem);
      return;
    }
    onDone();
    await queue.edit(item.clientRequestId, {
      name: name.trim(),
      tags: tagNames,
    });
  }

  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium text-neutral-700">
        Name
        <input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={inputClass}
        />
      </label>
      <label className="block text-sm font-medium text-neutral-700">
        Tags, separated by commas
        <input
          type="text"
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          className={inputClass}
        />
      </label>
      {error ? (
        <p className="text-sm text-danger-700" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void save()}
          className={`${BUTTON_CLASS} bg-primary-500 text-white hover:bg-primary-600`}
        >
          Save
        </button>
        <button
          type="button"
          onClick={onDone}
          className={`${BUTTON_CLASS} text-neutral-700 hover:bg-white`}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
