import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Not test.db: test files run in parallel and each one resets its database.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-auth-admin.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({ prisma: integrationPrisma }));

vi.mock("~/models/email.server", () => ({
  sendPasswordResetEmail: vi.fn(),
  sendEmailVerificationEmail: vi.fn(),
  sendAccountExistsEmail: vi.fn(),
}));

import type { FormHTMLAttributes, ReactNode } from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCommunityInvite } from "~/models/community-invite.server";
import {
  sendAccountExistsEmail,
  sendEmailVerificationEmail,
  sendPasswordResetEmail,
} from "~/models/email.server";
import { verifyLogin } from "~/models/user.server";
import AdminCommunitiesPage, {
  loader as adminCommunitiesLoader,
} from "~/routes/admin.communities";
import AdminCommunityPage, {
  action as adminCommunityAction,
  loader as adminCommunityLoader,
} from "~/routes/admin.communities_.$communityId";
import AdminReportsPage, {
  loader as adminReportsLoader,
} from "~/routes/admin.reports";
import AdminUsersPage, {
  action as adminUsersAction,
  loader as adminUsersLoader,
} from "~/routes/admin.users";
import { action as forgotPasswordAction } from "~/routes/forgot-password";
import JoinPage, {
  action as joinAction,
  loader as joinLoader,
} from "~/routes/join";
import { action as loginAction } from "~/routes/login";
import ReportPage, {
  action as reportAction,
  loader as reportLoader,
} from "~/routes/report";
import { action as resetPasswordAction } from "~/routes/reset-password.$token";
import { action as resendVerificationAction } from "~/routes/verify-email._index";
import { resetRateLimits } from "~/utils/rate-limit.server";

import { renderWithActionData, renderWithLoaderData } from "./render-route";
import {
  addApprovedCommunityMember,
  createAuthenticatedFormPost,
  createAuthenticatedRequest,
  createCommunityWithOwner,
  createFormPost,
  createUnverifiedUser,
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

vi.mock("~/components/Layout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

beforeEach(async () => {
  await ensureTestDatabase();
  vi.clearAllMocks();
  resetRateLimits();
  delete process.env.APP_ORIGIN;
  process.env.TURNSTILE_SECRET = "test-turnstile-secret";
  process.env.TURNSTILE_HOSTNAMES = "localhost";
  process.env.TURNSTILE_SITEKEY = "0xTestSitekey";
  globalThis.fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          success: true,
          action: "signup",
          hostname: "localhost",
        }),
        { headers: { "Content-Type": "application/json" } }
      )
  ) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of [
    "APP_ORIGIN",
    "TURNSTILE_SECRET",
    "TURNSTILE_HOSTNAMES",
    "TURNSTILE_SITEKEY",
  ]) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

type Handler = Parameters<typeof invokeRouteHandler>[0];

async function submit(
  action: Handler,
  path: string,
  fields: Record<string, string>,
  { userId, params = {} }: { userId?: string; params?: Record<string, string> } = {}
) {
  const url = `http://localhost${path}`;
  const { response } = await invokeRouteHandler(action, {
    request: userId
      ? await createAuthenticatedFormPost(userId, url, fields)
      : await createFormPost(url, fields),
    params,
    context: {},
  });
  return response;
}

async function load(
  loader: Handler,
  path: string,
  userId: string,
  params: Record<string, string> = {}
) {
  const { response } = await invokeRouteHandler(loader, {
    request: await createAuthenticatedRequest(userId, `http://localhost${path}`),
    params,
    context: {},
  });
  return response;
}

function signUp(fields: Record<string, string>) {
  return submit(joinAction, "/join", {
    name: "New Person",
    password: "password123",
    "cf-turnstile-response": "token",
    ...fields,
  });
}

async function createWithRole(email: string, role: string) {
  const user = await createVerifiedUser({ email, name: email.split("@")[0] });
  return prisma.user.update({ where: { id: user.id }, data: { role } });
}

async function roleOf(id: string) {
  return (await prisma.user.findUniqueOrThrow({ where: { id } })).role;
}

describe("admin role changes", () => {
  function changeRole(actorId: string, userId: string, action: string) {
    return submit(
      adminUsersAction,
      "/admin/users",
      { userId, action },
      { userId: actorId }
    );
  }

  it.each([
    ["promote", "USER"],
    ["promote", "SUPER_ADMIN"],
    ["promote-super", "ADMIN"],
    ["demote", "ADMIN"],
    ["demote", "SUPER_ADMIN"],
  ])("stops a plain admin using %s on a %s", async (action, targetRole) => {
    const admin = await createWithRole("admin@example.com", "ADMIN");
    const target = await createWithRole("target@example.com", targetRole);

    const response = await changeRole(admin.id, target.id, action);

    expect(response.status).toBe(403);
    expect(await roleOf(target.id)).toBe(targetRole);
  });

  it("stops non-admins entirely", async () => {
    const user = await createVerifiedUser({ email: "user@example.com" });
    const response = await changeRole(user.id, user.id, "promote-super");
    expect(response.status).toBe(403);
    expect(await roleOf(user.id)).toBe("USER");
  });

  it("lets a super admin grant and remove roles", async () => {
    const superAdmin = await createWithRole("super@example.com", "SUPER_ADMIN");
    const target = await createVerifiedUser({ email: "target@example.com" });

    for (const [action, role] of [
      ["promote", "ADMIN"],
      ["promote-super", "SUPER_ADMIN"],
      ["demote", "USER"],
    ]) {
      const response = await changeRole(superAdmin.id, target.id, action);
      expect(response.status).toBe(302);
      expect(await roleOf(target.id)).toBe(role);
    }
  });

  it("stops anyone changing their own role, so the last super admin stays", async () => {
    const superAdmin = await createWithRole("super@example.com", "SUPER_ADMIN");
    const response = await changeRole(superAdmin.id, superAdmin.id, "demote");
    expect(response.status).toBe(403);
    expect(await roleOf(superAdmin.id)).toBe("SUPER_ADMIN");
  });

  it("rejects unknown users and actions", async () => {
    const superAdmin = await createWithRole("super@example.com", "SUPER_ADMIN");
    const target = await createVerifiedUser({ email: "target@example.com" });
    expect((await changeRole(superAdmin.id, "nope", "promote")).status).toBe(404);
    expect((await changeRole(superAdmin.id, target.id, "nope")).status).toBe(400);
  });

  it("offers role buttons only to super admins", async () => {
    const admin = await createWithRole("admin@example.com", "ADMIN");
    const superAdmin = await createWithRole("super@example.com", "SUPER_ADMIN");

    const asAdmin = await readJsonResponse(
      await load(adminUsersLoader, "/admin/users", admin.id)
    );
    renderWithLoaderData(<AdminUsersPage />, asAdmin);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    const asSuper = await readJsonResponse(
      await load(adminUsersLoader, "/admin/users", superAdmin.id)
    );
    renderWithLoaderData(<AdminUsersPage />, asSuper);
    expect(
      screen.getByRole("button", { name: /demote to user/i })
    ).toBeInTheDocument();
  });
});

describe("admin community management", () => {
  async function setup() {
    const admin = await createWithRole("admin@example.com", "ADMIN");
    const owner = await createVerifiedUser({ email: "owner@example.com" });
    const member = await createVerifiedUser({ email: "member@example.com" });
    const pending = await createVerifiedUser({ email: "pending@example.com" });
    const community = await createCommunityWithOwner({
      ownerId: owner.id,
      name: "Tool Library",
    });
    await addApprovedCommunityMember({
      communityId: community.id,
      userId: member.id,
    });
    await prisma.communityMembership.create({
      data: { communityId: community.id, userId: pending.id },
    });
    for (const [name, ownerId] of [
      ["Drill", member.id],
      ["Saw", owner.id],
      ["Not shared", pending.id],
    ]) {
      await prisma.item.create({ data: { name, ownerId } });
    }
    return { admin, owner, community };
  }

  it("shows a non-member admin the community and its approved member count", async () => {
    const { admin, community } = await setup();

    const list = await readJsonResponse<{
      communities: { memberCount: number }[];
    }>(await load(adminCommunitiesLoader, "/admin/communities", admin.id));
    expect(list.communities[0].memberCount).toBe(2);
    renderWithLoaderData(<AdminCommunitiesPage />, list);
    expect(screen.getByRole("link", { name: /view details/i })).toHaveAttribute(
      "href",
      `/admin/communities/${community.id}`
    );

    const detail = await readJsonResponse<{
      community: { memberCount: number; itemCount: number };
    }>(
      await load(
        adminCommunityLoader,
        `/admin/communities/${community.id}`,
        admin.id,
        { communityId: community.id }
      )
    );
    expect(detail.community).toMatchObject({ memberCount: 2, itemCount: 2 });
    renderWithLoaderData(<AdminCommunityPage />, detail);
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
  });

  it("archives and restores, for admins only", async () => {
    const { admin, owner, community } = await setup();
    const path = `/admin/communities/${community.id}`;
    const params = { communityId: community.id };
    const isArchived = async () =>
      (await prisma.community.findUniqueOrThrow({ where: { id: community.id } }))
        .isArchived;

    const denied = await submit(
      adminCommunityAction,
      path,
      { intent: "archive" },
      { userId: owner.id, params }
    );
    expect(denied.status).toBe(403);
    expect(await isArchived()).toBe(false);

    for (const [intent, expected] of [
      ["archive", true],
      ["restore", false],
    ] as const) {
      const response = await submit(
        adminCommunityAction,
        path,
        { intent },
        { userId: admin.id, params }
      );
      expect(response.status).toBe(302);
      expect(await isArchived()).toBe(expected);
    }
  });
});

describe("report targets", () => {
  async function setup() {
    const reporter = await createVerifiedUser({ email: "reporter@example.com" });
    const member = await createVerifiedUser({ email: "sam@example.com", name: "Sam" });
    const nameless = await createVerifiedUser({ email: "nameless@example.com" });
    const stranger = await createVerifiedUser({ email: "stranger@example.com", name: "Stranger" });
    const community = await createCommunityWithOwner({
      ownerId: member.id,
      name: "Book Club",
    });
    for (const user of [reporter, nameless]) {
      await addApprovedCommunityMember({
        communityId: community.id,
        userId: user.id,
      });
    }
    const otherCommunity = await createCommunityWithOwner({
      ownerId: stranger.id,
      name: "Elsewhere",
    });
    return { reporter, member, stranger, community, otherCommunity };
  }

  function report(userId: string, target: string) {
    return submit(
      reportAction,
      "/report",
      { target, reason: "Other", description: "Details" },
      { userId }
    );
  }

  it("lists shared communities and members without exposing emails", async () => {
    const { reporter, member } = await setup();
    const response = await load(
      reportLoader,
      `/report?userId=${member.id}`,
      reporter.id
    );
    const text = await response.text();
    expect(text).not.toContain("@example.com");

    const data = JSON.parse(text);
    expect(data.communities.map((c: any) => c.label)).toEqual(["Book Club"]);
    expect(data.members.map((m: any) => m.label)).toEqual([
      "Member without a display name (Book Club)",
      "Sam (Book Club)",
    ]);

    renderWithLoaderData(<ReportPage />, data);
    expect(screen.getByLabelText(/who or what/i)).toHaveValue(
      `USER:${member.id}`
    );
  });

  it("preselects only targets the reporter can see", async () => {
    const { reporter, stranger, community } = await setup();
    const preselected = async (query: string) =>
      (
        await readJsonResponse<{ defaultTarget: string }>(
          await load(reportLoader, `/report?${query}`, reporter.id)
        )
      ).defaultTarget;

    expect(await preselected(`communityId=${community.id}`)).toBe(
      `COMMUNITY:${community.id}`
    );
    expect(await preselected(`userId=${stranger.id}`)).toBe("");
  });

  it("stores valid targets and shows them to admins", async () => {
    const { reporter, member, community } = await setup();
    const admin = await createWithRole("admin@example.com", "ADMIN");

    for (const target of [`USER:${member.id}`, `COMMUNITY:${community.id}`, "GENERAL"]) {
      const response = await report(reporter.id, target);
      expect(response.headers.get("Location")).toBe("/report/success");
    }

    const data = await readJsonResponse(
      await load(adminReportsLoader, "/admin/reports", admin.id)
    );
    renderWithLoaderData(<AdminReportsPage />, data);
    expect(screen.getByRole("link", { name: "Sam" })).toHaveAttribute(
      "href",
      `/admin/users/${member.id}`
    );
    expect(screen.getByRole("link", { name: "Book Club" })).toHaveAttribute(
      "href",
      `/admin/communities/${community.id}`
    );
    expect(screen.getByText("Not specified")).toBeInTheDocument();
  });

  it("rejects targets outside the reporter's communities", async () => {
    const { reporter, stranger, otherCommunity } = await setup();

    for (const target of [
      `USER:${stranger.id}`,
      `USER:${reporter.id}`,
      `COMMUNITY:${otherCommunity.id}`,
      "ITEM:1",
      "",
    ]) {
      expect((await report(reporter.id, target)).status).toBe(400);
    }
    expect(await prisma.report.count()).toBe(0);
  });
});

describe("rate limiting", () => {
  it("returns 429 after repeated failed logins", async () => {
    await createVerifiedUser({ email: "user@example.com" });
    const attempt = (password: string) =>
      submit(loginAction, "/login", { email: "user@example.com", password });

    for (let i = 0; i < 10; i++) {
      expect((await attempt("wrong-password")).status).toBe(400);
    }

    const blocked = await attempt("password123");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    const data = await readJsonResponse<{ errors: { email: string } }>(blocked);
    expect(data.errors.email).toMatch(/too many attempts/i);
  });

  it("clears the count after a successful login", async () => {
    await createVerifiedUser({ email: "user@example.com" });
    const attempt = (password: string) =>
      submit(loginAction, "/login", { email: "user@example.com", password });

    for (let i = 0; i < 9; i++) await attempt("wrong-password");
    expect((await attempt("password123")).status).toBe(302);
    expect((await attempt("wrong-password")).status).toBe(400);
  });

  it.each([
    ["forgot-password", forgotPasswordAction],
    ["verify-email", resendVerificationAction],
  ])("limits %s emails", async (path, action) => {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const response = await submit(action, `/${path}`, {
        email: "user@example.com",
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe("emailed links and email case", () => {
  it("builds links from APP_ORIGIN, not the request", async () => {
    process.env.APP_ORIGIN = "https://share-stuff.com";
    await createVerifiedUser({ email: "user@example.com" });
    await signUp({ email: "new@example.com" });
    await submit(forgotPasswordAction, "/forgot-password", {
      email: "user@example.com",
    });
    await submit(resendVerificationAction, "/verify-email", {
      email: "new@example.com",
    });

    expect(sendPasswordResetEmail).toHaveBeenCalledWith({
      to: "user@example.com",
      resetUrl: expect.stringMatching(
        /^https:\/\/share-stuff\.com\/reset-password\//
      ),
    });
    expect(sendEmailVerificationEmail).toHaveBeenCalledTimes(2);
    for (const [args] of vi.mocked(sendEmailVerificationEmail).mock.calls) {
      expect(args.verifyUrl).toMatch(/^https:\/\/share-stuff\.com\/verify-email\//);
    }
  });

  it("treats differently-cased emails as one account", async () => {
    await signUp({ email: " Mixed@Example.com " });
    await signUp({ email: "mixed@example.com" });
    const user = await prisma.user.findFirstOrThrow();
    expect(await prisma.user.count()).toBe(1);
    expect(user.email).toBe("mixed@example.com");
    expect((await verifyLogin("MIXED@example.com", "password123")).status).toBe(
      "unverified"
    );
  });

  it("still finds older accounts stored with capitals", async () => {
    const user = await createVerifiedUser({ email: "legacy@example.com" });
    await prisma.user.update({
      where: { id: user.id },
      data: { email: "Legacy@Example.com" },
    });

    for (const email of ["Legacy@Example.com", "legacy@example.com"]) {
      expect((await verifyLogin(email, "password123")).status).toBe("ok");
    }
    await signUp({ email: "legacy@example.com" });
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("signup with a taken email", () => {
  it("responds identically for verified accounts and emails the owner", async () => {
    const inviter = await createVerifiedUser({ email: "inviter@example.com" });
    const community = await createCommunityWithOwner({ ownerId: inviter.id });
    const invite = await createCommunityInvite({
      communityId: community.id,
      createdById: inviter.id,
    });
    const redirectTo = `/invite/${invite.token}`;
    const existing = await createVerifiedUser({
      email: "taken@example.com",
      name: "Original",
    });

    const fresh = await signUp({ email: "fresh@example.com", redirectTo });
    const taken = await signUp({
      email: "taken@example.com",
      password: "attacker-password",
      redirectTo,
    });

    expect(taken.status).toBe(fresh.status);
    expect(await taken.json()).toEqual({
      ...(await fresh.json()),
      email: "taken@example.com",
    });
    expect(sendAccountExistsEmail).toHaveBeenCalledWith({
      to: "taken@example.com",
      loginUrl: "http://localhost/login",
      resetUrl: "http://localhost/forgot-password",
    });

    // The existing account is untouched and not added to the community.
    expect((await verifyLogin("taken@example.com", "password123")).status).toBe("ok");
    const after = await prisma.user.findUniqueOrThrow({
      where: { id: existing.id },
      include: { communityMemberships: true },
    });
    expect(after.name).toBe("Original");
    expect(after.communityMemberships).toEqual([]);
  });

  it("replaces an unverified signup and invalidates its links", async () => {
    await signUp({
      email: "victim@example.com",
      name: "Attacker",
      password: "attacker-password",
    });
    const oldToken = await prisma.emailVerificationToken.findFirstOrThrow();

    const response = await signUp({
      email: "victim@example.com",
      name: "Victim",
      password: "victim-password",
    });
    expect(response.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "victim@example.com" },
      include: { emailVerificationTokens: true },
    });
    expect(user.name).toBe("Victim");
    expect(user.emailVerificationTokens).toHaveLength(1);
    expect(user.emailVerificationTokens[0].token).not.toBe(oldToken.token);
    expect(
      (await verifyLogin("victim@example.com", "attacker-password")).status
    ).toBe("invalid");
    expect(
      (await verifyLogin("victim@example.com", "victim-password")).status
    ).toBe("unverified");
  });
});

describe("password reset", () => {
  it("verifies the email, so the user can log in again", async () => {
    const user = await createUnverifiedUser({ email: "user@example.com" });
    await submit(forgotPasswordAction, "/forgot-password", {
      email: "user@example.com",
    });
    const { token } = await prisma.passwordResetToken.findFirstOrThrow({
      where: { userId: user.id },
    });

    const response = await submit(
      resetPasswordAction,
      `/reset-password/${token}`,
      { password: "new-password", confirmPassword: "new-password" },
      { params: { token } }
    );

    expect(response.status).toBe(302);
    expect((await verifyLogin("user@example.com", "new-password")).status).toBe("ok");
  });
});

describe("signup without Turnstile configured", () => {
  it("explains that signup is unavailable and warns once", async () => {
    delete process.env.TURNSTILE_SECRET;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { response: loaded } = await invokeRouteHandler(joinLoader, {
      request: new Request("http://localhost/join"),
      params: {},
      context: {},
    });
    const response = await signUp({ email: "new@example.com" });

    expect(response.status).toBe(503);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("TURNSTILE_SECRET");
    warn.mockRestore();
    expect(await prisma.user.count()).toBe(0);

    renderWithActionData(
      <JoinPage />,
      undefined,
      new URLSearchParams(),
      await loaded.json()
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /signup is temporarily unavailable/i
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
