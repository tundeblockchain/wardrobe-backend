# Digital Wardrobe Backend

Serverless AWS backend for the Digital Wardrobe app. Infrastructure is defined with AWS CDK in TypeScript.

The Flutter app authenticates with Firebase. This API validates Firebase ID tokens and stores application data in AWS.

## What this starter includes

| Resource | Purpose |
| --- | --- |
| HTTP API Gateway | Public API with a Firebase Lambda authorizer |
| Lambda (domain handlers) | Health, me (entitlement / clear content / delete account), billing (public plans catalog, Stripe Checkout + customer portal), Stripe webhook, events (job-done inbox + FCM devices), wardrobes, items, outfits, shares (item/outfit share tokens + public preview), recommendations, shopping-links, uploads, wishlist, AI profiles, processing, outfit-render, Superwall entitlements webhook |
| DynamoDB | Single-table design (`PK` / `SK`) |
| S3 | Private media bucket with CORS for pre-signed uploads |
| SQS + DLQ | Async clothing-item processing + outfit try-on / render pipelines |
| CloudWatch | Lambda logs plus SQS depth, oldest-message, and DLQ alarms |
| Secrets Manager | Firebase project ID, Firebase Admin service account (account delete), optional Firebase FCM service account, Gemini background-removal, Gemini garment-classification, Gemini colour-detection, Gemini try-on, OpenAI recommender, OpenAI shopping keywords, Bright Data SERP, Resend support mail, Superwall webhook credentials, Stripe billing credentials (separate test and live placeholders), Meta Conversions API, and TikTok Events API |

Working in this first cut:

- `GET /health` (no auth)
- `GET /me` (entitlement for Flutter WARDROBE-90)
- `GET /billing/plans` (public Stripe price catalog for the web Pricing page; no Firebase auth; WARDROBE-207)
- `POST /billing/checkout-session` (Stripe Checkout for web Basic / Premium; optional `interval` monthly/yearly; WARDROBE-189 / WARDROBE-196)
- `POST /billing/portal-session` (Stripe Billing Portal for an existing Stripe subscriber; WARDROBE-191)
- `POST /billing/stripe-webhook` (Stripe-signed subscription webhook; no Firebase auth; WARDROBE-190)
- `DELETE /me/content` (clear content; keeps account + entitlement)
- `DELETE /me` (cancel Stripe subscriptions first, then best-effort store cancel, revoke entitlement, delete AWS data + Firebase Auth user; Flutter WARDROBE-154 / WARDROBE-192)
- `POST /webhooks/superwall` (Svix-signed Superwall subscription updates; no Firebase auth)
- Wardrobe CRUD
- Clothing item CRUD (nested under a wardrobe); create enqueues `PROCESS_WARDROBE_ITEM` and returns `PENDING`; `POST .../items/{itemId}/reprocess` re-enqueues a `FAILED` item (WARDROBE-123). `GET /items/{itemId}` is the web by-id read (WARDROBE-173).
- Move / copy a clothing item to another owned wardrobe (WARDROBE-118; Flutter WARDROBE-119)
- Outfit CRUD (nested under a wardrobe) plus async try-on / render (`PENDING` → worker → `READY` / `FAILED`). `GET /outfits` lists across the caller's wardrobes (WARDROBE-173).
- Outfit worn-on log (date-only entries for calendar / habit; Flutter WARDROBE-121)
- Owner-only outfit recommendations for paid tiers (Basic and Premium; WARDROBE-229 / WARDROBE-233 / WARDROBE-235; derived, never auto-saved). Basic and Premium are not product-capped.
- Related shopping links (OpenAI image→keywords + Bright Data SERP; item, wish, and Home routes; Free/Basic/Premium — not entitlement-gated)
- Share links for a single clothing item or outfit (WARDROBE-126; Flutter WARDROBE-128 / Frontend WARDROBE-127). Growth feature — Free/Basic/Premium, not entitlement-gated. Public preview is unauthenticated.
- `POST /uploads` (S3 pre-signed PUT URL for clothing items)
- Wish list CRUD (WARDROBE-244): per-user `WISH` entity, all tiers including Free, 500-wish abuse cap, acquire into a wardrobe as a real clothing item
- Virtual Profile CRUD plus PERSONAL reference-image presign/attach, explicit main photo (`mainImageKey`), optional display `label` / `notes` (WARDROBE-158), seeded GENERIC_MODEL catalog, and short-lived `frontImageUrl` on list/get (WARDROBE-73 / WARDROBE-157). PERSONAL create/list/get/mutate is Premium (`assertPremiumAi` / `ENTITLEMENT_AI_REQUIRED`, WARDROBE-160). GENERIC_MODEL catalog reads stay ungated. API paths stay `/ai-profiles`.
- Outfit and item try-on worker (Gemini `generateContent` image; writes unique `renders/{renderId}.png` keys and appends them to outfit / item history)
- Processing worker (Dynamo-validated `PENDING` → `PROCESSING` → `READY` / `FAILED`; exhausted retries and the DLQ write `FAILED` so Flutter is never stuck on `PROCESSING`; background removal writes `processed.png`; classification and colour detection persist under `ai`)
- Job-done inbox (`GET /me/events` + ack) so Flutter can stop blind-polling when item processing or try-on finishes (WARDROBE-114 / Flutter WARDROBE-115). Optional FCM push when `wardrobe/{stage}/firebase-fcm` is a real service-account JSON.

## Prerequisites

- Node.js 22+
- AWS CLI configured with credentials
- An AWS account that can deploy CDK stacks
- A Firebase project (needed for authenticated routes)

## Setup

```bash
npm install
```

`cdk.json` is gitignored. Copy the example if you want a local file:

```bash
cp cdk.json.example cdk.json
```

If `cdk.json` is missing, `npm run synth` / `npm run deploy` generate it from `cdk.json.example`.

The Firebase project ID is stored in Secrets Manager, not CDK context. After the stack deploys, set the secret. Authenticated routes start working without another deploy (the authorizer reads the secret at runtime):

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/firebase-project-id \
  --secret-string "your-actual-firebase-project-id"
```

Optional FCM job-done push (WARDROBE-114) uses a **different** secret. The authorizer only needs the project ID. Push needs a Firebase **service-account JSON** (FCM HTTP v1). The in-app event API works if you leave the generated placeholder — workers skip push and never 5xx. Never commit the JSON.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/firebase-fcm \
  --secret-string file://firebase-fcm-service-account.json
```

Standard Google fields (`project_id`, `client_email`, `private_key`) or camelCase (`projectId`, `clientEmail`, `privateKey`) are accepted. Extra Google service-account fields (`type`, `private_key_id`, …) are ignored. The processing and outfit-render Lambdas read `FIREBASE_FCM_SECRET_ARN` at runtime. Support reply push (WARDROBE-286 / WARDROBE-290) reads the same secret by name.

Account delete (`DELETE /me`, WARDROBE-154) uses a **different** secret for the Firebase Admin SDK. After deploy, replace the generated placeholder with a Firebase **service-account JSON** that can call `auth().deleteUser`. Authenticated `DELETE /me` will wipe AWS data first, then delete the Auth user. Never commit the JSON.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/firebase-admin \
  --secret-string file://firebase-admin-service-account.json
```

Expected JSON is the standard Google service-account file (`type`, `project_id`, `private_key`, `client_email`, …). CamelCase (`projectId`, `clientEmail`, `privateKey`) is also accepted. The same JSON used for `wardrobe/{stage}/firebase-fcm` may be reused if that account has Firebase Authentication Admin; keep the two secret IDs separate so FCM can stay optional. `MeFn` reads `FIREBASE_ADMIN_SECRET_ARN` at runtime.

Background removal uses **Google Gemini** (`generateContent` image edit). After deploy, replace the generated placeholder with a Gemini API key. A plain key is enough (default model `gemini-2.5-flash-image`); JSON can override `model` and `endpoint`. Never commit the key.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-background-removal \
  --secret-string '{"apiKey":"your-gemini-api-key","model":"gemini-2.5-flash-image"}'
```

A raw key string also works:

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-background-removal \
  --secret-string "your-gemini-api-key"
```

Optional CDK context / env `geminiModel` / `GEMINI_MODEL` and `geminiEndpoint` / `GEMINI_ENDPOINT` override the secret when you need a different Gemini image model or a proxy URL. The processing Lambda reads `BACKGROUND_REMOVAL_SECRET_ARN` at runtime.

**Background removal is off by default** (`BACKGROUND_REMOVAL_ENABLED=false`, WARDROBE-62). Gemini image-edit often returns no image, which used to fail add-item with `Gemini did not return an image for background removal.` When the flag is off the worker skips Gemini bg-removal entirely, does not fail the item for that reason, and continues classify / colour using the **original** image. The item still reaches `READY` with `originalKey` / `originalImageUrl`.

To turn background removal **on** for a deployed stage (after Reviewer squash-merge + your deploy):

```bash
# At synth/deploy (preferred — survives the next CDK deploy)
BACKGROUND_REMOVAL_ENABLED=true npm run deploy -- -c stage=prod
# or
npx cdk deploy --app "node -r ts-node/register/transpile-only bin/app.ts" \
  -c stage=prod -c backgroundRemovalEnabled=true
```

Console fallback (overwritten the next time you deploy unless CDK context/env is also set): AWS Lambda → `ProcessingFn` → Configuration → Environment variables → set `BACKGROUND_REMOVAL_ENABLED` to `true`. Allowed on values: `true`, `1`, `yes`, `on` (case-insensitive). Anything else, including unset, is off.

Garment classification uses **Google Gemini** (`generateContent` image + text). After deploy, replace the generated placeholder with a Gemini API key. The classifier secret is **API key only** — do not add a `model` field and do not edit the secret to pick a model. Classify is hardcoded to `gemini-3.1-flash-lite` (`/v1beta/models/gemini-3.1-flash-lite:generateContent`). It does not remap onto Gemini 2.5 (`gemini-2.5-flash` / `gemini-2.5-flash-lite` 404 for new API keys). The request matches Interior-design-backend: `?key=` query auth and `content-type: application/json` only (no `x-goog-api-key`). Never commit the key.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-classifier \
  --secret-string "your-gemini-api-key"
```

Optional CDK context / env `geminiClassifierEndpoint` / `GEMINI_CLASSIFIER_ENDPOINT` keeps a custom (non-Google) proxy URL. The processing Lambda reads `AI_CLASSIFIER_SECRET_ARN` at runtime. Do not reuse `GEMINI_MODEL` here — that override is for background-removal's image-edit model.

Colour / category detection uses **Google Gemini** (`generateContent` image+text). After deploy, replace the generated placeholder with a Gemini API key. The colour secret is **API key only** — same hardcoded model as classify (`gemini-3.1-flash-lite`). Never commit the key.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-colour \
  --secret-string "your-gemini-api-key"
```

The processing Lambda sets `COLOUR_DETECTOR_STRATEGY=gemini` by default. Override at synth/deploy with CDK context `colourDetectorStrategy` or env `COLOUR_DETECTOR_STRATEGY=http` to keep the vendor-agnostic HTTP hook. Optional `geminiColourEndpoint` / `GEMINI_COLOUR_ENDPOINT` keeps a custom proxy URL. The processing Lambda reads `AI_COLOUR_DETECTOR_SECRET_ARN` at runtime.

Outfit recommendations (WARDROBE-28) default to OpenAI chat (`RECOMMENDER_STRATEGY=openai` on the recommendations Lambda). After deploy, replace the generated placeholder (never commit the key). A raw API key is enough; JSON may also set `model` / `endpoint`:

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/ai-recommender \
  --secret-string '{"apiKey":"sk-your-openai-key","model":"gpt-4.1-mini"}'
```

```bash
# raw key also works — model defaults to gpt-4.1-mini, endpoint to OpenAI chat completions
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/ai-recommender \
  --secret-string "sk-your-openai-key"
```

Virtual try-on / outfit render (WARDROBE-47) uses **Google Gemini** (`generateContent` image). After deploy, replace the generated placeholder with a Gemini API key. A plain key is enough (default model `gemini-3.1-flash-image`); JSON can override `model` and `endpoint`. Never commit the key.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-try-on \
  --secret-string '{"apiKey":"your-gemini-api-key","model":"gemini-3.1-flash-image"}'
```

A raw key string also works:

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-try-on \
  --secret-string "your-gemini-api-key"
```

Optional CDK context / env `geminiTryOnModel` / `GEMINI_TRY_ON_MODEL` and `geminiTryOnEndpoint` / `GEMINI_TRY_ON_ENDPOINT` override the try-on secret when you need a different Gemini image model or a proxy URL. The outfit-render Lambda reads `GEMINI_TRY_ON_SECRET_ARN` at runtime. Do not reuse `GEMINI_MODEL` here — that override is for background-removal.

If this is the first CDK app in the account/region:

```bash
npx cdk bootstrap
```

## Deploy

```bash
npm run synth
npm run deploy
```

The deploy output includes `ApiUrl`. Health check:

```bash
curl https://{api-id}.execute-api.{region}.amazonaws.com/health
```

Authenticated calls need a Firebase ID token:

```http
Authorization: Bearer <firebase-id-token>
```

```bash
curl -H "Authorization: Bearer $TOKEN" \
  https://{api-id}.execute-api.{region}.amazonaws.com/wardrobes
```

## API

### Health

```http
GET /health
```

### Account (entitlement / clear content / delete)

Identity comes from the Firebase authorizer (`getUserId`). Body or query `userId` is ignored.

```http
GET    /me
DELETE /me/content
DELETE /me
GET    /me/events
POST   /me/events/ack
POST   /me/events/{eventId}/ack
PUT    /me/devices
DELETE /me/devices/{deviceId}
```

`GET /me` returns the Flutter entitlement DTO (WARDROBE-91). See **Entitlements** below. Stripe webhooks (WARDROBE-190) do not add fields to this DTO.

### Billing

```http
GET  /billing/plans
POST /billing/checkout-session
POST /billing/portal-session
POST /billing/stripe-webhook
```

`GET /billing/plans` is public (WARDROBE-207; no Firebase authorizer). `POST /billing/checkout-session` and `POST /billing/portal-session` are Firebase-auth (WARDROBE-189 / WARDROBE-191). `POST /billing/stripe-webhook` is public — Stripe-Signature only, no Firebase authorizer. See **Stripe billing**.

`DELETE /me/content` wipes the caller's wardrobes, items, outfits, worn-on dates, wishes, personal AI profiles, job-done events, FCM device tokens, and share-link tokens in DynamoDB, then best-effort delete S3 objects under `users/{uid}/` (uploads, processed images, wish-list images, Virtual Profile refs, Virtual Try On renders). Seeded `GENERIC_MODEL` catalog rows are never deleted. Individual S3 failures are logged and counted; they do **not** fail the request if DynamoDB is clean. An already-empty account still returns `200`. Hard Dynamo / S3 setup failures return `500` `INTERNAL_ERROR`. Missing or invalid tokens return `401` `UNAUTHENTICATED`.

`DELETE /me` cancels any active Stripe subscription for the account first (WARDROBE-192), then does the same wipe (plus PROFILE + ENTITLEMENT), attempts best-effort App Store / Play cancel, and deletes the Firebase Auth user with the Admin SDK. A Stripe cancel failure **does not** delete the account (`503` `BILLING_CANCEL_FAILED`). S3 failures **do** fail the request (`500` `ACCOUNT_DELETION_FAILED`) so the client can retry. Success is returned only after Auth delete succeeds.

Job-done inbox and device registration (WARDROBE-114 / Flutter WARDROBE-115) are documented under **AI job-done events**.

| Endpoint | Keeps Firebase Auth user | Keeps entitlement | Cancels store subscription | Flutter next step |
| --- | --- | --- | --- | --- |
| `DELETE /me/content` | Yes (`keepAccount: true`) | Yes | No | Session may stay; user starts with empty wardrobes |
| `DELETE /me` | No — server calls Firebase Admin `auth().deleteUser` | No (revoked before wipe) | Stripe: required (fail-closed). App Store / Play: best-effort | On `200 { "deleted": true }`, clear local state and sign out |

Success body (`200`) for **`DELETE /me/content`** is unchanged (WARDROBE-36):

```json
{
  "keepAccount": true,
  "deletedWardrobes": 1,
  "deletedItems": 2,
  "deletedOutfits": 1,
  "deletedAiProfiles": 1,
  "deletedS3Objects": 3,
  "s3Failures": 0
}
```

#### Account delete (WARDROBE-154) — Flutter contract

```http
DELETE /me
Authorization: Bearer <firebase-id-token>
```

No body. Identity comes from the Firebase authorizer. Body / query `userId` is ignored.

**Do not** delete the Firebase Auth user on the client. Do not require a recent login. On `200`, clear local state, sign out, and show confirmation.

Server order (Stripe cancel first, then data, Auth last — safe to retry):

1. Load `USER#{uid}/ENTITLEMENT` if present and `USER#{uid}/PROFILE.stripeCustomerId` if present.
2. If `stripeCustomerId` is set, list that customer's Stripe subscriptions with status `active` / `trialing` / `past_due` and **cancel each immediately** (`subscriptions.cancel`, not `cancel_at_period_end`) using idempotency key `account-delete-cancel-{subscriptionId}`. Uses `getStripeConfig` / `getStripeClient` (WARDROBE-187 secret). Superwall `stripeSecretKey` is a compatibility fallback only. No `stripeCustomerId`: skip Stripe cancel and continue. No matching subs, `resource_missing`, or already-canceled: proceed. Stored `stripeCustomerId` with empty / placeholder / unavailable Stripe config, or any other Stripe cancel failure: **stop** — `503` `BILLING_CANCEL_FAILED`, nothing is deleted.
3. Attempt App Store / Play store cancel when the backend can. Superwall has no cancel API. **App Store and Play subscriptions cannot be cancelled by this server** when store APIs are unavailable or Apple-only — entitlement is still revoked; the user may need Settings → Subscriptions to stop billing. This is not faked as a successful store cancel. Store-purchase (ios / android) behaviour is unchanged: cancel failure does **not** block delete.
4. Delete all caller-owned Dynamo rows (wardrobes, items, outfits, worn-on, wishes, personal Virtual Profiles, try-on metadata on those rows, shopping cache, job-done events, FCM devices, share links, PROFILE, ENTITLEMENT) using paginated queries and batched `BatchWriteItem` (25). Seeded `GENERIC_MODEL` rows are never deleted.
5. Delete every S3 object under `users/{uid}/` (originals, processed / background-removed images, wish-list images, Virtual Profile images, Virtual Try On renders). Paginated list + batched delete. Failures fail the request.
6. Write a short-lived `USER#{uid}/DELETION` marker, then `firebase-admin` `auth().deleteUser(uid)`. `auth/user-not-found` is treated as success. The marker is removed after Auth delete.
7. Return `200` only when every step above succeeded. Success body is still `{ "deleted": true }`.

Idempotent: a retry after partial failure continues and finishes. A call after full success (token still valid) returns `200` again. Very large accounts are chunked; `MeFn` timeout is 29s (API Gateway max). If an account could exceed that, treat `ACCOUNT_DELETION_FAILED` as retryable or follow up with an async worker — this handler stays inside the 29s limit.

`200` body:

```json
{
  "deleted": true
}
```

This replaces the WARDROBE-102 / WARDROBE-103 success body (wipe counts and `subscription` are no longer returned). `DELETE /me/content` is **unchanged**.

Errors use the existing `{ "error": { "code", "message" } }` envelope. Account-delete errors also include `retryable`:

| Status | `error.code` | When | `retryable` |
| --- | --- | --- | --- |
| `401` | `UNAUTHENTICATED` or `UNAUTHORIZED` | Missing or invalid Firebase token (same as other owner routes) | omitted |
| `503` | `BILLING_CANCEL_FAILED` | Stripe cancel failed, including a stored `stripeCustomerId` when Stripe is empty / placeholder / unavailable. Account data and Auth are untouched so a retry cannot leave a paying subscription behind. | `true` |
| `500` | `ACCOUNT_DELETION_FAILED` | Dynamo / S3 (or other data) step failed. Auth user is still present. | `true` |
| `502` | `AUTH_DELETION_FAILED` | AWS data is gone; Firebase Auth delete failed (including a missing / placeholder Admin secret). | `true` |

Example error:

```json
{
  "error": {
    "code": "ACCOUNT_DELETION_FAILED",
    "message": "Account media could not be deleted. Please try again.",
    "retryable": true
  }
}
```

Flutter:

1. Call `DELETE /me` with the current ID token.
2. On `200 { "deleted": true }`, clear local state and sign out. Do not call Firebase `deleteUser` on the device.
3. On `BILLING_CANCEL_FAILED` (WARDROBE-152): sign the user out, return to login, and show a try-again message. Account data was not deleted.
4. On `ACCOUNT_DELETION_FAILED` or `AUTH_DELETION_FAILED` (`retryable: true`), offer Retry. Do not sign out.
5. App Store / Play billing may continue until the user cancels in store settings. Show that copy in the confirm dialog if needed — the API no longer returns `subscription.status`.

Store cancel capabilities (do not invent product IDs):

| Store | Server cancel? | What this stack does |
| --- | --- | --- |
| Superwall | No cancel API | Webhook already writes `ENTITLEMENT`. Not used to cancel. Server entitlement is deleted. |
| App Store | No developer-initiated cancel (user must use Settings → Subscriptions) | Skip HTTP. Entitlement still revoked. Not reported as a successful store cancel. |
| Play Store | Immediate revoke (`subscriptionsv2.revoke`) or period-end cancel | Attempted when optional Play credentials are present. Token is Superwall's `originalTransactionId`, which is an Apple-style subscription id analog — **not** reliably a Play purchase token. Google 4xx is logged and ignored for the HTTP outcome. |
| Stripe | Immediate `subscriptions.cancel` for `active` / `trialing` / `past_due` on `PROFILE.stripeCustomerId` | Dedicated WARDROBE-187 secret via `getStripeConfig` / `getStripeClient` (`MeFn` already has the grant). Superwall `stripeSecretKey` is a compatibility fallback only. Skip Stripe cancel only when there is no `stripeCustomerId`. Stored customer id with empty / placeholder / unavailable Stripe, or any cancel failure: `503` `BILLING_CANCEL_FAILED` and does **not** delete. |

If Play cancel credentials are missing or Play HTTP fails, the handler still deletes AWS data + entitlement + the Auth user. If the account has a stored `stripeCustomerId` and Stripe cannot cancel (unconfigured secret or API failure), the handler does **not** delete. CloudWatch **WARN** / **ERROR** on cancel (`status`, `reason` — no secrets / tokens / private keys).

Optional Play (and legacy Stripe fallback) fields live on the **existing** Superwall secret `wardrobe/{stage}/superwall`. Stripe account-delete cancel prefers the dedicated secret `wardrobe/{stage}/stripe-{test|live}`:

```json
{
  "webhookSecret": "whsec_your_signing_secret",
  "productTiers": {},
  "stripeSecretKey": "sk_your_stripe_secret",
  "playPackageName": "your.android.package",
  "playServiceAccount": {
    "client_email": "play-developer@your-project.iam.gserviceaccount.com",
    "private_key": "-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n",
    "private_key_id": "optional-key-id"
  }
}
```

`stripeSecretKey`, `playPackageName`, and `playServiceAccount` are optional. Omit them until operators have real Stripe / Play Developer credentials. CDK still creates only a placeholder secret — never commit live keys or product IDs. `MeFn` reads `SUPERWALL_SECRET_ARN` at runtime for Play cancel (and as a Stripe compatibility fallback). Dedicated Stripe secrets (WARDROBE-187) are documented under **Stripe billing** below; `DELETE /me` uses `getStripeConfig` / `getStripeClient` first and keeps Superwall `stripeSecretKey` only if the dedicated secret is empty or a placeholder.

### Entitlements (WARDROBE-91) — Flutter WARDROBE-90 contract

Client Superwall gates are not enough. This API is the source of truth for Free / Basic / Premium.

**Chosen path:** Superwall Svix webhook → verified Dynamo row `USER#{firebaseUid} / ENTITLEMENT`. Firebase custom claims are **not** written or read in this MVP. Firebase Admin is used only to delete the Auth user on `DELETE /me` (WARDROBE-154). A later ticket may copy `tier` onto claims; do not treat ID-token claims as access.

Superwall's webhook `data` has **no `appUserId`**. Its identity fields are `originalAppUserId` (the StoreKit `appAccountToken` of the subscription's first purchase) and `userAttributes` (app attributes such as `firebaseUid`, plus the SDK's `aliasId` / `seed` / `appUserId`). SuperwallKit only sends `appUserId` to StoreKit as `appAccountToken` when it is a UUID, so a raw Firebase uid never becomes `originalAppUserId`.

**Flutter contract (WARDROBE-167).** Before the paywall opens, the app calls Superwall `identify` with a UUID derived from the signed-in Firebase uid, and sets `userAttributes.firebaseUid` to the raw uid:

1. SHA-256 of the UTF-8 string `wardrobe:superwall:app-user-id:` + Firebase uid
2. Take the first 16 bytes
3. Set the version-4 bits (`byte[6] = (byte[6] & 0x0f) | 0x40`) and the RFC 4122 variant bits (`byte[8] = (byte[8] & 0x3f) | 0x80`)
4. Format as a lowercase dashed UUID — `uid-a` → `87fd3c93-5175-41f0-9dda-2884927fbc28`

**Grant rule.** The webhook hashes `userAttributes.firebaseUid` (or `firebase_uid`) the same way and grants `USER#{uid}` only when the result equals `originalAppUserId`, ignoring case. Otherwise nobody is granted and the webhook returns `200 { "status": "ignored", "reason": … }`:

| `reason` | When |
| --- | --- |
| `unknown_user` | No `firebaseUid` / `firebase_uid` attribute |
| `ambiguous_user` | `firebaseUid` and `firebase_uid` disagree |
| `app_user_id_mismatch` | `originalAppUserId` is not that uid's derived id — a device UUID, `$SuperwallAlias:`, a purchase from before this contract, or another account's subscription |
| `transaction_owned_by_other_user` | The receipt is already bound to a different owner |

There is no fallback to `userAttributes` alone, to the receipt owner, or to a stale `originalAppUserId`. There is no client confirm grant path — `GET /me` is read-only after purchase. Store receipts (`originalTransactionId`) are bound to their first owner and never rebound, including receipts bound to a device alias before this contract; those keep the old alias and grant nobody.

#### Product matrix

| `tier` | Price (store) | Catalog | `features.aiTryOn` | `features.otherAi` |
| --- | --- | --- | --- | --- |
| `FREE` | £0 | max 1 wardrobe, 5 items, 5 outfits | false | false |
| `BASIC` | £5/mo or £50/yr | unlimited (`limits: null`) | false | false |
| `PREMIUM` | £15/mo or £150/yr | unlimited (`limits: null`) | true | true |

App Store / Play product IDs are **TBD**. Do not hardcode them in the app or this repo. Operators fill `productTiers` in Secrets Manager after the IDs exist.

Stripe web **monthly** prices (Basic / Premium) are created with `npm run stripe:seed` using **lookup keys** from config (`stripeLookupKeyBasicMonthly` / `stripeLookupKeyPremiumMonthly`). Yearly prices (`wardrobe_basic_yearly` / `wardrobe_premium_yearly`) are created in the Stripe dashboard — do not add them to the seed script. Do not hard-code live Stripe price ids. Catalog limits stay the table above — paid tiers are unlimited (`limits: null`); do not add a second limits table.

#### `GET /me`

Call on launch and after Superwall restore / purchase. Identity from the Firebase authorizer.

The first `GET /me` for an account writes `USER#{firebaseUid} / ENTITLEMENT` with `tier: FREE` and `status: NONE` when that row is missing. A later Superwall grant overwrites the same row. The create does not replace an entitlement that already exists.

```http
GET /me
Authorization: Bearer <firebase-id-token>
```

```json
{
  "userId": "firebase-uid",
  "tier": "FREE",
  "status": "NONE",
  "features": {
    "unlimitedCatalog": false,
    "aiTryOn": false,
    "otherAi": false
  },
  "limits": {
    "wardrobes": 1,
    "items": 5,
    "outfits": 5
  },
  "usage": {
    "wardrobes": 0,
    "items": 0,
    "outfits": 0
  },
  "updatedAt": "2026-09-16T12:00:00.000Z",
  "paidTier": null
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `tier` | `FREE` \| `BASIC` \| `PREMIUM` | First `GET /me` stores `FREE` when no row exists. Unknown product or past `expiresAt` also resolve to `FREE` |
| `status` | `NONE` \| `ACTIVE` \| `CANCELED` \| `BILLING_ISSUE` \| `PAUSED` \| `EXPIRED` | `CANCELED` still has access until `expiresAt` |
| `features.unlimitedCatalog` | boolean | `true` on Basic and Premium |
| `features.aiTryOn` | boolean | Premium only — POST outfit, item, or wish `/render` (and `POST /try-on`) |
| `features.otherAi` | boolean | Premium only — item-processing enqueue / retry (classify / colour / bg-removal), and PERSONAL Virtual Profile create / list / get / mutate. Outfit suggestions are paid-tier (Basic + Premium) and are not this flag. |
| `limits` | object or `null` | Free caps. `null` = unlimited |
| `usage` | object | Current owned counts (all wardrobes) |
| `productId` / `store` / `period` / `expiresAt` | optional | Soft-omitted when unknown. `store` is `APP_STORE` \| `PLAY_STORE` \| `STRIPE` \| `UNKNOWN` \| `COMP`. `period` is `MONTHLY` \| `YEARLY` \| `UNKNOWN` |
| `paidTier` | object or `null` | Additive (WARDROBE-188 / WARDROBE-291). `null` on Free. Does not replace `tier` / `store` / `expiresAt`. Comp grants use `paidTier.source: "comp"`. See **Paid-tier status** and **Comp Premium** below |

Never includes Dynamo `PK` / `SK` / `lastEventId`. Soft-gate UX from this DTO; still handle the error codes below because the server enforces.

#### Paid-tier status (WARDROBE-188)

Each account has **one** store paid-tier status on the existing `ENTITLEMENT` record (no extra table). Operator comp Premium (WARDROBE-291) is a second dedicated row (`ENTITLEMENT#COMP`) that wins on read when present. `GET /me` keeps every existing field and **adds** `paidTier`.

Existing records store uppercase `tier` (`FREE` \| `BASIC` \| `PREMIUM`) and Superwall `store` (`APP_STORE` \| `PLAY_STORE` \| `STRIPE` \| `UNKNOWN`). `source` is derived from `store` (`APP_STORE` → `ios`, `PLAY_STORE` → `android`, `STRIPE` → `stripe`). Expiry is the same `expiresAt` attribute.

Catalog limits still come from the existing mapping: Free uses `limits` `{ wardrobes: 1, items: 5, outfits: 5 }`; Basic and Premium keep `limits: null` (unlimited catalog). Basic does not get Premium AI flags (`aiTryOn` / `otherAi`). Outfit suggestions are allowed for any paid tier (Basic or Premium) even while those flags stay Premium-only. Soft-gate suggestions from `paidTier != null`.

Free:

```json
{
  "userId": "firebase-uid",
  "tier": "FREE",
  "status": "NONE",
  "features": {
    "unlimitedCatalog": false,
    "aiTryOn": false,
    "otherAi": false
  },
  "limits": {
    "wardrobes": 1,
    "items": 5,
    "outfits": 5
  },
  "usage": {
    "wardrobes": 0,
    "items": 0,
    "outfits": 0
  },
  "updatedAt": "2026-09-16T12:00:00.000Z",
  "paidTier": null
}
```

App Store Premium (existing fields unchanged; `paidTier` added):

```json
{
  "userId": "firebase-uid",
  "tier": "PREMIUM",
  "status": "ACTIVE",
  "features": {
    "unlimitedCatalog": true,
    "aiTryOn": true,
    "otherAi": true
  },
  "limits": null,
  "usage": {
    "wardrobes": 1,
    "items": 1,
    "outfits": 1
  },
  "productId": "premium_monthly",
  "store": "APP_STORE",
  "period": "MONTHLY",
  "expiresAt": "2026-11-01T00:00:00.000Z",
  "updatedAt": "2026-09-16T12:00:00.000Z",
  "paidTier": {
    "tier": "premium",
    "source": "ios",
    "expiresAt": "2026-11-01T00:00:00.000Z"
  }
}
```

| `paidTier` field | Type | Notes |
| --- | --- | --- |
| `tier` | `basic` \| `premium` | Lowercase. Omit the whole object (`null`) on Free |
| `source` | `ios` \| `android` \| `stripe` \| `comp` | Soft-omitted when `store` is missing or `UNKNOWN`. `"comp"` is an operator grant (WARDROBE-291) — hide manage / upgrade prompts |
| `expiresAt` | ISO 8601 | Same value as top-level `expiresAt`. Soft-omitted when unknown. Omitted on comp grants (no expiry) |

#### Comp Premium (WARDROBE-291)

Operators can grant **permanent, non-expiring Premium** to a test/reviewer account without editing DynamoDB by hand. The grant is a dedicated item `USER#{uid} / ENTITLEMENT#COMP` (`store: COMP`, `source: comp`, `tier: PREMIUM`, no `expiresAt`). Superwall (App Store / Play), Stripe, and read-time lapse never write or delete that row. After `--revoke`, `GET /me` falls back to whatever the store entitlement row says.

**Client contract.** Hide manage-subscription and upgrade/paywall prompts when:

```text
paidTier.source === "comp"
```

Equivalent top-level field: `store === "COMP"`. Existing fields stay backward compatible: `tier` is still `"PREMIUM"`, `paidTier.tier` is still `"premium"`, and `productId` / `period` / `expiresAt` are omitted. Clients that already switch on `paidTier.source` (`ios` / `android` / `stripe`) should treat `"comp"` as a third-party-free grant — do not open App Store, Play, or Stripe portal.

Example `GET /me` while a comp row exists (even if the store row is lapsed, refunded, or expired):

```json
{
  "userId": "firebase-uid",
  "tier": "PREMIUM",
  "status": "ACTIVE",
  "features": {
    "unlimitedCatalog": true,
    "aiTryOn": true,
    "otherAi": true
  },
  "limits": null,
  "usage": {
    "wardrobes": 0,
    "items": 0,
    "outfits": 0
  },
  "store": "COMP",
  "updatedAt": "2026-11-01T00:00:00.000Z",
  "paidTier": {
    "tier": "premium",
    "source": "comp"
  },
  "trackingConsent": false
}
```

Operator script (`premium:grant`). Requires AWS credentials that can `GetItem` / `PutItem` / `DeleteItem` on `wardrobe-app-{stage}`. `--email` also needs `GOOGLE_APPLICATION_CREDENTIALS` (same Firebase Admin lookup as `support:grant-admin`). Do not commit service-account files.

```bash
# Unix / macOS (npm run forwards args after --)
STAGE=prod npm run premium:grant -- --uid <firebaseUid>
STAGE=prod npm run premium:grant -- --email <email>
STAGE=prod npm run premium:grant -- --uid <firebaseUid> --revoke
TABLE_NAME=wardrobe-app-prod npm run premium:grant -- --uid <firebaseUid>
```

PowerShell strips `--` from `npm run`, so call `ts-node` directly:

```powershell
$env:STAGE="prod"
npx ts-node --transpile-only scripts/grant-comp-premium.ts --uid <uid>
npx ts-node --transpile-only scripts/grant-comp-premium.ts --email <email>
npx ts-node --transpile-only scripts/grant-comp-premium.ts --uid <uid> --revoke

$env:TABLE_NAME="wardrobe-app-prod"
npx ts-node --transpile-only scripts/grant-comp-premium.ts --uid <uid>
```

Re-running grant is idempotent. `--email` with no such Firebase user exits non-zero and does not log the email.

Stripe / store webhooks must set paid-tier through `setPaidTierStatus` (one write helper):

- Same source may change tier (Basic → Premium) or renew.
- A **different** source must not overwrite an active plan (the active plan is kept; the clash is logged).
- An expired plan may be replaced by any source.

`GET /me` already derives `paidTier.source` on read when Dynamo has `store` but no `source`. Operators can persist those derived attributes with an idempotent backfill (does not change `updatedAt`):

```bash
# dry-run (default) — reports how many ENTITLEMENT rows would be patched
TABLE_NAME=wardrobe-app-prod npm run backfill:paid-tier
STAGE=prod npm run backfill:paid-tier

# write source (and tier only when that attribute is missing / invalid)
TABLE_NAME=wardrobe-app-prod npm run backfill:paid-tier -- --apply
```

Requires AWS credentials that can `Scan` and `UpdateItem` on `wardrobe-app-{stage}`. Re-running `--apply` reports `updated: 0`.

Premium item create still enqueues `PROCESS_WARDROBE_ITEM` and returns `PENDING`. Free / Basic item create skips the AI pipeline, writes `processingStatus: READY`, and does not enqueue.

#### Error codes (map to Superwall)

Same `{ "error": { "code", "message" } }` envelope as the rest of the API. No internal leaks.

| HTTP | `code` | When | Flutter paywall |
| --- | --- | --- | --- |
| 403 | `ENTITLEMENT_WARDROBE_LIMIT` | Free already has 1 wardrobe | Basic (or Premium) |
| 403 | `ENTITLEMENT_ITEM_LIMIT` | Free already has 5 items | Basic (or Premium) |
| 403 | `ENTITLEMENT_OUTFIT_LIMIT` | Free already has 5 outfits | Basic (or Premium) |
| 403 | `ENTITLEMENT_AI_REQUIRED` | Free hits outfit suggestions; Free or Basic hit Try On, PERSONAL Virtual Profiles, or other Premium AI | Premium (Try On / other AI) or Basic/Premium (suggestions) |

Reads (list/get wardrobe, item, outfit, GET `/render` poll) are not gated. Wardrobe / item / outfit PATCH / DELETE are not gated. PERSONAL Virtual Profile create, list, get, and photo mutations are Premium (`assertPremiumAi`). GENERIC_MODEL catalog list/get is not gated. Virtual Try On generate remains Premium. Outfit suggestions (`GET /wardrobes/{wardrobeId}/recommendations`) are paid-tier (Basic and Premium).

#### Webhook / restore path

```text
Flutter launch
        │
        v
GET /me  →  DynamoDB USER#{uid} / ENTITLEMENT (FREE / NONE if missing)

Flutter Superwall purchase or restore
        │  identify(derivedUuid(firebaseUid)) + userAttributes.firebaseUid
        v
Superwall  →  POST /webhooks/superwall  (Svix-signed, no Firebase auth)
        │  verify svix-id / svix-timestamp / svix-signature
        │  grant firebaseUid only if derivedUuid(firebaseUid) ==
        │  originalAppUserId (case-insensitive) — else nobody (WARDROBE-167)
        │  bind originalTransactionId to that uid (WARDROBE-166)
        │  map productId → BASIC | PREMIUM
        v
DynamoDB USER#{uid} / ENTITLEMENT#{ts}#{eventId}   ← append history (WARDROBE-159)
        │
        v
Flutter GET /me   ← refresh after restore / purchase
```

Public webhook (configure this URL in the Superwall dashboard → Integrations → Webhooks):

```http
POST /webhooks/superwall
```

Same Svix scheme as Resend. Invalid signatures return `403 UNAUTHORIZED`. Unknown users return `200 { "status": "ignored", "reason": "unknown_user" }` so Superwall does not retry forever. A receipt already bound to another Firebase uid returns `200 { "status": "ignored", "reason": "transaction_owned_by_other_user" }`. Duplicate `data.id` returns `200 { "status": "duplicate" }`.

Granting events (`initial_purchase`, `renewal`, `uncancellation`, `product_change`, `non_renewing_purchase`) set `ACTIVE` and map the product. `expiration` sets `FREE`. `cancellation` / `billing_issue` / `subscription_paused` keep the current tier until `expiresAt`. `GET /me` re-evaluates expiry.

After deploy, replace the placeholder (never commit the signing secret or live product IDs):

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/superwall \
  --secret-string '{"webhookSecret":"whsec_your_signing_secret","productTiers":{}}'
```

When App Store / Play product IDs exist, add them to `productTiers`:

```json
{
  "webhookSecret": "whsec_your_signing_secret",
  "productTiers": {
    "<ios-or-android-basic-monthly-id>": "BASIC",
    "<ios-or-android-basic-yearly-id>": "BASIC",
    "<ios-or-android-premium-monthly-id>": "PREMIUM",
    "<ios-or-android-premium-yearly-id>": "PREMIUM"
  }
}
```

Until that map is filled, a product ID containing `premium` / `basic` (case-insensitive) is mapped that way; any other paid grant defaults to **BASIC** (unlimited catalog, no AI). Stack output: `SuperwallWebhookUrl`, `SuperwallSecretName`.

The same secret may also hold optional WARDROBE-103 cancel fields (`stripeSecretKey`, `playPackageName`, `playServiceAccount`) — see **Account delete + subscription cancel** above. The webhook Lambda ignores those fields.

### Wardrobes

Identity comes from the Firebase authorizer (`getUserId`). Body/query/path `userId` is ignored.

```http
POST   /wardrobes
GET    /wardrobes
GET    /wardrobes/{wardrobeId}
PATCH  /wardrobes/{wardrobeId}
DELETE /wardrobes/{wardrobeId}
```

Create / update body (`name` required, trimmed, 1–100 characters):

```json
{ "name": "Summer Clothes" }
```

Create returns `201` with the Flutter DTO (`wardrobeId`, `name`, ISO 8601 `createdAt` / `updatedAt`). List returns `{ "wardrobes": [...] }`. Missing or other-user wardrobes return `404` `WARDROBE_NOT_FOUND`. Delete returns `204` with an empty body. It cascades that wardrobe's items, outfits that belong to it (including worn-on rows), and related S3 objects — original, processed, cover, and Virtual Try On render images — using the same Dynamo batch-delete and S3 list/delete helpers as `DELETE /me/content`, scoped to the owner and wardrobe. Outfits in other owned wardrobes that referenced the deleted items keep their remaining items, have try-on render fields (`render`, `renderHistory`, and `renderImageUrls` source data) and S3 render objects cleared, and are deleted only when no items remain. Other users are left untouched.

`GET /wardrobes` also adds optional `coverImageUrl` per wardrobe (WARDROBE-178). Create / PATCH / GET-by-id are unchanged — existing fields are not renamed or removed. Flutter parses this list.

**`coverImageUrl` contract**

- Short-lived S3 **presigned GET** via `createPresignedGetUrl` (`expiresIn` **900**, same as clothing-item `originalImageUrl` / `processedImageUrl`). Never persist the URL.
- Never expose the S3 object key (`coverImageKey`, `imageKey`, `originalKey`, `processedKey`, `image.*` stay off this payload).
- Source, in order:
  1. The wardrobe row’s own image, when present (`coverImageKey`, then `imageKey`, then processed, then original — including a nested `image` map). Create / PATCH do not write a wardrobe photo today.
  2. Else the **first clothing item** that has a photo. **First** means earliest `createdAt`, then `itemId` (both ascending). That item’s display photo is `processedKey` when stored, otherwise `originalKey`.
- Soft-omitted when the wardrobe has no own image and no item photo (empty wardrobe, or every item lacks a key, or every presign fails). Never JSON `null`.
- Item queries run in parallel, and only for listed wardrobes that have no own image (one `ITEM#` query per such wardrobe — not per item).

```json
{
  "wardrobes": [
    {
      "wardrobeId": "wd_abc123xyz0",
      "name": "Summer Clothes",
      "createdAt": "2026-09-03T18:35:00.000Z",
      "updatedAt": "2026-09-03T18:35:00.000Z",
      "coverImageUrl": "https://...presigned GetObject..."
    }
  ]
}
```

### Uploads

```http
POST /uploads
```

```json
{
  "contentType": "image/jpeg",
  "purpose": "WARDROBE_ITEM",
  "contentLength": 2048
}
```

`contentType` must be `image/jpeg`, `image/png`, `image/webp`, or `image/heic`. `purpose` must be `WARDROBE_ITEM`. `contentLength` is optional; when sent it must be an integer from 1 to 10485760 (10MB) and is signed onto the S3 PUT so the object cannot exceed that exact size. The MVP max upload is 10MB either way.

Response (`UploadTicket`):

```json
{
  "uploadUrl": "https://...",
  "objectKey": "users/{uid}/uploads/{id}.jpg",
  "expiresIn": 900
}
```

Identity always comes from the Firebase token. A body `userId` is ignored.

The client then `PUT`s the image directly to `uploadUrl` with the same `Content-Type` (and `Content-Length` when it was declared). The media bucket stays private; the URL is time-limited.

### Wish list (WARDROBE-244)

A wish is its own Dynamo entity (`USER#{uid} / WISH#{wishId}`, `entityType: WISH`). It is **not** a clothing item with an owned flag. Wishes never appear in item lists, wardrobe item counts, outfits, AI outfit suggestions, or plan/item-limit counting. Virtual Try On can use a wish as the garment source (`wishId`, WARDROBE-253) — that counts as a normal Try On use and does **not** count toward item or wardrobe limits.

Available on **every tier including Free**. Firebase auth only — no entitlement or paywall check. A flat **500** wishes per user (same on every tier) is abuse protection only.

```http
GET    /wishlist
POST   /wishlist
GET    /wishlist/{wishId}
PATCH  /wishlist/{wishId}
PUT    /wishlist/{wishId}/images
DELETE /wishlist/{wishId}
GET    /wishlist/{wishId}/shopping-links
POST   /wishlist/uploads
POST   /wishlist/{wishId}/acquire
POST   /wishlist/{wishId}/render
GET    /wishlist/{wishId}/render
DELETE /wishlist/{wishId}/renders
POST   /try-on
```

All routes are Firebase-authorized. Identity comes from the token. Body / query `userId` is ignored. Another user's `wishId` is `404` `WISH_NOT_FOUND` (lookup is only under the caller's `USER#` partition).

Length limits: `name` 100 (required), `notes` 1000, `link` 2048. `category` / `subcategory` use the same controlled lists as clothing items. `link` must be `https://` — `http://` and other schemes are `400` `VALIDATION_ERROR`. `price` is display-only `{ "amount": number, "currency": "GBP" }` (3-letter ISO, stored uppercase). No conversion or alerts.

#### `GET /wishlist`

Query: `limit` (default 20, max 50), `cursor` (opaque `nextCursor` from a previous page), `category` (optional controlled category). Newest first (`createdAt` desc, then `wishId` desc).

**200**

```json
{
  "wishes": [
    {
      "wishId": "wish_abc123xyz0",
      "name": "Wanted coat",
      "category": "OUTERWEAR",
      "subcategory": "COAT",
      "image": { "originalKey": "users/{uid}/wishlist/uploads/{id}.jpg" },
      "originalImageUrl": "https://...presigned GetObject...",
      "link": "https://shop.example/coat",
      "price": { "amount": 89.5, "currency": "GBP" },
      "notes": "Black wool",
      "createdAt": "2026-11-06T10:00:00.000Z",
      "updatedAt": "2026-11-06T10:00:00.000Z"
    }
  ],
  "nextCursor": "optional-opaque-string"
}
```

`nextCursor` is omitted on the last page. Soft-omit empty optionals — never JSON `null`. `originalImageUrl` is omitted when there is no image or presign fails. Free users receive **200**.

#### `POST /wishlist`

Request:

```json
{
  "name": "Wanted coat",
  "category": "OUTERWEAR",
  "subcategory": "COAT",
  "imageKey": "users/{uid}/wishlist/uploads/{id}.jpg",
  "link": "https://shop.example/coat",
  "price": { "amount": 89.5, "currency": "GBP" },
  "notes": "Black wool"
}
```

`name` is required. All other fields optional. `imageKey` must be under `users/{uid}/`.

**201** — same Wish DTO as get.

**409** `WISHLIST_LIMIT` when the caller already has 500 wishes:

```json
{
  "error": {
    "code": "WISHLIST_LIMIT",
    "message": "Wish list can hold 500 items."
  }
}
```

**400** `VALIDATION_ERROR` for missing name, unknown category/subcategory, non-https `link`, or invalid `price`.

#### `GET /wishlist/{wishId}`

**200** Wish DTO. **404** `WISH_NOT_FOUND`.

#### `GET /wishlist/{wishId}/shopping-links`

Wish-scoped related shopping (WARDROBE-302). Same ShoppingLinksFn pipeline, query params, and JSON object as the wardrobe-item route so Flutter WARDROBE-303 reuses that parser. See **Related shopping links** below. **404** `WISH_NOT_FOUND` when the wish is missing or belongs to another user.

#### `PATCH /wishlist/{wishId}`

At least one field required. `null` / `""` clears optional fields (`category`, `subcategory`, `link`, `price`, `notes`, `imageKey`). Replacing `imageKey` deletes the previous cover object best-effort and keeps extra photos. **200** Wish DTO. **404** `WISH_NOT_FOUND`. Extra photos are set with `PUT /wishlist/{wishId}/images` (WARDROBE-306).

#### `DELETE /wishlist/{wishId}`

**204** empty body. Deletes the wish row and best-effort deletes all of its stored photo objects **and** try-on render prefix (`users/{uid}/wishlist/{wishId}/renders/`). **404** `WISH_NOT_FOUND`.

#### `POST /wishlist/uploads`

Same content-type allowlist and 10MB size limit as `POST /uploads` (`image/jpeg`, `image/png`, `image/webp`, `image/heic`). Optional `purpose` must be `WISHLIST` when sent. Optional `contentLength` 1..10485760.

**201**

```json
{
  "uploadUrl": "https://...",
  "objectKey": "users/{uid}/wishlist/uploads/{id}.jpg",
  "expiresIn": 900
}
```

Then `PUT` the bytes to `uploadUrl` and pass `objectKey` as `imageKey` on create/patch.

#### `POST /wishlist/{wishId}/acquire`

Moves the wish into an owned wardrobe as a **real clothing item** through the same server-side item-create path (wardrobe ownership, `assertCanCreateCatalog('item')`, Premium AI enqueue). Copies the wish image to `users/{uid}/items/{itemId}/original.{ext}` **before** Dynamo, then one `TransactWriteItems`: put ITEM (`attribute_not_exists(PK)`) + delete WISH (`attribute_exists(PK)` — the wish must still exist). Item create has no stored usage counter (the Free cap is a pre-read of ITEM rows), so the transaction is those two ops. If the transaction fails, the copied image is deleted and Dynamo writes nothing — the wish stays, the item does not. The original wish image is deleted only after success.

Request:

```json
{ "wardrobeId": "wd_abc123xyz0" }
```

The wish must already have `category` and an image (`400` `VALIDATION_ERROR` otherwise).

READY Virtual Try On photos on the wish are copied onto the new item (`users/{uid}/items/{itemId}/renders/{renderId}.png`) and stored on the item as `render` / `renderHistory` with remapped keys. PENDING / PROCESSING / FAILED current status is **not** copied — an in-flight `RENDER_WISH` job is dropped when the wish row is deleted.

**201** — ClothingItem DTO (same shape as `POST /wardrobes/{wardrobeId}/items`), including moved try-on fields when they existed.

**403** `ENTITLEMENT_ITEM_LIMIT` — exact same status and code as a normal item create at the Free 5-item cap. The wish is unchanged (no copy, no delete).

**404** `WISH_NOT_FOUND` or `WARDROBE_NOT_FOUND`.

**400** `VALIDATION_ERROR` when the wish is missing category or image, or `wardrobeId` is missing.

Browser `PUT`s (WARDROBE-176) need S3 bucket CORS on this media bucket only. The rule is `PUT`, `Content-Type`, `ETag`, `maxAge` 3000, and these origins by default: `https://wende-wardrobe.netlify.app`, `https://deploy-preview-*--wende-wardrobe.netlify.app`, `http://localhost:5173`. Override with CDK context `uploadAllowedOrigins` or env `UPLOAD_ALLOWED_ORIGINS` (comma-separated). Never `*`. WARDROBE-281 adds a second rule for `POST` (presigned support screenshots); origins default to the Netlify site plus `http://localhost:*` and are overridden with `supportInboxAllowedOrigins` / `SUPPORT_INBOX_ALLOWED_ORIGINS`. API Gateway CORS stays `allowOrigins: ['*']`. The presign body, response fields, and Flutter contract are unchanged. The same PUT rule covers `POST /ai-profiles/{aiProfileId}/uploads`.

### Clothing items

Identity comes from the Firebase authorizer (`getUserId`). The wardrobe must belong to that user before any item operation. Body or query `userId` is ignored.

```http
POST   /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items/{itemId}
GET    /items/{itemId}
PATCH  /wardrobes/{wardrobeId}/items/{itemId}
PUT    /wardrobes/{wardrobeId}/items/{itemId}/images
DELETE /wardrobes/{wardrobeId}/items/{itemId}
POST   /wardrobes/{wardrobeId}/items/{itemId}/reprocess
POST   /wardrobes/{wardrobeId}/items/{itemId}/render
GET    /wardrobes/{wardrobeId}/items/{itemId}/render
DELETE /wardrobes/{wardrobeId}/items/{itemId}/renders
POST   /wardrobes/{wardrobeId}/items/{itemId}/move
POST   /wardrobes/{wardrobeId}/items/{itemId}/copy
POST   /wardrobes/{wardrobeId}/items/{itemId}/share
POST   /try-on
```

List supports optional smart filters (WARDROBE-21 / WARDROBE-92):

```http
GET /wardrobes/{wardrobeId}/items?category=TOP
GET /wardrobes/{wardrobeId}/items?category=TOP&colour=BLACK
GET /wardrobes/{wardrobeId}/items?category=TOP&colour=BLACK&subcategory=TSHIRT
GET /wardrobes/{wardrobeId}/items?acquiredAfter=2024-01-01
GET /wardrobes/{wardrobeId}/items?acquiredAfter=2024-01-01&acquiredBefore=2025-12-31
GET /wardrobes/{wardrobeId}/items?category=TOP&acquiredAfter=2024-01-01
```

- `category` — controlled `TOP | BOTTOM | DRESS | OUTERWEAR | SHOES | ACCESSORY | BAG`
- `colour` — controlled WARDROBE-20 tokens (`BLACK`, `WHITE`, `GREY`, `RED`, `BLUE`, `GREEN`, `YELLOW`, `ORANGE`, `PINK`, `PURPLE`, `BROWN`, `BEIGE`, `NAVY`, `CREAM`, `GOLD`, `SILVER`, `BURGUNDY`, `KHAKI`, `TEAL`, `OLIVE`, `MULTICOLOUR`)
- `subcategory` — optional controlled WARDROBE-19 token (`TSHIRT`, `JEANS`, …)
- `acquiredAfter` — optional inclusive lower bound on `acquiredAt` (`YYYY-MM-DD`)
- `acquiredBefore` — optional inclusive upper bound on `acquiredAt` (`YYYY-MM-DD`)

Filters are AND across query params. Within each param, matching is inclusive OR against the user field and AI metadata: `category` matches user `category` or `ai.detectedCategory`; `colour` matches user `colours` or `ai.detectedColours`; `subcategory` matches user `subcategory` or `ai.detectedSubcategory`. Date bounds compare the stored `acquiredAt` calendar date only (not `createdAt`). Items with no `acquiredAt` are **excluded** when `acquiredAfter` and/or `acquiredBefore` is present. Unknown tokens or invalid dates return `400` `VALIDATION_ERROR`. List still returns Flutter `{ "items": [...] }` (no DynamoDB `LastEvaluatedKey`; an opaque `nextCursor` can be added later).

Create body (`name`, `category`, and `imageKey` required):

```json
{
  "name": "Black T-Shirt",
  "category": "TOP",
  "subcategory": "TSHIRT",
  "colours": ["BLACK"],
  "brand": "Nike",
  "acquiredAt": "2024-06-15",
  "imageKey": "users/{uid}/uploads/....jpg"
}
```

`category` must be one of `TOP`, `BOTTOM`, `DRESS`, `OUTERWEAR`, `SHOES`, `ACCESSORY`, `BAG`. `imageKey` must be under `users/{uid}/uploads/` or another path owned by the authenticated user. `acquiredAt` is optional — see **Acquired date** below.

Create writes the DynamoDB item first, then sends `PROCESS_WARDROBE_ITEM` to the processing queue (`{ jobType, userId, wardrobeId, itemId, originalImageKey }`). Identity in that message comes from the Firebase authorizer, never from a body `userId`. Create returns `201` with the Flutter `ClothingItem` DTO (`itemId`, `wardrobeId`, `name`, `category`, optional `subcategory` / `colours` / `brand` / `acquiredAt`, `image.originalKey`, short-lived `originalImageUrl`, `processingStatus: PENDING`, ISO 8601 timestamps). Empty `subcategory` is soft-omitted on create (`null` / `""` are not stored). If enqueue fails, the request fails with `500 INTERNAL_ERROR` and the item is rolled back so the client can retry. List and get use the same DTO (Flutter `ItemListResponse` is `{ "items": [...] }`), including `processingStatus` and optional `processingError` on `FAILED` (WARDROBE-59). Missing or other-user wardrobes return `404` `WARDROBE_NOT_FOUND`. Missing items return `404` `ITEM_NOT_FOUND`. Delete returns `204` and best-effort deletes the item's stored photo objects (cover, extras, processed cutout). Same-user move / copy of a terminal item (`READY` / `FAILED`) is WARDROBE-118 — see **Move / copy across wardrobes** below.

`GET /items/{itemId}` (WARDROBE-173) is a Firebase-authorized read for the web item page. It walks only the caller's wardrobes and returns the same Flutter `ClothingItem` DTO as the nested get (`originalImageUrl` / `processedImageUrl` / `image.*` unchanged). Another user's item id is `404` `ITEM_NOT_FOUND`. There is no list pagination (`nextCursor` is still later). Virtual Try On photos are already signed on this DTO: `renderImageUrls[]`, `renderHistory[].imageUrl` (with `createdAt`), and `render.imageUrl`. `imageKey` is for `DELETE .../items/{itemId}/renders` only.

PATCH may include `name`, `category`, `subcategory`, `colours`, `brand`, `acquiredAt`, and `imageKey`. Omitted fields are left unchanged. For `subcategory` (WARDROBE-87): `null`, `""`, or whitespace-only **clears** the stored DynamoDB attribute (`REMOVE`; the response omits `subcategory`). A non-empty string sets it (trimmed; not restricted to the list-filter enum). Clearing `subcategory` alone is a soft success. `acquiredAt` uses the same omit / clear pattern (WARDROBE-92). Replacing `imageKey` is WARDROBE-153 — see **Replace a clothing-item photo** below.

#### Replace a clothing-item photo (WARDROBE-153)

Use the existing upload presign + `PATCH` contract. Do **not** add a new route. Flutter uploads the replacement photo with `POST /uploads` (`purpose: "WARDROBE_ITEM"`), then patches the item.

```http
PATCH /wardrobes/{wardrobeId}/items/{itemId}
```

```json
{ "imageKey": "users/{uid}/uploads/replacement.jpg" }
```

| Case | Result |
| --- | --- |
| New owned `imageKey` | `200` Flutter `ClothingItem`. `image.originalKey` is the new key. `image.processedKey`, `processedImageUrl`, `ai.processedImageKey`, and `ai.backgroundRemoved` are removed. Name, category, subcategory, colours, brand, acquired date, other `ai` fields, wardrobe / outfit membership, and Virtual Try On renders are unchanged. |
| `imageKey` equals the current `originalKey` | `200` with the item unchanged (no Dynamo write, no S3 delete, no queue message) |
| Other-user / missing wardrobe | `404 WARDROBE_NOT_FOUND` |
| Other-user / missing item | `404 ITEM_NOT_FOUND` |
| Missing / blank / non-string `imageKey` | `400 VALIDATION_ERROR` |
| Foreign or path-traversal `imageKey` | `400 VALIDATION_ERROR` |
| Enqueue fails after the write | `500 INTERNAL_ERROR` and the previous image metadata is restored |

**Cleanup:** after a successful Dynamo write (and a successful enqueue when one is required), the previous original and previous processed S3 objects are deleted best-effort. The new key is never deleted.

**Background removal:** when the caller is Premium **and** `BACKGROUND_REMOVAL_ENABLED` is on (same Premium gate as create-item; the worker flag is also required because this path never runs classify / colour), `processingStatus` is set to `PENDING` and `PROCESS_WARDROBE_ITEM` is enqueued with `{ jobType, userId, wardrobeId, itemId, originalImageKey, mode: "BACKGROUND_REMOVAL_ONLY" }`. The worker honours `mode` and must not run classify or colour detection. If the flag is off or the caller is not Premium, no job is enqueued and `processingStatus` is `READY` so lists show the new original immediately. A stale in-flight job whose `originalImageKey` no longer matches Dynamo is acked and does not mark the item `FAILED`.

Outfit and share previews resolve live from the item (`processedKey` then `originalKey`). They do not store a copy of the clothing-item photo key, so they pick up the replacement on the next read. Existing Virtual Try On render keys are left alone.

#### Multiple reference photos (WARDROBE-306)

Clothing items and wishes hold up to 5 original photos. The first photo is the cover and stays in the existing `image` field (`image.originalKey`, plus `processedKey` on items). Legacy single-image rows keep working with no migration.

Upload each photo through the existing presign routes (`POST /uploads` for items, `POST /wishlist/uploads` for wishes), then replace the ordered set in one call:

```http
PUT /wardrobes/{wardrobeId}/items/{itemId}/images
PUT /wishlist/{wishId}/images
```

```json
{ "keys": ["users/{uid}/uploads/front.jpg", "users/{uid}/uploads/back.jpg"] }
```

`keys` is 1 to 5 owned object keys in display order. The first key is the cover. One call adds, removes, reorders, or sets the cover.

| Case | Result |
| --- | --- |
| Valid owned keys, objects exist | `200` item or wish DTO. Cover is `keys[0]`. Dropped S3 objects are deleted. Keys still in use are not. |
| Cover changed (items) | Same background-removal-only path as WARDROBE-153 (never classify or recolour). Unchanged cover does not enqueue processing. |
| Empty `keys`, more than 5, or duplicates | `400 VALIDATION_ERROR` |
| Key not under the caller's prefix | `400 VALIDATION_ERROR` |
| HeadObject missing | `400 VALIDATION_ERROR` (`keys[n] does not exist.`) |
| Unknown or other-user item / wish | `404 ITEM_NOT_FOUND` / `WISH_NOT_FOUND` (or `WARDROBE_NOT_FOUND` for a foreign wardrobe). Never leaks whether a foreign row exists. |

GET / list / update responses add optional `images: [{ "key", "url" }]` in order, cover first. `url` is a short-lived presigned GET. `image`, `originalImageUrl`, and `processedImageUrl` are unchanged. Rows with no stored extra photos omit `images`; clients treat a missing field as `[cover]`. Extra photos do not count toward item limits or Premium gating.

Deleting an item or wish also deletes all of its stored photo objects. Item and wish try-on send every ordered photo of the garment as Gemini references. Outfit try-on sends only the cover (first key / legacy cover image) per garment (WARDROBE-307). Item and wish render caches, and the shopping cache, fingerprint the ordered key list so a reorder is not a stale hit. The outfit render cache fingerprints covers only, so changing a non-cover photo does not invalidate it.

#### Clothing-item image URLs (WARDROBE-54)

The media bucket stays private. Create / list / get / PATCH return short-lived **presigned GET** URLs so Flutter can display photos without constructing S3 URLs. Existing `image.originalKey` / `image.processedKey` stay on the payload.

```json
{
  "itemId": "item_xyz123abcd",
  "wardrobeId": "wd_abc123xyz0",
  "name": "Black T-Shirt",
  "category": "TOP",
  "subcategory": "TSHIRT",
  "colours": ["BLACK"],
  "brand": "Nike",
  "acquiredAt": "2024-06-15",
  "image": {
    "originalKey": "users/{uid}/uploads/....jpg",
    "processedKey": "users/{uid}/items/{itemId}/processed.png"
  },
  "originalImageUrl": "https://...presigned GetObject for originalKey...",
  "processedImageUrl": "https://...presigned GetObject for processedKey...",
  "images": [
    { "key": "users/{uid}/uploads/front.jpg", "url": "https://...presigned GetObject..." },
    { "key": "users/{uid}/uploads/back.jpg", "url": "https://...presigned GetObject..." }
  ],
  "processingStatus": "READY",
  "createdAt": "2026-09-03T18:45:00.000Z",
  "updatedAt": "2026-09-03T18:45:00.000Z"
}
```

| Field | When present |
| --- | --- |
| `image.originalKey` | Whenever an original object key is stored |
| `originalImageUrl` | Whenever `originalKey` exists (`PENDING` / `PROCESSING` / `READY` / `FAILED`) — 15-minute (`expiresIn` **900**) presigned GET via `createPresignedGetUrl` |
| `image.processedKey` | After background removal writes `processed.png` (typically `READY`). Omitted when `BACKGROUND_REMOVAL_ENABLED` is off (WARDROBE-62 default) — Flutter still has `originalKey` / `originalImageUrl` |
| `processedImageUrl` | Whenever `processedKey` exists — same 900s presigned GET. Both URLs are returned when both keys exist so Flutter can prefer processed |
| `images` | WARDROBE-306 — ordered `{ key, url }` when extra photos are stored. Omitted for single-image rows. Cover is `images[0]` and still equals `image.originalKey` |
| `processingError` | `FAILED` only — short worker reason (`originalImageKey` mismatch, permanent Gemini / image error, or exhausted retries). Omitted on PENDING / PROCESSING / READY |
| `render` / `renderHistory` / `renderImageUrls` | After a Virtual Try On is requested (WARDROBE-150). Same fields and soft-omit rules as outfit try-on. See **Item Virtual Try On / render**. |

URLs are never written to Dynamo. A presign failure is logged and the URL is omitted; the rest of the item still returns `200` / `201`. Same TTL as `POST /uploads` (`expiresIn: 900`) and outfit `render.imageUrl`.

#### Acquired date (WARDROBE-92) — Flutter WARDROBE-93 contract

**Field name:** `acquiredAt` (string). Same camelCase in the JSON DTO and Dynamo. This is a **calendar date**, not a datetime — `createdAt` / `updatedAt` stay ISO 8601 timestamps.

Flutter WARDROBE-93 should send and read `acquiredAt`. Do not use `purchasedAt`, `acquiredDate`, or `createdAt` for the purchase date.

| JSON / Dynamo field | Type | Required | Notes |
| --- | --- | --- | --- |
| `acquiredAt` | string | no | ISO date `YYYY-MM-DD` only. Example: `2024-06-15`. Datetimes such as `2024-06-15T12:00:00.000Z` are `400 VALIDATION_ERROR`. |
| `acquiredAfter` | query string | no | Inclusive lower bound on stored `acquiredAt`. Same `YYYY-MM-DD` format. |
| `acquiredBefore` | query string | no | Inclusive upper bound on stored `acquiredAt`. Same `YYYY-MM-DD` format. |

Soft-omit / clear (must not break existing create / list / get):

- **Create (`POST /wardrobes/{wardrobeId}/items`)** — omit `acquiredAt`, or send `null` / `""` / whitespace, to skip it. The attribute is not stored. Invalid format or impossible calendar dates (`2024-02-31`) are `400 VALIDATION_ERROR`.
- **Update (`PATCH /wardrobes/{wardrobeId}/items/{itemId}`)** — omitted → no change. `null`, `""`, or whitespace-only **clears** the stored DynamoDB attribute (`REMOVE`; the response omits `acquiredAt`). A valid date sets it (trimmed). Clearing `acquiredAt` alone is a soft success.
- **Responses** — present only when a value is stored. Never `null`. Create, list, get, and PATCH all use this DTO.
- **List filters** — `acquiredAfter` and `acquiredBefore` AND with `category` / `colour` / `subcategory`. Both bounds are inclusive. Items with no `acquiredAt` are excluded when either bound is present (they cannot be proven to fall in range). Blank query values are omitted. Invalid dates are `400 VALIDATION_ERROR` before Dynamo is queried.

PATCH example:

```http
PATCH /wardrobes/{wardrobeId}/items/{itemId}
```

```json
{ "acquiredAt": "2023-11-01" }
```

Clear:

```json
{ "acquiredAt": null }
```

Hide items acquired before 2024:

```http
GET /wardrobes/{wardrobeId}/items?acquiredAfter=2024-01-01
```

#### Move / copy across wardrobes (WARDROBE-118) — Flutter WARDROBE-119 contract

Same user only. Identity comes from the Firebase authorizer (`getUserId`). Body / query / path `userId` is ignored. Source wardrobe, source item, and target wardrobe must all belong to that UID.

```http
POST /wardrobes/{wardrobeId}/items/{itemId}/move
POST /wardrobes/{wardrobeId}/items/{itemId}/copy
```

```json
{ "targetWardrobeId": "wd_other12ab" }
```

`targetWardrobeId` is required, trimmed, 1–100 characters, and must be a **different** owned wardrobe than the path `{wardrobeId}`.

| Action | Dynamo | `itemId` | Images / metadata | Entitlement |
| --- | --- | --- | --- | --- |
| **Move** | Transactional put under `WARDROBE#{target}` + delete from `WARDROBE#{source}` (PK is wardrobe-scoped; this is not an in-place `wardrobeId` patch) | **Same** | Same `originalKey` / `processedKey` / `ai` / `processingStatus` / `processingError` / user fields. `createdAt` kept; `updatedAt` refreshed | Not a new item — Free 5-item cap is unchanged |
| **Copy** | `PutItem` under the target wardrobe | **New** `item_{nanoid}` | Metadata + `ai` copied. S3 objects are **shared** (same keys) — see below. New `createdAt` / `updatedAt` | Counts as a create — Free already at 5 items → `403 ENTITLEMENT_ITEM_LIMIT` |

Neither action enqueues `PROCESS_WARDROBE_ITEM`. The copy is already classified if the source was.

**S3 key layout (why share, not copy):**

```text
users/{uid}/uploads/{id}.jpg          original (create / PATCH imageKey)
users/{uid}/items/{itemId}/processed.png   background-removed cutout
```

Keys are **user-scoped**, not wardrobe-scoped. Item `DELETE` does not remove S3 objects. `ItemsFn` may `GetObject` (presign `originalImageUrl` / `processedImageUrl`) and `DeleteObject` for `DELETE .../items/{itemId}/renders` (WARDROBE-149) — it has no `CopyObject` / `PutObject`. Sharing keeps ownership under `users/{uid}/` and avoids a second object. Flutter should treat `image.*` keys as opaque. After a copy, deleting the source item does **not** break the copy's URLs (objects stay until account wipe).

**Status gate:** `PENDING` / `PROCESSING` cannot be moved or copied (`400 VALIDATION_ERROR`). The processing worker reloads by the SQS `wardrobeId` + `itemId`; moving an in-flight item would orphan that job. Poll create / list / get until `READY` or `FAILED`, then transfer.

**Outfits:** Move is rejected if any outfit in the **source** wardrobe still references the item (`400 VALIDATION_ERROR`, message includes that `outfitId`). Flutter should remove the item from those outfits (or delete the outfits) first. Copy does not touch outfits.

Move returns `200` with the existing Flutter `ClothingItem` DTO (`wardrobeId` is the target). Copy returns `201` with a new `itemId` and target `wardrobeId`. Same soft-omit / presigned GET rules as list / get (`originalImageUrl` / `processedImageUrl`, no Dynamo `PK` / `SK` / `userId`).

```json
{
  "itemId": "item_xyz123abcd",
  "wardrobeId": "wd_other12ab",
  "name": "Black T-Shirt",
  "category": "TOP",
  "subcategory": "TSHIRT",
  "colours": ["BLACK"],
  "brand": "Nike",
  "acquiredAt": "2024-06-15",
  "image": {
    "originalKey": "users/{uid}/uploads/....jpg",
    "processedKey": "users/{uid}/items/{itemId}/processed.png"
  },
  "originalImageUrl": "https://...presigned GetObject...",
  "processedImageUrl": "https://...presigned GetObject...",
  "processingStatus": "READY",
  "createdAt": "2026-09-03T18:45:00.000Z",
  "updatedAt": "2026-09-19T00:00:00.000Z"
}
```

| Case | HTTP | `code` |
| --- | --- | --- |
| Missing token | 401 | `UNAUTHENTICATED` |
| Missing / blank / same-wardrobe `targetWardrobeId`; in-flight `PENDING` / `PROCESSING`; move while the item is on a source outfit | 400 | `VALIDATION_ERROR` |
| Missing / other-user **source** wardrobe | 404 | `WARDROBE_NOT_FOUND` |
| Missing / other-user item in the source wardrobe | 404 | `ITEM_NOT_FOUND` |
| Missing / other-user **target** wardrobe | 404 | `WARDROBE_NOT_FOUND` |
| Copy on Free at the 5-item cap | 403 | `ENTITLEMENT_ITEM_LIMIT` |
| Dynamo transaction / unexpected failure | 500 | `INTERNAL_ERROR` |

Flutter WARDROBE-119 should:

1. List the caller's wardrobes (`GET /wardrobes`) and hide the current one as the destination.
2. Poll until `processingStatus` is `READY` or `FAILED` before offering move / copy.
3. On move, if `400` mentions an outfit, prompt to remove the item from that outfit and retry.
4. After success, drop the item from the source list (move) or keep it and show the new `itemId` in the target (copy). Refresh `GET /me` usage after copy.
5. Call subsequent get / shopping-links / outfits / reprocess with the **target** `wardrobeId` (and the new `itemId` after copy).
6. A `FAILED` item can be retried after transfer via `POST .../items/{itemId}/reprocess` (WARDROBE-123) using that current wardrobeId. In-flight `PENDING` / `PROCESSING` items cannot be moved or copied — poll first.

### Processing worker

The processing Lambda consumes `wardrobe-item-processing`. DynamoDB is the source of truth: the worker reloads the clothing item and checks `userId`, `wardrobeId`, `itemId`, and `originalImageKey` before doing work. It does not trust the SQS body alone.

Status machine:

```text
PENDING → PROCESSING → READY     pipeline success
        → FAILED                 permanent / validation errors
                                 exhausted retries (last receive or DLQ)
```

The terminal failure string is **`FAILED`** (not `ERROR`). Flutter should stop polling when create / list / get return `FAILED` and may show optional `processingError`.

Poison messages (invalid JSON, unknown `jobType`, missing item, owner mismatch) are acked and dropped. An `originalImageKey` mismatch sets `FAILED` then acks.

Retries use the existing queue (WARDROBE-15): Lambda timeout **60s**, visibility timeout **120s** (visibility must stay greater than the timeout; AWS EventSourceMappings require this), `maxReceiveCount: 3`, then the DLQ + CloudWatch alarms. The processing DLQ uses the same **120s** visibility because `ProcessingFn` consumes it (WARDROBE-61). Retryable DynamoDB / provider / S3 errors are returned as SQS batch item failures so the message is redelivered. On the last receive (`ApproximateReceiveCount >= 3`) the worker writes `processingStatus: FAILED` plus `processingError` and acks. The same Lambda also consumes the processing DLQ so timeouts / crashes that never reached that last-receive write still become `FAILED` (WARDROBE-59). Dynamo is never left on `PROCESSING` as a terminal state.

Background removal (WARDROBE-26, gated by WARDROBE-62) reads the Dynamo-validated `originalImageKey` from the private media bucket, calls an injectable Gemini vision/image client (Secrets Manager credential; unit tests mock Gemini — no live Gemini calls in CI), writes `users/{userId}/items/{itemId}/processed.png`, and updates DynamoDB:

- `processedKey` — Flutter `ClothingItem.image.processedKey`
- `ai.backgroundRemoved = true`
- `ai.processedImageKey` — architecture metadata (merged into any existing `ai` map)

The original object is kept. **`BACKGROUND_REMOVAL_ENABLED` defaults to `false`** on `ProcessingFn`. When off, this step is skipped (Gemini is not called), the item is not failed for a missing Gemini image, and classify / colour use the original key. Permanent Gemini / missing-image failures throw `PermanentProcessingError` so the worker sets `FAILED` with `processingError` **only when the flag is on**. Transient failures throw `RetryableProcessingError` for SQS retry; after `maxReceiveCount` the worker (or DLQ path) sets `FAILED`.

To re-enable later: synth/deploy with `BACKGROUND_REMOVAL_ENABLED=true` or CDK context `backgroundRemovalEnabled=true`, or set that env var on `ProcessingFn` in the Lambda console (console-only edits are overwritten by the next CDK deploy).

Pipeline hooks:

1. Background removal (WARDROBE-26, Gemini) — implemented; **off by default** via `BACKGROUND_REMOVAL_ENABLED` (WARDROBE-62)
2. AI classification (WARDROBE-19/27, Gemini) — injectable `generateContent` classifier; persists `ai.detectedCategory` / `ai.detectedSubcategory` only (never overwrites user `category` / `subcategory`)
3. Colour / category detection (WARDROBE-20 / WARDROBE-29) — injectable Gemini `generateContent` detector (deployed default). Persists `ai.detectedColours` (controlled tokens such as `BLACK`, `WHITE`, `RED`, `BLUE`) and may refine `ai.detectedCategory` / `ai.detectedSubcategory`. Never overwrites user-owned `category`, `subcategory`, or `colours`. Soft Gemini failures throw `PermanentProcessingError` / `RetryableProcessingError` so the worker sets `FAILED` or retries then marks `FAILED` after exhaustion — they never 500 the worker.

Classification and colour detection both use the processed image key when present (including the key just written by Gemini), otherwise the original. Credentials come from Secrets Manager (`wardrobe/{stage}/gemini-background-removal`, `wardrobe/{stage}/gemini-classifier`, and `wardrobe/{stage}/gemini-colour`); unit tests inject mock clients or use `COLOUR_DETECTOR_STRATEGY=http` and never call a live vision API. After deploy, replace the Gemini placeholders with API keys (or JSON `{"apiKey":"...","model":"..."}`) — do not commit AI keys.

Gemini classifier and colour-detector failures follow the existing worker degrade path: permanent errors (`PermanentProcessingError`) mark the item `FAILED` and ack; transient errors (`RetryableProcessingError`) are reported as SQS batch item failures for retry, then `FAILED` after exhaustion (last receive or DLQ). The worker does not 500. A classifier HTTP 404 is permanent (WARDROBE-64) so the item is not left on `PROCESSING`.

CloudWatch (`ProcessingFn`): grep JSON fields `stage` (`bg-removal` / `classify` / `colour`), `pipelineEvent` (`start` / `success` / `fail` / `skip`), `geminiHttpStatus`, `geminiModel`, `geminiRequestPath`. Example: `{ $.stage = "classify" && $.geminiHttpStatus = 404 }`. Logs never include API keys or image bytes.

The worker still sets `processingStatus: READY` after the full pipeline returns successfully (and removes `processingError`), or `FAILED` on `PermanentProcessingError` / exhausted retries.

#### Flutter contract (WARDROBE-59)

Poll create / list / get until a terminal status. Do not treat `PROCESSING` as finished.

| `processingStatus` | Flutter |
| --- | --- |
| `PENDING` | Show processing; keep polling |
| `PROCESSING` | Show processing; keep polling |
| `READY` | Done; hide spinner |
| `FAILED` | Done; stop polling; show `processingError` when present |

`FAILED` is the only terminal failure value. There is no `ERROR` status.

#### Item processing retry (WARDROBE-123) — Flutter WARDROBE-124

One-tap retry for a **FAILED** clothing-item AI job. Reuses the same `enqueueProcessWardrobeItem` path as create (`PROCESS_WARDROBE_ITEM` `{ jobType, userId, wardrobeId, itemId, originalImageKey }`). Identity comes from the Firebase authorizer, never from a body `userId`.

```http
POST /wardrobes/{wardrobeId}/items/{itemId}/reprocess
Authorization: Bearer <firebase-id-token>
```

Body is optional. Empty, omitted, or `{}` are all accepted. Client-supplied `userId` / `processingStatus` are ignored.

**Success (`202`)** — Flutter `ClothingItem` DTO (same shape as get / create). `processingStatus` is `PENDING`. `processingError` is omitted.

```json
{
  "itemId": "item_xyz123abcd",
  "wardrobeId": "wd_abc123xyz0",
  "name": "Black T-Shirt",
  "category": "TOP",
  "image": {
    "originalKey": "users/{uid}/uploads/....jpg"
  },
  "originalImageUrl": "https://...presigned GetObject...",
  "processingStatus": "PENDING",
  "createdAt": "2026-09-03T18:45:00.000Z",
  "updatedAt": "2026-09-19T00:00:00.000Z"
}
```

Server steps on `FAILED`:

1. Owner check (`getOwnedItem`) — other-user / missing wardrobe is `404 WARDROBE_NOT_FOUND`; missing item is `404 ITEM_NOT_FOUND`
2. Premium check (`assertPremiumAi` / `features.otherAi`) — Free / Basic is `403 ENTITLEMENT_AI_REQUIRED`
3. Conditional Dynamo write `FAILED` → `PENDING` and `REMOVE processingError`
4. Enqueue `PROCESS_WARDROBE_ITEM` (same helper as create). If SendMessage fails, status is restored to `FAILED` (and the previous `processingError` when present) so Flutter can tap retry again (`500 INTERNAL_ERROR`)

The worker already accepts `PENDING` and skips `READY`. No new stuck-PENDING timeout is defined — Dynamo is never left on `PROCESSING` as a terminal state (WARDROBE-59 / DLQ). This endpoint does **not** re-enqueue `PENDING` or `PROCESSING`.

| Current `processingStatus` | Result |
| --- | --- |
| `FAILED` | `202` — reset to `PENDING`, enqueue |
| `FAILED` (concurrent second tap after the winner already reset) | `202` — return current `PENDING` item; **do not** enqueue again |
| `PENDING` | `409 PROCESSING_IN_PROGRESS` — already queued |
| `PROCESSING` | `409 PROCESSING_IN_PROGRESS` — already running |
| `READY` | `409 ITEM_NOT_RETRIABLE` — already succeeded |
| Missing `originalKey` | `400 VALIDATION_ERROR` |

| HTTP | `error.code` | When |
| --- | --- | --- |
| 202 | — | Retry accepted; poll get / list until `READY` / `FAILED` |
| 400 | `VALIDATION_ERROR` | Missing `wardrobeId` / `itemId`, no original image, or unsupported method |
| 401 | `UNAUTHENTICATED` | Missing / invalid Firebase ID token |
| 403 | `ENTITLEMENT_AI_REQUIRED` | Caller is not Premium |
| 404 | `WARDROBE_NOT_FOUND` | Wardrobe missing or not owned |
| 404 | `ITEM_NOT_FOUND` | Item missing or not owned |
| 409 | `PROCESSING_IN_PROGRESS` | Status is `PENDING` or `PROCESSING` |
| 409 | `ITEM_NOT_RETRIABLE` | Status is `READY` (or any non-FAILED, non-in-flight value) |
| 500 | `INTERNAL_ERROR` | Enqueue / Dynamo failure after the reset (status restored to `FAILED` when possible) |

Flutter WARDROBE-124 should show the retry CTA on `FAILED` only, call this endpoint, then wait for `GET /me/events` (WARDROBE-114) or poll create / list / get until a terminal status. Treat `409 PROCESSING_IN_PROGRESS` as “already running” (keep polling). Do not invent a client-side stuck-PENDING timeout unless a later backend ticket defines one.

Flutter WARDROBE-115 should prefer **AI job-done events** (`GET /me/events`) instead of blind-polling these item endpoints. Polling remains valid as a fallback.

### AI job-done events (WARDROBE-114) — Flutter WARDROBE-115 contract

When an async AI job reaches a **terminal** status (`READY` or `FAILED`), the worker writes a durable inbox row the app can list and ack. Optional FCM push uses the same deep-link payload when a device token is registered and `wardrobe/{stage}/firebase-fcm` is a real service-account JSON.

This is **not** a new AI feature. Only the existing SQS jobs emit events:

| `jobType` | Worker | Deep-link fields | Terminal `status` |
| --- | --- | --- | --- |
| `PROCESS_WARDROBE_ITEM` | `ProcessingFn` | `wardrobeId`, `itemId` | `READY` / `FAILED` |
| `RENDER_OUTFIT` | `OutfitRenderFn` | `wardrobeId`, `outfitId`, `renderId?`, `aiProfileId` | `READY` / `FAILED` |
| `RENDER_ITEM` | `OutfitRenderFn` | `wardrobeId`, `itemId`, `renderId?`, `aiProfileId` | `READY` / `FAILED` |
| `RENDER_WISH` | `OutfitRenderFn` | `wishId`, `renderId?`, `aiProfileId` (no `wardrobeId`) | `READY` / `FAILED` |

`PROCESS_AI_PROFILE` is not enqueued today and does **not** emit events. Free / Basic item create writes `READY` in-request (no SQS) and does **not** write an inbox event.

Identity comes from the Firebase authorizer (`getUserId`). Body or query `userId` is ignored. These routes are **not** entitlement-gated (same as GET item / GET render).

```http
GET    /me/events
POST   /me/events/{eventId}/ack
POST   /me/events/ack
PUT    /me/devices
DELETE /me/devices/{deviceId}
```

#### `GET /me/events`

Query:

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `unreadOnly` | boolean string | No | `true` | `true` / `1` or `false` / `0`. Invalid values are `400 VALIDATION_ERROR`. |
| `limit` | integer string | No | `20` | `1`–`50`. Newest first. |

```json
{
  "events": [
    {
      "eventId": "evt_item_item_xyz123abcd_READY",
      "jobType": "PROCESS_WARDROBE_ITEM",
      "status": "READY",
      "wardrobeId": "wd_abc123xyz0",
      "itemId": "item_xyz123abcd",
      "createdAt": "2026-09-19T10:00:00.000Z"
    },
    {
      "eventId": "evt_render_rend_abc123xyz0_FAILED",
      "jobType": "RENDER_OUTFIT",
      "status": "FAILED",
      "wardrobeId": "wd_abc123xyz0",
      "outfitId": "outfit_qwerty12",
      "renderId": "rend_abc123xyz0",
      "aiProfileId": "profile_generic_01",
      "error": "Gemini blocked the try-on request (SAFETY)",
      "createdAt": "2026-09-19T09:55:00.000Z"
    }
  ],
  "unreadCount": 2
}
```

`JobEvent` fields (Flutter DTO — never `PK` / `SK` / FCM tokens):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `eventId` | string | Yes | Deterministic. Item: `evt_item_{itemId}_{READY\|FAILED}`. Try-on: `evt_render_{renderId}_{READY\|FAILED}` (legacy jobs without `renderId` use `evt_render_{outfitId}_{aiProfileId}_{status}`). |
| `jobType` | `PROCESS_WARDROBE_ITEM` \| `RENDER_OUTFIT` \| `RENDER_ITEM` \| `RENDER_WISH` | Yes | Same values as SQS `jobType`. |
| `status` | `READY` \| `FAILED` | Yes | Terminal only. Never `PENDING` / `PROCESSING`. |
| `wardrobeId` | string | Item / outfit jobs | Soft-omitted on `RENDER_WISH`. |
| `itemId` | string | Item processing and item try-on | Soft-omitted on outfit / wish try-on events. |
| `outfitId` | string | Outfit try-on | Soft-omitted on item / wish events. |
| `wishId` | string | Wish try-on | Soft-omitted on item / outfit events. |
| `renderId` | string | Try-on when known | Soft-omitted on legacy jobs and processing events. |
| `aiProfileId` | string | Try-on | Soft-omitted on processing events. |
| `error` | string | `FAILED` when the worker had a reason | Soft-omitted on `READY`. Same short reason as `processingError` / `render.error`. |
| `createdAt` | ISO 8601 | Yes | When the inbox row was first written. |
| `acknowledgedAt` | ISO 8601 | After ack | Soft-omitted while unread. |

`unreadCount` is the total unread rows (not capped by `limit`). Soft-omit optional JSON fields — never send `null`.

#### Ack

```http
POST /me/events/{eventId}/ack
```

`200` returns the acked `JobEvent` (includes `acknowledgedAt`). Already-acked events return `200` with the existing row (idempotent). Unknown / other-user ids return `404` `EVENT_NOT_FOUND`.

```http
POST /me/events/ack
```

```json
{ "eventIds": ["evt_item_item_xyz123abcd_READY", "evt_render_rend_abc123xyz0_FAILED"] }
```

`200` `{ "events": [ JobEvent, ... ] }`. Unknown ids are skipped (so a retry after TTL expiry is still `200`). Empty `eventIds` is `400 VALIDATION_ERROR`. Max `50` ids.

#### FCM device registration (optional)

Push is optional. Flutter WARDROBE-115 can soft-stub inbox-only and add tokens later.

```http
PUT /me/devices
```

```json
{
  "token": "<fcm-registration-token>",
  "platform": "IOS",
  "deviceId": "iphone-1"
}
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `token` | string | Yes | FCM registration token. Write-only; never returned. Max 4096 chars. |
| `platform` | `IOS` \| `ANDROID` | Yes | Other values are `400 VALIDATION_ERROR`. |
| `deviceId` | string | No | Letters, numbers, `_`, `-`, max 64. If omitted, backend stores `dev_{sha256(token)[:16]}`. |

`200` `{ "deviceId", "platform", "updatedAt" }`. Same `deviceId` upserts the token (idempotent).

```http
DELETE /me/devices/{deviceId}
```

`204` even when the device is already gone.

#### Push payload (when FCM is configured)

Data keys are **strings** (FCM requirement). Same deep-link fields as `JobEvent`:

```json
{
  "eventId": "evt_item_item_xyz123abcd_READY",
  "jobType": "PROCESS_WARDROBE_ITEM",
  "status": "READY",
  "wardrobeId": "wd_abc123xyz0",
  "itemId": "item_xyz123abcd"
}
```

Notification copy (also sent):

| `jobType` | `status` | title | body |
| --- | --- | --- | --- |
| `PROCESS_WARDROBE_ITEM` | `READY` | Item ready | Your clothing item has finished processing. |
| `PROCESS_WARDROBE_ITEM` | `FAILED` | Item processing failed | We could not finish processing this item. |
| `RENDER_OUTFIT` | `READY` | Try-on ready | Your outfit try-on is ready to view. |
| `RENDER_OUTFIT` | `FAILED` | Try-on failed | We could not finish this try-on. |
| `RENDER_ITEM` | `READY` | Try-on ready | Your Virtual Try On is ready to view. |
| `RENDER_ITEM` | `FAILED` | Try-on failed | We could not finish this try-on. |
| `RENDER_WISH` | `READY` | Try-on ready | Your Virtual Try On is ready to view. |
| `RENDER_WISH` | `FAILED` | Try-on failed | We could not finish this try-on. |

Missing tokens, missing / placeholder `firebase-fcm`, Google OAuth failures, and `UNREGISTERED` tokens are **soft-fail**: the inbox row still exists, the worker does not 5xx, and stale tokens are deleted. Flutter must not require push to mark a job done.

#### Writes / idempotency / TTL

Workers call `recordJobDone` after they persist `READY` or `FAILED` (and again on the “already READY” skip path). Dynamo `Put` uses `attribute_not_exists(PK)` on `USER#{uid}` / `EVENT#{eventId}`. Retries and DLQ replays do not duplicate inbox rows or re-send FCM.

Inbox rows set `ttl` (unix seconds, 30 days). The table already has TTL on `ttl`.

#### Error codes

| HTTP | `error.code` | When |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | Missing / invalid Firebase ID token (authorizer). |
| 400 | `VALIDATION_ERROR` | Bad query, empty `eventIds`, unknown `platform`, invalid `deviceId` / `limit`. |
| 404 | `EVENT_NOT_FOUND` | Single ack of an unknown or other-user `eventId`. |
| 500 | `INTERNAL_ERROR` | Unexpected handler failure. Workers never return this for missing FCM tokens. |

#### Flutter inbox guidance (WARDROBE-115)

1. After `POST` item (Premium) or `POST .../render`, keep a local PENDING row if you want an immediate tray.
2. `GET /me/events?unreadOnly=true` (or handle FCM data) instead of tight-loop polling GET item / GET render.
3. Deep-link: item → `GET /wardrobes/{wardrobeId}/items/{itemId}`; outfit try-on → `GET /wardrobes/{wardrobeId}/outfits/{outfitId}/render` (or the outfit); item try-on → `GET /wardrobes/{wardrobeId}/items/{itemId}/render` (or the item); wish try-on → `GET /wishlist/{wishId}/render` (or the wish).
4. `POST .../ack` when the user opens or dismisses the row.
5. Polling GET item / GET render remains the fallback if the inbox is empty (event write is best-effort relative to the status field).
6. After `POST .../items/{itemId}/reprocess` (WARDROBE-123), wait for the next terminal event. `READY` is a new `eventId`. A second `FAILED` reuses `evt_item_{itemId}_FAILED` (idempotent — if that row was already acked, poll GET item).

### Outfits

Identity comes from the Firebase authorizer (`getUserId`). The wardrobe must belong to that user before any outfit operation. Every referenced `itemId` must already exist in that wardrobe. Body `userId` is ignored.

```http
POST   /wardrobes/{wardrobeId}/outfits
GET    /wardrobes/{wardrobeId}/outfits
GET    /outfits
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}
PATCH  /wardrobes/{wardrobeId}/outfits/{outfitId}
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/render
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/render
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}
GET    /wardrobes/{wardrobeId}/worn-on
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/share
```

Create body (`name` and `items` required):

```json
{
  "name": "Friday Night",
  "items": [
    { "itemId": "item_...", "slot": "TOP" },
    { "itemId": "item_...", "slot": "BOTTOM" }
  ]
}
```

`name` is trimmed, 1–100 characters. `items` must contain at least one entry. `slot` must be one of `TOP`, `BOTTOM`, `DRESS`, `OUTERWEAR`, `SHOES`, `ACCESSORY`, `BAG`. `ACCESSORY` may appear more than once; other slots may appear only once. Duplicate `itemId` values are rejected.

Create returns `201` with the Flutter `Outfit` DTO (`outfitId`, `wardrobeId`, `name`, `items[{itemId, slot}]`, optional `render` / `renderHistory` / `renderImageUrls`, ISO 8601 `createdAt` / `updatedAt`). List returns `{ "outfits": [...] }`. Missing or other-user wardrobes return `404` `WARDROBE_NOT_FOUND`. Missing outfits return `404` `OUTFIT_NOT_FOUND`. Referenced items that are not in the wardrobe return `404` `ITEM_NOT_FOUND`. Delete returns `204` and also deletes that outfit’s worn-on dates. Create / PATCH never accept a client-supplied `render` or `renderHistory` object.

`GET /outfits` (WARDROBE-173) is a Firebase-authorized read for the web outfits page. It lists the caller's outfits across every owned wardrobe with the same `{ "outfits": [...] }` wrapper and Outfit DTO as the nested list (`render.imageUrl` / `renderImageUrls` unchanged). Another user's outfits are never returned. There is no list pagination. Same signed try-on fields as the nested outfit get: `renderImageUrls[]`, `renderHistory[].imageUrl` (with `createdAt`), and `render.imageUrl`. `imageKey` is for `DELETE .../outfits/{outfitId}/renders` only.

### Share links (WARDROBE-126) — Flutter WARDROBE-128 / Frontend WARDROBE-127 contract

Share a **single clothing item** or **outfit** as a link + public preview. Not whole-wardrobe shares. No comments or social feed. **Growth feature** — available on Free / Basic / Premium; not entitlement-gated.

Identity on create / revoke comes from the Firebase authorizer (`getUserId`). Body / query / path `userId` is ignored. Public preview is a **separate API Gateway route with no Firebase authorizer** — the token is the capability.

```http
POST   /wardrobes/{wardrobeId}/items/{itemId}/share
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/share
DELETE /shares/{token}
GET    /public/shares/{token}
```

**`sharePath` is a relative path only.** This backend never invents or hardcodes an absolute public URL (no landing-site origin, CDN host, or deep-link scheme).

Flutter WARDROBE-128 and Frontend WARDROBE-127 compose the link the user opens:

```text
absoluteShareUrl = {landing-site base from client env} + sharePath
```

Example: landing-site base `https://share.example` + `sharePath` `/share/shr_V1StGXR8_Z5jdHi6B-myT` → `https://share.example/share/shr_V1StGXR8_Z5jdHi6B-myT`. Do not send `https://…` in `sharePath`. Do not ask this API for a public origin.

#### Create (owner only)

No request body. Returns `201` `Share`:

```json
{
  "token": "shr_V1StGXR8_Z5jdHi6B-myT",
  "resourceType": "ITEM",
  "wardrobeId": "wd_abc123xyz0",
  "itemId": "item_xyz123abcd",
  "sharePath": "/share/shr_V1StGXR8_Z5jdHi6B-myT",
  "expiresAt": "2026-10-19T12:00:00.000Z",
  "createdAt": "2026-09-19T12:00:00.000Z"
}
```

Outfit create is the same shape with `"resourceType": "OUTFIT"` and `outfitId` instead of `itemId`. Soft-omit the unused id — never send JSON `null`.

`sharePath` on this DTO is always `/share/{token}` — relative, no scheme or host. Flutter WARDROBE-128 / Frontend WARDROBE-127 prepend their landing-site base from env.

**Token:** `shr_` + 21 URL-safe `nanoid` characters. Longer than wardrobe / item ids because the token is the only secret on the public GET.

**TTL:** 30 days. `expiresAt` is ISO 8601. Dynamo also sets `ttl` (unix seconds) to the same instant so expired rows are eventually removed.

**Many tokens per resource (simpler option):** each `POST` issues a **new** token. Previous tokens stay valid until they expire or the owner revokes them. There is no one-active-per-resource constraint.

**Revoke:** `DELETE /shares/{token}` returns `204`. Idempotent if the token is already missing, revoked, or expired. Another user’s token is `404` `SHARE_NOT_FOUND` (same owner-only pattern as other routes). Revoke writes `revokedAt` and keeps the row until the original TTL so public GET can return `410` `SHARE_GONE` instead of pretending the link never existed.

Missing / other-user wardrobe, item, or outfit on create is the same as other routes: `404` `WARDROBE_NOT_FOUND` / `ITEM_NOT_FOUND` / `OUTFIT_NOT_FOUND`. Unauthenticated create / revoke is `401` `UNAUTHENTICATED`.

#### Public preview (no auth)

```http
GET /public/shares/{token}
```

`200` `SharePreview`:

```json
{
  "resourceType": "ITEM",
  "title": "Black T-Shirt",
  "imageUrl": "https://...presigned GetObject...",
  "expiresAt": "2026-10-19T12:00:00.000Z"
}
```

| Field | Notes |
| --- | --- |
| `resourceType` | `ITEM` or `OUTFIT` |
| `title` | Item or outfit `name` |
| `imageUrl` | Short-lived S3 **presigned GET** (`createPresignedGetUrl`, 900s). Soft-omitted when there is no image or presign fails. Item: `processedKey` then `originalKey`. Outfit: READY `render.imageKey`, else the first garment item’s processed/original. Never a public bucket ACL. |
| `expiresAt` | Same ISO 8601 as create |

**Never exposed:** firebase uid, `userId`, wardrobe lists, other items, private profile fields, Dynamo `PK` / `SK` / `GSI1*`, S3 object keys.

| Condition | Status | Code |
| --- | --- | --- |
| Missing or invalid token | `404` | `SHARE_NOT_FOUND` |
| Expired or revoked | `410` | `SHARE_GONE` |
| Underlying item / outfit deleted (or no longer owned by the token’s user) | `410` | `SHARE_GONE` |

**TTL drift:** while the share row still exists past `expiresAt`, GET is `410` `SHARE_GONE`. After Dynamo TTL deletes the row, GET is `404` `SHARE_NOT_FOUND`. Clients should treat both as “link no longer works.”

Account wipe (`DELETE /me` / `DELETE /me/content`) deletes the caller’s share rows (GSI1 `SHARE#USER#{uid}`). `UserWipeResult` (content wipe only) does **not** add a `deletedShares` count. `DELETE /me` returns `{ "deleted": true }` only.

Deleting an item or outfit does **not** eagerly delete its share rows. Public GET then returns `410` `SHARE_GONE`.

### Outfit worn-on log (WARDROBE-120) — Flutter WARDROBE-121 contract

Persist date-only “I wore this outfit on …” entries for a calendar / habit loop. **No AI.** Identity comes from the Firebase authorizer (`getUserId`). Body / query / path `userId` is ignored. The wardrobe and outfit must belong to that user. Not entitlement-gated (Free / Basic / Premium).

```http
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}
GET    /wardrobes/{wardrobeId}/worn-on?from=YYYY-MM-DD&to=YYYY-MM-DD
```

**Field name:** `wornOn` (string). Same camelCase in the JSON DTO and Dynamo. This is a **calendar date** `YYYY-MM-DD`, not a datetime — `createdAt` stays an ISO 8601 timestamp (when the date was first logged).

Do not send `wornOnDate`, `wornAt`, or a datetime. Flutter WARDROBE-121 should use `wornOn`.

#### Set (mark worn)

```json
{ "wornOn": "2026-09-18" }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `wornOn` | string | yes | ISO date `YYYY-MM-DD` only. Example: `2026-09-18`. Datetimes such as `2026-09-18T12:00:00.000Z` are `400 VALIDATION_ERROR`. Impossible calendars (`2026-02-31`) are `400`. |

- First log of that date → `201` with the `OutfitWornOn` entry.
- Same date again → `200` with the **existing** entry (`createdAt` unchanged). Idempotent for a calendar tap.
- Body `userId` is ignored.

```json
{
  "outfitId": "outfit_xyz123ab",
  "wardrobeId": "wd_abc123xyz0",
  "wornOn": "2026-09-18",
  "createdAt": "2026-09-18T19:10:00.000Z"
}
```

#### List (one outfit)

`GET .../outfits/{outfitId}/worn-on` returns `{ "entries": [...] }` newest date first. Empty log is `200` `{ "entries": [] }`.

#### Remove (optional unmark)

`DELETE .../worn-on/{date}` — `{date}` is `YYYY-MM-DD`. Returns `204`. Missing / already-removed dates are also `204` (idempotent). Invalid path dates are `400 VALIDATION_ERROR`. Outfit / wardrobe ownership failures stay `404` (see errors below).

#### Wardrobe calendar

`GET /wardrobes/{wardrobeId}/worn-on` returns every worn-on entry in that wardrobe (`{ "entries": [...] }`, newest `wornOn` first, then `outfitId`). Optional inclusive bounds:

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `from` | string | no | Inclusive lower bound on `wornOn` (`YYYY-MM-DD`). |
| `to` | string | no | Inclusive upper bound on `wornOn` (`YYYY-MM-DD`). |

Blank query values are omitted. Invalid dates / datetimes are `400 VALIDATION_ERROR`. `from` after `to` is `400`. Entries outside the range are excluded. Flutter should join `outfitId` to a cached outfit list for names / thumbnails — this payload stays date-only.

#### Errors

| Case | Response |
| --- | --- |
| Missing token | `401 UNAUTHENTICATED` |
| Other-user / missing wardrobe | `404 WARDROBE_NOT_FOUND` |
| Other-user / missing outfit | `404 OUTFIT_NOT_FOUND` |
| Missing / invalid `wornOn` or `{date}` | `400 VALIDATION_ERROR` |
| `from` after `to` | `400 VALIDATION_ERROR` |

No `WORN_ON_NOT_FOUND`. Soft-omit unused optional fields; never send JSON `null`. Create / PATCH outfit never accept client-supplied worn-on arrays. GET outfit / list outfits are unchanged (no `wornOn` field) — Flutter reads the dedicated routes.

**Dynamo (single-table, same outfit keys):** `PK = WARDROBE#{wardrobeId}`, `SK = OUTFIT#{outfitId}#WORN#{YYYY-MM-DD}`, `entityType = WORN_ON`. One row per outfit+date. Deleting an outfit also deletes its worn-on rows. `DELETE /me` and `DELETE /me/content` wipe them with the wardrobe children. Entitlement outfit caps count `OUTFIT` rows only.

### Outfit try-on / render (WARDROBE-47)

Identity comes from the Firebase authorizer (`getUserId`). Body / query / path `userId` is ignored. The outfit must belong to that user. The AI profile must be `READY` and readable: owner `PERSONAL`, or any authenticated user for shared `GENERIC_MODEL`.

```http
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/render
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/render
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders
```

Request body (`aiProfileId` required). Optional `items` replaces the outfit item set for this render (same `{itemId, slot}` shape as create). Optional `itemIds` selects a subset of the outfit's existing items (must already be on the outfit; use `items` to change slots):

```json
{
  "aiProfileId": "profile_generic_01",
  "items": [
    { "itemId": "item_...", "slot": "TOP" },
    { "itemId": "item_...", "slot": "BOTTOM" }
  ]
}
```

```text
POST /render
  → outfit.render.status = PENDING
  → SQS RENDER_OUTFIT
  → worker: PROCESSING → READY | FAILED
GET /render  (Flutter poll)
GET /wardrobes/{wardrobeId}/outfits/{outfitId}  (same render object)
```

POST returns `202` with the Flutter `Outfit` DTO including `render` (and history when earlier try-ons exist). GET `/render` returns the Flutter `OutfitRender` record for the current request (poll). GET outfit and list include `render` plus append-only history (WARDROBE-85) — see **Outfit render history** below.

```json
{
  "status": "READY",
  "aiProfileId": "profile_generic_01",
  "imageKey": "users/uid/outfits/outfit_xyz123ab/renders/rend_new1abcd.png",
  "imageUrl": "https://...presigned GetObject..."
}
```

| Field | When present |
| --- | --- |
| `status` | Always: `PENDING` \| `PROCESSING` \| `READY` \| `FAILED` |
| `aiProfileId` | Profile used for this request |
| `imageKey` | `READY` — S3 object `users/{uid}/outfits/{outfitId}/renders/{renderId}.png` (legacy rows may still use `…/render.png`) |
| `imageUrl` | `READY` on list / GET outfit / GET `/render` — 15-minute presigned GET. Soft-omitted if that presign fails |
| `error` | `FAILED` — human-readable reason (Gemini block, missing image, profile not READY, …) |

AuthZ / validation:

| Case | Response |
| --- | --- |
| Missing token | `401 UNAUTHENTICATED` |
| Other-user / missing wardrobe | `404 WARDROBE_NOT_FOUND` |
| Other-user / missing outfit | `404 OUTFIT_NOT_FOUND` |
| Unknown / other-user PERSONAL profile | `404 AI_PROFILE_NOT_FOUND` |
| Profile not `READY`, no reference images, item has no photo | `400 VALIDATION_ERROR` |
| GET `/render` before any POST | `404 RENDER_NOT_FOUND` |

The clothing-item worker is unchanged (`PROCESS_WARDROBE_ITEM` only). Try-on uses a dedicated queue `wardrobe-outfit-render-{stage}` + `OutfitRenderFn` so item-processing poison handling stays isolated.

**Worker:** Dynamo is the source of truth. It reloads the outfit (owner check), the profile (`getReadableAiProfile` + `READY` + the frontal `front.*` reference image + optional WARDROBE-80 / WARDROBE-82 body/context fields), and each garment (prefer `originalKey`, else `processedKey` — cutouts overlay too easily). Outfit try-on sends Gemini one image per garment — the cover (WARDROBE-307). Gemini `generateContent` (image, `3:4`) writes a **new** `renders/{renderId}.png` and **appends** that key to `renderHistory` — it does not overwrite earlier successful try-ons. Present body fields are added to the prompt (`height: 175 cm`, `bra size: 34B`, …); missing fields are omitted and do not fail render. Permanent Gemini / missing-image / profile errors set `FAILED` with `render.error` and ack (history of earlier successes is kept). Transient errors are SQS batch failures (`maxReceiveCount: 3` then DLQ). Poison messages (invalid JSON, wrong `jobType`, missing fields) are acked.

### Outfit render history (WARDROBE-85) — Flutter WARDROBE-84 contract

Successful try-ons are **append-only** on generate. A later POST `/render` updates the current `render` status (`PENDING` → worker → `READY` / `FAILED`) but does **not** replace earlier READY images in S3 or Dynamo. The owner can remove one photo with `DELETE .../renders` (WARDROBE-149) — see below.

**Shape:** existing `render` (current / latest try-on) **plus** a newest-first history array **plus** a newest-first URL list. Latest is clearly `render.imageUrl` when the current render is `READY` and that presign succeeds, and is also `renderImageUrls[0]` / `renderHistory[0]` when those fields are present.

Owner-only, same as today. Identity comes from the Firebase authorizer. List and get use this DTO. GET `/render` stays the single current `OutfitRender` poll record (WARDROBE-47) — it does not include history.

```json
{
  "outfitId": "outfit_xyz123ab",
  "wardrobeId": "wd_abc123xyz0",
  "name": "Friday Night",
  "items": [
    { "itemId": "item_...", "slot": "TOP" },
    { "itemId": "item_...", "slot": "BOTTOM" }
  ],
  "render": {
    "status": "READY",
    "aiProfileId": "profile_generic_01",
    "imageKey": "users/{uid}/outfits/outfit_xyz123ab/renders/rend_new1abcd.png",
    "imageUrl": "https://...presigned GetObject for latest..."
  },
  "renderHistory": [
    {
      "imageKey": "users/{uid}/outfits/outfit_xyz123ab/renders/rend_new1abcd.png",
      "imageUrl": "https://...presigned GetObject for latest...",
      "createdAt": "2026-09-11T08:00:00.000Z",
      "aiProfileId": "profile_generic_01"
    },
    {
      "imageKey": "users/{uid}/outfits/outfit_xyz123ab/render.png",
      "imageUrl": "https://...presigned GetObject for earlier...",
      "createdAt": "2026-09-10T08:00:00.000Z",
      "aiProfileId": "profile_generic_01"
    }
  ],
  "renderImageUrls": [
    "https://...presigned GetObject for latest...",
    "https://...presigned GetObject for earlier..."
  ],
  "createdAt": "2026-09-03T19:10:00.000Z",
  "updatedAt": "2026-09-11T08:00:00.000Z"
}
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `render` | object | no | Current try-on. Same WARDROBE-47 fields: `status`, `aiProfileId`, optional `imageKey` / `imageUrl` / `error`. Flutter that only reads `render` keeps working. |
| `render.status` | string | when `render` present | `PENDING` \| `PROCESSING` \| `READY` \| `FAILED` |
| `render.aiProfileId` | string | when `render` present | Profile used for the current request |
| `render.imageKey` | string | `READY` only | Latest S3 key. Legacy single-file rows may still be `…/outfits/{outfitId}/render.png` |
| `render.imageUrl` | string | no | Latest presigned GET (900s). Present when current status is `READY` and that presign succeeds |
| `render.error` | string | `FAILED` only | Worker reason |
| `renderHistory` | array | no | Successful try-ons, **newest first**, including the latest. Soft-omitted when there are none. Never includes PENDING / FAILED |
| `renderHistory[].imageKey` | string | yes | Stored S3 key. Not an HTTPS URL |
| `renderHistory[].createdAt` | string | yes | ISO 8601 when that try-on became READY |
| `renderHistory[].aiProfileId` | string | yes | Profile used for that try-on |
| `renderHistory[].imageUrl` | string | no | Presigned GET for that key. Soft-omitted when that presign fails |
| `renderImageUrls` | string[] | no | Presigned GET URLs only, **newest first**. `[0]` is the latest URL that presigned successfully. Soft-omitted when empty |

Soft-omit rules (must not break list / get / create / PATCH / POST `/render`):

- **Presign failure** — omit that URL only (`render.imageUrl` and/or that `renderHistory[].imageUrl`, and drop it from `renderImageUrls`). Do **not** fail the whole response. List / get still return `200`.
- **All history presigns fail** — omit `renderImageUrls`. Keep `renderHistory` entries without `imageUrl`. Keep `render.status` / `imageKey`.
- **No successful try-ons yet** — omit `renderHistory` and `renderImageUrls`.
- **Current render is PENDING / PROCESSING / FAILED** — `render` has no `imageUrl`. Previous successes still appear in `renderHistory` / `renderImageUrls`.
- **Legacy outfit** with only `render.imageKey` and no stored `renderHistory` — list/get still return that image as a one-entry newest-first list (seeded from the current READY key).
- **URLs are never written to Dynamo.** Same helper / TTL as clothing-item `originalImageUrl` (`createPresignedGetUrl`, `expiresIn` **900**).
- **Create / PATCH** never accept client-supplied `render`, `renderHistory`, or `renderImageUrls`.
- **Auth** — owner-only, same as outfit CRUD. Other-user / missing wardrobe or outfit stays `404`.

Flutter WARDROBE-84 should:

1. Keep using `render.status` / `render.imageUrl` for the current try-on (poll GET `/render` or GET outfit until `READY` / `FAILED`).
2. Bind the gallery to `renderImageUrls` (newest first; index `0` is latest when present).
3. Use `renderHistory` when a timestamp or `aiProfileId` caption is needed. Skip entries with no `imageUrl`.
4. Treat a missing `renderImageUrls` as an empty gallery, not an error.
5. To remove one gallery photo, call `DELETE .../renders` with that entry’s `imageKey` (WARDROBE-149). Do not send `imageKey` in the URL — S3 keys contain slashes.

### Delete a Virtual Try On photo (WARDROBE-149) — Flutter contract

Remove **one** successful try-on photo from an **outfit, clothing item, or wish** the caller owns. Does **not** delete the outfit, item, wish, wardrobe, or Virtual Profile / reference images. Not Premium-gated (generate still is). Identity is the Firebase UID only — body `userId` is ignored.

Item **generate** is `POST/GET .../items/{itemId}/render` (WARDROBE-150) — see **Item Virtual Try On / render**. Wish generate is WARDROBE-253. Delete is not Premium-gated.

```http
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders
DELETE /wardrobes/{wardrobeId}/items/{itemId}/renders
DELETE /wishlist/{wishId}/renders
```

Request body (`imageKey` required). Use the `imageKey` from that resource’s `renderHistory[]` (or `render.imageKey`). Keys contain slashes — they must stay in the JSON body, not the path.

```json
{ "imageKey": "users/{uid}/outfits/outfit_xyz123ab/renders/rend_new1abcd.png" }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `imageKey` | string | yes | S3 object key for that try-on. Outfit: `users/{uid}/outfits/{outfitId}/` (`…/render.png` or `…/renders/{renderId}.png`). Item: `users/{uid}/items/{itemId}/renders/{renderId}.png` (legacy `…/items/{itemId}/render.png` also accepted). Wish: `users/{uid}/wishlist/{wishId}/renders/{renderId}.png`. Clothing-item `processed.png`, uploads, Virtual Profile photos, and other users’ keys are rejected. |

Success: **`204` No Content**. After this, GET outfit / GET item / list omit that history entry. Outfit GET `/render` no longer returns that image.

**Idempotent:** if the resource is owned and that `imageKey` is already gone from `renderHistory` / current `render`, the response is still `204`.

**Hero fallback:** if the deleted key is the current `render.imageKey`, current `render` is rebuilt from the newest remaining successful history entry (`READY` + that `imageKey` + `aiProfileId`). If history is then empty, `render` image fields are cleared (outfit GET `/render` is `404 RENDER_NOT_FOUND` when no current render remains). An in-flight `PENDING` / `FAILED` current render is left alone unless its `imageKey` actually matches (PENDING usually has none).

The S3 object is deleted best-effort (already-missing is fine). Dynamo is updated first so GET stops returning the photo even if S3 is briefly inconsistent.

| Case | Response |
| --- | --- |
| Missing token | `401 UNAUTHENTICATED` |
| Other-user / missing wardrobe | `404 WARDROBE_NOT_FOUND` |
| Other-user / missing outfit | `404 OUTFIT_NOT_FOUND` |
| Other-user / missing item | `404 ITEM_NOT_FOUND` |
| Missing / blank / non-string `imageKey` | `400 VALIDATION_ERROR` |
| `imageKey` not under that resource’s render prefix | `400 VALIDATION_ERROR` |
| Already deleted (owned outfit or item) | `204` |

Do not use `DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}` or `DELETE .../items/{itemId}` for this — those delete the whole outfit or item.

**Secret** `wardrobe/{stage}/gemini-try-on` (stack output `GeminiTryOnSecretName`):

- raw API key, or
- JSON `{ "apiKey", "model?", "endpoint?" }` (`api_key` / `key` also accepted)

Default model `gemini-3.1-flash-image`. Never commit AI keys.

#### After deploy — console / secret steps

1. Deploy the stack (`npm run deploy` or the pipeline). Note `ApiUrl`, `MediaBucketName`, `GeminiTryOnSecretName`, `OutfitRenderQueueUrl`.
2. Populate the try-on secret (same Gemini key as background-removal is fine):

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/gemini-try-on \
  --secret-string '{"apiKey":"your-gemini-api-key","model":"gemini-3.1-flash-image"}'
```

CDK creates the secret as a placeholder. IAM: `OutfitRenderFn` may `secretsmanager:GetSecretValue` on this secret only. `OutfitsFn` may `sqs:SendMessage` on the try-on queue and `s3:DeleteObject` for `DELETE .../renders` (WARDROBE-149). The worker may consume the queue, `GetItem` / `Query` / `UpdateItem` on the table, and S3 read + put (no delete). No extra IAM console steps if you deploy via CDK.
3. Upload GENERIC_MODEL full-body photos if you have not already (WARDROBE-45 / WARDROBE-72 keys under `shared/ai-profiles/generic/{slug}/front.png`). A missing model photo marks the render `FAILED` with `Image not found: shared/ai-profiles/generic/...`.
4. Confirm: `POST .../outfits/{outfitId}/render` with `{ "aiProfileId": "profile_generic_01" }`, then wait for `GET /me/events` (`jobType: RENDER_OUTFIT`) or poll `GET .../render` until `READY` or `FAILED`.
5. If messages land on `wardrobe-outfit-render-dlq-{stage}`, check CloudWatch alarm `wardrobe-outfit-render-dlq-{stage}` and the worker logs. After filling the secret, redrive or have Flutter retry POST.

### Item Virtual Try On / render (WARDROBE-150)

Same contract as outfit try-on, on the clothing item. Product copy is **Virtual Try On** / **Virtual Profile**. Identity is the Firebase UID — body `userId` is ignored.

```http
POST /wardrobes/{wardrobeId}/items/{itemId}/render
GET  /wardrobes/{wardrobeId}/items/{itemId}/render
```

Request body (`aiProfileId` required):

```json
{
  "aiProfileId": "profile_generic_01"
}
```

```text
POST /render
  → item.render.status = PENDING
  → SQS RENDER_ITEM (same try-on queue as outfits)
  → worker: PROCESSING → READY | FAILED
GET /render  (Flutter poll)
GET /wardrobes/{wardrobeId}/items/{itemId}  (same render object + history)
GET /wardrobes/{wardrobeId}/items            (same fields, newest-first history)
```

POST returns `202` with the Flutter `ClothingItem` DTO including pending `render` (and history when earlier try-ons exist). GET `/render` returns the current `OutfitRender` poll record (same fields as outfits). GET item and list include `render`, `renderHistory`, and `renderImageUrls` — same field names and soft-omit rules as outfit try-on.

S3 keys: `users/{uid}/items/{itemId}/renders/{renderId}.png`. History entries store `{ imageKey, createdAt, aiProfileId }` so WARDROBE-149 `DELETE .../items/{itemId}/renders` with `{ "imageKey" }` can address them. `renderId` is internal (worker / idempotency) and is never on the Flutter DTO.

Premium is enforced on **POST generate only** (`assertPremiumAi` → `403 ENTITLEMENT_AI_REQUIRED`). GET `/render`, GET item, list, and future delete are not gated.

Validation (POST):

| Case | Response |
| --- | --- |
| Missing token | `401 UNAUTHENTICATED` |
| Other-user / missing wardrobe | `404 WARDROBE_NOT_FOUND` |
| Other-user / missing item | `404 ITEM_NOT_FOUND` |
| Unknown / other-user PERSONAL profile | `404 AI_PROFILE_NOT_FOUND` |
| Profile not `READY`, no reference images, item has no `originalKey` / `processedKey` | `400 VALIDATION_ERROR` |
| GET `/render` before any POST | `404 RENDER_NOT_FOUND` |

The item must have an image (`originalKey` preferred, else `processedKey`). The Virtual Profile must be `READY` with at least one reference image (same helper as outfits). Copy to another wardrobe does **not** copy `render` / `renderHistory` (those S3 keys include the source `itemId`). Move keeps the same `itemId` and therefore the same render keys.

**Worker:** same `OutfitRenderFn` + `wardrobe-outfit-render-{stage}` queue. `RENDER_ITEM` reloads the item, the READY Virtual Profile (frontal reference + optional body context), and the single garment (every ordered original photo, cover first), then writes a new `renders/{renderId}.png` and appends `renderHistory`. Job-done inbox uses `jobType: RENDER_ITEM` with `itemId` + `renderId`.

### Wish Virtual Try On / render (WARDROBE-253)

Same Premium gate, usage (none beyond Premium), worker, and result shape as item Try On. The garment is the wish's stored `originalKey` — never a client-sent URL. Nested item `POST .../items/{itemId}/render` is unchanged.

```http
POST /try-on
POST /wishlist/{wishId}/render
GET  /wishlist/{wishId}/render
DELETE /wishlist/{wishId}/renders
```

`POST /try-on` body — exactly one of `itemId` or `wishId`:

```json
{
  "aiProfileId": "profile_generic_01",
  "wishId": "wish_abc123xyz0"
}
```

or `{ "aiProfileId": "...", "itemId": "item_..." }` (same behaviour as nested item POST `/render`, including `202` ClothingItem).

`POST /wishlist/{wishId}/render` body is `{ "aiProfileId" }` only (wish id is in the path).

**202** Wish DTO with pending `render` (and history when earlier try-ons exist). GET `/render` returns the current `OutfitRender` poll record. GET wish and list include `render`, `renderHistory`, and `renderImageUrls` — same field names and soft-omit rules as item try-on.

S3 keys: `users/{uid}/wishlist/{wishId}/renders/{renderId}.png`. `DELETE /wishlist/{wishId}/renders` with `{ "imageKey" }` removes one owned photo (same WARDROBE-149 rules; not Premium-gated). Deleting the wish deletes its try-on prefix.

Premium is enforced on **POST generate only** (`assertPremiumAi` → `403 ENTITLEMENT_AI_REQUIRED`, same message as item Try On). There is no application-level try-on 429 / usage counter for items or wishes. GET `/render`, GET wish, list, and delete are not gated. A wish Try On does **not** count toward item or wardrobe catalog limits.

Validation (POST generate):

| Case | Response |
| --- | --- |
| Both `itemId` and `wishId`, or neither (`POST /try-on`) | `400 TRYON_SOURCE_INVALID` |
| Missing token | `401 UNAUTHENTICATED` |
| Other-user / missing wish | `404 WISH_NOT_FOUND` |
| Wish has no stored image | `400 WISH_IMAGE_REQUIRED` |
| Wish has no category | `400 WISH_CATEGORY_REQUIRED` |
| Free / Basic | `403 ENTITLEMENT_AI_REQUIRED` |
| Unknown / other-user PERSONAL profile | `404 AI_PROFILE_NOT_FOUND` |
| Profile not `READY` / no reference images | `400 VALIDATION_ERROR` |
| GET `/render` before any POST | `404 RENDER_NOT_FOUND` |

**Acquire:** READY try-on photos are copied onto the new item (new S3 keys under `users/{uid}/items/{itemId}/renders/`, remapped `render` / `renderHistory` on the ITEM row). PENDING / PROCESSING / FAILED current status is not copied.

**Worker:** `RENDER_WISH` on the same try-on queue. Reloads the owned wish, READY Virtual Profile, and the wish's stored image. Job-done inbox uses `jobType: RENDER_WISH` with `wishId` + `renderId` (no `wardrobeId`).

### Outfit recommendations

Identity comes from the Firebase authorizer (`getUserId`). The wardrobe must belong to that user. Suggestions are derived from READY clothing items and are **never written** as outfits — Flutter can `POST /wardrobes/{wardrobeId}/outfits` if the user saves one.

**Entitlement (WARDROBE-229 / WARDROBE-233 / WARDROBE-235):** Basic and Premium are allowed (`assertPaidOutfitSuggestions` on the existing `paidTier` / entitlement record). Free is rejected with the existing `403 ENTITLEMENT_AI_REQUIRED` envelope (`{ "error": { "code", "message" } }`, message unchanged). Virtual Try On stays Premium-only (`assertPremiumAi`). `GET /me` feature flags are unchanged (`otherAi` stays Premium-only). `GET /billing/plans` does not list this feature and is unchanged.

```http
GET /wardrobes/{wardrobeId}/recommendations
```

GET is used because this is a read of derived suggestions (no request body, no persist). Missing or other-user wardrobes return `404` `WARDROBE_NOT_FOUND`. An empty wardrobe, or READY items that cannot form a wearable look (`TOP`+`BOTTOM`, or `DRESS`), returns `200` with `{ "recommendations": [] }` — never `500`.

Each suggestion uses the Flutter Outfit item shape (`itemId` + `slot` from `ClothingCategory`):

```json
{
  "recommendations": [
    {
      "name": "Navy + Beige look",
      "items": [
        { "itemId": "item_...", "slot": "TOP" },
        { "itemId": "item_...", "slot": "BOTTOM" },
        { "itemId": "item_...", "slot": "SHOES" }
      ]
    }
  ]
}
```

Category and colour come from AI metadata when present (`ai.detectedCategory`, `ai.detectedColours`) and otherwise fall back to the user-set `category` / `colours`. PENDING / PROCESSING / FAILED items are ignored.

**Strategy (`RECOMMENDER_STRATEGY`):**

| Value | Behaviour |
| --- | --- |
| `openai` (deployed default) | OpenAI chat completions via `wardrobe/{stage}/ai-recommender`. Invented item IDs are dropped. |
| `rules` (unset / tests) | Combinatorial silhouettes + colour compatibility. No vendor call. |
| `http` | Optional generic HTTP hook (`JSON { "apiKey", "endpoint" }`). |

The recommendations Lambda sets `RECOMMENDER_STRATEGY=openai`. Override at synth/deploy with CDK context `recommenderStrategy` or env `RECOMMENDER_STRATEGY` (`openai` / `rules` / `http`).

**Per-response bound (WARDROBE-233 / WARDROBE-235):** this is a look-count limit on a single `GET` response, not a per-day or per-month usage counter.

| Caller | Limit |
| --- | --- |
| Premium | Not product-capped. Leftover `outfitSuggestionCap` / `OUTFIT_SUGGESTION_CAP` is ignored. |
| Basic | Not product-capped. Leftover `outfitSuggestionCapBasic` / `OUTFIT_SUGGESTION_CAP_BASIC` is ignored. |
| Free | Not served — `403 ENTITLEMENT_AI_REQUIRED`. |

An internal constant `MAX_OUTFIT_SUGGESTIONS_PER_RESPONSE` (`256`) is a non-tier safety ceiling so one Lambda response cannot grow unbounded (OpenAI / HTTP vendor lists). It is not CDK context, not an env var, and not an entitlement. Rule-based generation is already bounded by `MAX_ITEMS_PER_SLOT` (at most a few dozen unique looks).

The recommendations Lambda does not receive an outfit-suggestion cap env var. No SSM parameter and no secrets.

**OpenAI secret** `wardrobe/{stage}/ai-recommender`:

- raw API key, or
- JSON `{ "apiKey", "model?", "endpoint?" }` (`api_key` / `key` / `openaiApiKey` also accepted)

Defaults when omitted: model `gpt-4.1-mini`, endpoint `https://api.openai.com/v1/chat/completions`. Never commit AI keys.

**Soft-failure policy:** OpenAI HTTP errors, timeouts, parse failures, missing/placeholder credentials, or an unusable response do **not** 500 the app. The handler falls back to the rule-based recommender and still returns `200`. Empty / insufficient READY items skip the vendor and return `{ "recommendations": [] }`.

Unit tests inject `fetchSecret` / `httpPost` (or the rule-based strategy) — no live OpenAI calls in CI.

### Related shopping links (WARDROBE-96 / WARDROBE-302) — Flutter WARDROBE-95 / WARDROBE-303 contract

Not entitlement-gated. **Free, Basic, and Premium** may call these routes. The handler does **not** read `USER#{uid}/ENTITLEMENT` and never returns `ENTITLEMENT_*`.

Identity comes from the Firebase authorizer (`getUserId`). Body or query `userId` is ignored.

```http
GET /wardrobes/{wardrobeId}/items/{itemId}/shopping-links
GET /wishlist/{wishId}/shopping-links
GET /shopping-links?limit=5&linksPerItem=8
```

| Route | Behaviour |
| --- | --- |
| Item-scoped | Shopping links for one **owned** item |
| Wish-scoped | Shopping links for one **owned** wish. Same JSON object as item-scoped so Flutter WARDROBE-303 reuses that parser. `itemId` is the `wishId`; `wardrobeId` is `""` (a wish has no wardrobe). Keywords use the wish image (`originalKey`) plus name / category / subcategory / brand / colours when present. No image follows the item path (metadata only). |
| Home / mixed | Up to `limit` **recent** items across the caller’s wardrobes (newest `updatedAt` first). Each item returns up to `linksPerItem` cards |

Query params (Home). Blank values are omitted. Invalid values are `400 VALIDATION_ERROR` before Dynamo is queried.

| Query | Default | Min | Max |
| --- | --- | --- | --- |
| `limit` | 5 | 1 | 10 |
| `linksPerItem` | 8 | 1 | 12 |

Item-scoped and wish-scoped also accept `linksPerItem` (same bounds). `limit` is ignored there unless present and invalid (`400`).

#### Link object (soft-omit unset; never `null`)

`title` (string, required), `url` (string, required), optional `merchant`, `price` (string), `currency`, `imageUrl`.

`data:` image payloads from SERP are dropped. If Bright Data returns a product title but no product URL, `url` is a Google Shopping search for that title so Flutter always has a tappable link.

#### Item response

```json
{
  "itemId": "item_xyz123abcd",
  "wardrobeId": "wd_abc123xyz0",
  "keywords": ["black nike t-shirt", "mens black crew neck tee"],
  "cached": false,
  "links": [
    {
      "title": "Nike Sportswear Club Tee",
      "url": "https://www.example.com/product",
      "merchant": "Nike",
      "price": "£24.99",
      "currency": "GBP",
      "imageUrl": "https://..."
    }
  ]
}
```

Optional `warning` is present only when the response is degraded:

```json
{
  "warning": {
    "code": "SHOPPING_UPSTREAM_UNAVAILABLE",
    "message": "Shopping links are temporarily unavailable."
  }
}
```

#### Home response

```json
{
  "items": [
    {
      "itemId": "item_xyz123abcd",
      "wardrobeId": "wd_abc123xyz0",
      "keywords": ["black nike t-shirt"],
      "cached": true,
      "links": []
    }
  ]
}
```

Home returns a section only for items that were considered. If every considered item fails upstream with no cache, `items` is `[]`.

#### Errors / soft-fail

| Case | HTTP | `code` |
| --- | --- | --- |
| Missing token | 401 | `UNAUTHENTICATED` |
| Missing / other-user wardrobe | 404 | `WARDROBE_NOT_FOUND` |
| Missing / other-user item | 404 | `ITEM_NOT_FOUND` |
| Missing / other-user wish | 404 | `WISH_NOT_FOUND` |
| Invalid `limit` / `linksPerItem` | 400 | `VALIDATION_ERROR` |
| OpenAI / Bright Data errors, timeouts, missing or placeholder secrets, parse failures | **200** | empty `links` (item-scoped) or omitted Home rows / `items: []`. Optional per-item `warning.code = SHOPPING_UPSTREAM_UNAVAILABLE` |

Never 5xx for upstream blips. Missing wardrobe/item/wish stays 404 (not a soft-fail). Foreign wishes are looked up only under the caller’s `USER#` partition — the API never reveals whether another user’s wish id exists.

#### Pipeline (server-side only)

1. Cover photo is `imageKeys[0]` (WARDROBE-306), else legacy `originalKey`. Never the processed cut-out. No cover key skips Lens with no error.
2. **Google Lens** (WARDROBE-309) via the existing Bright Data SERP zone/key: short-lived presigned S3 GET (a few minutes), URL-encoded in `https://lens.google.com/uploadbyurl?url=…&brd_json=1&brd_lens=products` with UK localisation (`gl=uk`, `hl=en`). Map `products` onto the Link DTO. If fewer than 3 usable products, use `visual_matches`. OpenAI is not called when Lens returns usable links. Timeout is 12s total; a timeout or error falls through.
3. **Keyword fallback** (WARDROBE-308): OpenAI vision/chat on the cover + metadata, then Bright Data Google Shopping (`tbm=shop`, `brd_json=json`). Do not send `udm=28`. `format` must be `"json"`.
4. **Preferred stores** (WARDROBE-310): after Lens or keyword results are assembled, matching stores are stably sorted first (relevance order kept within each group). No other store is excluded. If fewer than 3 preferred hits remain and the request budget allows, one extra Bright Data keyword SERP (`gl=uk`, same zone/key) is run with `site:` restricted to the preferred domains, using the WARDROBE-308 metadata query (stored metadata only — a Lens hit still makes no OpenAI call). Duplicates are removed by normalised link (and title+store). If the budget is exhausted, the top-up is skipped with no error.
5. A **26s request-wide deadline** caps each step at `min(its own timeout, time remaining − a small safety margin)`, derived from Lambda remaining time when available. If the budget runs out before a step can usefully run, skip it and return the soft upstream warning — never a 5xx. `ShoppingLinksFn` stays at 29s, above that deadline.
6. Cache fingerprint includes the cover key, `SHOPPING_QUERY_VERSION` (`v5-preferred`), and a short hash of the active preferred-store list so list changes are not hidden by old rows.

Flutter never talks to OpenAI or Bright Data. The presigned cover URL is never logged (it carries a signature).

#### Secrets (NEW paths)

Never commit keys. CDK creates placeholders; replace them after deploy. Stack outputs: `OpenAiShoppingSecretName`, `BrightDataSecretName`, `ShoppingPreferredStoresParamName`.

**OpenAI shopping keywords** — `wardrobe/{stage}/openai-shopping`

Raw API key, or JSON `{ "apiKey", "model?", "endpoint?" }` (`api_key` / `key` / `openaiApiKey` also accepted). Defaults: model `gpt-4.1-mini`, endpoint `https://api.openai.com/v1/chat/completions`.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/openai-shopping \
  --secret-string '{"apiKey":"sk-your-openai-key","model":"gpt-4.1-mini"}'
```

```bash
# raw key also works
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/openai-shopping \
  --secret-string "sk-your-openai-key"
```

The shopping-links Lambda reads `OPENAI_SHOPPING_SECRET_ARN` at runtime. Optional env / secret overrides: `OPENAI_SHOPPING_MODEL`, `OPENAI_SHOPPING_ENDPOINT`.

**Bright Data SERP** — `wardrobe/{stage}/bright-data`

JSON only (a raw string is rejected). The token must be a Bright Data **API key** (Bearer), and `zone` must be a **SERP API** zone — not Web Unlocker (`web_unlocker1`) and not a proxy zone. A Web Unlocker zone returns HTML even with a valid token.

| Field | Required | Notes |
| --- | --- | --- |
| `apiToken` | yes | Bearer API key from the SERP zone Overview (or Account settings). Aliases: `api_token`, `token`, `apiKey`, `api_key`, `key`, `BRIGHT_DATA_API_TOKEN` |
| `zone` | yes | SERP zone name (e.g. `serp_api1`). Alias: `zoneName`, `zone_name` |
| `endpoint` | no | Default `https://api.brightdata.com/request`. Do not point this at a proxy host |
| `customer` | no | Bright Data customer id (documented for operators; REST `/request` uses `apiToken` + `zone`) |
| `country` | no | ISO country for SERP targeting (`gl` on the Google URL and `country` on the POST body). Default `gb`. Aliases: `gl`, `geo` |
| `language` | no | Default `en`. Aliases: `hl`, `lang` |

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/bright-data \
  --secret-string '{"apiToken":"your-bright-data-api-token","zone":"serp_api1","country":"gb","language":"en"}'
```

Request sent to Bright Data (code, not the secret):

- `POST https://api.brightdata.com/request`
- `Authorization: Bearer <apiToken>`
- `Content-Type: application/json`
- `Accept: application/json`

```json
{
  "zone": "serp_api1",
  "url": "https://www.google.com/search?q=...&tbm=shop&hl=en&gl=gb&brd_json=json",
  "format": "json",
  "country": "gb"
}
```

`format` must be `"json"`. Bright Data’s SERP OpenAPI treats `"raw"` as an HTML string — that was the WARDROBE-98 CloudWatch `non-JSON body` failure. `brd_json=json` is the current parsed-JSON query value (`html` is the default). Do not add `udm=28` alongside `tbm=shop`.

On upstream failure CloudWatch logs `status`, `contentType`, and a truncated `bodySnippet` (secrets / `apiToken` / `Authorization` are never logged). Flutter still receives the WARDROBE-96 Link DTO: `200` with empty `links` (item-scoped) or omitted Home rows, plus optional `warning.code = SHOPPING_UPSTREAM_UNAVAILABLE`.

Do **not** put these keys in the Flutter app.

**Preferred stores** (WARDROBE-310) — SSM String `/wardrobe/{stage}/shopping-preferred-stores` (not a secret). CDK creates it with the default UK/fast-fashion domains. The Lambda reads it once per cold start (`SHOPPING_PREFERRED_STORES_PARAM`); a failed or malformed read uses the built-in defaults and never 5xxs. That fallback is cached for the rest of the Lambda instance (until the next cold start). Operators can edit the comma-separated list in Parameter Store without a code change; a stack deploy overwrites the live value only when the CDK default list itself changes. IAM is `ssm:GetParameter` on that one parameter only.

#### Cache (MVP)

DynamoDB single-table row, **TTL 24h**:

```text
PK  USER#{uid}
SK  SHOPPING#{itemId}          item-scoped (WARDROBE-96)
SK  SHOPPING#WISH#{wishId}     wish-scoped (WARDROBE-302)
entityType  SHOPPING_CACHE
ttl         unix seconds (Dynamo TTL attribute)
```

Wish cache rows are namespaced so they never collide with item rows. Wish fingerprints also include a `wish` prefix.

**Cache key** = SHA-256 of `userId` + `itemId` (wish-scoped: the `wishId`) + preferred image object key + a stable metadata fingerprint (name / category / subcategory / colours / brand). Keywords and the SERP query are stored on the row (so a cache hit skips OpenAI and Bright Data). Changing the image key or those metadata fields is a miss.

- Fresh match → `cached: true`, no vendor calls.
- **Stale-while-error:** if OpenAI or Bright Data fails and a prior cache row exists for that item — even if **expired** or the fingerprint no longer matches — that row is returned (`cached: true`) plus `warning: SHOPPING_UPSTREAM_UNAVAILABLE` instead of empty links.
- Cache write failures are logged and do not fail the request.

Account wipe (`DELETE /me` / `DELETE /me/content`) also deletes these `SHOPPING#` rows.

Unit tests inject `fetchSecret` / HTTP clients / cache / S3 image loader — no live OpenAI or Bright Data in CI.

## Auth

Identity always comes from the validated Firebase token (`sub` = Firebase UID). Clients must not send `userId` as proof of ownership.

Unauthenticated routes: `GET /health`, `GET /public/shares/{token}` (WARDROBE-126 — token is the capability), Superwall / support webhooks, `POST /support/upload-url` and `POST /support/feedback` (WARDROBE-281; optional Firebase token is verified in-Lambda on feedback). Admin support inbox routes (WARDROBE-284) require a Firebase Bearer token with custom claim `admin === true` (API Gateway authorizer plus in-Lambda claim check).

A Lambda authorizer reads the Firebase project ID from Secrets Manager and validates the ID token:

- Issuer: `https://securetoken.google.com/<firebase-project-id>`
- Audience: `<firebase-project-id>`

## Virtual Profiles (WARDROBE-43 / WARDROBE-44 / WARDROBE-45 / WARDROBE-73 / WARDROBE-80 / WARDROBE-82 / WARDROBE-157 / WARDROBE-158 / WARDROBE-160)

Phase-3 foundation. Separate from wardrobe CRUD. Outfit Virtual Try On / render is WARDROBE-47. **Flutter-facing name is Virtual Profile** (API paths stay `/ai-profiles`).

Identity comes from the Firebase authorizer (`getUserId`). Body/query/path `userId` is ignored.

**Premium (WARDROBE-160):** Flutter soft-gates the Virtual Profiles UX. Backend hard-gates PERSONAL create / list / get / mutate with `assertPremiumAi` → `403 ENTITLEMENT_AI_REQUIRED` (same code as Virtual Try On). GENERIC_MODEL catalog (`GET /ai-profiles/models` and `?type=GENERIC_MODEL`, plus GET of a GENERIC_MODEL id) stays readable without Premium so try-on internals for paid users stay simple. Auth is still the token UID only.

```http
POST   /ai-profiles
GET    /ai-profiles
GET    /ai-profiles?type=PERSONAL
GET    /ai-profiles?type=GENERIC_MODEL
GET    /ai-profiles/models
GET    /ai-profiles/{aiProfileId}
PATCH  /ai-profiles/{aiProfileId}
DELETE /ai-profiles/{aiProfileId}
POST   /ai-profiles/{aiProfileId}/uploads
POST   /ai-profiles/{aiProfileId}/reference-images
PATCH  /ai-profiles/{aiProfileId}/reference-images/main
DELETE /ai-profiles/{aiProfileId}/reference-images
```

| Route | Behaviour |
| --- | --- |
| `POST /ai-profiles` | Create a `PERSONAL` Virtual Profile for the token UID. Body is optional. Starts `READY` with `referenceImages: []` (nothing to process yet). Premium (`403 ENTITLEMENT_AI_REQUIRED`). |
| `GET /ai-profiles` | List the caller's `PERSONAL` profiles (Premium). `?type=GENERIC_MODEL` lists the shared model catalog (same as `/models`; not Premium-gated). Includes `frontImageUrl` (signed GET of `mainImageKey` on PERSONAL, or the frontal key on GENERIC_MODEL). |
| `GET /ai-profiles/models` | Virtual Try On picker: every seeded `GENERIC_MODEL` profile (WARDROBE-45). Same DTO, including `frontImageUrl`. GENERIC_MODEL does not expose `mainImageKey`. Not Premium-gated. |
| `GET /ai-profiles/{aiProfileId}` | Owner-only for `PERSONAL` (Premium). Any authenticated user may read `GENERIC_MODEL` without Premium. Other-user personal profiles return `404 AI_PROFILE_NOT_FOUND` (no leak). Same `frontImageUrl` / `mainImageKey` contract as list. |
| `PATCH /ai-profiles/{aiProfileId}` | Owner `PERSONAL` only (Premium). Update optional body/context fields (WARDROBE-80 / WARDROBE-82) and/or display `label` / `notes` (WARDROBE-158). Also backfills `mainImageKey` when refs exist. `GENERIC_MODEL` is `403 UNAUTHORIZED`. |
| `DELETE /ai-profiles/{aiProfileId}` | Owner `PERSONAL` only (`204`, Premium). Best-effort delete of S3 objects under `users/{uid}/ai-profiles/{aiProfileId}/`. Users cannot delete `GENERIC_MODEL` (`403 UNAUTHORIZED`). |
| `POST /ai-profiles/{aiProfileId}/uploads` | Owner `PERSONAL` only (Premium). Returns a Flutter `UploadTicket` for a reference photo under `users/{uid}/ai-profiles/{aiProfileId}/`. |
| `POST /ai-profiles/{aiProfileId}/reference-images` | Owner `PERSONAL` only (Premium). Attach confirmed `objectKey`(s) into `referenceImages[]`. Optional `setAsMain` / `replaceMain` (WARDROBE-157). |
| `PATCH /ai-profiles/{aiProfileId}/reference-images/main` | Owner `PERSONAL` only (Premium). Set `mainImageKey` to an existing gallery key. No re-upload. |
| `DELETE /ai-profiles/{aiProfileId}/reference-images` | Owner `PERSONAL` only (Premium). Remove one gallery key + best-effort S3 delete. Promote rules below. |

Create body (all fields optional):

```json
{
  "type": "PERSONAL",
  "referenceImages": [],
  "label": "Home look",
  "notes": "prefer natural light",
  "heightCm": 170,
  "weightKg": 65,
  "bustCm": 90,
  "hipsCm": 98,
  "clothingSize": "M",
  "braSize": "34B",
  "ageYears": 28,
  "bodyType": "AVERAGE",
  "gender": "FEMALE"
}
```

- `type` — omit or `PERSONAL`. `GENERIC_MODEL` is rejected (`400`); those rows are seeded (WARDROBE-45).
- `referenceImages` — omit or `[]` on create. If sent, each key must be under `users/{uid}/`. Prefer the presign + attach flow below.
- `label` / `notes` (WARDROBE-158) — optional PERSONAL display name and free-text. Omit, `null`, or `""` to skip. Max 100 characters each (same default as other optional strings).
- Body/context fields (WARDROBE-80 / WARDROBE-82) — all optional; omit, `null`, or `""` to skip. See the Flutter contract below.
- Body `userId` / `status` are ignored.

Flutter `AiProfile` DTO (`201` / `200`) — never includes Dynamo `PK` / `SK` / `GSI1*` / `userId`:

```json
{
  "aiProfileId": "profile_abc123xyz0",
  "type": "PERSONAL",
  "referenceImages": [],
  "status": "READY",
  "createdAt": "2026-09-06T08:00:00.000Z",
  "updatedAt": "2026-09-06T08:00:00.000Z"
}
```

`mainImageKey` is PERSONAL-only. Soft-omitted when empty. When set it is always a member of `referenceImages`. `frontImageUrl` is the signed GET of that key (compat with Flutter WARDROBE-71). GENERIC_MODEL rows omit `mainImageKey` and keep frontal seeding (`front.*` else first).

Seeded generic models include optional `label` (picker display name) plus seeded body/context defaults (WARDROBE-80). PERSONAL rows may also store `label` and `notes` (WARDROBE-158). Empty `label` / `notes` / body/context fields (including `braSize`) are **soft-omitted** from every response — they are never required and never sent as `null`.

List / models (`200`):

```json
{
  "aiProfiles": [
    {
      "aiProfileId": "profile_abc123xyz0",
      "type": "PERSONAL",
      "referenceImages": [],
      "status": "READY",
      "createdAt": "2026-09-06T08:00:00.000Z",
      "updatedAt": "2026-09-06T08:00:00.000Z"
    }
  ]
}
```

`type` is `PERSONAL` \| `GENERIC_MODEL`. `status` is `PENDING` \| `PROCESSING` \| `READY` \| `FAILED`.

### Body / context fields (WARDROBE-80) — Flutter WARDROBE-81 contract

Same camelCase names in the JSON DTO, Dynamo attributes, and the Gemini try-on prompt. **Units are encoded in the field names** (cm / kg / years). There is no separate unit-preference field — Flutter should send metric values only.

| JSON / Dynamo field | Type | Unit | Required | Notes |
| --- | --- | --- | --- | --- |
| `heightCm` | number (int or decimal) | centimetres | no | Range 50–250 |
| `weightKg` | number (int or decimal) | kilograms | no | Range 15–400 |
| `bustCm` | number (int or decimal) | centimetres | no | Range 40–200 |
| `waistCm` | number (int or decimal) | centimetres | no | Range 40–200 (WARDROBE-299) |
| `hipsCm` | number (int or decimal) | centimetres | no | Range 40–200 |
| `clothingSize` | string | — | no | Free-form clothing size, max 32 chars. Examples: `XS`, `S`, `M`, `L`, `XL`, `UK 10`, `US 8` |
| `clothingSizeRange` | object | — | no | Optional UK/US/EU numeric `{min,max}` (WARDROBE-299). Example: `{"uk":{"min":6,"max":8},"us":{"min":2,"max":4},"eu":{"min":34,"max":36}}` |
| `braSize` | string | — | no | Free-form bra / cup size, max 32 chars. Examples: `34B`, `32C`, `36DD`. Not canonicalized. Flutter WARDROBE-83 should send this name. |
| `ageYears` | integer | years | no | Range 1–120 |
| `bodyType` | string | — | no | Recommended: `SLIM`, `AVERAGE`, `ATHLETIC`, `CURVY`, `FULLER`, `PLUS`, `PLUS_SIZE`, `PETITE`. Other non-empty strings are stored. Known tokens are canonicalized (`slim` → `SLIM`, `plus_size` → `PLUS_SIZE`). |
| `gender` | string | — | no | Recommended: `FEMALE`, `MALE`, `NON_BINARY`, `UNSPECIFIED`. Other non-empty strings are stored. Known tokens are canonicalized (`non-binary` → `NON_BINARY`). |
| `bodyShape` | string | — | no | Recommended: `STRAIGHT`, `PEAR`, `BALANCED`, `HOURGLASS`, `APPLE`, `FULLER_BALANCED`, `INVERTED_TRIANGLE` (WARDROBE-299). Other non-empty strings are stored. |
| `heightCategory` | string | — | no | Recommended: `PETITE`, `REGULAR`, `TALL` (WARDROBE-299). Other non-empty strings are stored. |
| `measurementsCm` | object | centimetres | no | Optional `{bust, waist, hips}` (WARDROBE-299). Soft-omitted when empty. |

Soft-omit rules (must not break create / get / list / try-on):

- **Create (`POST /ai-profiles`)** — omit a field, or send `null` / `""`, to skip it. Invalid types or out-of-range numbers are `400 VALIDATION_ERROR`.
- **Update (`PATCH /ai-profiles/{aiProfileId}`)** — owner `PERSONAL` only. Send at least one writable field (body/context **or** `label` **or** `notes`). `null` or `""` **clears** that stored field. Omitted fields are left unchanged.
- **Responses** — a field is present only when a value is stored. Never `null`. List, get, create, update, attach, and `/models` all use this DTO.
- **Try-on** — stored fields are copied into the Gemini prompt as `height: 175 cm`, `weight: 70 kg`, … Missing fields are not mentioned. Empty context does not fail render.
- **Images** — `frontImageUrl` follows `mainImageKey` on PERSONAL (WARDROBE-157). `referenceImages` / `referenceImageUrls` are unchanged (WARDROBE-73 / WARDROBE-79). GENERIC_MODEL still uses the frontal filename rule.

PATCH example:

```http
PATCH /ai-profiles/{aiProfileId}
```

```json
{
  "heightCm": 172.5,
  "weightKg": 64,
  "clothingSize": "M",
  "bustCm": null
}
```

`bustCm: null` removes a previously stored bust. GENERIC_MODEL rows cannot be patched (`403`).

### Display name and notes (WARDROBE-158) — Flutter contract

Optional PERSONAL display fields on the same Virtual Profile DTO. Same camelCase in JSON and Dynamo. These are **not** body/context and are **not** copied into the Virtual Try On prompt.

| JSON / Dynamo field | Type | Required | Notes |
| --- | --- | --- | --- |
| `label` | string | no | Display name, max **100** characters (same default as other optional strings). Trimmed. Soft-omitted when empty. GENERIC_MODEL catalog rows already expose this for the picker. |
| `notes` | string | no | PERSONAL free-text, max **100** characters (same default as other optional strings). Trimmed. Soft-omitted when empty. |

Soft-omit rules (must not break create / get / list / try-on):

- **Create (`POST /ai-profiles`)** — omit a field, or send `null` / `""`, to skip it. Non-string or over-limit values are `400 VALIDATION_ERROR`.
- **Update (`PATCH /ai-profiles/{aiProfileId}`)** — owner `PERSONAL` only. Send at least one writable field (body/context **or** `label` **or** `notes`). `null` or `""` **clears** that stored attribute. Omitted fields are left unchanged.
- **Responses** — a field is present only when a value is stored. Never `null`.
- **Images** — no change. `referenceImages` / `mainImageKey` / `frontImageUrl` stay as WARDROBE-157.
- **GENERIC_MODEL** — PATCH remains `403`. Catalog `label` is unchanged.

PATCH example:

```http
PATCH /ai-profiles/{aiProfileId}
```

```json
{
  "label": "Home look",
  "notes": "prefer natural light"
}
```

```json
{
  "label": null,
  "notes": ""
}
```

`null` / `""` remove a previously stored display field.

### Bra size (WARDROBE-82) — Flutter WARDROBE-83 contract

**Field name:** `braSize` (string). Same camelCase in the JSON DTO, Dynamo, and the Gemini try-on prompt. No stronger existing convention was found (`cupSize` / `bra_size` are not used). Flutter WARDROBE-83 should adopt `braSize`.

| JSON / Dynamo field | Type | Required | Notes |
| --- | --- | --- | --- |
| `braSize` | string | no | Free-form, max 32 chars. Examples: `34B`, `32C`, `36DD`. Stored as sent (trimmed). Not canonicalized. |

Same soft-omit rules as the WARDROBE-80 body/context fields:

- **Create (`POST /ai-profiles`)** — omit `braSize`, or send `null` / `""`, to skip it. Non-string values are `400 VALIDATION_ERROR`. Missing `braSize` must not break create.
- **Update (`PATCH /ai-profiles/{aiProfileId}`)** — owner `PERSONAL` only. `null` or `""` **clears** a previously stored `braSize`. Omitted fields are left unchanged. WARDROBE-80 fields stay independently writable.
- **Responses** — present only when a value is stored. Never `null`. List, get, create, and update all use this DTO.
- **Try-on** — when stored, copied into the Gemini prompt as `bra size: 34B`. Missing `braSize` is not mentioned and does not fail render.
- **Images** — `frontImageUrl` follows `mainImageKey` on PERSONAL (WARDROBE-157). `referenceImages` / `referenceImageUrls` are unchanged (WARDROBE-73 / WARDROBE-79). GENERIC_MODEL still uses the frontal filename rule.
- **GENERIC_MODEL** — catalog seeds do not set `braSize`. The field is for PERSONAL profiles.

PATCH example:

```http
PATCH /ai-profiles/{aiProfileId}
```

```json
{
  "braSize": "32C"
}
```

### Reference image GET URLs (WARDROBE-73 / WARDROBE-157) — Flutter contract

`referenceImages` stays the stored S3 object keys. List and get also add short-lived HTTPS GET URLs (same helper / TTL as clothing-item `originalImageUrl`: `createPresignedGetUrl`, `expiresIn` **900**). URLs are never written to Dynamo.

**Flutter WARDROBE-71 should read `frontImageUrl`.** Do not treat `referenceImages` as display URLs. PERSONAL also exposes `mainImageKey` (the object key `frontImageUrl` is signed from).

| Field | When present |
| --- | --- |
| `referenceImages` | Always (may be `[]`). S3 keys only — not HTTPS. Max 10. |
| `mainImageKey` | PERSONAL only, when the gallery is nonempty. Soft-omitted when empty. Always a member of `referenceImages`. GENERIC_MODEL omits this field. |
| `frontImageUrl` | When a main / frontal key exists and presign succeeds. Soft-omitted if presign fails or there are no refs. PERSONAL: signed GET of `mainImageKey`. GENERIC_MODEL: signed GET of the frontal key. |
| `referenceImageUrls` | When additional (non-main / non-frontal) keys exist and those presigns succeed. Map of `objectKey` → GET URL. Omitted when there are no extra angles or those presigns fail |

PERSONAL main key: stored `mainImageKey` when it is still in `referenceImages`. If missing (legacy rows), resolve with the existing frontal rule — a `referenceImages` entry whose filename starts with `front.` (seeded GENERIC_MODEL `front.png`, WARDROBE-72), otherwise the first key — and **persist on the next mutating write** (create-with-refs, body PATCH, attach, set-main, delete-one). GET / list never write Dynamo. GENERIC_MODEL never mutates `mainImageKey`; keep existing frontal seeding.

PERSONAL get/list/create also coerce a Dynamo String Set or `{ objectKey }` entry into keys before presigning (WARDROBE-79); GENERIC_MODEL catalog rows were already a string list.

A presign failure is logged and the URL field is omitted; list / get / create / attach still return `200` / `201`. Same pattern as item `originalImageUrl`.

Example — generic model picker row after a successful frontal presign:

```json
{
  "aiProfileId": "profile_generic_01",
  "type": "GENERIC_MODEL",
  "label": "Alex",
  "referenceImages": ["shared/ai-profiles/generic/alex/front.png"],
  "frontImageUrl": "https://...presigned GetObject for front.png...",
  "status": "READY",
  "heightCm": 175,
  "weightKg": 70,
  "clothingSize": "M",
  "ageYears": 28,
  "bodyType": "AVERAGE",
  "createdAt": "2026-09-06T00:00:00.000Z",
  "updatedAt": "2026-09-06T00:00:00.000Z"
}
```

Example — PERSONAL with a named frontal plus a side angle:

```json
{
  "aiProfileId": "profile_abc123xyz0",
  "type": "PERSONAL",
  "referenceImages": [
    "users/{uid}/ai-profiles/{aiProfileId}/side.jpg",
    "users/{uid}/ai-profiles/{aiProfileId}/front.jpg"
  ],
  "mainImageKey": "users/{uid}/ai-profiles/{aiProfileId}/front.jpg",
  "frontImageUrl": "https://...presigned GetObject for front.jpg...",
  "referenceImageUrls": {
    "users/{uid}/ai-profiles/{aiProfileId}/side.jpg": "https://...presigned GetObject for side.jpg..."
  },
  "status": "READY",
  "createdAt": "2026-09-06T08:00:00.000Z",
  "updatedAt": "2026-09-06T08:00:00.000Z"
}
```

Missing or other-user personal profiles return `404 AI_PROFILE_NOT_FOUND`. Missing tokens return `401 UNAUTHENTICATED`. Delete / upload / attach / PATCH on a generic model returns `403 UNAUTHORIZED`.

### Reference-image upload (WARDROBE-44) — Flutter contract

Same pattern as clothing-item uploads (`POST /uploads`): the API never accepts image bytes. Flutter asks for a time-limited PUT URL, writes directly to the private media bucket, then confirms the key.

```text
POST /ai-profiles/{aiProfileId}/uploads
        │
        v
Lambda (owner PERSONAL only)
        │  S3 presigned PUT
        v
Flutter PUT image to uploadUrl
        │
        v
POST /ai-profiles/{aiProfileId}/reference-images
        │
        v
DynamoDB referenceImages[] + status READY
```

Presign request (`contentType` required; `contentLength` optional, 1–10485760):

```http
POST /ai-profiles/{aiProfileId}/uploads
```

```json
{
  "contentType": "image/jpeg",
  "purpose": "AI_PROFILE_REFERENCE",
  "contentLength": 2048
}
```

`contentType` must be `image/jpeg`, `image/png`, `image/webp`, or `image/heic`. `purpose` may be omitted; when sent it must be `AI_PROFILE_REFERENCE`. Body `userId` is ignored. The object key is always `users/{tokenUid}/ai-profiles/{aiProfileId}/{id}.{ext}` — never a body `userId`.

`201` `UploadTicket`:

```json
{
  "uploadUrl": "https://...",
  "objectKey": "users/{uid}/ai-profiles/{aiProfileId}/{id}.jpg",
  "expiresIn": 900
}
```

Flutter then `PUT`s the bytes to `uploadUrl` with the same `Content-Type` (and `Content-Length` when declared). Browser PUTs use the same MediaBucket CORS rule as `POST /uploads` (WARDROBE-176).

Confirm / attach (`objectKey` and/or `objectKeys`; at least one required):

```http
POST /ai-profiles/{aiProfileId}/reference-images
```

```json
{
  "objectKey": "users/{uid}/ai-profiles/{aiProfileId}/{id}.jpg",
  "setAsMain": true,
  "replaceMain": false
}
```

or

```json
{
  "objectKeys": [
    "users/{uid}/ai-profiles/{aiProfileId}/{id}.jpg",
    "users/{uid}/ai-profiles/{aiProfileId}/{id}.png"
  ]
}
```

Rules:

- Owner `PERSONAL` only. Other-user personal → `404 AI_PROFILE_NOT_FOUND`. `GENERIC_MODEL` → `403 UNAUTHORIZED`.
- Each key must be a file directly under `users/{tokenUid}/ai-profiles/{aiProfileId}/`. Cross-user keys, wardrobe-item upload keys, and nested paths are `400 VALIDATION_ERROR`.
- Keys are appended (deduped, existing order kept). Combined list max is 10.
- `setAsMain` (boolean, optional) — default **true** when the gallery was empty before attach, otherwise **false**. When true, the first incoming key becomes `mainImageKey`.
- `replaceMain` (boolean, optional, default false) — only valid with `setAsMain: true` (`400` otherwise). After a successful Dynamo update, best-effort delete the previous main S3 object and drop it from `referenceImages`. If attach never succeeds (validation, not found, Dynamo failure), the old main photo is left untouched.
- Replacing the main photo at a full gallery (10 keys) is allowed: the previous main is removed in the same write so the combined list stays at 10.
- `200` returns the updated Flutter `AiProfile` DTO (`mainImageKey` + `frontImageUrl`).

Set main without re-upload:

```http
PATCH /ai-profiles/{aiProfileId}/reference-images/main
```

```json
{
  "objectKey": "users/{uid}/ai-profiles/{aiProfileId}/{id}.jpg"
}
```

`objectKey` must already be in `referenceImages` (`400` otherwise). Sets `mainImageKey`. No S3 write. Body `userId` is ignored.

Delete one reference photo:

```http
DELETE /ai-profiles/{aiProfileId}/reference-images
```

```json
{
  "objectKey": "users/{uid}/ai-profiles/{aiProfileId}/{id}.jpg",
  "promoteObjectKey": "users/{uid}/ai-profiles/{aiProfileId}/{other}.jpg"
}
```

- Non-main: remove from the array + best-effort S3 delete. `mainImageKey` is unchanged (or backfilled if it was missing).
- Deleting main with **exactly one** other photo left: auto-promote the remaining key.
- Deleting main with **two or more** others remaining: `promoteObjectKey` is required and must be another remaining key. Missing promote → `400 MAIN_IMAGE_REQUIRED`. Invalid promote → `400 VALIDATION_ERROR`.
- Deleting the last image: empty gallery, `mainImageKey` is cleared (soft-omitted).
- S3 delete is best-effort **after** a successful Dynamo update.

`POST /uploads` stays clothing-item only (`purpose: WARDROBE_ITEM`). Do not send `AI_PROFILE_REFERENCE` there.

Virtual Try On (outfit and item) uses `selectTryOnProfileImageKeys`: one person photo, preferring `mainImageKey` when it is still in the gallery, otherwise the frontal filename rule. GENERIC_MODEL keeps frontal seeding.

### Status transition

```text
POST /ai-profiles (empty refs)     READY
POST .../uploads                   no Dynamo write (status unchanged)
POST .../reference-images          READY   ← this ticket (no worker)

Future PROCESS_AI_PROFILE worker (not shipped):
  attach could return PENDING
  worker: PENDING → PROCESSING → READY | FAILED
```

This ticket does **not** enqueue `PROCESS_AI_PROFILE`. The clothing-item worker only accepts `PROCESS_WARDROBE_ITEM` and would drop any other job type as poison. The in-repo hook is `statusAfterReferenceImagesAttached()` (returns `READY`) plus `buildProcessAiProfileJob()`. A later worker ticket can flip attach to `PENDING` and enqueue that job.

### Generic models (WARDROBE-45 / WARDROBE-299)

33 `READY` `GENERIC_MODEL` profiles are written at deploy by a CDK custom resource (`GenericModelSeedFn`). IDs are stable so Flutter can cache them. Users still cannot `POST` or `DELETE` generic models (`400` / `403`). Account wipe never touches the catalog.

| `aiProfileId` | `label` | Placeholder S3 key | Seeded body context |
| --- | --- | --- | --- |
| `profile_generic_01` | Alex | `shared/ai-profiles/generic/alex/front.png` | `heightCm` 175, `weightKg` 70, `clothingSize` M, `ageYears` 28, `bodyType` AVERAGE |
| `profile_generic_02` | Jordan | `shared/ai-profiles/generic/jordan/front.png` | `heightCm` 168, `weightKg` 62, `clothingSize` S, `ageYears` 26, `bodyType` SLIM |
| `profile_generic_03` | Sam | `shared/ai-profiles/generic/sam/front.png` | `heightCm` 180, `weightKg` 78, `clothingSize` L, `ageYears` 30, `bodyType` ATHLETIC |
| `profile_generic_04` | Riley | `shared/ai-profiles/generic/riley/front.png` | `heightCm` 162, `weightKg` 58, `clothingSize` S, `ageYears` 24, `bodyType` PETITE |

WARDROBE-299 adds `profile_generic_05`–`profile_generic_33` (Simone through Amber) with the same `shared/ai-profiles/generic/{slug}/front.png` key layout plus optional `gender`, `clothingSizeRange`, `measurementsCm`, `bodyShape`, and `heightCategory`. The original four rows are unchanged.

List (same payload from either route):

```http
GET /ai-profiles/models
GET /ai-profiles?type=GENERIC_MODEL
```

```json
{
  "aiProfiles": [
    {
      "aiProfileId": "profile_generic_01",
      "type": "GENERIC_MODEL",
      "label": "Alex",
      "referenceImages": ["shared/ai-profiles/generic/alex/front.png"],
      "frontImageUrl": "https://...presigned GetObject for front.png...",
      "status": "READY",
      "heightCm": 175,
      "weightKg": 70,
      "clothingSize": "M",
      "ageYears": 28,
      "bodyType": "AVERAGE",
      "createdAt": "2026-09-06T00:00:00.000Z",
      "updatedAt": "2026-09-06T00:00:00.000Z"
    }
  ]
}
```

The seed writes Dynamo rows only. It does **not** upload image bytes. Keys above are documented placeholders under a shared prefix — never commit model photos or API keys.

#### After deploy — upload real model images

1. Note `MediaBucketName` and `GenericModelCatalogIds` from the stack outputs.
2. Upload one full-body photo per model (JPEG/PNG/WebP/HEIC) to the exact placeholder key. Example:

```bash
BUCKET=$(aws cloudformation describe-stacks \
  --stack-name WardrobeStack-prod \
  --query "Stacks[0].Outputs[?OutputKey=='MediaBucketName'].OutputValue" \
  --output text)

aws s3 cp ./alex-front.png \
  "s3://$BUCKET/shared/ai-profiles/generic/alex/front.png" \
  --content-type image/png

aws s3 cp ./jordan-front.png \
  "s3://$BUCKET/shared/ai-profiles/generic/jordan/front.png" \
  --content-type image/png

aws s3 cp ./sam-front.png \
  "s3://$BUCKET/shared/ai-profiles/generic/sam/front.png" \
  --content-type image/png

aws s3 cp ./riley-front.png \
  "s3://$BUCKET/shared/ai-profiles/generic/riley/front.png" \
  --content-type image/png
```

3. Confirm the picker (Firebase ID token required):

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$API_URL/ai-profiles/models"
```

Replacing an image in place (same key) does not require re-seeding. Adding another model means editing `src/functions/ai-profiles/catalog.ts` (`GENERIC_MODEL_CATALOG_VERSION`) and redeploying, or putting a matching Dynamo row by hand.

#### Re-run the seed (CLI)

Idempotent. Preserves `createdAt`. Safe after a failed deploy or a manual row delete.

```bash
# uses TABLE_NAME when set; otherwise wardrobe-app-$STAGE (default stage=dev)
TABLE_NAME=wardrobe-app-prod npm run seed:generic-models
STAGE=prod npm run seed:generic-models
```

Requires AWS credentials that can `GetItem` / `PutItem` on `wardrobe-app-{stage}`.

#### Console fallback (no CLI)

In DynamoDB table `wardrobe-app-{stage}`, put an item:

```text
PK              AIPROFILE#GENERIC_MODEL
SK              AIPROFILE#profile_generic_01
GSI1PK          TYPE#GENERIC_MODEL
GSI1SK          AIPROFILE#profile_generic_01
entityType      AIPROFILE
userId          SYSTEM
aiProfileId     profile_generic_01
type            GENERIC_MODEL
label           Alex
status          READY
referenceImages ["shared/ai-profiles/generic/alex/front.png"]
createdAt       2026-09-06T00:00:00.000Z
updatedAt       2026-09-06T00:00:00.000Z
```

Repeat for `02`–`04`. `referenceImages` is a Dynamo string set or list of strings (this stack writes a list).

### Later-ticket hooks

| Ticket | Hook |
| --- | --- |
| WARDROBE-47 | Secret `wardrobe/{stage}/gemini-try-on` (`tryOnSecretName`). Job type `RENDER_OUTFIT` on the dedicated outfit-render queue. See **Outfit try-on / render** above. |
| WARDROBE-150 | Same try-on queue / worker. Job type `RENDER_ITEM`. See **Item Virtual Try On / render**. |
| WARDROBE-253 | Same try-on queue / worker. Job type `RENDER_WISH`. `POST /try-on` (`itemId` XOR `wishId`). See **Wish Virtual Try On / render**. |
| WARDROBE-114 | Inbox `USER#{uid}` / `EVENT#{eventId}` + optional secret `wardrobe/{stage}/firebase-fcm`. See **AI job-done events**. |

## DynamoDB keys

```text
PK                         SK                         GSI1PK                GSI1SK
USER#{uid}                 PROFILE
USER#{uid}                 ENTITLEMENT
USER#{uid}                 ENTITLEMENT#COMP           (operator comp Premium; WARDROBE-291)
USER#{uid}                 WARDROBE#{wardrobeId}
USER#{uid}                 AIPROFILE#{aiProfileId}    (omitted — sparse)
USER#{uid}                 SHOPPING#{itemId}          (24h TTL cache)
USER#{uid}                 SHOPPING#WISH#{wishId}     (24h TTL cache; WARDROBE-302)
USER#{uid}                 EVENT#{eventId}            (30d TTL inbox)
USER#{uid}                 DEVICE#{deviceId}          (FCM token)
STRIPE_EVENT#{eventId}     PROCESSED                  (90d TTL; WARDROBE-190)
STRIPE_CUSTOMER#{cus_id}   UID                        (WARDROBE-190)
WARDROBE#{wardrobeId}      ITEM#{itemId}
WARDROBE#{wardrobeId}      OUTFIT#{outfitId}
WARDROBE#{wardrobeId}      OUTFIT#{outfitId}#WORN#{YYYY-MM-DD}
SHARE#{token}              SHARE                      SHARE#USER#{uid}      SHARE#{token}
AIPROFILE#GENERIC_MODEL    AIPROFILE#{aiProfileId}    TYPE#GENERIC_MODEL    AIPROFILE#{aiProfileId}
```

Access patterns:

```text
List caller's PERSONAL profiles     Query PK=USER#{uid} begins_with SK=AIPROFILE#
Get caller's PERSONAL profile       Get USER#{uid} / AIPROFILE#{id}
Get caller's entitlement            Get USER#{uid} / ENTITLEMENT
List job-done inbox                 Query PK=USER#{uid} begins_with SK=EVENT#
Get / ack one event                 Get/Update USER#{uid} / EVENT#{eventId}
Upsert / delete FCM device          Put/Delete USER#{uid} / DEVICE#{deviceId}
List GENERIC_MODEL (picker)         Query GSI1 PK=TYPE#GENERIC_MODEL
                                    (fallback: Query PK=AIPROFILE#GENERIC_MODEL)
Get GENERIC_MODEL                   Get AIPROFILE#GENERIC_MODEL / AIPROFILE#{id}
Get share by token                  Get SHARE#{token} / SHARE
List caller's shares (account wipe) Query GSI1 PK=SHARE#USER#{uid} begins_with SK=SHARE#
Record Stripe event (idempotent)    Put STRIPE_EVENT#{eventId} / PROCESSED
Resolve uid by Stripe customer      Get STRIPE_CUSTOMER#{cus_id} / UID
```

API responses never expose `PK` / `SK` / `GSI1PK` / `GSI1SK`.

## Project layout

```text
bin/app.ts
lib/wardrobe-stack.ts
lib/entitlements.ts    isolated WARDROBE-91 Superwall webhook wiring
lib/conversion-events.ts isolated WARDROBE-249 Meta CAPI + TikTok Events API secrets
lib/stripe.ts          isolated WARDROBE-187 Stripe secrets + grantStripeSecretRead
lib/support-mail.ts    isolated WARDROBE-38 / WARDROBE-143 Resend wiring (rebase-friendly)
lib/support-inbox.ts   isolated WARDROBE-281 public feedback + WARDROBE-284 admin inbox + SupportTable + S3 POST CORS
lib/wardrobe-pipeline-stack.ts
lib/wardrobe-stage.ts
cdk.json.example
scripts/ensure-cdk-json.js
scripts/seed-generic-models.ts   idempotent GENERIC_MODEL catalog writer (WARDROBE-45)
scripts/seed-stripe.ts           idempotent Stripe Basic/Premium monthly prices (WARDROBE-187)
scripts/backfill-paid-tier.ts    idempotent ENTITLEMENT source backfill (WARDROBE-188)
scripts/grant-comp-premium.ts    operator COMP Premium grant/revoke (WARDROBE-291)
scripts/grant-support-admin.ts   set/remove Firebase `admin` custom claim (WARDROBE-284)
src/functions/
  health/
  me/                  owner-only entitlement GET + clear-content + delete-account (WARDROBE-36 / WARDROBE-91 / WARDROBE-103 / WARDROBE-154 / WARDROBE-188)
  billing/             public GET /billing/plans (WARDROBE-207) + Checkout Session (WARDROBE-189 / WARDROBE-196) + Billing Portal (WARDROBE-191)
  stripe-webhook/      public Stripe webhook (WARDROBE-190; no Firebase authorizer)
  events/              job-done inbox + FCM device registration (WARDROBE-114)
  entitlements-webhook/ public Superwall Svix webhook (WARDROBE-91)
  wardrobes/
  items/               CRUD + POST/GET render (WARDROBE-150) + POST /try-on (WARDROBE-253) + append-only history
  outfits/             CRUD + POST/GET render (WARDROBE-47) + append-only history (WARDROBE-85)
  wishlist/            CRUD + acquire (WARDROBE-244) + POST/GET render (WARDROBE-253)
  shares/              item/outfit share tokens + public preview (WARDROBE-126)
  recommendations/     owner-only derived outfits; OpenAI (default) + rule-based fallback
  shopping-links/      owner-only related shopping (WARDROBE-96 / WARDROBE-302 / WARDROBE-309 / WARDROBE-310); Google Lens then OpenAI keywords + Bright Data SERP; preferred stores ranked first
  uploads/
  ai-profiles/         CRUD + PERSONAL refs (43/44); generic catalog seed (45); body context (80); label/notes (158)
  processing/          Gemini helpers, bg-remove, classify, colour-detect, try-on, pipeline
  outfit-render/       SQS worker for RENDER_OUTFIT (WARDROBE-47) + RENDER_ITEM (WARDROBE-150) + RENDER_WISH (WARDROBE-253)
  support/             WARDROBE-38 outbound contact/bug + WARDROBE-143 public website contact + Resend client + Svix verify
  support-inbox/       WARDROBE-281 public POST /support/upload-url + /support/feedback + WARDROBE-284 admin routes
  support-webhook/     public inbound webhook entry (re-exports support/webhook)
src/shared/
  auth.ts
  firebase-token.ts
  firebase-verify.ts   shared Firebase ID-token verification (authorizer + SupportFn)
  firebase-admin-auth.ts  Admin SDK auth().deleteUser for DELETE /me (WARDROBE-154)
  dynamodb.ts
  entitlements.ts
  paid-tier.ts         paid-tier source mapping + clash rule (WARDROBE-188)
  paid-tier-backfill.ts operator ENTITLEMENT source backfill (WARDROBE-188)
  superwall-config.ts  wardrobe/{stage}/superwall JSON (WARDROBE-91 webhook + WARDROBE-103 optional cancel)
  errors.ts
  http.ts
  ids.ts
  logger.ts
  s3.ts
  secrets.ts
  sqs.ts
  svix.ts
  types.ts
  stripe-config.ts   getStripeConfig / getStripeClient (WARDROBE-187; cached; never logs the secret)
  stripe-plans.ts    Basic / Premium monthly + yearly lookup keys; reuses featuresForTier
  stripe-catalog.ts  public GET /billing/plans Stripe price catalog (WARDROBE-207; 5-minute in-memory cache)
  stripe-seed.ts     idempotent Product + monthly Price seed (yearly prices are dashboard-only)
  stripe-customer.ts one Stripe customer per Firebase uid (WARDROBE-189)
  stripe-checkout.ts Checkout Session + lookup-key price resolve (WARDROBE-189 / WARDROBE-196)
  stripe-portal.ts   Billing Portal session (WARDROBE-191)
  stripe-cancel.ts   DELETE /me Stripe cancel (WARDROBE-192; fail-closed)
  stripe-webhook.ts  Stripe-Signature verify + subscription apply (WARDROBE-190)
  conversion-events.ts Meta/TikTok event_id + payload mapping (WARDROBE-249)
  conversion-send.ts Meta CAPI + TikTok Events API send with retry (WARDROBE-249)
  billing-urls.ts    server-built checkout + portal return URLs (WARDROBE-189 / WARDROBE-191)
  validation.ts
```

## Stripe billing (WARDROBE-187 / WARDROBE-189 / WARDROBE-190 / WARDROBE-191 / WARDROBE-192 / WARDROBE-196 / WARDROBE-207)

WARDROBE-187 added isolated test/live secrets, `getStripeConfig` / `getStripeClient`, and plan lookup keys. WARDROBE-189 adds one Stripe customer per Firebase uid and authenticated `POST /billing/checkout-session`. WARDROBE-196 adds optional checkout `interval` (`monthly` default, or `yearly`) and yearly lookup keys. WARDROBE-191 adds authenticated `POST /billing/portal-session` for an existing Stripe subscriber. WARDROBE-190 adds public `POST /billing/stripe-webhook`. WARDROBE-192 cancels that customer's active Stripe subscriptions on `DELETE /me` before wiping data. WARDROBE-207 adds public `GET /billing/plans` so the web Pricing page can render live Stripe amounts with nothing hardcoded.

This stack creates **two** Secrets Manager secrets per stage and chooses which one Lambdas may read.

| Secret | Purpose |
| --- | --- |
| `wardrobe/{stage}/stripe-test` | Stripe **test** secret API key + webhook signing secret |
| `wardrobe/{stage}/stripe-live` | Stripe **live** secret API key + webhook signing secret |

Which secret a stage uses comes from CDK context `stripeMode` (or env `STRIPE_MODE`). The default is `test`. `dev`, preview, and any non-`prod` / non-`production` stage **cannot** select `live` — synth fails — so those stages never receive the live secret ARN or IAM grant.

```bash
# Default: test secret, even on prod, until operators opt in
npm run deploy -- -c stage=prod
# Live keys only on prod / production
npm run deploy -- -c stage=prod -c stripeMode=live
```

CDK creates both secrets as placeholders. Never commit secret values. After deploy, replace the **test** secret first:

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/dev/stripe-test \
  --secret-string '{"secretKey":"sk_test_...","webhookSecret":"whsec_..."}'
```

Live (prod only, after `stripeMode=live`):

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/stripe-live \
  --secret-string '{"secretKey":"sk_live_...","webhookSecret":"whsec_..."}'
```

JSON fields: `secretKey` (Stripe secret API key) and `webhookSecret` (webhook signing secret). Snake_case aliases are accepted. Lambdas receive `STRIPE_SECRET_ARN` and `STRIPE_MODE` only — never the raw key. Runtime helpers `getStripeConfig` / `getStripeClient` cache the result and **must not log** the secret key or signing secret.

**IAM.** `grantStripeSecretRead` is the reusable grant for checkout, portal, webhook, public plans, and account delete (WARDROBE-189–192 / WARDROBE-207). It grants the **active** mode secret only. `MeFn` (WARDROBE-192 account-delete cancel), `BillingFn` (WARDROBE-189 checkout + WARDROBE-191 portal + WARDROBE-207 public plans), and `StripeWebhookFn` (WARDROBE-190) have that grant. Other Lambdas cannot read Stripe secrets. Never log the secret key, webhook secret, or `Stripe-Signature`.

**Plans.** Two paid tiers — Basic and Premium — matching the existing entitlement matrix (unlimited catalog; Premium-only Try On / `otherAi`; outfit suggestions are paid-tier). Limits are not duplicated. Price **lookup keys** (not live `price_…` ids) come from config:

| Context key | Env | Default |
| --- | --- | --- |
| `stripeMode` | `STRIPE_MODE` | `test` |
| `stripeLookupKeyBasicMonthly` | `STRIPE_LOOKUP_KEY_BASIC_MONTHLY` | `wardrobe_basic_monthly` |
| `stripeLookupKeyPremiumMonthly` | `STRIPE_LOOKUP_KEY_PREMIUM_MONTHLY` | `wardrobe_premium_monthly` |
| `stripeLookupKeyBasicYearly` | `STRIPE_LOOKUP_KEY_BASIC_YEARLY` | `wardrobe_basic_yearly` |
| `stripeLookupKeyPremiumYearly` | `STRIPE_LOOKUP_KEY_PREMIUM_YEARLY` | `wardrobe_premium_yearly` |
| `billingWebOrigin` | `BILLING_WEB_ORIGIN` | cdk.json context (TEMPORARY fallback if unset) |
| `stripePortalConfigurationId` | `STRIPE_PORTAL_CONFIGURATION_ID` | unset (Stripe default portal configuration) |

Seed Products and monthly Prices against whichever key is supplied (use a **test** key first):

```bash
STRIPE_SECRET_KEY=sk_test_... npm run stripe:seed
```

The script is idempotent: it finds an existing Price by `lookup_key` or creates Product + Price. It prints `productId` / `priceId` / `lookupKey`. It does not print the secret key. Optional amount / currency overrides: `STRIPE_UNIT_AMOUNT_BASIC_MONTHLY` (default `500`), `STRIPE_UNIT_AMOUNT_PREMIUM_MONTHLY` (default `1500`), `STRIPE_CURRENCY` (default `gbp`). Optional `STRIPE_PRICE_ID_*` pins an id in runtime config only — do not commit live price ids. Yearly Prices (`wardrobe_basic_yearly` / `wardrobe_premium_yearly`) are created in the Stripe dashboard; `stripe:seed` does not create them.

### `GET /billing/plans` (WARDROBE-207)

Public (no Firebase authorizer). API CORS stays `allowOrigins: ['*']`. The web Pricing page should read amounts from this endpoint and must not hardcode prices.

```http
GET /billing/plans
```

Lookup keys come from config (`resolveStripeLookupKeys`; defaults `wardrobe_basic_monthly`, `wardrobe_basic_yearly`, `wardrobe_premium_monthly`, `wardrobe_premium_yearly`). The handler lists **active** Stripe Prices with those `lookup_keys` and `expand=data.product`. Amounts, currency, and product names are taken from Stripe — never from hardcoded unit amounts or `price_…` ids.

**200** — four plans, always in this order (basic monthly, basic yearly, premium monthly, premium yearly). Values below are **examples**:

```json
{
  "plans": [
    {
      "tier": "basic",
      "interval": "monthly",
      "lookupKey": "wardrobe_basic_monthly",
      "unitAmount": 500,
      "currency": "gbp",
      "productName": "Wardrobe Basic"
    },
    {
      "tier": "basic",
      "interval": "yearly",
      "lookupKey": "wardrobe_basic_yearly",
      "unitAmount": 5000,
      "currency": "gbp",
      "productName": "Wardrobe Basic"
    },
    {
      "tier": "premium",
      "interval": "monthly",
      "lookupKey": "wardrobe_premium_monthly",
      "unitAmount": 1500,
      "currency": "gbp",
      "productName": "Wardrobe Premium"
    },
    {
      "tier": "premium",
      "interval": "yearly",
      "lookupKey": "wardrobe_premium_yearly",
      "unitAmount": 15000,
      "currency": "gbp",
      "productName": "Wardrobe Premium"
    }
  ]
}
```

`unitAmount` is the Stripe minor-unit integer. `currency` is lowercase ISO. The body never includes price ids, product ids, secrets, or other Stripe internals.

Successful responses are cached in memory for 5 minutes per Lambda instance. Failures are not cached.

If Stripe is unconfigured (missing ARN, empty key, or placeholder secret), or any of the four lookup keys is missing or inactive, the response is **503**:

```json
{
  "error": {
    "code": "PLANS_UNAVAILABLE",
    "message": "Billing plans are temporarily unavailable."
  }
}
```

API Gateway throttles this unauthenticated route at **10 requests/second** with a **burst of 20**. Other routes keep the stage default. Existing checkout, portal, webhook, and `GET /me` responses are unchanged.

### Stripe customer (one per Firebase uid)

Checkout looks up `stripeCustomerId` on `USER#{uid} / PROFILE`. If it is missing, the handler creates a Stripe Customer with `metadata: { uid }` and idempotency key `customer-create-${uid}`, then persists the id with a DynamoDB conditional write (`attribute_not_exists(stripeCustomerId)`). A `ConditionalCheckFailedException` re-reads the stored id. Concurrent requests therefore share one customer.

### `POST /billing/checkout-session`

Authenticated (Firebase authorizer). Body is `{ "tier": "basic" | "premium", "interval"?: "monthly" | "yearly" }`. `interval` defaults to `"monthly"` when omitted. Return URLs are **server-built** from cdk.json context `billingWebOrigin` (`BILLING_WEB_ORIGIN`). Body `successUrl` / `cancelUrl` / `success_url` / `cancel_url` / `url` fields are ignored. Request `Origin` is used only when it is https and matches `supportContactAllowedOrigins` (or the configured base) exactly on scheme + host + port. Otherwise the configured base is used. If `billingWebOrigin` is unset, the TEMPORARY WARDROBE-198 fallback (`https://wende-wardrobe.netlify.app`) is used and a WARN is logged once per cold start. The request `User-Agent` is stored on the Checkout Session as metadata `ua` (truncated to 400 characters) for Meta CAPI website events. Response remains `{ "url" }` only.

```http
POST /billing/checkout-session
Authorization: Bearer <firebase-id-token>
Content-Type: application/json

{ "tier": "premium", "interval": "yearly" }
```

**200** — Checkout Session URL only:

```json
{ "url": "https://checkout.stripe.com/c/pay/cs_test_…" }
```

The session is `mode=subscription`. `customer` is the uid's Stripe customer. `client_reference_id` is the Firebase uid. `subscription_data.metadata` is `{ "uid", "tier" }`. The Price is resolved from the plan lookup key via `stripe.prices.list({ lookup_keys })`, or from an optional `STRIPE_PRICE_ID_*` pin:

| `tier` | `interval` | Default lookup key |
| --- | --- | --- |
| `basic` | `monthly` (default) | `wardrobe_basic_monthly` |
| `premium` | `monthly` (default) | `wardrobe_premium_monthly` |
| `basic` | `yearly` | `wardrobe_basic_yearly` |
| `premium` | `yearly` | `wardrobe_premium_yearly` |

Return URLs (not taken from the client):

| Stripe field | Value |
| --- | --- |
| `success_url` | `{origin}/app/billing/success?session_id={CHECKOUT_SESSION_ID}` (`{CHECKOUT_SESSION_ID}` is the literal Stripe placeholder) |
| `cancel_url` | `{origin}/app/billing/cancel` |

Set the web origin in cdk.json context `billingWebOrigin` (committed in `cdk.json.example`; CI copies it to `cdk.json`). A later custom-domain change is a one-line PR to that context value. If the value is empty, checkout and portal temporarily return users to `https://wende-wardrobe.netlify.app` and log `billingWebOrigin not configured; using temporary fallback` once per cold start. Optional Origin override reuses `supportContactAllowedOrigins` / `SUPPORT_CONTACT_ALLOWED_ORIGINS` (exact https scheme + host + port only). API CORS stays `allowOrigins: ['*']`.

If `GET /me` `paidTier` is already set from **any** source (`ios` / `android` / `stripe` — WARDROBE-188 derivation, including an unexpired canceled plan), checkout is refused. It does not create a session.

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Missing / invalid JSON, or `tier` is not `"basic"` \| `"premium"` |
| 400 | `INVALID_INTERVAL` | `interval` is present and is not `"monthly"` \| `"yearly"` (including non-strings). No Stripe calls. |
| 401 | `UNAUTHENTICATED` | Missing Firebase authorizer identity |
| 409 | `ALREADY_SUBSCRIBED` | Account already has a paid tier. Error body includes `source` (`ios` \| `android` \| `stripe`) when known |
| 503 | `BILLING_PRICE_NOT_FOUND` | The Price for the requested plan (typically a dashboard-created yearly price) is missing. Message does not include Stripe ids. |

```json
{
  "error": {
    "code": "ALREADY_SUBSCRIBED",
    "message": "This account already has a paid plan.",
    "source": "ios"
  }
}
```

Existing responses are unchanged except this additive `source` field on `ALREADY_SUBSCRIBED`.

### `POST /billing/portal-session`

Authenticated (Firebase authorizer). **No body is required.** This is the web path for a Basic Stripe subscriber to upgrade to Premium (and to manage or cancel the Stripe subscription). Return URL is **server-built** from cdk.json context `billingWebOrigin` using the same Origin rules as checkout. Body `returnUrl` / `return_url` / `url` / `successUrl` / `cancelUrl` fields are ignored.

Only accounts whose current `GET /me` `paidTier.source` is `"stripe"` **and** that already have `USER#{uid} / PROFILE.stripeCustomerId` may open the portal. The handler never creates a Stripe customer. iOS, Android, and Free accounts are refused.

```http
POST /billing/portal-session
Authorization: Bearer <firebase-id-token>
```

**200** — Billing Portal URL only:

```json
{ "url": "https://billing.stripe.com/p/session/…" }
```

`return_url` is `{origin}/app/settings#plan` (same cdk.json context `billingWebOrigin` as checkout, including the TEMPORARY fallback when unset).

Operators must configure the Stripe Customer Portal so customers can switch between the Basic and Premium monthly prices (`wardrobe_basic_monthly` / `wardrobe_premium_monthly`). Optionally pin a portal configuration:

```bash
npm run deploy -- -c stripePortalConfigurationId="bpc_..."
```

Or export `STRIPE_PORTAL_CONFIGURATION_ID`. When unset, Stripe uses the default portal configuration for the account. API CORS stays `allowOrigins: ['*']`. Checkout responses are unchanged.

| HTTP | `code` | When |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | Missing Firebase authorizer identity |
| 409 | `NOT_STRIPE_PLAN` | Effective plan is not an active Stripe paid tier, or `stripeCustomerId` is missing. Error body always includes `source` (`ios` \| `android` \| `stripe`, or `null` when Free) |

```json
{
  "error": {
    "code": "NOT_STRIPE_PLAN",
    "message": "Manage plan is only available for Stripe subscriptions.",
    "source": "ios"
  }
}
```

### `DELETE /me` Stripe cancel (WARDROBE-192)

Authenticated account delete cancels Stripe **before** Dynamo / S3 / Auth delete. `MeFn` already has `grantStripeSecretRead`.

1. Read `USER#{uid}/PROFILE.stripeCustomerId`. No customer → continue (skip Stripe cancel).
2. Resolve Stripe via `getStripeConfig` / `getStripeClient`. If the dedicated secret is empty or a placeholder, fall back to Superwall `stripeSecretKey` for compatibility. If neither is configured while a `stripeCustomerId` is stored, return `503 BILLING_CANCEL_FAILED` and delete nothing (log `stripe_unconfigured`, no secrets).
3. List subscriptions with status `active`, `trialing`, and `past_due`. Cancel each immediately with idempotency key `account-delete-cancel-{id}`. Never `cancel_at_period_end`.
4. `resource_missing` or already-canceled must not block delete. Any other Stripe cancel failure returns `503 { "error": { "code": "BILLING_CANCEL_FAILED", "message": "…", "retryable": true } }` and leaves the account intact.
5. On `BILLING_CANCEL_FAILED` the client signs the user out, returns to login, and shows a try-again message (WARDROBE-152).
6. App Store / Play cancel stays best-effort. Success body of `DELETE /me` is unchanged (`{ "deleted": true }`). API CORS is unchanged.

### `POST /billing/stripe-webhook`

Public (no Firebase authorizer). API CORS is unchanged (`allowOrigins: ['*']`; `Authorization` + `Content-Type` only). HTTP API Lambda proxy forwards the raw body; when API Gateway sets `isBase64Encoded`, the handler base64-decodes **before** HMAC verification and **before** any JSON parse.

```http
POST /billing/stripe-webhook
Stripe-Signature: t=…,v1=…
```

`webhookSecret` comes from the active-mode Stripe secret (`wardrobe/{stage}/stripe-test` or `stripe-live`). Bad or missing signature → `400 VALIDATION_ERROR`. Nothing is written.

Handled event types (the handler re-fetches the subscription from Stripe and does not trust event payload ordering):

| Event | Action |
| --- | --- |
| `checkout.session.completed` | Resolve the session's subscription, then apply current state |
| `customer.subscription.created` | Re-fetch subscription, then apply |
| `customer.subscription.updated` | Re-fetch subscription, then apply |
| `customer.subscription.deleted` | Re-fetch subscription, then apply |

**Identity.** `subscription.metadata.uid`, then `customer.metadata.uid`, then the stored `STRIPE_CUSTOMER#{cus_id} / UID` mapping (complements `PROFILE.stripeCustomerId`).

**Price → tier.** The Price `lookup_key` (or a pinned price id) maps monthly and yearly keys to the same `basic` / `premium` tier (`wardrobe_basic_monthly` / `wardrobe_basic_yearly` → `basic`; `wardrobe_premium_monthly` / `wardrobe_premium_yearly` → `premium`, overridable). `expiresAt` still comes from `current_period_end`.

**Grant / clear.** `active`, `trialing`, or `past_due` → `setPaidTierStatus(tier, source: 'stripe', expiresAt: current_period_end)`. `past_due` keeps the paid tier while Stripe retries payment. `canceled`, `unpaid`, `incomplete_expired`, or ended → clear the Stripe paid tier **only if** the current source is `stripe`. An active plan from `ios` / `android` is kept.

**Clash.** A different source does not overwrite an active plan. The webhook logs a structured warning (`uid`, `existingSource`, `stripeSubscriptionId`) and returns `200`. Same-source upgrades and renewals are applied.

**Idempotency.** Processed Stripe event ids are stored (`STRIPE_EVENT#{id} / PROCESSED`) with a conditional write and Dynamo TTL. Repeats return `200 { "status": "duplicate" }` without applying again.

`GET /me` is unchanged (no new fields). Paid-tier still appears as the existing `paidTier` object.

#### After deploy — Stripe test webhook

1. Deploy the stack and note `ApiUrl` (or `StripeWebhookUrl`).
2. In the Stripe Dashboard (test mode) create a webhook endpoint at `{ApiUrl}/billing/stripe-webhook` for:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid` (WARDROBE-249 subscription renewals; entitlements still ignore this type)
3. Put the endpoint's signing secret (`whsec_…`) into `webhookSecret` of the **test** secret (do not commit it):

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/dev/stripe-test \
  --secret-string '{"secretKey":"sk_test_...","webhookSecret":"whsec_..."}'
```

Live mode (prod only, after `stripeMode=live`) uses `wardrobe/prod/stripe-live` the same way. The Lambda never receives the raw key — only `STRIPE_SECRET_ARN`.

## Server-side conversion events (WARDROBE-249)

After Stripe and Superwall entitlement handling, the webhook Lambdas send conversion events to Meta Conversions API and TikTok Events API. Tracking never changes the webhook HTTP response: failures are caught, logged (no tokens, no PII), and retried a small bounded number of times with backoff. Duplicate deliveries reuse the same `event_id` so the platforms can dedupe. Restores, refunds, and cancellations send nothing.

**Meta is Stripe only.** Superwall (app) events are **not** sent to Meta CAPI — the app SDK already sends those. Superwall still sends TikTok. Stripe events go to both platforms.

### Events

| Trigger | Meta | TikTok | Source |
| --- | --- | --- | --- |
| New paid subscription | `Subscribe` (Stripe only) | `Subscribe` | Stripe checkout; Superwall `initial_purchase` (including paid intro) |
| Free trial / intro (price 0) | `StartTrial` (Stripe only) | `StartTrial` | Stripe `trialing` with no charge; Superwall `periodType` `TRIAL` or `INTRO` with price 0 |
| Trial conversion (first paid period) | `Subscribe` (Stripe only) | `Subscribe` | Stripe `invoice.paid` `subscription_cycle` after a trial (`stripe_<invoiceId>`); Superwall `renewal` with `isTrialConversion` (`sw_<transactionId>`) |
| Later paid renewal | `SubscriptionRenewed` (Stripe only) | `SubscriptionRenewed` | Stripe later `invoice.paid` `subscription_cycle`; Superwall `renewal` without `isTrialConversion` |

Parameters sent when available:

- `event_id` (see below; never a random id)
- `event_time` (unix seconds)
- `user_data.external_id` / `user.external_id` = SHA-256 hex of the Firebase uid only
- `value` + `currency` when the webhook includes an amount

No email, phone, name, item text, or raw ids in plain text.

**Trial vs subscribe.** Matches the app: `StartTrial` only for a free trial or intro offer with price 0. Stripe: `status=trialing` and no charge. Superwall: `periodType` `TRIAL` or `INTRO` with price 0. A paid intro (price > 0) is `Subscribe`. Trial conversion (user pays after a trial) is `Subscribe`, not `SubscriptionRenewed`. Only later paid cycles are `SubscriptionRenewed`.

**Meta Stripe events.** Checkout with a stored User-Agent uses `action_source=website` so the event can dedupe against the website pixel. `POST /billing/checkout-session` copies the request `User-Agent` (truncated to 400 characters) into Checkout Session metadata `ua`. On `checkout.session.completed`, Meta gets `user_data.client_user_agent` from that field and `event_source_url` = `{billingWebOrigin}/app/billing/success` (cdk.json context `billingWebOrigin` / `BILLING_WEB_ORIGIN`; no hardcoded domain). `user_data` is hashed `external_id` plus that UA only — no IP or other personal data. If `ua` is missing (older sessions) or the event is `invoice.paid` (renewals / trial conversions have no browser), Meta uses `action_source=system_generated` and an info log; those payloads omit the browser fields.

**Meta app events.** Superwall / app-sourced events skip Meta CAPI entirely (info log). The app SDK is the Meta path for app purchases the client can see.

**Known gap.** App-store trial conversions and renewals (Superwall) are not sent to Meta. Meta CAPI `action_source=app` events need `app_data` (ATT status / `extinfo`) that the server does not have. TikTok still receives them. The app SDK cannot see these events — they arrive only on Superwall webhooks. Follow-up WARDROBE-250 (app sending ATT/device context at purchase so the server can emit valid Meta app events) is on hold.

**TikTok Stripe / web events.** TikTok `event_source=web` requires `page.url`; Stripe events send `{billingWebOrigin}/app/billing/success` and, when present, `user.user_agent`. IP is not sent.

**TikTok app events.** Superwall sends TikTok `event_source=app` with `event_source_id` set to the secret's `pixelCode`. TikTok app events typically expect a TikTok App ID as `event_source_id`; if the pixel code is not accepted for app events, put the App ID in `pixelCode` (the JSON field name stays `pixelCode`).

**Timeouts.** Both webhook Lambdas are 20 seconds. Conversion send is capped at 4 seconds wall-clock (2 attempts × 1.5s HTTP timeout + 100ms backoff; Meta and TikTok in parallel). 4xx responses are not retried except 429; the platform error code is logged at error (no tokens, no PII).

### `event_id` formats (fixed; shared with the app and web)

| Source | Format | Id used |
| --- | --- | --- |
| Stripe web checkout | `stripe_<checkoutSessionId>` | `checkout.session.completed` session id |
| Stripe renewal | `stripe_<invoiceId>` | `invoice.paid` invoice id (`billing_reason=subscription_cycle`) |
| Superwall purchase or renewal | `sw_<transaction_id>` | Store transaction id in the Superwall payload (`data.transactionId`), unique per purchase and per renewal |

### Secrets (placeholders in CDK; add real values in Secrets Manager)

CDK creates empty placeholders. Replace the generated value **after deploy** for each stage. Never commit tokens. If a secret is missing or still a placeholder, sending is skipped and an info log is written.

| Secret | Stage examples | JSON |
| --- | --- | --- |
| `wardrobe/{stage}/meta-capi` | `wardrobe/dev/meta-capi`, `wardrobe/staging/meta-capi`, `wardrobe/prod/meta-capi` | `{ "pixelId", "accessToken", "testEventCode"? }` |
| `wardrobe/{stage}/tiktok-events` | `wardrobe/dev/tiktok-events`, `wardrobe/staging/tiktok-events`, `wardrobe/prod/tiktok-events` | `{ "pixelCode", "accessToken", "testEventCode"? }` |

Where to add the real values: **AWS Secrets Manager** → secret name above → **Set secret value** (or `put-secret-value`). Optional `testEventCode` is passed through as Meta `test_event_code` / TikTok `test_event_code` and must not be committed.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/meta-capi \
  --secret-string '{"pixelId":"<meta-pixel-id>","accessToken":"<meta-access-token>"}'

aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/tiktok-events \
  --secret-string '{"pixelCode":"<tiktok-pixel-code>","accessToken":"<tiktok-access-token>"}'
```

Use the same JSON shape for `dev` and `staging`, with that stage in the secret name. `StripeWebhookFn` and `EntitlementsWebhookFn` receive `META_CAPI_SECRET_ARN` and `TIKTOK_EVENTS_SECRET_ARN` only — never the raw tokens. Stack outputs: `MetaCapiSecretName`, `TiktokEventsSecretName`.

Also add `invoice.paid` on the Stripe webhook endpoint (see Stripe webhook after-deploy above) so server-side renewals are received. Entitlement handling of `invoice.paid` stays `ignored` / `unhandled_event`.

## Environments

```bash
npm run deploy -- -c stage=staging
```

Then set `wardrobe/staging/firebase-project-id` in Secrets Manager.

Public website contact allowlist (WARDROBE-143) is empty by default. Set it at synth/deploy so Netlify can POST:

```bash
npm run deploy -- \
  -c supportContactAllowedOrigins="https://pocketcloset.app,https://*--pocket-closet.netlify.app"
```

Or export `SUPPORT_CONTACT_ALLOWED_ORIGINS` before `npm run synth` / `npm run deploy`. Optional: `SUPPORT_CONTACT_RATE_LIMIT` (default 5) and `SUPPORT_CONTACT_RATE_WINDOW_SECONDS` (default 3600). For production via CodePipeline, pass the same values to `npm run deploy:pipeline` (see CI/CD below). A direct `npm run deploy` of `WardrobeStack-prod` is overwritten by the next pipeline run.

Browser upload CORS (WARDROBE-176) defaults to the Netlify site, Netlify deploy-preview pattern, and `http://localhost:5173`. To override at synth/deploy:

```bash
npm run deploy -- \
  -c uploadAllowedOrigins="https://wende-wardrobe.netlify.app,https://deploy-preview-*--wende-wardrobe.netlify.app,http://localhost:5173"
```

Or export `UPLOAD_ALLOWED_ORIGINS`. Empty / unset uses the default list. Never set `*`. For production via CodePipeline, pass the same value to `npm run deploy:pipeline` so the Synth CodeBuild step keeps it (see CI/CD below). The next pipeline run of `WardrobeStack-prod` applies the S3 CORS rule; this repo change does not deploy by itself.

Dev stacks use `RemovalPolicy.DESTROY` so `npx cdk destroy` can clean them up. Staging and production retain data.

Stripe mode defaults to **test** on every stage. Preview and `dev` stacks cannot set `stripeMode=live`. See **Stripe billing** above.

## CI/CD pipeline

Pushes to `master` trigger an AWS CodePipeline that synths and deploys `WardrobeStack-prod`.

`cdk.json` is not in git. The pipeline rebuilds it in CodeBuild from `cdk.json.example` plus environment variables baked into the pipeline (`STAGE`, GitHub source settings, and any non-empty `SUPPORT_CONTACT_*`, `UPLOAD_ALLOWED_ORIGINS`, `STRIPE_*`, or `BILLING_WEB_ORIGIN` values). Synth also passes `--app`, so CDK does not need a committed `cdk.json`. The Firebase project ID and Stripe keys stay in Secrets Manager.

### One-time setup

1. Create a GitHub repository and push this project to the `master` branch.
2. In AWS Developer Tools → Connections, create a GitHub connection and note the ARN.
3. Put the connection and repo details in your local `cdk.json` (or pass `-c` flags):

```json
{
  "context": {
    "githubOwner": "your-github-user",
    "githubRepo": "wardrobe-backend",
    "githubBranch": "master",
    "connectionArn": "arn:aws:codeconnections:REGION:ACCOUNT:connection/xxxxxxxx"
  }
}
```

4. Deploy the pipeline once from your machine. `githubBranch` defaults to `master`; set it to `main` if that is the tracked branch. To apply the public website contact allowlist (WARDROBE-143) or a non-default browser upload origin list (WARDROBE-176) in prod, pass them here so the Synth CodeBuild step keeps them on every subsequent run (including self-mutation):

```bash
npm run deploy:pipeline -- \
  -c githubOwner=your-github-user \
  -c githubRepo=wardrobe-backend \
  -c githubBranch=main \
  -c connectionArn=arn:aws:codeconnections:REGION:ACCOUNT:connection/xxxxxxxx \
  -c supportContactAllowedOrigins="https://a.example,https://*--b.netlify.app" \
  -c uploadAllowedOrigins="https://wende-wardrobe.netlify.app,https://deploy-preview-*--wende-wardrobe.netlify.app,http://localhost:5173"
```

Optional: `-c supportContactRateLimit=5` and `-c supportContactRateWindowSeconds=3600`, or export `SUPPORT_CONTACT_ALLOWED_ORIGINS` / `SUPPORT_CONTACT_RATE_LIMIT` / `SUPPORT_CONTACT_RATE_WINDOW_SECONDS` / `UPLOAD_ALLOWED_ORIGINS` before `npm run deploy:pipeline`. Empty values are not baked into the Synth step. Stripe return URLs read cdk.json context `billingWebOrigin` from the committed `cdk.json.example` (copied to `cdk.json` in CodeBuild). Set that context key to the custom domain in a later PR; if it is empty, the TEMPORARY WARDROBE-198 fallback is used. If `UPLOAD_ALLOWED_ORIGINS` is omitted, `WardrobeStack-prod` uses the default upload origin list from code. After a merge to `master` / `main`, the pipeline deploys the MediaBucket CORS change; a pipeline self-mutation is only required when changing the baked origin override.

A direct `npm run deploy` of `WardrobeStack-prod` is overwritten by the next pipeline run.

After that, every push to `master` runs:

1. Source the repo through the CodeStar connection
2. `npm ci`
3. Write `cdk.json` from the example + pipeline env
4. `cdk synth --app "node -r ts-node/register/transpile-only bin/app.ts"`
5. Deploy `WardrobeStack-prod`

The first GitHub connection use may need a one-time handshake in the AWS console.

## Next

1. Phase-2 smart filtering (WARDROBE-21) and outfit recommendations (`GET /wardrobes/{wardrobeId}/recommendations`) are live
2. Phase-3 AI profiles (WARDROBE-43/44/45) and try-on render (WARDROBE-47) are live
3. Pagination and environment-specific alarms

## Support mail (WARDROBE-38)

Flutter **Contact us** / **Report a bug** forms POST through this API. Resend sends from a custom-domain address to the operator mailbox. Inbound mail on that domain is webhook-forwarded to the same mailbox.

```text
Flutter (Firebase ID token)
   POST /support/contact  or  POST /support/bug
        │
        v
Support Lambda
        │  Secrets Manager
        │   wardrobe/{stage}/resend
        │   wardrobe/{stage}/support-mail
        v
Resend Send API
   from SUPPORT_FROM_EMAIL  →  SUPPORT_FORWARD_TO

Inbound mail @ custom domain
        │
        v
Resend  →  POST /webhooks/resend  (Svix-signed, no Firebase auth)
        │
        v
Support webhook Lambda
        │  verify svix-id / svix-timestamp / svix-signature
        │  GET /emails/receiving/{email_id}
        v
Resend Send API  (same from/to; Idempotency-Key inbound:{email_id})
```

Flutter UI is WARDROBE-34 (out of scope here). Configure DNS in the Resend dashboard — this repo only documents the records and webhook URL.

### Flutter endpoint contracts

`POST /support/bug` still requires the Firebase authorizer. `POST /support/contact` accepts an optional `Authorization: Bearer <firebase-id-token>`: a valid token uses this app schema; a present-but-invalid token is `401 UNAUTHORIZED` (never the website path). No Authorization header uses the public website contract below.

```http
Authorization: Bearer <firebase-id-token>
Content-Type: application/json
```

Identity comes from the token. Body `userId` is ignored.

```http
POST /support/contact
POST /support/bug
```

```json
{
  "subject": "Can't upload a photo",
  "body": "The camera sheet hangs after I pick a photo.",
  "replyTo": "user@example.com",
  "meta": {
    "appVersion": "1.0.0",
    "platform": "ios",
    "deviceModel": "iPhone 15",
    "osVersion": "18.1"
  }
}
```

- `subject` — required, trimmed, 1–200 characters (newlines stripped)
- `body` — required, trimmed, 1–10000 characters
- `replyTo` — optional email; set as Resend `reply_to` when present
- `meta` — optional string map (max 20 keys) included in the mail footer

`202`:

```json
{ "status": "sent", "kind": "contact", "source": "app" }
```

`kind` is `contact` or `bug`. `source` is `app` for this path. Resend’s message id is included as `id` when the Send API returns one.

Validation failures are `400 VALIDATION_ERROR`. Missing Firebase identity on `/support/bug` is `401 UNAUTHENTICATED`. A present-but-invalid token on `/support/contact` is `401 UNAUTHORIZED`. Resend / secret failures are `500 INTERNAL_ERROR`.

### Public website contact (WARDROBE-143)

The Netlify landing site (and deploy previews) POST the same `POST /support/contact` handler without Firebase auth. API-level CORS stays `allowOrigins: ['*']` so `GET /public/shares/{token}` and mobile clients (no `Origin`) keep working; the Support Lambda enforces `SUPPORT_CONTACT_ALLOWED_ORIGINS` on the anonymous path only.

```http
POST /support/contact
Content-Type: application/json
Origin: https://pocketcloset.app
```

```json
{
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "message": "I would like a demo of Pocket Closet.",
  "subject": "Optional subject",
  "company": ""
}
```

| Field | Rules |
| --- | --- |
| `name` | required, trimmed, 1–100 characters, CR/LF stripped |
| `email` | required, valid address, max 254 |
| `message` | required, trimmed, 1–5000 characters |
| `subject` | optional, max 200, CR/LF stripped; default `Website contact from <name>` |
| `company` | honeypot; must be absent or empty |

Unknown extra fields are ignored. Raw body larger than **16 KB** is rejected before JSON parse (`413 VALIDATION_ERROR`).

**Honeypot:** a non-empty `company` returns the normal `202` success shape but does **not** send email and does **not** count toward the rate limit. The Lambda logs `support.contact.honeypot`.

**Rate limit (anonymous path only):** 5 requests per client IP per hour. Keyed on `requestContext.http.sourceIp`; Dynamo stores a SHA-256 of the IP (never the raw address) in `RATE#SUPPORT_CONTACT#{hash}` / `WINDOW#{unix}` with table TTL on `ttl`. Configurable via `SUPPORT_CONTACT_RATE_LIMIT` and `SUPPORT_CONTACT_RATE_WINDOW_SECONDS`. Over limit: `429 RATE_LIMITED` with `Retry-After` (seconds). API-level `corsPreflight` exposes `Retry-After` so browsers on the landing site can read that header.

**CORS env:** `SUPPORT_CONTACT_ALLOWED_ORIGINS` (comma-separated). Exact origins (`https://pocketcloset.app`) and a single `*` DNS-label wildcard (`https://*--pocket-closet.netlify.app`) are supported. Empty default: every browser (`Origin`-bearing) anonymous call is `403 ORIGIN_NOT_ALLOWED`. Requests with no `Origin` (curl / mobile) are allowed. Valid Firebase tokens skip this check.

`202`:

```json
{ "status": "sent", "kind": "contact", "source": "website" }
```

Mail is sent on the same Resend path with a `[Website]` subject prefix, a `Source: website` line, no `userId`, and `replyTo` set to the visitor email.

| Status | Code | When |
| --- | --- | --- |
| 400 / 413 | `VALIDATION_ERROR` | missing/invalid fields, or raw body > 16 KB |
| 401 | `UNAUTHORIZED` | `Authorization` present but token invalid |
| 403 | `ORIGIN_NOT_ALLOWED` | anonymous request `Origin` not on the allowlist |
| 429 | `RATE_LIMITED` | anonymous IP over the window (see `Retry-After`) |
| 500 | `INTERNAL_ERROR` | Resend / secret / unexpected failure |

Example (anonymous; set `SUPPORT_CONTACT_ALLOWED_ORIGINS` or omit `Origin`):

```bash
curl -X POST "$API_URL/support/contact" \
  -H "Content-Type: application/json" \
  -d '{"name":"Ada Lovelace","email":"ada@example.com","message":"Hello from the site"}'
```

Example (authed app — unchanged schema):

```bash
curl -X POST "$API_URL/support/contact" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"subject":"Upload stuck","body":"The camera sheet hangs."}'
```

Public inbound webhook (configure this URL in the Resend dashboard):

```http
POST /webhooks/resend
```

Resend signs the **raw** body with Standard Webhooks / Svix. The Lambda reads:

| Header | Mapped verify field |
| --- | --- |
| `svix-id` | `id` |
| `svix-timestamp` | `timestamp` |
| `svix-signature` | `signature` (`v1,<base64>`, space-separated during rotation) |

HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${rawBody}` using the `whsec_…` secret. Timestamps older than 5 minutes are rejected. Invalid signatures return `403 UNAUTHORIZED` (no Resend send). Other event types return `200 { "status": "ignored", "type": "…" }`. `email.received` fetches the body from `GET https://api.resend.com/emails/receiving/{email_id}` and forwards it; if that fetch fails, a metadata notification is still sent so mail is not silently dropped.

### Secret IDs and env wiring

Never commit API keys. CDK creates placeholders; replace them after deploy.

| Secret ID | JSON (or raw) | Runtime env |
| --- | --- | --- |
| `wardrobe/{stage}/resend` | `{ "apiKey", "webhookSecret" }` or a raw Resend API key | `RESEND_SECRET_ARN` (both support Lambdas) |
| `wardrobe/{stage}/support-mail` | `{ "fromEmail", "forwardTo" }` | `SUPPORT_MAIL_SECRET_ARN` (both support Lambdas) |
| `wardrobe/{stage}/firebase-project-id` | raw project ID or `{ "projectId" }` | `FIREBASE_PROJECT_ID_SECRET_ARN` (SupportFn, for in-Lambda token verify) |
| `wardrobe/{stage}/firebase-admin` | standard Google service-account JSON (`project_id`, `client_email`, `private_key`) | `FIREBASE_ADMIN_SECRET_ARN` (MeFn, `DELETE /me`) |

Public website contact (WARDROBE-143) — CDK context / env, empty-origins default:

| Env / context | Default | Meaning |
| --- | --- | --- |
| `SUPPORT_CONTACT_ALLOWED_ORIGINS` / `supportContactAllowedOrigins` | `""` | Comma-separated exact origins and one-`*` preview patterns |
| `SUPPORT_CONTACT_RATE_LIMIT` / `supportContactRateLimit` | `5` | Max anonymous POSTs per IP per window |
| `SUPPORT_CONTACT_RATE_WINDOW_SECONDS` / `supportContactRateWindowSeconds` | `3600` | Fixed window length |
| `UPLOAD_ALLOWED_ORIGINS` / `uploadAllowedOrigins` | Netlify site, `https://deploy-preview-*--wende-wardrobe.netlify.app`, `http://localhost:5173` | S3 media-bucket CORS origins for browser presigned PUTs. Never `*` |
| `BILLING_WEB_ORIGIN` / `billingWebOrigin` | cdk.json context; TEMPORARY fallback if unset | Web origin for Stripe Checkout success/cancel URLs and Billing Portal `return_url`. Server-built. Set in cdk.json context `billingWebOrigin`. |
| `STRIPE_PORTAL_CONFIGURATION_ID` / `stripePortalConfigurationId` | unset | Optional Stripe Billing Portal configuration id so Basic ↔ Premium switches are allowed |

Leftover `OUTFIT_SUGGESTION_CAP` / `outfitSuggestionCap` and `OUTFIT_SUGGESTION_CAP_BASIC` / `outfitSuggestionCapBasic` values are ignored (WARDROBE-235). Outfit suggestions are not product-capped; the internal bound is `MAX_OUTFIT_SUGGESTIONS_PER_RESPONSE` (`256`).

Conceptual keys (loaded from those secrets; env overrides win — useful in unit tests only):

| Key | Meaning |
| --- | --- |
| `RESEND_API_KEY` | Resend Send / Receiving API bearer token |
| `RESEND_WEBHOOK_SECRET` | Webhook signing secret (`whsec_…`) from the Resend webhook page |
| `SUPPORT_FROM_EMAIL` | Custom-domain From, e.g. `Wardrobe Support <support@your-domain>` |
| `SUPPORT_FORWARD_TO` | Operator mailbox |

Lambdas never receive raw keys as environment variables in the deployed stack.

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/resend \
  --secret-string '{"apiKey":"re_your_key","webhookSecret":"whsec_your_signing_secret"}'
```

```bash
aws secretsmanager put-secret-value \
  --secret-id wardrobe/prod/support-mail \
  --secret-string '{"fromEmail":"Wardrobe Support <support@your-domain>","forwardTo":"operator@your-mailbox"}'
```

A raw API key also works for `wardrobe/{stage}/resend` if `webhookSecret` / addresses are supplied in the other secret or as test env vars. All four fields may live in one JSON blob on either secret.

Stack outputs: `ResendSecretName`, `SupportMailSecretName`, `SupportWebhookUrl`.

### Domain DNS (operators — do not configure from this PR)

In the Resend dashboard, add the custom sending + receiving domain and copy the DNS records Resend shows. Typical set:

| Record | Purpose |
| --- | --- |
| MX | Inbound receiving on the custom domain |
| TXT (SPF) | Authorize Resend to send for the domain |
| CNAME / TXT (DKIM) | Message signing (Resend publishes the exact names) |
| Optional DMARC TXT | Policy for unauthenticated mail |

Enable **receiving** on that domain. Create a webhook for `email.received` pointing at `{ApiUrl}/webhooks/resend` (the `SupportWebhookUrl` output). Paste the webhook’s `whsec_…` signing secret into `wardrobe/{stage}/resend`.

Do not put production Resend keys in git, `cdk.json`, or Lambda env literals.

Unit tests inject a mock Resend HTTP client and sign Svix fixtures locally — no live sends in CI.

## Support inbox (WARDROBE-281)

Public feedback used by the Flutter app and the website. Conversations are stored in a **separate** DynamoDB table (`wardrobe-support-{stage}`), not the main single table. Alert mail reuses the WARDROBE-38 Resend secret and verified sender; the recipient is the SSM parameter `/wardrobe/{stage}/support/recipient`.

```http
POST /support/upload-url
POST /support/feedback
```

No API Gateway Firebase authorizer. An optional `Authorization: Bearer <firebase-id-token>` on `/support/feedback` links the conversation to that uid; a present-but-invalid token is `401`. `/support/upload-url` is public.

### Contract v1

1. `POST /support/upload-url` — body `{ "contentType": "image/png" | "image/jpeg" }`. `200 { url, fields, screenshotKey }`. S3 presigned POST (`createPresignedPost`), `content-length-range` 1..5242880, exact `Content-Type`, expiry 900s, key under `support/` with a random id. Clients send multipart form: all `fields` then `file`.
2. `POST /support/feedback` — body `{ type: "bug"|"query", message (1-5000 chars, trimmed), email, screenshotKey?, appVersion?, platform: "ios"|"android"|"web", device? (max 200), website? }`. `201 { conversationId }`. Validation: `400 { error: "validation", fields: { <name>: <reason> } }`. Rate limit: `429 { error: "rate_limited", retryAfterSeconds }` plus `Retry-After`. If `screenshotKey` is set, HeadObject it: must exist, be under `support/`, and be ≤5 MB. DynamoDB write of META + first MSG always happens first. The Resend alert runs only after that write succeeds. After the attempt, the first MSG item is updated with `emailStatus: "sent" | "failed" | "skipped"`. `sent`/`failed` are real send outcomes; `skipped` is used when the recipient SSM param is missing/unset. Timeout is `SUPPORT_EMAIL_TIMEOUT_MS` (default 3000). The alert never throws; once stored, the response is always `201 { conversationId }`.
3. Honeypot: only a non-empty `website` (after trim) is a bot. Missing `website` or `website: ""` takes the normal path (store, alert, real `conversationId`). A non-empty value returns `201` with a fake `conversationId`, stores nothing, and sends no email.
4. Rate limits (fixed-window TTL counters in the support table): feedback 5/hour per IP and per email; upload-url 20/hour per IP. Override with `SUPPORT_FEEDBACK_IP_RATE_LIMIT` / `SUPPORT_FEEDBACK_EMAIL_RATE_LIMIT` / `SUPPORT_UPLOAD_IP_RATE_LIMIT` / `SUPPORT_INBOX_RATE_WINDOW_SECONDS`.
5. API CORS stays `allowOrigins: ['*']`. Media-bucket CORS adds `POST` for configured origins (Netlify site + `http://localhost:*` by default). Override with `supportInboxAllowedOrigins` / `SUPPORT_INBOX_ALLOWED_ORIGINS`. Never a match-all `*`.

### Key design

```
PK CONV#<id> / SK META
PK CONV#<id> / SK MSG#<isoTs>#<messageId>   (emailStatus sent|failed|skipped after alert)
PK RATE#<scope>#<sha256> / SK WINDOW#<unixWindowStart>   (TTL on ttl)

META: status=open, type, email, uid?, platform, appVersion?, device?,
      screenshotKey?, createdAt, updatedAt, lastMessageAt,
      lastMessagePreview, lastMessageAuthor, lastAdminMessageId?, lastEmailStatus?
MSG:  author=user|admin, body, createdAt, screenshotKey?, emailStatus? (sent|failed|skipped; written after Resend)
GSI StatusLastMessageIndex: status + lastMessageAt   (Stage 2 admin list)
GSI UidLastMessageIndex:    uid + lastMessageAt      (Stage 3 my conversations)
```

PAY_PER_REQUEST, PITR on, RETAIN in prod.

Alert: From = existing verified sender; Reply-To = user's email. Best-effort (`SUPPORT_EMAIL_TIMEOUT_MS`, try/catch, never throws). Write META+MSG first, then send, then set `emailStatus` on the first message. If the recipient SSM parameter is missing/unset, the conversation is still stored, `emailStatus` is `skipped`, a warning is logged, and the handler returns 201. Failure logs include only `conversationId` and error class/code — never email, message text, or secrets.

### Operator setup

1. Set SSM `/wardrobe/<stage>/support/recipient` to the support inbox address (placeholder until replaced).
2. Confirm `supportInboxAllowedOrigins` / `SUPPORT_INBOX_ALLOWED_ORIGINS` includes the Netlify site origin and local web origins.
3. Confirm `wardrobe/<stage>/resend` and `wardrobe/<stage>/support-mail` `fromEmail` are already set (WARDROBE-38).

## Support inbox admin (WARDROBE-284)

Operator UI routes. Same SupportTable. Auth is enforced by the Firebase Bearer token plus the `admin` custom claim: the API Gateway Firebase authorizer validates the token, and the handler checks `admin === true` on every route. API-level CORS currently allows `*` (same as the rest of the HTTP API). `supportInboxAllowedOrigins` is not an admin-route restriction.

```http
GET  /admin/support/conversations
GET  /admin/support/conversations/{conversationId}
POST /admin/support/conversations/{conversationId}/replies
POST /admin/support/conversations/{conversationId}/close
POST /admin/support/conversations/{conversationId}/messages/{messageId}/retry-email
```

Missing/invalid token: `401 { "error": "unauthorized" }`. Valid token without `admin === true`: `403 { "error": "forbidden" }`. Validation: `400 { "error": "validation", "fields": { <name>: <reason> } }`. A malformed or undecodable list `cursor` (bad base64, bad JSON, or wrong key shape) is `400 { "error": "validation", "fields": { "cursor": ... } }`, not 500. Unknown conversation/message: `404 { "error": "not_found" }`. Retry of a non-failed / non-admin message, or a lost retry-email race: `409 { "error": "not_retryable" }`.

Status: new feedback => `open`; admin reply => `replied` (any previous status); close => `closed` (idempotent). A user follow-up (WARDROBE-286) sets `open` again via `statusAfterUserFollowUp` / `conversationPatchAfterMessage`.

Reply email: From = existing verified sender; To = conversation email; Reply-To = SSM `/wardrobe/<stage>/support/recipient` when set (omitted if missing). Body is the reply text plus an "Open in Pocket Closet" link `<app-link>/support/{conversationId}` from CDK context `supportInboxAppLink` or SSM `/wardrobe/<stage>/support/app-link` (trailing slash on the base trimmed). If the link is missing, the email is still sent without it. HTML escapes the reply text. Write the MSG item first, then best-effort Resend (`SUPPORT_EMAIL_TIMEOUT_MS`, try/catch, never throws). Always `201` once stored. Failure logs include only `conversationId`, `messageId`, and error class/code.

`POST .../retry-email` atomically claims the message first (`author=admin` and `emailStatus=failed`, or `emailStatus=sending` with `updatedAt` older than `SUPPORT_EMAIL_RETRY_CLAIM_STALE_MS` (2 × `SUPPORT_EMAIL_TIMEOUT_MS`) → `sending`). A lost or still-fresh claim is `409 { "error": "not_retryable" }`. After the send it writes `emailStatus` `sent` or `failed`. Conversation META `lastEmailStatus` is updated only when the retried message is the latest admin message (`lastAdminMessageId` or `lastMessageAt` / `createdAt`); retrying an older admin message leaves META untouched.

Granting the admin claim (operator machine, credentials not in the repo): see `docs/support-admin.md` and `npm run support:grant-admin`. The operator must sign out/in or refresh the ID token after a claim change.

## Support inbox user threads and FCM (WARDROBE-286)

Authenticated Flutter routes. Same SupportTable. Firebase ID token required (API Gateway authorizer plus in-Lambda verification). The uid comes from the token.

```http
POST   /support/devices
DELETE /support/devices
GET    /support/my/conversations
GET    /support/my/conversations/{id}
POST   /support/my/conversations/{id}/messages
```

Missing/invalid token: `401 { "error": "unauthorized" }`. Unknown conversation or a thread owned by someone else: `404 { "error": "not_found" }` (same body). Malformed cursor: `400 { "error": "validation" }`.

1. `POST /support/devices` body `{ token: 1..4096, platform: "ios"|"android" }` → `204`. Upsert keyed per uid+token (idempotent).
2. `DELETE /support/devices` body `{ token: 1..4096 }` → `204`. Idempotent. Only the caller's own row is deleted. A missing token returns `400 { "error": "validation" }`.
3. `GET /support/my/conversations?limit=1..100&cursor=` (limit default 50, newest first by `lastMessageAt`) → `200 { items, unreadCount, nextCursor }`. Only conversations whose `uid` equals the caller. `unread` is true when the latest admin message is newer than `lastReadAt`. `unreadCount` is an approximate count of the caller's unread conversations, independent of the current list page. It is computed by paging GSI `UidLastMessageIndex` newest-first with a minimal `ProjectionExpression` (conversation key, `lastAdminMessageAt` / equivalent, `lastReadAt`), examining at most `SUPPORT_UNREAD_COUNT_MAX` (200) conversations. The scan stops after that many conversations, not after that many unread hits, so a caller with more than 200 conversations may be undercounted.
4. `GET /support/my/conversations/{id}` → conversation + messages oldest first. `screenshotUrl` is a presigned GET valid 900s. Sets `lastReadAt=now`.
5. `POST /support/my/conversations/{id}/messages` body `{ message: 1..5000 }` → `201 { messageId, status: "open" }`. Allowed in any status; reopens closed or replied. Updates META last-message fields. Best-effort support email to the support recipient (same as 281).

Admin reply push: after the reply write succeeds, if the conversation has a uid, FCM HTTP v1 is sent to all of that uid's tokens. Notification `{ title: "Pocket Closet Support", body: "You have a new reply" }`, data `{ type: "support_reply", conversationId }`, plus `android` / `apns` fields so a tap opens the app when it is backgrounded or terminated. No message text or PII. Best-effort (`SUPPORT_PUSH_TIMEOUT_MS`, try/catch, never throws, never changes the 201). `pushStatus: sent|failed|skipped` is stored on the admin message (`skipped` when there is no uid, no tokens, or no credential). Tokens FCM rejects as `UNREGISTERED` or `INVALID_ARGUMENT` are deleted. No PII in logs.

Admin reply email "Open in Pocket Closet" href is `<app-link>/support/{conversationId}` from SSM `/wardrobe/<stage>/support/app-link` (trailing slash trimmed). Omitted when the param is missing.

The FCM service-account JSON is read at runtime from the existing Secrets Manager secret `wardrobe/<stage>/firebase-fcm` (same secret as job-done push) and cached. CDK looks that secret up by name (`Secret.fromSecretNameV2`) and does not create or manage it. Missing, empty, or invalid JSON skips push (`pushStatus: skipped`). The admin Lambda uses a lightweight Google OAuth JWT flow (`jose`); `firebase-admin` is not added to this Lambda bundle.

### Operator setup

1. Confirm Secrets Manager `wardrobe/<stage>/firebase-fcm` already holds a Firebase service-account JSON (`type`, `project_id`, `client_email`, `private_key`, …). This is the same secret as job-done FCM (WARDROBE-114). Leave it empty or invalid to skip support reply push. Never commit the JSON.
2. APNs development and production auth keys are already uploaded in Firebase. This repo does not store APNs keys.

WARDROBE-286 created an unused placeholder `wardrobe/<stage>/fcm-service-account`. That construct is removed. Dev stacks used `RemovalPolicy.DESTROY`, so deploying this change deletes that empty secret via CloudFormation. Staging and production used `RemovalPolicy.RETAIN`, so CloudFormation leaves it in place; delete the empty `wardrobe/<stage>/fcm-service-account` secret by hand if desired.

