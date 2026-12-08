import { collection, deleteDoc, deleteField, doc, getDoc, getDocFromServer, getDocsFromServer, onSnapshot, query, runTransaction, serverTimestamp, setDoc, where, writeBatch } from "firebase/firestore";
import { auth, db, firebaseReady } from "./firebase.ts";
import { buildProductCategoryOrderUpdates, DEFAULT_MAIN_CATEGORIES, homepageImageReference, isDefaultMainCategory, isProductStorefrontVisible, normalizeCategoryName } from "./admin-tools.js";
import { isValidGambianPhone } from "./gambian-phone.js";

function requireAdmin(isAdmin) {
  if (!firebaseReady || !auth.currentUser || !isAdmin) throw new Error("Administrator access is required.");
}

function customerNotificationRef(uid, id) {
  return doc(db, "users", uid, "notifications", id);
}

function notificationData(type, title, message, orderId, now = serverTimestamp()) {
  return {
    type,
    title,
    message,
    ...(orderId ? { orderId, actionLabel: "View order", actionUrl: "#account" } : {}),
    readAt: null,
    createdAt: now
  };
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
  if (link.length > 2048) throw new Error("Wave Payment Link must be 2048 characters or fewer.");
  let url;
  try { url = new URL(link); }
  catch { throw new Error("Wave Payment Link must be a complete HTTPS URL."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("Wave Payment Link must be a complete HTTPS URL without credentials.");
  }
  return link;
};

function pushEventData(type, details, now = serverTimestamp()) {
  return {
    type,
    ...details,
    status: "pending",
    attempts: 0,
    createdAt: now,
    nextAttemptAt: now
  };
}

export async function saveProduct(product, isAdmin) {
  requireAdmin(isAdmin);
  const paymentUrl = wavePaymentLink(product.wavePaymentUrl);
  const images = Array.isArray(product.images) ? product.images.filter(Boolean).map(image => String(image).trim()) : [];
  if (!images.every(repositoryImagePath)) throw new Error("Use repository image paths such as assets/products/black-hoodie.jpg. Local computer paths and external URLs are not supported.");
  const categoryId = String(product.categoryId || "");
  const active = product.active !== false;
  const comingSoon = product.comingSoon === true;
  const categorySnapshot = categoryId ? await getDoc(doc(db, "categories", categoryId)) : null;
  const categoryIsAvailable = !categoryId || (categorySnapshot?.exists()
    && categorySnapshot.data().active === true
    && categorySnapshot.data().availability !== "COMING SOON");
  const storefrontVisible = isProductStorefrontVisible({
    ...product,
    active,
    comingSoon,
    wavePaymentUrl: null
  }, categoryIsAvailable);
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const clean = {
    name: String(product.name || "").trim(),
    description: String(product.description || "").trim(),
    price: Number(product.price),
    categoryId,
    storefrontVisible,
    images,
    variants: variants.map(item => ({
      id: String(item.id || "").trim(),
      size: String(item.size || "").trim(),
      color: String(item.color || "").trim(),
      stock: Math.floor(Number(item.stock))
    })),
    sizes: [...new Set(variants.map(item => String(item.size || "").trim()).filter(Boolean))],
    colors: [...new Set(variants.map(item => String(item.color || "").trim()).filter(Boolean))],
    active,
    ...(product.displayOrder !== undefined && Number.isInteger(Number(product.displayOrder)) && Number(product.displayOrder) >= 0
      ? { displayOrder: Number(product.displayOrder) }
      : {}),
    comingSoon,
    featured: Boolean(product.featured),
    newArrival: Boolean(product.newArrival),
    preorderEnabled: Boolean(product.preorderEnabled),
    preorderLimit: Math.max(0, Math.floor(Number(product.preorderLimit) || 0)),
    expectedArrival: product.expectedArrival || "",
    sku: String(product.sku || "").trim(),
    details: String(product.details || "").trim(),
    condition: String(product.condition || "").trim(),
    wavePaymentUrl: null,
    updatedAt: serverTimestamp()
  };
  const variantIds = clean.variants.map(item => item.id);
  const variantPairs = clean.variants.map(item => `${item.size.toLowerCase()}\u0000${item.color.toLowerCase()}`);
  if (!clean.name || !Number.isFinite(clean.price) || clean.price < 0 || !clean.variants.length
    || !clean.variants.every(item => item.id && item.size && item.color && Number.isInteger(item.stock) && item.stock >= 0)
    || new Set(variantIds).size !== variantIds.length || new Set(variantPairs).size !== variantPairs.length) {
    throw new Error("Add a product name, valid price, and complete size/colour variants.");
  }
  const productRef = product.id ? doc(db, "products", product.id) : doc(collection(db, "products"));
  const paymentLinkRef = doc(db, "productPaymentLinks", productRef.id);
  const [previousProduct, existingAnnouncement] = await Promise.all([
    getDoc(productRef),
    getDoc(doc(db, "announcements", `product-${productRef.id}`))
  ]);
  const previousData = previousProduct.exists() ? previousProduct.data() : {};
  const batch = writeBatch(db);
  if (product.id) batch.set(productRef, clean, { merge: true });
  else batch.set(productRef, { ...clean, createdAt: serverTimestamp() });
  const archivedLinks = [...new Set((Array.isArray(product.preservedWavePaymentUrls)
    ? product.preservedWavePaymentUrls.map(url => wavePaymentLink(url))
    : []).filter(Boolean))];
  if (!(product.wavePaymentConflict === true && product.resolveWavePaymentConflict !== true)) {
    const previousLink = wavePaymentLink(product.adminCurrentWavePaymentUrl || product.wavePaymentUrl);
    if ((product.wavePaymentConflict === true || archivedLinks.length) && previousLink && previousLink !== paymentUrl) {
      archivedLinks.push(previousLink);
    }
    const preservedWavePaymentUrls = [...new Set(archivedLinks)].filter(url => url !== paymentUrl);
    if (preservedWavePaymentUrls.length > 20) {
      throw new Error("This product has more than 20 preserved Wave links. Review the admin-only link history before saving.");
    }
    if (paymentUrl || preservedWavePaymentUrls.length) {
      batch.set(paymentLinkRef, {
        productId: productRef.id,
        wavePaymentUrl: paymentUrl,
        ...(preservedWavePaymentUrls.length ? { preservedWavePaymentUrls } : {}),
        migrationStatus: product.wavePaymentConflict === true
          ? paymentUrl ? "resolved" : "inactive"
          : preservedWavePaymentUrls.length ? paymentUrl ? "resolved" : "inactive" : "active",
        updatedAt: serverTimestamp()
      });
    } else {
      batch.delete(paymentLinkRef);
    }
  }
  const firstPublication = clean.active
    && (!previousProduct.exists() || previousData.active !== true)
    && !existingAnnouncement.exists();
  if (firstPublication) {
    batch.set(doc(db, "announcements", `product-${productRef.id}`), {
      title: `NEW ARRIVAL! ${clean.name}`,
      message: `A new product has just landed at Two Twenty. Discover ${clean.name} today!`,
      type: "new_product",
      audience: "all",
      actionLabel: "Shop Now",
      actionUrl: `#product/${encodeURIComponent(productRef.id)}`,
      productId: productRef.id,
      productName: clean.name,
      productImage: images[0] || "",
      productDescription: clean.description.slice(0, 320),
      createdBy: auth.currentUser.uid,
      createdAt: serverTimestamp()
    });
    batch.set(doc(db, "pushEvents", `product-published-${productRef.id}`),
      pushEventData("product-published", { productId: productRef.id }));
  } else if (clean.active && previousProduct.exists()) {
    const previousStock = new Map((Array.isArray(previousData.variants) ? previousData.variants : [])
      .map(variant => [String(variant.id || ""), Number(variant.stock) || 0]));
    const hasRestockedVariant = clean.variants.some(variant =>
      variant.stock > 0 && (previousStock.get(variant.id) || 0) <= 0);
    const reactivatedWithStock = previousData.active !== true && clean.variants.some(variant => variant.stock > 0);
    if (hasRestockedVariant || reactivatedWithStock) {
      batch.set(doc(db, "pushEvents", `product-restocked-${productRef.id}-${crypto.randomUUID()}`),
        pushEventData("product-restocked", { productId: productRef.id }));
    }
  }
  await batch.commit();
  return productRef.id;
}

export async function deleteProduct(productId, isAdmin) {
  requireAdmin(isAdmin);
  const batch = writeBatch(db);
  batch.delete(doc(db, "products", productId));
  batch.delete(doc(db, "productPaymentLinks", productId));
  await batch.commit();
}

async function updateCategoryProductsAvailability(categoryId, availability) {
  const productsSnapshot = await getDocsFromServer(query(
    collection(db, "products"),
    where("categoryId", "==", categoryId)
  ));
  for (let offset = 0; offset < productsSnapshot.docs.length; offset += 450) {
    const batch = writeBatch(db);
    for (const product of productsSnapshot.docs.slice(offset, offset + 450)) {
      const data = product.data();
      batch.update(product.ref, {
        storefrontVisible: isProductStorefrontVisible(data, availability === "ACTIVE")
      });
    }
    await batch.commit();
  }
  return productsSnapshot.size;
}

export async function saveCategory(category, isAdmin) {
  requireAdmin(isAdmin);
  const name = String(category.name || "").trim();
  if (!name) throw new Error("Enter a category name.");
  const image = String(category.image || "").trim();
  if (image && !repositoryImagePath(image)) throw new Error("Use a repository image path such as assets/products/category.jpg.");
  const sections = new Set([
    "men-clothing", "unisex-clothing", "women-clothing",
    "women-accessories", "women-footwear", "accessories", "other"
  ]);
  const section = sections.has(category.section) ? category.section : "other";
  const availability = ["ACTIVE", "COMING SOON"].includes(category.availability) ? category.availability : "ACTIVE";
  const id = category.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const [snapshot, categoriesSnapshot] = await Promise.all([
    getDoc(doc(db, "categories", id)),
    getDocsFromServer(collection(db, "categories"))
  ]);
  const duplicate = categoriesSnapshot.docs.find(item =>
    item.id !== (category.id || "") && normalizeCategoryName(item.data().name) === normalizeCategoryName(name));
  if (duplicate) throw new Error(`A category named "${duplicate.data().name}" already exists.`);
  if (!category.id && snapshot.exists()) throw new Error("A category with this ID already exists. Choose a more specific name.");
  const categoryData = {
    name,
    section,
    availability,
    image,
    description: String(category.description || "").trim(),
    active: category.active !== false,
    displayOrder: Number.isInteger(Number(category.displayOrder)) ? Number(category.displayOrder) : 0,
    ...(snapshot.exists() ? {} : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp()
  };
  const productAvailability = categoryData.active && availability !== "COMING SOON" ? "ACTIVE" : "UNAVAILABLE";
  if (productAvailability === "ACTIVE") {
    await setDoc(doc(db, "categories", id), categoryData, { merge: true });
    await updateCategoryProductsAvailability(id, productAvailability);
  } else {
    await updateCategoryProductsAvailability(id, productAvailability);
    await setDoc(doc(db, "categories", id), categoryData, { merge: true });
  }
  return id;
}

export async function syncProductCategoryAvailability(isAdmin) {
  requireAdmin(isAdmin);
  const [categoriesSnapshot, productsSnapshot] = await Promise.all([
    getDocsFromServer(collection(db, "categories")),
    getDocsFromServer(collection(db, "products"))
  ]);
  const categories = new Map(categoriesSnapshot.docs.map(category => [category.id, category.data()]));
  const updates = productsSnapshot.docs.filter(product => {
    const data = product.data();
    const categoryId = String(data.categoryId || "");
    const category = categories.get(categoryId);
    const categoryIsAvailable = !categoryId || (category?.active === true && category.availability !== "COMING SOON");
    const storefrontVisible = isProductStorefrontVisible(data, categoryIsAvailable);
    return data.storefrontVisible !== storefrontVisible;
  });
  for (let offset = 0; offset < updates.length; offset += 450) {
    const batch = writeBatch(db);
    for (const product of updates.slice(offset, offset + 450)) {
      const data = product.data();
      const categoryId = String(data.categoryId || "");
      const category = categories.get(categoryId);
      const categoryIsAvailable = !categoryId || (category?.active === true && category.availability !== "COMING SOON");
      batch.update(product.ref, { storefrontVisible: isProductStorefrontVisible(data, categoryIsAvailable) });
    }
    await batch.commit();
  }
  return { updated: updates.length };
}

export async function organizeProductsByCategory(products, isAdmin) {
  requireAdmin(isAdmin);
  const { updates, categories } = buildProductCategoryOrderUpdates(products);
  for (let offset = 0; offset < updates.length; offset += 450) {
    const batch = writeBatch(db);
    for (const item of updates.slice(offset, offset + 450)) {
      batch.update(doc(db, "products", item.id), { displayOrder: item.displayOrder });
    }
    await batch.commit();
  }
  return { updated: updates.length, categories };
}

export async function saveHomepageCustomization(changes = {}, isAdmin) {
  requireAdmin(isAdmin);
  const homepage = {};
  if (Object.prototype.hasOwnProperty.call(changes, "heroImage")) {
    homepage.heroImage = homepageImageReference(changes.heroImage);
  }
  if (Object.prototype.hasOwnProperty.call(changes, "trendingProductIds")) {
    const ids = [...new Set((Array.isArray(changes.trendingProductIds) ? changes.trendingProductIds : [])
      .map(value => String(value || "").trim()).filter(Boolean))];
    if (ids.length > 100 || ids.some(id => id.length > 150 || id.includes("/"))) {
      throw new Error("Choose no more than 100 valid trending products.");
    }
    homepage.trendingProductIds = ids;
  }
  if (!Object.keys(homepage).length) throw new Error("No homepage customization changes were provided.");
  await setDoc(doc(db, "settings", "store"), { homepage, updatedAt: serverTimestamp() }, { merge: true });
}

export async function saveWebsiteMode(mode, isAdmin) {
  requireAdmin(isAdmin);
  if (!["TESTING", "BETA", "FULL RELEASE"].includes(mode)) throw new Error("Choose a valid website mode.");
  await setDoc(doc(db, "settings", "store"), { websiteMode: mode, updatedAt: serverTimestamp() }, { merge: true });
}

export async function saveDeliverySettings(settings, isAdmin) {
  requireAdmin(isAdmin);
  const phone = String(settings.deliveryWhatsAppNumber || "").trim();
  if (!isValidGambianPhone(phone)) {
    throw new Error("Choose an approved Gambian mobile network and enter its five-digit subscriber number.");
  }
  const zones = (Array.isArray(settings.deliveryZones) ? settings.deliveryZones : []).map(zone => ({
    id: String(zone.id || crypto.randomUUID()),
    name: String(zone.name || "").trim(),
    fee: Number(zone.fee),
    wavePaymentUrl: secureLink(zone.wavePaymentUrl, "Delivery Wave payment")
  }));
  if (zones.some(zone => !/^[A-Za-z0-9_-]{1,128}$/.test(zone.id)
    || !zone.name || zone.name.length > 120 || !Number.isFinite(zone.fee) || zone.fee < 0
    || !zone.wavePaymentUrl)) {
    throw new Error("Every delivery location needs a valid ID, name, non-negative fee, and HTTPS Wave link.");
  }
  if (new Set(zones.map(zone => zone.id)).size !== zones.length) throw new Error("Delivery location IDs must be unique.");
  if (new Set(zones.map(zone => zone.name.toLowerCase())).size !== zones.length) {
    throw new Error("Each delivery area must have a unique name.");
  }
  const deliveryFee = settings.deliveryFee === "" || settings.deliveryFee == null ? null : Number(settings.deliveryFee);
  if (deliveryFee !== null && (!Number.isFinite(deliveryFee) || deliveryFee < 0)) {
    throw new Error("Enter a non-negative default delivery fee or leave the field empty.");
  }
  const existingLinks = await getDocsFromServer(collection(db, "deliveryPaymentLinks"));
  const wantedIds = new Set(zones.map(zone => zone.id));
  const batch = writeBatch(db);
  batch.set(doc(db, "settings", "store"), {
    deliverySettings: {
      deliveryWhatsAppNumber: phone,
      deliveryFee,
      instructions: String(settings.deliveryInstructions || "").trim(),
      zones: zones.map(({ id, name, fee }) => ({ id, name, fee }))
    },
    updatedAt: serverTimestamp()
  }, { merge: true });
  for (const zone of zones) {
    batch.set(doc(db, "deliveryPaymentLinks", zone.id), {
      locationId: zone.id,
      wavePaymentUrl: zone.wavePaymentUrl,
      updatedAt: serverTimestamp()
    });
  }
  for (const link of existingLinks.docs) {
    if (!wantedIds.has(link.id)) batch.delete(link.ref);
  }
  await batch.commit();
}

export async function getCheckoutPaymentLinks(productIds, locationId, uid) {
  if (!firebaseReady || !auth.currentUser || auth.currentUser.uid !== uid || auth.currentUser.emailVerified !== true) {
    throw new Error("Sign in with a verified account before retrieving Wave payment links.");
  }
  const ids = [...new Set(productIds.map(String))];
  if (!ids.length || ids.some(id => !id || id.includes("/"))) throw new Error("A product payment link could not be identified.");
  const snapshots = await Promise.all(ids.map(id => getDoc(doc(db, "productPaymentLinks", id))));
  const products = {};
  snapshots.forEach((snapshot, index) => {
    const url = snapshot.exists() ? wavePaymentLink(snapshot.data().wavePaymentUrl) : "";
    if (!url || snapshot.data().migrationStatus === "needs_review") {
      throw new Error(`A clear Wave payment link is not configured for ${ids[index]}. Submit an order request instead.`);
    }
    products[ids[index]] = url;
  });
  let delivery = "";
  if (locationId) {
    if (String(locationId).includes("/")) throw new Error("The selected delivery location is invalid.");
    const snapshot = await getDoc(doc(db, "deliveryPaymentLinks", String(locationId)));
    delivery = snapshot.exists() ? wavePaymentLink(snapshot.data().wavePaymentUrl) : "";
    if (!delivery) throw new Error("A Wave payment link is not configured for that delivery location. Submit an order request instead.");
  }
  return { products, delivery };
}

export async function archiveOrder(orderId, archived, isAdmin) {
  requireAdmin(isAdmin);
  const ref = doc(db, "orders", orderId);
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error("Order was not found.");
    transaction.update(ref, {
      archivedAt: archived ? serverTimestamp() : deleteField(),
      archivedBy: archived ? auth.currentUser.uid : deleteField(),
      updatedAt: serverTimestamp()
    });
  });
}

export async function removeCategory(categoryId, isAdmin, targetCategoryId) {
  requireAdmin(isAdmin);
  const categoryRef = doc(db, "categories", categoryId);
  const categorySnapshot = await getDocFromServer(categoryRef);
  if (!categorySnapshot.exists()) throw new Error("Category was not found.");
  const category = { id: categoryId, ...categorySnapshot.data() };
  if (isDefaultMainCategory(category)) throw new Error("The four default categories cannot be deleted.");
  if (targetCategoryId === categoryId) throw new Error("Choose a different category for these products.");

  const sourceProducts = await getDocsFromServer(query(
    collection(db, "products"),
    where("categoryId", "==", categoryId)
  ));
  if (sourceProducts.size && targetCategoryId === undefined) {
    throw new Error("Choose where to move this category's products before deleting it.");
  }

  let targetAvailable = true;
  let nextOrder = 1;
  if (targetCategoryId) {
    const targetRef = doc(db, "categories", targetCategoryId);
    const targetSnapshot = await getDocFromServer(targetRef);
    if (!targetSnapshot.exists()) throw new Error("The destination category no longer exists.");
    const targetProducts = await getDocsFromServer(query(
      collection(db, "products"),
      where("categoryId", "==", targetCategoryId)
    ));
    nextOrder = targetProducts.docs.reduce((highest, product) =>
      Math.max(highest, Number(product.data().displayOrder) || 0), 0) + 1;
    targetAvailable = targetSnapshot.data().active === true
      && targetSnapshot.data().availability !== "COMING SOON";
  }

  for (let offset = 0; offset < sourceProducts.docs.length; offset += 450) {
    const batch = writeBatch(db);
    for (const product of sourceProducts.docs.slice(offset, offset + 450)) {
      const data = product.data();
      batch.update(product.ref, {
        categoryId: targetCategoryId,
        displayOrder: nextOrder++,
        storefrontVisible: isProductStorefrontVisible(data, targetAvailable)
      });
    }
    await batch.commit();
  }

  const remainingProducts = await getDocsFromServer(query(
    collection(db, "products"),
    where("categoryId", "==", categoryId)
  ));
  if (!remainingProducts.empty) {
    throw new Error("Some products still use this category. Refresh and retry after reviewing them.");
  }
  await deleteDoc(categoryRef);
  return { moved: sourceProducts.size };
}

export async function ensureDefaultMainCategories(isAdmin) {
  requireAdmin(isAdmin);
  const snapshot = await getDocsFromServer(collection(db, "categories"));
  const documents = snapshot.docs.map(item => ({ id: item.id, ref: item.ref, ...item.data() }));
  const batch = writeBatch(db);
  let created = 0;
  let protectedCount = 0;
  const now = serverTimestamp();

  for (const [index, category] of DEFAULT_MAIN_CATEGORIES.entries()) {
    const existing = documents.find(item => normalizeCategoryName(item.name) === normalizeCategoryName(category.name));
    if (existing) {
      if (existing.isDefault !== true) {
        batch.update(existing.ref, { isDefault: true, updatedAt: now });
        protectedCount += 1;
      }
      continue;
    }
    const reservedIdCollision = documents.find(item => item.id === category.id);
    if (reservedIdCollision) {
      throw new Error(`The reserved category ID "${category.id}" is already in use by "${reservedIdCollision.name || "another category"}".`);
    }
    batch.set(doc(db, "categories", category.id), {
      name: category.name,
      section: "other",
      availability: "ACTIVE",
      image: "",
      description: "",
      active: true,
      displayOrder: index + 1,
      isDefault: true,
      createdAt: now,
      updatedAt: now
    });
    created += 1;
  }

  if (created || protectedCount) await batch.commit();
  return { created, protected: protectedCount };
}

export async function saveSettings(settings, isAdmin) {
  requireAdmin(isAdmin);
  const whatsappNumber = String(settings.whatsappNumber || "").trim();
  if (whatsappNumber && !isValidGambianPhone(whatsappNumber)) {
    throw new Error("Choose an approved Gambian mobile network and enter its five-digit subscriber number.");
  }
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
    whatsappNumber,
    socialLinks: {
      whatsappUrl: secureLink(settings.whatsappUrl, "WhatsApp"),
      tiktokUrl: secureLink(settings.tiktokUrl, "TikTok")
    },
    ...(settings.paymentMethods !== undefined ? {
      availablePaymentMethods: [...new Set((Array.isArray(settings.paymentMethods) ? settings.paymentMethods : String(settings.paymentMethods || "").split(",")).map(value => String(value).trim()).filter(Boolean))]
    } : {}),
    ...(settings.waveCheckoutEnabled !== undefined ? { waveCheckoutEnabled: Boolean(settings.waveCheckoutEnabled) } : {}),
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

export async function exportWavePaymentLinkBackup(isAdmin) {
  requireAdmin(isAdmin);
  const [productsSnapshot, privateLinksSnapshot] = await Promise.all([
    getDocsFromServer(collection(db, "products")),
    getDocsFromServer(collection(db, "productPaymentLinks"))
  ]);
  const privateLinks = privateLinksSnapshot.docs.map(item => ({
    id: item.id,
    data: item.data()
  }));
  const privateLinkIds = new Set(privateLinks.map(item => item.id));
  const products = productsSnapshot.docs.map(item => {
    const data = item.data();
    return {
      id: item.id,
      hasWavePaymentUrl: Object.prototype.hasOwnProperty.call(data, "wavePaymentUrl"),
      wavePaymentUrl: Object.prototype.hasOwnProperty.call(data, "wavePaymentUrl") ? data.wavePaymentUrl : null,
      privatePaymentLink: privateLinkIds.has(item.id)
        ? privateLinks.find(link => link.id === item.id).data
        : null
    };
  });
  const productIds = new Set(products.map(item => item.id));
  return {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    products,
    orphanPrivatePaymentLinks: privateLinks.filter(item => !productIds.has(item.id))
  };
}

function sameWaveBackup(left, right) {
  const canonicalize = value => JSON.stringify(value, (key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.keys(item).sort().reduce((ordered, property) => {
      ordered[property] = item[property];
      return ordered;
    }, {});
  });
  const leftProducts = [...left.products].sort((a, b) => a.id.localeCompare(b.id));
  const rightProducts = [...right.products].sort((a, b) => a.id.localeCompare(b.id));
  const leftOrphans = [...left.orphanPrivatePaymentLinks].sort((a, b) => a.id.localeCompare(b.id));
  const rightOrphans = [...right.orphanPrivatePaymentLinks].sort((a, b) => a.id.localeCompare(b.id));
  if (leftProducts.length !== rightProducts.length
    || canonicalize(leftOrphans) !== canonicalize(rightOrphans)) return false;
  const currentById = new Map(rightProducts.map(item => [item.id, item]));
  return leftProducts.every(original => {
    const current = currentById.get(original.id);
    if (!current) return false;
    if (canonicalize(original) === canonicalize(current)) return true;
    if (!current.hasWavePaymentUrl || current.wavePaymentUrl !== null) return false;
    const legacyUrl = wavePaymentLink(original.wavePaymentUrl);
    const oldLink = original.privatePaymentLink;
    const newLink = current.privatePaymentLink;
    if (!legacyUrl) return canonicalize(oldLink) === canonicalize(newLink);
    if (!newLink || newLink.productId !== original.id) return false;
    const oldPrivateUrl = wavePaymentLink(oldLink?.wavePaymentUrl);
    if (oldPrivateUrl && oldPrivateUrl !== legacyUrl) {
      return wavePaymentLink(newLink.wavePaymentUrl) === oldPrivateUrl
        && (newLink.preservedWavePaymentUrls || []).includes(legacyUrl)
        && newLink.migrationStatus === "needs_review";
    }
    return wavePaymentLink(newLink.wavePaymentUrl) === legacyUrl
      && ["active", "needs_review"].includes(newLink.migrationStatus);
  });
}

export async function migrateLegacyWavePaymentLinks(products, isAdmin, backup) {
  requireAdmin(isAdmin);
  if (!backup || backup.formatVersion !== 1 || !Array.isArray(backup.products)
    || !Array.isArray(backup.orphanPrivatePaymentLinks)) {
    throw new Error("Download and confirm the complete Wave-link backup before migration.");
  }
  const currentBackup = await exportWavePaymentLinkBackup(isAdmin);
  if (!sameWaveBackup(backup, currentBackup)) {
    throw new Error("Live product or payment-link data changed after the backup. Download a fresh backup before retrying.");
  }
  let migrated = 0;
  let normalized = 0;
  let conflicts = 0;
  let skipped = 0;
  for (const product of backup.products) {
    const productId = String(product.id || "");
    if (!productId || productId.includes("/")) throw new Error("A product has an invalid ID; migration stopped without changing that product.");
    const staged = await runTransaction(db, async transaction => {
      const productRef = doc(db, "products", productId);
      const linkRef = doc(db, "productPaymentLinks", productId);
      const [productSnapshot, linkSnapshot] = await Promise.all([
        transaction.get(productRef),
        transaction.get(linkRef)
      ]);
      if (!productSnapshot.exists()) return { result: "missing" };
      const productData = productSnapshot.data();
      const currentValue = productData.wavePaymentUrl;
      if (currentValue !== null && currentValue !== undefined && typeof currentValue !== "string") {
        throw new Error(`The legacy Wave link for ${productData.name || productId} is not text. It was left unchanged for manual review.`);
      }
      const legacyUrl = wavePaymentLink(currentValue);
      const needsNormalization = Object.prototype.hasOwnProperty.call(productData, "wavePaymentUrl")
        ? currentValue !== null
        : true;
      let result = "unchanged";
      if (linkSnapshot.exists()) {
        const linkData = linkSnapshot.data();
        if (linkData.productId !== productId) {
          throw new Error(`The private Wave link record for ${productData.name || productId} has a mismatched product ID. It was left unchanged for manual review.`);
        }
        const existingUrl = wavePaymentLink(linkData.wavePaymentUrl);
        const archivedUrls = Array.isArray(linkData.preservedWavePaymentUrls)
          ? linkData.preservedWavePaymentUrls.map(url => wavePaymentLink(url)).filter(Boolean)
          : [];
        if (legacyUrl && existingUrl && existingUrl !== legacyUrl) {
          const preservedWavePaymentUrls = [...new Set([...archivedUrls, legacyUrl])]
            .filter(url => url !== existingUrl);
          transaction.update(linkRef, {
            preservedWavePaymentUrls,
            migrationStatus: "needs_review",
            updatedAt: serverTimestamp()
          });
          result = "conflict";
        }
        else if (legacyUrl && !existingUrl) {
          transaction.update(linkRef, {
            wavePaymentUrl: legacyUrl,
            migrationStatus: archivedUrls.length ? "needs_review" : "active",
            updatedAt: serverTimestamp()
          });
          result = "migrated";
        }
      } else if (legacyUrl) {
        transaction.set(linkRef, {
          productId,
          wavePaymentUrl: legacyUrl,
          migrationStatus: "active",
          updatedAt: serverTimestamp()
        });
        result = "migrated";
      }
      if (needsNormalization && result === "unchanged") result = legacyUrl ? "reconciled" : "normalized";
      return {
        result,
        needsNormalization,
        expectedUrl: result === "conflict"
          ? wavePaymentLink(linkSnapshot.data().wavePaymentUrl)
          : legacyUrl || wavePaymentLink(linkSnapshot.data()?.wavePaymentUrl)
      };
    });
    if (staged.result === "missing") {
      skipped += 1;
      continue;
    }
    if (staged.expectedUrl) {
      const verifiedLink = await getDocFromServer(doc(db, "productPaymentLinks", productId));
      if (!verifiedLink.exists() || wavePaymentLink(verifiedLink.data().wavePaymentUrl) !== staged.expectedUrl) {
        throw new Error(`The private Wave link for ${productId} could not be verified after copying. Its public value was left unchanged.`);
      }
      if (staged.result === "conflict") {
        const preserved = verifiedLink.data().preservedWavePaymentUrls || [];
        if (!preserved.includes(wavePaymentLink((backup.products.find(item => item.id === productId) || {}).wavePaymentUrl))) {
          throw new Error(`The conflicting legacy Wave link for ${productId} was not verified as preserved. Its public value was left unchanged.`);
        }
      }
    }
    if (staged.needsNormalization) {
      await runTransaction(db, async transaction => {
        const productRef = doc(db, "products", productId);
        const linkRef = doc(db, "productPaymentLinks", productId);
        const [productSnapshot, linkSnapshot] = await Promise.all([
          transaction.get(productRef),
          transaction.get(linkRef)
        ]);
        if (!productSnapshot.exists()) throw new Error(`Product ${productId} disappeared before normalization.`);
        const currentProduct = productSnapshot.data();
        const backedUpProduct = backup.products.find(item => item.id === productId);
        const hasCurrentUrl = Object.prototype.hasOwnProperty.call(currentProduct, "wavePaymentUrl");
        const productUrlMatchesBackup = backedUpProduct
          && ((hasCurrentUrl === backedUpProduct.hasWavePaymentUrl
            && (!hasCurrentUrl || currentProduct.wavePaymentUrl === backedUpProduct.wavePaymentUrl))
            || (!backedUpProduct.hasWavePaymentUrl && hasCurrentUrl && currentProduct.wavePaymentUrl === null));
        if (!productUrlMatchesBackup) {
          throw new Error(`The public Wave link for ${productId} changed during migration. Download a fresh backup before retrying.`);
        }
        if (staged.expectedUrl && (!linkSnapshot.exists()
          || wavePaymentLink(linkSnapshot.data().wavePaymentUrl) !== staged.expectedUrl)) {
          throw new Error(`The private Wave link for ${productId} changed during migration. Its public value was left unchanged.`);
        }
        transaction.update(productRef, { wavePaymentUrl: null, updatedAt: serverTimestamp() });
      });
    }
    if (staged.result === "migrated") migrated += 1;
    else if (staged.result === "normalized") normalized += 1;
    else if (staged.result === "conflict") conflicts += 1;
  }
  return { migrated, normalized, conflicts, skipped };
}

export function watchCustomerOrders(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to view orders."));
    return () => {};
  }
  const queryRef = query(collection(db, "orders"), where("customerUid", "==", uid));
  return onSnapshot(queryRef, snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export function watchCustomerOrderRequests(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to view order requests."));
    return () => {};
  }
  const queryRef = query(collection(db, "orderRequests"), where("customerUid", "==", uid));
  return onSnapshot(queryRef, snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export function watchOrderRequests(callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to manage order requests."));
    return () => {};
  }
  return onSnapshot(collection(db, "orderRequests"), snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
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

export function watchCustomerNotifications(uid, callback, onError) {
  if (!firebaseReady || !uid) {
    onError(new Error("Sign in to view notifications."));
    return () => {};
  }
  const refs = [
    collection(db, "users", uid, "notifications"),
    collection(db, "announcements"),
    collection(db, "users", uid, "announcementReads")
  ];
  const snapshots = { notifications: [], announcements: [], reads: [] };
  const keys = ["notifications", "announcements", "reads"];
  const stops = refs.map((ref, index) => onSnapshot(ref, snapshot => {
    snapshots[keys[index]] = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    callback({ ...snapshots });
  }, onError));
  return () => stops.forEach(stop => stop());
}

export function watchCustomerDeliveries(uid, callback, onError) {
  if (!firebaseReady || !uid) {
    onError(new Error("Sign in to view delivery details."));
    return () => {};
  }
  return onSnapshot(query(collection(db, "customerDeliveryInfo"), where("customerUid", "==", uid)), snapshot => {
    callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
  }, onError);
}

export function watchDriverDeliveries(uid, callback, onError) {
  if (!firebaseReady || !uid) {
    onError(new Error("Sign in to view assigned deliveries."));
    return () => {};
  }
  return onSnapshot(query(collection(db, "deliveries"), where("driverUid", "==", uid)), snapshot => {
    callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
  }, onError);
}

export async function saveDeliveryAgent({ uid, name, whatsappNumber, active = true }, isAdmin) {
  requireAdmin(isAdmin);
  const agentId = String(uid || "").trim();
  const fullName = String(name || "").trim();
  const phone = String(whatsappNumber || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId) || !fullName || fullName.length > 120 || !isValidGambianPhone(phone)) {
    throw new Error("Enter the driver's Firebase Auth UID, name, and approved Gambian WhatsApp number.");
  }
  const ref = doc(db, "deliveryAgents", agentId);
  const existing = await getDoc(ref);
  await setDoc(ref, {
    uid: agentId,
    fullName,
    whatsappNumber: phone,
    active: active === true,
    ...(existing.exists() ? {} : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp()
  }, { merge: true });
}

export async function assignDeliveryDriver(orderId, driverUid, isAdmin) {
  requireAdmin(isAdmin);
  const orderRef = doc(db, "orders", orderId);
  const deliveryRef = doc(db, "deliveries", orderId);
  const customerInfoRef = doc(db, "customerDeliveryInfo", orderId);
  const driverRef = doc(db, "deliveryAgents", String(driverUid || ""));
  const assignmentEventId = crypto.randomUUID();
  return runTransaction(db, async transaction => {
    const [orderSnapshot, driverSnapshot, deliverySnapshot] = await Promise.all([
      transaction.get(orderRef), transaction.get(driverRef), transaction.get(deliveryRef)
    ]);
    if (!orderSnapshot.exists()) throw new Error("Order was not found.");
    const order = orderSnapshot.data();
    if (order.paymentStatus !== "Paid") throw new Error("Confirm the actual Wave payment before assigning a driver.");
    if (order.deliveryRequired !== true || order.deliveryMethod === "Pickup") throw new Error("Only delivery orders can be assigned to a driver.");
    if (!driverSnapshot.exists() || driverSnapshot.data().active !== true) throw new Error("Choose an active, configured delivery driver.");
    const driver = driverSnapshot.data();
    const prior = deliverySnapshot.exists() ? deliverySnapshot.data() : {};
    const now = serverTimestamp();
    const phoneDigits = String(driver.whatsappNumber || "").replace(/\D/g, "");
    transaction.set(deliveryRef, {
      orderId,
      orderReference: String(order.orderNumber || order.orderId || orderId),
      customerUid: order.customerUid,
      driverUid: driver.uid,
      driverName: driver.fullName,
      driverWhatsAppNumber: driver.whatsappNumber,
      driverWhatsAppUrl: phoneDigits ? `https://wa.me/${phoneDigits}` : "",
      customerName: String(order.customerName || order.customer?.name || ""),
      customerPhone: String(order.customerPhone || order.customer?.phone || ""),
      products: Array.isArray(order.products) ? order.products.map(item => ({
        productName: String(item.productName || ""),
        size: String(item.selectedSize || ""),
        color: String(item.selectedColor || ""),
        quantity: Number(item.quantity) || 0
      })) : [],
      deliveryAddress: String(order.deliveryAddress || order.customer?.address || ""),
      deliveryZone: String(order.deliveryZone || ""),
      deliveryInstructions: String(order.customer?.note || ""),
      status: "Driver Assigned",
      assignedBy: auth.currentUser.uid,
      assignedAt: now,
      updatedAt: now,
      ...(prior.createdAt ? { createdAt: prior.createdAt } : { createdAt: now })
    });
    transaction.set(customerInfoRef, {
      orderId,
      customerUid: order.customerUid,
      driverUid: driver.uid,
      driverName: driver.fullName,
      status: "Driver Assigned",
      driverWhatsAppUrl: "",
      updatedAt: now
    });
    const noticeRef = customerNotificationRef(order.customerUid, `driver-assigned-${orderId}-${assignmentEventId}`);
    transaction.set(noticeRef, {
      type: "driver_assigned",
      title: "Delivery arranged",
      message: `A delivery driver has been assigned to order ${order.orderNumber || orderId}.`,
      orderId,
      actionLabel: "View order",
      actionUrl: "#account",
      readAt: null,
      createdAt: now
    });
    return { driverName: driver.fullName, driverWhatsAppNumber: driver.whatsappNumber };
  });
}

export async function respondToDelivery(orderId, response, uid) {
  if (!firebaseReady || !auth.currentUser || auth.currentUser.uid !== uid) throw new Error("Sign in as the assigned driver.");
  if (!["Driver Accepted", "Driver Declined"].includes(response)) throw new Error("Choose accept or decline.");
  const deliveryRef = doc(db, "deliveries", orderId);
  const customerInfoRef = doc(db, "customerDeliveryInfo", orderId);
  const eventId = crypto.randomUUID();
  return runTransaction(db, async transaction => {
    const deliverySnapshot = await transaction.get(deliveryRef);
    if (!deliverySnapshot.exists()) throw new Error("This delivery assignment is no longer available.");
    const delivery = deliverySnapshot.data();
    if (delivery.driverUid !== uid || delivery.status !== "Driver Assigned") throw new Error("This assignment has already changed or was answered.");
    const now = serverTimestamp();
    transaction.update(deliveryRef, { status: response, respondedAt: now, updatedAt: now });
    const noticeRef = customerNotificationRef(delivery.customerUid, `driver-response-${orderId}-${eventId}`);
    if (response === "Driver Accepted") {
      transaction.set(customerInfoRef, {
        orderId,
        customerUid: delivery.customerUid,
        driverUid: uid,
        driverName: delivery.driverName,
        status: response,
        driverWhatsAppUrl: delivery.driverWhatsAppUrl || "",
        updatedAt: now
      });
      transaction.set(noticeRef, {
        type: "driver_accepted",
        title: "Your driver accepted",
        message: `${delivery.driverName} accepted the delivery for order ${delivery.orderReference}.`,
        orderId,
        actionLabel: "View order",
        actionUrl: "#account",
        readAt: null,
        createdAt: now
      });
    } else {
      transaction.update(customerInfoRef, { status: response, driverWhatsAppUrl: "", updatedAt: now });
      transaction.set(noticeRef, {
        type: "driver_declined",
        title: "Delivery update",
        message: "The assigned driver could not accept this delivery. The store will arrange the next step.",
        orderId,
        actionLabel: "View order",
        actionUrl: "#account",
        readAt: null,
        createdAt: now
      });
    }
    return { status: response };
  });
}

export async function updateDriverDeliveryStatus(orderId, status, uid) {
  if (!firebaseReady || !auth.currentUser || auth.currentUser.uid !== uid) throw new Error("Sign in as the assigned driver.");
  const labels = new Map([
    ["Preparing Order", ["Driver Accepted"]],
    ["Out for Delivery", ["Driver Accepted", "Preparing Order"]],
    ["Delivered", ["Out for Delivery"]]
  ]);
  if (!labels.has(status)) throw new Error("Choose a valid delivery status.");
  const deliveryRef = doc(db, "deliveries", orderId);
  const infoRef = doc(db, "customerDeliveryInfo", orderId);
  const eventId = crypto.randomUUID();
  return runTransaction(db, async transaction => {
    const deliverySnapshot = await transaction.get(deliveryRef);
    if (!deliverySnapshot.exists()) throw new Error("Delivery was not found.");
    const delivery = deliverySnapshot.data();
    if (delivery.driverUid !== uid || !labels.get(status).includes(delivery.status)) throw new Error("This delivery cannot move to that status.");
    const now = serverTimestamp();
    transaction.update(deliveryRef, { status, updatedAt: now });
    transaction.update(infoRef, { status, updatedAt: now });
    const noticeRef = customerNotificationRef(delivery.customerUid, `delivery-${orderId}-${eventId}`);
    transaction.set(noticeRef, {
      type: "delivery_status",
      title: status,
      message: `Order ${delivery.orderReference}: ${status.toLowerCase()}.`,
      orderId,
      actionLabel: "View order",
      actionUrl: "#account",
      readAt: null,
      createdAt: now
    });
    return { status };
  });
}

export async function markNotificationRead(uid, notificationId, isAnnouncement = false) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error("You can only update notifications in your account.");
  if (isAnnouncement) {
    await setDoc(doc(db, "users", uid, "announcementReads", notificationId), {
      announcementId: notificationId,
      readAt: serverTimestamp()
    }, { merge: true });
  } else {
    await setDoc(doc(db, "users", uid, "notifications", notificationId), { readAt: serverTimestamp() }, { merge: true });
  }
}

export async function publishAnnouncement(announcement, isAdmin) {
  requireAdmin(isAdmin);
  const title = String(announcement.title || "").trim();
  const message = String(announcement.message || "").trim();
  const type = String(announcement.type || "general");
  const actionLabel = String(announcement.actionLabel || "").trim();
  const actionUrl = String(announcement.actionUrl || "").trim();
  if (!title || title.length > 120 || !message || message.length > 2000 || !["general", "promotion", "important"].includes(type)) {
    throw new Error("Enter a title, message, and valid notification type.");
  }
  if (Boolean(actionLabel) !== Boolean(actionUrl) || actionLabel.length > 50 || actionUrl.length > 500) {
    throw new Error("Provide both a short action label and destination, or leave both blank.");
  }
  if (actionUrl && !actionUrl.startsWith("#") && !secureLink(actionUrl, "Notification destination")) {
    throw new Error("Use an internal page such as #shop or a complete HTTPS destination.");
  }
  const ref = doc(collection(db, "announcements"));
  const batch = writeBatch(db);
  batch.set(ref, {
    title, message, type, audience: "all", actionLabel, actionUrl,
    createdBy: auth.currentUser.uid, createdAt: serverTimestamp()
  });
  batch.set(doc(db, "pushEvents", `announcement-${ref.id}`),
    pushEventData("announcement", { announcementId: ref.id }));
  await batch.commit();
  return ref.id;
}

export async function markAllNotificationsRead(uid, notifications, announcements, reads) {
  if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error("You can only update notifications in your account.");
  const readIds = new Set(reads.map(item => item.announcementId || item.id));
  const operations = [
    ...notifications.filter(item => !item.readAt).map(notification => batch => batch.update(
      doc(db, "users", uid, "notifications", notification.id),
      { readAt: serverTimestamp() }
    )),
    ...announcements.filter(item => !readIds.has(item.id)).map(announcement => batch => batch.set(
      doc(db, "users", uid, "announcementReads", announcement.id),
      { announcementId: announcement.id, readAt: serverTimestamp() }
    ))
  ];
  for (let offset = 0; offset < operations.length; offset += 400) {
    const batch = writeBatch(db);
    operations.slice(offset, offset + 400).forEach(operation => operation(batch));
    await batch.commit();
  }
}

export function watchCustomerPreorders(uid, callback, onError) {
  if (!firebaseReady) {
    onError(new Error("Connect Firebase to view pre-orders."));
    return () => {};
  }
  const queryRef = query(collection(db, "preorders"), where("customerUid", "==", uid));
  return onSnapshot(queryRef, snapshot => callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))), onError);
}

export async function updateOrderStatus(orderId, status, isAdmin, { paymentRejected = false, rejectionNote = "" } = {}) {
  requireAdmin(isAdmin);
  const orderRef = doc(db, "orders", orderId);
  const allowed = new Set(["Awaiting payment", "Preparing", "Ready", "Completed", "Cancelled"]);
  if (!allowed.has(status)) throw new Error("Choose a valid order status.");
  const noticeId = `order-status-${orderId}-${status.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists()) throw new Error("Order was not found.");
    const order = snapshot.data();
    const customerNoticeRef = customerNotificationRef(order.customerUid, noticeId);
    const customerNoticeSnapshot = await transaction.get(customerNoticeRef);
    const storedStatus = String(order.status || "");
    const current = ({
      received: "Pending",
      pending: "Pending",
      confirmed: "Confirmed",
      preparing: "Preparing",
      processing: "Preparing",
      ready: "Ready",
      "ready for delivery": "Ready",
      completed: "Completed",
      delivered: "Completed",
      cancelled: "Cancelled"
    })[storedStatus.toLowerCase()] || storedStatus;
    const inventoryCommitted = typeof order.inventoryCommitted === "boolean"
      ? order.inventoryCommitted
      : true;
    const transitions = {
      "Awaiting payment": ["Cancelled"],
      "Payment confirmed": ["Preparing", "Cancelled"],
      Preparing: ["Ready", "Cancelled"],
      Ready: ["Completed", "Cancelled"],
      Pending: ["Preparing", "Cancelled"],
      Confirmed: ["Preparing", "Cancelled"],
      Processing: ["Ready", "Cancelled"],
      "Ready for Delivery": ["Completed", "Cancelled"]
    };
    if (current === status) return;
    if (!transitions[current]?.includes(status)) {
      throw new Error(`Cannot change an order from ${storedStatus} to ${status}.`);
    }
    if (status === "Preparing" && order.paymentStatus !== "Paid") {
      throw new Error("Confirm receipt of payment before preparing this order.");
    }
    if (status === "Cancelled" && order.paymentStatus === "Paid") {
      throw new Error("This order is marked paid. Resolve payment through Wave before cancelling it.");
    }
    const updates = {
      status,
      updatedAt: serverTimestamp(),
      ...(paymentRejected ? {
        paymentStatus: "Rejected",
        paymentRejectionNote: String(rejectionNote || "").trim().slice(0, 500)
      } : {})
    };
    if (status === "Preparing" && !inventoryCommitted && order.preorderReserved !== true) {
      if (order.inventoryReleased === true) {
        throw new Error("This order's inventory was already released and cannot be reserved again.");
      }
      const items = order.products || order.items || [];
      if (!Array.isArray(items) || !items.length || items.length > 20) {
        throw new Error("This legacy order has invalid items and cannot reserve inventory.");
      }
      const quantities = new Map();
      for (const item of items) {
        const productId = String(item?.productId || "");
        const variantId = String(item?.variantId || "");
        const quantity = item?.quantity;
        if (!productId || productId.includes("/") || !variantId || !Number.isInteger(quantity) || quantity < 1) {
          throw new Error("This legacy order has an invalid product, variant, or quantity and cannot reserve inventory.");
        }
        const key = `${productId}\u0000${variantId}`;
        quantities.set(key, (quantities.get(key) || 0) + quantity);
      }
      const productIds = [...new Set(items.map(item => String(item.productId)))];
      const products = await Promise.all(productIds.map(productId => transaction.get(doc(db, "products", productId))));
      const productData = new Map(products.filter(product => product.exists()).map(product => [product.id, product.data()]));
      if (productData.size !== productIds.length) {
        throw new Error("A product in this legacy order is no longer available; review it before processing.");
      }
      for (const [productId, product] of productData) {
        const variants = Array.isArray(product.variants) ? product.variants.map(variant => ({ ...variant })) : [];
        for (const [key, quantity] of quantities) {
          const [itemProductId, variantId] = key.split("\u0000");
          if (itemProductId !== productId) continue;
          const item = items.find(row => String(row.productId) === productId
            && (String(row.variantId) === variantId
              || (row.selectedSize && row.selectedColor
                && variants.some(variant => variant.id === variantId
                  && variant.size === row.selectedSize && variant.color === row.selectedColor))));
          const variant = variants.find(row => row.id === variantId
            || (item?.selectedSize && item?.selectedColor
              && row.size === item.selectedSize && row.color === item.selectedColor));
          if (!variant || !Number.isInteger(Number(variant.stock)) || Number(variant.stock) < quantity) {
            throw new Error(`${product.name || "A product"} no longer has enough stock to process this legacy order.`);
          }
          variant.stock = Number(variant.stock) - quantity;
        }
        transaction.update(doc(db, "products", productId), {
          variants,
          updatedAt: serverTimestamp()
        });
      }
      updates.inventoryCommitted = true;
      updates.inventoryReleased = false;
    }
    if (status === "Cancelled" && order.inventoryReleased !== true
      && (inventoryCommitted || order.preorderReserved === true)) {
      const items = order.products || order.items || [];
      if (!Array.isArray(items) || !items.length || items.length > 20) {
        throw new Error("This order has invalid items and its inventory cannot be safely released.");
      }
      const quantities = new Map();
      for (const item of items) {
        const productId = String(item?.productId || "");
        const variantId = String(item?.variantId || "");
        const quantity = item?.quantity;
        if (!productId || productId.includes("/") || !Number.isInteger(quantity) || quantity < 1
          || (order.preorderReserved !== true && !variantId)) {
          throw new Error("This order has an invalid product, variant, or quantity and its inventory cannot be safely released.");
        }
        const key = order.preorderReserved === true
          ? productId
          : `${productId}\u0000${variantId}`;
        quantities.set(key, (quantities.get(key) || 0) + quantity);
      }
      const productIds = [...new Set(items.map(item => String(item.productId)))];
      const products = await Promise.all(productIds.map(productId => transaction.get(doc(db, "products", productId))));
      const productData = new Map(products.filter(product => product.exists()).map(product => [product.id, product.data()]));
      if (productData.size !== productIds.length) {
        throw new Error("A product in this order no longer exists. Restore its inventory record before cancelling.");
      }
      const productUpdates = [];
      for (const [productId, product] of productData) {
        if (order.preorderReserved === true) {
          const quantity = quantities.get(productId) || 0;
          const reserved = Number(product.preorderReserved || 0);
          if (!Number.isInteger(reserved) || reserved < quantity) {
            throw new Error(`${product.name || "A product"} has an inconsistent pre-order reservation. Reconcile inventory before cancelling.`);
          }
          if (quantity) productUpdates.push([doc(db, "products", productId), {
            preorderReserved: reserved - quantity,
            updatedAt: serverTimestamp()
          }]);
        } else {
          const variants = Array.isArray(product.variants) ? product.variants.map(variant => ({ ...variant })) : [];
          for (const [key, quantity] of quantities) {
            const [itemProductId, variantId] = key.split("\u0000");
            if (itemProductId !== productId) continue;
            const variant = variants.find(row => row.id === variantId);
            if (!variant || !Number.isInteger(Number(variant.stock)) || Number(variant.stock) < 0) {
              throw new Error(`${product.name || "A product"} no longer has the ordered variant. Restore it before cancelling.`);
            }
            variant.stock = Number(variant.stock) + quantity;
          }
          productUpdates.push([doc(db, "products", productId), { variants, updatedAt: serverTimestamp() }]);
        }
      }
      for (const [productRef, update] of productUpdates) transaction.update(productRef, update);
      updates.inventoryCommitted = false;
      updates.preorderReserved = false;
      updates.inventoryReleased = true;
    }
    transaction.update(orderRef, updates);
    const pushEventId = paymentRejected
      ? `payment-rejected-${orderId}`
      : `order-status-${orderId}-${status.toLowerCase().replace(/[^a-z]+/g, "-")}`;
    transaction.set(doc(db, "pushEvents", pushEventId), pushEventData(
      paymentRejected ? "payment-rejected" : "order-status",
      paymentRejected ? { orderId } : { orderId, orderStatus: status }
    ));
    if (!customerNoticeSnapshot.exists()) {
      transaction.set(customerNoticeRef,
        notificationData(paymentRejected ? "payment_rejected" : "order_status",
          paymentRejected ? "Payment not confirmed" : status,
          paymentRejected ? String(rejectionNote || "The payment could not be confirmed.").trim() : `Order ${order.orderNumber || orderId} is now ${status}.`,
          orderId));
    }
  });
}

export async function rejectManualPayment(orderId, rejectionNote, isAdmin) {
  const note = String(rejectionNote || "").trim();
  if (!note || note.length > 500) throw new Error("Add a brief reason before rejecting a payment.");
  await updateOrderStatus(orderId, "Cancelled", isAdmin, { paymentRejected: true, rejectionNote: note });
}

export async function confirmManualPayment(orderId, isAdmin) {
  requireAdmin(isAdmin);
  const orderRef = doc(db, "orders", orderId);
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists()) throw new Error("Order was not found.");
    const order = snapshot.data();
    const storedStatus = String(order.status || "");
    const status = ({
      received: "Pending",
      pending: "Pending",
      confirmed: "Confirmed",
      cancelled: "Cancelled"
    })[storedStatus.toLowerCase()] || storedStatus;
    if (status === "Cancelled") throw new Error("A cancelled order cannot be marked as paid.");
    if (order.paymentStatus === "Paid") throw new Error("Payment has already been confirmed for this order.");
    if (!["Awaiting payment", "Pending", "Confirmed"].includes(status)) {
      throw new Error("Payment can only be confirmed while an order is awaiting payment.");
    }
    transaction.update(orderRef, {
      paymentStatus: "Paid",
      status: "Payment confirmed",
      paymentConfirmedAt: serverTimestamp(),
      paymentConfirmedBy: auth.currentUser.uid,
      updatedAt: serverTimestamp()
    });
    transaction.set(customerNotificationRef(order.customerUid, `payment-confirmed-${orderId}`),
      notificationData("payment_confirmed", "Payment confirmed", `Payment for order ${order.orderNumber || orderId} was confirmed by the Two Twenty team.`, orderId));
    transaction.set(doc(db, "pushEvents", `payment-approved-${orderId}`),
      pushEventData("payment-approved", { orderId }));
  });
  return { success: true, paymentStatus: "Paid" };
}

export async function updatePreorderStatus(preorderId, status, isAdmin) {
  requireAdmin(isAdmin);
  const ref = doc(db, "preorders", preorderId);
  const allowed = new Set(["Confirmed", "Processing", "Ready for Delivery", "Delivered", "Cancelled"]);
  if (!allowed.has(status)) throw new Error("Choose a valid pre-order status.");
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error("Pre-order request was not found.");
    const preorder = snapshot.data();
    const storedStatus = String(preorder.status || "Pending");
    const current = ({
      received: "Pending",
      pending: "Pending",
      confirmed: "Confirmed",
      processing: "Processing",
      "ready for delivery": "Ready for Delivery",
      delivered: "Delivered",
      cancelled: "Cancelled"
    })[storedStatus.toLowerCase()] || storedStatus;
    const transitions = {
      Pending: ["Confirmed", "Cancelled"],
      Confirmed: ["Processing", "Cancelled"],
      Processing: ["Ready for Delivery", "Cancelled"],
      "Ready for Delivery": ["Delivered", "Cancelled"]
    };
    if (!transitions[current]?.includes(status)) throw new Error(`Cannot change a pre-order from ${current} to ${status}.`);
    if (status === "Cancelled") {
      const productId = String(preorder.productId || "");
      const quantity = preorder.quantity;
      if (!productId || productId.includes("/") || !Number.isInteger(quantity) || quantity < 1) {
        throw new Error("This pre-order has invalid product or quantity details. Reconcile its reservation before cancelling.");
      }
      const productRef = doc(db, "products", productId);
      const product = await transaction.get(productRef);
      if (!product.exists()) {
        throw new Error("The reserved product no longer exists. Restore its inventory record before cancelling.");
      }
      const reserved = Number(product.data().preorderReserved || 0);
      if (!Number.isInteger(reserved) || reserved < quantity) {
        throw new Error("The pre-order reservation count is inconsistent. Reconcile inventory before cancelling.");
      }
      transaction.update(productRef, {
        preorderReserved: reserved - quantity,
        updatedAt: serverTimestamp()
      });
    }
    transaction.update(ref, { status, updatedAt: serverTimestamp() });
    transaction.set(doc(db, "pushEvents", `preorder-${preorderId}-${status.toLowerCase().replace(/[^a-z]+/g, "-")}`),
      pushEventData("preorder-status", { preorderId, preorderStatus: status }));
  });
}

export async function saveOrderAmendment(orderId, changes, reason, isAdmin) {
  requireAdmin(isAdmin);
  const phone = changes.customerPhone === undefined ? undefined : String(changes.customerPhone || "").trim();
  if (phone && !isValidGambianPhone(phone)) {
    throw new Error("Choose an approved Gambian mobile network and enter its five-digit subscriber number.");
  }
  const ref = doc(db, "orders", orderId);
  const permitted = ["customerName", "customerEmail", "customerPhone", "deliveryAddress", "customerNote"];
  const cleanChanges = Object.fromEntries(permitted
    .filter(key => changes[key] !== undefined)
    .map(key => [key, String(changes[key] || "").trim()]));
  const cleanReason = String(reason || "").trim();
  if (!cleanReason || cleanReason.length > 500 || !Object.keys(cleanChanges).length) {
    throw new Error("Enter a reason and at least one valid customer detail.");
  }
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error("Order was not found.");
    const order = snapshot.data();
    const previous = Array.isArray(order.amendmentHistory) ? order.amendmentHistory : [];
    const entry = { changes: cleanChanges, reason: cleanReason, createdAt: new Date().toISOString(), createdBy: auth.currentUser.uid };
    transaction.update(ref, {
      ...cleanChanges,
      activeAmendment: { changes: cleanChanges, reason: cleanReason },
      amendmentHistory: [...previous, entry].slice(-30),
      updatedAt: serverTimestamp()
    });
  });
  return { success: true };
}

export async function submitOrder(order, preorder = false) {
  if (!firebaseReady || !auth.currentUser) throw new Error("Sign in and connect Firebase before submitting an order request.");
  const user = auth.currentUser;
  const requestId = String(order.requestId || "");
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(requestId)) throw new Error("The order request could not be identified. Please try again.");
  if (!Array.isArray(order.items) || !order.items.length || order.items.length > 20) throw new Error("An order request must contain between 1 and 20 items.");
  const requestRef = doc(db, "orderRequests", `${user.uid}_${requestId}`);
  const productIds = [...new Set(order.items.map(item => String(item.productId || "")))];
  if (productIds.some(id => !id)) throw new Error("A product in your bag could not be identified.");
  let snapshots;
  try {
    snapshots = await Promise.all(productIds.map(productId => getDoc(doc(db, "products", productId))));
  } catch (error) {
    if (error.code === "permission-denied") {
      throw new Error("A product in your bag is no longer available. Review your selections and try again.");
    }
    throw error;
  }
  const products = new Map(snapshots.filter(snapshot => snapshot.exists()).map(snapshot => [snapshot.id, snapshot.data()]));
  const items = order.items.map(item => {
    const productId = String(item.productId || "");
    const variantId = String(item.variantId || "");
    const quantity = Number(item.quantity);
    const product = products.get(productId);
    const variant = product?.variants?.find(entry => entry.id === variantId);
    if (!product || product.active !== true || !variant || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw new Error("A product or selected size and colour is no longer available. Review your bag and try again.");
    }
    if (preorder) {
      const remaining = Math.max(0, Number(product.preorderLimit || 0) - Number(product.preorderReserved || 0));
      if (product.preorderEnabled !== true || remaining < quantity) throw new Error(`${product.name} is no longer accepting that pre-order quantity.`);
    } else if (Number(variant.stock) < quantity) {
      throw new Error(`${product.name} (${variant.size} / ${variant.color}) no longer has enough stock. Your request was not submitted.`);
    }
    return {
      productId,
      variantId,
      productName: String(product.name || ""),
      size: String(variant.size || ""),
      color: String(variant.color || ""),
      quantity,
      quotedUnitPrice: Number(product.price)
    };
  });
  const customer = order.customer || {};
  const name = String(customer.name || "").trim();
  const phone = String(customer.phone || "").trim();
  if (!name || !phone) throw new Error("Add your name and contact phone number.");
  const request = {
    customerUid: user.uid,
    customerEmail: user.email || "",
    customer: {
      name,
      email: user.email || "",
      phone,
      address: String(customer.address || "").trim(),
      note: String(customer.note || "").trim(),
      deliveryRequired: customer.deliveryRequired === true,
      deliveryZone: String(customer.deliveryZone || "").trim(),
      deliveryZoneId: String(customer.deliveryZoneId || "").trim()
    },
    kind: preorder ? "preorder" : "order",
    requestedPaymentMethod: order.paymentMethod === "Wave" ? "Wave" : "Order request",
    items,
    status: "Request submitted",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  const batch = writeBatch(db);
  batch.set(requestRef, request);
  batch.set(customerNotificationRef(user.uid, `request-submitted-${requestRef.id}`), {
    type: "order_submitted",
    title: preorder ? "Pre-order request submitted" : "Order request submitted",
    message: "Your request is with the Two Twenty team for review. No payment is due yet.",
    requestId: requestRef.id,
    actionLabel: "View request",
    actionUrl: "#account",
    readAt: null,
    createdAt: serverTimestamp()
  });
  try {
    await batch.commit();
  } catch (error) {
    if (error.code === "permission-denied") {
      const existing = await getDoc(requestRef);
      if (existing.exists() && existing.data().customerUid === user.uid) return { requestId: requestRef.id };
    }
    throw error;
  }
  return { requestId: requestRef.id };
}

export async function updateOrderRequestStatus(requestId, status, note, isAdmin) {
  requireAdmin(isAdmin);
  if (!["Under review", "Rejected"].includes(status)) throw new Error("Choose a valid request status.");
  const ref = doc(db, "orderRequests", requestId);
  const cleanNote = String(note || "").trim();
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error("Order request was not found.");
    const request = snapshot.data();
    if (!["Request submitted", "Under review"].includes(request.status)) {
      throw new Error("This request has already been accepted or rejected and cannot be changed.");
    }
    if (status === "Rejected" && !cleanNote) throw new Error("Add a short reason before rejecting this request.");
    transaction.update(ref, {
      status,
      statusNote: cleanNote,
      reviewedBy: auth.currentUser.uid,
      updatedAt: serverTimestamp()
    });
    transaction.set(customerNotificationRef(request.customerUid, `request-${status.toLowerCase().replace(/\s+/g, "-")}-${requestId}`), {
      type: "order_status",
      title: status === "Rejected" ? "Request not accepted" : "Request under review",
      message: cleanNote || (status === "Rejected" ? "Your request was not accepted." : "The team is reviewing your request."),
      requestId,
      actionLabel: "View request",
      actionUrl: "#account",
      readAt: null,
      createdAt: serverTimestamp()
    });
    transaction.set(doc(db, "pushEvents", `order-request-${requestId}-${status.toLowerCase().replace(/\s+/g, "-")}`),
      pushEventData("order-request-status", { requestId, requestStatus: status }));
  });
}

export async function acceptOrderRequest(requestId, { priceAgreement = false, resolutionNote = "" } = {}, isAdmin) {
  requireAdmin(isAdmin);
  const requestRef = doc(db, "orderRequests", requestId);
  const orderRef = doc(db, "orders", `spark_${requestId}`);
  const cleanResolutionNote = String(resolutionNote || "").trim();
  return runTransaction(db, async transaction => {
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists()) throw new Error("Order request was not found.");
    const request = requestSnapshot.data();
    if (!["Request submitted", "Under review"].includes(request.status)) {
      throw new Error("This request has already been accepted or rejected.");
    }
    if (!Array.isArray(request.items) || !request.items.length || request.items.length > 20
      || request.items.some(item => !item || typeof item !== "object" || Array.isArray(item)
        || typeof item.productId !== "string" || !item.productId.trim() || item.productId.length > 150
        || typeof item.variantId !== "string" || !item.variantId.trim() || item.variantId.length > 150
        || typeof item.productName !== "string" || item.productName.length > 180
        || typeof item.size !== "string" || item.size.length > 40
        || typeof item.color !== "string" || item.color.length > 60
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 20
        || typeof item.quotedUnitPrice !== "number" || !Number.isFinite(item.quotedUnitPrice) || item.quotedUnitPrice < 0)) {
      throw new Error("This request has invalid items and cannot be accepted.");
    }
    const productIds = [...new Set(request.items.map(item => String(item.productId || "")))];
    if (productIds.some(id => !id)) throw new Error("A requested product could not be identified.");
    const productRefs = productIds.map(productId => doc(db, "products", productId));
    const productSnapshots = await Promise.all(productRefs.map(ref => transaction.get(ref)));
    const productById = new Map(productSnapshots.filter(snapshot => snapshot.exists()).map(snapshot => [snapshot.id, {
      ref: snapshot.ref,
      data: snapshot.data()
    }]));
    const paymentLinkRefs = productIds.map(productId => doc(db, "productPaymentLinks", productId));
    const paymentLinkSnapshots = await Promise.all(paymentLinkRefs.map(ref => transaction.get(ref)));
    const paymentLinks = new Map(paymentLinkSnapshots.filter(snapshot => snapshot.exists()).map(snapshot => [snapshot.id, snapshot.data()]));
    const settingsRef = doc(db, "settings", "store");
    const settingsSnapshot = await transaction.get(settingsRef);
    const settings = settingsSnapshot.exists() ? settingsSnapshot.data() : {};
    const preorder = request.kind === "preorder";
    const aggregates = new Map();
    let subtotal = 0;
    let priceChanged = false;
    const lines = request.items.map(item => {
      const productId = String(item.productId || "");
      const variantId = String(item.variantId || "");
      const quantity = Number(item.quantity);
      const entry = productById.get(productId);
      const product = entry?.data;
      if (!product || product.active !== true) throw new Error(`${item.productName || "A requested product"} is unavailable. Resolve this with the customer before accepting.`);
      if (product.wavePaymentUrl !== null) {
        throw new Error(`${product.name} still has a public legacy Wave-link field. Migrate it from the admin Products tab before accepting requests.`);
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new Error("A requested quantity is invalid.");
      const variant = Array.isArray(product.variants) ? product.variants.find(row => row.id === variantId) : null;
      if (!variant) throw new Error(`${product.name} no longer offers the requested size and colour. Ask the customer to submit a new request with an available variant.`);
      if (item.size !== String(variant.size || "") || item.color !== String(variant.color || "")) {
        throw new Error(`${product.name} no longer matches the requested size and colour. Ask the customer to review the variant and submit a new request.`);
      }
      const price = Number(product.price);
      if (!Number.isFinite(price) || price < 0) throw new Error(`${product.name} has an invalid current price.`);
      const paymentLink = paymentLinks.get(productId);
      if (paymentLink?.migrationStatus === "needs_review") {
        throw new Error(`${product.name} has two preserved Wave links that need admin review before accepting this request.`);
      }
      if (Number(item.quotedUnitPrice) !== price) priceChanged = true;
      const key = `${productId}\u0000${variantId}`;
      aggregates.set(key, (aggregates.get(key) || 0) + quantity);
      subtotal += price * quantity;
      return {
        productId,
        productName: String(product.name || ""),
        variantId,
        selectedSize: String(variant.size || ""),
        selectedColor: String(variant.color || ""),
        quantity,
        productPrice: price,
        wavePaymentUrl: paymentLink ? secureLink(paymentLink.wavePaymentUrl, "Wave payment") : ""
      };
    });
    if (!priceAgreement || cleanResolutionNote.length < 5) {
      throw new Error("Contact the customer, confirm the current item prices and delivery fee, and record their agreement before accepting the request.");
    }
    for (const [key, quantity] of aggregates) {
      const [productId, variantId] = key.split("\u0000");
      const entry = productById.get(productId);
      const product = entry.data;
      if (preorder) {
        const remaining = Number(product.preorderLimit || 0) - Number(product.preorderReserved || 0);
        if (product.preorderEnabled !== true || remaining < quantity) {
          throw new Error(`${product.name} cannot reserve the requested pre-order quantity. Resolve availability before accepting.`);
        }
      } else {
        const variant = product.variants.find(row => row.id === variantId);
        if (!Number.isInteger(Number(variant.stock)) || Number(variant.stock) < quantity) {
          throw new Error(`${product.name} (${variant.size} / ${variant.color}) does not have enough current stock. Resolve availability before accepting.`);
        }
      }
    }
    const customer = request.customer || {};
    let deliveryFee = 0;
    let deliveryPaymentUrl = "";
    if (customer.deliveryRequired === true) {
      const delivery = settings.deliverySettings || {};
      const zones = Array.isArray(delivery.zones) ? delivery.zones : [];
      if (zones.length) {
        const zone = zones.find(item => customer.deliveryZoneId
          ? item.id === customer.deliveryZoneId
          : String(item.name || "").trim().toLowerCase() === String(customer.deliveryZone || "").trim().toLowerCase());
        if (!zone || !Number.isFinite(Number(zone.fee)) || Number(zone.fee) < 0) {
          throw new Error("The selected delivery area or fee is no longer valid. Resolve it before accepting.");
        }
        deliveryFee = Number(zone.fee);
        if (zone.id) {
          const deliveryPaymentSnapshot = await transaction.get(doc(db, "deliveryPaymentLinks", String(zone.id)));
          deliveryPaymentUrl = deliveryPaymentSnapshot.exists()
            ? wavePaymentLink(deliveryPaymentSnapshot.data().wavePaymentUrl)
            : "";
          if (!deliveryPaymentUrl && request.requestedPaymentMethod === "Wave") {
            throw new Error("The selected delivery location no longer has a Wave payment link. Update its delivery settings before accepting.");
          }
        }
      } else if (delivery.deliveryFee !== null && delivery.deliveryFee !== undefined && Number.isFinite(Number(delivery.deliveryFee)) && Number(delivery.deliveryFee) >= 0) {
        deliveryFee = Number(delivery.deliveryFee);
      } else {
        throw new Error("A delivery fee is not configured. Set one or contact the customer about pickup before accepting.");
      }
    }
    const existingOrder = await transaction.get(orderRef);
    if (existingOrder.exists()) throw new Error("An order already exists for this request. Refresh the dashboard before continuing.");
    const now = serverTimestamp();
    for (const [productId, entry] of productById) {
      const product = entry.data;
      if (preorder) {
        const addQuantity = [...aggregates].filter(([key]) => key.startsWith(`${productId}\u0000`)).reduce((sum, [, quantity]) => sum + quantity, 0);
        if (addQuantity) transaction.update(entry.ref, {
          preorderReserved: Number(product.preorderReserved || 0) + addQuantity,
          updatedAt: now
        });
      } else {
        const variants = product.variants.map(variant => {
          const quantity = aggregates.get(`${productId}\u0000${variant.id}`) || 0;
          return quantity ? { ...variant, stock: Number(variant.stock) - quantity } : variant;
        });
        transaction.update(entry.ref, { variants, updatedAt: now });
      }
    }
    const orderNumber = `220-${requestId.slice(-8).toUpperCase()}`;
    transaction.set(orderRef, {
      orderId: orderRef.id,
      orderNumber,
      sourceRequestId: requestId,
      orderType: preorder ? "preorder" : "standard",
      customerUid: request.customerUid,
      customerName: String(customer.name || ""),
      customerEmail: String(request.customerEmail || customer.email || ""),
      customerPhone: String(customer.phone || ""),
      customer,
      products: lines,
      subtotal: Math.round(subtotal * 100) / 100,
      deliveryRequired: customer.deliveryRequired === true,
      deliveryMethod: customer.deliveryRequired === true ? "Delivery" : "Pickup",
      deliveryZone: String(customer.deliveryZone || ""),
      deliveryZoneId: String(customer.deliveryZoneId || ""),
      deliveryAddress: String(customer.address || ""),
      deliveryFee: Math.round(deliveryFee * 100) / 100,
      deliveryPaymentUrl,
      total: Math.round((subtotal + deliveryFee) * 100) / 100,
      currency: "GMD",
      paymentMethod: lines.every(line => Boolean(line.wavePaymentUrl)) ? "Wave Link" : "Manual arrangement",
      paymentStatus: "Pending",
      status: "Awaiting payment",
      inventoryCommitted: !preorder,
      preorderReserved: preorder,
      inventoryReleased: false,
      priceResolutionNote: cleanResolutionNote,
      paymentInstructions: lines.some(line => !line.wavePaymentUrl)
        ? "Use the product-specific Wave links shown below when available. Contact the store for any item without a link."
        : customer.deliveryRequired
          ? "Pay the product link once per unit, then pay the selected delivery location link once. The team manually confirms each payment."
          : "Pay each product link once per unit. The team manually confirms payment.",
      createdAt: now,
      updatedAt: now
    });
    transaction.update(requestRef, {
      status: "Accepted",
      statusNote: priceChanged ? cleanResolutionNote : "",
      acceptedOrderId: orderRef.id,
      acceptedAt: now,
      updatedAt: now
    });
    transaction.set(customerNotificationRef(request.customerUid, `order-accepted-${orderRef.id}`),
      notificationData(
        "order_accepted",
        "Order accepted — payment pending",
        `Order ${orderNumber} was accepted. Payment remains unconfirmed until the team checks Wave Business.`,
        orderRef.id,
        now
      ));
    transaction.set(doc(db, "pushEvents", `order-confirmed-${orderRef.id}`),
      pushEventData("order-confirmed", { orderId: orderRef.id }, now));
    return { orderId: orderRef.id, orderNumber };
  });
}
