import { cssBundleHref } from "@remix-run/css-bundle";
import type { LinksFunction, LoaderFunctionArgs, MetaFunction } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Links,
  LiveReload,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  isRouteErrorResponse,
  useLoaderData,
  useRouteError,
} from "@remix-run/react";

import ErrorPage from "~/components/ErrorPage";
import TimeZoneSync from "~/components/TimeZoneSync";
import NetworkErrorPage from "~/components/NetworkErrorPage";
import OfflineBanner from "~/components/OfflineBanner";
import OfflineQueueProvider from "~/components/OfflineQueueProvider";
import { getUser, takeFlashMessage } from "~/session.server";
import { getUnreadNotificationCount } from "~/models/notification.server";
import stylesheet from "~/tailwind.css";
import {
  UNEXPECTED_ERROR_COPY,
  isNetworkError,
  routeErrorCopy,
} from "~/utils/error-copy";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: stylesheet },
  ...(cssBundleHref ? [{ rel: "stylesheet", href: cssBundleHref }] : []),
  { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
  { rel: "manifest", href: "/site.webmanifest" },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const requestUrl = new URL(request.url);
  const user = await getUser(request);
  const notificationCount = user
    ? await getUnreadNotificationCount({ userId: user.id })
    : 0;
  const { flashMessage, headers } = await takeFlashMessage(request);

  return json(
    {
      user,
      requestUrl: requestUrl.toString(),
      socialImageUrl: new URL("/og-image.png", requestUrl).toString(),
      notificationCount,
      flashMessage,
    },
    headers ? { headers } : undefined
  );
};

export const meta: MetaFunction<typeof loader> = ({ data }) => {
  const requestUrl = data?.requestUrl ?? "https://example.com";
  const socialImageUrl = data?.socialImageUrl ?? `${requestUrl}/og-image.png`;

  return [
    // For routes without their own title: an installed app shows it in the
    // window title bar and the app switcher.
    { title: "ShareStuff" },
    { property: "og:type", content: "website" },
    { property: "og:url", content: requestUrl },
    {
      property: "og:title",
      content: "ShareStuff - Private Library Communities",
    },
    {
      property: "og:description",
      content:
        "Create private library communities for the people you trust. Invite-only sharing of books, tools, and resources.",
    },
    { property: "og:image", content: socialImageUrl },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },

    { name: "twitter:card", content: "summary_large_image" },
    {
      name: "twitter:title",
      content: "ShareStuff - Private Library Communities",
    },
    {
      name: "twitter:description",
      content:
        "Create private library communities for the people you trust. Invite-only sharing of books, tools, and resources.",
    },
    { name: "twitter:image", content: socialImageUrl },
  ];
};

function Document({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        <meta charSet="utf-8" />
        <meta
          name="viewport"
          content="width=device-width,initial-scale=1,viewport-fit=cover"
        />
        <meta name="theme-color" content="#2563eb" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="ShareStuff" />
        <Meta />
        <Links />
      </head>
      <body className="h-full">
        {children}
        <OfflineBanner />
        <ScrollRestoration />
        <Scripts />
        <LiveReload />
      </body>
    </html>
  );
}

export default function App() {
  const { user } = useLoaderData<typeof loader>();

  return (
    <Document>
      <TimeZoneSync />
      <OfflineQueueProvider userId={user?.id ?? null}>
        <Outlet />
      </OfflineQueueProvider>
    </Document>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();

  if (isNetworkError(error)) {
    return (
      <Document>
        <NetworkErrorPage />
      </Document>
    );
  }

  const copy = isRouteErrorResponse(error)
    ? routeErrorCopy(error.status)
    : UNEXPECTED_ERROR_COPY;

  return (
    <Document>
      <ErrorPage
        title={copy.title}
        message={copy.message}
        detail={copy.detail}
      />
    </Document>
  );
}
