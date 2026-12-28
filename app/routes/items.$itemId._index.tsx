import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
} from "@remix-run/react";

import {
  clearItemManualCheckout,
  getItem,
  LendingBlockedError,
  markItemManuallyCheckedOut,
  markLendingRequestBorrowed,
  notifyLendingRequestStatusChange,
  notifyNextInQueue,
  setItemOwnerUnavailable,
  updateLendingRequestForItemOwner,
} from "~/models/item.server";
import type { LendingStatus } from "~/models/item.server";
import ItemPhoto from "~/components/ItemPhoto";
import TagPills from "~/components/TagPills";
import ToggleSwitch from "~/components/ToggleSwitch";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { formatLendingRequestDateTime } from "~/utils";
import { errorFlash, successFlash } from "~/utils/flash";
import {
  isNavigationSubmittingFields,
  submitButtonClassName,
} from "~/utils/form-submission";
import {
  formatDueDate,
  formatDueDateInputValue,
  getItemLendingDisplay,
  getPendingRequestsOldestFirst,
  getQueueBlockedReason,
  HOLDER_LENDING_STATUSES,
  isLendingRequestOverdue,
  itemLendingBadgeClassName,
  lendingRequestStatusConfirmation,
  ownerHoldConfirmation,
  parseOptionalDueDate,
} from "~/utils/lending-request";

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

  const now = new Date();
  const itemWithOverdue = {
    ...item,
    lendingRequests: item.lendingRequests.map((lendingRequest) => ({
      ...lendingRequest,
      isOverdue: isLendingRequestOverdue(lendingRequest, now),
    })),
  };

  return json({ item: itemWithOverdue });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const itemId = params.itemId;

  if (!itemId) {
    throw new Response("Item not found", { status: 404 });
  }

  const formData = await request.formData();
  const requestId = formData.get("requestId");
  const intent = formData.get("intent");
  const status = formData.get("status");
  const responseNote = formData.get("responseNote");

  const handleModelError = async (error: Error) => {
    if (error instanceof LendingBlockedError) {
      throw await redirectWithFlash(
        request,
        `/items/${itemId}`,
        errorFlash(error.message)
      );
    }
    if (error.message === "Unauthorized") {
      throw new Response("Unauthorized", { status: 403 });
    }
    if (error.message === "Item not found") {
      throw new Response("Item not found", { status: 404 });
    }
    throw new Response(error.message, { status: 400 });
  };

  if (intent === "manual-checkout") {
    const checkedOutTo = formData.get("checkedOutTo");
    if (typeof checkedOutTo !== "string") {
      return json(
        { errors: { checkedOutTo: "Enter who has this item." } },
        { status: 400 }
      );
    }

    const item = await markItemManuallyCheckedOut({
      userId,
      itemId,
      checkedOutTo,
    }).catch((error: Error) => {
      if (error.message === "Enter who has this item") {
        return null;
      }
      return handleModelError(error);
    });

    if (!item) {
      return json(
        { errors: { checkedOutTo: "Enter who has this item." } },
        { status: 400 }
      );
    }

    return redirectWithFlash(
      request,
      `/items/${itemId}`,
      successFlash(
        `${item.name} is now marked as checked out to ${item.checkedOutTo}.`
      )
    );
  }

  if (intent === "clear-manual-checkout") {
    const item = await clearItemManualCheckout({
      userId,
      itemId,
    }).catch(handleModelError);

    await notifyNextInQueue({ itemId, ownerLink: `/items/${itemId}` });

    return redirectWithFlash(
      request,
      `/items/${itemId}`,
      successFlash(
        `${item.name} is marked as returned from ${item.checkedOutTo}.`
      )
    );
  }

  if (intent === "set-owner-unavailable") {
    const ownerUnavailable = formData.get("ownerUnavailable") === "true";
    const hold = await setItemOwnerUnavailable({
      userId,
      itemId,
      ownerUnavailable,
    }).catch(handleModelError);

    if (hold.lifted) {
      await notifyNextInQueue({ itemId, ownerLink: `/items/${itemId}` });
    }

    return redirectWithFlash(
      request,
      `/items/${itemId}`,
      successFlash(
        ownerHoldConfirmation({
          ownerUnavailable,
          hasHolder: hold.hasHolder,
          itemName: hold.name,
        })
      )
    );
  }

  if (typeof requestId !== "string") {
    throw new Response("Invalid request", { status: 400 });
  }

  if (intent === "mark-borrowed") {
    const lendingRequest = await markLendingRequestBorrowed({
      userId,
      requestId,
      itemId,
    }).catch(handleModelError);

    await notifyLendingRequestStatusChange({
      lendingRequest,
      status: "BORROWED",
      ownerLink: `/items/${itemId}`,
    });

    return redirect(`/items/${itemId}`);
  }

  if (typeof status !== "string") {
    throw new Response("Invalid request", { status: 400 });
  }

  let dueDate: Date | null | undefined;
  if (status === "APPROVED") {
    const parsedDueDate = parseOptionalDueDate(formData.get("dueDate"));
    if (parsedDueDate === "invalid") {
      return json(
        { errors: { dueDate: "Enter a valid suggested return date." } },
        { status: 400 }
      );
    }
    dueDate = parsedDueDate;
  }

  const lendingRequest = await updateLendingRequestForItemOwner({
    userId,
    itemId,
    requestId,
    status: status as LendingStatus,
    responseNote: typeof responseNote === "string" ? responseNote : undefined,
    dueDate,
  }).catch(handleModelError);

  await notifyLendingRequestStatusChange({
    lendingRequest,
    status: status as LendingStatus,
    ownerLink: `/items/${itemId}`,
  });

  return redirectWithFlash(
    request,
    `/items/${itemId}`,
    successFlash(
      lendingRequestStatusConfirmation({
        status: status as LendingStatus,
        previousStatus: lendingRequest.status,
        requesterName:
          lendingRequest.requester.name || lendingRequest.requester.email,
        itemName: lendingRequest.item.name,
      })
    )
  );
};

function DueDateText({
  request,
}: {
  request: { status: string; dueDate: string | null; isOverdue: boolean };
}) {
  if (!request.dueDate) {
    return null;
  }

  return (
    <p className="mt-1 text-xs text-gray-600">
      {request.status === "BORROWED" ? "Due back" : "Suggested return"}{" "}
      {formatDueDate(request.dueDate)}
      {request.isOverdue ? (
        <span className="ml-2 inline-flex rounded-full bg-danger-100 px-2 py-0.5 text-xs font-medium text-danger-800">
          Overdue
        </span>
      ) : null}
    </p>
  );
}

export default function ItemDetailPage() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const actionData = useActionData<typeof action>();
  const actionErrors =
    actionData && "errors" in actionData ? actionData.errors : undefined;
  const dueDateError =
    actionErrors && "dueDate" in actionErrors
      ? actionErrors.dueDate
      : undefined;
  const checkedOutToError =
    actionErrors && "checkedOutTo" in actionErrors
      ? actionErrors.checkedOutTo
      : undefined;

  const lendingDisplay = getItemLendingDisplay(
    data.item.lendingRequests,
    data.item.isAvailable,
    data.item.checkedOutTo,
    data.item.ownerUnavailable
  );
  const borrowedRequest = data.item.lendingRequests.find(
    (request) => request.status === "BORROWED"
  );
  const approvedRequests = data.item.lendingRequests.filter(
    (request) => request.status === "APPROVED"
  );
  const pendingRequests = getPendingRequestsOldestFirst(
    data.item.lendingRequests
  );
  const historyRequests = data.item.lendingRequests.filter(
    (request) =>
      request.status === "RETURNED" ||
      request.status === "REJECTED" ||
      request.status === "CANCELLED"
  );
  const hasManualCheckout = Boolean(data.item.checkedOutTo?.trim());
  const hasHolder =
    hasManualCheckout ||
    data.item.lendingRequests.some((request) =>
      HOLDER_LENDING_STATUSES.includes(
        request.status as (typeof HOLDER_LENDING_STATUSES)[number]
      )
    );
  const queueBlockedReason = getQueueBlockedReason({
    hasHolder,
    ownerUnavailable: data.item.ownerUnavailable,
  });

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold">{data.item.name}</h2>
          <p className="text-gray-600">
            by {data.item.owner.name || data.item.owner.email}
          </p>
        </div>
        <div>
          <Link
            to={`/items/${data.item.id}/edit`}
            className="rounded-md bg-gray-500 px-4 py-2 text-white hover:bg-gray-600"
          >
            Edit
          </Link>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <ItemPhoto
            itemId={data.item.id}
            photoKey={data.item.photoKey}
            photoUrl={data.item.photoUrl}
            alt={data.item.name}
            className="h-64 w-full rounded-lg border border-gray-200 object-cover"
          />

          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <h3 className="text-lg font-semibold mb-4">Item Details</h3>

            {data.item.description && (
              <div className="mb-4">
                <h4 className="text-sm font-medium text-gray-700">
                  Description
                </h4>
                <p className="mt-1 text-gray-900">{data.item.description}</p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              {data.item.category && (
                <div>
                  <h4 className="text-sm font-medium text-gray-700">
                    Category
                  </h4>
                  <p className="mt-1 text-gray-900">{data.item.category}</p>
                </div>
              )}
              {data.item.condition && (
                <div>
                  <h4 className="text-sm font-medium text-gray-700">
                    Condition
                  </h4>
                  <p className="mt-1 text-gray-900">{data.item.condition}</p>
                </div>
              )}
            </div>

            <TagPills
              tags={data.item.itemTags.map((itemTag) => itemTag.tag)}
              linkable
              size="md"
              className="mt-4"
            />

            <div className="mt-4">
              <h4 className="text-sm font-medium text-gray-700">Status</h4>
              <span
                className={`mt-1 inline-flex rounded-full px-2 py-1 text-xs font-medium ${itemLendingBadgeClassName(
                  lendingDisplay.tone
                )}`}
              >
                {lendingDisplay.label}
              </span>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <Form
              method="post"
              action="?index"
              className="flex items-center justify-between gap-3"
            >
              <input
                type="hidden"
                name="intent"
                value="set-owner-unavailable"
              />
              <input
                type="hidden"
                name="ownerUnavailable"
                value={data.item.ownerUnavailable ? "false" : "true"}
              />
              <h3 className="text-lg font-semibold">
                Not lending this right now
              </h3>
              <ToggleSwitch
                type="submit"
                checked={data.item.ownerUnavailable}
                label="Not lending this right now"
                disabled={isNavigationSubmittingFields(navigation, {
                  intent: "set-owner-unavailable",
                })}
              />
            </Form>
            <p className="mt-2 text-sm text-gray-600">
              {data.item.ownerUnavailable
                ? "Nobody can request or be approved for this item until you turn this off."
                : "Turn this on to stop new requests and approvals, for example while the item is being repaired."}
              {hasHolder
                ? " The current loan isn't affected; this takes effect once it ends."
                : null}
              {pendingRequests.length > 0
                ? " Anyone already waiting keeps their place in line."
                : null}
            </p>
          </div>

          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <h3 className="text-lg font-semibold mb-4">Manual checkout</h3>
            <p className="mb-4 text-sm text-gray-600">
              Track this item with someone who isn&apos;t on ShareStuff — just
              enter their name.
            </p>

            {hasManualCheckout ? (
              <div className="rounded-md border border-primary-200 bg-primary-50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-primary-900">
                      Checked out to {data.item.checkedOutTo}
                    </p>
                    {data.item.checkedOutAt ? (
                      <p className="text-xs text-primary-700">
                        Since{" "}
                        {formatLendingRequestDateTime(data.item.checkedOutAt)}
                      </p>
                    ) : null}
                  </div>
                  <Form method="post" action="?index" className="shrink-0">
                    <input
                      type="hidden"
                      name="intent"
                      value="clear-manual-checkout"
                    />
                    <button
                      type="submit"
                      disabled={isNavigationSubmittingFields(navigation, {
                        intent: "clear-manual-checkout",
                      })}
                      className={submitButtonClassName(
                        "rounded-md bg-success-500 px-3 py-2 text-sm text-white hover:bg-success-700"
                      )}
                      onClick={(event) => {
                        if (
                          !confirm(
                            `Mark "${data.item.name}" as returned from ${data.item.checkedOutTo}?`
                          )
                        ) {
                          event.preventDefault();
                        }
                      }}
                    >
                      {isNavigationSubmittingFields(navigation, {
                        intent: "clear-manual-checkout",
                      })
                        ? "Saving…"
                        : "Mark as Returned"}
                    </button>
                  </Form>
                </div>
              </div>
            ) : borrowedRequest || approvedRequests.length > 0 ? (
              <p className="text-sm text-gray-500">
                Manual checkout is unavailable while a ShareStuff request is
                ready for pickup or borrowed.
              </p>
            ) : (
              <Form method="post" action="?index" className="space-y-3">
                <input type="hidden" name="intent" value="manual-checkout" />
                <div>
                  <label
                    htmlFor="checkedOutTo"
                    className="block text-sm font-medium text-gray-700"
                  >
                    Who has it?
                  </label>
                  <input
                    id="checkedOutTo"
                    name="checkedOutTo"
                    type="text"
                    required
                    maxLength={100}
                    placeholder="e.g. Alex next door"
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    aria-invalid={checkedOutToError ? true : undefined}
                    aria-describedby={
                      checkedOutToError ? "checkedOutTo-error" : undefined
                    }
                  />
                  {checkedOutToError ? (
                    <p
                      className="mt-1 text-sm text-danger-700"
                      id="checkedOutTo-error"
                    >
                      {checkedOutToError}
                    </p>
                  ) : null}
                </div>
                <button
                  type="submit"
                  disabled={isNavigationSubmittingFields(navigation, {
                    intent: "manual-checkout",
                  })}
                  className={submitButtonClassName(
                    "rounded-md bg-primary-600 px-3 py-2 text-sm text-white hover:bg-primary-700"
                  )}
                >
                  {isNavigationSubmittingFields(navigation, {
                    intent: "manual-checkout",
                  })
                    ? "Saving…"
                    : "Mark as checked out"}
                </button>
              </Form>
            )}
          </div>

          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <h3 className="text-lg font-semibold mb-4">Lending Requests</h3>

            {dueDateError ? (
              <p className="mb-4 text-sm text-danger-700">{dueDateError}</p>
            ) : null}

            {data.item.lendingRequests.length === 0 ? (
              <p className="text-gray-500">No requests yet.</p>
            ) : (
              <div className="space-y-4">
                {borrowedRequest && (
                  <div className="rounded-md border border-primary-200 bg-primary-50 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-primary-900">
                          Currently borrowed by{" "}
                          {borrowedRequest.requester.name ||
                            borrowedRequest.requester.email}
                        </p>
                        {borrowedRequest.borrowedAt ? (
                          <p className="text-xs text-primary-700">
                            Borrowed on{" "}
                            {formatLendingRequestDateTime(
                              borrowedRequest.borrowedAt
                            )}
                          </p>
                        ) : null}
                        <DueDateText request={borrowedRequest} />
                        {borrowedRequest.requestNote && (
                          <p className="mt-2 text-sm text-primary-800">
                            {borrowedRequest.requestNote}
                          </p>
                        )}
                      </div>
                      <Form method="post" action="?index" className="shrink-0">
                        <input
                          type="hidden"
                          name="requestId"
                          value={borrowedRequest.id}
                        />
                        <input type="hidden" name="status" value="RETURNED" />
                        <button
                          type="submit"
                          disabled={isNavigationSubmittingFields(navigation, {
                            requestId: borrowedRequest.id,
                            status: "RETURNED",
                          })}
                          className={submitButtonClassName(
                            "rounded-md bg-success-500 px-3 py-2 text-sm text-white hover:bg-success-700"
                          )}
                          onClick={(event) => {
                            if (
                              !confirm(
                                `Mark "${data.item.name}" as returned from ${
                                  borrowedRequest.requester.name ||
                                  borrowedRequest.requester.email
                                }?`
                              )
                            ) {
                              event.preventDefault();
                            }
                          }}
                        >
                          {isNavigationSubmittingFields(navigation, {
                            requestId: borrowedRequest.id,
                            status: "RETURNED",
                          })
                            ? "Saving…"
                            : "Mark as Returned"}
                        </button>
                      </Form>
                    </div>
                  </div>
                )}

                {approvedRequests.length > 0 && (
                  <div>
                    <h4 className="text-sm font-medium text-gray-700 mb-2">
                      Ready for pickup
                    </h4>
                    <div className="space-y-3">
                      {approvedRequests.map((request) => (
                        <div
                          key={request.id}
                          className="rounded-md border border-success-200 bg-success-50 p-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-sm font-medium">
                                {request.requester.name ||
                                  request.requester.email}
                              </p>
                              <DueDateText request={request} />
                              {request.requestNote && (
                                <p className="mt-2 text-sm text-gray-600">
                                  {request.requestNote}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 flex-col items-stretch gap-2">
                              <Form method="post" action="?index">
                                <input
                                  type="hidden"
                                  name="requestId"
                                  value={request.id}
                                />
                                <input
                                  type="hidden"
                                  name="intent"
                                  value="mark-borrowed"
                                />
                                <button
                                  type="submit"
                                  disabled={isNavigationSubmittingFields(
                                    navigation,
                                    {
                                      requestId: request.id,
                                      intent: "mark-borrowed",
                                    }
                                  )}
                                  className={submitButtonClassName(
                                    "w-full rounded-md bg-primary-600 px-3 py-2 text-sm text-white hover:bg-primary-700"
                                  )}
                                >
                                  {isNavigationSubmittingFields(navigation, {
                                    requestId: request.id,
                                    intent: "mark-borrowed",
                                  })
                                    ? "Saving…"
                                    : "Mark as Borrowed"}
                                </button>
                              </Form>
                              <Form method="post" action="?index">
                                <input type="hidden" name="requestId" value={request.id} />
                                <input type="hidden" name="status" value="REJECTED" />
                                <button
                                  type="submit"
                                  disabled={isNavigationSubmittingFields(navigation, {
                                    requestId: request.id,
                                    status: "REJECTED",
                                  })}
                                  className={submitButtonClassName(
                                    "w-full rounded-md bg-danger-500 px-3 py-2 text-sm text-white hover:bg-danger-700"
                                  )}
                                  onClick={(event) => {
                                    if (
                                      !confirm(
                                        `Withdraw your approval for ${
                                          request.requester.name || request.requester.email
                                        }?`
                                      )
                                    ) {
                                      event.preventDefault();
                                    }
                                  }}
                                >
                                  {isNavigationSubmittingFields(navigation, {
                                    requestId: request.id,
                                    status: "REJECTED",
                                  })
                                    ? "Withdrawing…"
                                    : "Withdraw approval"}
                                </button>
                              </Form>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {pendingRequests.length > 0 && (
                  <div>
                    <h4 className="text-sm font-medium text-gray-700 mb-2">
                      Queue ({pendingRequests.length})
                    </h4>
                    <p className="mb-2 text-xs text-gray-600">
                      {queueBlockedReason ??
                        "First come, first served. To skip someone, reject their request."}
                    </p>
                    <div className="space-y-3">
                      {pendingRequests.map((request, index) => (
                        <div
                          key={request.id}
                          className="rounded-md border border-warning-200 bg-warning-50 p-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-sm font-medium">
                                #{index + 1}{" "}
                                {request.requester.name ||
                                  request.requester.email}
                              </p>
                              <p className="text-xs text-gray-500">
                                Requested{" "}
                                {formatLendingRequestDateTime(
                                  request.createdAt
                                )}
                              </p>
                              <DueDateText request={request} />
                              {request.requestNote && (
                                <p className="mt-2 text-sm text-gray-600">
                                  {request.requestNote}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 flex-col items-stretch gap-2">
                              <Form method="post" action="?index" className="space-y-2">
                                <input
                                  type="hidden"
                                  name="requestId"
                                  value={request.id}
                                />
                                <input
                                  type="hidden"
                                  name="status"
                                  value="APPROVED"
                                />
                                <label
                                  htmlFor={`dueDate-${request.id}`}
                                  className="block text-xs font-medium text-gray-700"
                                >
                                  Suggested return date (optional)
                                </label>
                                <input
                                  id={`dueDate-${request.id}`}
                                  type="date"
                                  name="dueDate"
                                  defaultValue={formatDueDateInputValue(
                                    request.dueDate
                                  )}
                                  className="w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                                />
                                <button
                                  type="submit"
                                  disabled={
                                    queueBlockedReason !== null ||
                                    index > 0 ||
                                    isNavigationSubmittingFields(navigation, {
                                      requestId: request.id,
                                      status: "APPROVED",
                                    })
                                  }
                                  className={submitButtonClassName(
                                    "w-full rounded-md bg-success-500 px-3 py-2 text-sm text-white hover:bg-success-700"
                                  )}
                                >
                                  {isNavigationSubmittingFields(navigation, {
                                    requestId: request.id,
                                    status: "APPROVED",
                                  })
                                    ? "Approving…"
                                    : "Approve"}
                                </button>
                                {index > 0 ? (
                                  <p className="text-xs text-gray-600">
                                    Approve or decline #1 first
                                  </p>
                                ) : null}
                              </Form>
                              <Form method="post" action="?index" className="space-y-2">
                                <input
                                  type="hidden"
                                  name="requestId"
                                  value={request.id}
                                />
                                <input
                                  type="hidden"
                                  name="status"
                                  value="REJECTED"
                                />
                                <label
                                  htmlFor={`responseNote-${request.id}`}
                                  className="block text-xs font-medium text-gray-700"
                                >
                                  Note to borrower if rejecting (optional)
                                </label>
                                <input
                                  id={`responseNote-${request.id}`}
                                  type="text"
                                  name="responseNote"
                                  maxLength={500}
                                  className="w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                                />
                                <button
                                  type="submit"
                                  disabled={isNavigationSubmittingFields(
                                    navigation,
                                    {
                                      requestId: request.id,
                                      status: "REJECTED",
                                    }
                                  )}
                                  className={submitButtonClassName(
                                    "w-full rounded-md bg-danger-500 px-3 py-2 text-sm text-white hover:bg-danger-700"
                                  )}
                                  onClick={(event) => {
                                    if (
                                      !confirm(
                                        `Reject the request from ${
                                          request.requester.name ||
                                          request.requester.email
                                        }?`
                                      )
                                    ) {
                                      event.preventDefault();
                                    }
                                  }}
                                >
                                  {isNavigationSubmittingFields(navigation, {
                                    requestId: request.id,
                                    status: "REJECTED",
                                  })
                                    ? "Declining…"
                                    : "Reject"}
                                </button>
                              </Form>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {historyRequests.length > 0 && (
                  <div className="space-y-3">
                    {historyRequests.map((request) => (
                      <div
                        key={request.id}
                        className="rounded-md border border-gray-200 p-3"
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-sm font-medium">
                              {request.requester.name ||
                                request.requester.email}
                            </p>
                            <p className="text-xs text-gray-500">
                              {request.status === "RETURNED"
                                ? request.returnedAt
                                  ? `Returned on ${formatLendingRequestDateTime(
                                      request.returnedAt
                                    )}`
                                  : "Returned"
                                : request.status === "CANCELLED"
                                ? "Cancelled"
                                : "Rejected"}
                            </p>
                            <DueDateText request={request} />
                          </div>
                          <span
                            className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                              request.status === "RETURNED"
                                ? "bg-success-100 text-success-800"
                                : request.status === "CANCELLED"
                                ? "bg-gray-100 text-gray-800"
                                : "bg-gray-100 text-gray-800"
                            }`}
                          >
                            {request.status}
                          </span>
                        </div>
                        {request.requestNote && (
                          <p className="mt-2 text-sm text-gray-600">
                            {request.requestNote}
                          </p>
                        )}
                        {request.responseNote && (
                          <p className="mt-2 text-sm text-gray-600">
                            <strong>Your response:</strong>{" "}
                            {request.responseNote}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
