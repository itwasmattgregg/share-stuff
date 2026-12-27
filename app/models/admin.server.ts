import { prisma } from "~/db.server";

export type UserRole = "USER" | "ADMIN" | "SUPER_ADMIN";

export async function isAdmin({ userId }: { userId: string }) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });

  return user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
}

export async function isSuperAdmin({ userId }: { userId: string }) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });

  return user?.role === "SUPER_ADMIN";
}

export async function requireAdmin({ userId }: { userId: string }) {
  const isUserAdmin = await isAdmin({ userId });

  if (!isUserAdmin) {
    throw new Response("Unauthorized - Admin access required", { status: 403 });
  }

  return true;
}

export async function requireSuperAdmin({ userId }: { userId: string }) {
  const isUserSuperAdmin = await isSuperAdmin({ userId });

  if (!isUserSuperAdmin) {
    throw new Response("Unauthorized - Super Admin access required", {
      status: 403,
    });
  }

  return true;
}

/** A role change the actor isn't allowed to make. `message` is shown to them. */
export class RoleChangeError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404) {
    super(message);
  }
}

/**
 * Only super admins change roles, never their own, and at least one super
 * admin always remains (otherwise nobody could grant roles from the app).
 */
export async function changeUserRole({
  actorId,
  targetUserId,
  role,
}: {
  actorId: string;
  targetUserId: string;
  role: UserRole;
}) {
  return prisma.$transaction(async (tx) => {
    const actor = await tx.user.findUnique({
      where: { id: actorId },
      select: { role: true },
    });
    if (actor?.role !== "SUPER_ADMIN") {
      throw new RoleChangeError("Only super admins can change roles.", 403);
    }
    if (actorId === targetUserId) {
      throw new RoleChangeError("You can't change your own role.", 403);
    }

    const target = await tx.user.findUnique({
      where: { id: targetUserId },
      select: { id: true },
    });
    if (!target) {
      throw new RoleChangeError("User not found.", 404);
    }

    const updated = await tx.user.update({
      where: { id: targetUserId },
      data: { role },
      select: { id: true, name: true, email: true, role: true },
    });

    // Counted after the write so two super admins demoting each other at the
    // same time can't both succeed; throwing rolls the change back.
    const superAdmins = await tx.user.count({ where: { role: "SUPER_ADMIN" } });
    if (superAdmins === 0) {
      throw new RoleChangeError(
        "The last super admin can't be demoted.",
        403
      );
    }

    return updated;
  });
}

async function countApprovedMembers(communityIds: string[]) {
  const rows = await prisma.communityMembership.groupBy({
    by: ["communityId"],
    where: { communityId: { in: communityIds }, status: "APPROVED" },
    _count: { id: true },
  });
  return new Map(rows.map((row) => [row.communityId, row._count.id]));
}

export async function getCommunitiesForAdmin() {
  const communities = await prisma.community.findMany({
    include: { owner: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "desc" },
  });
  const memberCounts = await countApprovedMembers(
    communities.map((community) => community.id)
  );

  return communities.map((community) => ({
    ...community,
    memberCount: memberCounts.get(community.id) ?? 0,
  }));
}

export async function getCommunityForAdmin({ id }: { id: string }) {
  const community = await prisma.community.findUnique({
    where: { id },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      memberships: {
        select: {
          id: true,
          status: true,
          createdAt: true,
          user: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!community) return null;

  const memberIds = community.memberships
    .filter((membership) => membership.status === "APPROVED")
    .map((membership) => membership.user.id);

  const [itemCount, reportCount] = await Promise.all([
    // Items belong to people, not communities: this is everything visible here.
    prisma.item.count({
      where: { ownerId: { in: [...memberIds, community.ownerId] } },
    }),
    prisma.report.count({ where: { reportType: "COMMUNITY", targetId: id } }),
  ]);

  return {
    ...community,
    memberCount: memberIds.length,
    itemCount,
    reportCount,
  };
}
