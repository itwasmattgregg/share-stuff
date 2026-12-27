import { Outlet } from "@remix-run/react";

import CommunityRouteError from "~/components/CommunityRouteError";

export default function CommunityItemsLayout() {
  return <Outlet />;
}

export function ErrorBoundary() {
  return <CommunityRouteError />;
}
