import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useSearchParams,
} from "@remix-run/react";
import type { ReactNode } from "react";

import ShareStuffLogo from "~/components/ShareStuffLogo";
import {
  confirmEmailWithNewPassword,
  confirmEmailWithPassword,
  getEmailVerificationToken,
  isEmailVerificationTokenUsable,
} from "~/models/email-verification.server";
import { validatePassword } from "~/models/password.server";
import { createUserSession } from "~/session.server";
import { safeRedirect } from "~/utils";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";
import {
  clearRateLimit,
  consumeRateLimit,
  rateLimitMessage,
  rateLimitResponseInit,
} from "~/utils/rate-limit.server";

// `?choose=new-password` shows the form for people who don't know the password.
const MODE_PARAM = "choose";
const NEW_PASSWORD_MODE = "new-password";

const EXPIRED_MESSAGE =
  "This verification link is no longer valid. Request a new one.";

function errorResponse(
  errors: { password?: string; confirmPassword?: string },
  init: ResponseInit = { status: 400 }
) {
  return json(
    {
      errors: {
        password: errors.password ?? null,
        confirmPassword: errors.confirmPassword ?? null,
      },
    },
    init
  );
}

/**
 * Only describes the link. Mail scanners and link previews open it too, so
 * nothing may be verified until the form is submitted.
 */
export const loader = async ({ params }: LoaderFunctionArgs) => {
  const token = params.token;

  if (!token) {
    throw new Response("Not found", { status: 404 });
  }

  const verificationToken = await getEmailVerificationToken({ token });

  if (!isEmailVerificationTokenUsable(verificationToken)) {
    return json({ valid: false as const });
  }

  return json({ valid: true as const, email: verificationToken.user.email });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const token = params.token;

  if (!token) {
    throw new Response("Not found", { status: 404 });
  }

  const url = new URL(request.url);
  const redirectTo = safeRedirect(
    url.searchParams.get("redirectTo"),
    "/communities"
  );
  const formData = await request.formData();
  const intent = formData.get("intent");
  const password = formData.get("password");

  if (typeof password !== "string" || password.length === 0) {
    return errorResponse({ password: "Password is required" });
  }

  const verificationToken = await getEmailVerificationToken({ token });
  if (!isEmailVerificationTokenUsable(verificationToken)) {
    return errorResponse({ password: EXPIRED_MESSAGE });
  }

  let result;
  if (intent === NEW_PASSWORD_MODE) {
    const passwordError = validatePassword(password);
    if (passwordError) {
      return errorResponse({ password: passwordError });
    }
    if (password !== formData.get("confirmPassword")) {
      return errorResponse({ confirmPassword: "Passwords do not match" });
    }

    result = await confirmEmailWithNewPassword({ token, password });
  } else {
    // A token belongs to one account, so this shares the login form's limit:
    // guesses here and there count together, and a resent link doesn't reset it.
    const { email } = verificationToken.user;
    const rateLimit = consumeRateLimit("login", { request, email });
    if (!rateLimit.allowed) {
      return errorResponse(
        { password: rateLimitMessage(rateLimit.retryAfterSeconds) },
        rateLimitResponseInit(rateLimit.retryAfterSeconds)
      );
    }

    result = await confirmEmailWithPassword({ token, password });
    if (result.status === "ok") clearRateLimit("login", { request, email });
  }

  if (result.status === "wrong-password") {
    return errorResponse({ password: "That password doesn't match" });
  }
  if (result.status === "invalid-token") {
    return errorResponse({ password: EXPIRED_MESSAGE });
  }

  return createUserSession({
    request,
    userId: result.userId,
    remember: false,
    redirectTo,
  });
};

export const meta: MetaFunction = () => [{ title: "Confirm Your Account" }];

function PageShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col justify-center">
      <div className="mx-auto w-full max-w-md px-8">
        <div className="mb-8 flex justify-center">
          <Link to="/" aria-label="ShareStuff home">
            <ShareStuffLogo />
          </Link>
        </div>
        {children}
      </div>
    </div>
  );
}

function PasswordField({
  name,
  label,
  autoComplete,
  minLength,
  error,
  autoFocus,
}: {
  name: string;
  label: string;
  autoComplete: string;
  minLength?: number;
  error?: string | null;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-gray-700">
        {label}
      </label>
      <input
        id={name}
        name={name}
        type="password"
        required
        autoFocus={autoFocus}
        minLength={minLength}
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : undefined}
        className="mt-1 w-full rounded border border-gray-500 px-2 py-1 text-lg"
      />
      {error ? (
        <div className="pt-1 text-danger-700" id={`${name}-error`} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

export default function VerifyEmailTokenPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const isSubmitting = useIsSubmitting();
  const [searchParams] = useSearchParams();

  if (!data.valid) {
    return (
      <PageShell>
        <div className="text-center">
          <h1 className="text-2xl font-bold text-gray-900">
            Verification link expired
          </h1>
          <p className="mt-4 text-gray-600">
            This email verification link is invalid, has expired or was already
            used.
          </p>
          <Link
            to="/verify-email"
            className="mt-6 inline-block text-primary-600 underline"
          >
            Request a new verification link
          </Link>
          <p className="mt-4 text-sm text-gray-500">
            Already confirmed?{" "}
            <Link to="/login" className="text-primary-600 underline">
              Log in
            </Link>
          </p>
        </div>
      </PageShell>
    );
  }

  const isNewPassword = searchParams.get(MODE_PARAM) === NEW_PASSWORD_MODE;
  const otherModeParams = new URLSearchParams(searchParams);
  if (isNewPassword) {
    otherModeParams.delete(MODE_PARAM);
  } else {
    otherModeParams.set(MODE_PARAM, NEW_PASSWORD_MODE);
  }

  return (
    <PageShell>
      <div className="mb-6 text-center">
        <h1 className="text-2xl font-bold text-gray-900">
          Confirm your account
        </h1>
        <p className="mt-2 text-sm text-gray-600">
          {isNewPassword
            ? "Choose a new password for "
            : "Enter the password you chose when you signed up as "}
          <span className="font-medium">{data.email}</span>.
          {isNewPassword
            ? " It replaces the one used at signup, which will stop working."
            : null}
        </p>
      </div>

      {/* The key gives each mode its own empty fields. */}
      <Form
        key={isNewPassword ? "new" : "current"}
        method="post"
        className="space-y-6"
      >
        {/* Tells password managers which account this is. */}
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={data.email}
          readOnly
          hidden
        />
        {isNewPassword ? (
          <>
            <input type="hidden" name="intent" value={NEW_PASSWORD_MODE} />
            <PasswordField
              name="password"
              label="New password"
              autoComplete="new-password"
              minLength={8}
              error={actionData?.errors.password}
              autoFocus
            />
            <PasswordField
              name="confirmPassword"
              label="Confirm new password"
              autoComplete="new-password"
              minLength={8}
              error={actionData?.errors.confirmPassword}
            />
          </>
        ) : (
          <PasswordField
            name="password"
            label="Password"
            autoComplete="current-password"
            error={actionData?.errors.password}
            autoFocus
          />
        )}

        <button
          type="submit"
          disabled={isSubmitting}
          className={submitButtonClassName(
            "w-full rounded bg-primary-600 px-4 py-2 text-white hover:bg-primary-700 focus:bg-primary-500"
          )}
        >
          {isSubmitting
            ? "Confirming…"
            : isNewPassword
              ? "Set password and confirm"
              : "Confirm account"}
        </button>
      </Form>

      <p className="mt-6 text-center text-sm text-gray-500">
        <Link
          className="text-primary-600 underline"
          to={{ search: otherModeParams.toString() }}
          replace
        >
          {isNewPassword
            ? "I know my password"
            : "I didn't choose this password, or I forgot it"}
        </Link>
      </p>
      <p className="mt-4 text-center text-sm text-gray-500">
        Didn&apos;t sign up for ShareStuff? Close this page. The account stays
        inactive unless you confirm it.
      </p>
    </PageShell>
  );
}
