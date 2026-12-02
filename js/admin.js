import { collection, deleteDoc, doc, getDoc, getDocsFromServer, onSnapshot, query, runTransaction, serverTimestamp, setDoc, where, writeBatch } from "firebase/firestore";
import { auth, db, firebaseReady } from "./firebase.ts";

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
  const rawLink = typeof value === "string" ? value : String(value ?? "");
  const link = rawLink.trim();
  if (!link) return "";
  if (rawLink.length > 2048) throw new Error("Wave Payment Link must be 2048 characters or fewer.");
  let url;
  try { url = new URL(link); }
  catch { throw new Error("Wave Payment Link must be a complete HTTPS URL."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("Wave Payment Link must be a complete HTTPS URL without credentials.");
  }
  return rawLink;
};

const publicWaveLinkState = product => ({
  present: Object.prototype.hasOwnProperty.call(product, "wavePaymentUrl"),
  value: Object.prototype.hasOwnProperty.call(product, "wavePaymentUrl") ? product.wavePaymentUrl : null
});

const privateWaveLinkState = link => link ? ({
  exists: true,
  productIdPresent: Object.prototype.hasOwnProperty.call(link, "productId"),
  productId: Object.prototype.hasOwnProperty.call(link, "productId") ? link.productId : null,
  wavePaymentUrlPresent: Object.prototype.hasOwnProperty.call(link, "wavePaymentUrl"),
  wavePaymentUrl: Object.prototype.hasOwnProperty.call(link, "wavePaymentUrl") ? link.wavePaymentUrl : null,
  preservedWavePaymentUrlsPresent: Object.prototype.hasOwnProperty.call(link, "preservedWavePaymentUrls"),
  preservedWavePaymentUrls: Object.prototype.hasOwnProperty.call(link, "preservedWavePaymentUrls") ? link.preservedWavePaymentUrls : null,
  migrationStatusPresent: Object.prototype.hasOwnProperty.call(link, "migrationStatus"),
  migrationStatus: Object.prototype.hasOwnProperty.call(link, "migrationStatus") ? link.migrationStatus : null
}) : ({ exists: false });

export function wavePaymentSnapshotFingerprint(products, paymentLinks) {
  const privateLinksById = new Map(paymentLinks.map(link => [link.id, link]));
  return JSON.stringify({
    products: products.map(product => ({
      id: product.id,
      publicLink: publicWaveLinkState(product),
      privateLink: privateWaveLinkState(privateLinksById.get(product.id))
    })).sort((a, b) => a.id.localeCompare(b.id)),
    orphanLinks: paymentLinks
      .filter(link => !products.some(product => product.id === link.id))
      .map(link => ({ id: link.id, state: privateWaveLinkState(link) }))
      .sort((a, b) => a.id.localeCompare(b.id))
  });
}

export async function getWavePaymentSnapshot(isAdmin) {
  requireAdmin(isAdmin);
  const [productsSnapshot, paymentLinksSnapshot] = await Promise.all([
    getDocsFromServer(collection(db, "products")),
    getDocsFromServer(collection(db, "productPaymentLinks"))
  ]);
  const products = productsSnapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const paymentLinks = paymentLinksSnapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    products,
    paymentLinks,
    fingerprint: wavePaymentSnapshotFingerprint(products, paymentLinks)
  };
}

export function buildWavePaymentBackup({ products, paymentLinks }) {
  const privateLinksById = new Map(paymentLinks.map(link => [link.id, link]));
  const productIds = new Set(products.map(product => product.id));
  const serializeLink = link => link ? {
    documentId: link.id,
    productId: Object.prototype.hasOwnProperty.call(link, "productId") ? link.productId : null,
    wavePaymentUrlPresent: Object.prototype.hasOwnProperty.call(link, "wavePaymentUrl"),
    wavePaymentUrl: Object.prototype.hasOwnProperty.call(link, "wavePaymentUrl") ? link.wavePaymentUrl : null,
    preservedWavePaymentUrlsPresent: Object.prototype.hasOwnProperty.call(link, "preservedWavePaymentUrls"),
    preservedWavePaymentUrls: Object.prototype.hasOwnProperty.call(link, "preservedWavePaymentUrls") ? link.preservedWavePaymentUrls : null,
    migrationStatus: Object.prototype.hasOwnProperty.call(link, "migrationStatus") ? link.migrationStatus : null
  } : null;
  return {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    products: products.map(product => ({
      productId: product.id,
      productName: product.name ?? "",
      publicWavePaymentUrlPresent: Object.prototype.hasOwnProperty.call(product, "wavePaymentUrl"),
      publicWavePaymentUrl: Object.prototype.hasOwnProperty.call(product, "wavePaymentUrl") ? product.wavePaymentUrl : null,
      privatePaymentLink: serializeLink(privateLinksById.get(product.id))
    })),
    orphanPrivatePaymentLinks: paymentLinks
      .filter(link => !productIds.has(link.id))
      .map(serializeLink)
  };
}

export function verifyWavePaymentBackup(backup, snapshot) {
  const productsById = new Map(snapshot.products.map(product => [product.id, product]));
  const linksById = new Map(snapshot.paymentLinks.map(link => [link.id, link]));
  const issues = [];
  const verifyLinks = (record, link, label) => {
    if (!record) return;
    const requiredUrls = [
      record.publicWavePaymentUrl,
      record.privatePaymentLink?.wavePaymentUrlPresent ? record.privatePaymentLink.wavePaymentUrl : null,
      ...(Array.isArray(record.privatePaymentLink?.preservedWavePaymentUrls) ? record.privatePaymentLink.preservedWavePaymentUrls : [])
    ].filter(url => typeof url === "string" && url.trim());
    if ((record.privatePaymentLink || requiredUrls.length) && !link) {
      issues.push({ productId: record.productId || record.documentId, error: `${label} private link record is missing.` });
      return;
    }
    const retainedUrls = [
      link?.wavePaymentUrl,
      ...(Array.isArray(link?.preservedWavePaymentUrls) ? link.preservedWavePaymentUrls : [])
    ];
    for (const url of new Set(requiredUrls)) {
      if (!retainedUrls.includes(url)) issues.push({ productId: record.productId || record.documentId, error: `${label} link value was not found in the private record.` });
    }
  };
  for (const record of backup.products) {
    const product = productsById.get(record.productId);
    if (!product) {
      issues.push({ productId: record.productId, error: "Product no longer exists." });
      continue;
    }
    if (product.wavePaymentUrl !== null) {
      issues.push({ productId: record.productId, error: "Public Wave-link field is not null." });
    }
    const privateLink = linksById.get(record.productId);
    if (privateLink && privateLink.productId !== record.productId) {
      issues.push({ productId: record.productId, error: "Private link record has a mismatched product ID." });
    }
    verifyLinks(record, privateLink, "Product");
  }
  for (const record of backup.orphanPrivatePaymentLinks) {
    verifyLinks({ documentId: record.documentId, privatePaymentLink: record }, linksById.get(record.documentId), "Orphan");
  }
  return issues;
}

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
  await setDoc(doc(db, "settings", "store"), {
    deliverySettings: {
      deliveryWhatsAppNumber: phone,
      deliveryFee,
      instructions: String(settings.deliveryInstructions || "").trim(),
      zones
    },
    updatedAt: serverTimestamp()
  }, { merge: true });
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

export async function migrateLegacyWavePaymentLinks(snapshot, isAdmin) {
  requireAdmin(isAdmin);
  const paymentLinksById = new Map(snapshot.paymentLinks.map(link => [link.id, link]));
  const report = { migrated: 0, skipped: 0, normalized: 0, failed: [], conflicting: [] };
  for (const product of snapshot.products) {
    const productId = String(product.id || "");
    const productName = String(product.name || productId);
    if (!productId || productId.includes("/")) {
      report.failed.push({ productId, productName, error: "Invalid product ID." });
      continue;
    }
    const expectedProductLink = publicWaveLinkState(product);
    const expectedPrivateLink = privateWaveLinkState(paymentLinksById.get(productId));
    let legacyUrl = "";
    let preparation = "";
    try {
      preparation = await runTransaction(db, async transaction => {
        const productRef = doc(db, "products", productId);
        const linkRef = doc(db, "productPaymentLinks", productId);
        const [productSnapshot, linkSnapshot] = await Promise.all([
          transaction.get(productRef),
          transaction.get(linkRef)
        ]);
        if (!productSnapshot.exists()) return "missing";
        const productData = productSnapshot.data();
        if (JSON.stringify(publicWaveLinkState(productData)) !== JSON.stringify(expectedProductLink)) return "changed";
        const existingLinkData = linkSnapshot.exists() ? linkSnapshot.data() : null;
        if (JSON.stringify(privateWaveLinkState(existingLinkData)) !== JSON.stringify(expectedPrivateLink)) return "changed";
        const currentValue = expectedProductLink.value;
        if (currentValue !== null && currentValue !== undefined && typeof currentValue !== "string") {
          throw new Error("The legacy Wave URL is not text.");
        }
        legacyUrl = wavePaymentLink(currentValue);
        if (!legacyUrl) return expectedProductLink.present && currentValue === null ? "already-normalized" : "no-url";

        if (existingLinkData) {
          if (existingLinkData.productId !== productId) throw new Error("The private link record has a mismatched product ID.");
          if (existingLinkData.wavePaymentUrl !== null
            && existingLinkData.wavePaymentUrl !== undefined
            && typeof existingLinkData.wavePaymentUrl !== "string") {
            throw new Error("The existing private Wave URL is not text.");
          }
          const existingUrl = wavePaymentLink(existingLinkData.wavePaymentUrl);
          if (Object.prototype.hasOwnProperty.call(existingLinkData, "preservedWavePaymentUrls")
            && !Array.isArray(existingLinkData.preservedWavePaymentUrls)) {
            throw new Error("The existing preserved Wave links are malformed; they were left unchanged for manual review.");
          }
          const archivedUrls = existingLinkData.preservedWavePaymentUrls || [];
          if (archivedUrls.some(url => typeof url !== "string")) {
            throw new Error("A preserved Wave link is not text; it was left unchanged for manual review.");
          }
          for (const archivedUrl of archivedUrls) {
            if (archivedUrl.trim()) wavePaymentLink(archivedUrl);
          }
          if (legacyUrl !== existingUrl && existingUrl) {
            const preservedWavePaymentUrls = [...new Set([...archivedUrls, legacyUrl])]
              .filter(url => url !== existingUrl);
            if (preservedWavePaymentUrls.length > 20) throw new Error("The product has more than 20 preserved links.");
            transaction.update(linkRef, {
              preservedWavePaymentUrls,
              migrationStatus: "needs_review",
              updatedAt: serverTimestamp()
            });
            return "conflict";
          }
          if (existingUrl !== legacyUrl || !existingLinkData.migrationStatus) {
            transaction.set(linkRef, {
              productId,
              wavePaymentUrl: existingUrl || legacyUrl,
              ...(archivedUrls.length ? { preservedWavePaymentUrls: archivedUrls } : {}),
              migrationStatus: existingLinkData.migrationStatus === "needs_review" || archivedUrls.length ? "needs_review" : "active",
              updatedAt: serverTimestamp()
            }, { merge: true });
          }
          return "matched";
        }
        transaction.set(linkRef, {
          productId,
          wavePaymentUrl: legacyUrl,
          migrationStatus: "active",
          updatedAt: serverTimestamp()
        });
        return "copied";
      });
      if (preparation === "missing") {
        report.failed.push({ productId, productName, error: "Product no longer exists." });
        continue;
      }
      if (preparation === "changed") {
        report.failed.push({ productId, productName, error: "Product or private link changed since the backup. Create a fresh backup and retry." });
        continue;
      }
      if (preparation === "already-normalized") {
        report.skipped += 1;
        continue;
      }
      if (preparation === "conflict") {
        report.conflicting.push({ productId, productName });
      }

      const verification = await runTransaction(db, async transaction => {
        const productRef = doc(db, "products", productId);
        const linkRef = doc(db, "productPaymentLinks", productId);
        const [productSnapshot, linkSnapshot] = await Promise.all([
          transaction.get(productRef),
          transaction.get(linkRef)
        ]);
        if (!productSnapshot.exists()) return "missing";
        const productData = productSnapshot.data();
        if (JSON.stringify(publicWaveLinkState(productData)) !== JSON.stringify(expectedProductLink)) return "changed";
        if (legacyUrl) {
          if (!linkSnapshot.exists()) return "private-copy-missing";
          const linkData = linkSnapshot.data();
          if (linkData.productId !== productId) return "private-copy-mismatched";
          const privateUrl = wavePaymentLink(linkData.wavePaymentUrl);
          const preservedUrls = Array.isArray(linkData.preservedWavePaymentUrls)
            ? linkData.preservedWavePaymentUrls.map(url => wavePaymentLink(url)).filter(Boolean)
            : [];
          if (privateUrl !== legacyUrl && !preservedUrls.includes(legacyUrl)) return "private-copy-unverified";
          if (preparation === "conflict" && linkData.migrationStatus !== "needs_review") return "conflict-not-marked";
        }
        if (productData.wavePaymentUrl === null) return "already-normalized";
        transaction.update(productRef, { wavePaymentUrl: null, updatedAt: serverTimestamp() });
        return legacyUrl ? "migrated" : "normalized";
      });
      if (verification === "migrated" || verification === "already-normalized") {
        if (legacyUrl && preparation !== "conflict") report.migrated += 1;
        else if (!legacyUrl) report.normalized += 1;
      } else if (verification === "normalized") {
        report.normalized += 1;
      } else {
        report.failed.push({
          productId,
          productName,
          error: `Private-copy verification failed (${verification}); the public field was left unchanged.`
        });
      }
    } catch (error) {
      report.failed.push({
        productId,
        productName,
        error: String(error?.message || error)
      });
    }
  }
  return report;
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
  const orderRef = doc(db, "orders", orderId);
  const allowed = new Set(["Awaiting payment", "Preparing", "Ready", "Completed", "Cancelled"]);
  if (!allowed.has(status)) throw new Error("Choose a valid order status.");
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists()) throw new Error("Order was not found.");
    const order = snapshot.data();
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
    const updates = { status, updatedAt: serverTimestamp() };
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
  });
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
  });
}

export async function saveOrderAmendment(orderId, changes, reason, isAdmin) {
  requireAdmin(isAdmin);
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
    if (!product || product.active !== true || !variant || !Number.isInteger(quantity) || quantity < 1) {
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
      deliveryZone: String(customer.deliveryZone || "").trim()
    },
    kind: preorder ? "preorder" : "order",
    items,
    status: "Request submitted",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  try {
    await setDoc(requestRef, request);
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
        || !Number.isInteger(item.quantity) || item.quantity < 1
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
      if (!Number.isInteger(quantity) || quantity < 1) throw new Error("A requested quantity is invalid.");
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
    if (customer.deliveryRequired === true) {
      const delivery = settings.deliverySettings || {};
      const zones = Array.isArray(delivery.zones) ? delivery.zones : [];
      if (zones.length) {
        const zone = zones.find(item => String(item.name || "").trim().toLowerCase() === String(customer.deliveryZone || "").trim().toLowerCase());
        if (!zone || !Number.isFinite(Number(zone.fee)) || Number(zone.fee) < 0) {
          throw new Error("The selected delivery area or fee is no longer valid. Resolve it before accepting.");
        }
        deliveryFee = Number(zone.fee);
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
      deliveryAddress: String(customer.address || ""),
      deliveryFee: Math.round(deliveryFee * 100) / 100,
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
        : "Use the Wave link shown for each product. Links may require separate payments; confirm each amount in Wave.",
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
    return { orderId: orderRef.id, orderNumber };
  });
}
