import { prisma } from "~/db.server";
import {
  isCommunityArchived,
  isUserMemberOfCommunity,
} from "~/models/community.server";

/**
 * Guard for everything that reads or changes a community's items. Throws the
 * same responses the community page itself uses: 403 for non-members and 400
 * while the community is archived.
 */
export async function requireActiveCommunityMember({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  if (!(await isUserMemberOfCommunity({ userId, communityId }))) {
    throw new Response("Forbidden", { status: 403 });
  }

  if (await isCommunityArchived({ id: communityId })) {
    throw new Response("This community has been archived", { status: 400 });
  }
}

/**
 * What the community page may show a given viewer. Memberships and emails are
 * never included, and an unlisted community stays anonymous to non-members.
 */
export async function getCommunityForViewer({
  userId,
  communityId,
}: {
  userId: string;
  communityId: string;
}) {
  const community = await prisma.community.findUnique({
    where: { id: communityId },
    select: {
      id: true,
      name: true,
      description: true,
      isArchived: true,
      isListed: true,
      ownerId: true,
    },
  });

  if (!community) {
    return null;
  }

  const isMember = await isUserMemberOfCommunity({ userId, communityId });
  const canSeeDetails = isMember || community.isListed;

  return {
    community: {
      id: community.id,
      name: canSeeDetails ? community.name : null,
      description: canSeeDetails ? community.description : null,
      isArchived: community.isArchived,
    },
    isMember,
    isOwner: community.ownerId === userId,
  };
}
