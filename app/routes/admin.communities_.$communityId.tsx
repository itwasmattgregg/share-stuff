import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Link, useLoaderData } from "@remix-run/react";

import ArchiveCommunityForm from "~/components/ArchiveCommunityForm";
import { getCommunityForAdmin, requireAdmin } from "~/models/admin.server";
import { setCommunityArchived } from "~/models/community.server";
import { redirectWithFlash, requireUserId } from "~/session.server";
import { formatAdminDate } from "~/utils/admin-date";
import { successFlash } from "~/utils/flash";

async function requireCommunity(communityId: string | undefined) {
  const community = communityId
    ? await getCommunityForAdmin({ id: communityId })
    : null;
  if (!community) {
    throw new Response("Community not found", { status: 404 });
  }
  return community;
}

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  await requireAdmin({ userId });

  return json({ community: await requireCommunity(params.communityId) });
};

export const action = async ({ params, request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);
  await requireAdmin({ userId });

  const community = await requireCommunity(params.communityId);
  const intent = (await request.formData()).get("intent");

  if (intent !== "archive" && intent !== "restore") {
    throw new Response("Invalid action", { status: 400 });
  }

  const isArchived = intent === "archive";
  await setCommunityArchived({ id: community.id, isArchived });

  return redirectWithFlash(
    request,
    `/admin/communities/${community.id}`,
    successFlash(
      isArchived
        ? `${community.name} has been archived.`
        : `${community.name} has been restored. It stays unlisted until its owner lists it again.`
    )
  );
};

export default function AdminCommunityPage() {
  const { community } = useLoaderData<typeof loader>();

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <Link
        to="/admin/communities"
        className="text-primary-600 hover:text-primary-800 text-sm mb-4 inline-block"
      >
        ← Back to Community Management
      </Link>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-bold text-gray-900">
          {community.name}
          {community.isArchived ? (
            <span className="ml-3 rounded-full bg-gray-100 px-3 py-1 align-middle text-xs font-medium text-gray-700">
              Archived
            </span>
          ) : null}
        </h1>
        <ArchiveCommunityForm community={community} />
      </div>

      <dl className="mb-8 grid gap-4 rounded-lg border border-gray-200 bg-white p-6 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="font-medium text-gray-500">Owner</dt>
          <dd className="text-gray-900">
            {community.owner.name || "No name set"} ({community.owner.email})
          </dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Approved members</dt>
          <dd className="text-gray-900">{community.memberCount}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Items shared here</dt>
          <dd className="text-gray-900">{community.itemCount}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Created</dt>
          <dd className="text-gray-900">
            {formatAdminDate(community.createdAt)}
          </dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Discoverable</dt>
          <dd className="text-gray-900">{community.isListed ? "Yes" : "No"}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-500">Reports</dt>
          <dd className="text-gray-900">{community.reportCount}</dd>
        </div>
        {community.description ? (
          <div className="sm:col-span-2 lg:col-span-3">
            <dt className="font-medium text-gray-500">Description</dt>
            <dd className="whitespace-pre-wrap text-gray-900">
              {community.description}
            </dd>
          </div>
        ) : null}
        {community.rules ? (
          <div className="sm:col-span-2 lg:col-span-3">
            <dt className="font-medium text-gray-500">Rules</dt>
            <dd className="whitespace-pre-wrap text-gray-900">
              {community.rules}
            </dd>
          </div>
        ) : null}
      </dl>

      <h2 className="mb-3 text-xl font-semibold text-gray-800">Memberships</h2>
      <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white text-sm">
        {community.memberships.map((membership) => (
          <li
            key={membership.id}
            className="flex flex-wrap items-center justify-between gap-2 px-6 py-3"
          >
            <span>
              <span className="font-medium text-gray-900">
                {membership.user.name || "No name set"}
              </span>{" "}
              <span className="text-gray-500">{membership.user.email}</span>
            </span>
            <span className="text-gray-500">
              {membership.status} · {formatAdminDate(membership.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
