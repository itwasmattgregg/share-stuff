/**
 * Admin pages show timestamps in the viewer's own time zone, like the rest of
 * the app. See ~/utils/time-zone for how server and browser stay in agreement.
 */
import { formatDate, formatTime } from "~/utils/time-zone";

export function formatAdminDate(date: Date | string) {
  return formatDate(date);
}

export function formatAdminTime(date: Date | string) {
  return formatTime(date);
}
