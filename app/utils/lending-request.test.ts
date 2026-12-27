import { describe, expect, it } from "vitest";

import {
  getActiveBorrowerRequestForUser,
  getBorrowerRequestStatusLabel,
  getItemLendingDisplay,
  getPendingRequestsOldestFirst,
  getQueuePositionForUser,
  formatDueDate,
  isLendingRequestOverdue,
  lendingRequestStatusConfirmation,
  parseOptionalDueDate,
} from "./lending-request";

describe("getActiveBorrowerRequestForUser", () => {
  const requests = [
    { requesterId: "borrower-1", status: "RETURNED" },
    { requesterId: "borrower-1", status: "PENDING" },
    { requesterId: "borrower-2", status: "BORROWED" },
  ];

  it("returns the active request for the matching user", () => {
    expect(getActiveBorrowerRequestForUser(requests, "borrower-1")).toEqual({
      requesterId: "borrower-1",
      status: "PENDING",
    });
  });

  it("ignores returned, rejected, and cancelled requests", () => {
    const inactive = [
      { requesterId: "borrower-1", status: "RETURNED" },
      { requesterId: "borrower-1", status: "REJECTED" },
      { requesterId: "borrower-1", status: "CANCELLED" },
    ];

    expect(getActiveBorrowerRequestForUser(inactive, "borrower-1")).toBeUndefined();
  });

  it("returns undefined when the user has no active request", () => {
    expect(getActiveBorrowerRequestForUser(requests, "borrower-3")).toBeUndefined();
  });
});

describe("getBorrowerRequestStatusLabel", () => {
  it("maps lending statuses to short labels", () => {
    expect(getBorrowerRequestStatusLabel("PENDING")).toBe("Pending");
    expect(getBorrowerRequestStatusLabel("APPROVED")).toBe("Ready for pickup");
    expect(getBorrowerRequestStatusLabel("BORROWED")).toBe("Borrowing");
    expect(getBorrowerRequestStatusLabel("CANCELLED")).toBe("Cancelled");
    expect(getBorrowerRequestStatusLabel("RETURNED")).toBe("Returned");
  });
});

describe("queue helpers", () => {
  const requests = [
    {
      requesterId: "borrower-2",
      status: "PENDING",
      createdAt: "2024-01-03T00:00:00.000Z",
    },
    {
      requesterId: "borrower-1",
      status: "PENDING",
      createdAt: "2024-01-01T00:00:00.000Z",
    },
    {
      requesterId: "borrower-3",
      status: "APPROVED",
      createdAt: "2024-01-02T00:00:00.000Z",
    },
  ];

  it("orders the pending queue oldest first", () => {
    expect(getPendingRequestsOldestFirst(requests).map((r) => r.requesterId)).toEqual([
      "borrower-1",
      "borrower-2",
    ]);
  });

  it("returns a 1-based queue position for the current user", () => {
    expect(getQueuePositionForUser(requests, "borrower-2")).toEqual({
      position: 2,
      total: 2,
    });
  });
});

describe("getItemLendingDisplay", () => {
  it("prefers borrowed over ready-for-pickup and queue labels", () => {
    expect(
      getItemLendingDisplay(
        [{ status: "BORROWED" }, { status: "PENDING" }],
        true
      )
    ).toMatchObject({ label: "Borrowed", tone: "borrowed" });
  });

  it("shows ready for pickup when approved", () => {
    expect(getItemLendingDisplay([{ status: "APPROVED" }], true)).toMatchObject({
      label: "Ready for pickup",
      tone: "ready",
    });
  });

  it("shows queue depth when only pending requests remain", () => {
    expect(
      getItemLendingDisplay([{ status: "PENDING" }, { status: "PENDING" }], true)
    ).toMatchObject({ label: "2 in queue", tone: "queued" });
  });

  it("respects an owner taking the item off the shelf", () => {
    expect(getItemLendingDisplay([], false)).toMatchObject({
      label: "Unavailable",
      tone: "borrowed",
    });
  });

  it("shows checked out when manually lent outside the system", () => {
    expect(
      getItemLendingDisplay([], true, "Alex next door")
    ).toMatchObject({
      label: "Checked out",
      tone: "borrowed",
    });
  });

  it("prefers system borrowed over manual checkout labels", () => {
    expect(
      getItemLendingDisplay([{ status: "BORROWED" }], false, "Alex")
    ).toMatchObject({
      label: "Borrowed",
      tone: "borrowed",
    });
  });
});

describe("parseOptionalDueDate", () => {
  it("accepts blank values as unset", () => {
    expect(parseOptionalDueDate("")).toBeNull();
    expect(parseOptionalDueDate(null)).toBeNull();
  });

  it("parses a calendar date as midday UTC", () => {
    const parsed = parseOptionalDueDate("2026-09-15");
    expect(parsed).toBeInstanceOf(Date);
    expect((parsed as Date).toISOString()).toBe("2026-09-15T12:00:00.000Z");
  });

  it("rejects malformed dates", () => {
    expect(parseOptionalDueDate("15/09/2026")).toBe("invalid");
    expect(parseOptionalDueDate("not-a-date")).toBe("invalid");
  });
});

describe("lendingRequestStatusConfirmation", () => {
  it("describes each owner action in terms of the requester and item", () => {
    expect(
      lendingRequestStatusConfirmation({
        status: "APPROVED",
        requesterName: "Sam",
        itemName: "Cordless Drill",
      })
    ).toMatch(/ready to collect/i);

    expect(
      lendingRequestStatusConfirmation({
        status: "REJECTED",
        requesterName: "Sam",
        itemName: "Cordless Drill",
      })
    ).toMatch(/declined sam's request/i);

    expect(
      lendingRequestStatusConfirmation({
        status: "BORROWED",
        requesterName: "Sam",
        itemName: "Cordless Drill",
      })
    ).toMatch(/borrowed by sam/i);

    expect(
      lendingRequestStatusConfirmation({
        status: "RETURNED",
        requesterName: "Sam",
        itemName: "Cordless Drill",
      })
    ).toMatch(/marked as returned/i);
  });
});

describe("isLendingRequestOverdue", () => {
  const dueDate = "2025-06-15T12:00:00.000Z";

  it("is not overdue until the due day has ended in every time zone", () => {
    const request = { status: "BORROWED", dueDate };

    expect(
      isLendingRequestOverdue(request, new Date("2025-06-15T23:59:00.000Z"))
    ).toBe(false);
    expect(
      isLendingRequestOverdue(request, new Date("2025-06-16T11:59:59.000Z"))
    ).toBe(false);
    expect(
      isLendingRequestOverdue(request, new Date("2025-06-16T12:00:00.000Z"))
    ).toBe(true);
  });

  it("only applies to borrowed requests with a due date", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");

    for (const status of ["PENDING", "APPROVED", "RETURNED", "CANCELLED"]) {
      expect(isLendingRequestOverdue({ status, dueDate }, now)).toBe(false);
    }
    expect(
      isLendingRequestOverdue({ status: "BORROWED", dueDate: null }, now)
    ).toBe(false);
  });
});

describe("formatDueDate", () => {
  it("formats the stored calendar day in UTC", () => {
    expect(formatDueDate("2025-06-15T00:00:00.000Z")).toBe("Jun 15, 2025");
  });
});
