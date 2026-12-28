import { Link } from "@remix-run/react";

import { formatAdminDate, formatAdminTime } from "~/utils/admin-date";

const ACTION_LABELS: Record<string, string> = {
  ROLE_CHANGED: "Changed role",
  USER_SUSPENDED: "Suspended account",
  USER_REINSTATED: "Reinstated account",
  COMMUNITY_ARCHIVED: "Archived community",
  COMMUNITY_RESTORED: "Restored community",
  REPORT_STATUS_CHANGED: "Changed report status",
};

type AuditEntry = {
  id: string;
  action: string;
  targetId: string;
  targetLabel: string | null;
  targetLink: string | null;
  details: string | null;
  actorEmail: string;
  createdAt: string;
};

/** `showTarget` is off on pages that are already about one target. */
export default function AuditLogList({
  entries,
  showTarget = false,
}: {
  entries: AuditEntry[];
  showTarget?: boolean;
}) {
  if (entries.length === 0) {
    return (
      <p className="rounded-lg border border-gray-200 bg-white p-6 text-sm text-gray-500">
        No admin actions recorded.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white text-sm">
      {entries.map((entry) => {
        const targetLabel = entry.targetLabel || entry.targetId;
        return (
          <li
            key={entry.id}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-6 py-3"
          >
            <div className="min-w-0">
              <span className="font-medium text-gray-900">
                {ACTION_LABELS[entry.action] ?? entry.action}
              </span>
              {showTarget ? (
                <>
                  {": "}
                  {entry.targetLink ? (
                    <Link
                      to={entry.targetLink}
                      className="text-primary-600 hover:text-primary-800"
                    >
                      {targetLabel}
                    </Link>
                  ) : (
                    <span className="text-gray-700">
                      {targetLabel} (deleted)
                    </span>
                  )}
                </>
              ) : null}
              {entry.details ? (
                <p className="whitespace-pre-wrap break-words text-gray-600">
                  {entry.details}
                </p>
              ) : null}
            </div>
            <div className="text-gray-500">
              {entry.actorEmail} · {formatAdminDate(entry.createdAt)}{" "}
              {formatAdminTime(entry.createdAt)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
