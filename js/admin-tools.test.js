import test from "node:test";
import assert from "node:assert/strict";
import { buildProductCategoryOrderUpdates, getProductPublicationEvent, homepageImageReference, isProductStorefrontVisible, normalizeCategoryName, visibleHomepageCategories } from "./admin-tools.js";

test("category names normalize consistently for duplicate checks", () => {
  assert.equal(normalizeCategoryName("Women's"), "womens");
});

test("homepage categories include active coming-soon categories but exclude hidden presets", () => {
  const categories = [
    { id: "tees", name: "T-Shirts", active: true, availability: "COMING SOON" },
    { id: "accessories", name: "Accessories", active: true },
    { id: "hidden", name: "Hidden", active: false },
    { id: "main-mens", name: "Men", active: true },
    { id: "legacy-default", name: "Legacy preset", active: true, isDefault: true }
  ];

  assert.deepEqual(visibleHomepageCategories(categories), categories.slice(0, 2));
  assert.throws(() => visibleHomepageCategories(null), /Categories must be provided as a list/);
});

test("product ordering restarts for each category and retains category assignments", () => {
  const products = [
    { id: "a-3", categoryId: "a", displayOrder: 45 },
    { id: "b-5", categoryId: "b", displayOrder: 90 },
    { id: "a-1", categoryId: "a", displayOrder: 21 },
    { id: "b-1", categoryId: "b", displayOrder: 4 },
    { id: "a-2", categoryId: "a", displayOrder: 30 },
    { id: "b-2", categoryId: "b", displayOrder: 8 },
    { id: "b-3", categoryId: "b", displayOrder: 25 },
    { id: "b-4", categoryId: "b", displayOrder: 60 }
  ];

  const result = buildProductCategoryOrderUpdates(products);
  const assignments = Object.fromEntries(products.map(product => [product.id, product.categoryId]));
  const orders = Object.fromEntries(result.updates.map(item => [item.id, item.displayOrder]));

  assert.equal(result.categories, 2);
  assert.deepEqual(
    Object.fromEntries(["a-1", "a-2", "a-3", "b-1", "b-2", "b-3", "b-4", "b-5"].map(id => [id, orders[id]])),
    { "a-1": 1, "a-2": 2, "a-3": 3, "b-1": 1, "b-2": 2, "b-3": 3, "b-4": 4, "b-5": 5 }
  );
  assert.deepEqual(Object.fromEntries(products.map(product => [product.id, product.categoryId])), assignments);
});

test("product ordering avoids writes when each category already starts at one", () => {
  assert.deepEqual(buildProductCategoryOrderUpdates([
    { id: "first", categoryId: "tees", displayOrder: 1 },
    { id: "second", categoryId: "tees", displayOrder: 2 },
    { id: "first-hat", categoryId: "accessories", displayOrder: 1 }
  ]), { updates: [], categories: 2 });
});

test("storefront visibility includes coming-soon products but requires an active product and category", () => {
  const product = { active: true, comingSoon: false, wavePaymentUrl: null };
  assert.equal(isProductStorefrontVisible(product, true), true);
  assert.equal(isProductStorefrontVisible(product, false), false);
  assert.equal(isProductStorefrontVisible({ ...product, active: false }, true), false);
  assert.equal(isProductStorefrontVisible({ ...product, comingSoon: true }, true), true);
  assert.equal(isProductStorefrontVisible({ ...product, wavePaymentUrl: "https://pay.example.test" }, true), false);
});

test("product availability notifications fire only when sellable products become available or restock", () => {
  const available = { active: true, storefrontVisible: true, comingSoon: false, variants: [{ id: "s-black", stock: 3 }] };
  const comingSoon = { active: true, storefrontVisible: true, comingSoon: true, variants: [{ id: "s-black", stock: 3 }] };

  assert.equal(getProductPublicationEvent(null, available, false), "product-published");
  assert.equal(getProductPublicationEvent(comingSoon, available, false), "product-published");
  assert.equal(getProductPublicationEvent(comingSoon, available, true), "product-restocked");
  assert.equal(getProductPublicationEvent(null, comingSoon, false), null);
  assert.equal(getProductPublicationEvent(available, { ...available, preorderEnabled: true, variants: [{ id: "s-black", stock: 0 }] }, true), null);
  assert.equal(getProductPublicationEvent(null, { ...comingSoon, storefrontVisible: false }, false), null);
  assert.equal(getProductPublicationEvent(
    { ...available, variants: [{ id: "s-black", stock: 0 }] },
    available,
    true
  ), "product-restocked");
});

test("homepage image references allow safe HTTPS URLs and public asset paths only", () => {
  assert.equal(homepageImageReference("public/images/hero.webp"), "images/hero.webp");
  assert.equal(homepageImageReference("./assets/products/hero.jpg"), "assets/products/hero.jpg");
  assert.equal(homepageImageReference("https://images.example.test/campaign.jpg"), "https://images.example.test/campaign.jpg");
  assert.throws(() => homepageImageReference("http://images.example.test/campaign.jpg"), /HTTPS/);
  assert.throws(() => homepageImageReference("images/../../private.jpg"), /HTTPS image URL or a repository image path/);
  assert.throws(() => homepageImageReference("https://user:password@images.example.test/hero.jpg"), /cannot contain credentials/);
});
