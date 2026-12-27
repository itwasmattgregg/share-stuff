export type NotificationEmailContent = {
  title: string;
  message: string;
  link?: string | null;
};

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/**
 * The origin for links in messages sent outside a request. There is no request
 * to fall back on (see `getAppOrigin`), so without a usable `APP_ORIGIN` the
 * answer is null and the message goes out without links.
 */
export function getConfiguredAppOrigin(): string | null {
  try {
    const url = new URL(process.env.APP_ORIGIN?.trim() ?? "");
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/** Resolves an in-app path, refusing anything that leads off the site. */
function absoluteAppUrl(
  path: string | null | undefined,
  origin: string | null
) {
  if (!path || !origin) return null;
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? url.toString() : null;
  } catch {
    return null;
  }
}

export function renderNotificationEmail({
  title,
  message,
  link,
}: NotificationEmailContent) {
  const origin = getConfiguredAppOrigin();
  const actionUrl = absoluteAppUrl(link, origin);
  const settingsUrl = absoluteAppUrl("/profile#notifications", origin);

  const footer =
    "You're getting this because email notifications are on for your ShareStuff account.";
  const turnOff = "Turn them off under Notifications in your profile";

  const text = [
    message,
    actionUrl ? `View on ShareStuff: ${actionUrl}` : null,
    `--\n${footer}\n${turnOff}${settingsUrl ? `: ${settingsUrl}` : "."}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const button = actionUrl
    ? `<p style="margin:0 0 24px"><a href="${escapeHtml(
        actionUrl
      )}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2563eb;color:#ffffff;font-weight:600;text-decoration:none">View on ShareStuff</a></p>`
    : "";
  const turnOffHtml = settingsUrl
    ? `<a href="${escapeHtml(
        settingsUrl
      )}" style="color:#57534e">${turnOff}</a>.`
    : `${turnOff}.`;

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f5f5f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1917">
    <div style="max-width:520px;margin:0 auto;padding:24px;border-radius:12px;background:#ffffff">
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${escapeHtml(
        title
      )}</h1>
      <p style="margin:0 0 24px;font-size:16px;line-height:1.5">${escapeHtml(
        message
      )}</p>
      ${button}
      <p style="margin:0;padding-top:16px;border-top:1px solid #e7e5e4;font-size:13px;line-height:1.5;color:#57534e">${footer} ${turnOffHtml}</p>
    </div>
  </body>
</html>`;

  return { subject: title, text, html };
}
