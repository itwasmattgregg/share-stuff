import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, Link, useActionData, useLoaderData } from "@remix-run/react";

import type { UserRole } from "~/models/admin.server";
import {
  AdminActionError,
  changeUserRole,
  isSuperAdmin,
  requireAdmin,
} from "~/models/admin.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { prisma } from "~/db.server";
import { formatAdminDate } from "~/utils/admin-date";
import { successFlash } from "~/utils/flash";

const ROLE_ACTIONS: Record<string, UserRole> = {
  promote: "ADMIN",
  "promote-super": "SUPER_ADMIN",
  demote: "USER",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  await requireAdmin({ userId });

  const [users, canManageRoles] = await Promise.all([
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        suspendedAt: true,
        createdAt: true,
        _count: {
          select: {
            ownedCommunities: true,
            items: true,
            lendingRequests: true,
            communityMemberships: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    isSuperAdmin({ userId }),
  ]);

  return json({ users, canManageRoles, currentUserId: userId });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  await requireAdmin({ userId });

  const formData = await request.formData();
  const action = formData.get("action");
  const targetUserId = formData.get("userId");

  if (typeof targetUserId !== "string") {
    return json({ error: "Invalid user ID" }, { status: 400 });
  }

  const role = typeof action === "string" ? ROLE_ACTIONS[action] : undefined;
  if (!role) {
    return json({ error: "Invalid action" }, { status: 400 });
  }

  try {
    const user = await changeUserRole({ actorId: userId, targetUserId, role });
    return redirectWithFlash(
      request,
      "/admin/users",
      successFlash(`${user.name || user.email} now has the role ${user.role}.`)
    );
  } catch (error) {
    if (error instanceof AdminActionError) {
      return json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
};

function RoleButton({
  userId,
  action,
  label,
  confirmMessage,
  className,
}: {
  userId: string;
  action: string;
  label: string;
  confirmMessage: string;
  className: string;
}) {
  return (
    <Form
      method="post"
      onSubmit={(event) => {
        if (!confirm(confirmMessage)) event.preventDefault();
      }}
    >
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="action" value={action} />
      <button type="submit" className={className}>
        {label}
      </button>
    </Form>
  );
}

export default function AdminUsersPage() {
  const { users, canManageRoles, currentUserId } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="mb-8">
        <Link
          to="/admin"
          className="text-primary-600 hover:text-primary-800 text-sm mb-4 inline-block"
        >
          ← Back to Admin Dashboard
        </Link>
        <h1 className="text-3xl font-bold text-gray-900 mb-4">
          User Management
        </h1>
        <p className="text-gray-600">
          {canManageRoles
            ? "View platform users and manage their roles. Open a user to suspend or reinstate them."
            : "View platform users. Open a user to suspend or reinstate them. Only super admins can change roles."}
        </p>
      </div>

      {actionData?.error ? (
        <div
          role="alert"
          className="mb-6 rounded-md bg-danger-50 p-3 text-sm text-danger-700"
        >
          {actionData.error}
        </div>
      ) : null}

      <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                User
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Role
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Stats
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Joined
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {users.map((user) => (
              <tr key={user.id} id={`user-${user.id}`}>
                <td className="px-6 py-4 whitespace-nowrap">
                  <Link
                    to={`/admin/users/${user.id}`}
                    className="text-sm font-medium text-primary-600 hover:text-primary-800"
                  >
                    {user.name || "No name set"}
                  </Link>
                  <div className="text-sm text-gray-500">{user.email}</div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <span
                    className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                      user.role === "SUPER_ADMIN"
                        ? "bg-danger-100 text-danger-800"
                        : user.role === "ADMIN"
                        ? "bg-primary-100 text-primary-800"
                        : "bg-gray-100 text-gray-800"
                    }`}
                  >
                    {user.role}
                  </span>
                  {user.suspendedAt ? (
                    <span className="ml-2 inline-flex rounded-full bg-danger-100 px-2 py-1 text-xs font-medium text-danger-800">
                      Suspended
                    </span>
                  ) : null}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  <div className="space-y-1">
                    <div>Communities owned: {user._count.ownedCommunities}</div>
                    <div>Items: {user._count.items}</div>
                    <div>Memberships: {user._count.communityMemberships}</div>
                  </div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {formatAdminDate(user.createdAt)}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                  {user.id === currentUserId ? (
                    <span className="text-gray-400">This is you</span>
                  ) : !canManageRoles ? (
                    <span className="text-gray-400">No role changes available</span>
                  ) : (
                    <div className="space-y-1">
                      {user.role === "USER" && !user.suspendedAt ? (
                        <RoleButton
                          userId={user.id}
                          action="promote"
                          label="Promote to Admin"
                          confirmMessage={`Make ${
                            user.name || user.email
                          } an admin?`}
                          className="text-primary-600 hover:text-primary-900"
                        />
                      ) : null}
                      {user.role === "ADMIN" && !user.suspendedAt ? (
                        <RoleButton
                          userId={user.id}
                          action="promote-super"
                          label="Promote to Super Admin"
                          confirmMessage={`Make ${
                            user.name || user.email
                          } a super admin? They will be able to change anyone else's role, including yours.`}
                          className="text-secondary-600 hover:text-secondary-900"
                        />
                      ) : null}
                      {user.role !== "USER" ? (
                        <RoleButton
                          userId={user.id}
                          action="demote"
                          label="Demote to User"
                          confirmMessage={`Remove admin access from ${
                            user.name || user.email
                          }?`}
                          className="text-danger-600 hover:text-danger-900"
                        />
                      ) : null}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
