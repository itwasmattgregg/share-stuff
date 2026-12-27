import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Link, Outlet, useLoaderData, useLocation } from "@remix-run/react";

import Layout from "~/components/Layout";
import ItemPhoto from "~/components/ItemPhoto";
import PendingUploads from "~/components/PendingUploads";
import TagFilterBar from "~/components/TagFilterBar";
import TagPills from "~/components/TagPills";
import { getUserItems } from "~/models/item.server";
import { getPopularTags } from "~/models/tag.server";
import { requireUserId } from "~/session.server";
import {
  getItemLendingDisplay,
  itemLendingBadgeClassName,
} from "~/utils/lending-request";
import { buildTagFilterHref, parseTagSlugsFromSearchParams } from "~/utils/tag";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const url = new URL(request.url);
  const tags = parseTagSlugsFromSearchParams(url.searchParams);

  const [items, popularTags] = await Promise.all([
    getUserItems({ userId, tags }),
    getPopularTags({ userId, ownerId: userId }),
  ]);

  return json({ items, tags, popularTags });
};

export default function ItemsPage() {
  const data = useLoaderData<typeof loader>();
  const location = useLocation();
  const isIndexPage =
    location.pathname === "/items" || location.pathname === "/items/";
  const isNewPage = location.pathname === "/items/new";
  const hasItems = data.items.length > 0;

  return (
    <Layout>
      <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-neutral-900">My Items</h1>
          <p className="mt-2 text-sm sm:text-base text-neutral-600">
            Manage all your shared items. You have {data.items.length} item{data.items.length !== 1 ? "s" : ""}.
          </p>
        </div>
        <Link
          to="new"
          className={`rounded-lg px-6 py-3 text-base font-medium shadow-md transition-colors text-center min-h-[44px] flex items-center justify-center sm:inline-flex ${
            isNewPage
              ? "bg-primary-600 text-white"
              : "bg-primary-500 text-white hover:bg-primary-600"
          }`}
        >
          + Add Item
        </Link>
      </div>

      {isIndexPage ? <PendingUploads className="mb-6" /> : null}

      {isIndexPage && !hasItems ? (
        <div className="bg-white border border-neutral-200 rounded-lg p-12 text-center">
          <p className="text-neutral-500 text-lg mb-2">No items yet.</p>
          <p className="text-neutral-400 text-sm mb-4">
            Start sharing by adding your first item!
          </p>
          <Link
            to="new"
            className="inline-block rounded-lg bg-primary-500 px-6 py-3 text-white font-medium hover:bg-primary-600 shadow-md transition-colors"
          >
            Add Your First Item
          </Link>
        </div>
      ) : isIndexPage ? (
        <>
          <div className="mb-6">
            <TagFilterBar
              tags={data.popularTags}
              selectedSlugs={data.tags}
              preserveParams={[]}
            />
          </div>
          <div className="grid gap-4 sm:gap-6 grid-cols-1 md:grid-cols-2 lg:grid-cols-3 w-full">
            {data.items.map((item) => {
              const display = getItemLendingDisplay(
                item.lendingRequests,
                item.isAvailable,
                item.checkedOutTo
              );

              return (
              <div
                key={item.id}
                className="relative bg-white border border-neutral-200 rounded-lg p-4 sm:p-6 hover:shadow-md transition-shadow"
              >
                <ItemPhoto
                  itemId={item.id}
                  photoKey={item.photoKey}
                  photoUrl={item.photoUrl}
                  alt={item.name}
                  className="mb-3 h-36 w-full rounded-lg border border-neutral-200 object-cover"
                />

                <div className="flex items-start justify-between mb-3">
                  <h3 className="text-lg font-semibold text-neutral-900 flex-1">
                    {/* Stretched over the card. The tags below are links too, and
                        an <a> inside an <a> is invalid and breaks hydration. */}
                    <Link
                      to={item.id}
                      className="after:absolute after:inset-0 after:rounded-lg focus:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary-500"
                    >
                      {item.name}
                    </Link>
                  </h3>
                  <span
                    className={`ml-2 inline-flex rounded-full px-2 py-1 text-xs font-medium ${itemLendingBadgeClassName(
                      display.tone
                    )}`}
                  >
                    {display.label}
                  </span>
                </div>
                {item.description && (
                  <p className="text-sm text-neutral-600 mb-3 line-clamp-2">
                    {item.description}
                  </p>
                )}
                <div className="flex flex-wrap gap-2 mt-3">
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
                  className="pointer-events-none relative mt-3 [&_a]:pointer-events-auto"
                  getTagHref={(slug) =>
                    buildTagFilterHref({
                      tagSlug: slug,
                      selectedSlugs: data.tags,
                      toggle: false,
                    })
                  }
                />
              </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <Link
            to={{ pathname: "/items", search: location.search }}
            className="mb-4 inline-flex min-h-[44px] items-center text-sm font-medium text-primary-600 hover:text-primary-800 lg:hidden"
          >
            ← All items
          </Link>
          <div className="flex gap-6">
            {hasItems && (
              <aside className="hidden lg:block w-64 flex-shrink-0">
                <div className="bg-white border border-neutral-200 rounded-lg p-4">
                  <h2 className="text-sm font-semibold text-neutral-900 mb-3">Items</h2>
                  <TagFilterBar
                    tags={data.popularTags}
                    selectedSlugs={data.tags}
                    preserveParams={[]}
                  />
                  <nav className="mt-4 space-y-1">
                    {data.items.map((item) => {
                      const isActive =
                        !isNewPage && location.pathname.includes(`/items/${item.id}`);
                      const display = getItemLendingDisplay(
                        item.lendingRequests,
                        item.isAvailable,
                        item.checkedOutTo
                      );
                      return (
                        <Link
                          key={item.id}
                          to={item.id}
                          className={`block px-3 py-2 rounded-md text-sm transition-colors ${
                            isActive
                              ? "bg-primary-50 text-primary-700 font-medium"
                              : "text-neutral-700 hover:bg-neutral-50"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium truncate">{item.name}</span>
                            <span
                              className={`ml-2 inline-flex rounded-full px-1.5 py-0.5 text-xs font-medium flex-shrink-0 ${itemLendingBadgeClassName(
                                display.tone
                              )}`}
                            >
                              {display.label}
                            </span>
                          </div>
                        </Link>
                      );
                    })}
                  </nav>
                </div>
              </aside>
            )}

            <div className="flex-1 min-w-0">
              <Outlet />
              {/* Under the form, so saving an item doesn't push it down. */}
              {isNewPage ? <PendingUploads className="mt-8 max-w-2xl" /> : null}
            </div>
          </div>
        </>
      )}
    </Layout>
  );
}