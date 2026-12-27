import type { LoaderFunctionArgs } from "@remix-run/node";
import { redirect } from "@remix-run/node";

import { requireUserId } from "~/session.server";

/**
 * Items belong to their owner rather than to a single community, so this legacy
 * URL only forwards to the shared "add item" form.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireUserId(request);

  return redirect("/items/new");
};
