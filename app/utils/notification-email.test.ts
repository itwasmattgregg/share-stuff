import { afterEach, describe, expect, it, vi } from "vitest";

import { renderNotificationEmail } from "~/utils/notification-email";

const content = {
  title: "New Borrow Request",
  message: `Someone asked for "<img src=x onerror=alert(1)>" & 'more'`,
  link: "/items/abc?tab=requests&x=1",
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("renderNotificationEmail", () => {
  it("links to the notification and the settings on APP_ORIGIN", () => {
    vi.stubEnv("APP_ORIGIN", "https://share.example/ignored");
    const { subject, text, html } = renderNotificationEmail(content);

    expect(subject).toBe("New Borrow Request");
    expect(text).toContain(content.message);
    expect(text).toContain("https://share.example/items/abc?tab=requests&x=1");
    expect(text).toContain("https://share.example/profile#notifications");
    expect(html).toContain(
      'href="https://share.example/items/abc?tab=requests&amp;x=1"'
    );
    expect(html).toContain(
      'href="https://share.example/profile#notifications"'
    );
  });

  it("escapes names in the HTML part", () => {
    vi.stubEnv("APP_ORIGIN", "https://share.example");
    const { html } = renderNotificationEmail(content);

    expect(html).not.toContain("<img");
    expect(html).toContain(
      "&quot;&lt;img src=x onerror=alert(1)&gt;&quot; &amp; &#39;more&#39;"
    );
  });

  it.each(["", "not a url", "javascript:alert(1)"])(
    "has no links when APP_ORIGIN is %j",
    (origin) => {
      vi.stubEnv("APP_ORIGIN", origin);
      const { text, html } = renderNotificationEmail(content);

      expect(html).not.toContain("href=");
      expect(html).not.toContain("View on ShareStuff");
      expect(text).not.toContain("View on ShareStuff");
      expect(text).not.toContain("/items/abc");
      expect(text).toContain("Turn them off under Notifications");
    }
  );

  it.each([null, "https://evil.example/x", "//evil.example/x"])(
    "has no button for the link %j",
    (link) => {
      vi.stubEnv("APP_ORIGIN", "https://share.example");
      const { html } = renderNotificationEmail({ ...content, link });

      expect(html).not.toContain("View on ShareStuff");
      expect(html).not.toContain("evil.example");
    }
  );
});
