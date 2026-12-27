/**
 * Fixed-locale, UTC formatting for admin pages. The server and the browser
 * must render the same text, so nothing here depends on the runtime's locale
 * or time zone.
 */
const dateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
});

export function formatAdminDate(date: Date | string) {
  return dateFormatter.format(new Date(date));
}

// Built from the ISO string: Intl's 12-hour output uses different space
// characters across ICU versions.
export function formatAdminTime(date: Date | string) {
  return `${new Date(date).toISOString().slice(11, 16)} UTC`;
}
