const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const { formatWaveAmount, validateWaveSession, verifyWaveWebhookSignature } = require("./wave");
const { hasTrustedVerifiedEmail } = require("./auth-policy");

if (getApps().length === 0) initializeApp();
const db = getFirestore();
const WAVE_API_KEY = defineSecret("WAVE_API_KEY");
const WAVE_WEBHOOK_SECRET = defineSecret("WAVE_WEBHOOK_SECRET");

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

async function requireVerifiedUser(request) {
  const uid = requireUser(request);
  let authUser;
  try {
    authUser = await getAuth().getUser(uid);
  } catch {
    throw new HttpsError("unauthenticated", "Your account could not be verified. Sign in again and retry.");
  }
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "This account is disabled. Contact the store for help.");
  }
  if (!hasTrustedVerifiedEmail(authUser)) {
    throw new HttpsError("failed-precondition", "Verify your email address before placing an order.");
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

function validateE164(phone) {
  return /^\+[1-9]\d{7,14}$/.test(phone);
}

function hashDeliveryCode(code) {
  return createHash("sha256").update(code).digest("hex");
}

function matchingDeliveryCode(expected, supplied) {
  if (typeof expected !== "string" || typeof supplied !== "string") return false;
  const expectedHash = Buffer.from(hashDeliveryCode(expected), "hex");
  const suppliedHash = Buffer.from(hashDeliveryCode(supplied), "hex");
  return timingSafeEqual(expectedHash, suppliedHash);
}

async function isAdmin(uid) {
  const admin = await db.doc(`admins/${uid}`).get();
  return admin.exists && admin.data().role === "admin";
}

function isConfiguredDeliveryAgent(uid, agentSnapshot, storeSnapshot) {
  const deliverySettings = storeSnapshot.data()?.deliverySettings;
  return agentSnapshot.exists
    && agentSnapshot.data().active === true
    && deliverySettings?.deliveryAgentEnabled === true
    && deliverySettings.deliveryAgentUid === uid;
}

async function requireDeliveryAgent(request) {
  const uid = await requireVerifiedUser(request);
  const [agentSnapshot, storeSnapshot] = await Promise.all([
    db.doc(`deliveryAgents/${uid}`).get(),
    db.doc("settings/store").get()
  ]);
  if (!isConfiguredDeliveryAgent(uid, agentSnapshot, storeSnapshot)) {
    throw new HttpsError("permission-denied", "Authorized delivery account access is required.");
  }
  return uid;
}

async function waveApiRequest(path, { method = "GET", body, timeoutMs = 8000 } = {}) {
  const apiKey = WAVE_API_KEY.value();
  if (!apiKey) throw new HttpsError("failed-precondition", "Wave Checkout is not configured for this store.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestBody = body ? JSON.stringify(body) : "";
  const headers = {
    authorization: `Bearer ${apiKey}`,
    ...(body ? { "content-type": "application/json" } : {})
  };
  let response;
  let responseText;
  try {
    response = await fetch(`https://api.wave.com${path}`, {
      method,
      headers,
      ...(body ? { body: requestBody } : {}),
      signal: controller.signal
    });
    responseText = await response.text();
  } catch {
    throw new HttpsError("unavailable", "Wave could not be reached. Please try again.");
  } finally {
    clearTimeout(timeout);
  }
  let data;
  try { data = responseText ? JSON.parse(responseText) : {}; }
  catch { throw new HttpsError("unavailable", "Wave returned an unreadable response. Please try again."); }
  if (!response.ok) {
    throw new HttpsError("failed-precondition", "Wave could not complete the payment request. Check the Wave account and currency configuration.");
  }
  return data;
}

function paidOrderSnapshot(order) {
  return {
    orderId: order.orderId,
    orderNumber: order.orderNumber,
    customerUid: order.customerUid,
    customerName: order.customerName,
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress,
    deliveryRequired: order.deliveryRequired,
    deliveryMethod: order.deliveryMethod,
    deliveryZone: order.deliveryZone,
    customerNote: order.customerNote,
    products: order.products,
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    total: order.total,
    currency: order.currency,
    paymentMethod: order.paymentMethod,
    paymentStatus: "Paid"
  };
}

async function recordVerifiedWavePayment(orderRef, session, eventRef = null, event = null) {
  const transactionId = String(session.transaction_id || "");
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(transactionId)) {
    throw new HttpsError("failed-precondition", "Wave returned an invalid transaction ID.");
  }
  const waveTransactionRef = db.doc(`waveTransactions/${transactionId}`);
  await db.runTransaction(async transaction => {
    const [orderSnapshot, eventSnapshot, waveTransactionSnapshot] = await Promise.all([
      transaction.get(orderRef),
      eventRef ? transaction.get(eventRef) : Promise.resolve(null),
      transaction.get(waveTransactionRef)
    ]);
    if (!orderSnapshot.exists) throw new HttpsError("not-found", "The matching order was not found.");
    const order = orderSnapshot.data();
    if (eventSnapshot?.exists) return;
    if (waveTransactionSnapshot.exists && waveTransactionSnapshot.data().orderId !== orderRef.id) {
      throw new HttpsError("already-exists", "This Wave transaction is already linked to another order.");
    }
    if (order.waveCheckoutSessionId !== session.id || order.paymentMethod !== "Wave") {
      throw new HttpsError("failed-precondition", "The Wave checkout session is not linked to this order.");
    }
    validateWaveSession(session, order, { requirePaid: true });
    if (order.paymentStatus === "Paid" && order.waveTransactionId !== transactionId) {
      throw new HttpsError("already-exists", "A different Wave transaction is already recorded for this order.");
    }
    const update = {
      paymentStatus: "Paid",
      waveCheckoutStatus: "Paid",
      waveTransactionId: transactionId,
      wavePaidAt: session.when_completed || FieldValue.serverTimestamp(),
      ...(order.status === "Cancelled" ? {
        paymentReconciliationRequired: true,
        paymentReconciliationReason: "Payment completed after order cancellation."
      } : {}),
      updatedAt: FieldValue.serverTimestamp()
    };
    if (!order.originalPaidOrder) update.originalPaidOrder = paidOrderSnapshot(order);
    transaction.update(orderRef, update);
    if (!waveTransactionSnapshot.exists) {
      transaction.create(waveTransactionRef, {
        transactionId,
        orderId: orderRef.id,
        sessionId: session.id,
        recordedAt: FieldValue.serverTimestamp()
      });
    }
    if (eventRef) {
      transaction.create(eventRef, {
        eventId: event.id,
        eventType: event.type,
        orderId: orderRef.id,
        receivedAt: FieldValue.serverTimestamp()
      });
    }
  });
}

async function obtainWaveCheckout(orderRef) {
  const orderSnapshot = await orderRef.get();
  if (!orderSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
  const order = orderSnapshot.data();
  if (order.paymentMethod !== "Wave" || order.status !== "Pending") {
    throw new HttpsError("failed-precondition", "Wave checkout is only available for pending Wave orders.");
  }
  if (order.total == null || !Number.isFinite(Number(order.total)) || Number(order.total) <= 0) {
    throw new HttpsError("failed-precondition", "The final delivery fee and order total must be configured before Wave checkout.");
  }
  const lockToken = randomUUID();
  const lockResult = await db.runTransaction(async transaction => {
    const currentSnapshot = await transaction.get(orderRef);
    if (!currentSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
    const current = currentSnapshot.data();
    if (current.waveCheckoutSessionId && current.waveLaunchUrl) {
      return { ready: true, sessionId: current.waveCheckoutSessionId, launchUrl: current.waveLaunchUrl };
    }
    const lockUntil = Number(current.waveCheckoutLockUntil || 0);
    if (lockUntil > Date.now()) return { busy: true };
    transaction.update(orderRef, {
      waveCheckoutLockToken: lockToken,
      waveCheckoutLockUntil: Date.now() + 30000,
      waveCheckoutStatus: "Creating",
      updatedAt: FieldValue.serverTimestamp()
    });
    return { claimed: true, order: current };
  });
  if (lockResult.ready) return { waveCheckoutSessionId: lockResult.sessionId, waveLaunchUrl: lockResult.launchUrl };
  if (lockResult.busy) throw new HttpsError("aborted", "Wave checkout is already being prepared. Please retry in a moment.");

  const claimedOrder = lockResult.order;
  try {
    const query = new URLSearchParams({ client_reference: orderRef.id });
    const search = await waveApiRequest(`/v1/checkout/sessions/search?${query}`);
    const existing = Array.isArray(search.result)
      ? search.result.find(item => item.client_reference === orderRef.id)
      : null;
    let session = existing;
    if (!session) {
      const currency = String(claimedOrder.currency || "GMD");
      const amount = formatWaveAmount(claimedOrder.total, currency);
      const storeUrl = "https://220twentygm.github.io/220/";
      session = await waveApiRequest("/v1/checkout/sessions", {
        method: "POST",
        body: {
          amount,
          currency,
          client_reference: orderRef.id,
          success_url: storeUrl,
          error_url: storeUrl
        }
      });
    }
    validateWaveSession(session, claimedOrder);
    await db.runTransaction(async transaction => {
      const currentSnapshot = await transaction.get(orderRef);
      if (!currentSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
      const current = currentSnapshot.data();
      if (current.waveCheckoutLockToken !== lockToken) {
        if (current.waveCheckoutSessionId === session.id && current.waveLaunchUrl) return;
        throw new HttpsError("aborted", "Wave checkout changed while it was being prepared. Please retry.");
      }
      transaction.update(orderRef, {
        waveCheckoutSessionId: session.id,
        waveLaunchUrl: session.wave_launch_url,
        waveCheckoutStatus: session.payment_status === "succeeded" ? "Verification Pending" : "Open",
        waveCheckoutLockToken: FieldValue.delete(),
        waveCheckoutLockUntil: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    if (session.payment_status === "succeeded") {
      const verifiedSession = await fetchVerifiedWaveSession(session.id);
      validateWaveSession(verifiedSession, claimedOrder, { requirePaid: true });
      await recordVerifiedWavePayment(orderRef, verifiedSession);
    }
    return { waveCheckoutSessionId: session.id, waveLaunchUrl: session.wave_launch_url };
  } catch (error) {
    try {
      await db.runTransaction(async transaction => {
        const currentSnapshot = await transaction.get(orderRef);
        if (!currentSnapshot.exists || currentSnapshot.data().waveCheckoutLockToken !== lockToken) return;
        const current = currentSnapshot.data();
        transaction.update(orderRef, {
          waveCheckoutLockToken: FieldValue.delete(),
          waveCheckoutLockUntil: FieldValue.delete(),
          waveCheckoutStatus: current.waveCheckoutSessionId ? current.waveCheckoutStatus : "Not Started",
          updatedAt: FieldValue.serverTimestamp()
        });
      });
    } catch (cleanupError) {
      console.error("Could not release Wave checkout lock.", cleanupError);
    }
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("failed-precondition", "Wave returned checkout details that do not match this order.");
  }
}

async function fetchVerifiedWaveSession(sessionId) {
  if (!/^cos-[A-Za-z0-9_-]{1,40}$/.test(String(sessionId || ""))) {
    throw new HttpsError("failed-precondition", "This order has no valid Wave checkout session.");
  }
  return waveApiRequest(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
}

exports.createOrder = onCall(async request => {
  const uid = await requireVerifiedUser(request);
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
  const generatedOrderNumber = `220-${Date.now().toString(36).toUpperCase()}-${randomBytes(8).toString("hex").toUpperCase()}`;
  const generatedDeliveryCode = randomBytes(8).toString("hex").toUpperCase();
  const result = await db.runTransaction(async transaction => {
    const existingOrder = await transaction.get(orderRef);
    if (existingOrder.exists) {
      if (existingOrder.data().customerUid !== uid) {
        throw new HttpsError("already-exists", "That order submission ID has already been used.");
      }
      const existing = existingOrder.data();
      if (!existing.deliveryVerificationCode && !existing.deliveryVerificationUsedAt) {
        transaction.update(orderRef, { deliveryVerificationCode: generatedDeliveryCode, updatedAt: FieldValue.serverTimestamp() });
      }
      return {
        orderId: existing.orderId,
        orderNumber: existing.orderNumber,
        subtotal: existing.subtotal,
        deliveryFee: existing.deliveryFee,
        total: existing.total,
        currency: existing.currency || "GMD",
        wavePaymentUrl: existing.wavePaymentUrl || "",
        deliveryVerificationCode: existing.deliveryVerificationCode || generatedDeliveryCode
      };
    }
    const settingsSnapshot = await transaction.get(db.doc("settings/store"));
    const settings = settingsSnapshot.exists ? settingsSnapshot.data() : {};
    const paymentMethods = Array.isArray(settings.availablePaymentMethods) ? settings.availablePaymentMethods : [];
    if (!paymentMethods.includes(paymentMethod) && paymentMethod !== "Wave Link") {
      throw new HttpsError("failed-precondition", "That payment method is no longer available. Refresh checkout and choose a configured method.");
    }
    const paymentLinks = settings.socialLinks || {};
    if (paymentMethod === "WhatsApp" && !isHttpsLink(paymentLinks.whatsappUrl)) {
      throw new HttpsError("failed-precondition", "WhatsApp payment is not available until the store adds its account link.");
    }
    if (paymentMethod === "Wave" && settings.waveCheckoutEnabled !== true) {
      throw new HttpsError("failed-precondition", "Wave checkout is not enabled by the store administrator.");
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
    const orderNumber = generatedOrderNumber;
    const subtotal = Math.round(total * 100) / 100;
    const orderTotal = deliveryFee === null ? null : Math.round((total + deliveryFee) * 100) / 100;
    const uniqueProductIds = [...new Set(lineItems.map(item => item.productId))];
    let wavePaymentUrl = "";
    if (paymentMethod === "Wave Link") {
      if (uniqueProductIds.length !== 1) {
        throw new HttpsError("failed-precondition", "A product-specific Wave payment link can only be used for one product per order. Place separate orders or choose another payment method.");
      }
      const selectedProduct = snapshots[requested.findIndex(item => item.productId === uniqueProductIds[0])]?.data();
      if (!isHttpsLink(selectedProduct?.wavePaymentUrl)) {
        throw new HttpsError("failed-precondition", "This product does not have a valid Wave payment link.");
      }
      wavePaymentUrl = String(selectedProduct.wavePaymentUrl).trim();
    }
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
      ...(wavePaymentUrl ? { wavePaymentUrl } : {}),
      waveCheckoutStatus: paymentMethod === "Wave" ? "Not Started" : null,
      deliveryVerificationCode: generatedDeliveryCode,
      deliveryVerificationUsedAt: null,
      status: "Pending",
      currency: settings.currency || "GMD",
      inventoryCommitted: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return {
      orderId: orderRef.id,
      orderNumber,
      subtotal,
      deliveryFee,
      total: orderTotal,
      currency: settings.currency || "GMD",
      wavePaymentUrl,
      deliveryVerificationCode: generatedDeliveryCode
    };
  });
  return result;
});

exports.createPreorder = onCall(async request => {
  const uid = await requireVerifiedUser(request);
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
    if (status === "Confirmed" && previousStatus === "Pending"
      && order.paymentMethod === "Wave" && order.paymentStatus !== "Paid") {
      throw new HttpsError("failed-precondition", "Confirm this Wave order only after Wave payment has been verified.");
    }
    if (status === "Confirmed" && previousStatus === "Pending"
      && order.paymentMethod === "Wave Link" && order.paymentStatus !== "Paid") {
      throw new HttpsError("failed-precondition", "Confirm this order only after an administrator has manually confirmed receipt of the Wave payment.");
    }
    if (status === "Cancelled" && order.paymentMethod === "Wave" && order.paymentStatus === "Paid") {
      throw new HttpsError("failed-precondition", "This Wave order is already paid. Refund it through the Wave Business Portal before cancelling.");
    }
    if (status === "Cancelled" && order.paymentMethod === "Wave Link" && order.paymentStatus === "Paid") {
      throw new HttpsError("failed-precondition", "This Wave Link order is marked paid. Review the store's resolution policy before cancelling.");
    }
    if (status === "Cancelled" && order.paymentMethod === "Wave" && order.waveCheckoutSessionId
      && !["expired", "cancelled", "canceled", "failed"].includes(String(order.waveCheckoutStatus || "").toLowerCase())) {
      throw new HttpsError("failed-precondition", "This Wave checkout is still open. Verify its latest status and wait for it to expire before cancelling the order.");
    }
    if (previousStatus !== status && !STATUS_TRANSITIONS[previousStatus]?.includes(status)) {
      throw new HttpsError("failed-precondition", `Cannot change an order from ${order.status} to ${status}.`);
    }
    let deliveryFee = order.deliveryFee;
    if (status === "Confirmed" && previousStatus === "Pending") {
      const pickup = order.deliveryRequired === false || order.deliveryMethod === "Pickup";
      const paidWaveSnapshot = order.paymentMethod === "Wave" && order.paymentStatus === "Paid"
        ? order.originalPaidOrder
        : null;
      if (paidWaveSnapshot) {
        deliveryFee = paidWaveSnapshot.deliveryFee;
      } else if (pickup) {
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
      const paidWaveTotal = order.originalPaidOrder?.total;
      if (order.paymentMethod === "Wave" && order.paymentStatus === "Paid" && Number.isFinite(Number(paidWaveTotal))) {
        update.total = Number(paidWaveTotal);
      } else if (Number.isFinite(Number(order.subtotal))) {
        update.total = Math.round((Number(order.subtotal) + Number(deliveryFee)) * 100) / 100;
      }
    }
    transaction.update(orderRef, update);
  });
  return { success: true };
});

exports.confirmManualPayment = onCall(async request => {
  const uid = await requireVerifiedUser(request);
  await requireAdmin(uid);
  const orderId = String(request.data?.orderId || "");
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
    throw new HttpsError("invalid-argument", "Order ID is invalid.");
  }
  const orderRef = db.doc(`orders/${orderId}`);
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) throw new HttpsError("not-found", "Order was not found.");
    const order = snapshot.data();
    if (order.paymentMethod !== "Wave Link") {
      throw new HttpsError("failed-precondition", "Only product-specific manual Wave Link payments can be confirmed here.");
    }
    if (order.status === "Cancelled") {
      throw new HttpsError("failed-precondition", "A cancelled order cannot be marked as paid.");
    }
    if (order.paymentStatus === "Paid") return;
    transaction.update(orderRef, {
      paymentStatus: "Paid",
      paymentConfirmedAt: FieldValue.serverTimestamp(),
      paymentConfirmedBy: uid,
      updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { success: true, paymentStatus: "Paid" };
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

exports.createWaveCheckoutSession = onCall({ secrets: [WAVE_API_KEY] }, async request => {
  const uid = await requireVerifiedUser(request);
  const orderId = String(request.data?.orderId || "");
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
    throw new HttpsError("invalid-argument", "Order ID is invalid.");
  }
  const orderRef = db.doc(`orders/${orderId}`);
  const orderSnapshot = await orderRef.get();
  if (!orderSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
  if (orderSnapshot.data().customerUid !== uid && !(await isAdmin(uid))) {
    throw new HttpsError("permission-denied", "You can only open Wave checkout for your own order.");
  }
  const checkout = await obtainWaveCheckout(orderRef);
  return checkout;
});

exports.verifyWavePayment = onCall({ secrets: [WAVE_API_KEY] }, async request => {
  const uid = await requireVerifiedUser(request);
  const orderId = String(request.data?.orderId || "");
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
    throw new HttpsError("invalid-argument", "Order ID is invalid.");
  }
  const orderRef = db.doc(`orders/${orderId}`);
  const orderSnapshot = await orderRef.get();
  if (!orderSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
  const order = orderSnapshot.data();
  if (order.customerUid !== uid && !(await isAdmin(uid))) {
    throw new HttpsError("permission-denied", "You can only verify your own order.");
  }
  if (order.paymentMethod !== "Wave" || !order.waveCheckoutSessionId) {
    throw new HttpsError("failed-precondition", "This order has no Wave checkout session.");
  }
  const session = await fetchVerifiedWaveSession(order.waveCheckoutSessionId);
  if (session.payment_status === "succeeded") {
    try { validateWaveSession(session, order, { requirePaid: true }); }
    catch { throw new HttpsError("failed-precondition", "Wave's payment details do not match this order."); }
    await recordVerifiedWavePayment(orderRef, session);
    return { paymentStatus: "Paid", orderNumber: order.orderNumber };
  }
  try { validateWaveSession(session, order); }
  catch { throw new HttpsError("failed-precondition", "Wave's checkout details do not match this order."); }
  const paymentStatus = String(session.payment_status || "Unpaid");
  const checkoutStatus = String(session.checkout_status || "").toLowerCase();
  await orderRef.update({
    waveCheckoutStatus: checkoutStatus === "expired" ? "Expired" : paymentStatus,
    updatedAt: FieldValue.serverTimestamp()
  });
  return { paymentStatus, orderNumber: order.orderNumber };
});

exports.waveWebhook = onRequest({ secrets: [WAVE_API_KEY, WAVE_WEBHOOK_SECRET] }, async (request, response) => {
  if (request.method !== "POST") {
    response.set("Allow", "POST").status(405).send("Method not allowed.");
    return;
  }
  const rawBody = request.rawBody;
  if (!Buffer.isBuffer(rawBody) || rawBody.length > 65536) {
    response.status(413).send("Invalid webhook body.");
    return;
  }
  const webhookSecret = WAVE_WEBHOOK_SECRET.value();
  if (!webhookSecret) {
    response.status(503).send("Wave webhook verification is not configured.");
    return;
  }
  if (!verifyWaveWebhookSignature(request.get("Wave-Signature"), rawBody, webhookSecret)) {
    response.status(401).send("Invalid Wave signature.");
    return;
  }
  let event;
  try { event = JSON.parse(rawBody.toString("utf8")); }
  catch {
    response.status(400).send("Invalid JSON.");
    return;
  }
  const eventId = String(event?.id || "");
  const eventType = String(event?.type || "");
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(eventId) || !eventType) {
    response.status(400).send("Invalid Wave event.");
    return;
  }
  const eventRef = db.doc(`waveWebhookEvents/${eventId}`);
  try {
    if (await eventRef.get().then(snapshot => snapshot.exists)) {
      response.status(200).send("Duplicate event.");
      return;
    }
    if (!["checkout.session.completed", "checkout.session.payment_failed"].includes(eventType)) {
      await db.runTransaction(async transaction => {
        const existing = await transaction.get(eventRef);
        if (!existing.exists) transaction.create(eventRef, { eventId, eventType, receivedAt: FieldValue.serverTimestamp() });
      });
      response.status(200).send("Event ignored.");
      return;
    }
    const eventSessionId = String(event.data?.id || "");
    if (!/^cos-[A-Za-z0-9_-]{1,40}$/.test(eventSessionId)) {
      response.status(400).send("Invalid checkout session ID.");
      return;
    }
    const session = await waveApiRequest(`/v1/checkout/sessions/${encodeURIComponent(eventSessionId)}`, { timeoutMs: 3000 });
    if (session.id !== eventSessionId || !/^[A-Za-z0-9_-]{1,150}$/.test(String(session.client_reference || ""))) {
      response.status(400).send("Wave checkout could not be matched to an order.");
      return;
    }
    const orderRef = db.doc(`orders/${session.client_reference}`);
    const orderSnapshot = await orderRef.get();
    if (!orderSnapshot.exists) {
      response.status(404).send("Matching order was not found.");
      return;
    }
    try { validateWaveSession(session, orderSnapshot.data()); }
    catch {
      response.status(400).send("Wave checkout details do not match the order.");
      return;
    }
    if (session.payment_status === "succeeded") {
      await recordVerifiedWavePayment(orderRef, session, eventRef, event);
    } else {
      await db.runTransaction(async transaction => {
        const [currentOrder, existingEvent] = await Promise.all([
          transaction.get(orderRef),
          transaction.get(eventRef)
        ]);
        if (existingEvent.exists) return;
        if (!currentOrder.exists || currentOrder.data().waveCheckoutSessionId !== session.id) {
          throw new HttpsError("failed-precondition", "Wave checkout is no longer linked to this order.");
        }
        transaction.update(orderRef, {
          waveCheckoutStatus: String(session.payment_status || session.checkout_status || "Pending"),
          waveLastPaymentError: eventType === "checkout.session.payment_failed"
            ? String(session.last_payment_error?.message || event.data?.last_payment_error?.message || "").slice(0, 300)
            : FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp()
        });
        transaction.create(eventRef, {
          eventId,
          eventType,
          orderId: orderRef.id,
          receivedAt: FieldValue.serverTimestamp()
        });
      });
    }
    response.status(200).send("Event processed.");
  } catch (error) {
    console.error("Wave webhook processing failed.", error);
    response.status(503).send("Wave event processing failed. Retry later.");
  }
});

exports.saveDeliverySettings = onCall(async request => {
  const uid = requireUser(request);
  await requireAdmin(uid);
  await requireVerifiedUser(request);
  const phone = String(request.data?.deliveryWhatsAppNumber || "").trim();
  if (!validateE164(phone)) {
    throw new HttpsError("invalid-argument", "Enter the delivery WhatsApp number in international E.164 format.");
  }
  const zones = Array.isArray(request.data?.deliveryZones) ? request.data.deliveryZones.map(zone => ({
    name: String(zone?.name || "").trim(),
    fee: Number(zone?.fee)
  })) : [];
  if (zones.some(zone => !zone.name || zone.name.length > 120 || !Number.isFinite(zone.fee) || zone.fee < 0)
    || new Set(zones.map(zone => zone.name.toLowerCase())).size !== zones.length) {
    throw new HttpsError("invalid-argument", "Delivery areas must have unique names and valid non-negative fees.");
  }
  const feeRaw = request.data?.deliveryFee;
  const deliveryFee = feeRaw === "" || feeRaw == null ? null : Number(feeRaw);
  if (deliveryFee !== null && (!Number.isFinite(deliveryFee) || deliveryFee < 0)) {
    throw new HttpsError("invalid-argument", "Default delivery fee must be non-negative or empty.");
  }
  const agentUid = String(request.data?.deliveryAgentUid || "").trim();
  const agentEnabled = request.data?.deliveryAgentEnabled === true;
  if (agentUid && !/^[A-Za-z0-9_-]{1,128}$/.test(agentUid)) {
    throw new HttpsError("invalid-argument", "Delivery agent account ID is invalid.");
  }
  if (agentEnabled && !agentUid) {
    throw new HttpsError("invalid-argument", "Enter a Firebase Authentication UID before enabling delivery verification.");
  }
  if (agentEnabled) {
    try {
      const deliveryUser = await getAuth().getUser(agentUid);
      if (deliveryUser.emailVerified !== true) {
        throw new HttpsError("failed-precondition", "Verify the delivery agent's email before enabling delivery verification.");
      }
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError("not-found", "The delivery agent UID does not match an existing Firebase Authentication account.");
    }
  }
  const storeRef = db.doc("settings/store");
  await db.runTransaction(async transaction => {
    const storeSnapshot = await transaction.get(storeRef);
    const previousUid = String(storeSnapshot.data()?.deliverySettings?.deliveryAgentUid || "");
    const previousAgentRef = previousUid ? db.doc(`deliveryAgents/${previousUid}`) : null;
    const nextAgentRef = agentUid ? db.doc(`deliveryAgents/${agentUid}`) : null;
    const agentRefs = [...new Set([previousAgentRef, nextAgentRef].filter(Boolean).map(ref => ref.path))]
      .map(path => db.doc(path));
    const agentSnapshots = await Promise.all(agentRefs.map(ref => transaction.get(ref)));
    transaction.set(storeRef, {
      deliverySettings: {
        deliveryWhatsAppNumber: phone,
        deliveryFee,
        instructions: String(request.data?.deliveryInstructions || "").trim().slice(0, 1000),
        zones,
        deliveryAgentUid: agentUid,
        deliveryAgentEnabled: agentEnabled
      },
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    const snapshotByPath = new Map(agentSnapshots.map(snapshot => [snapshot.ref.path, snapshot]));
    if (previousAgentRef && previousUid !== agentUid) {
      transaction.set(previousAgentRef, {
        active: false,
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    }
    if (nextAgentRef) {
      transaction.set(nextAgentRef, {
        active: agentEnabled,
        updatedAt: FieldValue.serverTimestamp(),
        ...(snapshotByPath.get(nextAgentRef.path)?.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
      }, { merge: true });
    }
  });
  return { success: true };
});

exports.amendOrder = onCall(async request => {
  const uid = requireUser(request);
  await requireAdmin(uid);
  const orderId = String(request.data?.orderId || "");
  const reason = String(request.data?.reason || "").trim().slice(0, 500);
  const input = request.data?.changes;
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId) || !reason || reason.length < 5
    || !input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpsError("invalid-argument", "Provide a valid order, amendment reason, and customer detail changes.");
  }
  const allowedFields = ["customerName", "customerEmail", "customerPhone", "deliveryAddress", "customerNote"];
  if (Object.keys(input).some(key => !allowedFields.includes(key))) {
    throw new HttpsError("invalid-argument", "Order products, prices, totals, payment status, and fulfilment status cannot be amended.");
  }
  const changes = {};
  for (const field of allowedFields) {
    if (!(field in input)) continue;
    const value = String(input[field] ?? "").trim();
    const limit = field === "deliveryAddress" || field === "customerNote" ? 1000 : field === "customerEmail" ? 254 : field === "customerPhone" ? 50 : 120;
    if (value.length > limit
      || (field === "customerName" && value.length < 2)
      || (field === "customerEmail" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
      throw new HttpsError("invalid-argument", `The amended ${field} is invalid.`);
    }
    changes[field] = value;
  }
  if (!Object.keys(changes).length) throw new HttpsError("invalid-argument", "Include at least one customer detail to amend.");
  const orderRef = db.doc(`orders/${orderId}`);
  const amendmentRef = orderRef.collection("amendments").doc(randomUUID());
  await db.runTransaction(async transaction => {
    const orderSnapshot = await transaction.get(orderRef);
    if (!orderSnapshot.exists) throw new HttpsError("not-found", "Order was not found.");
    const order = orderSnapshot.data();
    const currentChanges = order.activeAmendment?.changes || {};
    const before = {};
    const effectiveChanges = {};
    for (const [field, value] of Object.entries(changes)) {
      const currentValue = currentChanges[field] ?? order[field] ?? "";
      if (currentValue === value) continue;
      before[field] = currentValue;
      effectiveChanges[field] = value;
    }
    if (!Object.keys(effectiveChanges).length) throw new HttpsError("failed-precondition", "The amendment does not change any customer details.");
    const activeChanges = { ...currentChanges, ...effectiveChanges };
    const timestamp = new Date().toISOString();
    const historyEntry = { amendmentId: amendmentRef.id, reason, changes: effectiveChanges, actorUid: uid, createdAt: timestamp };
    transaction.create(amendmentRef, {
      orderId,
      reason,
      changes: effectiveChanges,
      before,
      actorUid: uid,
      createdAt: FieldValue.serverTimestamp()
    });
    transaction.update(orderRef, {
      activeAmendment: {
        amendmentId: amendmentRef.id,
        changes: activeChanges,
        updatedAt: FieldValue.serverTimestamp()
      },
      amendmentHistory: [...(Array.isArray(order.amendmentHistory) ? order.amendmentHistory : []).slice(-49), historyEntry],
      updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { success: true, amendmentId: amendmentRef.id };
});

exports.verifyDeliveryOrder = onCall(async request => {
  const uid = await requireDeliveryAgent(request);
  const orderNumber = String(request.data?.orderNumber || "").trim();
  const code = String(request.data?.code || "").trim().toUpperCase();
  if (!/^220-[A-Z0-9-]{8,40}$/.test(orderNumber) || !/^[A-F0-9]{16}$/.test(code)) {
    throw new HttpsError("invalid-argument", "Enter the order number and its 16-character delivery code.");
  }
  const attemptsRef = db.doc(`deliveryVerificationAttempts/${uid}`);
  const now = Date.now();
  const attemptAllowed = await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(attemptsRef);
    const previous = snapshot.exists ? snapshot.data() : {};
    const windowStartedAt = Number(previous.windowStartedAt || 0);
    const attempts = now - windowStartedAt >= 10 * 60 * 1000 ? 0 : Number(previous.attempts || 0);
    if (attempts >= 5) return false;
    transaction.set(attemptsRef, {
      attempts: attempts + 1,
      windowStartedAt: attempts === 0 ? now : windowStartedAt,
      updatedAt: FieldValue.serverTimestamp()
    });
    return true;
  });
  if (!attemptAllowed) throw new HttpsError("resource-exhausted", "Too many verification attempts. Wait 10 minutes and try again.");
  const matches = await db.collection("orders").where("orderNumber", "==", orderNumber).limit(2).get();
  if (matches.size !== 1) throw new HttpsError("permission-denied", "The order number or delivery code is incorrect.");
  const orderRef = matches.docs[0].ref;
  const result = await db.runTransaction(async transaction => {
    const [orderSnapshot, , agentSnapshot, storeSnapshot] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(attemptsRef),
      transaction.get(db.doc(`deliveryAgents/${uid}`)),
      transaction.get(db.doc("settings/store"))
    ]);
    if (!isConfiguredDeliveryAgent(uid, agentSnapshot, storeSnapshot)) {
      throw new HttpsError("permission-denied", "Authorized delivery account access is required.");
    }
    if (!orderSnapshot.exists) return { error: "not-found" };
    const order = orderSnapshot.data();
    if (!matchingDeliveryCode(order.deliveryVerificationCode, code)) {
      return { error: "invalid-code" };
    }
    if (order.status !== "Ready for Delivery" || order.deliveryRequired === false || order.deliveryMethod === "Pickup") {
      return { error: "not-ready" };
    }
    if (order.deliveryVerificationUsedAt) return { error: "already-verified" };
    transaction.update(orderRef, {
      status: "Delivered",
      deliveryVerificationCode: FieldValue.delete(),
      deliveryVerificationUsedAt: FieldValue.serverTimestamp(),
      deliveredBy: uid,
      deliveredAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.set(attemptsRef, { attempts: 0, windowStartedAt: now, updatedAt: FieldValue.serverTimestamp() });
    return { verified: true, orderNumber: order.orderNumber };
  });
  if (result.verified) return result;
  if (result.error === "not-ready") throw new HttpsError("failed-precondition", "This order is not ready for delivery verification.");
  if (result.error === "already-verified") throw new HttpsError("failed-precondition", "This order has already been delivery-verified.");
  throw new HttpsError("permission-denied", "The order number or delivery code is incorrect.");
});
