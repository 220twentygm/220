import { firebaseReady } from "./firebase.ts";
import { watchAuth, registerCustomer, loginCustomer, loginWithGoogle, loginAdminWithGoogle, isAuthorizedAdminAccount, logoutCustomer, resetPassword, sendCustomerVerificationEmail, refreshEmailVerification, hasVerifiedCustomerEmail, updateCustomerProfile, watchCustomerProfile, watchSavedProducts, setSavedProduct } from "./auth.js";
import { watchCatalog } from "./catalog.js";
import { getItems, getCount, subscribeCart, addToCart, updateCartItem, changeCartVariant, removeCartItem, removeCartItems, cartItemKey } from "./cart.js";
import { notify } from "./notifications.js";
import { gambianPhoneFromForm, gambianPhoneInput } from "./gambian-phone.js";
import { saveProduct, deleteProduct, saveCategory, removeCategory, saveSettings, saveHomepageCustomization, saveWebsiteMode, organizeProductsByCategory, syncProductCategoryAvailability, saveDeliverySettings, getCheckoutPaymentLinks, archiveOrder, watchAdminCollection, watchCustomerOrders, watchCustomerOrderRequests, watchOrderRequests, watchCustomerPreorders, watchDeliveryAgent, watchCustomerNotifications, watchCustomerDeliveries, watchDriverDeliveries, saveDeliveryAgent, assignDeliveryDriver, respondToDelivery, updateDriverDeliveryStatus, markNotificationRead, dismissNotification, markAllNotificationsRead, publishAnnouncement, updateOrderStatus, confirmManualPayment, rejectManualPayment, updatePreorderStatus, saveOrderAmendment, submitOrder, updateOrderRequestStatus, acceptOrderRequest, exportWavePaymentLinkBackup, migrateLegacyWavePaymentLinks } from "./admin.js";
import { homepageImageReference, isRemovedPresetCategory, visibleHomepageCategories } from "./admin-tools.js";
import { beginLoading, withLoading } from "./loading.js";
import { errorMessageForUser } from "./error-messages.js";

if (!firebaseReady) document.body.classList.remove("catalog-pending");

const app = document.querySelector("#app");
const overlay = document.querySelector("#overlay-root");
const menu = document.querySelector("#mobile-menu");
let routeTransitionTimer = null;
let menuCloseTimer = null;
function setMobileMenuOpen(open) {
  const button = document.querySelector("#menu-button");
  window.clearTimeout(menuCloseTimer);
  if (open) {
    menu.hidden = false;
    window.requestAnimationFrame(() => menu.classList.add("is-open"));
  } else {
    menu.classList.remove("is-open");
    menuCloseTimer = window.setTimeout(() => {
      if (!menu.classList.contains("is-open")) menu.hidden = true;
    }, 240);
  }
  button?.setAttribute("aria-expanded", String(open));
}
function updateBackButton() {
  const button = document.querySelector("#back-button");
  if (button) button.classList.toggle("is-floating", !button.hidden && window.scrollY > 150);
}
function setCatalogInteractionLock(locked) {
  document.body.classList.toggle("catalog-pending", locked);
  for (const selector of ["#app", ".site-header", "#announcement", "#top-social-links", "#mobile-menu", "#back-button", "#site-footer", "#overlay-root", "#toast-root"]) {
    const element = document.querySelector(selector);
    if (element) element.inert = locked;
  }
  app?.setAttribute("aria-busy", String(locked));
}
const state = { products: [], adminProducts: [], productPaymentLinks: [], deliveryPaymentLinks: [], categories: [], adminCategories: [], settings: {}, settingsLoadedFromServer: false, auth: { user: null, isAdmin: false, isDeliveryAgent: false, configured: false }, route: "home", filters: {}, adminTab: "overview", adminCategorySelection: "", adminOrderView: "active", accountTab: "profile", orders: [], orderRequests: [], customerOrderRequests: [], preorders: [], adminDeliveries: [], deliveryAgents: [], driverDeliveries: [], customerDeliveryInfo: [], customerNotifications: [], announcements: [], announcementReads: [], notificationsReady: false, notificationError: "", imageObjectUrls: [], customerProfile: null, customerProfileReady: false, customerProfileError: "", customerOrdersReady: false, customerOrderRequestsReady: false, customerPreordersReady: false, customerOrdersError: "", customerOrderRequestsError: "", customerPreordersError: "", savedProductIds: [], savedProductsReady: false, savedProductsError: "", adminLoads: { products: false, productPaymentLinks: false, deliveryPaymentLinks: false, categories: false, orders: false, orderRequests: false, preorders: false, settings: false, deliveries: false, deliveryAgents: false, announcements: false }, adminErrors: {}, isSubmittingOrder: false, checkoutItems: null, checkoutSourceKeys: [], checkoutPayment: { key: "", status: "idle", links: null, error: "" }, requestSubmissionIds: {}, emailVerification: { inCheckout: false }, catalogLoads: { products: false, categories: false, settings: false }, catalogReady: false, catalogOffline: false };
Object.assign(state, { adminCustomers: [], analyticsPeriod: "all", trendingDraft: null, trendingSearch: "", pendingAuthIntent: null, catalogReconnectPending: false });
state.adminLoads.customers = false;
setCatalogInteractionLock(firebaseReady);
const fallbackImage = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20600%20800%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23f1f0ed%22/%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2250%25%22%20dominant-baseline%3D%22middle%22%20text-anchor%3D%22middle%22%20fill%3D%22%23918f89%22%20font-family%3D%22Arial%22%20font-size%3D%2224%22%20letter-spacing%3D%225%22%3ETWO%20TWENTY%3C/text%3E%3C/svg%3E";
const DEFAULT_HERO_IMAGE = "https://images.unsplash.com/photo-1763328719057-ff6b03c816d0?auto=format&fit=crop&w=2200&q=85";
const money = value => `D ${Number(value || 0).toLocaleString("en-GM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const activeProducts = () => state.products.filter(item => {
  const category = state.categories.find(entry => entry.id === item.categoryId);
  return item.active === true
    && category?.availability !== "COMING SOON"
    && !isRemovedPresetCategory(category || item.categoryId);
});
const imageUrl = value => {
  const image = String(value || "").replace(/^\.?\//, "");
  return image.startsWith("assets/products/") ? `${import.meta.env.BASE_URL}${image}` : fallbackImage;
};
const homepageHeroUrl = value => {
  try {
    const image = homepageImageReference(value);
    if (!image) return DEFAULT_HERO_IMAGE;
    return /^https:\/\//i.test(image) ? image : `${import.meta.env.BASE_URL}${image}`;
  } catch {
    return DEFAULT_HERO_IMAGE;
  }
};
const imageFor = product => imageUrl(product?.images?.find(Boolean));
const safeLink = value => {
  const link = String(value || "").trim();
  return /^(https?:\/\/|#|\/|\.\/|\.\.\/)/i.test(link) ? link : "";
};
const secureExternalLink = value => {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
};
const secureWavePaymentLink = value => {
  const link = String(value || "").trim();
  if (!link) return "";
  try {
    const url = new URL(link);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? link : "";
  } catch { return ""; }
};
const whatsappMessageLink = message => {
  const link = secureExternalLink(state.settings.store?.socialLinks?.whatsappUrl);
  if (!link) return "";
  const url = new URL(link);
  url.searchParams.set("text", message);
  return url.href;
};
const productUrl = id => `#product/${encodeURIComponent(id)}`;
const path = () => location.hash.replace(/^#/, "") || "home";
const selectedStoreSection = () => {
  const section = new URLSearchParams(location.hash.split("?")[1] || "").get("section");
  return ["men", "women"].includes(section) ? section : "";
};
const findProduct = id => (state.auth.isAdmin ? state.adminProducts.find(product => product.id === id) : state.products.find(product => product.id === id))
  || state.products.find(product => product.id === id)
  || state.adminProducts.find(product => product.id === id);
const findVariant = (product, id) => product?.variants?.find(variant => variant.id === id);
const categoryName = id => state.categories.find(item => item.id === id && !isRemovedPresetCategory(item))?.name
  || state.adminCategories.find(item => item.id === id && !isRemovedPresetCategory(item))?.name || "";
const stockTotal = product => (product.variants || []).reduce((total, item) => total + Math.max(0, Number(item.stock) || 0), 0);
const stockStatus = product => stockTotal(product) === 0 ? "Sold out" : "In stock";
const deliveryZones = () => {
  const zones = state.settings.store?.deliverySettings?.zones;
  return Array.isArray(zones) ? zones.filter(zone => String(zone.name || "").trim() && Number.isFinite(Number(zone.fee)) && Number(zone.fee) >= 0) : [];
};
const preorderRemaining = product => Math.max(0, Number(product?.preorderLimit || 0) - Number(product?.preorderReserved || 0));
const productById = id => (state.auth.isAdmin ? state.adminProducts.find(item => item.id === id) : state.products.find(item => item.id === id))
  || state.products.find(item => item.id === id)
  || state.adminProducts.find(item => item.id === id);
function openGenderPrompt(destination = location.hash || "#shop") {
  const target = destination.startsWith("#") ? destination : `#${destination}`;
  if (overlay.querySelector("[data-gender-prompt]")?.dataset.destination === target) return;
  const isProduct = target.startsWith("#product/");
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal gender-prompt-modal" role="dialog" aria-modal="true" aria-labelledby="gender-prompt-title" data-stop data-gender-prompt data-destination="${escapeHtml(target)}">
    <div class="modal-title"><div><p class="section-kicker">Two Twenty / Catalogues</p><h2 id="gender-prompt-title">Choose a catalogue</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div>
    <p class="page-description">${isProduct ? "Choose which catalogue to view this piece in. Availability can vary between catalogues." : "Choose which catalogue you would like to browse. Available pieces can vary between catalogues."}</p>
    <div class="gender-prompt-actions"><button class="button" data-action="choose-store-section" data-section="men" data-destination="${escapeHtml(target)}">Men</button><button class="button button-outline" data-action="choose-store-section" data-section="women" data-destination="${escapeHtml(target)}">Women</button></div>
  </section></div>`;
}
function showUnavailableProductSection(product, section) {
  const sectionLabel = section === "men" ? "Men" : "Women";
  app.innerHTML = `<section class="page-shell"><div class="empty-state"><p class="section-kicker">Two Twenty / ${sectionLabel} catalogue</p><h2>${escapeHtml(product.name)} is not available in this catalogue yet.</h2><p>Please check back soon. Availability may differ between catalogues.</p><div class="form-actions"><a class="button" href="${productUrl(product.id)}">Choose another catalogue</a><a class="button button-outline" href="#shop?section=${section}">Browse ${sectionLabel}</a></div></div></section>`;
}
function requireProductSection(product) {
  if (state.auth.isAdmin) return true;
  const section = selectedStoreSection();
  if (!section) {
    openGenderPrompt();
    return false;
  }
  if (product.storeSection !== section) {
    showUnavailableProductSection(product, section);
    return false;
  }
  return true;
}
const mergeAdminPaymentLinks = products => products.map(product => {
  const paymentLink = state.productPaymentLinks.find(item => item.id === product.id);
  const legacyWavePaymentUrl = typeof product.wavePaymentUrl === "string" ? product.wavePaymentUrl.trim() : "";
  return {
    ...product,
    legacyWavePaymentUrl,
    needsWaveLinkMigration: product.wavePaymentUrl !== null,
    wavePaymentUrl: paymentLink?.wavePaymentUrl || legacyWavePaymentUrl,
    adminCurrentWavePaymentUrl: paymentLink?.wavePaymentUrl || legacyWavePaymentUrl,
    preservedWavePaymentUrls: Array.isArray(paymentLink?.preservedWavePaymentUrls) ? paymentLink.preservedWavePaymentUrls : [],
    wavePaymentConflict: paymentLink?.migrationStatus === "needs_review"
  };
});
const timestampMillis = value => value?.toMillis?.() ?? (value ? Date.parse(value) || 0 : 0);
const timestampDate = value => value?.toDate?.() ?? new Date(value || Date.now());
const sortCategories = values => [...values].sort((a, b) => Number(a.displayOrder || 0) - Number(b.displayOrder || 0) || a.name.localeCompare(b.name));
const categoryOptionGroups = (categories, selectedId = "", includeUnavailable = false) => sortCategories(categories.filter(item => !isRemovedPresetCategory(item)))
  .map(item => `<option value="${escapeHtml(item.id)}" ${selectedId === item.id ? "selected" : ""} ${!includeUnavailable && item.availability === "COMING SOON" ? "disabled" : ""}>${escapeHtml(item.name)}${item.availability === "COMING SOON" ? " · Coming soon" : ""}</option>`)
  .join("");
const websiteMode = () => ["TESTING", "BETA", "FULL RELEASE"].includes(state.settings.store?.websiteMode)
  ? state.settings.store.websiteMode
  : "FULL RELEASE";
const categoryOrder = categoryId => Number(state.categories.find(item => item.id === categoryId)?.displayOrder) || 0;
const sortProductsByCategoryOrder = products => [...products].sort((a, b) =>
  categoryOrder(a.categoryId) - categoryOrder(b.categoryId)
  || (Number(a.displayOrder) || 0) - (Number(b.displayOrder) || 0)
  || timestampMillis(a.createdAt) - timestampMillis(b.createdAt)
  || String(a.id).localeCompare(String(b.id)));
const statusForDisplay = value => ({
  received: "Pending",
  pending: "Pending",
  confirmed: "Confirmed",
  "request submitted": "Request submitted",
  "under review": "Under review",
  accepted: "Accepted",
  "awaiting payment": "Awaiting payment",
  "payment confirmed": "Payment confirmed",
  preparing: "Processing",
  processing: "Processing",
  ready: "Ready",
  "ready for delivery": "Ready",
  completed: "Completed",
  delivered: "Completed",
  rejected: "Rejected",
  cancelled: "Cancelled"
}[String(value || "").toLowerCase()] || value || "Pending");
const showError = error => {
  console.error(error);
  notify(errorMessageForUser(error), "error");
};
function closeOverlay() {
  const current = overlay.firstElementChild;
  if (!state.auth.user && state.pendingAuthIntent) {
    state.pendingAuthIntent = null;
    state.checkoutItems = null;
    state.checkoutSourceKeys = [];
  }
  if (!current) {
    setAccountModalScrollLock(false);
    return;
  }
  current.classList.add("is-closing");
  const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220;
  window.setTimeout(() => {
    if (current.parentNode === overlay) overlay.innerHTML = "";
    setAccountModalScrollLock(Boolean(overlay.querySelector(".account-modal")));
  }, delay);
}

function setAccountModalScrollLock(locked) {
  document.documentElement.classList.toggle("account-modal-open", locked);
  document.body.classList.toggle("account-modal-open", locked);
}

function revealInitialLoader() {
  const loader = document.querySelector("#initial-loader");
  if (!loader || loader.dataset.leaving === "true") return;
  loader.dataset.leaving = "true";
  loader.setAttribute("aria-hidden", "true");
  loader.classList.add("is-leaving");
  window.setTimeout(() => loader.remove(), 380);
}

function finishInitialLoading() {
  const criticalImages = [...document.querySelectorAll("#app img[fetchpriority='high']")];
  const imageReady = Promise.all(criticalImages.map(image => Promise.resolve().then(() => image.decode?.()).catch(() => undefined)));
  const timeout = new Promise(resolve => window.setTimeout(resolve, 1200));
  Promise.race([imageReady, timeout]).then(revealInitialLoader, revealInitialLoader);
}

function productSkeletonCards(count = 4) {
  return `<div class="product-grid product-skeleton-grid" aria-hidden="true">${Array.from({ length: count }, () => `<div class="product-skeleton-card"><span class="product-skeleton-image skeleton-shimmer"></span><div class="product-skeleton-info"><span class="product-skeleton-name skeleton-shimmer"></span><span class="product-skeleton-price skeleton-shimmer"></span></div></div>`).join("")}</div>`;
}

function renderCatalogLoading(route) {
  const loadedCount = Object.values(state.catalogLoads).filter(Boolean).length;
  const routePath = route.split("?")[0];
  const progress = `<div class="catalog-loading-copy"><span class="loader" aria-hidden="true"></span><div><p class="section-kicker">DIALED IN. / ${loadedCount} OF 3</p><h1>Loading the collection</h1><p>Connecting to the live store. This may take a little longer on a slow connection.</p></div></div>`;
  if (routePath.startsWith("product/") || routePath.startsWith("preorder/")) {
    app.innerHTML = `<section class="product-detail loading-content" role="status" aria-label="Loading product details" aria-busy="true"><div class="detail-skeleton-gallery skeleton-shimmer"></div><div class="detail-skeleton-copy"><span class="detail-skeleton-line short skeleton-shimmer"></span><span class="detail-skeleton-line medium skeleton-shimmer"></span><span class="detail-skeleton-line short skeleton-shimmer"></span><span class="detail-skeleton-line long skeleton-shimmer"></span><span class="detail-skeleton-line long skeleton-shimmer"></span><span class="detail-skeleton-choice skeleton-shimmer"></span><span class="detail-skeleton-choice skeleton-shimmer"></span></div></section>`;
    return;
  }
  if (routePath === "shop" || routePath === "preorders") {
    app.innerHTML = `<section class="page-shell catalog-loading" role="status" aria-live="polite" aria-busy="true">${progress}<div class="catalog-skeleton-heading"><span class="skeleton-shimmer"></span><span class="skeleton-shimmer"></span></div>${productSkeletonCards(8)}</section>`;
    return;
  }
  app.innerHTML = `<section class="catalog-loading" role="status" aria-live="polite" aria-busy="true">${progress}<div class="catalog-skeleton-hero skeleton-shimmer"></div><div class="catalog-skeleton-heading"><span class="skeleton-shimmer"></span><span class="skeleton-shimmer"></span></div>${productSkeletonCards(4)}</section>`;
}

function renderCatalogError() {
  app.innerHTML = `<section class="page-shell"><div class="empty-state" role="alert"><p class="section-kicker">220 / Store connection</p><h2>We can't load the live store.</h2><p>${escapeHtml(state.catalogError || "Check your internet connection and try again.")}</p><button class="button button-outline" data-action="retry-catalog">Try again</button></div></section>`;
}

function restrictedModePage() {
  document.body.classList.add("testing-mode-public");
  app.innerHTML = `<section class="launch-mode-page"><div class="launch-mode-card"><p class="section-kicker">TWO TWENTY / DIALED IN.</p><h1>Two Twenty is currently undergoing final testing.</h1><p>We're working behind the scenes to prepare a better shopping experience for you.</p><p>Our website will be available soon. Please check back later.</p><p>Thank you for your patience.</p><button class="button button-outline" data-action="open-signin">Administrator sign in</button></div></section>`;
}

function isStorefrontRoute(route) {
  const routePath = route.split("?")[0];
  return routePath === "home" || routePath === "shop" || routePath === "wishlist" || routePath === "preorders" || routePath.startsWith("product/") || routePath.startsWith("preorder/");
}

function renderCatalogGate(route) {
  if (!firebaseReady || !isStorefrontRoute(route) || state.catalogReady) return false;
  if (state.catalogError) {
    setCatalogInteractionLock(false);
    renderCatalogError();
  } else {
    setCatalogInteractionLock(true);
    renderCatalogLoading(route);
  }
  return true;
}

function beginCatalogReconnect() {
  if (!firebaseReady || !isStorefrontRoute(state.route) || state.catalogReconnectPending) return;
  state.catalogReconnectPending = true;
  state.catalogReady = false;
  state.catalogOffline = false;
  state.catalogError = "";
  state.catalogLoads = { products: false, categories: false, settings: false };
  setCatalogInteractionLock(true);
  renderCatalogLoading(state.route);
}

function updateCatalogLoad(name, fromCache) {
  if (state.catalogReady && fromCache) beginCatalogReconnect();
  if (!fromCache) state.catalogLoads[name] = true;
  state.catalogReady = Object.values(state.catalogLoads).every(Boolean);
  if (state.catalogReady) {
    state.catalogError = "";
    state.catalogReconnectPending = false;
    state.catalogOffline = false;
    setCatalogInteractionLock(false);
    renderState();
  } else if (isStorefrontRoute(state.route)) {
    renderCatalogGate(state.route);
  }
}

function renderImage(src, alt, classes = "") {
  return `<img class="${escapeHtml(`${classes} async-image`.trim())}" src="${escapeHtml(src || fallbackImage)}" alt="${escapeHtml(alt || "Two Twenty product")}" loading="lazy" onload="this.classList.add('image-loaded')" onerror="this.onerror=null;this.src='${fallbackImage}'">`;
}

function wishlistControl(product) {
  const saved = state.savedProductIds.includes(product.id);
  return `<button class="wishlist-button${saved ? " is-wishlisted" : ""}" type="button" data-action="toggle-wishlist" data-product-id="${escapeHtml(product.id)}" aria-label="${saved ? "Remove" : "Add"} ${escapeHtml(product.name)} ${saved ? "from" : "to"} wishlist" aria-pressed="${saved}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/></svg><span class="wishlist-plus" aria-hidden="true">+</span>
  </button>`;
}

function syncWishlistControls() {
  const count = document.querySelector("#wishlist-count");
  if (count) {
    count.textContent = String(state.savedProductIds.length);
    count.hidden = !state.auth.user || state.savedProductIds.length === 0;
  }
  document.querySelectorAll(".wishlist-button[data-product-id]").forEach(button => {
    const saved = state.savedProductIds.includes(button.dataset.productId);
    const product = findProduct(button.dataset.productId);
    button.classList.toggle("is-wishlisted", saved);
    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute("aria-label", `${saved ? "Remove" : "Add"} ${product?.name || "piece"} ${saved ? "from" : "to"} wishlist`);
  });
}

function card(product) {
  const flag = product.comingSoon === true ? "Coming soon" : product.preorderEnabled ? preorderRemaining(product) > 0 ? "Pre-order" : "Pre-orders closed" : product.newArrival ? "New arrival" : product.featured ? "Featured" : stockTotal(product) === 0 ? "Sold out" : "";
  return `<article class="product-card" tabindex="0" role="link" data-product="${escapeHtml(product.id)}">
    <div class="product-image-wrap">${renderImage(imageFor(product), product.name, "product-image")}${flag ? `<span class="product-tag">${escapeHtml(flag)}</span>` : ""}${wishlistControl(product)}</div>
    <div class="product-card-info"><div><div class="product-card-name">${escapeHtml(product.name)}</div><div class="product-subline">${escapeHtml(categoryName(product.categoryId))}</div></div><div class="product-card-price">${money(product.price)}</div></div>
  </article>`;
}

function renderSocialLinks() {
  if (!state.settingsLoadedFromServer) return;
  const links = [
    { label: "WhatsApp", url: secureExternalLink(state.settings.store?.socialLinks?.whatsappUrl), icon: '<circle cx="12" cy="12" r="9"/><path d="m8 7 2 4-1 1c1 2 2 3 4 4l1-1 4 2-1 2c-1 1-3 1-5 0-4-2-7-5-8-9-1-2 0-4 1-4z"/>' },
    { label: "TikTok", url: secureExternalLink(state.settings.store?.socialLinks?.tiktokUrl), icon: '<path d="M14 4v11.2a3.8 3.8 0 1 1-3-3.7"/><path d="M14 4c.5 3 2.2 4.7 5 5"/>' },
    { label: "Instagram", url: "https://www.instagram.com/2twenty.gm?utm_source=qr&bqrl=cnNtbnZhc2ZrZnVh", icon: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.8" r=".7" fill="currentColor"/>' }
  ];
  const markup = links.map(item => {
    const icon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${item.icon}</svg>`;
    return item.url
      ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" aria-label="${item.label}, opens in a new tab">${icon}<span>${item.label}</span><span aria-hidden="true">↗</span></a>`
      : `<span class="social-link-disabled" aria-label="${item.label} link not configured">${icon}<span>${item.label}</span><small>Not configured</small></span>`;
  }).join("");
  for (const selector of ["#top-social-links", "#social-links"]) {
    const root = document.querySelector(selector);
    if (root) root.innerHTML = markup;
  }
}

function collectionSection(title, kicker, products, linkText = "Shop all") {
  return `<section class="section"><div class="section-head"><div><p class="section-kicker">${escapeHtml(kicker)}</p><h2>${escapeHtml(title)}</h2></div><a class="text-link" href="#shop">${escapeHtml(linkText)} &nbsp;↗</a></div>
    ${products.length ? `<div class="product-grid">${products.map(card).join("")}</div>` : `<div class="empty-state"><h3>New pieces are on the way.</h3><p>There are no products in this collection yet. Check back when the shop is connected and stocked.</p></div>`}
  </section>`;
}

function storeSectionTile(section, products) {
  const homepage = state.settings.store?.homepage || {};
  const assignedProducts = products.filter(product => product.storeSection === section.id);
  const image = homepage.catalogueImages?.[section.id]
    || assignedProducts.find(product => product.images?.some(Boolean))?.images?.find(Boolean)
    || "";
  const pieceLabel = assignedProducts.length === 1 ? "piece" : "pieces";
  return `<a class="category-tile store-section-tile" data-catalogue-tile="${section.id}" href="#shop?section=${section.id}" aria-label="Browse the ${section.label} catalogue">
    <img class="catalogue-tile-image" src="${escapeHtml(homepageHeroUrl(image))}" alt="" aria-hidden="true" loading="lazy" onload="this.classList.add('image-loaded')" onerror="this.onerror=null;this.src='${fallbackImage}'">
    <span class="catalogue-tile-label"><strong>${section.label}</strong><small>${assignedProducts.length} ${pieceLabel}</small></span>
    <span class="store-section-arrow" aria-hidden="true">↗</span>
  </a>`;
}

function storefrontCategoryTile(category) {
  const productImage = state.products.find(product => product.categoryId === category.id)?.images?.find(Boolean);
  const image = category.image || productImage || "";
  const comingSoon = category.availability === "COMING SOON";
  return `<a class="category-tile storefront-category-tile ${comingSoon ? "is-coming-soon" : ""}" href="#shop?category=${encodeURIComponent(category.id)}" ${comingSoon ? `data-action="coming-soon" data-coming-soon-kind="category" data-coming-soon-name="${escapeHtml(category.name)}"` : ""} aria-label="${escapeHtml(category.name)}${comingSoon ? ", coming soon" : ""}">
    ${image ? renderImage(imageUrl(image), category.name) : ""}
    <span class="category-tile-label"><strong>${escapeHtml(category.name)}</strong>${comingSoon ? `<small>Coming soon</small>` : ""}</span>
    <span class="category-tile-arrow" aria-hidden="true">↗</span>
  </a>`;
}

function renderPromoBanners(homepage = {}, slogan = "DIALED IN.") {
  const banners = Array.isArray(homepage.banners) ? homepage.banners : [{
    enabled: homepage.bannerEnabled,
    eyebrow: homepage.bannerEyebrow || slogan,
    title: homepage.bannerTitle,
    body: homepage.bannerBody,
    link: homepage.bannerLink,
    cta: homepage.bannerCta
  }];
  const visible = banners.slice(0, 3).filter(banner => banner.enabled && (banner.title || banner.body));
  if (!visible.length) return "";
  return `<section class="promo-banners" aria-label="Store promotions">${visible.map(banner => `<article class="promo-banner"><div><p class="section-kicker">${escapeHtml(banner.eyebrow || slogan)}</p><h2>${escapeHtml(banner.title || "")}</h2><p>${escapeHtml(banner.body || "")}</p></div>${safeLink(banner.link) ? `<a class="button button-outline" href="${escapeHtml(safeLink(banner.link))}">${escapeHtml(banner.cta || "Explore")}</a>` : ""}</article>`).join("")}</section>`;
}

function home() {
  const products = activeProducts();
  const arrivals = sortProductsByCategoryOrder(products.filter(item => item.newArrival)).slice(0, 4);
  const featured = sortProductsByCategoryOrder(products.filter(item => item.featured)).slice(0, 4);
  const storeSections = [{ id: "men", label: "Men" }, { id: "women", label: "Women" }];
  const categories = sortCategories(visibleHomepageCategories(state.categories));
  const store = state.settings.store || {};
  const homepage = store.homepage || {};
  const trending = Array.isArray(homepage.trendingProductIds)
    ? homepage.trendingProductIds.map(id => products.find(product => product.id === id)).filter(Boolean)
    : [];
  const announcement = homepage.announcement || `${store.storeName || "Two Twenty"} — ${store.slogan || "DIALED IN."}`;
  document.querySelector("#announcement").textContent = announcement;
  app.innerHTML = `${!firebaseReady ? `<div class="store-notice"><strong>Store setup needed.</strong> Connect your Firebase web app in <code>firebase-config.ts</code> to load real products, categories, stock and settings. No sample inventory is shown.</div>` : state.catalogError ? `<div class="store-notice"><strong>Catalogue unavailable.</strong> ${escapeHtml(state.catalogError)} Check your Firebase configuration and Firestore access.</div>` : ""}
    <section class="hero">
      <img class="hero-image async-image" src="${escapeHtml(homepageHeroUrl(homepage.heroImage))}" alt="Two Twenty fashion campaign" referrerpolicy="no-referrer" fetchpriority="high" onload="this.classList.add('image-loaded')" onerror="this.onerror=null;this.src='${fallbackImage}'">
      <div class="hero-content"><span class="eyebrow">220 — The Gambia</span><h1>Made for every style.<br>Rooted here.</h1><p>Everyday essentials, designed to move with you — whoever you are.</p><a class="button button-light" href="#shop">Shop now <span aria-hidden="true">↗</span></a></div>
    </section>
    <section class="section"><div class="section-head"><div><p class="section-kicker">Find your fit</p><h2>Shop by catalogue</h2><p class="page-description">Browse unisex pieces in the Men or Women catalogue.</p></div><a class="text-link" href="#shop">All pieces &nbsp;↗</a></div>
      <div class="category-grid store-section-grid">${storeSections.map(section => storeSectionTile(section, products)).join("")}</div>
    </section>
    ${collectionSection("New arrivals", "Just landed", arrivals, "View all")}
    ${renderPromoBanners(homepage, store.slogan || "DIALED IN.")}
    ${collectionSection("Selected for you", "Two Twenty essentials", featured, "Explore")}
    ${trending.length ? collectionSection("Trending", "Picked by Two Twenty", trending, "Discover") : ""}
    ${categories.length ? `<section class="section storefront-categories"><div class="section-head"><div><p class="section-kicker">Explore the store</p><h2>Shop by category</h2><p class="page-description">Browse the categories available at Two Twenty.</p></div></div><div class="category-grid">${categories.map(storefrontCategoryTile).join("")}</div></section>` : ""}
    <section class="brand-story" id="our-story">
      <div class="brand-story-heading"><p class="section-kicker">Our story / 220</p><h2>Four teenagers.<br>One idea: build it here.</h2></div>
      <div class="brand-story-copy"><p>Two Twenty began when four Gambian teenagers came together with a shared ambition: to see more contemporary fashion created at home. We saw a gap in visibility for Gambian design — not a lack of creativity — and decided not to wait for the future we wanted to see.</p><p>Our name comes from +220, The Gambia's international calling code. It is our signature of where we come from and a reminder that bold ideas can begin here and travel everywhere.</p><p>We are building a platform for Gambian style and showing the next generation that when something is missing, they can help create it — and help move our country forward.</p></div>
    </section>
    ${shopWithConfidenceSection(store)}
    <section class="brand-banner"><div><p class="section-kicker">220 / DIALED IN.</p><h2>Wear it your way.</h2><p>Every style. Rooted in The Gambia and made to move with you.</p></div><a class="button button-outline" href="#shop">Discover the collection</a></section>`;
}

function supportLink(store, message) {
  const href = secureExternalLink(store?.socialLinks?.whatsappUrl);
  if (!href) return "";
  const url = new URL(href);
  url.searchParams.set("text", message);
  return url.href;
}

function shopWithConfidenceSection(store = {}) {
  const contact = supportLink(store, "Hello Two Twenty, I have a question about an order.");
  return `<section class="trust-section" aria-labelledby="trust-heading">
    <div class="trust-copy"><p class="section-kicker">Clear steps. Real support.</p><h2 id="trust-heading">Shop with Confidence</h2><p>Every website order is recorded and reviewed by the Two Twenty team. You can review your selection and the displayed details before submitting; the team follows up about processing and fulfilment.</p>
      <div class="trust-points"><p><span aria-hidden="true">✓</span> Orders are recorded and managed by our team.</p><p><span aria-hidden="true">✓</span> Wave payments are completed in Wave; manual-link payments are confirmed by our team.</p><p><span aria-hidden="true">✓</span> Payment is not marked paid just because a payment link was opened.</p><p><span aria-hidden="true">✓</span> Ask us about your order using the available support contact.</p></div>
      <a class="text-link" href="#policies">Read store policies ↗</a>${contact ? ` <a class="text-link trust-support-link" href="${escapeHtml(contact)}" target="_blank" rel="noopener noreferrer">Contact support ↗</a>` : `<p class="trust-contact-note">A direct support link has not been configured yet.</p>`}
    </div>
    <ol class="trust-steps"><li><span>01</span><div><strong>Choose your pieces</strong><p>Review product details, size, colour, price and availability.</p></div></li><li><span>02</span><div><strong>Submit your order</strong><p>Your order is recorded as pending while details are reviewed.</p></div></li><li><span>03</span><div><strong>Confirm payment and fulfilment</strong><p>Payment is confirmed by the team before the order is processed.</p></div></li></ol>
  </section>`;
}

function storePoliciesPage() {
  const store = state.settings.store || {};
  const contact = supportLink(store, "Hello Two Twenty, I need help with an order.");
  app.innerHTML = `<section class="page-shell policy-page"><div class="page-heading"><div><p class="section-kicker">Two Twenty / Customer information</p><h1>Store Policies</h1><p class="page-description">What to expect when you order from us.</p></div></div>
    <div class="policy-intro store-notice">Orders are requests until reviewed by our team. Final fulfilment, delivery charges and payment status are confirmed through the order process.</div>
    <div class="policy-list">
      <section><h2>Payment</h2><p>When paying through a Wave link, payment is made in Wave. A link opening or payment-app visit does not notify this website or confirm payment. Our team checks receipt and updates the order payment status manually. Check the amount shown in Wave before confirming a payment; the website does not add order details or an amount to product links.</p><p>Other payment methods follow the instructions shown at checkout. An order remains pending until payment and order details are reviewed.</p></section>
      <section><h2>Order processing</h2><p>Submitting an order records a request. The team reviews product availability, order details and any applicable delivery fee before confirming and processing it. You can see current order and payment status in your account.</p></section>
      <section><h2>Delivery and pickup</h2><p>Choose delivery or pickup at checkout. Any displayed delivery fee is an estimate; the team confirms the applicable fee and final total before confirming the order. The website does not promise a delivery date or time.</p></section>
      <section><h2>Product details</h2><p>Review each product’s description, available sizes and colours, and price before ordering. If a detail is unclear, contact us before submitting your order.</p></section>
      <section><h2>Problems, refunds and resolution</h2><p>If there is a problem with an order, contact our team so we can investigate and discuss a fair resolution in line with applicable store policy. If payment was received but an order cannot be fulfilled, the team will contact you to discuss an appropriate resolution, including a refund where applicable. Refund eligibility, method and timing are assessed case by case; no automatic or immediate refund is promised here.</p></section>
      <section><h2>Customer support</h2>${contact ? `<p>For order questions, contact Two Twenty through the configured support channel.</p><a class="button button-outline" href="${escapeHtml(contact)}" target="_blank" rel="noopener noreferrer">Contact Two Twenty ↗</a>` : `<p>No direct support contact is currently configured in the storefront. Please check back or use the contact information provided to you by Two Twenty.</p>`}</section>
    </div>
    <p class="policy-review-note">The store owner should review and approve these policy details, especially refund eligibility and available support contact, before treating this page as a complete formal policy.</p>
  </section>`;
}

function getShopFilters() {
  const hashQuery = location.hash.includes("?") ? new URLSearchParams(location.hash.split("?")[1]) : new URLSearchParams();
  const requestedSection = hashQuery.get("section");
  return {
    search: state.filters.search ?? hashQuery.get("q") ?? "",
    category: hashQuery.get("category") ?? "",
    section: ["men", "women"].includes(requestedSection) ? requestedSection : "",
    size: state.filters.size ?? "",
    color: state.filters.color ?? "",
    availability: state.filters.availability ?? "",
    newArrival: state.filters.newArrival ?? hashQuery.get("filter") === "new",
    min: state.filters.min ?? "",
    max: state.filters.max ?? "",
    sort: state.filters.sort ?? "category"
  };
}

function shop() {
  const filter = getShopFilters();
  const removedCategory = state.categories.find(item => item.id === filter.category && isRemovedPresetCategory(item));
  if (removedCategory) {
    app.innerHTML = `<section class="page-shell"><div class="page-heading"><div><p class="section-kicker">Two Twenty / Collections</p><h1>Collection unavailable</h1></div></div><div class="empty-state"><p>This collection is no longer available.</p><a class="button button-outline" href="#shop">Browse available pieces</a></div></section>`;
    return;
  }
  const unavailableCategory = state.categories.find(item => item.id === filter.category && item.availability === "COMING SOON");
  if (unavailableCategory) {
    showComingSoonOnHome("category", unavailableCategory.name);
    return;
  }
  if (filter.category && !filter.section && !state.auth.isAdmin) {
    openGenderPrompt();
    return;
  }
  const products = activeProducts().filter(product => {
    const text = `${product.name} ${product.description} ${categoryName(product.categoryId)} ${(product.variants || []).map(item => `${item.size} ${item.color}`).join(" ")}`.toLowerCase();
    return (!filter.search || text.includes(filter.search.toLowerCase()))
      && (!filter.section || product.storeSection === filter.section)
      && (!filter.category || product.categoryId === filter.category)
      && (!filter.size || (product.variants || []).some(item => item.size.toLowerCase() === filter.size.toLowerCase() && (filter.availability !== "available" || item.stock > 0)))
      && (!filter.color || (product.variants || []).some(item => item.color.toLowerCase() === filter.color.toLowerCase() && (filter.availability !== "available" || item.stock > 0)))
      && (!filter.availability || (filter.availability === "available" && stockTotal(product) > 0) || (filter.availability === "soldout" && stockTotal(product) === 0))
      && (!filter.newArrival || product.newArrival)
      && (filter.min === "" || Number(product.price) >= Number(filter.min))
      && (filter.max === "" || Number(product.price) <= Number(filter.max));
  });
  products.sort((a, b) => filter.sort === "low"
    ? Number(a.price) - Number(b.price)
    : filter.sort === "high"
      ? Number(b.price) - Number(a.price)
      : filter.sort === "newest"
        ? timestampMillis(b.createdAt) - timestampMillis(a.createdAt)
        : categoryOrder(a.categoryId) - categoryOrder(b.categoryId)
          || (Number(a.displayOrder) || 0) - (Number(b.displayOrder) || 0)
          || timestampMillis(a.createdAt) - timestampMillis(b.createdAt));
  const categoryUnavailableInSection = filter.category && filter.section && !activeProducts().some(product =>
    product.categoryId === filter.category && product.storeSection === filter.section);
  const sizes = [...new Set(activeProducts().flatMap(item => (item.variants || []).map(variant => variant.size).filter(Boolean)))].sort();
  const colors = [...new Set(activeProducts().flatMap(item => (item.variants || []).map(variant => variant.color).filter(Boolean)))].sort();
  app.innerHTML = `<section class="page-shell">
    ${!firebaseReady ? `<div class="store-notice"><strong>Catalogue not connected.</strong> Add your Firebase web app configuration to <code>firebase-config.ts</code> to browse real products.</div>` : state.catalogError ? `<div class="store-notice"><strong>Could not load the catalogue.</strong> ${escapeHtml(state.catalogError)}</div>` : ""}
    <div class="page-heading"><div><p class="section-kicker">220 / ${filter.section ? "Catalogue" : "Shop"}</p><h1>${filter.section === "men" ? "Men" : filter.section === "women" ? "Women" : "All pieces"}</h1><p class="page-description">${filter.section ? "Pieces assigned to this catalogue." : "Choose your size, colour, and the way you want to wear it."}</p></div><span class="results-line">${products.length} ${products.length === 1 ? "piece" : "pieces"}</span></div>
    <div class="filter-bar">
      <input id="filter-search" class="field search-field" type="search" list="search-suggestions" value="${escapeHtml(filter.search)}" placeholder="Search name, colour or size" aria-label="Search products"><datalist id="search-suggestions">${[...activeProducts().map(item => item.name), ...state.categories.filter(item => !isRemovedPresetCategory(item)).map(item => item.name), ...colors, ...sizes].filter(Boolean).map(value => `<option value="${escapeHtml(value)}">`).join("")}</datalist>
      <select class="select" data-filter="section" aria-label="Catalogue"><option value="">All catalogues</option><option value="men" ${filter.section === "men" ? "selected" : ""}>Men</option><option value="women" ${filter.section === "women" ? "selected" : ""}>Women</option></select>
      <select class="select" data-filter="category" aria-label="Category"><option value="">All categories</option>${categoryOptionGroups(state.categories, filter.category)}</select>
      <select class="select" data-filter="size" aria-label="Size"><option value="">All sizes</option>${sizes.map(item => `<option ${filter.size === item ? "selected" : ""}>${escapeHtml(item)}</option>`).join("")}</select>
      <select class="select" data-filter="color" aria-label="Colour"><option value="">All colours</option>${colors.map(item => `<option ${filter.color === item ? "selected" : ""}>${escapeHtml(item)}</option>`).join("")}</select>
      <select class="select" data-filter="availability" aria-label="Availability"><option value="">Any availability</option><option value="available" ${filter.availability === "available" ? "selected" : ""}>In stock</option><option value="soldout" ${filter.availability === "soldout" ? "selected" : ""}>Sold out</option></select>
      <select class="select" data-filter="sort" aria-label="Sort products"><option value="category" ${filter.sort === "category" ? "selected" : ""}>Collection order</option><option value="newest" ${filter.sort === "newest" ? "selected" : ""}>Newest</option><option value="low" ${filter.sort === "low" ? "selected" : ""}>Price: low to high</option><option value="high" ${filter.sort === "high" ? "selected" : ""}>Price: high to low</option></select>
      <input class="field" data-filter="min" type="number" min="0" placeholder="Min GMD" value="${escapeHtml(filter.min)}" aria-label="Minimum price">
      <input class="field" data-filter="max" type="number" min="0" placeholder="Max GMD" value="${escapeHtml(filter.max)}" aria-label="Maximum price">
      <label class="filter-checkbox"><input type="checkbox" data-filter="newArrival" ${filter.newArrival ? "checked" : ""}> New arrivals</label>
    </div>
    <div class="results-line">Search suggestions: product name, collection, colour or size.</div>
    ${products.length ? `<div class="product-grid">${products.map(card).join("")}</div>` : categoryUnavailableInSection
      ? `<div class="empty-state"><h2>${escapeHtml(categoryName(filter.category) || "This category")} is not available in the ${filter.section === "men" ? "Men" : "Women"} catalogue yet.</h2><p>Please check back soon. Availability may differ between catalogues.</p><div class="form-actions"><a class="button" href="#shop?category=${encodeURIComponent(filter.category)}">Choose another catalogue</a><a class="button button-outline" href="#shop?section=${filter.section}">Browse ${filter.section === "men" ? "Men" : "Women"}</a></div></div>`
      : `<div class="empty-state"><h2>${filter.section ? `No pieces in the ${filter.section === "men" ? "Men" : "Women"} catalogue yet.` : "No pieces found."}</h2><p>${filter.section ? "New pieces will appear here as they are assigned to this catalogue." : "Try another search or clear some filters."}</p><button class="button button-outline" data-action="clear-filters">Clear filters</button></div>`}
    </section>`;
}

function openComingSoonNotice(kind, name) {
  const itemType = kind === "category" ? "category" : "product";
  const title = kind === "category" ? "This collection is on its way." : "This piece is on its way.";
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal coming-soon-modal" role="dialog" aria-modal="true" aria-labelledby="coming-soon-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">Two Twenty / Coming soon</p><h2 id="coming-soon-title">${title}</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div>
    <p class="coming-soon-name">${escapeHtml(name)}</p><p class="page-description">This ${itemType} is not available just yet. Please check back soon.</p>
    <p class="coming-soon-notice-copy">Enable Two Twenty device notifications to hear about new releases and restocks.</p>
    <div class="form-actions"><button class="button" type="button" data-action="enable-release-notifications">${state.auth.user ? "Set up notifications" : "Sign in to get updates"}</button><button class="button button-outline" type="button" data-action="close-overlay">Continue browsing</button></div>
  </section></div>`;
}

function showComingSoonOnHome(kind, name) {
  home();
  state.route = "home";
  window.history.replaceState(null, "", `${location.pathname}${location.search}#home`);
  openComingSoonNotice(kind, name);
}

function navigateToProduct(productId) {
  const product = findProduct(productId);
  const category = state.categories.find(item => item.id === product?.categoryId);
  if (product?.comingSoon || category?.availability === "COMING SOON") {
    openComingSoonNotice(product?.comingSoon ? "product" : "category", product?.comingSoon ? product.name : category.name);
    return;
  }
  location.hash = productUrl(productId);
}

function wishlistDrawer() {
  if (!state.auth.user) {
    requireSignInToContinue({ type: "wishlist" }, "Sign in to view and manage your wishlist.");
    return;
  }
  const products = state.savedProductIds.map(productById).filter(product => product?.active === true);
  const contents = !state.savedProductsReady
    ? `<div class="empty-state" role="status" aria-busy="true"><span class="loader" aria-hidden="true"></span><p>Loading your saved pieces…</p></div>`
    : state.savedProductsError
      ? `<div class="empty-state" role="alert"><p>${escapeHtml(state.savedProductsError)}</p></div>`
      : products.length
        ? products.map(product => `<article class="wishlist-item">${renderImage(imageFor(product), product.name)}<div class="wishlist-item-info"><h3>${escapeHtml(product.name)}</h3><p>${money(product.price)}</p><div class="wishlist-item-actions"><button class="button button-outline button-small" type="button" data-action="open-saved-product" data-product-id="${escapeHtml(product.id)}">View piece</button><button class="remove-link" type="button" data-action="toggle-wishlist" data-product-id="${escapeHtml(product.id)}" aria-label="Remove ${escapeHtml(product.name)} from wishlist">Remove</button></div></div></article>`).join("")
        : `<div class="empty-state"><h3>Your wishlist is empty.</h3><p>Save pieces with the heart button and find them here whenever you return.</p><button class="button button-outline" type="button" data-action="continue-shopping">Explore the collection</button></div>`;
  overlay.innerHTML = `<div class="drawer-backdrop" data-action="close-overlay"><aside class="drawer wishlist-drawer" role="dialog" aria-modal="true" aria-label="Wishlist" data-stop data-wishlist-drawer>
    <div class="drawer-header"><div><p class="section-kicker">Two Twenty / Saved pieces</p><h2>Your wishlist <span class="cart-count-inline">(${products.length})</span></h2></div><button class="close-button" type="button" data-action="close-overlay" aria-label="Close">×</button></div>
    ${contents}
  </aside></div>`;
}

function productPage(id) {
  const product = findProduct(id);
  const categoryUnavailable = state.categories.find(item => item.id === product?.categoryId)?.availability === "COMING SOON";
  if (!state.auth.isAdmin && categoryUnavailable) {
    showComingSoonOnHome("category", categoryName(product.categoryId));
    return;
  }
  if (!state.auth.isAdmin && product?.comingSoon) {
    showComingSoonOnHome("product", product.name);
    return;
  }
  if (!product || (!state.auth.isAdmin && product.active !== true) || product.active === false) {
    app.innerHTML = `<section class="page-shell"><div class="empty-state"><h2>Piece not found.</h2><p>This product may have been removed or hidden.</p><a href="#shop" class="button button-outline">Return to shop</a></div></section>`;
    return;
  }
  if (!requireProductSection(product)) return;
  const variants = product.variants || [];
  const sizes = [...new Set(variants.map(item => item.size))];
  const colors = [...new Set(variants.map(item => item.color))];
  const initial = variants.find(item => item.stock > 0) || variants[0];
  const isSameProduct = state.currentProductId === id;
  if (!isSameProduct) state.selectedQuantity = 1;
  const selected = isSameProduct && state.selectedVariant && findVariant(product, state.selectedVariant) ? findVariant(product, state.selectedVariant) : initial;
  if (!isSameProduct) {
    state.selectedSize = selected?.size || "";
    state.selectedColor = selected?.color || "";
  }
  const chosen = variants.find(item => item.size === state.selectedSize && item.color === state.selectedColor);
  const images = product.images?.length ? product.images : [fallbackImage];
  const comingSoon = product.comingSoon === true;
  const available = !comingSoon && chosen && chosen.stock > 0;
  const requestOnly = product.preorderEnabled === true;
  const preorder = requestOnly && chosen && preorderRemaining(product) > 0;
  const maxQuantity = requestOnly ? preorder ? preorderRemaining(product) : 1 : available ? Number(chosen.stock) : 1;
  state.selectedQuantity = Math.max(1, Math.min(Number(state.selectedQuantity || 1), maxQuantity));
  const image = state.selectedImage && images.includes(state.selectedImage) ? state.selectedImage : images[0];
  const preorderContactLink = requestOnly ? whatsappMessageLink(`Hello Two Twenty, I am interested in pre-ordering ${product.name} (${state.selectedSize} / ${state.selectedColor}).`) : "";
  app.innerHTML = `<div class="product-detail">
    <div><div class="gallery-main">${renderImage(imageUrl(image), product.name)}</div><div class="gallery-thumbs">${images.map((src, index) => `<img class="gallery-thumb async-image ${image === src ? "active" : ""}" data-image="${escapeHtml(src)}" src="${escapeHtml(imageUrl(src))}" alt="${escapeHtml(product.name)} image ${index + 1}" loading="lazy" onload="this.classList.add('image-loaded')" onerror="this.onerror=null;this.src='${fallbackImage}'">`).join("")}</div></div>
    <section class="detail-info"><p class="section-kicker">${escapeHtml(categoryName(product.categoryId) || "Two Twenty")}</p><h1>${escapeHtml(product.name)}</h1><div class="detail-price">${money(product.price)}</div>
    <p class="detail-description">${escapeHtml(product.description || "")}</p>${product.details ? `<p class="detail-description">${escapeHtml(product.details)}</p>` : ""}
    <label class="choice-label">Size</label><div class="choice-row">${sizes.map(size => `<button class="choice-button ${state.selectedSize === size ? "selected" : ""}" data-size="${escapeHtml(size)}">${escapeHtml(size)}</button>`).join("")}</div>
    <label class="choice-label">Colour</label><div class="choice-row">${colors.map(color => `<button class="choice-button ${state.selectedColor === color ? "selected" : ""}" data-color="${escapeHtml(color)}">${escapeHtml(color)}</button>`).join("")}</div>
    <div class="stock-note">${comingSoon ? "Coming soon" : chosen ? requestOnly ? preorder ? "Pre-order request · no payment taken online" : "Pre-orders are currently closed" : available ? `${chosen.stock} available` : "Sold out in this size and colour" : "This size and colour combination is not offered."}</div>
    <label class="choice-label" for="product-quantity">Quantity</label><div class="quantity-control"><button data-quantity="-1" aria-label="Decrease quantity">−</button><span id="product-quantity">${state.selectedQuantity || 1}</span><button data-quantity="1" aria-label="Increase quantity" ${requestOnly ? !preorder : !available ? "disabled" : ""}>+</button></div>
    <div class="detail-actions">${comingSoon ? `<button class="button" disabled>Coming soon</button>` : requestOnly ? preorder ? `<button class="button" data-action="add-cart">Add to bag</button><button class="button button-outline" data-action="buy-now">Buy Now</button>` : `<button class="button" disabled>Pre-orders closed</button>` : available ? `<button class="button" data-action="add-cart">Add to bag</button><button class="button button-outline" data-action="buy-now">Buy Now</button>` : `<button class="button" disabled>${chosen ? "Sold out" : "Unavailable"}</button>`}</div>
    ${requestOnly ? `<div class="preorder-quick-links">${preorderContactLink ? `<a class="text-link" href="${escapeHtml(preorderContactLink)}" target="_blank" rel="noopener noreferrer">Message us on WhatsApp ↗</a>` : `<span class="modal-footnote">WhatsApp contact coming soon</span>`}<button class="remove-link" data-action="save-product" data-product-id="${escapeHtml(product.id)}">${state.savedProductIds.includes(product.id) ? "Remove from saved" : "Save to account"}</button></div>` : `<button class="remove-link save-product-link" data-action="save-product" data-product-id="${escapeHtml(product.id)}">${state.savedProductIds.includes(product.id) ? "Remove from saved" : "Save to account"}</button>`}
    ${preorder && product.expectedArrival ? `<p class="stock-note">Expected arrival: ${escapeHtml(product.expectedArrival)}</p>` : ""}
    <p class="stock-note">SKU: ${escapeHtml(product.sku || product.id)} · Prices in Gambian Dalasi (GMD)</p>
    <div class="product-trust-note"><strong>Your order matters to us.</strong><span>Review the listed availability and price before ordering. Orders are recorded and reviewed by the Two Twenty team.</span><a href="#policies">How orders and payments work ↗</a></div>
    </section></div>`;
  state.currentProductId = id;
  state.selectedVariant = chosen?.id || "";
  state.selectedImage = image;
}

function preorderPage(id) {
  const product = findProduct(id);
  if (!product) {
    app.innerHTML = `<section class="page-shell"><div class="empty-state"><h2>Pre-order unavailable.</h2><p>This product could not be loaded from the live catalogue.</p><a class="button button-outline" href="#shop">Return to shop</a></div></section>`;
    return;
  }
  if (!requireProductSection(product)) return;
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const variant = product.variants?.find(item => item.id === params.get("variant")) || product.variants?.find(item => item.id === state.selectedVariant) || product.variants?.[0];
  const quantity = Number(params.get("quantity") || state.selectedQuantity || 1);
  if (!variant || product.preorderEnabled !== true || preorderRemaining(product) < quantity) {
    app.innerHTML = `<section class="page-shell"><div class="empty-state"><h2>Pre-order unavailable.</h2><p>This product or size and colour selection is no longer accepting pre-orders.</p><a class="button button-outline" href="${productUrl(product.id)}">Return to product</a></div></section>`;
    return;
  }
  state.currentProductId = product.id;
  state.selectedVariant = variant.id;
  state.selectedSize = variant.size;
  state.selectedColor = variant.color;
  state.selectedQuantity = quantity;
  const whatsappLink = whatsappMessageLink(`Hello Two Twenty, I am interested in pre-ordering ${product.name} (${variant.size} / ${variant.color}), quantity ${quantity}.`);
  app.innerHTML = `<section class="page-shell"><div class="page-heading"><div><p class="section-kicker">220 / Order ahead</p><h1>Pre-order request</h1></div><span class="status-pill">Pre-order · request only</span></div>
    <div class="product-detail" style="padding-left:0;padding-right:0"><div class="gallery-main">${renderImage(imageFor(product), product.name)}</div><div class="detail-info"><p class="section-kicker">${escapeHtml(categoryName(product.categoryId) || "Two Twenty")}</p><h2>${escapeHtml(product.name)}</h2><div class="detail-price">${money(product.price)}</div><p class="detail-description">This is a pre-order request and is separate from available physical stock. Submitting does not collect or confirm payment.</p><p class="stock-note">Size: ${escapeHtml(variant.size)} · Colour: ${escapeHtml(variant.color)} · Quantity: ${quantity}</p><p class="stock-note">Expected arrival: ${escapeHtml(product.expectedArrival || "Not provided")}</p><button class="button" data-action="confirm-preorder">Add pre-order to bag</button><div class="preorder-quick-links">${whatsappLink ? `<a class="text-link" href="${escapeHtml(whatsappLink)}" target="_blank" rel="noopener noreferrer">Message us on WhatsApp ↗</a>` : `<span class="modal-footnote">WhatsApp contact coming soon</span>`}<button class="remove-link" data-action="save-product" data-product-id="${escapeHtml(product.id)}">${state.savedProductIds.includes(product.id) ? "Remove from saved" : "Save to account"}</button></div></div></div></section>`;
}

function preordersPage() {
  const products = activeProducts().filter(product => product.preorderEnabled === true && preorderRemaining(product) > 0);
  app.innerHTML = `<section class="page-shell"><div class="page-heading"><div><p class="section-kicker">220 / Order ahead</p><h1>Pre-orders</h1><p class="page-description">Request upcoming pieces before they arrive. No payment is taken online.</p></div><span class="results-line">${products.length} ${products.length === 1 ? "piece" : "pieces"}</span></div>${products.length ? `<div class="product-grid">${products.map(card).join("")}</div>` : `<div class="empty-state"><h2>No pre-orders are open right now.</h2><p>Check back soon for upcoming Two Twenty pieces.</p><a class="button button-outline" href="#shop">Shop available pieces</a></div>`}</section>`;
}

function productChoiceVariant() {
  const product = findProduct(state.currentProductId);
  return product?.variants?.find(item => item.size === state.selectedSize && item.color === state.selectedColor);
}

function requireSignInToContinue(intent, message) {
  state.pendingAuthIntent = { ...intent, message };
  authModal("signin");
}

async function updateSavedWishlist(productId, button = null) {
  if (!state.auth.user) throw new Error("Sign in to manage your wishlist.");
  if (!productId) throw new Error("Choose a product before updating your wishlist.");
  const saved = state.savedProductIds.includes(productId);
  const update = async () => {
    await setSavedProduct(state.auth.user.uid, productId, !saved);
    state.savedProductIds = saved
      ? state.savedProductIds.filter(id => id !== productId)
      : [...state.savedProductIds, productId];
    state.savedProductsReady = true;
    syncWishlistControls();
    renderSavedProducts();
    if (overlay.querySelector("[data-wishlist-drawer]")) wishlistDrawer();
    notify(saved ? "Piece removed from your wishlist." : "Piece added to your wishlist.", "success");
  };
  if (button) await withLoading(button, saved ? "Removing…" : "Saving…", update);
  else await update();
}

function openWishlist() {
  if (!state.auth.user) {
    requireSignInToContinue({ type: "wishlist" }, "Sign in to view and manage your wishlist.");
    return;
  }
  wishlistDrawer();
}

async function resumePendingAuthIntent() {
  const intent = state.pendingAuthIntent;
  if (!intent) return false;
  if (intent.type === "toggle-wishlist") {
    if (!state.savedProductsReady || state.currentAuthUid !== state.auth.user?.uid) return true;
    if (state.savedProductsError) {
      state.pendingAuthIntent = null;
      closeOverlay();
      showError(new Error(state.savedProductsError));
      return true;
    }
  }
  state.pendingAuthIntent = null;
  if (intent.type === "cart") cartDrawer();
  else if (intent.type === "checkout") checkoutModal(intent.items, intent.sourceKeys);
  else if (intent.type === "wishlist") wishlistDrawer();
  else if (intent.type === "toggle-wishlist") {
    await updateSavedWishlist(intent.productId);
    wishlistDrawer();
  } else if (intent.type === "notification-preferences") {
    state.accountTab = "notifications";
    accountPage();
  }
  else if (intent.type === "preorder") {
    addToCart(intent.item);
    cartDrawer();
    notify("Pre-order added to your bag.", "success");
  } else if (intent.type === "navigate-preorder") location.hash = intent.hash;
  else return false;
  return true;
}

function cartDrawer() {
  if (!state.auth.user) {
    requireSignInToContinue({ type: "cart" }, "Sign in to access your cart and manage your orders.");
    return;
  }
  const items = getItems();
  const subtotal = items.reduce((sum, item) => sum + Number(productById(item.productId)?.price ?? item.price) * item.quantity, 0);
  overlay.innerHTML = `<div class="drawer-backdrop" data-action="close-overlay"><aside class="drawer" role="dialog" aria-modal="true" aria-label="Shopping bag" data-stop>
    <div class="drawer-header"><h2>Your bag <span class="cart-count-inline">(${getCount()})</span></h2><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div>
    ${items.length ? items.map(item => { const currentProduct = productById(item.productId); const currentPrice = Number(currentProduct?.price ?? item.price); const variants = currentProduct?.variants || []; const key = cartItemKey(item); return `<div class="cart-row" data-cart-key="${escapeHtml(key)}">${renderImage(currentProduct ? imageFor(currentProduct) : item.image, item.name)}<div><h3>${escapeHtml(item.name)}</h3><div class="cart-meta">${item.preorder ? "Pre-order request · " : "In stock · "}${money(currentPrice)} each</div><div style="display:flex;gap:5px;margin:8px 0"><select class="select cart-variant-select" data-cart-variant="${escapeHtml(key)}" aria-label="Size and colour">${variants.map(variant => `<option value="${escapeHtml(variant.id)}" ${variant.id === item.variantId ? "selected" : ""}>${escapeHtml(variant.size)} · ${escapeHtml(variant.color)}${!item.preorder && !variant.stock ? " · Sold out" : ""}</option>`).join("")}</select></div><div class="quantity-control"><button data-cart-qty="-1" aria-label="Decrease">−</button><span>${item.quantity}</span><button data-cart-qty="1" aria-label="Increase">+</button></div><br><button class="remove-link" data-action="remove-cart">Remove</button><button class="button button-outline button-small cart-buy-now" data-action="buy-cart-item" data-cart-key="${escapeHtml(key)}">Buy Now</button></div><strong>${money(currentPrice * item.quantity)}</strong></div>`; }).join("") : `<div class="empty-state" style="margin-top:24px"><h3>Your bag is taking a breather.</h3><p>Explore the collection and add something you love.</p><button class="button button-outline" data-action="continue-shopping">Continue shopping</button></div>`}
    ${items.length ? `<div class="cart-summary"><div class="cart-total"><span>Estimated item value</span><strong>${money(subtotal)}</strong></div><div class="cart-total"><span>Payment</span><strong>Not due now</strong></div><p class="cart-disclaimer">In-stock orders and pre-order requests can be submitted together. They are reviewed separately; stock is reserved only after admin acceptance.</p><p class="cart-trust-note">Each Buy Now button submits only that product. Continue checkout submits the remaining bag contents. No payment is due until the team accepts the request and confirms the amount. <a href="#policies">Store policies</a></p><button class="button" data-action="checkout">Continue to checkout</button></div>` : ""}</aside></div>`;
}

function authModal(mode = "signin") {
  const restricted = ["TESTING", "BETA"].includes(websiteMode());
  if (restricted && mode === "register") {
    overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" data-stop><div class="modal-title"><h2>Customer accounts are unavailable</h2><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div><p class="beta-mode-notice">Two Twenty is currently in ${websiteMode() === "BETA" ? "Beta Testing" : "final testing"}. Customer account registration is temporarily unavailable.</p><p class="modal-footnote">Authorized administrators can sign in to manage the store.</p><div class="form-actions"><button class="button button-outline" data-action="close-overlay">Continue browsing</button></div></section></div>`;
    return;
  }
  if (!firebaseReady) {
    overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" data-stop><div class="modal-title"><h2>Account</h2><button class="close-button" data-action="close-overlay">×</button></div><p class="modal-footnote">Customer accounts require Firebase Authentication. Add your Firebase configuration in <code>firebase-config.ts</code>, then enable Email/Password and Google sign-in in Firebase Console.</p></section></div>`;
    return;
  }
  if (state.auth.user && mode !== "reset" && (!restricted || state.auth.isAdmin)) { accountPage(); return; }
  const isRegister = mode === "register";
  const modeNotice = websiteMode() === "BETA"
    ? `<div class="beta-mode-notice">Two Twenty is currently in Beta Testing. Customer sign-in and registration are temporarily unavailable. This sign-in form is for authorized administrators only.</div>`
    : websiteMode() === "TESTING"
      ? `<div class="beta-mode-notice">The storefront is in final testing. Only an authorized administrator can continue beyond the testing page.</div>`
      : "";
  const title = restricted && mode === "signin" ? "Administrator sign in" : mode === "reset" ? "Reset password" : isRegister ? "Create your account" : "Welcome back";
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="account-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">Two Twenty account</p><h2 id="account-title">${title}</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div>${state.pendingAuthIntent?.message ? `<p class="modal-footnote auth-intent-note" role="status">${escapeHtml(state.pendingAuthIntent.message)}</p>` : ""}${modeNotice}
    <form id="auth-form"><div class="form-grid">${isRegister ? `<label class="form-field full">Full name<input class="field" name="name" autocomplete="name" required></label>${gambianPhoneInput({ name: "phone", label: "Phone (optional, The Gambia)" })}` : ""}
      <label class="form-field full">Email address<input class="field" name="email" type="email" autocomplete="email" required></label>
      ${mode !== "reset" ? `<label class="form-field full">Password<span class="password-field"><input class="field" name="password" type="password" minlength="6" autocomplete="${isRegister ? "new-password" : "current-password"}" required><button class="password-toggle" type="button" data-action="toggle-password" aria-pressed="false">Show</button></span></label>` : ""}
    </div><div class="form-actions"><button class="button" type="submit">${mode === "reset" ? "Send reset link" : isRegister ? "Create account" : "Sign in"}</button></div></form>
    ${mode !== "reset" ? `<div class="auth-provider-options"><div class="auth-divider"><span>or</span></div><button class="button button-outline auth-google-button" type="button" data-action="google-signin"><svg aria-hidden="true" viewBox="0 0 48 48"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11c-.5 2.5-2 4.7-4.3 6.1v5.1h7c4.1-3.7 5.9-9 5.9-14.9z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-7-5.1c-1.9 1.3-4 2-6.5 2-5 0-9.2-3.4-10.7-8h-7.2v5.2A20 20 0 0 0 24 44z"/><path fill="#FBBC05" d="M13.3 28.1a12 12 0 0 1 0-7.7v-5.2H6.1a20 20 0 0 0 0 18.1l7.2-5.2z"/><path fill="#EA4335" d="M24 12.4c3 0 5.7 1 7.8 3.1l5.8-5.8A19.4 19.4 0 0 0 24 4 20 20 0 0 0 6.1 15.2l7.2 5.2c1.5-4.6 5.7-8 10.7-8z"/></svg>${restricted ? "Administrator Google sign in" : "Continue with Google"}</button></div>` : ""}
    ${mode === "signin" ? `<p class="modal-footnote"><button class="remove-link" data-action="forgot-password">Forgot password?</button>${restricted ? "" : `<br>New here? <button class="remove-link" data-action="switch-register">Create an account</button>`}</p>` : mode === "register" ? `<p class="modal-footnote">Already have an account? <button class="remove-link" data-action="switch-signin">Sign in</button></p>` : `<p class="modal-footnote">Remembered it? <button class="remove-link" data-action="switch-signin">Back to sign in</button></p>`}
    </section></div>`;
}

function accountPage() {
  const user = state.auth.user;
  state.emailVerification.inCheckout = false;
  setAccountModalScrollLock(true);
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal account-modal" role="dialog" aria-modal="true" aria-labelledby="account-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">Your account</p><h2 id="account-title">${escapeHtml(user.displayName || "Welcome")}</h2></div><button class="close-button" data-action="close-overlay">×</button></div>
    <nav class="account-tabs" role="tablist" aria-label="Account sections"><button role="tab" aria-selected="${state.accountTab === "profile"}" class="${state.accountTab === "profile" ? "active" : ""}" data-account-tab="profile">Profile</button><button role="tab" aria-selected="${state.accountTab === "orders"}" class="${state.accountTab === "orders" ? "active" : ""}" data-account-tab="orders">Orders</button><button role="tab" aria-selected="${state.accountTab === "notifications"}" class="${state.accountTab === "notifications" ? "active" : ""}" data-account-tab="notifications">Notifications <span class="unread-count">${unreadNotificationCount()}</span></button></nav>
    <div class="account-content">
    <section class="account-panel" role="tabpanel" data-account-panel="profile" ${state.accountTab !== "profile" ? "hidden" : ""}>
      <p class="modal-footnote">${escapeHtml(user.email || "")}</p>
      ${!hasVerifiedCustomerEmail(user) ? emailVerificationPanel() : `<p class="email-verified-status" role="status">Email verified · Your account is ready to shop.</p>`}
      <form id="profile-form"><div id="profile-fields"></div><div class="form-actions"><button class="button button-outline" type="submit" ${state.customerProfileReady ? "" : "disabled"}>Update profile</button></div></form>
      <section class="push-preferences" aria-labelledby="push-preferences-title">
        <div class="push-preferences-head">
          <div><h3 id="push-preferences-title">Device notifications</h3><p>Allow Notifications to hear about orders, payments, new releases and restocked products, even when the store is closed.</p></div>
          <label class="push-toggle">
            <span>Allow Notifications</span>
            <input type="checkbox" data-push-toggle role="switch" aria-label="Allow Notifications" disabled>
            <span class="push-toggle-track" aria-hidden="true"></span>
          </label>
        </div>
        <p class="push-preferences-status" data-push-status role="status">Checking this device…</p>
      </section>
      ${state.auth.isDeliveryAgent ? `<p class="modal-footnote"><a class="text-link" href="#driver" data-action="close-overlay">Open driver dashboard ↗</a></p>` : ""}
      <section class="saved-products-section"><h3>Saved pieces</h3><div id="saved-products"></div></section>
    </section>
    <section class="account-panel" role="tabpanel" data-account-panel="orders" ${state.accountTab !== "orders" ? "hidden" : ""}><div id="account-orders"></div></section>
    <section class="account-panel" role="tabpanel" data-account-panel="notifications" ${state.accountTab !== "notifications" ? "hidden" : ""}>
      <section class="push-preferences" aria-labelledby="push-notifications-tab-title">
        <div class="push-preferences-head">
          <div><h3 id="push-notifications-tab-title">Device notifications</h3><p>Allow Notifications to hear about orders, payments, new releases and restocked products, even when the store is closed.</p></div>
          <button class="button button-outline" type="button" data-push-control data-action="toggle-push-notifications" disabled>Enable notifications</button>
        </div>
        <p class="push-preferences-status" data-push-status role="status">Checking this device…</p>
      </section>
      <div id="account-notifications"></div>
    </section>
    <div class="form-actions"><button class="button button-outline" data-action="signout">Sign out</button>${state.auth.isAdmin ? `<a href="#admin" class="button button-outline" data-action="close-overlay">Admin dashboard</a>` : ""}</div>
    </div>
    </section></div>`;
  renderCustomerProfile();
  renderSavedProducts();
  void refreshPushSettings(user);
  renderCustomerNotifications();
  state.orderUnsubscribe?.();
  state.customerRequestUnsubscribe?.();
  state.preorderUnsubscribe?.();
  state.customerOrders = [];
  state.customerOrderRequests = [];
  state.customerPreorders = [];
  state.customerOrdersReady = false;
  state.customerOrderRequestsReady = false;
  state.customerPreordersReady = false;
  state.customerOrdersError = "";
  state.customerOrderRequestsError = "";
  state.customerPreordersError = "";
  renderCustomerOrders();
  if (firebaseReady) state.orderUnsubscribe = watchCustomerOrders(user.uid, orders => {
    const root = document.querySelector("#account-orders");
    state.customerOrders = orders;
    state.customerOrdersReady = true;
    state.customerOrdersError = "";
    if (root) renderCustomerOrders();
  }, error => {
    state.customerOrdersReady = true;
    state.customerOrdersError = errorMessageForUser(error);
    showError(error);
    renderCustomerOrders();
  });
  if (firebaseReady) state.customerRequestUnsubscribe = watchCustomerOrderRequests(user.uid, requests => {
    state.customerOrderRequests = requests;
    state.customerOrderRequestsReady = true;
    state.customerOrderRequestsError = "";
    renderCustomerOrders();
  }, error => {
    state.customerOrderRequestsReady = true;
    state.customerOrderRequestsError = errorMessageForUser(error);
    showError(error);
    renderCustomerOrders();
  });
  if (firebaseReady) state.preorderUnsubscribe = watchCustomerPreorders(user.uid, preorders => {
    state.customerPreorders = preorders;
    state.customerPreordersReady = true;
    state.customerPreordersError = "";
    renderCustomerOrders();
  }, error => {
    state.customerPreordersReady = true;
    state.customerPreordersError = errorMessageForUser(error);
    showError(error);
    renderCustomerOrders();
  });
}

function updatePushSettingsControl(status, user = state.auth.user) {
  const toggles = document.querySelectorAll("[data-push-toggle]");
  const controls = document.querySelectorAll("[data-push-control]");
  const messages = document.querySelectorAll("[data-push-status]");
  if (!toggles.length && !controls.length) return;
  const verified = user && hasVerifiedCustomerEmail(user);
  for (const toggle of toggles) {
    toggle.checked = Boolean(status.enabled);
    toggle.disabled = !verified || !status.available || status.loading === true;
  }
  for (const control of controls) {
    control.dataset.pushEnabled = String(Boolean(status.enabled));
    control.textContent = status.enabled ? "Disable notifications" : "Enable notifications";
    control.disabled = !verified || !status.available || status.loading === true;
  }
  const message = !verified
    ? "Verify your email address before enabling notifications."
    : status.message || "Notification status is unavailable.";
  messages.forEach(element => { element.textContent = message; });
}

async function refreshPushSettings(user) {
  if (!user || !document.querySelector("[data-push-toggle]")) return;
  updatePushSettingsControl({ enabled: false, available: false, loading: true, message: "Checking this device…" }, user);
  if (!hasVerifiedCustomerEmail(user)) return;
  try {
    const { getPushNotificationStatus } = await import("./push-notifications.js");
    updatePushSettingsControl(await getPushNotificationStatus(user.uid), user);
  } catch (error) {
    updatePushSettingsControl({
      enabled: false,
      available: false,
      message: errorMessageForUser(error)
    }, user);
    showError(error);
  }
}

async function changePushNotificationPreference(enabled) {
  const user = state.auth.user;
  if (!user || !hasVerifiedCustomerEmail(user)) {
    updatePushSettingsControl({
      enabled: false,
      available: false,
      message: "Verify your email address before enabling notifications."
    }, user);
    return;
  }

  document.querySelectorAll("[data-push-toggle], [data-push-control]").forEach(control => {
    control.disabled = true;
  });
  document.querySelectorAll("[data-push-status]").forEach(status => {
    status.textContent = enabled
      ? "Enabling notifications on this device…"
      : "Turning off notifications…";
  });
  try {
    const pushNotifications = await import("./push-notifications.js");
    if (enabled) await pushNotifications.enablePushNotifications(user.uid);
    else await pushNotifications.disablePushNotifications(user.uid);
    await refreshPushSettings(user);
    notify(enabled ? "Notifications enabled on this device." : "Notifications disabled on this device.", "success");
  } catch (error) {
    showError(error);
    await refreshPushSettings(user);
  }
}

function renderSavedProducts() {
  const root = document.querySelector("#saved-products");
  if (!root) return;
  if (!state.savedProductsReady) {
    root.innerHTML = `<div class="saved-products-loading" role="status" aria-label="Loading saved pieces" aria-busy="true"><span class="skeleton-admin-field skeleton-shimmer"></span></div>`;
    return;
  }
  if (state.savedProductsError) {
    root.innerHTML = `<p class="modal-footnote">${escapeHtml(state.savedProductsError)}</p>`;
    return;
  }
  const products = state.savedProductIds.map(productById).filter(product => product?.active === true);
  root.innerHTML = products.length
    ? `<div class="saved-products-list">${products.map(product => `<article class="saved-product-row">${renderImage(imageFor(product), product.name)}<div><strong>${escapeHtml(product.name)}</strong><p>${money(product.price)}</p><button class="remove-link" data-action="open-saved-product" data-product-id="${escapeHtml(product.id)}">View piece</button></div><button class="remove-link" data-action="save-product" data-product-id="${escapeHtml(product.id)}">Remove</button></article>`).join("")}</div>`
    : `<p class="modal-footnote">You have no saved pieces yet. Tap a product's heart to add it to your wishlist.</p>`;
}

function renderCustomerProfile() {
  const root = document.querySelector("#profile-fields");
  if (!root) return;
  const submit = document.querySelector("#profile-form button[type='submit']");
  if (!state.customerProfileReady) {
    root.innerHTML = `<div class="profile-loading" role="status" aria-label="Loading profile" aria-busy="true"><span class="skeleton-admin-field skeleton-shimmer"></span><span class="skeleton-admin-field skeleton-shimmer"></span></div>`;
    if (submit) submit.disabled = true;
    return;
  }
  if (state.customerProfileError) {
    root.innerHTML = `<div class="store-notice" role="alert">${escapeHtml(state.customerProfileError)} <button class="remove-link" type="button" data-action="retry-profile">Try again</button></div>`;
    if (submit) submit.disabled = true;
    return;
  }
  const user = state.auth.user;
  root.innerHTML = `<div class="form-grid"><label class="form-field">Full name<input class="field" name="name" required value="${escapeHtml(state.customerProfile?.fullName || user.displayName || "")}"></label>${gambianPhoneInput({ name: "phone", label: "Phone (The Gambia)", value: state.customerProfile?.phone || "", full: true })}</div>`;
  if (submit) submit.disabled = false;
}

function startCustomerProfileWatch(uid) {
  state.stopCustomerProfile?.();
  state.stopCustomerProfile = null;
  state.stopDeliveryAgent?.();
  state.stopDeliveryAgent = null;
  state.customerProfileReady = false;
  state.customerProfileError = "";
  renderCustomerProfile();
  state.stopCustomerProfile = watchCustomerProfile(uid, profile => {
    state.customerProfile = profile;
    state.customerProfileReady = true;
    state.customerProfileError = "";
    renderCustomerProfile();
  }, error => {
    state.stopCustomerProfile = null;
    state.customerProfileReady = true;
    state.customerProfileError = errorMessageForUser(error);
    console.error("Could not load the customer profile.", error);
    renderCustomerProfile();
  });
}

function startSavedProductsWatch(uid) {
  state.stopSavedProducts?.();
  state.stopSavedProducts = null;
  state.savedProductIds = [];
  state.savedProductsReady = false;
  state.savedProductsError = "";
  if (!firebaseReady) {
    state.savedProductsReady = true;
    return;
  }
  state.stopSavedProducts = watchSavedProducts(uid, ids => {
    state.savedProductIds = ids;
    state.savedProductsReady = true;
    state.savedProductsError = "";
    syncWishlistControls();
    renderSavedProducts();
    if (overlay.querySelector("[data-wishlist-drawer]")) wishlistDrawer();
    if (state.pendingAuthIntent?.type === "toggle-wishlist") {
      void resumePendingAuthIntent().catch(showError);
    }
  }, error => {
    state.stopSavedProducts = null;
    state.savedProductsReady = true;
    state.savedProductsError = errorMessageForUser(error);
    console.error("Could not load saved products.", error);
    renderSavedProducts();
    if (overlay.querySelector("[data-wishlist-drawer]")) wishlistDrawer();
    if (state.pendingAuthIntent?.type === "toggle-wishlist") {
      void resumePendingAuthIntent().catch(showError);
    }
  });
}

function renderCustomerOrders() {
  const root = document.querySelector("#account-orders");
  if (!root) return;
  if (!state.customerOrdersReady || !state.customerOrderRequestsReady || !state.customerPreordersReady) {
    root.innerHTML = `<section class="orders-loading" role="status" aria-label="Loading order history" aria-busy="true"><p class="section-kicker">Order history</p><span class="order-skeleton-row skeleton-shimmer"></span><span class="order-skeleton-row skeleton-shimmer"></span></section>`;
    return;
  }
  const errors = [state.customerOrdersError, state.customerOrderRequestsError, state.customerPreordersError].filter(Boolean);
  if (errors.length) {
    root.innerHTML = `<div class="store-notice" role="alert">Order history could not be loaded: ${escapeHtml(errors[0])} <button class="remove-link" data-action="retry-account-data">Try again</button></div>`;
    return;
  }
  const orders = state.customerOrders || [];
  const requests = state.customerOrderRequests || [];
  const preorders = state.customerPreorders || [];
  root.innerHTML = orders.length || requests.length || preorders.length
    ? `<h3 style="font-size:13px;font-weight:500;margin:24px 0 6px">Order updates</h3>${requests.sort((a,b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)).map(customerRequestCard).join("")}${orders.sort((a,b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)).map(orderCard).join("")}${preorders.map(item => `<article class="order-card"><div class="order-card-head"><strong>${escapeHtml(item.requestNumber || item.id)} · Pre-order</strong><span class="status-pill">${escapeHtml(statusForDisplay(item.status))}</span></div><p>${escapeHtml(item.productName)} · ${escapeHtml(item.size)} / ${escapeHtml(item.color)} × ${item.quantity}<br>${money(item.total)}${item.expectedArrival ? `<br>Expected arrival: ${escapeHtml(item.expectedArrival)}` : ""}</p></article>`).join("")}`
    : `<p class="modal-footnote">Your orders will appear here.</p>`;
}

function unreadNotificationCount() {
  const readIds = new Set(state.announcementReads.map(item => item.announcementId || item.id));
  const dismissedIds = new Set(state.announcementReads.filter(item => item.dismissedAt).map(item => item.announcementId || item.id));
  return state.customerNotifications.filter(item => !item.readAt && !item.dismissedAt).length
    + state.announcements.filter(item => !readIds.has(item.id) && !dismissedIds.has(item.id)).length;
}

function renderCustomerNotifications() {
  const count = unreadNotificationCount();
  const badge = document.querySelector("#notification-count");
  if (badge) {
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
  }
  const tabBadge = document.querySelector(".account-tabs .unread-count");
  if (tabBadge) tabBadge.textContent = count > 99 ? "99+" : String(count);
  const root = document.querySelector("#account-notifications");
  if (!root) return;
  if (!state.notificationsReady) {
    root.innerHTML = `<section class="orders-loading" role="status" aria-busy="true"><span class="order-skeleton-row skeleton-shimmer"></span><span class="order-skeleton-row skeleton-shimmer"></span></section>`;
    return;
  }
  if (state.notificationError) {
    root.innerHTML = `<div class="store-notice" role="alert">Notifications could not be loaded: ${escapeHtml(state.notificationError)}</div>`;
    return;
  }
  const readIds = new Set(state.announcementReads.map(item => item.announcementId || item.id));
  const dismissedIds = new Set(state.announcementReads.filter(item => item.dismissedAt).map(item => item.announcementId || item.id));
  const rows = [
    ...state.customerNotifications.filter(item => !item.dismissedAt).map(item => ({ ...item, source: "personal", isRead: Boolean(item.readAt) })),
    ...state.announcements.filter(item => !dismissedIds.has(item.id)).map(item => ({ ...item, source: "announcement", isRead: readIds.has(item.id) }))
  ].sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  if (!rows.length) {
    root.innerHTML = `<div class="empty-state"><p class="section-kicker">Your notifications</p><h3>All caught up.</h3><p>Order updates and Two Twenty announcements will appear here.</p></div>`;
    return;
  }
  root.innerHTML = `<div class="notification-toolbar"><div><p class="section-kicker">Your notifications</p><h3>${count ? `${count} unread` : "You're all caught up"}</h3></div><button class="table-action" data-action="mark-all-notifications" ${count ? "" : "disabled"}>Mark all as read</button></div><div class="notification-list">${rows.map(item => {
    const actionUrl = String(item.actionUrl || "");
    const internal = actionUrl.startsWith("#");
    const image = item.productImage ? renderImage(imageUrl(item.productImage), item.productName || item.title, "notification-image") : "";
    return `<article class="notification-card ${item.isRead ? "is-read" : "is-unread"}" data-notification-id="${escapeHtml(item.id)}" data-notification-source="${item.source}"><button class="notification-dismiss" type="button" data-action="dismiss-notification" data-notification-id="${escapeHtml(item.id)}" data-notification-source="${item.source}" aria-label="Dismiss notification">×</button>${image}<div class="notification-copy"><div class="notification-heading"><strong>${escapeHtml(item.title || "Two Twenty update")}</strong><span>${escapeHtml(timestampDate(item.createdAt).toLocaleString())}</span></div><p>${escapeHtml(item.message || item.productDescription || "")}</p>${item.productDescription ? `<p class="notification-description">${escapeHtml(item.productDescription)}</p>` : ""}<div class="notification-actions">${item.actionLabel && actionUrl ? `<button class="button button-outline button-small" data-action="open-notification" data-notification-id="${escapeHtml(item.id)}" data-notification-source="${item.source}" data-destination="${escapeHtml(actionUrl)}" data-internal="${internal}">${escapeHtml(item.actionLabel)}</button>` : ""}${!item.isRead ? `<button class="remove-link" data-action="mark-notification-read" data-notification-id="${escapeHtml(item.id)}" data-notification-source="${item.source}">Mark as read</button>` : ""}</div></div></article>`;
  }).join("")}</div>`;
}

async function dismissNotificationCard(card, direction) {
  if (!card || card.dataset.dismissing === "true") return;
  const { notificationId, notificationSource } = card.dataset;
  if (!state.auth.user || !notificationId || !["personal", "announcement"].includes(notificationSource)) return;
  card.dataset.dismissing = "true";
  card.dataset.dismissDirection = direction;
  card.classList.add("is-dismissing");
  await new Promise(resolve => window.setTimeout(resolve, 220));
  try {
    await dismissNotification(state.auth.user.uid, notificationId, notificationSource === "announcement");
    if (notificationSource === "announcement") {
      state.announcementReads = [
        ...state.announcementReads.filter(item => (item.announcementId || item.id) !== notificationId),
        { id: notificationId, announcementId: notificationId, dismissedAt: Date.now() }
      ];
    } else {
      state.customerNotifications = state.customerNotifications.filter(item => item.id !== notificationId);
    }
    renderCustomerNotifications();
  } catch (error) {
    card.classList.remove("is-dismissing");
    delete card.dataset.dismissing;
    delete card.dataset.dismissDirection;
    showError(error);
  }
}

const notificationSwipeStarts = new Map();
const notificationTouchStarts = new Map();
document.addEventListener("pointerdown", event => {
  const card = event.target.closest(".notification-card");
  if (!card || event.target.closest("button, a")) return;
  notificationSwipeStarts.set(event.pointerId, { card, x: event.clientX, y: event.clientY });
});
document.addEventListener("pointerup", event => {
  const start = notificationSwipeStarts.get(event.pointerId);
  notificationSwipeStarts.delete(event.pointerId);
  if (!start) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  if (Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy)) {
    void dismissNotificationCard(start.card, dx < 0 ? "left" : "right");
  } else if (dy <= -55 && Math.abs(dy) > Math.abs(dx)) {
    void dismissNotificationCard(start.card, "up");
  }
});
document.addEventListener("pointercancel", event => notificationSwipeStarts.delete(event.pointerId));
document.addEventListener("touchstart", event => {
  const touch = event.changedTouches[0];
  const card = event.target.closest(".notification-card");
  if (!touch || !card || event.target.closest("button, a")) return;
  notificationTouchStarts.set(touch.identifier, { card, x: touch.clientX, y: touch.clientY });
}, { passive: true });
document.addEventListener("touchend", event => {
  for (const touch of event.changedTouches) {
    const start = notificationTouchStarts.get(touch.identifier);
    notificationTouchStarts.delete(touch.identifier);
    if (!start) continue;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy)) {
      event.preventDefault();
      void dismissNotificationCard(start.card, dx < 0 ? "left" : "right");
    } else if (dy <= -55 && Math.abs(dy) > Math.abs(dx)) {
      event.preventDefault();
      void dismissNotificationCard(start.card, "up");
    }
  }
}, { passive: false });
document.addEventListener("touchcancel", event => {
  for (const touch of event.changedTouches) notificationTouchStarts.delete(touch.identifier);
}, { passive: true });

function customerRequestCard(request) {
  const items = Array.isArray(request.items) ? request.items : [];
  const itemSummary = items.map(item => `${escapeHtml(item.productName || "Product")} · ${escapeHtml(item.size || "")} / ${escapeHtml(item.color || "")} × ${Number(item.quantity) || 0}`).join("<br>");
  const quote = items.reduce((sum, item) => sum + Number(item.quotedUnitPrice || 0) * Number(item.quantity || 0), 0);
  const status = String(request.status || "Request submitted");
  const acceptedOrder = state.customerOrders.find(order => order.id === request.acceptedOrderId);
  const reference = String(request.id || "").split("_").pop().slice(-8).toUpperCase();
  return `<article class="order-card request-history-card"><div class="order-card-head"><strong>${request.kind === "preorder" ? "Pre-order request" : "Order request"} · ${escapeHtml(reference)}</strong><span class="status-pill">${escapeHtml(status)}</span></div><p>Submitted ${escapeHtml(timestampDate(request.createdAt).toLocaleDateString())}<br>${itemSummary || "The store will review your request details."}${items.length ? `<br>Estimated item value: ${money(quote)}` : ""}</p><p class="request-status-copy">${status === "Accepted" ? `Accepted by the store. Follow order ${escapeHtml(acceptedOrder?.orderNumber || request.acceptedOrderId || "")} below for current payment and fulfilment details.` : status === "Rejected" ? "This request was not accepted. Review the store's note below and contact the team if you would like to place a new request." : status === "Under review" ? "The team is checking current prices, availability and delivery details. No payment is due and stock is not reserved yet." : "Received for review. This is not an accepted order; no payment is due and stock is not reserved yet."}${request.statusNote ? `<br><strong>Store update:</strong> ${escapeHtml(request.statusNote)}` : ""}</p></article>`;
}

function orderCard(order) {
  const items = order.products || order.items || [];
  const amended = order.activeAmendment?.changes || {};
  const products = items.map(item => `${escapeHtml(item.productName || item.name)} (${escapeHtml(item.selectedSize || item.size)} / ${escapeHtml(item.selectedColor || item.color)}) × ${item.quantity}`).join("<br>");
  const fulfilment = order.deliveryRequired === false || order.deliveryMethod === "Pickup" ? "Pickup" : `Delivery${order.deliveryZone ? ` · ${escapeHtml(order.deliveryZone)}` : ""}${amended.deliveryAddress ?? order.deliveryAddress ? ` · ${escapeHtml(amended.deliveryAddress ?? order.deliveryAddress)}` : ""}`;
  const delivery = state.customerDeliveryInfo.find(item => item.orderId === order.id);
  const deliveryStatus = delivery?.status ? `<br>Delivery: ${escapeHtml(delivery.status)}` : "";
  const driverContact = delivery?.status === "Driver Accepted" && secureExternalLink(delivery.driverWhatsAppUrl)
    ? `<a class="order-wave-link" href="${escapeHtml(secureExternalLink(delivery.driverWhatsAppUrl))}" target="_blank" rel="noopener noreferrer">Contact your driver on WhatsApp ↗</a>`
    : "";
  const waveLinks = items.flatMap((item, index) => {
    const link = secureWavePaymentLink(item.wavePaymentUrl);
    const quantity = Math.min(20, Math.max(0, Math.floor(Number(item.quantity) || 0)));
    return link ? Array.from({ length: quantity }, (_, unit) => `<a class="order-wave-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Pay for ${escapeHtml(item.productName || `item ${index + 1}`)} · unit ${unit + 1} of ${quantity} with Wave ↗</a>`) : [];
  }).join("");
  const deliveryPaymentLink = order.deliveryRequired === true && secureWavePaymentLink(order.deliveryPaymentUrl)
    ? `<a class="order-wave-link" href="${escapeHtml(secureWavePaymentLink(order.deliveryPaymentUrl))}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Pay delivery fee with Wave ↗</a>`
    : "";
  const allWaveLinks = `${waveLinks}${deliveryPaymentLink}`;
  const paymentHelp = order.paymentStatus === "Rejected"
    ? `<p class="order-payment-note">Payment was not confirmed by the Two Twenty team. This unpaid order has been cancelled; contact the store if you believe this is an error.</p>`
    : order.paymentStatus !== "Paid"
      ? `<p class="order-payment-note"><strong>Please wait while we process your order.</strong> This usually takes 1–5 minutes. Your order is awaiting manual payment review. Opening Wave or returning from Wave never proves payment; only an administrator can confirm receipt after checking the Wave Business account.</p>${order.paymentInstructions ? `<p class="modal-footnote">${escapeHtml(order.paymentInstructions)}</p>` : ""}${allWaveLinks ? `<div class="order-wave-links">${allWaveLinks}</div>` : `<p class="modal-footnote">Contact the store for payment instructions.</p>`}`
      : `<p class="order-payment-note">Payment confirmed manually by the Two Twenty team.</p>`;
  return `<article class="order-card"><div class="order-card-head"><strong>${escapeHtml(order.orderNumber || order.orderId || order.id)}</strong><span class="status-pill">${escapeHtml(statusForDisplay(order.status))}</span></div><p>${escapeHtml(timestampDate(order.createdAt).toLocaleDateString())} · ${order.total == null ? "Delivery total to be confirmed" : money(order.total)}<br>Payment: ${escapeHtml(order.paymentStatus || "Pending")}${deliveryStatus}<br>${fulfilment}<br>${products}</p>${paymentHelp}${delivery?.driverName ? `<p class="modal-footnote">Driver: ${escapeHtml(delivery.driverName)}</p>` : ""}${driverContact}</article>`;
}

function emailVerificationPanel() {
  return `<section class="verification-notice email-verification-panel" aria-label="Email verification">
    <p><strong>Verify your email before placing an order.</strong> Firebase will send a verification link to ${escapeHtml(state.auth.user?.email || "your account email")} using its default noreply sender. Open the link to confirm ownership of your email address.</p>
    <div class="email-verification-actions">
      <button class="button" type="button" data-action="send-email-verification">Verify My Email</button>
      <button class="button button-outline" type="button" data-action="check-email-verification">I've Verified</button>
    </div>
    <p class="email-verification-message" data-email-verification-message role="status" aria-live="polite"></p>
  </section>`;
}

function setEmailVerificationMessage(message) {
  const output = document.querySelector("[data-email-verification-message]");
  if (output) output.textContent = message;
}

function checkoutModal(selection = null, sourceCartKeys = null) {
  if (websiteMode() === "BETA") {
    notify("Online checkout is unavailable during Beta. You can continue browsing the collection.", "info", 5000);
    return;
  }
  if (selection) {
    state.checkoutItems = selection.map(item => ({ ...item }));
    state.checkoutSourceKeys = sourceCartKeys || [];
  } else if (!state.checkoutItems) {
    state.checkoutItems = getItems();
    state.checkoutSourceKeys = state.checkoutItems.map(cartItemKey);
  }
  const items = state.checkoutItems || [];
  if (!items.length) {
    notify("Your bag is empty.", "error");
    return;
  }
  if (!state.auth.user) {
    const sourceKeys = [...state.checkoutSourceKeys];
    requireSignInToContinue({
      type: "checkout",
      items: items.map(item => ({ ...item })),
      sourceKeys
    }, sourceKeys.length
      ? "Sign in to access your cart and manage your orders."
      : "Sign in to continue to checkout. Your selected product and options will be kept.");
    return;
  }
  state.checkoutPayment = { key: "", status: "idle", links: null, error: "" };
  const preorders = items.every(item => item.preorder);
  const mixed = items.some(item => item.preorder) && items.some(item => !item.preorder);
  const itemSummary = items.map(item => {
    const product = productById(item.productId);
    const variant = findVariant(product, item.variantId);
    const availability = item.preorder ? "Pre-order" : variant ? `${Number(variant.stock) || 0} in stock` : "Availability updating";
    return `<li><strong>${escapeHtml(item.name)}</strong> · ${escapeHtml(item.color)} · ${escapeHtml(item.size)} · ${availability} · Qty ${item.quantity}</li>`;
  }).join("");
  if (!hasVerifiedCustomerEmail(state.auth.user)) {
    state.emailVerification.inCheckout = true;
    overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="verification-title" data-stop><div class="modal-title"><div><p class="section-kicker">Account verification</p><h2 id="verification-title">Verify your email</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div><p class="modal-footnote">A quick security check keeps your Two Twenty account and orders protected.</p>${emailVerificationPanel()}</section></div>`;
    return;
  }
  state.emailVerification.inCheckout = false;
  const settings = state.settings.store || {};
  const zones = deliveryZones();
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="checkout-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">${preorders ? "Order ahead" : "Two Twenty / Checkout"}</p><h2 id="checkout-title">${preorders ? "Pre-order details" : "Your details"}</h2></div><button class="close-button" data-action="close-overlay">×</button></div>
    <section class="checkout-trust request-checkout-note"><p class="section-kicker">Shop with confidence</p><h3>${preorders ? "Your pre-order request" : "Your order"}</h3><ul class="checkout-item-list">${itemSummary}</ul><p data-explanation-request hidden>Submitting an order request sends only the products shown here and the order details to our team for review and confirmation.</p><p data-explanation-delivery hidden>When you pay through Wave, our team manually confirms the payment and arranges for the delivery person to deliver your order to the address you provide.</p><p data-explanation-pickup hidden>Pay through Wave in advance and collect your order without needing to make another payment when you arrive.</p><p class="modal-footnote">Opening a Wave link does not confirm payment. Our team manually checks the Wave receipt and confirms your order.</p><a href="#policies">Read payment and order policies ↗</a></section>
    ${mixed ? `<p class="modal-footnote">In-stock products and pre-orders will be sent as separate requests. If one request fails, its products remain in your bag.</p>` : ""}
    ${items.some(item => item.preorder) ? `<p class="modal-footnote">Pre-order quantities are not reserved until an administrator accepts the request.</p>` : ""}
    ${settings.deliverySettings?.instructions ? `<p class="modal-footnote">${escapeHtml(settings.deliverySettings.instructions)}</p>` : ""}
    <form id="checkout-form" data-preorder="${preorders}"><div class="form-grid">
      <label class="form-field full">Full name<input class="field" name="name" required value="${escapeHtml(state.customerProfile?.fullName || state.auth.user.displayName || "")}"></label>
      <label class="form-field">Contact email<input class="field" type="email" name="email" required value="${escapeHtml(state.auth.user.email || "")}"></label>
      ${gambianPhoneInput({ name: "phone", label: "Phone (The Gambia)", value: state.customerProfile?.phone || "", required: true })}
      <fieldset class="form-field full fulfilment-field"><legend>Do you want delivery?</legend><div class="fulfilment-options"><label class="payment-option"><input type="radio" name="deliveryRequired" value="yes" required><span>Yes, I want delivery</span></label><label class="payment-option"><input type="radio" name="deliveryRequired" value="no" required><span>No, I'll collect my order</span></label></div></fieldset>
      <div class="form-field full checkout-delivery-reveal" data-delivery-reveal aria-hidden="true"><div class="checkout-delivery-reveal-inner">
        <button class="button button-outline delivery-location-toggle" type="button" data-action="toggle-delivery-locations" data-delivery-locations-toggle aria-expanded="false">Choose Delivery</button>
        <input type="hidden" name="deliveryZone" value=""><input type="hidden" name="deliveryZoneId" value="">
        <div class="delivery-location-menu" data-delivery-location-menu aria-hidden="true">${zones.length ? zones.map(zone => `<button class="delivery-location-option" type="button" data-action="select-delivery-location" data-location-id="${escapeHtml(zone.id || "")}" data-location-name="${escapeHtml(zone.name)}" aria-pressed="false"><span>${escapeHtml(zone.name)}</span><strong>${money(zone.fee)}</strong></button>`).join("") : `<p class="modal-footnote">No delivery locations are currently configured.</p>`}</div>
        <label class="form-field delivery-address-field">Specific delivery address<textarea class="textarea" name="address" autocomplete="street-address" placeholder="Enter the address where the driver should deliver your order"></textarea><small>Provide the specific address so the delivery person knows exactly where to bring your order.</small></label>
      </div></div>
      <label class="form-field full">Order note (optional)<textarea class="textarea" name="note"></textarea></label>
    </div><div class="checkout-summary" data-checkout-summary>${preorders ? "Pre-order request only. No payment is due now." : "Choose delivery or pickup to see your price and payment options."}</div><p class="modal-footnote" data-checkout-payment-status role="status" aria-live="polite"></p><p class="cart-disclaimer">Stock is reserved only after the team reviews and accepts your request. Payment is confirmed manually after the Wave receipt is checked.</p><div class="checkout-payment-actions" data-checkout-actions><button class="button" type="submit" name="paymentChoice" value="request" data-request-button hidden>Submit Order Request</button><span class="checkout-or" data-checkout-or hidden>OR</span><button class="button button-outline" type="submit" name="paymentChoice" value="Wave" data-wave-button hidden>Pay with Wave</button></div></form>
  </section></div>`;
  void refreshCheckoutPaymentAvailability();
}

function adminShell() {
  const tabs = ["overview", "products", "inventory", "categories", "trending", "homepage", "website-mode", "requests", "orders", "preorders", "drivers", "notifications", "delivery", "settings"];
  app.innerHTML = `<section class="admin-page"><div class="admin-header"><div><p class="section-kicker">Two Twenty / Control room</p><h1>Admin dashboard</h1></div><a href="#home" class="text-link">View storefront ↗</a></div>
    <div class="admin-config-notice">${firebaseReady ? `Signed in as ${escapeHtml(state.auth.user?.email)}. Admin data permissions are enforced by Firestore rules.` : `Firebase is not connected. Create an administrator document for your Firebase Authentication UID in <code>admins/{UID}</code> with <code>role: "admin"</code>.`}</div>
    <nav class="admin-tabs" role="tablist" aria-label="Admin dashboard sections">${tabs.map(tab => `<button role="tab" aria-selected="${state.adminTab === tab}" class="admin-tab ${state.adminTab === tab ? "active" : ""}" data-admin-tab="${tab}">${tab === "delivery" ? "Delivery Settings" : tab === "drivers" ? "Drivers" : tab === "notifications" ? "Notifications" : tab === "website-mode" ? "Website Mode" : tab === "homepage" ? "Homepage Customization" : `${tab[0].toUpperCase()}${tab.slice(1)}`}</button>`).join("")}</nav><div id="admin-content" role="tabpanel"></div></section>`;
  renderAdminTab();
}

function adminOrderRequestCard(request) {
  const items = Array.isArray(request.items)
    ? request.items.filter(item => item && typeof item === "object" && !Array.isArray(item))
    : [];
  const customer = request.customer || {};
  const lines = items.map(item => `${escapeHtml(productById(item.productId)?.name || "Unavailable product")} · ${escapeHtml(item.size || "")} / ${escapeHtml(item.color || "")} × ${Number(item.quantity) || 0}`).join("<br>");
  const actionable = ["Request submitted", "Under review"].includes(request.status);
  return `<article class="request-admin-card">
    <div class="request-admin-heading"><div><p class="section-kicker">${request.kind === "preorder" ? "Pre-order" : "Order"} request · ${escapeHtml(timestampDate(request.createdAt).toLocaleString())}</p><h3>${escapeHtml(customer.name || "Customer")} <span class="status-pill">${escapeHtml(request.status || "Request submitted")}</span></h3></div><code>${escapeHtml(request.id)}</code></div>
    <p class="request-admin-contact">${escapeHtml(request.customerEmail || customer.email || "")}${customer.phone ? ` · ${escapeHtml(customer.phone)}` : ""}${customer.deliveryRequired ? ` · Delivery${customer.deliveryZone ? ` to ${escapeHtml(customer.deliveryZone)}` : ""}` : " · Pickup"}</p>
    ${request.requestedPaymentMethod === "Wave" ? `<p class="store-notice">Customer selected Wave payment. This is not proof of payment; verify each product payment and the delivery payment in Wave Business before confirming.</p>` : ""}
    <p class="request-admin-items">${lines || "No item details were supplied."}</p>
    ${customer.address ? `<p class="modal-footnote">Address: ${escapeHtml(customer.address)}</p>` : ""}
    ${customer.note ? `<p class="modal-footnote">Customer note: ${escapeHtml(customer.note)}</p>` : ""}
    ${request.statusNote ? `<p class="store-notice">${escapeHtml(request.statusNote)}</p>` : ""}
    ${request.acceptedOrderId ? `<p class="modal-footnote">Accepted order: ${escapeHtml(request.acceptedOrderId)}</p>` : ""}
    ${actionable ? `<div class="request-admin-actions"><button class="button button-outline button-small" data-action="review-order-request" data-request-id="${escapeHtml(request.id)}">Review request</button><button class="table-action" data-action="mark-request-review" data-request-id="${escapeHtml(request.id)}">Mark under review</button><button class="table-action" data-action="reject-order-request" data-request-id="${escapeHtml(request.id)}">Reject</button></div>` : ""}
  </article>`;
}

function openOrderRequestReview(request) {
  const rawItems = Array.isArray(request.items) ? request.items : [];
  const items = rawItems.filter(item => item && typeof item === "object" && !Array.isArray(item));
  const hasInvalidItems = items.length !== rawItems.length;
  const checks = items.map(item => {
    const product = productById(item.productId);
    const variant = product?.variants?.find(entry => entry.id === item.variantId);
    const preorder = request.kind === "preorder";
    const quantity = Number(item.quantity);
    const available = preorder
      ? Boolean(product?.preorderEnabled && preorderRemaining(product) >= quantity)
      : Boolean(product?.active === true && variant && Number(variant.stock) >= quantity);
    const price = Number(product?.price);
    const priceChanged = Number.isFinite(price) && price !== Number(item.quotedUnitPrice);
    const unavailable = !product || product.active !== true || !variant || !available;
    return { item, product, variant, preorder, available, price, priceChanged, unavailable };
  });
  const hasPriceChange = checks.some(item => item.priceChanged);
  const unavailable = hasInvalidItems || checks.some(item => item.unavailable);
  const rows = checks.map(({ item, product, variant, preorder, available, price, priceChanged }) => `<div class="request-review-line">
    <div><strong>${escapeHtml(product?.name || "Unavailable product")}</strong><small>${escapeHtml(item.size || "")} / ${escapeHtml(item.color || "")} · Qty ${Number(item.quantity) || 0}</small></div>
    <div><span>Requested ${money(item.quotedUnitPrice)}</span><span>Current ${product ? money(price) : "Unavailable"}</span><strong class="${priceChanged ? "review-warning" : ""}">${!product || product.active !== true || !variant ? "Unavailable" : preorder ? available ? `${preorderRemaining(product)} pre-order places remain` : "Pre-order capacity unavailable" : available ? `${Number(variant.stock)} in stock` : "Insufficient stock"}</strong></div>
  </div>`).join("");
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="request-review-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">${request.kind === "preorder" ? "Pre-order" : "Order"} request · ${escapeHtml(request.id)}</p><h2 id="request-review-title">Review before accepting</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div>
    <p class="modal-footnote">Current product, variant, price, stock and delivery settings are checked again atomically when you accept. Customer-submitted prices are untrusted, so confirm the current price and delivery fee with the customer and record their agreement before accepting. Accepting creates the order and adjusts inventory once; submitting the request did not reserve stock.</p>
    <div class="request-review-lines">${rows}</div>
    ${hasInvalidItems ? `<div class="store-notice" role="alert">This request contains invalid item data and cannot be accepted. Ask the customer to submit a new request with valid product selections.</div>` : ""}
    ${!hasInvalidItems && unavailable ? `<div class="store-notice" role="alert">This request cannot be accepted with the current availability. Resolve stock or variant availability with the customer first. If they choose a different variant or quantity, ask them to submit a new request.</div>` : ""}
    ${hasPriceChange ? `<div class="store-notice" role="alert">One or more prices changed since submission. Contact the customer and record their agreement to the current price before accepting.</div>` : ""}
    <form id="request-review-form" data-request-id="${escapeHtml(request.id)}" data-has-price-change="${hasPriceChange}">
      <label class="form-field full"><span><input type="checkbox" name="priceAgreement" required> I have confirmed the customer accepts the current item prices and delivery fee.</span></label>
      <label class="form-field full">Customer agreement note (required)<textarea class="textarea" name="resolutionNote" required minlength="5" maxlength="500" placeholder="Record how the customer agreed to the current item prices and delivery fee."></textarea></label>
      <div class="form-actions"><button class="button" type="submit" ${unavailable ? "disabled" : ""}>Accept request</button><button class="button button-outline" type="button" data-action="close-overlay">Close</button></div>
    </form>
  </section></div>`;
}

function adminTableProducts(products) {
  const catalogueName = product => product.storeSection === "men" ? "Men catalogue" : product.storeSection === "women" ? "Women catalogue" : "Unassigned";
  return `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Product</th><th>Price</th><th>Total stock</th><th>Status</th><th>Flags</th><th>Actions</th></tr></thead><tbody>${products.map(product => `<tr><td><div class="table-product">${renderImage(imageFor(product), product.name)}<span>${escapeHtml(product.name)}<br><small>${escapeHtml(catalogueName(product))} · ${escapeHtml(categoryName(product.categoryId) || "Uncategorised")}</small></span></div></td><td>${money(product.price)}</td><td>${stockTotal(product)}</td><td>${product.active === false ? "Inactive" : stockStatus(product)}</td><td>${product.featured ? "Featured " : ""}${product.newArrival ? "New" : ""}${product.preorderEnabled ? " · Pre-order" : ""}</td><td><div class="table-actions"><button class="table-action" data-edit-product="${escapeHtml(product.id)}">Edit</button><button class="table-action" data-hide-product="${escapeHtml(product.id)}">${product.active === false ? "Restore" : "Deactivate"}</button><button class="table-action" data-delete-product="${escapeHtml(product.id)}">Delete</button></div></td></tr>`).join("")}</tbody></table></div>`;
}

function analyticsStart(period, now = new Date()) {
  const start = new Date(now);
  if (period === "today") start.setHours(0, 0, 0, 0);
  else if (period === "7") {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 6);
  } else if (period === "30") {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 29);
  } else return 0;
  return start.getTime();
}

function analyticsStat(label, value, note = "") {
  return `<div class="stat-card"><span class="stat-label">${escapeHtml(label)}</span><strong class="stat-value">${escapeHtml(value)}</strong>${note ? `<small class="stat-note">${escapeHtml(note)}</small>` : ""}</div>`;
}

function analyticsBars(entries) {
  const max = Math.max(1, ...entries.map(([, value]) => value));
  return entries.length
    ? `<div class="analytics-bars">${entries.map(([label, value]) => `<div class="analytics-bar-row"><span>${escapeHtml(label)}</span><div class="analytics-bar-track"><span style="width:${Math.max(0, Math.min(100, value / max * 100))}%"></span></div><strong>${value}</strong></div>`).join("")}</div>`
    : `<p class="modal-footnote">No records are available for this summary yet.</p>`;
}

function renderAnalyticsOverview(products, orders) {
  const period = state.analyticsPeriod;
  const start = analyticsStart(period);
  const filteredOrders = orders.filter(order => timestampMillis(order.createdAt) >= start);
  const paymentTime = order => timestampMillis(order.paymentConfirmedAt) || timestampMillis(order.createdAt);
  const paidOrders = orders.filter(order => order.paymentStatus === "Paid"
    && paymentTime(order) >= start
    && Number.isFinite(Number(order.total)) && Number(order.total) >= 0);
  const paidRevenue = paidOrders.reduce((sum, order) => sum + Number(order.total), 0);
  const statuses = ["Pending", "Confirmed", "Processing", "Completed", "Cancelled"];
  const orderStatusCounts = statuses.map(status => [status, filteredOrders.filter(order => {
    const displayed = statusForDisplay(order.status);
    if (status === "Pending") return ["Pending", "Awaiting payment"].includes(displayed);
    if (status === "Confirmed") return ["Confirmed", "Payment confirmed"].includes(displayed);
    return displayed === status;
  }).length]);
  const active = products.filter(product => product.active === true);
  const inactive = products.filter(product => product.active === false);
  const upcoming = products.filter(product => product.comingSoon === true);
  const outOfStock = active.filter(product => stockTotal(product) === 0);
  const categoryCounts = new Map();
  for (const product of active) {
    const label = categoryName(product.categoryId) || "Uncategorised";
    categoryCounts.set(label, (categoryCounts.get(label) || 0) + 1);
  }
  const productCategoryBars = [...categoryCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const customerStart = analyticsStart(period);
  const newCustomers = state.adminCustomers.filter(customer => timestampMillis(customer.createdAt) >= customerStart);
  const recentCustomers = [...state.adminCustomers]
    .filter(customer => timestampMillis(customer.createdAt) > 0)
    .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt))
    .slice(0, 5);
  const dayStart = analyticsStart("today");
  const weekStart = analyticsStart("7");
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const paidAll = orders.filter(order => order.paymentStatus === "Paid"
    && Number.isFinite(Number(order.total)) && Number(order.total) >= 0);
  const salesIn = threshold => paidAll.filter(order => paymentTime(order) >= threshold);
  const salesTotal = selected => selected.reduce((sum, order) => sum + Number(order.total), 0);
  const filterButtons = [["today", "Today"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["all", "All time"]];
  const rangeLabel = ({ today: "today", "7": "the last 7 days", "30": "the last 30 days", all: "all time" })[period] || "all time";
  return `<div class="admin-toolbar analytics-toolbar"><div><h2>Business overview</h2><p class="modal-footnote">Live summaries from Firestore. Revenue includes only orders whose payment status is recorded as Paid.</p></div><div class="analytics-period" role="group" aria-label="Analytics date range">${filterButtons.map(([id, label]) => `<button class="table-action ${period === id ? "active" : ""}" type="button" data-analytics-period="${id}" aria-pressed="${period === id}">${label}</button>`).join("")}</div></div>
    <section class="analytics-section"><h3>Products</h3><div class="stats-grid">${analyticsStat("Total products", products.length)}${analyticsStat("Active products", active.length)}${analyticsStat("Inactive products", inactive.length)}${analyticsStat("Coming soon", upcoming.length)}${analyticsStat("Out of stock", outOfStock.length)}</div><div class="analytics-panel"><h3>Active products by category</h3>${analyticsBars(productCategoryBars)}</div></section>
    <section class="analytics-section"><h3>Orders & confirmed sales · ${rangeLabel}</h3><div class="stats-grid">${analyticsStat("Total orders", filteredOrders.length)}${analyticsStat("Pending", orderStatusCounts[0][1])}${analyticsStat("Confirmed", orderStatusCounts[1][1])}${analyticsStat("Processing", orderStatusCounts[2][1])}${analyticsStat("Completed", orderStatusCounts[3][1])}${analyticsStat("Cancelled", orderStatusCounts[4][1])}${analyticsStat("Paid sales", paidOrders.length)}${analyticsStat("Confirmed revenue", money(paidRevenue))}</div><div class="analytics-split"><div class="analytics-panel"><h3>Orders by status</h3>${analyticsBars(orderStatusCounts)}</div><div class="analytics-panel"><h3>Confirmed sales</h3><div class="sales-summary-row"><span>Today</span><strong>${money(salesTotal(salesIn(dayStart)))}</strong></div><div class="sales-summary-row"><span>Last 7 days</span><strong>${money(salesTotal(salesIn(weekStart)))}</strong></div><div class="sales-summary-row"><span>This month</span><strong>${money(salesTotal(salesIn(monthStart.getTime())))}</strong></div><p class="modal-footnote">Only unique order records marked Paid are included, using payment-confirmed time when recorded. Pending and unverified payments are excluded.</p></div></div></section>
    <section class="analytics-section"><h3>Customers</h3><div class="stats-grid">${analyticsStat("Registered customers", state.adminCustomers.length)}${analyticsStat("New customers", newCustomers.length, `Created during ${rangeLabel}`)}</div><div class="analytics-panel"><h3>Recent account activity</h3>${recentCustomers.length ? `<ul class="analytics-activity">${recentCustomers.map(customer => `<li><span>New account registered</span><time>${escapeHtml(timestampDate(customer.createdAt).toLocaleDateString())}</time></li>`).join("")}</ul>` : `<p class="modal-footnote">No customer registration records are available yet.</p>`}<p class="modal-footnote">Customer names and contact details are not shown in this summary.</p></div></section>
    <div class="admin-toolbar"><h2>Recently added products</h2><button class="button button-small" data-action="new-product">Add product</button></div>${adminTableProducts([...products].sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)).slice(0, 6))}`;
}

function trendingProductRows() {
  const ids = Array.isArray(state.trendingDraft) ? state.trendingDraft : [];
  return ids.length ? `<div class="trending-selected-list">${ids.map((id, index) => {
    const product = state.adminProducts.find(item => item.id === id);
    return `<article class="trending-selected-row"><span class="trending-rank">${index + 1}</span>${product ? renderImage(imageFor(product), product.name) : ""}<div><strong>${escapeHtml(product?.name || "Unavailable product")}</strong><small>${product ? `${escapeHtml(categoryName(product.categoryId) || "Uncategorised")} · ${product.active === true ? "Active" : "Inactive"}` : "This product record no longer exists."}</small></div><div class="trending-row-actions"><button class="table-action" type="button" data-action="trending-move" data-product-id="${escapeHtml(id)}" data-direction="-1" aria-label="Move up" ${index === 0 ? "disabled" : ""}>↑</button><button class="table-action" type="button" data-action="trending-move" data-product-id="${escapeHtml(id)}" data-direction="1" aria-label="Move down" ${index === ids.length - 1 ? "disabled" : ""}>↓</button><button class="table-action" type="button" data-action="trending-remove" data-product-id="${escapeHtml(id)}">Remove</button></div></article>`;
  }).join("")}</div>` : `<div class="empty-state"><p>No products are selected for Trending.</p></div>`;
}

function trendingProductOptions() {
  const query = state.trendingSearch.trim().toLowerCase();
  const ids = Array.isArray(state.trendingDraft) ? state.trendingDraft : [];
  const matches = state.adminProducts.filter(product => !query
    || `${product.name} ${categoryName(product.categoryId)}`.toLowerCase().includes(query));
  return matches.length ? `<div class="trending-option-list">${matches.map(product => `<label class="trending-option"><input type="checkbox" data-trending-product="${escapeHtml(product.id)}" ${ids.includes(product.id) ? "checked" : ""}><span>${renderImage(imageFor(product), product.name)}<span><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(categoryName(product.categoryId) || "Uncategorised")} · ${product.active === true ? "Active" : "Inactive"}</small></span></span></label>`).join("")}</div>` : `<div class="empty-state"><p>No products match this search.</p></div>`;
}

function renderTrendingAdmin() {
  const homepage = state.settings.store?.homepage || {};
  if (!Array.isArray(state.trendingDraft)) state.trendingDraft = [...(Array.isArray(homepage.trendingProductIds) ? homepage.trendingProductIds : [])];
  return `<div class="admin-toolbar"><div><h2>Trending products</h2><p class="modal-footnote">Choose the products manually. Their saved order is the order shown on the homepage. Inactive, deleted, or unavailable products stay hidden from customers.</p></div><button class="button button-small" type="button" data-action="save-trending">Save changes</button></div><section class="analytics-panel"><h3>Current Trending selection</h3><div id="trending-selected">${trendingProductRows()}</div></section><section class="analytics-panel trending-picker"><label class="form-field">Search products<input class="field" type="search" data-trending-search value="${escapeHtml(state.trendingSearch)}" placeholder="Search product or category"></label><div id="trending-product-options">${trendingProductOptions()}</div></section>`;
}

function renderHomepageCustomization() {
  const savedImage = state.settings.store?.homepage?.heroImage || "";
  const catalogueImages = state.settings.store?.homepage?.catalogueImages || {};
  return `<div class="admin-toolbar"><div><h2>Homepage customization</h2><p class="modal-footnote">Use an HTTPS image URL or a raster image committed under <code>public/</code> (enter its served path, such as <code>images/hero.jpg</code>). Direct uploads are not enabled; this avoids introducing paid storage.</p></div></div>
    <section class="homepage-customization"><div class="homepage-hero-preview"><img id="homepage-hero-preview" src="${escapeHtml(homepageHeroUrl(savedImage))}" alt="Current homepage hero preview" referrerpolicy="no-referrer"></div><form id="homepage-hero-form" class="settings-form"><label class="form-field full">Hero image URL or public asset path<input class="field" name="heroImage" maxlength="2048" value="${escapeHtml(savedImage)}" placeholder="images/two-twenty-campaign.jpg or https://..."></label><p class="modal-footnote">The image must be available over HTTPS. Storefront layout, headline, and buttons stay unchanged.</p><div class="form-actions"><button class="button button-outline" type="button" data-action="preview-hero-image">Preview</button><button class="button" type="submit">Save image</button><button class="button button-outline" type="button" data-action="cancel-hero-image">Cancel</button><button class="table-action" type="button" data-action="restore-hero-image">Restore default image</button></div></form></section>
    <section class="settings-section catalogue-image-settings"><div class="settings-section-heading"><div><h3>Men &amp; Women catalogue images</h3><p>Choose the images shown on the homepage catalogue tiles.</p></div></div>
      <form id="catalogue-images-form" class="settings-form"><div class="catalogue-image-grid">
        ${["men", "women"].map(section => `<label class="form-field catalogue-image-field">${section === "men" ? "Men" : "Women"} catalogue image<input class="field" type="text" name="${section}Image" data-catalogue-image="${section}" maxlength="2048" value="${escapeHtml(catalogueImages[section] || "")}" placeholder="images/${section}-catalogue.jpg or https://..."><span class="catalogue-image-preview"><img data-catalogue-image-preview="${section}" src="${escapeHtml(homepageHeroUrl(catalogueImages[section]))}" alt="${section === "men" ? "Men" : "Women"} catalogue preview" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${fallbackImage}'"></span></label>`).join("")}
      </div><p class="modal-footnote">Leave an image blank to use the catalogue's first product image, or the storefront fallback if the catalogue is empty.</p><div class="form-actions"><button class="button" type="submit">Save catalogue images</button></div></form>
    </section>`;
}

function renderWebsiteModeSettings() {
  const mode = websiteMode();
  const descriptions = {
    TESTING: "The public storefront will show a testing notice. Firestore rules must also be deployed to block direct product/category reads. GitHub Pages HTML, JavaScript, and committed static assets remain publicly accessible.",
    BETA: "Visitors can browse products and categories. Customer sign-in and registration are disabled in the storefront; administrator sign-in remains available.",
    "FULL RELEASE": "The storefront, customer sign-in, registration, and existing shopping flows are available."
  };
  return `<div class="admin-toolbar"><div><h2>Website mode</h2><p class="modal-footnote">Current mode: <strong>${mode}</strong>. The setting syncs to other devices through Firestore.</p></div></div><section class="analytics-panel"><form id="website-mode-form" class="settings-form"><label class="form-field">Operating mode<select class="select" name="websiteMode">${["TESTING", "BETA", "FULL RELEASE"].map(value => `<option value="${value}" ${mode === value ? "selected" : ""}>${value}</option>`).join("")}</select></label><p class="website-mode-description">${escapeHtml(descriptions[mode])}</p><div class="admin-config-notice">TESTING mode cannot make the GitHub Pages source or static files private. Updated Firestore rules provide the database access restriction; do not treat the browser notice alone as a security boundary.</div><div class="form-actions"><button class="button" type="submit">Save website mode</button></div></form></section>`;
}

function deliveryZoneSettingsRow(zone = {}) {
  const id = zone.id || crypto.randomUUID();
  const link = state.deliveryPaymentLinks.find(item => item.id === id)?.wavePaymentUrl || "";
  return `<div class="delivery-zone-row" data-delivery-zone-row><input type="hidden" data-delivery-zone-id value="${escapeHtml(id)}"><label class="form-field">Location name<input class="field" data-delivery-zone-name maxlength="120" value="${escapeHtml(zone.name || "")}" placeholder="e.g. Banjul"></label><label class="form-field">Delivery fee (GMD)<input class="field" data-delivery-zone-fee type="number" min="0" step="0.01" value="${zone.fee ?? ""}" placeholder="0.00"></label><label class="form-field full">Delivery Wave payment link<input class="field" data-delivery-zone-wave type="url" inputmode="url" value="${escapeHtml(link)}" placeholder="https://..."><small>Set this fixed Wave link to the delivery fee shown above.</small></label><button class="table-action" type="button" data-action="remove-delivery-zone">Remove location</button></div>`;
}

function promotionalBannerSettings(banner, index) {
  return `<section class="promo-settings-card"><div class="promo-settings-heading"><h3>Banner ${index + 1}</h3><label><input type="checkbox" name="banner${index}Enabled" ${banner.enabled ? "checked" : ""}> Show on storefront</label></div><div class="form-grid"><label class="form-field">Eyebrow<input class="field" name="banner${index}Eyebrow" value="${escapeHtml(banner.eyebrow || "")}"></label><label class="form-field">Title<input class="field" name="banner${index}Title" value="${escapeHtml(banner.title || "")}"></label><label class="form-field full">Text<textarea class="textarea" name="banner${index}Body">${escapeHtml(banner.body || "")}</textarea></label><label class="form-field">Link (optional)<input class="field" name="banner${index}Link" value="${escapeHtml(banner.link || "")}" placeholder="#shop or https://..."></label><label class="form-field">Button label<input class="field" name="banner${index}Cta" value="${escapeHtml(banner.cta || "")}"></label></div></section>`;
}

function openOrderAmendmentForm(order) {
  const changes = order.activeAmendment?.changes || {};
  const value = field => escapeHtml(changes[field] ?? order[field] ?? "");
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="amend-order-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">${escapeHtml(order.orderNumber || order.id)}</p><h2 id="amend-order-title">Amend customer details</h2></div><button class="close-button" data-action="close-overlay">×</button></div>
    <p class="modal-footnote">Product lines, prices, totals, payment status, and the original paid order are protected. Every approved change is recorded in the amendment history.</p>
    <form id="amend-order-form" data-order-id="${escapeHtml(order.id)}"><div class="form-grid">
      <label class="form-field">Customer name<input class="field" name="customerName" value="${value("customerName")}" required></label>
      <label class="form-field">Customer email<input class="field" type="email" name="customerEmail" value="${value("customerEmail")}" required></label>
      ${gambianPhoneInput({ name: "customerPhone", label: "Customer phone (The Gambia)", value: value("customerPhone"), full: true })}
      <label class="form-field full">Delivery address<input class="field" name="deliveryAddress" value="${value("deliveryAddress")}"></label>
      <label class="form-field full">Customer note<textarea class="textarea" name="customerNote">${value("customerNote")}</textarea></label>
      <label class="form-field full">Reason for amendment<textarea class="textarea" name="reason" minlength="5" maxlength="500" required></textarea></label>
    </div><div class="form-actions"><button class="button" type="submit">Approve amendment</button></div></form>
  </section></div>`;
}

function renderAdminLoading(tab) {
  const labels = {
    overview: "dashboard data",
    products: "products",
    inventory: "inventory",
    categories: "categories",
    trending: "trending products",
    homepage: "homepage settings",
    "website-mode": "website mode",
    customers: "customer summaries",
    requests: "order requests",
    orders: "orders",
    preorders: "pre-order requests",
    drivers: "drivers and deliveries",
    notifications: "announcements",
    settings: "store settings",
    delivery: "delivery settings"
  };
  const rows = Array.from({ length: 5 }, () => `<div class="skeleton-admin-row">${Array.from({ length: 6 }, () => `<span class="skeleton-admin-cell skeleton-shimmer"></span>`).join("")}</div>`).join("");
  const content = tab === "overview"
    ? `<div class="skeleton-admin-stats">${Array.from({ length: 8 }, () => `<div class="skeleton-admin-stat skeleton-shimmer"></div>`).join("")}</div>${productSkeletonCards(4)}`
    : tab === "settings" || tab === "delivery"
      ? `<div class="skeleton-admin-form">${Array.from({ length: 8 }, () => `<span class="skeleton-admin-field skeleton-shimmer"></span>`).join("")}</div>`
      : `<div class="skeleton-admin-table">${rows}</div>`;
  return `<section class="admin-loading-state" role="status" aria-label="Loading ${labels[tab]}" aria-busy="true"><div class="admin-toolbar"><h2>Loading ${labels[tab]}</h2><span class="loader" aria-hidden="true"></span></div>${content}</section>`;
}

function renderAdminCategories() {
  const categories = sortCategories(state.adminCategories.filter(category => !isRemovedPresetCategory(category)));
  if (!categories.some(category => category.id === state.adminCategorySelection)) {
    state.adminCategorySelection = categories[0]?.id || "";
  }
  const selectedCategory = categories.find(category => category.id === state.adminCategorySelection);
  const categoryProducts = selectedCategory
    ? state.adminProducts.filter(product => product.categoryId === selectedCategory.id)
    : [];
  const rows = categories.map(category => {
    const productCount = state.adminProducts.filter(product => product.categoryId === category.id).length;
    return `<tr>
      <td><strong>${escapeHtml(category.name)}</strong></td>
      <td>${productCount}</td>
      <td>${category.availability === "COMING SOON" ? `<span class="category-coming-soon">Coming soon</span>` : category.active === false ? "Inactive" : "Active"}</td>
      <td><div class="table-actions">
        <button class="table-action" type="button" data-select-category="${escapeHtml(category.id)}">Select</button>
        <button class="table-action" type="button" data-edit-category="${escapeHtml(category.id)}">Edit</button>
        <button class="table-action" type="button" data-remove-category="${escapeHtml(category.id)}">Delete</button>
      </div></td>
    </tr>`;
  }).join("");
  return `<div class="admin-toolbar"><div><h2>Store categories</h2><p class="modal-footnote">Manage the categories shown to customers and the products assigned to them.</p></div><div class="admin-toolbar-actions">
      <button class="button button-small" type="button" data-action="new-category">+ Add Category</button>
    </div></div>
    <div class="category-manager-grid">
      <section class="analytics-panel category-manager-list"><h3>All categories</h3>
        ${categories.length ? `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Category</th><th>Products</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state"><p>No categories yet. Add a category to get started.</p></div>`}
      </section>
      <section class="analytics-panel category-products-panel"><h3>Products by category</h3>
        ${categories.length ? `<label class="form-field">Select a category<select class="select" data-admin-category-select>${categories.map(category => `<option value="${escapeHtml(category.id)}" ${selectedCategory?.id === category.id ? "selected" : ""}>${escapeHtml(category.name)}</option>`).join("")}</select></label>
          <div class="admin-toolbar"><h4>${escapeHtml(selectedCategory?.name || "Selected category")}</h4><button class="button button-outline button-small" type="button" data-action="new-product" data-category-id="${escapeHtml(selectedCategory?.id || "")}" ${selectedCategory ? "" : "disabled"}>Add product to category</button></div>
          ${categoryProducts.length ? adminTableProducts(categoryProducts) : `<div class="empty-state"><p>No products are assigned to this category yet.</p></div>`}`
          : `<div class="empty-state"><p>Create or initialize a category to manage its products.</p></div>`}
      </section>
    </div>`;
}

function renderAdminTab() {
  document.querySelectorAll("[data-admin-tab]").forEach(button => {
    const active = button.dataset.adminTab === state.adminTab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  const root = document.querySelector("#admin-content");
  if (!root) return;
  if (!state.auth.isAdmin) {
    root.innerHTML = `<div class="empty-state"><h2>Administrator access required.</h2><p>This account does not have verified administrator permissions. Ask a project owner to authorize its UID in Firestore.</p></div>`;
    return;
  }
  const dependencies = {
    overview: ["products", "productPaymentLinks", "orders", "categories", "customers"],
    products: ["products", "productPaymentLinks"],
    inventory: ["products", "productPaymentLinks"],
    categories: ["categories", "products"],
    trending: ["products", "settings"],
    homepage: ["settings"],
    "website-mode": ["settings"],
    requests: ["orderRequests", "products"],
    orders: ["orders"],
    preorders: ["preorders"],
    drivers: ["orders", "deliveries", "deliveryAgents"],
    notifications: ["announcements"],
    settings: ["settings"],
    delivery: ["settings", "deliveryPaymentLinks"]
  }[state.adminTab] || [];
  if (dependencies.some(name => !state.adminLoads[name])) {
    root.innerHTML = renderAdminLoading(state.adminTab);
    return;
  }
  const failed = dependencies.map(name => state.adminErrors[name]).filter(Boolean);
  if (failed.length) {
    root.innerHTML = `<div class="empty-state" role="alert"><h2>We couldn't load ${escapeHtml(state.adminTab)}.</h2><p>${escapeHtml(failed[0])}</p><button class="button button-outline" data-action="retry-admin">Try again</button></div>`;
    return;
  }
  const products = state.adminProducts;
  const orders = state.orders;
  const stock = products.reduce((sum, item) => sum + stockTotal(item), 0);
  if (state.adminTab === "overview") {
    root.innerHTML = renderAnalyticsOverview(products, orders);
    return;
  }
  if (state.adminTab === "products") {
    const legacyLinkCount = products.filter(product => Boolean(product.legacyWavePaymentUrl)).length;
    const unmigratedCount = products.filter(product => product.needsWaveLinkMigration).length;
    const waveConflictCount = state.productPaymentLinks.filter(link => link.migrationStatus === "needs_review").length;
    root.innerHTML = `<div class="admin-toolbar"><h2>Product catalogue</h2><button class="button button-small" data-action="new-product">Add product</button></div>
      <div class="admin-config-notice">${unmigratedCount
        ? `${legacyLinkCount} legacy payment link${legacyLinkCount === 1 ? "" : "s"} and ${unmigratedCount} product record${unmigratedCount === 1 ? "" : "s"} need privacy migration. Download and save a complete server-read backup before migration. Each private copy is verified before its public field is cleared.`
        : "Product payment links are stored separately. Verified customers can retrieve a known product link for checkout; only administrators can list or manage the links."}
        <div class="form-actions"><button class="button button-outline button-small" data-action="export-wave-backup">Download Wave-link backup</button>
        ${unmigratedCount ? `<button class="button button-small" data-action="migrate-wave-links">Back up & secure legacy links (${unmigratedCount} products)</button>` : ""}</div>
        ${waveConflictCount ? `<p role="alert">${waveConflictCount} product${waveConflictCount === 1 ? " has" : "s have"} two different links. Both are now private; review each product and confirm which one to use before accepting new requests.</p>` : ""}
      </div>
      ${products.length ? adminTableProducts(products) : `<div class="empty-state"><h3>No products yet.</h3><p>Create your first real product listing here.</p><button class="button" data-action="new-product">Add product</button></div>`}`;
    return;
  }
  if (state.adminTab === "inventory") {
    root.innerHTML = `<div class="admin-toolbar"><h2>Inventory by size and colour</h2></div><div class="table-wrap"><table class="admin-table"><thead><tr><th>Product</th><th>Price</th><th>Size</th><th>Colour</th><th>Stock</th><th>Stock status</th><th></th></tr></thead><tbody>${products.flatMap(product => (product.variants || []).map(variant => `<tr><td>${escapeHtml(product.name)}</td><td>${money(product.price)}</td><td>${escapeHtml(variant.size)}</td><td>${escapeHtml(variant.color)}</td><td><input class="field stock-input" type="number" min="0" value="${Number(variant.stock) || 0}" data-stock-product="${escapeHtml(product.id)}" data-stock-variant="${escapeHtml(variant.id)}" style="max-width:85px;min-height:34px"></td><td>${variant.stock > 0 ? variant.stock <= 5 ? "Low stock" : "Available" : "Sold out"}</td><td><button class="table-action" data-save-stock="${escapeHtml(product.id)}" data-variant="${escapeHtml(variant.id)}">Save</button></td></tr>`)).join("")}</tbody></table></div><p class="modal-footnote">Stock updates are written to Firestore and immediately propagated through the live catalogue listener.</p>`;
    return;
  }
  if (state.adminTab === "categories") {
    root.innerHTML = renderAdminCategories();
    return;
  }
  if (state.adminTab === "trending") {
    root.innerHTML = renderTrendingAdmin();
    return;
  }
  if (state.adminTab === "homepage") {
    root.innerHTML = renderHomepageCustomization();
    return;
  }
  if (state.adminTab === "website-mode") {
    root.innerHTML = renderWebsiteModeSettings();
    return;
  }
  if (state.adminTab === "requests") {
    const requests = [...state.orderRequests].sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
    root.innerHTML = `<div class="admin-toolbar"><div><h2>Customer order requests</h2><p class="modal-footnote">Requests do not reserve stock or require payment. Recheck live product details before acceptance.</p></div></div>${requests.length ? `<div class="request-admin-list">${requests.map(adminOrderRequestCard).join("")}</div>` : `<div class="empty-state"><p>Customer requests will appear here.</p></div>`}`;
    return;
  }
  if (state.adminTab === "orders") {
    const activeOrders = orders.filter(order => !order.archivedAt);
    const archivedOrders = orders.filter(order => Boolean(order.archivedAt));
    const visibleOrders = state.adminOrderView === "archived" ? archivedOrders : activeOrders;
    const rows = [...visibleOrders].sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)).map(order => {
      const pickup = order.deliveryRequired === false || order.deliveryMethod === "Pickup";
      const amendments = order.activeAmendment?.changes || {};
      const customerName = amendments.customerName ?? order.customerName ?? order.customer?.name ?? "";
      const customerEmail = amendments.customerEmail ?? order.customerEmail ?? order.customer?.email ?? "";
      const customerPhone = amendments.customerPhone ?? order.customerPhone ?? order.customer?.phone ?? "";
      const address = amendments.deliveryAddress ?? order.deliveryAddress ?? order.customer?.address ?? "";
      const fulfilment = pickup ? "Pickup" : `Delivery${order.deliveryZone ? ` · ${escapeHtml(order.deliveryZone)}` : ""}<br>${escapeHtml(address)}`;
      const items = (order.products || order.items || []).map(item => `<span class="admin-order-item">${item.imagePath ? renderImage(imageUrl(item.imagePath), item.productName || item.name, "order-item-image") : ""}<span>${escapeHtml(item.productName || item.name)} · ${escapeHtml(item.selectedSize || item.size)}/${escapeHtml(item.selectedColor || item.color)} × ${item.quantity} @ ${money(item.productPrice ?? item.price)}</span></span>`).join("");
      const deliveryRecord = state.adminDeliveries.find(item => item.orderId === order.id);
      const history = (order.amendmentHistory || []).map(entry => `<li>${escapeHtml(entry.createdAt || "")}: ${escapeHtml(entry.reason)} (${escapeHtml(Object.keys(entry.changes || {}).join(", "))})</li>`).join("");
      const reconciliation = order.paymentReconciliationRequired ? `<br><strong>Payment requires refund review</strong>` : "";
      const manualPaymentAction = order.paymentStatus !== "Paid" && order.status !== "Cancelled" && order.status !== "Completed"
        ? `<br><button class="table-action" data-action="confirm-manual-payment" data-order-id="${escapeHtml(order.id)}">Confirm payment received</button><button class="table-action" data-action="reject-manual-payment" data-order-id="${escapeHtml(order.id)}">Reject / cancel unpaid order</button>`
        : "";
      const statuses = [...new Set(["Awaiting payment", "Preparing", "Ready", "Completed", "Cancelled", ...(order.status === "Payment confirmed" ? ["Payment confirmed"] : []), order.status].filter(Boolean))];
      const driverControl = order.deliveryRequired === true && order.paymentStatus === "Paid"
        ? `<strong>${escapeHtml(deliveryRecord?.status || "Not assigned")}</strong><br><select class="select" data-driver-select="${escapeHtml(order.id)}"><option value="">Choose driver</option>${state.deliveryAgents.filter(agent => agent.active).map(agent => `<option value="${escapeHtml(agent.uid)}" ${agent.uid === deliveryRecord?.driverUid ? "selected" : ""}>${escapeHtml(agent.fullName)}</option>`).join("")}</select><button class="table-action" data-action="assign-driver" data-order-id="${escapeHtml(order.id)}">${deliveryRecord ? "Assign / reassign" : "Assign driver"}</button>`
        : order.deliveryRequired === true ? "Available after payment is manually confirmed." : "Pickup";
      return `<tr><td>${escapeHtml(order.orderNumber || order.orderId || order.id)}<br><button class="table-action" data-action="amend-order" data-order-id="${escapeHtml(order.id)}">Amend customer details</button><button class="table-action" data-action="archive-order" data-order-id="${escapeHtml(order.id)}" data-archived="${Boolean(order.archivedAt)}">${order.archivedAt ? "Restore from archive" : "Archive order"}</button>${history ? `<details><summary>Amendment history (${order.amendmentHistory.length})</summary><ul>${history}</ul></details>` : ""}</td><td>${escapeHtml(customerName)}<br>${escapeHtml(customerEmail)}<br>${escapeHtml(customerPhone)}</td><td>${fulfilment}</td><td>${items}</td><td>${money(order.subtotal)} / ${order.deliveryFee == null ? "To be set" : money(order.deliveryFee)} / ${order.total == null ? "To be confirmed" : money(order.total)}</td><td>${escapeHtml(order.paymentMethod || "")}<br>${escapeHtml(order.paymentStatus || "Pending")}${order.paymentInstructions ? `<br>${escapeHtml(order.paymentInstructions)}` : ""}${reconciliation}${manualPaymentAction}</td><td>${escapeHtml(timestampDate(order.createdAt).toLocaleString())}</td><td><select class="select order-status" data-order-status="${escapeHtml(order.id)}">${statuses.map(value => `<option value="${escapeHtml(value)}" ${order.status === value ? "selected" : ""}>${escapeHtml(value)}</option>`).join("")}</select></td><td>${driverControl}</td></tr>`;
    }).join("");
    root.innerHTML = `<div class="admin-toolbar"><h2>Accepted orders</h2><div class="admin-toolbar-actions"><button class="button ${state.adminOrderView === "active" ? "" : "button-outline"} button-small" data-action="order-archive-view" data-view="active">Active (${activeOrders.length})</button><button class="button ${state.adminOrderView === "archived" ? "" : "button-outline"} button-small" data-action="order-archive-view" data-view="archived">Archived (${archivedOrders.length})</button></div></div>${orders.length ? `<div class="admin-config-notice">Archive completed orders from the active list without deleting customer history, payment details, delivery records, or amendment history. Archived orders can be restored. Payment remains manually confirmed by an administrator.</div>${visibleOrders.length ? `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Order</th><th>Customer / contact</th><th>Fulfilment</th><th>Items</th><th>Subtotal / fee / total</th><th>Payment</th><th>Created</th><th>Status</th><th>Delivery driver</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state"><p>${state.adminOrderView === "archived" ? "No archived orders." : "No active orders."}</p></div>`}` : `<div class="empty-state"><p>Accepted orders will appear here.</p></div>`}`;
    return;
  }
  if (state.adminTab === "preorders") {
    root.innerHTML = `<div class="admin-toolbar"><h2>Legacy pre-order records</h2><p class="modal-footnote">New pre-order requests use the Requests and Accepted orders tabs.</p></div>${state.preorders.length ? `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Request</th><th>Customer / contact</th><th>Product / variant</th><th>Qty</th><th>Total</th><th>Arrival</th><th>Status</th></tr></thead><tbody>${state.preorders.map(order => `<tr><td>${escapeHtml(order.requestNumber || order.id)}</td><td>${escapeHtml(order.customer?.name || "")}<br>${escapeHtml(order.customer?.email || "")}<br>${escapeHtml(order.customer?.phone || "")}<br>${order.customer?.deliveryRequired === false ? "Pickup" : `Delivery${order.customer?.deliveryZone ? ` · ${escapeHtml(order.customer.deliveryZone)}` : ""}${order.customer?.address ? `<br>${escapeHtml(order.customer.address)}` : ""}`}</td><td>${escapeHtml(order.productName)} · ${escapeHtml(order.size)} / ${escapeHtml(order.color)}</td><td>${order.quantity}</td><td>${money(order.total)}</td><td>${escapeHtml(order.expectedArrival || "Not set")}</td><td><select class="select preorder-status" data-preorder-status="${escapeHtml(order.id)}">${["Pending", "Confirmed", "Processing", "Ready for Delivery", "Delivered", "Cancelled"].map(value => `<option value="${escapeHtml(value)}" ${order.status === value ? "selected" : ""}>${escapeHtml(value)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><p>No legacy pre-order records.</p></div>`}`;
    return;
  }
  if (state.adminTab === "drivers") {
    const agents = [...state.deliveryAgents].sort((a, b) => String(a.fullName || "").localeCompare(String(b.fullName || "")));
    const assignments = [...state.adminDeliveries].sort((a, b) => timestampMillis(b.assignedAt) - timestampMillis(a.assignedAt));
    const assignmentCards = assignments.map(delivery => {
      const products = (delivery.products || []).map(item => `${item.productName} · ${item.size}/${item.color} × ${item.quantity}`).join("\n");
      const message = [
        `Two Twenty delivery · ${delivery.orderReference}`,
        `Customer: ${delivery.customerName}`,
        `Phone: ${delivery.customerPhone}`,
        `Products: ${products}`,
        `Address: ${delivery.deliveryAddress}`,
        delivery.deliveryZone ? `Area: ${delivery.deliveryZone}` : "",
        delivery.deliveryInstructions ? `Instructions: ${delivery.deliveryInstructions}` : "",
        "Payment has been manually confirmed; no amount is due for collection."
      ].filter(Boolean).join("\n");
      const digits = String(delivery.driverWhatsAppNumber || "").replace(/\D/g, "");
      const whatsapp = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : "";
      return `<article class="request-admin-card"><div class="request-admin-heading"><div><p class="section-kicker">${escapeHtml(delivery.orderReference)}</p><h3>${escapeHtml(delivery.customerName)} · ${escapeHtml(delivery.status)}</h3></div><strong>${escapeHtml(delivery.driverName)}</strong></div><p>${escapeHtml(delivery.customerPhone)}<br>${escapeHtml(delivery.deliveryAddress)}${delivery.deliveryZone ? ` · ${escapeHtml(delivery.deliveryZone)}` : ""}<br>${escapeHtml(products).replace(/\n/g, "<br>")}</p>${delivery.deliveryInstructions ? `<p class="modal-footnote">Instructions: ${escapeHtml(delivery.deliveryInstructions)}</p>` : ""}${whatsapp ? `<a class="button button-outline button-small" href="${escapeHtml(whatsapp)}" target="_blank" rel="noopener noreferrer">Review WhatsApp message ↗</a>` : `<p class="modal-footnote">Driver WhatsApp number is not configured.</p>`}</article>`;
    }).join("");
    root.innerHTML = `<div class="admin-toolbar"><div><h2>Delivery drivers</h2><p class="modal-footnote">Drivers must register and sign in first. Add their Firebase Auth UID and contact details here; only assigned drivers can read delivery records.</p></div></div><form id="driver-form" class="settings-form"><div class="form-grid"><label class="form-field">Driver Firebase Auth UID<input class="field" name="uid" required maxlength="128"></label><label class="form-field">Driver name<input class="field" name="name" required maxlength="120"></label>${gambianPhoneInput({ name: "whatsappNumber", label: "WhatsApp number (The Gambia)", required: true })}<label class="form-field"><span><input type="checkbox" name="active" checked> Active driver</span></label></div><div class="form-actions"><button class="button" type="submit">Save driver</button></div></form><div class="table-wrap"><table class="admin-table"><thead><tr><th>Driver</th><th>Auth UID</th><th>WhatsApp</th><th>Access</th></tr></thead><tbody>${agents.map(agent => `<tr><td>${escapeHtml(agent.fullName || "")}</td><td><code>${escapeHtml(agent.uid || agent.id)}</code></td><td>${escapeHtml(agent.whatsappNumber || "")}</td><td>${agent.active ? "Active" : "Inactive"}</td></tr>`).join("") || `<tr><td colspan="4">No driver accounts configured.</td></tr>`}</tbody></table></div><div class="admin-toolbar"><h2>Assigned deliveries</h2></div><div class="request-admin-list">${assignmentCards || `<div class="empty-state"><p>No deliveries have been assigned yet.</p></div>`}</div>`;
    return;
  }
  if (state.adminTab === "notifications") {
    const announcements = [...state.announcements].sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
    root.innerHTML = `<div class="admin-toolbar"><div><h2>Notification management</h2><p class="modal-footnote">Publish an in-app announcement for all registered accounts. A background push is queued for customers with notifications enabled on a device.</p></div></div><form id="announcement-form" class="settings-form"><div class="form-grid"><label class="form-field full">Title<input class="field" name="title" maxlength="120" required></label><label class="form-field">Type<select class="select" name="type"><option value="general">General</option><option value="promotion">Promotion</option><option value="important">Important</option></select></label><label class="form-field full">Message<textarea class="textarea" name="message" maxlength="2000" required></textarea></label><label class="form-field">Action button (optional)<input class="field" name="actionLabel" maxlength="50" placeholder="Explore now"></label><label class="form-field">Destination (optional)<input class="field" name="actionUrl" maxlength="500" placeholder="#shop or https://..."></label></div><div class="notification-preview"><p class="section-kicker">Preview</p><h3 data-preview-title>Announcement title</h3><p data-preview-message>Write a message to preview it here.</p><span data-preview-action></span></div><div class="form-actions"><button class="button" type="submit">Publish to all users</button></div></form><div class="admin-toolbar"><h2>Published announcements</h2></div><div class="request-admin-list">${announcements.map(item => `<article class="request-admin-card"><div class="request-admin-heading"><h3>${escapeHtml(item.title)}</h3><span class="status-pill">${escapeHtml(item.type || "general")}</span></div><p>${escapeHtml(item.message)}</p><small>${escapeHtml(timestampDate(item.createdAt).toLocaleString())}</small></article>`).join("") || `<div class="empty-state"><p>No announcements have been published.</p></div>`}</div>`;
    return;
  }
  if (state.adminTab === "delivery") {
    const delivery = state.settings.store?.deliverySettings || {};
    const zones = Array.isArray(delivery.zones) ? delivery.zones : [];
    const savedNumber = String(delivery.deliveryWhatsAppNumber || "");
    root.innerHTML = `<div class="admin-toolbar"><h2>Delivery Settings</h2></div>
      <form id="delivery-settings-form" class="settings-form">
        <section class="settings-section">
          <div class="settings-section-heading"><div><h3>Store delivery WhatsApp contact</h3><p>This is the public store contact. Assigned driver contact is shown to a customer only after the driver accepts their paid delivery.</p></div></div>
          <p class="delivery-current-number"><strong>Currently saved:</strong> ${savedNumber ? escapeHtml(savedNumber) : "No number saved yet"}</p>
          ${gambianPhoneInput({ name: "deliveryWhatsAppNumber", label: "Delivery WhatsApp number (The Gambia)", value: savedNumber, required: true })}
          <p class="modal-footnote">The +220 country code is fixed. Choose the SIM network, then enter its five-digit subscriber number.</p>
        </section>
        <section class="settings-section">
          <div class="settings-section-heading"><div><h3>Gambia delivery locations and fees</h3><p>Customers select a location at checkout. Its fee and separate Wave link are used for that delivery.</p></div></div>
          <div class="form-grid">
            <label class="form-field">Default delivery fee (GMD, optional)<input class="field" type="number" min="0" step="0.01" name="deliveryFee" value="${delivery.deliveryFee ?? ""}"></label>
            <label class="form-field full">Delivery instructions<textarea class="textarea" name="deliveryInstructions">${escapeHtml(delivery.instructions || "")}</textarea></label>
            <p class="form-field full modal-footnote">Drivers receive assignments in their authenticated dashboard. Payment confirmation remains admin-only.</p>
          </div>
          <div id="delivery-zone-list">${zones.map(deliveryZoneSettingsRow).join("")}</div>
          <button class="button button-outline button-small" type="button" data-action="add-delivery-zone">Create Delivery Location</button>
          <p class="modal-footnote">Each location requires a name, fee, and fixed Wave link configured for that fee. Delivery links are stored separately from public store settings. The team manually verifies each product and location payment. Collection is always free.</p>
        </section>
        <div class="form-actions"><button class="button" type="submit">Save Changes</button></div>
      </form>`;
    return;
  }
  if (state.adminTab === "settings") {
    const settings = state.settings.store || {};
    const homepage = settings.homepage || {};
    const social = settings.socialLinks || {};
    const legacyBanner = {
      enabled: homepage.bannerEnabled,
      eyebrow: homepage.bannerEyebrow,
      title: homepage.bannerTitle,
      body: homepage.bannerBody,
      link: homepage.bannerLink,
      cta: homepage.bannerCta
    };
    const savedBanners = Array.isArray(homepage.banners) ? homepage.banners : [legacyBanner];
    const banners = Array.from({ length: 3 }, (_, index) => savedBanners[index] || {});
    root.innerHTML = `<div class="admin-toolbar"><h2>Store settings</h2></div>
      <form id="settings-form" class="settings-form">
        <div class="form-grid">
          <label class="form-field">Store name<input class="field" name="storeName" required value="${escapeHtml(settings.storeName || "Two Twenty")}"></label>
          <label class="form-field">Slogan<input class="field" name="slogan" required value="${escapeHtml(settings.slogan || "DIALED IN.")}"></label>
          <label class="form-field">Currency<input class="field" name="currency" required value="${escapeHtml(settings.currency || "GMD")}"></label>
          <label class="form-field">Country<input class="field" name="country" required value="${escapeHtml(settings.country || "The Gambia")}"></label>
          ${gambianPhoneInput({ name: "whatsappNumber", label: "WhatsApp contact number (optional, The Gambia)", value: settings.whatsappNumber || "", full: true })}
          <label class="form-field full">WhatsApp account link (HTTPS)<input class="field" name="whatsappUrl" type="url" placeholder="https://wa.me/..." value="${escapeHtml(social.whatsappUrl || "")}"></label>
          <label class="form-field full">TikTok account link (HTTPS)<input class="field" name="tiktokUrl" type="url" placeholder="https://www.tiktok.com/..." value="${escapeHtml(social.tiktokUrl || "")}"></label>
          <label class="form-field full">Announcement bar text<input class="field" name="announcement" value="${escapeHtml(homepage.announcement || "")}" placeholder="220 — THE GAMBIA, DIALED IN."></label>
          <div class="form-field full"><span class="choice-label">Payment workflow</span><p class="modal-footnote">Checkout uses the product's fixed Wave link once per unit and, for delivery, the selected location's fixed Wave link once. Links are opened separately. An administrator manually checks each receipt; opening a link does not confirm payment.</p></div>
        </div>
        <section class="settings-section">
          <div class="settings-section-heading"><div><h3>Homepage promotional banners</h3><p>Manage the existing banner and two additional banners from here.</p></div></div>
          <div class="promo-settings-grid">${banners.map((banner, index) => promotionalBannerSettings(banner, index)).join("")}</div>
        </section>
        <div class="form-actions"><button class="button" type="submit">Save settings</button></div>
      </form>`;
  }
}

function openProductForm(product = null, defaultCategoryId = "") {
  state.imageObjectUrls.forEach(URL.revokeObjectURL);
  state.imageObjectUrls = [];
  const p = product || { name: "", description: "", price: "", categoryId: defaultCategoryId, storeSection: "", images: [], variants: [], details: "", wavePaymentUrl: "", featured: false, newArrival: false, comingSoon: false, active: true, preorderEnabled: false, preorderLimit: 0, expectedArrival: "" };
  const variantsHtml = (p.variants.length ? p.variants : [{ id: crypto.randomUUID(), size: "", color: "", stock: 0 }]).map(variant => `<div class="variant-editor" data-variant-row><input class="field variant-size" placeholder="Size" value="${escapeHtml(variant.size)}" required><input class="field variant-color" placeholder="Colour" value="${escapeHtml(variant.color)}" required><input class="field variant-stock" type="number" min="0" placeholder="Stock" value="${Number(variant.stock) || 0}" required><button class="table-action" type="button" data-action="remove-variant" aria-label="Remove variant">×</button><input type="hidden" class="variant-id" value="${escapeHtml(variant.id || crypto.randomUUID())}"></div>`).join("");
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="product-form-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">Catalogue management</p><h2 id="product-form-title">${product ? "Edit product" : "Add a product"}</h2></div><button class="close-button" data-action="close-overlay">×</button></div>
    <form id="product-form" data-product-id="${escapeHtml(p.id || "")}"><div class="form-grid">
      <label class="form-field">Product name<input class="field" name="name" required value="${escapeHtml(p.name)}"></label><label class="form-field">Price (GMD)<input class="field" name="price" type="number" min="0" step="0.01" required value="${escapeHtml(p.price)}"></label>
      <label class="form-field">Catalogue<select class="select" name="storeSection"><option value="" ${!["men", "women"].includes(p.storeSection) ? "selected" : ""}>Unassigned</option><option value="men" ${p.storeSection === "men" ? "selected" : ""}>Men catalogue</option><option value="women" ${p.storeSection === "women" ? "selected" : ""}>Women catalogue</option></select><small>Choose which catalogue displays this product. Product categories are managed separately.</small></label>
      <label class="form-field">Category<select class="select" name="categoryId"><option value="">Uncategorised</option>${categoryOptionGroups(state.adminCategories, p.categoryId, true)}</select></label><label class="form-field">SKU (optional)<input class="field" name="sku" value="${escapeHtml(p.sku || "")}"></label>
      <label class="form-field full">Description<textarea class="textarea" name="description">${escapeHtml(p.description || "")}</textarea></label>
      <label class="form-field full">Additional details<textarea class="textarea" name="details">${escapeHtml(p.details || "")}</textarea></label>
      <label class="form-field">Product Wave Payment Link (optional)<input class="field" name="wavePaymentUrl" type="url" inputmode="url" placeholder="https://..." value="${escapeHtml(p.wavePaymentUrl || "")}"><small>Use the exact HTTPS Wave link configured for one unit at this product's current price. Checkout opens this link once per unit; the site does not change its amount.</small></label>
      ${p.wavePaymentConflict ? `<div class="form-field full admin-config-notice"><strong>Multiple Wave links were preserved privately for this product.</strong><p>The link above is the current admin-only link. New requests cannot be accepted until you review the choice. The alternatives are also preserved:</p>${p.preservedWavePaymentUrls.map((link, index) => `<p><a href="${escapeHtml(secureWavePaymentLink(link))}" target="_blank" rel="noopener noreferrer">${escapeHtml(link)}</a> <button class="button button-outline button-small" type="button" data-action="use-legacy-wave-link" data-wave-link="${escapeHtml(link)}">Use this link</button></p>`).join("")}<label class="form-field"><span><input type="checkbox" name="resolveWavePaymentConflict" required> I reviewed the links; use the link in the field above for future accepted orders. Other links remain preserved privately.</span></label></div>` : ""}
      <div class="form-field full"><span>Product images — enter paths to images committed to the website repository (e.g. assets/products/black-tshirt.jpg)</span><div id="product-images">${(p.images || []).map(image => `<div class="image-path-row" style="display:flex;gap:6px;margin:6px 0"><input class="field image-path" value="${escapeHtml(image)}" placeholder="assets/products/image.jpg"><button class="table-action" type="button" data-action="remove-image">Remove</button></div>`).join("")}</div><div class="form-actions"><button class="button button-outline button-small" type="button" data-action="add-image-path">Add image path</button></div><div class="file-preview" id="image-previews"></div></div>
      <div class="form-field full"><span>Size / colour stock variants</span><div id="variant-list">${variantsHtml}</div><button class="button button-outline button-small" type="button" data-action="add-variant">Add size and colour</button></div>
      <label class="form-field"><span><input type="checkbox" name="featured" ${p.featured ? "checked" : ""}> Featured product</span></label><label class="form-field"><span><input type="checkbox" name="newArrival" ${p.newArrival ? "checked" : ""}> New arrival</span></label><label class="form-field"><span><input type="checkbox" name="comingSoon" ${p.comingSoon ? "checked" : ""}> Coming soon (do not allow ordering)</span></label><label class="form-field"><span><input type="checkbox" name="active" ${p.active === false ? "" : "checked"}> Active and visible in storefront</span></label><label class="form-field"><span><input type="checkbox" name="preorderEnabled" ${p.preorderEnabled ? "checked" : ""}> Enable pre-orders</span></label>
      <label class="form-field">Pre-order quantity limit<input class="field" name="preorderLimit" type="number" min="0" value="${Number(p.preorderLimit) || 0}"></label><label class="form-field">Expected arrival date<input class="field" name="expectedArrival" type="date" value="${escapeHtml(p.expectedArrival || "")}"></label>
    </div><div class="form-actions"><button class="button" type="submit">${product ? "Save changes" : "Create product"}</button><button class="button button-outline" type="button" data-action="close-overlay">Cancel</button></div></form>
  </section></div>`;
  (p.images || []).forEach(image => addImagePreview(imageUrl(image)));
}

function addImagePreview(src, objectUrl = false) {
  const root = document.querySelector("#image-previews");
  if (!root || !src) return;
  const img = document.createElement("img");
  img.className = "async-image";
  img.src = objectUrl ? src : imageUrl(src);
  img.alt = "Product image preview";
  img.onload = () => img.classList.add("image-loaded");
  img.onerror = () => {
    img.classList.add("image-loaded");
    img.title = "Image could not be loaded. Check the path before saving.";
    img.style.opacity = ".35";
    if (!img.nextElementSibling?.classList.contains("preview-error")) {
      const error = document.createElement("span");
      error.className = "preview-error";
      error.textContent = "Image unavailable";
      img.after(error);
    }
  };
  root.append(img);
  if (objectUrl) state.imageObjectUrls.push(src);
}

function imageReferenceLoads(src) {
  return new Promise(resolve => {
    const image = new Image();
    const timer = window.setTimeout(() => resolve(false), 10000);
    image.onload = () => { window.clearTimeout(timer); resolve(true); };
    image.onerror = () => { window.clearTimeout(timer); resolve(false); };
    image.src = imageUrl(src);
  });
}

function homepageImageReferenceLoads(reference) {
  if (!reference) return Promise.resolve(true);
  return new Promise(resolve => {
    const image = new Image();
    const timer = window.setTimeout(() => resolve(false), 10000);
    image.onload = () => { window.clearTimeout(timer); resolve(true); };
    image.onerror = () => { window.clearTimeout(timer); resolve(false); };
    image.referrerPolicy = "no-referrer";
    image.src = homepageHeroUrl(reference);
  });
}

function openCategoryForm(category = null) {
  const nextDisplayOrder = Math.max(0, ...state.adminCategories.map(item => Number(item.displayOrder) || 0)) + 1;
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" data-stop>
    <div class="modal-title"><h2>${category ? "Edit category" : "Add category"}</h2><button class="close-button" data-action="close-overlay">×</button></div>
    <form id="category-form" data-category-id="${escapeHtml(category?.id || "")}">
      <label class="form-field">Category name<input class="field" name="name" required value="${escapeHtml(category?.name || "")}"></label>
      <label class="form-field" style="margin-top:12px">Availability<select class="select" name="availability"><option value="ACTIVE" ${(category?.availability || "ACTIVE") === "ACTIVE" ? "selected" : ""}>Active</option><option value="COMING SOON" ${category?.availability === "COMING SOON" ? "selected" : ""}>Coming soon</option></select></label>
      <label class="form-field" style="margin-top:12px">Repository image path (optional)<input class="field category-image" name="image" value="${escapeHtml(category?.image || "")}" placeholder="assets/products/category.jpg"></label>
      <div class="file-preview" id="category-image-preview">${category?.image ? renderImage(imageUrl(category.image), `${category.name} preview`) : ""}</div>
      <label class="form-field" style="margin-top:12px">Description (optional)<textarea class="textarea" name="description">${escapeHtml(category?.description || "")}</textarea></label>
      <label class="form-field" style="margin-top:12px">Display order<input class="field" type="number" step="1" name="displayOrder" value="${Number(category?.displayOrder ?? nextDisplayOrder)}"></label>
      <label class="form-field" style="margin-top:12px"><span><input type="checkbox" name="active" ${category?.active === false ? "" : "checked"}> Show this category in the shop</span></label>
      <div class="form-actions"><button class="button" type="submit">Save category</button></div>
    </form>
  </section></div>`;
}

function openCategoryRemovalForm(category) {
  const products = state.adminProducts.filter(product => product.categoryId === category.id);
  const destinations = sortCategories(state.adminCategories.filter(item => item.id !== category.id));
  overlay.innerHTML = `<div class="modal-backdrop" data-action="close-overlay"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="delete-category-title" data-stop>
    <div class="modal-title"><div><p class="section-kicker">Category management</p><h2 id="delete-category-title">Delete ${escapeHtml(category.name)}?</h2></div><button class="close-button" data-action="close-overlay">×</button></div>
    <form id="category-delete-form" data-category-id="${escapeHtml(category.id)}">
      <p class="modal-footnote">${products.length
        ? `${products.length} product${products.length === 1 ? " is" : "s are"} assigned to this category. Choose where to move them. Product details and stock will be preserved.`
        : "Choose where any products assigned before deletion should be moved. If none are assigned, this choice will have no effect."}</p>
      <label class="form-field">Move products to<select class="select" name="targetCategoryId"><option value="">Uncategorised</option>${destinations.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")}</select></label>
      <div class="form-actions"><button class="button button-danger" type="submit">Confirm delete</button><button class="button button-outline" type="button" data-action="close-overlay">Cancel</button></div>
    </form>
  </section></div>`;
}

function driverDashboard() {
  if (!state.auth.user || !state.auth.isDeliveryAgent) {
    app.innerHTML = `<section class="page-shell"><div class="empty-state"><p class="section-kicker">220 / Driver portal</p><h1>Driver access required.</h1><p>Sign in with an active driver account configured by the store administrator.</p><button class="button" data-action="account">Sign in</button></div></section>`;
    return;
  }
  const cards = [...state.driverDeliveries].sort((a, b) => timestampMillis(b.assignedAt) - timestampMillis(a.assignedAt)).map(delivery => {
    const products = (delivery.products || []).map(item => `<li>${escapeHtml(item.productName)} · ${escapeHtml(item.size)} / ${escapeHtml(item.color)} × ${item.quantity}</li>`).join("");
    const responseActions = delivery.status === "Driver Assigned"
      ? `<button class="button" data-action="driver-response" data-order-id="${escapeHtml(delivery.orderId)}" data-response="Driver Accepted">Accept delivery</button><button class="button button-outline" data-action="driver-response" data-order-id="${escapeHtml(delivery.orderId)}" data-response="Driver Declined">Decline</button>`
      : "";
    const next = delivery.status === "Driver Accepted" ? ["Preparing Order", "Out for Delivery"]
      : delivery.status === "Preparing Order" ? ["Out for Delivery"]
        : delivery.status === "Out for Delivery" ? ["Delivered"] : [];
    return `<article class="driver-delivery-card"><div class="request-admin-heading"><div><p class="section-kicker">${escapeHtml(delivery.orderReference)}</p><h2>${escapeHtml(delivery.status)}</h2></div><span class="status-pill">Assigned to you</span></div><p><strong>${escapeHtml(delivery.customerName)}</strong><br>${escapeHtml(delivery.customerPhone)}<br>${escapeHtml(delivery.deliveryAddress)}${delivery.deliveryZone ? ` · ${escapeHtml(delivery.deliveryZone)}` : ""}</p><ul>${products}</ul>${delivery.deliveryInstructions ? `<p class="modal-footnote">Instructions: ${escapeHtml(delivery.deliveryInstructions)}</p>` : ""}<div class="driver-actions">${responseActions}${next.map(status => `<button class="button ${status === "Delivered" ? "button-outline" : ""}" data-action="driver-progress" data-order-id="${escapeHtml(delivery.orderId)}" data-delivery-status="${escapeHtml(status)}">${escapeHtml(status)}</button>`).join("")}</div></article>`;
  }).join("");
  app.innerHTML = `<section class="admin-page"><div class="admin-header"><div><p class="section-kicker">Two Twenty / Delivery</p><h1>Driver dashboard</h1></div><button class="button button-outline" data-action="account">Account</button></div><div class="admin-config-notice">Only deliveries assigned to this authenticated driver are shown. Payment status, prices, inventory and admin controls are not available here.</div><div class="driver-delivery-list">${cards || `<div class="empty-state"><h2>No delivery assignments.</h2><p>New assignments will appear here after the store confirms payment and assigns a driver.</p></div>`}</div></section>`;
}

function updateMenu() {
  const user = state.auth.user;
  const adminLink = document.querySelector("#admin-nav");
  if (adminLink) adminLink.hidden = !state.auth.isAdmin;
  const footerAdminLink = document.querySelector("#admin-footer-nav");
  if (footerAdminLink) footerAdminLink.hidden = !state.auth.isAdmin;
  menu.innerHTML = `<a href="#shop?section=men">Men</a><a href="#shop?section=women">Women</a><button type="button" data-action="open-wishlist">Wishlist</button><a href="#shop">Shop all</a><a href="#shop?filter=new">New arrivals</a><a href="#shop">Categories</a><a href="#preorders">Pre-orders</a><a href="#policies">Store policies</a>${user ? `<a href="#account" data-action="account">My account · ${escapeHtml(user.displayName || user.email)}${unreadNotificationCount() ? ` (${unreadNotificationCount()} unread)` : ""}</a><button data-action="signout">Sign out</button>` : websiteMode() === "BETA" ? `<button data-action="open-signin">Administrator sign in</button>` : `<button data-action="open-signin">Sign in</button><button data-action="open-register">Create account</button>`}${state.auth.isDeliveryAgent ? `<a href="#driver">Driver dashboard</a>` : ""}${state.auth.isAdmin ? `<a href="#admin">Admin dashboard</a>` : ""}`;
}

function route() {
  state.route = path();
  const [routeName, routeId] = state.route.split("?")[0].split("/");
  const backButton = document.querySelector("#back-button");
  if (backButton) backButton.hidden = routeName === "home";
  setMobileMenuOpen(false);
  updateBackButton();
  const testingGate = websiteMode() === "TESTING" && !state.auth.isAdmin;
  document.body.classList.toggle("testing-mode-public", testingGate);
  if (testingGate) {
    restrictedModePage();
    return;
  }
  if (renderCatalogGate(state.route)) return;
  if (routeName === "admin" && firebaseReady && !state.auth.configured) {
    app.innerHTML = `<section class="page-shell loading-content" role="status" aria-label="Checking administrator access" aria-busy="true"><div class="empty-state"><span class="loader" aria-hidden="true"></span><h2>Verifying administrator access</h2><p>Checking your secure Two Twenty account.</p></div></section>`;
    return;
  }
  if (routeName === "home") home();
  else if (routeName === "shop") shop();
  else if (routeName === "wishlist") openWishlist();
  else if (routeName === "preorders") preordersPage();
  else if (routeName === "product") productPage(decodeURIComponent(routeId || ""));
  else if (routeName === "preorder") preorderPage(decodeURIComponent(routeId || "").split("?")[0]);
  else if (routeName === "policies") storePoliciesPage();
  else if (routeName === "account") {
    if (state.auth.user) accountPage();
    else authModal("signin");
  }
  else if (routeName === "driver") state.auth.configured ? driverDashboard() : app.innerHTML = `<section class="page-shell loading-content" role="status" aria-busy="true"><div class="empty-state"><span class="loader" aria-hidden="true"></span><h2>Checking driver access</h2></div></section>`;
  else if (routeName === "admin") state.auth.isAdmin ? adminShell() : app.innerHTML = `<section class="page-shell"><div class="empty-state"><h2>Admin access is protected.</h2><p>${state.auth.user ? "This signed-in account is not an authorised administrator." : "Sign in with an authorised account to continue."}</p><button class="button" data-action="${state.auth.user ? "account" : "open-signin"}">${state.auth.user ? "View account" : "Sign in"}</button></div></section>`;
  else home();
}

function renderState() {
  document.querySelector("#cart-count").textContent = getCount();
  updateMenu();
  const testingGate = websiteMode() === "TESTING" && !state.auth.isAdmin;
  document.body.classList.toggle("testing-mode-public", testingGate);
  if (testingGate) {
    restrictedModePage();
    return;
  }
  if (renderCatalogGate(state.route)) return;
  const routeName = state.route.split("?")[0];
  if (routeName === "home") home();
  else if (routeName === "shop") shop();
  else if (routeName === "wishlist") openWishlist();
  else if (routeName === "preorders") preordersPage();
  else if (routeName.startsWith("product/")) productPage(decodeURIComponent(routeName.split("/")[1]));
  else if (routeName.startsWith("preorder/")) preorderPage(decodeURIComponent(routeName.split("/")[1]));
  else if (routeName === "policies") storePoliciesPage();
  else if (routeName === "driver") driverDashboard();
  else if (state.route === "admin" && state.auth.isAdmin) { adminShell(); }
  updateCheckoutDelivery();
}

async function refreshCheckoutPaymentAvailability() {
  const form = document.querySelector("#checkout-form");
  if (!form || !state.auth.user) return;
  const selected = form.querySelector('input[name="deliveryRequired"]:checked')?.value || "";
  const locationId = form.querySelector('input[name="deliveryZoneId"]')?.value || "";
  const items = (state.checkoutItems || []).filter(item => !item.preorder);
  const key = `${selected}|${locationId}|${items.map(item => item.productId).sort().join(",")}`;
  if (!selected || !items.length || (selected === "yes" && !locationId)) {
    state.checkoutPayment = { key, status: "idle", links: null, error: "" };
    updateCheckoutDelivery();
    return;
  }
  if (state.checkoutPayment.key === key && ["loading", "ready", "error"].includes(state.checkoutPayment.status)) return;
  state.checkoutPayment = { key, status: "loading", links: null, error: "" };
  updateCheckoutDelivery();
  try {
    const links = await getCheckoutPaymentLinks(
      items.map(item => item.productId),
      selected === "yes" ? locationId : "",
      state.auth.user.uid
    );
    if (document.querySelector("#checkout-form") && state.checkoutPayment.key === key) {
      state.checkoutPayment = { key, status: "ready", links, error: "" };
    }
  } catch (error) {
    if (document.querySelector("#checkout-form") && state.checkoutPayment.key === key) {
      state.checkoutPayment = { key, status: "error", links: null, error: errorMessageForUser(error) };
    }
  }
  updateCheckoutDelivery();
}

function updateCheckoutDelivery() {
  const form = document.querySelector("#checkout-form");
  if (!form) return;
  const selected = form.querySelector('input[name="deliveryRequired"]:checked')?.value || "";
  const deliveryFields = form.querySelector("[data-delivery-reveal]");
  const address = form.querySelector('textarea[name="address"]');
  const zoneNameInput = form.querySelector('input[name="deliveryZone"]');
  const zoneIdInput = form.querySelector('input[name="deliveryZoneId"]');
  const locationToggle = form.querySelector("[data-delivery-locations-toggle]");
  const locationMenu = form.querySelector("[data-delivery-location-menu]");
  const summary = form.querySelector("[data-checkout-summary]");
  const paymentStatus = form.querySelector("[data-checkout-payment-status]");
  const requestButton = form.querySelector("[data-request-button]");
  const waveButton = form.querySelector("[data-wave-button]");
  const orLabel = form.querySelector("[data-checkout-or]");
  const requestExplanation = form.querySelector("[data-explanation-request]");
  const deliveryExplanation = form.querySelector("[data-explanation-delivery]");
  const pickupExplanation = form.querySelector("[data-explanation-pickup]");
  const isPreorder = form.dataset.preorder === "true";
  const hasPreorder = (state.checkoutItems || []).some(item => item.preorder);
  const hasInStock = (state.checkoutItems || []).some(item => !item.preorder);
  const mixed = hasPreorder && hasInStock;
  const zones = deliveryZones();
  const selectedZone = zones.find(zone => zone.id
    ? zone.id === zoneIdInput?.value
    : zone.name === zoneNameInput?.value);
  const items = state.checkoutItems || [];
  const subtotal = items.reduce((sum, item) => sum + Number(productById(item.productId)?.price ?? item.price) * item.quantity, 0);
  const delivery = selected === "yes";
  if (deliveryFields) {
    deliveryFields.classList.toggle("is-open", delivery);
    deliveryFields.setAttribute("aria-hidden", String(!delivery));
    if ("inert" in deliveryFields) deliveryFields.inert = !delivery;
  }
  if (address) address.required = selected === "yes";
  if (zoneNameInput && !delivery) zoneNameInput.value = "";
  if (zoneIdInput && !delivery) zoneIdInput.value = "";
  if (locationToggle) {
    const chosen = delivery && selectedZone;
    locationToggle.textContent = chosen ? `Choose Delivery · ${selectedZone.name}` : "Choose Delivery";
    locationToggle.setAttribute("aria-expanded", String(locationMenu?.classList.contains("is-open") === true));
    locationToggle.disabled = !delivery || zones.length === 0;
  }
  if (locationMenu) {
    if (!delivery) locationMenu.classList.remove("is-open");
    const menuOpen = locationMenu.classList.contains("is-open") && delivery;
    locationMenu.setAttribute("aria-hidden", String(!menuOpen));
    if ("inert" in locationMenu) locationMenu.inert = !menuOpen;
    locationMenu.querySelectorAll("[data-action='select-delivery-location']").forEach(button => {
      button.disabled = !delivery;
      button.setAttribute("aria-pressed", String(delivery && (button.dataset.locationId
        ? button.dataset.locationId === zoneIdInput?.value
        : button.dataset.locationName === zoneNameInput?.value)));
    });
  }
  const fee = delivery && selectedZone ? Number(selectedZone.fee) : 0;
  const total = subtotal + fee;
  const paymentReady = !isPreorder && !mixed && state.checkoutPayment.status === "ready";
  const paymentError = state.checkoutPayment.status === "error" ? state.checkoutPayment.error : "";
  const canRequest = selected === "yes" || selected === "no";
  const requestFallback = delivery && selectedZone && (paymentError || !selectedZone.id);
  if (requestButton) {
    requestButton.hidden = !canRequest
      || (delivery && zones.length > 0 && !selectedZone)
      || (!isPreorder && !mixed && delivery && selectedZone && !requestFallback);
    requestButton.textContent = isPreorder ? "Submit Order Request" : "Submit Order Request";
  }
  if (waveButton) {
    waveButton.hidden = !canRequest || isPreorder || mixed || !paymentReady;
    waveButton.textContent = "Pay with Wave";
  }
  if (orLabel) orLabel.hidden = !requestButton || requestButton.hidden || !waveButton || waveButton.hidden;
  if (requestExplanation) requestExplanation.hidden = selected !== "no";
  if (deliveryExplanation) deliveryExplanation.hidden = selected !== "yes";
  if (pickupExplanation) pickupExplanation.hidden = selected !== "no" || waveButton?.hidden !== false;
  if (paymentStatus) {
    paymentStatus.textContent = delivery && !selectedZone
      ? zones.length ? "Choose a delivery location to see the fee and payment options." : "Delivery locations have not been configured yet. Submit a request for the team to review."
      : delivery && selectedZone && !selectedZone.id
        ? "This location needs updated delivery settings to enable Wave. You can submit an order request for review."
        : state.checkoutPayment.status === "loading" && !isPreorder && !mixed
        ? "Checking the configured Wave links…"
        : paymentError && !isPreorder && !mixed
          ? `${paymentError} You can submit an order request for review.`
          : mixed ? "Mixed in-stock and pre-order items are submitted as separate requests; direct Wave checkout is unavailable for this combination."
            : "";
  }
  if (summary) {
    if (!selected) summary.innerHTML = "Choose delivery or pickup to see your price and payment options.";
    else {
      const deliveryLabel = delivery ? `Delivery fee · ${escapeHtml(selectedZone?.name || "Choose a location")}` : "Delivery fee · Pickup";
      summary.innerHTML = `<div class="checkout-summary-row"><span>Product price</span><strong>${money(subtotal)}</strong></div><div class="checkout-summary-row"><span>${deliveryLabel}</span><strong>${money(fee)}</strong></div><div class="checkout-summary-row checkout-total-row"><span>Total amount payable</span><strong>${money(total)}</strong></div>${isPreorder || mixed ? `<small>Final amount and availability are reviewed by the team before acceptance.</small>` : ""}`;
    }
  }
}

async function submitCheckout(form, paymentChoice = "request") {
  if (!state.auth.user) throw new Error("Please sign in before checkout.");
  if (!hasVerifiedCustomerEmail(state.auth.user)) throw new Error("Verify your email address before submitting an order.");
  const data = new FormData(form);
  const deliveryRequired = data.get("deliveryRequired") === "yes";
  const deliveryZone = String(data.get("deliveryZone") || "").trim();
  const deliveryZoneId = String(data.get("deliveryZoneId") || "").trim();
  const zones = deliveryZones();
  const selectedZone = zones.find(zone => zone.id ? zone.id === deliveryZoneId : zone.name === deliveryZone);
  if (!["yes", "no"].includes(String(data.get("deliveryRequired") || ""))) throw new Error("Choose delivery or pickup.");
  if (deliveryRequired && zones.length && !selectedZone) throw new Error("Choose one of the configured delivery locations.");
  if (deliveryRequired && !String(data.get("address") || "").trim()) throw new Error("Enter the specific delivery address.");
  const customer = {
    name: String(data.get("name") || "").trim(),
    email: String(data.get("email") || "").trim(),
    phone: gambianPhoneFromForm(data, "phone"),
    address: deliveryRequired ? String(data.get("address") || "").trim() : "",
    note: String(data.get("note") || "").trim(),
    deliveryRequired,
    deliveryZone: deliveryRequired ? deliveryZone : "",
    deliveryZoneId: deliveryRequired ? deliveryZoneId : ""
  };
  const selectedItems = state.checkoutItems || [];
  if (!selectedItems.length) throw new Error("Select at least one product to submit.");
  if (state.isSubmittingOrder) throw new Error("Your order is already being submitted.");
  const ordinary = selectedItems.filter(item => !item.preorder);
  const preorderItems = selectedItems.filter(item => item.preorder);
  const mixed = ordinary.length > 0 && preorderItems.length > 0;
  if (paymentChoice === "Wave" && (preorderItems.length || mixed)) {
    throw new Error("Wave checkout is available for in-stock products only. Submit the mixed or pre-order items as a request.");
  }
  if (paymentChoice === "Wave" && deliveryRequired && !deliveryZoneId) {
    throw new Error("This delivery location does not have a configured Wave link. Submit an order request for review.");
  }
  for (const item of ordinary) {
    const product = productById(item.productId);
    const variant = findVariant(product, item.variantId);
    if (!product || product.active !== true || !variant || variant.stock < item.quantity) throw new Error(`${item.name} (${item.size} / ${item.color}) is no longer available in that quantity. Your bag has not been submitted.`);
  }
  for (const item of preorderItems) {
    const product = productById(item.productId);
    if (!product?.preorderEnabled || preorderRemaining(product) < item.quantity) throw new Error(`${item.name} is no longer accepting that pre-order quantity.`);
  }
  state.isSubmittingOrder = true;
  try {
    let paymentLinks = null;
    if (paymentChoice === "Wave") {
      paymentLinks = await getCheckoutPaymentLinks(
        ordinary.map(item => item.productId),
        deliveryRequired ? deliveryZoneId : "",
        state.auth.user.uid
      );
    }
    const groups = [
      { kind: "order", preorder: false, items: ordinary },
      { kind: "preorder", preorder: true, items: preorderItems }
    ].filter(group => group.items.length);
    const makeSubmissionId = group => {
      const signature = group.items.map(item => `${item.productId}:${item.variantId}:${item.quantity}`).sort().join("|");
      let hash = 2166136261;
      for (let index = 0; index < signature.length; index += 1) hash = Math.imul(hash ^ signature.charCodeAt(index), 16777619);
      const key = `two-twenty-request:${state.auth.user.uid}:${group.kind}:${(hash >>> 0).toString(36)}`;
      const existing = sessionStorage.getItem(key);
      const id = existing || crypto.randomUUID();
      if (!existing) sessionStorage.setItem(key, id);
      return { key, id };
    };
    const results = await Promise.allSettled(groups.map(async group => {
      const submission = makeSubmissionId(group);
      const result = await submitOrder({
        requestId: submission.id,
        customer,
        paymentMethod: paymentChoice === "Wave" && !group.preorder ? "Wave" : "Order request",
        items: group.items.map(({ productId, variantId, quantity }) => ({ productId, variantId, quantity }))
      }, group.preorder);
      sessionStorage.removeItem(submission.key);
      return { ...result, group };
    }));
    const completed = results.filter(result => result.status === "fulfilled").map(result => result.value);
    const failed = results.filter(result => result.status === "rejected");
    if (!completed.length) throw failed[0]?.reason || new Error("The request could not be submitted.");
    const removedKeys = completed.flatMap(({ group }) => state.checkoutSourceKeys.filter(key => {
      const original = selectedItems.find(item => cartItemKey(item) === key);
      return original && original.preorder === group.preorder;
    }));
    if (removedKeys.length) removeCartItems(removedKeys);
    const references = completed.map(({ requestId, group }) => `<li>${group.preorder ? "Pre-order request" : "In-stock request"}: <code>${escapeHtml(requestId)}</code></li>`).join("");
    const partialMessage = failed.length ? `<p class="store-notice" role="alert">${failed.length} request could not be submitted. Its products remain in your bag; review the error and try again.</p>` : "";
    const subtotal = ordinary.reduce((sum, item) => sum + Number(productById(item.productId)?.price ?? item.price) * item.quantity, 0);
    const deliveryFee = deliveryRequired ? Number(selectedZone?.fee || 0) : 0;
    const productPaymentLinks = paymentChoice === "Wave" ? ordinary.flatMap(item => {
      const url = paymentLinks.products[item.productId];
      return Array.from({ length: item.quantity }, (_, index) => `<a class="button button-outline" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Pay ${escapeHtml(item.name)} · unit ${index + 1} of ${item.quantity}</a>`);
    }).join("") : "";
    const deliveryPaymentLink = paymentChoice === "Wave" && deliveryRequired
      ? `<a class="button button-outline" href="${escapeHtml(paymentLinks.delivery)}" target="_blank" rel="noopener noreferrer">Pay delivery · ${escapeHtml(selectedZone.name)}</a>`
      : "";
    state.checkoutItems = null;
    state.checkoutSourceKeys = [];
    const paymentPanel = paymentChoice === "Wave"
      ? `<p class="modal-footnote">Open each product link once for every unit, then open the delivery link once if selected. Your request is still awaiting review; this website does not verify Wave payments. The Two Twenty team manually checks receipts before confirming the order.</p><div class="checkout-summary"><div class="checkout-summary-row"><span>Product price</span><strong>${money(subtotal)}</strong></div><div class="checkout-summary-row"><span>Delivery fee</span><strong>${money(deliveryFee)}</strong></div><div class="checkout-summary-row checkout-total-row"><span>Total amount payable</span><strong>${money(subtotal + deliveryFee)}</strong></div></div><div class="checkout-payment-links">${productPaymentLinks}${deliveryPaymentLink}</div>`
      : `<p class="modal-footnote">Your request is awaiting team review. No payment has been confirmed and inventory is not reserved until an administrator accepts it.</p>`;
    overlay.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true"><div class="modal-title"><div><p class="section-kicker">Two Twenty / Order requests</p><h2>${paymentChoice === "Wave" ? "Request received · pay with Wave" : failed.length ? "Some requests were received" : "Request received"}</h2></div><button class="close-button" data-action="close-overlay" aria-label="Close">×</button></div><p class="email-verified-status" role="status">Status: Request submitted</p><ul>${references}</ul>${paymentPanel}${partialMessage}<div class="form-actions"><button class="button" data-action="orders">View account updates</button><button class="button button-outline" data-action="close-overlay">Continue shopping</button></div></section></div>`;
    notify(failed.length ? "Some requests were submitted; remaining items are still in your bag." : paymentChoice === "Wave" ? "Your request was submitted. Complete each Wave payment link, then wait for manual confirmation." : "Your request was submitted for review.", failed.length ? "error" : "success");
  } finally {
    state.isSubmittingOrder = false;
  }
}

document.addEventListener("click", async event => {
  const clickedAction = event.target.closest("[data-action]");
  const stopContainer = event.target.closest("[data-stop]");
  const actionElement = stopContainer && clickedAction && !stopContainer.contains(clickedAction) ? null : clickedAction;
  const action = actionElement?.dataset.action;
  const productCard = event.target.closest("[data-product]");
  if (action === "coming-soon") {
    event.preventDefault();
    openComingSoonNotice(actionElement.dataset.comingSoonKind, actionElement.dataset.comingSoonName);
    return;
  }
  if (productCard && !action) { navigateToProduct(productCard.dataset.product); return; }
  if (action === "open-wishlist") { openWishlist(); return; }
  if (action === "toggle-wishlist") {
    const productId = actionElement.dataset.productId;
    if (!state.auth.user) {
      requireSignInToContinue({ type: "toggle-wishlist", productId }, "Sign in to save pieces to your wishlist and access them across devices.");
      return;
    }
    try {
      await updateSavedWishlist(productId, actionElement);
    } catch (error) {
      showError(error);
    }
    return;
  }
  if (action === "enable-release-notifications") {
    if (!state.auth.user) {
      requireSignInToContinue({ type: "notification-preferences" }, "Sign in to enable device notifications for new releases and restocks.");
      return;
    }
    state.accountTab = "notifications";
    accountPage();
    return;
  }
  if (action === "go-back") {
    if (window.history.length > 1) window.history.back();
    else location.hash = "#home";
    return;
  }
  if (!action) {
    const accountTab = event.target.closest("[data-account-tab]");
    if (accountTab) {
      state.accountTab = accountTab.dataset.accountTab;
      document.querySelectorAll("[data-account-tab]").forEach(button => {
        const active = button === accountTab;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll("[data-account-panel]").forEach(panel => { panel.hidden = panel.dataset.accountPanel !== state.accountTab; });
      renderCustomerNotifications();
      return;
    }
    const product = event.target.closest("[data-size], [data-color]");
    if (product) {
      if (product.dataset.size) state.selectedSize = product.dataset.size;
      if (product.dataset.color) state.selectedColor = product.dataset.color;
      const variant = productChoiceVariant();
      state.selectedVariant = variant?.id || "";
      productPage(state.currentProductId);
      return;
    }
    const thumb = event.target.closest("[data-image]");
    if (thumb) { state.selectedImage = thumb.dataset.image; productPage(state.currentProductId); return; }
    const tab = event.target.closest("[data-admin-tab]");
    if (tab) { state.adminTab = tab.dataset.adminTab; renderAdminTab(); return; }
    const analyticsPeriod = event.target.closest("[data-analytics-period]");
    if (analyticsPeriod) {
      state.analyticsPeriod = analyticsPeriod.dataset.analyticsPeriod;
      renderAdminTab();
      return;
    }
    const edit = event.target.closest("[data-edit-product]");
    if (edit) { openProductForm(findProduct(edit.dataset.editProduct)); return; }
    const categorySelection = event.target.closest("[data-select-category]");
    if (categorySelection) {
      state.adminCategorySelection = categorySelection.dataset.selectCategory;
      renderAdminTab();
      return;
    }
    const categoryEdit = event.target.closest("[data-edit-category]");
    if (categoryEdit) { openCategoryForm(state.adminCategories.find(item => item.id === categoryEdit.dataset.editCategory)); return; }
    const hide = event.target.closest("[data-hide-product]");
    if (hide) {
      const product = findProduct(hide.dataset.hideProduct);
      await withLoading(hide, product.active === false ? "Restoring…" : "Saving…", async () => {
        try { await saveProduct({ ...product, active: product.active === false }, state.auth.isAdmin); notify(product.active === false ? "Product restored." : "Product deactivated.", "success"); }
        catch (error) { showError(error); }
      });
      return;
    }
    const deleteButton = event.target.closest("[data-delete-product]");
    if (deleteButton) {
      if (!confirm("Permanently remove this product? This cannot be undone.")) return;
      await withLoading(deleteButton, "Deleting…", async () => {
        try { await deleteProduct(deleteButton.dataset.deleteProduct, state.auth.isAdmin); notify("Product removed.", "success"); }
        catch (error) { showError(error); }
      });
      return;
    }
    const removeCategoryButton = event.target.closest("[data-remove-category]");
    if (removeCategoryButton) {
      const category = state.adminCategories.find(item => item.id === removeCategoryButton.dataset.removeCategory);
      if (category) openCategoryRemovalForm(category);
      return;
    }
    const saveStock = event.target.closest("[data-save-stock]");
    if (saveStock) {
      const input = document.querySelector(`[data-stock-product="${CSS.escape(saveStock.dataset.saveStock)}"][data-stock-variant="${CSS.escape(saveStock.dataset.variant)}"]`);
      const product = findProduct(saveStock.dataset.saveStock);
      await withLoading(saveStock, "Saving…", async () => {
        try {
          await saveProduct({ ...product, variants: product.variants.map(item => item.id === saveStock.dataset.variant ? { ...item, stock: Number(input.value) } : item) }, state.auth.isAdmin);
          notify("Inventory updated.", "success");
        } catch (error) { input.value = String(findVariant(product, saveStock.dataset.variant)?.stock ?? 0); showError(error); }
      });
      return;
    }
    const cartQty = event.target.closest("[data-cart-qty]");
    if (cartQty) {
      const row = cartQty.closest("[data-cart-key]");
      const item = getItems().find(item => cartItemKey(item) === row.dataset.cartKey);
      if (!item) return;
      const product = productById(item.productId);
      const variant = findVariant(product, item.variantId);
      const quantity = item.quantity + Number(cartQty.dataset.cartQty);
      if (quantity > item.quantity && !item.preorder && (!variant || quantity > variant.stock)) { notify("There is not enough stock for that quantity.", "error"); return; }
      if (item.preorder) {
        const otherQuantity = getItems().filter(other => other !== item && other.productId === item.productId && other.preorder).reduce((sum, other) => sum + other.quantity, 0);
        if (otherQuantity + quantity > preorderRemaining(product)) { notify("That exceeds the remaining pre-order limit.", "error"); return; }
      }
      updateCartItem(row.dataset.cartKey, quantity);
      cartDrawer();
      return;
    }
  }
  if (action === "close-overlay") {
    if (event.target === actionElement || actionElement.classList.contains("close-button") || actionElement.matches("a")
      || event.target.classList.contains("drawer-backdrop") || event.target.classList.contains("modal-backdrop")) {
      closeOverlay();
      state.checkoutItems = null;
      state.checkoutSourceKeys = [];
      state.emailVerification.inCheckout = false;
    }
  } else if (action === "choose-store-section") {
    const section = actionElement.dataset.section;
    if (!["men", "women"].includes(section)) return;
    const destination = actionElement.dataset.destination || "#shop";
    const [destinationPath, query = ""] = destination.split("?");
    const params = new URLSearchParams(query);
    params.set("section", section);
    closeOverlay();
    location.hash = `${destinationPath}?${params.toString()}`;
  } else if (action === "toggle-delivery-locations") {
    const form = actionElement.closest("#checkout-form");
    const locationMenu = form?.querySelector("[data-delivery-location-menu]");
    if (!locationMenu) return;
    locationMenu.classList.toggle("is-open");
    const menuOpen = locationMenu.classList.contains("is-open");
    locationMenu.setAttribute("aria-hidden", String(!menuOpen));
    if ("inert" in locationMenu) locationMenu.inert = !menuOpen;
    actionElement.setAttribute("aria-expanded", String(menuOpen));
  } else if (action === "select-delivery-location") {
    const form = actionElement.closest("#checkout-form");
    if (!form) return;
    form.querySelector('input[name="deliveryZone"]').value = actionElement.dataset.locationName || "";
    form.querySelector('input[name="deliveryZoneId"]').value = actionElement.dataset.locationId || "";
    const locationMenu = form.querySelector("[data-delivery-location-menu]");
    locationMenu?.classList.remove("is-open");
    locationMenu?.setAttribute("aria-hidden", "true");
    form.querySelector("[data-delivery-locations-toggle]")?.setAttribute("aria-expanded", "false");
    updateCheckoutDelivery();
    void refreshCheckoutPaymentAvailability();
  } else if (action === "retry-catalog") {
    window.location.reload();
  } else if (action === "retry-admin") {
    window.location.reload();
  } else if (action === "export-wave-backup") {
    await withLoading(actionElement, "Exporting backup…", async () => {
      try {
        const backup = await exportWavePaymentLinkBackup(state.auth.isAdmin);
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
        const downloadUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = `two-twenty-wave-links-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
        const legacyCount = backup.products.filter(product => Boolean(product.wavePaymentUrl)).length;
        notify(`Backup download started: ${backup.products.length} products, ${legacyCount} public Wave links, ${backup.products.filter(product => product.privatePaymentLink).length} private records, and ${backup.orphanPrivatePaymentLinks.length} orphan private records.`, "success", 9000);
      } catch (error) {
        console.error("Wave-link backup export failed.", error);
        notify(`Backup failed. No migration was started. ${errorMessageForUser(error)}`, "error", 8000);
      }
    });
  } else if (action === "migrate-wave-links") {
    await withLoading(actionElement, "Migrating links…", async () => {
      try {
        const backup = await exportWavePaymentLinkBackup(state.auth.isAdmin);
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
        const downloadUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = `two-twenty-wave-links-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
        const publicLinkCount = backup.products.filter(product => Boolean(product.wavePaymentUrl)).length;
        const confirmed = window.confirm(
          `A server-read backup download was started (${backup.products.length} products, ${publicLinkCount} public Wave URLs, ${backup.products.filter(product => product.privatePaymentLink).length} private link records, ${backup.orphanPrivatePaymentLinks.length} orphan private records). Save the backup file first. Continue only after confirming the file is saved.`
        );
        if (!confirmed) return;
        const result = await migrateLegacyWavePaymentLinks([], state.auth.isAdmin, backup);
        notify(`Migration complete: ${result.migrated} links copied and verified; ${result.normalized} public fields normalized; ${result.skipped} missing products skipped.${result.conflicts ? ` ${result.conflicts} conflicting links were preserved privately and marked for review.` : ""}`, result.conflicts ? "error" : "success", 9000);
      } catch (error) {
        console.error("Legacy Wave-link migration stopped. Successfully migrated products remain safe; resolve the reported issue and retry.", error);
        notify(`Migration stopped. Successfully migrated products remain safe; resolve the issue and retry. ${errorMessageForUser(error)}`, "error", 8000);
      }
    });
  } else if (action === "retry-profile") {
    if (state.auth.user) startCustomerProfileWatch(state.auth.user.uid);
  } else if (action === "retry-account-data") {
    accountPage();
  } else if (action === "continue-shopping") closeOverlay();
  else if (action === "toggle-password") {
    const input = actionElement.closest(".form-field")?.querySelector('input[name="password"]');
    if (!input) return;
    const showing = input.type === "password";
    input.type = showing ? "text" : "password";
    actionElement.textContent = showing ? "Hide" : "Show";
    actionElement.setAttribute("aria-pressed", String(showing));
  }
  else if (action === "open-signin") authModal("signin");
  else if (action === "open-register") authModal("register");
  else if (action === "switch-register") authModal("register");
  else if (action === "switch-signin") authModal("signin");
  else if (action === "forgot-password") authModal("reset");
  else if (action === "google-signin") {
    await withLoading(actionElement, "Connecting…", async () => {
      try {
        if (websiteMode() !== "FULL RELEASE") {
          const user = await loginAdminWithGoogle();
          state.auth = { ...state.auth, user, isAdmin: true, configured: true };
          state.pendingAuthIntent = null;
          state.checkoutItems = null;
          state.checkoutSourceKeys = [];
          closeOverlay();
          location.hash = "#admin";
          notify("Administrator access verified.", "success");
        } else {
          const user = await loginWithGoogle();
          state.auth = { ...state.auth, user, isAdmin: false, configured: true };
          if (!(await resumePendingAuthIntent())) {
            if (state.checkoutItems?.length) checkoutModal();
            else closeOverlay();
          }
          notify("You are signed in with Google.", "success");
        }
      } catch (error) {
        showError(error);
      }
    });
  }
  else if (action === "account") { state.auth.user ? accountPage() : authModal("signin"); }
  else if (action === "cart") cartDrawer();
  else if (action === "checkout") {
    if (websiteMode() === "BETA") {
      notify("Online checkout is unavailable during Beta. You can continue browsing the collection.", "info", 5000);
      return;
    }
    const items = getItems();
    checkoutModal(items, items.map(cartItemKey));
  }
  else if (action === "buy-cart-item") {
    if (websiteMode() === "BETA") {
      notify("Online checkout is unavailable during Beta. You can continue browsing the collection.", "info", 5000);
      return;
    }
    const item = getItems().find(row => cartItemKey(row) === actionElement.dataset.cartKey);
    if (!item) { notify("That product is no longer in your bag.", "error"); return; }
    checkoutModal([item], [cartItemKey(item)]);
  }
  else if (action === "signout") {
    await withLoading(actionElement, "Signing out…", async () => {
      try { await logoutCustomer(); closeOverlay(); notify("You have signed out.", "success"); }
      catch (error) { showError(error); }
    });
  } else if (action === "send-email-verification") {
    await withLoading(actionElement, "Sending link…", async () => {
      try {
        await sendCustomerVerificationEmail();
        setEmailVerificationMessage("Verification email sent. Open the link in your inbox to confirm your email address.");
      } catch (error) {
        setEmailVerificationMessage(errorMessageForUser(error));
      }
    });
  } else if (action === "check-email-verification") {
    await withLoading(actionElement, "Checking…", async () => {
      try {
        state.auth.user = await refreshEmailVerification();
        updateMenu();
        notify("Email verified. You can now submit an order.", "success");
        state.emailVerification.inCheckout ? checkoutModal() : accountPage();
      } catch (error) {
        setEmailVerificationMessage(errorMessageForUser(error));
      }
    });
  } else if (action === "orders") {
    accountPage();
    state.accountTab = "orders";
    window.setTimeout(() => {
      document.querySelectorAll("[data-account-tab]").forEach(button => {
        const active = button.dataset.accountTab === "orders";
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll("[data-account-panel]").forEach(panel => { panel.hidden = panel.dataset.accountPanel !== "orders"; });
    }, 0);
    window.setTimeout(() => document.querySelector("#account-orders")?.scrollIntoView({ behavior: "smooth" }), 0);
  }
  else if (action === "toggle-push-notifications") {
    await changePushNotificationPreference(actionElement.dataset.pushEnabled !== "true");
  }
  else if (action === "order-archive-view") {
    state.adminOrderView = actionElement.dataset.view === "archived" ? "archived" : "active";
    renderAdminTab();
  }
  else if (action === "archive-order") {
    const archived = actionElement.dataset.archived === "true";
    await withLoading(actionElement, archived ? "Restoring…" : "Archiving…", async () => {
      try {
        await archiveOrder(actionElement.dataset.orderId, !archived, state.auth.isAdmin);
        notify(archived ? "Order restored to the active list." : "Order archived. Customer and delivery history are retained.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "dismiss-notification") {
    void dismissNotificationCard(actionElement.closest(".notification-card"), "right");
  }
  else if (action === "mark-notification-read" || action === "open-notification") {
    const announcement = actionElement.dataset.notificationSource === "announcement";
    const destination = actionElement.dataset.destination || "";
    const isInternal = actionElement.dataset.internal === "true" && destination.startsWith("#");
    const external = !isInternal ? secureExternalLink(destination) : "";
    const popup = action === "open-notification" && external ? window.open("about:blank", "_blank", "noopener,noreferrer") : null;
    try {
      await markNotificationRead(state.auth.user.uid, actionElement.dataset.notificationId, announcement);
      if (action === "open-notification") {
        closeOverlay();
        if (isInternal && destination === "#account") {
          state.accountTab = "orders";
          accountPage();
        } else if (isInternal) location.hash = destination;
        else if (external && popup) popup.location.href = external;
      }
    } catch (error) { showError(error); }
  } else if (action === "mark-all-notifications") {
    await withLoading(actionElement, "Marking…", async () => {
      try {
        await markAllNotificationsRead(state.auth.user.uid, state.customerNotifications, state.announcements, state.announcementReads);
        notify("All notifications marked as read.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "assign-driver") {
    const select = document.querySelector(`[data-driver-select="${CSS.escape(actionElement.dataset.orderId)}"]`);
    if (!select?.value) { notify("Choose an active driver first.", "error"); return; }
    await withLoading(actionElement, "Assigning…", async () => {
      try {
        const assigned = await assignDeliveryDriver(actionElement.dataset.orderId, select.value, state.auth.isAdmin);
        notify(`Delivery assigned to ${assigned.driverName}. Review the WhatsApp message in the Drivers tab before sending.`, "success");
      } catch (error) { showError(error); }
    });
  } else if (action === "driver-response") {
    await withLoading(actionElement, "Updating…", async () => {
      try {
        await respondToDelivery(actionElement.dataset.orderId, actionElement.dataset.response, state.auth.user.uid);
        notify(`Delivery ${actionElement.dataset.response === "Driver Accepted" ? "accepted" : "declined"}.`, "success");
      } catch (error) { showError(error); }
    });
  } else if (action === "driver-progress") {
    await withLoading(actionElement, "Updating…", async () => {
      try {
        await updateDriverDeliveryStatus(actionElement.dataset.orderId, actionElement.dataset.deliveryStatus, state.auth.user.uid);
        notify("Delivery progress updated.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "confirm-manual-payment") {
    if (!confirm("Confirm only after checking the Wave Business account and matching the payment to this order. This records a manual confirmation; opening Wave alone is not proof of payment.")) return;
    await withLoading(actionElement, "Confirming payment…", async () => {
      try {
        await confirmManualPayment(actionElement.dataset.orderId, state.auth.isAdmin);
        notify("Payment manually confirmed. The customer can now see the updated status.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "reject-manual-payment") {
    const note = prompt("Explain why the payment could not be confirmed. This cancels the unpaid order and restores any reserved inventory:");
    if (note === null) return;
    await withLoading(actionElement, "Rejecting…", async () => {
      try {
        await rejectManualPayment(actionElement.dataset.orderId, note, state.auth.isAdmin);
        notify("Unconfirmed payment rejected; the unpaid order was cancelled and its inventory released.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "review-order-request") {
    const request = state.orderRequests.find(item => item.id === actionElement.dataset.requestId);
    if (request) openOrderRequestReview(request);
  }
  else if (action === "mark-request-review" || action === "reject-order-request") {
    const requestId = actionElement.dataset.requestId;
    const status = action === "mark-request-review" ? "Under review" : "Rejected";
    const fallback = status === "Under review" ? "We are checking current prices, availability and delivery details." : "";
    const note = prompt(status === "Rejected" ? "Add a brief reason shown to the customer:" : "Optional update shown to the customer:", fallback);
    if (note === null) return;
    await withLoading(actionElement, status === "Rejected" ? "Rejecting…" : "Updating…", async () => {
      try {
        await updateOrderRequestStatus(requestId, status, note, state.auth.isAdmin);
        notify(status === "Rejected" ? "Request rejected and customer account updated." : "Request marked under review.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "amend-order") {
    const order = state.orders.find(item => item.id === actionElement.dataset.orderId);
    if (order) openOrderAmendmentForm(order);
  }
  else if (action === "organize-products") {
    if (!confirm("Reassign product display-order numbers from 1 within each category? Category assignments, category display order, and all product details will remain unchanged.")) return;
    await withLoading(actionElement, "Organizing…", async () => {
      try {
        const result = await organizeProductsByCategory(state.adminProducts, state.auth.isAdmin);
        notify(result.updated
          ? `Organized ${result.updated} products across ${result.categories} categories.`
          : "Products are already organized.", "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "sync-category-availability") {
    if (!confirm("Update the public-visibility metadata on all existing products? Products assigned to inactive or Coming Soon categories will be excluded from public catalogue queries.")) return;
    await withLoading(actionElement, "Syncing…", async () => {
      try {
        const result = await syncProductCategoryAvailability(state.auth.isAdmin);
        notify(`${result.updated} product visibility record${result.updated === 1 ? "" : "s"} synchronized.`, "success");
      } catch (error) { showError(error); }
    });
  }
  else if (action === "trending-move" || action === "trending-remove") {
    const ids = [...(state.trendingDraft || [])];
    const index = ids.indexOf(actionElement.dataset.productId);
    if (index < 0) return;
    if (action === "trending-remove") ids.splice(index, 1);
    else {
      const target = index + Number(actionElement.dataset.direction);
      if (target < 0 || target >= ids.length) return;
      [ids[index], ids[target]] = [ids[target], ids[index]];
    }
    state.trendingDraft = ids;
    renderAdminTab();
  }
  else if (action === "save-trending") {
    await withLoading(actionElement, "Saving…", async () => {
      try {
        await saveHomepageCustomization({ trendingProductIds: state.trendingDraft || [] }, state.auth.isAdmin);
        state.trendingDraft = null;
        notify("Trending products saved.", "success");
        renderAdminTab();
      } catch (error) { showError(error); }
    });
  }
  else if (action === "preview-hero-image") {
    const field = document.querySelector('#homepage-hero-form [name="heroImage"]');
    const preview = document.querySelector("#homepage-hero-preview");
    if (!field || !preview) return;
    try {
      preview.src = homepageHeroUrl(homepageImageReference(field.value));
      preview.onerror = () => notify("The image could not be loaded. Check the URL or public asset path.", "error");
    } catch (error) { showError(error); }
  }
  else if (action === "cancel-hero-image" || action === "restore-hero-image") {
    const field = document.querySelector('#homepage-hero-form [name="heroImage"]');
    const preview = document.querySelector("#homepage-hero-preview");
    if (!field || !preview) return;
    const savedImage = state.settings.store?.homepage?.heroImage || "";
    field.value = action === "restore-hero-image" ? "" : savedImage;
    preview.src = homepageHeroUrl(field.value);
    preview.onerror = () => notify("The image could not be loaded. Check the URL or public asset path.", "error");
  }
  else if (action === "new-product") openProductForm(null, actionElement.dataset.categoryId || "");
  else if (action === "use-legacy-wave-link") {
    const input = document.querySelector('#product-form [name="wavePaymentUrl"]');
    if (input) input.value = actionElement.dataset.waveLink || "";
  }
  else if (action === "new-category") openCategoryForm(null);
  else if (action === "add-delivery-zone") {
    document.querySelector("#delivery-zone-list")?.insertAdjacentHTML("beforeend", deliveryZoneSettingsRow());
  } else if (action === "remove-delivery-zone") {
    actionElement.closest("[data-delivery-zone-row]")?.remove();
  } else if (action === "save-product") {
    const productId = actionElement.dataset.productId || state.currentProductId;
    if (websiteMode() === "BETA") {
      notify("Customer accounts and saved products are unavailable during Beta.", "info");
      return;
    }
    if (!productId) return;
    if (!state.auth.user) {
      requireSignInToContinue({ type: "toggle-wishlist", productId }, "Sign in to save pieces to your account.");
      return;
    }
    try { await updateSavedWishlist(productId, actionElement); }
    catch (error) { showError(error); }
  } else if (action === "open-saved-product") {
    const productId = actionElement.dataset.productId;
    closeOverlay();
    location.hash = productUrl(productId);
  }
  else if (action === "add-variant") {
    const row = document.createElement("div");
    row.className = "variant-editor";
    row.dataset.variantRow = "";
    row.innerHTML = `<input class="field variant-size" placeholder="Size" required><input class="field variant-color" placeholder="Colour" required><input class="field variant-stock" type="number" min="0" placeholder="Stock" value="0" required><button class="table-action" type="button" data-action="remove-variant" aria-label="Remove variant">×</button><input type="hidden" class="variant-id" value="${crypto.randomUUID()}">`;
    document.querySelector("#variant-list")?.append(row);
  } else if (action === "remove-variant") {
    if (document.querySelectorAll("[data-variant-row]").length > 1) actionElement.closest("[data-variant-row]").remove();
    else notify("A product needs at least one size and colour variant.", "error");
  } else if (action === "add-image-path") {
    const row = document.createElement("div");
    row.className = "image-path-row";
    row.style.cssText = "display:flex;gap:6px;margin:6px 0";
    row.innerHTML = `<input class="field image-path" placeholder="assets/products/image.jpg"><button class="table-action" type="button" data-action="remove-image">Remove</button>`;
    document.querySelector("#product-images")?.append(row);
  } else if (action === "remove-image") actionElement.closest(".image-path-row")?.remove();
  else if (action === "add-cart" || action === "buy-now" || action === "preorder") {
    const product = findProduct(state.currentProductId);
    const variant = productChoiceVariant();
    const quantity = Number(document.querySelector("#product-quantity")?.textContent || 1);
    if (!product || !variant) { notify("Select an available size and colour.", "error"); return; }
    const isPreorder = product.preorderEnabled === true;
    if (isPreorder ? preorderRemaining(product) < quantity : variant.stock < quantity) { notify("That selection is no longer available.", "error"); return; }
    if (action === "preorder") {
      state.selectedQuantity = quantity;
      const section = selectedStoreSection();
      const hash = `#preorder/${encodeURIComponent(product.id)}?variant=${encodeURIComponent(variant.id)}&quantity=${quantity}${section ? `&section=${section}` : ""}`;
      if (!state.auth.user) {
        requireSignInToContinue({ type: "navigate-preorder", hash }, "Sign in to continue with this pre-order. Your size, colour, and quantity will be kept.");
        return;
      }
      location.hash = hash;
      return;
    }
    const selectedItem = { productId: product.id, variantId: variant.id, name: product.name, image: imageFor(product), price: Number(product.price), size: variant.size, color: variant.color, quantity, preorder: isPreorder, expectedArrival: product.expectedArrival || "" };
    if (action === "buy-now") {
      checkoutModal([selectedItem], []);
      return;
    }
    if (isPreorder && !state.auth.user) {
      requireSignInToContinue({ type: "preorder", item: selectedItem }, "Sign in to continue with this pre-order. Your size, colour, and quantity will be kept.");
      return;
    }
    const alreadyInBag = getItems().filter(item => item.productId === product.id && item.variantId === variant.id && item.preorder === isPreorder).reduce((sum, item) => sum + item.quantity, 0);
    if (!isPreorder && alreadyInBag + quantity > variant.stock) { notify("Your bag already contains the available stock for this selection.", "error"); return; }
    if (isPreorder && alreadyInBag + quantity > preorderRemaining(product)) { notify("Your bag already contains the available pre-order quantity.", "error"); return; }
    addToCart(selectedItem);
    notify(isPreorder ? "Pre-order added to your bag." : `${product.name} added to your bag.`, "success");
  } else if (action === "confirm-preorder") {
    const product = findProduct(state.currentProductId);
    const variant = productChoiceVariant();
    const quantity = Number(state.selectedQuantity || 1);
    if (!product || !variant || !product.preorderEnabled || preorderRemaining(product) < quantity) { notify("This pre-order is no longer available.", "error"); return; }
    const alreadyInBag = getItems().filter(item => item.productId === product.id && item.preorder).reduce((sum, item) => sum + item.quantity, 0);
    if (alreadyInBag + quantity > preorderRemaining(product)) { notify("Your bag already contains the available pre-order quantity.", "error"); return; }
    const item = { productId: product.id, variantId: variant.id, name: product.name, image: imageFor(product), price: Number(product.price), size: variant.size, color: variant.color, quantity, preorder: true, expectedArrival: product.expectedArrival || "" };
    if (!state.auth.user) {
      requireSignInToContinue({ type: "preorder", item }, "Sign in to continue with this pre-order. Your selection will be kept.");
      return;
    }
    addToCart(item);
    notify("Pre-order added to your bag.", "success");
    cartDrawer();
  } else if (action === "quantity") {
    const quantity = document.querySelector("#product-quantity");
    const product = findProduct(state.currentProductId);
    const variant = productChoiceVariant();
    const max = product?.preorderEnabled ? preorderRemaining(product) : variant?.stock || 1;
    state.selectedQuantity = Math.max(1, Math.min(max || 1, Number(quantity.textContent) + Number(actionElement.dataset.quantity)));
    quantity.textContent = state.selectedQuantity;
  } else if (action === "remove-cart") {
    const row = actionElement.closest("[data-cart-key]");
    const item = getItems().find(item => cartItemKey(item) === row.dataset.cartKey);
    removeCartItem(row.dataset.cartKey);
    notify(`${item?.name || "Item"} removed from your bag.`, "success");
    cartDrawer();
  } else if (action === "cart-qty") {
    const row = actionElement.closest("[data-cart-key]");
    const item = getItems().find(item => cartItemKey(item) === row.dataset.cartKey);
    if (!item) return;
    const product = productById(item.productId);
    const variant = findVariant(product, item.variantId);
    const quantity = item.quantity + Number(actionElement.dataset.cartQty);
    if (quantity > item.quantity && !item.preorder && (!variant || quantity > variant.stock)) { notify("There is not enough stock for that quantity.", "error"); return; }
    if (item.preorder) {
      const otherQuantity = getItems().filter(other => other !== item && other.productId === item.productId && other.preorder).reduce((sum, other) => sum + other.quantity, 0);
      if (otherQuantity + quantity > preorderRemaining(product)) { notify("That exceeds the remaining pre-order limit.", "error"); return; }
    }
    updateCartItem(row.dataset.cartKey, quantity);
    cartDrawer();
  } else if (action === "clear-filters") { state.filters = {}; location.hash = "#shop"; }
  else if (action === "open-search") { location.hash = "#shop"; setTimeout(() => document.querySelector("#filter-search")?.focus(), 0); }
  else if (action === "toggle-menu") {
    setMobileMenuOpen(menu.hidden || !menu.classList.contains("is-open"));
  }
});

document.addEventListener("keydown", event => {
  const cardElement = event.target.closest("[data-product]");
  const interactive = event.target.closest("button, a, input, select, textarea, [contenteditable='true']");
  if (cardElement && !interactive && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    navigateToProduct(cardElement.dataset.product);
  }
});

document.addEventListener("click", event => {
  const quantity = event.target.closest("[data-quantity]");
  if (quantity) {
    const product = findProduct(state.currentProductId);
    const variant = productChoiceVariant();
    const max = product?.preorderEnabled ? preorderRemaining(product) : variant?.stock || 1;
    const target = document.querySelector("#product-quantity");
    if (target) {
      state.selectedQuantity = Math.max(1, Math.min(max, Number(target.textContent) + Number(quantity.dataset.quantity)));
      target.textContent = state.selectedQuantity;
    }
  }
});

document.addEventListener("change", event => {
  if (event.target.matches('input[name="deliveryRequired"]')) {
    updateCheckoutDelivery();
    void refreshCheckoutPaymentAvailability();
  }
});

document.addEventListener("change", async event => {
  const toggle = event.target.closest("[data-push-toggle]");
  if (!toggle) return;
  await changePushNotificationPreference(toggle.checked);
});

document.addEventListener("change", event => {
  const checkbox = event.target.closest("[data-trending-product]");
  if (!checkbox) return;
  const ids = [...(state.trendingDraft || [])];
  if (checkbox.checked && !ids.includes(checkbox.dataset.trendingProduct)) ids.push(checkbox.dataset.trendingProduct);
  if (!checkbox.checked) {
    const index = ids.indexOf(checkbox.dataset.trendingProduct);
    if (index >= 0) ids.splice(index, 1);
  }
  state.trendingDraft = ids;
  const selected = document.querySelector("#trending-selected");
  if (selected) selected.innerHTML = trendingProductRows();
});

document.addEventListener("click", event => {
  if (event.target.closest("[data-stop]")) event.stopPropagation();
});

document.addEventListener("input", event => {
  const trendingSearch = event.target.closest("[data-trending-search]");
  if (trendingSearch) {
    state.trendingSearch = trendingSearch.value;
    const results = document.querySelector("#trending-product-options");
    if (results) results.innerHTML = trendingProductOptions();
  }
  const announcementForm = event.target.closest("#announcement-form");
  if (announcementForm) {
    const data = new FormData(announcementForm);
    const title = document.querySelector("[data-preview-title]");
    const message = document.querySelector("[data-preview-message]");
    const action = document.querySelector("[data-preview-action]");
    if (title) title.textContent = String(data.get("title") || "Announcement title");
    if (message) message.textContent = String(data.get("message") || "Write a message to preview it here.");
    if (action) action.textContent = String(data.get("actionLabel") || "");
  }
  if (event.target.id === "filter-search") {
    state.filters.search = event.target.value;
    const cursor = event.target.selectionStart;
    shop();
    const input = document.querySelector("#filter-search");
    input.focus();
    input.setSelectionRange(cursor, cursor);
  }
  if (event.target.matches(".image-path")) {
    const root = document.querySelector("#image-previews");
    if (root) {
      root.innerHTML = "";
      document.querySelectorAll(".image-path").forEach(input => {
        if (input.value.trim()) addImagePreview(input.value.trim());
      });
    }
  }
  if (event.target.matches(".category-image")) {
    const root = document.querySelector("#category-image-preview");
    if (root) root.innerHTML = event.target.value.trim() ? renderImage(imageUrl(event.target.value.trim()), "Category image preview") : "";
  }
  const catalogueImage = event.target.closest("[data-catalogue-image]");
  if (catalogueImage) {
    const preview = document.querySelector(`[data-catalogue-image-preview="${catalogueImage.dataset.catalogueImage}"]`);
    if (preview) preview.src = homepageHeroUrl(catalogueImage.value.trim());
  }
});

document.addEventListener("change", event => {
  const orderStatus = event.target.closest("[data-order-status]");
  if (orderStatus) {
    const previousStatus = statusForDisplay(state.orders.find(item => item.id === orderStatus.dataset.orderStatus)?.status || "Pending");
    withLoading(orderStatus, "Updating order…", async () => {
      try {
        await updateOrderStatus(orderStatus.dataset.orderStatus, orderStatus.value, state.auth.isAdmin);
        notify("Order status updated.", "success");
      } catch (error) {
        orderStatus.value = previousStatus;
        showError(error);
      }
      });
    return;
  }
  const preorderStatus = event.target.closest("[data-preorder-status]");
  if (preorderStatus) {
    const previousStatus = state.preorders.find(item => item.id === preorderStatus.dataset.preorderStatus)?.status || "Pending";
    withLoading(preorderStatus, "Updating pre-order…", async () => {
      try {
        await updatePreorderStatus(preorderStatus.dataset.preorderStatus, preorderStatus.value, state.auth.isAdmin);
        notify("Pre-order status updated.", "success");
      } catch (error) {
        preorderStatus.value = previousStatus;
        showError(error);
      }
      });
    return;
  }
  const categorySelection = event.target.closest("[data-admin-category-select]");
  if (categorySelection) {
    state.adminCategorySelection = categorySelection.value;
    renderAdminTab();
    return;
  }
  const filter = event.target.dataset.filter;
  if (filter) {
    const value = event.target.type === "checkbox" ? event.target.checked : event.target.value;
    if (filter === "section") {
      const params = new URLSearchParams(location.hash.split("?")[1] || "");
      if (value) params.set("section", value);
      else params.delete("section");
      const query = params.toString();
      const nextHash = `#shop${query ? `?${query}` : ""}`;
      if (location.hash === nextHash) shop();
      else location.hash = nextHash;
      return;
    }
    if (filter === "category") {
      const params = new URLSearchParams(location.hash.split("?")[1] || "");
      if (value) params.set("category", value);
      else params.delete("category");
      params.delete("section");
      const query = params.toString();
      const nextHash = `#shop${query ? `?${query}` : ""}`;
      if (location.hash === nextHash) shop();
      else location.hash = nextHash;
      return;
    }
    state.filters[filter] = value;
    shop();
  }
  if (event.target.matches("[data-cart-variant]")) {
    const key = event.target.dataset.cartVariant;
    const item = getItems().find(row => cartItemKey(row) === key);
    const product = item && productById(item.productId);
    const variant = product?.variants?.find(row => row.id === event.target.value);
    if (!item || !variant || !changeCartVariant(key, variant, preorderRemaining(product))) {
      notify("That size and colour cannot fit your current quantity.", "error");
      cartDrawer();
      return;
    }
    cartDrawer();
  }
});

document.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  if (form.dataset.submitting === "true") return;
  if (form.id === "checkout-form" && state.isSubmittingOrder) return;
  const submitButton = event.submitter || form.querySelector('button[type="submit"],button:not([type])');
  form.dataset.submitting = "true";
  const formTitle = document.querySelector("#account-title")?.textContent || "";
  const loadingLabel = form.id === "auth-form"
    ? formTitle === "Reset password" ? "Sending link…" : formTitle === "Create your account" ? "Creating account…" : "Signing in…"
    : form.id === "checkout-form" ? "Submitting…"
      : form.id === "product-form" ? "Saving product…"
        : form.id === "category-form" ? "Saving category…"
        : form.id === "category-delete-form" ? "Deleting category…"
          : form.id === "settings-form" ? "Saving settings…"
          : form.id === "delivery-settings-form" ? "Saving delivery settings…"
            : form.id === "amend-order-form" ? "Approving amendment…"
              : form.id === "driver-form" ? "Saving driver…"
                : form.id === "announcement-form" ? "Publishing…"
            : "Updating profile…";
  const restoreLoading = beginLoading(submitButton, loadingLabel);
  form.setAttribute("aria-busy", "true");
  try {
    if (form.id === "auth-form") {
      const data = new FormData(form);
      const title = document.querySelector("#account-title")?.textContent || "";
      if (title === "Reset password") {
        await resetPassword(data.get("email"));
        notify("Password reset email sent.", "success");
        authModal("signin");
      } else if (title === "Create your account") {
        if (websiteMode() !== "FULL RELEASE") throw new Error("Customer registration is unavailable in this website mode.");
        const user = await registerCustomer({ name: data.get("name"), phone: gambianPhoneFromForm(data, "phone", { optional: true }), email: data.get("email"), password: data.get("password") });
        state.auth = { ...state.auth, user, isAdmin: false, configured: true };
        if (!(await resumePendingAuthIntent())) {
          if (state.checkoutItems?.length) checkoutModal();
          else accountPage();
        }
        notify("Account created. Verify your email before placing an order.", "success", 6500);
      } else {
        const user = await loginCustomer(data.get("email"), data.get("password"));
        if (websiteMode() !== "FULL RELEASE") {
          if (!await isAuthorizedAdminAccount(user)) {
            await logoutCustomer();
            closeOverlay();
            notify("Customer sign-in is unavailable in this website mode. Only authorized administrators can sign in.", "error", 6500);
            return;
          }
          state.auth = { ...state.auth, user, isAdmin: true, configured: true };
          state.pendingAuthIntent = null;
          state.checkoutItems = null;
          state.checkoutSourceKeys = [];
          closeOverlay();
          location.hash = "#admin";
          notify("Administrator access verified.", "success");
        } else {
          state.auth = { ...state.auth, user, isAdmin: false, configured: true };
          if (!(await resumePendingAuthIntent())) {
            if (state.checkoutItems?.length) checkoutModal();
            else closeOverlay();
          }
          notify("You are signed in.", "success");
        }
      }
    } else if (form.id === "product-form") {
      const data = new FormData(form);
      const images = [...document.querySelectorAll(".image-path")].map(input => input.value.trim()).filter(Boolean);
      const unloaded = [];
      for (const image of images) if (!await imageReferenceLoads(image)) unloaded.push(image);
      if (unloaded.length) throw new Error(`Could not load product image: ${unloaded[0]}. Check the path and try again.`);
      const variants = [...form.querySelectorAll("[data-variant-row]")].map(row => ({ id: row.querySelector(".variant-id").value, size: row.querySelector(".variant-size").value, color: row.querySelector(".variant-color").value, stock: Number(row.querySelector(".variant-stock").value) }));
      const original = form.dataset.productId ? (findProduct(form.dataset.productId) || state.adminProducts.find(item => item.id === form.dataset.productId)) : {};
      const categoryId = String(data.get("categoryId") || "");
      const currentCategory = String(original.categoryId || "");
      const categoryProducts = state.adminProducts.filter(item => item.categoryId === categoryId && item.id !== original.id);
      const displayOrder = original.id && categoryId === currentCategory && Number.isInteger(Number(original.displayOrder))
        ? Number(original.displayOrder)
        : Math.max(0, ...categoryProducts.map(item => Number(item.displayOrder) || 0)) + 1;
      await saveProduct({
        ...original,
        id: form.dataset.productId,
        name: data.get("name"),
        description: data.get("description"),
        price: data.get("price"),
        categoryId,
        storeSection: data.get("storeSection"),
        displayOrder,
        images,
        variants,
        active: data.has("active"),
        comingSoon: data.has("comingSoon"),
        featured: data.has("featured"),
        newArrival: data.has("newArrival"),
        preorderEnabled: data.has("preorderEnabled"),
        preorderLimit: data.get("preorderLimit"),
        expectedArrival: data.get("expectedArrival"),
        details: data.get("details"),
        wavePaymentUrl: data.get("wavePaymentUrl"),
        resolveWavePaymentConflict: data.has("resolveWavePaymentConflict"),
        sku: data.get("sku") || form.dataset.productId
      }, state.auth.isAdmin);
      closeOverlay();
      notify(form.dataset.productId ? "Product updated." : "Product created.", "success");
    } else if (form.id === "category-form") {
      const data = new FormData(form);
      state.adminCategorySelection = await saveCategory({ id: form.dataset.categoryId, name: data.get("name"), availability: data.get("availability"), image: data.get("image"), description: data.get("description"), displayOrder: data.get("displayOrder"), active: data.has("active") }, state.auth.isAdmin);
      closeOverlay();
      notify("Category saved.", "success");
    } else if (form.id === "category-delete-form") {
      const data = new FormData(form);
      const deletedCategoryId = form.dataset.categoryId;
      const result = await removeCategory(deletedCategoryId, state.auth.isAdmin, String(data.get("targetCategoryId") || ""));
      if (state.adminCategorySelection === deletedCategoryId) state.adminCategorySelection = "";
      closeOverlay();
      notify(result.moved
        ? `Category deleted; ${result.moved} product${result.moved === 1 ? " was" : "s were"} moved safely.`
        : "Category deleted.", "success");
    } else if (form.id === "homepage-hero-form") {
      const data = new FormData(form);
      const image = homepageImageReference(data.get("heroImage"));
      if (!await homepageImageReferenceLoads(image)) throw new Error("The hero image could not be loaded. Check the URL or public asset path.");
      await saveHomepageCustomization({ heroImage: image }, state.auth.isAdmin);
      notify("Homepage hero image saved.", "success");
    } else if (form.id === "catalogue-images-form") {
      const data = new FormData(form);
      const catalogueImages = {
        men: homepageImageReference(data.get("menImage")),
        women: homepageImageReference(data.get("womenImage"))
      };
      const loaded = await Promise.all([
        homepageImageReferenceLoads(catalogueImages.men),
        homepageImageReferenceLoads(catalogueImages.women)
      ]);
      if (!loaded[0]) throw new Error("The Men catalogue image could not be loaded. Check its URL or public asset path.");
      if (!loaded[1]) throw new Error("The Women catalogue image could not be loaded. Check its URL or public asset path.");
      await saveHomepageCustomization({ catalogueImages }, state.auth.isAdmin);
      notify("Catalogue images saved.", "success");
    } else if (form.id === "website-mode-form") {
      const data = new FormData(form);
      const selectedMode = String(data.get("websiteMode") || "");
      if (selectedMode === websiteMode()) {
        notify("The website is already in that mode.", "success");
        return;
      }
      const consequence = selectedMode === "TESTING"
        ? " Visitors will see the testing page. Updated Firestore rules must be deployed to block direct catalog reads; the GitHub Pages app and static assets remain public."
        : selectedMode === "BETA"
          ? " Visitors can browse products, but customer sign-in and registration will be unavailable."
          : " Public browsing, customer registration, sign-in, and existing shopping features will be enabled.";
      if (!confirm(`Switch the website to ${selectedMode}?${consequence}\n\nAdministrator access has been verified for this session.`)) return;
      await saveWebsiteMode(selectedMode, state.auth.isAdmin);
      notify(`Website mode changed to ${selectedMode}.`, "success");
    } else if (form.id === "settings-form") {
      const data = new FormData(form);
      const banners = Array.from({ length: 3 }, (_, index) => ({
        enabled: data.has(`banner${index}Enabled`),
        eyebrow: data.get(`banner${index}Eyebrow`) || "",
        title: data.get(`banner${index}Title`) || "",
        body: data.get(`banner${index}Body`) || "",
        link: data.get(`banner${index}Link`) || "",
        cta: data.get(`banner${index}Cta`) || ""
      }));
      await saveSettings({
        storeName: data.get("storeName"),
        slogan: data.get("slogan"),
        currency: data.get("currency"),
        country: data.get("country"),
        whatsappNumber: gambianPhoneFromForm(data, "whatsappNumber", { optional: true }),
        whatsappUrl: data.get("whatsappUrl"),
        tiktokUrl: data.get("tiktokUrl"),
        announcement: data.get("announcement") || "",
        banners
      }, state.auth.isAdmin);
      notify("Store settings saved.", "success");
    } else if (form.id === "delivery-settings-form") {
      const data = new FormData(form);
      const deliveryFee = data.get("deliveryFee");
      if (deliveryFee !== "" && (!Number.isFinite(Number(deliveryFee)) || Number(deliveryFee) < 0)) {
        throw new Error("Enter a non-negative default delivery fee or leave the field empty.");
      }
      const deliveryZones = [...form.querySelectorAll("[data-delivery-zone-row]")].map(row => ({
        id: row.querySelector("[data-delivery-zone-id]").value,
        name: row.querySelector("[data-delivery-zone-name]").value.trim(),
        feeValue: row.querySelector("[data-delivery-zone-fee]").value.trim(),
        wavePaymentUrl: row.querySelector("[data-delivery-zone-wave]").value.trim()
      })).filter(zone => zone.name || zone.feeValue);
      if (deliveryZones.some(zone => !zone.name || zone.name.length > 120 || !zone.feeValue || !Number.isFinite(Number(zone.feeValue)) || Number(zone.feeValue) < 0 || !zone.wavePaymentUrl)) {
        throw new Error("Each delivery location needs a name, a valid non-negative fee, and a Wave payment link.");
      }
      if (new Set(deliveryZones.map(zone => zone.name.toLowerCase())).size !== deliveryZones.length) {
        throw new Error("Each delivery location must have a unique name.");
      }
      await saveDeliverySettings({
        deliveryWhatsAppNumber: gambianPhoneFromForm(data, "deliveryWhatsAppNumber"),
        deliveryFee: data.get("deliveryFee") || "",
        deliveryInstructions: data.get("deliveryInstructions") || "",
        deliveryZones: deliveryZones.map(zone => ({
          id: zone.id,
          name: zone.name,
          fee: Number(zone.feeValue),
          wavePaymentUrl: zone.wavePaymentUrl
        }))
      }, state.auth.isAdmin);
      notify("Delivery settings saved.", "success");
    } else if (form.id === "driver-form") {
      const data = new FormData(form);
      await saveDeliveryAgent({
        uid: data.get("uid"),
        name: data.get("name"),
        whatsappNumber: gambianPhoneFromForm(data, "whatsappNumber"),
        active: data.has("active")
      }, state.auth.isAdmin);
      form.reset();
      notify("Driver account saved. Only this UID can access its assignments.", "success");
    } else if (form.id === "announcement-form") {
      const data = new FormData(form);
      await publishAnnouncement({
        title: data.get("title"),
        type: data.get("type"),
        message: data.get("message"),
        actionLabel: data.get("actionLabel"),
        actionUrl: data.get("actionUrl")
      }, state.auth.isAdmin);
      form.reset();
      notify("In-app announcement published to all registered users.", "success");
    } else if (form.id === "amend-order-form") {
      const data = new FormData(form);
      const customerPhone = data.get("customerPhoneCarrier") || data.get("customerPhoneSubscriber")
        ? gambianPhoneFromForm(data, "customerPhone")
        : undefined;
      await saveOrderAmendment(form.dataset.orderId, {
        customerName: data.get("customerName"),
        customerEmail: data.get("customerEmail"),
        ...(customerPhone !== undefined ? { customerPhone } : {}),
        deliveryAddress: data.get("deliveryAddress"),
        customerNote: data.get("customerNote")
      }, data.get("reason"), state.auth.isAdmin);
      closeOverlay();
      notify("Order amendment approved and recorded.", "success");
    } else if (form.id === "request-review-form") {
      const data = new FormData(form);
      const priceChanged = form.dataset.hasPriceChange === "true";
      if (priceChanged && !data.has("priceAgreement")) throw new Error("Confirm the customer agreed to the changed price before accepting.");
      const result = await acceptOrderRequest(form.dataset.requestId, {
        priceAgreement: data.has("priceAgreement"),
        resolutionNote: data.get("resolutionNote")
      }, state.auth.isAdmin);
      closeOverlay();
      notify(`Request accepted as order ${result.orderNumber}. Inventory was updated atomically.`, "success");
    } else if (form.id === "checkout-form") {
      await submitCheckout(form, event.submitter?.value === "Wave" ? "Wave" : "request");
    }
    else if (form.id === "profile-form") {
      const data = new FormData(form);
      await updateCustomerProfile(state.auth.user.uid, { name: data.get("name"), phone: gambianPhoneFromForm(data, "phone", { optional: true }) });
      notify("Profile updated.", "success");
    }
  } catch (error) {
    showError(error);
  }
  finally {
    delete form.dataset.submitting;
    form.removeAttribute("aria-busy");
    restoreLoading?.();
  }
});

document.querySelector("#menu-button").addEventListener("click", () => {
  setMobileMenuOpen(menu.hidden || !menu.classList.contains("is-open"));
});
document.querySelector("#search-button").addEventListener("click", () => { location.hash = "#shop"; setTimeout(() => document.querySelector("#filter-search")?.focus(), 40); });
document.querySelector("#account-button").addEventListener("click", () => state.auth.user ? accountPage() : authModal("signin"));
document.querySelector("#cart-button").addEventListener("click", cartDrawer);
document.querySelector("#year").textContent = new Date().getFullYear();
window.addEventListener("hashchange", () => {
  window.clearTimeout(routeTransitionTimer);
  app.classList.remove("route-enter");
  route();
  window.requestAnimationFrame(() => app.classList.add("route-enter"));
  routeTransitionTimer = window.setTimeout(() => app.classList.remove("route-enter"), 260);
});
window.addEventListener("keydown", event => { if (event.key === "Escape") { closeOverlay(); setMobileMenuOpen(false); } });
window.addEventListener("scroll", updateBackButton, { passive: true });
window.addEventListener("offline", () => {
  state.offline = true;
  if (!state.catalogReady && isStorefrontRoute(state.route)) {
    state.catalogOffline = true;
    state.catalogError = "You're offline. Check your connection and try again.";
    state.catalogReconnectPending = false;
    setCatalogInteractionLock(false);
    renderCatalogGate(state.route);
  } else if (isStorefrontRoute(state.route)) state.catalogOffline = true;
  notify("You are offline. Store data may be out of date and updates will not save until you reconnect.", "error", 7000);
});
window.addEventListener("online", () => {
  state.offline = false;
  if (firebaseReady && isStorefrontRoute(state.route)) {
    beginCatalogReconnect();
    notify("Connection restored. The live store is reconnecting.", "info", 5000);
    return;
  }
  notify("Connection restored.", "success");
});
subscribeCart(() => { document.querySelector("#cart-count").textContent = getCount(); });
syncWishlistControls();
watchAuth(authState => {
  const nextUid = authState.user?.uid || null;
  if (state.currentAuthUid !== nextUid) {
    state.emailVerification.inCheckout = false;
    state.orderUnsubscribe?.(); state.customerRequestUnsubscribe?.(); state.preorderUnsubscribe?.();
    state.orderUnsubscribe = null; state.customerRequestUnsubscribe = null; state.preorderUnsubscribe = null;
    state.stopCustomerProfile?.();
    state.stopCustomerProfile = null;
    state.stopSavedProducts?.();
    state.stopSavedProducts = null;
    state.stopNotifications?.(); state.stopNotifications = null;
    state.stopCustomerDeliveries?.(); state.stopCustomerDeliveries = null;
    state.stopDriverDeliveries?.(); state.stopDriverDeliveries = null;
    state.savedProductIds = [];
    state.savedProductsReady = !nextUid;
    state.savedProductsError = "";
    state.customerProfile = null;
    state.customerProfileReady = !nextUid;
    state.customerProfileError = "";
    state.customerOrders = []; state.customerOrderRequests = []; state.customerPreorders = [];
    state.customerNotifications = []; state.announcements = []; state.announcementReads = [];
    state.customerDeliveryInfo = []; state.driverDeliveries = [];
    state.notificationsReady = !nextUid; state.notificationError = "";
    state.customerOrdersReady = !nextUid;
    state.customerOrderRequestsReady = !nextUid;
    state.customerPreordersReady = !nextUid;
    state.customerOrdersError = ""; state.customerOrderRequestsError = ""; state.customerPreordersError = "";
    state.currentAuthUid = nextUid;
  }
  if (authState.user && websiteMode() !== "FULL RELEASE" && !authState.isAdmin) {
    state.auth = { ...authState, user: null };
    void logoutCustomer().catch(showError);
    if (websiteMode() === "TESTING") restrictedModePage();
    else route();
    return;
  }
  state.auth = authState;
  syncWishlistControls();
  if (nextUid && firebaseReady && !state.stopCustomerProfile) startCustomerProfileWatch(nextUid);
  if (nextUid && firebaseReady && !state.stopSavedProducts) startSavedProductsWatch(nextUid);
  if (nextUid && firebaseReady && !state.stopNotifications) {
    state.stopNotifications = watchCustomerNotifications(nextUid, values => {
      state.customerNotifications = values.notifications;
      state.announcements = values.announcements;
      state.announcementReads = values.reads;
      state.notificationsReady = true;
      state.notificationError = "";
      renderCustomerNotifications();
    }, error => {
      state.notificationsReady = true;
      state.notificationError = errorMessageForUser(error);
      console.error("Could not load customer notifications.", error);
      renderCustomerNotifications();
    });
  }
  if (nextUid && firebaseReady && !state.stopCustomerDeliveries) {
    state.stopCustomerDeliveries = watchCustomerDeliveries(nextUid, deliveries => {
      state.customerDeliveryInfo = deliveries;
      renderCustomerOrders();
    }, error => console.error("Could not load customer delivery updates.", error));
  }
  if (nextUid && firebaseReady && !state.stopDeliveryAgent) {
    state.stopDeliveryAgent = watchDeliveryAgent(nextUid, active => {
      state.auth.isDeliveryAgent = active;
      if (active && !state.stopDriverDeliveries) {
        state.stopDriverDeliveries = watchDriverDeliveries(nextUid, deliveries => {
          state.driverDeliveries = deliveries;
          if (state.route.split("?")[0] === "driver") driverDashboard();
        }, error => showError(error));
      } else if (!active && state.stopDriverDeliveries) {
        state.stopDriverDeliveries();
        state.stopDriverDeliveries = null;
        state.driverDeliveries = [];
      }
      if (document.querySelector("#delivery-verification-form") || document.querySelector("#account-title")) accountPage();
      if (state.route.split("?")[0] === "driver") route();
    }, error => {
      state.auth.isDeliveryAgent = false;
      console.error("Could not check delivery account permissions.", error);
    });
  }
  updateMenu();
  if (authState.error) console.error("Admin access could not be verified; continuing without administrator privileges.", authState.error);
  if (authState.isAdmin) startAdminListeners();
  else {
    state.stopAdminOrders?.(); state.stopAdminPreorders?.(); state.stopAdminRequests?.();
    state.stopAdminProducts?.(); state.stopAdminPaymentLinks?.(); state.stopAdminDeliveryPaymentLinks?.();
    state.stopAdminOrders = null; state.stopAdminPreorders = null; state.stopAdminRequests = null;
    state.stopAdminProducts = null; state.stopAdminPaymentLinks = null; state.stopAdminDeliveryPaymentLinks = null;
    state.stopAdminCategories?.();
    state.stopAdminCustomers?.();
    state.stopAdminDeliveries?.(); state.stopAdminDeliveryAgents?.(); state.stopAdminAnnouncements?.();
    state.stopAdminCategories = null;
    state.stopAdminCustomers = null;
    state.stopAdminDeliveries = null; state.stopAdminDeliveryAgents = null; state.stopAdminAnnouncements = null;
    state.orders = []; state.orderRequests = []; state.preorders = [];
    state.adminProducts = []; state.productPaymentLinks = []; state.deliveryPaymentLinks = []; state.adminCategories = [];
    state.adminCustomers = [];
    state.adminDeliveries = []; state.deliveryAgents = []; state.announcements = [];
    state.orderUnsubscribe?.(); state.preorderUnsubscribe?.();
    state.orderUnsubscribe = null; state.preorderUnsubscribe = null;
  }
  if (["admin", "driver"].includes(state.route.split("?")[0])) route();
});
watchCatalog({
  onProducts(products, fromCache) {
    const previous = state.products;
    const cart = getItems();
    for (const item of cart) {
      if (item.preorder) continue;
      const oldVariant = previous.find(product => product.id === item.productId)?.variants?.find(variant => variant.id === item.variantId);
      const nextProduct = products.find(product => product.id === item.productId);
      const nextVariant = nextProduct?.variants?.find(variant => variant.id === item.variantId);
      if (oldVariant && (!nextProduct || !nextVariant || Number(nextVariant.stock) < item.quantity)) {
        notify(`${item.name} (${item.size} / ${item.color}) is no longer available in your bag quantity.`, "error", 5500);
      }
    }
    state.products = products;
    updateCatalogLoad("products", fromCache);
  },
  onCategories(categories, fromCache) {
    state.categories = categories;
    updateCatalogLoad("categories", fromCache);
  },
  onSettings(settings, fromCache) {
    state.settings = settings;
    if (!fromCache) {
      state.settingsLoadedFromServer = true;
      document.body.classList.add("live-settings-ready");
    }
    renderSocialLinks();
    state.adminLoads.settings = true;
    delete state.adminErrors.settings;
    if (state.route === "admin" && ["settings", "delivery", "trending", "homepage", "website-mode", "overview"].includes(state.adminTab)) renderAdminTab();
    updateCatalogLoad("settings", fromCache);
  },
  onError(error, collectionName) {
    state.catalogError = errorMessageForUser(error);
    console.error("Live catalogue update failed.", error);
    if (!state.catalogReady) {
      state.catalogReconnectPending = false;
      setCatalogInteractionLock(false);
      if (collectionName === "settings") {
        state.adminLoads.settings = true;
        state.adminErrors.settings = errorMessageForUser(error);
      }
      renderCatalogGate(state.route);
      if (collectionName === "settings" && state.route === "admin" && ["settings", "delivery"].includes(state.adminTab)) renderAdminTab();
    }
    else notify("Connection issue: live store data may be out of date.", "error", 6000);
  }
});
state.stopAdminOrders = null;
state.stopAdminPreorders = null;
state.stopAdminRequests = null;
state.stopAdminPaymentLinks = null;
state.stopAdminDeliveryPaymentLinks = null;
const startAdminListeners = () => {
  if (!state.auth.isAdmin || !firebaseReady || state.stopAdminOrders) return;
  for (const name of ["products", "productPaymentLinks", "deliveryPaymentLinks", "categories", "customers", "orders", "orderRequests", "preorders", "deliveries", "deliveryAgents", "announcements"]) {
    state.adminLoads[name] = false;
    delete state.adminErrors[name];
  }
  const receive = (name, callback) => values => {
    callback(values);
    state.adminLoads[name] = true;
    delete state.adminErrors[name];
    if (state.route.split("?")[0] === "admin") renderAdminTab();
  };
  const fail = name => error => {
    state.adminLoads[name] = true;
    state.adminErrors[name] = errorMessageForUser(error);
    showError(error);
    if (state.route.split("?")[0] === "admin") renderAdminTab();
  };
  state.stopAdminProducts = watchAdminCollection("products", receive("products", products => { state.adminProducts = mergeAdminPaymentLinks(products); }), fail("products"));
  state.stopAdminPaymentLinks = watchAdminCollection("productPaymentLinks", receive("productPaymentLinks", links => {
    state.productPaymentLinks = links;
    state.adminProducts = mergeAdminPaymentLinks(state.adminProducts);
  }), fail("productPaymentLinks"));
  state.stopAdminDeliveryPaymentLinks = watchAdminCollection("deliveryPaymentLinks", receive("deliveryPaymentLinks", links => {
    state.deliveryPaymentLinks = links;
  }), fail("deliveryPaymentLinks"));
  state.stopAdminCategories = watchAdminCollection("categories", receive("categories", categories => { state.adminCategories = categories; }), fail("categories"));
  state.stopAdminCustomers = watchAdminCollection("users", receive("customers", customers => { state.adminCustomers = customers; }), fail("customers"));
  state.stopAdminOrders = watchAdminCollection("orders", receive("orders", orders => { state.orders = orders; }), fail("orders"));
  state.stopAdminRequests = watchOrderRequests(receive("orderRequests", requests => { state.orderRequests = requests; }), fail("orderRequests"));
  state.stopAdminPreorders = watchAdminCollection("preorders", receive("preorders", preorders => { state.preorders = preorders; }), fail("preorders"));
  state.stopAdminDeliveries = watchAdminCollection("deliveries", receive("deliveries", deliveries => { state.adminDeliveries = deliveries; }), fail("deliveries"));
  state.stopAdminDeliveryAgents = watchAdminCollection("deliveryAgents", receive("deliveryAgents", agents => { state.deliveryAgents = agents; }), fail("deliveryAgents"));
  state.stopAdminAnnouncements = watchAdminCollection("announcements", receive("announcements", announcements => { state.announcements = announcements; }), fail("announcements"));
};
if (!navigator.onLine && firebaseReady && !state.catalogReady) {
  state.catalogOffline = true;
  state.catalogError = "You're offline. Check your connection and try again.";
}
renderSocialLinks();
route();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", finishInitialLoading, { once: true });
else finishInitialLoading();
