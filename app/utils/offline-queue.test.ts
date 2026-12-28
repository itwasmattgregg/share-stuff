// @vitest-environment node -- for real Blob, FormData and Response objects.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createFakeIndexedDb } from "../../test/fake-indexeddb";
import type { OfflineItemDraft } from "./offline-queue";
import {
  createClientRequestId,
  createIndexedDbStore,
  saveOfflineItem,
  SYNC_TAG,
} from "./offline-queue";
import type { SendOutcome } from "./offline-sync";
import {
  retryDelay,
  sendOfflineItem,
  syncOfflineItems,
  SYNC_URL,
} from "./offline-sync";

const draft: OfflineItemDraft = {
  name: "Drill",
  description: "18V",
  category: "Tool",
  condition: "Good",
  tags: ["Power Tools", "garage"],
  photo: null,
  photoUrl: null,
};
const photo = {
  bytes: new Uint8Array([1, 2, 3]).buffer,
  type: "image/jpeg",
  name: "photo.jpg",
};

const newStore = () => createIndexedDbStore(createFakeIndexedDb());

async function namesFor(
  store: ReturnType<typeof newStore>,
  userId: string | null
) {
  return (await store.read(userId)).own.map((item) => item.name);
}

describe("offline queue", () => {
  it("hands out a user's own items and only a count of the others", async () => {
    const store = newStore();
    await saveOfflineItem(store, "ann", draft);
    await saveOfflineItem(store, "bob", { ...draft, name: "Bob's diary" });

    const forAnn = await store.read("ann");
    expect(forAnn.own.map((item) => item.name)).toEqual(["Drill"]);
    expect(forAnn.othersCount).toBe(1);
    expect(JSON.stringify(forAnn)).not.toContain("diary");
    expect(await store.read(null)).toEqual({ own: [], othersCount: 2 });
  });

  it("discards other accounts' items without touching your own", async () => {
    const store = newStore();
    await saveOfflineItem(store, "ann", draft);
    await saveOfflineItem(store, "bob", draft);
    await store.removeOthers("ann");

    const { own, othersCount } = await store.read("ann");
    expect(own).toHaveLength(1);
    expect(othersCount).toBe(0);
  });

  it("does not bring a discarded item back when updating it", async () => {
    const store = newStore();
    const { item } = await saveOfflineItem(store, "ann", draft);
    await store.remove([item.clientRequestId]);
    await store.update(item.clientRequestId, { lastError: "nope" });
    expect(await namesFor(store, "ann")).toEqual([]);
  });

  it("drops the photo when the device is out of space", async () => {
    const store = createIndexedDbStore(
      createFakeIndexedDb({ rejectPut: (value) => Boolean(value.photo) })
    );
    const saved = await saveOfflineItem(store, "ann", { ...draft, photo });

    expect(saved.photoDropped).toBe(true);
    expect((await store.read("ann")).own[0]).toMatchObject({
      name: "Drill",
      photo: null,
    });
  });

  it("reports failure when not even the details fit", async () => {
    const store = createIndexedDbStore(
      createFakeIndexedDb({ rejectPut: () => true })
    );
    await expect(
      saveOfflineItem(store, "ann", { ...draft, photo })
    ).rejects.toThrow();
  });

  it("makes UUIDs in browsers without crypto.randomUUID", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(255),
    });
    expect(createClientRequestId()).toBe(
      "ffffffff-ffff-4fff-bfff-ffffffffffff"
    );
    vi.unstubAllGlobals();
  });
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("sending an item", () => {
  async function send(respond: () => Response | Promise<Response>) {
    const store = newStore();
    const { item } = await saveOfflineItem(store, "ann", { ...draft, photo });
    const fetchMock = vi.fn(async (..._: Parameters<typeof fetch>) =>
      respond()
    );
    const outcome = await sendOfflineItem(item, fetchMock);
    return { outcome, item, request: fetchMock.mock.calls[0] };
  }

  it("posts every field with the session cookie", async () => {
    const { outcome, item, request } = await send(() =>
      jsonResponse({ ok: true, photoWarning: "No storage" })
    );
    const [url, init] = request;
    const body = init?.body as FormData;

    expect(outcome).toEqual({ status: "uploaded", photoWarning: "No storage" });
    expect(url).toBe("/items/sync");
    expect(init).toMatchObject({
      credentials: "same-origin",
      redirect: "manual",
    });
    expect(body.get("clientRequestId")).toBe(item.clientRequestId);
    expect(body.get("userId")).toBe("ann");
    expect(body.getAll("tags")).toEqual(["Power Tools", "garage"]);
    expect((body.get("photo") as File).size).toBe(3);
  });

  it.each<[string, () => Response, SendOutcome["status"]]>([
    ["400", () => jsonResponse({ error: "Bad" }, 400), "rejected"],
    ["401", () => jsonResponse({}, 401), "signed-out"],
    [
      "a redirect to login",
      () => new Response(null, { status: 302 }),
      "signed-out",
    ],
    ["409", () => jsonResponse({}, 409), "wrong-user"],
    ["500", () => new Response("Oops", { status: 500 }), "failed"],
    [
      "a Wi-Fi sign-in page",
      () => new Response("<html>Welcome</html>", { status: 200 }),
      "offline",
    ],
    [
      "no answer",
      () => {
        throw new TypeError("Failed to fetch");
      },
      "offline",
    ],
  ])("treats %s correctly", async (_, respond, status) => {
    expect((await send(respond)).outcome.status).toBe(status);
  });
});

describe("syncing the queue", () => {
  async function setup(names: string[], userId = "ann") {
    const store = newStore();
    for (const name of names) {
      await saveOfflineItem(store, userId, { ...draft, name });
    }
    return store;
  }
  const uploaded: SendOutcome = { status: "uploaded", photoWarning: null };

  it("uploads everything, then has nothing left", async () => {
    const store = await setup(["A", "B"]);
    const send = vi.fn(async () => uploaded);
    const result = await syncOfflineItems({ store, userId: "ann", send });

    expect(result.uploaded.map((item) => item.name).sort()).toEqual(["A", "B"]);
    expect(result).toMatchObject({ stopped: null, shouldRetry: false });
    expect(await namesFor(store, "ann")).toEqual([]);
  });

  it("never sends another user's items", async () => {
    const store = await setup(["Bob's"], "bob");
    const send = vi.fn(async () => uploaded);
    await syncOfflineItems({ store, userId: "ann", send });

    expect(send).not.toHaveBeenCalled();
    expect(await namesFor(store, "bob")).toEqual(["Bob's"]);
  });

  it("keeps a refused item for the user to fix and carries on", async () => {
    const store = await setup(["Bad", "Good"]);
    const send = vi.fn(async (item: { name: string }) =>
      item.name === "Bad"
        ? ({ status: "rejected", error: "Too many tags" } as const)
        : uploaded
    );
    const result = await syncOfflineItems({ store, userId: "ann", send });

    expect(result.shouldRetry).toBe(false);
    expect((await store.read("ann")).own).toMatchObject([
      { name: "Bad", lastError: "Too many tags", needsAttention: true },
    ]);

    send.mockClear();
    await syncOfflineItems({ store, userId: "ann", send });
    expect(send).not.toHaveBeenCalled();
  });

  it("carries on past a server error, and asks to be run again", async () => {
    const store = await setup(["Bad", "Good"]);
    const result = await syncOfflineItems({
      store,
      userId: "ann",
      send: async (item) =>
        item.name === "Bad" ? { status: "failed", error: "500" } : uploaded,
    });

    expect(result).toMatchObject({ stopped: null, shouldRetry: true });
    expect((await store.read("ann")).own).toMatchObject([
      { name: "Bad", attempts: 1, needsAttention: false },
    ]);
  });

  it.each([
    ["offline", true],
    ["signed-out", false],
    ["wrong-user", false],
  ] as const)("stops when %s and keeps the queue", async (status, retry) => {
    const store = await setup(["A", "B"]);
    const send = vi.fn(async () => ({ status }));
    const result = await syncOfflineItems({ store, userId: "ann", send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ stopped: status, shouldRetry: retry });
    expect(await namesFor(store, "ann")).toHaveLength(2);
  });

  it("backs off, up to five minutes", () => {
    expect([1, 2, 3, 20].map(retryDelay)).toEqual([
      5000, 10_000, 20_000, 300_000,
    ]);
  });
});

describe("public/offline-store.js", () => {
  const source = readFileSync(
    path.join(process.cwd(), "public", "offline-store.js"),
    "utf8"
  );

  function load(fetchMock: () => Promise<Response>) {
    const indexedDB = createFakeIndexedDb();
    const scope: any = { indexedDB, crypto, navigator: {}, fetch: fetchMock };
    // eslint-disable-next-line no-new-func
    new Function("self", source)(scope);
    return {
      plain: scope.ShareStuffOffline,
      store: createIndexedDbStore(indexedDB),
    };
  }

  it("shares its data with the app's queue, both ways", async () => {
    const { plain, store } = load(vi.fn());
    await store.setSignedInUser("ann");
    expect(await plain.getSignedInUser()).toBe("ann");

    await plain.add("ann", { ...draft, name: "From offline page", photo });
    const { item } = await saveOfflineItem(store, "ann", { ...draft, photo });
    const { own } = await store.read("ann");
    const fromPage = own.find((entry) => entry.name === "From offline page")!;
    expect(Object.keys(fromPage).sort()).toEqual(Object.keys(item).sort());
    expect((await plain.read("ann")).own).toEqual(own);
    expect((await plain.read("bob")).othersCount).toBe(2);

    await store.setSignedInUser(null);
    expect(await plain.getSignedInUser()).toBeNull();
    expect(plain.SYNC_TAG).toBe(SYNC_TAG);
  });

  it("uploads in the background only for the signed-in user", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    const { plain, store } = load(fetchMock);
    await saveOfflineItem(store, "ann", draft);
    await saveOfflineItem(store, "bob", draft);

    expect(await plain.syncInBackground()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    await store.setSignedInUser("ann");
    expect(await plain.syncInBackground()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls as unknown[][])[0][0]).toBe(SYNC_URL);
    expect(await store.read("ann")).toEqual({ own: [], othersCount: 1 });
  });

  it.each([
    ["400", async () => jsonResponse({ error: "Bad" }, 400), false, true],
    ["401", async () => jsonResponse({}, 401), false, false],
    ["500", async () => new Response("", { status: 500 }), true, false],
    [
      "no answer",
      async () => {
        throw new TypeError("Failed to fetch");
      },
      true,
      false,
    ],
  ])(
    "keeps the item after %s",
    async (_, respond, shouldRetry, needsAttention) => {
      const { plain, store } = load(respond as () => Promise<Response>);
      await store.setSignedInUser("ann");
      await saveOfflineItem(store, "ann", draft);

      expect(await plain.syncInBackground()).toBe(shouldRetry);
      expect((await store.read("ann")).own).toMatchObject([{ needsAttention }]);
    }
  );
});
