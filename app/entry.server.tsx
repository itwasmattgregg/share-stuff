/**
 * By default, Remix will handle generating the HTTP Response for you.
 * You are free to delete this file if you'd like to, but if you ever want it revealed again, you can run `npx remix reveal` ✨
 * For more information, see https://remix.run/docs/en/main/file-conventions/entry.server
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { PassThrough } from "node:stream";

import type { EntryContext, HandleDataRequestFunction } from "@remix-run/node";
import { RemixServer } from "@remix-run/react";
import isbot from "isbot";
import { renderToPipeableStream } from "react-dom/server";

import { readTimeZoneCookie } from "~/utils/time-zone";

const ABORT_DELAY = 5_000;

/**
 * The viewer's time zone for the request being rendered, so dates in the HTML
 * are already in local time. AsyncLocalStorage keeps concurrent renders apart.
 */
const renderTimeZone = new AsyncLocalStorage<string | null>();
globalThis.__shareStuffRenderTimeZone = () => renderTimeZone.getStore() ?? null;

/**
 * Pages and loader data are about whoever is logged in, and devices get shared,
 * so browsers must not keep a copy that could reappear after logging out.
 * Routes can opt out by setting their own Cache-Control.
 */
function preventCachingByDefault(headers: Headers) {
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "private, no-store");
  }
}

export const handleDataRequest: HandleDataRequestFunction = (response) => {
  preventCachingByDefault(response.headers);
  return response;
};

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  remixContext: EntryContext
) {
  preventCachingByDefault(responseHeaders);

  const timeZone = readTimeZoneCookie(request.headers.get("Cookie"));

  return renderTimeZone.run(timeZone, () =>
    isbot(request.headers.get("user-agent"))
      ? handleBotRequest(
          request,
          responseStatusCode,
          responseHeaders,
          remixContext
        )
      : handleBrowserRequest(
          request,
          responseStatusCode,
          responseHeaders,
          remixContext
        )
  );
}

function handleBotRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  remixContext: EntryContext
) {
  return new Promise((resolve, reject) => {
    const { pipe, abort } = renderToPipeableStream(
      <RemixServer
        context={remixContext}
        url={request.url}
        abortDelay={ABORT_DELAY}
      />,
      {
        onAllReady() {
          const body = new PassThrough();

          responseHeaders.set("Content-Type", "text/html");

          resolve(
            new Response(body as unknown as BodyInit, {
              headers: responseHeaders,
              status: responseStatusCode,
            })
          );

          pipe(body);
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          console.error(error);
        },
      }
    );

    setTimeout(abort, ABORT_DELAY);
  });
}

function handleBrowserRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  remixContext: EntryContext
) {
  return new Promise((resolve, reject) => {
    const { pipe, abort } = renderToPipeableStream(
      <RemixServer
        context={remixContext}
        url={request.url}
        abortDelay={ABORT_DELAY}
      />,
      {
        onShellReady() {
          const body = new PassThrough();

          responseHeaders.set("Content-Type", "text/html");

          resolve(
            new Response(body as unknown as BodyInit, {
              headers: responseHeaders,
              status: responseStatusCode,
            })
          );

          pipe(body);
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          console.error(error);
          responseStatusCode = 500;
        },
      }
    );

    setTimeout(abort, ABORT_DELAY);
  });
}
