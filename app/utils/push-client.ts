const SUBSCRIBE_URL = "/push/subscribe";

export type PushStatus =
  | "on"
  | "off"
  /** The person said no; only the browser's own settings can undo that. */
  | "blocked"
  | "unsupported"
  /** iPhones and iPads only allow push for apps on the Home Screen. */
  | "needs-install";

function isAppleMobile() {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    // iPads present themselves as Macs, which have no touch screen.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true)
  );
}

function decodeKey(base64Url: string) {
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** False for a subscription made before the server's keys were replaced. */
function usesKey(subscription: PushSubscription, publicKey: string) {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const currentBytes = new Uint8Array(current);
  const expected = decodeKey(publicKey);
  return (
    currentBytes.length === expected.length &&
    currentBytes.every((byte, index) => byte === expected[index])
  );
}

async function getSubscription() {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * `endpoints` are the signed-in user's own. A subscription left behind by
 * someone else on this device counts as off.
 */
export async function getPushStatus(
  publicKey: string,
  endpoints: string[]
): Promise<PushStatus> {
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  }
  if (Notification.permission === "denied") return "blocked";

  const subscription = await getSubscription();
  return Notification.permission === "granted" &&
    subscription &&
    usesKey(subscription, publicKey) &&
    endpoints.includes(subscription.endpoint)
    ? "on"
    : "off";
}

function readyRegistration() {
  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    // `ready` never settles if no worker gets registered, as in development.
    const timeout = setTimeout(
      () => reject(new Error("The service worker is not running")),
      10_000
    );
    navigator.serviceWorker.ready.then((registration) => {
      clearTimeout(timeout);
      resolve(registration);
    }, reject);
  });
}

/** Must be called from a click: it may show the browser's permission prompt. */
export async function enablePush(publicKey: string): Promise<PushStatus> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return permission === "denied" ? "blocked" : "off";
  }

  const { pushManager } = await readyRegistration();
  const existing = await pushManager.getSubscription();
  // Browsers refuse to subscribe again with a different key.
  if (existing && !usesKey(existing, publicKey)) await existing.unsubscribe();

  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeKey(publicKey),
  });

  try {
    const response = await fetch(SUBSCRIBE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription),
    });
    if (!response.ok) throw new Error(`Subscribing failed: ${response.status}`);
  } catch (error) {
    await subscription.unsubscribe().catch(() => {});
    throw error;
  }
  return "on";
}

export async function disablePush(): Promise<PushStatus> {
  const subscription = await getSubscription();
  if (!subscription) return "off";

  // Unsubscribing is what stops delivery. The server also forgets the device by
  // itself once the push service reports it gone, so this request may fail.
  await subscription.unsubscribe();
  await fetch(SUBSCRIBE_URL, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => {});
  return "off";
}
