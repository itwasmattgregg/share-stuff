import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, Link, useActionData, useLoaderData } from "@remix-run/react";
import { useEffect, useRef } from "react";

import ItemPhotoField from "~/components/ItemPhotoField";
import TagInput from "~/components/TagInput";
import {
  deleteItem,
  getItem,
  notifyNextInQueue,
  setItemOwnerUnavailable,
  updateItem,
} from "~/models/item.server";
import { syncItemTags } from "~/models/tag.server";
import { isStorageConfigured } from "~/models/storage.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { errorFlash, successFlash } from "~/utils/flash";
import { ITEM_CATEGORIES, ITEM_CONDITIONS } from "~/utils/item-form";
import { applyItemPhotoChanges } from "~/utils/item-photo.server";
import { normalizeExternalPhotoUrl } from "~/utils/item-photo-url";
import {
  HOLDER_LENDING_STATUSES,
  ownerHoldConfirmation,
  UNAVAILABLE_LENDING_STATUSES,
  type LendingStatus,
} from "~/utils/lending-request";
import { parseTagsFromForm, validateTagNames } from "~/utils/tag";
import {
  submitButtonClassName,
  useIsSubmitting,
  useIsSubmittingFields,
} from "~/utils/form-submission";

type ItemFormErrors = {
  name?: string;
  photo?: string;
  tags?: string;
};

function itemHasActiveLendingQueue(
  lendingRequests: Array<{ status: string }> | undefined,
  checkedOutTo?: string | null
) {
  if (checkedOutTo?.trim()) {
    return true;
  }

  return (lendingRequests ?? []).some((request) =>
    UNAVAILABLE_LENDING_STATUSES.includes(request.status as LendingStatus)
  );
}

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const itemId = params.itemId;

  if (!itemId) {
    throw new Response("Item not found", { status: 404 });
  }

  const item = await getItem({ id: itemId });

  if (!item) {
    throw new Response("Item not found", { status: 404 });
  }

  if (item.ownerId !== userId) {
    throw new Response("Unauthorized", { status: 403 });
  }

  return json({
    item,
    photoUploadEnabled: isStorageConfigured(),
  });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const itemId = params.itemId;

  if (!itemId) {
    throw new Response("Item not found", { status: 404 });
  }

  const item = await getItem({ id: itemId });

  if (!item) {
    throw new Response("Item not found", { status: 404 });
  }

  if (item.ownerId !== userId) {
    throw new Response("Unauthorized", { status: 403 });
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "delete") {
    try {
      await deleteItem({ id: itemId, ownerId: userId });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to delete item";
      if (message === "Unauthorized") {
        throw new Response("Unauthorized", { status: 403 });
      }
      if (message === "Item not found") {
        throw new Response("Item not found", { status: 404 });
      }
      return redirectWithFlash(
        request,
        `/items/${itemId}/edit`,
        errorFlash(message)
      );
    }

    return redirectWithFlash(
      request,
      "/items",
      successFlash(`"${item.name}" was deleted.`)
    );
  }

  const name = formData.get("name");
  const description = formData.get("description");
  const category = formData.get("category");
  const condition = formData.get("condition");
  const ownerUnavailable = formData.get("ownerUnavailable") === "true";
  const photo = formData.get("photo");
  const removePhoto = formData.get("removePhoto") === "true";
  const photoUrl = normalizeExternalPhotoUrl(formData.get("photoUrl"));
  const tagNames = parseTagsFromForm(formData);
  const tagError = validateTagNames(tagNames);

  if (typeof name !== "string" || name.length === 0) {
    return json<{ errors: ItemFormErrors }>(
      { errors: { name: "Item name is required" } },
      { status: 400 }
    );
  }

  if (tagError) {
    return json<{ errors: ItemFormErrors }>(
      { errors: { tags: tagError } },
      { status: 400 }
    );
  }

  const photoResult = await applyItemPhotoChanges({
    itemId,
    existingPhotoKey: item.photoKey,
    photo,
    removePhoto,
  });

  if (!photoResult.ok) {
    return json<{ errors: ItemFormErrors }>(
      { errors: { photo: photoResult.error } },
      { status: 400 }
    );
  }

  await updateItem({
    id: itemId,
    name,
    description: typeof description === "string" ? description : undefined,
    category: typeof category === "string" ? category : undefined,
    condition: typeof condition === "string" ? condition : undefined,
    photoUrl,
    ...(photoResult.photoKey !== undefined
      ? { photoKey: photoResult.photoKey }
      : {}),
  });

  await syncItemTags(itemId, tagNames);

  const hold = await setItemOwnerUnavailable({
    userId,
    itemId,
    ownerUnavailable,
  });
  if (hold.lifted) {
    await notifyNextInQueue({ itemId, ownerLink: `/items/${itemId}` });
  }

  return redirectWithFlash(
    request,
    `/items/${itemId}`,
    successFlash(
      hold.changed
        ? `Changes saved. ${ownerHoldConfirmation({
            ownerUnavailable,
            hasHolder: hold.hasHolder,
            itemName: name,
          })}`
        : "Changes saved."
    )
  );
};

export default function EditItemPage() {
  const { item, photoUploadEnabled } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const isDeleting = useIsSubmittingFields({ intent: "delete" });
  const isSubmittingUpdate = useIsSubmitting() && !isDeleting;
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (actionData?.errors?.name) {
      nameRef.current?.focus();
    }
  }, [actionData]);

  const categories = ITEM_CATEGORIES;
  const conditions = ITEM_CONDITIONS;
  const hasActiveQueue = itemHasActiveLendingQueue(
    item.lendingRequests,
    item.checkedOutTo
  );
  const hasHolder =
    Boolean(item.checkedOutTo?.trim()) ||
    item.lendingRequests.some((request) =>
      HOLDER_LENDING_STATUSES.includes(request.status as LendingStatus)
    );

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl sm:text-2xl font-bold">Edit Item</h2>
      <p className="mt-2 text-sm sm:text-base text-gray-600">
        Update your item details.
      </p>

      <Form method="post" encType="multipart/form-data" className="mt-6 space-y-6">
        <div>
          <label
            htmlFor="name"
            className="block text-sm font-medium text-gray-700"
          >
            Item Name *
          </label>
          <div className="mt-1">
            <input
              ref={nameRef}
              id="name"
              required
              autoFocus={true}
              name="name"
              type="text"
              defaultValue={item.name}
              className="w-full rounded-md border border-gray-300 px-3 py-3 text-base min-h-[44px]"
              aria-invalid={actionData?.errors?.name ? true : undefined}
              aria-describedby={
                actionData?.errors?.name ? "name-error" : undefined
              }
            />
            {actionData?.errors?.name ? (
              <div className="pt-1 text-danger-700" id="name-error">
                {actionData.errors.name}
              </div>
            ) : null}
          </div>
        </div>

        <div>
          <label
            htmlFor="description"
            className="block text-sm font-medium text-gray-700"
          >
            Description
          </label>
          <div className="mt-1">
            <textarea
              id="description"
              name="description"
              rows={3}
              defaultValue={item.description || ""}
              className="w-full rounded-md border border-gray-300 px-3 py-3 text-base min-h-[44px]"
              placeholder="Describe the item, any special instructions, etc."
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <label
              htmlFor="category"
              className="block text-sm font-medium text-gray-700"
            >
              Category
            </label>
            <div className="mt-1">
              <select
                id="category"
                name="category"
                defaultValue={item.category || ""}
                className="w-full rounded-md border border-gray-300 px-3 py-3 text-base min-h-[44px]"
              >
                <option value="">Select a category</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="condition"
              className="block text-sm font-medium text-gray-700"
            >
              Condition
            </label>
            <div className="mt-1">
              <select
                id="condition"
                name="condition"
                defaultValue={item.condition || ""}
                className="w-full rounded-md border border-gray-300 px-3 py-3 text-base min-h-[44px]"
              >
                <option value="">Select condition</option>
                {conditions.map((condition) => (
                  <option key={condition} value={condition}>
                    {condition}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <TagInput
          defaultTags={item.itemTags.map((itemTag) => itemTag.tag.name)}
          error={actionData?.errors?.tags}
        />

        {photoUploadEnabled || item.photoUrl || item.photoKey ? (
          <ItemPhotoField
            itemId={item.id}
            photoKey={item.photoKey}
            photoUrl={item.photoUrl}
            allowUpload={photoUploadEnabled}
            error={actionData?.errors?.photo}
          />
        ) : (
          <p className="text-sm text-gray-500">
            Photo uploads are not configured in this environment yet.
          </p>
        )}

        <div>
          <label htmlFor="ownerUnavailable" className="flex items-center">
            <input
              id="ownerUnavailable"
              type="checkbox"
              name="ownerUnavailable"
              value="true"
              defaultChecked={item.ownerUnavailable}
              aria-describedby="ownerUnavailable-help"
              className="rounded border-gray-300 text-success-600 shadow-sm focus:border-success-300 focus:ring focus:ring-success-200 focus:ring-opacity-50"
            />
            <span className="ml-2 text-sm text-gray-700">
              Not lending this right now
            </span>
          </label>
          <p className="mt-2 text-sm text-gray-500" id="ownerUnavailable-help">
            Nobody can request or be approved for this item until you untick
            this. Anyone already waiting keeps their place in line.
            {hasHolder
              ? " The current loan isn't affected; this takes effect once it ends."
              : null}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:justify-end gap-3">
          <Link
            to={`/items/${item.id}`}
            className="w-full sm:w-auto rounded-md border border-gray-300 bg-white px-6 py-3 text-base font-medium text-gray-700 hover:bg-gray-50 text-center min-h-[44px] flex items-center justify-center sm:inline-flex"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={isSubmittingUpdate || isDeleting}
            className={submitButtonClassName(
              "w-full sm:w-auto rounded-md bg-success-500 px-6 py-3 text-base font-medium text-white hover:bg-success-700 min-h-[44px]"
            )}
          >
            {isSubmittingUpdate ? "Saving…" : "Update Item"}
          </button>
        </div>
      </Form>

      <div className="mt-10 rounded-lg border border-danger-200 bg-white p-6">
        <h3 className="text-lg font-semibold text-danger-800">Delete item</h3>
        {hasActiveQueue ? (
          <p className="mt-2 text-sm text-gray-600">
            {item.checkedOutTo?.trim()
              ? `This item is checked out to ${item.checkedOutTo}. Mark it returned from the item page before deleting it.`
              : "This item has pending, ready-for-pickup, or borrowed requests. Clear the lending queue before deleting it."}
          </p>
        ) : (
          <p className="mt-2 text-sm text-gray-600">
            Permanently remove this item from your shelf. This cannot be undone.
          </p>
        )}
        <Form method="post" className="mt-4">
          <input type="hidden" name="intent" value="delete" />
          <button
            type="submit"
            disabled={hasActiveQueue || isDeleting || isSubmittingUpdate}
            className={submitButtonClassName(
              "w-full sm:w-auto rounded-md bg-danger-600 px-6 py-3 text-base font-medium text-white hover:bg-danger-700 min-h-[44px] disabled:hover:bg-danger-600"
            )}
            onClick={(event) => {
              if (
                !confirm(`Delete "${item.name}"? This cannot be undone.`)
              ) {
                event.preventDefault();
              }
            }}
          >
            {isDeleting ? "Deleting…" : "Delete Item"}
          </button>
        </Form>
      </div>
    </div>
  );
}
