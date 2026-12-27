import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so this one can't share user-flows' test.db.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "lending-fixes-test.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({
  prisma: integrationPrisma,
}));

vi.mock("~/models/email-verification.server", () => ({
  sendEmailVerification: vi.fn().mockResolvedValue(undefined),
}));

import type { FormHTMLAttributes, ReactNode } from "react";
import type { ActionFunction, LoaderFunction } from "@remix-run/node";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { updateLendingRequestForItemOwner } from "~/models/item.server";
import { action as browseCommunitiesAction } from "~/routes/communities.browse";
import ItemRequestsPage, {
  action as communityRequestsAction,
  loader as communityRequestsLoader,
} from "~/routes/communities.$communityId.items.$itemId.requests";
import ItemDetailPage, {
  action as ownerItemAction,
  loader as ownerItemLoader,
} from "~/routes/items.$itemId._index";
import LendingDashboardPage, {
  action as lendingAction,
  loader as lendingLoader,
} from "~/routes/lending";
import NotificationsPage, {
  action as notificationsAction,
  loader as notificationsLoader,
} from "~/routes/notifications";

import { renderWithLoaderData } from "./render-route";
import {
  addApprovedCommunityMember,
  createAuthenticatedFormPost,
  createAuthenticatedRequest,
  createCommunityWithOwner,
  createVerifiedUser,
  ensureTestDatabase,
  invokeRouteHandler,
  prisma,
  readJsonResponse,
} from "./test-db";

vi.mock("@remix-run/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@remix-run/react")>();
  return {
    ...actual,
    Form: ({
      children,
      ...props
    }: FormHTMLAttributes<HTMLFormElement>) => (
      <form {...props}>{children}</form>
    ),
    useNavigation: () => ({ state: "idle", formData: undefined }),
  };
});

vi.mock("~/components/ItemPhoto", () => ({
  default: () => null,
}));

vi.mock("~/components/Layout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

async function post(
  action: ActionFunction,
  userId: string,
  path: string,
  fields: Record<string, string>,
  params: Record<string, string> = {}
) {
  const { response } = await invokeRouteHandler(action, {
    request: await createAuthenticatedFormPost(
      userId,
      `http://localhost${path}`,
      fields
    ),
    params,
    context: {},
  });
  return response;
}

async function load<T = unknown>(
  loader: LoaderFunction,
  userId: string,
  path: string,
  params: Record<string, string> = {}
) {
  const { response } = await invokeRouteHandler(loader, {
    request: await createAuthenticatedRequest(
      userId,
      `http://localhost${path}`
    ),
    params,
    context: {},
  });
  return readJsonResponse<T>(response);
}

async function setup() {
  const [owner, borrower, queued] = [
    await createVerifiedUser({ email: "owner@example.com", name: "Olive" }),
    await createVerifiedUser({ email: "borrower@example.com", name: "Bo" }),
    await createVerifiedUser({ email: "queued@example.com", name: "Quinn" }),
  ];
  const item = await prisma.item.create({
    data: { name: "Ladder", ownerId: owner.id, isAvailable: false },
  });

  const addRequest = (
    requesterId: string,
    status: string,
    createdAt: string,
    dueDate?: Date
  ) =>
    prisma.lendingRequest.create({
      data: {
        itemId: item.id,
        itemOwnerId: owner.id,
        requesterId,
        status,
        dueDate,
        createdAt: new Date(createdAt),
      },
    });

  return { owner, borrower, queued, item, addRequest };
}

const statusOf = async (id: string) =>
  (await prisma.lendingRequest.findUniqueOrThrow({ where: { id } })).status;

const isAvailable = async (id: string) =>
  (await prisma.item.findUniqueOrThrow({ where: { id } })).isAvailable;

const notificationsFor = (userId: string, type?: string) =>
  prisma.notification.findMany({ where: { userId, type } });

describe("integration: leaving the approved state", () => {
  beforeEach(ensureTestDatabase);

  it("lets the borrower cancel an approved request", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    const request = await addRequest(borrower.id, "APPROVED", "2025-01-01");

    renderWithLoaderData(
      <LendingDashboardPage />,
      await load(lendingLoader, borrower.id, "/lending")
    );
    expect(
      screen.getByRole("button", { name: /cancel request/i })
    ).toBeInTheDocument();

    const response = await post(lendingAction, borrower.id, "/lending", {
      requestId: request.id,
      intent: "cancel",
    });

    expect(response.status).toBe(302);
    expect(await statusOf(request.id)).toBe("CANCELLED");
    expect(await isAvailable(item.id)).toBe(true);

    const [notification] = await notificationsFor(
      owner.id,
      "LENDING_CANCELLED"
    );
    expect(notification?.message).toMatch(/cancelled before pickup/i);
  });

  it("does not let the borrower cancel once borrowed", async () => {
    const { borrower, addRequest } = await setup();
    const request = await addRequest(borrower.id, "BORROWED", "2025-01-01");

    const response = await post(lendingAction, borrower.id, "/lending", {
      requestId: request.id,
      intent: "cancel",
    });

    expect(response.status).toBe(400);
    expect(await statusOf(request.id)).toBe("BORROWED");
  });

  it("lets the owner withdraw an approval from either page", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    const itemPath = `/items/${item.id}`;
    const requestsPath = `/communities/c1/items/${item.id}/requests`;
    const requestsParams = { communityId: "c1", itemId: item.id };

    const first = await addRequest(borrower.id, "APPROVED", "2025-01-01");
    renderWithLoaderData(
      <ItemDetailPage />,
      await load(ownerItemLoader, owner.id, itemPath, { itemId: item.id })
    );
    expect(
      screen.getByRole("button", { name: /withdraw approval/i })
    ).toBeInTheDocument();

    const itemResponse = await post(
      ownerItemAction,
      owner.id,
      itemPath,
      { requestId: first.id, status: "REJECTED" },
      { itemId: item.id }
    );
    expect(itemResponse.status).toBe(302);
    expect(await statusOf(first.id)).toBe("REJECTED");
    expect(await isAvailable(item.id)).toBe(true);

    const second = await addRequest(borrower.id, "APPROVED", "2025-01-02");
    renderWithLoaderData(
      <ItemRequestsPage />,
      await load(communityRequestsLoader, owner.id, requestsPath, requestsParams)
    );
    expect(
      screen.getByRole("button", { name: /withdraw approval/i })
    ).toBeInTheDocument();

    const requestsResponse = await post(
      communityRequestsAction,
      owner.id,
      requestsPath,
      { requestId: second.id, status: "REJECTED" },
      requestsParams
    );
    expect(requestsResponse.status).toBe(302);
    expect(await statusOf(second.id)).toBe("REJECTED");

    const notifications = await notificationsFor(
      borrower.id,
      "LENDING_REJECTED"
    );
    expect(notifications).toHaveLength(2);
    for (const notification of notifications) {
      expect(notification.message).toMatch(/withdrew their approval/i);
      expect(notification.link).toBe("/lending");
    }
  });
});

describe("integration: queue notifications", () => {
  beforeEach(ensureTestDatabase);

  it("tells the next requester and the owner when the item is returned", async () => {
    const { owner, borrower, queued, item, addRequest } = await setup();
    const later = await createVerifiedUser({ email: "later@example.com" });
    const held = await addRequest(borrower.id, "BORROWED", "2025-01-01");
    await addRequest(later.id, "PENDING", "2025-01-03");
    await addRequest(queued.id, "PENDING", "2025-01-02");

    await post(
      ownerItemAction,
      owner.id,
      `/items/${item.id}`,
      { requestId: held.id, status: "RETURNED" },
      { itemId: item.id }
    );

    const nextNotifications = await notificationsFor(queued.id);
    expect(nextNotifications).toHaveLength(1);
    expect(nextNotifications[0]).toMatchObject({
      type: "QUEUE_ITEM_AVAILABLE",
      link: "/lending",
    });
    expect(await notificationsFor(later.id)).toHaveLength(0);

    const [ownerNotification] = await notificationsFor(
      owner.id,
      "QUEUE_WAITING"
    );
    expect(ownerNotification?.message).toMatch(/quinn is next in line/i);

    const [returned] = await notificationsFor(borrower.id, "ITEM_RETURNED");
    expect(returned?.link).toBe("/lending");
  });

  it("passes the turn on when the front of a free queue leaves", async () => {
    const { borrower, queued, addRequest } = await setup();
    const later = await createVerifiedUser({ email: "later@example.com" });
    const front = await addRequest(borrower.id, "PENDING", "2025-01-01");
    await addRequest(queued.id, "PENDING", "2025-01-02");
    const back = await addRequest(later.id, "PENDING", "2025-01-03");

    await post(lendingAction, later.id, "/lending", {
      requestId: back.id,
      intent: "cancel",
    });
    expect(await notificationsFor(borrower.id)).toHaveLength(0);

    await post(lendingAction, borrower.id, "/lending", {
      requestId: front.id,
      intent: "cancel",
    });
    expect(
      await notificationsFor(queued.id, "QUEUE_ITEM_AVAILABLE")
    ).toHaveLength(1);
  });

  it("stays quiet when a queued request leaves while the item is held", async () => {
    const { borrower, queued, addRequest } = await setup();
    const later = await createVerifiedUser({ email: "later@example.com" });
    await addRequest(borrower.id, "BORROWED", "2025-01-01");
    const front = await addRequest(queued.id, "PENDING", "2025-01-02");
    await addRequest(later.id, "PENDING", "2025-01-03");

    await post(lendingAction, queued.id, "/lending", {
      requestId: front.id,
      intent: "cancel",
    });

    expect(await notificationsFor(later.id)).toHaveLength(0);
  });

  it("notifies the queue when a manual checkout ends", async () => {
    const { owner, queued, item, addRequest } = await setup();
    await prisma.item.update({
      where: { id: item.id },
      data: { checkedOutTo: "Neighbour" },
    });
    await addRequest(queued.id, "PENDING", "2025-01-02");

    await post(
      ownerItemAction,
      owner.id,
      `/items/${item.id}`,
      { intent: "clear-manual-checkout" },
      { itemId: item.id }
    );

    expect(
      await notificationsFor(queued.id, "QUEUE_ITEM_AVAILABLE")
    ).toHaveLength(1);
  });
});

describe("integration: owner lending guards", () => {
  beforeEach(ensureTestDatabase);

  it("links borrowers to /lending, never the owner-only item page", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    const request = await addRequest(borrower.id, "PENDING", "2025-01-01");
    const params = { itemId: item.id };
    const path = `/items/${item.id}`;

    const steps: Array<Record<string, string>> = [
      { status: "APPROVED" },
      { intent: "mark-borrowed" },
      { status: "RETURNED" },
    ];
    for (const fields of steps) {
      const response = await post(
        ownerItemAction,
        owner.id,
        path,
        { requestId: request.id, ...fields },
        params
      );
      expect(response.status).toBe(302);
    }

    const links = (await notificationsFor(borrower.id)).map((n) => n.link);
    expect(links).toEqual(["/lending", "/lending", "/lending"]);
  });

  it("rejects mark-borrowed for a request on a different item", async () => {
    const { owner, borrower, addRequest } = await setup();
    const request = await addRequest(borrower.id, "APPROVED", "2025-01-01");
    const other = await prisma.item.create({
      data: { name: "Saw", ownerId: owner.id },
    });

    const response = await post(
      ownerItemAction,
      owner.id,
      `/items/${other.id}`,
      { requestId: request.id, intent: "mark-borrowed" },
      { itemId: other.id }
    );

    expect(response.status).toBe(400);
    expect(await statusOf(request.id)).toBe("APPROVED");
  });

  it("does not let the owner cancel on the borrower's behalf", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    const request = await addRequest(borrower.id, "PENDING", "2025-01-01");

    const response = await post(
      ownerItemAction,
      owner.id,
      `/items/${item.id}`,
      { requestId: request.id, status: "CANCELLED" },
      { itemId: item.id }
    );

    expect(response.status).toBe(400);
    expect(await statusOf(request.id)).toBe("PENDING");
  });

  it("allows only one of two simultaneous approvals", async () => {
    const { owner, borrower, queued, item, addRequest } = await setup();
    const requests = [
      await addRequest(borrower.id, "PENDING", "2025-01-01"),
      await addRequest(queued.id, "PENDING", "2025-01-02"),
    ];

    const results = await Promise.allSettled(
      requests.map((request) =>
        updateLendingRequestForItemOwner({
          userId: owner.id,
          itemId: item.id,
          requestId: request.id,
          status: "APPROVED",
        })
      )
    );

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      await prisma.lendingRequest.count({ where: { status: "APPROVED" } })
    ).toBe(1);
  });

  it("saves the owner's note when rejecting and shows it to the borrower", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    const request = await addRequest(borrower.id, "PENDING", "2025-01-01");

    await post(
      ownerItemAction,
      owner.id,
      `/items/${item.id}`,
      {
        requestId: request.id,
        status: "REJECTED",
        responseNote: "It's being repaired",
      },
      { itemId: item.id }
    );

    renderWithLoaderData(
      <LendingDashboardPage />,
      await load(lendingLoader, borrower.id, "/lending")
    );
    expect(screen.getByText(/it's being repaired/i)).toBeInTheDocument();
  });
});

describe("integration: overdue items", () => {
  beforeEach(ensureTestDatabase);

  it("shows the due date and an overdue badge to borrower and owner", async () => {
    const { owner, borrower, item, addRequest } = await setup();
    await addRequest(
      borrower.id,
      "BORROWED",
      "2025-01-01",
      new Date("2025-01-10T12:00:00.000Z")
    );

    for (const userId of [borrower.id, owner.id]) {
      renderWithLoaderData(
        <LendingDashboardPage />,
        await load(lendingLoader, userId, "/lending")
      );
      expect(screen.getByText(/due back jan 10, 2025/i)).toBeInTheDocument();
      expect(screen.getByText("Overdue")).toBeInTheDocument();
    }

    renderWithLoaderData(
      <ItemDetailPage />,
      await load(ownerItemLoader, owner.id, `/items/${item.id}`, {
        itemId: item.id,
      })
    );
    expect(screen.getByText(/due back jan 10, 2025/i)).toBeInTheDocument();
    expect(screen.getByText("Overdue")).toBeInTheDocument();
  });
});

describe("integration: join requests", () => {
  beforeEach(ensureTestDatabase);

  it("notifies the community owner once", async () => {
    const { owner, borrower } = await setup();
    const community = await createCommunityWithOwner({ ownerId: owner.id });
    const join = () =>
      post(browseCommunitiesAction, borrower.id, "/communities/browse", {
        communityId: community.id,
      });

    expect((await join()).status).toBe(302);
    expect((await join()).status).toBe(302);

    const notifications = await notificationsFor(owner.id);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: "COMMUNITY_JOIN_REQUEST",
      link: `/communities/${community.id}/manage`,
    });
    expect(notifications[0]?.message).toMatch(/^Bo has asked to join/);
  });

  it("does not demote an approved member", async () => {
    const { owner, borrower } = await setup();
    const community = await createCommunityWithOwner({ ownerId: owner.id });
    await addApprovedCommunityMember({
      communityId: community.id,
      userId: borrower.id,
    });

    await post(browseCommunitiesAction, borrower.id, "/communities/browse", {
      communityId: community.id,
    });

    const membership = await prisma.communityMembership.findFirstOrThrow({
      where: { communityId: community.id, userId: borrower.id },
    });
    expect(membership.status).toBe("APPROVED");
    expect(await notificationsFor(owner.id)).toHaveLength(0);
  });

  it("returns 404 for an unknown community", async () => {
    const { borrower } = await setup();

    const response = await post(
      browseCommunitiesAction,
      borrower.id,
      "/communities/browse",
      { communityId: "nope" }
    );

    expect(response.status).toBe(404);
  });
});

describe("integration: notifications page", () => {
  beforeEach(ensureTestDatabase);

  it("marks a notification read when its link is opened", async () => {
    const { owner, borrower } = await setup();
    const { id } = await prisma.notification.create({
      data: {
        userId: owner.id,
        type: "QUEUE_WAITING",
        title: "Waiting",
        message: "Someone is waiting",
        link: "/lending",
      },
    });
    const fields = { action: "open", notificationId: id };

    const denied = await post(
      notificationsAction,
      borrower.id,
      "/notifications",
      fields
    );
    expect(denied.status).toBe(404);

    const response = await post(
      notificationsAction,
      owner.id,
      "/notifications",
      fields
    );
    expect(response.headers.get("Location")).toBe("/lending");
    expect(
      (await prisma.notification.findUniqueOrThrow({ where: { id } })).read
    ).toBe(true);
  });

  it("pages through older notifications", async () => {
    const { owner } = await setup();
    await prisma.$transaction(
      Array.from({ length: 51 }, (_, index) =>
        prisma.notification.create({
          data: {
            userId: owner.id,
            type: "ITEM_RETURNED",
            title: `Notification ${index}`,
            message: "Returned",
            createdAt: new Date(Date.UTC(2025, 0, 1, 0, index)),
          },
        })
      )
    );

    const first = await load<{ notifications: unknown[] }>(
      notificationsLoader,
      owner.id,
      "/notifications"
    );
    expect(first.notifications).toHaveLength(50);
    renderWithLoaderData(<NotificationsPage />, first);
    expect(screen.getByText(/51 unread notifications/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /older/i })).toHaveAttribute(
      "href",
      "/notifications?page=2"
    );

    const second = await load(
      notificationsLoader,
      owner.id,
      "/notifications?page=2"
    );
    renderWithLoaderData(<NotificationsPage />, second);
    expect(screen.getByText("Notification 0")).toBeInTheDocument();
    expect(screen.getByText("Jan 1, 2025, 12:00 AM UTC")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /older/i })
    ).not.toBeInTheDocument();
  });
});
