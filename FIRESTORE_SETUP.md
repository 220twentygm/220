# Two Twenty Firestore setup

This project uses the Firebase project configured in `firebase-config.ts` (`twenty-10fb9`). The browser initializes Firebase once in `js/firebase.ts` and uses the modular Firebase SDK for Authentication, Firestore, and callable Functions. Product images are files in this repository; the website does not upload to Firebase Storage.

## Collections and document fields

### `products/{productId}`

- `name`, `description`, `price` (GMD number), `categoryId`
- `images`: array of repository paths such as `assets/products/black-hoodie.jpg`
- `variants`: array of `{ id, size, color, stock }`; `stock` is a non-negative integer for that exact size/colour
- `sizes` and `colors`: derived unique arrays of the variant sizes and colours
- `active`, `featured`, `newArrival`
- `createdAt`, `updatedAt`: Firestore server timestamps
- Optional: `sku`, `details`, `preorderEnabled`, `preorderLimit`, `preorderReserved`, `expectedArrival`

An active product marked `preorderEnabled` is request-only: customers cannot use normal checkout even if physical stock exists. Its pre-order limit is tracked separately from stock. Inactive products are hidden from public catalogue queries.

### `categories/{categoryId}`

- `name`, `section` (`women-clothing`, `women-accessories`, `women-footwear`, or `other`), `image` (optional repository path), `description`
- `active`, `displayOrder`
- `createdAt`, `updatedAt`: Firestore server timestamps

Category IDs are generated from the name for new categories. The admin dashboard can edit, activate/deactivate, reorder, and delete categories. Its idempotent women's-category action organizes existing matching categories rather than creating duplicate names, and supports all requested clothing, accessories, and footwear categories.

### `orders/{orderId}`

Orders are written only by the authenticated, email-verified `createOrder` callable function. Customers must verify their Firebase Authentication email before placing orders or pre-orders. New accounts receive a verification email and can resend it from the account or checkout screen. Fields include:

- `orderId`, `orderNumber`, `customerUid`
- `customerName`, `customerEmail`, `customerPhone`, `customerNote`
- `deliveryRequired`, `deliveryMethod` (`Delivery` or `Pickup`), `deliveryZone` (when configured), `deliveryAddress` (required only for delivery)
- `products`: array of product ID/name, variant ID, selected size/colour, quantity, server-read unit-price snapshot, line total, and image path
- `subtotal`, `deliveryFee`, `total`, `currency`
- `paymentMethod`, `paymentStatus` (`Unpaid`), `status` (`Pending`), `inventoryCommitted`
- `createdAt`, `updatedAt`: Firestore server timestamps

The browser does not submit trusted prices or totals. The function reads current product prices and configured payment methods. Pickup orders have a zero delivery fee and do not require an address. Delivery orders use the configured fee for the selected area; if no areas are configured, they use the default delivery fee. If neither is configured, `total` and `deliveryFee` remain `null` until an administrator reviews and confirms the order. Confirmation rechecks the area fee and current stock; stock is decremented atomically. Cancellation after confirmation restores that stock in the same kind of transaction. Repeating the same submission ID returns the existing order instead of creating a duplicate.

Allowed order statuses, in workflow order, are `Pending`, `Confirmed`, `Processing`, `Ready for Delivery`, `Delivered`, and `Cancelled`. The admin interface presents customer details and server-calculated snapshots for review before confirmation.

### `users/{uid}`

- `uid`, `fullName`, `email`, `phone`
- `createdAt`, `updatedAt`: server timestamps

Passwords are handled only by Firebase Authentication and must never be stored in Firestore.

### `users/{uid}/savedProducts/{productId}`

- `productId`
- `createdAt`: server timestamp

Only the signed-in owner can read, save, or remove their saved products. Saved products are references to public active product documents; they do not copy product prices or catalogue data.

### `admins/{uid}`

- Document ID is the Firebase Authentication UID.
- `role`: `admin`
- `createdAt`: server timestamp

Customers cannot create or edit these documents from the website. Admin status is checked against this document in the client and again in callable Functions and Firestore rules.

### `settings/store`

- `storeName`, `slogan`, `currency`, `country`, `whatsappNumber`
- `deliverySettings`: `{ deliveryWhatsAppNumber, deliveryFee, zones: [{ name, fee }], instructions }`; configured area fees take priority over the default fee
- `availablePaymentMethods`: array of methods actually offered by the store
- `socialLinks`: `{ whatsappUrl, tiktokUrl, wavePaymentUrl }` (optional HTTPS links)
- `homepage`: announcement and up to three promotional banners, each with `enabled`, `eyebrow`, `title`, `body`, `link`, and `cta`
- `updatedAt`: server timestamp

The admin Delivery Settings tab lets administrators configure Gambian delivery areas, fees, instructions, and the delivery contact's WhatsApp number. The number must use international E.164 format (for example `+2201234567`) and is used in the post-order delivery contact link. Store settings are public-readable because checkout uses the same document; only administrators may update them under `firestore.rules`. Customers select an area at checkout to see the configured delivery estimate; the callable function independently reads and applies the matching fee. Configure only areas and fees confirmed by the business. Set a default `deliveryFee` to `0` only if delivery is genuinely free; leave it unset if no default is intended. Area-specific fees take priority over the default. WhatsApp and TikTok footer buttons remain visibly marked as coming soon until HTTPS links are entered. Wave is shown at checkout but remains unavailable until a Wave link is entered and Wave is enabled in the payment-method list.

### `preorders/{preorderId}` (optional storefront feature)

Pre-order requests are separate from regular orders and physical stock. They include `customerUid`, customer contact details and delivery preference, product and variant snapshots, quantity, price/total, expected arrival, status, and server timestamps. Pre-orders are request-only and do not collect payment or reduce physical stock. The callable functions enforce configured product pre-order limits, return the existing request for a repeated submission ID, and release reserved pre-order quantity if cancelled.

## Security rules and access model

The deployable rules are in [`firestore.rules`](./firestore.rules). Publish these rules with:

```powershell
firebase deploy --only firestore:rules
```

Public visitors can query only active products and active categories; settings are publicly readable. Admins may read and write products/categories/settings. Users can read their own profile and edit only their profile fields; saved product references are owner-only. Customers can query only orders and pre-orders whose `customerUid` equals their Authentication UID. Admins can read all orders. Direct browser writes to orders, pre-orders, and administrator documents are denied; Cloud Functions use the Admin SDK after validating the caller and requested data.

## Firebase Console and deployment checklist

1. Select the existing project `twenty-10fb9` in Firebase Console.
2. Enable **Authentication → Sign-in method → Email/Password**.
3. Create a **Cloud Firestore** database in the intended production region.
4. Install/use Firebase CLI, sign in, and select this project:

   ```powershell
   firebase login
   firebase use twenty-10fb9
   ```

5. Deploy the Firestore rules and callable Functions:

   ```powershell
   firebase deploy --only firestore:rules,functions
   ```

   Cloud Functions deployment may require a billing-enabled Firebase plan. The browser calls Functions in `us-central1`, as configured in `js/firebase.ts`.
6. Configure Authentication authorized domains for the deployed site and enable Email/Password sign-in.
7. Create the first admin as described below, then sign in and configure confirmed store settings before accepting orders. The Categories tab includes an idempotent action to add the requested women's apparel, accessories, and footwear categories; use Delivery Settings to enter the current delivery contact number and confirmed local delivery fees.
8. Run `npm run build` and deploy the contents of `dist/` to the chosen static host. For GitHub Pages, ensure the repository image files are committed at the paths entered in the dashboard.

Do not deploy Storage rules or enable Firebase Storage for this site; it is not part of the image workflow.

## Create the first administrator

1. Create or locate the designated administrator account under **Firebase Console → Authentication → Users** (or register that account through the storefront).
2. Copy that account's Authentication UID. Admin authorization is attached to the UID, not the email address, so verify the UID belongs to the intended administrator.
3. Using a trusted environment authenticated to this Firebase project with Firebase Admin SDK permissions, create `admins/{UID}` using the Admin SDK server timestamp. For example, from the `functions` directory after dependencies are installed and Google Application Default Credentials are configured:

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

   Run `npm install` in `functions/` first if you need the Admin SDK locally. Use a trusted environment authenticated to this project (for example, Google Cloud Shell or Application Default Credentials). Never put service-account keys in the website or repository. Alternatively, create the document in the Firebase Console with `role` string `admin` and a `createdAt` timestamp.
4. Sign in again in the website. The Admin tab is shown only when the UID's admin document is verified. Removing that document revokes dashboard and callable-function access.

## Add product images

1. Add optimized image files to the repository, for example `assets/products/black-hoodie.jpg`.
2. Commit and deploy those files with the website. A path on a local computer is not a deployed image path.
3. In the admin product or category form, enter the path relative to the repository root. Add multiple image paths for product galleries.
4. The preview loads through Vite's `BASE_URL`, so repository-subdirectory deployments work. Invalid paths show the store fallback image and the product form refuses to save an image path that cannot be loaded.

Supported image extensions are AVIF, GIF, JPEG, PNG, and WebP. Do not enter external URLs or Windows file paths.

## Order and payment limitations

Checkout requires Firebase Authentication, a delivery/pickup choice, and an available payment method for regular orders. Delivery addresses are requested only when delivery is selected; pickup orders have no delivery fee. Orders are requests, not payment confirmations. This project has no payment processor integration and does not collect money. The administrator must review customer details, fulfilment choice, product lines, price snapshots, delivery fee, and total before setting an order to Confirmed. Configure payment and delivery details through the admin dashboard only after the business has supplied them. Pre-orders are handled separately as request-only items; they do not have a normal buy-now option.

## Verification scope

Run `npm run build` for the production build and `npm run test:firebase` for local emulator checks of rules, product CRUD/stock updates, saved-product ownership, order ownership, pickup/delivery totals, idempotency, confirmation, and cancellation. These emulator tests use a demo project ID and do not touch production. Actual storefront authentication/catalogue reads and deployed admin/order workflows still require the manual Firebase setup and deployment above. Until those are completed, the live project's existing rules may reject the app's reads and writes; the website reports those errors rather than granting broader access.
