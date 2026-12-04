import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { runInNewContext } from "node:vm";
import worker, { formatPushMessage, isSubscriptionEligible, isUnregisteredTokenResponse } from "../index.js";

const env = { SITE_BASE_URL: "https://220twentygm.github.io/220/" };

async function runScheduledScenario(t, {
  eventId,
  eventFields,
  sourcePath,
  sourceFields,
  subscriptions,
  fcmStatus = 200,
  fcmResponse = { name: "projects/test-project/messages/message-1" }
}) {
  const firestoreBase = "https://firestore.googleapis.com/v1/projects/test-project/databases/(default)/documents";
  const eventName = `${firestoreBase}/pushEvents/${eventId}`;
  let eventDocument = {
    name: eventName,
    fields: eventFields,
    updateTime: "2026-12-03T12:00:00.000Z"
  };
  const sentMessages = [];
  const patches = [];
  const deletedDocuments = [];
  const deliveryLogs = [];
  const originalFetch = globalThis.fetch;
  const originalConsoleInfo = console.info;
  const originalConsoleWarn = console.warn;
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.info = originalConsoleInfo;
    console.warn = originalConsoleWarn;
  });
  console.info = (...args) => deliveryLogs.push(["info", ...args]);
  console.warn = (...args) => deliveryLogs.push(["warn", ...args]);
  const response = (body, status = 200) => new Response(
    body === null ? null : JSON.stringify(body),
    { status, headers: { "content-type": "application/json" } }
  );
  const queryDocument = (id, fields, collectionId) => ({
    name: `${firestoreBase}/${collectionId}/${id}`,
    fields,
    updateTime: "2026-12-03T12:00:00.000Z"
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.href === "https://oauth2.googleapis.com/token") {
      return response({ access_token: "unit-test-access-token", expires_in: 3600 });
    }
    if (url.hostname === "firestore.googleapis.com"
      && url.pathname.endsWith("/documents:runQuery")) {
      const request = JSON.parse(init.body);
      const collectionId = request.structuredQuery.from[0].collectionId;
      if (collectionId === "pushEvents") return response([{ document: eventDocument }]);
      if (collectionId === "pushSubscriptions") {
        return response(subscriptions.map(item => ({
          document: queryDocument(item.id, item.fields, "pushSubscriptions")
        })));
      }
    }
    if (url.hostname === "firestore.googleapis.com" && init.method === "PATCH") {
      const request = JSON.parse(init.body);
      patches.push(request.fields);
      eventDocument = {
        ...eventDocument,
        fields: { ...eventDocument.fields, ...request.fields },
        updateTime: new Date(Date.parse(eventDocument.updateTime) + 1000).toISOString()
      };
      return response(eventDocument);
    }
    if (url.hostname === "firestore.googleapis.com" && init.method === "DELETE") {
      deletedDocuments.push(url.pathname);
      return response(null, 204);
    }
    if (url.hostname === "firestore.googleapis.com"
      && url.pathname.endsWith(`/pushEvents/${eventId}`)) {
      return response(eventDocument);
    }
    if (url.hostname === "firestore.googleapis.com" && url.pathname.endsWith(`/${sourcePath}`)) {
      return response(queryDocument(sourcePath, sourceFields, sourcePath.split("/")[0]));
    }
    if (url.hostname === "fcm.googleapis.com") {
      sentMessages.push(JSON.parse(init.body));
      return response(fcmResponse, fcmStatus);
    }
    assert.fail(`Unexpected request: ${init.method || "GET"} ${url.href}`);
  };

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  await worker.scheduled({}, {
    FIREBASE_PROJECT_ID: "test-project",
    SITE_BASE_URL: env.SITE_BASE_URL,
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "push-worker@test-project.iam.gserviceaccount.com",
      private_key: privateKey
    })
  });
  return { eventDocument, sentMessages, patches, deletedDocuments, deliveryLogs };
}

test("payment notifications use Two Twenty branding, the correct product, and the account page", () => {
  const message = formatPushMessage(env, {
    id: "payment-approved-order-1",
    type: "payment-approved"
  }, {
    orderNumber: "220-ORDER01",
    products: [{ productName: "Dialled Tee" }]
  });

  assert.equal(message.title, "Two Twenty · Payment Approved!");
  assert.equal(message.body, "Your payment for Dialled Tee has been confirmed.");
  assert.equal(message.url, "https://220twentygm.github.io/220/#account");
  assert.equal(message.eventId, "payment-approved-order-1");
});

test("product notifications link to the matching product and reject external announcement destinations", () => {
  const productMessage = formatPushMessage(env, {
    id: "product-restocked-p1",
    type: "product-restocked",
    productId: "tee-1"
  }, {
    name: "Dialled Tee",
    images: ["assets/products/dialled-tee.jpg"]
  });
  const announcementMessage = formatPushMessage(env, {
    id: "announcement-1",
    type: "announcement"
  }, {
    title: "Store update",
    message: "New hours this week.",
    actionUrl: "https://example.com/other"
  });

  assert.equal(productMessage.url, "https://220twentygm.github.io/220/#product/tee-1");
  assert.equal(productMessage.icon, "https://220twentygm.github.io/220/assets/products/dialled-tee.jpg");
  assert.equal(announcementMessage.url, env.SITE_BASE_URL);
});

test("subscription filtering never selects another customer's device", () => {
  assert.equal(isSubscriptionEligible({ uid: "customer-a", enabled: true, token: "token-a" }, "customer-a"), true);
  assert.equal(isSubscriptionEligible({ uid: "customer-b", enabled: true, token: "token-b" }, "customer-a"), false);
  assert.equal(isSubscriptionEligible({ uid: "customer-a", enabled: false, token: "token-a" }, "customer-a"), false);
});

test("expired FCM tokens are identified without treating payload errors as expired", () => {
  assert.equal(isUnregisteredTokenResponse(404, {}), true);
  assert.equal(isUnregisteredTokenResponse(400, {
    error: {
      details: [{
        "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
        errorCode: "UNREGISTERED"
      }]
    }
  }), true);
  assert.equal(isUnregisteredTokenResponse(400, { error: { status: "INVALID_ARGUMENT" } }), false);
});

test("the Firebase service worker displays data-only background messages", async () => {
  const source = await readFile(new URL("../../public/firebase-messaging-sw.js", import.meta.url), "utf8");
  let backgroundHandler;
  let initializedConfig;
  const shownNotifications = [];
  const importedScripts = [];
  const scope = "https://220twentygm.github.io/220/";
  runInNewContext(source, {
    importScripts: (...scripts) => importedScripts.push(...scripts),
    firebase: {
      initializeApp: config => { initializedConfig = config; },
      messaging: () => ({
        onBackgroundMessage: callback => { backgroundHandler = callback; }
      })
    },
    self: {
      registration: {
        scope,
        showNotification: async (title, options) => shownNotifications.push({ title, options })
      },
      addEventListener: () => {}
    },
    URL,
    Promise
  });

  assert.ok(importedScripts.some(script => script.includes("firebase-messaging-compat.js")));
  assert.equal(initializedConfig.projectId, "twenty-10fb9");
  assert.equal(typeof backgroundHandler, "function");
  await backgroundHandler({ data: {
    title: "Two Twenty · Ready",
    body: "Your order is ready.",
    url: `${scope}#account`,
    icon: `${scope}two-twenty-notification.svg`,
    eventId: "order-status-order-1-ready"
  } });

  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, "Two Twenty · Ready");
  assert.equal(shownNotifications[0].options.body, "Your order is ready.");
  assert.equal(shownNotifications[0].options.tag, "order-status-order-1-ready");
  assert.equal(shownNotifications[0].options.renotify, false);
  assert.equal(shownNotifications[0].options.data.url, `${scope}#account`);
});

test("Google OAuth failures log safe diagnostics and use a correctly signed service-account JWT", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const credentials = {
    client_email: "push-worker@test-project.iam.gserviceaccount.com",
    private_key: privateKey
  };
  const serializedCredentials = JSON.stringify(credentials);
  const logs = [];
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  });
  console.error = (...args) => logs.push(args);
  globalThis.fetch = async (input, init = {}) => {
    assert.equal(new URL(input).href, "https://oauth2.googleapis.com/token");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["content-type"], "application/x-www-form-urlencoded");
    const form = new URLSearchParams(init.body);
    assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    const assertion = form.get("assertion");
    const [headerPart, claimPart, signaturePart] = assertion.split(".");
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(claimPart, "base64url").toString("utf8"));
    assert.deepEqual(header, { alg: "RS256", typ: "JWT" });
    assert.equal(claims.iss, credentials.client_email);
    assert.equal(claims.scope, [
      "https://www.googleapis.com/auth/datastore",
      "https://www.googleapis.com/auth/firebase.messaging"
    ].join(" "));
    assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
    assert.ok(Math.abs(claims.iat - Math.floor(Date.now() / 1000)) <= 1);
    assert.equal(claims.exp, claims.iat + 3600);
    assert.equal(verify(
      "RSA-SHA256",
      Buffer.from(`${headerPart}.${claimPart}`),
      publicKey,
      Buffer.from(signaturePart, "base64url")
    ), true);
    return new Response(JSON.stringify({
      error: "invalid_grant",
      error_description: `Invalid JWT: ${assertion} ${privateKey} ${serializedCredentials}`
    }), { status: 400, headers: { "content-type": "application/json" } });
  };

  await assert.rejects(worker.scheduled({}, {
    FIREBASE_PROJECT_ID: "test-project",
    GOOGLE_SERVICE_ACCOUNT_JSON: serializedCredentials
  }), /Google OAuth token request failed\./);

  assert.deepEqual(logs, [[
    "Google OAuth token request failed.",
    {
      status: 400,
      error: "invalid_grant",
      error_description: "Invalid JWT: [REDACTED] [REDACTED] [REDACTED]"
    }
  ]]);
  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes(privateKey), false);
  assert.equal(serializedLogs.includes(serializedCredentials), false);
});

test("scheduled delivery sends an order event only to the matching customer's devices", async t => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const firestoreBase = "https://firestore.googleapis.com/v1/projects/test-project/databases/(default)/documents";
  const eventName = `${firestoreBase}/pushEvents/order-status-order-1-ready`;
  const eventFields = {
    type: { stringValue: "order-status" },
    orderId: { stringValue: "order-1" },
    orderStatus: { stringValue: "Ready" },
    status: { stringValue: "pending" },
    attempts: { integerValue: "0" },
    nextAttemptAt: { timestampValue: "2026-12-03T11:59:00.000Z" }
  };
  const document = (name, fields, updateTime = "2026-12-03T12:00:00.000Z") => ({
    name,
    fields,
    updateTime
  });
  const makeResponse = (body, status = 200) => new Response(
    body === null ? null : JSON.stringify(body),
    { status, headers: { "content-type": "application/json" } }
  );
  const sentTokens = [];
  const sentMessages = [];
  const patches = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.href === "https://oauth2.googleapis.com/token") {
      return makeResponse({ access_token: "unit-test-access-token", expires_in: 3600 });
    }
    if (url.hostname === "firestore.googleapis.com" && url.pathname.endsWith("/documents:runQuery")) {
      const request = JSON.parse(init.body);
      const collectionId = request.structuredQuery.from[0].collectionId;
      if (collectionId === "pushEvents") {
        return makeResponse([{ document: document(eventName, eventFields) }]);
      }
      return makeResponse([
        { document: document(`${firestoreBase}/pushSubscriptions/device-a`, {
          uid: { stringValue: "customer-a" },
          token: { stringValue: "token-a" },
          enabled: { booleanValue: true }
        }) },
        { document: document(`${firestoreBase}/pushSubscriptions/device-b`, {
          uid: { stringValue: "customer-b" },
          token: { stringValue: "token-b" },
          enabled: { booleanValue: true }
        }) }
      ]);
    }
    if (url.hostname === "firestore.googleapis.com"
      && init.method !== "PATCH"
      && url.pathname.endsWith("/pushEvents/order-status-order-1-ready")) {
      return makeResponse(document(eventName, { ...eventFields, status: { stringValue: "processing" } }, "2026-12-03T12:01:00.000Z"));
    }
    if (url.hostname === "firestore.googleapis.com"
      && init.method !== "PATCH"
      && url.pathname.endsWith("/orders/order-1")) {
      return makeResponse(document(`${firestoreBase}/orders/order-1`, {
        customerUid: { stringValue: "customer-a" },
        status: { stringValue: "Ready" },
        orderNumber: { stringValue: "220-ORDER01" },
        products: { arrayValue: { values: [{
          mapValue: { fields: { productName: { stringValue: "Dialled Tee" } } }
        }] } }
      }));
    }
    if (url.hostname === "firestore.googleapis.com" && init.method === "PATCH") {
      patches.push(JSON.parse(init.body));
      return makeResponse({ name: eventName });
    }
    if (url.hostname === "fcm.googleapis.com") {
      const request = JSON.parse(init.body);
      sentTokens.push(request.message.token);
      sentMessages.push(request.message.data);
      return makeResponse({ name: "projects/test-project/messages/message-1" });
    }
    assert.fail(`Unexpected request: ${init.method || "GET"} ${url.href}`);
  };

  await worker.scheduled({}, {
    FIREBASE_PROJECT_ID: "test-project",
    SITE_BASE_URL: env.SITE_BASE_URL,
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "push-worker@test-project.iam.gserviceaccount.com",
      private_key: privateKey
    })
  });

  assert.deepEqual(sentTokens, ["token-a"]);
  assert.equal(sentMessages[0].title, "Two Twenty · Ready");
  assert.equal(sentMessages[0].body, "Your order for Dialled Tee is now ready.");
  assert.equal(patches.length, 2, "the event is claimed and then marked delivered");
});

test("scheduled delivery sends general announcements to enabled devices with a displayable FCM payload", async t => {
  const result = await runScheduledScenario(t, {
    eventId: "announcement-general-1",
    eventFields: {
      type: { stringValue: "announcement" },
      announcementId: { stringValue: "announcement-1" },
      status: { stringValue: "pending" },
      attempts: { integerValue: "0" },
      nextAttemptAt: { timestampValue: "2026-12-03T11:59:00.000Z" }
    },
    sourcePath: "announcements/announcement-1",
    sourceFields: {
      type: { stringValue: "general" },
      audience: { stringValue: "all" },
      title: { stringValue: "Store update" },
      message: { stringValue: "New arrivals are available." },
      actionUrl: { stringValue: "#shop" }
    },
    subscriptions: [
      { id: "device-a", fields: {
        uid: { stringValue: "customer-a" },
        token: { stringValue: "token-a" },
        enabled: { booleanValue: true }
      } },
      { id: "device-b", fields: {
        uid: { stringValue: "customer-b" },
        token: { stringValue: "token-b" },
        enabled: { booleanValue: false }
      } }
    ]
  });

  assert.equal(result.sentMessages.length, 1);
  const { message } = result.sentMessages[0];
  assert.equal(message.token, "token-a");
  assert.equal(message.notification, undefined, "the service worker displays the data-only message");
  assert.equal(message.data.title, "Store update");
  assert.equal(message.data.body, "New arrivals are available.");
  assert.equal(message.data.url, `${env.SITE_BASE_URL}#shop`);
  assert.equal(message.webpush.headers.TTL, "86400");
  assert.equal(result.eventDocument.fields.status.stringValue, "sent");
  assert.equal(result.eventDocument.fields.deliveredCount.integerValue, "1");
  assert.deepEqual(result.deliveryLogs[0], ["info", "Push delivery attempt completed.", {
    eventType: "announcement",
    subscriptionCount: 1,
    acceptedCount: 1,
    expiredCount: 0,
    failedCount: 0,
    failureCodes: []
  }]);
  assert.equal(JSON.stringify(result.deliveryLogs).includes("token-a"), false);
});

test("temporary FCM failures keep the event pending and schedule a retry", async t => {
  const result = await runScheduledScenario(t, {
    eventId: "order-confirmed-order-1",
    eventFields: {
      type: { stringValue: "order-confirmed" },
      orderId: { stringValue: "order-1" },
      status: { stringValue: "pending" },
      attempts: { integerValue: "0" },
      nextAttemptAt: { timestampValue: "2026-12-03T11:59:00.000Z" }
    },
    sourcePath: "orders/order-1",
    sourceFields: {
      customerUid: { stringValue: "customer-a" },
      orderNumber: { stringValue: "220-ORDER01" },
      products: { arrayValue: { values: [{
        mapValue: { fields: { productName: { stringValue: "Dialled Tee" } } }
      }] } }
    },
    subscriptions: [{ id: "device-a", fields: {
      uid: { stringValue: "customer-a" },
      token: { stringValue: "token-a" },
      enabled: { booleanValue: true }
    } }],
    fcmStatus: 503,
    fcmResponse: { error: { status: "UNAVAILABLE" } }
  });

  assert.equal(result.sentMessages.length, 1);
  assert.equal(result.eventDocument.fields.status.stringValue, "pending");
  assert.equal(result.eventDocument.fields.attempts.integerValue, "1");
  assert.equal(result.eventDocument.fields.lastErrorCode.stringValue, "UNAVAILABLE");
  assert.ok(Date.parse(result.eventDocument.fields.nextAttemptAt.timestampValue) > Date.now());
  assert.equal("sentAt" in result.eventDocument.fields, false);
  assert.equal(result.deliveryLogs[0][0], "info");
  assert.deepEqual(result.deliveryLogs[0][2], {
    eventType: "order-confirmed",
    subscriptionCount: 1,
    acceptedCount: 0,
    expiredCount: 0,
    failedCount: 1,
    failureCodes: ["UNAVAILABLE"]
  });
  assert.equal(JSON.stringify(result.deliveryLogs).includes("token-a"), false);
});

test("expired FCM tokens are removed instead of being retried", async t => {
  const result = await runScheduledScenario(t, {
    eventId: "announcement-expired-1",
    eventFields: {
      type: { stringValue: "announcement" },
      announcementId: { stringValue: "announcement-1" },
      status: { stringValue: "pending" },
      attempts: { integerValue: "0" },
      nextAttemptAt: { timestampValue: "2026-12-03T11:59:00.000Z" }
    },
    sourcePath: "announcements/announcement-1",
    sourceFields: {
      type: { stringValue: "important" },
      audience: { stringValue: "all" },
      title: { stringValue: "Store update" },
      message: { stringValue: "A store update." }
    },
    subscriptions: [{ id: "device-expired", fields: {
      uid: { stringValue: "customer-a" },
      token: { stringValue: "expired-token" },
      enabled: { booleanValue: true }
    } }],
    fcmStatus: 404,
    fcmResponse: { error: { status: "NOT_FOUND" } }
  });

  assert.equal(result.deletedDocuments.length, 1);
  assert.ok(result.deletedDocuments[0].endsWith("/pushSubscriptions/device-expired"));
  assert.equal(result.eventDocument.fields.status.stringValue, "sent");
  assert.equal(result.eventDocument.fields.deliveredCount.integerValue, "0");
  assert.deepEqual(result.deliveryLogs[0][2], {
    eventType: "announcement",
    subscriptionCount: 1,
    acceptedCount: 0,
    expiredCount: 1,
    failedCount: 0,
    failureCodes: []
  });
});
