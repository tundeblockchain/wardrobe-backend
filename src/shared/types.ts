export const CLOTHING_CATEGORIES = [
  'TOP',
  'BOTTOM',
  'DRESS',
  'OUTERWEAR',
  'SHOES',
  'ACCESSORY',
  'BAG',
] as const;

export type ClothingCategory = (typeof CLOTHING_CATEGORIES)[number];

/** Controlled garment subcategories used by AI classification (WARDROBE-19). */
export const CLOTHING_SUBCATEGORIES = [
  'TSHIRT',
  'SHIRT',
  'BLOUSE',
  'POLO',
  'SWEATER',
  'HOODIE',
  'JEANS',
  'TROUSERS',
  'SHORTS',
  'SKIRT',
  'DRESS',
  'JUMPSUIT',
  'ROMPER',
  'JACKET',
  'COAT',
  'BLAZER',
  'SNEAKERS',
  'BOOTS',
  'HEELS',
  'SANDALS',
  'FLATS',
  'HAT',
  'BELT',
  'SCARF',
  'JEWELRY',
  'SUNGLASSES',
  'WATCH',
  'HANDBAG',
  'BACKPACK',
  'TOTE',
  'CLUTCH',
  'CROSSBODY',
] as const;

export type ClothingSubcategory = (typeof CLOTHING_SUBCATEGORIES)[number];

/** WARDROBE-306 — clothing items and wishes hold at most this many photos. */
export const MAX_REFERENCE_PHOTOS = 5;

/** Ordered reference photo on item / wish DTOs. Cover is `images[0]`. */
export interface ReferencePhoto {
  key: string;
  url?: string;
}

export const SUBCATEGORIES_BY_CATEGORY: Record<
  ClothingCategory,
  readonly ClothingSubcategory[]
> = {
  TOP: ['TSHIRT', 'SHIRT', 'BLOUSE', 'POLO', 'SWEATER', 'HOODIE'],
  BOTTOM: ['JEANS', 'TROUSERS', 'SHORTS', 'SKIRT'],
  DRESS: ['DRESS', 'JUMPSUIT', 'ROMPER'],
  OUTERWEAR: ['JACKET', 'COAT', 'BLAZER'],
  SHOES: ['SNEAKERS', 'BOOTS', 'HEELS', 'SANDALS', 'FLATS'],
  ACCESSORY: ['HAT', 'BELT', 'SCARF', 'JEWELRY', 'SUNGLASSES', 'WATCH'],
  BAG: ['HANDBAG', 'BACKPACK', 'TOTE', 'CLUTCH', 'CROSSBODY'],
};

/** Controlled colour tokens used by AI colour detection (WARDROBE-20). */
export const CLOTHING_COLOURS = [
  'BLACK',
  'WHITE',
  'GREY',
  'RED',
  'BLUE',
  'GREEN',
  'YELLOW',
  'ORANGE',
  'PINK',
  'PURPLE',
  'BROWN',
  'BEIGE',
  'NAVY',
  'CREAM',
  'GOLD',
  'SILVER',
  'BURGUNDY',
  'KHAKI',
  'TEAL',
  'OLIVE',
  'MULTICOLOUR',
] as const;

export type ClothingColour = (typeof CLOTHING_COLOURS)[number];

/** AI-only fields. Never overwrite user-set category / subcategory / colours. */
export interface GarmentAiMetadata {
  detectedCategory?: ClothingCategory;
  detectedSubcategory?: ClothingSubcategory;
  detectedColours?: ClothingColour[];
  backgroundRemoved?: boolean;
  processedImageKey?: string;
}

export type ProcessingStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';

/**
 * Must match the clothing-item processing queue `maxReceiveCount` in
 * `lib/wardrobe-stack.ts`. After this many receives, Dynamo is marked
 * `FAILED` (WARDROBE-59) so Flutter is never stuck on `PROCESSING`.
 */
export const ITEM_PROCESSING_MAX_RECEIVE_COUNT = 3;

export const PROCESS_WARDROBE_ITEM_JOB = 'PROCESS_WARDROBE_ITEM' as const;

/** Full classify / colour / bg-removal pipeline (create + reprocess). */
export const PROCESS_WARDROBE_ITEM_FULL = 'FULL' as const;
/** Photo replace (WARDROBE-153) — background removal only, never classify/colour. */
export const PROCESS_WARDROBE_ITEM_BACKGROUND_REMOVAL_ONLY =
  'BACKGROUND_REMOVAL_ONLY' as const;
export const PROCESS_WARDROBE_ITEM_MODES = [
  PROCESS_WARDROBE_ITEM_FULL,
  PROCESS_WARDROBE_ITEM_BACKGROUND_REMOVAL_ONLY,
] as const;
export type ProcessWardrobeItemMode = (typeof PROCESS_WARDROBE_ITEM_MODES)[number];

export interface ProcessWardrobeItemJob {
  jobType: typeof PROCESS_WARDROBE_ITEM_JOB;
  userId: string;
  wardrobeId: string;
  itemId: string;
  originalImageKey: string;
  /**
   * Optional pipeline subset. Omitted / `FULL` runs bg-removal + classify +
   * colour. `BACKGROUND_REMOVAL_ONLY` is used when replacing an item photo
   * so existing name / category / colour metadata is left alone.
   */
  mode?: ProcessWardrobeItemMode;
}

/** Phase-3 AI profile types (WARDROBE-43). Flutter try-on picker uses these. */
export const AI_PROFILE_TYPES = ['PERSONAL', 'GENERIC_MODEL'] as const;
export type AiProfileType = (typeof AI_PROFILE_TYPES)[number];

/** Same status machine as clothing-item processing — no inference in this ticket. */
export const AI_PROFILE_STATUSES = [
  'PENDING',
  'PROCESSING',
  'READY',
  'FAILED',
] as const;
export type AiProfileStatus = (typeof AI_PROFILE_STATUSES)[number];

/**
 * Optional body / context for Gemini try-on (WARDROBE-80 / WARDROBE-82 /
 * WARDROBE-299).
 *
 * Same camelCase names in Dynamo, the Flutter DTO, and the try-on prompt.
 * Units are encoded in the field names (cm / kg / years). Soft-omit empty
 * values — none of these are required.
 *
 * `braSize` is free-form (e.g. `34B`, `32C`) — no stronger existing
 * convention (`cupSize` / `bra_size`) was found.
 *
 * WARDROBE-299 adds optional `waistCm`, `clothingSizeRange`,
 * `measurementsCm`, `bodyShape`, and `heightCategory`. All are additive.
 * `clothingSize` stays a free-form string for older clients.
 */
export const AI_PROFILE_BODY_FIELD_NAMES = [
  'heightCm',
  'weightKg',
  'bustCm',
  'waistCm',
  'hipsCm',
  'clothingSize',
  'clothingSizeRange',
  'braSize',
  'ageYears',
  'bodyType',
  'gender',
  'bodyShape',
  'heightCategory',
  'measurementsCm',
] as const;

export type AiProfileBodyFieldName = (typeof AI_PROFILE_BODY_FIELD_NAMES)[number];

/** Numeric min/max for one clothing-size region (WARDROBE-299). */
export interface ClothingSizeBounds {
  min: number;
  max: number;
}

/** UK / US / EU numeric clothing-size range (WARDROBE-299). */
export interface ClothingSizeRange {
  uk?: ClothingSizeBounds;
  us?: ClothingSizeBounds;
  eu?: ClothingSizeBounds;
}

/** Bust / waist / hips in centimetres (WARDROBE-299). */
export interface BodyMeasurementsCm {
  bust?: number;
  waist?: number;
  hips?: number;
}

export interface AiProfileBodyContext {
  heightCm?: number;
  weightKg?: number;
  bustCm?: number;
  waistCm?: number;
  hipsCm?: number;
  clothingSize?: string;
  clothingSizeRange?: ClothingSizeRange;
  braSize?: string;
  ageYears?: number;
  bodyType?: string;
  gender?: string;
  bodyShape?: string;
  heightCategory?: string;
  measurementsCm?: BodyMeasurementsCm;
}

/**
 * Flutter Virtual Profile DTO. Never expose Dynamo `PK` / `SK` / `GSI1*`.
 *
 * `referenceImages` may be empty on create; WARDROBE-44 attaches uploads.
 * `label` is the optional display name. Seeded GENERIC_MODEL rows set it
 * for the picker (WARDROBE-45). PERSONAL create/PATCH persist it
 * (WARDROBE-158). Soft-omitted when empty.
 * `notes` is PERSONAL-only free-text (WARDROBE-158). Soft-omitted when empty.
 * `frontImageUrl` / `referenceImageUrls` are short-lived presigned GETs
 * (WARDROBE-73 / WARDROBE-79) — never persisted in Dynamo. Flutter
 * WARDROBE-71 reads `frontImageUrl`. PERSONAL rows coerce Dynamo Set /
 * `{ objectKey }` reference shapes onto the same field.
 * Optional body/context fields (WARDROBE-80 / WARDROBE-82 / WARDROBE-299)
 * use the same names in Dynamo and the try-on prompt. Flutter WARDROBE-81
 * / WARDROBE-83 should adopt these. New WARDROBE-299 fields are optional
 * and additive so older pickers can ignore them.
 *
 * `mainImageKey` (WARDROBE-157) is PERSONAL-only. Soft-omitted when empty.
 * When set it is always a member of `referenceImages`. `frontImageUrl` is
 * the signed GET of that key (compat with WARDROBE-71). GENERIC_MODEL rows
 * keep frontal seeding (`front.*` else first) and never persist this field.
 */
export interface AiProfile extends AiProfileBodyContext {
  aiProfileId: string;
  type: AiProfileType;
  referenceImages: string[];
  status: AiProfileStatus;
  createdAt: string;
  updatedAt: string;
  /** Optional display name. Soft-omitted when empty. */
  label?: string;
  /** Optional PERSONAL free-text. Soft-omitted when empty. */
  notes?: string;
  /**
   * Explicit main reference object key (PERSONAL). Soft-omitted when empty.
   * Always one of `referenceImages` when present.
   */
  mainImageKey?: string;
  /**
   * Presigned GET for the main / frontal reference key. Present when that
   * key exists and presign succeeds. Soft-omitted on presign failure.
   * PERSONAL: signed GET of `mainImageKey` (or the frontal fallback before
   * backfill). GENERIC_MODEL: signed GET of the seeded frontal key.
   */
  frontImageUrl?: string;
  /**
   * Presigned GETs for additional (non-main / non-frontal) `referenceImages`
   * keys. Map of objectKey → URL. Omitted when there are no extra angles or
   * those presigns fail.
   */
  referenceImageUrls?: Record<string, string>;
}

/** Flutter `AiProfileListResponse` for list / models picker. */
export interface AiProfileList {
  aiProfiles: AiProfile[];
}

/**
 * WARDROBE-44 hook — enqueue after reference-image attach when a worker exists.
 * This ticket documents the job shape only; it is not sent to SQS.
 */
export const PROCESS_AI_PROFILE_JOB = 'PROCESS_AI_PROFILE' as const;

export interface ProcessAiProfileJob {
  jobType: typeof PROCESS_AI_PROFILE_JOB;
  userId: string;
  aiProfileId: string;
}

/** WARDROBE-47 — async outfit try-on / render job. */
export const RENDER_OUTFIT_JOB = 'RENDER_OUTFIT' as const;

export interface RenderOutfitJob {
  jobType: typeof RENDER_OUTFIT_JOB;
  userId: string;
  wardrobeId: string;
  outfitId: string;
  aiProfileId: string;
  /**
   * Per-request id (WARDROBE-85). Present on new POSTs so a second try-on
   * with the same profile appends history. Optional on in-flight legacy jobs.
   */
  renderId?: string;
}

/** WARDROBE-150 — async item Virtual Try On / render job. */
export const RENDER_ITEM_JOB = 'RENDER_ITEM' as const;

export interface RenderItemJob {
  jobType: typeof RENDER_ITEM_JOB;
  userId: string;
  wardrobeId: string;
  itemId: string;
  aiProfileId: string;
  /**
   * Per-request id. Present on new POSTs so a second try-on with the
   * same profile appends history. Optional on in-flight legacy jobs.
   */
  renderId?: string;
}

/** WARDROBE-273 — owner subscription email (inline Resend from webhooks). */
export const OWNER_NOTIFY_JOB = 'OWNER_NOTIFY' as const;

/** WARDROBE-253 — async wish Virtual Try On / render job. */
export const RENDER_WISH_JOB = 'RENDER_WISH' as const;

export interface RenderWishJob {
  jobType: typeof RENDER_WISH_JOB;
  userId: string;
  wishId: string;
  aiProfileId: string;
  renderId?: string;
}

/**
 * Terminal statuses written to the in-app job-done inbox (WARDROBE-114).
 * PENDING / PROCESSING never create events — Flutter still polls those.
 */
export const JOB_EVENT_STATUSES = ['READY', 'FAILED'] as const;
export type JobEventStatus = (typeof JOB_EVENT_STATUSES)[number];

/**
 * Async job types that emit a durable inbox event when they finish.
 * Values match existing SQS `jobType` fields. `PROCESS_AI_PROFILE` is not
 * enqueued today and does not emit events.
 */
export const JOB_EVENT_JOB_TYPES = [
  PROCESS_WARDROBE_ITEM_JOB,
  RENDER_OUTFIT_JOB,
  RENDER_ITEM_JOB,
  RENDER_WISH_JOB,
] as const;
export type JobEventJobType = (typeof JOB_EVENT_JOB_TYPES)[number];

export const DEFAULT_JOB_EVENT_LIMIT = 20;
export const MAX_JOB_EVENT_LIMIT = 50;
/** Inbox rows expire after 30 days via the table `ttl` attribute. */
export const JOB_EVENT_TTL_SECONDS = 30 * 24 * 60 * 60;

export const DEVICE_PLATFORMS = ['IOS', 'ANDROID'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * Flutter `JobEvent` (WARDROBE-114 / Flutter WARDROBE-115).
 * Deep-link with `wardrobeId` + `itemId` or `outfitId` / `renderId`
 * plus `jobType` + `status`. Item try-on uses `RENDER_ITEM` + `itemId`.
 * Wish try-on (WARDROBE-253) uses `RENDER_WISH` + `wishId` and omits
 * `wardrobeId`. Never expose Dynamo `PK` / `SK` or FCM tokens.
 */
export interface JobEvent {
  eventId: string;
  jobType: JobEventJobType;
  status: JobEventStatus;
  wardrobeId?: string;
  itemId?: string;
  outfitId?: string;
  wishId?: string;
  renderId?: string;
  aiProfileId?: string;
  /** Present on `FAILED`. Soft-omitted on `READY`. */
  error?: string;
  createdAt: string;
  /** Present after ack. Soft-omitted while unread. */
  acknowledgedAt?: string;
}

/** `GET /me/events` — newest first. */
export interface JobEventList {
  events: JobEvent[];
  unreadCount: number;
}

/** `POST /me/events/ack` */
export interface JobEventAckRequest {
  eventIds: string[];
}

export interface JobEventAckResponse {
  events: JobEvent[];
}

/**
 * Flutter device registration (WARDROBE-114). Token is write-only —
 * list/get never return it.
 */
export interface Device {
  deviceId: string;
  platform: DevicePlatform;
  updatedAt: string;
}

export interface Wardrobe {
  wardrobeId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Short-lived presigned GET for the wardrobe cover (WARDROBE-178).
   * Present only on `GET /wardrobes`. Soft-omitted when the wardrobe has
   * no own image and no clothing-item photo. Never persist; never expose
   * the S3 key.
   */
  coverImageUrl?: string;
}

/**
 * Flutter `ClothingItem`. S3 keys stay on `image.*`.
 * `originalImageUrl` / `processedImageUrl` are short-lived presigned GETs
 * (WARDROBE-54) — never persisted in Dynamo.
 *
 * `acquiredAt` is an optional calendar date `YYYY-MM-DD` (WARDROBE-92).
 * Soft-omitted when unset. Flutter WARDROBE-93 should use this name.
 */
export interface ClothingItem {
  itemId: string;
  wardrobeId: string;
  name: string;
  category: ClothingCategory;
  subcategory?: string;
  colours?: string[];
  brand?: string;
  /**
   * Optional purchased / acquired calendar date (`YYYY-MM-DD`).
   * Present only when stored. Never `null`.
   */
  acquiredAt?: string;
  image?: {
    originalKey: string;
    processedKey?: string;
  };
  /** Presigned GET for `image.originalKey`. Present whenever that key exists. */
  originalImageUrl?: string;
  /** Presigned GET for `image.processedKey`. Present when a processed object exists. */
  processedImageUrl?: string;
  /**
   * WARDROBE-306 — ordered reference photos, cover first. Soft-omitted when
   * the row has no stored extra photos; clients treat a missing `images` as
   * `[cover]`. `image` / `originalImageUrl` / `processedImageUrl` stay as-is.
   */
  images?: ReferencePhoto[];
  processingStatus: ProcessingStatus;
  /**
   * Present on `FAILED` (WARDROBE-59). Short worker reason for Flutter.
   * Omitted on PENDING / PROCESSING / READY.
   */
  processingError?: string;
  /**
   * Current Virtual Try On (WARDROBE-150). Same fields as outfit `render`.
   * Soft-omitted when no try-on has been requested. WARDROBE-149 deletes
   * stored photos by `imageKey`.
   */
  render?: OutfitRender;
  /**
   * Successful item try-ons, newest first. Soft-omitted when empty.
   * Same entry shape as outfit history (`imageKey`, `createdAt`, `aiProfileId`).
   */
  renderHistory?: OutfitRenderHistoryEntry[];
  /**
   * Presigned GET URLs for successful item try-ons, newest first.
   * Soft-omitted when empty (no history or every presign failed).
   */
  renderImageUrls?: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Flutter `ItemListResponse` for `GET /wardrobes/{wardrobeId}/items`.
 *
 * Pagination can later add an opaque `nextCursor` string here.
 * Do not expose DynamoDB `LastEvaluatedKey`.
 */
export interface ClothingItemList {
  items: ClothingItem[];
}

export type OutfitSlot = ClothingCategory;

export interface OutfitItem {
  itemId: string;
  slot: OutfitSlot;
}

/** Same status machine as clothing-item processing (WARDROBE-47). */
export const RENDER_STATUSES = [
  'PENDING',
  'PROCESSING',
  'READY',
  'FAILED',
] as const;
export type RenderStatus = (typeof RENDER_STATUSES)[number];

/**
 * Flutter `OutfitRender` on the outfit (architecture §24 / WARDROBE-47).
 * `imageUrl` is a short-lived presigned GET — never persisted in Dynamo.
 * WARDROBE-85 keeps these fields as the current / latest try-on.
 */
export interface OutfitRender {
  status: RenderStatus;
  aiProfileId: string;
  imageKey?: string;
  imageUrl?: string;
  error?: string;
}

/**
 * One successful try-on in append-only history (WARDROBE-85).
 * Stored in Dynamo without `imageUrl`. List/get add a presigned GET
 * and soft-omit that field when presign fails.
 */
export interface OutfitRenderHistoryEntry {
  imageKey: string;
  createdAt: string;
  aiProfileId: string;
  imageUrl?: string;
}

export interface Outfit {
  outfitId: string;
  wardrobeId: string;
  name: string;
  items: OutfitItem[];
  render?: OutfitRender;
  /**
   * Successful try-ons, newest first (WARDROBE-85 / Flutter WARDROBE-84).
   * Includes the latest READY image. Soft-omitted when empty.
   * DELETE .../renders removes one entry by `imageKey` (WARDROBE-149).
   */
  renderHistory?: OutfitRenderHistoryEntry[];
  /**
   * Presigned GET URLs for successful try-ons, newest first.
   * `[0]` is the latest when that presign succeeded.
   * Soft-omitted when empty (no history or every presign failed).
   */
  renderImageUrls?: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * One date-only “worn on” log entry (WARDROBE-120 / Flutter WARDROBE-121).
 * `wornOn` is a calendar date `YYYY-MM-DD`, not a datetime.
 * Soft-omit unused optionals — never send JSON `null`.
 */
export interface OutfitWornOn {
  outfitId: string;
  wardrobeId: string;
  wornOn: string;
  createdAt: string;
}

/** Flutter list / calendar payload for worn-on dates. */
export interface OutfitWornOnList {
  entries: OutfitWornOn[];
}

/** Suggested outfit. Flutter Outfit item shape (`itemId` + `slot`) without persist. */
export interface OutfitRecommendation {
  name?: string;
  items: OutfitItem[];
}

export interface OutfitRecommendationsResponse {
  recommendations: OutfitRecommendation[];
}

/**
 * Flutter shopping-link card (WARDROBE-96 / WARDROBE-95).
 * Soft-omit unset optional fields — never send `null`.
 */
export interface ShoppingLink {
  title: string;
  url: string;
  merchant?: string;
  price?: string;
  currency?: string;
  imageUrl?: string;
}

export interface ShoppingLinksWarning {
  code: 'SHOPPING_UPSTREAM_UNAVAILABLE';
  message: string;
}

/** One clothing item’s related shopping section (item detail or Home row). */
export interface ShoppingLinksItemResult {
  itemId: string;
  wardrobeId: string;
  keywords: string[];
  cached: boolean;
  links: ShoppingLink[];
  warning?: ShoppingLinksWarning;
}

/** `GET /wardrobes/{wardrobeId}/items/{itemId}/shopping-links` */
export type ItemShoppingLinksResponse = ShoppingLinksItemResult;

/**
 * `GET /wishlist/{wishId}/shopping-links` (WARDROBE-302).
 * Same JSON object as {@link ItemShoppingLinksResponse} so Flutter
 * WARDROBE-303 reuses the item parser. `itemId` is the `wishId`.
 * `wardrobeId` is `""` — a wish does not belong to a wardrobe.
 */
export type WishShoppingLinksResponse = ItemShoppingLinksResponse;

/** `GET /shopping-links` — mixed recent items across the caller’s wardrobes. */
export interface HomeShoppingLinksResponse {
  items: ShoppingLinksItemResult[];
}

export const SHOPPING_UPSTREAM_WARNING_CODE =
  'SHOPPING_UPSTREAM_UNAVAILABLE' as const;

export const SHOPPING_LINKS_CACHE_TTL_SECONDS = 24 * 60 * 60;

export const DEFAULT_SHOPPING_HOME_LIMIT = 5;
export const MAX_SHOPPING_HOME_LIMIT = 10;
export const DEFAULT_SHOPPING_LINKS_PER_ITEM = 8;
export const MAX_SHOPPING_LINKS_PER_ITEM = 12;

/**
 * Result of DELETE /me/content (WARDROBE-36). DELETE /me (WARDROBE-154)
 * returns {@link AccountDeleteResult} instead and deletes the Firebase Auth
 * user server-side after this wipe succeeds.
 *
 * Firebase Auth is never deleted on content wipe. Flutter may keep the session.
 */
export interface UserWipeResult {
  keepAccount: boolean;
  deletedWardrobes: number;
  deletedItems: number;
  deletedOutfits: number;
  deletedAiProfiles: number;
  deletedS3Objects: number;
  s3Failures: number;
}

/**
 * Store-cancel outcome on DELETE /me (WARDROBE-103 / Flutter WARDROBE-102).
 * Soft-omit unset optional fields; never send JSON `null`.
 */
export const SUBSCRIPTION_CANCEL_STATUSES = [
  'NONE',
  'CANCELED',
  'CANCEL_AT_PERIOD_END',
  'CANCEL_FAILED',
] as const;
export type SubscriptionCancelStatus =
  (typeof SUBSCRIPTION_CANCEL_STATUSES)[number];

export const SUBSCRIPTION_CANCEL_MODES = ['IMMEDIATE', 'PERIOD_END'] as const;
export type SubscriptionCancelMode = (typeof SUBSCRIPTION_CANCEL_MODES)[number];

export interface SubscriptionCancelResult {
  status: SubscriptionCancelStatus;
  cancelMode?: SubscriptionCancelMode;
  store?: EntitlementStore;
  expiresAt?: string;
  /** Present when Flutter should open App Store / Play subscription settings. */
  retryInStore?: boolean;
}

/**
 * Result of DELETE /me (WARDROBE-154). Returned only after AWS data,
 * server entitlement, and the Firebase Auth user are gone.
 */
export interface AccountDeleteResult {
  deleted: true;
}

/**
 * Subscription tier (WARDROBE-91). Flutter WARDROBE-90 uses the same enum.
 * Missing / expired / unknown store rows resolve to FREE.
 */
export const SUBSCRIPTION_TIERS = ['FREE', 'BASIC', 'PREMIUM'] as const;
export type SubscriptionTier = (typeof SUBSCRIPTION_TIERS)[number];

export const ENTITLEMENT_STATUSES = [
  'NONE',
  'ACTIVE',
  'CANCELED',
  'BILLING_ISSUE',
  'PAUSED',
  'EXPIRED',
] as const;
export type EntitlementStatus = (typeof ENTITLEMENT_STATUSES)[number];

export const ENTITLEMENT_STORES = [
  'APP_STORE',
  'PLAY_STORE',
  'STRIPE',
  'UNKNOWN',
  'COMP',
] as const;
export type EntitlementStore = (typeof ENTITLEMENT_STORES)[number];

export const ENTITLEMENT_PERIODS = ['MONTHLY', 'YEARLY', 'UNKNOWN'] as const;
export type EntitlementPeriod = (typeof ENTITLEMENT_PERIODS)[number];

/** Free catalog caps. Basic and Premium are unlimited (`limits: null`). */
export const FREE_CATALOG_LIMITS = {
  wardrobes: 1,
  items: 5,
  outfits: 5,
} as const;

export interface EntitlementLimits {
  wardrobes: number;
  items: number;
  outfits: number;
}

export interface EntitlementUsage {
  wardrobes: number;
  items: number;
  outfits: number;
}

export interface EntitlementFeatures {
  /** True on Basic and Premium (unlimited wardrobes / items / outfits). */
  unlimitedCatalog: boolean;
  /** Virtual Try On — outfit and item render. Premium only. */
  aiTryOn: boolean;
  /**
   * Classify, colour, bg-removal enqueue, and PERSONAL Virtual Profiles.
   * Premium only. Outfit suggestions are paid-tier (Basic + Premium) and
   * are gated by `assertPaidOutfitSuggestions`, not this flag.
   */
  otherAi: boolean;
}

/**
 * Flutter `Entitlement` DTO for `GET /me` (WARDROBE-91 / WARDROBE-90).
 * Never includes Dynamo `PK` / `SK` / internal event ids.
 */
export interface Entitlement {
  userId: string;
  tier: SubscriptionTier;
  status: EntitlementStatus;
  features: EntitlementFeatures;
  /**
   * Catalog caps. `null` means unlimited (Basic / Premium).
   * Free: 1 wardrobe, 5 items, 5 outfits.
   */
  limits: EntitlementLimits | null;
  usage: EntitlementUsage;
  /**
   * Store product identifier when known. Hooks only — App Store / Play
   * IDs are operator-configured in Secrets Manager, never hardcoded.
   */
  productId?: string;
  store?: EntitlementStore;
  period?: EntitlementPeriod;
  /** ISO 8601. Present when Superwall sent `expirationAt`. */
  expiresAt?: string;
  updatedAt: string;
  /**
   * Additive paid-tier status (WARDROBE-188 / WARDROBE-291). `null` when
   * the effective plan is Free. Does not replace `tier` / `store` /
   * `expiresAt`. Comp grants use `source: "comp"` (no `expiresAt`).
   */
  paidTier: PaidTierStatus | null;
  /**
   * App tracking consent (WARDROBE-252). `GET /me` always includes this
   * boolean. Missing PROFILE / flag is returned as `false` (no consent).
   */
  trackingConsent: boolean;
}

/** Lowercase paid plan on `GET /me` `paidTier` (WARDROBE-188). */
export const PAID_TIERS = ['basic', 'premium'] as const;
export type PaidTier = (typeof PAID_TIERS)[number];

/** Billing source on `GET /me` `paidTier.source` (WARDROBE-188 / WARDROBE-291). */
export const PAID_TIER_SOURCES = ['ios', 'android', 'stripe', 'comp'] as const;
export type PaidTierSource = (typeof PAID_TIER_SOURCES)[number];

export interface PaidTierStatus {
  tier: PaidTier;
  source?: PaidTierSource;
  /** ISO 8601. Reuses the stored entitlement `expiresAt`. Soft-omitted when unknown. */
  expiresAt?: string;
}

export const SHARE_RESOURCE_TYPES = ['ITEM', 'OUTFIT'] as const;
export type ShareResourceType = (typeof SHARE_RESOURCE_TYPES)[number];

/** Default share-link lifetime (WARDROBE-126). Dynamo `ttl` matches `expiresAt`. */
export const SHARE_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Owner create / revoke DTO (WARDROBE-126 / Flutter WARDROBE-128 /
 * Frontend WARDROBE-127). Never includes `userId` or Dynamo keys.
 * Soft-omit unused `itemId` / `outfitId` — never JSON `null`.
 *
 * `sharePath` is a **relative path only** (`/share/{token}`). This backend
 * never invents or hardcodes an absolute public URL. Flutter WARDROBE-128
 * and Frontend WARDROBE-127 compose:
 * `{landing-site base from their env}{sharePath}`.
 */
export interface Share {
  token: string;
  resourceType: ShareResourceType;
  wardrobeId: string;
  itemId?: string;
  outfitId?: string;
  /**
   * Relative path only, e.g. `/share/shr_…`.
   * Never an absolute URL. Clients prepend their landing-site base.
   */
  sharePath: string;
  expiresAt: string;
  createdAt: string;
}

/**
 * Public preview (no auth). Never includes firebase uid, wardrobe lists,
 * other items, or private profile fields.
 */
export interface SharePreview {
  resourceType: ShareResourceType;
  title: string;
  /** Short-lived presigned GET. Soft-omitted when no image or presign fails. */
  imageUrl?: string;
  expiresAt: string;
}

/**
 * Per-user wish-list item (WARDROBE-244). Own entity — never an ITEM with
 * an owned flag. Keyed `USER#{uid} / WISH#{wishId}`. Does not count toward
 * wardrobe item / outfit / AI / plan caps.
 */
export const WISHLIST_MAX_ITEMS = 500;
export const DEFAULT_WISH_LIST_LIMIT = 20;
export const MAX_WISH_LIST_LIMIT = 50;
export const WISH_NAME_MAX = 100;
export const WISH_NOTES_MAX = 1000;
export const WISH_LINK_MAX = 2048;

/** Display-only price. No conversion, no alerts. */
export interface WishPrice {
  amount: number;
  currency: string;
}

/**
 * Flutter / web Wish DTO. Never expose Dynamo `PK` / `SK`.
 * `originalImageUrl` is a short-lived presigned GET — never persisted.
 */
export interface Wish {
  wishId: string;
  name: string;
  category?: ClothingCategory;
  subcategory?: ClothingSubcategory;
  image?: {
    originalKey: string;
  };
  originalImageUrl?: string;
  /**
   * WARDROBE-306 — ordered reference photos, cover first. Soft-omitted when
   * the row has no stored extra photos; clients treat a missing `images` as
   * `[cover]`.
   */
  images?: ReferencePhoto[];
  link?: string;
  price?: WishPrice;
  notes?: string;
  /**
   * Current Virtual Try On (WARDROBE-253). Same fields as item `render`.
   * Soft-omitted when no try-on has been requested.
   */
  render?: OutfitRender;
  /**
   * Successful wish try-ons, newest first. Soft-omitted when empty.
   * Same entry shape as item / outfit history.
   */
  renderHistory?: OutfitRenderHistoryEntry[];
  /**
   * Presigned GET URLs for successful wish try-ons, newest first.
   * Soft-omitted when empty.
   */
  renderImageUrls?: string[];
  createdAt: string;
  updatedAt: string;
}

/** `GET /wishlist` — newest first. Opaque `nextCursor` when more remain. */
export interface WishList {
  wishes: Wish[];
  nextCursor?: string;
}

export type EntityType =
  | 'PROFILE'
  | 'WARDROBE'
  | 'ITEM'
  | 'OUTFIT'
  | 'WORN_ON'
  | 'AIPROFILE'
  | 'ENTITLEMENT'
  | 'ENTITLEMENT_TXN'
  | 'SHOPPING_CACHE'
  | 'JOB_EVENT'
  | 'DEVICE'
  | 'SHARE'
  | 'RATE_LIMIT'
  | 'ACCOUNT_DELETION'
  | 'STRIPE_EVENT'
  | 'STRIPE_CUSTOMER'
  | 'WISH';

export interface DynamoItem {
  PK: string;
  SK: string;
  entityType: EntityType;
  userId: string;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}
