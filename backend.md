# Digital Wardrobe Backend Architecture

## 1. Overview

This document defines the initial backend architecture for the Digital Wardrobe app.

The mobile app will be built in Flutter. Authentication will be handled by Firebase Authentication, while the application backend will run on AWS using a serverless architecture.

The initial product flow is:

1. User logs in.
2. User sees a list of wardrobes.
3. User can create a wardrobe by entering a wardrobe name.
4. User can open a wardrobe.
5. User can add clothing items to a wardrobe.
6. User can create outfits using items from a wardrobe.
7. AI-powered image processing, recommendations, and virtual try-on can be added in later phases.

The backend should be designed so that the core wardrobe experience works independently of the AI layer.

---

## 2. Technology Stack

### Client

- Flutter
- Firebase Authentication SDK

### Authentication

- Firebase Authentication

Potential login methods:

- Email/password
- Google
- Apple

### AWS Backend

- Amazon API Gateway
- AWS Lambda
- Amazon DynamoDB
- Amazon S3
- Amazon SQS
- AWS CloudWatch
- AWS Secrets Manager and/or Systems Manager Parameter Store

### Infrastructure

Recommended:

- AWS CDK
- TypeScript

All infrastructure should be defined as code rather than configured manually through the AWS console.

---

## 3. High-Level Architecture

```text
Flutter App
   |
   |-- Firebase Authentication
   |      |
   |      └── Firebase ID Token
   |
   v
AWS API Gateway
   |
   |-- Authentication / token validation
   |
   v
AWS Lambda
   |
   |------ DynamoDB
   |         |
   |         ├── Users
   |         ├── Wardrobes
   |         ├── Clothing Items
   |         ├── Outfits
   |         └── Wishes
   |
   |------ S3
   |         |
   |         ├── Original clothing images
   |         ├── Processed clothing images
   |         └── AI-generated outfit images
   |
   └------ SQS
             |
             └── Worker Lambda
                    |
                    ├── Image processing
                    ├── AI classification
                    ├── Background removal
                    └── DynamoDB updates
```

Firebase owns user authentication.

AWS owns all application data.

---

## 4. Authentication Strategy

Firebase Authentication should be responsible for:

- User login
- Password handling
- Email verification
- Google sign-in
- Apple sign-in
- Authentication token creation

After the user logs in, Flutter obtains the Firebase ID token.

Flutter sends the token to AWS with every authenticated request.

Example:

```http
Authorization: Bearer <firebase-id-token>
```

API Gateway and/or a Lambda authorizer validates the token.

The backend then extracts the Firebase user ID:

```text
userId = decodedFirebaseToken.uid
```

The Firebase UID becomes the root identity for all user-owned resources.

### Important Security Rule

Never trust a `userId` supplied by the Flutter app as proof of ownership.

Avoid APIs such as:

```json
{
  "userId": "123",
  "wardrobeId": "abc"
}
```

Instead, derive the user ID from the validated authentication token.

```text
Firebase token
      ↓
Validated backend identity
      ↓
Firebase UID
      ↓
Backend checks resource ownership
```

Every wardrobe, item, outfit, upload, and AI profile must be checked against the authenticated Firebase UID.

---

## 5. Core Domain Model

The MVP requires four primary application entities:

- User
- Wardrobe
- Clothing Item
- Outfit

Phase-3 adds AI profiles (WARDROBE-43 CRUD; WARDROBE-44/45 upload + seed). AI render jobs are WARDROBE-47.

---

## 6. User Entity

Firebase already stores authentication-related information, so DynamoDB does not need to store passwords or duplicate Firebase authentication state.

The application may still maintain a lightweight user profile.

Example:

```json
{
  "userId": "firebase-uid-123",
  "email": "user@example.com",
  "displayName": "Sarah",
  "createdAt": "2026-09-03T18:30:00Z",
  "updatedAt": "2026-09-03T18:30:00Z"
}
```

Possible future fields:

```text
subscriptionPlan
defaultWardrobeId
preferredUnits
country
onboardingComplete
aiProfileId
```

These should only be added when required.

`USER#{uid} / PROFILE` may store `stripeCustomerId` (WARDROBE-189). One Stripe customer per Firebase uid: create with `metadata.uid` and idempotency key `customer-create-${uid}`, persist with `attribute_not_exists(stripeCustomerId)`, and re-read on a conditional-write conflict.

### Public billing plans (WARDROBE-207)

```http
GET /billing/plans
```

Public — no Firebase authorizer. API CORS stays `allowOrigins: ['*']`. API Gateway throttles this route at 10 requests/second with a burst of 20. Resolves the four configured lookup keys (`resolveStripeLookupKeys`; defaults `wardrobe_basic_monthly`, `wardrobe_basic_yearly`, `wardrobe_premium_monthly`, `wardrobe_premium_yearly`) via Stripe `prices.list` (`active` only, `expand=data.product`). Amounts are never hardcoded.

**200** (example values; order is always basic monthly, basic yearly, premium monthly, premium yearly):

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

Successful responses are cached in memory for 5 minutes per Lambda instance. Failures are not cached. Stripe unconfigured, placeholder secret, or any missing / inactive lookup key → **503**:

```json
{
  "error": {
    "code": "PLANS_UNAVAILABLE",
    "message": "Billing plans are temporarily unavailable."
  }
}
```

The body never includes price ids, secrets, or other Stripe internals. Existing routes gain no new fields.

### Stripe Checkout (WARDROBE-189 / WARDROBE-196)

```http
POST /billing/checkout-session
Authorization: Bearer <firebase-id-token>
```

```json
{ "tier": "basic", "interval": "yearly" }
```

`tier` must be `"basic"` or `"premium"` (400 `VALIDATION_ERROR` otherwise). Optional `interval` is `"monthly"` (default) or `"yearly"` (400 `INVALID_INTERVAL` for anything else, including non-strings; no Stripe calls). Yearly Prices use `wardrobe_basic_yearly` / `wardrobe_premium_yearly` (created in the Stripe dashboard, not by seed). A missing yearly Price is `503 BILLING_PRICE_NOT_FOUND`. Return URLs are server-built from cdk.json context `billingWebOrigin` / `BILLING_WEB_ORIGIN`. If unset, the TEMPORARY WARDROBE-198 fallback `https://wende-wardrobe.netlify.app` is used and a WARN is logged once per cold start:

- `success_url` = `{origin}/app/billing/success?session_id={CHECKOUT_SESSION_ID}`
- `cancel_url` = `{origin}/app/billing/cancel`

Ignore URL fields on the body. Request `Origin` is used only when it is https and matches `supportContactAllowedOrigins` (or the configured base) exactly on scheme + host + port. Non-allowlisted / missing / non-https Origin falls back to the configured base. Response is `200 { "url" }` only. An account that already has a paid tier from any source (`ios` / `android` / `stripe`) receives `409 ALREADY_SUBSCRIBED` with `error.source` when known.

### Stripe Billing Portal (WARDROBE-191)

```http
POST /billing/portal-session
Authorization: Bearer <firebase-id-token>
```

No body is required. `return_url` is server-built from cdk.json context `billingWebOrigin` / `BILLING_WEB_ORIGIN` (same rules as checkout, including the TEMPORARY fallback when unset):

- `return_url` = `{origin}/app/settings#plan`

Ignore URL fields on the body. Request `Origin` is used only when it is https and matches the allowlist exactly on scheme + host + port. Response is `200 { "url" }` only.

Only an account whose current `paidTier.source` is `"stripe"` and that already has a stored `stripeCustomerId` may open the portal. Otherwise `409 NOT_STRIPE_PLAN` with `error.source` (`ios` / `android` / `stripe`, or `null` when the effective plan is Free). The handler never creates a Stripe customer.

This is where a Basic Stripe subscriber upgrades to Premium. The Stripe Customer Portal configuration must allow switching between the Basic and Premium prices. Optionally set CDK context / env `stripePortalConfigurationId` (`STRIPE_PORTAL_CONFIGURATION_ID`) so the session uses that configuration.

### Account delete Stripe cancel (WARDROBE-192)

`DELETE /me` cancels Stripe subscriptions before wiping data. If `USER#{uid}/PROFILE.stripeCustomerId` is set, list that customer's `active` / `trialing` / `past_due` subscriptions and cancel each immediately (`subscriptions.cancel`, idempotency key `account-delete-cancel-{subscriptionId}`). Uses the dedicated Stripe secret via `getStripeConfig` / `getStripeClient`; Superwall `stripeSecretKey` is a compatibility fallback only. No `stripeCustomerId`: skip Stripe cancel and proceed. No matching subscriptions, `resource_missing`, or already-canceled: proceed. Stored `stripeCustomerId` with empty / placeholder / unavailable Stripe, or any other Stripe cancel failure: `503 BILLING_CANCEL_FAILED` and do not delete. On that error the client signs the user out, returns to login, and shows a try-again message (WARDROBE-152). App Store / Play cancel stays best-effort. Success body remains `{ "deleted": true }`.

### Stripe webhook (WARDROBE-190)

```http
POST /billing/stripe-webhook
```

Public — no Firebase authorizer. Verify `Stripe-Signature` against the decoded raw body bytes (base64-decode when `isBase64Encoded`) before any JSON parse. `webhookSecret` is read from the active-mode Stripe secret. Bad or missing signature → 400 and no writes.

Handle `checkout.session.completed` and `customer.subscription.created` / `updated` / `deleted`. Re-fetch the subscription from Stripe. Resolve uid from `subscription.metadata.uid`, then `customer.metadata.uid`, then `STRIPE_CUSTOMER#{cus_id} / UID`. Map Price lookup key → `basic` / `premium`. `active` / `trialing` / `past_due` → `setPaidTierStatus` with `source: 'stripe'` and `expiresAt = current_period_end` (`past_due` keeps access while Stripe retries). `canceled` / `unpaid` / `incomplete_expired` / ended → clear the Stripe paid tier only when the current source is `stripe`. A different active source is kept; log `uid`, existing source, and Stripe subscription id; return 200. Record processed event ids (`STRIPE_EVENT#{id} / PROCESSED`, conditional write + TTL).

After deploy, create the Stripe test webhook endpoint at `{ApiUrl}/billing/stripe-webhook` for those event types plus `invoice.paid` (renewal conversion events; entitlements still ignore this type) and put its `whsec_…` into `webhookSecret` of `wardrobe/{stage}/stripe-test`. `GET /me` gains no new fields. API CORS is unchanged.

### Server-side conversion events (WARDROBE-249)

After entitlement handling, `StripeWebhookFn` and `EntitlementsWebhookFn` send conversion events. Failures are caught, retried with a 4s wall-clock cap (2 × 1.5s HTTP, 100ms backoff; Lambda timeout 20s), and never change the webhook response. Superwall/app events skip Meta CAPI (the app SDK sends those) and still send TikTok. Stripe checkout with a stored User-Agent uses Meta `action_source=website` plus `client_user_agent` and `event_source_url` `{billingWebOrigin}/app/billing/success`. Missing UA / `invoice.paid` uses `system_generated`. TikTok web events include required `page.url` (no IP).

| Trigger | Event name | event_id |
| --- | --- | --- |
| New paid subscription | `Subscribe` | Stripe `stripe_<checkoutSessionId>`; Superwall `sw_<transactionId>` |
| Free trial / intro (price 0) | `StartTrial` | same formats |
| Trial conversion (first paid period) | `Subscribe` | Stripe `stripe_<invoiceId>` (`invoice.paid` after a trial); Superwall `sw_<transactionId>` (`renewal` + `isTrialConversion`) |
| Later paid renewal | `SubscriptionRenewed` | Stripe `stripe_<invoiceId>` from later `invoice.paid` `subscription_cycle`; Superwall `sw_<transactionId>` |

`external_id` is SHA-256 hex of the Firebase uid only. Checkout Session metadata `ua` holds the truncated request User-Agent. Known gap: Superwall trial conversions and renewals are not sent to Meta (need ATT/`extinfo`; WARDROBE-250 is on hold); TikTok still receives them. Secrets: `wardrobe/{stage}/meta-capi` `{pixelId, accessToken, testEventCode?}` and `wardrobe/{stage}/tiktok-events` `{pixelCode, accessToken, testEventCode?}`. Replace the CDK placeholders in AWS Secrets Manager per stage. Missing or placeholder secrets skip sending.

---

## 7. Wardrobe Entity

A user can own multiple wardrobes.

Examples:

```text
My Wardrobe
Work Clothes
Holiday Clothes
Winter Wardrobe
```

Example entity:

```json
{
  "wardrobeId": "wd_abc123",
  "userId": "firebase-uid-123",
  "name": "My Wardrobe",
  "createdAt": "2026-09-03T18:35:00Z",
  "updatedAt": "2026-09-03T18:35:00Z"
}
```

### Wardrobe API

```http
POST   /wardrobes
GET    /wardrobes
GET    /wardrobes/{wardrobeId}
PATCH  /wardrobes/{wardrobeId}
DELETE /wardrobes/{wardrobeId}
```

### Create Wardrobe

Request:

```http
POST /wardrobes
```

```json
{
  "name": "Summer Clothes"
}
```

Response:

```json
{
  "wardrobeId": "wd_abc123",
  "name": "Summer Clothes"
}
```

The backend should automatically associate the wardrobe with the authenticated user.

---

## 8. Clothing Item Entity

Clothing items will become one of the most important entities in the application.

Initial example:

```json
{
  "itemId": "item_xyz123",
  "wardrobeId": "wd_abc123",
  "userId": "firebase-uid-123",

  "name": "Black Nike T-Shirt",

  "category": "TOP",
  "subcategory": "TSHIRT",

  "colours": [
    "BLACK"
  ],

  "brand": "Nike",

  "image": {
    "originalKey": "users/firebase-uid-123/items/item_xyz123/original.jpg",
    "processedKey": "users/firebase-uid-123/items/item_xyz123/processed.png"
  },

  "processingStatus": "READY",

  "createdAt": "2026-09-03T18:45:00Z",
  "updatedAt": "2026-09-03T18:45:00Z"
}
```

---

## 9. Clothing Categories

Use controlled categories rather than unrestricted free-text categories.

Recommended top-level categories:

```text
TOP
BOTTOM
DRESS
OUTERWEAR
SHOES
ACCESSORY
BAG
```

Example subcategories:

```text
TOP
 ├── TSHIRT
 ├── SHIRT
 ├── BLOUSE
 ├── POLO
 ├── SWEATER
 └── HOODIE

BOTTOM
 ├── JEANS
 ├── TROUSERS
 ├── SHORTS
 └── SKIRT

OUTERWEAR
 ├── JACKET
 ├── COAT
 └── BLAZER
```

A controlled category system will improve:

- Filtering
- Outfit creation
- AI classification
- Outfit recommendations
- Virtual try-on logic
- Analytics

---

## 10. Clothing Item API

```http
POST   /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items/{itemId}
GET    /items/{itemId}
PATCH  /wardrobes/{wardrobeId}/items/{itemId}
PUT    /wardrobes/{wardrobeId}/items/{itemId}/images
DELETE /wardrobes/{wardrobeId}/items/{itemId}
POST   /wardrobes/{wardrobeId}/items/{itemId}/reprocess
POST   /wardrobes/{wardrobeId}/items/{itemId}/move
POST   /wardrobes/{wardrobeId}/items/{itemId}/copy
```

`GET /items/{itemId}` is the web by-id read (WARDROBE-173); same ClothingItem DTO as the nested get. Same-user move / copy (WARDROBE-118). See README “Move / copy across wardrobes (WARDROBE-118)” for the Flutter WARDROBE-119 contract. Move re-keys the Dynamo row from `WARDROBE#{source}` to `WARDROBE#{target}` (same `itemId`; S3 keys are user-scoped and stay attached). Copy writes a new `itemId` and **shares** the source image keys. `POST .../reprocess` retries a `FAILED` item (WARDROBE-123).

WARDROBE-153 replaces a clothing-item photo on the existing `PATCH /wardrobes/{wardrobeId}/items/{itemId}` body field `imageKey` (same owned-key rules as create). A new key updates `originalKey`, removes `processedKey` / `ai.processedImageKey` / `ai.backgroundRemoved`, and leaves other metadata, membership, and try-on renders untouched. The previous original and processed S3 objects are deleted best-effort after the write succeeds. The same key is a no-op `200`. Classify / colour are never re-run. When the caller is Premium and `BACKGROUND_REMOVAL_ENABLED` is on, a `PROCESS_WARDROBE_ITEM` job with `mode: "BACKGROUND_REMOVAL_ONLY"` is enqueued (`PENDING`, rolled back on enqueue failure). Outfit and share records resolve the live item image; they do not copy clothing-item photo keys. See README “Replace a clothing-item photo (WARDROBE-153)”.

Filtering can later be supported through query parameters.

Examples:

```http
GET /wardrobes/{wardrobeId}/items?category=TOP
```

```http
GET /wardrobes/{wardrobeId}/items?category=TOP&colour=BLACK
```

---

## 11. Image Storage

Images must not be stored in DynamoDB.

Use S3 for:

- Original wardrobe item photos
- Background-removed images
- Cropped images
- AI-generated wardrobe previews
- AI-generated outfit renders
- Future user reference images for AI avatars

Recommended path structure:

```text
users/{userId}/items/{itemId}/original.jpg
users/{userId}/items/{itemId}/processed.png

users/{userId}/outfits/{outfitId}/render.png
users/{userId}/outfits/{outfitId}/renders/{renderId}.png

users/{userId}/ai-profiles/{profileId}/reference-1.jpg
```

S3 objects should remain private.

The application should use signed URLs where required.

---

## 12. Image Upload Flow

Do not upload the full image through API Gateway and Lambda.

Preferred flow:

```text
Flutter
   |
   | POST /uploads
   v
API Lambda
   |
   | Generate S3 pre-signed URL
   v
Flutter
   |
   | PUT image directly to S3
   v
S3
```

### Upload API

```http
POST /uploads
```

Request:

```json
{
  "contentType": "image/jpeg",
  "purpose": "WARDROBE_ITEM"
}
```

Response:

```json
{
  "uploadUrl": "https://...",
  "objectKey": "users/uid/uploads/uuid.jpg",
  "expiresIn": 900
}
```

Flutter then uploads the image directly to S3.

After the upload completes, Flutter creates the clothing item **or** replaces the photo on an existing item with the same `imageKey` field:

```http
POST /wardrobes/{wardrobeId}/items
PATCH /wardrobes/{wardrobeId}/items/{itemId}
```

```json
{
  "name": "Black T-Shirt",
  "category": "TOP",
  "imageKey": "users/uid/uploads/uuid.jpg"
}
```

`PATCH` may send `{ "imageKey": "users/uid/uploads/uuid.jpg" }` alone. See README “Replace a clothing-item photo (WARDROBE-153)”.

---

## 13. Clothing Item Creation Flow

Initial MVP flow:

```text
Flutter camera
      |
      v
Photograph clothing item
      |
      v
POST /uploads
      |
      v
Lambda generates S3 pre-signed URL
      |
      v
Flutter uploads image directly to S3
      |
      v
POST /wardrobes/{wardrobeId}/items
      |
      v
Lambda
      |
      ├── Validate authenticated user
      ├── Validate wardrobe ownership
      ├── Generate item ID
      ├── Create DynamoDB record
      └── Optionally publish processing job to SQS
      |
      v
Return ClothingItem
```

---

## 14. Outfit Entity

For the first version, an outfit should simply be a saved combination of clothing item IDs.

Example:

```json
{
  "outfitId": "outfit_123",
  "wardrobeId": "wd_abc123",
  "userId": "firebase-uid-123",

  "name": "Friday Night",

  "items": [
    {
      "itemId": "item_top123",
      "slot": "TOP"
    },
    {
      "itemId": "item_bottom456",
      "slot": "BOTTOM"
    },
    {
      "itemId": "item_shoes789",
      "slot": "SHOES"
    }
  ],

  "createdAt": "2026-09-03T19:10:00Z",
  "updatedAt": "2026-09-03T19:10:00Z"
}
```

The first version of outfit creation does not need AI.

Example user flow:

```text
Choose Top
Choose Bottom
Choose Shoes
Choose Jacket
Save Outfit
```

---

## 15. Outfit API

```http
POST   /wardrobes/{wardrobeId}/outfits
GET    /wardrobes/{wardrobeId}/outfits
GET    /outfits
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}
PATCH  /wardrobes/{wardrobeId}/outfits/{outfitId}
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}
GET    /wardrobes/{wardrobeId}/worn-on
```

The backend must verify that:

- The wardrobe belongs to the authenticated user.
- Every clothing item referenced by the outfit belongs to that wardrobe/user.

---

## 16. DynamoDB Design

Two reasonable approaches exist.

### Option A: Multiple Tables

Possible tables:

```text
Users
Wardrobes
Items
Outfits
```

This is simple and easy to understand.

### Option B: Single-Table Design

A single-table DynamoDB design is recommended once the access patterns are understood.

Example:

```text
PK                         SK                         GSI1PK                GSI1SK
----------------------------------------------------
USER#123                   PROFILE                    (optional stripeCustomerId)
STRIPE_EVENT#{eventId}     PROCESSED                  (ttl; WARDROBE-190)
STRIPE_CUSTOMER#{cus_id}   UID                        (WARDROBE-190)

USER#123                   WARDROBE#wd1
USER#123                   WARDROBE#wd2

USER#123                   AIPROFILE#profile1         (sparse — PERSONAL)
USER#123                   EVENT#evt_item_item1_READY
USER#123                   DEVICE#iphone-1
USER#123                   WISH#wish1

WARDROBE#wd1               ITEM#item1
WARDROBE#wd1               ITEM#item2
WARDROBE#wd1               ITEM#item3

WARDROBE#wd1               OUTFIT#outfit1
WARDROBE#wd1               OUTFIT#outfit2
WARDROBE#wd1               OUTFIT#outfit1#WORN#2026-09-18

AIPROFILE#GENERIC_MODEL    AIPROFILE#profileG         TYPE#GENERIC_MODEL    AIPROFILE#profileG

SHARE#shr_token            SHARE                      SHARE#USER#123        SHARE#shr_token
```

Example wardrobe record:

```json
{
  "PK": "USER#abc",
  "SK": "WARDROBE#123",
  "entityType": "WARDROBE",
  "wardrobeId": "123",
  "name": "My Wardrobe"
}
```

Example clothing item record:

```json
{
  "PK": "WARDROBE#123",
  "SK": "ITEM#456",
  "entityType": "ITEM",
  "itemId": "456",
  "userId": "abc",
  "category": "TOP",
  "name": "White Shirt"
}
```

Example outfit record:

```json
{
  "PK": "WARDROBE#123",
  "SK": "OUTFIT#789",
  "entityType": "OUTFIT",
  "outfitId": "789",
  "userId": "abc",
  "name": "Friday Night"
}
```

Example worn-on entry (WARDROBE-120):

```json
{
  "PK": "WARDROBE#123",
  "SK": "OUTFIT#789#WORN#2026-09-18",
  "entityType": "WORN_ON",
  "outfitId": "789",
  "wardrobeId": "123",
  "userId": "abc",
  "wornOn": "2026-09-18"
}
```

---

## 17. Primary DynamoDB Access Patterns

The main access patterns are:

```text
Get user profile

Get all wardrobes belonging to a user

Get a specific wardrobe

Get all clothing items in a wardrobe

Get a specific clothing item

Move a clothing item to another owned wardrobe (put `WARDROBE#{target}/ITEM#{id}` + delete source)

Copy a clothing item into another owned wardrobe (new `itemId`; shared S3 keys)

Get all outfits in a wardrobe

Get a specific outfit

Get / set / remove worn-on dates for an outfit (`OUTFIT#{outfitId}#WORN#{YYYY-MM-DD}`)

Get worn-on dates in a wardrobe (calendar)

List PERSONAL AI profiles for a user

Get a PERSONAL AI profile (owner-only)

List GENERIC_MODEL AI profiles (try-on picker; GSI1 `TYPE#GENERIC_MODEL`)

Get a GENERIC_MODEL AI profile (any authenticated user)

Get a share token (public preview) / list a user's shares on account wipe (GSI1 `SHARE#USER#{uid}`)
```

These should drive the DynamoDB key design.

Avoid designing tables around arbitrary relational-style queries.

---

## 18. Lambda Structure

Avoid one large Lambda containing all backend logic.

A clean logical structure would be:

```text
/functions

    /wardrobes
        createWardrobe
        listWardrobes
        getWardrobe
        updateWardrobe
        deleteWardrobe

    /items
        createItem
        listItems
        getItem
        updateItem
        deleteItem

    /outfits
        createOutfit
        listOutfits
        getOutfit
        updateOutfit
        deleteOutfit

    /uploads
        createUploadUrl

    /processing
        processWardrobeItem
```

Recommended runtime:

```text
Node.js
TypeScript
```

Shared code should contain:

```text
authentication
validation
DynamoDB helpers
S3 helpers
SQS helpers
error handling
logging
API response formatting
```

---

## 19. SQS Processing Architecture

EventBridge is not required for the MVP.

SQS is sufficient for the asynchronous image-processing pipeline.

Recommended flow:

```text
Flutter uploads image to S3
        |
        v
Flutter creates clothing item
        |
        v
Create Item Lambda
        |
        ├── Write item to DynamoDB
        |
        └── Send message to SQS
                  |
                  v
           Processing Queue
                  |
                  v
             Worker Lambda
                  |
                  ├── Image processing
                  ├── AI classification
                  ├── Background removal
                  ├── Save processed image to S3
                  └── Update DynamoDB
```

Recommended queues:

```text
wardrobe-item-processing
wardrobe-item-processing-dlq
```

The processing queue should have a dead-letter queue.

---

## 20. SQS Message

Example processing message:

```json
{
  "jobType": "PROCESS_WARDROBE_ITEM",
  "userId": "firebase-uid-123",
  "wardrobeId": "wd_abc123",
  "itemId": "item_xyz123",
  "originalImageKey": "users/firebase-uid-123/items/item_xyz123/original.jpg"
}
```

The worker should still validate relevant data from DynamoDB rather than blindly trusting message contents.

---

## 21. Processing Status

Clothing items should support asynchronous processing states.

Recommended values:

```text
PENDING
PROCESSING
READY
FAILED
```

Example:

```json
{
  "processingStatus": "PROCESSING"
}
```

Flutter can display:

```text
Processing clothing item...
```

Once processing is complete:

```json
{
  "processingStatus": "READY"
}
```

If processing fails:

```json
{
  "processingStatus": "FAILED",
  "processingError": "Processing retries exhausted"
}
```

The terminal failure string is `FAILED` (not `ERROR`). `processingError` is optional and returned on create / list / get when present (WARDROBE-59). Exhausted SQS retries and the processing DLQ must write `FAILED` so the item is never left on `PROCESSING`.

Background removal (WARDROBE-26) is gated by `BACKGROUND_REMOVAL_ENABLED` on the processing Lambda (WARDROBE-62). The deployed default is **off**, so Gemini "did not return an image" no longer fails add-item. Classify / colour then use the original image. Set the env to `true` (CDK context `backgroundRemovalEnabled=true`) to turn Gemini bg-removal back on.

WARDROBE-64: Gemini classify / colour rebuild Google `generateContent` URLs from a bare model id on `v1beta`. A `models/` prefix, slash `/generateContent` path, or retired model (`gemini-2.0-flash`, `gemini-1.5-*`, `gemini-pro`) was 404ing add-item after bg-removal was skipped. Those are normalized. A remaining 404 is `PermanentProcessingError` → `FAILED` + `processingError` (never stuck on `PROCESSING`). CloudWatch: `stage`, `pipelineEvent`, `geminiHttpStatus`, `geminiModel`, `geminiRequestPath`.

WARDROBE-65: classify and colour are hardcoded to `gemini-3.1-flash-lite` (`/v1beta/models/gemini-3.1-flash-lite:generateContent`). They do not remap onto Gemini 2.5 (`gemini-2.5-flash` / `gemini-2.5-flash-lite` 404 for new API keys). Classifier / colour secrets stay API key only — no model field and no secret edit required. A remaining classifier failure is still terminal `FAILED` + `processingError`.

WARDROBE-66: classify and colour adopt Interior-design-backend's working Gemini request (`v1beta` `:generateContent` + `?key=` query, `content-type` only — no `x-goog-api-key`). Model stays `gemini-3.1-flash-lite` and is not remapped to Gemini 2.5. A remaining non-404 failure is still terminal `FAILED` + `processingError`.

WARDROBE-123: Flutter can retry a `FAILED` item with `POST /wardrobes/{wardrobeId}/items/{itemId}/reprocess` (Firebase ID token, Premium). The handler resets `FAILED` → `PENDING`, clears `processingError`, and reuses `enqueueProcessWardrobeItem`. `PENDING` / `PROCESSING` return `409 PROCESSING_IN_PROGRESS`. `READY` returns `409 ITEM_NOT_RETRIABLE`. There is no stuck-PENDING timeout — do not invent one. See README **Item processing retry**.

---

## 22. AI Metadata Hooks

AI does not need to be implemented in the first backend version, but the data model should leave space for it.

Example:

```json
{
  "ai": {
    "processingStatus": "READY",

    "detectedCategory": "TOP",
    "detectedSubcategory": "BLOUSE",

    "detectedColours": [
      "WHITE"
    ],

    "backgroundRemoved": true,

    "processedImageKey": "users/uid/items/item123/processed.png"
  }
}
```

Potential later processing:

```text
Original image
      |
      v
SQS
      |
      v
Worker Lambda
      |
      ├── Vision model
      ├── Garment classification
      ├── Colour detection
      ├── Background removal
      └── Image normalisation
      |
      v
Processed image in S3
      |
      v
DynamoDB metadata updated
```

---

## 23. AI Profile / Avatar Entity (WARDROBE-43)

The virtual try-on feature is a separate domain area. CRUD + Dynamo model shipped in WARDROBE-43. Reference-image upload shipped in WARDROBE-44. Generic-model seeding shipped in WARDROBE-45. Try-on inference is WARDROBE-47.

Entity:

```json
{
  "aiProfileId": "profile_123",
  "userId": "uid123",

  "type": "PERSONAL",

  "referenceImages": [
    "users/uid123/ai-profiles/profile_123/reference-1.jpg",
    "users/uid123/ai-profiles/profile_123/reference-2.jpg"
  ],

  "status": "READY",

  "createdAt": "2026-09-03T19:30:00Z"
}
```

Possible profile types:

```text
PERSONAL
GENERIC_MODEL
```

`PERSONAL` represents an AI version of the user.

`GENERIC_MODEL` represents a generated or predefined model.

Authenticated APIs (identity from `getUserId` only):

```http
POST   /ai-profiles
GET    /ai-profiles
GET    /ai-profiles?type=GENERIC_MODEL
GET    /ai-profiles/models
GET    /ai-profiles/{aiProfileId}
PATCH  /ai-profiles/{aiProfileId}
DELETE /ai-profiles/{aiProfileId}
POST   /ai-profiles/{aiProfileId}/uploads
POST   /ai-profiles/{aiProfileId}/reference-images
```

`POST` creates `PERSONAL` for the caller (`status: READY` when `referenceImages` is empty). Users cannot create or delete `GENERIC_MODEL` rows — those are seeded (WARDROBE-45) under `PK=AIPROFILE#GENERIC_MODEL` with sparse GSI1 `TYPE#GENERIC_MODEL`. Flutter DTOs omit `PK` / `SK`. Seeded generic models expose optional `label` and placeholder `referenceImages` under `shared/ai-profiles/generic/`. List, get, and create add a short-lived `frontImageUrl` (WARDROBE-73 / WARDROBE-79, same `createPresignedGetUrl` / 900s TTL as item `originalImageUrl`). Flutter WARDROBE-71 reads `frontImageUrl`. PERSONAL rows coerce a Dynamo String Set or `{ objectKey }` shape onto keys before presigning; GENERIC_MODEL catalog rows were already a string list. Extra angles, when present, are in `referenceImageUrls` (`objectKey` → URL). Presign failures omit the URL field and do not 500.

WARDROBE-80 adds optional body/context fields on the same DTO (`heightCm`, `weightKg`, `bustCm`, `hipsCm`, `clothingSize`, `ageYears`, `bodyType`, `gender`). Units are metric via the field names (cm / kg / years). Create and PATCH accept them for PERSONAL profiles; empty values are soft-omitted. GENERIC_MODEL catalog rows seed height/weight/size/age/bodyType defaults. Try-on copies present fields into the Gemini prompt. See README “Body / context fields (WARDROBE-80)” for the Flutter WARDROBE-81 contract.

WARDROBE-299 extends that DTO with optional `waistCm`, `clothingSizeRange` (UK/US/EU numeric min/max), `measurementsCm` (`bust` / `waist` / `hips`), `bodyShape`, and `heightCategory`, plus body-type tokens `FULLER` and `PLUS_SIZE`. All are additive and soft-omitted when empty so the existing Flutter picker keeps working. Try-on includes the new fit fields when they are present.

WARDROBE-82 adds optional `braSize` (string, free-form e.g. `34B`, `32C`) on the same DTO and persist path. Soft-omit if empty. Create and PATCH accept it for PERSONAL profiles; list/get/create/update return it when stored. Try-on copies it into the Gemini prompt as `bra size: 34B` when present. See README “Bra size (WARDROBE-82)” for the Flutter WARDROBE-83 contract.

WARDROBE-158 adds optional PERSONAL `label` (display name) and `notes` (free-text) on create and `PATCH /ai-profiles/{aiProfileId}`. Both are max 100 characters. Empty / missing values are soft-omitted from the DTO. PATCH `null` or `""` clears the stored attribute. At least one writable field is required (body/context or `label` or `notes`). GENERIC_MODEL PATCH stays `403`. These fields are not copied into the Virtual Try On prompt. See README “Display name and notes (WARDROBE-158)”.

Reference photos (WARDROBE-44) use the same presigned-S3 pattern as clothing items. Keys must be under `users/{uid}/ai-profiles/{aiProfileId}/`. Upload and attach are owner-`PERSONAL` only (`GENERIC_MODEL` is `403`). Confirming keys appends them to `referenceImages` and sets `status: READY`. A future `PROCESS_AI_PROFILE` worker may later use `PENDING` → `PROCESSING` → `READY`.

WARDROBE-45 / WARDROBE-299 write 33 `READY` catalog rows at deploy (`profile_generic_01`–`33`) via `buildGenericModelProfile()` plus an idempotent seed Lambda / `npm run seed:generic-models`. Image bytes stay out of git — operators upload them to the documented S3 keys after deploy. The canonical frontal file is `front.png` (WARDROBE-72), e.g. `shared/ai-profiles/generic/alex/front.png`.

---

## 24. Outfit Render Data

An outfit includes an AI-rendering section after a try-on is requested (WARDROBE-47). WARDROBE-85 appends each successful try-on to `renderHistory` (S3 key `users/{uid}/outfits/{outfitId}/renders/{renderId}.png`) and list/get add newest-first presigned `renderImageUrls`. Existing `render` fields stay the current / latest try-on. `DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders`, `DELETE /wardrobes/{wardrobeId}/items/{itemId}/renders`, and `DELETE /wishlist/{wishId}/renders` with `{ "imageKey" }` remove one owned Virtual Try On photo (S3 + that history entry) without deleting the outfit, item, or wish (WARDROBE-149 / WARDROBE-253). Item generate is WARDROBE-150; item keys are `users/{uid}/items/{itemId}/renders/{renderId}.png`. Wish generate is WARDROBE-253; wish keys are `users/{uid}/wishlist/{wishId}/renders/{renderId}.png`. See README “Delete a Virtual Try On photo (WARDROBE-149)” and “Wish Virtual Try On / render (WARDROBE-253)” for the Flutter contract.

WARDROBE-150 adds the same `render` / `renderHistory` / `renderImageUrls` fields on the clothing **item** (`users/{uid}/items/{itemId}/renders/{renderId}.png`). POST generate is Premium-only; GET is not gated. Delete of a stored `imageKey` is WARDROBE-149.

Example:

```json
{
  "render": {
    "status": "READY",
    "imageKey": "users/uid/outfits/outfit123/renders/rend_new1abcd.png",
    "aiProfileId": "profile123"
  }
}
```

Possible render states:

```text
PENDING
PROCESSING
READY
FAILED
```

---

## 25. EventBridge Decision

EventBridge is not required for the MVP.

SQS alone is sufficient for the current asynchronous processing requirements.

Use SQS when:

- One job needs to be processed asynchronously.
- Processing may take time.
- Retries are required.
- Failed jobs should move to a dead-letter queue.
- Backend processing must be decoupled from API request latency.

Job-done notifications (WARDROBE-114) write a Dynamo inbox row (`USER#{uid}` / `EVENT#{eventId}`) from the existing SQS workers. That is not EventBridge fan-out.

EventBridge may become useful later if the architecture needs:

- Multiple independent consumers for one event
- Event fan-out
- Analytics pipelines
- Audit events
- Notifications
- Scheduled jobs
- More complex event routing

For the initial version:

```text
API Lambda
    |
    v
   SQS
    |
    v
Worker Lambda
```

is sufficient.

---

## 26. API Summary

### Wardrobes

```http
POST   /wardrobes
GET    /wardrobes
GET    /wardrobes/{wardrobeId}
PATCH  /wardrobes/{wardrobeId}
DELETE /wardrobes/{wardrobeId}
```

### Clothing Items

```http
POST   /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items
GET    /wardrobes/{wardrobeId}/items/{itemId}
GET    /items/{itemId}
PATCH  /wardrobes/{wardrobeId}/items/{itemId}
PUT    /wardrobes/{wardrobeId}/items/{itemId}/images
DELETE /wardrobes/{wardrobeId}/items/{itemId}
POST   /wardrobes/{wardrobeId}/items/{itemId}/reprocess
POST   /wardrobes/{wardrobeId}/items/{itemId}/move
POST   /wardrobes/{wardrobeId}/items/{itemId}/copy
```

Same-user move / copy (WARDROBE-118 / Flutter WARDROBE-119). See README. `POST .../reprocess` is WARDROBE-123. `GET /items/{itemId}` is the web by-id read (WARDROBE-173); same ClothingItem DTO as the nested get.

### Outfits

```http
POST   /wardrobes/{wardrobeId}/outfits
GET    /wardrobes/{wardrobeId}/outfits
GET    /outfits
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}
PATCH  /wardrobes/{wardrobeId}/outfits/{outfitId}
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}
POST   /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
GET    /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on
DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}
GET    /wardrobes/{wardrobeId}/worn-on
```

### Recommendations

```http
GET /wardrobes/{wardrobeId}/recommendations
```

Owner-only. Paid tiers (Basic and Premium) only (WARDROBE-229 / WARDROBE-233 / WARDROBE-235). Free is `403 ENTITLEMENT_AI_REQUIRED` with the existing envelope. Returns suggested outfits as `{ recommendations: [ { name?, items: [{ itemId, slot }] } ] }`. Does not persist outfits. Basic and Premium are not product-capped; leftover `outfitSuggestionCap` / `OUTFIT_SUGGESTION_CAP` and `outfitSuggestionCapBasic` / `OUTFIT_SUGGESTION_CAP_BASIC` values are ignored. An internal non-tier safety ceiling (`MAX_OUTFIT_SUGGESTIONS_PER_RESPONSE` = 256) keeps a single Lambda body bounded. There is no per-day or per-month usage counter.

### Related shopping links (WARDROBE-96 / WARDROBE-302)

```http
GET /wardrobes/{wardrobeId}/items/{itemId}/shopping-links
GET /wishlist/{wishId}/shopping-links
GET /shopping-links?limit=5&linksPerItem=8
```

Owner-only. Not entitlement-gated. See README “Related shopping links (WARDROBE-96 / WARDROBE-302)” for the Flutter WARDROBE-95 / WARDROBE-303 contract. Wish-scoped JSON matches the item-scoped object so the Flutter parser is reused. Shop the look tries Google Lens first (WARDROBE-309; existing SERP zone, `uploadbyurl` + `brd_lens=products`, then `visual_matches`, then the WARDROBE-308 keyword path). Preferred stores (WARDROBE-310; SSM `/wardrobe/{stage}/shopping-preferred-stores`) are stably ranked first; other stores stay in the list. If fewer than 3 preferred hits remain, one extra site-restricted keyword SERP (`gl=uk`) may run inside the request budget. Each step is capped by a 26s request-wide deadline so stacked vendor timeouts cannot exceed the 29s Lambda. Bright Data keyword SERP request shape (WARDROBE-98): `POST /request` with `format: "json"` and Google Shopping `tbm=shop` + `brd_json=json`.

### Billing

```http
GET  /billing/plans
POST /billing/checkout-session
POST /billing/portal-session
POST /billing/stripe-webhook
```

`GET /billing/plans` is public (WARDROBE-207; no Firebase authorizer; route throttle 10 rps / burst 20). `POST /billing/checkout-session` is Firebase-auth (WARDROBE-189 / WARDROBE-196; `{ "tier": "basic" | "premium", "interval"?: "monthly" | "yearly" }` → `{ "url" }`). `POST /billing/portal-session` is Firebase-auth (WARDROBE-191; Stripe-source paid tier + stored `stripeCustomerId` only). `POST /billing/stripe-webhook` is public (WARDROBE-190): Stripe-Signature against the raw body, no Firebase authorizer. Webhook monthly and yearly lookup keys map to the same tier. Return URLs for checkout and portal are server-built from cdk.json context `billingWebOrigin` (WARDROBE-198). If unset, the TEMPORARY fallback is used. Request `Origin` is used only when it is https and matches `supportContactAllowedOrigins` exactly on scheme + host + port.

### Wish list (WARDROBE-244)

Own entity under `USER#{uid} / WISH#{wishId}`. Not a clothing item. All tiers including Free. Cap 500 per user (`409 WISHLIST_LIMIT`). Acquire copies the image first, then one `TransactWriteItems` (put ITEM + delete WISH with `attribute_exists`); copied image is deleted if the transaction fails. Virtual Try On from a wish (WARDROBE-253) uses `POST /try-on` (`itemId` XOR `wishId`) or `POST /wishlist/{wishId}/render`; results live on the wish row and move onto the item on acquire. See README.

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

### Uploads

```http
POST /uploads
```

### AI Profiles

```http
POST   /ai-profiles
GET    /ai-profiles
GET    /ai-profiles/models
GET    /ai-profiles/{aiProfileId}
PATCH  /ai-profiles/{aiProfileId}
DELETE /ai-profiles/{aiProfileId}
POST   /ai-profiles/{aiProfileId}/uploads
POST   /ai-profiles/{aiProfileId}/reference-images
```

Outfit try-on / render (WARDROBE-47):

```http
POST /wardrobes/{wardrobeId}/outfits/{outfitId}/render
GET  /wardrobes/{wardrobeId}/outfits/{outfitId}/render
```

Outfit recommendations are implemented as:

```http
GET /wardrobes/{wardrobeId}/recommendations
```

---

## 27. Error Response Format

Use one consistent error model across all APIs.

Example:

```json
{
  "error": {
    "code": "WARDROBE_NOT_FOUND",
    "message": "Wardrobe not found."
  }
}
```

Potential codes:

```text
UNAUTHENTICATED
UNAUTHORIZED
VALIDATION_ERROR
WARDROBE_NOT_FOUND
ITEM_NOT_FOUND
WISH_NOT_FOUND
WISHLIST_LIMIT
TRYON_SOURCE_INVALID
WISH_IMAGE_REQUIRED
WISH_CATEGORY_REQUIRED
OUTFIT_NOT_FOUND
AI_PROFILE_NOT_FOUND
UPLOAD_INVALID
PROCESSING_FAILED
PROCESSING_IN_PROGRESS
ITEM_NOT_RETRIABLE
ALREADY_SUBSCRIBED
NOT_STRIPE_PLAN
INVALID_INTERVAL
BILLING_PRICE_NOT_FOUND
PLANS_UNAVAILABLE
INTERNAL_ERROR
```

Do not expose internal AWS errors or stack traces to the Flutter client.

---

## 28. API Response Conventions

Use ISO 8601 timestamps.

Example:

```text
2026-09-03T18:45:00Z
```

Use generated opaque IDs.

Examples:

```text
wd_abc123
item_xyz123
outfit_123
profile_123
```

Do not expose DynamoDB PK/SK implementation details to Flutter.

Flutter should work with application-level IDs only.

---

## 29. Security Requirements

At minimum:

- Validate every Firebase ID token.
- Derive user identity from the token.
- Validate ownership before every read/write.
- Keep S3 buckets private.
- Use pre-signed URLs for uploads/downloads where appropriate.
- Restrict pre-signed upload content types.
- Restrict maximum upload size.
- Do not expose DynamoDB directly to Flutter.
- Do not expose SQS directly to Flutter.
- Use IAM least privilege for every Lambda.
- Store secrets in Secrets Manager or Parameter Store.
- Encrypt DynamoDB and S3 using AWS-managed or customer-managed keys as appropriate.
- Log security-relevant failures without logging sensitive tokens or Stripe secret keys.
- Validate all request bodies.
- Validate all route parameters.
- Add API throttling/rate limiting where appropriate.

---

## 30. Observability

Use CloudWatch for:

- Lambda logs
- Lambda errors
- API Gateway errors
- SQS queue depth
- SQS oldest message age
- Dead-letter queue messages
- Processing failures
- Lambda duration
- Lambda throttling

Important alarms should eventually include:

```text
Processing DLQ contains messages
Worker Lambda error rate is high
API Lambda error rate is high
SQS oldest message age exceeds threshold
```

---

## 31. MVP Build Order

Recommended implementation order:

### Phase 1 — Digital Wardrobe

1. Firebase Authentication
2. AWS infrastructure using CDK
3. API Gateway
4. Firebase token validation
5. DynamoDB
6. Create/list/update/delete wardrobes
7. S3 image upload flow
8. Create/list/update/delete clothing items
9. Create/list/update/delete outfits
10. Flutter outfit builder

### Phase 2 — Smart Wardrobe

11. SQS processing queue
12. Worker Lambda
13. Background removal
14. AI clothing classification
15. Colour/category detection
16. Smart filtering
17. AI outfit recommendations

### Phase 3 — Virtual Dressing Room

18. AI profiles
19. User reference images
20. Generic AI models
21. AI outfit rendering
22. Virtual try-on
23. Persistent digital version/avatar of the user

The product progression is:

```text
Phase 1
Digital Wardrobe
       |
       v
Phase 2
Smart Wardrobe
       |
       v
Phase 3
Virtual Dressing Room
```

---

## 32. Initial Screen-to-Backend Mapping

### Login Screen

Flutter:

```text
Firebase Authentication
```

No AWS application API is required before authentication.

---

### Wardrobe List Screen

```http
GET /wardrobes
```

Each wardrobe may include optional `coverImageUrl` (WARDROBE-178): a short-lived signed read URL for the wardrobe’s own image, or else its first clothing-item photo (earliest `createdAt`, then `itemId`). Omit the field when there is no image. Existing list fields stay unchanged. S3 keys are never returned.

If no wardrobes exist, display the create-wardrobe option.

---

### Create Wardrobe Screen

Simple form:

```text
Wardrobe Name
```

Submit:

```http
POST /wardrobes
```

---

### Wardrobe Detail Screen

Load items:

```http
GET /wardrobes/{wardrobeId}/items
```

Load outfits:

```http
GET /wardrobes/{wardrobeId}/outfits
```

Main actions:

```text
Add Item
Create Outfit
```

---

### Add Item Screen

Flow:

```text
Take/select photo
      |
      v
POST /uploads
      |
      v
Upload directly to S3
      |
      v
Enter/confirm clothing metadata
      |
      v
POST /wardrobes/{wardrobeId}/items
```

---

### Create Outfit Screen

Load wardrobe clothing:

```http
GET /wardrobes/{wardrobeId}/items
```

User selects clothing for outfit slots.

Submit:

```http
POST /wardrobes/{wardrobeId}/outfits
```

---

## 33. Recommended Initial AWS Resource Set

The MVP AWS stack should contain approximately:

```text
API Gateway

Lambda:
- Firebase Authorizer / Authentication
- Wardrobe API
- Item API
- Outfit API
- Upload API
- Processing Worker

DynamoDB:
- Application table

S3:
- Wardrobe media bucket

SQS:
- Wardrobe item processing queue
- Wardrobe item processing dead-letter queue

CloudWatch:
- Logs
- Metrics
- Alarms

Secrets Manager / Parameter Store:
- External API credentials
- AI provider credentials when required (Gemini background-removal, Gemini colour detection, optional classifier / recommender)
- Stripe billing credentials as two secrets per stage (`wardrobe/{stage}/stripe-test` and `wardrobe/{stage}/stripe-live`). The stage selects one via CDK context `stripeMode` (default `test`). Preview and `dev` must not read live keys. Never commit or log the Stripe secret.
```

Whether individual API operations use separate Lambdas or grouped domain Lambdas can be decided during implementation.

---

## 34. Current Architecture Decision

The current recommended architecture is:

```text
Flutter
   |
   v
Firebase Authentication
   |
   | Firebase ID token
   v
API Gateway
   |
   v
Lambda
   |
   ├── DynamoDB
   ├── S3
   └── SQS
          |
          v
      Worker Lambda
```

Supporting services:

```text
CloudWatch
Secrets Manager / Parameter Store
AWS CDK
```

EventBridge is intentionally excluded from the MVP because SQS satisfies the current asynchronous processing requirements.

---

## 35. Design Principles

The backend should follow these principles:

1. Keep authentication separate from application data.
2. Never trust client-supplied ownership information.
3. Store binary media in S3, not DynamoDB.
4. Upload images directly from Flutter to S3 using pre-signed URLs.
5. Keep AI processing asynchronous.
6. Use SQS for durable processing and retries.
7. Keep the initial outfit model simple.
8. Do not make the MVP dependent on AI.
9. Use controlled clothing categories.
10. Define infrastructure using AWS CDK.
11. Design DynamoDB around explicit access patterns.
12. Add EventBridge only when event fan-out/routing genuinely requires it.
13. Treat the virtual dressing room as a later domain rather than mixing it into the initial wardrobe CRUD model.

---

## 36. Next Backend Design Work

The next useful backend design step is to formalise the contract in more detail:

- Exact DynamoDB PK/SK schema
- Required GSIs
- Exact API request models
- Exact API response models
- Validation rules
- Pagination approach
- Firebase JWT validation mechanism
- Lambda authorizer implementation
- S3 bucket policies
- Pre-signed upload restrictions
- SQS visibility timeout and retry policy
- Dead-letter queue configuration
- CDK project structure
- Development, staging, and production environments
- API versioning strategy

Once those are defined, the Flutter application can be developed against a stable backend contract.
