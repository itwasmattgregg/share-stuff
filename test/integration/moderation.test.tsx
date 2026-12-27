import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Not test.db: test files run in parallel and each one resets its database.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-moderation.db"
  )}`;
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? "integration-test-session-secret";

  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");

  return new PrismaClient();
});

vi.mock("~/db.server", () => ({ prisma: integrationPrisma }));

import type { FormHTMLAttributes, ReactNode } from "react";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { getAuditLog, recordAdminAction } from "~/models/audit.server";
import AdminAuditPage, { loader as auditLoader } from "~/routes/admin.audit";
import AdminCommunityPage, {
  action as adminCommunityAction,
  loader as adminCommunityLoader,
} from "~/routes/admin.communities_.$communityId";
import { action as adminReportsAction } from "~/routes/admin.reports";
import { action as adminUsersAction } from "~/routes/admin.users";
import AdminUserPage, {
  action as adminUserAction,
  loader as adminUserLoader,
} from "~/routes/admin.users_.$userId";
import ManagePage, {
  action as manageAction,
  loader as manageLoader,
} from "~/routes/communities.$communityId.manage";
import GuidelinesPage from "~/routes/guidelines";
import LoginPage, {
  action as loginAction,
  loader as loginLoader,
} from "~/routes/login";
import { loader as notificationsLoader } from "~/routes/notifications";
import { getUser, getUserId, sessionStorage } from "~/session.server";
import { resetRateLimits } from "~/utils/rate-limit.server";

import { renderWithActionData, renderWithLoaderData } from "./render-route";
import {
  addApprovedCommunityMember,
  createAuthenticatedFormPost,
  createAuthenticatedRequest,
  createCommunityWithOwner,
  createFormPost,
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
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="layout">{children}</div>
  ),
}));

beforeEach(async () => {
  await ensureTestDatabase();
  await prisma.adminAuditLog.deleteMany();
  resetRateLimits();
});

type Handler = Parameters<typeof invokeRouteHandler>[0];

async function submit(
  action: Handler,
  path: string,
  fields: Record<string, string>,
  userId?: string,
  params: Record<string, string> = {}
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

async function createWithRole(name: string, role = "USER") {
  const user = await createVerifiedUser({ email: `${name}@example.com`, name });
  return prisma.user.update({ where: { id: user.id }, data: { role } });
}

function moderate(
  actorId: string,
  targetId: string,
  fields: Record<string, string>
) {
  return submit(adminUserAction, `/admin/users/${targetId}`, fields, actorId, {
    userId: targetId,
  });
}

const suspend = (actorId: string, targetId: string, reason = "Harassment") =>
  moderate(actorId, targetId, { intent: "suspend", reason });
const reinstate = (actorId: string, targetId: string) =>
  moderate(actorId, targetId, { intent: "reinstate" });

async function isSuspended(id: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id } });
  return user.suspendedAt !== null;
}

const auditRows = () =>
  prisma.adminAuditLog.findMany({ orderBy: { createdAt: "asc" } });

describe("suspension rules", () => {
  it.each([
    ["USER", "USER", 403],
    ["ADMIN", "USER", 302],
    ["ADMIN", "ADMIN", 403],
    ["ADMIN", "SUPER_ADMIN", 403],
    ["SUPER_ADMIN", "USER", 302],
    ["SUPER_ADMIN", "ADMIN", 302],
    ["SUPER_ADMIN", "SUPER_ADMIN", 403],
  ])("%s suspending %s returns %i", async (actorRole, targetRole, status) => {
    const actor = await createWithRole("actor", actorRole);
    const target = await createWithRole("target", targetRole);

    expect((await suspend(actor.id, target.id)).status).toBe(status);
    expect(await isSuspended(target.id)).toBe(status === 302);
    expect(await auditRows()).toHaveLength(status === 302 ? 1 : 0);
  });

  it.each(["ADMIN", "SUPER_ADMIN"])("stops %s suspending themselves", async (role) => {
    const actor = await createWithRole("actor", role);
    expect((await suspend(actor.id, actor.id)).status).toBe(403);
    expect(await isSuspended(actor.id)).toBe(false);
  });

  it("lets only a super admin reinstate an admin", async () => {
    const superAdmin = await createWithRole("super", "SUPER_ADMIN");
    const admin = await createWithRole("admin", "ADMIN");
    const target = await createWithRole("target", "ADMIN");
    await suspend(superAdmin.id, target.id);

    expect((await reinstate(admin.id, target.id)).status).toBe(403);
    expect(await isSuspended(target.id)).toBe(true);
    expect((await reinstate(superAdmin.id, target.id)).status).toBe(302);
    expect(await isSuspended(target.id)).toBe(false);
  });

  it("requires a reason and a change of state", async () => {
    const admin = await createWithRole("admin", "ADMIN");
    const target = await createWithRole("target");

    expect((await suspend(admin.id, target.id, "  ")).status).toBe(400);
    expect((await reinstate(admin.id, target.id)).status).toBe(400);
    expect((await suspend(admin.id, "nobody")).status).toBe(404);
    expect(await isSuspended(target.id)).toBe(false);

    await suspend(admin.id, target.id);
    expect((await suspend(admin.id, target.id)).status).toBe(400);
  });

  it("won't promote a suspended account", async () => {
    const superAdmin = await createWithRole("super", "SUPER_ADMIN");
    const target = await createWithRole("target");
    await suspend(superAdmin.id, target.id);

    const response = await submit(
      adminUsersAction,
      "/admin/users",
      { userId: target.id, action: "promote" },
      superAdmin.id
    );
    expect(response.status).toBe(403);
  });
});

describe("suspension enforcement", () => {
  async function setup() {
    const admin = await createWithRole("admin", "ADMIN");
    const target = await createWithRole("target");
    return { admin, target };
  }

  const logIn = (password = "password123") =>
    submit(loginAction, "/login", { email: "target@example.com", password });

  it("blocks login, only revealing why after the right password", async () => {
    const { admin, target } = await setup();
    await suspend(admin.id, target.id);

    const response = await logIn();
    expect(response.status).toBe(403);
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect((await readJsonResponse<any>(response)).errors.email).toBe(
      "This account has been suspended."
    );

    expect((await readJsonResponse<any>(await logIn("wrong-password"))).errors.email).toBe(
      "Invalid email or password"
    );
  });

  it("ends an existing session without a redirect loop", async () => {
    const { admin, target } = await setup();
    expect((await load(notificationsLoader, "/notifications", target.id)).status).toBe(200);
    await suspend(admin.id, target.id);

    const response = await load(notificationsLoader, "/notifications", target.id);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?suspended=1");
    const session = await sessionStorage.getSession(
      response.headers.get("Set-Cookie")
    );
    expect(session.get("userId")).toBeUndefined();

    // Even a browser that kept the old cookie stays on the login page.
    const stale = (path: string) =>
      createAuthenticatedRequest(target.id, `http://localhost${path}`);
    expect((await load(loginLoader, "/login?suspended=1", target.id)).status).toBe(200);
    expect(await getUser(await stale("/login?suspended=1"))).toBeNull();
    expect(await getUserId(await stale("/join"))).toBeUndefined();
    const thrown = await getUser(await stale("/guidelines")).catch((e) => e);
    expect(thrown.headers.get("Location")).toBe("/login?suspended=1");
  });

  it("explains the suspension on the login page", () => {
    renderWithActionData(
      <LoginPage />,
      undefined,
      new URLSearchParams("suspended=1")
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /this account has been suspended/i
    );
  });

  it("restores access when reinstated", async () => {
    const { admin, target } = await setup();
    await suspend(admin.id, target.id);
    await reinstate(admin.id, target.id);

    const response = await logIn();
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/communities");
    expect((await load(notificationsLoader, "/notifications", target.id)).status).toBe(200);
  });
});

describe("audit log", () => {
  it("records each action with its actor and target", async () => {
    const superAdmin = await createWithRole("super", "SUPER_ADMIN");
    const target = await createWithRole("target");
    const community = await createCommunityWithOwner({ ownerId: target.id });
    const report = await prisma.report.create({
      data: {
        reportType: "USER",
        targetId: target.id,
        reason: "Spam",
        description: "Details",
        reporterId: superAdmin.id,
      },
    });
    const communityAction = (intent: string) =>
      submit(
        adminCommunityAction,
        `/admin/communities/${community.id}`,
        { intent },
        superAdmin.id,
        { communityId: community.id }
      );
    const resolve = (reportId: string) =>
      submit(
        adminReportsAction,
        "/admin/reports",
        { reportId, status: "RESOLVED" },
        superAdmin.id
      );

    await submit(
      adminUsersAction,
      "/admin/users",
      { userId: target.id, action: "promote" },
      superAdmin.id
    );
    await suspend(superAdmin.id, target.id, "Rude");
    await reinstate(superAdmin.id, target.id);
    await communityAction("archive");
    await communityAction("archive"); // no change, no entry
    await communityAction("restore");
    await resolve(report.id);
    await resolve(report.id); // no change, no entry
    expect((await resolve("missing")).status).toBe(404);

    const rows = await auditRows();
    expect(
      rows.map((row) => [row.action, row.targetType, row.targetId, row.details])
    ).toEqual([
      ["ROLE_CHANGED", "USER", target.id, "USER → ADMIN"],
      ["USER_SUSPENDED", "USER", target.id, "Rude"],
      ["USER_REINSTATED", "USER", target.id, null],
      ["COMMUNITY_ARCHIVED", "COMMUNITY", community.id, null],
      ["COMMUNITY_RESTORED", "COMMUNITY", community.id, null],
      ["REPORT_STATUS_CHANGED", "REPORT", report.id, "PENDING → RESOLVED"],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        actorId: superAdmin.id,
        actorEmail: "super@example.com",
      });
    }

    // Shown on the pages of the user and community they concern.
    const userData = await readJsonResponse(
      await load(adminUserLoader, `/admin/users/${target.id}`, superAdmin.id, {
        userId: target.id,
      })
    );
    renderWithLoaderData(<AdminUserPage />, userData);
    expect(screen.getByText("Suspended account")).toBeInTheDocument();
    expect(screen.queryByText("Archived community")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Suspend Account" })).toBeInTheDocument();

    const communityData = await readJsonResponse(
      await load(
        adminCommunityLoader,
        `/admin/communities/${community.id}`,
        superAdmin.id,
        { communityId: community.id }
      )
    );
    renderWithLoaderData(<AdminCommunityPage />, communityData);
    expect(screen.getByText("Archived community")).toBeInTheDocument();
  });

  it("shows open reports, and hides the suspend form from admins who can't use it", async () => {
    const admin = await createWithRole("admin", "ADMIN");
    const target = await createWithRole("target", "ADMIN");
    for (const [reason, status] of [
      ["Still open", "UNDER_REVIEW"],
      ["Old news", "DISMISSED"],
    ]) {
      await prisma.report.create({
        data: {
          reportType: "USER",
          targetId: target.id,
          reason,
          description: "Details",
          status,
          reporterId: admin.id,
        },
      });
    }

    const response = await load(
      adminUserLoader,
      `/admin/users/${target.id}`,
      admin.id,
      { userId: target.id }
    );
    renderWithLoaderData(<AdminUserPage />, await readJsonResponse(response));
    expect(screen.getByText("Still open")).toBeInTheDocument();
    expect(screen.queryByText("Old news")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText(/only super admins can suspend/i)).toBeInTheDocument();
  });

  it("is paginated, filterable and admin-only", async () => {
    const admin = await createWithRole("admin", "ADMIN");
    const user = await createWithRole("user");
    for (let i = 0; i < 27; i++) {
      await recordAdminAction({
        actorId: admin.id,
        action: "USER_REINSTATED",
        targetType: "USER",
        targetId: user.id,
        targetLabel: `entry ${i}`,
      });
    }
    await recordAdminAction({
      actorId: admin.id,
      action: "COMMUNITY_ARCHIVED",
      targetType: "COMMUNITY",
      targetId: "gone",
      targetLabel: "Gone Club",
    });

    expect((await load(auditLoader, "/admin/audit", user.id)).status).toBe(403);

    const page = async (query: string) =>
      readJsonResponse<any>(
        await load(auditLoader, `/admin/audit${query}`, admin.id)
      );
    const first = await page("");
    expect(first.entries).toHaveLength(25);
    expect(first.entries[0].targetLabel).toBe("Gone Club");
    expect(first.hasOlder).toBe(true);
    const second = await page("?page=2");
    expect(second.entries).toHaveLength(3);
    expect(second.hasOlder).toBe(false);
    expect((await page("?page=nonsense")).page).toBe(1);

    const communities = await page("?type=COMMUNITY");
    expect(communities.entries).toHaveLength(1);
    renderWithLoaderData(<AdminAuditPage />, communities);
    expect(screen.getByText("Gone Club (deleted)")).toBeInTheDocument();
  });

  it("keeps entries readable after the admin's account is deleted", async () => {
    const admin = await createWithRole("admin", "ADMIN");
    const target = await createWithRole("target");
    await suspend(admin.id, target.id);
    await prisma.user.delete({ where: { id: admin.id } });

    const { entries } = await getAuditLog({ targetId: target.id });
    expect(entries).toEqual([
      expect.objectContaining({ actorId: null, actorEmail: "admin@example.com" }),
    ]);
  });
});

describe("admin-only archive", () => {
  async function setup() {
    const admin = await createWithRole("admin", "ADMIN");
    const owner = await createWithRole("owner");
    const member = await createWithRole("member");
    const community = await createCommunityWithOwner({ ownerId: owner.id });
    await addApprovedCommunityMember({
      communityId: community.id,
      userId: member.id,
    });
    const params = { communityId: community.id };
    const managePath = `/communities/${community.id}/manage`;

    return {
      asAdmin: (intent: string) =>
        submit(
          adminCommunityAction,
          `/admin/communities/${community.id}`,
          { intent },
          admin.id,
          params
        ),
      asOwner: (isArchived: boolean) =>
        submit(
          manageAction,
          managePath,
          { intent: "set-archived", isArchived: String(isArchived) },
          owner.id,
          params
        ),
      renderManagePage: async () =>
        renderWithLoaderData(
          <ManagePage />,
          await readJsonResponse(
            await load(manageLoader, managePath, owner.id, params)
          )
        ),
      state: () =>
        prisma.community.findUniqueOrThrow({
          where: { id: community.id },
          select: { isArchived: true, archivedByAdmin: true },
        }),
    };
  }

  it("stops the owner restoring an admin's archive", async () => {
    const { asAdmin, asOwner, renderManagePage, state } = await setup();
    await asAdmin("archive");
    expect(await state()).toEqual({ isArchived: true, archivedByAdmin: true });

    await asOwner(false);
    expect(await state()).toEqual({ isArchived: true, archivedByAdmin: true });
    // Archiving it again mustn't turn it into an owner's archive.
    await asOwner(true);
    await asOwner(false);
    expect(await state()).toEqual({ isArchived: true, archivedByAdmin: true });

    await renderManagePage();
    expect(screen.getByText("Archived by an administrator")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /restore community/i })
    ).not.toBeInTheDocument();

    await asAdmin("restore");
    expect(await state()).toEqual({ isArchived: false, archivedByAdmin: false });
  });

  it("lets the owner restore their own archive, unless an admin blocks it", async () => {
    const { asAdmin, asOwner, renderManagePage, state } = await setup();
    await asOwner(true);
    expect(await state()).toEqual({ isArchived: true, archivedByAdmin: false });
    await renderManagePage();
    expect(
      screen.getByRole("button", { name: /restore community/i })
    ).toBeInTheDocument();
    await asOwner(false);
    expect(await state()).toEqual({ isArchived: false, archivedByAdmin: false });
    expect(await auditRows()).toHaveLength(0);

    await asOwner(true);
    await asAdmin("archive");
    await asOwner(false);
    expect(await state()).toEqual({ isArchived: true, archivedByAdmin: true });
  });
});

it("shows the guidelines inside the app layout", () => {
  renderWithLoaderData(<GuidelinesPage />, undefined);
  expect(screen.getByTestId("layout")).toHaveTextContent(/suspend an account/i);
});
