# Two Twenty

A responsive Two Twenty (220) clothing storefront backed by Firebase Authentication, Cloud Firestore, and callable Cloud Functions. Product imagery is served from files committed to this repository; Firebase Storage is not used.

## Run locally

```powershell
npm install
npm run dev
```

Create a static production build with `npm run build`; Vite writes it to `dist/`. `npm run preview` serves that build locally. The relative asset base supports GitHub Pages deployments from a repository subdirectory.

With Firebase CLI available in `PATH`, run `npm install --prefix functions` once and then `npm run test:firebase` to start local Auth, Firestore, and Functions emulators and verify the security rules, administrator product CRUD/stock updates, customer order isolation, duplicate submission handling, atomic stock confirmation/cancellation, legacy order status handling, and pre-orders. The test uses a demo project ID and does not access production data.

## Firebase

The supplied Firebase web configuration is in `firebase-config.ts`, and the modular Firebase SDK app is initialized once in `js/firebase.ts`. Enable Email/Password and Google authentication, create Firestore, deploy `firestore.rules`, and deploy the callable Functions. Only an administrator UID with an `admins/{uid}` document whose `role` is `admin` can enter the admin dashboard.

Follow [FIRESTORE_SETUP.md](./FIRESTORE_SETUP.md) for the full collection schema, initial administrator procedure, deployment steps, order workflow, and image-path guidance.

## Order and payment behavior

Checkout requires a signed-in customer and a payment method configured by the store administrator. Email/password customers must verify through Firebase; Google sign-in is accepted only when Firebase Auth reports a verified email and trusted Google provider metadata. It creates an authenticated callable-function order with server-calculated product-price snapshots and `Pending` status. The function uses a Firestore transaction to make repeated submissions idempotent and prevent stock from being double-confirmed. Product-specific Wave links are admin-managed; link payments remain unpaid until an administrator confirms receipt. Inventory is decremented only when an administrator confirms an order.

Delivery fees and payment methods intentionally remain unconfigured until the store supplies real values. Orders without a configured delivery fee remain pending until an administrator sets a fee and confirms them.
