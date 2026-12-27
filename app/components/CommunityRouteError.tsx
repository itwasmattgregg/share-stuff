import { isRouteErrorResponse, useRouteError } from "@remix-run/react";

import { routeErrorCopy, UNEXPECTED_ERROR_COPY } from "~/utils/error-copy";

/**
 * Error boundary for routes nested under a community. Keeping the error inside
 * the community layout lets that layout show its own "Access Denied" or
 * "Archived" card when a nested loader refuses for the same reason.
 */
export default function CommunityRouteError() {
  const error = useRouteError();
  const copy = isRouteErrorResponse(error)
    ? routeErrorCopy(error.status)
    : UNEXPECTED_ERROR_COPY;

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-12 text-center">
      <h2 className="text-2xl font-bold text-neutral-900">{copy.title}</h2>
      <p className="mt-4 text-neutral-600">{copy.message}</p>
    </div>
  );
}
