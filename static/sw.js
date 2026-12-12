// SecureChat service worker — shows Web Push notifications and routes clicks.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "SecureChat", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "SecureChat";
  const options = {
    body: data.body || "New message",
    icon: "/static/icons/icon-192.png",
    badge: "/static/icons/badge.png",
    vibrate: [80, 40, 80],
    tag: data.groupId ? "group-" + data.groupId : data.type || "securechat",
    renotify: true,
    data: { url: data.url || "/" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        if ("focus" in client) {
          client.focus();
          if ("navigate" in client) client.navigate(url).catch(() => {});
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(url);
    })()
  );
});
