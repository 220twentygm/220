const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { formatWaveAmount, validateWaveSession, verifyWaveWebhookSignature } = require("../wave");

const now = 1764610000;
const secret = "local-wave-webhook-test-secret";
const body = Buffer.from('{"id":"EV_test_001","type":"checkout.session.completed","data":{"id":"cos-test001"}}');
const signature = createHmac("sha256", secret)
  .update(String(now))
  .update(body)
  .digest("hex");

assert.equal(verifyWaveWebhookSignature(`t=${now},v1=${signature}`, body, secret, now), true);
assert.equal(verifyWaveWebhookSignature(`t=${now},v1=${signature}`, Buffer.from(`${body} `), secret, now), false);
assert.equal(verifyWaveWebhookSignature(`t=${now - 301},v1=${signature}`, body, secret, now), false);
assert.equal(verifyWaveWebhookSignature(`t=${now},v1=${"0".repeat(64)}`, body, secret, now), false);

assert.equal(formatWaveAmount(20, "GMD"), "20.00");
assert.equal(formatWaveAmount(20.5, "GMD"), "20.50");
assert.equal(formatWaveAmount(20, "XOF"), "20");
assert.throws(() => formatWaveAmount(20.5, "XOF"), /fractional XOF/);
assert.throws(() => formatWaveAmount(20, "UGX"), /not configured/);

const order = { orderId: "customer_request_000000000001", total: 45.5, currency: "GMD" };
const paidSession = {
  id: "cos-session001",
  client_reference: order.orderId,
  amount: "45.50",
  currency: "GMD",
  checkout_status: "complete",
  payment_status: "succeeded",
  transaction_id: "T_WAVE_123"
};
assert.equal(validateWaveSession(paidSession, order, { requirePaid: true }), paidSession);
assert.throws(() => validateWaveSession({ ...paidSession, amount: "45.49" }, order, { requirePaid: true }), /do not match/);
assert.throws(() => validateWaveSession({ ...paidSession, currency: "XOF" }, order, { requirePaid: true }), /do not match/);
assert.throws(() => validateWaveSession({ ...paidSession, client_reference: "another-order" }, order, { requirePaid: true }), /do not match/);
assert.throws(() => validateWaveSession({ ...paidSession, payment_status: "processing" }, order, { requirePaid: true }), /not confirmed/);

console.log("Wave signature, replay-window, amount, currency, order-binding, and confirmed-session checks passed.");
