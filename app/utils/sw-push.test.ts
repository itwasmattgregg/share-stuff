import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(
  path.join(process.cwd(), "public", "sw-push.js"),
  "utf8"
);
const ORIGIN = "https://share.example";

/** Runs public/sw-push.js against a stand-in for the worker's global scope. */
function loadWorker() {
  const listeners: Record<string, (event: any) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    navigator: { onLine: true },
    addEventListener: (type: string, listener: (event: any) => void) => {
      listeners[type] = listener;
    },
    registration: {
      showNotification: vi.fn().mockResolvedValue(undefined),
      pushManager: { getSubscription: vi.fn(), subscribe: vi.fn() },
    },
    clients: {
      matchAll: vi.fn().mockResolvedValue([]),
      openWindow: vi.fn().mockResolvedValue(null),
    },
  };
  const fetchMock = vi.fn();
  // eslint-disable-next-line no-new-func
  new Function("self", "fetch", source)(self, fetchMock);

  async function dispatch(type: string, event: Record<string, unknown>) {
    const work: Promise<unknown>[] = [];
    listeners[type]({
      ...event,
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
    });
    await Promise.all(work);
    return work.length;
  }
  return { self, fetchMock, dispatch };
}

let worker: ReturnType<typeof loadWorker>;
beforeEach(() => {
  worker = loadWorker();
});

const push = (payload: unknown) => ({ data: { json: () => payload } });

describe("push", () => {
  it("shows the notification", async () => {
    await worker.dispatch(
      "push",
      push({
        title: "Approved",
        body: "Pick it up",
        url: "/lending",
        tag: "n1",
      })
    );
    expect(worker.self.registration.showNotification).toHaveBeenCalledWith(
      "Approved",
      expect.objectContaining({
        body: "Pick it up",
        icon: "/icon-192.png",
        tag: "n1",
        data: { url: `${ORIGIN}/lending` },
      })
    );
  });

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "javascript:alert(1)",
    undefined,
  ])("replaces the url %j with the notifications page", async (url) => {
    await worker.dispatch("push", push({ title: "x", body: "y", url }));
    expect(
      worker.self.registration.showNotification.mock.calls[0][1].data.url
    ).toBe(`${ORIGIN}/notifications`);
  });

  it("still shows something for an unreadable payload", async () => {
    const data = {
      json: () => {
        throw new SyntaxError();
      },
    };
    await worker.dispatch("push", { data });
    await worker.dispatch("push", { data: null });
    expect(worker.self.registration.showNotification).toHaveBeenCalledTimes(2);
  });
});

describe("notificationclick", () => {
  const click = () => ({
    notification: { close: vi.fn(), data: { url: `${ORIGIN}/lending` } },
  });

  it("navigates and focuses an open window", async () => {
    const focus = vi.fn();
    const navigate = vi.fn().mockResolvedValue({ focus });
    worker.self.clients.matchAll.mockResolvedValue([{ navigate }]);

    const event = click();
    await worker.dispatch("notificationclick", event);

    expect(event.notification.close).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/lending`);
    expect(focus).toHaveBeenCalled();
    expect(worker.self.clients.openWindow).not.toHaveBeenCalled();
  });

  it("opens a window when there is none, or it can't be navigated", async () => {
    await worker.dispatch("notificationclick", click());
    worker.self.clients.matchAll.mockResolvedValue([
      { navigate: vi.fn().mockRejectedValue(new TypeError()) },
    ]);
    await worker.dispatch("notificationclick", click());

    expect(worker.self.clients.openWindow).toHaveBeenCalledTimes(2);
    expect(worker.self.clients.openWindow).toHaveBeenCalledWith(
      `${ORIGIN}/lending`
    );
  });
});

describe("pushsubscriptionchange", () => {
  it("subscribes again and tells the server", async () => {
    const subscription = { endpoint: "https://push.example/new" };
    worker.fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ publicKey: "k" }),
      })
      .mockResolvedValueOnce({ ok: true });
    worker.self.registration.pushManager.subscribe.mockResolvedValue(
      subscription
    );

    await worker.dispatch("pushsubscriptionchange", {});

    expect(worker.fetchMock).toHaveBeenLastCalledWith(
      "/push/subscribe",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(subscription),
      })
    );
  });

  it("does nothing when signed out", async () => {
    worker.fetchMock.mockResolvedValue({ ok: false });
    await worker.dispatch("pushsubscriptionchange", {});
    expect(
      worker.self.registration.pushManager.subscribe
    ).not.toHaveBeenCalled();
  });
});

describe("logout", () => {
  const request = (method: string, url: string) => ({
    request: { method, url: `${ORIGIN}${url}` },
  });

  it("drops the subscription when the logout form posts", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    worker.self.registration.pushManager.getSubscription.mockResolvedValue({
      unsubscribe,
    });
    await worker.dispatch(
      "fetch",
      request("POST", "/logout?_data=routes%2Flogout")
    );
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("ignores every other request, and logging out while offline", async () => {
    expect(await worker.dispatch("fetch", request("GET", "/logout"))).toBe(0);
    expect(await worker.dispatch("fetch", request("POST", "/profile"))).toBe(0);
    worker.self.navigator.onLine = false;
    expect(await worker.dispatch("fetch", request("POST", "/logout"))).toBe(0);
  });
});
