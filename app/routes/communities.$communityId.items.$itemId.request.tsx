import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useActionData, useLoaderData } from "@remix-run/react";
import { useRef } from "react";

import { requireActiveCommunityMember } from "~/models/community-access.server";
import {
  getItem,
  getActiveBorrowerRequestForUser,
  getMemberDisplayName,
  isItemVisibleInCommunity,
  LendingBlockedError,
  requestToBorrowItem,
  toViewerItem,
} from "~/models/item.server";
import { createNotification } from "~/models/notification.server";
import ItemPhoto from "~/components/ItemPhoto";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { errorFlash, successFlash } from "~/utils/flash";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";
import {
  getItemLendingDisplay,
  parseOptionalDueDate,
} from "~/utils/lending-request";

async function requireBorrowableItem({
  userId,
  communityId,
  itemId,
}: {
  userId: string;
  communityId?: string;
  itemId?: string;
}) {
  if (!communityId || !itemId) {
    throw new Response("Item not found", { status: 404 });
  }

  await requireActiveCommunityMember({ userId, communityId });

  const item = await getItem({ id: itemId });

  if (!item || !(await isItemVisibleInCommunity({ itemId, communityId }))) {
    throw new Response("Item not found", { status: 404 });
  }

  if (item.ownerId === userId) {
    throw new Response("You cannot request your own item", { status: 400 });
  }

  return { item, itemId, communityId };
}

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const { item, communityId } = await requireBorrowableItem({
    userId,
    communityId: params.communityId,
    itemId: params.itemId,
  });

  const existingRequest = getActiveBorrowerRequestForUser(
    item.lendingRequests,
    userId
  );

  if (existingRequest) {
    return redirect(`/communities/${communityId}/items`);
  }

  return json({ item: toViewerItem(item, userId), communityId });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const { item, itemId, communityId } = await requireBorrowableItem({
    userId,
    communityId: params.communityId,
    itemId: params.itemId,
  });

  const formData = await request.formData();
  const requestNote = formData.get("requestNote");
  const dueDate = parseOptionalDueDate(formData.get("dueDate"));

  if (dueDate === "invalid") {
    return json(
      { errors: { dueDate: "Enter a valid suggested return date." } },
      { status: 400 }
    );
  }

  try {
    await requestToBorrowItem({
      requesterId: userId,
      itemId,
      requestNote: typeof requestNote === "string" ? requestNote : undefined,
      dueDate,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "You already have an active request for this item"
    ) {
      return redirectWithFlash(
        request,
        `/communities/${communityId}/items`,
        errorFlash(
          `You already have an active request for ${item.name}. You can track it on your lending dashboard.`
        )
      );
    }

    if (error instanceof LendingBlockedError) {
      return redirectWithFlash(
        request,
        `/communities/${communityId}/items/${itemId}`,
        errorFlash(error.message)
      );
    }

    throw error;
  }

  await createNotification({
    userId: item.ownerId,
    type: "LENDING_REQUEST",
    title: "New Lending Request",
    message: `Someone has requested to borrow "${item.name}".`,
    link: `/communities/${communityId}/items/${itemId}/requests`,
  });

  return redirectWithFlash(
    request,
    `/communities/${communityId}/items`,
    successFlash(
      `Request sent for ${item.name}. You'll be notified when ${
        getMemberDisplayName(item.owner)
      } responds.`
    )
  );
};

export default function RequestBorrowPage() {
  const data = useLoaderData<typeof loader>();
  const isSubmitting = useIsSubmitting();
  const actionData = useActionData<typeof action>();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const lendingDisplay = getItemLendingDisplay(
    data.item.lendingRequests,
    data.item.isAvailable,
    data.item.checkedOutTo,
    data.item.ownerUnavailable
  );
  const dueDateError =
    actionData && "errors" in actionData ? actionData.errors.dueDate : undefined;

  if (data.item.ownerUnavailable) {
    return (
      <div className="max-w-2xl">
        <h2 className="text-xl sm:text-2xl font-bold">
          Not available right now
        </h2>
        <p className="mt-2 text-gray-600">
          {`${data.item.owner.name} isn't taking new requests for "${data.item.name}" at the moment. Check back later.`}
        </p>
        <Link
          to={`/communities/${data.communityId}/items/${data.item.id}`}
          className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-md border border-gray-300 bg-white px-6 py-3 text-base font-medium text-gray-700 hover:bg-gray-50"
        >
          Back to item
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h2 className="text-xl sm:text-2xl font-bold">Request to Borrow</h2>
        <p className="mt-2 text-gray-600">
          You're requesting to borrow "{data.item.name}" from{" "}
          {data.item.owner.name}
        </p>
        {lendingDisplay.tone !== "available" && (
          <div className="mt-3 rounded-md bg-warning-50 border border-warning-200 p-3">
            <p className="text-sm text-warning-800">
              <strong>Note:</strong> This item is currently{" "}
              {lendingDisplay.tone === "queued"
                ? "in a queue"
                : lendingDisplay.label.toLowerCase()}
              , but you can still request it. The queue is first come, first
              served: you'll be #{lendingDisplay.pendingCount + 1} in line and
              notified when it's your turn.
            </p>
          </div>
        )}
      </div>

      <div className="mb-6 rounded-lg border border-gray-200 bg-gray-50 p-4">
        <ItemPhoto
          itemId={data.item.id}
          photoKey={data.item.photoKey}
          photoUrl={data.item.photoUrl}
          alt={data.item.name}
          className="mb-4 h-48 w-full max-w-sm rounded-lg border border-gray-200 object-cover"
        />

        <h3 className="font-semibold">Item Details</h3>
        <div className="mt-2 text-sm text-gray-600">
          <p>
            <strong>Name:</strong> {data.item.name}
          </p>
          {data.item.description && (
            <p>
              <strong>Description:</strong> {data.item.description}
            </p>
          )}
          {data.item.category && (
            <p>
              <strong>Category:</strong> {data.item.category}
            </p>
          )}
          {data.item.condition && (
            <p>
              <strong>Condition:</strong> {data.item.condition}
            </p>
          )}
        </div>
      </div>

      <Form method="post" className="space-y-6">
        <div>
          <label
            htmlFor="requestNote"
            className="block text-sm font-medium text-gray-700"
          >
            Message to Owner (Optional)
          </label>
          <div className="mt-1">
            <textarea
              ref={noteRef}
              id="requestNote"
              name="requestNote"
              rows={4}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
              placeholder="Let the owner know when you need it, how long you'll keep it, or any other relevant information..."
            />
          </div>
          <p className="mt-1 text-sm text-gray-500">
            This message will be sent to the item owner along with your request.
          </p>
        </div>

        <div>
          <label
            htmlFor="dueDate"
            className="block text-sm font-medium text-gray-700"
          >
            Suggested return date (optional)
          </label>
          <div className="mt-1">
            <input
              id="dueDate"
              name="dueDate"
              type="date"
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
              aria-invalid={dueDateError ? true : undefined}
              aria-describedby={dueDateError ? "dueDate-error" : "dueDate-help"}
            />
          </div>
          {dueDateError ? (
            <p className="mt-1 text-sm text-danger-700" id="dueDate-error">
              {dueDateError}
            </p>
          ) : (
            <p className="mt-1 text-sm text-gray-500" id="dueDate-help">
              A suggestion only — owners can change this when they approve, and
              it is not enforced.
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:justify-end gap-3">
          <Link
            to={`/communities/${data.communityId}/items/${data.item.id}`}
            className="w-full sm:w-auto rounded-md border border-gray-300 bg-white px-6 py-3 text-base font-medium text-gray-700 hover:bg-gray-50 text-center min-h-[44px] flex items-center justify-center sm:inline-flex"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={isSubmitting}
            className={submitButtonClassName(
              "w-full sm:w-auto rounded-md bg-success-500 px-6 py-3 text-base font-medium text-white hover:bg-success-700 min-h-[44px]"
            )}
          >
            {isSubmitting ? "Sending…" : "Send Request"}
          </button>
        </div>
      </Form>

      <div className="mt-8 rounded-lg border border-primary-200 bg-primary-50 p-4">
        <h4 className="text-sm font-medium text-primary-800">
          What happens next?
        </h4>
        <ul className="mt-2 text-sm text-primary-700 space-y-1">
          <li>• The item owner will receive your request</li>
          <li>
            • Requests are first come, first served, so anyone ahead of you is
            answered first
          </li>
          <li>• They can approve or decline your request</li>
          <li>• You'll be notified of their decision</li>
          <li>• If approved, you can arrange pickup with the owner</li>
        </ul>
      </div>
    </div>
  );
}
