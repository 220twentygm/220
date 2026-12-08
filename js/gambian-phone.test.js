import test from "node:test";
import assert from "node:assert/strict";
import { formatGambianPhone, gambianPhoneInput, isValidGambianPhone, parseGambianPhone } from "./gambian-phone.js";

test("phone parsing recognizes the supported Gambian carrier prefixes", () => {
  assert.deepEqual(parseGambianPhone("+2208312345"), { carrier: "83", subscriber: "12345" });
  assert.deepEqual(parseGambianPhone("2208912345"), { carrier: "89", subscriber: "12345" });
  assert.deepEqual(parseGambianPhone("8612345"), { carrier: "86", subscriber: "12345" });
});

test("phone formatting requires an approved network and five subscriber digits", () => {
  assert.equal(formatGambianPhone("87", "12345"), "+2208712345");
  assert.equal(formatGambianPhone("", "", { optional: true }), "");
  assert.throws(() => formatGambianPhone("87", "", { optional: true }), /five-digit/);
  assert.equal(isValidGambianPhone("+2208912345"), true);
  assert.equal(isValidGambianPhone("+2218912345"), false);
  assert.throws(() => formatGambianPhone("88", "12345"), /Gambian mobile network/);
  assert.throws(() => formatGambianPhone("83", "1234"), /five-digit/);
});

test("phone input keeps the country code fixed and offers only supported networks", () => {
  const field = gambianPhoneInput({ name: "phone", label: "Phone", value: "+2208612345", required: true });
  assert.match(field, /aria-label="Country code \+220">\+220/);
  assert.match(field, /value="86" selected>86 · Comium/);
  assert.match(field, /maxlength="5" pattern="\[0-9\]\{5\}"/);
  assert.doesNotMatch(field, /value="88"/);
});
