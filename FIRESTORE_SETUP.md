# Two Twenty Firestore setup

This project uses the Firebase project configured in `firebase-config.ts` (`twenty-10fb9`). The browser initializes Firebase once in `js/firebase.ts` and uses Firebase Authentication and the Firestore client SDK. The storefront does not call Cloud Functions; their source remains in the repository as legacy code and is not part of this Spark ordering workflow. Product images are files in this repository; the website does not upload to Firebase Storage.

## Collections and document fields

### `products/{productId}`

- `name`, `description`, `price` (GMD number), `categoryId`
- `images`: array of repository paths such as `assets/products/black-hoodie.jpg`
- `variants`: array of `{ id, size, color, stock }`; `stock` is a non-negative integer for that exact size/colour
- `sizes` and `colors`: derived unique arrays of the variant sizes and colours
- `active`, `featured`, `newArrival`
- `wavePaymentUrl`: `null` for every publicly readable product. This field is retained temporarily for legacy migration only; new Wave links never belong in product documents.
- `createdAt`, `updatedAt`: Firestore server timestamps
- Optional: `sku`, `details`, `preorderEnabled`, `preorderLimit`, `preorderReserved`, `expectedArrival`

An active product marked `preorderEnabled` is request-only: customers cannot use normal checkout even if physical stock exists. Its pre-order limit is tracked separately from stock. Inactive products are hidden from public catalogue queries. The storefront queries active products whose `wavePaymentUrl` is null, matching the Firestore rule. Products with an unmigrated public link or missing/null-normalization field stay hidden from customers until an admin migrates them.

### `productPaymentLinks/{productId}`

- `productId`: matching product document ID
- `wavePaymentUrl`: exact HTTPS Wave Business link used for future accepted orders; may be empty when an admin has intentionally disabled the link
- Optional `preservedWavePaymentUrls`: up to 20 other links retained privately when the old public value and existing private value differed
- `migrationStatus`: `active`, `needs_review`, `resolved`, or `inactive`
- `updatedAt`: Firestore server timestamp

Administrators can list and manage this collection. A verified signed-in customer may read a known product link document for checkout, but cannot list the collection. The admin product editor manages the active link. Before migration, the Products tab can export a server-read JSON backup containing every product's public Wave field, every matching private record, and orphan private records. The migration requires an explicit confirmation that the backup was saved, rechecks that live link data still matches the backup, copies each legacy value in a transaction, reads the private copy back from Firestore, and only then clears the public field in a second transaction. It can resume safely from the original backup after partial completion. If a public legacy value differs from an existing private value, both are retained in this admin-only document, the product is marked `needs_review`, and checkout is blocked until an administrator explicitly selects the active link in the product editor. The other links remain preserved privately.

### `deliveryPaymentLinks/{locationId}`

- `locationId`: matching stable delivery-location ID
- `wavePaymentUrl`: fixed HTTPS Wave Business link configured for that location's delivery fee
- `updatedAt`: Firestore server timestamp

Administrators can list, create, update, and remove delivery payment links. Verified signed-in customers may read a known location link only after selecting that location at checkout; they cannot list the collection. Payment links are not stored in `settings/store`, which remains public-readable.

### `categories/{categoryId}`

- `name`, `section` (`men-clothing`, `unisex-clothing`, `women-clothing`, `women-accessories`, `women-footwear`, or `other`), `image` (optional repository path), `description`
- `active`, `displayOrder`
- `createdAt`, `updatedAt`: Firestore server timestamps

Category IDs are generated from the name for new categories. The admin dashboard can edit, activate/deactivate, reorder, and delete categories. Its idempotent women's-category action organizes existing matching categories rather than creating duplicate names, and supports all requested clothing, accessories, and footwear categories.

### `orderRequests/{requestId}`

Checkout creates a customer-owned request, not an accepted order. A verified Firebase Auth user can create a request and read only their own request history. The request is immutable to the customer after submission; only admins can update its review status. Fields include `customerUid`, Auth-derived `customerEmail`, customer contact/delivery details, `kind` (`order` or `preorder`), requested item snapshots, `status`, and timestamps. Request items and quoted prices are untrusted client input; they are never treated as accepted order values.

The request states are `Request submitted`, `Under review`, `Accepted`, and `Rejected`. Submission does not reserve stock or require payment. Reusing the same request ID does not create a second document. Users can still submit separate requests; admins review each independently.

### `orders/{orderId}`

Only an authenticated admin can create or update canonical orders in Firestore. Accepting a request uses a client-SDK transaction that rereads the request, current product records, exact variants, price, stock/pre-order capacity, and current delivery settings. It creates the order, updates request status, and adjusts product stock/pre-order reservations atomically. The deterministic order ID and request-state check make concurrent/repeated acceptance of one request fail rather than create a second order.

Accepted orders contain `customerUid`, customer/delivery details, current product and variant snapshots, admin-verified prices, subtotal, delivery fee, total, currency, `paymentStatus`, workflow `status`, `inventoryCommitted`/`preorderReserved`, exact product and delivery Wave URLs, and timestamps. Standard orders begin `Awaiting payment`; their payment is still pending. After manually checking receipt in Wave Business, an admin records `Payment confirmed`, then advances the order to `Preparing`, `Ready`, and `Completed`. Cancelling an unpaid accepted order restores its stock or pre-order capacity once. Admins may archive and restore orders using `archivedAt` and `archivedBy`; this is reversible and does not delete the order, customer history, payment details, delivery record, or amendment history.

Every submitted item field, including its quoted price, is customer-controlled. Acceptance ignores customer prices for order totals and uses current product documents. The admin must contact the customer to confirm the current item prices and delivery fee, then record that agreement in a required note before any request can be accepted. If a price changed since submission, the admin UI also highlights it. Each item must have a valid product/variant reference, positive integer quantity, matching current size/colour, and valid quote shape; unavailable products, variants, stock/capacity, or delivery details block acceptance. A changed variant or quantity requires a new customer request. Delivery status is managed through the authenticated driver assignment workflow; customer and driver verification codes are not used.

### `users/{uid}`

- `uid`, `fullName`, `email`, `phone`
- `createdAt`, `updatedAt`: server timestamps
- Email verification is maintained by Firebase Authentication, not by a client-editable profile field. Existing `emailVerified` profile values, if any, are not used to authorize orders.

Passwords are handled only by Firebase Authentication and must never be stored in Firestore.

### Legacy `emailVerificationChallenges/{uid}` records

The custom OTP implementation has been removed from the website and Functions source. Existing challenge documents are not read or deleted by the new system, and browser access remains explicitly denied so legacy records stay private. They can be removed separately after confirming they are no longer needed; this code change does not alter live Firestore data.

### `users/{uid}/savedProducts/{productId}`

- `productId`
- `createdAt`: server timestamp

Only the signed-in owner can read, save, or remove their saved products. Saved products are references to public active product documents; they do not copy product prices or catalogue data.

### Customer notifications and announcements

- `users/{uid}/notifications/{notificationId}` stores private order events; the user can read their own events and update only `readAt`.
- `announcements/{announcementId}` stores shared admin-published messages and new-product announcements so users who sign in later can still read them.
- `users/{uid}/announcementReads/{announcementId}` stores the owner's read receipt for one shared announcement.

Customers cannot create or edit shared announcements or access another user's private notifications/read receipts. Assigned drivers may create only the exact fixed-format customer notification corresponding to their delivery status, with an internal account destination; rules reject arbitrary notification copy or external URLs. Announcements are in-app only; they do not send email, SMS, or push notifications.

### Driver assignments

- `deliveryAgents/{uid}` is configured by an admin with `uid`, `fullName`, `whatsappNumber`, `active`, and timestamps.
- `deliveries/{orderId}` contains the assigned driver's dispatch details and status; only admins and the assigned driver can read it.
- `customerDeliveryInfo/{orderId}` contains customer-safe delivery progress. The assigned driver's WhatsApp link is blank until the driver accepts.

Only an admin can assign or reassign a driver, and assignment requires an order whose payment status is `Paid`. Drivers can accept/decline their own assignment and move it through permitted delivery states; they cannot access canonical orders, payment state, or inventory. Customers can read only their own delivery information. Assignment and status changes use Firestore transactions, and WhatsApp messages are prepared for admin review rather than sent automatically.

### `admins/{uid}`

- Document ID is the Firebase Authentication UID.
- `role`: `admin`
- `createdAt`: server timestamp

Customers cannot create or edit these documents from the website. Legacy challenge records do not grant verification or administrator access.

### `settings/store`

- `storeName`, `slogan`, `currency`, `country`, `whatsappNumber`
- `deliverySettings`: `{ deliveryWhatsAppNumber, deliveryFee, zones: [{ id, name, fee }], instructions }`; configured area fees take priority over the default fee. Each location's Wave URL is stored privately in `deliveryPaymentLinks/{id}`.
- Legacy `deliveryAgentUid`, `deliveryAgentEnabled`, `availablePaymentMethods`, and `waveCheckoutEnabled` values may remain in existing data; new driver assignments use `deliveryAgents/{uid}`
- `socialLinks`: `{ whatsappUrl, tiktokUrl }` (optional HTTPS links)
- `homepage`: announcement and up to three promotional banners, each with `enabled`, `eyebrow`, `title`, `body`, `link`, and `cta`
- `updatedAt`: server timestamp

The admin Delivery Settings tab lets admins add, edit, and remove Gambian delivery areas, fees, and their fixed Wave links. Customers see the configured locations and fees at checkout; selecting a location updates the displayed total. Checkout also collects the specific delivery address only when delivery is selected. The admin Drivers tab separately configures driver WhatsApp numbers. Numbers must use international E.164 format (for example `+2201234567`). Admin changes are direct Firestore SDK writes restricted by the rules. Only `settings/store` is public-readable because the catalogue/checkout uses it; do not put credentials or private payment links in the public store document.

Configure only areas and fees confirmed by the business. Set a default `deliveryFee` to `0` only if delivery is genuinely free; leave it unset if no default is intended. Area-specific fees take priority over the default. WhatsApp and TikTok footer buttons remain visibly marked as coming soon until HTTPS links are entered.

### Wave Checkout and verification

Product-specific **Wave Business links** are optional HTTPS URLs saved in `productPaymentLinks/{productId}`, not in publicly readable product data. Verified customers can read known link documents after choosing Wave at checkout; the collection cannot be listed by customers. The checkout first submits an order request, then displays each selected product link once per unit and, for delivery, the selected location's separate fixed link once. When an admin accepts a request, the exact selected links are copied into that customer's accepted order. A link is never reconstructed or augmented with an amount, product ID, or order reference. The displayed total combines the current product price and admin-configured delivery fee, but fixed Wave links do not automatically change to that calculated total; administrators must configure each Wave link for the corresponding fixed amount and manually check each receipt. Opening Wave never confirms payment. Only an admin's explicit manual confirmation after checking Wave Business changes payment status. This workflow does not use Wave API or webhook secrets.

The repository retains legacy Wave API checkout and webhook code under `functions/`, but the storefront does not invoke it and no Functions are required or deployed for this Spark architecture. Automatic Wave API checkout, verification, and webhooks are unavailable here; do not put API keys or webhook secrets in browser code.

Server-only collections:

- `waveWebhookEvents` and `waveTransactions` are legacy server-only collections; the browser is denied access.
- Delivery driver assignments are stored in the `deliveryAgents`, `deliveries`, and `customerDeliveryInfo` collections described above.
- `orders/{orderId}/amendments/{amendmentId}` is retained for legacy audit data.

### `preorders/{preorderId}` (optional storefront feature)

New pre-orders use `orderRequests/{requestId}` with `kind: "preorder"`. They do not decrement physical stock when submitted. Admin acceptance rechecks the product's preorder setting and capacity, then reserves the quantity atomically; cancelling the accepted order releases that reservation. Existing `preorders/{preorderId}` records remain readable and manageable by admins and are not migrated or deleted.

## Security rules and access model

The deployable rules are in [`firestore.rules`](./firestore.rules). They explicitly deny browser access to `emailVerificationChallenges`; profile rules also prevent customers from setting `emailVerified` or `emailVerifiedAt`. Publish these rules with:

```powershell
firebase deploy --only firestore:rules --project twenty-10fb9
```

Public visitors can query only active products whose `wavePaymentUrl` field is explicitly null, and active categories; `settings/store` is public-readable. The active-product query includes the null-field condition so Firestore can prove that each returned product is safe to expose. Admins can list/manage `productPaymentLinks` and `deliveryPaymentLinks`; verified customers can only get a known link document needed for checkout. Admins read/write products/categories/settings. Users can read their own profile, notifications, saved products, and delivery information, and can edit only their profile fields/read markers. Global announcements are admin-written and signed-in readable. Verified customers can create immutable order requests and query only requests belonging to their Auth UID. Requests are treated as untrusted until admin review. Customers can read only their own accepted orders and cannot create or modify canonical orders, prices, payment status, product stock, or admin records. Admins alone can accept requests, update stock, confirm payment, assign drivers, archive orders, and change order statuses. Drivers can read only assignments addressed to their UID and can update only permitted delivery states. Firebase Auth's trusted `email_verified` claim gates request creation; an unverified email/password account cannot bypass it by editing Firestore. Wave transaction and webhook records remain inaccessible to browser clients.

## Firebase Console and deployment checklist

1. Select the existing project `twenty-10fb9` in Firebase Console.
2. Enable **Authentication → Sign-in method → Email/Password**.
3. Create a **Cloud Firestore** database in the intended production region.
4. Configure Firebase CLI when you are ready to deploy the reviewed rules:

   ```powershell
   firebase login
   ```

5. Configure Firebase email verification:

   - In **Authentication → Sign-in method**, enable **Email/Password** and **Google**. When enabling Google, select a support email as Firebase requires. The selected address is Google-provider configuration; it does not change Firebase's default verification-email sender.
   - In **Authentication → Settings → Authorized domains**, ensure `220twentygm.github.io` is present (hostname only; do not include `https://` or `/220/`). Add it if missing. The app preserves its GitHub Pages repository path in the return URL, `https://220twentygm.github.io/220/`. For local testing, add `localhost` only if it is not already authorized. No custom domain is needed.
   - In **Project settings → General**, set the public-facing app name to **Two Twenty**. In **Authentication → Templates → Email address verification**, set the sender display name to **The 220 Team** and a clear subject such as **Your Two Twenty verification link**. Leave the sender address on Firebase's default `noreply` address and keep Firebase's default action handler; do not enter a custom sender domain or custom action URL.
   - Firebase sends and manages the built-in verification email/link. No Resend account, sending domain, API key, Cloud Functions secret, or custom email handler is required. Firebase lets you customize the sender and subject; the verification message body is Firebase-managed, so do not claim a custom HTML template or custom email text. Password-reset emails continue to use their separate Firebase template.

   The Firebase Authentication emulator does not send real email. It prints a verification action URL for testing. A successful emulator test does not confirm production email delivery; verify the Firebase template and authorized domain in Console before launch.
6. Do not enable Blaze, deploy Cloud Functions, configure Wave API secrets, or register webhooks for this Spark workflow. Product-specific Wave Business links are configured in each product by an admin and are manually reconciled.
7. Review the complete local rules with the Spark-order emulator test before publishing:

   ```powershell
   firebase emulators:exec --project demo-twotwenty --only auth,firestore "node functions/test/spark-order-emulator.mjs"
   ```

   When you explicitly approve deployment, publish only the Firestore rules:

   ```powershell
   firebase deploy --only firestore:rules --project twenty-10fb9
   ```

   The command above is provided for manual use only; no rules are deployed by this task. Existing deployed Cloud Functions, if any, are not changed or removed. The current storefront does not invoke them.
8. Configure Authentication authorized domains and the verification email template as described above.
9. Create the first admin as described below.
10. When ready to switch to private Wave-link storage, first publish the updated site through the existing GitHub Pages workflow, then deploy the reviewed Firestore rules immediately. The updated storefront filters out unnormalized products, and the rules deny customer reads of any product whose Wave field is not null. During this brief transition, old rules still expose existing legacy URLs; minimize that interval. Once both are active, sign into the admin dashboard, download and save a Wave-link backup from **Products**, then run **Back up & secure legacy links** and confirm the backup file was saved. The migration is admin-only and resumable; it re-reads live data, verifies each private copy before clearing the public field, does not overwrite differing links, and products with conflicts remain unavailable for acceptance until reviewed. Products not yet normalized are hidden from customers until migration finishes.
11. Sign in and configure confirmed store settings, product links, and delivery fees. Admin acceptance requires current stock, price and variant to match, plus a recorded customer agreement to current item prices and delivery fees.
12. Run `npm run build` and deploy the site through the existing GitHub Pages workflow. Firebase Hosting and Cloud Functions are not required.

Do not deploy Storage rules or enable Firebase Storage for this site; it is not part of the image workflow.

## Create the first administrator

1. Create or locate the designated administrator account under **Firebase Console → Authentication → Users** (or register that account through the storefront).
2. Copy that account's Authentication UID. Admin authorization is attached to the UID, not the email address, so verify the UID belongs to the intended administrator.
3. Using Firebase Console or a trusted environment authenticated to this Firebase project, create `admins/{UID}` with `role: "admin"`. Never put service-account credentials in the website or repository.

   ```js
   const { initializeApp } = require("firebase-admin/app");
   const { getFirestore, FieldValue } = require("firebase-admin/firestore");

   (async () => {
     initializeApp({ projectId: "twenty-10fb9" });
     const uid = "PASTE_AUTHENTICATION_UID";
     await getFirestore().doc(`admins/${uid}`).set({
       role: "admin",
       createdAt: FieldValue.serverTimestamp()
     });
     console.log("Administrator authorized.");
   })().catch(error => {
     console.error(error);
     process.exitCode = 1;
   });
   ```

   This is manual administrator provisioning only; the browser is denied writes to `admins`. A timestamp field is optional for authorization.
4. Sign in again in the website. The Admin tab is shown only when the UID's admin document has `role: "admin"`. Removing that document revokes dashboard access.

## Add product images

1. Add optimized image files to the repository, for example `assets/products/black-hoodie.jpg`.
2. Commit and deploy those files with the website. A path on a local computer is not a deployed image path.
3. In the admin product or category form, enter the path relative to the repository root. Add multiple image paths for product galleries.
4. The preview loads through Vite's `BASE_URL`, so repository-subdirectory deployments work. Invalid paths show the store fallback image and the product form refuses to save an image path that cannot be loaded.

Supported image extensions are AVIF, GIF, JPEG, PNG, and WebP. Do not enter external URLs or Windows file paths.

## Order and payment limitations

This intentionally trades instant checkout automation for a secure free workflow. Customer submissions are requests; inventory is not reserved until an admin accepts. Price/stock checks and inventory updates are atomic within the acceptance transaction. Multi-product orders may need separate Wave payments. Product links do not automatically populate order amounts/details; an administrator must check the Wave Business account and manually confirm payment. There is no automatic Wave API verification, webhook, email notification, delivery-agent verification, or server-side anti-spam/idempotency service. Customer status updates appear in their account; use the configured support channel for direct follow-up. Existing order and preorder documents are retained.

## Verification scope

Run `npm run build` and `firebase emulators:exec --project demo-twotwenty --only auth,firestore "node functions/test/spark-order-emulator.mjs"` for the Spark-only ordering and rules checks. The emulator test uses a demo project ID and does not touch production. It checks verified/unverified requests, customer/admin access, request idempotency, multi-product prices and Wave links, concurrent acceptance, manual payment confirmation, inventory cancellation, and pre-order reservation. It validates the existing Google verification helper with verified/unverified provider examples; it does not perform a real Google OAuth popup. The emulator does not deliver Firebase emails or call Wave. Check production Google sign-in/email delivery and actual Wave payment handling manually; no such production tests are performed here.
