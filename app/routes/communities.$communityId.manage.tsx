import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
} from "@remix-run/react";
import { useId } from "react";

import {
  getOpenLoanCounts,
  removeCommunityMember,
} from "~/models/community-membership.server";
import {
  clearMembershipRejection,
  getCommunity,
  getPendingMemberships,
  updateMembershipStatus,
  updateCommunity,
  setCommunityArchived,
  isUserOwnerOfCommunity,
  transferCommunityOwnership,
} from "~/models/community.server";
import ToggleSwitch from "~/components/ToggleSwitch";
import { createNotification } from "~/models/notification.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { errorFlash, successFlash } from "~/utils/flash";
import {
  isNavigationSubmittingFields,
  submitButtonClassName,
} from "~/utils/form-submission";
import { formatShortDate } from "~/utils";

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const communityId = params.communityId;

  if (!communityId) {
    throw new Response("Community not found", { status: 404 });
  }

  const isOwner = await isUserOwnerOfCommunity({ userId, communityId });

  if (!isOwner) {
    throw new Response("Unauthorized", { status: 403 });
  }

  const [community, pendingMemberships, openLoanCounts] = await Promise.all([
    getCommunity({ id: communityId }),
    getPendingMemberships({ communityId }),
    getOpenLoanCounts({ communityId }),
  ]);

  if (!community) {
    throw new Response("Community not found", { status: 404 });
  }

  return json({ community, pendingMemberships, openLoanCounts });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const communityId = params.communityId;

  if (!communityId) {
    throw new Response("Community not found", { status: 404 });
  }

  const isOwner = await isUserOwnerOfCommunity({ userId, communityId });

  if (!isOwner) {
    throw new Response("Unauthorized", { status: 403 });
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "update-listing") {
    const isListed = formData.get("isListed") === "true";
    await updateCommunity({ id: communityId, isListed });
    return redirectWithFlash(
      request,
      `/communities/${communityId}/manage`,
      successFlash(
        isListed
          ? "This community now appears on the Discover page."
          : "This community is now hidden from the Discover page."
      )
    );
  }

  if (intent === "set-archived") {
    const isArchived = formData.get("isArchived") === "true";
    if (!isArchived) {
      const community = await getCommunity({ id: communityId });
      if (community?.archivedByAdmin) {
        return redirectWithFlash(
          request,
          `/communities/${communityId}/manage`,
          errorFlash(
            "An administrator archived this community, so only an administrator can restore it."
          )
        );
      }
    }
    await setCommunityArchived({ id: communityId, isArchived });
    return redirectWithFlash(
      request,
      `/communities/${communityId}/manage`,
      successFlash(
        isArchived ? "Community archived." : "Community restored."
      )
    );
  }

  const managePath = `/communities/${communityId}/manage`;

  if (intent === "update-details") {
    const name = formData.get("name");
    const description = formData.get("description");
    const rules = formData.get("rules");

    if (typeof name !== "string" || name.trim().length === 0) {
      return json(
        { errors: { name: "Community name is required" } },
        { status: 400 }
      );
    }

    await updateCommunity({
      id: communityId,
      name: name.trim(),
      ...(typeof description === "string"
        ? { description: description.trim() || null }
        : {}),
      ...(typeof rules === "string" ? { rules: rules.trim() || null } : {}),
    });

    return redirectWithFlash(
      request,
      managePath,
      successFlash("Community details saved.")
    );
  }

  if (intent === "transfer-ownership") {
    const newOwnerId = formData.get("newOwnerId");

    if (typeof newOwnerId !== "string" || newOwnerId.length === 0) {
      return redirectWithFlash(
        request,
        managePath,
        errorFlash("Choose a member to take over this community.")
      );
    }

    let newOwner;
    try {
      newOwner = await transferCommunityOwnership({
        communityId,
        currentOwnerId: userId,
        newOwnerId,
      });
    } catch (error) {
      return redirectWithFlash(
        request,
        managePath,
        errorFlash(
          error instanceof Error
            ? error.message
            : "Unable to transfer ownership."
        )
      );
    }

    await createNotification({
      userId: newOwnerId,
      type: "COMMUNITY_APPROVED",
      title: "You Now Own a Community",
      message: `Ownership of "${newOwner.community.name}" was transferred to you. You can now manage its members and settings.`,
      link: managePath,
    });

    return redirectWithFlash(
      request,
      `/communities/${communityId}`,
      successFlash(
        `${newOwner.user.name || newOwner.user.email} now owns ${
          newOwner.community.name
        }. You're still a member.`
      )
    );
  }

  const membershipId = formData.get("membershipId");

  if (typeof membershipId !== "string") {
    throw new Response("Invalid request", { status: 400 });
  }

  if (intent === "remove-member") {
    const removed = await removeCommunityMember({ communityId, membershipId });
    return redirectWithFlash(
      request,
      managePath,
      successFlash(
        `${removed.user.name || removed.user.email} has been removed.`
      )
    );
  }

  if (intent === "allow-rejoin") {
    await clearMembershipRejection({ communityId, membershipId });
    return redirectWithFlash(
      request,
      managePath,
      successFlash("They can now request to join or use an invite link again.")
    );
  }

  const status = formData.get("status");

  if (intent !== null || (status !== "APPROVED" && status !== "REJECTED")) {
    throw new Response("Invalid request", { status: 400 });
  }

  const membership = await updateMembershipStatus({
    membershipId,
    communityId,
    status,
  });

  // Notify the user about the membership status change
  await createNotification(
    status === "APPROVED"
      ? {
          userId: membership.userId,
          type: "COMMUNITY_APPROVED",
          title: "Community Join Request Approved",
          message: `Your request to join "${membership.community.name}" has been approved!`,
          link: `/communities/${membership.community.id}`,
        }
      : {
          userId: membership.userId,
          type: "COMMUNITY_REJECTED",
          title: "Community Join Request Rejected",
          message: `Your request to join "${membership.community.name}" has been rejected.`,
        }
  );

  const memberName = membership.user.name || membership.user.email;

  return redirectWithFlash(
    request,
    managePath,
    successFlash(
      status === "APPROVED"
        ? `${memberName} is now a member.`
        : `Declined the request from ${memberName}.`
    )
  );
};

function removeMemberConfirmation(name: string, openLoans: number) {
  const loanWarning =
    openLoans > 0
      ? ` ${openLoans} ${
          openLoans === 1 ? "item is" : "items are"
        } still on loan between them and this community. Loans stay open until they're returned.`
      : "";

  return `Remove ${name} from this community? Their pending and approved requests with members they share no other community with will be closed.${loanWarning}`;
}

export default function CommunityManagePage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  // The communities layout renders this page twice (mobile and desktop), so
  // fixed ids would collide.
  const fieldId = useId();
  const nameError =
    actionData && "errors" in actionData ? actionData.errors.name : null;
  const isSavingDetails = isNavigationSubmittingFields(navigation, {
    intent: "update-details",
  });
  const isTransferring = isNavigationSubmittingFields(navigation, {
    intent: "transfer-ownership",
  });
  const transferCandidates = data.community.memberships.filter(
    (membership) =>
      membership.status === "APPROVED" &&
      membership.userId !== data.community.ownerId
  );

  return (
    <div className="max-w-4xl">
      <div className="mb-6">
        <h2 className="text-xl sm:text-2xl font-bold">Manage Community</h2>
        {data.community.isArchived && (
          <span className="mt-3 inline-flex rounded-full bg-neutral-100 px-3 py-1 text-xs font-medium text-neutral-700">
            Archived
          </span>
        )}
      </div>

      {data.community.isArchived && data.community.archivedByAdmin ? (
        <div className="mb-8 rounded-lg border border-neutral-200 bg-white p-6">
          <h3 className="text-lg font-semibold mb-2">
            Archived by an administrator
          </h3>
          <p className="text-sm text-neutral-600">
            A ShareStuff administrator archived this community. Members can no
            longer browse items or share invite links, and only an administrator
            can restore it. If you think this is a mistake, contact the
            administrators through{" "}
            <Link to="/report" className="underline">
              Report an Issue
            </Link>
            .
          </p>
        </div>
      ) : data.community.isArchived ? (
        <div className="mb-8 rounded-lg border border-neutral-200 bg-white p-6">
          <h3 className="text-lg font-semibold mb-2">Restore Community</h3>
          <p className="text-sm text-neutral-600 mb-4">
            This community is archived. Members can no longer browse items or share
            invite links. Restore it to make the community active again.
          </p>
          <Form method="post">
            <input type="hidden" name="intent" value="set-archived" />
            <input type="hidden" name="isArchived" value="false" />
            <button
              type="submit"
              disabled={isNavigationSubmittingFields(navigation, {
                intent: "set-archived",
                isArchived: "false",
              })}
              className={submitButtonClassName(
                "rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600"
              )}
            >
              {isNavigationSubmittingFields(navigation, {
                intent: "set-archived",
                isArchived: "false",
              })
                ? "Restoring…"
                : "Restore Community"}
            </button>
          </Form>
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-2">
        {/* Community Info */}
        <div>
          <h3 className="text-lg font-semibold mb-4">Community Information</h3>
          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <div className="space-y-4">
              <Form method="post" className="space-y-4">
                <input type="hidden" name="intent" value="update-details" />
                <div>
                  <label
                    htmlFor={`${fieldId}-name`}
                    className="block text-sm font-medium text-gray-700"
                  >
                    Community Name *
                  </label>
                  <input
                    id={`${fieldId}-name`}
                    name="name"
                    type="text"
                    required
                    defaultValue={data.community.name}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base min-h-[44px]"
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={
                      nameError ? `${fieldId}-name-error` : undefined
                    }
                  />
                  {nameError ? (
                    <div
                      className="pt-1 text-danger-700"
                      id={`${fieldId}-name-error`}
                    >
                      {nameError}
                    </div>
                  ) : null}
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-description`}
                    className="block text-sm font-medium text-gray-700"
                  >
                    Description
                  </label>
                  <textarea
                    id={`${fieldId}-description`}
                    name="description"
                    rows={3}
                    defaultValue={data.community.description ?? ""}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-rules`}
                    className="block text-sm font-medium text-gray-700"
                  >
                    Community Rules
                  </label>
                  <textarea
                    id={`${fieldId}-rules`}
                    name="rules"
                    rows={4}
                    defaultValue={data.community.rules ?? ""}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSavingDetails}
                  className={submitButtonClassName(
                    "rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600"
                  )}
                >
                  {isSavingDetails ? "Saving…" : "Save Details"}
                </button>
              </Form>
              <div>
                <h4 className="font-medium">Statistics</h4>
                <div className="mt-2 grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-gray-500">Members:</span>
                    <span className="ml-2 font-medium">
                      {data.community.memberships.filter(m => m.status === "APPROVED").length}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-500">Pending:</span>
                    <span className="ml-2 font-medium">
                      {data.pendingMemberships.length}
                    </span>
                  </div>
                </div>
              </div>
              <div>
                <h4 className="font-medium mb-2">Discovery</h4>
                {data.community.isArchived ? (
                  <p className="text-sm text-neutral-500">
                    Archived communities are hidden from Discover and cannot accept
                    new members.
                    {data.community.archivedByAdmin
                      ? null
                      : " Restore the community to change discovery settings."}
                  </p>
                ) : (
                  <Form method="post" className="rounded-lg border border-neutral-200 bg-neutral-50 p-4">
                    <input type="hidden" name="intent" value="update-listing" />
                    <input
                      type="hidden"
                      name="isListed"
                      value={String(!data.community.isListed)}
                    />
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-sm font-medium text-neutral-900">
                          List in Discover
                        </p>
                        <p className="mt-0.5 text-sm text-neutral-500">
                          {data.community.isListed
                            ? "Anyone can find and request to join."
                            : "Only people with a direct link can request to join."}
                        </p>
                      </div>
                      <ToggleSwitch
                        checked={data.community.isListed}
                        label="List in Discover"
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          intent: "update-listing",
                        })}
                        className="mt-0.5"
                      />
                    </div>
                  </Form>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Pending Memberships */}
        <div>
          <h3 className="text-lg font-semibold mb-4">
            Pending Membership Requests
          </h3>
          {data.pendingMemberships.length === 0 ? (
            <div className="text-center py-8 text-gray-500">
              <p>No pending membership requests.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {data.pendingMemberships.map((membership) => (
                <div
                  key={membership.id}
                  className="rounded-lg border border-warning-200 bg-warning-50 p-4"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <h4 className="font-semibold">
                        {membership.user.name || membership.user.email}
                      </h4>
                      <p className="text-sm text-gray-600">
                        Requested on{" "}
                        {formatShortDate(membership.createdAt)}
                      </p>
                    </div>
                    <div className="ml-4 flex space-x-2">
                      <Form method="post" className="inline">
                        <input
                          type="hidden"
                          name="membershipId"
                          value={membership.id}
                        />
                        <input type="hidden" name="status" value="APPROVED" />
                        <button
                          type="submit"
                          disabled={isNavigationSubmittingFields(navigation, {
                            membershipId: membership.id,
                            status: "APPROVED",
                          })}
                          className={submitButtonClassName(
                            "rounded-md bg-success-500 px-3 py-1 text-sm text-white hover:bg-success-700"
                          )}
                        >
                          {isNavigationSubmittingFields(navigation, {
                            membershipId: membership.id,
                            status: "APPROVED",
                          })
                            ? "Approving…"
                            : "Approve"}
                        </button>
                      </Form>
                      <Form method="post" className="inline">
                        <input
                          type="hidden"
                          name="membershipId"
                          value={membership.id}
                        />
                        <input type="hidden" name="status" value="REJECTED" />
                        <button
                          type="submit"
                          disabled={isNavigationSubmittingFields(navigation, {
                            membershipId: membership.id,
                            status: "REJECTED",
                          })}
                          className={submitButtonClassName(
                            "rounded-md bg-danger-500 px-3 py-1 text-sm text-white hover:bg-danger-700"
                          )}
                          onClick={(e) => {
                            if (
                              !confirm(
                                "Are you sure you want to reject this membership request?"
                              )
                            ) {
                              e.preventDefault();
                            }
                          }}
                        >
                          {isNavigationSubmittingFields(navigation, {
                            membershipId: membership.id,
                            status: "REJECTED",
                          })
                            ? "Declining…"
                            : "Reject"}
                        </button>
                      </Form>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Current Members */}
      <div className="mt-8">
        <h3 className="text-lg font-semibold mb-4">Current Members</h3>
        <div className="rounded-lg border border-gray-200 bg-white">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Member
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Joined
                  </th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {data.community.memberships.map((membership) => (
                  <tr key={membership.id}>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-gray-900">
                        {membership.user.name || membership.user.email}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span
                        className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                          membership.status === "APPROVED"
                            ? "bg-success-100 text-success-800"
                            : membership.status === "PENDING"
                            ? "bg-warning-100 text-warning-800"
                            : "bg-danger-100 text-danger-800"
                        }`}
                      >
                        {membership.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {formatShortDate(membership.createdAt)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm">
                      {membership.userId === data.community.ownerId ? (
                        <span className="text-gray-500">Owner</span>
                      ) : membership.status === "APPROVED" ? (
                        <Form method="post" className="inline">
                          <input
                            type="hidden"
                            name="intent"
                            value="remove-member"
                          />
                          <input
                            type="hidden"
                            name="membershipId"
                            value={membership.id}
                          />
                          <button
                            type="submit"
                            disabled={isNavigationSubmittingFields(navigation, {
                              intent: "remove-member",
                              membershipId: membership.id,
                            })}
                            className={submitButtonClassName(
                              "font-medium text-danger-600 hover:text-danger-700"
                            )}
                            onClick={(event) => {
                              if (
                                !confirm(
                                  removeMemberConfirmation(
                                    membership.user.name ||
                                      membership.user.email,
                                    data.openLoanCounts[membership.userId] ?? 0
                                  )
                                )
                              ) {
                                event.preventDefault();
                              }
                            }}
                          >
                            {isNavigationSubmittingFields(navigation, {
                              intent: "remove-member",
                              membershipId: membership.id,
                            })
                              ? "Removing…"
                              : "Remove"}
                          </button>
                        </Form>
                      ) : membership.status === "REJECTED" ? (
                        <Form method="post" className="inline">
                          <input
                            type="hidden"
                            name="intent"
                            value="allow-rejoin"
                          />
                          <input
                            type="hidden"
                            name="membershipId"
                            value={membership.id}
                          />
                          <button
                            type="submit"
                            disabled={isNavigationSubmittingFields(navigation, {
                              intent: "allow-rejoin",
                              membershipId: membership.id,
                            })}
                            className={submitButtonClassName(
                              "font-medium text-primary-600 hover:text-primary-800"
                            )}
                          >
                            {isNavigationSubmittingFields(navigation, {
                              intent: "allow-rejoin",
                              membershipId: membership.id,
                            })
                              ? "Saving…"
                              : "Allow to rejoin"}
                          </button>
                        </Form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="mt-8 rounded-lg border border-neutral-200 bg-white p-6">
        <h3 className="text-lg font-semibold mb-2">Transfer Ownership</h3>
        <p className="text-sm text-neutral-600 mb-4">
          Hand this community to another member. They will manage its members and
          settings, and you will stay on as a member.
        </p>
        {transferCandidates.length === 0 ? (
          <p className="text-sm text-neutral-500">
            There are no other members to transfer this community to yet.
          </p>
        ) : (
          <Form
            method="post"
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <input type="hidden" name="intent" value="transfer-ownership" />
            <div className="flex-1">
              <label
                htmlFor={`${fieldId}-new-owner`}
                className="block text-sm font-medium text-gray-700"
              >
                New owner
              </label>
              <select
                id={`${fieldId}-new-owner`}
                name="newOwnerId"
                required
                defaultValue=""
                className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-base min-h-[44px]"
              >
                <option value="" disabled>
                  Choose a member
                </option>
                {transferCandidates.map((membership) => (
                  <option key={membership.userId} value={membership.userId}>
                    {membership.user.name
                      ? `${membership.user.name} (${membership.user.email})`
                      : membership.user.email}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={isTransferring}
              className={submitButtonClassName(
                "rounded-lg bg-neutral-700 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 min-h-[44px]"
              )}
              onClick={(event) => {
                const select = event.currentTarget.form?.elements.namedItem(
                  "newOwnerId"
                ) as HTMLSelectElement | null;
                // Let the browser's required-field message show instead.
                if (!select?.value) return;

                const newOwnerName = select.selectedOptions[0]?.text;
                if (
                  !confirm(
                    `Make ${newOwnerName} the owner of "${data.community.name}"? You will no longer be able to manage it, and only they can give it back.`
                  )
                ) {
                  event.preventDefault();
                }
              }}
            >
              {isTransferring ? "Transferring…" : "Transfer Ownership"}
            </button>
          </Form>
        )}
      </div>

      {!data.community.isArchived ? (
        <div className="mt-8 rounded-lg border border-neutral-200 bg-white p-6">
          <h3 className="text-lg font-semibold mb-2">Archive Community</h3>
          <p className="text-sm text-neutral-600 mb-4">
            Archiving hides this community from Discover, disables invite links, and
            pauses community activity. You can restore it later.
          </p>
          <Form method="post">
            <input type="hidden" name="intent" value="set-archived" />
            <input type="hidden" name="isArchived" value="true" />
            <button
              type="submit"
              disabled={isNavigationSubmittingFields(navigation, {
                intent: "set-archived",
                isArchived: "true",
              })}
              className={submitButtonClassName(
                "rounded-lg bg-neutral-700 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
              )}
              onClick={(event) => {
                if (
                  !confirm(
                    `Archive "${data.community.name}"? Members will lose access until you restore it.`
                  )
                ) {
                  event.preventDefault();
                }
              }}
            >
              {isNavigationSubmittingFields(navigation, {
                intent: "set-archived",
                isArchived: "true",
              })
                ? "Archiving…"
                : "Archive Community"}
            </button>
          </Form>
        </div>
      ) : null}

      <div className="mt-8">
        <Link
          to={`/communities/${data.community.id}`}
          className="rounded-md bg-gray-500 px-4 py-2 text-white hover:bg-gray-600"
        >
          Back to Community
        </Link>
      </div>
    </div>
  );
}
