import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearRateLimit,
  consumeRateLimit,
  createRateLimiter,
  getClientIp,
  resetRateLimits,
} from "./rate-limit.server";

function requestFrom(headers: Record<string, string>) {
  return new Request("http://localhost/login", { headers });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetRateLimits();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createRateLimiter", () => {
  it("blocks a key at its limit without affecting others", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });

    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a")).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
    expect(limiter.consume("b").allowed).toBe(true);
  });

  it("lets attempts through again as old ones leave the window", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });

    limiter.consume("a");
    vi.advanceTimersByTime(40_000);
    limiter.consume("a");
    expect(limiter.consume("a")).toEqual({
      allowed: false,
      retryAfterSeconds: 20,
    });

    vi.advanceTimersByTime(20_000);
    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(false);
  });

  it("forgets a key on reset", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
    limiter.consume("a");
    limiter.reset("a");
    expect(limiter.consume("a").allowed).toBe(true);
  });
});

describe("getClientIp", () => {
  it("prefers Fly-Client-IP, then the first X-Forwarded-For hop", () => {
    expect(
      getClientIp(
        requestFrom({
          "Fly-Client-IP": "1.1.1.1",
          "X-Forwarded-For": "2.2.2.2, 3.3.3.3",
        })
      )
    ).toBe("1.1.1.1");
    expect(
      getClientIp(requestFrom({ "X-Forwarded-For": "2.2.2.2, 3.3.3.3" }))
    ).toBe("2.2.2.2");
    expect(getClientIp(requestFrom({}))).toBeUndefined();
  });
});

describe("consumeRateLimit", () => {
  const request = requestFrom({ "Fly-Client-IP": "1.1.1.1" });

  it("treats differently-cased emails as one account per client", () => {
    for (let i = 0; i < 5; i++) {
      consumeRateLimit("email", { request, email: "a@example.com" });
    }

    expect(
      consumeRateLimit("email", { request, email: " A@Example.com" }).allowed
    ).toBe(false);
    expect(
      consumeRateLimit("email", {
        request: requestFrom({ "Fly-Client-IP": "2.2.2.2" }),
        email: "a@example.com",
      }).allowed
    ).toBe(true);

    clearRateLimit("email", { request, email: "a@example.com" });
    expect(
      consumeRateLimit("email", { request, email: "a@example.com" }).allowed
    ).toBe(true);
  });

  it("limits one client cycling through addresses", () => {
    for (let i = 0; i < 20; i++) {
      expect(
        consumeRateLimit("email", { request, email: `${i}@example.com` })
          .allowed
      ).toBe(true);
    }
    expect(
      consumeRateLimit("email", { request, email: "next@example.com" }).allowed
    ).toBe(false);
  });

  it("does not put clients without a known IP in one shared bucket", () => {
    for (let i = 0; i < 30; i++) {
      expect(
        consumeRateLimit("email", {
          request: requestFrom({}),
          email: `${i}@example.com`,
        }).allowed
      ).toBe(true);
    }
  });
});
