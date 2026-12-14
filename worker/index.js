const FIRESTORE_SCOPE = "https://www.googleapis.com/auth/datastore";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAX_EVENTS_PER_RUN = 1;
const MAX_SUBSCRIPTIONS_PER_PAGE = 20;
const MAX_ATTEMPTS = 8;
const LEASE_MILLISECONDS = 2 * 60 * 1000;
const TOKEN_EXPIRY_SKEW = 60 * 1000;

let cachedAccessToken = "";
let cachedAccessTokenExpiry = 0;

const encodeBase64Url = value => btoa(String.fromCharCode(...new TextEncoder().encode(value)))
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/g, "");

const encodeBytesBase64Url = bytes => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/g, "");

const decodeBase64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));

function firebaseBase(env) {
  if (!env.FIREBASE_PROJECT_ID) throw new Error("FIREBASE_PROJECT_ID is not configured.");
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents`;
}

function firestoreValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  return { stringValue: String(value) };
}

function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)]));
}

function decodeValue(value) {
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  return null;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

function documentId(document) {
  return String(document.name || "").split("/").pop();
}

function validDocumentId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,150}$/.test(value);
}

function encodeDocumentPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

function safeOAuthDiagnostic(value, sensitiveValues) {
  if (typeof value !== "string") return "";
  const redacted = sensitiveValues.reduce((text, sensitiveValue) => (
    sensitiveValue ? text.split(sensitiveValue).join("[REDACTED]") : text
  ), value);
  return redacted.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

async function getAccessToken(env) {
  const now = Date.now();
  if (cachedAccessToken && cachedAccessTokenExpiry > now + TOKEN_EXPIRY_SKEW) return cachedAccessToken;
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not configured.");

  let credentials;
  try {
    credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON must contain a valid service-account JSON object.");
  }
  if (!credentials.client_email || !credentials.private_key) {
    throw new Error("The service-account JSON must include client_email and private_key.");
  }

  const issuedAt = Math.floor(now / 1000);
  const header = encodeBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = encodeBase64Url(JSON.stringify({
    iss: credentials.client_email,
    scope: `${FIRESTORE_SCOPE} ${FCM_SCOPE}`,
    aud: GOOGLE_TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + 3600
  }));
  const unsignedAssertion = `${header}.${claim}`;
  const pem = credentials.private_key
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    decodeBase64(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(unsignedAssertion)
  );
  const assertion = `${unsignedAssertion}.${encodeBytesBase64Url(new Uint8Array(signature))}`;
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) {
    let oauthResponse = {};
    try {
      oauthResponse = await response.json();
    } catch {
      // Some upstream failures may not include a JSON error response.
    }
    if (!oauthResponse || typeof oauthResponse !== "object") oauthResponse = {};
    const sensitiveValues = [env.GOOGLE_SERVICE_ACCOUNT_JSON, credentials.private_key, assertion];
    console.error("Google OAuth token request failed.", {
      status: response.status,
      error: safeOAuthDiagnostic(oauthResponse.error, sensitiveValues),
      error_description: safeOAuthDiagnostic(oauthResponse.error_description, sensitiveValues)
    });
    throw new Error("Google OAuth token request failed.");
  }
  const result = await response.json();
  if (!result.access_token || !Number.isFinite(Number(result.expires_in))) {
    throw new Error("Google OAuth returned an invalid access token response.");
  }
  cachedAccessToken = result.access_token;
  cachedAccessTokenExpiry = now + Number(result.expires_in) * 1000;
  return cachedAccessToken;
}

async function firestoreRequest(env, token, path, init = {}) {
  const endpoint = path.startsWith(":") ? `${firebaseBase(env)}${path}` : `${firebaseBase(env)}/${path}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers
    }
  });
  if (!response.ok) {
    const error = new Error(`Firestore request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204 || init.method === "DELETE") return null;
  return response.json();
}

async function readDocument(env, token, path) {
  try {
    const document = await firestoreRequest(env, token, encodeDocumentPath(path));
    return { document, data: decodeFields(document.fields || {}) };
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function queryDocuments(env, token, structuredQuery) {
  const response = await firestoreRequest(env, token, ":runQuery", {
    method: "POST",
    body: JSON.stringify({ structuredQuery })
  });
  return response.filter(row => row.document).map(row => ({
    document: row.document,
    data: decodeFields(row.document.fields || {})
  }));
}

async function patchDocument(env, token, path, fields, { deleteFields = [], updateTime } = {}) {
  const url = new URL(`${firebaseBase(env)}/${encodeDocumentPath(path)}`);
  for (const field of Object.keys(fields)) url.searchParams.append("updateMask.fieldPaths", field);
  for (const field of deleteFields) url.searchParams.append("updateMask.fieldPaths", field);
  if (updateTime) url.searchParams.set("currentDocument.updateTime", updateTime);
  return firestoreRequest(env, token, url.href.replace(`${firebaseBase(env)}/`, ""), {
    method: "PATCH",
    body: JSON.stringify({
      name: `${firebaseBase(env)}/${encodeDocumentPath(path)}`,
      fields: encodeFields(fields)
    })
  });
}

async function deleteDocument(env, token, path) {
  return firestoreRequest(env, token, encodeDocumentPath(path), { method: "DELETE" })
    .catch(error => {
      if (error.status === 404) return null;
      throw error;
    });
}

async function sendToFcm(env, token, registrationToken, message) {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/messages:send`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        message: {
          token: registrationToken,
          data: {
            eventId: message.eventId,
            title: message.title,
            body: message.body,
            url: message.url,
            icon: message.icon || ""
          },
          webpush: { headers: { TTL: "86400" } }
        }
      })
    }
  );
  if (response.ok) return { delivered: true };
  const result = await response.json().catch(() => ({}));
  if (isUnregisteredTokenResponse(response.status, result)) return { expired: true };
  return { failed: true, code: String(result.error?.status || response.status) };
}

export function isUnregisteredTokenResponse(status, result) {
  return status === 404
    || Boolean(status === 400 && result?.error?.details?.some(item =>
      item["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError"
      && item.errorCode === "UNREGISTERED"));
}

function productNames(order) {
  const items = Array.isArray(order.products) ? order.products : Array.isArray(order.items) ? order.items : [];
  const names = [...new Set(items.map(item => String(item?.productName || item?.name || "").trim()).filter(Boolean))];
  return names.length ? names.join(", ") : `order ${String(order.orderNumber || order.orderId || "")}`.trim();
}

function productPage(baseUrl, productId) {
  return new URL(`#product/${encodeURIComponent(productId)}`, baseUrl).href;
}

function safeAnnouncementUrl(actionUrl, baseUrl) {
  const link = String(actionUrl || "");
  if (link.startsWith("#")) return new URL(link, baseUrl).href;
  try {
    const target = new URL(link);
    const base = new URL(baseUrl);
    return target.protocol === "https:"
      && target.origin === base.origin
      && target.pathname.startsWith(base.pathname)
      ? target.href
      : base.href;
  } catch {
    return new URL(baseUrl).href;
  }
}

export function formatPushMessage(env, event, source) {
  const baseUrl = new URL(env.SITE_BASE_URL || "https://220twentygm.github.io/220/");
  let title = "";
  let body = "";
  let url = baseUrl.href;
  let image = "";

  if (event.type === "payment-approved" || event.type === "payment-rejected"
    || event.type === "order-confirmed" || event.type === "order-status"
    || event.type === "order-request-status" || event.type === "preorder-status") {
    const order = source;
    const names = productNames(order);
    if (event.type === "payment-approved") {
      title = "Two Twenty · Payment Approved!";
      body = `Your payment for ${names} has been confirmed.`;
    } else if (event.type === "payment-rejected") {
      title = "Two Twenty · Payment Update";
      body = `Your payment for ${names} could not be verified. Please contact our team for assistance.`;
    } else if (event.type === "order-confirmed") {
      title = "Two Twenty · Order Confirmed!";
      body = `Your order for ${names} has been confirmed.`;
    } else if (event.type === "order-status") {
      const status = String(event.orderStatus || "");
      title = `Two Twenty · ${status}`;
      body = `Your order for ${names} is now ${status.toLowerCase()}.`;
    } else if (event.type === "order-request-status") {
      const requestStatus = String(event.requestStatus || "");
      title = requestStatus === "Rejected"
        ? "Two Twenty · Request Update"
        : "Two Twenty · Request Under Review";
      body = requestStatus === "Rejected"
        ? String(order.statusNote || "Your order request was not accepted. Please contact our team if you need help.")
        : "Our team is reviewing your order request.";
    } else {
      const preorderStatus = String(event.preorderStatus || "");
      const productName = String(order.productName || "your pre-order");
      title = `Two Twenty · Pre-order ${preorderStatus}`;
      body = `Your pre-order for ${productName} is now ${preorderStatus.toLowerCase()}.`;
    }
    url = new URL("#account", baseUrl).href;
  } else if (event.type === "product-published" || event.type === "product-restocked") {
    const product = source;
    const productId = String(event.productId || "");
    title = event.type === "product-published" ? "Two Twenty · New Arrival" : "Two Twenty · Back in Stock";
    body = event.type === "product-published"
      ? `${String(product.name || "A new piece")} is now available.`
      : `${String(product.name || "A piece")} is available again.`;
    url = productPage(baseUrl, productId);
    image = String(product.images?.find?.(item => typeof item === "string" && item.startsWith("assets/products/")) || "");
  } else if (event.type === "announcement") {
    title = String(source.title || "Two Twenty · Store Update");
    body = String(source.message || "");
    url = safeAnnouncementUrl(source.actionUrl, baseUrl);
  }

  if (!title || !body) throw new Error(`Unsupported or incomplete push event type: ${String(event.type || "")}.`);
  return {
    eventId: String(event.id || ""),
    title: title.slice(0, 120),
    body: body.slice(0, 240),
    url,
    icon: image ? new URL(image, baseUrl).href : new URL("two-twenty-notification.svg", baseUrl).href
  };
}

async function readEventSource(env, token, event) {
  if (["payment-approved", "payment-rejected", "order-confirmed", "order-status"].includes(event.type)) {
    const result = await readDocument(env, token, `orders/${event.orderId}`);
    if (!result) return null;
    if (event.type === "payment-approved" && result.data.paymentStatus !== "Paid") return null;
    if (event.type === "payment-rejected" && result.data.paymentStatus !== "Rejected") return null;
    if (event.type === "order-status" && !["Preparing", "Ready", "Completed", "Cancelled"].includes(event.orderStatus)) return null;
    return { uid: String(result.data.customerUid || ""), data: result.data };
  }
  if (event.type === "order-request-status") {
    const result = await readDocument(env, token, `orderRequests/${event.requestId}`);
    if (!result) return null;
    if (!["Under review", "Rejected"].includes(event.requestStatus)) return null;
    return { uid: String(result.data.customerUid || ""), data: result.data };
  }
  if (event.type === "preorder-status") {
    const result = await readDocument(env, token, `preorders/${event.preorderId}`);
    if (!result) return null;
    if (!["Confirmed", "Processing", "Ready for Delivery", "Delivered", "Cancelled"].includes(event.preorderStatus)) return null;
    return { uid: String(result.data.customerUid || ""), data: result.data };
  }
  if (event.type === "product-published" || event.type === "product-restocked") {
    const result = await readDocument(env, token, `products/${event.productId}`);
    if (!result || result.data.active !== true || result.data.storefrontVisible !== true
      || result.data.comingSoon === true) return null;
    if (event.type === "product-restocked"
      && !(Array.isArray(result.data.variants) && result.data.variants.some(variant => Number(variant.stock) > 0))) return null;
    return { uid: "", data: result.data };
  }
  if (event.type === "announcement") {
    const result = await readDocument(env, token, `announcements/${event.announcementId}`);
    if (!result || !["general", "promotion", "important"].includes(result.data.type)
      || result.data.audience !== "all") return null;
    return { uid: "", data: result.data };
  }
  return null;
}

function eventQuery(now) {
  return {
    from: [{ collectionId: "pushEvents" }],
    where: {
      fieldFilter: {
        field: { fieldPath: "nextAttemptAt" },
        op: "LESS_THAN_OR_EQUAL",
        value: { timestampValue: now.toISOString() }
      }
    },
    orderBy: [{ field: { fieldPath: "nextAttemptAt" }, direction: "ASCENDING" }],
    limit: MAX_EVENTS_PER_RUN
  };
}

function subscriptionQuery(uid, cursor) {
  const query = {
    from: [{ collectionId: "pushSubscriptions" }],
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    limit: MAX_SUBSCRIPTIONS_PER_PAGE
  };
  if (uid) {
    query.where = {
      fieldFilter: {
        field: { fieldPath: "uid" },
        op: "EQUAL",
        value: { stringValue: uid }
      }
    };
  } else {
    query.where = {
      fieldFilter: {
        field: { fieldPath: "enabled" },
        op: "EQUAL",
        value: { booleanValue: true }
      }
    };
  }
  if (cursor) {
    query.startAt = {
      values: [{ referenceValue: cursor }],
      before: false
    };
  }
  return query;
}

export function isSubscriptionEligible(subscription, uid) {
  return subscription?.enabled === true
    && (!uid || subscription.uid === uid)
    && typeof subscription.token === "string"
    && subscription.token.length > 0;
}

function validPushEvent(event) {
  if (!event || !["pending", "processing"].includes(event.status) || typeof event.type !== "string") return false;
  if (["payment-approved", "payment-rejected", "order-confirmed"].includes(event.type)) return validDocumentId(event.orderId);
  if (event.type === "order-status") {
    return validDocumentId(event.orderId) && ["Preparing", "Ready", "Completed", "Cancelled"].includes(event.orderStatus);
  }
  if (event.type === "order-request-status") {
    return validDocumentId(event.requestId) && ["Under review", "Rejected"].includes(event.requestStatus);
  }
  if (event.type === "preorder-status") {
    return validDocumentId(event.preorderId)
      && ["Confirmed", "Processing", "Ready for Delivery", "Delivered", "Cancelled"].includes(event.preorderStatus);
  }
  if (["product-published", "product-restocked"].includes(event.type)) return validDocumentId(event.productId);
  return event.type === "announcement" && validDocumentId(event.announcementId);
}

async function patchEvent(env, token, entry, fields, options = {}) {
  return patchDocument(env, token, `pushEvents/${documentId(entry.document)}`, fields, {
    ...options,
    updateTime: entry.document.updateTime
  });
}

async function claimEvent(env, token, entry, now) {
  const leaseUntil = new Date(now.getTime() + LEASE_MILLISECONDS);
  try {
    await patchEvent(env, token, entry, {
      status: "processing",
      leaseUntil,
      nextAttemptAt: leaseUntil
    });
    return true;
  } catch (error) {
    if (error.status === 409 || error.status === 412) return false;
    throw error;
  }
}

async function processEvent(env, token, entry, now) {
  const event = { ...entry.data, id: documentId(entry.document) };
  if (!validPushEvent(event)) {
    await patchEvent(env, token, entry, {
      status: "failed",
      lastErrorCode: "invalid_event",
      failedAt: now
    }, { deleteFields: ["nextAttemptAt", "leaseUntil"] });
    return;
  }

  const target = await readEventSource(env, token, event);
  if (!target || (!target.uid && event.type !== "product-published"
      && event.type !== "product-restocked" && event.type !== "announcement")) {
    await patchEvent(env, token, entry, {
      status: "sent",
      sentAt: now,
      deliveredCount: 0
    }, { deleteFields: ["nextAttemptAt", "leaseUntil"] });
    return;
  }

  const message = formatPushMessage(env, event, target.data);
  const subscriptions = await queryDocuments(env, token, subscriptionQuery(
    target.uid,
    String(entry.data.subscriptionCursor || "")
  ));
  const active = subscriptions.filter(subscription => isSubscriptionEligible(subscription.data, target.uid));

  if (!subscriptions.length) {
    console.warn("Push event has no device subscriptions.", {
      eventType: event.type,
      subscriptionCount: 0
    });
    await patchEvent(env, token, entry, {
      status: "sent",
      sentAt: now,
      deliveredCount: Number(entry.data.deliveredCount || 0)
    }, { deleteFields: ["nextAttemptAt", "leaseUntil"] });
    return;
  }

  const outcomes = [];
  for (let offset = 0; offset < active.length; offset += 5) {
    const batch = await Promise.all(active.slice(offset, offset + 5).map(async subscription => ({
      subscription,
      outcome: await sendToFcm(env, token, subscription.data.token, message)
    })));
    outcomes.push(...batch);
  }
  const expired = outcomes.filter(item => item.outcome.expired);
  for (const item of expired) {
    await deleteDocument(env, token, item.subscription.document.name.replace(
      `${firebaseBase(env)}/`,
      ""
    ));
  }
  const failures = outcomes.filter(item => item.outcome.failed);
  console.info("Push delivery attempt completed.", {
    eventType: event.type,
    subscriptionCount: active.length,
    acceptedCount: outcomes.filter(item => item.outcome.delivered).length,
    expiredCount: expired.length,
    failedCount: failures.length,
    failureCodes: [...new Set(failures.map(item => item.outcome.code))]
  });
  const attempts = Number(entry.data.attempts || 0) + (failures.length ? 1 : 0);
  if (failures.length && attempts >= MAX_ATTEMPTS) {
    await patchEvent(env, token, entry, {
      status: "failed",
      attempts,
      lastErrorCode: failures[0].outcome.code,
      failedAt: now
    }, { deleteFields: ["nextAttemptAt", "leaseUntil"] });
    return;
  }
  if (failures.length) {
    const backoffMinutes = Math.min(60, 2 ** attempts);
    await patchEvent(env, token, entry, {
      status: "pending",
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffMinutes * 60 * 1000),
      lastErrorCode: failures[0].outcome.code
    }, { deleteFields: ["leaseUntil"] });
    return;
  }

  const lastSubscription = subscriptions[subscriptions.length - 1];
  const hasMore = subscriptions.length === MAX_SUBSCRIPTIONS_PER_PAGE;
  const deliveredCount = Number(entry.data.deliveredCount || 0)
    + outcomes.filter(item => item.outcome.delivered).length;
  if (hasMore && lastSubscription) {
    await patchEvent(env, token, entry, {
      status: "pending",
      subscriptionCursor: lastSubscription.document.name,
      deliveredCount,
      nextAttemptAt: now
    }, { deleteFields: ["leaseUntil"] });
    return;
  }
  await patchEvent(env, token, entry, {
    status: "sent",
    sentAt: now,
    deliveredCount
  }, { deleteFields: ["nextAttemptAt", "leaseUntil", "subscriptionCursor"] });
}

async function runScheduled(env) {
  const token = await getAccessToken(env);
  const now = new Date();
  const dueEvents = await queryDocuments(env, token, eventQuery(now));
  if (!dueEvents.length) return;
  const entry = dueEvents[0];
  if (!await claimEvent(env, token, entry, now)) return;
  const claimed = {
    ...entry,
    data: { ...entry.data, status: "processing" },
    document: {
      ...entry.document,
      updateTime: new Date(now.getTime() + 1).toISOString()
    }
  };
  const latest = await readDocument(env, token, `pushEvents/${documentId(entry.document)}`);
  if (!latest) return;
  const claimedEntry = {
    ...claimed,
    data: latest.data,
    document: latest.document
  };
  try {
    await processEvent(env, token, claimedEntry, now);
  } catch (error) {
    const attempts = Number(latest.data.attempts || 0) + 1;
    const fields = attempts >= MAX_ATTEMPTS
      ? {
        status: "failed",
        attempts,
        lastErrorCode: String(error.status || "worker_error"),
        failedAt: now
      }
      : {
        status: "pending",
        attempts,
        lastErrorCode: String(error.status || "worker_error"),
        nextAttemptAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60 * 1000)
      };
    await patchEvent(env, token, claimedEntry, fields, {
      deleteFields: ["leaseUntil", ...(attempts >= MAX_ATTEMPTS ? ["nextAttemptAt"] : [])]
    });
  }
}

export default {
  async fetch() {
    return new Response("Two Twenty push delivery worker is running.", {
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  },
  async scheduled(_controller, env) {
    await runScheduled(env);
  }
};
