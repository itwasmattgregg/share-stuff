import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useLoaderData, useNavigation } from "@remix-run/react";

import Layout from "~/components/Layout";
import {
  getUnreadNotificationCount,
  getUserNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
} from "~/models/notification.server";
import { requireUserId } from "~/session.server";
import {
  isNavigationSubmittingFields,
  submitButtonClassName,
} from "~/utils/form-submission";

/** Fixed locale and time zone so server and client render the same text. */
function formatNotificationDateTime(date: string) {
  return `${new Date(date).toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })} UTC`;
}

function getPage(request: Request) {
  const page = Number(new URL(request.url).searchParams.get("page"));
  return Number.isInteger(page) && page > 1 && page <= 100_000 ? page : 1;
}

function pagePath(page: number) {
  return page > 1 ? `/notifications?page=${page}` : "/notifications";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const page = getPage(request);
  const [{ notifications, hasOlder }, unreadCount] = await Promise.all([
    getUserNotifications({ userId, page }),
    getUnreadNotificationCount({ userId }),
  ]);
  return json({ notifications, hasOlder, unreadCount, page });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const formData = await request.formData();
  const action = formData.get("action");
  const notificationId = formData.get("notificationId");

  if (action === "mark-read" && typeof notificationId === "string") {
    await markNotificationAsRead({ notificationId, userId });
  } else if (action === "open" && typeof notificationId === "string") {
    const { link } = await markNotificationAsRead({ notificationId, userId });
    if (link) {
      return redirect(link);
    }
  } else if (action === "mark-all-read") {
    await markAllNotificationsAsRead({ userId });
  } else if (action === "delete" && typeof notificationId === "string") {
    await deleteNotification({ notificationId, userId });
  }

  return redirect(pagePath(getPage(request)));
};

export default function NotificationsPage() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const { unreadCount, page, hasOlder } = data;

  return (
    <Layout>
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-neutral-900 mb-4">Notifications</h1>
        <p className="text-neutral-600">
          {unreadCount > 0
            ? `${unreadCount} unread notification${unreadCount !== 1 ? "s" : ""}`
            : "All caught up!"}
        </p>
      </div>

      {unreadCount > 0 && (
        <div className="mb-4">
          <Form method="post" className="inline">
            <input type="hidden" name="action" value="mark-all-read" />
            <button
              type="submit"
              disabled={isNavigationSubmittingFields(navigation, {
                action: "mark-all-read",
              })}
              className={submitButtonClassName(
                "rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600 shadow-md transition-colors"
              )}
            >
              {isNavigationSubmittingFields(navigation, {
                action: "mark-all-read",
              })
                ? "Updating…"
                : "Mark All as Read"}
            </button>
          </Form>
        </div>
      )}

      {data.notifications.length === 0 ? (
        <div className="bg-white border border-neutral-200 rounded-lg p-12 text-center">
          <p className="text-neutral-500 text-lg">{page > 1 ? "No older notifications." : "No notifications yet."}</p>
          <p className="text-neutral-400 text-sm mt-2">
            You'll see notifications here when there's activity on your communities
            or lending requests.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {data.notifications.map((notification) => (
            <div
              key={notification.id}
              className={`rounded-lg border p-4 ${
                notification.read
                  ? "bg-neutral-50 border-neutral-200"
                  : "bg-primary-50 border-primary-200"
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <h3
                    className={`font-semibold ${
                      notification.read ? "text-neutral-700" : "text-neutral-900"
                    }`}
                  >
                    {notification.title}
                  </h3>
                  <p
                    className={`mt-1 text-sm ${
                      notification.read ? "text-neutral-600" : "text-neutral-700"
                    }`}
                  >
                    {notification.message}
                  </p>
                  <p className="text-xs text-neutral-500 mt-2">
                    {formatNotificationDateTime(notification.createdAt)}
                  </p>
                </div>
                <div className="ml-4 flex gap-2">
                  {!notification.read && (
                    <Form method="post" className="inline">
                      <input type="hidden" name="action" value="mark-read" />
                      <input
                        type="hidden"
                        name="notificationId"
                        value={notification.id}
                      />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          action: "mark-read",
                          notificationId: notification.id,
                        })}
                        className={submitButtonClassName(
                          "text-xs text-primary-600 hover:text-primary-800"
                        )}
                      >
                        {isNavigationSubmittingFields(navigation, {
                          action: "mark-read",
                          notificationId: notification.id,
                        })
                          ? "Saving…"
                          : "Mark Read"}
                      </button>
                    </Form>
                  )}
                  <Form method="post" className="inline">
                    <input type="hidden" name="action" value="delete" />
                    <input
                      type="hidden"
                      name="notificationId"
                      value={notification.id}
                    />
                    <button
                      type="submit"
                      disabled={isNavigationSubmittingFields(navigation, {
                        action: "delete",
                        notificationId: notification.id,
                      })}
                      className={submitButtonClassName(
                        "text-xs text-danger-600 hover:text-danger-700"
                      )}
                    >
                      {isNavigationSubmittingFields(navigation, {
                        action: "delete",
                        notificationId: notification.id,
                      })
                        ? "Deleting…"
                        : "Delete"}
                    </button>
                  </Form>
                </div>
              </div>
              {notification.link && (
                <Form method="post" className="mt-3">
                  <input type="hidden" name="action" value="open" />
                  <input
                    type="hidden"
                    name="notificationId"
                    value={notification.id}
                  />
                  <button
                    type="submit"
                    className="text-sm text-primary-600 hover:text-primary-700"
                  >
                    View →
                  </button>
                </Form>
              )}
            </div>
          ))}
        </div>
      )}

      {page > 1 || hasOlder ? (
        <nav
          aria-label="Notification pages"
          className="mt-6 flex justify-between text-sm font-medium"
        >
          {page > 1 ? (
            <Link
              to={pagePath(page - 1)}
              className="text-primary-600 hover:text-primary-700"
            >
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          {hasOlder ? (
            <Link
              to={pagePath(page + 1)}
              className="text-primary-600 hover:text-primary-700"
            >
              Older →
            </Link>
          ) : null}
        </nav>
      ) : null}
    </Layout>
  );
}
