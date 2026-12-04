# Two Twenty background notifications

The storefront remains on GitHub Pages and Firebase Spark. Background delivery uses Firebase Cloud Messaging (FCM) from a Cloudflare Workers Free scheduled worker; it does not deploy Firebase Cloud Functions or require Blaze.

The browser creates an FCM subscription after a verified customer enables **Allow Notifications**. The subscription is stored in the owner-restricted `pushSubscriptions` collection. Admin workflows create validated records in `pushEvents` in the same Firestore transaction as the related order, payment, product, or announcement update. The Worker polls that outbox once a minute, checks the destination record, sends through FCM HTTP v1, retries temporary failures, and removes expired FCM tokens. The Worker has no public notification-send endpoint.

## One-time setup

### Firebase

1. In Firebase Console for `twenty-10fb9`, enable **Firebase Cloud Messaging API** and **FCM Registration API**.
2. In Project settings → Cloud Messaging → Web configuration, generate a Web Push certificate key pair. The **public** VAPID key is used by the browser; never put the private VAPID key in this repository.
3. In Google Cloud IAM, create a dedicated service account for the Worker. Grant it only the access needed to read/update Firestore notification records and send FCM messages (`Cloud Datastore User` and `Firebase Cloud Messaging API Admin`, or a narrower custom role). The service account is privileged; do not reuse it for other applications.
4. Generate a JSON key for that service account and keep it outside the repository. Do not paste it into chat, GitHub source, or a `.env` file committed to Git.
5. Review and deploy the Firestore rules:

   ```powershell
   firebase deploy --only firestore:rules
   ```

### Cloudflare Worker

Use a Cloudflare account on the Workers Free plan. From the repository root:

```powershell
npx wrangler@latest login
npx wrangler@latest secret put GOOGLE_SERVICE_ACCOUNT_JSON --config worker/wrangler.jsonc
npx wrangler@latest deploy --config worker/wrangler.jsonc
```

Paste the service-account JSON only into Wrangler's secure terminal prompt. The Worker configuration already identifies the Firebase project, GitHub Pages base URL, and one-minute cron schedule; it contains no private keys. A deployment creates the scheduled Worker but does not publish or alter the storefront.

### GitHub Pages browser key

In the repository's GitHub **Settings → Secrets and variables → Actions → Variables**, add:

- Name: `FIREBASE_VAPID_KEY`
- Value: the public Web Push key from Firebase Cloud Messaging settings

Then run the Pages workflow again (Actions → Deploy to GitHub Pages → Run workflow). This public VAPID key is safe to include in the generated browser build; the VAPID private key and Google service-account key are not.

## Customer and admin behavior

- Customers must be signed in with a verified email. Each browser/device has its own subscription; disabling notifications marks that device inactive and unsubscribes its browser token.
- Payment approval/rejection, accepted orders, order and pre-order status changes, newly published products, zero-to-positive variant restocks, and all store-wide announcements enter the durable Firestore outbox.
- Product and order messages use the current product/order records and link to the relevant storefront page. The Worker will not send an event for an inactive product, a product that is still sold out, or an invalid source record.
- The Worker retries transient send failures with backoff and marks repeatedly failing events as failed. FCM `UNREGISTERED` tokens are removed. Check `pushEvents` in Firestore and the Cloudflare Worker logs if delivery needs investigation.
- The notification sound, display, and delivery time are controlled by the browser/device. On iOS/iPadOS, web push requires a supported iOS version and the site to be installed to the Home Screen. Permission must be allowed on each device.

## Free-plan limitations and verification

This design uses no paid Firebase service. FCM web messaging is no-cost; Cloudflare Workers Free currently allows 100,000 requests per day and 10 ms CPU per scheduled invocation. The one-minute poll consumes at most 1,440 scheduled invocations per day before event delivery work. Events are processed in small pages to stay within free Worker subrequest limits. Cloudflare Free has finite quotas and no delivery SLA; quota exhaustion, device/browser policies, or third-party push-service delays can postpone or prevent delivery.

The Worker only observes changes written through the storefront's protected admin workflows. Editing order/product documents directly in the Firebase Console does not create an outbox event. The Worker is not deployed by the GitHub Pages workflow.

Run local checks with:

```powershell
npm run test:push-worker
npm run build
npm run test:firebase
```

These checks do not prove delivery to a real closed device. End-to-end background delivery can be verified only after completing the Firebase/Cloudflare/GitHub setup, enabling notifications on a real supported device, closing the site, and triggering an admin workflow.
