/**
 * Just enough IndexedDB for the offline queue: one version, keyPath stores and
 * get/getAll/put/delete, with writes applied only when the transaction commits.
 */
type Stores = Map<string, { keyPath: string; rows: Map<string, unknown> }>;

export function createFakeIndexedDb({
  rejectPut,
}: {
  /** Returning true makes the transaction abort, as a full disk does. */
  rejectPut?: (value: any) => boolean;
} = {}): IDBFactory {
  const databases = new Map<string, Stores>();

  function openTransaction(stores: Stores, name: string) {
    const { keyPath, rows } = stores.get(name)!;
    const draft = new Map(rows);
    const work: Array<() => void> = [];
    const transaction: any = { error: null };

    const request = (compute: () => unknown) => {
      const handle: any = {};
      work.push(() => {
        handle.result = compute();
        handle.onsuccess?.();
      });
      return handle;
    };

    transaction.objectStore = () => ({
      get: (key: string) => request(() => structuredClone(draft.get(key))),
      getAll: () => request(() => structuredClone([...draft.values()])),
      delete: (key: string) => request(() => void draft.delete(key)),
      put: (value: any) => {
        const copy = structuredClone(value);
        return request(() => {
          if (rejectPut?.(copy)) {
            throw new DOMException("Full", "QuotaExceededError");
          }
          draft.set(copy[keyPath], copy);
        });
      },
    });

    queueMicrotask(() => {
      try {
        // Handlers may queue more requests, which belong to this transaction.
        while (work.length > 0) work.shift()!();
        stores.get(name)!.rows = draft;
        transaction.oncomplete?.();
      } catch (error) {
        transaction.error = error;
        transaction.onabort?.();
      }
    });
    return transaction;
  }

  return {
    open(name: string) {
      const request: any = {};
      queueMicrotask(() => {
        const isNew = !databases.has(name);
        const stores: Stores = databases.get(name) ?? new Map();
        databases.set(name, stores);
        request.result = {
          createObjectStore: (storeName: string, options: any) =>
            stores.set(storeName, {
              keyPath: options.keyPath,
              rows: new Map(),
            }),
          transaction: (storeName: string) =>
            openTransaction(stores, storeName),
          close: () => {},
        };
        if (isNew) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  } as unknown as IDBFactory;
}
