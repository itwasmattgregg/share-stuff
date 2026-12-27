import type { Prisma } from "@prisma/client";

import { prisma } from "~/db.server";
import { syncItemAvailability } from "~/models/item.server";
import { createNotification } from "~/models/notification.server";

/** Communities the user belongs to, as owner or approved member. */
function communitiesOfUser(userId: string): Prisma.CommunityWhereInput {
  return {
    OR: [
      { ownerId: userId },
      { memberships: { some: { userId, status: "APPROVED" } } },
    ],
  };
}

/** Users who belong to a community matching the filter. */
function usersInCommunity(
  community: Prisma.CommunityWhereInput
): Prisma.UserWhereInput {
  return {
    OR: [
      { ownedCommunities: { some: community } },
      { communityMemberships: { some: { status: "APPROVED", community } } },
    ],
  };
}

/**
 * Closes the user's pending and approved lending requests with anyone they no
 * longer share a community with. Borrowed items stay open so the loan can still
 * be tracked and returned.
 */
async function closeRequestsWithoutSharedCommunity(
  tx: Prisma.TransactionClient,
  userId: string
) {
  const openRequests = await tx.lendingRequest.findMany({
    where: {
      status: { in: ["PENDING", "APPROVED"] },
      OR: [{ requesterId: userId }, { itemOwnerId: userId }],
    },
    include: {
      item: { select: { id: true, name: true } },
      requester: { select: { name: true } },
    },
  });

  if (openRequests.length === 0) {
    return [];
  }

  const counterpartIds = openRequests.map((request) =>
    request.requesterId === userId ? request.itemOwnerId : request.requesterId
  );
  const stillConnected = await tx.user.findMany({
    where: {
      id: { in: counterpartIds },
      ...usersInCommunity(communitiesOfUser(userId)),
    },
    select: { id: true },
  });
  const stillConnectedIds = new Set(stillConnected.map((user) => user.id));

  const requestsToClose = openRequests.filter(
    (_, index) => !stillConnectedIds.has(counterpartIds[index])
  );

  for (const request of requestsToClose) {
    await tx.lendingRequest.update({
      where: { id: request.id },
      data: {
        status: request.requesterId === userId ? "CANCELLED" : "REJECTED",
      },
    });
  }

  return requestsToClose;
}

type ClosedRequest = Awaited<
  ReturnType<typeof closeRequestsWithoutSharedCommunity>
>[number];

async function finishClosingRequests(
  closedRequests: ClosedRequest[],
  departingUserId: string
) {
  for (const itemId of new Set(closedRequests.map((r) => r.itemId))) {
    await syncItemAvailability(itemId);
  }

  for (const request of closedRequests) {
    if (request.requesterId === departingUserId) {
      await createNotification({
        userId: request.itemOwnerId,
        type: "LENDING_CANCELLED",
        title: "Borrow Request Cancelled",
        message: `${
          request.requester.name || "Someone"
        }'s request to borrow "${
          request.item.name
        }" was cancelled because you no longer share a community.`,
        link: `/items/${request.item.id}`,
      });
    } else {
      await createNotification({
        userId: request.requesterId,
        type: "LENDING_REJECTED",
        title: "Lending Request Closed",
        message: `Your request to borrow "${request.item.name}" was closed because you and the owner no longer share a community.`,
        link: "/lending",
      });
    }
  }
}

export async function leaveCommunity({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  const { community, closedRequests } = await prisma.$transaction(
    async (tx) => {
      const membership = await tx.communityMembership.findUnique({
        where: { userId_communityId: { userId, communityId } },
        include: { community: { select: { name: true, ownerId: true } } },
      });

      if (!membership || membership.status !== "APPROVED") {
        throw new Error("You are not a member of this community.");
      }

      if (membership.community.ownerId === userId) {
        throw new Error(
          "You own this community. Transfer ownership or archive it instead of leaving."
        );
      }

      await tx.communityMembership.delete({ where: { id: membership.id } });

      return {
        community: membership.community,
        closedRequests: await closeRequestsWithoutSharedCommunity(tx, userId),
      };
    }
  );

  await finishClosingRequests(closedRequests, userId);

  return community;
}

/**
 * Removed members are kept as REJECTED rather than deleted, so an invite link or
 * a new join request can't bring them straight back.
 */
export async function removeCommunityMember({
  communityId,
  membershipId,
}: {
  communityId: string;
  membershipId: string;
}) {
  const { membership, closedRequests } = await prisma.$transaction(
    async (tx) => {
      const membership = await tx.communityMembership.findFirst({
        where: { id: membershipId, communityId },
        include: {
          community: { select: { name: true, ownerId: true } },
          user: { select: { name: true, email: true } },
        },
      });

      if (!membership) {
        throw new Response("Membership not found", { status: 404 });
      }

      if (membership.userId === membership.community.ownerId) {
        throw new Response("The owner cannot be removed", { status: 400 });
      }

      if (membership.status !== "APPROVED") {
        throw new Response("This person is not a current member", {
          status: 400,
        });
      }

      await tx.communityMembership.update({
        where: { id: membership.id },
        data: { status: "REJECTED" },
      });
      // Links they already shared would otherwise keep admitting people.
      await tx.communityInvite.deleteMany({
        where: { communityId, createdById: membership.userId },
      });

      return {
        membership,
        closedRequests: await closeRequestsWithoutSharedCommunity(
          tx,
          membership.userId
        ),
      };
    }
  );

  await finishClosingRequests(closedRequests, membership.userId);
  await createNotification({
    userId: membership.userId,
    type: "COMMUNITY_REJECTED",
    title: "Removed from Community",
    message: `You are no longer a member of "${membership.community.name}". Anything you have borrowed or lent is still listed on your lending page.`,
    link: "/lending",
  });

  return membership;
}

/**
 * Number of items currently on loan between each member and the rest of the
 * community, keyed by user id. Members without loans are absent.
 */
export async function getOpenLoanCounts({
  communityId,
}: {
  communityId: string;
}) {
  const inCommunity = usersInCommunity({ id: communityId });
  const loans = await prisma.lendingRequest.findMany({
    where: {
      status: "BORROWED",
      requester: inCommunity,
      itemOwner: inCommunity,
    },
    select: { requesterId: true, itemOwnerId: true },
  });

  const counts: Record<string, number> = {};
  for (const { requesterId, itemOwnerId } of loans) {
    counts[requesterId] = (counts[requesterId] ?? 0) + 1;
    counts[itemOwnerId] = (counts[itemOwnerId] ?? 0) + 1;
  }
  return counts;
}
