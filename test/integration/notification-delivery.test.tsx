import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so this one can't share user-flows' test.db.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-notification-delivery.db"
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

vi.mock("~/models/email.server", () => ({
  sendEmail: vi.fn(),
}));

vi.mock("web-push", () => ({
  default: { sendNotification: vi.fn(), setVapidDetails: vi.fn() },
}));

import type { ActionFunction } from "@remix-run/node";
import { waitFor } from "@testing-library/react";
import webpush from "web-push";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sendEmail } from "~/models/email.server";
import {
  createNotification,
  deliverNotification,
} from "~/models/notification.server";
import {
  MAX_SUBSCRIPTIONS_PER_USER,
  savePushSubscription,
} from "~/models/push.server";
import {
  action as profileAction,
  loader as profileLoader,
} from "~/routes/profile";
import {
  action as subscribeAction,
  loader as subscribeLoader,
} from "~/routes/push.subscribe";

import {
  createAuthenticatedFormPost,
  createAuthenticatedRequest,
  createUnverifiedUser,
  createVerifiedUser,
  ensureTestDatabase,
  invokeRouteHandler,
  prisma,
  readJsonResponse,
} from "./test-db";

const sendEmailMock = vi.mocked(sendEmail);
const sendPushMock = vi.mocked(webpush.sendNotification);

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-1";
const KEYS = {
  p256dh: Buffer.alloc(65, 4).toString("base64url"),
  auth: Buffer.alloc(16, 1).toString("base64url"),
};
const SUBSCRIBE_URL = "http://localhost/push/subscribe";

const NOTIFICATION = {
  type: "LENDING_REQUEST" as const,
  title: "New Borrow Request",
  message: 'Someone asked for "Drill".',
  link: "/items/abc",
};

function addDevice(userId: string, endpoint = ENDPOINT) {
  return savePushSubscription({ userId, subscription: { endpoint, ...KEYS } });
}

/** Creates the row with delivery off, then delivers it and waits. */
async function notifyAndDeliver(userId: string, overrides = {}) {
  const notification = await createNotification({
    ...NOTIFICATION,
    ...overrides,
    userId,
  });
  await deliverNotification(notification);
  return notification;
}

async function callSubscribe(
  method: "POST" | "DELETE",
  body: unknown,
  userId?: string
) {
  const init = { method, body: JSON.stringify(body) };
  const { response } = await invokeRouteHandler(
    subscribeAction as ActionFunction,
    {
      request: userId
        ? await createAuthenticatedRequest(userId, SUBSCRIBE_URL, init)
        : new Request(SUBSCRIBE_URL, init),
      params: {},
      context: {},
    }
  );
  return response.status;
}

beforeEach(async () => {
  await ensureTestDatabase();
  sendEmailMock.mockReset().mockResolvedValue(undefined);
  sendPushMock
    .mockReset()
    .mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  vi.stubEnv("VAPID_PUBLIC_KEY", "public");
  vi.stubEnv("VAPID_PRIVATE_KEY", "private");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  vi.stubEnv("APP_ORIGIN", "https://share.example");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("notification delivery", () => {
  it("emails and pushes to every device", async () => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await addDevice(user.id);
    await addDevice(user.id, `${ENDPOINT}-b`);

    const { id } = await notifyAndDeliver(user.id);

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@example.com",
        subject: NOTIFICATION.title,
        text: expect.stringContaining("https://share.example/items/abc"),
      })
    );
    expect(sendPushMock).toHaveBeenCalledTimes(2);
    const [subscription, payload] = sendPushMock.mock.calls[0];
    expect(subscription).toEqual({ endpoint: ENDPOINT, keys: KEYS });
    expect(JSON.parse(String(payload))).toEqual({
      title: NOTIFICATION.title,
      body: NOTIFICATION.message,
      url: "/items/abc",
      tag: id,
    });
  });

  it("doesn't email people who turned it off or never verified", async () => {
    const optedOut = await createVerifiedUser({ email: "off@example.com" });
    await prisma.user.update({
      where: { id: optedOut.id },
      data: { emailNotifications: false },
    });
    const unverified = await createUnverifiedUser({ email: "new@example.com" });
    await addDevice(optedOut.id);

    await notifyAndDeliver(optedOut.id);
    await notifyAndDeliver(unverified.id);

    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(sendPushMock).toHaveBeenCalledTimes(1);
  });

  it("sends nothing to a suspended user", async () => {
    const user = await createVerifiedUser({ email: "gone@example.com" });
    await prisma.user.update({
      where: { id: user.id },
      data: { suspendedAt: new Date() },
    });
    await addDevice(user.id);

    await notifyAndDeliver(user.id);

    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("delivers a repeated notification once, and different ones each", async () => {
    const user = await createVerifiedUser({ email: "owner@example.com" });

    const burst = await Promise.all([
      createNotification({ ...NOTIFICATION, userId: user.id }),
      createNotification({ ...NOTIFICATION, userId: user.id }),
      createNotification({
        ...NOTIFICATION,
        userId: user.id,
        message: "Other",
      }),
    ]);
    await Promise.all(burst.map(deliverNotification));

    expect(sendEmailMock).toHaveBeenCalledTimes(2);
    expect(await prisma.notification.count()).toBe(3);
  });

  it("is off under test unless asked for", async () => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await createNotification({ ...NOTIFICATION, userId: user.id });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("doesn't make the caller wait for, or see, a failed delivery", async () => {
    vi.stubEnv("NOTIFICATION_DELIVERY", "on");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await addDevice(user.id);
    sendPushMock.mockRejectedValue(new Error("push down"));
    let failEmail!: (error: Error) => void;
    sendEmailMock.mockReturnValueOnce(
      new Promise((_, reject) => {
        failEmail = reject;
      })
    );

    // Resolves although the email is still hanging.
    await createNotification({ ...NOTIFICATION, userId: user.id });
    await waitFor(() => expect(sendEmailMock).toHaveBeenCalled());
    failEmail(new Error("smtp down"));

    const output = () => logged.mock.calls.flat().join(" ");
    await waitFor(() => expect(output()).toContain("smtp down"));
    expect(output()).toContain("push down");

    // One failure must not block the emails queued behind it.
    await createNotification({
      ...NOTIFICATION,
      userId: user.id,
      message: "Next",
    });
    await waitFor(() => expect(sendEmailMock).toHaveBeenCalledTimes(2));
  });

  it.each([404, 410])("forgets a device after a %i", async (statusCode) => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await addDevice(user.id);
    await addDevice(user.id, `${ENDPOINT}-b`);
    sendPushMock.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { statusCode })
    );

    await notifyAndDeliver(user.id);

    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("keeps a device after a temporary failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await addDevice(user.id);
    sendPushMock.mockRejectedValue(
      Object.assign(new Error("busy"), { statusCode: 503 })
    );

    await notifyAndDeliver(user.id);

    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("skips push when it isn't configured", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    const user = await createVerifiedUser({ email: "owner@example.com" });
    await addDevice(user.id);

    await notifyAndDeliver(user.id);

    expect(sendPushMock).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("/push/subscribe", () => {
  const subscription = { endpoint: ENDPOINT, keys: KEYS };

  it("answers 401 when signed out", async () => {
    expect(await callSubscribe("POST", subscription)).toBe(401);
    expect(await callSubscribe("DELETE", { endpoint: ENDPOINT })).toBe(401);
    const { response } = await invokeRouteHandler(subscribeLoader, {
      request: new Request(SUBSCRIBE_URL),
      params: {},
      context: {},
    });
    expect(response.status).toBe(401);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("moves an endpoint to whoever subscribes with it last", async () => {
    const first = await createVerifiedUser({ email: "first@example.com" });
    const second = await createVerifiedUser({ email: "second@example.com" });

    expect(await callSubscribe("POST", subscription, first.id)).toBe(200);
    expect(await callSubscribe("POST", subscription, second.id)).toBe(200);

    expect(await prisma.pushSubscription.findMany()).toEqual([
      expect.objectContaining({ endpoint: ENDPOINT, userId: second.id }),
    ]);
  });

  it.each([
    ["no body", null],
    ["no keys", { endpoint: ENDPOINT }],
    ["bad keys", { endpoint: ENDPOINT, keys: { p256dh: "x", auth: "y" } }],
    ["http", { endpoint: "http://push.example.com/1", keys: KEYS }],
    ["an IP address", { endpoint: "https://10.0.0.1/1", keys: KEYS }],
    ["an IPv6 address", { endpoint: "https://[fdaa::1]/1", keys: KEYS }],
    ["localhost", { endpoint: "https://localhost/1", keys: KEYS }],
    ["an internal host", { endpoint: "https://app.internal/1", keys: KEYS }],
    ["another port", { endpoint: "https://push.example.com:22/", keys: KEYS }],
  ])("rejects %s", async (_, body) => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    expect(await callSubscribe("POST", body, user.id)).toBe(400);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("only removes the caller's own device", async () => {
    const owner = await createVerifiedUser({ email: "owner@example.com" });
    const other = await createVerifiedUser({ email: "other@example.com" });
    await addDevice(owner.id);

    await callSubscribe("DELETE", { endpoint: ENDPOINT }, other.id);
    expect(await prisma.pushSubscription.count()).toBe(1);
    await callSubscribe("DELETE", { endpoint: ENDPOINT }, owner.id);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("caps the number of devices, keeping the newest", async () => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    for (let index = 0; index <= MAX_SUBSCRIPTIONS_PER_USER; index++) {
      await addDevice(user.id, `${ENDPOINT}-${index}`);
    }
    expect(await prisma.pushSubscription.count()).toBe(
      MAX_SUBSCRIPTIONS_PER_USER
    );
    expect(
      await prisma.pushSubscription.findUnique({
        where: { endpoint: `${ENDPOINT}-0` },
      })
    ).toBeNull();
  });
});

describe("profile settings", () => {
  async function loadSettings(userId: string) {
    const { response } = await invokeRouteHandler(profileLoader, {
      request: await createAuthenticatedRequest(
        userId,
        "http://localhost/profile"
      ),
      params: {},
      context: {},
    });
    return (await readJsonResponse<any>(response)).notificationSettings;
  }

  it("persists the email choice and only lists the user's devices", async () => {
    const user = await createVerifiedUser({ email: "owner@example.com" });
    const other = await createVerifiedUser({ email: "other@example.com" });
    await addDevice(user.id);
    await addDevice(other.id, `${ENDPOINT}-other`);
    expect(await loadSettings(user.id)).toEqual({
      email: true,
      push: { publicKey: "public", endpoints: [ENDPOINT] },
    });

    await invokeRouteHandler(profileAction, {
      request: await createAuthenticatedFormPost(
        user.id,
        "http://localhost/profile",
        { action: "update-email-notifications", enabled: "false" }
      ),
      params: {},
      context: {},
    });
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("VAPID_PUBLIC_KEY", "");

    expect(await loadSettings(user.id)).toEqual({ email: false, push: null });
  });
});
