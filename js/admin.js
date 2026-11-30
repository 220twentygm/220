import { addDoc, collection, deleteDoc, doc, getDoc, onSnapshot, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, db, functions, firebaseReady } from "./firebase.ts";

function requireAdmin(isAdmin) {
  if (!firebaseReady || !auth.currentUser || !isAdmin) throw new Error("Administrator access is required.");
}

const repositoryImagePath = value => /^(?:\.\/)?assets\/products\/(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_-][A-Za-z0-9._/-]*\.(?:avif|gif|jpe?g|png|webp)$/i.test(String(value || ""));
const secureLink = (value, label) => {
  const link = String(value || "").trim();
  if (!link) return "";
  let url;
  try { url = new URL(link); }
  catch { throw new Error(`Enter a complete HTTPS link for ${label}.`); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error(`${label} links must be complete HTTPS links without credentials.`);
  return url.href;
};

export async function saveProduct(product, isAdmin) {
  requireAdmin(isAdmin);
  const images = Array.isArray(product.images) ? product.images.filter(Boolean).map(image => String(image).trim()) : [];
  if (!images.every(repositoryImagePath)) throw new Error("Use repository image paths such as assets/products/black-hoodie.jpg. Local computer paths and external URLs are not supported.");
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const clean = {
    name: String(product.name || "").trim(),
    description: String(product.description || "").trim(),
    price: Number(product.price),
    categoryId: product.categoryId || "",
    images,
    variants: variants.map(item => ({
      id: String(item.id || "").trim(),
      size: String(item.size || "").trim(),
      color: String(item.color || "").trim(),
      stock: Math.floor(Number(item.stock))
    })),
    sizes: [...new Set(variants.map(item => String(item.size || "").trim()).filter(Boolean))],
    colors: [...new Set(variants.map(item => String(item.color || "").trim()).filter(Boolean))],
    active: product.active !== false,
    featured: Boolean(product.featured),
    newArrival: Boolean(product.newArrival),
    preorderEnabled: Boolean(product.preorderEnabled),
    preorderLimit: Math.max(0, Math.floor(Number(product.preorderLimit) || 0)),
    expectedArrival: product.expectedArrival || "",
    sku: String(product.sku || "").trim(),
    details: String(product.details || "").trim(),
    updatedAt: serverTimestamp()
  };
  const variantIds = clean.variants.map(item => item.id);
  const variantPairs = clean.variants.map(item => `${item.size.toLowerCase()}\u0000${item.color.toLowerCase()}`);
  if (!clean.name || !Number.isFinite(clean.price) || clean.price < 0 || !clean.variants.length
    || !clean.variants.every(item => item.id && item.size && item.color && Number.isInteger(item.stock) && item.stock >= 0)
    || new Set(variantIds).size !== variantIds.length || new Set(variantPairs).size !== variantPairs.length) {
    throw new Error("Add a product name, valid price, and complete size/colour variants.");
  }
  if (product.id) await setDoc(doc(db, "products", product.id), clean, { merge: true });
  else await addDoc(collection(db, "products"), { ...clean, createdAt: serverTimestamp() });
}

export async function deleteProduct(productId, isAdmin) {
  requireAdmin(isAdmin);
  await deleteDoc(doc(db, "products", productId));
}

export async function saveCategory(category, isAdmin) {
  requireAdmin(isAdmin);
  const name = String(category.name || "").trim();
  if (!name) throw new Error("Enter a category name.");
  const image = String(category.image || "").trim();
  if (image && !repositoryImagePath(image)) throw new Error("Use a repository image path such as assets/products/category.jpg.");
  const id = category.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const snapshot = await getDoc(doc(db, "categories", id));
  await setDoc(doc(db, "categories", id), {
    name,
    image,
    description: String(category.description || "").trim(),
    active: category.active !== false,
    displayOrder: Number.isInteger(Number(category.displayOrder)) ? Number(category.displayOrder) : 0,
    ...(snapshot.exists() ? {} : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp()
  }, { merge: true });
}

export async function removeCategory(categoryId, isAdmin) {
  requireAdmin(isAdmin);
  await deleteDoc(doc(db, "categories", categoryId));
}

export async function saveSettings(settings, isAdmin) {
  requireAdmin(isAdmin);
  await setDoc(doc(db, "settings", "store"), {
    storeName: String(settings.storeName || "Two Twenty").trim(),
    slogan: String(settings.slogan || "DIALED IN.").trim(),
    currency: String(settings.currency || "GMD").trim(),
    country: String(settings.country || "The Gambia").trim(),
    whatsappNumber: String(settings.whatsappNumber || "").trim(),
    deliverySettings: {
      deliveryFee: settings.deliveryFee === "" || settings.deliveryFee == null ? null : Number(settings.deliveryFee),
      instructions: String(settings.deliveryInstructions || "").trim()
    },
    socialLinks: {
      whatsappUrl: secureLink(settings.whatsappUrl, "WhatsApp"),
      tiktokUrl: secureLink(settings.tiktokUrl, "TikTok"),
      wavePaymentUrl: secureLink(settings.wavePaymentUrl, "Wave payment")
    },
    availablePaymentMethods: [...new Set((Array.isArray(settings.paymentMethods) ? settings.paymentMethods : String(settings.paymentMethods || "").split(",")).map(value => String(value).trim()).filter(Boolean))],
    homepage: {
      announcement: String(settings.announcement || "").trim(),
      bannerEnabled: Boolean(settings.bannerEnabled),
      bannerEyebrow: String(settings.bannerEyebrow || "").trim(),
      bannerTitle: String(settings.bannerTitle || "").trim(),
      bannerBody: String(settings.bannerBody || "").trim(),
      bannerLink: String(settings.bannerLink || "").trim(),
      bannerCta: String(settings.bannerCta || "").trim()
    },
    updatedAt: serverTimestamp()
  }, { merge: true });
}

export function watchAdminCollection(name, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to use the administrator dashboard."));
    return () => {};
  }
  return onSnapshot(collection(db, name), snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export function watchCustomerOrders(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to view orders."));
    return () => {};
  }
  const queryRef = query(collection(db, "orders"), where("customerUid", "==", uid));
  return onSnapshot(queryRef, snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export function watchCustomerPreorders(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to view pre-orders."));
    return () => {};
  }
  const queryRef = query(collection(db, "preorders"), where("customerUid", "==", uid));
  return onSnapshot(queryRef, snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export async function updateOrderStatus(orderId, status, isAdmin) {
  requireAdmin(isAdmin);
  const callable = httpsCallable(functions, "setOrderStatus");
  await callable({ orderId, status });
}

export async function updatePreorderStatus(preorderId, status, isAdmin) {
  requireAdmin(isAdmin);
  const callable = httpsCallable(functions, "setPreorderStatus");
  await callable({ preorderId, status });
}

export async function submitOrder(order, preorder = false) {
  if (!functions || !auth.currentUser) throw new Error("Sign in and connect Firebase before placing an order.");
  const callable = httpsCallable(functions, preorder ? "createPreorder" : "createOrder");
  return (await callable(order)).data;
}
