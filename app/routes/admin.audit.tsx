import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Link, useLoaderData } from "@remix-run/react";

import AuditLogList from "~/components/AuditLogList";
import { requireAdmin } from "~/models/admin.server";
import { getAuditLog } from "~/models/audit.server";
import { requireUserId } from "~/session.server";

const TARGET_FILTERS = [
  { value: null, label: "All" },
  { value: "USER", label: "Users" },
  { value: "COMMUNITY", label: "Communities" },
  { value: "REPORT", label: "Reports" },
] as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  await requireAdmin({ userId });

  const { searchParams } = new URL(request.url);
  const targetType =
    TARGET_FILTERS.find(
      ({ value }) => value !== null && value === searchParams.get("type")
    )?.value ?? null;
  const targetId = searchParams.get("target") || null;
  const requestedPage = Number(searchParams.get("page"));
  const page =
    Number.isSafeInteger(requestedPage) &&
    requestedPage >= 1 &&
    requestedPage <= 100_000
      ? requestedPage
      : 1;

  const { entries, hasOlder } = await getAuditLog({
    targetType: targetType ?? undefined,
    targetId: targetId ?? undefined,
    page,
  });

  return json({ entries, hasOlder, page, targetType, targetId });
};

function auditPath({
  type,
  target,
  page = 1,
}: {
  type: string | null;
  target?: string | null;
  page?: number;
}) {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  if (target) params.set("target", target);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/admin/audit${query ? `?${query}` : ""}`;
}

export default function AdminAuditPage() {
  const { entries, hasOlder, page, targetType, targetId } =
    useLoaderData<typeof loader>();

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="mb-8">
        <Link
          to="/admin"
          className="text-primary-600 hover:text-primary-800 text-sm mb-4 inline-block"
        >
          ← Back to Admin Dashboard
        </Link>
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Audit Log</h1>
        <p className="text-gray-600">
          What admins have done, newest first.
          {targetId ? " Showing the history of one record." : ""}
        </p>
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        {TARGET_FILTERS.map(({ value, label }) => {
          const isActive = !targetId && value === targetType;
          return (
            <Link
              key={label}
              to={auditPath({ type: value })}
              aria-current={isActive ? "page" : undefined}
              className={`rounded-full px-4 py-2 text-sm font-medium border ${
                isActive
                  ? "bg-primary-600 text-white border-primary-600"
                  : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
              }`}
            >
              {label}
            </Link>
          );
        })}
      </div>

      <AuditLogList entries={entries} showTarget />

      {page > 1 || hasOlder ? (
        <nav
          aria-label="Audit log pages"
          className="mt-6 flex justify-between text-sm font-medium text-primary-600"
        >
          {page > 1 ? (
            <Link
              to={auditPath({
                type: targetType,
                target: targetId,
                page: page - 1,
              })}
            >
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          {hasOlder ? (
            <Link
              to={auditPath({
                type: targetType,
                target: targetId,
                page: page + 1,
              })}
            >
              Older →
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
