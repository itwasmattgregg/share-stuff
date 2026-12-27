import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, Link, useLoaderData, useNavigation } from "@remix-run/react";

import {
  getCommunity,
  getListedCommunities,
  requestToJoinCommunity,
} from "~/models/community.server";
import { createNotification } from "~/models/notification.server";
import { getUserById } from "~/models/user.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { errorFlash, successFlash } from "~/utils/flash";
import {
  isNavigationSubmittingFields,
  submitButtonClassName,
} from "~/utils/form-submission";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const communities = await getListedCommunities({ userId });
  return json({ communities, userId });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const formData = await request.formData();
  const communityId = formData.get("communityId");

  if (typeof communityId !== "string") {
    throw new Response("Invalid request", { status: 400 });
  }

  const community = await getCommunity({ id: communityId });

  if (!community) {
    throw new Response("Community not found", { status: 404 });
  }

  const existingStatus = community.memberships.find(
    (membership) => membership.userId === userId
  )?.status;

  // requestToJoinCommunity resets any existing membership to PENDING, so stop
  // here for people who are already in or already waiting.
  let blockedReason: string | undefined;
  if (community.ownerId === userId || existingStatus === "APPROVED") {
    blockedReason = `You're already a member of ${community.name}.`;
  } else if (existingStatus === "PENDING") {
    blockedReason = `Your request to join ${community.name} is already waiting for approval.`;
  } else if (existingStatus === "REJECTED") {
    blockedReason = `The owner of ${community.name} isn't accepting a request from you right now.`;
  } else if (community.isArchived) {
    blockedReason = `${community.name} has been archived and isn't taking new members.`;
  }

  if (blockedReason) {
    return redirectWithFlash(
      request,
      "/communities/browse",
      errorFlash(blockedReason)
    );
  }

  await requestToJoinCommunity({ userId, communityId });

  const requester = await getUserById(userId);
  await createNotification({
    userId: community.ownerId,
    type: "COMMUNITY_JOIN_REQUEST",
    title: "New Join Request",
    message: `${
      requester?.name || requester?.email || "Someone"
    } has asked to join ${community.name}.`,
    link: `/communities/${community.id}/manage`,
  });

  return redirectWithFlash(
    request,
    "/communities/browse",
    successFlash(
      `Request sent to ${community.name}. You'll be notified when the owner reviews it.`
    )
  );
};

export default function BrowseCommunitiesPage() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-xl sm:text-2xl font-bold text-neutral-900">
          Discover Communities
        </h2>
        <p className="mt-1 text-sm sm:text-base text-neutral-600">
          Find a community to join.
        </p>
      </div>

      {data.communities.length === 0 ? (
        <div className="text-center py-12 bg-white border border-neutral-200 rounded-lg">
          <p className="text-neutral-500 mb-2">No listed communities yet.</p>
          <p className="text-sm text-neutral-400 mb-6">
            Be the first to create one!
          </p>
          <Link
            to="/communities/new"
            className="inline-block rounded-lg bg-primary-500 px-6 py-3 text-white font-medium hover:bg-primary-600 shadow-md transition-colors"
          >
            Create a Community
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:gap-6 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
          {data.communities.map((community) => {
            const membership = community.memberships[0];
            const isOwner = community.owner.id === data.userId;
            const isMember = isOwner || membership?.status === "APPROVED";
            const isPending = !isOwner && membership?.status === "PENDING";
            const isRejected = !isOwner && membership?.status === "REJECTED";

            return (
              <div
                key={community.id}
                className="bg-white border border-neutral-200 rounded-lg p-5 sm:p-6 flex flex-col"
              >
                <div className="flex items-start justify-between gap-3 mb-3">
                  <h3 className="text-lg font-semibold text-neutral-900 leading-tight">
                    {community.name}
                  </h3>
                  {(isMember || isOwner) && (
                    <span className="flex-shrink-0 inline-flex rounded-full bg-success-100 px-2 py-1 text-xs font-medium text-success-800">
                      Member
                    </span>
                  )}
                  {isPending && (
                    <span className="flex-shrink-0 inline-flex rounded-full bg-warning-100 px-2 py-1 text-xs font-medium text-warning-800">
                      Pending
                    </span>
                  )}
                </div>

                {community.description && (
                  <p className="text-sm text-neutral-600 mb-4 line-clamp-3 flex-1">
                    {community.description}
                  </p>
                )}

                <div className="mt-auto pt-4 flex items-center justify-between border-t border-neutral-100">
                  <span className="text-xs text-neutral-500">
                    {community._count.memberships}{" "}
                    {community._count.memberships === 1 ? "member" : "members"}
                  </span>

                  {isMember ? (
                    <Link
                      to={`/communities/${community.id}`}
                      className="rounded-lg bg-primary-500 px-4 py-2 text-sm text-white font-medium hover:bg-primary-600 shadow-sm transition-colors"
                    >
                      View Community
                    </Link>
                  ) : isPending ? (
                    <span className="text-sm text-neutral-500 italic">
                      Awaiting approval
                    </span>
                  ) : isRejected ? (
                    <span className="text-sm text-neutral-500 italic">
                      Not accepting requests
                    </span>
                  ) : (
                    <Form method="post">
                      <input
                        type="hidden"
                        name="communityId"
                        value={community.id}
                      />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          communityId: community.id,
                        })}
                        className={submitButtonClassName(
                          "rounded-lg bg-secondary-500 px-4 py-2 text-sm text-white font-medium hover:bg-secondary-600 shadow-sm transition-colors"
                        )}
                      >
                        {isNavigationSubmittingFields(navigation, {
                          communityId: community.id,
                        })
                          ? "Sending…"
                          : "Request to Join"}
                      </button>
                    </Form>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
