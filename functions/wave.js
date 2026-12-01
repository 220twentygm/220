const { createHmac, timingSafeEqual } = require("node:crypto");

function verifyWaveWebhookSignature(signatureHeader, rawBody, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof signatureHeader !== "string" || !Buffer.isBuffer(rawBody) || !secret) return false;
  const parts = signatureHeader.split(",").map(part => part.trim());
  const timestampPart = parts.find(part => part.startsWith("t="));
  const timestamp = timestampPart?.slice(2);
  const signatures = parts
    .filter(part => part.startsWith("v1="))
    .map(part => part.slice(3))
    .filter(value => /^[a-f0-9]{64}$/i.test(value));
  if (!/^\d{1,12}$/.test(timestamp || "") || !signatures.length) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(timestamp).update(rawBody).digest();
  return signatures.some(value => {
    const actual = Buffer.from(value, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

function amountMinorUnits(value, currency) {
  const decimalPlaces = currencyDecimalPlaces(currency);
  const amount = String(value ?? "");
  const pattern = decimalPlaces === 0 ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/;
  if (!pattern.test(amount)) throw new Error("Wave returned an invalid amount.");
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * (10n ** BigInt(decimalPlaces))
    + BigInt((fraction + "0".repeat(decimalPlaces)).slice(0, decimalPlaces) || "0");
}

function formatWaveAmount(value, currency) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("A positive order total is required for Wave checkout.");
  const decimalPlaces = currencyDecimalPlaces(currency);
  if (decimalPlaces === 0 && !Number.isInteger(amount)) throw new Error("Wave does not accept fractional XOF amounts.");
  return amount.toFixed(decimalPlaces);
}

function currencyDecimalPlaces(currency) {
  if (currency === "GMD") return 2;
  if (currency === "XOF") return 0;
  throw new Error("Wave amount formatting is not configured for this currency.");
}

function validateWaveSession(session, order, { requirePaid = false } = {}) {
  if (!session || typeof session !== "object"
    || session.client_reference !== order.orderId
    || String(session.currency || "") !== String(order.currency || "GMD")
    || amountMinorUnits(session.amount, session.currency) !== amountMinorUnits(order.total, order.currency || "GMD")) {
    throw new Error("Wave checkout details do not match this order.");
  }
  if (!/^cos-[A-Za-z0-9_-]{1,40}$/.test(String(session.id || ""))) {
    throw new Error("Wave returned an invalid checkout session ID.");
  }
  if (requirePaid && (session.payment_status !== "succeeded" || session.checkout_status !== "complete" || !session.transaction_id)) {
    throw new Error("Wave has not confirmed this payment.");
  }
  if (!requirePaid) {
    let launchUrl;
    try { launchUrl = new URL(String(session.wave_launch_url || "")); }
    catch { throw new Error("Wave returned an invalid checkout link."); }
    if (launchUrl.protocol !== "https:" || launchUrl.hostname !== "pay.wave.com" || launchUrl.username || launchUrl.password) {
      throw new Error("Wave returned an invalid checkout link.");
    }
  }
  return session;
}

module.exports = { verifyWaveWebhookSignature, formatWaveAmount, validateWaveSession };
