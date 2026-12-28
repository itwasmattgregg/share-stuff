import type { Notification } from "@prisma/client";

import { prisma } from "~/db.server";
import { sendEmail } from "~/models/email.server";
import { sendPushToUser } from "~/models/push.server";
import { renderNotificationEmail } from "~/utils/notification-email";

export type NotificationType =
  | "COMMUNITY_APPROVED"
  | "COMMUNITY_REJECTED"
  | "COMMUNITY_JOIN_REQUEST"
  | "LENDING_REQUEST"
  | "LENDING_APPROVED"
  | "LENDING_REJECTED"
  | "LENDING_CANCELLED"
  | "ITEM_BORROWED"
  | "ITEM_RETURNED"
  | "QUEUE_ITEM_AVAILABLE"
  | "QUEUE_WAITING";

/**
 * Stores the notification, then sends it by email and push in the background.
 * Callers only wait for the in-app row, and never see a delivery failure.
 */
export async function createNotification({
  userId,
  type,
  title,
  message,
  link,
}: {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
}) {
  const notification = await prisma.notification.create({
    data: {
      userId,
      type,
      title,
      message,
      link,
    },
  });

  if (isDeliveryEnabled()) {
    void deliverNotification(notification).catch((error) => {
      console.error("[notifications] Delivery failed", error);
    });
  }

  return notification;
}

/** Tests don't send anything unless they set NOTIFICATION_DELIVERY=on. */
function isDeliveryEnabled() {
  return (
    process.env.NODE_ENV !== "test" ||
    process.env.NOTIFICATION_DELIVERY === "on"
  );
}

const REPEAT_WINDOW_MS = 60 * 1000;

/**
 * A double-clicked button can store the same notification twice. Only the first
 * one is delivered; anything that reads differently always goes out.
 */
async function isRepeat({
  id,
  userId,
  type,
  title,
  message,
  link,
  createdAt,
}: Notification) {
  const earlier = await prisma.notification.findFirst({
    where: {
      userId,
      type,
      title,
      message,
      link,
      createdAt: { gte: new Date(createdAt.getTime() - REPEAT_WINDOW_MS) },
      OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }],
    },
    select: { id: true },
  });
  return earlier !== null;
}

// One email at a time, so a burst doesn't trip the provider's rate limit.
let emailQueue: Promise<void> = Promise.resolve();

function queueEmail(message: Parameters<typeof sendEmail>[0]) {
  const sent = emailQueue.then(() => sendEmail(message));
  emailQueue = sent.catch(() => {});
  return sent;
}

/** Resolves once every channel has been tried; channel failures are logged. */
export async function deliverNotification(notification: Notification) {
  const user = await prisma.user.findUnique({
    where: { id: notification.userId },
    select: {
      email: true,
      emailVerifiedAt: true,
      emailNotifications: true,
      suspendedAt: true,
    },
  });
  if (!user || user.suspendedAt || (await isRepeat(notification))) return;

  const { id, userId, title, message, link } = notification;
  const deliveries: Promise<unknown>[] = [
    sendPushToUser({
      userId,
      payload: { title, body: message, url: link ?? "/notifications", tag: id },
    }),
  ];
  if (user.emailNotifications && user.emailVerifiedAt) {
    deliveries.push(
      queueEmail({
        to: user.email,
        ...renderNotificationEmail({ title, message, link }),
      })
    );
  }

  for (const result of await Promise.allSettled(deliveries)) {
    if (result.status === "rejected") {
      console.error(`[notifications] Delivering ${id} failed`, result.reason);
    }
  }
}

export async function getUserNotifications({
  userId,
  page = 1,
  pageSize = 50,
}: {
  userId: string;
  page?: number;
  pageSize?: number;
}) {
  // Fetch one extra row to learn whether there is an older page.
  const rows = await prisma.notification.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize + 1,
  });

  return {
    notifications: rows.slice(0, pageSize),
    hasOlder: rows.length > pageSize,
  };
}

export async function getUnreadNotificationCount({ userId }: { userId: string }) {
  return prisma.notification.count({
    where: {
      userId,
      read: false,
    },
  });
}

export async function markNotificationAsRead({
  notificationId,
  userId,
}: {
  notificationId: string;
  userId: string;
}) {
  // Ensure the notification belongs to the user
  const notification = await prisma.notification.findFirst({
    where: {
      id: notificationId,
      userId,
    },
  });

  if (!notification) {
    throw new Response("Notification not found", { status: 404 });
  }

  return prisma.notification.update({
    where: { id: notificationId },
    data: { read: true },
  });
}

export async function markAllNotificationsAsRead({ userId }: { userId: string }) {
  return prisma.notification.updateMany({
    where: {
      userId,
      read: false,
    },
    data: {
      read: true,
    },
  });
}

export async function deleteNotification({
  notificationId,
  userId,
}: {
  notificationId: string;
  userId: string;
}) {
  // Ensure the notification belongs to the user
  const notification = await prisma.notification.findFirst({
    where: {
      id: notificationId,
      userId,
    },
  });

  if (!notification) {
    throw new Response("Notification not found", { status: 404 });
  }

  return prisma.notification.delete({
    where: { id: notificationId },
  });
}
