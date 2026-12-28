/**
 * Dates are stored in UTC and shown in the viewer's own time zone.
 *
 * The server cannot know a browser's time zone, so the browser reports it in a
 * small cookie. The server formats with that zone and the browser hydrates
 * with the same value, so both produce identical text. On a first visit there
 * is no cookie yet: times are rendered in UTC and labelled as such, then
 * re-rendered in local time as soon as the browser has reported its zone.
 *
 * Due dates are the exception: they are calendar days, not moments, and are
 * formatted separately so "due March 3" reads the same everywhere.
 */

export const TIME_ZONE_COOKIE = "tz";

declare global {
  // Set by entry.server.tsx; returns the zone for the request being rendered.
  // eslint-disable-next-line no-var
  var __shareStuffRenderTimeZone: (() => string | null) | undefined;
}

let clientTimeZone: string | null = null;

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    return false;
  }

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function readTimeZoneCookie(cookieHeader: string | null | undefined) {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== TIME_ZONE_COOKIE) continue;

    try {
      const value = decodeURIComponent(rest.join("="));
      return isValidTimeZone(value) ? value : null;
    } catch {
      return null;
    }
  }

  return null;
}

export function setClientTimeZone(timeZone: string | null) {
  clientTimeZone = timeZone;
}

/** The viewer's zone, or null when it isn't known yet (times then show in UTC). */
export function getDisplayTimeZone(): string | null {
  if (typeof document === "undefined") {
    return globalThis.__shareStuffRenderTimeZone?.() ?? null;
  }

  return clientTimeZone;
}

export function detectBrowserTimeZone() {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(timeZone) ? timeZone : null;
  } catch {
    return null;
  }
}

function getParts(date: Date | string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date(date));

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return {
    month: get("month"),
    day: get("day"),
    year: get("year"),
    hour: get("hour"),
    minute: get("minute"),
    dayPeriod: get("dayPeriod").toUpperCase(),
  };
}

// The strings are assembled by hand rather than taken from Intl whole: its
// separators (including which kind of space precedes AM/PM) differ between
// Node and browser ICU versions, which would break hydration.

/** e.g. "Mar 3, 2026" in the viewer's time zone. */
export function formatDate(date: Date | string) {
  const { month, day, year } = getParts(date, getDisplayTimeZone() ?? "UTC");
  return `${month} ${day}, ${year}`;
}

/** e.g. "2:30 PM" in the viewer's time zone ("2:30 PM UTC" until it is known). */
export function formatTime(date: Date | string) {
  const timeZone = getDisplayTimeZone();
  const { hour, minute, dayPeriod } = getParts(date, timeZone ?? "UTC");
  return `${hour}:${minute} ${dayPeriod}${timeZone ? "" : " UTC"}`;
}

/** e.g. "Mar 3, 2026, 2:30 PM" in the viewer's time zone. */
export function formatDateTime(date: Date | string) {
  return `${formatDate(date)}, ${formatTime(date)}`;
}
