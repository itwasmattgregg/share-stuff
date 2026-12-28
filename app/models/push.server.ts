import { isIP } from "node:net";

import webpush from "web-push";

import { prisma } from "~/db.server";

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
};

export type PushSubscriptionInput = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

/** A real person has a handful of devices; the rest are stale or abuse. */
export const MAX_SUBSCRIPTIONS_PER_USER = 20;

// Push services reject payloads over about 4 KB, so long text is shortened.
const MAX_TITLE_LENGTH = 100;
const MAX_BODY_LENGTH = 300;

const SEND_OPTIONS = {
  // A device that has been off for longer finds the news in the app instead.
  TTL: 7 * 24 * 60 * 60,
  timeout: 10_000,
};

let checkedConfig: { key: string; publicKey: string | null } | undefined;

/**
 * The key browsers subscribe with, or null when push is not configured. Unset
 * keys are a supported setup; unusable ones are logged once and also disable it.
 */
export function getVapidPublicKey(): string | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  const key = JSON.stringify([publicKey, privateKey, subject]);

  if (checkedConfig?.key === key) return checkedConfig.publicKey;

  let usableKey: string | null = null;
  if (publicKey && privateKey && subject) {
    try {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      usableKey = publicKey;
    } catch (error) {
      console.error(
        "[push] Disabled: the VAPID settings are invalid.",
        error instanceof Error ? error.message : error
      );
    }
  } else if (publicKey || privateKey) {
    console.warn(
      "[push] Disabled: set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT."
    );
  }

  checkedConfig = { key, publicKey: usableKey };
  return usableKey;
}

/**
 * The server later posts to this URL, so it must look like a public push
 * service rather than something on the private network.
 */
export function isValidPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    hostname.includes(".") &&
    isIP(hostname) === 0 &&
    !/\.(internal|local|localhost|localdomain|home\.arpa)$/.test(hostname)
  );
}

function isBase64UrlOfLength(value: unknown, bytes: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+={0,2}$/.test(value) &&
    Buffer.from(value, "base64url").length === bytes
  );
}

/** Validates the shape a browser's `PushSubscription.toJSON()` produces. */
export function parsePushSubscription(
  value: unknown
): PushSubscriptionInput | null {
  if (typeof value !== "object" || value === null) return null;
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: unknown };
  if (typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };

  if (
    !isValidPushEndpoint(endpoint) ||
    !isBase64UrlOfLength(p256dh, 65) ||
    !isBase64UrlOfLength(auth, 16)
  ) {
    return null;
  }
  return { endpoint, p256dh, auth };
}

export async function getUserPushEndpoints({ userId }: { userId: string }) {
  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
    select: { endpoint: true },
  });
  return subscriptions.map((subscription) => subscription.endpoint);
}

/**
 * An endpoint identifies one browser, so if another account used it before, it
 * now belongs to whoever is signed in there.
 */
export async function savePushSubscription({
  userId,
  subscription: { endpoint, p256dh, auth },
}: {
  userId: string;
  subscription: PushSubscriptionInput;
}) {
  const saved = await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: { endpoint, p256dh, auth, userId },
    update: { p256dh, auth, userId },
  });

  const excess = await prisma.pushSubscription.findMany({
    where: { userId, id: { not: saved.id } },
    orderBy: { createdAt: "desc" },
    skip: MAX_SUBSCRIPTIONS_PER_USER - 1,
    select: { id: true },
  });
  if (excess.length > 0) {
    await prisma.pushSubscription.deleteMany({
      where: { id: { in: excess.map(({ id }) => id) } },
    });
  }

  return saved;
}

export async function deletePushSubscription({
  userId,
  endpoint,
}: {
  userId: string;
  endpoint: string;
}) {
  return prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
}

function truncate(text: string, maxLength: number) {
  const characters = Array.from(text);
  return characters.length > maxLength
    ? `${characters.slice(0, maxLength - 1).join("")}…`
    : text;
}

/** Sends to every device of the user. Failures are logged, never thrown. */
export async function sendPushToUser({
  userId,
  payload,
}: {
  userId: string;
  payload: PushPayload;
}) {
  if (!getVapidPublicKey()) return;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
  });
  const body = JSON.stringify({
    ...payload,
    title: truncate(payload.title, MAX_TITLE_LENGTH),
    body: truncate(payload.body, MAX_BODY_LENGTH),
  });

  await Promise.all(
    subscriptions.map(async ({ id, endpoint, p256dh, auth }) => {
      try {
        await webpush.sendNotification(
          { endpoint, keys: { p256dh, auth } },
          body,
          SEND_OPTIONS
        );
      } catch (error) {
        await handleSendError(id, endpoint, error);
      }
    })
  );
}

async function handleSendError(id: string, endpoint: string, error: unknown) {
  const statusCode = (error as { statusCode?: number } | null)?.statusCode;

  try {
    if (statusCode === 404 || statusCode === 410) {
      // The browser unsubscribed or was reset; this endpoint never comes back.
      await prisma.pushSubscription.deleteMany({ where: { id } });
      return;
    }
  } catch (cleanupError) {
    console.error("[push] Could not remove a dead subscription", cleanupError);
    return;
  }

  // Only the host: the full endpoint is enough to send to that device.
  console.error(
    `[push] Sending via ${new URL(endpoint).host} failed`,
    statusCode ?? (error instanceof Error ? error.message : error)
  );
}
