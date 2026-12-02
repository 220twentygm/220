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

const wavePaymentLink = value => {
  const link = String(value || "").trim();
  if (!link) return "";
  let url;
  try { url = new URL(link); }
  catch { throw new Error("Wave Payment Link must be a complete HTTPS URL."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("Wave Payment Link must be a complete HTTPS URL without credentials.");
  }
  return link;
};

export async function saveProduct(product, isAdmin) {
  requireAdmin(isAdmin);
  const paymentUrl = wavePaymentLink(product.wavePaymentUrl);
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
    condition: String(product.condition || "").trim(),
    wavePaymentUrl: paymentUrl,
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
  const sections = new Set(["women-clothing", "women-accessories", "women-footwear", "other"]);
  const section = sections.has(category.section) ? category.section : "other";
  const id = category.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const snapshot = await getDoc(doc(db, "categories", id));
  await setDoc(doc(db, "categories", id), {
    name,
    section,
    image,
    description: String(category.description || "").trim(),
    active: category.active !== false,
    displayOrder: Number.isInteger(Number(category.displayOrder)) ? Number(category.displayOrder) : 0,
    ...(snapshot.exists() ? {} : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp()
  }, { merge: true });
}

export async function saveDeliverySettings(settings, isAdmin) {
  requireAdmin(isAdmin);
  const phone = String(settings.deliveryWhatsAppNumber || "").trim();
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error("Enter the delivery WhatsApp number in international E.164 format, starting with + and a country code.");
  }
  const zones = (Array.isArray(settings.deliveryZones) ? settings.deliveryZones : []).map(zone => ({
    name: String(zone.name || "").trim(),
    fee: Number(zone.fee)
  }));
  if (zones.some(zone => !zone.name || zone.name.length > 120 || !Number.isFinite(zone.fee) || zone.fee < 0)) {
    throw new Error("Every delivery area needs a name of 120 characters or fewer and a valid non-negative fee.");
  }
  if (new Set(zones.map(zone => zone.name.toLowerCase())).size !== zones.length) {
    throw new Error("Each delivery area must have a unique name.");
  }
  const deliveryFee = settings.deliveryFee === "" || settings.deliveryFee == null ? null : Number(settings.deliveryFee);
  if (deliveryFee !== null && (!Number.isFinite(deliveryFee) || deliveryFee < 0)) {
    throw new Error("Enter a non-negative default delivery fee or leave the field empty.");
  }
  const callable = httpsCallable(functions, "saveDeliverySettings");
  await callable({
    deliveryWhatsAppNumber: phone,
    deliveryFee,
    deliveryInstructions: String(settings.deliveryInstructions || "").trim(),
    deliveryZones: zones,
    deliveryAgentUid: String(settings.deliveryAgentUid || "").trim(),
    deliveryAgentEnabled: Boolean(settings.deliveryAgentEnabled)
  });
}

export async function removeCategory(categoryId, isAdmin) {
  requireAdmin(isAdmin);
  await deleteDoc(doc(db, "categories", categoryId));
}

export async function saveSettings(settings, isAdmin) {
  requireAdmin(isAdmin);
  const banners = (Array.isArray(settings.banners) ? settings.banners : [{
    enabled: settings.bannerEnabled,
    eyebrow: settings.bannerEyebrow,
    title: settings.bannerTitle,
    body: settings.bannerBody,
    link: settings.bannerLink,
    cta: settings.bannerCta
  }]).slice(0, 3).map(banner => ({
    enabled: Boolean(banner.enabled),
    eyebrow: String(banner.eyebrow || "").trim(),
    title: String(banner.title || "").trim(),
    body: String(banner.body || "").trim(),
    link: String(banner.link || "").trim(),
    cta: String(banner.cta || "").trim()
  }));
  while (banners.length < 3) banners.push({ enabled: false, eyebrow: "", title: "", body: "", link: "", cta: "" });
  const primaryBanner = banners[0];
  await setDoc(doc(db, "settings", "store"), {
    storeName: String(settings.storeName || "Two Twenty").trim(),
    slogan: String(settings.slogan || "DIALED IN.").trim(),
    currency: String(settings.currency || "GMD").trim(),
    country: String(settings.country || "The Gambia").trim(),
    whatsappNumber: String(settings.whatsappNumber || "").trim(),
    socialLinks: {
      whatsappUrl: secureLink(settings.whatsappUrl, "WhatsApp"),
      tiktokUrl: secureLink(settings.tiktokUrl, "TikTok")
    },
    availablePaymentMethods: [...new Set((Array.isArray(settings.paymentMethods) ? settings.paymentMethods : String(settings.paymentMethods || "").split(",")).map(value => String(value).trim()).filter(Boolean))],
    waveCheckoutEnabled: Boolean(settings.waveCheckoutEnabled),
    homepage: {
      announcement: String(settings.announcement || "").trim(),
      banners,
      bannerEnabled: primaryBanner.enabled,
      bannerEyebrow: primaryBanner.eyebrow,
      bannerTitle: primaryBanner.title,
      bannerBody: primaryBanner.body,
      bannerLink: primaryBanner.link,
      bannerCta: primaryBanner.cta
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

export function watchDeliveryAgent(uid, callback, onError) {
  if (!firebaseReady || !uid) {
    callback(false);
    return () => {};
  }
  return onSnapshot(doc(db, "deliveryAgents", uid), snapshot => {
    callback(snapshot.exists() && snapshot.data().active === true);
  }, onError);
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

export async function confirmManualPayment(orderId, isAdmin) {
  requireAdmin(isAdmin);
  const callable = httpsCallable(functions, "confirmManualPayment");
  return (await callable({ orderId })).data;
}

export async function updatePreorderStatus(preorderId, status, isAdmin) {
  requireAdmin(isAdmin);
  const callable = httpsCallable(functions, "setPreorderStatus");
  await callable({ preorderId, status });
}

export async function saveOrderAmendment(orderId, changes, reason, isAdmin) {
  requireAdmin(isAdmin);
  const callable = httpsCallable(functions, "amendOrder");
  return (await callable({ orderId, changes, reason })).data;
}

export async function verifyWavePayment(orderId) {
  if (!functions || !auth.currentUser) throw new Error("Sign in before checking Wave payment status.");
  const callable = httpsCallable(functions, "verifyWavePayment");
  return (await callable({ orderId })).data;
}

export async function verifyDeliveryOrder(orderNumber, code) {
  if (!functions || !auth.currentUser) throw new Error("Sign in with an authorized delivery account before verifying an order.");
  const callable = httpsCallable(functions, "verifyDeliveryOrder");
  return (await callable({ orderNumber, code })).data;
}

export async function submitOrder(order, preorder = false) {
  if (!functions || !auth.currentUser) throw new Error("Sign in and connect Firebase before placing an order.");
  const callable = httpsCallable(functions, preorder ? "createPreorder" : "createOrder");
  const result = (await callable(order)).data;
  if (!preorder && order.paymentMethod === "Wave") {
    const checkout = httpsCallable(functions, "createWaveCheckoutSession");
    return { ...result, ...(await checkout({ orderId: result.orderId })).data };
  }
  return result;
}
