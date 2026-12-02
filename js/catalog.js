import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { db, firebaseReady } from "./firebase.ts";

export function watchCatalog({ onProducts, onCategories, onSettings, onError }) {
  if (!firebaseReady) {
    return () => {};
  }
  const options = { includeMetadataChanges: true };
  const handleError = name => error => onError(error, name);
  const stops = [
    onSnapshot(query(collection(db, "products"), where("active", "==", true), where("wavePaymentUrl", "==", null)), options, snapshot => onProducts(snapshot.docs.map(item => ({ id: item.id, ...item.data() })), snapshot.metadata.fromCache), handleError("products")),
    onSnapshot(query(collection(db, "categories"), where("active", "==", true)), options, snapshot => onCategories(snapshot.docs.map(item => ({ id: item.id, ...item.data() })), snapshot.metadata.fromCache), handleError("categories")),
    onSnapshot(doc(db, "settings", "store"), options, snapshot => onSettings(snapshot.exists() ? { store: snapshot.data() } : {}, snapshot.metadata.fromCache), handleError("settings"))
  ];
  return () => stops.forEach(stop => stop());
}
