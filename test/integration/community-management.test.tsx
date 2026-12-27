import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Test files run in parallel, so each one needs a database of its own.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-community-management.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({
  prisma: integrationPrisma,
}));

import type { FormHTMLAttributes, ReactNode } from "react";
import type { ActionFunction, LoaderFunction } from "@remix-run/node";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createCommunityInvite,
  joinCommunityFromInviteRedirect,
} from "~/models/community-invite.server";
import {
  getListedCommunities,
  getUserCommunities,
  requestToJoinCommunity,
} from "~/models/community.server";
import ManagePage, {
  action as manageAction,
  loader as manageLoader,
} from "~/routes/communities.$communityId.manage";
import InvitePage, {
  action as inviteAction,
  loader as inviteLoader,
} from "~/routes/invite.$token";
import ProfilePage, {
  action as profileAction,
  loader as profileLoader,
} from "~/routes/profile";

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
    useSearchParams: () => [new URLSearchParams(), () => {}],
  };
});

vi.mock("~/components/Layout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

async function post(
  handler: ActionFunction,
  userId: string,
  path: string,
  params: Record<string, string>,
  fields: Record<string, string>
) {
  const { response } = await invokeRouteHandler(handler, {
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

const postManage = (
  userId: string,
  communityId: string,
  fields: Record<string, string>
) =>
  post(
    manageAction,
    userId,
    `/communities/${communityId}/manage`,
    { communityId },
    fields
  );

const postProfile = (userId: string, fields: Record<string, string>) =>
  post(profileAction, userId, "/profile", {}, fields);

const postInvite = (userId: string, token: string) =>
  post(inviteAction, userId, `/invite/${token}`, { token }, {});

async function load(
  handler: LoaderFunction,
  userId: string,
  path: string,
  params: Record<string, string> = {}
) {
  const { response } = await invokeRouteHandler(handler, {
    request: await createAuthenticatedRequest(
      userId,
      `http://localhost${path}`
    ),
    params,
    context: {},
  });
  return response;
}

const getMembership = (userId: string, communityId: string) =>
  prisma.communityMembership.findUnique({
    where: { userId_communityId: { userId, communityId } },
  });

async function createLoan(
  requesterId: string,
  itemOwnerId: string,
  status: string
) {
  const item = await prisma.item.create({
    data: {
      name: `${status} item`,
      ownerId: itemOwnerId,
      isAvailable: false,
    },
  });
  return prisma.lendingRequest.create({
    data: { requesterId, itemOwnerId, itemId: item.id, status },
    include: { item: true },
  });
}

const getLoan = (id: string) =>
  prisma.lendingRequest.findUniqueOrThrow({
    where: { id },
    include: { item: true },
  });

async function setup() {
  await ensureTestDatabase();
  const owner = await createVerifiedUser({
    email: "owner@example.com",
    name: "Olive Owner",
  });
  const member = await createVerifiedUser({
    email: "member@example.com",
    name: "Mo Member",
  });
  const community = await createCommunityWithOwner({
    ownerId: owner.id,
    name: "Elm Street",
  });
  const membership = await addApprovedCommunityMember({
    communityId: community.id,
    userId: member.id,
  });
  return { owner, member, community, membership };
}

let owner: Awaited<ReturnType<typeof setup>>["owner"];
let member: Awaited<ReturnType<typeof setup>>["member"];
let community: Awaited<ReturnType<typeof setup>>["community"];
let membership: Awaited<ReturnType<typeof setup>>["membership"];

beforeEach(async () => {
  ({ owner, member, community, membership } = await setup());
});

describe("integration: membership approval is scoped to the community", () => {
  it("stops a user approving themselves via a community they own", async () => {
    const attacker = await createVerifiedUser({
      email: "attacker@example.com",
    });
    const pending = await requestToJoinCommunity({
      userId: attacker.id,
      communityId: community.id,
    });
    const attackerCommunity = await createCommunityWithOwner({
      ownerId: attacker.id,
    });

    const response = await postManage(attacker.id, attackerCommunity.id, {
      membershipId: pending.id,
      status: "APPROVED",
    });

    expect(response.status).toBe(404);
    expect((await getMembership(attacker.id, community.id))?.status).toBe(
      "PENDING"
    );
    expect(await prisma.notification.count()).toBe(0);
  });

  it("cannot remove or unblock memberships of another community", async () => {
    const otherOwner = await createVerifiedUser({ email: "other@example.com" });
    const otherCommunity = await createCommunityWithOwner({
      ownerId: otherOwner.id,
    });

    for (const intent of ["remove-member", "allow-rejoin"]) {
      const response = await postManage(otherOwner.id, otherCommunity.id, {
        intent,
        membershipId: membership.id,
      });
      expect(response.status).toBe(404);
    }
    expect((await getMembership(member.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });

  it("rejects unknown statuses, handled requests and the owner's own row", async () => {
    const ownerMembership = await getMembership(owner.id, community.id);

    const attempts: Record<string, string>[] = [
      { membershipId: membership.id, status: "OWNER" },
      { membershipId: membership.id, status: "REJECTED" },
      { membershipId: ownerMembership!.id, status: "REJECTED" },
      { membershipId: ownerMembership!.id, intent: "remove-member" },
    ];
    for (const fields of attempts) {
      const response = await postManage(owner.id, community.id, fields);
      expect(response.status).toBe(400);
    }

    expect((await getMembership(member.id, community.id))?.status).toBe(
      "APPROVED"
    );
    expect((await getMembership(owner.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });
});

describe("integration: removing a member", () => {
  it("removes the member, closes their requests and blocks re-entry", async () => {
    const oldInvite = await createCommunityInvite({
      communityId: community.id,
      createdById: member.id,
    });
    const request = await createLoan(owner.id, member.id, "PENDING");

    const response = await postManage(owner.id, community.id, {
      intent: "remove-member",
      membershipId: membership.id,
    });

    expect(response.status).toBe(302);
    expect((await getMembership(member.id, community.id))?.status).toBe(
      "REJECTED"
    );
    // The departing member owned the item, so the request is declined.
    const closed = await getLoan(request.id);
    expect(closed.status).toBe("REJECTED");
    expect(closed.item.isAvailable).toBe(true);
    expect(
      await prisma.notification.count({
        where: { userId: owner.id, type: "LENDING_REJECTED" },
      })
    ).toBe(1);
    expect(
      await prisma.communityInvite.findUnique({ where: { id: oldInvite.id } })
    ).toBeNull();

    // Neither a fresh invite nor a new request brings them back.
    const invite = await createCommunityInvite({
      communityId: community.id,
      createdById: owner.id,
    });
    const page = await load(inviteLoader, member.id, `/invite/${invite.token}`, {
      token: invite.token,
    });
    const pageData = await readJsonResponse<{ status: string }>(page);
    expect(pageData.status).toBe("blocked");
    renderWithLoaderData(<InvitePage />, pageData);
    expect(screen.getByText(/can't join elm street/i)).toBeInTheDocument();

    await postInvite(member.id, invite.token);
    await expect(
      joinCommunityFromInviteRedirect({
        userId: member.id,
        redirectTo: `/invite/${invite.token}`,
      })
    ).resolves.toBeNull();
    await expect(
      requestToJoinCommunity({ userId: member.id, communityId: community.id })
    ).rejects.toThrow("not accepting requests from you");
    expect((await getMembership(member.id, community.id))?.status).toBe(
      "REJECTED"
    );

    // Unless the owner lifts it.
    await postManage(owner.id, community.id, {
      intent: "allow-rejoin",
      membershipId: membership.id,
    });
    await postInvite(member.id, invite.token);
    expect((await getMembership(member.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });

  it("offers removal for members but not the owner, with a loan warning", async () => {
    await createLoan(member.id, owner.id, "BORROWED");
    const data = await readJsonResponse<{
      openLoanCounts: Record<string, number>;
    }>(
      await load(manageLoader, owner.id, `/communities/${community.id}/manage`, {
        communityId: community.id,
      })
    );
    expect(data.openLoanCounts[member.id]).toBe(1);

    renderWithLoaderData(<ManagePage />, data);
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmSpy);
    screen.getByRole("button", { name: "Remove" }).click();
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringMatching(/1 item is still on loan/)
    );
    vi.unstubAllGlobals();
  });
});

describe("integration: leaving a community", () => {
  it("closes open requests but leaves borrowed items trackable", async () => {
    const pending = await createLoan(member.id, owner.id, "PENDING");
    const approved = await createLoan(member.id, owner.id, "APPROVED");
    const incoming = await createLoan(owner.id, member.id, "APPROVED");
    const borrowed = await createLoan(member.id, owner.id, "BORROWED");

    const response = await postProfile(member.id, {
      action: "leave-community",
      communityId: community.id,
    });

    expect(response.status).toBe(302);
    expect(await getMembership(member.id, community.id)).toBeNull();

    for (const [loan, status] of [
      [pending, "CANCELLED"],
      [approved, "CANCELLED"],
      [incoming, "REJECTED"],
    ] as const) {
      const updated = await getLoan(loan.id);
      expect(updated.status).toBe(status);
      expect(updated.item.isAvailable).toBe(true);
    }

    const stillOut = await getLoan(borrowed.id);
    expect(stillOut.status).toBe("BORROWED");
    expect(stillOut.item.isAvailable).toBe(false);

    const notifications = await prisma.notification.findMany({
      where: { userId: owner.id },
    });
    expect(notifications.map((n) => n.type).sort()).toEqual([
      "LENDING_CANCELLED",
      "LENDING_CANCELLED",
      "LENDING_REJECTED",
    ]);
  });

  it("keeps requests with people they still share a community with", async () => {
    const second = await createCommunityWithOwner({ ownerId: member.id });
    await addApprovedCommunityMember({
      communityId: second.id,
      userId: owner.id,
    });
    const pending = await createLoan(member.id, owner.id, "PENDING");

    await postProfile(member.id, {
      action: "leave-community",
      communityId: community.id,
    });

    expect(await getMembership(member.id, community.id)).toBeNull();
    expect((await getLoan(pending.id)).status).toBe("PENDING");
  });

  it("does not let the owner leave", async () => {
    await postProfile(owner.id, {
      action: "leave-community",
      communityId: community.id,
    });

    expect((await getMembership(owner.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });

  it("cancels a pending join request but cannot clear a rejection", async () => {
    const applicant = await createVerifiedUser({
      email: "applicant@example.com",
    });
    const cancel = () =>
      postProfile(applicant.id, {
        action: "cancel-join-request",
        communityId: community.id,
      });

    const request = await requestToJoinCommunity({
      userId: applicant.id,
      communityId: community.id,
    });
    await prisma.communityMembership.update({
      where: { id: request.id },
      data: { status: "REJECTED" },
    });
    await cancel();
    expect((await getMembership(applicant.id, community.id))?.status).toBe(
      "REJECTED"
    );

    await prisma.communityMembership.update({
      where: { id: request.id },
      data: { status: "PENDING" },
    });
    await cancel();
    expect(await getMembership(applicant.id, community.id)).toBeNull();
  });

  it("shows leave to members and manage to the owner", async () => {
    renderWithLoaderData(
      <ProfilePage />,
      await readJsonResponse(await load(profileLoader, member.id, "/profile"))
    );
    expect(
      screen.getByRole("button", { name: "Leave community" })
    ).toBeInTheDocument();

    renderWithLoaderData(
      <ProfilePage />,
      await readJsonResponse(await load(profileLoader, owner.id, "/profile"))
    );
    expect(
      screen.queryByRole("button", { name: "Leave community" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage" })).toBeInTheDocument();
  });
});

describe("integration: editing and transferring a community", () => {
  it("edits the name, description and rules", async () => {
    const invalid = await postManage(owner.id, community.id, {
      intent: "update-details",
      name: "  ",
    });
    expect(invalid.status).toBe(400);

    const response = await postManage(owner.id, community.id, {
      intent: "update-details",
      name: "Oak Street",
      description: "",
      rules: "Return things clean",
    });
    expect(response.status).toBe(302);

    expect(
      await prisma.community.findUnique({ where: { id: community.id } })
    ).toMatchObject({
      name: "Oak Street",
      description: null,
      rules: "Return things clean",
      isListed: true,
    });
  });

  it("transfers ownership and keeps the previous owner as a member", async () => {
    const response = await postManage(owner.id, community.id, {
      intent: "transfer-ownership",
      newOwnerId: member.id,
    });
    expect(response.headers.get("Location")).toBe(
      `/communities/${community.id}`
    );

    const updated = await prisma.community.findUniqueOrThrow({
      where: { id: community.id },
    });
    expect(updated.ownerId).toBe(member.id);
    expect((await getMembership(owner.id, community.id))?.status).toBe(
      "APPROVED"
    );

    const denied = await postManage(owner.id, community.id, {
      intent: "update-details",
      name: "Mine again",
    });
    expect(denied.status).toBe(403);
  });

  it("only transfers to approved members", async () => {
    const applicant = await createVerifiedUser({
      email: "applicant@example.com",
    });
    await requestToJoinCommunity({
      userId: applicant.id,
      communityId: community.id,
    });

    await postManage(owner.id, community.id, {
      intent: "transfer-ownership",
      newOwnerId: applicant.id,
    });

    expect(
      (
        await prisma.community.findUniqueOrThrow({
          where: { id: community.id },
        })
      ).ownerId
    ).toBe(owner.id);
  });
});

describe("integration: invites and join requests", () => {
  it("asks for confirmation before joining, and approves a pending request", async () => {
    const guest = await createVerifiedUser({ email: "guest@example.com" });
    await requestToJoinCommunity({
      userId: guest.id,
      communityId: community.id,
    });
    const invite = await createCommunityInvite({
      communityId: community.id,
      createdById: member.id,
    });

    const page = await load(inviteLoader, guest.id, `/invite/${invite.token}`, {
      token: invite.token,
    });
    renderWithLoaderData(<InvitePage />, await readJsonResponse(page));
    expect(
      screen.getByRole("button", { name: "Join community" })
    ).toBeInTheDocument();
    expect((await getMembership(guest.id, community.id))?.status).toBe(
      "PENDING"
    );

    const joined = await postInvite(guest.id, invite.token);
    expect(joined.headers.get("Location")).toBe(`/communities/${community.id}`);
    expect((await getMembership(guest.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });

  it("does not demote a member who requests to join again", async () => {
    await requestToJoinCommunity({
      userId: member.id,
      communityId: community.id,
    });

    expect((await getMembership(member.id, community.id))?.status).toBe(
      "APPROVED"
    );
  });

  it("counts only approved members", async () => {
    for (const status of ["PENDING", "REJECTED"]) {
      const user = await createVerifiedUser({ email: `${status}@example.com` });
      await prisma.communityMembership.create({
        data: { userId: user.id, communityId: community.id, status },
      });
    }

    const [mine] = await getUserCommunities({ userId: owner.id });
    const [listed] = await getListedCommunities({ userId: owner.id });
    expect(mine._count.memberships).toBe(2);
    expect(listed._count.memberships).toBe(2);
  });
});

describe("integration: account deletion", () => {
  const deleteAccount = (
    user: { id: string; email: string },
    password = "password123"
  ) =>
    postProfile(user.id, {
      action: "delete-account",
      confirmEmail: user.email,
      password,
    });

  it("requires the current password", async () => {
    const response = await deleteAccount(member, "wrong-password");

    expect(response.status).toBe(400);
    expect(await readJsonResponse<{ error: string }>(response)).toEqual({
      error: "Current password is incorrect",
    });
    expect(
      await prisma.user.findUnique({ where: { id: member.id } })
    ).not.toBeNull();
  });

  it("is blocked while the user owns an active community with members", async () => {
    const blocked = await deleteAccount(owner);
    expect(blocked.status).toBe(400);
    expect(
      (await readJsonResponse<{ error: string }>(blocked)).error
    ).toMatch(/Elm Street.*Transfer ownership or archive/);
    expect(
      await prisma.community.findUnique({ where: { id: community.id } })
    ).not.toBeNull();

    await postManage(owner.id, community.id, {
      intent: "transfer-ownership",
      newOwnerId: member.id,
    });
    expect((await deleteAccount(owner)).status).toBe(302);
    expect(
      await prisma.user.findUnique({ where: { id: owner.id } })
    ).toBeNull();
    expect(
      await prisma.community.findUnique({ where: { id: community.id } })
    ).not.toBeNull();
  });

  it("frees up items the user had requested", async () => {
    const pending = await createLoan(member.id, owner.id, "PENDING");

    expect((await deleteAccount(member)).status).toBe(302);

    const item = await prisma.item.findUniqueOrThrow({
      where: { id: pending.itemId },
    });
    expect(item.isAvailable).toBe(true);
  });
});
