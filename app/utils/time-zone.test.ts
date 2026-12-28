import { afterEach, describe, expect, it } from "vitest";

import {
  formatDate,
  formatDateTime,
  formatTime,
  isValidTimeZone,
  readTimeZoneCookie,
  setClientTimeZone,
} from "./time-zone";

const MOMENT = "2026-03-04T02:30:00.000Z";

describe("time zone display", () => {
  afterEach(() => setClientTimeZone(null));

  it("shows UTC, labelled, until the viewer's zone is known", () => {
    expect(formatDateTime(MOMENT)).toBe("Mar 4, 2026, 2:30 AM UTC");
    expect(formatTime(MOMENT)).toBe("2:30 AM UTC");
    expect(formatDate(MOMENT)).toBe("Mar 4, 2026");
  });

  it("shows the viewer's local date and time once the zone is known", () => {
    setClientTimeZone("America/Chicago");

    // 02:30 UTC on the 4th is the evening of the 3rd in Chicago.
    expect(formatDateTime(MOMENT)).toBe("Mar 3, 2026, 8:30 PM");
    expect(formatDate(MOMENT)).toBe("Mar 3, 2026");
  });

  it("uses only plain spaces so server and browser output match", () => {
    setClientTimeZone("Asia/Kolkata");
    expect(formatDateTime(MOMENT)).toMatch(/^[\x20-\x7E]+$/);
    expect(formatDateTime(MOMENT)).toBe("Mar 4, 2026, 8:00 AM");
  });
});

describe("readTimeZoneCookie", () => {
  it("reads a valid zone", () => {
    expect(
      readTimeZoneCookie("a=1; tz=America%2FLos_Angeles; __session=x")
    ).toBe("America/Los_Angeles");
  });

  it("ignores missing, malformed or unknown zones", () => {
    expect(readTimeZoneCookie(null)).toBeNull();
    expect(readTimeZoneCookie("__session=x")).toBeNull();
    expect(readTimeZoneCookie("tz=Not%2FA_Zone")).toBeNull();
    expect(readTimeZoneCookie("tz=%E0%A4%A")).toBeNull();
    expect(isValidTimeZone("x".repeat(100))).toBe(false);
  });
});
