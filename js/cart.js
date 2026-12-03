const storageKey = "two-twenty-cart-v1";

function readCart() {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(data) ? data : [];
  } catch (error) {
    console.warn("Saved cart could not be read; starting with an empty cart.", error);
    return [];
  }
}

let items = readCart();
const listeners = new Set();
const persist = () => {
  localStorage.setItem(storageKey, JSON.stringify(items));
  listeners.forEach(listener => listener(getItems()));
};
const keyFor = item => `${item.productId}:${item.variantId}:${item.preorder ? "preorder" : "stock"}`;

export const getItems = () => items.map(item => ({ ...item }));
export const getCount = () => items.reduce((count, item) => count + item.quantity, 0);
export const subscribeCart = listener => {
  listeners.add(listener);
  listener(getItems());
  return () => listeners.delete(listener);
};

export function addToCart(item) {
  const existing = items.find(row => keyFor(row) === keyFor(item));
  if (existing) existing.quantity += item.quantity;
  else items.push({ ...item });
  persist();
}

export function updateCartItem(key, quantity) {
  if (quantity <= 0) items = items.filter(item => keyFor(item) !== key);
  else items = items.map(item => keyFor(item) === key ? { ...item, quantity } : item);
  persist();
}

export function changeCartVariant(key, variant, preorderLimit = 0) {
  const item = items.find(row => keyFor(row) === key);
  if (!item || !variant) return false;
  const otherQuantity = items
    .filter(row => row !== item && row.productId === item.productId && row.variantId === variant.id && row.preorder === item.preorder)
    .reduce((sum, row) => sum + row.quantity, 0);
  const limit = item.preorder ? preorderLimit : Number(variant.stock);
  if (limit <= 0 || otherQuantity + item.quantity > limit) return false;
  items = items.filter(row => row !== item);
  const changed = { ...item, variantId: variant.id, size: variant.size, color: variant.color };
  const existing = items.find(row => keyFor(row) === keyFor(changed));
  if (existing) existing.quantity += changed.quantity;
  else items.push(changed);
  persist();
  return true;
}

export function removeCartItem(key) {
  items = items.filter(item => keyFor(item) !== key);
  persist();
}

export function removeCartItems(keys) {
  const removed = new Set(keys);
  items = items.filter(item => !removed.has(keyFor(item)));
  persist();
}

export function clearCart() {
  items = [];
  persist();
}

export { keyFor as cartItemKey };
