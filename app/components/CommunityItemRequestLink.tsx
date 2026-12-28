import { Link } from "@remix-run/react";

import {
  getActiveBorrowerRequestForUser,
  getBorrowerRequestStatusLabel,
} from "~/utils/lending-request";

type CommunityItemRequestLinkProps = {
  itemId: string;
  communityId: string;
  ownerId: string;
  userId: string;
  isAvailable: boolean;
  /** The owner isn't lending the item, so new requests are refused. */
  ownerUnavailable?: boolean;
  lendingRequests: Array<{ requesterId: string; status: string }>;
  className?: string;
};

export default function CommunityItemRequestLink({
  itemId,
  communityId,
  ownerId,
  userId,
  isAvailable,
  ownerUnavailable = false,
  lendingRequests,
  className = "flex flex-1 items-center justify-center whitespace-nowrap rounded-lg px-4 py-3 text-base font-medium shadow-md transition-colors min-h-[44px]",
}: CommunityItemRequestLinkProps) {
  if (ownerId === userId) {
    return null;
  }

  const activeRequest = getActiveBorrowerRequestForUser(
    lendingRequests,
    userId
  );

  if (activeRequest) {
    return (
      <Link
        to="/lending"
        className={`${className} bg-neutral-100 text-neutral-800 hover:bg-neutral-200`}
      >
        {getBorrowerRequestStatusLabel(activeRequest.status)}
      </Link>
    );
  }

  if (ownerUnavailable) {
    return (
      <span className={`${className} bg-neutral-100 text-neutral-600`}>
        Not available right now
      </span>
    );
  }

  return (
    <Link
      to={`/communities/${communityId}/items/${itemId}/request`}
      className={`${className} text-white hover:opacity-90 ${
        isAvailable
          ? "bg-success-600 hover:bg-success-700"
          : "bg-warning-500 hover:bg-warning-600"
      }`}
    >
      {isAvailable ? "Request" : "Join Queue"}
    </Link>
  );
}
