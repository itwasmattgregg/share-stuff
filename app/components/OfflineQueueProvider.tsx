import { useLocation, useRevalidator } from "@remix-run/react";
import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { forgetSubmit } from "~/utils/offline-draft";
import type {
  OfflineItemDraft,
  OfflineItemStore,
  QueuedItem,
  QueueSnapshot,
} from "~/utils/offline-queue";
import {
  SYNC_TAG,
  getOfflineItemStore,
  registerBackgroundSync,
  saveOfflineItem,
} from "~/utils/offline-queue";
import type { UploadedItem } from "~/utils/offline-sync";
import {
  retryDelay,
  syncOfflineItems,
  withSyncLock,
} from "~/utils/offline-sync";

type OfflineQueue = {
  /** False until storage has been checked, and where the browser blocks it. */
  canSave: boolean;
  /** Items waiting on this device that belong to the signed-in user. */
  items: QueuedItem[];
  othersCount: number;
  sendingId: string | null;
  isSyncing: boolean;
  needsSignIn: boolean;
  save(
    draft: OfflineItemDraft
  ): Promise<{ item: QueuedItem; photoDropped: boolean }>;
  syncNow(): void;
  retry(clientRequestId: string): Promise<void>;
  edit(
    clientRequestId: string,
    changes: Pick<QueuedItem, "name" | "tags">
  ): Promise<void>;
  discard(clientRequestIds: string[]): Promise<void>;
  discardOthers(): Promise<void>;
  /** Forgets who is signed in, so the offline page stops offering its form. */
  clearSignedInUser(): Promise<void>;
};

/** Sent between tabs and the service worker. */
type QueueMessage =
  | { type: "changed" }
  | { type: "uploaded"; userId: string; uploaded: UploadedItem[] };

const EMPTY: QueueSnapshot = { own: [], othersCount: 0 };
const unavailable = () =>
  Promise.reject(new Error("Offline storage unavailable"));

const OfflineQueueContext = createContext<OfflineQueue>({
  canSave: false,
  items: [],
  othersCount: 0,
  sendingId: null,
  isSyncing: false,
  needsSignIn: false,
  save: unavailable,
  syncNow: () => {},
  retry: unavailable,
  edit: unavailable,
  discard: unavailable,
  discardOthers: unavailable,
  clearSignedInUser: () => Promise.resolve(),
});

export function useOfflineQueue() {
  return useContext(OfflineQueueContext);
}

export default function OfflineQueueProvider({
  userId,
  children,
}: {
  userId: string | null;
  children: ReactNode;
}) {
  const location = useLocation();
  const { revalidate } = useRevalidator();
  const [store, setStore] = useState<OfflineItemStore | null>(null);
  const [queue, setQueue] = useState<QueueSnapshot>(EMPTY);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [uploaded, setUploaded] = useState<UploadedItem[]>([]);

  const channel = useRef<BroadcastChannel | null>(null);
  const syncing = useRef(false);
  const syncAgain = useRef(false);
  const failedRuns = useRef(0);
  const retryTimer = useRef<number>();
  // Lets work that finishes after a sign-out or account switch notice.
  const currentUserId = useRef(userId);
  currentUserId.current = userId;

  // Getting here means the last submit was answered: see offline-draft.ts.
  useEffect(forgetSubmit, [location.key]);

  const refresh = useCallback(async () => {
    if (!store) return;
    try {
      const snapshot = await store.read(userId);
      if (currentUserId.current === userId) setQueue(snapshot);
    } catch {
      // Keep showing what we had; the next change or visit reads it again.
    }
  }, [store, userId]);

  const changed = useCallback(async () => {
    channel.current?.postMessage({ type: "changed" } satisfies QueueMessage);
    await refresh();
  }, [refresh]);

  const announce = useCallback(
    (items: UploadedItem[]) => {
      if (items.length === 0) return;
      setUploaded((current) => [...current, ...items]);
      // Only the item pages show the list. Elsewhere there's no reason to risk
      // a reload failing on a connection that has only just come back.
      if (window.location.pathname.startsWith("/items")) revalidate();
    },
    [revalidate]
  );

  const sync = useCallback(async () => {
    window.clearTimeout(retryTimer.current);
    if (!store || !userId || !navigator.onLine) return;
    if (syncing.current) {
      syncAgain.current = true;
      return;
    }
    syncing.current = true;

    const retryLater = () => {
      failedRuns.current += 1;
      retryTimer.current = window.setTimeout(
        () => void sync(),
        retryDelay(failedRuns.current)
      );
    };

    try {
      const { own } = await store.read(userId);
      if (!own.some((item) => !item.needsAttention)) return;

      setIsSyncing(true);
      const result = await withSyncLock(() =>
        syncOfflineItems({
          store,
          userId,
          onSending: (id) => {
            setSendingId(id);
            void refresh();
          },
        })
      );
      if (currentUserId.current !== userId) return;
      if (!result) {
        // Another tab or the service worker is on it and will say when done.
        retryLater();
        return;
      }

      setNeedsSignIn(result.stopped === "signed-out");
      announce(result.uploaded);
      if (result.uploaded.length > 0) {
        channel.current?.postMessage({
          type: "uploaded",
          userId,
          uploaded: result.uploaded,
        } satisfies QueueMessage);
      }
      // The session is someone else's now: have the page catch up with it.
      if (result.stopped === "wrong-user") revalidate();
      if (result.shouldRetry) retryLater();
      else failedRuns.current = 0;
    } catch {
      retryLater();
    } finally {
      syncing.current = false;
      setIsSyncing(false);
      setSendingId(null);
      await changed();
      if (syncAgain.current) {
        syncAgain.current = false;
        void sync();
      }
    }
  }, [store, userId, refresh, changed, announce, revalidate]);

  // Opening the database is the only way to find out whether it is usable.
  useEffect(() => {
    let cancelled = false;
    const candidate = getOfflineItemStore();
    candidate?.read(null).then(
      () => {
        if (!cancelled) setStore(candidate);
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!store) return;
    setQueue(EMPTY);
    setUploaded([]);
    setNeedsSignIn(false);
    failedRuns.current = 0;
    store.setSignedInUser(userId).catch(() => {});
    void refresh().then(sync);
    return () => window.clearTimeout(retryTimer.current);
    // `sync` and `refresh` change only along with these two.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, userId]);

  useEffect(() => {
    if (!store) return;
    const onOnline = () => {
      failedRuns.current = 0;
      void sync();
    };
    const onVisible = () => {
      if (!document.hidden) void refresh().then(sync);
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);

    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel(SYNC_TAG);
      channel.current.onmessage = ({ data }: MessageEvent<QueueMessage>) => {
        void refresh();
        if (data.type === "uploaded" && data.userId === userId) {
          announce(data.uploaded);
        }
      };
    }

    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      channel.current?.close();
      channel.current = null;
    };
  }, [store, userId, sync, refresh, announce]);

  const value = useMemo<OfflineQueue>(
    () => ({
      canSave: store !== null && userId !== null,
      items: queue.own,
      othersCount: queue.othersCount,
      sendingId,
      isSyncing,
      needsSignIn,
      async save(draft) {
        if (!store || !userId) return unavailable();
        const saved = await saveOfflineItem(store, userId, draft);
        await changed();
        // Asks the browser not to evict the queue when space runs low.
        void navigator.storage?.persist?.().catch(() => {});
        void registerBackgroundSync();
        void sync();
        return saved;
      },
      syncNow() {
        failedRuns.current = 0;
        void sync();
      },
      async retry(clientRequestId) {
        await store?.update(clientRequestId, {
          needsAttention: false,
          lastError: null,
        });
        await changed();
        await sync();
      },
      async edit(clientRequestId, changes) {
        await store?.update(clientRequestId, {
          ...changes,
          needsAttention: false,
          lastError: null,
        });
        await changed();
        await sync();
      },
      async discard(clientRequestIds) {
        await store?.remove(clientRequestIds);
        await changed();
      },
      async discardOthers() {
        if (userId) await store?.removeOthers(userId);
        await changed();
      },
      async clearSignedInUser() {
        await store?.setSignedInUser(null).catch(() => {});
      },
    }),
    [store, userId, queue, sendingId, isSyncing, needsSignIn, changed, sync]
  );

  return (
    <OfflineQueueContext.Provider value={value}>
      {children}
      <UploadedToast items={uploaded} onDismiss={() => setUploaded([])} />
    </OfflineQueueContext.Provider>
  );
}

const TOAST_MS = 8000;

function UploadedToast({
  items,
  onDismiss,
}: {
  items: UploadedItem[];
  onDismiss: () => void;
}) {
  const warnings = items.filter((item) => item.photoWarning);

  // A missing photo needs doing something about, so that one stays put.
  useEffect(() => {
    if (items.length === 0 || warnings.length > 0) return;
    const timer = window.setTimeout(onDismiss, TOAST_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-4 pt-[calc(1rem+env(safe-area-inset-top))]"
    >
      {items.length > 0 ? (
        <div className="pointer-events-auto flex w-full max-w-md items-start justify-between gap-3 rounded-lg border border-success-200 bg-success-50 px-4 py-3 text-sm text-success-800 shadow-lg">
          <div>
            <p className="font-medium">
              {items.length === 1
                ? `${items[0].name} was uploaded.`
                : `${items.length} items were uploaded.`}
            </p>
            {warnings.map((item, index) => (
              <p key={index} className="mt-1">
                {item.name} was added without its photo. {item.photoWarning}
              </p>
            ))}
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="-m-2 min-h-[44px] flex-shrink-0 px-2 font-medium underline"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
