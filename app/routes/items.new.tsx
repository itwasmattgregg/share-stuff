import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { useActionData, useLoaderData, useSearchParams } from "@remix-run/react";

import ItemQuickAddForm from "~/components/ItemQuickAddForm";
import { isMovieLookupConfigured } from "~/models/lookup.server";
import { isStorageConfigured } from "~/models/storage.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { successFlash } from "~/utils/flash";
import { createItemFromForm } from "~/utils/item-create.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireUserId(request);

  return json({
    photoUploadEnabled: isStorageConfigured(),
    movieLookupEnabled: isMovieLookupConfigured(),
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);

  const formData = await request.formData();
  const result = await createItemFromForm({
    userId,
    formData,
    onPhotoProblem: "reject",
  });

  if (!result.ok) {
    return json({ errors: result.errors }, { status: 400 });
  }

  const { item } = result;

  if (formData.get("intent") === "add-another") {
    const params = new URLSearchParams({ added: item.name });
    if (item.category) {
      params.set("category", item.category);
    }
    return redirect(`/items/new?${params.toString()}`);
  }

  return redirectWithFlash(
    request,
    `/items/${item.id}`,
    successFlash(`${item.name} is now shared with your communities.`)
  );
};

export default function NewItemPage() {
  const { photoUploadEnabled, movieLookupEnabled } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [searchParams] = useSearchParams();
  const recentlyAddedName = searchParams.get("added");
  const initialCategory = searchParams.get("category");

  return (
    <ItemQuickAddForm
      photoUploadEnabled={photoUploadEnabled}
      movieLookupEnabled={movieLookupEnabled}
      recentlyAddedName={recentlyAddedName}
      initialCategory={initialCategory}
      errors={actionData?.errors}
    />
  );
}
