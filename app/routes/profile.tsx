import { json, redirect } from "@remix-run/node";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  useSearchParams,
} from "@remix-run/react";
import { useState } from "react";

import Layout from "~/components/Layout";
import PushNotificationSettings from "~/components/PushNotificationSettings";
import ToggleSwitch from "~/components/ToggleSwitch";
import {
  cancelJoinRequest,
  getOwnedCommunitiesWithOtherMembers,
  getUserCommunities,
} from "~/models/community.server";
import {
  getOpenLoanCounts,
  leaveCommunity,
} from "~/models/community-membership.server";
import { getUserItems, syncItemAvailability } from "~/models/item.server";
import { getUserPushEndpoints, getVapidPublicKey } from "~/models/push.server";
import { logout, redirectWithFlash, requireUserId } from "~/session.server";
import {
  deleteUserByEmail,
  getUserById,
  verifyLogin,
} from "~/models/user.server";
import { changeUserPassword } from "~/models/password.server";
import { prisma } from "~/db.server";
import { errorFlash, successFlash } from "~/utils/flash";
import {
  isNavigationSubmittingFields,
  submitButtonClassName,
  useIsSubmittingFields,
} from "~/utils/form-submission";
import { removeItemPhoto } from "~/utils/item-photo.server";
import {
  ACTIVE_BORROWER_REQUEST_STATUSES,
  getItemLendingDisplay,
  itemLendingBadgeClassName,
} from "~/utils/lending-request";
import { formatShortDate } from "~/utils";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);

  const [user, communities, items, pendingMemberships] = await Promise.all([
    getUserById(userId),
    getUserCommunities({ userId }),
    getUserItems({ userId }),
    prisma.communityMembership.findMany({
      where: {
        userId,
        status: "PENDING",
      },
      include: {
        community: {
          select: {
            id: true,
            name: true,
            description: true,
            owner: {
              select: {
                id: true,
                email: true,
                name: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  if (!user) {
    throw new Response("User not found", { status: 404 });
  }

  const communitiesWithLoans = await Promise.all(
    communities.map(async (community) => ({
      ...community,
      openLoanCount:
        (await getOpenLoanCounts({ communityId: community.id }))[userId] ?? 0,
    }))
  );

  const pushPublicKey = getVapidPublicKey();

  return json({
    notificationSettings: {
      email: user.emailNotifications,
      push: pushPublicKey
        ? {
            publicKey: pushPublicKey,
            endpoints: await getUserPushEndpoints({ userId }),
          }
        : null,
    },
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt,
    },
    communities: communitiesWithLoans,
    items,
    pendingMemberships,
  });
};

/**
 * Deletes the user along with everything that cascades from them, then tidies up
 * what the database can't: stored photos, and the availability of other people's
 * items this user had requested or borrowed.
 */
async function deleteAccount(user: { id: string; email: string }) {
  const [itemsWithPhotos, activeRequests] = await Promise.all([
    prisma.item.findMany({
      where: { ownerId: user.id, photoKey: { not: null } },
      select: { photoKey: true },
    }),
    prisma.lendingRequest.findMany({
      where: {
        requesterId: user.id,
        status: { in: ACTIVE_BORROWER_REQUEST_STATUSES },
      },
      select: { itemId: true },
    }),
  ]);

  await deleteUserByEmail(user.email);

  // The account is already gone, so a failure here must not surface as one.
  const results = await Promise.allSettled([
    ...itemsWithPhotos.map((item) => removeItemPhoto(item.photoKey)),
    ...[...new Set(activeRequests.map((request) => request.itemId))].map(
      (itemId) => syncItemAvailability(itemId)
    ),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Account deletion clean-up failed", result.reason);
    }
  }
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const formData = await request.formData();
  const action = formData.get("action");

  if (action === "update-name") {
    const name = formData.get("name");
    if (typeof name === "string") {
      await prisma.user.update({
        where: { id: userId },
        data: { name: name.trim() || null },
      });
      return redirect("/profile");
    }
  } else if (action === "update-email-notifications") {
    await prisma.user.update({
      where: { id: userId },
      data: { emailNotifications: formData.get("enabled") === "true" },
    });
    return redirect("/profile");
  } else if (action === "change-password") {
    const currentPassword = formData.get("currentPassword");
    const newPassword = formData.get("newPassword");
    const confirmPassword = formData.get("confirmPassword");

    if (
      typeof currentPassword !== "string" ||
      typeof newPassword !== "string" ||
      typeof confirmPassword !== "string"
    ) {
      return json(
        { passwordError: "Invalid submission" },
        { status: 400 }
      );
    }

    if (newPassword !== confirmPassword) {
      return json(
        { passwordError: "New passwords do not match" },
        { status: 400 }
      );
    }

    try {
      await changeUserPassword({
        userId,
        currentPassword,
        newPassword,
      });
      return redirect("/profile?passwordUpdated=1");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to change password";
      return json({ passwordError: message }, { status: 400 });
    }
  } else if (action === "leave-community") {
    const communityId = formData.get("communityId");

    if (typeof communityId !== "string") {
      throw new Response("Invalid request", { status: 400 });
    }

    try {
      const community = await leaveCommunity({ userId, communityId });
      return redirectWithFlash(
        request,
        "/profile",
        successFlash(`You left ${community.name}.`)
      );
    } catch (error) {
      return redirectWithFlash(
        request,
        "/profile",
        errorFlash(
          error instanceof Error
            ? error.message
            : "Unable to leave this community."
        )
      );
    }
  } else if (action === "cancel-join-request") {
    const communityId = formData.get("communityId");

    if (typeof communityId !== "string") {
      throw new Response("Invalid request", { status: 400 });
    }

    const cancelled = await cancelJoinRequest({ userId, communityId });
    return redirectWithFlash(
      request,
      "/profile",
      cancelled
        ? successFlash("Your request to join was cancelled.")
        : errorFlash("That request is no longer pending.")
    );
  } else if (action === "delete-account") {
    const confirmEmail = formData.get("confirmEmail");
    const password = formData.get("password");
    const user = await getUserById(userId);

    if (!user || confirmEmail !== user.email) {
      return json(
        { error: "Email confirmation does not match" },
        { status: 400 }
      );
    }

    if (
      typeof password !== "string" ||
      (await verifyLogin(user.email, password)).status === "invalid"
    ) {
      return json({ error: "Current password is incorrect" }, { status: 400 });
    }

    const communities = await getOwnedCommunitiesWithOtherMembers({ userId });
    if (communities.length > 0) {
      const names = communities.map((community) => community.name).join(", ");
      return json(
        {
          error: `You own communities that other people belong to: ${names}. Transfer ownership or archive them from their Manage pages before deleting your account.`,
        },
        { status: 400 }
      );
    }

    await deleteAccount(user);
    return logout(request);
  }

  return redirect("/profile");
};

function leaveCommunityConfirmation(name: string, openLoans: number) {
  const loanWarning =
    openLoans > 0
      ? ` You still have ${openLoans} ${
          openLoans === 1 ? "item" : "items"
        } on loan with its members. Loans stay on your lending page until they're returned.`
      : "";

  return `Leave "${name}"? Your pending and approved requests with members you share no other community with will be closed.${loanWarning}`;
}

export default function ProfilePage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const [searchParams] = useSearchParams();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const isUpdatingProfile = useIsSubmittingFields({ action: "update-name" });
  const isChangingPassword = useIsSubmittingFields({
    action: "change-password",
  });
  const isDeletingAccount = useIsSubmittingFields({ action: "delete-account" });
  const isUpdatingEmailNotifications = useIsSubmittingFields({
    action: "update-email-notifications",
  });
  const passwordUpdated = searchParams.get("passwordUpdated") === "1";

  return (
    <Layout>
      <div className="max-w-4xl mx-auto">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-4">My Profile</h1>
        <p className="text-gray-600">Manage your profile and account settings.</p>
      </div>

      <div className="space-y-8">
        {/* Profile Information */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-800 mb-4">
            Profile Information
          </h2>
          <Form method="post" className="space-y-4">
            <input type="hidden" name="action" value="update-name" />
            <div>
              <label
                htmlFor="email"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Email (cannot be changed)
              </label>
              <input
                type="email"
                id="email"
                value={data.user.email}
                disabled
                className="w-full rounded-md border border-gray-300 bg-gray-100 px-3 py-2 text-gray-600"
              />
            </div>
            <div>
              <label
                htmlFor="name"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Display Name
              </label>
              <input
                type="text"
                id="name"
                name="name"
                defaultValue={data.user.name || ""}
                className="w-full rounded-md border border-gray-300 px-3 py-2"
                placeholder="Your name"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Member Since
              </label>
              <p className="text-gray-600">
                {formatShortDate(data.user.createdAt)}
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isUpdatingProfile}
                className={submitButtonClassName(
                  "rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600 shadow-md transition-colors"
                )}
              >
                {isUpdatingProfile ? "Saving…" : "Update Profile"}
              </button>
            </div>
          </Form>
        </div>

        {/* Password */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-800 mb-4">Password</h2>
          {passwordUpdated && (
            <div className="mb-4 rounded-md bg-success-50 p-3 text-sm text-success-800">
              Your password has been updated.
            </div>
          )}
          {actionData && "passwordError" in actionData && actionData.passwordError ? (
            <div className="mb-4 rounded-md bg-danger-50 p-3 text-sm text-danger-700">
              {actionData.passwordError}
            </div>
          ) : null}
          <Form method="post" className="space-y-4">
            <input type="hidden" name="action" value="change-password" />
            <div>
              <label
                htmlFor="currentPassword"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Current password
              </label>
              <input
                type="password"
                id="currentPassword"
                name="currentPassword"
                required
                autoComplete="current-password"
                className="w-full rounded-md border border-gray-300 px-3 py-2"
              />
            </div>
            <div>
              <label
                htmlFor="newPassword"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                New password
              </label>
              <input
                type="password"
                id="newPassword"
                name="newPassword"
                required
                minLength={8}
                autoComplete="new-password"
                className="w-full rounded-md border border-gray-300 px-3 py-2"
              />
            </div>
            <div>
              <label
                htmlFor="confirmPassword"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Confirm new password
              </label>
              <input
                type="password"
                id="confirmPassword"
                name="confirmPassword"
                required
                minLength={8}
                autoComplete="new-password"
                className="w-full rounded-md border border-gray-300 px-3 py-2"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isChangingPassword}
                className={submitButtonClassName(
                  "rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600 shadow-md transition-colors"
                )}
              >
                {isChangingPassword ? "Updating…" : "Change Password"}
              </button>
            </div>
          </Form>
        </div>

        {/* Notifications */}
        <section
          id="notifications"
          aria-labelledby="notifications-heading"
          className="scroll-mt-20 rounded-lg border border-gray-200 bg-white p-6"
        >
          <h2
            id="notifications-heading"
            className="mb-4 text-xl font-semibold text-gray-800"
          >
            Notifications
          </h2>
          <div className="space-y-6">
            <Form
              method="post"
              preventScrollReset
              className="flex items-center justify-between gap-4"
            >
              <input
                type="hidden"
                name="action"
                value="update-email-notifications"
              />
              <input
                type="hidden"
                name="enabled"
                value={String(!data.notificationSettings.email)}
              />
              <div>
                <h3 className="font-medium text-gray-900">
                  Email notifications
                </h3>
                <p className="mt-1 text-sm text-gray-600">
                  Send borrow requests, approvals and other updates to{" "}
                  {data.user.email}.
                </p>
              </div>
              <ToggleSwitch
                type="submit"
                checked={data.notificationSettings.email}
                label="Email notifications"
                disabled={isUpdatingEmailNotifications}
              />
            </Form>
            {data.notificationSettings.push ? (
              <PushNotificationSettings {...data.notificationSettings.push} />
            ) : null}
          </div>
        </section>

        {/* My Communities */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-800 mb-4">
            My Communities ({data.communities.length})
          </h2>
          {data.communities.length === 0 ? (
            <p className="text-gray-500">
              You haven't joined any communities yet.{" "}
              <Link to="/communities/new" className="text-primary-600 hover:text-primary-800">
                Create a community
              </Link>{" "}
              to get started.
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {data.communities.map((community) => (
                <div
                  key={community.id}
                  className="flex flex-col rounded-lg border border-gray-200"
                >
                  <Link
                    to={`/communities/${community.id}`}
                    className="block flex-1 rounded-t-lg p-4 hover:bg-gray-50"
                  >
                    <h3 className="font-semibold text-gray-900">
                      {community.name}
                    </h3>
                    {community.description && (
                      <p className="text-sm text-gray-600 mt-1">
                        {community.description}
                      </p>
                    )}
                    <p className="text-xs text-gray-500 mt-2">
                      {community._count.memberships}{" "}
                      {community._count.memberships === 1
                        ? "member"
                        : "members"}
                      {community.isArchived ? " · Archived" : ""}
                    </p>
                  </Link>
                  <div className="border-t border-gray-100 px-4 py-3 text-sm">
                    {community.ownerId === data.user.id ? (
                      <Link
                        to={`/communities/${community.id}/manage`}
                        className="font-medium text-primary-600 hover:text-primary-800"
                      >
                        Manage
                      </Link>
                    ) : (
                      <Form method="post">
                        <input
                          type="hidden"
                          name="action"
                          value="leave-community"
                        />
                        <input
                          type="hidden"
                          name="communityId"
                          value={community.id}
                        />
                        <button
                          type="submit"
                          disabled={isNavigationSubmittingFields(navigation, {
                            action: "leave-community",
                            communityId: community.id,
                          })}
                          className={submitButtonClassName(
                            "font-medium text-danger-600 hover:text-danger-700"
                          )}
                          onClick={(event) => {
                            if (
                              !confirm(
                                leaveCommunityConfirmation(
                                  community.name,
                                  community.openLoanCount
                                )
                              )
                            ) {
                              event.preventDefault();
                            }
                          }}
                        >
                          {isNavigationSubmittingFields(navigation, {
                            action: "leave-community",
                            communityId: community.id,
                          })
                            ? "Leaving…"
                            : "Leave community"}
                        </button>
                      </Form>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pending Join Requests */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-800 mb-4">
            Pending Join Requests ({data.pendingMemberships.length})
          </h2>
          {data.pendingMemberships.length === 0 ? (
            <p className="text-gray-500">No pending join requests.</p>
          ) : (
            <div className="space-y-3">
              {data.pendingMemberships.map((membership) => (
                <div
                  key={membership.id}
                  className="flex items-center justify-between rounded-lg border border-warning-200 bg-warning-50 p-4"
                >
                  <div>
                    <h3 className="font-semibold text-gray-900">
                      {membership.community.name}
                    </h3>
                    {membership.community.description && (
                      <p className="text-sm text-gray-600 mt-1">
                        {membership.community.description}
                      </p>
                    )}
                    <p className="text-xs text-gray-500 mt-1">
                      Requested on {formatShortDate(membership.createdAt)}
                    </p>
                  </div>
                  <div className="ml-4 flex flex-shrink-0 flex-col items-end gap-2">
                    <span className="inline-flex rounded-full bg-warning-100 px-3 py-1 text-xs font-medium text-warning-800">
                      Pending Approval
                    </span>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="action"
                        value="cancel-join-request"
                      />
                      <input
                        type="hidden"
                        name="communityId"
                        value={membership.community.id}
                      />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          action: "cancel-join-request",
                          communityId: membership.community.id,
                        })}
                        className={submitButtonClassName(
                          "text-sm font-medium text-danger-600 hover:text-danger-700"
                        )}
                      >
                        {isNavigationSubmittingFields(navigation, {
                          action: "cancel-join-request",
                          communityId: membership.community.id,
                        })
                          ? "Cancelling…"
                          : "Cancel request"}
                      </button>
                    </Form>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* My Items */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-800 mb-4">
            My Items ({data.items.length})
          </h2>
          {data.items.length === 0 ? (
            <p className="text-gray-500">
              You haven't added any items yet.{" "}
              <Link to="/items/new" className="text-primary-600 hover:text-primary-800">
                Add your first item
              </Link>
              .
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.items.map((item) => {
                const display = getItemLendingDisplay(
                  item.lendingRequests,
                  item.isAvailable,
                  item.checkedOutTo,
                item.ownerUnavailable
                );

                return (
                <Link
                  key={item.id}
                  to={`/items/${item.id}`}
                  className="block rounded-lg border border-gray-200 p-4 hover:bg-gray-50"
                >
                  <h3 className="font-semibold text-gray-900">{item.name}</h3>
                  {item.description && (
                    <p className="text-sm text-gray-600 mt-1 line-clamp-2">
                      {item.description}
                    </p>
                  )}
                  <div className="mt-2 flex gap-2">
                    {item.category && (
                      <span className="inline-flex rounded-full bg-primary-100 px-2 py-1 text-xs text-primary-800">
                        {item.category}
                      </span>
                    )}
                    <span
                      className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${itemLendingBadgeClassName(
                        display.tone
                      )}`}
                    >
                      {display.label}
                    </span>
                  </div>
                </Link>
                );
              })}
            </div>
          )}
          {data.items.length > 6 && (
            <div className="mt-4">
              <Link
                to="/items"
                className="text-primary-600 hover:text-primary-800 text-sm font-medium"
              >
                View all {data.items.length} items →
              </Link>
            </div>
          )}
        </div>

        {/* Account Deletion */}
        <div className="bg-white border border-danger-200 rounded-lg p-6">
          <h2 className="text-xl font-semibold text-danger-800 mb-4">
            Danger Zone
          </h2>
          {!showDeleteConfirm ? (
            <div>
              <p className="text-gray-600 mb-4">
                Once you delete your account, there is no going back. Your
                items, lending history, and any communities you own will be
                permanently deleted. Communities with other members must be
                transferred or archived first. Archived communities you own are
                deleted for everyone.
              </p>
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="rounded-md bg-danger-600 px-4 py-2 text-sm font-medium text-white hover:bg-danger-700"
              >
                Delete My Account
              </button>
            </div>
          ) : (
            <Form method="post" className="space-y-4">
              <input type="hidden" name="action" value="delete-account" />
              {actionData && "error" in actionData && actionData.error ? (
                <div
                  role="alert"
                  className="rounded-md bg-danger-50 p-3 text-sm text-danger-700"
                >
                  {actionData.error}
                </div>
              ) : null}
              <div>
                <label
                  htmlFor="confirmEmail"
                  className="block text-sm font-medium text-gray-700 mb-1"
                >
                  To confirm, please type your email address:{" "}
                  <span className="font-mono text-gray-900">{data.user.email}</span>
                </label>
                <input
                  type="email"
                  id="confirmEmail"
                  name="confirmEmail"
                  required
                  className="w-full rounded-md border border-danger-300 px-3 py-2"
                  placeholder="Enter your email to confirm"
                />
              </div>
              <div>
                <label
                  htmlFor="deletePassword"
                  className="block text-sm font-medium text-gray-700 mb-1"
                >
                  Current password
                </label>
                <input
                  type="password"
                  id="deletePassword"
                  name="password"
                  required
                  autoComplete="current-password"
                  className="w-full rounded-md border border-danger-300 px-3 py-2"
                />
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(false)}
                  className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDeletingAccount}
                  className={submitButtonClassName(
                    "rounded-md bg-danger-600 px-4 py-2 text-sm font-medium text-white hover:bg-danger-700"
                  )}
                >
                  {isDeletingAccount ? "Deleting…" : "Permanently Delete Account"}
                </button>
              </div>
            </Form>
          )}
        </div>
      </div>
      </div>
    </Layout>
  );
}
