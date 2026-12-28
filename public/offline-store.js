/*
 * Items added while offline, for the two places that can't load the app's
 * bundle: the offline page and the service worker. Plain JS, no build step.
 *
 * The app's own version is app/utils/offline-queue.ts and offline-sync.ts, which
 * also explain the rules for shared devices. Both sides use the same database,
 * so names, entry shape and upload behaviour have to match;
 * app/utils/offline-queue.test.ts runs them against each other.
 */
(function (root) {
  const DB_NAME = "sharestuff-offline";
  const DB_VERSION = 1;
  const ITEMS_STORE = "items";
  const META_STORE = "meta";
  const SIGNED_IN_USER_KEY = "signed-in-user";
  const SYNC_TAG = "sharestuff-offline-items";
  const SYNC_URL = "/items/sync";
  const REQUEST_TIMEOUT_MS = 60000;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(ITEMS_STORE, {
          keyPath: "clientRequestId",
        });
        request.result.createObjectStore(META_STORE, { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transact(storeName, mode, work) {
    const db = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = work(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request && request.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  async function getSignedInUser() {
    const marker = await transact(META_STORE, "readonly", (store) =>
      store.get(SIGNED_IN_USER_KEY)
    );
    return marker ? marker.userId : null;
  }

  async function read(userId) {
    const all = await transact(ITEMS_STORE, "readonly", (store) =>
      store.getAll()
    );
    const own = all
      .filter((item) => item.userId === userId)
      .sort((a, b) => a.createdAt - b.createdAt);
    return { own, othersCount: all.length - own.length };
  }

  function put(item) {
    return transact(ITEMS_STORE, "readwrite", (store) => {
      store.put(item);
    });
  }

  function update(clientRequestId, changes) {
    return transact(ITEMS_STORE, "readwrite", (store) => {
      const request = store.get(clientRequestId);
      request.onsuccess = () => {
        if (request.result) store.put(Object.assign(request.result, changes));
      };
    });
  }

  function remove(clientRequestId) {
    return transact(ITEMS_STORE, "readwrite", (store) => {
      store.delete(clientRequestId);
    });
  }

  function createId() {
    if (root.crypto.randomUUID) return root.crypto.randomUUID();
    // Safari before 15.4.
    const bytes = root.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
    return hex
      .join("")
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }

  /** Saves without the photo if the device has no room for it. */
  async function add(userId, draft) {
    const item = Object.assign({}, draft, {
      clientRequestId: createId(),
      userId,
      createdAt: Date.now(),
      attempts: 0,
      lastError: null,
      needsAttention: false,
    });
    try {
      await put(item);
      return { photoDropped: false };
    } catch (error) {
      if (!item.photo) throw error;
      await put(Object.assign(item, { photo: null }));
      return { photoDropped: true };
    }
  }

  function announce(message) {
    if (!root.BroadcastChannel) return;
    const channel = new root.BroadcastChannel(SYNC_TAG);
    channel.postMessage(message);
    channel.close();
  }

  function buildForm(item) {
    const form = new FormData();
    form.set("clientRequestId", item.clientRequestId);
    form.set("userId", item.userId);
    form.set("name", item.name);
    form.set("description", item.description);
    form.set("category", item.category);
    form.set("condition", item.condition);
    form.set("photoUrl", item.photoUrl || "");
    item.tags.forEach((tag) => form.append("tags", tag));
    if (item.photo) {
      const blob = new Blob([item.photo.bytes], { type: item.photo.type });
      form.set("photo", blob, item.photo.name);
    }
    return form;
  }

  /** Same outcomes as sendOfflineItem in app/utils/offline-sync.ts. */
  async function send(item) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await root.fetch(SYNC_URL, {
        method: "POST",
        body: buildForm(item),
        credentials: "same-origin",
        redirect: "manual",
        signal: controller.signal,
      });
      if (
        response.status === 401 ||
        response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400)
      ) {
        return { status: "signed-out" };
      }
      if (response.status === 409) return { status: "wrong-user" };

      const data = await response.json().catch(() => null);
      if (response.ok) {
        return data && data.ok
          ? { status: "uploaded", photoWarning: data.photoWarning || null }
          : { status: "offline" };
      }
      if ([400, 413, 422].includes(response.status)) {
        return {
          status: "rejected",
          error:
            (data && data.error) || "ShareStuff couldn't accept this item.",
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

  /** Same steps as syncOfflineItems in app/utils/offline-sync.ts. */
  async function sync(userId) {
    const tried = new Set();
    const uploaded = [];
    let shouldRetry = false;

    for (;;) {
      const { own } = await read(userId);
      const item = own.find(
        (entry) => !entry.needsAttention && !tried.has(entry.clientRequestId)
      );
      if (!item) break;
      tried.add(item.clientRequestId);

      const outcome = await send(item);
      const attempts = item.attempts + 1;
      if (outcome.status === "uploaded") {
        await remove(item.clientRequestId);
        uploaded.push({ name: item.name, photoWarning: outcome.photoWarning });
      } else if (outcome.status === "rejected") {
        await update(item.clientRequestId, {
          attempts,
          lastError: outcome.error,
          needsAttention: true,
        });
      } else if (outcome.status === "failed") {
        shouldRetry = true;
        await update(item.clientRequestId, {
          attempts,
          lastError: outcome.error,
        });
      } else if (outcome.status === "offline") {
        shouldRetry = true;
        await update(item.clientRequestId, {
          attempts,
          lastError: "Couldn't reach ShareStuff. It will be tried again.",
        });
        break;
      } else {
        // Signed out, or signed in as someone else: wait for the app.
        break;
      }
    }

    announce(
      uploaded.length > 0
        ? { type: "uploaded", userId, uploaded }
        : { type: "changed" }
    );
    return shouldRetry;
  }

  /** Resolves to whether something is left that is worth trying again. */
  async function syncInBackground() {
    const userId = await getSignedInUser();
    if (!userId) return false;
    const locks = root.navigator.locks;
    if (!locks) return sync(userId);
    // When an open tab is already syncing, it also handles the retries.
    return locks.request(SYNC_TAG, { ifAvailable: true }, (lock) =>
      lock ? sync(userId) : false
    );
  }

  root.ShareStuffOffline = {
    SYNC_TAG,
    getSignedInUser,
    read,
    add,
    remove,
    syncInBackground,
  };
})(self);
