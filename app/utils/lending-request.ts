export type LendingStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "BORROWED"
  | "RETURNED"
  | "CANCELLED";

/** Statuses that mean the borrower still has a stake in this item. */
export const ACTIVE_BORROWER_REQUEST_STATUSES: LendingStatus[] = [
  "PENDING",
  "APPROVED",
  "BORROWED",
];

/** Statuses that keep the item off the "Available" shelf. */
export const UNAVAILABLE_LENDING_STATUSES: LendingStatus[] = [
  "PENDING",
  "APPROVED",
  "BORROWED",
];

/** At most one of these may exist per item at a time. */
export const HOLDER_LENDING_STATUSES: LendingStatus[] = [
  "APPROVED",
  "BORROWED",
];

export type ItemLendingDisplay = {
  label: string;
  tone: "available" | "queued" | "ready" | "borrowed" | "held";
  pendingCount: number;
};

export function getActiveBorrowerRequestForUser<
  T extends { requesterId: string; status: string },
>(lendingRequests: T[], userId: string) {
  return lendingRequests.find(
    (request) =>
      request.requesterId === userId &&
      ACTIVE_BORROWER_REQUEST_STATUSES.includes(
        request.status as LendingStatus
      )
  );
}

export function lendingRequestStatusConfirmation({
  status,
  previousStatus,
  requesterName,
  itemName,
}: {
  status: LendingStatus;
  previousStatus?: string;
  requesterName: string;
  itemName: string;
}) {
  switch (status) {
    case "APPROVED":
      return `Approved ${requesterName}'s request. They've been notified that ${itemName} is ready to collect.`;
    case "REJECTED":
      if (previousStatus === "APPROVED") {
        return `Withdrew your approval of ${requesterName}'s request for ${itemName}.`;
      }
      return `Declined ${requesterName}'s request for ${itemName}.`;
    case "BORROWED":
      return `${itemName} is now marked as borrowed by ${requesterName}.`;
    case "RETURNED":
      return `${itemName} is marked as returned. Thanks for keeping it up to date.`;
    default:
      return `Updated ${requesterName}'s request for ${itemName}.`;
  }
}

/**
 * The queue, first in line first. Requests made at the same moment are ordered
 * by id, matching the order `updateLendingRequestStatus` enforces.
 */
export function getPendingRequestsOldestFirst<
  T extends { id?: string; status: string; createdAt: Date | string },
>(lendingRequests: T[]) {
  return lendingRequests
    .filter((request) => request.status === "PENDING")
    .sort(
      (left, right) =>
        new Date(left.createdAt).getTime() -
          new Date(right.createdAt).getTime() ||
        compareIds(left.id, right.id)
    );
}

function compareIds(left = "", right = "") {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Why nobody in the queue can be approved right now, or null when the first in
 * line can be.
 */
export function getQueueBlockedReason({
  hasHolder,
  ownerUnavailable,
}: {
  hasHolder: boolean;
  ownerUnavailable: boolean;
}) {
  if (hasHolder) {
    return "Approve is unavailable while this item is checked out, ready for pickup, or borrowed. Mark it returned, or withdraw the approval, first.";
  }

  if (ownerUnavailable) {
    return "You're not lending this item right now, so nobody can be approved. Turn off \"Not lending this right now\" on the item page first.";
  }

  return null;
}

export function ownerHoldConfirmation({
  ownerUnavailable,
  hasHolder,
  itemName,
}: {
  ownerUnavailable: boolean;
  hasHolder: boolean;
  itemName: string;
}) {
  if (!ownerUnavailable) {
    return `You're lending ${itemName} again.`;
  }

  return hasHolder
    ? `You won't lend ${itemName} again after the current loan ends.`
    : `${itemName} is off the shelf. Nobody can borrow it until you turn lending back on.`;
}

export function getQueuePositionForUser<
  T extends { requesterId: string; status: string; createdAt: Date | string },
>(lendingRequests: T[], userId: string) {
  const pending = getPendingRequestsOldestFirst(lendingRequests);
  const index = pending.findIndex((request) => request.requesterId === userId);
  if (index < 0) {
    return null;
  }

  return {
    position: index + 1,
    total: pending.length,
  };
}

export function getItemLendingDisplay(
  lendingRequests: Array<{ status: string }>,
  isAvailable = true,
  checkedOutTo?: string | null,
  ownerUnavailable = false
): ItemLendingDisplay {
  const pendingCount = lendingRequests.filter(
    (request) => request.status === "PENDING"
  ).length;
  const hasBorrowed = lendingRequests.some(
    (request) => request.status === "BORROWED"
  );
  const hasApproved = lendingRequests.some(
    (request) => request.status === "APPROVED"
  );
  const hasManualCheckout = Boolean(checkedOutTo?.trim());

  if (hasBorrowed) {
    return { label: "Borrowed", tone: "borrowed", pendingCount };
  }

  if (hasManualCheckout) {
    return { label: "Checked out", tone: "borrowed", pendingCount };
  }

  if (hasApproved) {
    return { label: "Ready for pickup", tone: "ready", pendingCount };
  }

  if (ownerUnavailable) {
    return { label: "Not available right now", tone: "held", pendingCount };
  }

  if (pendingCount > 0) {
    return {
      label: pendingCount === 1 ? "1 in queue" : `${pendingCount} in queue`,
      tone: "queued",
      pendingCount,
    };
  }

  if (!isAvailable) {
    return { label: "Unavailable", tone: "borrowed", pendingCount: 0 };
  }

  return { label: "Available", tone: "available", pendingCount: 0 };
}

export function itemLendingBadgeClassName(tone: ItemLendingDisplay["tone"]) {
  switch (tone) {
    case "available":
      return "bg-success-100 text-success-800";
    case "queued":
      return "bg-warning-100 text-warning-800";
    case "ready":
      return "bg-primary-100 text-primary-800";
    case "borrowed":
      return "bg-danger-100 text-danger-800";
    case "held":
      return "bg-neutral-200 text-neutral-800";
  }
}

export function getBorrowerRequestStatusLabel(status: string) {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "APPROVED":
      return "Ready for pickup";
    case "BORROWED":
      return "Borrowing";
    case "CANCELLED":
      return "Cancelled";
    case "RETURNED":
      return "Returned";
    case "REJECTED":
      return "Declined";
    default:
      return "Requested";
  }
}

export function parseOptionalDueDate(
  value: FormDataEntryValue | null | undefined
): Date | null | "invalid" {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value !== "string") {
    return "invalid";
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return "invalid";
  }

  const date = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return "invalid";
  }

  return date;
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/**
 * Due dates are calendar days stored at noon UTC. A borrowed item only counts
 * as overdue once that day has ended in every time zone, i.e. at noon UTC the
 * next day. Call this on the server so the client renders the same answer.
 */
export function isLendingRequestOverdue(
  request: { status: string; dueDate: Date | string | null },
  now: Date = new Date()
) {
  return (
    request.status === "BORROWED" &&
    request.dueDate !== null &&
    now.getTime() >= new Date(request.dueDate).getTime() + DAY_IN_MS
  );
}

/** Fixed locale and time zone so server and client render the same text. */
export function formatDueDate(date: Date | string) {
  return new Date(date).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatDueDateInputValue(date: Date | string | null | undefined) {
  if (!date) {
    return "";
  }

  return new Date(date).toISOString().slice(0, 10);
}
