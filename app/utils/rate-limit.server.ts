import { normalizeEmail } from "~/utils/email";

/**
 * In-memory sliding-window rate limiting.
 *
 * State lives in this process: it is lost on restart and is not shared between
 * machines. That is fine while the app runs as a single Fly machine; running
 * more than one would multiply every limit by the machine count and needs a
 * shared store instead.
 */

type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

const MAX_TRACKED_KEYS = 10_000;

export function createRateLimiter({
  limit,
  windowMs,
}: {
  limit: number;
  windowMs: number;
}) {
  const hitsByKey = new Map<string, number[]>();

  function pruneIfFull(now: number) {
    if (hitsByKey.size < MAX_TRACKED_KEYS) return;

    for (const [key, hits] of hitsByKey) {
      if (hits[hits.length - 1] <= now - windowMs) hitsByKey.delete(key);
    }

    // Everything is still live: drop the oldest-created key to bound memory.
    if (hitsByKey.size >= MAX_TRACKED_KEYS) {
      const oldest = hitsByKey.keys().next().value;
      if (oldest !== undefined) hitsByKey.delete(oldest);
    }
  }

  return {
    /** Records an attempt, unless the key is already over its limit. */
    consume(key: string): RateLimitResult {
      const now = Date.now();
      const hits = (hitsByKey.get(key) ?? []).filter(
        (hit) => hit > now - windowMs
      );

      if (hits.length >= limit) {
        hitsByKey.set(key, hits);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((hits[0] + windowMs - now) / 1000)
          ),
        };
      }

      if (!hitsByKey.has(key)) pruneIfFull(now);
      hits.push(now);
      hitsByKey.set(key, hits);
      return { allowed: true };
    },
    reset(key: string) {
      hitsByKey.delete(key);
    },
    clear() {
      hitsByKey.clear();
    },
  };
}

const MINUTE_MS = 60 * 1000;

// `perAccount` is keyed by IP + email, so nobody can lock another person out
// from elsewhere. `perIp` catches one client cycling through many addresses.
const limiters = {
  login: {
    perAccount: createRateLimiter({ limit: 10, windowMs: 15 * MINUTE_MS }),
    perIp: createRateLimiter({ limit: 50, windowMs: 15 * MINUTE_MS }),
  },
  // Shared by every form that sends an email to an address the visitor typed.
  email: {
    perAccount: createRateLimiter({ limit: 5, windowMs: 60 * MINUTE_MS }),
    perIp: createRateLimiter({ limit: 20, windowMs: 60 * MINUTE_MS }),
  },
};

type RateLimitedAction = keyof typeof limiters;

export function getClientIp(request: Request): string | undefined {
  const flyClientIp = request.headers.get("Fly-Client-IP")?.trim();
  if (flyClientIp) return flyClientIp;

  return (
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || undefined
  );
}

function accountKey(request: Request, email: string) {
  return `${getClientIp(request) ?? "unknown"}|${normalizeEmail(email)}`;
}

export function consumeRateLimit(
  action: RateLimitedAction,
  { request, email }: { request: Request; email: string }
): RateLimitResult {
  const ip = getClientIp(request);
  // Without an IP every visitor would share one bucket, so skip that check.
  if (ip) {
    const result = limiters[action].perIp.consume(ip);
    if (!result.allowed) return result;
  }

  return limiters[action].perAccount.consume(accountKey(request, email));
}

/** Forgets earlier attempts for this client + email, e.g. after logging in. */
export function clearRateLimit(
  action: RateLimitedAction,
  { request, email }: { request: Request; email: string }
) {
  limiters[action].perAccount.reset(accountKey(request, email));
}

/** Clears all state. For tests. */
export function resetRateLimits() {
  for (const { perAccount, perIp } of Object.values(limiters)) {
    perAccount.clear();
    perIp.clear();
  }
}

export function rateLimitMessage(retryAfterSeconds: number) {
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `Too many attempts. Please try again in ${minutes} ${
    minutes === 1 ? "minute" : "minutes"
  }.`;
}

export function rateLimitResponseInit(retryAfterSeconds: number) {
  return {
    status: 429,
    headers: { "Retry-After": String(retryAfterSeconds) },
  };
}
