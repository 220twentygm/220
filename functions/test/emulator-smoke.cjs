const firestoreHost = process.env.TEST_FIRESTORE_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const authHost = process.env.TEST_AUTH_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const functionsHost = process.env.TEST_FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
process.env.FIRESTORE_EMULATOR_HOST = firestoreHost;

const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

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

async function verifyAuthUser(user) {
  await getAuth().updateUser(user.localId, { emailVerified: true });
  const signInResponse = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password: "TestPass123!", returnSecureToken: true })
  });
  const signInResult = await signInResponse.json();
  if (!signInResponse.ok) throw new Error(JSON.stringify(signInResult));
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
  const adminUser = await createAuthUser("admin@example.test");
  const unverifiedCustomer = await createAuthUser("unverified-customer@example.test");
  const customer = await verifyAuthUser(await createAuthUser("customer@example.test"));
  const otherCustomer = await createAuthUser("other-customer@example.test");
  await db.doc(`admins/${adminUser.localId}`).set({ role: "admin", createdAt: FieldValue.serverTimestamp() });
  await db.doc("settings/store").set({
    currency: "GMD",
    availablePaymentMethods: ["Test method"],
    deliverySettings: { deliveryFee: 5, instructions: "" }
  });
  await db.doc("products/smoke-product").set({
    name: "Smoke Product",
    description: "Local emulator test product",
    price: 20,
    categoryId: "test",
    images: [],
    active: true,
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
  await db.doc("categories/inactive-category").set({ name: "Inactive category", active: false });

  const firestoreApi = `http://${firestoreHost}/v1/projects/demo-twotwenty/databases/(default)/documents`;
  const publicProduct = await fetch(`${firestoreApi}/products/smoke-product`);
  assert.equal(publicProduct.status, 200, "public reads can access active products");
  const hiddenProduct = await fetch(`${firestoreApi}/products/inactive-product`);
  assert.equal(hiddenProduct.status, 403, "public reads cannot access inactive products");
  assert.equal((await fetch(`${firestoreApi}/categories/smoke-category`)).status, 200, "public reads can access active categories");
  assert.equal((await fetch(`${firestoreApi}/categories/inactive-category`)).status, 403, "public reads cannot access inactive categories");
  assert.equal((await fetch(`${firestoreApi}/settings/store`)).status, 200, "store settings are public-readable");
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
    body: JSON.stringify({ fields: { deliverySettings: { mapValue: { fields: { deliveryWhatsAppNumber: { stringValue: "+2201234567" } } } } } })
  });
  assert.equal(forbiddenSettingsWrite.status, 403, "customers cannot change the delivery WhatsApp setting");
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
  assert.equal(updatedProduct.fields.variants.arrayValue.values[0].mapValue.fields.stock.integerValue, "2");
  const deleteProduct = await fetch(`${firestoreApi}/products/admin-managed`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${adminUser.idToken}` }
  });
  assert.equal(deleteProduct.status, 200, "admins can delete products");

  const requestId = "smoke-order-request-0001";
  const orderData = {
    requestId,
    customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address" },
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
  const first = await callFunction("createOrder", orderData, customer.idToken);
  const duplicate = await callFunction("createOrder", orderData, customer.idToken);
  assert.equal(duplicate.orderId, first.orderId, "same request ID must return the original order");
  const pendingOrder = await db.doc(`orders/${first.orderId}`).get();
  assert.equal(pendingOrder.data().products[0].productPrice, 20, "order price must come from Firestore, not customer input");
  assert.equal(pendingOrder.data().subtotal, 40);
  assert.equal(pendingOrder.data().total, 45);
  assert.equal(pendingOrder.data().status, "Pending");
  assert.equal((await db.doc("products/smoke-product").get()).data().variants[0].stock, 3, "pending requests do not reserve confirmed stock");
  const second = await callFunction("createOrder", { ...orderData, requestId: "smoke-order-request-0002" }, customer.idToken);
  assert.equal((await db.collection("orders").get()).size, 2, "duplicate submission must not create another order");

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
    customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "", deliveryRequired: false },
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
    deliverySettings: { deliveryFee: 5, instructions: "", zones: [{ name: "Banjul", fee: 12.5 }] }
  });
  const zoneOrder = await callFunction("createOrder", {
    requestId: "smoke-order-zone-fee-0001",
    customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address", deliveryRequired: true, deliveryZone: "Banjul" },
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
      customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address", deliveryRequired: true, deliveryZone: "Unknown" },
      paymentMethod: "Test method",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /Choose a delivery area configured/
  );
  await db.doc("settings/store").update({
    deliverySettings: { deliveryFee: 5, instructions: "", zones: [] }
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
      customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address" },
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
    customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address" },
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
      customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address" },
      paymentMethod: "Test method",
      items: [{ productId: "smoke-product", variantId: "m-black", quantity: 1 }]
    }, customer.idToken),
    /pre-order requests only/
  );
  const preorderData = {
    requestId: "smoke-preorder-request-0001",
    customer: { name: "Test Customer", email: customer.email, phone: "5550100", address: "Test address" },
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
  console.log("Admin product CRUD/stock, public product/category/settings rules, customer isolation, denied client writes, idempotency, atomic stock workflows, legacy status handling, and pre-orders passed.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
