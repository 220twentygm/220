import { getApps, initializeApp } from "firebase/app";
import { getAnalytics, isSupported } from "firebase/analytics";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { firebaseConfig } from "../firebase-config";

const useEmulators = import.meta.env.VITE_USE_FIREBASE_EMULATORS === "true";
const emulatorProjectId = import.meta.env.VITE_FIREBASE_EMULATOR_PROJECT_ID || "demo-twotwenty";
const config = useEmulators ? {
  apiKey: "fake-api-key",
  authDomain: `${emulatorProjectId}.firebaseapp.com`,
  projectId: emulatorProjectId,
  appId: "1:1234567890:web:emulator"
} : firebaseConfig;
export const firebaseReady = Boolean(config.apiKey && config.projectId && config.appId);
export const firebaseApp = firebaseReady
  ? (getApps().find(app => app.name === "two-twenty") ?? getApps()[0] ?? initializeApp(config, "two-twenty"))
  : null;
export const auth = firebaseApp ? getAuth(firebaseApp) : null;
export const db = firebaseApp ? getFirestore(firebaseApp) : null;
if (useEmulators && auth && db) {
  connectAuthEmulator(auth, `http://${import.meta.env.VITE_AUTH_EMULATOR_HOST || "127.0.0.1"}:${import.meta.env.VITE_AUTH_EMULATOR_PORT || "9099"}`, { disableWarnings: true });
  connectFirestoreEmulator(db, import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || "127.0.0.1", Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT || 8080));
}
export const analyticsReady = firebaseApp && !useEmulators
  ? isSupported()
    .then(supported => supported ? getAnalytics(firebaseApp) : null)
    .catch(error => {
      console.warn("Firebase Analytics is unavailable in this browser.", error);
      return null;
    })
  : Promise.resolve(null);
