import { compressItemPhoto } from "~/utils/compress-image.client";
import type { OfflineItemDraft, QueuedPhoto } from "~/utils/offline-queue";
import {
  createClientRequestId,
  getOfflineItemStore,
  registerBackgroundSync,
  saveOfflineItem,
} from "~/utils/offline-queue";
import { parseTagsFromForm } from "~/utils/tag";
import { composeItemName } from "~/utils/item-form";

// The server's limits, see item-photo.server.ts.
const MAX_PHOTO_BYTES = 512 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/webp"];

async function photoFromForm(
  value: FormDataEntryValue | null
): Promise<QueuedPhoto | null> {
  if (!(value instanceof File) || value.size === 0) return null;

  // The photo field compresses on selection. Submitting before that finishes
  // leaves the original in the form.
  const isReady =
    PHOTO_TYPES.includes(value.type) && value.size <= MAX_PHOTO_BYTES;
  const photo = isReady ? value : await compressItemPhoto(value);
  return {
    bytes: await photo.arrayBuffer(),
    type: photo.type,
    name: photo.name,
  };
}

/** Reads the add-item form. `photoFailed` means the photo had to be left out. */
export async function draftFromForm(
  form: FormData
): Promise<{ draft: OfflineItemDraft; photoFailed: boolean }> {
  const text = (key: string) => {
    const value = form.get(key);
    return typeof value === "string" ? value.trim() : "";
  };

  let photo: QueuedPhoto | null = null;
  let photoFailed = false;
  try {
    photo = await photoFromForm(form.get("photo"));
  } catch {
    photoFailed = true;
  }

  return {
    draft: {
      // The edition is folded into the name here, as the server does for an
      // online add; the queued item then uploads without an edition field.
      name: composeItemName(text("name"), text("edition"), text("category")),
      description: text("description"),
      category: text("category"),
      condition: text("condition"),
      tags: parseTagsFromForm(form),
      photo,
      photoUrl: text("photoUrl") || null,
    },
    photoFailed,
  };
}

/**
 * The browser often thinks it is online with a signal too weak to use. The form
 * then submits normally, the request dies and the error page replaces the form.
 * So the last submit is remembered here until the app has moved on, and the
 * error page puts it in the queue. It keeps the clientRequestId it was sent
 * with, in case the server did receive it.
 */
let unconfirmed: {
  form: FormData;
  userId: string;
  clientRequestId: string;
} | null = null;

export function rememberSubmit(form: FormData, userId: string) {
  const clientRequestId = createClientRequestId();
  unconfirmed = { form, userId, clientRequestId };
  return clientRequestId;
}

export function forgetSubmit() {
  unconfirmed = null;
}

/** Queues the submit that got lost, if there was one. Resolves to its name. */
export async function rescueLostSubmit(): Promise<string | null> {
  const lost = unconfirmed;
  unconfirmed = null;
  const store = getOfflineItemStore();
  if (!lost || !store) return null;

  try {
    const { draft } = await draftFromForm(lost.form);
    if (!draft.name) return null;
    await saveOfflineItem(store, lost.userId, draft, lost.clientRequestId);
    void registerBackgroundSync();
    return draft.name;
  } catch {
    return null;
  }
}
