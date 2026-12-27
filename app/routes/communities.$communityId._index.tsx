import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, Link, useLoaderData } from "@remix-run/react";

import { requireActiveCommunityMember } from "~/models/community-access.server";
import { getCommunityItems, toViewerItem } from "~/models/item.server";
import { getPopularTags } from "~/models/tag.server";
import CommunityItemRequestLink from "~/components/CommunityItemRequestLink";
import CommunityRouteError from "~/components/CommunityRouteError";
import ItemPhoto from "~/components/ItemPhoto";
import TagFilterBar from "~/components/TagFilterBar";
import TagPills from "~/components/TagPills";
import { requireUserId } from "~/session.server";
import {
  getItemLendingDisplay,
  itemLendingBadgeClassName,
} from "~/utils/lending-request";
import { buildTagFilterHref, parseTagSlugsFromSearchParams } from "~/utils/tag";

export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const communityId = params.communityId;

  if (!communityId) {
    throw new Response("Community not found", { status: 404 });
  }

  await requireActiveCommunityMember({ userId, communityId });

  const url = new URL(request.url);
  const search = url.searchParams.get("search") || undefined;
  const tags = parseTagSlugsFromSearchParams(url.searchParams);

  const [items, popularTags] = await Promise.all([
    getCommunityItems({ communityId, search, tags }),
    getPopularTags({ userId, communityId }),
  ]);

  return json({
    items: items.map((item) => toViewerItem(item, userId)),
    search,
    tags,
    popularTags,
    communityId,
    userId,
  });
};

export function ErrorBoundary() {
  return <CommunityRouteError />;
}

export default function CommunityIndexPage() {
  const data = useLoaderData<typeof loader>();

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-xl sm:text-2xl font-bold text-neutral-900">Community Items</h2>
        <p className="mt-2 text-neutral-600">
          Items shared by community members. To add your own items, go to <Link to="/items" className="text-primary-600 hover:text-primary-800">My Items</Link>.
        </p>
        
        {/* Search Form */}
        <div className="mt-4">
          <Form method="get" className="flex gap-2">
            <input
              type="text"
              name="search"
              placeholder="Search items by name, description, category, or tags..."
              defaultValue={data.search || ""}
              className="flex-1 rounded-lg border border-neutral-300 px-4 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
            {data.tags.map((tag) => (
              <input key={tag} type="hidden" name="tag" value={tag} />
            ))}
            <button
              type="submit"
              className="rounded-lg bg-primary-500 px-4 py-2 text-sm text-white font-medium hover:bg-primary-600 shadow-md transition-colors"
            >
              Search
            </button>
            {(data.search || data.tags.length > 0) && (
              <Link
                to="."
                className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 shadow-md transition-colors"
              >
                Clear
              </Link>
            )}
          </Form>
          <TagFilterBar tags={data.popularTags} selectedSlugs={data.tags} />
        </div>
      </div>

      {data.items.length === 0 ? (
        <div className="text-center py-12">
          {data.search || data.tags.length > 0 ? (
            <>
              <p className="text-neutral-500 mb-4">
                No items found
                {data.search ? ` matching "${data.search}"` : ""}
                {data.tags.length > 0 ? ` with the selected tags` : ""}.
              </p>
              <p className="text-sm text-neutral-400">
                Try different keywords or <Link to="." className="text-primary-600 hover:text-primary-800">clear filters</Link> to see all items.
              </p>
            </>
          ) : (
            <>
              <p className="text-neutral-500 mb-4">No items shared by community members yet.</p>
              <p className="text-sm text-neutral-400">
                Community members can share their items by adding them to their personal collection.
              </p>
            </>
          )}
        </div>
      ) : (
        <div>
          {data.search || data.tags.length > 0 ? (
            <div className="mb-4 flex items-center justify-between">
              <p className="text-sm text-neutral-600">
                Found {data.items.length} item{data.items.length !== 1 ? "s" : ""}
                {data.search ? ` matching "${data.search}"` : ""}
                {data.tags.length > 0 ? ` with selected tags` : ""}
              </p>
              <Link
                to="."
                className="text-sm text-primary-600 hover:text-primary-800"
              >
                Show all items
              </Link>
            </div>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),18rem))] gap-6">
          {data.items.map((item) => {
            const display = getItemLendingDisplay(
              item.lendingRequests,
              item.isAvailable,
              item.checkedOutTo,
                item.ownerUnavailable
            );

            return (
            <div
              key={item.id}
              className="w-full max-w-xs rounded-lg border border-neutral-200 bg-white p-6 shadow-sm hover:shadow-md transition-shadow"
            >
              <ItemPhoto
                itemId={item.id}
                photoKey={item.photoKey}
                photoUrl={item.photoUrl}
                alt={item.name}
                className="mb-4 h-40 w-full rounded-lg border border-neutral-200 object-cover"
              />

              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <h3 className="text-lg font-semibold text-neutral-900">{item.name}</h3>
                  <p className="mt-1 text-sm text-neutral-600">
                    by {item.owner.name}
                  </p>
                </div>
                <div className="ml-4">
                  <span
                    className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${itemLendingBadgeClassName(
                      display.tone
                    )}`}
                  >
                    {display.label}
                  </span>
                </div>
              </div>

              {item.description && (
                <p className="mt-2 text-sm text-neutral-600">{item.description}</p>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                {item.category && (
                  <span className="inline-flex rounded-full bg-primary-100 px-2 py-1 text-xs text-primary-800">
                    {item.category}
                  </span>
                )}
                {item.condition && (
                  <span className="inline-flex rounded-full bg-neutral-100 px-2 py-1 text-xs text-neutral-800">
                    {item.condition}
                  </span>
                )}
              </div>

              <TagPills
                tags={item.itemTags.map((itemTag) => itemTag.tag)}
                linkable
                className="mt-3"
                getTagHref={(slug) =>
                  buildTagFilterHref({
                    tagSlug: slug,
                    search: data.search,
                    selectedSlugs: data.tags,
                    toggle: false,
                  })
                }
              />

              <div className="mt-4 flex flex-col sm:flex-row gap-2">
                <Link
                  to={`/communities/${data.communityId}/items/${item.id}`}
                  className="flex flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-primary-500 px-3 py-2 text-sm text-white font-medium hover:bg-primary-600 shadow-md transition-colors min-h-[44px]"
                >
                  View Details
                </Link>
                <CommunityItemRequestLink
                  itemId={item.id}
                  ownerUnavailable={item.ownerUnavailable}
                  communityId={data.communityId}
                  ownerId={item.ownerId}
                  userId={data.userId}
                  isAvailable={display.tone === "available"}
                  lendingRequests={item.lendingRequests}
                  className="flex flex-1 items-center justify-center whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium shadow-md transition-colors min-h-[44px]"
                />
              </div>
            </div>
            );
          })}
          </div>
        </div>
      )}
    </div>
  );
}
