import type { Prisma } from "@prisma/client";

import { prisma } from "~/db.server";

export type AuditAction =
  | "ROLE_CHANGED"
  | "USER_SUSPENDED"
  | "USER_REINSTATED"
  | "COMMUNITY_ARCHIVED"
  | "COMMUNITY_RESTORED"
  | "REPORT_STATUS_CHANGED";

export type AuditTargetType = "USER" | "COMMUNITY" | "REPORT";

/**
 * Adds an entry to the admin audit log. Pass the transaction client making the
 * change so that neither can be saved without the other.
 */
export async function recordAdminAction(
  {
    actorId,
    ...entry
  }: {
    actorId: string;
    action: AuditAction;
    targetType: AuditTargetType;
    targetId: string;
    targetLabel?: string;
    details?: string;
  },
  client: Prisma.TransactionClient = prisma
) {
  const actor = await client.user.findUniqueOrThrow({
    where: { id: actorId },
    select: { email: true },
  });

  return client.adminAuditLog.create({
    data: { ...entry, actorId, actorEmail: actor.email },
  });
}

/** Newest first. `targetLink` is null once the target has been deleted. */
export async function getAuditLog({
  targetType,
  targetId,
  page = 1,
  pageSize = 25,
}: {
  targetType?: AuditTargetType;
  targetId?: string;
  page?: number;
  pageSize?: number;
} = {}) {
  // Fetch one extra row to learn whether there is an older page.
  const rows = await prisma.adminAuditLog.findMany({
    where: { targetType, targetId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize + 1,
  });
  const entries = rows.slice(0, pageSize);

  const idsOf = (type: AuditTargetType) => ({
    where: {
      id: {
        in: entries
          .filter((entry) => entry.targetType === type)
          .map((entry) => entry.targetId),
      },
    },
    select: { id: true },
  });
  const [users, communities, reports] = await Promise.all([
    prisma.user.findMany(idsOf("USER")),
    prisma.community.findMany(idsOf("COMMUNITY")),
    prisma.report.findMany(idsOf("REPORT")),
  ]);
  const links = new Map<string, string>([
    ...users.map(({ id }) => [`USER:${id}`, `/admin/users/${id}`] as const),
    ...communities.map(
      ({ id }) => [`COMMUNITY:${id}`, `/admin/communities/${id}`] as const
    ),
    ...reports.map(
      ({ id }) => [`REPORT:${id}`, `/admin/reports#report-${id}`] as const
    ),
  ]);

  return {
    entries: entries.map((entry) => ({
      ...entry,
      targetLink: links.get(`${entry.targetType}:${entry.targetId}`) ?? null,
    })),
    hasOlder: rows.length > pageSize,
  };
}
