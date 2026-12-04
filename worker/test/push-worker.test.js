import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, verify } from "node:crypto";
import worker, { formatPushMessage, isSubscriptionEligible, isUnregisteredTokenResponse } from "../index.js";

const env = { SITE_BASE_URL: "https://220twentygm.github.io/220/" };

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
