import type {
  Community,
  CommunityMembership,
} from "@prisma/client";

import { prisma } from "~/db.server";
import { recordAdminAction } from "~/models/audit.server";

export type MembershipStatus = "PENDING" | "APPROVED" | "REJECTED";

export type {
  Community,
  CommunityMembership,
};

const approvedMemberCount = {
  select: { memberships: { where: { status: "APPROVED" } } },
};

export async function getCommunity({ id }: { id: string }) {
  return prisma.community.findUnique({
    where: { id },
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      memberships: {
        include: {
          user: {
            select: { id: true, email: true, name: true },
          },
        },
      },
    },
  });
}

export async function getCommunities() {
  return prisma.community.findMany({
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      _count: approvedMemberCount,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function getUserCommunities({ userId }: { userId: string }) {
  return prisma.community.findMany({
    where: {
      OR: [
        { ownerId: userId },
        {
          memberships: {
            some: {
              userId,
              status: "APPROVED",
            },
          },
        },
      ],
    },
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      _count: approvedMemberCount,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function createCommunity({
  name,
  description,
  rules,
  isListed = true,
  ownerId,
}: {
  name: string;
  description?: string;
  rules?: string;
  isListed?: boolean;
  ownerId: string;
}) {
  return prisma.community.create({
    data: {
      name,
      description,
      rules,
      isListed,
      ownerId,
      memberships: {
        create: {
          userId: ownerId,
          status: "APPROVED",
        },
      },
    },
  });
}

export async function updateCommunity({
  id,
  name,
  description,
  rules,
  isListed,
}: {
  id: string;
  name?: string;
  description?: string | null;
  rules?: string | null;
  isListed?: boolean;
}) {
  return prisma.community.update({
    where: { id },
    data: { name, description, rules, isListed },
  });
}

/**
 * Hands the community to an existing approved member. The previous owner stays
 * on as an approved member.
 */
export async function transferCommunityOwnership({
  communityId,
  currentOwnerId,
  newOwnerId,
}: {
  communityId: string;
  currentOwnerId: string;
  newOwnerId: string;
}) {
  if (newOwnerId === currentOwnerId) {
    throw new Error("You already own this community.");
  }

  return prisma.$transaction(async (tx) => {
    const membership = await tx.communityMembership.findUnique({
      where: { userId_communityId: { userId: newOwnerId, communityId } },
      include: {
        community: { select: { name: true } },
        user: { select: { name: true, email: true } },
      },
    });

    if (membership?.status !== "APPROVED") {
      throw new Error("Choose a current member to take over this community.");
    }

    const { count } = await tx.community.updateMany({
      where: { id: communityId, ownerId: currentOwnerId },
      data: { ownerId: newOwnerId },
    });

    if (count === 0) {
      throw new Error("You no longer own this community.");
    }

    await tx.communityMembership.upsert({
      where: { userId_communityId: { userId: currentOwnerId, communityId } },
      update: { status: "APPROVED" },
      create: { userId: currentOwnerId, communityId, status: "APPROVED" },
    });

    return membership;
  });
}

/** Active communities that would disappear from under other members. */
export async function getOwnedCommunitiesWithOtherMembers({
  userId,
}: {
  userId: string;
}) {
  return prisma.community.findMany({
    where: {
      ownerId: userId,
      isArchived: false,
      memberships: { some: { status: "APPROVED", userId: { not: userId } } },
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

/**
 * With `adminId`, this is an admin acting from the admin pages: the change is
 * audited, and an archived community can then only be restored by an admin.
 * Without it, callers must refuse to restore an `archivedByAdmin` community.
 */
export async function setCommunityArchived({
  id,
  isArchived,
  adminId,
}: {
  id: string;
  isArchived: boolean;
  adminId?: string;
}) {
  if (adminId) {
    return prisma.$transaction(async (tx) => {
      const before = await tx.community.findUniqueOrThrow({ where: { id } });
      if (
        before.isArchived === isArchived &&
        before.archivedByAdmin === isArchived
      ) {
        return before;
      }

      const community = await tx.community.update({
        where: { id },
        data: {
          isArchived,
          archivedByAdmin: isArchived,
          ...(isArchived ? { isListed: false } : {}),
        },
      });
      await recordAdminAction(
        {
          actorId: adminId,
          action: isArchived ? "COMMUNITY_ARCHIVED" : "COMMUNITY_RESTORED",
          targetType: "COMMUNITY",
          targetId: id,
          targetLabel: community.name,
          details:
            isArchived && before.isArchived
              ? "Already archived by its owner, who can no longer restore it"
              : undefined,
        },
        tx
      );
      return community;
    });
  }

  return prisma.community.update({
    where: { id },
    data: {
      isArchived,
      ...(isArchived ? { isListed: false } : {}),
    },
  });
}

export async function isCommunityArchived({ id }: { id: string }) {
  const community = await prisma.community.findUnique({
    where: { id },
    select: { isArchived: true },
  });

  return community?.isArchived ?? false;
}

export async function getListedCommunities({ userId }: { userId: string }) {
  return prisma.community.findMany({
    where: { isListed: true, isArchived: false },
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      memberships: {
        where: { userId },
        select: { status: true },
      },
      _count: approvedMemberCount,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function requestToJoinCommunity({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  if (await isCommunityArchived({ id: communityId })) {
    throw new Error("This community has been archived");
  }

  // An existing membership is left as it is: re-requesting must not demote a
  // member or reopen a request the owner already turned down.
  const membership = await prisma.communityMembership.upsert({
    where: {
      userId_communityId: {
        userId,
        communityId,
      },
    },
    update: {},
    create: {
      userId,
      communityId,
      status: "PENDING",
    },
    include: {
      community: { select: { name: true } },
    },
  });

  if (membership.status === "REJECTED") {
    throw new Error(
      "The owner of this community is not accepting requests from you."
    );
  }

  return membership;
}

/** Withdraws the user's own request. Returns false if it is no longer pending. */
export async function cancelJoinRequest({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  const { count } = await prisma.communityMembership.deleteMany({
    where: { userId, communityId, status: "PENDING" },
  });

  return count > 0;
}

export async function getPendingMemberships({
  communityId,
}: {
  communityId: string;
}) {
  return prisma.communityMembership.findMany({
    where: {
      communityId,
      status: "PENDING",
    },
    include: {
      user: {
        select: { id: true, email: true, name: true },
      },
    },
  });
}

/**
 * Approves or rejects a pending request. The membership must belong to the
 * community the caller has already been authorized for.
 */
export async function updateMembershipStatus({
  membershipId,
  communityId,
  status,
}: {
  membershipId: string;
  communityId: string;
  status: "APPROVED" | "REJECTED";
}) {
  const membership = await prisma.communityMembership.findFirst({
    where: { id: membershipId, communityId },
    include: {
      community: { select: { id: true, name: true, ownerId: true } },
      user: { select: { name: true, email: true } },
    },
  });

  if (!membership) {
    throw new Response("Membership not found", { status: 404 });
  }

  if (membership.userId === membership.community.ownerId) {
    throw new Response("The owner's membership cannot be changed", {
      status: 400,
    });
  }

  const { count } = await prisma.communityMembership.updateMany({
    where: { id: membershipId, communityId, status: "PENDING" },
    data: { status },
  });

  if (count === 0) {
    throw new Response("This request has already been handled", {
      status: 400,
    });
  }

  return membership;
}

/**
 * Clears a rejection or removal so the person can request to join, or use an
 * invite, again.
 */
export async function clearMembershipRejection({
  membershipId,
  communityId,
}: {
  membershipId: string;
  communityId: string;
}) {
  const { count } = await prisma.communityMembership.deleteMany({
    where: { id: membershipId, communityId, status: "REJECTED" },
  });

  if (count === 0) {
    throw new Response("Membership not found", { status: 404 });
  }
}

export async function isUserMemberOfCommunity({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  // Check if user is the owner (owners are automatically members)
  const community = await prisma.community.findUnique({
    where: { id: communityId },
    select: { ownerId: true },
  });

  if (community?.ownerId === userId) {
    return true;
  }

  // Check if user has an approved membership
  const membership = await prisma.communityMembership.findUnique({
    where: {
      userId_communityId: {
        userId,
        communityId,
      },
    },
  });

  return membership?.status === "APPROVED";
}

export async function isUserOwnerOfCommunity({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  const community = await prisma.community.findUnique({
    where: { id: communityId },
    select: { ownerId: true },
  });

  return community?.ownerId === userId;
}
