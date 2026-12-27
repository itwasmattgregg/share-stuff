import type { ActionFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";

import { requireUser } from "~/session.server";
import {
  createItemFromForm,
  parseClientRequestId,
} from "~/utils/item-create.server";

function isClientRequestIdTaken(error: unknown) {
  const { code, meta } = error as {
    code?: string;
    meta?: { target?: unknown };
  };
  return code === "P2002" && String(meta?.target).includes("clientRequestId");
}

/**
 * Receives one item that was added offline. Called with fetch by the app and by
 * the service worker, so it answers with JSON and status codes, never with a
 * redirect: following one to the login page would look like a success.
 *
 * 200 created (or already there) · 400 fix the item · 401 sign in ·
 * 409 the session belongs to a different account than the item
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  let userId: string;
  try {
    userId = (await requireUser(request)).id;
  } catch (error) {
    if (!(error instanceof Response)) throw error;
    return json({ ok: false, error: "Sign in to upload." }, { status: 401 });
  }

  const formData = await request.formData();

  // On a shared device the session may have changed hands since the item was
  // saved. It must never end up in someone else's library.
  if (formData.get("userId") !== userId) {
    return json(
      { ok: false, error: "This item was saved by another account." },
      { status: 409 }
    );
  }

  if (!parseClientRequestId(formData.get("clientRequestId"))) {
    return json(
      { ok: false, error: "This item can't be uploaded. Add it again." },
      { status: 400 }
    );
  }

  let result;
  try {
    result = await createItemFromForm({
      userId,
      formData,
      onPhotoProblem: "skip",
    });
  } catch (error) {
    // createItem already resolved our own duplicates, so this id is in use by
    // someone else's item.
    if (isClientRequestIdTaken(error)) {
      return json(
        { ok: false, error: "This item can't be uploaded. Add it again." },
        { status: 400 }
      );
    }
    throw error;
  }

  if (!result.ok) {
    return json(
      { ok: false, error: Object.values(result.errors).join(" ") },
      { status: 400 }
    );
  }

  return json({
    ok: true,
    itemId: result.item.id,
    photoWarning: result.photoWarning,
  });
};
