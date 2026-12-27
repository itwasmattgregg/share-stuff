import { prisma } from "~/db.server";
import { recordAdminAction } from "~/models/audit.server";

export type ReportTarget = { reportType: "COMMUNITY" | "USER"; targetId: string };

/**
 * What this person may report by name: communities they belong to, and the
 * other members of those communities. Labels never contain email addresses.
 */
export async function getReportableTargets({ userId }: { userId: string }) {
  const communities = await prisma.community.findMany({
    where: {
      OR: [
        { ownerId: userId },
        { memberships: { some: { userId, status: "APPROVED" } } },
      ],
    },
    select: {
      id: true,
      name: true,
      owner: { select: { id: true, name: true } },
      memberships: {
        where: { status: "APPROVED" },
        select: { user: { select: { id: true, name: true } } },
      },
    },
    orderBy: { name: "asc" },
  });

  const members = new Map<
    string,
    { id: string; name: string; communities: Set<string> }
  >();
  for (const community of communities) {
    const people = [
      community.owner,
      ...community.memberships.map((membership) => membership.user),
    ];
    for (const person of people) {
      if (person.id === userId) continue;
      const member = members.get(person.id) ?? {
        id: person.id,
        name: person.name?.trim() || "Member without a display name",
        communities: new Set<string>(),
      };
      member.communities.add(community.name);
      members.set(person.id, member);
    }
  }

  return {
    communities: communities.map(({ id, name }) => ({ id, label: name })),
    members: [...members.values()]
      .map((member) => ({
        id: member.id,
        label: `${member.name} (${[...member.communities].join(", ")})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

export async function canReportTarget({
  userId,
  target,
}: {
  userId: string;
  target: ReportTarget;
}) {
  const { communities, members } = await getReportableTargets({ userId });
  const allowed = target.reportType === "COMMUNITY" ? communities : members;
  return allowed.some((entry) => entry.id === target.targetId);
}

export async function getReportsByStatus({ status }: { status: string }) {
  return prisma.report.findMany({
    where: {
      status: status as any,
    },
    include: {
      reporter: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}

export async function getReportById({ id }: { id: string }) {
  return prisma.report.findUnique({
    where: { id },
    include: {
      reporter: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  });
}

export async function createReport({
  reportType = "GENERAL",
  targetId = "unspecified",
  reason,
  description,
  evidence,
  reporterId,
}: {
  reportType?: string;
  targetId?: string;
  reason: string;
  description: string;
  evidence?: string;
  reporterId: string;
}) {
  return prisma.report.create({
    data: {
      reportType,
      targetId,
      reason,
      description,
      evidence,
      reporterId,
    },
  });
}

/** Returns null if the report no longer exists. */
export async function updateReportStatus({
  id,
  status,
  actorId,
}: {
  id: string;
  status: "PENDING" | "UNDER_REVIEW" | "RESOLVED" | "DISMISSED";
  actorId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const report = await tx.report.findUnique({ where: { id } });
    if (!report || report.status === status) return report;

    const updated = await tx.report.update({ where: { id }, data: { status } });
    await recordAdminAction(
      {
        actorId,
        action: "REPORT_STATUS_CHANGED",
        targetType: "REPORT",
        targetId: id,
        targetLabel: report.reason,
        details: `${report.status} → ${status}`,
      },
      tx
    );
    return updated;
  });
}

export async function getAllReports({
  status,
}: {
  status?: "PENDING" | "UNDER_REVIEW" | "RESOLVED" | "DISMISSED";
} = {}) {
  return prisma.report.findMany({
    where: status ? { status } : undefined,
    include: {
      reporter: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}

export async function enrichReportsWithTargets<
  T extends { reportType: string; targetId: string }
>(reports: T[]) {
  const userIds = new Set<string>();
  const communityIds = new Set<string>();

  for (const report of reports) {
    if (report.reportType === "USER" && report.targetId !== "unspecified") {
      userIds.add(report.targetId);
    }

    if (
      report.reportType === "COMMUNITY" &&
      report.targetId !== "unspecified"
    ) {
      communityIds.add(report.targetId);
    }
  }

  const [users, communities] = await Promise.all([
    userIds.size > 0
      ? prisma.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, name: true, email: true },
        })
      : [],
    communityIds.size > 0
      ? prisma.community.findMany({
          where: { id: { in: [...communityIds] } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const userById = new Map(users.map((user) => [user.id, user]));
  const communityById = new Map(
    communities.map((community) => [community.id, community])
  );

  return reports.map((report) => {
    // `targetLink` is null when there is no target or it has been deleted.
    let targetLabel = "Not specified";
    let targetLink: string | null = null;

    if (report.targetId !== "unspecified") {
      targetLabel = report.targetId;

      if (report.reportType === "USER") {
        const user = userById.get(report.targetId);
        targetLabel = user
          ? user.name || user.email
          : `Deleted user (${report.targetId})`;
        targetLink = user ? `/admin/users/${user.id}` : null;
      } else if (report.reportType === "COMMUNITY") {
        const community = communityById.get(report.targetId);
        targetLabel = community
          ? community.name
          : `Deleted community (${report.targetId})`;
        targetLink = community ? `/admin/communities/${community.id}` : null;
      }
    }

    return { ...report, targetLabel, targetLink };
  });
}
