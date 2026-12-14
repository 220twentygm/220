import assert from "node:assert/strict";
import test from "node:test";
import { getWishlist, toggleWishlist, WISHLIST_STORAGE_KEY } from "./wishlist.js";

function createStorage(initial = "[]") {
  const values = new Map([[WISHLIST_STORAGE_KEY, initial]]);
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value))
  };
}

test("guest wishlist persists unique product IDs and supports removal", () => {
  const storage = createStorage();

  assert.equal(toggleWishlist("tee-1", storage), true);
  assert.equal(toggleWishlist("tee-1", storage), false);
  assert.equal(toggleWishlist("hoodie-2", storage), true);
  assert.deepEqual(getWishlist(storage), ["hoodie-2"]);
});

test("wishlist ignores malformed IDs and reports unavailable storage on writes", () => {
  const storage = createStorage(JSON.stringify(["tee-1", "", null, " tee-1 "]));

  assert.deepEqual(getWishlist(storage), ["tee-1"]);
  assert.throws(() => toggleWishlist("tee-1", {
    getItem: () => "[]",
    setItem: () => { throw new Error("quota exceeded"); }
  }), /wishlist could not be saved/i);
  assert.throws(() => toggleWishlist(""), /Choose a product/);
});
