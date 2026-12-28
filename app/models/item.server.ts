import type { Item, LendingRequest, Prisma } from "@prisma/client";

import { prisma } from "~/db.server";
import { getUserCommunities } from "~/models/community.server";
import { createNotification } from "~/models/notification.server";
import { removeItemPhoto } from "~/utils/item-photo.server";
import { normalizeTagSlug } from "~/utils/tag";
import {
  ACTIVE_BORROWER_REQUEST_STATUSES,
  HOLDER_LENDING_STATUSES,
  UNAVAILABLE_LENDING_STATUSES,
  type LendingStatus,
} from "~/utils/lending-request";

export type { LendingStatus };
export {
  ACTIVE_BORROWER_REQUEST_STATUSES,
  getActiveBorrowerRequestForUser,
  getBorrowerRequestStatusLabel,
  getItemLendingDisplay,
  getPendingRequestsOldestFirst,
  getQueuePositionForUser,
} from "~/utils/lending-request";

export type { Item, LendingRequest };

/**
 * A lending change the app's rules refuse for now. The message is written for
 * the person who tried it, so routes can show it as is.
 */
export class LendingBlockedError extends Error {}

/** Queue order: first come, first served, with the id settling ties. */
const queueOrder: Prisma.LendingRequestOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

export function communityItemOwnerFilter(communityId: string) {
  return {
    owner: {
      // Suspended members' items are hidden from everyone else.
      suspendedAt: null,
      OR: [
        {
          ownedCommunities: {
            some: { id: communityId },
          },
        },
        {
          communityMemberships: {
            some: {
              communityId,
              status: "APPROVED",
            },
          },
        },
      ],
    },
  };
}

/**
 * Matches owners who share at least one active community with the user, where
 * both of them are the community's owner or an approved member.
 */
export function sharesActiveCommunityFilter(userId: string) {
  const communityIncludesUser = {
    isArchived: false,
    OR: [
      { ownerId: userId },
      { memberships: { some: { userId, status: "APPROVED" } } },
    ],
  };

  return {
    suspendedAt: null,
    OR: [
      { ownedCommunities: { some: communityIncludesUser } },
      {
        communityMemberships: {
          some: { status: "APPROVED", community: communityIncludesUser },
        },
      },
    ],
  };
}

const itemTagsInclude = {
  itemTags: {
    include: {
      tag: true,
    },
  },
};

function itemSearchTextFilter(search?: string) {
  if (!search?.trim()) {
    return undefined;
  }

  const searchTerm = search.trim();
  return {
    OR: [
      { name: { contains: searchTerm } },
      { description: { contains: searchTerm } },
      { category: { contains: searchTerm } },
    ],
  };
}

function buildTagFilter(tagSlugs?: string[]) {
  if (!tagSlugs || tagSlugs.length === 0) {
    return undefined;
  }

  const normalizedSlugs = [
    ...new Set(tagSlugs.map((slug) => normalizeTagSlug(slug)).filter(Boolean)),
  ];

  if (normalizedSlugs.length === 0) {
    return undefined;
  }

  return {
    AND: normalizedSlugs.map((slug) => ({
      itemTags: {
        some: {
          tag: {
            slug,
          },
        },
      },
    })),
  };
}

export async function isItemVisibleInCommunity({
  itemId,
  communityId,
}: {
  itemId: string;
  communityId: string;
}) {
  const count = await prisma.item.count({
    where: {
      id: itemId,
      ...communityItemOwnerFilter(communityId),
    },
  });

  return count > 0;
}

export async function getItem({ id }: { id: string }) {
  return prisma.item.findUnique({
    where: { id },
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      lendingRequests: {
        include: {
          requester: {
            select: { id: true, email: true, name: true },
          },
        },
        orderBy: queueOrder,
      },
      ...itemTagsInclude,
    },
  });
}

/** Only what the borrowing UI needs; never loads who the requester is. */
const viewerLendingRequestsSelect = {
  where: { status: { in: ACTIVE_BORROWER_REQUEST_STATUSES } },
  select: { requesterId: true, status: true, createdAt: true },
  orderBy: queueOrder,
};

/** A label other members can see without exposing the full email address. */
export function getMemberDisplayName({
  name,
  email,
}: {
  name: string | null;
  email: string;
}) {
  return name?.trim() || email.split("@")[0];
}

/**
 * Shapes an item for community, search and tag pages. Members may see that an
 * item is requested or borrowed but not by whom, so everyone else's requests
 * lose their requester and an out-of-band checkout loses its name. When the
 * owner isn't lending the item they see only that. The result
 * still works with the helpers in `~/utils/lending-request`.
 */
export function toViewerItem<TItemTag>(
  item: Pick<
    Item,
    | "id"
    | "name"
    | "description"
    | "category"
    | "condition"
    | "photoKey"
    | "photoUrl"
    | "isAvailable"
    | "ownerUnavailable"
    | "checkedOutTo"
    | "ownerId"
  > & {
    owner: { id: string; name: string | null; email: string };
    itemTags: TItemTag[];
    lendingRequests: Pick<
      LendingRequest,
      "requesterId" | "status" | "createdAt"
    >[];
  },
  viewerId: string
) {
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    category: item.category,
    condition: item.condition,
    photoKey: item.photoKey,
    photoUrl: item.photoUrl,
    isAvailable: item.isAvailable,
    ownerUnavailable: item.ownerUnavailable,
    checkedOutTo: item.checkedOutTo?.trim() ? "Someone" : null,
    ownerId: item.ownerId,
    owner: { id: item.owner.id, name: getMemberDisplayName(item.owner) },
    itemTags: item.itemTags,
    lendingRequests: item.lendingRequests
      .filter((request) =>
        ACTIVE_BORROWER_REQUEST_STATUSES.includes(
          request.status as LendingStatus
        )
      )
      .map((request) => ({
        // An id alone would identify a borrower who also shares items.
        requesterId: request.requesterId === viewerId ? viewerId : "",
        status: request.status,
        createdAt: request.createdAt,
      })),
  };
}

export async function getCommunityItems({
  communityId,
  search,
  tags,
}: {
  communityId: string;
  search?: string;
  tags?: string[];
}) {
  // Get all items from users who are members of this community
  const whereClause: any = communityItemOwnerFilter(communityId);
  const filters: any[] = [];

  const tagFilter = buildTagFilter(tags);
  if (tagFilter) {
    filters.push(tagFilter);
  }

  const textFilter = itemSearchTextFilter(search);
  if (textFilter && search?.trim()) {
    const searchTerm = search.trim();
    filters.push({
      OR: [
        ...textFilter.OR,
        {
          itemTags: {
            some: {
              tag: {
                OR: [
                  { name: { contains: searchTerm } },
                  { slug: { contains: normalizeTagSlug(searchTerm) } },
                ],
              },
            },
          },
        },
      ],
    });
  }

  if (filters.length > 0) {
    whereClause.AND = filters;
  }

  return prisma.item.findMany({
    where: whereClause,
    include: {
      owner: {
        select: { id: true, email: true, name: true },
      },
      ...itemTagsInclude,
      lendingRequests: viewerLendingRequestsSelect,
    },
    orderBy: { createdAt: "desc" },
  });
}

export const communityItemsInclude = {
  owner: {
    select: {
      id: true,
      email: true,
      name: true,
      ownedCommunities: { select: { id: true } },
      communityMemberships: {
        where: { status: "APPROVED" },
        select: { communityId: true },
      },
    },
  },
  ...itemTagsInclude,
  lendingRequests: viewerLendingRequestsSelect,
};

export function getVisibleCommunitiesForItem(
  userCommunities: { id: string; name: string }[],
  owner: {
    ownedCommunities: { id: string }[];
    communityMemberships: { communityId: string }[];
  }
) {
  const ownerCommunityIds = new Set<string>();
  for (const community of owner.ownedCommunities) {
    ownerCommunityIds.add(community.id);
  }
  for (const membership of owner.communityMemberships) {
    ownerCommunityIds.add(membership.communityId);
  }

  return userCommunities
    .filter((community) => ownerCommunityIds.has(community.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function searchItemsInUserCommunities({
  userId,
  search,
}: {
  userId: string;
  search?: string;
}) {
  if (!search?.trim()) {
    return [];
  }

  const userCommunities = (await getUserCommunities({ userId })).filter(
    (community) => !community.isArchived
  );
  if (userCommunities.length === 0) {
    return [];
  }

  const textFilter = itemSearchTextFilter(search);
  const items = await prisma.item.findMany({
    where: {
      OR: userCommunities.map((community) =>
        communityItemOwnerFilter(community.id)
      ),
      AND: textFilter ? [textFilter] : [],
    },
    include: communityItemsInclude,
    orderBy: { createdAt: "desc" },
  });

  const userCommunitySummaries = userCommunities.map((community) => ({
    id: community.id,
    name: community.name,
  }));

  return items.map((item) => {
    const visibleCommunities = getVisibleCommunitiesForItem(
      userCommunitySummaries,
      item.owner
    );

    return {
      ...toViewerItem(item, userId),
      visibleCommunities,
      primaryCommunityId: visibleCommunities[0]?.id ?? userCommunities[0].id,
    };
  });
}

export async function getUserItems({
  userId,
  tags,
}: {
  userId: string;
  tags?: string[];
}) {
  const whereClause: any = { ownerId: userId };
  const tagFilter = buildTagFilter(tags);

  if (tagFilter) {
    whereClause.AND = [tagFilter];
  }

  return prisma.item.findMany({
    where: whereClause,
    include: {
      ...itemTagsInclude,
      lendingRequests: {
        include: {
          requester: {
            select: { id: true, email: true, name: true },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * With a `clientRequestId` (generated in the browser) this is idempotent: the
 * owner sending the same id again gets the item they already created. An id
 * already used by someone else fails on the unique constraint instead of
 * revealing or touching that item.
 */
export async function createItem({
  name,
  description,
  category,
  condition,
  photoKey,
  photoUrl,
  ownerId,
  clientRequestId,
}: {
  name: string;
  description?: string;
  category?: string;
  condition?: string;
  photoKey?: string;
  photoUrl?: string | null;
  ownerId: string;
  clientRequestId?: string;
}) {
  try {
    return await prisma.item.create({
      data: {
        name,
        description,
        category,
        condition,
        photoKey,
        photoUrl,
        ownerId,
        clientRequestId,
      },
    });
  } catch (error) {
    // Relying on the constraint rather than looking first also covers two
    // copies of the same request racing each other.
    const isDuplicate = (error as { code?: string }).code === "P2002";
    if (!isDuplicate || !clientRequestId) throw error;

    const existing = await prisma.item.findFirst({
      where: { clientRequestId, ownerId },
    });
    if (!existing) throw error;
    return existing;
  }
}

export async function updateItem({
  id,
  name,
  description,
  category,
  condition,
  photoKey,
  photoUrl,
}: {
  id: string;
  name?: string;
  description?: string;
  category?: string;
  condition?: string;
  photoKey?: string | null;
  photoUrl?: string | null;
}) {
  return prisma.item.update({
    where: { id },
    data: {
      name,
      description,
      category,
      condition,
      photoKey,
      photoUrl,
    },
  });
}

export async function deleteItem({
  id,
  ownerId,
}: {
  id: string;
  ownerId: string;
}) {
  const item = await prisma.item.findUnique({
    where: { id },
    select: {
      photoKey: true,
      ownerId: true,
      lendingRequests: {
        where: {
          status: {
            in: UNAVAILABLE_LENDING_STATUSES,
          },
        },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!item) {
    throw new Error("Item not found");
  }

  if (item.ownerId !== ownerId) {
    throw new Error("Unauthorized");
  }

  if (item.lendingRequests.length > 0) {
    throw new Error(
      "Cannot delete an item with active lending requests. Clear the queue first."
    );
  }

  if (item.photoKey) {
    await removeItemPhoto(item.photoKey);
  }

  return prisma.item.delete({
    where: { id },
  });
}

export async function requestToBorrowItem({
  requesterId,
  itemId,
  requestNote,
  dueDate,
}: {
  requesterId: string;
  itemId: string;
  requestNote?: string;
  dueDate?: Date | null;
}) {
  // Check if user already has a pending or approved request for this item
  const existingRequest = await prisma.lendingRequest.findFirst({
    where: {
      requesterId,
      itemId,
      status: {
        in: ACTIVE_BORROWER_REQUEST_STATUSES,
      },
    },
  });

  if (existingRequest) {
    throw new Error(
      "You already have an active request for this item"
    );
  }

  // Get the item to find the owner
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: { ownerId: true, ownerUnavailable: true },
  });

  if (!item) {
    throw new Error("Item not found");
  }

  if (item.ownerId === requesterId) {
    throw new Error("You cannot request your own item");
  }

  const sharedCount = await prisma.item.count({
    where: { id: itemId, owner: sharesActiveCommunityFilter(requesterId) },
  });

  if (sharedCount === 0) {
    throw new Error("You do not share a community with this item's owner");
  }

  if (item.ownerUnavailable) {
    throw new LendingBlockedError("This item is not available right now.");
  }

  const request = await prisma.lendingRequest.create({
    data: {
      requesterId,
      itemId,
      itemOwnerId: item.ownerId,
      requestNote,
      ...(dueDate ? { dueDate } : {}),
    },
  });

  await syncItemAvailability(itemId);

  return request;
}

/**
 * An item is Available only when nobody is pending, approved, or borrowing it,
 * the owner has not manually checked it out to someone outside the system, and
 * the owner has not taken it off the shelf.
 * Pending requests keep it off the shelf so later borrowers join the queue.
 */
export async function syncItemAvailability(
  itemId: string,
  db: Prisma.TransactionClient = prisma
) {
  const [blockingCount, item] = await Promise.all([
    db.lendingRequest.count({
      where: {
        itemId,
        status: { in: UNAVAILABLE_LENDING_STATUSES },
      },
    }),
    db.item.findUnique({
      where: { id: itemId },
      select: { checkedOutTo: true, ownerUnavailable: true },
    }),
  ]);

  const isManuallyCheckedOut = Boolean(item?.checkedOutTo?.trim());

  return db.item.update({
    where: { id: itemId },
    data: {
      isAvailable:
        blockingCount === 0 && !isManuallyCheckedOut && !item?.ownerUnavailable,
    },
  });
}

/**
 * Owner takes an item off the shelf, or puts it back. It can be set during a
 * loan: it only stops new requests and approvals, so an approved or borrowed
 * request carries on. When `lifted` is true the caller should follow up with
 * `notifyNextInQueue`.
 */
export async function setItemOwnerUnavailable({
  userId,
  itemId,
  ownerUnavailable,
}: {
  userId: string;
  itemId: string;
  ownerUnavailable: boolean;
}) {
  return prisma.$transaction(async (tx) => {
    // Takes the write lock first; see updateLendingRequestStatus.
    await tx.$executeRaw`UPDATE "Item" SET "isAvailable" = "isAvailable" WHERE "id" = ${itemId}`;

    // Scoped to a real change, so of two identical submits only one lifts the
    // hold.
    const { count } = await tx.item.updateMany({
      where: {
        id: itemId,
        ownerId: userId,
        ownerUnavailable: !ownerUnavailable,
      },
      data: { ownerUnavailable },
    });

    const item = await tx.item.findUnique({
      where: { id: itemId },
      select: {
        name: true,
        ownerId: true,
        checkedOutTo: true,
        lendingRequests: {
          where: { status: { in: HOLDER_LENDING_STATUSES } },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (!item) {
      throw new Error("Item not found");
    }

    if (item.ownerId !== userId) {
      throw new Error("Unauthorized");
    }

    await syncItemAvailability(itemId, tx);

    return {
      name: item.name,
      changed: count > 0,
      lifted: count > 0 && !ownerUnavailable,
      hasHolder:
        item.lendingRequests.length > 0 || Boolean(item.checkedOutTo?.trim()),
    };
  });
}

/**
 * Owner marks an item checked out to a free-text name (e.g. a neighbour who
 * is not a ShareStuff user). Blocked while a system request is already holding
 * the item (approved or borrowed).
 */
export async function markItemManuallyCheckedOut({
  userId,
  itemId,
  checkedOutTo,
}: {
  userId: string;
  itemId: string;
  checkedOutTo: string;
}) {
  const name = checkedOutTo.trim();
  if (!name) {
    throw new Error("Enter who has this item");
  }

  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      ownerId: true,
      name: true,
      checkedOutTo: true,
    },
  });

  if (!item) {
    throw new Error("Item not found");
  }

  if (item.ownerId !== userId) {
    throw new Error("Unauthorized");
  }

  if (item.checkedOutTo?.trim()) {
    throw new Error("This item is already checked out");
  }

  const existingHolder = await prisma.lendingRequest.findFirst({
    where: {
      itemId,
      status: { in: HOLDER_LENDING_STATUSES },
    },
  });

  if (existingHolder) {
    throw new Error(
      "Another request is already approved or borrowed for this item"
    );
  }

  return prisma.item.update({
    where: { id: itemId },
    data: {
      checkedOutTo: name,
      checkedOutAt: new Date(),
      isAvailable: false,
    },
  });
}

/**
 * Owner clears a manual out-of-band checkout and restores availability unless
 * the lending queue still blocks the item.
 */
export async function clearItemManualCheckout({
  userId,
  itemId,
}: {
  userId: string;
  itemId: string;
}) {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      ownerId: true,
      name: true,
      checkedOutTo: true,
    },
  });

  if (!item) {
    throw new Error("Item not found");
  }

  if (item.ownerId !== userId) {
    throw new Error("Unauthorized");
  }

  if (!item.checkedOutTo?.trim()) {
    throw new Error("This item is not manually checked out");
  }

  await prisma.item.update({
    where: { id: itemId },
    data: {
      checkedOutTo: null,
      checkedOutAt: null,
    },
  });

  await syncItemAvailability(itemId);

  return item;
}

export async function getLendingRequestsForUser({
  userId,
}: {
  userId: string;
}) {
  const requests = await prisma.lendingRequest.findMany({
    where: {
      OR: [{ requesterId: userId }, { itemOwnerId: userId }],
    },
    include: {
      requester: {
        select: { id: true, email: true, name: true },
      },
      itemOwner: {
        select: { id: true, email: true, name: true },
      },
      item: {
        select: {
          id: true,
          name: true,
          description: true,
          ownerUnavailable: true,
          lendingRequests: {
            select: {
              requesterId: true,
              status: true,
              createdAt: true,
            },
            orderBy: queueOrder,
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  // A borrower needs the queue to work out their own position, not to learn
  // who else is in it: blank everyone else's id unless the viewer owns the item.
  return requests.map((request) =>
    request.itemOwnerId === userId
      ? request
      : {
          ...request,
          item: {
            ...request.item,
            lendingRequests: request.item.lendingRequests.map((queued) => ({
              ...queued,
              requesterId: queued.requesterId === userId ? userId : "",
            })),
          },
        }
  );
}

/**
 * Applies a status transition and resyncs availability atomically. The no-op
 * write comes first because it takes SQLite's write lock: concurrent changes
 * then queue up behind it instead of failing when a read turns into a write,
 * and two approvals for the same item can't both see it as free. Approvals are
 * first come, first served: owners skip someone by declining their request.
 */
export async function updateLendingRequestStatus({
  requestId,
  itemId,
  status,
  responseNote,
  dueDate,
}: {
  requestId: string;
  itemId: string;
  status: LendingStatus;
  responseNote?: string;
  dueDate?: Date | null;
}) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE "Item" SET "isAvailable" = "isAvailable" WHERE "id" = ${itemId}`;

    const current = await tx.lendingRequest.findUnique({
      where: { id: requestId },
      select: { status: true },
    });

    if (
      !current ||
      !getAllowedLendingRequestStatusesForUpdate(status).includes(
        current.status as LendingStatus
      )
    ) {
      throw new Error("Invalid request status transition");
    }

    if (status === "APPROVED") {
      const item = await tx.item.findUnique({
        where: { id: itemId },
        select: { checkedOutTo: true, ownerUnavailable: true },
      });

      if (item?.checkedOutTo?.trim()) {
        throw new Error(
          "This item is checked out outside the system. Mark it returned first."
        );
      }

      const existingHolder = await tx.lendingRequest.findFirst({
        where: {
          itemId,
          id: { not: requestId },
          status: { in: HOLDER_LENDING_STATUSES },
        },
      });

      if (existingHolder) {
        throw new Error(
          "Another request is already approved or borrowed for this item"
        );
      }

      if (item?.ownerUnavailable) {
        throw new LendingBlockedError(
          "You're not lending this item right now. Turn lending back on before approving a request."
        );
      }

      const firstInLine = await tx.lendingRequest.findFirst({
        where: { itemId, status: "PENDING" },
        orderBy: queueOrder,
        select: { id: true },
      });

      if (firstInLine?.id !== requestId) {
        throw new LendingBlockedError(
          "Requests are first come, first served. Approve or decline #1 first."
        );
      }
    }

    await tx.lendingRequest.update({
      where: { id: requestId },
      data: {
        status,
        responseNote,
        ...(dueDate !== undefined ? { dueDate } : {}),
        ...(status === "BORROWED" ? { borrowedAt: new Date() } : {}),
        ...(status === "RETURNED" ? { returnedAt: new Date() } : {}),
      },
    });

    await syncItemAvailability(itemId, tx);
  });
}

export function getAllowedLendingRequestStatusesForUpdate(
  targetStatus: LendingStatus
): LendingStatus[] {
  switch (targetStatus) {
    case "APPROVED":
      return ["PENDING"];
    // Declining a pending request, or withdrawing an approval before pickup.
    case "REJECTED":
      return ["PENDING", "APPROVED"];
    case "BORROWED":
      return ["APPROVED"];
    case "RETURNED":
      return ["BORROWED"];
    case "CANCELLED":
      return ["PENDING", "APPROVED"];
    default:
      return [];
  }
}

export async function updateLendingRequestForItemOwner({
  userId,
  itemId,
  requestId,
  status,
  responseNote,
  dueDate,
}: {
  userId: string;
  itemId: string;
  requestId: string;
  status: LendingStatus;
  responseNote?: string;
  dueDate?: Date | null;
}) {
  const allowedFromStatuses = getAllowedLendingRequestStatusesForUpdate(status);

  // Owners reject; only the borrower can cancel (see cancelLendingRequest).
  if (status === "CANCELLED" || allowedFromStatuses.length === 0) {
    throw new Error("Invalid status");
  }

  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: { id: true, ownerId: true },
  });

  if (!item) {
    throw new Error("Item not found");
  }

  if (item.ownerId !== userId) {
    throw new Error("Unauthorized");
  }

  const lendingRequest = await prisma.lendingRequest.findUnique({
    where: { id: requestId },
    include: {
      item: {
        select: { id: true, name: true },
      },
      requester: {
        select: { id: true, name: true, email: true },
      },
      itemOwner: {
        select: { id: true },
      },
    },
  });

  if (!lendingRequest || lendingRequest.itemId !== itemId) {
    throw new Error("Invalid request");
  }

  if (
    !allowedFromStatuses.includes(lendingRequest.status as LendingStatus)
  ) {
    throw new Error("Invalid request status transition");
  }

  await updateLendingRequestStatus({
    requestId,
    itemId,
    status,
    responseNote: responseNote?.trim() || undefined,
    dueDate,
  });

  return lendingRequest;
}

/**
 * Either the owner or the approved borrower can mark the item as picked up.
 */
export async function markLendingRequestBorrowed({
  userId,
  requestId,
  itemId,
}: {
  userId: string;
  requestId: string;
  /** When given, the request must be for this item. */
  itemId?: string;
}) {
  const lendingRequest = await prisma.lendingRequest.findUnique({
    where: { id: requestId },
    include: {
      item: {
        select: { id: true, name: true },
      },
      requester: {
        select: { id: true, name: true, email: true },
      },
      itemOwner: {
        select: { id: true },
      },
    },
  });

  if (!lendingRequest || (itemId && lendingRequest.itemId !== itemId)) {
    throw new Error("Invalid request");
  }

  if (
    lendingRequest.requesterId !== userId &&
    lendingRequest.itemOwnerId !== userId
  ) {
    throw new Error("Unauthorized");
  }

  if (lendingRequest.status !== "APPROVED") {
    throw new Error("Invalid request status transition");
  }

  await updateLendingRequestStatus({
    requestId,
    itemId: lendingRequest.itemId,
    status: "BORROWED",
  });

  return lendingRequest;
}

/**
 * A borrower can withdraw their own request any time before pickup; history is
 * kept as CANCELLED.
 */
export async function cancelLendingRequest({
  userId,
  requestId,
}: {
  userId: string;
  requestId: string;
}) {
  const lendingRequest = await prisma.lendingRequest.findUnique({
    where: { id: requestId },
    include: {
      item: {
        select: { id: true, name: true },
      },
      requester: {
        select: { id: true },
      },
      itemOwner: {
        select: { id: true },
      },
    },
  });

  if (!lendingRequest) {
    throw new Error("Invalid request");
  }

  if (lendingRequest.requesterId !== userId) {
    throw new Error("Unauthorized");
  }

  if (
    !getAllowedLendingRequestStatusesForUpdate("CANCELLED").includes(
      lendingRequest.status as LendingStatus
    )
  ) {
    throw new Error("Only pending or approved requests can be cancelled");
  }

  await updateLendingRequestStatus({
    requestId,
    itemId: lendingRequest.itemId,
    status: "CANCELLED",
  });

  return lendingRequest;
}

/**
 * When nobody holds the item any more, tells the oldest pending requester they
 * are next and reminds the owner that someone is waiting. Does nothing while
 * the item is still held, while the owner isn't lending it, or when the queue
 * is empty.
 */
export async function notifyNextInQueue({
  itemId,
  ownerLink,
  vacatedBy,
}: {
  itemId: string;
  ownerLink: string;
  /** A pending request that just left; only matters if it was at the front. */
  vacatedBy?: { createdAt: Date };
}) {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: {
      name: true,
      ownerId: true,
      checkedOutTo: true,
      ownerUnavailable: true,
      lendingRequests: {
        where: { status: { in: ACTIVE_BORROWER_REQUEST_STATUSES } },
        include: { requester: { select: { name: true, email: true } } },
        orderBy: queueOrder,
      },
    },
  });

  if (!item || item.checkedOutTo?.trim() || item.ownerUnavailable) {
    return;
  }

  const isHeld = item.lendingRequests.some((request) =>
    HOLDER_LENDING_STATUSES.includes(request.status as LendingStatus)
  );
  const next = item.lendingRequests[0];

  if (isHeld || !next) {
    return;
  }

  if (vacatedBy && vacatedBy.createdAt > next.createdAt) {
    return;
  }

  await createNotification({
    userId: next.requesterId,
    type: "QUEUE_ITEM_AVAILABLE",
    title: "You're Next in Line",
    message: `"${item.name}" is free and you're next in line. The owner can now approve your request.`,
    link: "/lending",
  });
  await createNotification({
    userId: item.ownerId,
    type: "QUEUE_WAITING",
    title: "Someone Is Waiting",
    message: `"${item.name}" is free and ${
      next.requester.name || next.requester.email
    } is next in line. You can approve their request now.`,
    link: ownerLink,
  });
}

/**
 * `lendingRequest` is the record as it was before the change, so its status is
 * the one being moved away from. Requesters are always sent to /lending: item
 * pages can be owner-only or in a community they don't belong to.
 */
export async function notifyLendingRequestStatusChange({
  lendingRequest,
  status,
  ownerLink,
}: {
  lendingRequest: {
    requesterId: string;
    itemOwnerId: string;
    itemId: string;
    status: string;
    createdAt: Date;
    item: { name: string };
  };
  status: LendingStatus;
  ownerLink: string;
}) {
  const requesterLink = "/lending";
  const wasApproved = lendingRequest.status === "APPROVED";
  const itemName = lendingRequest.item.name;

  if (status === "APPROVED") {
    await createNotification({
      userId: lendingRequest.requesterId,
      type: "LENDING_APPROVED",
      title: "Ready for Pickup",
      message: `Your request to borrow "${itemName}" was approved. It's ready to collect.`,
      link: requesterLink,
    });
  } else if (status === "REJECTED") {
    await createNotification({
      userId: lendingRequest.requesterId,
      type: "LENDING_REJECTED",
      title: wasApproved ? "Approval Withdrawn" : "Lending Request Rejected",
      message: wasApproved
        ? `The owner withdrew their approval of your request to borrow "${itemName}".`
        : `Your request to borrow "${itemName}" has been rejected.`,
      link: requesterLink,
    });
  } else if (status === "BORROWED") {
    await createNotification({
      userId: lendingRequest.requesterId,
      type: "ITEM_BORROWED",
      title: "Item Marked as Borrowed",
      message: `"${itemName}" has been marked as borrowed.`,
      link: requesterLink,
    });
    await createNotification({
      userId: lendingRequest.itemOwnerId,
      type: "ITEM_BORROWED",
      title: "Item Borrowed",
      message: `Someone has borrowed "${itemName}".`,
      link: ownerLink,
    });
  } else if (status === "RETURNED") {
    await createNotification({
      userId: lendingRequest.requesterId,
      type: "ITEM_RETURNED",
      title: "Item Returned",
      message: `"${itemName}" has been marked as returned.`,
      link: requesterLink,
    });
    await createNotification({
      userId: lendingRequest.itemOwnerId,
      type: "ITEM_RETURNED",
      title: "Item Returned",
      message: `"${itemName}" has been returned.`,
      link: ownerLink,
    });
  } else if (status === "CANCELLED") {
    await createNotification({
      userId: lendingRequest.itemOwnerId,
      type: "LENDING_CANCELLED",
      title: "Borrow Request Cancelled",
      message: wasApproved
        ? `The borrower you approved for "${itemName}" cancelled before pickup.`
        : `A borrow request for "${itemName}" was cancelled.`,
      link: ownerLink,
    });
  }

  if (["RETURNED", "REJECTED", "CANCELLED"].includes(status)) {
    await notifyNextInQueue({
      itemId: lendingRequest.itemId,
      ownerLink,
      vacatedBy:
        lendingRequest.status === "PENDING" ? lendingRequest : undefined,
    });
  }
}

export async function getCurrentBorrower({ itemId }: { itemId: string }) {
  const request = await prisma.lendingRequest.findFirst({
    where: {
      itemId,
      status: "BORROWED",
    },
    include: {
      requester: {
        select: { id: true, email: true, name: true },
      },
    },
  });

  return request?.requester;
}
