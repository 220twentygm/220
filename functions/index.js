const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { randomUUID } = require("node:crypto");

if (getApps().length === 0) initializeApp();
const db = getFirestore();

const ORDER_STATES = ["Pending", "Confirmed", "Processing", "Ready for Delivery", "Delivered", "Cancelled"];
const STATUS_TRANSITIONS = {
  Pending: ["Confirmed", "Cancelled"],
  Confirmed: ["Processing", "Cancelled"],
  Processing: ["Ready for Delivery", "Cancelled"],
  "Ready for Delivery": ["Delivered", "Cancelled"],
  Delivered: [],
  Cancelled: []
};
const LEGACY_STATUS = {
  received: "Pending",
  pending: "Pending",
  confirmed: "Confirmed",
  preparing: "Processing",
  processing: "Processing",
  ready: "Ready for Delivery",
  "ready for delivery": "Ready for Delivery",
  completed: "Delivered",
  delivered: "Delivered",
  cancelled: "Cancelled"
};

function normalizeStatus(status) {
  return ORDER_STATES.includes(status) ? status : LEGACY_STATUS[String(status || "").toLowerCase()] || status;
}

function requireUser(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in before submitting an order.");
  return request.auth.uid;
}

function requireVerifiedUser(request) {
  const uid = requireUser(request);
  if (request.auth.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "Verify your email address before submitting an order. Open the verification link we sent, then try again.");
  }
  return uid;
}

async function requireAdmin(uid) {
  const admin = await db.doc(`admins/${uid}`).get();
  if (!admin.exists || admin.data().role !== "admin") {
    throw new HttpsError("permission-denied", "Verified administrator access is required.");
  }
}

function validateCustomer(customer) {
  const deliveryRequired = customer?.deliveryRequired !== false;
  const result = {
    name: String(customer?.name || "").trim().slice(0, 120),
    email: String(customer?.email || "").trim().slice(0, 254),
    phone: String(customer?.phone || "").trim().slice(0, 50),
    address: String(customer?.address || "").trim().slice(0, 1000),
    note: String(customer?.note || "").trim().slice(0, 1000),
    deliveryRequired,
    deliveryMethod: deliveryRequired ? "Delivery" : "Pickup",
    deliveryZone: deliveryRequired ? String(customer?.deliveryZone || "").trim().slice(0, 120) : ""
  };
  if (result.name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email) || (deliveryRequired && result.address.length < 5)) {
    throw new HttpsError("invalid-argument", "Provide a valid name, email, and delivery address when delivery is selected.");
  }
  return result;
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 40) {
    throw new HttpsError("invalid-argument", "An order must contain between 1 and 40 lines.");
  }
  const unique = new Set();
  return items.map(item => {
    const productId = String(item?.productId || "");
    const variantId = String(item?.variantId || "");
    const quantity = Number(item?.quantity);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(productId) || !/^[A-Za-z0-9_-]{1,150}$/.test(variantId)
      || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw new HttpsError("invalid-argument", "An order contains an invalid product, variant or quantity.");
    }
    const key = `${productId}:${variantId}`;
    if (unique.has(key)) throw new HttpsError("invalid-argument", "Combine duplicate product variants into one quantity.");
    unique.add(key);
    return { productId, variantId, quantity };
  });
}

function isHttpsLink(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  }
  catch { return false; }
}

exports.createOrder = onCall(async request => {
  const uid = requireVerifiedUser(request);
  const customer = validateCustomer(request.data?.customer);
  const requested = validateItems(request.data?.items);
  const requestId = String(request.data?.requestId || "");
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(requestId)) {
    throw new HttpsError("invalid-argument", "A valid order submission ID is required.");
  }
  const paymentMethod = String(request.data?.paymentMethod || "").trim();
  if (!paymentMethod || paymentMethod.length > 100) {
    throw new HttpsError("invalid-argument", "Choose one of the store's configured payment methods.");
  }
  const orderRef = db.doc(`orders/${uid}_${requestId}`);
  const result = await db.runTransaction(async transaction => {
    const existingOrder = await transaction.get(orderRef);
    if (existingOrder.exists) {
      if (existingOrder.data().customerUid !== uid) {
        throw new HttpsError("already-exists", "That order submission ID has already been used.");
      }
      const existing = existingOrder.data();
      return { orderId: existing.orderId, orderNumber: existing.orderNumber, subtotal: existing.subtotal, deliveryFee: existing.deliveryFee, total: existing.total, currency: existing.currency || "GMD" };
    }
    const settingsSnapshot = await transaction.get(db.doc("settings/store"));
    const settings = settingsSnapshot.exists ? settingsSnapshot.data() : {};
    const paymentMethods = Array.isArray(settings.availablePaymentMethods) ? settings.availablePaymentMethods : [];
    if (!paymentMethods.includes(paymentMethod)) {
      throw new HttpsError("failed-precondition", "That payment method is no longer available. Refresh checkout and choose a configured method.");
    }
    const paymentLinks = settings.socialLinks || {};
    if (paymentMethod === "WhatsApp" && !isHttpsLink(paymentLinks.whatsappUrl)) {
      throw new HttpsError("failed-precondition", "WhatsApp payment is not available until the store adds its account link.");
    }
    if (paymentMethod === "Wave" && !isHttpsLink(paymentLinks.wavePaymentUrl)) {
      throw new HttpsError("failed-precondition", "Wave payment is not available until the store adds its payment link.");
    }
    const deliveryZones = Array.isArray(settings.deliverySettings?.zones) ? settings.deliverySettings.zones : [];
    let deliveryFee;
    if (!customer.deliveryRequired) {
      deliveryFee = 0;
    } else if (deliveryZones.length) {
      const zone = deliveryZones.find(item => String(item.name || "").trim().toLowerCase() === customer.deliveryZone.toLowerCase());
      if (!zone) throw new HttpsError("failed-precondition", "Choose a delivery area configured by the store.");
      deliveryFee = zone.fee == null ? null : Number(zone.fee);
    } else {
      const configuredFee = settings.deliverySettings?.deliveryFee;
      deliveryFee = configuredFee == null ? null : Number(configuredFee);
    }
    if ((customer.deliveryRequired && deliveryZones.length && deliveryFee === null)
      || (deliveryFee !== null && (!Number.isFinite(deliveryFee) || deliveryFee < 0))) {
      throw new HttpsError("failed-precondition", "The store delivery fee is invalid. Contact the store administrator.");
    }
    const refs = requested.map(item => db.doc(`products/${item.productId}`));
    const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
    let total = 0;
    const lineItems = [];
    const updatedProducts = new Map();
    for (let index = 0; index < requested.length; index += 1) {
      const requestLine = requested[index];
      const snapshot = snapshots[index];
      if (!snapshot.exists) throw new HttpsError("failed-precondition", "A product in your bag is no longer available.");
      const product = snapshot.data();
      if (product.active !== true) throw new HttpsError("failed-precondition", `${product.name || "A product"} is unavailable.`);
      if (product.preorderEnabled === true) throw new HttpsError("failed-precondition", `${product.name || "A product"} is accepting pre-order requests only.`);
      const currentProduct = updatedProducts.get(snapshot.id) || { ...product, variants: Array.isArray(product.variants) ? product.variants.map(item => ({ ...item })) : [] };
      const variants = currentProduct.variants;
      const variant = variants.find(item => item.id === requestLine.variantId);
      if (!variant || !Number.isInteger(Number(variant.stock)) || Number(variant.stock) < requestLine.quantity) {
        throw new HttpsError("failed-precondition", `${product.name || "A product"} does not have enough stock for the selected size and colour.`);
      }
      const price = Number(product.price);
      if (!Number.isFinite(price) || price < 0) throw new HttpsError("failed-precondition", "A product has an invalid price.");
      total += price * requestLine.quantity;
      lineItems.push({
        productId: snapshot.id,
        productName: String(product.name || "").slice(0, 180),
        variantId: variant.id,
        selectedSize: String(variant.size || "").slice(0, 40),
        selectedColor: String(variant.color || "").slice(0, 60),
        quantity: requestLine.quantity,
        productPrice: price,
        lineTotal: Math.round(price * requestLine.quantity * 100) / 100,
        imagePath: String(product.images?.[0] || "").slice(0, 300)
      });
    }
    const orderNumber = `220-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    const subtotal = Math.round(total * 100) / 100;
    const orderTotal = deliveryFee === null ? null : Math.round((total + deliveryFee) * 100) / 100;
    transaction.set(orderRef, {
      orderId: orderRef.id,
      orderNumber,
      customerUid: uid,
      customerName: customer.name,
      customerEmail: customer.email,
      customerPhone: customer.phone,
      deliveryAddress: customer.address,
      deliveryRequired: customer.deliveryRequired,
      deliveryMethod: customer.deliveryMethod,
      deliveryZone: customer.deliveryZone,
      customerNote: customer.note,
      products: lineItems,
      subtotal,
      deliveryFee,
      total: orderTotal,
      paymentMethod,
      paymentStatus: "Unpaid",
      status: "Pending",
      currency: settings.currency || "GMD",
      inventoryCommitted: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return { orderId: orderRef.id, orderNumber, subtotal, deliveryFee, total: orderTotal, currency: settings.currency || "GMD" };
  });
  return result;
});

exports.createPreorder = onCall(async request => {
  const uid = requireVerifiedUser(request);
  const customer = validateCustomer(request.data?.customer);
  const requested = validateItems(request.data?.items);
  const requestId = String(request.data?.requestId || "");
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(requestId)) {
    throw new HttpsError("invalid-argument", "A valid pre-order submission ID is required.");
  }
  const preorderRefs = requested.map((_, index) => db.doc(`preorders/${uid}_${requestId}_${index}`));
  const result = await db.runTransaction(async transaction => {
    const existing = await Promise.all(preorderRefs.map(ref => transaction.get(ref)));
    if (existing.some(snapshot => snapshot.exists)) {
      if (existing.some(snapshot => !snapshot.exists || snapshot.data().customerUid !== uid)) {
        throw new HttpsError("already-exists", "That pre-order submission ID has already been used.");
      }
      return { requests: existing.map(snapshot => ({ requestNumber: snapshot.data().requestNumber, total: snapshot.data().total })) };
    }
    const productRefs = requested.map(item => db.doc(`products/${item.productId}`));
    const snapshots = await Promise.all(productRefs.map(ref => transaction.get(ref)));
    const lines = [];
    const reservedByProduct = new Map();
    for (let index = 0; index < requested.length; index += 1) {
      const req = requested[index];
      const snapshot = snapshots[index];
      const product = snapshot.data();
      if (!snapshot.exists || product.active !== true || product.preorderEnabled !== true) {
        throw new HttpsError("failed-precondition", "A product in your request is not accepting pre-orders.");
      }
      const variant = (product.variants || []).find(item => item.id === req.variantId);
      if (!variant) throw new HttpsError("failed-precondition", "The selected size and colour combination is unavailable.");
      const limit = Number(product.preorderLimit);
      const alreadyReserved = Number(product.preorderReserved || 0);
      const pendingForProduct = reservedByProduct.get(snapshot.id) || 0;
      if (!Number.isInteger(limit) || limit < 1 || alreadyReserved + pendingForProduct + req.quantity > limit) {
        throw new HttpsError("failed-precondition", "The pre-order limit has been reached.");
      }
      reservedByProduct.set(snapshot.id, pendingForProduct + req.quantity);
      const price = Number(product.price);
      if (!Number.isFinite(price) || price < 0) throw new HttpsError("failed-precondition", "A product has an invalid price.");
      const createdAt = new Date().toISOString();
      const requestNumber = `220-PRE-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const ref = preorderRefs[index];
      const line = {
        requestNumber,
        customerUid: uid,
        customer,
        productId: snapshot.id,
        productName: String(product.name || "").slice(0, 180),
        image: String(product.images?.[0] || "").slice(0, 1000),
        variantId: variant.id,
        size: String(variant.size || "").slice(0, 40),
        color: String(variant.color || "").slice(0, 60),
        quantity: req.quantity,
        price,
        total: Math.round(price * req.quantity * 100) / 100,
        expectedArrival: String(product.expectedArrival || "").slice(0, 40),
        status: "Pending",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };
      transaction.set(ref, line);
      lines.push({ requestNumber, total: line.total });
    }
    for (const [productId, quantity] of reservedByProduct) {
      const snapshot = snapshots[productRefs.findIndex(ref => ref.id === productId)];
      transaction.update(snapshot.ref, { preorderReserved: Number(snapshot.data().preorderReserved || 0) + quantity, updatedAt: FieldValue.serverTimestamp() });
    }
    return { requests: lines };
  });
  return result;
});

exports.setOrderStatus = onCall(async request => {
  const uid = requireUser(request);
  await requireAdmin(uid);
  const orderId = String(request.data?.orderId || "");
  const status = String(request.data?.status || "");
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId) || !ORDER_STATES.includes(status)) {
    throw new HttpsError("invalid-argument", "Order ID or status is invalid.");
  }
  const orderRef = db.doc(`orders/${orderId}`);
  await db.runTransaction(async transaction => {
    const orderSnapshot = await transaction.get(orderRef);
    if (!orderSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
    const order = orderSnapshot.data();
    const previousStatus = normalizeStatus(order.status);
    const inventoryWasCommitted = typeof order.inventoryCommitted === "boolean" ? order.inventoryCommitted : true;
    if (previousStatus !== status && !STATUS_TRANSITIONS[previousStatus]?.includes(status)) {
      throw new HttpsError("failed-precondition", `Cannot change an order from ${order.status} to ${status}.`);
    }
    let deliveryFee = order.deliveryFee;
    if (status === "Confirmed" && previousStatus === "Pending") {
      const pickup = order.deliveryRequired === false || order.deliveryMethod === "Pickup";
      if (pickup) {
        deliveryFee = 0;
      } else {
        const settingsSnapshot = await transaction.get(db.doc("settings/store"));
        const settings = settingsSnapshot.exists ? settingsSnapshot.data() : {};
        const zones = Array.isArray(settings.deliverySettings?.zones) ? settings.deliverySettings.zones : [];
        if (zones.length) {
          const zone = zones.find(item => String(item.name || "").trim().toLowerCase() === String(order.deliveryZone || "").trim().toLowerCase());
          if (!zone) throw new HttpsError("failed-precondition", "Choose a configured delivery area before confirming this order.");
          deliveryFee = zone.fee == null ? null : Number(zone.fee);
        } else {
          deliveryFee = settings.deliverySettings?.deliveryFee;
        }
        if (deliveryFee == null || !Number.isFinite(Number(deliveryFee)) || Number(deliveryFee) < 0) {
          throw new HttpsError("failed-precondition", "Configure a valid delivery fee in Store Settings before confirming a delivery order. Use 0 only if delivery is free.");
        }
      }
      if (!inventoryWasCommitted) {
        const items = order.products || order.items || [];
        const productIds = [...new Set(items.map(item => item.productId))];
        const productSnapshots = await Promise.all(productIds.map(productId => transaction.get(db.doc(`products/${productId}`))));
        const byId = new Map(productSnapshots.filter(snapshot => snapshot.exists).map(snapshot => [snapshot.id, { snapshot, variants: snapshot.data().variants || [] }]));
        for (const item of items) {
          const entry = byId.get(item.productId);
          const variant = entry?.variants.find(row => row.id === item.variantId || (item.size && item.color && row.size === item.size && row.color === item.color));
          if (!variant || Number(variant.stock) < Number(item.quantity)) {
            throw new HttpsError("failed-precondition", `${item.productName || item.name || "A product"} no longer has enough stock. Update the order with the customer before confirming.`);
          }
          entry.variants = entry.variants.map(row => row.id === variant.id
            ? { ...row, stock: Number(row.stock) - Number(item.quantity) }
            : row);
        }
        for (const entry of byId.values()) {
          transaction.update(entry.snapshot.ref, { variants: entry.variants, updatedAt: FieldValue.serverTimestamp() });
        }
      }
    }
    if (status === "Cancelled" && inventoryWasCommitted) {
      const items = order.products || order.items || [];
      const productIds = [...new Set(items.map(item => item.productId))];
      const productSnapshots = await Promise.all(productIds.map(productId => transaction.get(db.doc(`products/${productId}`))));
      const byId = new Map(productSnapshots.filter(snapshot => snapshot.exists).map(snapshot => [snapshot.id, { snapshot, variants: snapshot.data().variants || [] }]));
      for (const item of items) {
        const entry = byId.get(item.productId);
        if (!entry) continue;
        const variant = entry.variants.find(row => row.id === item.variantId || (item.size && item.color && row.size === item.size && row.color === item.color));
        if (!variant) continue;
        entry.variants = entry.variants.map(row => row.id === variant.id
          ? { ...row, stock: Number(row.stock || 0) + Number(item.quantity || 0) }
          : row);
      }
      for (const entry of byId.values()) transaction.update(entry.snapshot.ref, { variants: entry.variants, updatedAt: FieldValue.serverTimestamp() });
    }
    const update = {
      status,
      inventoryCommitted: status === "Confirmed" ? true : status === "Cancelled" ? false : inventoryWasCommitted,
      updatedAt: FieldValue.serverTimestamp()
    };
    if (status === "Confirmed" && previousStatus === "Pending") {
      update.deliveryFee = Number(deliveryFee);
      if (Number.isFinite(Number(order.subtotal))) {
        update.total = Math.round((Number(order.subtotal) + Number(deliveryFee)) * 100) / 100;
      }
    }
    transaction.update(orderRef, update);
  });
  return { success: true };
});

exports.setPreorderStatus = onCall(async request => {
  const uid = requireUser(request);
  await requireAdmin(uid);
  const preorderId = String(request.data?.preorderId || "");
  const status = String(request.data?.status || "");
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(preorderId) || !ORDER_STATES.includes(status)) {
    throw new HttpsError("invalid-argument", "Pre-order ID or status is invalid.");
  }
  const ref = db.doc(`preorders/${preorderId}`);
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpsError("not-found", "Pre-order request was not found.");
    const preorder = snapshot.data();
    const previousStatus = normalizeStatus(preorder.status);
    if (previousStatus !== status && !STATUS_TRANSITIONS[previousStatus]?.includes(status)) {
      throw new HttpsError("failed-precondition", `Cannot change a pre-order from ${preorder.status} to ${status}.`);
    }
    if (previousStatus === "Cancelled" && status !== "Cancelled") throw new HttpsError("failed-precondition", "Cancelled pre-orders cannot be reopened.");
    if (status === "Cancelled" && previousStatus !== "Cancelled") {
      const productRef = db.doc(`products/${preorder.productId}`);
      const product = await transaction.get(productRef);
      if (product.exists) transaction.update(productRef, { preorderReserved: Math.max(0, Number(product.data().preorderReserved || 0) - Number(preorder.quantity || 0)), updatedAt: FieldValue.serverTimestamp() });
    }
    transaction.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  });
  return { success: true };
});
