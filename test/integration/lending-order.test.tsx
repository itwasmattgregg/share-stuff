import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so this one can't share user-flows' test.db.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-lending-order.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } =
    require("@prisma/client") as typeof import("@prisma/client");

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

import {
  requestToBorrowItem,
  setItemOwnerUnavailable,
  updateLendingRequestForItemOwner,
} from "~/models/item.server";
import CommunityItemPage, {
  loader as communityItemLoader,
} from "~/routes/communities.$communityId.items.$itemId._index";
import BorrowPage, {
  action as borrowAction,
  loader as borrowLoader,
} from "~/routes/communities.$communityId.items.$itemId.request";
import ItemRequestsPage, {
  action as requestsAction,
  loader as requestsLoader,
} from "~/routes/communities.$communityId.items.$itemId.requests";
import OwnerItemPage, {
  action as ownerItemAction,
  loader as ownerItemLoader,
} from "~/routes/items.$itemId._index";
import { action as editAction } from "~/routes/items.$itemId.edit";
import LendingDashboardPage, {
  action as lendingAction,
  loader as lendingLoader,
} from "~/routes/lending";
import { takeFlashMessage } from "~/session.server";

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
    Form: ({ children, ...props }: FormHTMLAttributes<HTMLFormElement>) => (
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

/** The flash message a redirect leaves for the next page. */
async function flashOf(response: Response) {
  const { flashMessage } = await takeFlashMessage(
    new Request("http://localhost/", {
      headers: { Cookie: response.headers.get("Set-Cookie") ?? "" },
    })
  );
  return flashMessage;
}

async function setup() {
  const owner = await createVerifiedUser({
    email: "owner@example.com",
    name: "Olive",
  });
  const first = await createVerifiedUser({
    email: "first@example.com",
    name: "Fay",
  });
  const second = await createVerifiedUser({
    email: "second@example.com",
    name: "Sol",
  });
  const community = await createCommunityWithOwner({ ownerId: owner.id });
  for (const { id } of [first, second]) {
    await addApprovedCommunityMember({ communityId: community.id, userId: id });
  }
  const item = await prisma.item.create({
    data: { name: "Ladder", ownerId: owner.id },
  });

  const addRequest = (requesterId: string, status: string, createdAt: string) =>
    prisma.lendingRequest.create({
      data: {
        itemId: item.id,
        itemOwnerId: owner.id,
        requesterId,
        status,
        createdAt: new Date(createdAt),
      },
    });
  const setHold = (ownerUnavailable: boolean) =>
    post(
      ownerItemAction,
      owner.id,
      `/items/${item.id}`,
      {
        intent: "set-owner-unavailable",
        ownerUnavailable: String(ownerUnavailable),
      },
      { itemId: item.id }
    );
  const setStatus = (
    requestId: string,
    status: "APPROVED" | "REJECTED" | "RETURNED"
  ) =>
    updateLendingRequestForItemOwner({
      userId: owner.id,
      itemId: item.id,
      requestId,
      status,
    });

  return {
    owner,
    first,
    second,
    item,
    params: { communityId: community.id, itemId: item.id },
    addRequest,
    setHold,
    setStatus,
  };
}

const getItemRow = (id: string) =>
  prisma.item.findUniqueOrThrow({ where: { id } });

const statusOf = async (id: string) =>
  (await prisma.lendingRequest.findUniqueOrThrow({ where: { id } })).status;

const notificationsFor = (userId: string, type?: string) =>
  prisma.notification.findMany({ where: { userId, type } });

describe("integration: owner's hold", () => {
  beforeEach(ensureTestDatabase);

  it("survives the queue emptying and leaves the current loan alone", async () => {
    const { first, item, addRequest, setHold, setStatus } = await setup();
    const loan = await addRequest(first.id, "BORROWED", "2025-01-01");

    const response = await setHold(true);
    expect((await flashOf(response))?.text).toMatch(
      /after the current loan ends/i
    );
    expect(await statusOf(loan.id)).toBe("BORROWED");

    await setStatus(loan.id, "RETURNED");
    expect(await getItemRow(item.id)).toMatchObject({
      ownerUnavailable: true,
      isAvailable: false,
    });

    await setHold(false);
    expect(await getItemRow(item.id)).toMatchObject({
      ownerUnavailable: false,
      isAvailable: true,
    });
  });

  it("lets an approved borrower still pick the item up", async () => {
    const { first, addRequest, setHold } = await setup();
    const approved = await addRequest(first.id, "APPROVED", "2025-01-01");
    await setHold(true);

    await post(lendingAction, first.id, "/lending", {
      requestId: approved.id,
      intent: "mark-picked-up",
    });

    expect(await statusOf(approved.id)).toBe("BORROWED");
  });

  it("refuses new requests in the model and the route", async () => {
    const { owner, first, item, params, setHold } = await setup();
    await setHold(true);
    const path = `/communities/${params.communityId}/items/${item.id}/request`;

    await expect(
      requestToBorrowItem({ requesterId: first.id, itemId: item.id })
    ).rejects.toThrow(/not available right now/i);

    const data = await load(borrowLoader, first.id, path, params);
    renderWithLoaderData(<BorrowPage />, data);
    expect(
      screen.getByRole("heading", { name: /not available right now/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /send request/i })
    ).not.toBeInTheDocument();

    const response = await post(borrowAction, first.id, path, {}, params);
    expect(await flashOf(response)).toMatchObject({
      tone: "error",
      text: expect.stringMatching(/not available right now/i),
    });
    expect(await prisma.lendingRequest.count()).toBe(0);
    expect(await notificationsFor(owner.id)).toHaveLength(0);
  });

  it("keeps the queue but blocks approval, then tells the first in line", async () => {
    const {
      owner,
      first,
      second,
      item,
      params,
      addRequest,
      setHold,
      setStatus,
    } = await setup();
    const front = await addRequest(first.id, "PENDING", "2025-01-01");
    await addRequest(second.id, "PENDING", "2025-01-02");
    await setHold(true);

    await expect(setStatus(front.id, "APPROVED")).rejects.toThrow(
      /not lending this item/i
    );
    expect(await statusOf(front.id)).toBe("PENDING");

    renderWithLoaderData(
      <ItemRequestsPage />,
      await load(requestsLoader, owner.id, "/requests", params)
    );
    for (const button of screen.getAllByRole("button", { name: "Approve" })) {
      expect(button).toBeDisabled();
    }
    expect(
      screen.getByText(/you're not lending this item/i)
    ).toBeInTheDocument();

    renderWithLoaderData(
      <LendingDashboardPage />,
      await load(lendingLoader, first.id, "/lending")
    );
    expect(screen.getByText(/keep your place in line/i)).toBeInTheDocument();

    expect(await notificationsFor(first.id)).toHaveLength(0);
    await setHold(false);
    // Repeating the same submit must not notify twice.
    await setHold(false);

    expect(
      await notificationsFor(first.id, "QUEUE_ITEM_AVAILABLE")
    ).toHaveLength(1);
    expect(await notificationsFor(owner.id, "QUEUE_WAITING")).toHaveLength(1);
    expect(await notificationsFor(second.id)).toHaveLength(0);
    expect((await getItemRow(item.id)).isAvailable).toBe(false);
    await setStatus(front.id, "APPROVED");
    expect(await statusOf(front.id)).toBe("APPROVED");
  });

  it("does not announce the next in line while held", async () => {
    const { first, second, addRequest, setHold } = await setup();
    const front = await addRequest(first.id, "PENDING", "2025-01-01");
    await addRequest(second.id, "PENDING", "2025-01-02");
    await setHold(true);

    await post(lendingAction, first.id, "/lending", {
      requestId: front.id,
      intent: "cancel",
    });

    expect(await notificationsFor(second.id)).toHaveLength(0);
  });

  it("can be set and lifted from the edit page", async () => {
    const { owner, first, item, addRequest } = await setup();
    await addRequest(first.id, "PENDING", "2025-01-01");
    const save = (fields: Record<string, string>) =>
      post(
        editAction,
        owner.id,
        `/items/${item.id}/edit`,
        { name: "Ladder", ...fields },
        { itemId: item.id }
      );

    const held = await save({ ownerUnavailable: "true" });
    expect((await flashOf(held))?.text).toMatch(/off the shelf/i);
    expect((await getItemRow(item.id)).ownerUnavailable).toBe(true);

    const unchanged = await save({ ownerUnavailable: "true" });
    expect((await flashOf(unchanged))?.text).toBe("Changes saved.");

    await save({});
    expect((await getItemRow(item.id)).ownerUnavailable).toBe(false);
    expect(
      await notificationsFor(first.id, "QUEUE_ITEM_AVAILABLE")
    ).toHaveLength(1);
  });

  it("can only be set by the owner", async () => {
    const { first, item } = await setup();

    await expect(
      setItemOwnerUnavailable({
        userId: first.id,
        itemId: item.id,
        ownerUnavailable: true,
      })
    ).rejects.toThrow("Unauthorized");
    expect((await getItemRow(item.id)).ownerUnavailable).toBe(false);
  });

  it("tells non-owners only that the item is unavailable", async () => {
    const { first, second, params, addRequest, setHold } = await setup();
    await addRequest(second.id, "BORROWED", "2025-01-01");
    await setHold(true);

    const data = await load<{ item: Record<string, unknown> }>(
      communityItemLoader,
      first.id,
      "/item",
      params
    );

    expect(data.item.ownerUnavailable).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/@example\.com|Sol/);
    expect(JSON.stringify(data)).not.toContain(second.id);

    renderWithLoaderData(<CommunityItemPage />, data);
    expect(screen.getByText("Not available right now")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /join queue/i })
    ).not.toBeInTheDocument();
  });
});

describe("integration: first come, first served", () => {
  beforeEach(ensureTestDatabase);

  it("refuses to approve #2 while #1 is pending", async () => {
    const { owner, first, second, item, params, addRequest, setStatus } =
      await setup();
    const later = await addRequest(second.id, "PENDING", "2025-01-02");
    const front = await addRequest(first.id, "PENDING", "2025-01-01");

    await expect(setStatus(later.id, "APPROVED")).rejects.toThrow(
      /approve or decline #1 first/i
    );

    for (const action of [ownerItemAction, requestsAction]) {
      const response = await post(
        action,
        owner.id,
        `/items/${item.id}`,
        { requestId: later.id, status: "APPROVED" },
        params
      );
      expect(response.status).toBe(302);
      expect(await flashOf(response)).toMatchObject({
        tone: "error",
        text: expect.stringMatching(/first come, first served/i),
      });
    }
    expect(await statusOf(later.id)).toBe("PENDING");
    expect(await notificationsFor(second.id)).toHaveLength(0);

    await setStatus(front.id, "APPROVED");
    expect(await statusOf(front.id)).toBe("APPROVED");
  });

  it("breaks ties by id", async () => {
    const { first, second, addRequest, setStatus } = await setup();
    const requests = [
      await addRequest(first.id, "PENDING", "2025-01-01"),
      await addRequest(second.id, "PENDING", "2025-01-01"),
    ].sort((left, right) => (left.id < right.id ? -1 : 1));

    await expect(setStatus(requests[1]!.id, "APPROVED")).rejects.toThrow(
      /#1 first/i
    );
    await setStatus(requests[0]!.id, "APPROVED");
  });

  it("makes #2 approvable once #1 is rejected", async () => {
    const { first, second, addRequest, setStatus } = await setup();
    const front = await addRequest(first.id, "PENDING", "2025-01-01");
    const later = await addRequest(second.id, "PENDING", "2025-01-02");

    await setStatus(front.id, "REJECTED");
    await setStatus(later.id, "APPROVED");

    expect(await statusOf(later.id)).toBe("APPROVED");
  });

  it("makes #2 approvable once #1 cancels", async () => {
    const { first, second, addRequest, setStatus } = await setup();
    const front = await addRequest(first.id, "PENDING", "2025-01-01");
    const later = await addRequest(second.id, "PENDING", "2025-01-02");

    await post(lendingAction, first.id, "/lending", {
      requestId: front.id,
      intent: "cancel",
    });
    await setStatus(later.id, "APPROVED");

    expect(await statusOf(later.id)).toBe("APPROVED");
  });

  it("enables Approve only for the first in line on both owner pages", async () => {
    const { owner, first, second, params, addRequest } = await setup();
    await addRequest(first.id, "PENDING", "2025-01-01");
    await addRequest(second.id, "PENDING", "2025-01-02");

    for (const [page, loader] of [
      [<OwnerItemPage key="item" />, ownerItemLoader],
      [<ItemRequestsPage key="requests" />, requestsLoader],
    ] as const) {
      renderWithLoaderData(page, await load(loader, owner.id, "/x", params));
      const [frontButton, laterButton] = screen.getAllByRole("button", {
        name: "Approve",
      });
      expect(frontButton).toBeEnabled();
      expect(laterButton).toBeDisabled();
      expect(
        screen.getByText("Approve or decline #1 first")
      ).toBeInTheDocument();
      expect(screen.getByText(/#1 fay/i)).toBeInTheDocument();
      expect(screen.getByText(/#2 sol/i)).toBeInTheDocument();
    }
  });

  it("shows borrowers their place in line", async () => {
    const { first, second, params, addRequest } = await setup();
    await addRequest(first.id, "PENDING", "2025-01-01");

    renderWithLoaderData(
      <BorrowPage />,
      await load(borrowLoader, second.id, "/request", params)
    );
    expect(screen.getByText(/you'll be #2 in line/i)).toBeInTheDocument();

    await addRequest(second.id, "PENDING", "2025-01-02");
    renderWithLoaderData(
      <LendingDashboardPage />,
      await load(lendingLoader, second.id, "/lending")
    );
    expect(
      screen.getByText(/queue position #2 of 2 \(first come, first served\)/i)
    ).toBeInTheDocument();
  });
});
