import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, Link, useActionData, useLoaderData } from "@remix-run/react";

import AuditLogList from "~/components/AuditLogList";
import {
  AdminActionError,
  getSuspensionBlocker,
  getUserForAdmin,
  isSuperAdmin,
  reinstateUser,
  requireAdmin,
  suspendUser,
} from "~/models/admin.server";
import { getAuditLog } from "~/models/audit.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { formatAdminDate } from "~/utils/admin-date";
import { successFlash } from "~/utils/flash";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";

const MAX_REASON_LENGTH = 1000;

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const viewerId = await requireUserId(request);
  await requireAdmin({ userId: viewerId });

  const id = params.userId ?? "";
  const [user, history, viewerIsSuperAdmin] = await Promise.all([
    getUserForAdmin({ id }),
    getAuditLog({ targetType: "USER", targetId: id, pageSize: 20 }),
    isSuperAdmin({ userId: viewerId }),
  ]);
  if (!user) {
    throw new Response("User not found", { status: 404 });
  }

  return json({
    user,
    history,
    suspensionBlocker: getSuspensionBlocker({
      actor: {
        id: viewerId,
        role: viewerIsSuperAdmin ? "SUPER_ADMIN" : "ADMIN",
      },
      target: user,
      suspend: user.suspendedAt === null,
    }),
  });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const actorId = await requireUserId(request);
  await requireAdmin({ userId: actorId });

  const targetUserId = params.userId ?? "";
  const formData = await request.formData();
  const intent = formData.get("intent");
  const reason = formData.get("reason");

  if (intent !== "suspend" && intent !== "reinstate") {
    return json({ error: "Invalid action" }, { status: 400 });
  }

  try {
    let message: string;
    if (intent === "suspend") {
      if (typeof reason === "string" && reason.length > MAX_REASON_LENGTH) {
        return json(
          { error: `Keep the reason under ${MAX_REASON_LENGTH} characters.` },
          { status: 400 }
        );
      }
      const user = await suspendUser({
        actorId,
        targetUserId,
        reason: typeof reason === "string" ? reason : "",
      });
      message = `${user.name || user.email} has been suspended.`;
    } else {
      const user = await reinstateUser({ actorId, targetUserId });
      message = `${user.name || user.email} has been reinstated and can log in again.`;
    }

    return redirectWithFlash(
      request,
      `/admin/users/${targetUserId}`,
      successFlash(message)
    );
  } catch (error) {
    if (error instanceof AdminActionError) {
      return json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
};

export default function AdminUserPage() {
  const { user, history, suspensionBlocker } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const isSubmitting = useIsSubmitting();
  const displayName = user.name || user.email;

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <Link
        to="/admin/users"
        className="text-primary-600 hover:text-primary-800 text-sm mb-4 inline-block"
      >
        ← Back to User Management
      </Link>
      <h1 className="mb-6 text-3xl font-bold text-gray-900">
        {displayName}
        {user.suspendedAt ? (
          <span className="ml-3 rounded-full bg-danger-100 px-3 py-1 align-middle text-xs font-medium text-danger-800">
            Suspended
          </span>
        ) : null}
      </h1>

      <dl className="mb-8 grid gap-4 rounded-lg border border-gray-200 bg-white p-6 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="font-medium text-gray-500">Email</dt>
          <dd className="break-words text-gray-900">
            {user.email}
            {user.emailVerifiedAt ? "" : " (not verified)"}
          </dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Role</dt>
          <dd className="text-gray-900">{user.role}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Joined</dt>
          <dd className="text-gray-900">{formatAdminDate(user.createdAt)}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Items</dt>
          <dd className="text-gray-900">{user._count.items}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Reports they submitted</dt>
          <dd className="text-gray-900">{user._count.reports}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">
            Closed reports about them
          </dt>
          <dd className="text-gray-900">{user.closedReportCount}</dd>
        </div>
      </dl>

      <section className="mb-8 rounded-lg border border-gray-200 bg-white p-6">
        <h2 className="mb-3 text-xl font-semibold text-gray-800">
          {user.suspendedAt ? "Account suspended" : "Suspend account"}
        </h2>
        {actionData?.error ? (
          <div
            role="alert"
            className="mb-4 rounded-md bg-danger-50 p-3 text-sm text-danger-700"
          >
            {actionData.error}
          </div>
        ) : null}
        {user.suspendedAt ? (
          <p className="mb-4 whitespace-pre-wrap text-sm text-gray-700">
            Suspended on {formatAdminDate(user.suspendedAt)}. Reason:{" "}
            {user.suspendedReason || "none recorded"}
          </p>
        ) : null}
        {suspensionBlocker ? (
          <p className="text-sm text-gray-500">{suspensionBlocker}</p>
        ) : user.suspendedAt ? (
          <Form
            method="post"
            onSubmit={(event) => {
              if (!confirm(`Reinstate ${displayName}?`)) event.preventDefault();
            }}
          >
            <input type="hidden" name="intent" value="reinstate" />
            <button
              type="submit"
              disabled={isSubmitting}
              className={submitButtonClassName(
                "rounded bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700"
              )}
            >
              Reinstate Account
            </button>
          </Form>
        ) : (
          <Form
            method="post"
            onSubmit={(event) => {
              if (
                !confirm(
                  `Suspend ${displayName}? They will be signed out and unable to log in until an admin reinstates them.`
                )
              ) {
                event.preventDefault();
              }
            }}
          >
            <input type="hidden" name="intent" value="suspend" />
            <p className="mb-4 text-sm text-gray-600">
              They will be signed out and unable to log in. Communities they own
              stay open; archive those separately if needed.
            </p>
            <label
              htmlFor="reason"
              className="block text-sm font-medium text-gray-700"
            >
              Reason *
            </label>
            <textarea
              id="reason"
              name="reason"
              rows={3}
              required
              maxLength={MAX_REASON_LENGTH}
              aria-describedby="reason-help"
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2"
            />
            <p id="reason-help" className="mb-4 mt-1 text-sm text-gray-500">
              Saved in the audit log. Only admins see it.
            </p>
            <button
              type="submit"
              disabled={isSubmitting}
              className={submitButtonClassName(
                "rounded bg-danger-600 px-4 py-2 text-sm font-medium text-white hover:bg-danger-700"
              )}
            >
              Suspend Account
            </button>
          </Form>
        )}
      </section>

      <section className="mb-8">
        <h2 className="mb-3 text-xl font-semibold text-gray-800">
          Open reports about them
        </h2>
        {user.openReports.length === 0 ? (
          <p className="text-sm text-gray-500">None.</p>
        ) : (
          <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white text-sm">
            {user.openReports.map((report) => (
              <li key={report.id} className="px-6 py-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <Link
                    to={`/admin/reports#report-${report.id}`}
                    className="font-medium text-primary-600 hover:text-primary-800"
                  >
                    {report.reason}
                  </Link>
                  <span className="text-gray-500">
                    {report.status.replace("_", " ")} ·{" "}
                    {report.reporter.name || report.reporter.email} ·{" "}
                    {formatAdminDate(report.createdAt)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words text-gray-600">
                  {report.description}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-8">
        <h2 className="mb-3 text-xl font-semibold text-gray-800">
          Communities
        </h2>
        {user.ownedCommunities.length + user.memberships.length === 0 ? (
          <p className="text-sm text-gray-500">None.</p>
        ) : (
          <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white text-sm">
            {user.ownedCommunities.map((community) => (
              <li
                key={community.id}
                className="flex flex-wrap justify-between gap-2 px-6 py-3"
              >
                <Link
                  to={`/admin/communities/${community.id}`}
                  className="text-primary-600 hover:text-primary-800"
                >
                  {community.name}
                </Link>
                <span className="text-gray-500">
                  Owner{community.isArchived ? " · Archived" : ""}
                </span>
              </li>
            ))}
            {user.memberships.map(({ id, status, community }) => (
              <li
                key={id}
                className="flex flex-wrap justify-between gap-2 px-6 py-3"
              >
                <Link
                  to={`/admin/communities/${community.id}`}
                  className="text-primary-600 hover:text-primary-800"
                >
                  {community.name}
                </Link>
                <span className="text-gray-500">{status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-xl font-semibold text-gray-800">
          Admin history
        </h2>
        <AuditLogList entries={history.entries} />
        {history.hasOlder ? (
          <Link
            to={`/admin/audit?type=USER&target=${user.id}`}
            className="mt-3 inline-block text-sm text-primary-600 hover:text-primary-800"
          >
            View full history →
          </Link>
        ) : null}
      </section>
    </div>
  );
}
