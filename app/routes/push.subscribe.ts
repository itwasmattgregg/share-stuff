import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";

import {
  deletePushSubscription,
  getVapidPublicKey,
  parsePushSubscription,
  savePushSubscription,
} from "~/models/push.server";
import { requireUserId } from "~/session.server";

/**
 * Called with fetch(), which would follow the usual redirect to the login page
 * and take it for success, so a missing session is a plain 401 here.
 */
async function requireUserIdForFetch(request: Request) {
  try {
    return await requireUserId(request);
  } catch (error) {
    if (error instanceof Response) {
      throw json({ error: "Sign in first." }, { status: 401 });
    }
    throw error;
  }
}

/** The service worker needs the key when it has to subscribe again by itself. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireUserIdForFetch(request);
  return json({ publicKey: getVapidPublicKey() });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserIdForFetch(request);
  const body: unknown = await request.json().catch(() => null);

  if (request.method === "POST") {
    if (!getVapidPublicKey()) {
      return json(
        { error: "Push notifications are not available." },
        { status: 503 }
      );
    }

    const subscription = parsePushSubscription(body);
    if (!subscription) {
      return json({ error: "Invalid subscription." }, { status: 400 });
    }

    await savePushSubscription({ userId, subscription });
    return json({ ok: true });
  }

  if (request.method === "DELETE") {
    const endpoint = (body as { endpoint?: unknown } | null)?.endpoint;
    if (typeof endpoint !== "string") {
      return json({ error: "Invalid subscription." }, { status: 400 });
    }

    await deletePushSubscription({ userId, endpoint });
    return json({ ok: true });
  }

  return json({ error: "Method not allowed." }, { status: 405 });
};
