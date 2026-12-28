import { useRevalidator } from "@remix-run/react";
import { useEffect } from "react";

import {
  TIME_ZONE_COOKIE,
  detectBrowserTimeZone,
  getDisplayTimeZone,
  setClientTimeZone,
} from "~/utils/time-zone";

const ONE_YEAR_IN_SECONDS = 60 * 60 * 24 * 365;

/**
 * Tells the server which time zone this browser is in (via a cookie) and, when
 * that differs from what the page was rendered with — a first visit, or the
 * device has travelled — re-renders the page's dates in local time.
 */
export default function TimeZoneSync() {
  const revalidator = useRevalidator();

  useEffect(() => {
    const check = () => {
      const timeZone = detectBrowserTimeZone();
      if (!timeZone || timeZone === getDisplayTimeZone()) return;

      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(
        timeZone
      )}; Path=/; Max-Age=${ONE_YEAR_IN_SECONDS}; SameSite=Lax${secure}`;
      setClientTimeZone(timeZone);
      revalidator.revalidate();
    };

    check();
    // An installed app can stay open across a flight.
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
    // revalidator is a new object every render; the check itself is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
