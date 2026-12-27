import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so each integration file needs its own database.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-access-control.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({
  prisma: integrationPrisma,
}));

import type { ActionFunction, LoaderFunction } from "@remix-run/node";
import { screen } from "@testing-library/react";
import type { FormHTMLAttributes, ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { requestToBorrowItem } from "~/models/item.server";
import { getItemsByTagSlug, syncItemTags } from "~/models/tag.server";
import { loader as communityLoader } from "~/routes/communities.$communityId";
import CommunityIndexPage, {
  loader as communityIndexLoader,
} from "~/routes/communities.$communityId._index";
import { loader as communityItemsLoader } from "~/routes/communities.$communityId.items._index";
import CommunityItemDetailPage, {
  loader as itemDetailLoader,
} from "~/routes/communities.$communityId.items.$itemId._index";
import {
  action as borrowAction,
  loader as borrowLoader,
} from "~/routes/communities.$communityId.items.$itemId.request";
import { loader as legacyNewItemLoader } from "~/routes/communities.$communityId.items.new";
import { loader as searchLoader } from "~/routes/search";
import { loader as tagLoader } from "~/routes/tags.$tagSlug";
import {
  getItemLendingDisplay,
  getQueuePositionForUser,
} from "~/utils/lending-request";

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
} from "./test-db";

vi.mock("@remix-run/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@remix-run/react")>();
  return {
    ...actual,
    Form: ({ children, ...props }: FormHTMLAttributes<HTMLFormElement>) => (
      <form {...props}>{children}</form>
    ),
  };
});

vi.mock("~/components/ItemPhoto", () => ({
  default: () => null,
}));

vi.mock("~/components/Layout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

type Scenario = Awaited<ReturnType<typeof createScenario>>;

async function createScenario() {
  const owner = await createVerifiedUser({
    email: "olive.owner@example.com",
    name: "Olive Owner",
  });
  const member = await createVerifiedUser({
    email: "mia.member@example.com",
    name: "Mia Member",
  });
  const borrower = await createVerifiedUser({
    email: "bo.borrower@example.com",
    name: "Bo Borrower",
  });
  const outsider = await createVerifiedUser({
    email: "otto.outsider@example.com",
    name: "Otto Outsider",
  });
  const community = await createCommunityWithOwner({ ownerId: owner.id });
  for (const user of [member, borrower]) {
    await addApprovedCommunityMember({
      communityId: community.id,
      userId: user.id,
    });
  }
  const item = await prisma.item.create({
    data: { name: "Shared Ladder", ownerId: owner.id },
  });
  await syncItemTags(item.id, ["tools"]);

  return { owner, member, borrower, outsider, community, item };
}

async function load(
  loader: LoaderFunction,
  userId: string,
  params: Record<string, string>,
  search = ""
) {
  const { response } = await invokeRouteHandler(loader, {
    request: await createAuthenticatedRequest(
      userId,
      `http://localhost/${search}`
    ),
    params,
    context: {},
  });
  return { status: response.status, body: await response.text(), response };
}

async function post(
  action: ActionFunction,
  userId: string,
  params: Record<string, string>
) {
  const { response } = await invokeRouteHandler(action, {
    request: await createAuthenticatedFormPost(userId, "http://localhost/", {
      requestNote: "Please",
    }),
    params,
    context: {},
  });
  return response;
}

function itemParams({ community, item }: Scenario) {
  return { communityId: community.id, itemId: item.id };
}

/** Every loader that shows other members' items, with how to call it. */
function itemLoaders(
  s: Scenario
): Array<[string, LoaderFunction, Record<string, string>, string?]> {
  const communityId = s.community.id;
  return [
    ["community index", communityIndexLoader, { communityId }],
    ["community items", communityItemsLoader, { communityId }],
    ["item detail", itemDetailLoader, itemParams(s)],
    ["borrow page", borrowLoader, itemParams(s)],
    [
      "tag page",
      tagLoader,
      { tagSlug: "tools" },
      `?communityId=${communityId}`,
    ],
  ];
}

describe("integration: community access control", () => {
  let s: Scenario;

  beforeEach(async () => {
    await ensureTestDatabase();
    s = await createScenario();
  });

  it("shows members the community without memberships or emails", async () => {
    await prisma.communityMembership.create({
      data: { communityId: s.community.id, userId: s.outsider.id },
    });

    const { status, body } = await load(communityLoader, s.member.id, {
      communityId: s.community.id,
    });

    expect(status).toBe(200);
    expect(JSON.parse(body)).toEqual({
      community: {
        id: s.community.id,
        name: "Test Community",
        description: "A community for integration tests",
        isArchived: false,
      },
      isMember: true,
      isOwner: false,
    });
  });

  it("gives outsiders and pending members no private community fields", async () => {
    const params = { communityId: s.community.id };
    const listed = await load(communityLoader, s.outsider.id, params);

    expect(listed.status).toBe(200);
    expect(JSON.parse(listed.body).isMember).toBe(false);
    expect(listed.body).not.toMatch(/@example\.com|memberships|Olive|Mia|Bo /);

    await prisma.communityMembership.create({
      data: { ...params, userId: s.outsider.id },
    });
    await prisma.community.update({
      where: { id: s.community.id },
      data: { isListed: false },
    });
    const unlisted = await load(communityLoader, s.outsider.id, params);

    expect(JSON.parse(unlisted.body)).toMatchObject({
      community: { name: null, description: null },
      isMember: false,
    });
  });

  it("serves items to members and refuses outsiders", async () => {
    for (const [name, loader, params, search] of itemLoaders(s)) {
      const allowed = await load(loader, s.member.id, params, search);
      expect(allowed.status, name).toBe(200);
      expect(allowed.body, name).toContain("Shared Ladder");

      const refused = await load(loader, s.outsider.id, params, search);
      expect(refused.status, name).toBe(403);
      expect(refused.body, name).not.toContain("Shared Ladder");
    }
  });

  it("lets a member request an item but not an outsider", async () => {
    const refused = await post(borrowAction, s.outsider.id, itemParams(s));

    expect(refused.status).toBe(403);
    expect(await prisma.lendingRequest.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);

    const allowed = await post(borrowAction, s.member.id, itemParams(s));

    expect(allowed.status).toBe(302);
    expect(
      await prisma.lendingRequest.count({ where: { requesterId: s.member.id } })
    ).toBe(1);
    expect(
      await prisma.notification.count({ where: { userId: s.owner.id } })
    ).toBe(1);
  });

  it("refuses an item reached through a community it is not shared in", async () => {
    const ownCommunity = await createCommunityWithOwner({
      ownerId: s.outsider.id,
    });
    const params = { communityId: ownCommunity.id, itemId: s.item.id };

    expect((await load(borrowLoader, s.outsider.id, params)).status).toBe(404);
    expect((await post(borrowAction, s.outsider.id, params)).status).toBe(404);
    expect(await prisma.lendingRequest.count()).toBe(0);
  });

  it("checks for a shared community inside requestToBorrowItem", async () => {
    const request = (requesterId: string) =>
      requestToBorrowItem({ requesterId, itemId: s.item.id });

    // A pending membership is not enough.
    await prisma.communityMembership.create({
      data: { communityId: s.community.id, userId: s.outsider.id },
    });
    await expect(request(s.outsider.id)).rejects.toThrow(/share a community/);
    expect(await prisma.lendingRequest.count()).toBe(0);

    await expect(request(s.member.id)).resolves.toMatchObject({
      requesterId: s.member.id,
    });
  });

  it("returns no tagged items for a community the user is not in", async () => {
    const { items } = await getItemsByTagSlug({
      slug: "tools",
      userId: s.outsider.id,
      communityId: s.community.id,
    });

    expect(items).toEqual([]);
  });

  it("pauses item access while a community is archived", async () => {
    await prisma.community.update({
      where: { id: s.community.id },
      data: { isArchived: true },
    });

    for (const [name, loader, params, search] of itemLoaders(s)) {
      const { status } = await load(loader, s.member.id, params, search);
      expect(status, name).toBe(400);
    }
    expect((await post(borrowAction, s.member.id, itemParams(s))).status).toBe(
      400
    );
    await expect(
      requestToBorrowItem({ requesterId: s.member.id, itemId: s.item.id })
    ).rejects.toThrow(/share a community/);

    const search = await load(searchLoader, s.member.id, {}, "?search=ladder");
    expect(JSON.parse(search.body).items).toEqual([]);

    // The layout still explains why.
    const layout = await load(communityLoader, s.member.id, {
      communityId: s.community.id,
    });
    expect(JSON.parse(layout.body).community.isArchived).toBe(true);
  });

  it("forwards the legacy add-item page to the shared form", async () => {
    const { status, response } = await load(legacyNewItemLoader, s.member.id, {
      communityId: s.community.id,
    });

    expect(status).toBe(302);
    expect(response.headers.get("Location")).toBe("/items/new");
  });
});

describe("integration: borrower privacy", () => {
  let s: Scenario;

  beforeEach(async () => {
    await ensureTestDatabase();
    s = await createScenario();
    await prisma.lendingRequest.create({
      data: {
        itemId: s.item.id,
        itemOwnerId: s.owner.id,
        requesterId: s.borrower.id,
        status: "BORROWED",
        requestNote: "secret note",
      },
    });
  });

  it("hides who has an item from other members", async () => {
    await prisma.item.update({
      where: { id: s.item.id },
      data: { checkedOutTo: "Neighbour Sam" },
    });
    const loaders = [
      ...itemLoaders(s),
      ["search", searchLoader, {}, "?search=ladder"] as const,
    ];

    for (const [name, loader, params, search] of loaders) {
      const { status, body } = await load(loader, s.member.id, params, search);
      const data = JSON.parse(body);
      const item = data.item ?? data.items[0];

      expect(status, name).toBe(200);
      expect(body, name).not.toMatch(/@example\.com|Bo Borrower|secret note|Sam/);
      expect(body, name).not.toContain(s.borrower.id);
      expect(body, name).not.toMatch(/ownedCommunities|communityMemberships/);
      expect(
        getItemLendingDisplay(
          item.lendingRequests,
          item.isAvailable,
          item.checkedOutTo
        ).label,
        name
      ).toBe("Borrowed");
    }
  });

  it("still shows that an item is checked out outside the system", async () => {
    await prisma.lendingRequest.deleteMany();
    await prisma.item.update({
      where: { id: s.item.id },
      data: { checkedOutTo: "Neighbour Sam", isAvailable: false },
    });

    const { body } = await load(itemDetailLoader, s.member.id, itemParams(s));

    expect(body).not.toContain("Sam");
    renderWithLoaderData(<CommunityItemDetailPage />, JSON.parse(body));
    expect(screen.getByText("Checked out")).toBeInTheDocument();
  });

  it("keeps the viewer's own request and queue position", async () => {
    for (const requesterId of [s.owner.id, s.member.id]) {
      await prisma.lendingRequest.create({
        data: {
          itemId: s.item.id,
          itemOwnerId: s.owner.id,
          requesterId,
          createdAt: new Date(requesterId === s.member.id ? 2000 : 1000),
        },
      });
    }

    const { body } = await load(communityIndexLoader, s.member.id, {
      communityId: s.community.id,
    });
    const data = JSON.parse(body);

    expect(
      getQueuePositionForUser(data.items[0].lendingRequests, s.member.id)
    ).toEqual({ position: 2, total: 2 });
    renderWithLoaderData(<CommunityIndexPage />, data);
    expect(screen.getByRole("link", { name: "Pending" })).toHaveAttribute(
      "href",
      "/lending"
    );
  });

  it("labels nameless owners without exposing their email", async () => {
    await prisma.user.update({
      where: { id: s.owner.id },
      data: { name: null },
    });

    const { body } = await load(itemDetailLoader, s.member.id, itemParams(s));

    expect(JSON.parse(body).item.owner).toEqual({
      id: s.owner.id,
      name: "olive.owner",
    });
  });

  it("only returns communities shared with the viewer in search", async () => {
    const privateCommunity = await createCommunityWithOwner({
      ownerId: s.owner.id,
      name: "Private Circle",
    });

    const { body } = await load(searchLoader, s.member.id, {}, "?search=ladder");

    expect(JSON.parse(body).items[0].visibleCommunities).toEqual([
      { id: s.community.id, name: "Test Community" },
    ]);
    expect(body).not.toContain(privateCommunity.id);
  });
});
