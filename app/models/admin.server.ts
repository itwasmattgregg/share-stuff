import { prisma } from "~/db.server";
import { recordAdminAction } from "~/models/audit.server";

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

/** A change the admin isn't allowed to make. `message` is shown to them. */
export class AdminActionError extends Error {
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
      throw new AdminActionError("Only super admins can change roles.", 403);
    }
    if (actorId === targetUserId) {
      throw new AdminActionError("You can't change your own role.", 403);
    }

    const target = await tx.user.findUnique({
      where: { id: targetUserId },
      select: { role: true, suspendedAt: true },
    });
    if (!target) {
      throw new AdminActionError("User not found.", 404);
    }
    // Suspended accounts can't sign in, so one must not become the only super
    // admin. Removing admin access from one is fine.
    if (target.suspendedAt && role !== "USER") {
      throw new AdminActionError(
        "This account is suspended. Reinstate it before giving it admin access.",
        403
      );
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
      throw new AdminActionError(
        "The last super admin can't be demoted.",
        403
      );
    }

    if (target.role !== role) {
      await recordAdminAction(
        {
          actorId,
          action: "ROLE_CHANGED",
          targetType: "USER",
          targetId: targetUserId,
          targetLabel: updated.name || updated.email,
          details: `${target.role} → ${role}`,
        },
        tx
      );
    }

    return updated;
  });
}

/**
 * Why this admin may not suspend (or reinstate) this account, or null if they
 * may. Also used to decide what the user page offers.
 */
export function getSuspensionBlocker({
  actor,
  target,
  suspend,
}: {
  actor: { id: string; role: string } | null;
  target: { id: string; role: string };
  suspend: boolean;
}) {
  if (actor?.role !== "ADMIN" && actor?.role !== "SUPER_ADMIN") {
    return "Only admins can suspend or reinstate accounts.";
  }
  if (actor.id === target.id) {
    return "You can't suspend or reinstate your own account.";
  }
  if (suspend && target.role === "SUPER_ADMIN") {
    return "Super admins can't be suspended. Another super admin has to demote them first.";
  }
  if (target.role !== "USER" && actor.role !== "SUPER_ADMIN") {
    return "Only super admins can suspend or reinstate an admin.";
  }
  return null;
}

/** Pass a `reason` to suspend, or null to reinstate. */
async function changeSuspension({
  actorId,
  targetUserId,
  reason,
}: {
  actorId: string;
  targetUserId: string;
  reason: string | null;
}) {
  const suspend = reason !== null;

  return prisma.$transaction(async (tx) => {
    const [actor, target] = await Promise.all([
      tx.user.findUnique({
        where: { id: actorId },
        select: { id: true, role: true },
      }),
      tx.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, role: true, suspendedAt: true },
      }),
    ]);
    if (!target) {
      throw new AdminActionError("User not found.", 404);
    }
    const blocker = getSuspensionBlocker({ actor, target, suspend });
    if (blocker) {
      throw new AdminActionError(blocker, 403);
    }
    if (suspend === (target.suspendedAt !== null)) {
      throw new AdminActionError(
        suspend
          ? "This account is already suspended."
          : "This account isn't suspended.",
        400
      );
    }

    const updated = await tx.user.update({
      where: { id: targetUserId },
      data: {
        suspendedAt: suspend ? new Date() : null,
        suspendedReason: reason,
      },
      select: { id: true, name: true, email: true },
    });
    await recordAdminAction(
      {
        actorId,
        action: suspend ? "USER_SUSPENDED" : "USER_REINSTATED",
        targetType: "USER",
        targetId: targetUserId,
        targetLabel: updated.name || updated.email,
        details: reason ?? undefined,
      },
      tx
    );

    return updated;
  });
}

export async function suspendUser({
  reason,
  ...ids
}: {
  actorId: string;
  targetUserId: string;
  reason: string;
}) {
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new AdminActionError("Give a reason for the suspension.", 400);
  }
  return changeSuspension({ ...ids, reason: trimmedReason });
}

export async function reinstateUser(ids: {
  actorId: string;
  targetUserId: string;
}) {
  return changeSuspension({ ...ids, reason: null });
}

export async function getUserForAdmin({ id }: { id: string }) {
  const [user, reports] = await Promise.all([
    prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
        emailVerifiedAt: true,
        suspendedAt: true,
        suspendedReason: true,
        ownedCommunities: {
          select: { id: true, name: true, isArchived: true },
          orderBy: { name: "asc" },
        },
        communityMemberships: {
          select: {
            id: true,
            status: true,
            community: { select: { id: true, name: true, ownerId: true } },
          },
          orderBy: { createdAt: "asc" },
        },
        _count: { select: { items: true, reports: true } },
      },
    }),
    prisma.report.findMany({
      where: { reportType: "USER", targetId: id },
      include: { reporter: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  if (!user) return null;

  const { communityMemberships, ...rest } = user;
  const openReports = reports.filter(
    ({ status }) => status === "PENDING" || status === "UNDER_REVIEW"
  );

  return {
    ...rest,
    // Owners also have a membership row in their own community.
    memberships: communityMemberships.filter(
      ({ community }) => community.ownerId !== id
    ),
    openReports,
    closedReportCount: reports.length - openReports.length,
  };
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
