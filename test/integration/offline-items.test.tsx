// @vitest-environment node -- happy-dom Files turn into text in a request body.
import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so each integration file has its own database.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-offline-items.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } =
    require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({
  prisma: integrationPrisma,
}));

const storage = vi.hoisted(() => ({
  configured: false,
  uploadObject: vi.fn(async (_: { key: string }) => {}),
}));

vi.mock("~/models/storage.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/models/storage.server")>()),
  isStorageConfigured: () => storage.configured,
  uploadObject: storage.uploadObject,
}));

import { beforeEach, describe, expect, it } from "vitest";

import { createItem } from "~/models/item.server";
import { action as newItemAction } from "~/routes/items.new";
import { action as syncAction } from "~/routes/items.sync";

import {
  createAuthenticatedRequest,
  createFormPost,
  createVerifiedUser,
  ensureTestDatabase,
  invokeRouteHandler,
  prisma,
  readJsonResponse,
} from "./test-db";

const REQUEST_ID = "3f0c8a52-6a51-4c39-9a5f-0a6c5f3f7d11";
const SYNC_URL = "http://localhost/items/sync";

type SyncReply = {
  ok: boolean;
  itemId?: string;
  error?: string;
  photoWarning?: string | null;
};

function itemForm(userId: string, overrides: Record<string, string> = {}) {
  const form = new FormData();
  const fields = {
    clientRequestId: REQUEST_ID,
    userId,
    name: "Cordless Drill",
    description: "18V",
    category: "Tool",
    condition: "Good",
    ...overrides,
  };
  Object.entries(fields).forEach(([key, value]) => form.set(key, value));
  form.append("tags", "Power Tools");
  form.append("tags", "garage");
  return form;
}

async function sync(sessionUserId: string, body: FormData) {
  const { response, thrown } = await invokeRouteHandler(syncAction, {
    request: await createAuthenticatedRequest(sessionUserId, SYNC_URL, {
      method: "POST",
      body,
    }),
    params: {},
    context: {},
  });
  expect(thrown).toBe(false);
  return {
    status: response.status,
    data: await readJsonResponse<SyncReply>(response),
  };
}

describe("uploading items added offline", () => {
  let ann: Awaited<ReturnType<typeof createVerifiedUser>>;
  let bob: Awaited<ReturnType<typeof createVerifiedUser>>;

  beforeEach(async () => {
    storage.configured = false;
    storage.uploadObject.mockReset();
    await ensureTestDatabase();
    ann = await createVerifiedUser({ email: "ann@example.com" });
    bob = await createVerifiedUser({ email: "bob@example.com" });
  });

  it("creates the item once, however often it is sent", async () => {
    const first = await sync(ann.id, itemForm(ann.id));
    const second = await sync(ann.id, itemForm(ann.id));

    expect(first.status).toBe(200);
    expect(second).toEqual(first);
    const items = await prisma.item.findMany({
      include: { itemTags: { include: { tag: true } } },
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: first.data.itemId,
      ownerId: ann.id,
      name: "Cordless Drill",
      category: "Tool",
    });
    expect(items[0].itemTags.map(({ tag }) => tag.slug).sort()).toEqual([
      "garage",
      "power-tools",
    ]);
  });

  it("resolves two simultaneous sends to the same item", async () => {
    const fields = {
      name: "Drill",
      ownerId: ann.id,
      clientRequestId: REQUEST_ID,
    };
    const [a, b] = await Promise.all([createItem(fields), createItem(fields)]);

    expect(a.id).toBe(b.id);
    expect(await prisma.item.count()).toBe(1);
  });

  it("finishes an item whose first upload died halfway", async () => {
    await createItem({
      name: "Cordless Drill",
      ownerId: ann.id,
      clientRequestId: REQUEST_ID,
    });
    const { status, data } = await sync(ann.id, itemForm(ann.id));

    expect(status).toBe(200);
    expect(
      await prisma.itemTag.count({ where: { itemId: data.itemId } })
    ).toBe(2);
  });

  it("doesn't reveal or change an item when someone else reuses its id", async () => {
    const original = await sync(ann.id, itemForm(ann.id));
    const reused = await sync(bob.id, itemForm(bob.id, { name: "Hijacked" }));

    expect(reused.status).toBe(400);
    expect(reused.data).not.toHaveProperty("itemId");
    const items = await prisma.item.findMany();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: original.data.itemId,
      name: "Cordless Drill",
      ownerId: ann.id,
    });
  });

  it("refuses an item saved by another account", async () => {
    expect((await sync(bob.id, itemForm(ann.id))).status).toBe(409);
    expect(await prisma.item.count()).toBe(0);
  });

  it("answers 401, not a redirect, without a valid session", async () => {
    const { response } = await invokeRouteHandler(syncAction, {
      request: await createFormPost(SYNC_URL, { name: "Drill" }),
      params: {},
      context: {},
    });
    expect(response.status).toBe(401);

    await prisma.user.delete({ where: { id: bob.id } });
    expect((await sync(bob.id, itemForm(bob.id))).status).toBe(401);
  });

  it("applies the form's validation", async () => {
    const unnamed = await sync(ann.id, itemForm(ann.id, { name: "  " }));
    expect(unnamed).toMatchObject({
      status: 400,
      data: { error: "Item name is required" },
    });

    const overTagged = itemForm(ann.id);
    for (let i = 0; i < 10; i++) overTagged.append("tags", `tag ${i}`);
    expect((await sync(ann.id, overTagged)).data.error).toMatch(/at most 10/);

    const withoutId = itemForm(ann.id, { clientRequestId: "" });
    expect((await sync(ann.id, withoutId)).status).toBe(400);
    expect(await prisma.item.count()).toBe(0);
  });

  describe("photos", () => {
    const withPhoto = (type = "image/jpeg") => {
      const form = itemForm(ann.id);
      form.set("photo", new File([new Uint8Array(10)], "photo.jpg", { type }));
      return form;
    };

    it("creates the item without the photo when storage is not set up", async () => {
      const { status, data } = await sync(ann.id, withPhoto());
      expect(status).toBe(200);
      expect(data.photoWarning).toMatch(/not configured/);
      expect(await prisma.item.count()).toBe(1);
    });

    it("creates the item without a photo the server can't accept", async () => {
      storage.configured = true;
      const { status, data } = await sync(ann.id, withPhoto("image/gif"));
      expect(status).toBe(200);
      expect(data.photoWarning).toMatch(/JPEG or WebP/);
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it("creates the item without the photo when storing it fails", async () => {
      storage.configured = true;
      storage.uploadObject.mockRejectedValue(new Error("R2 is down"));
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      const { status, data } = await sync(ann.id, withPhoto());
      expect(status).toBe(200);
      expect(data.photoWarning).toMatch(/couldn't be stored/);
    });

    it("stores the photo once", async () => {
      storage.configured = true;
      await sync(ann.id, withPhoto());
      const { data } = await sync(ann.id, withPhoto());

      expect(data.photoWarning).toBeNull();
      expect(storage.uploadObject).toHaveBeenCalledTimes(1);
      const item = await prisma.item.findFirstOrThrow();
      expect(item.photoKey).toBe(storage.uploadObject.mock.calls[0][0].key);
    });

    it("is still an error on the regular form, where another can be picked", async () => {
      const { response } = await invokeRouteHandler(newItemAction, {
        request: await createAuthenticatedRequest(
          ann.id,
          "http://localhost/items/new",
          { method: "POST", body: withPhoto() }
        ),
        params: {},
        context: {},
      });
      expect(response.status).toBe(400);
      expect(await prisma.item.count()).toBe(0);
    });
  });

  it("recognises a form submit that is sent again from the queue", async () => {
    const { response } = await invokeRouteHandler(newItemAction, {
      request: await createAuthenticatedRequest(
        ann.id,
        "http://localhost/items/new",
        { method: "POST", body: itemForm(ann.id) }
      ),
      params: {},
      context: {},
    });
    const { data } = await sync(ann.id, itemForm(ann.id));

    expect(response.headers.get("Location")).toBe(`/items/${data.itemId}`);
    expect(await prisma.item.count()).toBe(1);
  });
});
