/**
 * Items added while offline, kept in IndexedDB until they can be uploaded.
 *
 * Devices get shared, so the rules are:
 * - Every entry carries the id of the user who added it. `read(userId)` hands
 *   out that user's entries and only a count of everyone else's, so nothing
 *   above this module can display or upload another account's items. The server
 *   also refuses an upload whose user id differs from the session's.
 * - Logging out does not delete entries (the user is warned and can discard
 *   them). They stay on the device and upload the next time that same user
 *   signs in here. Any user can discard the others' without seeing them.
 * - `signed-in-user` is a marker holding just the user id, so the offline page
 *   knows who it is adding items for. It is written while signed in and cleared
 *   on logout. It grants nothing: uploading always needs a real session.
 *
 * public/offline-store.js is the plain-JS counterpart for the offline page and
 * the service worker, which can't load bundled code. Keep the names and the
 * entry shape in step; offline-queue.test.ts checks that they are.
 */
export const DB_NAME = "sharestuff-offline";
export const DB_VERSION = 1;
export const ITEMS_STORE = "items";
export const META_STORE = "meta";
export const SIGNED_IN_USER_KEY = "signed-in-user";
/** Background Sync tag, Web Lock name and BroadcastChannel name. */
export const SYNC_TAG = "sharestuff-offline-items";

const OPEN_TIMEOUT_MS = 5000;

/**
 * Raw bytes rather than a Blob: Safari has lost the contents of Blobs stored in
 * IndexedDB, and bytes survive the original file being moved or deleted.
 */
export type QueuedPhoto = { bytes: ArrayBuffer; type: string; name: string };

export type OfflineItemDraft = {
  name: string;
  description: string;
  category: string;
  condition: string;
  tags: string[];
  photo: QueuedPhoto | null;
  photoUrl: string | null;
};

export type QueuedItem = OfflineItemDraft & {
  clientRequestId: string;
  userId: string;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  /** The server refused it: not retried until the user edits or retries it. */
  needsAttention: boolean;
};

export type QueueSnapshot = { own: QueuedItem[]; othersCount: number };

export interface OfflineItemStore {
  read(userId: string | null): Promise<QueueSnapshot>;
  add(item: QueuedItem): Promise<void>;
  /** Does nothing if the entry has been removed in the meantime. */
  update(clientRequestId: string, changes: Partial<QueuedItem>): Promise<void>;
  remove(clientRequestIds: string[]): Promise<void>;
  removeOthers(userId: string): Promise<void>;
  setSignedInUser(userId: string | null): Promise<void>;
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Some browsers leave the request hanging instead of failing it.
    const timeout = setTimeout(
      () => reject(new Error("Opening the offline storage timed out")),
      OPEN_TIMEOUT_MS
    );
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ITEMS_STORE, {
        keyPath: "clientRequestId",
      });
      request.result.createObjectStore(META_STORE, { keyPath: "key" });
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timeout);
      reject(request.error);
    };
  });
}

export function createIndexedDbStore(factory: IDBFactory): OfflineItemStore {
  // A connection per operation: iOS drops open ones when the app is suspended.
  async function transact<T>(
    storeName: string,
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T> | void
  ): Promise<T> {
    const db = await openDatabase(factory);
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = work(transaction.objectStore(storeName));
        // Wait for the transaction, not the request: running out of space can
        // surface only when it commits.
        transaction.oncomplete = () => resolve(request?.result as T);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  const readAll = () =>
    transact<QueuedItem[]>(ITEMS_STORE, "readonly", (store) => store.getAll());

  async function remove(clientRequestIds: string[]) {
    await transact(ITEMS_STORE, "readwrite", (store) => {
      clientRequestIds.forEach((id) => store.delete(id));
    });
  }

  return {
    async read(userId) {
      const all = await readAll();
      const own = all
        .filter((item) => item.userId === userId)
        .sort((a, b) => a.createdAt - b.createdAt);
      return { own, othersCount: all.length - own.length };
    },
    async add(item) {
      await transact(ITEMS_STORE, "readwrite", (store) => {
        store.put(item);
      });
    },
    async update(clientRequestId, changes) {
      await transact(ITEMS_STORE, "readwrite", (store) => {
        const request = store.get(clientRequestId);
        request.onsuccess = () => {
          if (request.result) store.put({ ...request.result, ...changes });
        };
      });
    },
    remove,
    async removeOthers(userId) {
      const others = (await readAll()).filter((item) => item.userId !== userId);
      await remove(others.map((item) => item.clientRequestId));
    },
    async setSignedInUser(userId) {
      await transact(META_STORE, "readwrite", (store) => {
        if (userId) store.put({ key: SIGNED_IN_USER_KEY, userId });
        else store.delete(SIGNED_IN_USER_KEY);
      });
    },
  };
}

/** Null where the browser has no IndexedDB or blocks access to it. */
export function getOfflineItemStore(): OfflineItemStore | null {
  try {
    return typeof indexedDB === "undefined" || !indexedDB
      ? null
      : createIndexedDbStore(indexedDB);
  } catch {
    return null;
  }
}

export function createClientRequestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  // Safari before 15.4.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-");
}

/**
 * Saves a draft to the queue. If the device is out of space the photo goes
 * first: the details are tiny and are what the user would have to retype.
 * Rejects when even those don't fit.
 */
export async function saveOfflineItem(
  store: OfflineItemStore,
  userId: string,
  draft: OfflineItemDraft,
  clientRequestId: string = createClientRequestId()
): Promise<{ item: QueuedItem; photoDropped: boolean }> {
  const item: QueuedItem = {
    ...draft,
    clientRequestId,
    userId,
    createdAt: Date.now(),
    attempts: 0,
    lastError: null,
    needsAttention: false,
  };

  try {
    await store.add(item);
    return { item, photoDropped: false };
  } catch (error) {
    if (!item.photo) throw error;
    const withoutPhoto = { ...item, photo: null };
    await store.add(withoutPhoto);
    return { item: withoutPhoto, photoDropped: true };
  }
}

/** Lets the browser upload with the app closed, where it supports that. */
export async function registerBackgroundSync() {
  try {
    // `ready` never settles without a worker, as in development.
    if (!navigator.serviceWorker?.controller) return;
    const registration = (await navigator.serviceWorker
      .ready) as ServiceWorkerRegistration & {
      sync?: { register(tag: string): Promise<void> };
    };
    await registration.sync?.register(SYNC_TAG);
  } catch {
    // Optional: the app also syncs whenever it is open and online.
  }
}
