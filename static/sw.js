// SecureChat service worker - shows Web Push notifications and routes clicks.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "SecureChat", body: event.data ? event.data.text() : "" };
  }
  const isCall = data.type === "call";
  const title = data.title || "SecureChat";
  const options = {
    body: data.body || (isCall ? "Incoming call" : "New message"),
    icon: "/static/icons/icon-192.png",
    badge: "/static/icons/badge.png",
    vibrate: isCall ? [300, 100, 300, 100, 300, 100, 300] : [80, 40, 80],
    tag: isCall ? "incoming-call" : (data.groupId ? "group-" + data.groupId : data.type || "securechat"),
    renotify: true,
    requireInteraction: !!isCall,
    data: { url: data.url || "/", type: data.type || "", callerId: data.callerId || "", groupId: data.groupId || "" },
  };
  if (isCall) {
    options.actions = [
      { action: "answer", title: "Answer" },
      { action: "decline", title: "Decline" },
    ];
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  const action = event.action || "";
  event.notification.close();

  // For a declined call we just dismiss; the caller will time out.
  if (action === "decline") return;

  const base = data.url || "/";
  const url = (data.type === "call" && data.callerId)
    ? base + (base.includes("?") ? "&" : "?") + "openChat=" + encodeURIComponent(data.callerId) + (action === "answer" ? "&callAction=answer" : "")
    : base;

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of allClients) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) {
          try { await client.navigate(url); } catch { /* ignore */ }
        }
        client.postMessage({ type: "notification-click", action, data });
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
