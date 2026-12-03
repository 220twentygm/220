import { deleteToken, getMessaging, getToken, isSupported } from "firebase/messaging";
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { auth, db, firebaseApp, firebaseReady } from "./firebase.ts";

const subscriptionCollection = "pushSubscriptions";
const deviceIdStorageKey = "two-twenty-push-device-id";
const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY || "";

function requireCurrentCustomer(uid) {
  if (!firebaseReady || !auth?.currentUser || auth.currentUser.uid !== uid) {
    throw new Error("Sign in to manage notifications for this account.");
  }
  if (!auth.currentUser.emailVerified) {
    throw new Error("Verify your email address before enabling notifications.");
  }
}

function notificationsAvailable() {
  return typeof window !== "undefined"
    && "Notification" in window
    && "serviceWorker" in navigator
    && typeof globalThis.crypto?.subtle?.digest === "function";
}

async function messagingSupported() {
  return firebaseReady && firebaseApp && notificationsAvailable() && await isSupported();
}

function serviceWorkerScope() {
  return new URL(".", document.baseURI).pathname;
}

async function serviceWorkerRegistration() {
  const scope = serviceWorkerScope();
  const existing = await navigator.serviceWorker.getRegistration(scope);
  if (existing) return existing;
  return navigator.serviceWorker.register(
    new URL("firebase-messaging-sw.js", document.baseURI),
    { scope }
  );
}

async function deviceIdForToken(token) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function rememberDeviceId(deviceId) {
  try {
    localStorage.setItem(deviceIdStorageKey, deviceId);
  } catch (error) {
    console.warn("The notification device identifier could not be cached locally.", error);
  }
}

function rememberedDeviceId() {
  try {
    return localStorage.getItem(deviceIdStorageKey) || "";
  } catch (error) {
    console.warn("The notification device identifier could not be read locally.", error);
    return "";
  }
}

async function markDeviceDisabled(uid, deviceId) {
  if (!deviceId) return;
  const reference = doc(db, subscriptionCollection, deviceId);
  try {
    const snapshot = await getDoc(reference);
    if (!snapshot.exists() || snapshot.data().uid !== uid) return;
    await updateDoc(reference, { enabled: false, updatedAt: serverTimestamp() });
  } catch (error) {
    if (error.code !== "permission-denied") throw error;
  }
}

async function currentToken(registration) {
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return "";
  return getToken(getMessaging(firebaseApp), {
    vapidKey,
    serviceWorkerRegistration: registration
  });
}

export async function getPushNotificationStatus(uid) {
  requireCurrentCustomer(uid);
  if (!notificationsAvailable() || !await messagingSupported()) {
    return { available: false, enabled: false, permission: "unsupported", message: "This browser does not support background notifications." };
  }
  if (!vapidKey) {
    const deviceId = rememberedDeviceId();
    let snapshot = null;
    try {
      snapshot = deviceId ? await getDoc(doc(db, subscriptionCollection, deviceId)) : null;
    } catch (error) {
      if (error.code !== "permission-denied") throw error;
    }
    const enabled = Boolean(snapshot?.exists()
      && snapshot.data().uid === uid
      && snapshot.data().enabled === true
      && Notification.permission === "granted");
    return {
      available: enabled,
      enabled,
      permission: Notification.permission,
      message: enabled
        ? "Notifications are on for this device. Store notification setup needs attention."
        : "Notifications are not configured on this store deployment yet."
    };
  }
  if (Notification.permission !== "granted") {
    await markDeviceDisabled(uid, rememberedDeviceId());
    return {
      available: Notification.permission !== "denied",
      enabled: false,
      permission: Notification.permission,
      message: Notification.permission === "denied"
        ? "Notifications are blocked in this browser's site settings."
        : "Allow notifications on this device to receive store updates."
    };
  }

  const registration = await navigator.serviceWorker.getRegistration(serviceWorkerScope());
  if (!registration) {
    return { available: true, enabled: false, permission: Notification.permission, message: "Notifications are off on this device." };
  }
  const token = await currentToken(registration);
  if (!token) {
    return { available: true, enabled: false, permission: Notification.permission, message: "Notifications are off on this device." };
  }
  const deviceId = await deviceIdForToken(token);
  let snapshot;
  try {
    snapshot = await getDoc(doc(db, subscriptionCollection, deviceId));
  } catch (error) {
    if (error.code === "permission-denied") {
      return { available: true, enabled: false, permission: Notification.permission, message: "Notifications are off for this account on this device." };
    }
    throw error;
  }
  const enabled = snapshot.exists()
    && snapshot.data().uid === uid
    && snapshot.data().enabled === true;
  rememberDeviceId(deviceId);
  return {
    available: true,
    enabled,
    permission: Notification.permission,
    message: enabled ? "Notifications are on for this device." : "Notifications are off on this device."
  };
}

export async function enablePushNotifications(uid) {
  requireCurrentCustomer(uid);
  if (!notificationsAvailable()) {
    throw new Error("This browser does not support background notifications.");
  }
  if (!vapidKey) {
    throw new Error("Notifications are not configured on this store deployment yet.");
  }
  const permission = Notification.permission === "default"
    ? await Notification.requestPermission()
    : Notification.permission;
  if (permission !== "granted") {
    throw new Error(permission === "denied"
      ? "Notifications are blocked in this browser's site settings. Allow them there, then try again."
      : "Notification permission was not granted.");
  }
  if (!await messagingSupported()) {
    throw new Error("This browser does not support background notifications.");
  }

  const registration = await serviceWorkerRegistration();
  const token = await getToken(getMessaging(firebaseApp), {
    vapidKey,
    serviceWorkerRegistration: registration
  });
  if (!token) throw new Error("The browser did not create a push subscription.");

  const deviceId = await deviceIdForToken(token);
  const reference = doc(db, subscriptionCollection, deviceId);
  let snapshot;
  try {
    snapshot = await getDoc(reference);
  } catch (error) {
    if (error.code !== "permission-denied") throw error;
  }
  if (snapshot?.exists() && snapshot.data().uid === uid) {
    await updateDoc(reference, {
      enabled: true,
      userAgent: String(navigator.userAgent || "").slice(0, 300),
      updatedAt: serverTimestamp()
    });
  } else {
    await setDoc(reference, {
      uid,
      token,
      enabled: true,
      userAgent: String(navigator.userAgent || "").slice(0, 300),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true });
  }
  rememberDeviceId(deviceId);
  return { enabled: true, permission };
}

export async function disablePushNotifications(uid) {
  requireCurrentCustomer(uid);
  if (!notificationsAvailable() || !await messagingSupported()) {
    throw new Error("This browser does not support notification controls.");
  }

  let deviceId = rememberedDeviceId();
  if (!deviceId && vapidKey && Notification.permission === "granted") {
    const registration = await navigator.serviceWorker.getRegistration(serviceWorkerScope());
    if (registration) {
      const token = await currentToken(registration);
      if (token) deviceId = await deviceIdForToken(token);
    }
  }

  if (deviceId) {
    const reference = doc(db, subscriptionCollection, deviceId);
    let snapshot;
    try {
      snapshot = await getDoc(reference);
    } catch (error) {
      if (error.code !== "permission-denied") throw error;
    }
    if (snapshot?.exists() && snapshot.data().uid === uid) {
      await updateDoc(reference, { enabled: false, updatedAt: serverTimestamp() });
    } else if (vapidKey && Notification.permission === "granted") {
      const registration = await navigator.serviceWorker.getRegistration(serviceWorkerScope());
      const token = registration ? await currentToken(registration) : "";
      if (token && await deviceIdForToken(token) === deviceId) {
        await setDoc(reference, {
          uid,
          token,
          enabled: false,
          userAgent: String(navigator.userAgent || "").slice(0, 300),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
    }
  }

  await deleteToken(getMessaging(firebaseApp));
  try {
    localStorage.removeItem(deviceIdStorageKey);
  } catch (error) {
    console.warn("The notification device identifier could not be cleared locally.", error);
  }
  return { enabled: false, permission: Notification.permission };
}
