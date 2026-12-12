// Browser notifications (Web Push) via the service worker.
import { Api } from "./api.js";

export function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch (err) {
    console.warn("Service worker registration failed", err);
    return null;
  }
}

export function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export async function enablePush() {
  if (!pushSupported()) throw new Error("This browser does not support push notifications");
  const reg = await navigator.serviceWorker.ready;
  const { publicKey, enabled } = await Api.pushKey();
  if (!enabled || !publicKey) throw new Error("Push is not configured on the server");

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was denied");

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  await Api.subscribePush(sub.toJSON());
  return sub;
}

export async function syncExistingPush() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await Api.subscribePush(sub.toJSON());
  } catch {
    /* ignore */
  }
}
