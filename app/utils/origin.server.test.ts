import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getAppOrigin } from "./origin.server";

const ENV_KEYS = [
  "APP_ORIGIN",
  "APP_HOSTNAMES",
  "TURNSTILE_HOSTNAMES",
  "NODE_ENV",
] as const;
const env: Record<string, string | undefined> = process.env;
const originalEnv = { ...env };

function request(headers: Record<string, string> = {}, url = "http://evil.test/") {
  // Not a real Request: the browser-like test environment may drop `Host`.
  return { url, headers: new Headers(headers) } as Request;
}

beforeEach(() => {
  for (const key of ENV_KEYS) delete env[key];
  env.NODE_ENV = "production";
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete env[key];
    else env[key] = originalEnv[key];
  }
});

describe("getAppOrigin", () => {
  it("uses APP_ORIGIN whatever the request says", () => {
    process.env.APP_ORIGIN = "https://share-stuff.com/";
    process.env.APP_HOSTNAMES = "evil.test";
    expect(getAppOrigin(request({ Host: "evil.test" }))).toBe(
      "https://share-stuff.com"
    );
  });

  it("rejects an invalid APP_ORIGIN", () => {
    process.env.APP_ORIGIN = "share-stuff.com";
    expect(() => getAppOrigin(request())).toThrow(/APP_ORIGIN/);
  });

  it("uses https and the request host only when it is allow-listed", () => {
    process.env.TURNSTILE_HOSTNAMES = "share-stuff.com,share-stuff.fly.dev";
    expect(getAppOrigin(request({ Host: "share-stuff.fly.dev" }))).toBe(
      "https://share-stuff.fly.dev"
    );
    expect(
      getAppOrigin(
        request({ "X-Forwarded-Host": "evil.test", Host: "share-stuff.com:81" })
      )
    ).toBe("https://share-stuff.com");
    expect(() => getAppOrigin(request({ Host: "evil.test" }))).toThrow(
      /trusted origin/
    );
  });

  it("prefers APP_HOSTNAMES over TURNSTILE_HOSTNAMES", () => {
    process.env.TURNSTILE_HOSTNAMES = "old.example";
    process.env.APP_HOSTNAMES = "new.example";
    expect(getAppOrigin(request({ Host: "new.example" }))).toBe(
      "https://new.example"
    );
    expect(() => getAppOrigin(request({ Host: "old.example" }))).toThrow();
  });

  it("keeps http and the port for local servers", () => {
    process.env.TURNSTILE_HOSTNAMES = "localhost";
    expect(getAppOrigin(request({ Host: "localhost:3000" }))).toBe(
      "http://localhost:3000"
    );
  });

  it("falls back to the request origin outside production", () => {
    env.NODE_ENV = "development";
    expect(getAppOrigin(request({}, "http://devbox:3000/join"))).toBe(
      "http://devbox:3000"
    );
  });
});
