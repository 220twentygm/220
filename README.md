# Two Twenty

A responsive Two Twenty (220) clothing storefront hosted on GitHub Pages and backed by Firebase Authentication and Cloud Firestore on the Spark plan. The storefront does not call Cloud Functions. Product imagery is served from files committed to this repository; Firebase Storage is not used.

The homepage separates Men and Women catalogues from product categories. Administrators assign products to a catalogue, manage categories (including Coming soon listings), and set catalogue tile imagery from the Homepage tab.

## Run locally

```powershell
npm install
npm run dev
```

Create a static production build with `npm run build`; Vite writes it to `dist/`. `npm run preview` serves that build locally. The relative asset base supports GitHub Pages deployments from a repository subdirectory.

With Firebase CLI available in `PATH`, run:

```powershell
firebase emulators:exec --project demo-twotwenty --only auth,firestore "node functions/test/spark-order-emulator.mjs"
```

This uses only local Auth and Firestore emulators and verifies request access, admin-only acceptance, price/stock rechecks, duplicate acceptance protection, payment status, inventory transactions, multi-product Wave links and pre-order reservations. It does not access production data.

## Firebase

The supplied Firebase web configuration is in `firebase-config.ts`, and the modular Firebase SDK app is initialized once in `js/firebase.ts`. Enable Email/Password and Google authentication and create Firestore. Review the proposed `firestore.rules` and publish them manually when ready. Do not deploy Cloud Functions for this Spark architecture. Only an administrator UID with an `admins/{uid}` document whose `role` is `admin` can enter the admin dashboard.

Follow [FIRESTORE_SETUP.md](./FIRESTORE_SETUP.md) for the full collection schema, initial administrator procedure, deployment steps, order workflow, and image-path guidance.

Follow [PUSH_NOTIFICATIONS_SETUP.md](./PUSH_NOTIFICATIONS_SETUP.md) to enable optional background web push using Firebase Cloud Messaging and Cloudflare Workers Free. The storefront includes a device-level notification toggle and durable admin-event outbox; background delivery remains inactive until the public VAPID key, Firestore rules, service-account secret, and scheduled Worker are configured.

## Order and payment behavior

Checkout requires a signed-in customer whose Firebase Auth email is verified. Google sign-in is accepted only when Firebase Auth reports a verified email and trusted Google provider metadata. Submitting checkout creates an immutable, customer-owned order request; it is not an accepted order, does not reserve stock, and does not require payment. Requests appear in the customer account and admin dashboard. An administrator reviews the request, rechecks current prices, variants, stock and delivery fees, then atomically creates the accepted order and updates inventory. A request can be accepted only once. Customer-submitted prices are untrusted, so the admin must confirm current item prices and delivery fees with the customer and record their agreement before accepting any request; unavailable variants or stock block acceptance until resolved.

Product-specific Wave links are kept in an admin-only Firestore collection, not in public product records. After acceptance, the exact selected link(s) are copied into that customer's order and shown in their account; other customers cannot read the private link collection or order. The admin Products tab includes a resumable migration for existing public links and requires review if it finds different values. Links are not modified; a multi-product order can require separate payments. Clicking a link never confirms payment. An administrator manually confirms receipt before preparing the order. Drivers can access only admin-assigned deliveries after payment is confirmed; customers see the driver's WhatsApp contact after acceptance. In-app notifications and shared announcements persist in Firestore; optional background push is delivered separately through the configured Worker.
