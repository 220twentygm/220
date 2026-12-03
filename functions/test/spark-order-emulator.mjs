import assert from "node:assert/strict";
import { createServer } from "vite";
import { createUserWithEmailAndPassword, getIdToken, reload, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { doc, getDoc, getDocs, query, collection, setDoc, serverTimestamp, updateDoc, where } from "firebase/firestore";
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";

process.env.VITE_USE_FIREBASE_EMULATORS = "true";
process.env.VITE_FIREBASE_EMULATOR_PROJECT_ID = "demo-twotwenty";
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= "127.0.0.1:9099";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";

const vite = await createServer({
  configFile: false,
  root: process.cwd(),
  server: { middlewareMode: true },
  appType: "custom"
});
const adminApp = initializeAdminApp({ projectId: "demo-twotwenty" }, "spark-order-tests");
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp);

function requestData(uid, email, overrides = {}) {
  return {
    customerUid: uid,
    customerEmail: email,
    customer: {
      name: "Test customer",
      email,
      phone: "+2201234567",
      address: "",
      note: "",
      deliveryRequired: false,
      deliveryZone: ""
    },
    kind: "order",
    items: [{
      productId: "tee",
      variantId: "m-black",
      productName: "Test tee",
      size: "M",
      color: "Black",
      quantity: 1,
      quotedUnitPrice: 100
    }],
    status: "Request submitted",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

async function main() {
  const firebase = await vite.ssrLoadModule("/js/firebase.ts");
  const authModule = await vite.ssrLoadModule("/js/auth.js");
  const store = await vite.ssrLoadModule("/js/admin.js");
  const { auth, db } = firebase;
  assert.ok(auth && db, "the emulator client should be initialized");

  const adminUser = await createUserWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await adminAuth.updateUser(adminUser.user.uid, { emailVerified: true });
  await reload(adminUser.user);
  await getIdToken(adminUser.user, true);
  await adminDb.doc(`admins/${adminUser.user.uid}`).set({ role: "admin" });
  await adminDb.doc("settings/store").set({
    deliverySettings: { deliveryFee: 0, zones: [] }
  });
  await adminDb.doc("products/tee").set({
    name: "Test tee",
    active: true,
    price: 100,
    wavePaymentUrl: "https://pay.wave.com/test-link",
    preorderEnabled: false,
    preorderLimit: 0,
    preorderReserved: 0,
    variants: [{ id: "m-black", size: "M", color: "Black", stock: 5 }]
  });
  await adminDb.doc("products/preorder-tee").set({
    name: "Pre-order tee",
    active: true,
    price: 200,
    preorderEnabled: true,
    preorderLimit: 4,
    preorderReserved: 0,
    variants: [{ id: "s-blue", size: "S", color: "Blue", stock: 0 }]
  });
  await adminDb.doc("products/hoodie").set({
    name: "Test hoodie",
    active: true,
    price: 80,
    wavePaymentUrl: "https://pay.wave.com/hoodie-link",
    preorderEnabled: false,
    preorderLimit: 0,
    preorderReserved: 0,
    variants: [{ id: "l-grey", size: "L", color: "Grey", stock: 2 }]
  });
  await adminDb.doc("products/conflict-tee").set({
    name: "Link conflict tee",
    active: true,
    price: 90,
    wavePaymentUrl: "https://pay.wave.com/legacy-conflict-link",
    preorderEnabled: false,
    preorderLimit: 0,
    preorderReserved: 0,
    variants: [{ id: "s-red", size: "S", color: "Red", stock: 2 }]
  });
  await adminDb.doc("productPaymentLinks/conflict-tee").set({
    productId: "conflict-tee",
    wavePaymentUrl: "https://pay.wave.com/private-current-link",
    migrationStatus: "active",
    updatedAt: new Date()
  });
  await adminDb.doc("products/legacy-hidden").set({
    name: "Unmigrated legacy product",
    active: true,
    price: 50,
    wavePaymentUrl: "https://pay.wave.com/unmigrated-link",
    variants: [{ id: "s-white", size: "S", color: "White", stock: 1 }]
  });
  const waveBackup = await store.exportWavePaymentLinkBackup(true);
  assert.equal(waveBackup.products.length, 5, "backup reads all public products, including products not visible in active storefront filters");
  assert.equal(waveBackup.products.find(product => product.id === "tee").wavePaymentUrl, "https://pay.wave.com/test-link");
  assert.equal(waveBackup.products.find(product => product.id === "conflict-tee").privatePaymentLink.wavePaymentUrl, "https://pay.wave.com/private-current-link");
  assert.equal(waveBackup.orphanPrivatePaymentLinks.length, 0);
  const migration = await store.migrateLegacyWavePaymentLinks([], true, waveBackup);
  assert.equal(migration.migrated, 3, "legacy links are copied into the private collection, including hidden products");
  assert.equal(migration.normalized, 1, "products without legacy links receive the required null field");
  assert.equal(migration.conflicts, 1, "different existing and legacy links are flagged without overwriting either");
  assert.equal((await adminDb.doc("products/tee").get()).data().wavePaymentUrl, null);
  assert.equal((await adminDb.doc("productPaymentLinks/tee").get()).data().wavePaymentUrl, "https://pay.wave.com/test-link");
  const preservedConflict = (await adminDb.doc("productPaymentLinks/conflict-tee").get()).data();
  assert.equal(preservedConflict.wavePaymentUrl, "https://pay.wave.com/private-current-link");
  assert.deepEqual(preservedConflict.preservedWavePaymentUrls, ["https://pay.wave.com/legacy-conflict-link"]);
  assert.equal(preservedConflict.migrationStatus, "needs_review");
  assert.equal((await adminDb.doc("products/conflict-tee").get()).data().wavePaymentUrl, null);
  const migrationRetry = await store.migrateLegacyWavePaymentLinks([], true, waveBackup);
  assert.deepEqual(migrationRetry, { migrated: 0, normalized: 0, conflicts: 0, skipped: 0 }, "the original backup safely resumes after migration and does not duplicate or overwrite links");
  await adminDb.doc("products/unmigrated-public-test").set({
    name: "Unmigrated public link test",
    active: true,
    price: 50,
    wavePaymentUrl: "https://pay.wave.com/unmigrated-public-test",
    variants: [{ id: "s-white", size: "S", color: "White", stock: 1 }]
  });
  const savedProductId = await store.saveProduct({
    name: "Admin-created tee",
    description: "Test product",
    price: 60,
    categoryId: "",
    images: [],
    variants: [{ id: "m-green", size: "M", color: "Green", stock: 3 }],
    active: true,
    wavePaymentUrl: "https://pay.wave.com/admin-created-link"
  }, true);
  assert.equal((await adminDb.doc(`products/${savedProductId}`).get()).data().wavePaymentUrl, null, "admin product saves never place a Wave URL on the public product");
  assert.equal((await adminDb.doc(`productPaymentLinks/${savedProductId}`).get()).data().wavePaymentUrl, "https://pay.wave.com/admin-created-link", "admin product saves write the exact link to the private collection");
  const productAnnouncementId = `product-${savedProductId}`;
  assert.equal((await adminDb.doc(`announcements/${productAnnouncementId}`).get()).data().type, "new_product", "publishing a product creates a persistent announcement");
  await store.saveProduct({
    id: savedProductId,
    name: "Admin-created tee edited",
    description: "Updated test product",
    price: 60,
    categoryId: "",
    images: [],
    variants: [{ id: "m-green", size: "M", color: "Green", stock: 3 }],
    active: true,
    wavePaymentUrl: "https://pay.wave.com/admin-created-link"
  }, true);
  assert.equal((await adminDb.doc(`announcements/${productAnnouncementId}`).get()).data().productName, "Admin-created tee", "editing a published product does not create or rewrite its announcement");
  const draftProductId = await store.saveProduct({
    name: "Draft-only product",
    description: "Not published",
    price: 30,
    categoryId: "",
    images: [],
    variants: [{ id: "s-black", size: "S", color: "Black", stock: 1 }],
    active: false
  }, true);
  assert.equal((await adminDb.doc(`announcements/product-${draftProductId}`).get()).exists, false, "draft products do not create announcements");
  const globalAnnouncementId = await store.publishAnnouncement({
    title: "Test announcement",
    message: "A persistent in-app announcement.",
    type: "important",
    actionLabel: "Shop",
    actionUrl: "#shop"
  }, true);
  await assert.rejects(
    store.publishAnnouncement({ title: "Invalid", message: "Customer attempt", type: "general" }, false),
    /Administrator access is required/,
    "customers cannot publish global announcements"
  );

  await signOut(auth);
  const lateCustomer = await createUserWithEmailAndPassword(auth, "late-customer@example.test", "TestPass123!");
  const lateAnnouncements = await getDocs(collection(db, "announcements"));
  assert.ok(lateAnnouncements.docs.some(item => item.id === globalAnnouncementId), "users who sign in later can read published announcements");
  assert.ok(lateAnnouncements.docs.some(item => item.id === productAnnouncementId), "users who sign in later can read product announcements");
  await store.markNotificationRead(lateCustomer.user.uid, globalAnnouncementId, true);
  assert.equal((await getDoc(doc(db, "users", lateCustomer.user.uid, "announcementReads", globalAnnouncementId))).exists(), true, "users can save their own announcement read receipts");
  await assert.rejects(
    getDoc(doc(db, "users", "someone-else", "announcementReads", globalAnnouncementId)),
    error => error.code === "permission-denied",
    "users cannot read another user's announcement receipts"
  );
  await assert.rejects(
    updateDoc(doc(db, "announcements", globalAnnouncementId), { message: "Changed by customer" }),
    error => error.code === "permission-denied",
    "customers cannot modify global announcements"
  );
  await signOut(auth);
  const unverified = await createUserWithEmailAndPassword(auth, "unverified@example.test", "TestPass123!");
  await assert.rejects(
    store.submitOrder({ requestId: crypto.randomUUID(), customer: { name: "Unverified", phone: "123" }, items: [{ productId: "tee", variantId: "m-black", quantity: 1 }] }),
    error => error.code === "permission-denied",
    "unverified email/password users cannot submit requests"
  );
  await assert.rejects(
    getDoc(doc(db, "productPaymentLinks", "tee")),
    error => error.code === "permission-denied",
    "unverified customers cannot read product payment links"
  );
  await assert.rejects(
    setDoc(doc(db, "orders", "forged-order"), { customerUid: unverified.user.uid, paymentStatus: "Paid" }),
    error => error.code === "permission-denied",
    "customers cannot create canonical orders"
  );

  await signOut(auth);
  const customer = await createUserWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  await adminAuth.updateUser(customer.user.uid, { emailVerified: true });
  await reload(customer.user);
  await getIdToken(customer.user, true);
  const otherUid = "another-customer";
  await adminDb.doc(`users/${customer.user.uid}`).set({
    uid: customer.user.uid,
    fullName: "Test customer",
    email: customer.user.email,
    phone: "+2201234567"
  });
  await adminDb.doc(`users/${otherUid}`).set({
    uid: otherUid,
    fullName: "Other customer",
    email: "other@example.test",
    phone: "+2207654321"
  });
  await adminDb.doc(`users/${otherUid}/savedProducts/tee`).set({ productId: "tee" });
  await adminDb.doc("orders/other-customer-order").set({
    customerUid: otherUid,
    status: "Awaiting payment",
    paymentStatus: "Pending"
  });
  await adminDb.doc(`orderRequests/${otherUid}_request`).set({
    customerUid: otherUid,
    customerEmail: "other@example.test",
    items: [],
    status: "Request submitted"
  });
  assert.equal(authModule.hasVerifiedCustomerEmail({
    email: "google@example.test",
    emailVerified: true,
    providerData: [{ providerId: "google.com" }]
  }), true, "Firebase-verified Google users remain eligible");
  assert.equal(authModule.hasVerifiedCustomerEmail({
    email: "google-unverified@example.test",
    emailVerified: false,
    providerData: [{ providerId: "google.com" }]
  }), false, "Google provider metadata does not bypass email verification");

  const sampleCheckout = {
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "tee", variantId: "m-black", quantity: 1 }]
  };
  await assert.rejects(
    store.submitOrder({ ...sampleCheckout, requestId: crypto.randomUUID(), items: [{ ...sampleCheckout.items[0], productId: "missing-product" }] }),
    /no longer available/,
    "checkout rejects product IDs that do not resolve to an active product"
  );
  await assert.rejects(
    store.submitOrder({ ...sampleCheckout, requestId: crypto.randomUUID(), items: [{ ...sampleCheckout.items[0], variantId: "missing-variant" }] }),
    /no longer available/,
    "checkout rejects variants not present on the selected product"
  );
  await assert.rejects(
    store.submitOrder({ ...sampleCheckout, requestId: crypto.randomUUID(), items: [{ ...sampleCheckout.items[0], quantity: 0 }] }),
    /no longer available/,
    "checkout rejects non-positive quantities"
  );
  await assert.rejects(
    store.submitOrder({ ...sampleCheckout, requestId: crypto.randomUUID(), items: Array.from({ length: 21 }, () => sampleCheckout.items[0]) }),
    /between 1 and 20 items/,
    "checkout enforces its 20-item request limit"
  );

  const requestId = `spark-order-${crypto.randomUUID()}`;
  const submitted = await store.submitOrder({
    requestId,
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "tee", variantId: "m-black", quantity: 2 }]
  });
  const retried = await store.submitOrder({
    requestId,
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "tee", variantId: "m-black", quantity: 2 }]
  });
  assert.equal(retried.requestId, submitted.requestId, "retrying the same request ID does not create another request");
  assert.equal(
    (await getDoc(doc(db, "users", customer.user.uid, "notifications", `request-submitted-${submitted.requestId}`))).data().type,
    "order_submitted",
    "submitting an order request creates a persistent customer notification"
  );
  const conflictRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "conflict-tee", variantId: "s-red", quantity: 1 }]
  });
  const requestRef = doc(db, "orderRequests", submitted.requestId);
  const requestSnapshot = await getDoc(requestRef);
  assert.equal(requestSnapshot.data().status, "Request submitted");
  assert.equal("wavePaymentUrl" in requestSnapshot.data().items[0], false, "order requests do not disclose product payment links");
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().wavePaymentUrl, null, "public products expose only the null link marker");
  await assert.rejects(
    getDoc(doc(db, "products", "unmigrated-public-test")),
    error => error.code === "permission-denied",
    "products with an unmigrated public link are not readable by customers"
  );
  const publicProducts = await getDocs(query(
    collection(db, "products"),
    where("active", "==", true),
    where("wavePaymentUrl", "==", null)
  ));
  assert.ok(publicProducts.docs.some(product => product.id === "tee"), "the active catalogue query can read normalized products");
  assert.equal(publicProducts.docs.some(product => product.id === "unmigrated-public-test"), false, "the catalogue query excludes unnormalized products");
  assert.equal((await getDoc(doc(db, "productPaymentLinks", "tee"))).data().wavePaymentUrl, "https://pay.wave.com/test-link", "verified customers can read a known product link for direct checkout");
  const pickupPaymentLinks = await store.getCheckoutPaymentLinks(["tee"], "", customer.user.uid);
  assert.equal(pickupPaymentLinks.products.tee, "https://pay.wave.com/test-link", "pickup checkout retrieves the configured product link without a delivery link");
  assert.equal(pickupPaymentLinks.delivery, "");
  await assert.rejects(
    getDocs(collection(db, "productPaymentLinks")),
    error => error.code === "permission-denied",
    "customers cannot list product payment links"
  );
  await assert.rejects(
    setDoc(doc(db, "productPaymentLinks", "forged-link"), {
      productId: "forged-link",
      wavePaymentUrl: "https://pay.wave.com/forged",
      migrationStatus: "active",
      updatedAt: serverTimestamp()
    }),
    error => error.code === "permission-denied",
    "customers cannot create payment-link records"
  );
  assert.equal((await getDoc(doc(db, "users", customer.user.uid))).exists(), true, "customers can read their own profile");
  await setDoc(doc(db, "users", customer.user.uid, "savedProducts", "tee"), {
    productId: "tee",
    createdAt: serverTimestamp()
  });
  assert.equal((await getDoc(doc(db, "users", customer.user.uid, "savedProducts", "tee"))).exists(), true, "customers can write and read their own saved products");
  await assert.rejects(
    setDoc(doc(db, "users", otherUid, "savedProducts", "hoodie"), { productId: "hoodie", createdAt: serverTimestamp() }),
    error => error.code === "permission-denied",
    "customers cannot write another user's saved products"
  );
  assert.equal((await getDoc(doc(db, "admins", customer.user.uid))).exists(), false, "customers can only read their own admin document");
  await assert.rejects(
    getDoc(doc(db, "users", otherUid)),
    error => error.code === "permission-denied",
    "customers cannot read another user's profile"
  );
  await assert.rejects(
    getDoc(doc(db, "users", otherUid, "savedProducts", "tee")),
    error => error.code === "permission-denied",
    "customers cannot read another user's saved products"
  );
  await assert.rejects(
    getDoc(doc(db, "orders", "other-customer-order")),
    error => error.code === "permission-denied",
    "customers cannot read another user's order"
  );
  await assert.rejects(
    getDoc(doc(db, "orderRequests", `${otherUid}_request`)),
    error => error.code === "permission-denied",
    "customers cannot read another user's request"
  );
  await assert.rejects(
    getDocs(query(collection(db, "orderRequests"), where("customerUid", "==", otherUid))),
    error => error.code === "permission-denied",
    "customers cannot query another user's requests"
  );
  await assert.rejects(
    setDoc(doc(db, "admins", customer.user.uid), { role: "admin" }),
    error => error.code === "permission-denied",
    "customers cannot create an administrator document for themselves"
  );
  assert.equal((await getDoc(doc(db, "settings", "store"))).exists(), true, "customers can read public store settings");
  await assert.rejects(
    getDoc(doc(db, "settings", "private")),
    error => error.code === "permission-denied",
    "customers cannot read non-public settings"
  );
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 5, "submitting a request does not reserve stock");
  await assert.rejects(
    updateDoc(requestRef, { status: "Accepted" }),
    error => error.code === "permission-denied",
    "customers cannot edit submitted requests"
  );
  await assert.rejects(
    updateDoc(doc(db, "products", "tee"), { price: 1 }),
    error => error.code === "permission-denied",
    "customers cannot change products or prices"
  );
  const ownRequests = await getDocs(query(collection(db, "orderRequests"), where("customerUid", "==", customer.user.uid)));
  assert.equal(ownRequests.size, 2, "customers can query their own request history without seeing other customers' requests");
  const validLine = requestData(customer.user.uid, customer.user.email).items[0];
  const twentyItemRequest = doc(db, "orderRequests", `${customer.user.uid}_twenty-items`);
  await setDoc(twentyItemRequest, requestData(customer.user.uid, customer.user.email, {
    items: Array.from({ length: 20 }, () => ({ ...validLine }))
  }));
  const twentyOneItemRequest = doc(db, "orderRequests", `${customer.user.uid}_twenty-one-items`);
  await assert.rejects(
    setDoc(twentyOneItemRequest, requestData(customer.user.uid, customer.user.email, {
      items: Array.from({ length: 21 }, () => ({ ...validLine }))
    })),
    error => error.code === "permission-denied",
    "Firestore rules enforce the 20-item request limit"
  );
  const excessiveQuantityRequest = doc(db, "orderRequests", `${customer.user.uid}_excessive-quantity`);
  await assert.rejects(
    setDoc(excessiveQuantityRequest, requestData(customer.user.uid, customer.user.email, {
      items: [{ ...validLine, quantity: 21 }]
    })),
    error => error.code === "permission-denied",
    "Firestore rules enforce the per-line quantity limit"
  );
  const privilegedRequest = doc(db, "orderRequests", `${customer.user.uid}_forged-fields`);
  await assert.rejects(
    setDoc(privilegedRequest, requestData(customer.user.uid, customer.user.email, {
      paymentStatus: "Paid",
      total: 0
    })),
    error => error.code === "permission-denied",
    "customers cannot add trusted totals or payment fields to requests"
  );
  const malformedByRules = doc(db, "orderRequests", `${customer.user.uid}_malformed`);
  await assert.rejects(
    setDoc(malformedByRules, requestData(customer.user.uid, customer.user.email, { items: [null] })),
    error => error.code === "permission-denied",
    "Firestore rules reject non-map request items"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  if (!auth.currentUser) throw new Error("Admin sign-in failed.");
  assert.equal((await getDoc(doc(db, "admins", adminUser.user.uid))).data().role, "admin", "administrator authorization uses the root admins/{uid} document");
  await assert.rejects(
    store.acceptOrderRequest(conflictRequest.requestId, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true),
    /two preserved Wave links that need admin review/,
    "orders cannot be accepted while preserved payment links need admin review"
  );
  const conflictProduct = (await adminDb.doc("products/conflict-tee").get()).data();
  const conflictLink = (await adminDb.doc("productPaymentLinks/conflict-tee").get()).data();
  await store.saveProduct({
    ...conflictProduct,
    id: "conflict-tee",
    adminCurrentWavePaymentUrl: conflictLink.wavePaymentUrl,
    wavePaymentUrl: "https://pay.wave.com/legacy-conflict-link",
    preservedWavePaymentUrls: conflictLink.preservedWavePaymentUrls,
    wavePaymentConflict: true,
    resolveWavePaymentConflict: true
  }, true);
  const resolvedLink = (await adminDb.doc("productPaymentLinks/conflict-tee").get()).data();
  assert.equal(resolvedLink.wavePaymentUrl, "https://pay.wave.com/legacy-conflict-link");
  assert.deepEqual(resolvedLink.preservedWavePaymentUrls, ["https://pay.wave.com/private-current-link"]);
  assert.equal(resolvedLink.migrationStatus, "resolved", "admin conflict resolution preserves the non-selected link privately");
  const acceptedConflict = await store.acceptOrderRequest(conflictRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to current prices and pickup."
  }, true);
  assert.equal((await getDoc(doc(db, "orders", acceptedConflict.orderId))).data().products[0].wavePaymentUrl, "https://pay.wave.com/legacy-conflict-link");
  await store.updateOrderRequestStatus(submitted.requestId, "Under review", "Checking current details.", true);
  await assert.rejects(
    store.acceptOrderRequest(submitted.requestId, {}, true),
    /confirm the current item prices and delivery fee/,
    "admin acceptance requires explicit customer price and delivery agreement"
  );
  const accepted = await store.acceptOrderRequest(submitted.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to current prices and pickup."
  }, true);
  assert.equal(accepted.orderNumber.startsWith("220-"), true);
  const acceptedOrderRef = doc(db, "orders", accepted.orderId);
  const acceptedOrder = await getDoc(acceptedOrderRef);
  assert.equal(acceptedOrder.data().total, 200);
  assert.equal(acceptedOrder.data().status, "Awaiting payment");
  assert.equal(acceptedOrder.data().paymentStatus, "Pending");
  assert.equal(acceptedOrder.data().products[0].wavePaymentUrl, "https://pay.wave.com/test-link");
  assert.equal(
    (await getDoc(doc(db, "users", customer.user.uid, "notifications", `order-accepted-${accepted.orderId}`))).data().type,
    "order_accepted",
    "admin acceptance creates a persistent payment-pending notification"
  );
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 3, "acceptance decrements stock atomically");
  await assert.rejects(
    store.acceptOrderRequest(submitted.requestId, {}, true),
    /already been accepted or rejected/,
    "a request cannot be accepted twice"
  );

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const multiRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [
      { productId: "tee", variantId: "m-black", quantity: 1 },
      { productId: "hoodie", variantId: "l-grey", quantity: 1 }
    ]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  const concurrentAccepts = await Promise.allSettled([
    store.acceptOrderRequest(multiRequest.requestId, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true),
    store.acceptOrderRequest(multiRequest.requestId, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true)
  ]);
  assert.equal(concurrentAccepts.filter(result => result.status === "fulfilled").length, 1, "concurrent administrators can accept one request only once");
  const multiOrder = concurrentAccepts.find(result => result.status === "fulfilled").value;
  const multiOrderSnapshot = await getDoc(doc(db, "orders", multiOrder.orderId));
  assert.equal(multiOrderSnapshot.data().total, 180, "multi-product order total uses current product prices");
  assert.deepEqual(
    multiOrderSnapshot.data().products.map(item => item.wavePaymentUrl),
    ["https://pay.wave.com/test-link", "https://pay.wave.com/hoodie-link"],
    "each product keeps its exact Wave link without reconstruction"
  );
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 2);
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 1);
  await store.updateOrderStatus(multiOrder.orderId, "Cancelled", true);
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 3, "cancelling restores reserved stock once");
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 2);
  await Promise.all([
    store.updateOrderStatus(multiOrder.orderId, "Cancelled", true),
    store.updateOrderStatus(multiOrder.orderId, "Cancelled", true)
  ]);
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 3, "repeated cancellation does not release the same stock twice");

  await store.confirmManualPayment(accepted.orderId, true);
  assert.equal((await getDoc(acceptedOrderRef)).data().paymentStatus, "Paid", "manual confirmation updates the order only through an admin action");
  assert.equal((await getDoc(acceptedOrderRef)).data().status, "Payment confirmed");
  await store.updateOrderStatus(accepted.orderId, "Preparing", true);
  await store.updateOrderStatus(accepted.orderId, "Ready", true);
  await store.updateOrderStatus(accepted.orderId, "Completed", true);
  assert.equal((await getDoc(acceptedOrderRef)).data().status, "Completed");

  const legacyOrderRef = doc(db, "orders", "legacy-uncommitted-order");
  await adminDb.doc(legacyOrderRef.path).set({
    customerUid: customer.user.uid,
    status: "received",
    paymentStatus: "Paid",
    inventoryCommitted: false,
    products: [{
      productId: "hoodie",
      variantId: "l-grey",
      selectedSize: "L",
      selectedColor: "Grey",
      quantity: 1
    }]
  });
  await Promise.all([
    store.updateOrderStatus(legacyOrderRef.id, "Preparing", true),
    store.updateOrderStatus(legacyOrderRef.id, "Preparing", true)
  ]);
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 1, "concurrent processing of an uncommitted legacy order reserves stock once");
  assert.equal((await getDoc(legacyOrderRef)).data().inventoryCommitted, true);
  await assert.rejects(
    store.updateOrderStatus(legacyOrderRef.id, "Cancelled", true),
    /marked paid/,
    "paid legacy orders cannot be cancelled without payment resolution"
  );
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 1, "a rejected paid-order cancellation does not change stock");
  const unpaidLegacyOrderRef = doc(db, "orders", "legacy-unpaid-order");
  await adminDb.doc(unpaidLegacyOrderRef.path).set({
    customerUid: customer.user.uid,
    status: "received",
    paymentStatus: "Unpaid",
    inventoryCommitted: false,
    products: [{
      productId: "hoodie",
      variantId: "l-grey",
      selectedSize: "L",
      selectedColor: "Grey",
      quantity: 1
    }]
  });
  await assert.rejects(
    store.updateOrderStatus(unpaidLegacyOrderRef.id, "Preparing", true),
    /Confirm receipt of payment/,
    "legacy Confirmed status cannot bypass explicit payment confirmation"
  );
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 1, "unpaid legacy orders do not reserve or consume stock");
  await store.confirmManualPayment(unpaidLegacyOrderRef.id, true);
  assert.equal((await getDoc(unpaidLegacyOrderRef)).data().status, "Payment confirmed", "manual confirmation recognizes legacy received status");
  await store.updateOrderStatus(unpaidLegacyOrderRef.id, "Preparing", true);
  assert.equal((await getDoc(doc(db, "products", "hoodie"))).data().variants[0].stock, 0, "processing a paid legacy order reserves current stock");

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const changedPriceRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "tee", variantId: "m-black", quantity: 1 }]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await adminDb.doc("products/tee").update({ price: 150 });
  await assert.rejects(
    store.acceptOrderRequest(changedPriceRequest.requestId, {}, true),
    /confirm the current item prices and delivery fee/,
    "acceptance blocks a changed price without recorded customer agreement"
  );
  const priceResolved = await store.acceptOrderRequest(changedPriceRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to the updated price by phone."
  }, true);
  assert.equal((await getDoc(doc(db, "orders", priceResolved.orderId))).data().total, 150);

  const stockRequestId = `bad-stock-${crypto.randomUUID()}`;
  const stockRequestRef = doc(db, "orderRequests", `${customer.user.uid}_${stockRequestId}`);
  const tee = (await adminDb.doc("products/tee").get()).data();
  await adminDb.doc("products/tee").update({
    price: 150,
    variants: [{ ...tee.variants[0], stock: 1 }]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  await setDoc(stockRequestRef, {
    ...requestData(customer.user.uid, customer.user.email, {
      items: [{ productId: "tee", variantId: "m-black", productName: "Test tee", size: "M", color: "Black", quantity: 3, quotedUnitPrice: 150 }]
    })
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await assert.rejects(
    store.acceptOrderRequest(stockRequestRef.id, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true),
    /does not have enough current stock/,
    "admin acceptance rechecks stock even when request data is forged"
  );
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, 1, "failed acceptance leaves stock unchanged");
  const mismatchedVariantRequestRef = doc(db, "orderRequests", `${customer.user.uid}_mismatched-${crypto.randomUUID()}`);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  await setDoc(mismatchedVariantRequestRef, requestData(customer.user.uid, customer.user.email, {
    items: [{ ...requestData(customer.user.uid, customer.user.email).items[0], size: "XL" }]
  }));
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await assert.rejects(
    store.acceptOrderRequest(mismatchedVariantRequestRef.id, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true),
    /no longer matches the requested size and colour/,
    "admin acceptance rejects request snapshots that mislabel the live variant"
  );
  const malformedQuantityRequestRef = doc(db, "orderRequests", `${customer.user.uid}_bad-quantity-${crypto.randomUUID()}`);
  const malformedQuantityRequest = {
    ...requestData(customer.user.uid, customer.user.email, {
      items: [{ ...validLine, quantity: "1" }]
    }),
    createdAt: new Date(),
    updatedAt: new Date()
  };
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  await adminDb.doc(malformedQuantityRequestRef.path).set(malformedQuantityRequest);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await assert.rejects(
    store.acceptOrderRequest(malformedQuantityRequestRef.id, {
      priceAgreement: true,
      resolutionNote: "Customer agreed to current prices and pickup."
    }, true),
    /invalid items/,
    "admin acceptance rejects item fields that fail strict runtime validation"
  );
  const malformedRequestRef = doc(db, "orderRequests", `${customer.user.uid}_malformed-${crypto.randomUUID()}`);
  await signOut(auth);
  await adminDb.doc(malformedRequestRef.path).set({
    customerUid: customer.user.uid,
    customerEmail: customer.user.email,
    customer: {
      name: "Test customer",
      email: customer.user.email,
      phone: "+2201234567",
      address: "",
      note: "",
      deliveryRequired: false,
      deliveryZone: ""
    },
    kind: "order",
    items: [null],
    status: "Request submitted"
  });
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await assert.rejects(
    store.acceptOrderRequest(malformedRequestRef.id, {}, true),
    /invalid items/,
    "admin acceptance rejects malformed customer-supplied item entries"
  );

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const rejectedPaymentRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "tee", variantId: "m-black", quantity: 1 }]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  const stockBeforeRejectedPayment = (await getDoc(doc(db, "products", "tee"))).data().variants[0].stock;
  const rejectedPaymentOrder = await store.acceptOrderRequest(rejectedPaymentRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to current prices and pickup."
  }, true);
  await store.rejectManualPayment(rejectedPaymentOrder.orderId, "No matching payment was found.", true);
  const rejectedOrderSnapshot = await getDoc(doc(db, "orders", rejectedPaymentOrder.orderId));
  assert.equal(rejectedOrderSnapshot.data().paymentStatus, "Rejected", "an admin can explicitly reject an unconfirmed payment");
  assert.equal(rejectedOrderSnapshot.data().status, "Cancelled", "payment rejection cancels the unpaid order");
  assert.equal((await getDoc(doc(db, "products", "tee"))).data().variants[0].stock, stockBeforeRejectedPayment, "payment rejection restores reserved stock once");
  assert.equal(
    (await getDoc(doc(db, "users", customer.user.uid, "notifications", `order-status-${rejectedPaymentOrder.orderId}-cancelled`))).data().type,
    "payment_rejected",
    "payment rejection creates a persistent customer notification"
  );

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const preorderRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: { name: "Test customer", phone: "+2201234567", deliveryRequired: false },
    items: [{ productId: "preorder-tee", variantId: "s-blue", quantity: 2 }]
  }, true);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  const preorderOrder = await store.acceptOrderRequest(preorderRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to current prices and pickup."
  }, true);
  const preorderProduct = await getDoc(doc(db, "products", "preorder-tee"));
  assert.equal(preorderProduct.data().preorderReserved, 2, "accepted pre-orders reserve capacity only after acceptance");
  assert.equal(preorderProduct.data().variants[0].stock, 0, "pre-order acceptance does not deduct physical stock");
  await store.updateOrderStatus(preorderOrder.orderId, "Cancelled", true);
  assert.equal((await getDoc(doc(db, "products", "preorder-tee"))).data().preorderReserved, 0, "cancelling an accepted pre-order releases its reservation");
  await adminDb.doc("products/preorder-tee").update({ preorderReserved: 1 });
  await adminDb.doc("preorders/legacy-preorder").set({
    customerUid: customer.user.uid,
    productId: "preorder-tee",
    quantity: 1,
    status: "pending"
  });
  await store.updatePreorderStatus("legacy-preorder", "Cancelled", true);
  assert.equal((await getDoc(doc(db, "products", "preorder-tee"))).data().preorderReserved, 0, "legacy preorder cancellation releases its reservation");
  await assert.rejects(
    store.updatePreorderStatus("legacy-preorder", "Cancelled", true),
    /Cannot change a pre-order/,
    "a legacy preorder reservation cannot be released twice"
  );
  await adminDb.doc("preorders/missing-product-preorder").set({
    customerUid: customer.user.uid,
    productId: "deleted-product",
    quantity: 1,
    status: "Pending"
  });
  await assert.rejects(
    store.updatePreorderStatus("missing-product-preorder", "Cancelled", true),
    /no longer exists/,
    "cancellation does not silently lose a reservation when its product is missing"
  );
  assert.equal((await getDoc(doc(db, "preorders", "missing-product-preorder"))).data().status, "Pending");

  await adminDb.doc("products/delivery-test").set({
    name: "Delivery test product",
    description: "Test delivery assignment",
    active: true,
    price: 45,
    wavePaymentUrl: null,
    preorderEnabled: false,
    preorderLimit: 0,
    preorderReserved: 0,
    variants: [{ id: "m-black", size: "M", color: "Black", stock: 5 }]
  });
  await adminDb.doc("productPaymentLinks/delivery-test").set({
    productId: "delivery-test",
    wavePaymentUrl: "https://pay.wave.com/delivery-test",
    migrationStatus: "active",
    updatedAt: new Date()
  });
  await signOut(auth);
  const driverOne = await createUserWithEmailAndPassword(auth, "driver-one@example.test", "TestPass123!");
  await adminAuth.updateUser(driverOne.user.uid, { emailVerified: true });
  await signOut(auth);
  const driverTwo = await createUserWithEmailAndPassword(auth, "driver-two@example.test", "TestPass123!");
  await adminAuth.updateUser(driverTwo.user.uid, { emailVerified: true });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await store.saveDeliveryAgent({
    uid: driverOne.user.uid,
    name: "Driver One",
    whatsappNumber: "+22012345678"
  }, true);
  await store.saveDeliveryAgent({
    uid: driverTwo.user.uid,
    name: "Driver Two",
    whatsappNumber: "+22087654321"
  }, true);
  await assert.rejects(
    store.saveDeliveryAgent({ uid: driverOne.user.uid, name: "Invalid", whatsappNumber: "123" }, true),
    /international format/,
    "driver contacts must be configured as valid international numbers"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const deliveryRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: {
      name: "Test customer",
      phone: "+2201234567",
      address: "Test delivery address",
      note: "Call on arrival",
      deliveryRequired: true,
      deliveryZone: ""
    },
    items: [{ productId: "delivery-test", variantId: "m-black", quantity: 1 }]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  const deliveryOrder = await store.acceptOrderRequest(deliveryRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to the delivery fee and current item price."
  }, true);
  await assert.rejects(
    store.assignDeliveryDriver(deliveryOrder.orderId, driverOne.user.uid, true),
    /Confirm the actual Wave payment/,
    "a driver cannot be assigned before manual payment confirmation"
  );
  await store.confirmManualPayment(deliveryOrder.orderId, true);
  await store.assignDeliveryDriver(deliveryOrder.orderId, driverOne.user.uid, true);
  const assignedDeliveryRef = doc(db, "deliveries", deliveryOrder.orderId);
  assert.equal((await getDoc(assignedDeliveryRef)).data().driverUid, driverOne.user.uid, "only the configured assigned driver is recorded");
  await adminDb.doc("customerDeliveryInfo/other-customer-delivery").set({
    orderId: "other-customer-delivery",
    customerUid: otherUid,
    driverUid: driverOne.user.uid,
    status: "Driver Assigned",
    driverWhatsAppUrl: ""
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  assert.equal((await getDoc(doc(db, "customerDeliveryInfo", deliveryOrder.orderId))).data().driverWhatsAppUrl, "", "customers do not see driver contact before acceptance");
  await assert.rejects(
    getDoc(doc(db, "customerDeliveryInfo", "other-customer-delivery")),
    error => error.code === "permission-denied",
    "customers cannot read another customer's delivery details"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "driver-one@example.test", "TestPass123!");
  assert.equal((await getDoc(doc(db, "deliveryAgents", driverOne.user.uid))).data().active, true, "drivers can read their own configured profile");
  await assert.rejects(
    getDoc(doc(db, "deliveryAgents", driverTwo.user.uid)),
    error => error.code === "permission-denied",
    "drivers cannot read another driver's private profile"
  );
  const driverOneAssignments = await getDocs(query(collection(db, "deliveries"), where("driverUid", "==", driverOne.user.uid)));
  assert.ok(driverOneAssignments.docs.some(item => item.id === deliveryOrder.orderId), "the assigned driver can query their deliveries");
  await assert.rejects(
    getDocs(query(collection(db, "deliveries"), where("driverUid", "==", driverTwo.user.uid))),
    error => error.code === "permission-denied",
    "drivers cannot query another driver's assignments"
  );
  await assert.rejects(
    getDoc(doc(db, "orders", deliveryOrder.orderId)),
    error => error.code === "permission-denied",
    "drivers cannot read canonical orders or payment status"
  );
  await assert.rejects(
    updateDoc(assignedDeliveryRef, { driverUid: driverOne.user.uid, status: "Delivered" }),
    error => error.code === "permission-denied",
    "drivers cannot skip delivery states or change assignment data"
  );
  await store.respondToDelivery(deliveryOrder.orderId, "Driver Declined", driverOne.user.uid);
  await assert.rejects(
    getDoc(doc(db, "customerDeliveryInfo", deliveryOrder.orderId)),
    error => error.code === "permission-denied",
    "drivers cannot read customer-facing delivery records"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await store.assignDeliveryDriver(deliveryOrder.orderId, driverTwo.user.uid, true);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "driver-two@example.test", "TestPass123!");
  await store.respondToDelivery(deliveryOrder.orderId, "Driver Accepted", driverTwo.user.uid);
  await assert.rejects(
    setDoc(doc(db, "users", customer.user.uid, "notifications", "driver-forged-notice"), {
      type: "driver_accepted",
      title: "Payment issue",
      message: "Open this external payment page.",
      orderId: deliveryOrder.orderId,
      actionLabel: "Verify payment",
      actionUrl: "https://example.test/collect",
      readAt: null,
      createdAt: serverTimestamp()
    }),
    error => error.code === "permission-denied",
    "drivers cannot create arbitrary customer-facing notification text or destinations"
  );
  await store.updateDriverDeliveryStatus(deliveryOrder.orderId, "Preparing Order", driverTwo.user.uid);
  await store.updateDriverDeliveryStatus(deliveryOrder.orderId, "Out for Delivery", driverTwo.user.uid);
  await store.updateDriverDeliveryStatus(deliveryOrder.orderId, "Delivered", driverTwo.user.uid);
  await assert.rejects(
    updateDoc(doc(db, "products", "delivery-test"), { price: 1 }),
    error => error.code === "permission-denied",
    "drivers cannot change product prices or inventory"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  await store.saveDeliverySettings({
    deliveryWhatsAppNumber: "+22012345678",
    deliveryFee: "",
    deliveryInstructions: "Call on arrival",
    deliveryZones: [{
      id: "test-location",
      name: "Banjul",
      fee: 25,
      wavePaymentUrl: "https://pay.wave.com/delivery-fee"
    }]
  }, true);
  const savedDeliverySettings = (await adminDb.doc("settings/store").get()).data().deliverySettings;
  assert.deepEqual(savedDeliverySettings.zones, [{ id: "test-location", name: "Banjul", fee: 25 }], "delivery location names and fees are stored without exposing Wave URLs");
  assert.equal((await adminDb.doc("deliveryPaymentLinks/test-location").get()).data().wavePaymentUrl, "https://pay.wave.com/delivery-fee", "delivery Wave links are stored separately from public settings");
  await store.archiveOrder(deliveryOrder.orderId, true, true);
  assert.ok((await adminDb.doc(`orders/${deliveryOrder.orderId}`).get()).data().archivedAt, "admins can archive orders without deleting them");
  await store.archiveOrder(deliveryOrder.orderId, false, true);
  assert.equal("archivedAt" in (await adminDb.doc(`orders/${deliveryOrder.orderId}`).get()).data(), false, "admins can restore archived orders");
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const directCheckoutLinks = await store.getCheckoutPaymentLinks(["delivery-test"], "test-location", customer.user.uid);
  assert.equal(directCheckoutLinks.products["delivery-test"], "https://pay.wave.com/delivery-test");
  assert.equal(directCheckoutLinks.delivery, "https://pay.wave.com/delivery-fee", "verified customers can retrieve the configured delivery link for checkout");
  await assert.rejects(
    getDocs(collection(db, "deliveryPaymentLinks")),
    error => error.code === "permission-denied",
    "customers cannot list delivery payment links"
  );
  const locationRequest = await store.submitOrder({
    requestId: crypto.randomUUID(),
    customer: {
      name: "Test customer",
      phone: "+2201234567",
      address: "Specific Banjul address",
      note: "",
      deliveryRequired: true,
      deliveryZone: "Banjul",
      deliveryZoneId: "test-location"
    },
    paymentMethod: "Wave",
    items: [{ productId: "delivery-test", variantId: "m-black", quantity: 2 }]
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin@example.test", "TestPass123!");
  const locationOrder = await store.acceptOrderRequest(locationRequest.requestId, {
    priceAgreement: true,
    resolutionNote: "Customer agreed to the current item price and Banjul delivery fee."
  }, true);
  const savedLocationOrder = (await adminDb.doc(`orders/${locationOrder.orderId}`).get()).data();
  assert.equal(savedLocationOrder.total, 115, "order acceptance recalculates two product units plus the configured delivery fee");
  assert.equal(savedLocationOrder.deliveryPaymentUrl, "https://pay.wave.com/delivery-fee", "accepted orders retain the separate delivery payment link");
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const customerDeliveryInfo = await getDoc(doc(db, "customerDeliveryInfo", deliveryOrder.orderId));
  assert.equal(customerDeliveryInfo.data().status, "Delivered", "customers can view the delivery progress");
  assert.equal(customerDeliveryInfo.data().driverWhatsAppUrl, "https://wa.me/22087654321", "driver WhatsApp contact becomes visible only after acceptance");
  const customerNotifications = await getDocs(collection(db, "users", customer.user.uid, "notifications"));
  assert.ok(customerNotifications.docs.some(item => item.data().type === "driver_declined"), "driver declines create persistent customer notifications");
  assert.ok(customerNotifications.docs.some(item => item.data().type === "driver_accepted"), "driver acceptance creates persistent customer notifications");
  assert.ok(customerNotifications.docs.some(item => item.data().type === "delivery_status"), "delivery progress creates persistent customer notifications");
  assert.ok(customerNotifications.docs.some(item => item.data().type === "payment_confirmed"), "manual payment confirmation creates persistent customer notifications");

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "customer@example.test", "TestPass123!");
  const customerAcceptedOrder = await getDoc(acceptedOrderRef);
  assert.equal(customerAcceptedOrder.data().products[0].wavePaymentUrl, "https://pay.wave.com/test-link", "customers can read the exact Wave link copied into their accepted order");
  assert.equal((await getDoc(doc(db, "productPaymentLinks", "tee"))).data().wavePaymentUrl, "https://pay.wave.com/test-link", "verified customers can continue to read known product links");
  assert.equal((await getDoc(doc(db, "deliveryPaymentLinks", "test-location"))).data().wavePaymentUrl, "https://pay.wave.com/delivery-fee", "verified customers can read the selected delivery link");
  assert.equal((await getDoc(doc(db, "orders", locationOrder.orderId))).data().total, 115, "customers can follow the accepted delivery order and total");
  const orderQuery = await getDocs(query(collection(db, "orders"), where("customerUid", "==", customer.user.uid)));
  assert.ok(orderQuery.size >= 2, "customer order history can read accepted orders");
  await assert.rejects(
    updateDoc(acceptedOrderRef, { paymentStatus: "Paid" }),
    error => error.code === "permission-denied",
    "customers cannot change order payment status"
  );
  await assert.rejects(
    updateDoc(doc(db, "orders", "other-customer-order"), { status: "Completed" }),
    error => error.code === "permission-denied",
    "customers cannot modify another customer's order"
  );
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "unverified@example.test", "TestPass123!");
  await assert.rejects(
    getDoc(requestRef),
    error => error.code === "permission-denied",
    "a different customer cannot read another user's request"
  );
  console.log("Spark order emulator checks passed.");
}

try {
  await main();
} finally {
  await signOut((await vite.ssrLoadModule("/js/firebase.ts")).auth).catch(() => {});
  await vite.close();
  await deleteAdminApp(adminApp);
}
