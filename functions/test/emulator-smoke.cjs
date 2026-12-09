const firestoreHost = process.env.TEST_FIRESTORE_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const authHost = process.env.TEST_AUTH_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const functionsHost = process.env.TEST_FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
process.env.FIRESTORE_EMULATOR_HOST = firestoreHost;

const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { hasTrustedVerifiedEmail } = require("../auth-policy");

initializeApp({ projectId: "demo-twotwenty" });
const db = getFirestore();

async function createAuthUser(email) {
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "TestPass123!", returnSecureToken: true })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(result));
  return result;
}

async function signInAuthUser(email) {
  const signInResponse = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "TestPass123!", returnSecureToken: true })
  });
  const signInResult = await signInResponse.json();
  if (!signInResponse.ok) throw new Error(JSON.stringify(signInResult));
  return signInResult;
}

async function verifyAuthUser(user) {
  await getAuth().updateUser(user.localId, { emailVerified: true });
  const signInResult = await signInAuthUser(user.email);
  const tokenPayload = JSON.parse(Buffer.from(signInResult.idToken.split(".")[1], "base64url").toString("utf8"));
  assert.equal(tokenPayload.email_verified, true, "verified test customer should receive an email-verified auth token");
  return signInResult;
}

async function callFunction(name, data, token) {
  const response = await fetch(`http://${functionsHost}/demo-twotwenty/us-central1/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ data })
  });
  const result = await response.json();
  if (!response.ok || result.error) {
    const error = new Error(result.error?.message || JSON.stringify(result));
    error.status = result.error?.status;
    throw error;
  }
  return result.result;
}

async function commitFirestoreDocument(firestoreApi, path, fields, serverTimestampFields, token, createOnly = false) {
  const document = {
    name: `projects/demo-twotwenty/databases/(default)/documents/${path}`,
    fields
  };
  const write = {
    update: document,
    updateMask: { fieldPaths: Object.keys(fields) },
    updateTransforms: serverTimestampFields.map(fieldPath => ({
      fieldPath,
      setToServerValue: "REQUEST_TIME"
    }))
  };
  if (createOnly) write.currentDocument = { exists: false };
  return fetch(`${firestoreApi}:commit`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ writes: [write] })
  });
}

async function queryProducts(firestoreApi, filters, token) {
  const structuredQuery = { from: [{ collectionId: "products" }] };
  if (filters.length) {
    structuredQuery.where = {
      compositeFilter: {
        op: "AND",
        filters: filters.map(([fieldPath, op, value]) => ({
          fieldFilter: { field: { fieldPath }, op, value }
        }))
      }
    };
  }
  const response = await fetch(`${firestoreApi}:runQuery`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ structuredQuery })
  });
  const body = await response.text();
  return { response, body, results: response.ok ? JSON.parse(body) : [] };
}

function variantFields(stock) {
  return {
    arrayValue: {
      values: [{
        mapValue: {
          fields: {
            id: { stringValue: "m-black" },
            size: { stringValue: "M" },
            color: { stringValue: "Black" },
            stock: { integerValue: String(stock) }
          }
        }
      }]
    }
  };
}

async function main() {
  assert.equal(hasTrustedVerifiedEmail({
    email: "google@example.test",
    emailVerified: true,
    providerData: [{ providerId: "google.com" }]
  }), true, "Firebase-confirmed Google identities with verified email are trusted");
  assert.equal(hasTrustedVerifiedEmail({
    email: "google-unverified@example.test",
    emailVerified: false,
    providerData: [{ providerId: "google.com" }]
  }), false, "Google provider metadata cannot bypass an unverified Auth email");
  assert.equal(hasTrustedVerifiedEmail({
    email: "password@example.test",
    emailVerified: false,
    providerData: [{ providerId: "password" }]
  }), false, "unverified email/password accounts remain blocked");
  assert.equal(hasTrustedVerifiedEmail({
    email: "password-verified@example.test",
    emailVerified: true,
    providerData: [{ providerId: "password" }]
  }), true, "verified email/password accounts retain access");
  assert.equal(hasTrustedVerifiedEmail({
    email: "other-provider@example.test",
    emailVerified: true,
    providerData: [{ providerId: "untrusted-provider" }]
  }), false, "an unrecognized sign-in provider does not inherit customer verification access");

  const adminUser = await verifyAuthUser(await createAuthUser("admin@example.test"));
  const unverifiedAdmin = await createAuthUser("unverified-admin@example.test");
  const unverifiedCustomer = await createAuthUser("unverified-customer@example.test");
  const customer = await verifyAuthUser(await createAuthUser("customer@example.test"));
  const otherCustomer = await verifyAuthUser(await createAuthUser("other-customer@example.test"));
  const deliveryAgent = await verifyAuthUser(await createAuthUser("delivery-agent@example.test"));
  await db.doc(`admins/${adminUser.localId}`).set({ role: "admin", createdAt: FieldValue.serverTimestamp() });
  await db.doc(`admins/${unverifiedAdmin.localId}`).set({ role: "admin", createdAt: FieldValue.serverTimestamp() });
  await db.doc("settings/store").set({
    currency: "GMD",
    availablePaymentMethods: ["Test method"],
    deliverySettings: { deliveryFee: 5, instructions: "" }
  });
  await db.doc("settings/internal").set({ internalNote: "private" });
  await db.doc("products/smoke-product").set({
    name: "Smoke Product",
    description: "Local emulator test product",
    price: 20,
    categoryId: "smoke-category",
    storefrontVisible: true,
    images: [],
    active: true,
    wavePaymentUrl: null,
    featured: false,
    newArrival: false,
    sizes: ["M"],
    colors: ["Black"],
    variants: [{ id: "m-black", size: "M", color: "Black", stock: 3 }],
    preorderEnabled: false,
    preorderLimit: 5,
    preorderReserved: 0,
    expectedArrival: "2026-12-15",
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  await db.doc("products/inactive-product").set({ name: "Inactive", active: false });
  await db.doc("categories/smoke-category").set({ name: "Visible category", active: true });
  await db.doc("categories/smoke-coming-soon").set({ name: "Coming soon category", active: true, availability: "COMING SOON" });
  await db.doc("categories/main-mens").set({ name: "Men's", active: true, isDefault: true });
  await db.doc(`users/${customer.localId}/notifications/smoke-notification`).set({
    type: "order_status",
    title: "Test update",
    message: "Local notification dismissal test.",
    readAt: null,
    createdAt: FieldValue.serverTimestamp()
  });
  await db.doc("announcements/smoke-announcement").set({
    title: "Test announcement",
    message: "Local announcement dismissal test.",
    createdAt: FieldValue.serverTimestamp()
  });
  await db.doc(`users/${customer.localId}/announcementReads/smoke-announcement`).set({
    announcementId: "smoke-announcement",
    readAt: null
  });
  await db.doc("products/coming-soon-product").set({
    name: "Coming Soon Product",
    active: true,
    categoryId: "smoke-coming-soon",
    storefrontVisible: false,
    wavePaymentUrl: null
  });
  await db.doc("categories/inactive-category").set({ name: "Inactive category", active: false });
  await callFunction("saveDeliverySettings", {
    deliveryWhatsAppNumber: "+2208712345",
    deliveryFee: 5,
    deliveryInstructions: "",
    deliveryZones: [],
    deliveryAgentUid: deliveryAgent.localId,
    deliveryAgentEnabled: true
  }, adminUser.idToken);
  assert.equal((await db.doc(`deliveryAgents/${deliveryAgent.localId}`).get()).data().active, true, "the administrator can configure an eligible delivery agent");

  const firestoreApi = `http://${firestoreHost}/v1/projects/demo-twotwenty/databases/(default)/documents`;
  const subscriptionId = "customer-device-smoke-test";
  const subscriptionWrite = await commitFirestoreDocument(
    firestoreApi,
    `pushSubscriptions/${subscriptionId}`,
    {
      uid: { stringValue: customer.localId },
      token: { stringValue: "emulator-push-token" },
      enabled: { booleanValue: true },
      userAgent: { stringValue: "emulator test" }
    },
    ["createdAt", "updatedAt"],
    customer.idToken,
    true
  );
  assert.equal(subscriptionWrite.status, 200, "a verified customer can register their own push subscription");
  assert.equal((await fetch(`${firestoreApi}/pushSubscriptions/${subscriptionId}`, {
    headers: { authorization: `Bearer ${otherCustomer.idToken}` }
  })).status, 403, "customers cannot read another customer's push token");
  const forgedSubscription = await commitFirestoreDocument(
    firestoreApi,
    "pushSubscriptions/forged-device",
    {
      uid: { stringValue: otherCustomer.localId },
      token: { stringValue: "forged-token" },
      enabled: { booleanValue: true },
      userAgent: { stringValue: "emulator test" }
    },
    ["createdAt", "updatedAt"],
    customer.idToken,
    true
  );
  assert.equal(forgedSubscription.status, 403, "customers cannot register a push subscription for another account");
  const forbiddenPushEvent = await commitFirestoreDocument(
    firestoreApi,
    "pushEvents/forged-event",
    {
      type: { stringValue: "payment-approved" },
      orderId: { stringValue: "customer-order" },
      status: { stringValue: "pending" },
      attempts: { integerValue: "0" }
    },
    ["createdAt", "nextAttemptAt"],
    customer.idToken,
    true
  );
  assert.equal(forbiddenPushEvent.status, 403, "customers cannot enqueue administrative push notifications");
  const adminPushEvent = await commitFirestoreDocument(
    firestoreApi,
    "pushEvents/admin-smoke-event",
    {
      type: { stringValue: "payment-approved" },
      orderId: { stringValue: "smoke-order" },
      status: { stringValue: "pending" },
      attempts: { integerValue: "0" }
    },
    ["createdAt", "nextAttemptAt"],
    adminUser.idToken,
    true
  );
  assert.equal(adminPushEvent.status, 200, "an authorized admin can enqueue a validated push event");
  await db.doc(`users/${unverifiedCustomer.localId}`).set({
    uid: unverifiedCustomer.localId,
    fullName: "Unverified Customer",
    email: unverifiedCustomer.email,
    phone: "+2208712345",
    emailVerified: false,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  const publicProduct = await fetch(`${firestoreApi}/products/smoke-product`);
  assert.equal(publicProduct.status, 200, "public reads can access active products");
  const hiddenProduct = await fetch(`${firestoreApi}/products/inactive-product`);
  assert.equal(hiddenProduct.status, 403, "public reads cannot access inactive products");
  assert.equal((await fetch(`${firestoreApi}/products/coming-soon-product`)).status, 403, "customers cannot directly read products assigned to coming-soon categories");
  assert.equal((await fetch(`${firestoreApi}/categories/smoke-category`)).status, 200, "public reads can access active categories");
  assert.equal((await fetch(`${firestoreApi}/categories/smoke-coming-soon`)).status, 200, "customers can see a category marked coming soon");
  const unauthorizedCategoryCreate = await commitFirestoreDocument(
    firestoreApi,
    "categories/customer-category",
    { name: { stringValue: "Customer category" }, active: { booleanValue: true } },
    [],
    customer.idToken,
    true
  );
  assert.equal(unauthorizedCategoryCreate.status, 403, "customers cannot create categories");
  const adminCategoryCreate = await commitFirestoreDocument(
    firestoreApi,
    "categories/admin-category",
    { name: { stringValue: "Admin category" }, active: { booleanValue: true } },
    [],
    adminUser.idToken,
    true
  );
  assert.equal(adminCategoryCreate.status, 200, "authorized admins can create categories");
  const demoteDefaultCategory = await commitFirestoreDocument(
    firestoreApi,
    "categories/main-mens",
    { isDefault: { booleanValue: false } },
    [],
    adminUser.idToken
  );
  assert.equal(demoteDefaultCategory.status, 200, "authorized admins can edit any category");
  const deleteDefaultCategory = await fetch(`${firestoreApi}/categories/main-mens`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${adminUser.idToken}` }
  });
  assert.equal(deleteDefaultCategory.status, 200, "authorized admins can remove categories");
  const dismissPersonalNotification = await commitFirestoreDocument(
    firestoreApi,
    `users/${customer.localId}/notifications/smoke-notification`,
    { dismissedAt: { timestampValue: new Date().toISOString() } },
    ["dismissedAt"],
    customer.idToken
  );
  assert.equal(dismissPersonalNotification.status, 200, "customers can dismiss their own notifications");
  const dismissAnnouncement = await commitFirestoreDocument(
    firestoreApi,
    `users/${customer.localId}/announcementReads/smoke-announcement`,
    {
      announcementId: { stringValue: "smoke-announcement" },
      dismissedAt: { timestampValue: new Date().toISOString() }
    },
    ["dismissedAt"],
    customer.idToken
  );
  assert.equal(dismissAnnouncement.status, 200, "customers can dismiss announcements in their account");
  const dismissOtherUsersNotification = await commitFirestoreDocument(
    firestoreApi,
    `users/${deliveryAgent.localId}/notifications/smoke-notification`,
    { dismissedAt: { timestampValue: new Date().toISOString() } },
    ["dismissedAt"],
    customer.idToken
  );
  assert.equal(dismissOtherUsersNotification.status, 403, "customers cannot dismiss another user's notifications");
  const productQueryFilters = [["storefrontVisible", "EQUAL", { booleanValue: true }]];
  const broadProductQuery = await queryProducts(firestoreApi, []);
  assert.equal(broadProductQuery.response.status, 403, "broad product queries cannot bypass coming-soon category restrictions");
  const visibleCategoryQuery = await queryProducts(firestoreApi, productQueryFilters, customer.idToken);
  assert.equal(visibleCategoryQuery.response.status, 200, `customers can query products in an active category: ${visibleCategoryQuery.body}`);
  assert.ok(visibleCategoryQuery.results.some(result => result.document?.name.endsWith("/products/smoke-product")), JSON.stringify(visibleCategoryQuery.results));
  await assert.rejects(
    callFunction("createOrder", {
      customer: { name: "Smoke Customer", email: customer.email, phone: "+2201234567", deliveryRequired: false },
      paymentMethod: "Test method",
      requestId: "invalid-phone-smoke-0001",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /Gambian phone number/
  );
  const unavailableCategoryQuery = await queryProducts(firestoreApi, [
    ["storefrontVisible", "EQUAL", { booleanValue: true }],
    ["categoryId", "EQUAL", { stringValue: "smoke-coming-soon" }]
  ]);
  assert.equal(unavailableCategoryQuery.response.status, 200, "the restricted catalogue query remains usable");
  assert.equal(unavailableCategoryQuery.results.filter(result => result.document).length, 0, "coming-soon products are excluded from public catalogue queries");
  await db.doc("products/smoke-product").update({ categoryId: "smoke-coming-soon" });
  await assert.rejects(
    callFunction("createOrder", {
      customer: { name: "Smoke Customer", email: customer.email, phone: "+2208712345", deliveryRequired: false },
      paymentMethod: "Test method",
      requestId: "category-order-smoke-0001",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /not available in its category/
  );
  await db.doc("products/smoke-product").update({ categoryId: "smoke-category", comingSoon: true, preorderEnabled: true });
  await assert.rejects(
    callFunction("createPreorder", {
      customer: { name: "Smoke Customer", email: customer.email, phone: "+2208712345", deliveryRequired: false },
      requestId: "product-coming-soon-smoke-0001",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /not accepting pre-orders/
  );
  await db.doc("products/smoke-product").update({ comingSoon: false, preorderEnabled: false });
  assert.equal((await fetch(`${firestoreApi}/categories/inactive-category`)).status, 403, "public reads cannot access inactive categories");
  await db.doc("settings/store").update({ websiteMode: "TESTING" });
  assert.equal((await fetch(`${firestoreApi}/products/smoke-product`)).status, 403, "TESTING mode blocks direct public product reads");
  assert.equal((await fetch(`${firestoreApi}/categories/smoke-category`)).status, 403, "TESTING mode blocks public category reads");
  assert.equal((await queryProducts(firestoreApi, productQueryFilters)).response.status, 403, "TESTING mode blocks public product queries");
  const adminCatalogueQuery = await queryProducts(firestoreApi, productQueryFilters, adminUser.idToken);
  assert.equal(adminCatalogueQuery.response.status, 200, "admins retain product query access in TESTING mode");
  assert.equal((await queryProducts(firestoreApi, [], adminUser.idToken)).response.status, 200, "admins can list all products in TESTING mode");
  assert.equal((await fetch(`${firestoreApi}/products/smoke-product`, {
    headers: { authorization: `Bearer ${adminUser.idToken}` }
  })).status, 200, "admins retain product access in TESTING mode");
  await assert.rejects(callFunction("createOrder", {}, customer.idToken), /unavailable in this website mode/);
  await db.doc("settings/store").update({ websiteMode: "FULL RELEASE" });
  await db.doc("settings/store").update({ websiteMode: "BETA" });
  assert.equal((await fetch(`${firestoreApi}/users/${customer.localId}`, {
    headers: { authorization: `Bearer ${customer.idToken}` }
  })).status, 403, "customers cannot access account profiles during BETA");
  await assert.rejects(callFunction("createPreorder", {}, customer.idToken), /unavailable in this website mode/);
  await db.doc("settings/store").update({ websiteMode: "FULL RELEASE" });
  assert.equal((await fetch(`${firestoreApi}/settings/store`)).status, 200, "store settings are public-readable");
  assert.equal((await fetch(`${firestoreApi}/settings/internal`)).status, 403, "public reads cannot access non-public settings");
  assert.equal((await fetch(`${firestoreApi}/emailVerificationChallenges/${unverifiedCustomer.localId}`, {
    headers: { authorization: `Bearer ${unverifiedCustomer.idToken}` }
  })).status, 403, "customers cannot read legacy email challenge records");
  const validCustomerProfile = await commitFirestoreDocument(
    firestoreApi,
    `users/${customer.localId}`,
    {
      uid: { stringValue: customer.localId },
      fullName: { stringValue: "Smoke Customer" },
      email: { stringValue: customer.email },
      phone: { stringValue: "+2208712345" }
    },
    ["createdAt", "updatedAt"],
    customer.idToken,
    true
  );
  assert.equal(validCustomerProfile.status, 200, "customers can save profiles with a valid Gambian phone number");
  const invalidCustomerPhone = await commitFirestoreDocument(
    firestoreApi,
    `users/${customer.localId}`,
    {
      uid: { stringValue: customer.localId },
      fullName: { stringValue: "Smoke Customer" },
      email: { stringValue: customer.email },
      phone: { stringValue: "5550100" }
    },
    ["updatedAt"],
    customer.idToken
  );
  assert.equal(invalidCustomerPhone.status, 403, "customer profiles reject phone numbers without a supported Gambian carrier");
  const forgedEmailVerification = await fetch(`${firestoreApi}/users/${unverifiedCustomer.localId}?updateMask.fieldPaths=emailVerified`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${unverifiedCustomer.idToken}` },
    body: JSON.stringify({ fields: { emailVerified: { booleanValue: true } } })
  });
  assert.equal(forgedEmailVerification.status, 403, "customers cannot change their own email verification status");
  const forbiddenOrderWrite = await fetch(`${firestoreApi}/orders?documentId=customer-direct-write`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ fields: { customerUid: { stringValue: customer.localId } } })
  });
  assert.equal(forbiddenOrderWrite.status, 403, "customers cannot write orders directly");
  const forbiddenAdminWrite = await fetch(`${firestoreApi}/admins/${customer.localId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ fields: { role: { stringValue: "admin" } } })
  });
  assert.equal(forbiddenAdminWrite.status, 403, "customers cannot grant themselves admin access");
  const forbiddenSettingsWrite = await fetch(`${firestoreApi}/settings/store`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ fields: { deliverySettings: { mapValue: { fields: { deliveryWhatsAppNumber: { stringValue: "+2208712345" } } } } } })
  });
  assert.equal(forbiddenSettingsWrite.status, 403, "customers cannot change the delivery WhatsApp setting");
  assert.equal((await fetch(`${firestoreApi}/deliveryAgents/${deliveryAgent.localId}`, {
    headers: { authorization: `Bearer ${customer.idToken}` }
  })).status, 403, "customers cannot read delivery-agent authorization records");
  await assert.rejects(
    callFunction("saveDeliverySettings", {
      deliveryWhatsAppNumber: "+2208712345",
      deliveryFee: 5,
      deliveryZones: [],
      deliveryAgentUid: deliveryAgent.localId,
      deliveryAgentEnabled: false
    }, customer.idToken),
    /administrator/
  );
  await assert.rejects(
    callFunction("saveDeliverySettings", {
      deliveryWhatsAppNumber: "+2208712345",
      deliveryFee: 5,
      deliveryZones: [],
      deliveryAgentUid: deliveryAgent.localId,
      deliveryAgentEnabled: true
    }, unverifiedAdmin.idToken),
    /Verify your email address/
  );
  const savedProductWrite = await fetch(`${firestoreApi}:commit`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ writes: [{
      update: {
        name: `projects/demo-twotwenty/databases/(default)/documents/users/${customer.localId}/savedProducts/smoke-product`,
        fields: { productId: { stringValue: "smoke-product" } }
      },
      updateMask: { fieldPaths: ["productId"] },
      updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
    }] })
  });
  assert.equal(savedProductWrite.status, 200, "customers can save products on their own profile");
  assert.equal((await fetch(`${firestoreApi}/users/${customer.localId}/savedProducts/smoke-product`, {
    headers: { authorization: `Bearer ${customer.idToken}` }
  })).status, 200, "customers can read their own saved products");
  assert.equal((await fetch(`${firestoreApi}/users/${customer.localId}/savedProducts/smoke-product`, {
    headers: { authorization: `Bearer ${otherCustomer.idToken}` }
  })).status, 403, "customers cannot read another user's saved products");
  assert.equal((await fetch(`${firestoreApi}/users/${customer.localId}/savedProducts/smoke-product`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${otherCustomer.idToken}` }
  })).status, 403, "customers cannot delete another user's saved products");
  assert.equal((await fetch(`${firestoreApi}/users/${customer.localId}/savedProducts/smoke-product`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${customer.idToken}` }
  })).status, 200, "customers can remove products from their own saved list");

  const adminProductUrl = `${firestoreApi}/products?documentId=admin-managed`;
  const productFields = {
    name: { stringValue: "Admin Product" },
    active: { booleanValue: true },
    price: { doubleValue: 50 },
    wavePaymentUrl: { stringValue: "https://pay.wave.com/admin-product-link" },
    variants: variantFields(4)
  };
  const createProduct = await fetch(adminProductUrl, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${adminUser.idToken}` },
    body: JSON.stringify({ fields: productFields })
  });
  assert.equal(createProduct.status, 200, "admins can add products");
  const updateMask = new URLSearchParams();
  updateMask.append("updateMask.fieldPaths", "name");
  updateMask.append("updateMask.fieldPaths", "price");
  updateMask.append("updateMask.fieldPaths", "variants");
  const updateProduct = await fetch(`${firestoreApi}/products/admin-managed?${updateMask}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${adminUser.idToken}` },
    body: JSON.stringify({ fields: {
      name: { stringValue: "Updated Product" },
      price: { doubleValue: 60 },
      variants: variantFields(2)
    } })
  });
  assert.equal(updateProduct.status, 200, "admins can edit products and stock");
  const updatedProduct = await updateProduct.json();
  assert.equal(updatedProduct.fields.name.stringValue, "Updated Product");
  assert.equal(updatedProduct.fields.price.doubleValue, 60);
  assert.equal(updatedProduct.fields.wavePaymentUrl.stringValue, "https://pay.wave.com/admin-product-link", "admins can save the product-specific Wave URL");
  assert.equal(updatedProduct.fields.variants.arrayValue.values[0].mapValue.fields.stock.integerValue, "2");
  const customerWaveLinkWrite = await fetch(`${firestoreApi}/products/admin-managed?updateMask.fieldPaths=wavePaymentUrl`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ fields: { wavePaymentUrl: { stringValue: "https://pay.wave.com/attacker-link" } } })
  });
  assert.equal(customerWaveLinkWrite.status, 403, "customers cannot change product Wave links");
  const deleteProduct = await fetch(`${firestoreApi}/products/admin-managed`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${adminUser.idToken}` }
  });
  assert.equal(deleteProduct.status, 200, "admins can delete products");

  const requestId = "smoke-order-request-0001";
  const orderData = {
    requestId,
    customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address" },
    paymentMethod: "Test method",
    items: [{ productId: "smoke-product", variantId: "m-black", quantity: 2 }],
    products: [{ productId: "smoke-product", productPrice: 0, quantity: 2 }],
    subtotal: 0,
    total: 0
  };
  await assert.rejects(
    callFunction("createOrder", { ...orderData, requestId: "smoke-order-unverified-0001" }, unverifiedCustomer.idToken),
    /Verify your email address/
  );
  await assert.rejects(
    callFunction("createPreorder", { ...orderData, requestId: "smoke-preorder-unverified-0001" }, unverifiedCustomer.idToken),
    /Verify your email address/
  );
  const continueUrl = "https://220twentygm.github.io/220/";
  const verificationLink = await getAuth().generateEmailVerificationLink(unverifiedCustomer.email, { url: continueUrl });
  const actionLink = new URL(verificationLink);
  assert.equal(actionLink.searchParams.get("mode"), "verifyEmail", "Firebase generates its built-in email verification action");
  assert.equal(actionLink.searchParams.get("continueUrl"), continueUrl, "the action returns to the GitHub Pages storefront");
  const oobCode = actionLink.searchParams.get("oobCode");
  assert.ok(oobCode, "Firebase verification link contains a one-time action code");
  const applyActionResponse = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:update?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ oobCode })
  });
  const applyActionResult = await applyActionResponse.json();
  assert.equal(applyActionResponse.ok, true, JSON.stringify(applyActionResult));
  assert.equal((await getAuth().getUser(unverifiedCustomer.localId)).emailVerified, true, "Firebase's action link updates the Auth account");
  const refreshedLogin = await signInAuthUser(unverifiedCustomer.email);
  const refreshedTokenPayload = JSON.parse(Buffer.from(refreshedLogin.idToken.split(".")[1], "base64url").toString("utf8"));
  assert.equal(refreshedTokenPayload.email_verified, true, "email verification persists across a later sign-in");
  const verifiedOrder = await callFunction("createOrder", {
    ...orderData,
    requestId: "smoke-order-after-email-link-verified-0001",
    customer: { ...orderData.customer, email: unverifiedCustomer.email }
  }, unverifiedCustomer.idToken);
  assert.ok(verifiedOrder.orderId, "the server checks Firebase Auth after link verification, even with the original stale ID token");
  assert.equal((await db.doc(`users/${unverifiedCustomer.localId}`).get()).data().emailVerified, false, "an untrusted profile flag does not control order eligibility");
  await db.doc(`orders/${verifiedOrder.orderId}`).delete();

  const first = await callFunction("createOrder", orderData, customer.idToken);
  const duplicate = await callFunction("createOrder", orderData, customer.idToken);
  assert.equal(duplicate.orderId, first.orderId, "same request ID must return the original order");
  const pendingOrder = await db.doc(`orders/${first.orderId}`).get();
  assert.equal(pendingOrder.data().products[0].productPrice, 20, "order price must come from Firestore, not customer input");
  assert.equal(pendingOrder.data().subtotal, 40);
  assert.equal(pendingOrder.data().total, 45);
  assert.equal(pendingOrder.data().status, "Pending");
  assert.equal("deliveryVerificationCode" in pendingOrder.data(), false, "new orders do not generate delivery verification IDs");
  assert.equal("deliveryVerificationUsedAt" in pendingOrder.data(), false, "new orders do not store delivery verification state");
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 3, "pending requests do not reserve confirmed stock");
  const second = await callFunction("createOrder", { ...orderData, requestId: "smoke-order-request-0002" }, customer.idToken);
  assert.equal((await db.collection("orders").get()).size, 2, "duplicate submission must not create another order");
  await assert.rejects(
    callFunction("createOrder", {
      ...orderData,
      requestId: "smoke-order-manual-wave-link-missing-url",
      paymentMethod: "Wave Link"
    }, customer.idToken),
    /product does not have a valid Wave payment link/
  );
  await db.doc("products/smoke-product").update({ wavePaymentUrl: "https://pay.wave.com/smoke-product" });
  await db.doc("products/smoke-product-two").set({
    name: "Second smoke product",
    active: true,
    price: 25,
    wavePaymentUrl: "https://pay.wave.com/smoke-product-two",
    variants: [{ id: "s-black", size: "S", color: "Black", stock: 5 }]
  });
  await assert.rejects(
    callFunction("createOrder", {
      ...orderData,
      requestId: "smoke-order-multi-product-wave-link",
      items: [
        { productId: "smoke-product", variantId: "m-black", quantity: 1 },
        { productId: "smoke-product-two", variantId: "s-black", quantity: 1 }
      ],
      paymentMethod: "Wave Link"
    }, customer.idToken),
    /only be used for one product per order/
  );
  const manualWaveOrder = await callFunction("createOrder", {
    ...orderData,
    requestId: "smoke-order-manual-wave-link-0001",
    paymentMethod: "Wave Link"
  }, customer.idToken);
  const savedManualWaveOrder = (await db.doc(`orders/${manualWaveOrder.orderId}`).get()).data();
  assert.equal(savedManualWaveOrder.paymentMethod, "Wave Link", "a configured manual Wave link can create a pending order");
  assert.equal(manualWaveOrder.wavePaymentUrl, "https://pay.wave.com/smoke-product", "server returns the exact product Wave URL");
  assert.equal(savedManualWaveOrder.wavePaymentUrl, "https://pay.wave.com/smoke-product", "orders preserve the applicable Wave URL snapshot");
  assert.equal(savedManualWaveOrder.paymentStatus, "Unpaid", "opening/creating the Wave-link order does not mark payment paid");
  assert.equal(savedManualWaveOrder.waveCheckoutSessionId, undefined, "manual Wave links do not create an API checkout session");
  await assert.rejects(
    callFunction("setOrderStatus", { orderId: manualWaveOrder.orderId, status: "Confirmed" }, adminUser.idToken),
    /manually confirmed receipt/
  );
  await assert.rejects(
    callFunction("confirmManualPayment", { orderId: manualWaveOrder.orderId }, customer.idToken),
    /administrator/
  );
  await callFunction("confirmManualPayment", { orderId: manualWaveOrder.orderId }, adminUser.idToken);
  const paymentConfirmedOrder = (await db.doc(`orders/${manualWaveOrder.orderId}`).get()).data();
  assert.equal(paymentConfirmedOrder.paymentStatus, "Paid", "only the admin confirmation action marks manual payment paid");
  assert.equal(paymentConfirmedOrder.status, "Pending", "manual payment confirmation does not automatically confirm the order");
  await db.doc(`orders/${manualWaveOrder.orderId}`).delete();
  await db.doc("products/smoke-product").update({ wavePaymentUrl: FieldValue.delete() });
  await db.doc("products/smoke-product-two").delete();
  await assert.rejects(
    callFunction("amendOrder", { orderId: first.orderId, reason: "Unauthorized change", changes: { customerPhone: "+2208712346" } }, customer.idToken),
    /administrator/
  );
  await assert.rejects(
    callFunction("amendOrder", { orderId: first.orderId, reason: "Invalid phone", changes: { customerPhone: "5550101" } }, adminUser.idToken),
    /customerPhone is invalid/
  );

  const amendment = await callFunction("amendOrder", {
    orderId: first.orderId,
    reason: "Customer corrected phone",
    changes: { customerPhone: "+2208712346", customerNote: "Call on arrival" }
  }, adminUser.idToken);
  const amendedOrder = (await db.doc(`orders/${first.orderId}`).get()).data();
  assert.equal(amendedOrder.customerPhone, "+2208712345", "amendments preserve original order fields");
  assert.equal(amendedOrder.activeAmendment.changes.customerPhone, "+2208712346");
  assert.equal(amendedOrder.total, 45, "customer-detail amendments cannot change the order total");
  assert.equal(amendedOrder.amendmentHistory.length, 1, "approved amendments are retained in the order history");
  const amendmentAudit = await fetch(`${firestoreApi}/orders/${first.orderId}/amendments/${amendment.amendmentId}`, {
    headers: { authorization: `Bearer ${customer.idToken}` }
  });
  assert.equal(amendmentAudit.status, 200, "the order owner can read the amendment audit record");
  const forbiddenAmendmentWrite = await fetch(`${firestoreApi}/orders/${first.orderId}/amendments/${amendment.amendmentId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${customer.idToken}` },
    body: JSON.stringify({ fields: { reason: { stringValue: "Forged" } } })
  });
  assert.equal(forbiddenAmendmentWrite.status, 403, "customers cannot alter amendment audit records");

  const immutablePaidSnapshot = {
    orderId: "paid-original-order",
    orderNumber: "220-ORIGINAL-PAID-001",
    customerUid: customer.localId,
    products: [{ productId: "smoke-product", variantId: "m-black", quantity: 1, productPrice: 20, lineTotal: 20 }],
    subtotal: 20,
    deliveryFee: 5,
    total: 25,
    currency: "GMD",
    paymentMethod: "Wave",
    paymentStatus: "Paid"
  };
  await db.doc("orders/paid-original-order").set({
    ...immutablePaidSnapshot,
    status: "Pending",
    originalPaidOrder: immutablePaidSnapshot
  });
  await callFunction("amendOrder", {
    orderId: "paid-original-order",
    reason: "Customer corrected delivery phone",
    changes: { customerPhone: "+2208712347" }
  }, adminUser.idToken);
  const amendedPaidOrder = (await db.doc("orders/paid-original-order").get()).data();
  assert.deepEqual(amendedPaidOrder.originalPaidOrder, immutablePaidSnapshot, "amending customer details preserves the original paid snapshot");
  assert.equal(amendedPaidOrder.customerPhone, undefined, "amendments do not overwrite original paid-order fields");
  assert.equal(amendedPaidOrder.activeAmendment.changes.customerPhone, "+2208712347");

  await callFunction("setOrderStatus", { orderId: first.orderId, status: "Confirmed" }, adminUser.idToken);
  const afterConfirmation = await db.doc("products/smoke-product").get();
  assert.equal(afterConfirmation.data().variants[0].stock, 1, "confirmation atomically decrements stock");
  await assert.rejects(
    callFunction("setOrderStatus", { orderId: second.orderId, status: "Confirmed" }, adminUser.idToken),
    /enough stock/
  );
  await callFunction("setOrderStatus", { orderId: first.orderId, status: "Cancelled" }, adminUser.idToken);
  const afterCancellation = await db.doc("products/smoke-product").get();
  assert.equal(afterCancellation.data().variants[0].stock, 3, "cancellation restores committed stock");
  const savedOrder = await db.doc(`orders/${first.orderId}`).get();
  assert.equal(savedOrder.data().status, "Cancelled");
  assert.equal(savedOrder.data().paymentStatus, "Unpaid");
  const pickup = await callFunction("createOrder", {
    requestId: "smoke-pickup-request-0001",
    customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "", deliveryRequired: false },
    paymentMethod: "Test method",
    items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
  }, customer.idToken);
  const pickupOrder = await db.doc(`orders/${pickup.orderId}`).get();
  assert.equal(pickupOrder.data().deliveryMethod, "Pickup");
  assert.equal(pickupOrder.data().deliveryFee, 0);
  assert.equal(pickupOrder.data().total, 20, "pickup total has no delivery fee");
  await callFunction("setOrderStatus", { orderId: pickup.orderId, status: "Confirmed" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 2, "pickup confirmation commits stock without a delivery fee");
  await callFunction("setOrderStatus", { orderId: pickup.orderId, status: "Cancelled" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 3, "cancelling pickup restores stock");
  await db.doc("settings/store").update({
    deliverySettings: {
      deliveryWhatsAppNumber: "+2208712345",
      deliveryFee: 5,
      instructions: "",
      zones: [{ name: "Banjul", fee: 12.5 }],
      deliveryAgentUid: deliveryAgent.localId,
      deliveryAgentEnabled: true
    }
  });
  const zoneOrder = await callFunction("createOrder", {
    requestId: "smoke-order-zone-fee-0001",
    customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address", deliveryRequired: true, deliveryZone: "Banjul" },
    paymentMethod: "Test method",
    items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
  }, customer.idToken);
  const zoneOrderDocument = await db.doc(`orders/${zoneOrder.orderId}`).get();
  assert.equal(zoneOrderDocument.data().deliveryZone, "Banjul");
  assert.equal(zoneOrderDocument.data().deliveryFee, 12.5, "configured area fee takes priority over the default fee");
  assert.equal(zoneOrderDocument.data().total, 32.5);
  await callFunction("setOrderStatus", { orderId: zoneOrder.orderId, status: "Confirmed" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 2);
  await callFunction("setOrderStatus", { orderId: zoneOrder.orderId, status: "Cancelled" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 3);
  await assert.rejects(
    callFunction("createOrder", {
      requestId: "smoke-order-invalid-zone-0001",
      customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address", deliveryRequired: true, deliveryZone: "Unknown" },
      paymentMethod: "Test method",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /Choose a delivery area configured/
  );
  await db.doc("orders/open-wave-order").set({
    orderId: "open-wave-order",
    orderNumber: "220-OPEN-WAVE-0000000000000000",
    customerUid: customer.localId,
    paymentMethod: "Wave",
    paymentStatus: "Unpaid",
    waveCheckoutSessionId: "cos-openwave001",
    waveCheckoutStatus: "Open",
    status: "Pending",
    subtotal: 20,
    deliveryFee: 5,
    total: 25,
    products: [],
    inventoryCommitted: false
  });
  await assert.rejects(
    callFunction("setOrderStatus", { orderId: "open-wave-order", status: "Cancelled" }, adminUser.idToken),
    /still open/
  );
  await db.doc("settings/store").update({
    deliverySettings: {
      deliveryWhatsAppNumber: "+2208712345",
      deliveryFee: 5,
      instructions: "",
      zones: [],
      deliveryAgentUid: deliveryAgent.localId,
      deliveryAgentEnabled: true
    }
  });
  const ownOrderRead = await fetch(`${firestoreApi}/orders/${first.orderId}`, {
    headers: { authorization: `Bearer ${customer.idToken}` }
  });
  assert.equal(ownOrderRead.status, 200, "customers can read their own orders");
  const otherOrderRead = await fetch(`${firestoreApi}/orders/${first.orderId}`, {
    headers: { authorization: `Bearer ${otherCustomer.idToken}` }
  });
  assert.equal(otherOrderRead.status, 403, "customers cannot read another user's orders");

  await db.doc("settings/store").update({ availablePaymentMethods: ["WhatsApp"] });
  await assert.rejects(
    callFunction("createOrder", {
      requestId: "smoke-order-no-whatsapp-link",
      customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address" },
      paymentMethod: "WhatsApp",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /WhatsApp payment is not available/
  );
  await db.doc("settings/store").update({ availablePaymentMethods: ["Test method"] });

  await db.doc("products/smoke-product").update({
    variants: [{ id: "m-black", size: "M", color: "Black", stock: 2 }]
  });
  await db.doc("orders/legacy-order").set({
    orderId: "legacy-order",
    customerUid: customer.localId,
    customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address" },
    items: [{ productId: "smoke-product", variantId: "m-black", size: "M", color: "Black", quantity: 1, price: 20 }],
    subtotal: 20,
    status: "received"
  });
  await callFunction("setOrderStatus", { orderId: "legacy-order", status: "Confirmed" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 2, "legacy pending orders are not charged stock twice");
  await callFunction("setOrderStatus", { orderId: "legacy-order", status: "Cancelled" }, adminUser.idToken);
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 3, "cancelling a legacy committed order restores stock");

  await db.doc("products/smoke-product").update({ preorderEnabled: true });
  await assert.rejects(
    callFunction("createOrder", {
      requestId: "smoke-order-preorder-only-0001",
      customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address" },
      paymentMethod: "Test method",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /pre-order requests only/
  );
  const preorderData = {
    requestId: "smoke-preorder-request-0001",
    customer: { name: "Test Customer", email: customer.email, phone: "+2208712345", address: "Test address" },
    items: [{ productId: "smoke-product", variantId: "m-black", quantity: 2 }]
  };
  const preorderResult = await callFunction("createPreorder", preorderData, customer.idToken);
  const duplicatePreorder = await callFunction("createPreorder", preorderData, customer.idToken);
  assert.deepEqual(duplicatePreorder.requests, preorderResult.requests, "repeated pre-order submission returns the existing request");
  const preorderSnapshot = await db.collection("preorders").get();
  assert.equal(preorderSnapshot.size, 1, "idempotent callable stores only one pre-order request");
  const preorder = preorderSnapshot.docs[0];
  assert.equal(preorder.data().status, "Pending");
  assert.equal((await db.doc("products/smoke-product").get()).data().preorderReserved, 2);
  await callFunction("setPreorderStatus", { preorderId: preorder.id, status: "Cancelled" }, adminUser.idToken);
  const afterPreorderCancellation = await db.doc("products/smoke-product").get();
  assert.equal(afterPreorderCancellation.data().preorderReserved, 0, "pre-order cancellation releases its reserved limit");
  assert.equal(afterPreorderCancellation.data().variants[0].stock, 3, "pre-orders do not mutate physical stock");
  assert.equal(preorderResult.requests.length, 1);
  console.log("Firebase emulator checks passed: verified account gates, admin permissions, order ownership and inventory workflows, owner-only push subscriptions, and admin-only push-event creation.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
