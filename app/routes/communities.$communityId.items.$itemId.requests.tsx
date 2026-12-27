import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
} from "@remix-run/react";

import {
  getItem,
  LendingBlockedError,
  notifyLendingRequestStatusChange,
  updateLendingRequestForItemOwner,
} from "~/models/item.server";
import type { LendingStatus } from "~/models/item.server";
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
  getPendingRequestsOldestFirst,
  getQueueBlockedReason,
  HOLDER_LENDING_STATUSES,
  isLendingRequestOverdue,
  lendingRequestStatusConfirmation,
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

  // Only the item owner can view requests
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

  return json({ item: itemWithOverdue, communityId: params.communityId });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const itemId = params.itemId;

  if (!itemId) {
    throw new Response("Item not found", { status: 404 });
  }

  const formData = await request.formData();
  const requestId = formData.get("requestId");
  const status = formData.get("status");
  const responseNote = formData.get("responseNote");

  if (typeof requestId !== "string" || typeof status !== "string") {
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
  }).catch(async (error: Error) => {
    if (error instanceof LendingBlockedError) {
      throw await redirectWithFlash(
        request,
        `/communities/${params.communityId}/items/${itemId}/requests`,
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
  });

  const communityId = params.communityId;
  await notifyLendingRequestStatusChange({
    lendingRequest,
    status: status as LendingStatus,
    ownerLink: `/communities/${communityId}/items/${itemId}/requests`,
  });

  return redirectWithFlash(
    request,
    `/communities/${params.communityId}/items/${itemId}/requests`,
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
    <p className="mt-1 text-sm text-gray-600">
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

export default function ItemRequestsPage() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const actionData = useActionData<typeof action>();
  const dueDateError =
    actionData && "errors" in actionData ? actionData.errors.dueDate : undefined;

  const pendingRequests = getPendingRequestsOldestFirst(
    data.item.lendingRequests
  );
  const approvedRequests = data.item.lendingRequests.filter(
    (request) => request.status === "APPROVED"
  );
  const borrowedRequests = data.item.lendingRequests.filter(
    (request) => request.status === "BORROWED"
  );
  const completedRequests = data.item.lendingRequests.filter(
    (request) =>
      request.status === "RETURNED" ||
      request.status === "REJECTED" ||
      request.status === "CANCELLED"
  );
  const hasHolder =
    Boolean(data.item.checkedOutTo?.trim()) ||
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
      <div className="mb-6">
        <h2 className="text-xl sm:text-2xl font-bold">Lending Requests</h2>
        <p className="mt-2 text-gray-600">
          Manage requests for "{data.item.name}"
        </p>
      </div>

      {dueDateError ? (
        <p className="mb-4 text-sm text-danger-700">{dueDateError}</p>
      ) : null}

      {/* Pending Requests */}
      {pendingRequests.length > 0 && (
        <div className="mb-8">
          <h3 className="text-lg font-semibold mb-4">Pending Requests</h3>
          <p className="mb-4 text-sm text-gray-600">
            {queueBlockedReason ??
              "First come, first served. To skip someone, reject their request."}
            {data.item.ownerUnavailable ? (
              <>
                {" "}
                <Link
                  to={`/items/${data.item.id}`}
                  className="font-medium text-primary-600 hover:text-primary-800"
                >
                  Manage item
                </Link>
              </>
            ) : null}
          </p>
          <div className="space-y-4">
            {pendingRequests.map((request, index) => (
              <div
                key={request.id}
                className="rounded-lg border border-warning-200 bg-warning-50 p-6"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <h4 className="font-semibold">
                      #{index + 1}{" "}
                      {request.requester.name || request.requester.email}
                    </h4>
                    <p className="text-sm text-gray-600">
                      Requested on{" "}
                      {formatLendingRequestDateTime(request.createdAt)}
                    </p>
                    <DueDateText request={request} />
                    {request.requestNote && (
                      <p className="mt-2 text-sm text-gray-700">
                        "{request.requestNote}"
                      </p>
                    )}
                  </div>
                  <div className="ml-4 flex flex-col items-end gap-3">
                    <Form method="post" className="space-y-2">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <input type="hidden" name="status" value="APPROVED" />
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
                        defaultValue={formatDueDateInputValue(request.dueDate)}
                        className="w-full rounded-md border border-gray-300 px-2 py-1 text-sm"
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
                          "w-full rounded-md bg-success-500 px-4 py-2 text-sm text-white hover:bg-success-700"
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
                    <Form method="post" className="space-y-2">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <input type="hidden" name="status" value="REJECTED" />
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
                        className="w-full rounded-md border border-gray-300 px-2 py-1 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "REJECTED",
                        })}
                        className={submitButtonClassName(
                          "rounded-md bg-danger-500 px-4 py-2 text-sm text-white hover:bg-danger-700"
                        )}
                        onClick={(e) => {
                          if (
                            !confirm(
                              "Are you sure you want to reject this request?"
                            )
                          ) {
                            e.preventDefault();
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

      {/* Currently Borrowed */}
      {borrowedRequests.length > 0 && (
        <div className="mb-8">
          <h3 className="text-lg font-semibold mb-4">Currently Borrowed</h3>
          <div className="space-y-4">
            {borrowedRequests.map((request) => (
              <div
                key={request.id}
                className="rounded-lg border border-primary-200 bg-primary-50 p-6"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <h4 className="font-semibold">
                      {request.requester.name || request.requester.email}
                    </h4>
                    {request.borrowedAt ? (
                      <p className="text-sm text-gray-600">
                        Borrowed on{" "}
                        {formatLendingRequestDateTime(request.borrowedAt)}
                      </p>
                    ) : null}
                    <DueDateText request={request} />
                    {request.requestNote && (
                      <p className="mt-2 text-sm text-gray-700">
                        "{request.requestNote}"
                      </p>
                    )}
                  </div>
                  <div className="ml-4">
                    <Form method="post" className="inline">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <input type="hidden" name="status" value="RETURNED" />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "RETURNED",
                        })}
                        className={submitButtonClassName(
                          "rounded-md bg-success-500 px-4 py-2 text-sm text-white hover:bg-success-700"
                        )}
                        onClick={(e) => {
                          if (!confirm("Mark this item as returned?")) {
                            e.preventDefault();
                          }
                        }}
                      >
                        {isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "RETURNED",
                        })
                          ? "Saving…"
                          : "Mark as Returned"}
                      </button>
                    </Form>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Approved but not yet borrowed */}
      {approvedRequests.length > 0 && (
        <div className="mb-8">
          <h3 className="text-lg font-semibold mb-4">Ready for Pickup</h3>
          <div className="space-y-4">
            {approvedRequests.map((request) => (
              <div
                key={request.id}
                className="rounded-lg border border-success-200 bg-success-50 p-6"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <h4 className="font-semibold">
                      {request.requester.name || request.requester.email}
                    </h4>
                    <p className="text-sm text-gray-600">Ready for pickup</p>
                    <DueDateText request={request} />
                    {request.requestNote && (
                      <p className="mt-2 text-sm text-gray-700">
                        "{request.requestNote}"
                      </p>
                    )}
                  </div>
                  <div className="ml-4 flex flex-col items-stretch gap-2">
                    <Form method="post">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <input type="hidden" name="status" value="BORROWED" />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "BORROWED",
                        })}
                        className={submitButtonClassName(
                          "w-full rounded-md bg-primary-600 px-4 py-2 text-sm text-white hover:bg-primary-700"
                        )}
                      >
                        {isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "BORROWED",
                        })
                          ? "Saving…"
                          : "Mark as Borrowed"}
                      </button>
                    </Form>
                    <Form method="post">
                      <input type="hidden" name="requestId" value={request.id} />
                      <input type="hidden" name="status" value="REJECTED" />
                      <button
                        type="submit"
                        disabled={isNavigationSubmittingFields(navigation, {
                          requestId: request.id,
                          status: "REJECTED",
                        })}
                        className={submitButtonClassName(
                          "w-full rounded-md bg-danger-500 px-4 py-2 text-sm text-white hover:bg-danger-700"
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

      {/* Completed Requests */}
      {completedRequests.length > 0 && (
        <div className="mb-8">
          <h3 className="text-lg font-semibold mb-4">Completed Requests</h3>
          <div className="space-y-4">
            {completedRequests.map((request) => (
              <div
                key={request.id}
                className="rounded-lg border border-gray-200 bg-gray-50 p-6"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <h4 className="font-semibold">
                      {request.requester.name || request.requester.email}
                    </h4>
                    <p className="text-sm text-gray-600">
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
                    {request.requestNote && (
                      <p className="mt-2 text-sm text-gray-700">
                        "{request.requestNote}"
                      </p>
                    )}
                    {request.responseNote && (
                      <p className="mt-2 text-sm text-gray-700">
                        <strong>Your response:</strong> "{request.responseNote}"
                      </p>
                    )}
                  </div>
                  <span
                    className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                      request.status === "RETURNED"
                        ? "bg-success-100 text-success-800"
                        : request.status === "CANCELLED"
                        ? "bg-gray-100 text-gray-800"
                        : "bg-danger-100 text-danger-800"
                    }`}
                  >
                    {request.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.item.lendingRequests.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-500">
            No lending requests for this item yet.
          </p>
        </div>
      )}

      <div className="mt-8">
        <Link
          to={`/communities/${data.communityId}/items/${data.item.id}`}
          className="rounded-md bg-gray-500 px-4 py-2 text-white hover:bg-gray-600"
        >
          Back to Item
        </Link>
      </div>
    </div>
  );
}
