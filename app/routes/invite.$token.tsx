import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useLoaderData } from "@remix-run/react";

import {
  getCommunityInviteByToken,
  isCommunityInviteValid,
  joinCommunityViaInvite,
} from "~/models/community-invite.server";
import { prisma } from "~/db.server";
import {
  getUserId,
  redirectWithFlash,
  requireUserId,
} from "~/session.server";
import { formatLendingRequestDateTime } from "~/utils";
import { successFlash } from "~/utils/flash";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const token = params.token;

  if (!token) {
    throw new Response("Invite not found", { status: 404 });
  }

  const invite = await getCommunityInviteByToken({ token });

  if (!invite || !isCommunityInviteValid(invite)) {
    return json({
      status: "invalid" as const,
    });
  }

  if (invite.community.isArchived) {
    return json({
      status: "archived" as const,
      communityName: invite.community.name,
    });
  }

  const userId = await getUserId(request);
  const invitePath = `/invite/${token}`;

  if (!userId) {
    return json({
      status: "needs-auth" as const,
      community: invite.community,
      expiresAt: invite.expiresAt.toISOString(),
      invitePath,
    });
  }

  const membership = await prisma.communityMembership.findUnique({
    where: {
      userId_communityId: { userId, communityId: invite.communityId },
    },
    select: { status: true },
  });

  if (membership?.status === "APPROVED") {
    throw redirect(`/communities/${invite.communityId}`);
  }

  if (membership?.status === "REJECTED") {
    return json({
      status: "blocked" as const,
      communityName: invite.community.name,
    });
  }

  return json({
    status: "confirm" as const,
    community: invite.community,
    expiresAt: invite.expiresAt.toISOString(),
  });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  const token = params.token;

  if (!token) {
    throw new Response("Invite not found", { status: 404 });
  }

  const invite = await getCommunityInviteByToken({ token });

  // The loader explains why the invite can't be used.
  if (
    !invite ||
    !isCommunityInviteValid(invite) ||
    invite.community.isArchived
  ) {
    return redirect(`/invite/${token}`);
  }

  const { status } = await joinCommunityViaInvite({
    userId,
    communityId: invite.communityId,
  });

  if (status === "blocked") {
    return redirect(`/invite/${token}`);
  }

  return redirectWithFlash(
    request,
    `/communities/${invite.communityId}`,
    successFlash(`You're now a member of ${invite.community.name}.`)
  );
};

export default function CommunityInvitePage() {
  const data = useLoaderData<typeof loader>();
  const isSubmitting = useIsSubmitting();

  if (data.status === "invalid") {
    return (
      <div className="mx-auto max-w-lg py-16 px-4 text-center">
        <h1 className="text-2xl font-bold text-neutral-900">
          Invite link expired or invalid
        </h1>
        <p className="mt-4 text-neutral-600">
          Invite links stop working after 5 days. Check that you have the whole
          link, or ask a community member to send you a new one.
        </p>
        <Link
          to="/communities"
          className="mt-6 inline-block rounded-lg bg-primary-500 px-6 py-3 text-white font-medium hover:bg-primary-600"
        >
          Go to Communities
        </Link>
      </div>
    );
  }

  if (data.status === "archived") {
    return (
      <div className="mx-auto max-w-lg py-16 px-4 text-center">
        <h1 className="text-2xl font-bold text-neutral-900">
          {data.communityName} has been archived
        </h1>
        <p className="mt-4 text-neutral-600">
          This community is no longer accepting new members.
        </p>
        <Link
          to="/communities"
          className="mt-6 inline-block rounded-lg bg-primary-500 px-6 py-3 text-white font-medium hover:bg-primary-600"
        >
          Go to Communities
        </Link>
      </div>
    );
  }

  if (data.status === "blocked") {
    return (
      <div className="mx-auto max-w-lg py-16 px-4 text-center">
        <h1 className="text-2xl font-bold text-neutral-900">
          You can&apos;t join {data.communityName}
        </h1>
        <p className="mt-4 text-neutral-600">
          The owner of this community declined your request or removed you, so
          invite links won&apos;t work for you. Contact the owner if you think this is
          a mistake.
        </p>
        <Link
          to="/communities"
          className="mt-6 inline-block rounded-lg bg-primary-500 px-6 py-3 text-white font-medium hover:bg-primary-600"
        >
          Go to Communities
        </Link>
      </div>
    );
  }

  if (data.status === "confirm") {
    return (
      <div className="mx-auto max-w-lg py-16 px-4">
        <div className="rounded-lg border border-neutral-200 bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-neutral-900">
            Join {data.community.name}?
          </h1>
          {data.community.description && (
            <p className="mt-3 text-neutral-600">
              {data.community.description}
            </p>
          )}
          <p className="mt-4 text-sm text-neutral-500">
            You&apos;ve been invited to join this community. Other members will
            be able to see the items you share.
          </p>
          <p className="mt-2 text-sm text-neutral-500">
            This invite link expires on{" "}
            {formatLendingRequestDateTime(data.expiresAt)}.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Form method="post" className="flex-1">
              <button
                type="submit"
                disabled={isSubmitting}
                className={submitButtonClassName(
                  "w-full rounded-lg bg-primary-500 px-4 py-3 text-center text-white font-medium hover:bg-primary-600"
                )}
              >
                {isSubmitting ? "Joining…" : "Join community"}
              </button>
            </Form>
            <Link
              to="/communities"
              className="flex-1 rounded-lg border border-neutral-300 px-4 py-3 text-center text-neutral-700 font-medium hover:bg-neutral-50"
            >
              Not now
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const loginUrl = `/login?${new URLSearchParams({
    redirectTo: data.invitePath,
  }).toString()}`;
  const joinUrl = `/join?${new URLSearchParams({
    redirectTo: data.invitePath,
  }).toString()}`;

  return (
    <div className="mx-auto max-w-lg py-16 px-4">
      <div className="rounded-lg border border-neutral-200 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-neutral-900">
          Join {data.community.name}
        </h1>
        {data.community.description && (
          <p className="mt-3 text-neutral-600">{data.community.description}</p>
        )}
        <p className="mt-4 text-sm text-neutral-500">
          You&apos;ve been invited to join this community. Log in or create an
          account to continue.
        </p>
        <p className="mt-2 text-sm text-neutral-500">
          This invite link expires on{" "}
          {formatLendingRequestDateTime(data.expiresAt)}.
        </p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          <Link
            to={loginUrl}
            className="flex-1 rounded-lg bg-primary-500 px-4 py-3 text-center text-white font-medium hover:bg-primary-600"
          >
            Log in
          </Link>
          <Link
            to={joinUrl}
            className="flex-1 rounded-lg border border-primary-500 px-4 py-3 text-center text-primary-600 font-medium hover:bg-primary-50"
          >
            Create account
          </Link>
        </div>
      </div>
    </div>
  );
}
