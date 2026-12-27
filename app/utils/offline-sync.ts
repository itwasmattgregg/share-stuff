import type { OfflineItemStore, QueuedItem } from "~/utils/offline-queue";
import { SYNC_TAG } from "~/utils/offline-queue";

export const SYNC_URL = "/items/sync";
const REQUEST_TIMEOUT_MS = 60_000;

export type SendOutcome =
  | { status: "uploaded"; photoWarning: string | null }
  /** The server refused the item itself. Only the user can fix that. */
  | { status: "rejected"; error: string }
  /** The server had a problem with this one; others may still go through. */
  | { status: "failed"; error: string }
  | { status: "offline" }
  | { status: "signed-out" }
  | { status: "wrong-user" };

export type UploadedItem = { name: string; photoWarning: string | null };

export type SyncResult = {
  uploaded: UploadedItem[];
  /** Why the run ended early, if it did. The queue is kept in every case. */
  stopped: "offline" | "signed-out" | "wrong-user" | null;
  /** Something is left that is worth trying again without the user's help. */
  shouldRetry: boolean;
};

export function buildSyncForm(item: QueuedItem) {
  const form = new FormData();
  form.set("clientRequestId", item.clientRequestId);
  form.set("userId", item.userId);
  form.set("name", item.name);
  form.set("description", item.description);
  form.set("category", item.category);
  form.set("condition", item.condition);
  form.set("photoUrl", item.photoUrl ?? "");
  item.tags.forEach((tag) => form.append("tags", tag));
  if (item.photo) {
    form.set(
      "photo",
      new Blob([item.photo.bytes], { type: item.photo.type }),
      item.photo.name
    );
  }
  return form;
}

export async function sendOfflineItem(
  item: QueuedItem,
  fetchImpl: typeof fetch = fetch
): Promise<SendOutcome> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetchImpl(SYNC_URL, {
      method: "POST",
      body: buildSyncForm(item),
      credentials: "same-origin",
      // A followed redirect to the login page would end in a 200.
      redirect: "manual",
      signal: controller.signal,
    });

    if (response.status === 401 || isRedirect(response)) {
      return { status: "signed-out" };
    }
    if (response.status === 409) return { status: "wrong-user" };

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      photoWarning?: string | null;
    } | null;

    // Insist on our own answer: public Wi-Fi sign-in pages also return 200.
    if (response.ok) {
      return data?.ok
        ? { status: "uploaded", photoWarning: data.photoWarning ?? null }
        : { status: "offline" };
    }
    if ([400, 413, 422].includes(response.status)) {
      return {
        status: "rejected",
        error: data?.error ?? "ShareStuff couldn't accept this item.",
      };
    }
    return {
      status: "failed",
      error: "ShareStuff had a problem saving this. It will be tried again.",
    };
  } catch {
    return { status: "offline" };
  } finally {
    clearTimeout(timeout);
  }
}

function isRedirect(response: Response) {
  return (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  );
}

/**
 * Uploads one user's queue, one item at a time. An entry is removed only once
 * the server has confirmed it, so an interrupted run can at worst send an item
 * twice, and the server recognises the repeat by its clientRequestId.
 */
export async function syncOfflineItems({
  store,
  userId,
  send = sendOfflineItem,
  onSending,
}: {
  store: OfflineItemStore;
  userId: string;
  send?: (item: QueuedItem) => Promise<SendOutcome>;
  onSending?: (clientRequestId: string) => void;
}): Promise<SyncResult> {
  const result: SyncResult = {
    uploaded: [],
    stopped: null,
    shouldRetry: false,
  };
  const tried = new Set<string>();

  for (;;) {
    // Read again each time, to see edits, discards and additions made meanwhile.
    const { own } = await store.read(userId);
    const item = own.find(
      (entry) => !entry.needsAttention && !tried.has(entry.clientRequestId)
    );
    if (!item) return result;

    const { clientRequestId } = item;
    tried.add(clientRequestId);
    onSending?.(clientRequestId);
    const outcome = await send(item);

    switch (outcome.status) {
      case "uploaded":
        await store.remove([clientRequestId]);
        result.uploaded.push({
          name: item.name,
          photoWarning: outcome.photoWarning,
        });
        break;
      case "rejected":
        await store.update(clientRequestId, {
          attempts: item.attempts + 1,
          lastError: outcome.error,
          needsAttention: true,
        });
        break;
      case "failed":
        result.shouldRetry = true;
        await store.update(clientRequestId, {
          attempts: item.attempts + 1,
          lastError: outcome.error,
        });
        break;
      case "offline":
        await store.update(clientRequestId, {
          attempts: item.attempts + 1,
          lastError: "Couldn't reach ShareStuff. It will be tried again.",
        });
        return { ...result, stopped: "offline", shouldRetry: true };
      default:
        return { ...result, stopped: outcome.status, shouldRetry: false };
    }
  }
}

/**
 * Runs `work` unless another tab or the service worker is already syncing, in
 * which case it returns null. Without Web Locks (older Safari) it just runs;
 * the server copes with the same item arriving twice.
 */
export async function withSyncLock<T>(
  work: () => Promise<T>
): Promise<T | null> {
  if (!navigator.locks) return work();
  return navigator.locks.request(SYNC_TAG, { ifAvailable: true }, (lock) =>
    lock ? work() : null
  );
}

/** 5s, 10s, 20s ... up to five minutes. */
export function retryDelay(failedRuns: number) {
  return Math.min(5000 * 2 ** Math.max(0, failedRuns - 1), 5 * 60_000);
}
