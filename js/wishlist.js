export const WISHLIST_STORAGE_KEY = "two-twenty-wishlist-v1";

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function getWishlist(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const saved = JSON.parse(store.getItem(WISHLIST_STORAGE_KEY) || "[]");
    if (!Array.isArray(saved)) throw new Error("Saved wishlist data is not a list.");
    return [...new Set(saved.filter(id => typeof id === "string" && id.trim()).map(id => id.trim()))];
  } catch (error) {
    console.warn("Saved wishlist could not be read.", error);
    return [];
  }
}

export function toggleWishlist(productId, storage = null) {
  const id = String(productId || "").trim();
  if (!id) throw new Error("Choose a product before updating your wishlist.");
  const store = resolveStorage(storage);
  if (!store) throw new Error("Wishlist storage is unavailable in this browser.");
  const current = getWishlist(store);
  const saved = current.includes(id);
  const next = saved ? current.filter(item => item !== id) : [...current, id];
  try {
    store.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(next));
  } catch {
    throw new Error("Your wishlist could not be saved. Check your browser storage settings and try again.");
  }
  return !saved;
}
