import { getApps, initializeApp } from "firebase/app";
import { getAnalytics, isSupported } from "firebase/analytics";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getFunctions } from "firebase/functions";
import { firebaseConfig } from "../firebase-config";

export const firebaseReady = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
export const firebaseApp = firebaseReady
  ? (getApps().find(app => app.name === "two-twenty") ?? getApps()[0] ?? initializeApp(firebaseConfig, "two-twenty"))
  : null;
export const auth = firebaseApp ? getAuth(firebaseApp) : null;
export const db = firebaseApp ? getFirestore(firebaseApp) : null;
export const functions = firebaseApp ? getFunctions(firebaseApp, "us-central1") : null;
export const analyticsReady = firebaseApp
  ? isSupported()
    .then(supported => supported ? getAnalytics(firebaseApp) : null)
    .catch(error => {
      console.warn("Firebase Analytics is unavailable in this browser.", error);
      return null;
    })
  : Promise.resolve(null);
