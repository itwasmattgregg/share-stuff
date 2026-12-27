const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value: string) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function getAllowedHostnames() {
  const configured =
    process.env.APP_HOSTNAMES?.trim() || process.env.TURNSTILE_HOSTNAMES || "";

  return new Set(
    configured
      .split(",")
      .map((hostname) => hostname.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * The origin to use in links that leave the app (emails, invites).
 *
 * Never build those from `request.url`: behind Fly's proxy it is `http://` and
 * follows the client-supplied Host header, so a forged Host could put an
 * attacker's domain in a victim's password reset email.
 *
 * Order: `APP_ORIGIN`; then the forwarded/request host if it is listed in
 * `APP_HOSTNAMES` (or `TURNSTILE_HOSTNAMES`); then, outside production only,
 * the request's own origin.
 */
export function getAppOrigin(request: Request): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    const url = parseUrl(configured);
    if (!url || !/^https?:$/.test(url.protocol)) {
      throw new Error("APP_ORIGIN must be an absolute http(s) URL");
    }
    return url.origin;
  }

  const allowedHostnames = getAllowedHostnames();
  const hosts = [
    request.headers.get("X-Forwarded-Host")?.split(",")[0]?.trim(),
    request.headers.get("Host")?.trim(),
  ];

  for (const host of hosts) {
    const url = host ? parseUrl(`http://${host}`) : null;
    if (!url || !allowedHostnames.has(url.hostname)) continue;

    // Local servers have no TLS and usually run on a custom port.
    return LOOPBACK_HOSTNAMES.has(url.hostname)
      ? url.origin
      : `https://${url.hostname}`;
  }

  if (process.env.NODE_ENV !== "production") {
    return new URL(request.url).origin;
  }

  throw new Error(
    "Cannot determine a trusted origin for links. Set APP_ORIGIN (e.g. https://share-stuff.com)."
  );
}
