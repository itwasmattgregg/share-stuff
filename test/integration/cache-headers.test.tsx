// @vitest-environment node
// happy-dom's AbortSignal is rejected by Remix's request handler.

import type { ServerBuild } from "@remix-run/node";
import { createRequestHandler, json } from "@remix-run/node";
import { describe, expect, it } from "vitest";

import * as entryServer from "~/entry.server";

describe("cache headers", () => {
  function route(id: string, path: string, module: object) {
    return {
      id,
      parentId: "root",
      path,
      module: { default: () => <p>{id}</p>, ...module },
    };
  }

  const CUSTOM = "public, max-age=60";
  const throwNotFound = () => {
    throw new Response("Missing", { status: 404 });
  };
  const routes = {
    root: {
      id: "root",
      path: "",
      module: {
        default: () => <html lang="en" />,
        ErrorBoundary: () => <html lang="en" />,
      },
    },
    private: route("private", "private", {
      loader: () => json({ secret: true }),
      action: () => json({ ok: true }),
    }),
    missing: route("missing", "missing", { loader: throwNotFound }),
    custom: route("custom", "custom", {
      loader: () => json({}, { headers: { "Cache-Control": CUSTOM } }),
      headers: () => ({ "Cache-Control": CUSTOM }),
    }),
  };
  const build = {
    entry: { module: entryServer },
    routes,
    assets: {
      entry: { module: "/entry.js", imports: [] },
      routes: Object.fromEntries(
        Object.values(routes).map(({ module, ...manifest }) => [
          manifest.id,
          { ...manifest, module: `/${manifest.id}.js`, imports: [] },
        ])
      ),
      url: "/manifest.js",
      version: "1",
    },
    future: {},
    publicPath: "/build/",
    assetsBuildDirectory: "public/build",
  } as unknown as ServerBuild;
  const handle = createRequestHandler(build, "test");

  async function fetchHeaders(path: string, init?: RequestInit) {
    const response = await handle(new Request(`http://localhost${path}`, init));
    await response.text();
    return {
      status: response.status,
      cacheControl: response.headers.get("Cache-Control"),
    };
  }

  it.each([
    ["a page", "/private", undefined, 200],
    ["an error page", "/missing", undefined, 404],
    ["loader data", "/private?_data=private", undefined, 200],
    ["a loader error", "/missing?_data=missing", undefined, 404],
    ["action data", "/private?_data=private", { method: "POST" }, 200],
  ])("stops browsers storing %s", async (_, path, init, status) => {
    expect(await fetchHeaders(path, init)).toEqual({
      status,
      cacheControl: "private, no-store",
    });
  });

  it.each(["/custom", "/custom?_data=custom"])(
    "keeps a Cache-Control set by the route: %s",
    async (path) => {
      expect(await fetchHeaders(path)).toEqual({
        status: 200,
        cacheControl: CUSTOM,
      });
    }
  );
});
