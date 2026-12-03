importScripts(
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging-compat.js"
);

firebase.initializeApp({
  apiKey: "AIzaSyBcTBsz8slywuLYj_kEcEdJIAVhqkYeJ6Q",
  authDomain: "twenty-10fb9.firebaseapp.com",
  projectId: "twenty-10fb9",
  storageBucket: "twenty-10fb9.firebasestorage.app",
  messagingSenderId: "855967180174",
  appId: "1:855967180174:web:5a03c8d504a27e77e670df",
  measurementId: "G-47HJ3S3XR6"
});

firebase.messaging().onBackgroundMessage(payload => {
  const data = payload.data || {};
  const title = data.title || "Two Twenty";
  const icon = data.icon || new URL("two-twenty-notification.svg", self.registration.scope).href;
  return self.registration.showNotification(title, {
    body: data.body || "A new update is waiting for you.",
    icon,
    badge: icon,
    tag: data.eventId || "two-twenty-update",
    renotify: false,
    data: { url: data.url || self.registration.scope }
  });
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    let destination;
    try {
      destination = new URL(event.notification.data?.url || scope.href, scope);
    } catch {
      destination = scope;
    }
    if (destination.origin !== scope.origin || !destination.pathname.startsWith(scope.pathname)) {
      destination = scope;
    }
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      const current = new URL(client.url);
      if (current.origin === scope.origin && current.pathname.startsWith(scope.pathname)) {
        await client.navigate(destination.href);
        return client.focus();
      }
    }
    return self.clients.openWindow(destination.href);
  })());
});
