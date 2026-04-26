// Service worker for IT Employee Portal browser push notifications.
//
// This file is served from the portal's BASE_PATH (e.g. /it-employee-portal/sw.js)
// so its scope automatically matches the portal — it will not control routes
// belonging to other artifacts mounted alongside it on the same origin.

/* eslint-disable no-restricted-globals */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function safeJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function isPortalVisibleInForeground() {
  try {
    const scope = self.registration.scope;
    const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return allClients.some((client) => {
      // Only count windows scoped to this portal artifact (BASE_PATH-aware).
      if (typeof client.url === "string" && !client.url.startsWith(scope)) return false;
      // `visibilityState === "visible"` is the canonical "user is looking at it" signal.
      // We don't require `focused` because clicks/keyboard focus aren't necessary —
      // a visible tab in the front window already means the in-app toast will fire.
      return client.visibilityState === "visible";
    });
  } catch {
    return false;
  }
}

self.addEventListener("push", (event) => {
  const raw = event.data ? event.data.text() : "";
  const payload = safeJson(raw) || {};
  const title = payload.title || "Notification";
  const body = payload.body || (raw && !payload.title ? raw : "");
  const tag = payload.tag || "portal-notification";
  const data = {
    url: payload.url || "/notifications",
    notificationId: payload.data && payload.data.notificationId,
    category: payload.data && payload.data.category,
    ...((payload.data && payload.data) || {}),
  };

  const options = {
    body,
    tag,
    renotify: true,
    icon: payload.icon || "/icons/notification.png",
    badge: payload.badge || "/icons/badge.png",
    data,
  };

  // Foreground dedupe: when a portal tab is already visible, the in-app toast
  // will surface the notification. Suppress the OS-level banner to avoid
  // showing the same alert twice. Test pings (data.test === true) bypass this
  // so the "Send test" button always actually displays a banner.
  event.waitUntil(
    (async () => {
      if (!data.test) {
        const visible = await isPortalVisibleInForeground();
        if (visible) return;
      }
      return self.registration.showNotification(title, options);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || "/";
  const scope = self.registration.scope; // e.g. https://host/it-employee-portal/
  // Server-side helpers send app paths with a leading "/" (e.g. "/tickets/abc").
  // `new URL("/tickets/abc", scope)` would resolve to the *origin root*, dropping
  // the artifact's BASE_PATH. To keep clicks inside the portal scope we treat
  // any leading-slash path as scope-relative by stripping the leading "/".
  // Absolute (http/https) URLs are left as-is so external deep links still work.
  let absolute;
  if (/^https?:\/\//i.test(rawTarget)) {
    absolute = rawTarget;
  } else {
    const scopeRelative = rawTarget.replace(/^\/+/, "");
    absolute = new URL(scopeRelative, scope).toString();
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientsList) => {
        for (const client of clientsList) {
          if (client.url.startsWith(scope)) {
            client.focus();
            // Best-effort: navigate the focused tab to the target if it's open
            if ("navigate" in client && client.url !== absolute) {
              try {
                return client.navigate(absolute);
              } catch (_err) {
                return client.focus();
              }
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(absolute);
      }),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // The browser rotated the subscription. The portal will re-subscribe on
  // its next visit; we don't have credentials in the SW to call the API
  // directly, so we just clear the old one to avoid sending against a stale
  // endpoint.
  event.waitUntil(
    self.registration.pushManager.getSubscription().then((sub) => {
      if (sub) return sub.unsubscribe();
      return undefined;
    }),
  );
});
