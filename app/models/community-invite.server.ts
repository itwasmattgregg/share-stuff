import { randomBytes } from "node:crypto";

import { prisma } from "~/db.server";
import { isCommunityArchived } from "~/models/community.server";

const INVITE_EXPIRY_DAYS = 5;

export function getInviteExpiryDate(from = new Date()) {
  return new Date(from.getTime() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
}

function createInviteToken() {
  return randomBytes(24).toString("base64url");
}

export async function createCommunityInvite({
  communityId,
  createdById,
}: {
  communityId: string;
  createdById: string;
}) {
  if (await isCommunityArchived({ id: communityId })) {
    throw new Error("This community has been archived");
  }

  return prisma.communityInvite.create({
    data: {
      token: createInviteToken(),
      communityId,
      createdById,
      expiresAt: getInviteExpiryDate(),
    },
    include: {
      community: {
        select: { id: true, name: true, description: true, isArchived: true },
      },
    },
  });
}

export async function getCommunityInviteByToken({ token }: { token: string }) {
  return prisma.communityInvite.findUnique({
    where: { token },
    include: {
      community: {
        select: { id: true, name: true, description: true, isArchived: true },
      },
    },
  });
}

export function isCommunityInviteValid(invite: { expiresAt: Date }) {
  return invite.expiresAt.getTime() > Date.now();
}

export function parseInviteTokenFromRedirect(redirectTo: string) {
  const match = redirectTo.match(/^\/invite\/([^/]+)$/);
  return match?.[1] ?? null;
}

export async function joinCommunityFromInviteRedirect({
  userId,
  redirectTo,
}: {
  userId: string;
  redirectTo: string;
}) {
  const inviteToken = parseInviteTokenFromRedirect(redirectTo);
  if (!inviteToken) {
    return null;
  }

  const invite = await getCommunityInviteByToken({ token: inviteToken });
  if (
    !invite ||
    !isCommunityInviteValid(invite) ||
    invite.community.isArchived
  ) {
    return null;
  }

  const { status } = await joinCommunityViaInvite({
    userId,
    communityId: invite.communityId,
  });

  return status === "blocked" ? null : invite.communityId;
}

/**
 * Joins the community, approving a pending request if there is one. An invite
 * never overrides the owner's decision to reject or remove someone.
 */
export async function joinCommunityViaInvite({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}): Promise<{ status: "joined" | "already-member" | "blocked" }> {
  const community = await prisma.community.findUnique({
    where: { id: communityId },
    select: { ownerId: true, isArchived: true },
  });

  if (!community) {
    throw new Error("Community not found");
  }

  if (community.isArchived) {
    throw new Error("This community has been archived");
  }

  if (community.ownerId === userId) {
    return { status: "already-member" };
  }

  const membership = await prisma.communityMembership.findUnique({
    where: { userId_communityId: { userId, communityId } },
    select: { status: true },
  });

  if (membership?.status === "APPROVED") {
    return { status: "already-member" };
  }

  if (membership?.status === "REJECTED") {
    return { status: "blocked" };
  }

  await prisma.communityMembership.upsert({
    where: {
      userId_communityId: {
        userId,
        communityId,
      },
    },
    update: {
      status: "APPROVED",
    },
    create: {
      userId,
      communityId,
      status: "APPROVED",
    },
  });

  return { status: "joined" };
}
