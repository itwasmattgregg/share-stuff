import { prisma } from "~/db.server";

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
  return prisma.notification.create({
    data: {
      userId,
      type,
      title,
      message,
      link,
    },
  });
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
