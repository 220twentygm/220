export function normalizeCategoryName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const removedPresetCategoryIds = new Set(["main-mens", "main-womens", "main-unisex", "main-accessories"]);

export function isRemovedPresetCategory(category) {
  return typeof category === "string"
    ? removedPresetCategoryIds.has(category)
    : category?.isDefault === true || removedPresetCategoryIds.has(category?.id);
}

export function visibleHomepageCategories(categories) {
  if (!Array.isArray(categories)) throw new Error("Categories must be provided as a list.");
  return categories.filter(category => category?.active !== false && !isRemovedPresetCategory(category));
}

export function buildProductCategoryOrderUpdates(products) {
  if (!Array.isArray(products)) throw new Error("Products must be provided as a list.");
  const groups = new Map();
  for (const product of products) {
    if (!product || typeof product.id !== "string" || !product.id) throw new Error("Every product must have an ID.");
    const categoryId = String(product.categoryId || "");
    if (!groups.has(categoryId)) groups.set(categoryId, []);
    groups.get(categoryId).push(product);
  }
  const timestamp = value => value?.toMillis?.() ?? (value ? Date.parse(value) || 0 : 0);
  const updates = [];
  for (const group of groups.values()) {
    group.sort((left, right) =>
      (Number(left.displayOrder) || 0) - (Number(right.displayOrder) || 0)
      || timestamp(left.createdAt) - timestamp(right.createdAt)
      || String(left.id).localeCompare(String(right.id)));
    group.forEach((product, index) => {
      const displayOrder = index + 1;
      if (Number(product.displayOrder) !== displayOrder) updates.push({ id: product.id, displayOrder });
    });
  }
  return { updates, categories: groups.size };
}

export function isProductStorefrontVisible(product, categoryIsAvailable) {
  return product.active === true
    && categoryIsAvailable
    && product.wavePaymentUrl == null;
}

export function getProductPublicationEvent(previous, current, hasAnnouncement) {
  if (current?.storefrontVisible !== true || current.comingSoon === true) return null;
  const hasStock = (current.variants || []).some(variant => Number(variant.stock) > 0);
  const canPreorder = current.preorderEnabled === true && Number(current.preorderLimit) > 0;
  if (!hasStock && !canPreorder) return null;
  const newlyAvailable = previous?.storefrontVisible !== true || previous.comingSoon === true;
  if (newlyAvailable) return hasAnnouncement ? (hasStock ? "product-restocked" : null) : "product-published";

  const previousStock = new Map((previous.variants || [])
    .map(variant => [String(variant.id || ""), Number(variant.stock) || 0]));
  const hasRestockedVariant = (current.variants || []).some(variant =>
    Number(variant.stock) > 0 && (previousStock.get(String(variant.id || "")) || 0) <= 0);
  const reactivatedWithStock = previous.active !== true && hasStock;
  return hasRestockedVariant || reactivatedWithStock ? "product-restocked" : null;
}

export function homepageImageReference(value) {
  const image = String(value || "").trim();
  if (!image) return "";
  const publicPath = image.replace(/^\.\//, "").replace(/^public\//, "");
  if (/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_-][A-Za-z0-9._/-]*\.(?:avif|gif|jpe?g|png|webp)$/i.test(publicPath)
    && !publicPath.includes("\\")
    && !publicPath.includes("//")) return publicPath;
  if (image.length > 2048) throw new Error("Homepage image URLs must be 2048 characters or fewer.");
  let url;
  try { url = new URL(image); }
  catch { throw new Error("Use an HTTPS image URL or a repository image path such as assets/products/hero.jpg."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("Homepage image URLs must use HTTPS and cannot contain credentials.");
  }
  return url.href;
}
