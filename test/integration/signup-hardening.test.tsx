import { vi } from "vitest";

const integrationPrisma = vi.hoisted(() => {
  const path = require("node:path") as typeof import("node:path");

  // Not test.db: test files run in parallel and each one resets its database.
  process.env.DATABASE_URL = `file:${path.join(
    process.cwd(),
    "prisma",
    "test-signup-hardening.db"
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

import type { FormHTMLAttributes } from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCommunityInvite } from "~/models/community-invite.server";
import { sendEmailVerificationEmail } from "~/models/email.server";
import { verifyLogin } from "~/models/user.server";
import JoinPage, { action as joinAction } from "~/routes/join";
import { action as loginAction } from "~/routes/login";
import { loader as verifyLayoutLoader } from "~/routes/verify-email";
import VerifyEmailTokenPage, {
  action as confirmAction,
  loader as confirmLoader,
} from "~/routes/verify-email.$token";
import { action as resendAction } from "~/routes/verify-email._index";
import { getUserId } from "~/session.server";
import { resetRateLimits } from "~/utils/rate-limit.server";

import { renderWithActionData, renderWithLoaderData } from "./render-route";
import {
  createCommunityWithOwner,
  createFormPost,
  createUserSessionCookie,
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

const EMAIL = "victim@example.com";
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  await ensureTestDatabase();
  vi.clearAllMocks();
  resetRateLimits();
  vi.stubEnv("TURNSTILE_SECRET", "test-turnstile-secret");
  vi.stubEnv("TURNSTILE_HOSTNAMES", "localhost");
  vi.stubEnv("TURNSTILE_SITEKEY", "0xTestSitekey");
  globalThis.fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ success: true, action: "signup", hostname: "localhost" }),
        { headers: { "Content-Type": "application/json" } }
      )
  ) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.unstubAllEnvs();
});

type ActionErrors = {
  errors: { password: string | null; confirmPassword: string | null };
};

function lastEmailedToken() {
  const { verifyUrl } = vi.mocked(sendEmailVerificationEmail).mock.lastCall![0];
  return new URL(verifyUrl).pathname.split("/").pop()!;
}

/** Signs up and returns the token from the emailed link. */
async function signUp(password: string, fields: Record<string, string> = {}) {
  const { response } = await invokeRouteHandler(joinAction, {
    request: await createFormPost("http://localhost/join", {
      name: "New Person",
      email: EMAIL,
      password,
      "cf-turnstile-response": "token",
      ...fields,
    }),
    params: {},
    context: {},
  });
  expect(response.status).toBe(200);
  return lastEmailedToken();
}

async function openLink(token: string) {
  const { response } = await invokeRouteHandler(confirmLoader, {
    request: new Request(`http://localhost/verify-email/${token}`),
    params: { token },
    context: {},
  });
  return response;
}

async function confirm(
  token: string,
  fields: Record<string, string>,
  { search = "", ip }: { search?: string; ip?: string } = {}
) {
  const request = await createFormPost(
    `http://localhost/verify-email/${token}${search}`,
    fields
  );
  if (ip) request.headers.set("Fly-Client-IP", ip);
  const { response } = await invokeRouteHandler(confirmAction, {
    request,
    params: { token },
    context: {},
  });
  return response;
}

function setNewPassword(token: string, password: string, confirmPassword = password) {
  return confirm(token, { intent: "new-password", password, confirmPassword });
}

async function logIn(password: string) {
  const { response } = await invokeRouteHandler(loginAction, {
    request: await createFormPost("http://localhost/login", {
      email: EMAIL,
      password,
    }),
    params: {},
    context: {},
  });
  return response;
}

async function passwordError(response: Response) {
  return (await readJsonResponse<ActionErrors>(response)).errors.password;
}

function findUser() {
  return prisma.user.findUniqueOrThrow({
    where: { email: EMAIL },
    include: { password: true, emailVerificationTokens: true },
  });
}

async function expectLoggedIn(response: Response, redirectTo = "/communities") {
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe(redirectTo);
  const cookie = response.headers.get("Set-Cookie") ?? "";
  const userId = await getUserId(
    new Request("http://localhost/", { headers: { Cookie: cookie } })
  );
  expect(userId).toBe((await findUser()).id);
}

describe("confirming an account from the emailed link", () => {
  it("does not verify or log in when the link is only opened", async () => {
    const token = await signUp("password123");

    const response = await openLink(token);

    expect(response.status).toBe(200);
    expect(response.headers.has("Set-Cookie")).toBe(false);
    const data = await readJsonResponse(response);
    expect(data).toEqual({ valid: true, email: EMAIL });
    const user = await findUser();
    expect(user.emailVerifiedAt).toBeNull();
    expect(user.emailVerificationTokens).toHaveLength(1);

    renderWithActionData(
      <VerifyEmailTokenPage />,
      undefined,
      new URLSearchParams(),
      data
    );
    expect(
      screen.getByRole("heading", { name: /confirm your account/i })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /didn't choose this password/i })
    ).toHaveAttribute("href", expect.stringContaining("choose=new-password"));
  });

  it("offers the new-password form", () => {
    renderWithActionData(
      <VerifyEmailTokenPage />,
      undefined,
      new URLSearchParams("choose=new-password"),
      { valid: true, email: EMAIL }
    );
    expect(screen.getByLabelText("New password")).toBeInTheDocument();
    expect(screen.getByLabelText("Confirm new password")).toBeInTheDocument();
  });

  it("verifies and logs in with the right password, once", async () => {
    const token = await signUp("password123");

    await expectLoggedIn(await confirm(token, { password: "password123" }));

    const user = await findUser();
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(user.emailVerificationTokens).toHaveLength(0);
    expect((await verifyLogin(EMAIL, "password123")).status).toBe("ok");

    expect(await readJsonResponse(await openLink(token))).toEqual({ valid: false });
    for (const reuse of [
      await confirm(token, { password: "password123" }),
      await setNewPassword(token, "another-password"),
    ]) {
      expect(reuse.status).toBe(400);
      expect(reuse.headers.has("Set-Cookie")).toBe(false);
      expect(await passwordError(reuse)).toMatch(/no longer valid/i);
    }
    expect((await verifyLogin(EMAIL, "password123")).status).toBe("ok");
  });

  it("follows a safe redirectTo only", async () => {
    let token = await signUp("password123");
    await expectLoggedIn(
      await confirm(
        token,
        { password: "password123" },
        { search: "?redirectTo=%2Fitems" }
      ),
      "/items"
    );

    await prisma.user.deleteMany();
    token = await signUp("password123");
    await expectLoggedIn(
      await confirm(
        token,
        { password: "password123" },
        { search: "?redirectTo=%2F%2Fevil.test" }
      )
    );
  });

  it("rejects a wrong password and limits guesses", async () => {
    const token = await signUp("password123");
    const guess = (password: string, ip: string) =>
      confirm(token, { password }, { ip });

    for (let i = 0; i < 10; i++) {
      const response = await guess(`wrong-password-${i}`, "1.1.1.1");
      expect(response.status).toBe(400);
      expect(response.headers.has("Set-Cookie")).toBe(false);
      expect(await passwordError(response)).toBe("That password doesn't match");
    }

    const limited = await guess("password123", "1.1.1.1");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect((await findUser()).emailVerifiedAt).toBeNull();

    // Someone elsewhere isn't locked out by those guesses.
    await expectLoggedIn(await guess("password123", "2.2.2.2"));
  });

  it("stops an attacker's password working once the victim sets their own", async () => {
    const token = await signUp("attacker-password");

    await expectLoggedIn(await setNewPassword(token, "victim-password"));

    const user = await findUser();
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(user.emailVerificationTokens).toHaveLength(0);

    const attacker = await logIn("attacker-password");
    expect(attacker.status).toBe(400);
    expect(attacker.headers.has("Set-Cookie")).toBe(false);
    await expectLoggedIn(await logIn("victim-password"));
  });

  it("applies the password rules to a new password", async () => {
    const token = await signUp("password123");
    const before = (await findUser()).password?.hash;

    const short = await setNewPassword(token, "short");
    expect(short.status).toBe(400);
    expect(await passwordError(short)).toMatch(/at least 8 characters/i);

    const mismatch = await setNewPassword(token, "new-password", "new-passwrod");
    expect(mismatch.status).toBe(400);
    const { errors } = await readJsonResponse<ActionErrors>(mismatch);
    expect(errors.confirmPassword).toMatch(/do not match/i);

    const user = await findUser();
    expect(user.password?.hash).toBe(before);
    expect(user.emailVerifiedAt).toBeNull();
    expect(user.emailVerificationTokens).toHaveLength(1);
  });

  it("rejects an expired link and accepts a resent one", async () => {
    const expired = await signUp("password123");
    await prisma.emailVerificationToken.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const data = await readJsonResponse(await openLink(expired));
    expect(data).toEqual({ valid: false });
    renderWithLoaderData(<VerifyEmailTokenPage />, data);
    expect(
      screen.getByRole("link", { name: /request a new verification link/i })
    ).toHaveAttribute("href", "/verify-email");
    expect((await confirm(expired, { password: "password123" })).status).toBe(400);
    expect((await setNewPassword(expired, "new-password")).status).toBe(400);
    expect((await findUser()).emailVerifiedAt).toBeNull();

    await invokeRouteHandler(resendAction, {
      request: await createFormPost("http://localhost/verify-email", {
        email: EMAIL,
      }),
      params: {},
      context: {},
    });
    const resent = lastEmailedToken();
    expect(resent).not.toBe(expired);
    await expectLoggedIn(await confirm(resent, { password: "password123" }));
  });

  it("keeps the membership from an invite used at signup", async () => {
    const owner = await createVerifiedUser({ email: "owner@example.com" });
    const community = await createCommunityWithOwner({ ownerId: owner.id });
    const invite = await createCommunityInvite({
      communityId: community.id,
      createdById: owner.id,
    });

    const token = await signUp("password123", {
      redirectTo: `/invite/${invite.token}`,
    });
    await expectLoggedIn(await confirm(token, { password: "password123" }));

    const membership = await prisma.communityMembership.findFirst({
      where: { communityId: community.id, userId: (await findUser()).id },
    });
    expect(membership?.status).toBe("APPROVED");
  });

  it("opens the link even when someone else is logged in on the device", async () => {
    const other = await createVerifiedUser({ email: "other@example.com" });
    const Cookie = await createUserSessionCookie(other.id);

    const visit = async (path: string, params: Record<string, string>) =>
      verifyLayoutLoader({
        request: new Request(`http://localhost${path}`, { headers: { Cookie } }),
        params,
        context: {},
      });

    expect(await visit("/verify-email/abc", { token: "abc" })).toBeNull();
    expect((await visit("/verify-email", {}))?.status).toBe(302);
  });

  it("mentions the password step after signup", () => {
    renderWithActionData(
      <JoinPage />,
      { submitted: true, email: EMAIL, communityJoined: false, errors: null },
      new URLSearchParams(),
      { turnstileSitekey: "0xTestSitekey" }
    );
    expect(
      screen.getByText(/enter the password you just chose/i)
    ).toBeInTheDocument();
  });
});
