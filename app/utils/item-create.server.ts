import { prisma } from "~/db.server";
import { createItem, updateItem } from "~/models/item.server";
import {
  buildItemPhotoKey,
  isStorageConfigured,
  uploadObject,
} from "~/models/storage.server";
import { syncItemTags } from "~/models/tag.server";
import { composeItemName } from "~/utils/item-form";
import { parseItemPhotoUpload } from "~/utils/item-photo.server";
import { normalizeExternalPhotoUrl } from "~/utils/item-photo-url";
import { parseTagsFromForm, validateTagNames } from "~/utils/tag";

export type ItemFormErrors = {
  name?: string;
  photo?: string;
  tags?: string;
};

type CreatedItem = Awaited<ReturnType<typeof createItem>>;

type CreateItemResult =
  | { ok: false; errors: ItemFormErrors }
  | { ok: true; item: CreatedItem; photoWarning: string | null };

const CLIENT_REQUEST_ID = /^[0-9a-f-]{36}$/i;

export function parseClientRequestId(value: FormDataEntryValue | null) {
  return typeof value === "string" && CLIENT_REQUEST_ID.test(value)
    ? value.toLowerCase()
    : undefined;
}

function optionalText(value: FormDataEntryValue | null) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

/**
 * Creates an item from the add-item form fields. Shared by the form itself and
 * by the upload of items added offline, so both apply the same rules.
 *
 * `onPhotoProblem` is where they differ. Someone looking at the form can pick
 * another photo ("reject"). For an item typed up earlier the item matters more,
 * so it is created without the photo and `photoWarning` says why ("skip").
 */
export async function createItemFromForm({
  userId,
  formData,
  onPhotoProblem,
}: {
  userId: string;
  formData: FormData;
  onPhotoProblem: "reject" | "skip";
}): Promise<CreateItemResult> {
  const rawName = optionalText(formData.get("name"));
  if (!rawName) {
    return { ok: false, errors: { name: "Item name is required" } };
  }

  const tagNames = parseTagsFromForm(formData);
  const tagError = validateTagNames(tagNames);
  if (tagError) {
    return { ok: false, errors: { tags: tagError } };
  }

  const parsedPhoto = await parseItemPhotoUpload(formData.get("photo"));
  let photo = parsedPhoto.ok ? parsedPhoto.data : null;
  let photoWarning = parsedPhoto.ok ? null : parsedPhoto.error;

  if (photo && !isStorageConfigured()) {
    photo = null;
    photoWarning =
      "Photo uploads are not configured. Ask the site admin to set up object storage.";
  }
  if (photoWarning && onPhotoProblem === "reject") {
    return { ok: false, errors: { photo: photoWarning } };
  }

  const edition = formData.get("edition");
  const name = composeItemName(
    rawName,
    typeof edition === "string" ? edition : null,
    optionalText(formData.get("category"))
  );

  const item = await createItem({
    name,
    description: optionalText(formData.get("description")),
    category: optionalText(formData.get("category")),
    condition: optionalText(formData.get("condition")),
    photoUrl: normalizeExternalPhotoUrl(formData.get("photoUrl")),
    ownerId: userId,
    clientRequestId: parseClientRequestId(formData.get("clientRequestId")),
  });

  // A repeat of an earlier request gets that request's item back. The first
  // attempt may have died before finishing, so add only what is still missing.
  const hasTags =
    (await prisma.itemTag.count({ where: { itemId: item.id } })) > 0;
  if (tagNames.length > 0 && !hasTags) {
    await syncItemTags(item.id, tagNames);
  }

  if (photo && !item.photoKey) {
    const photoKey = buildItemPhotoKey(item.id, photo.extension);
    try {
      await uploadObject({
        key: photoKey,
        body: photo.buffer,
        contentType: photo.contentType,
      });
      await updateItem({ id: item.id, photoKey });
    } catch (error) {
      if (onPhotoProblem === "reject") throw error;
      console.error("Storing the photo of an offline item failed", error);
      photoWarning = "The photo couldn't be stored. Try adding it again.";
    }
  }

  return { ok: true, item, photoWarning };
}
