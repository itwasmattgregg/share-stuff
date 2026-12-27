import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useActionData, useSearchParams } from "@remix-run/react";
import { useEffect, useRef } from "react";

import ShareStuffLogo from "~/components/ShareStuffLogo";
import { verifyLogin } from "~/models/user.server";
import { createUserSession, getUserId } from "~/session.server";
import { safeRedirect, validateEmail } from "~/utils";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";
import {
  clearRateLimit,
  consumeRateLimit,
  rateLimitMessage,
  rateLimitResponseInit,
} from "~/utils/rate-limit.server";

const SUSPENDED_MESSAGE = "This account has been suspended.";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await getUserId(request);
  const url = new URL(request.url);
  const redirectTo = safeRedirect(
    url.searchParams.get("redirectTo"),
    "/communities"
  );
  if (userId) return redirect(redirectTo);
  return json({});
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const formData = await request.formData();
  const email = formData.get("email");
  const password = formData.get("password");
  const redirectTo = safeRedirect(formData.get("redirectTo"), "/communities");
  const remember = formData.get("remember");

  if (!validateEmail(email)) {
    return json(
      { errors: { email: "Email is invalid", password: null } },
      { status: 400 }
    );
  }

  if (typeof password !== "string" || password.length === 0) {
    return json(
      { errors: { email: null, password: "Password is required" } },
      { status: 400 }
    );
  }

  if (password.length < 8) {
    return json(
      { errors: { email: null, password: "Password is too short" } },
      { status: 400 }
    );
  }

  const rateLimit = consumeRateLimit("login", { request, email });
  if (!rateLimit.allowed) {
    return json(
      {
        errors: {
          email: rateLimitMessage(rateLimit.retryAfterSeconds),
          password: null,
        },
      },
      rateLimitResponseInit(rateLimit.retryAfterSeconds)
    );
  }

  const loginResult = await verifyLogin(email, password);

  if (loginResult.status === "invalid") {
    return json(
      { errors: { email: "Invalid email or password", password: null } },
      { status: 400 }
    );
  }

  if (loginResult.status === "suspended") {
    return json(
      { errors: { email: SUSPENDED_MESSAGE, password: null } },
      { status: 403 }
    );
  }

  if (loginResult.status === "unverified") {
    return json(
      {
        errors: {
          email:
            "Please verify your email before logging in. Check your inbox for the verification link.",
          password: null,
        },
        unverifiedEmail: loginResult.email,
      },
      { status: 400 }
    );
  }

  clearRateLimit("login", { request, email });

  return createUserSession({
    redirectTo,
    remember: remember === "on" ? true : false,
    request,
    userId: loginResult.user.id,
  });
};

export const meta: MetaFunction = () => [{ title: "Login" }];

export default function LoginPage() {
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get("redirectTo") || "/communities";
  const actionData = useActionData<typeof action>();
  const isSubmitting = useIsSubmitting();
  // Set when an existing session was ended because of a suspension.
  const showSuspendedNotice =
    searchParams.has("suspended") && !actionData?.errors;
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const unverifiedEmail =
    actionData &&
    "unverifiedEmail" in actionData &&
    typeof actionData.unverifiedEmail === "string"
      ? actionData.unverifiedEmail
      : null;

  useEffect(() => {
    if (actionData?.errors?.email) {
      emailRef.current?.focus();
    } else if (actionData?.errors?.password) {
      passwordRef.current?.focus();
    }
  }, [actionData]);

  return (
    <div className="flex min-h-full flex-col justify-center">
      <div className="mx-auto w-full max-w-md px-8">
        <div className="mb-8 flex justify-center">
          <Link to="/" aria-label="ShareStuff home">
            <ShareStuffLogo />
          </Link>
        </div>
        {showSuspendedNotice ? (
          <div
            role="alert"
            className="mb-6 rounded-md bg-danger-50 p-3 text-sm text-danger-700"
          >
            {SUSPENDED_MESSAGE} You have been signed out.
          </div>
        ) : null}
        <Form method="post" className="space-y-6">
          <div>
            <label
              htmlFor="email"
              className="block text-sm font-medium text-gray-700"
            >
              Email address
            </label>
            <div className="mt-1">
              <input
                ref={emailRef}
                id="email"
                required
                autoFocus={true}
                name="email"
                type="email"
                autoComplete="email"
                aria-invalid={actionData?.errors?.email ? true : undefined}
                aria-describedby="email-error"
                className="w-full rounded border border-gray-500 px-2 py-1 text-lg"
              />
              {actionData?.errors?.email ? (
                <div className="pt-1 text-danger-700" id="email-error">
                  {actionData.errors.email}
                  {unverifiedEmail ? (
                    <>
                      {" "}
                      <Link
                        className="underline"
                        to={{
                          pathname: "/verify-email",
                          search: `email=${encodeURIComponent(unverifiedEmail)}`,
                        }}
                      >
                        Resend verification email
                      </Link>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div>
            <label
              htmlFor="password"
              className="block text-sm font-medium text-gray-700"
            >
              Password
            </label>
            <div className="mt-1">
              <input
                id="password"
                ref={passwordRef}
                name="password"
                type="password"
                autoComplete="current-password"
                aria-invalid={actionData?.errors?.password ? true : undefined}
                aria-describedby="password-error"
                className="w-full rounded border border-gray-500 px-2 py-1 text-lg"
              />
              {actionData?.errors?.password ? (
                <div className="pt-1 text-danger-700" id="password-error">
                  {actionData.errors.password}
                </div>
              ) : null}
            </div>
          </div>

          <input type="hidden" name="redirectTo" value={redirectTo} />
          <button
            type="submit"
            disabled={isSubmitting}
            className={submitButtonClassName(
              "w-full rounded bg-primary-600 px-4 py-2 text-white hover:bg-primary-700 focus:bg-primary-500"
            )}
          >
            {isSubmitting ? "Signing in…" : "Log in"}
          </button>
          <div className="flex items-center justify-between">
            <div className="flex items-center">
              <input
                id="remember"
                name="remember"
                type="checkbox"
                className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
              />
              <label
                htmlFor="remember"
                className="ml-2 block text-sm text-gray-900"
              >
                Remember me
              </label>
            </div>
            <Link
              className="text-sm text-primary-600 underline"
              to={{
                pathname: "/forgot-password",
                search: searchParams.toString(),
              }}
            >
              Forgot password?
            </Link>
          </div>
          <div className="text-center text-sm text-gray-500">
            Don't have an account?{" "}
            <Link
              className="text-primary-600 underline"
              to={{
                pathname: "/join",
                search: searchParams.toString(),
              }}
            >
              Sign up
            </Link>
          </div>
        </Form>
      </div>
    </div>
  );
}
