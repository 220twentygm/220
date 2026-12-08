import { onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, GoogleAuthProvider, signInWithPopup, signOut, sendEmailVerification as sendFirebaseEmailVerification, sendPasswordResetEmail, updateProfile, reload } from "firebase/auth";
import { collection, deleteDoc, doc, getDoc, onSnapshot, runTransaction, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { auth, db, firebaseReady } from "./firebase.ts";
import { isValidGambianPhone } from "./gambian-phone.js";

export function watchAuth(callback) {
  if (!firebaseReady) {
    callback({ user: null, isAdmin: false, configured: false });
    return () => {};
  }
  return onAuthStateChanged(auth, async user => {
    if (!user) {
      callback({ user: null, isAdmin: false, configured: true });
      return;
    }
    try {
      const adminSnapshot = await getDoc(doc(db, "admins", user.uid));
      callback({ user, isAdmin: adminSnapshot.exists() && adminSnapshot.data().role === "admin", configured: true });
    } catch (error) {
      console.error("Could not verify administrator access.", error);
      callback({ user, isAdmin: false, configured: true, error });
    }
  }, error => callback({ user: auth.currentUser, isAdmin: false, configured: true, error }));
}

export async function registerCustomer({ name, email, phone, password }) {
  const customerPhone = String(phone || "").trim();
  if (customerPhone && !isValidGambianPhone(customerPhone)) {
    throw new Error("Use a Gambian number: +220, one of the listed networks, and five subscriber digits.");
  }
  const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
  await updateProfile(result.user, { displayName: name.trim() });
  await setDoc(doc(db, "users", result.user.uid), {
    uid: result.user.uid,
    fullName: name.trim(),
    email: email.trim(),
    phone: customerPhone,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  return result.user;
}

export async function loginCustomer(email, password) {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  return result.user;
}

async function ensureCustomerProfile(user) {
  if (!user.email) throw new Error("Google did not provide an email address. Try another sign-in method.");
  const userRef = doc(db, "users", user.uid);
  const fullName = user.displayName?.trim() || user.email.split("@")[0] || "Two Twenty customer";
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(userRef);
    if (snapshot.exists()) return;
    transaction.set(userRef, {
      uid: user.uid,
      fullName,
      email: user.email,
      phone: "",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
}

export async function loginWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  await ensureCustomerProfile(result.user);
  return result.user;
}

export async function loginAdminWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  const adminSnapshot = await getDoc(doc(db, "admins", result.user.uid));
  if (!adminSnapshot.exists() || adminSnapshot.data().role !== "admin") {
    await signOut(auth);
    throw new Error("Customer sign-in is unavailable in this website mode. Only authorized administrators can sign in.");
  }
  return result.user;
}

export function hasVerifiedCustomerEmail(user) {
  if (!user || user.emailVerified !== true) return false;
  return Boolean(user.email)
    && Array.isArray(user.providerData)
    && user.providerData.some(provider => ["google.com", "password"].includes(provider.providerId));
}

export async function isAuthorizedAdminAccount(user = auth.currentUser) {
  if (!firebaseReady || !user) return false;
  const snapshot = await getDoc(doc(db, "admins", user.uid));
  return snapshot.exists() && snapshot.data().role === "admin";
}

export async function sendCustomerVerificationEmail() {
  if (!auth.currentUser) throw new Error("Sign in before requesting an email verification link.");
  if (hasVerifiedCustomerEmail(auth.currentUser)) throw new Error("Your Firebase Authentication email is already verified.");
  const continueUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
  await sendFirebaseEmailVerification(auth.currentUser, { url: continueUrl });
}

export async function refreshEmailVerification() {
  if (!auth.currentUser) throw new Error("Sign in again before checking email verification.");
  await reload(auth.currentUser);
  await auth.currentUser.getIdToken(true);
  if (!hasVerifiedCustomerEmail(auth.currentUser)) {
    const error = new Error("Email verification is still pending. Open the verification link in your inbox, then try again.");
    error.code = "auth/email-not-verified";
    throw error;
  }
  return auth.currentUser;
}

export function logoutCustomer() {
  return signOut(auth);
}

export function resetPassword(email) {
  return sendPasswordResetEmail(auth, email.trim());
}

export function watchCustomerProfile(uid, callback, onError) {
  return onSnapshot(doc(db, "users", uid), snapshot => callback(snapshot.exists() ? snapshot.data() : {}), onError);
}

export function watchSavedProducts(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Sign in and connect Firebase to view saved products."));
    return () => {};
  }
  return onSnapshot(collection(db, "users", uid, "savedProducts"), snapshot => callback(snapshot.docs.map(item => item.id)), onError);
}

export async function setSavedProduct(uid, productId, saved) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error("Sign in to manage your saved products.");
  const savedProduct = doc(db, "users", uid, "savedProducts", productId);
  if (saved) await setDoc(savedProduct, { productId, createdAt: serverTimestamp() });
  else await deleteDoc(savedProduct);
}

export async function updateCustomerProfile(uid, profile) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error("You can only update your own account.");
  const name = String(profile.name || "").trim();
  if (!name) throw new Error("Enter your name.");
  const phone = String(profile.phone || "").trim();
  if (phone && !isValidGambianPhone(phone)) {
    throw new Error("Use a Gambian number: +220, one of the listed networks, and five subscriber digits.");
  }
  await updateProfile(auth.currentUser, { displayName: name });
  await updateDoc(doc(db, "users", uid), { fullName: name, phone, updatedAt: serverTimestamp() });
}
