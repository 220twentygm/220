import { onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, updateProfile } from "firebase/auth";
import { doc, getDoc, onSnapshot, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { auth, db, firebaseReady } from "./firebase.ts";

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
  const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
  await updateProfile(result.user, { displayName: name.trim() });
  await setDoc(doc(db, "users", result.user.uid), {
    uid: result.user.uid,
    fullName: name.trim(),
    email: email.trim(),
    phone: String(phone || "").trim(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  return result.user;
}

export async function loginCustomer(email, password) {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  return result.user;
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

export async function updateCustomerProfile(uid, profile) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error("You can only update your own account.");
  const name = String(profile.name || "").trim();
  if (!name) throw new Error("Enter your name.");
  await updateProfile(auth.currentUser, { displayName: name });
  await updateDoc(doc(db, "users", uid), { fullName: name, phone: String(profile.phone || "").trim(), updatedAt: serverTimestamp() });
}
