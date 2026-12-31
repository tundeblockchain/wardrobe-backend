import { Errors } from './errors';
import {
  aiProfileReferencePrefix,
  itemRenderObjectKey,
  itemRenderPrefix,
  outfitRenderPrefix,
  wishRenderPrefix,
} from './s3';
import {
  AI_PROFILE_TYPES,
  AiProfileBodyContext,
  AiProfileBodyFieldName,
  BodyMeasurementsCm,
  ClothingSizeBounds,
  ClothingSizeRange,
  AiProfileType,
  CLOTHING_CATEGORIES,
  CLOTHING_COLOURS,
  CLOTHING_SUBCATEGORIES,
  ClothingCategory,
  ClothingColour,
  ClothingSubcategory,
  MAX_REFERENCE_PHOTOS,
  OutfitItem,
  OutfitSlot,
  WishPrice,
  WISH_LINK_MAX,
} from './types';

export function requireNonEmptyString(
  value: unknown,
  field: string,
  maxLength = 100,
): string {
  if (typeof value !== 'string') {
    throw Errors.validation(`${field} must be a string.`);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw Errors.validation(`${field} is required.`);
  }
  if (trimmed.length > maxLength) {
    throw Errors.validation(`${field} must be ${maxLength} characters or fewer.`);
  }

  return trimmed;
}

export function optionalNonEmptyString(
  value: unknown,
  field: string,
  maxLength = 100,
): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireNonEmptyString(value, field, maxLength);
}

export function requireCategory(value: unknown): ClothingCategory {
  return requireControlledSlot(value, 'category');
}

/** Missing / null / blank omitted; present values must be a controlled category. */
export function optionalCategory(value: unknown): ClothingCategory | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireCategory(value);
}

/** Missing / null / blank omitted; present values must be a controlled subcategory. */
export function optionalSubcategory(
  value: unknown,
): ClothingSubcategory | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireSubcategory(value);
}

/**
 * https:// only. Rejects http, javascript:, data:, protocol-relative, and
 * unparseable strings. Credentials in the URL are rejected.
 */
export function requireHttpsUrl(
  value: unknown,
  field: string,
  maxLength = WISH_LINK_MAX,
): string {
  const raw = requireNonEmptyString(value, field, maxLength);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw Errors.validation(`${field} must be an https URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw Errors.validation(`${field} must be an https URL.`);
  }
  if (parsed.username || parsed.password) {
    throw Errors.validation(`${field} must be an https URL.`);
  }
  if (!parsed.hostname) {
    throw Errors.validation(`${field} must be an https URL.`);
  }
  return raw;
}

export function optionalHttpsUrl(
  value: unknown,
  field: string,
  maxLength = WISH_LINK_MAX,
): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireHttpsUrl(value, field, maxLength);
}

const ISO_CURRENCY = /^[A-Za-z]{3}$/;
const WISH_PRICE_MAX = 1_000_000_000;

/**
 * Display-only `{ amount, currency }`. Amount is a finite number ≥ 0.
 * Currency is a 3-letter ISO code (stored uppercase). No conversion.
 */
export function requireWishPrice(value: unknown, field = 'price'): WishPrice {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw Errors.validation(`${field} must be an object.`);
  }
  const raw = value as { amount?: unknown; currency?: unknown };
  if (!('amount' in raw) || raw.amount === undefined || raw.amount === null) {
    throw Errors.validation(`${field}.amount is required.`);
  }
  const amount = optionalFiniteNumber(
    raw.amount,
    `${field}.amount`,
    0,
    WISH_PRICE_MAX,
  );
  if (amount === undefined) {
    throw Errors.validation(`${field}.amount is required.`);
  }
  const currency = requireNonEmptyString(raw.currency, `${field}.currency`, 3);
  if (!ISO_CURRENCY.test(currency)) {
    throw Errors.validation(
      `${field}.currency must be a 3-letter ISO currency code.`,
    );
  }
  return { amount, currency: currency.toUpperCase() };
}

export function optionalWishPrice(
  value: unknown,
  field = 'price',
): WishPrice | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireWishPrice(value, field);
}

export function requireColour(value: unknown): ClothingColour {
  const colour = requireNonEmptyString(value, 'colour', 32);
  if (!(CLOTHING_COLOURS as readonly string[]).includes(colour)) {
    throw Errors.validation(
      `colour must be one of: ${CLOTHING_COLOURS.join(', ')}.`,
    );
  }
  return colour as ClothingColour;
}

export function requireSubcategory(value: unknown): ClothingSubcategory {
  const subcategory = requireNonEmptyString(value, 'subcategory', 32);
  if (!(CLOTHING_SUBCATEGORIES as readonly string[]).includes(subcategory)) {
    throw Errors.validation(
      `subcategory must be one of: ${CLOTHING_SUBCATEGORIES.join(', ')}.`,
    );
  }
  return subcategory as ClothingSubcategory;
}

/** Missing / blank query values are omitted; present values must be non-empty. */
export function optionalQueryString(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireNonEmptyString(value, field, 32);
}

/** Missing / blank query values are omitted. `true`/`1` and `false`/`0` only. */
export function optionalQueryBoolean(
  value: unknown,
  field: string,
): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw Errors.validation(`${field} must be true or false.`);
  }
  const raw = value.trim().toLowerCase();
  if (raw === 'true' || raw === '1') {
    return true;
  }
  if (raw === 'false' || raw === '0') {
    return false;
  }
  throw Errors.validation(`${field} must be true or false.`);
}

/** JSON body boolean. Soft-omit null / blank. */
export function optionalBoolean(
  value: unknown,
  field: string,
): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw Errors.validation(`${field} must be a boolean.`);
  }
  return value;
}

/** Calendar date stored and returned as `YYYY-MM-DD` (WARDROBE-92). */
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }
  return DAYS_IN_MONTH[month] ?? 0;
}

/** True when a stored value is a valid `YYYY-MM-DD` calendar date. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = ISO_DATE_PATTERN.exec(value.trim());
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/**
 * Require a valid Gregorian calendar date as `YYYY-MM-DD`.
 * Datetimes (`2026-09-16T12:00:00.000Z`) are rejected.
 */
export function requireIsoDate(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw Errors.validation(`${field} must be a string.`);
  }

  const trimmed = value.trim();
  if (!isIsoDate(trimmed)) {
    if (!ISO_DATE_PATTERN.test(trimmed)) {
      throw Errors.validation(`${field} must be an ISO date (YYYY-MM-DD).`);
    }
    throw Errors.validation(`${field} must be a valid calendar date (YYYY-MM-DD).`);
  }

  return trimmed;
}

/**
 * Optional calendar date. Missing / null / blank / whitespace are omitted.
 * Present but invalid values are `400 VALIDATION_ERROR`.
 */
export function optionalIsoDate(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return requireIsoDate(value, field);
}

export function requireSlot(value: unknown, field = 'slot'): OutfitSlot {
  return requireControlledSlot(value, field);
}

function requireControlledSlot(
  value: unknown,
  field: string,
): ClothingCategory {
  const slot = requireNonEmptyString(value, field, 32);
  if (!(CLOTHING_CATEGORIES as readonly string[]).includes(slot)) {
    throw Errors.validation(
      `${field} must be one of: ${CLOTHING_CATEGORIES.join(', ')}.`,
    );
  }
  return slot as ClothingCategory;
}

const UNIQUE_SLOTS = new Set<OutfitSlot>(
  CLOTHING_CATEGORIES.filter((slot) => slot !== 'ACCESSORY'),
);

export function requireOutfitItems(value: unknown): OutfitItem[] {
  if (!Array.isArray(value)) {
    throw Errors.validation('items must be an array.');
  }
  if (value.length === 0) {
    throw Errors.validation('items must contain at least one item.');
  }

  const items: OutfitItem[] = [];
  const seenItemIds = new Set<string>();
  const seenUniqueSlots = new Set<OutfitSlot>();

  value.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw Errors.validation(`items[${index}] must be an object.`);
    }

    const raw = entry as { itemId?: unknown; slot?: unknown };
    const itemId = requireNonEmptyString(raw.itemId, `items[${index}].itemId`);
    const slot = requireSlot(raw.slot, `items[${index}].slot`);

    if (seenItemIds.has(itemId)) {
      throw Errors.validation('items must not contain duplicate itemId values.');
    }
    seenItemIds.add(itemId);

    if (UNIQUE_SLOTS.has(slot)) {
      if (seenUniqueSlots.has(slot)) {
        throw Errors.validation(
          `slot ${slot} can only appear once (ACCESSORY may appear multiple times).`,
        );
      }
      seenUniqueSlots.add(slot);
    }

    items.push({ itemId, slot });
  });

  return items;
}

export function optionalStringArray(
  value: unknown,
  field: string,
  maxLength = 40,
): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw Errors.validation(`${field} must be an array of strings.`);
  }

  return value.map((entry, index) =>
    requireNonEmptyString(entry, `${field}[${index}]`, maxLength),
  );
}

export function requireOwnedImageKey(
  value: unknown,
  userId: string,
  field = 'imageKey',
): string {
  const imageKey = requireNonEmptyString(value, field, 1024);

  if (
    imageKey.includes('..') ||
    imageKey.includes('//') ||
    imageKey.startsWith('/') ||
    imageKey.includes('\\') ||
    imageKey.includes('\0')
  ) {
    throw Errors.validation(`${field} is not a valid object key.`);
  }

  const ownedPrefix = `users/${userId}/`;
  if (!imageKey.startsWith(ownedPrefix)) {
    throw Errors.validation(`${field} must belong to the authenticated user.`);
  }

  const remainder = imageKey.slice(ownedPrefix.length);
  if (!remainder || remainder.endsWith('/')) {
    throw Errors.validation(
      `${field} must be under users/{userId}/uploads/ or another owned path.`,
    );
  }

  return imageKey;
}

/**
 * WARDROBE-306 — `PUT .../images` body `{ keys: string[] }`.
 * 1 to 5 owned keys, no duplicates, display order, first is the cover.
 */
export function requireOwnedImageKeys(
  value: unknown,
  userId: string,
  field = 'keys',
): string[] {
  if (!Array.isArray(value)) {
    throw Errors.validation(`${field} must be an array of strings.`);
  }
  if (value.length < 1 || value.length > MAX_REFERENCE_PHOTOS) {
    throw Errors.validation(
      `${field} must contain between 1 and ${MAX_REFERENCE_PHOTOS} entries.`,
    );
  }

  const keys = value.map((entry, index) =>
    requireOwnedImageKey(entry, userId, `${field}[${index}]`),
  );
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      throw Errors.validation(`${field} must not contain duplicates.`);
    }
    seen.add(key);
  }
  return keys;
}

/**
 * Virtual Try On photo keys (WARDROBE-149) must sit under this outfit:
 * `users/{uid}/outfits/{outfitId}/…` (legacy `render.png` or `renders/{id}.png`).
 */
export function requireOwnedOutfitRenderKey(
  value: unknown,
  userId: string,
  outfitId: string,
  field = 'imageKey',
): string {
  const imageKey = requireOwnedImageKey(value, userId, field);
  const prefix = outfitRenderPrefix(userId, outfitId);
  const remainder = imageKey.slice(prefix.length);

  if (
    !imageKey.startsWith(prefix) ||
    !remainder ||
    remainder.endsWith('/')
  ) {
    throw Errors.validation(
      `${field} must be under users/{userId}/outfits/{outfitId}/.`,
    );
  }

  return imageKey;
}

/**
 * Item Virtual Try On keys (WARDROBE-149). Allows
 * `users/{uid}/items/{itemId}/renders/…` and legacy `…/render.png`.
 * Refuses `processed.png` and other clothing-item image keys.
 */
export function requireOwnedItemRenderKey(
  value: unknown,
  userId: string,
  itemId: string,
  field = 'imageKey',
): string {
  const imageKey = requireOwnedImageKey(value, userId, field);
  const rendersPrefix = itemRenderPrefix(userId, itemId);
  const legacyKey = itemRenderObjectKey(userId, itemId);
  const remainder = imageKey.slice(rendersPrefix.length);

  if (imageKey === legacyKey) {
    return imageKey;
  }

  if (
    imageKey.startsWith(rendersPrefix) &&
    remainder &&
    !remainder.endsWith('/')
  ) {
    return imageKey;
  }

  throw Errors.validation(
    `${field} must be under users/{userId}/items/{itemId}/renders/.`,
  );
}

/**
 * Wish Virtual Try On keys (WARDROBE-253). Allows
 * `users/{uid}/wishlist/{wishId}/renders/…`. Refuses the wish upload.
 */
export function requireOwnedWishRenderKey(
  value: unknown,
  userId: string,
  wishId: string,
  field = 'imageKey',
): string {
  const imageKey = requireOwnedImageKey(value, userId, field);
  const rendersPrefix = wishRenderPrefix(userId, wishId);
  const remainder = imageKey.slice(rendersPrefix.length);

  if (
    imageKey.startsWith(rendersPrefix) &&
    remainder &&
    !remainder.endsWith('/')
  ) {
    return imageKey;
  }

  throw Errors.validation(
    `${field} must be under users/{userId}/wishlist/{wishId}/renders/.`,
  );
}

export type TryOnSource = { itemId: string } | { wishId: string };

/**
 * POST /try-on (WARDROBE-253): exactly one of `itemId` or `wishId`.
 * Blank / null counts as omitted.
 */
export function parseTryOnSource(body: {
  itemId?: unknown;
  wishId?: unknown;
}): TryOnSource {
  const itemId = optionalSourceId(body.itemId, 'itemId');
  const wishId = optionalSourceId(body.wishId, 'wishId');
  if ((itemId && wishId) || (!itemId && !wishId)) {
    throw Errors.tryOnSourceInvalid();
  }
  return itemId ? { itemId } : { wishId: wishId! };
}

function optionalSourceId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw Errors.validation(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function requireAiProfileType(
  value: unknown,
  field = 'type',
): AiProfileType {
  const type = requireNonEmptyString(value, field, 32);
  if (!(AI_PROFILE_TYPES as readonly string[]).includes(type)) {
    throw Errors.validation(
      `${field} must be one of: ${AI_PROFILE_TYPES.join(', ')}.`,
    );
  }
  return type as AiProfileType;
}

export function optionalAiProfileType(
  value: unknown,
  field = 'type',
): AiProfileType | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return requireAiProfileType(value, field);
}

/** POST /ai-profiles only creates PERSONAL. GENERIC_MODEL is seeded later. */
export function requireCreatePersonalType(value: unknown): 'PERSONAL' {
  const type = optionalAiProfileType(value) ?? 'PERSONAL';
  if (type !== 'PERSONAL') {
    throw Errors.validation(
      'type must be PERSONAL. GENERIC_MODEL profiles are seeded (WARDROBE-45).',
    );
  }
  return 'PERSONAL';
}

export const MAX_AI_PROFILE_REFERENCE_IMAGES = 10;

/**
 * Optional on create (WARDROBE-43). WARDROBE-44 will attach uploads.
 * Each key must belong to the authenticated user.
 */
export function optionalReferenceImages(
  value: unknown,
  userId: string,
): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw Errors.validation('referenceImages must be an array of strings.');
  }
  if (value.length > MAX_AI_PROFILE_REFERENCE_IMAGES) {
    throw Errors.validation(
      `referenceImages must contain ${MAX_AI_PROFILE_REFERENCE_IMAGES} items or fewer.`,
    );
  }

  return value.map((entry, index) =>
    requireOwnedImageKey(entry, userId, `referenceImages[${index}]`),
  );
}

/**
 * Confirmed reference keys (WARDROBE-44) must sit under this profile's prefix:
 * `users/{uid}/ai-profiles/{aiProfileId}/…`
 */
export function requireOwnedAiProfileReferenceKey(
  value: unknown,
  userId: string,
  aiProfileId: string,
  field = 'objectKey',
): string {
  const imageKey = requireOwnedImageKey(value, userId, field);
  const prefix = aiProfileReferencePrefix(userId, aiProfileId);
  const remainder = imageKey.slice(prefix.length);

  if (
    !imageKey.startsWith(prefix) ||
    !remainder ||
    remainder.endsWith('/') ||
    remainder.includes('/')
  ) {
    throw Errors.validation(
      `${field} must be under users/{userId}/ai-profiles/{aiProfileId}/.`,
    );
  }

  return imageKey;
}

export interface AttachReferenceImagesBody {
  objectKey?: unknown;
  objectKeys?: unknown;
  setAsMain?: unknown;
  replaceMain?: unknown;
  userId?: unknown;
}

/**
 * Accept `objectKey` and/or `objectKeys`. Body `userId` is ignored.
 */
export function requireAttachReferenceImageKeys(
  body: AttachReferenceImagesBody,
  userId: string,
  aiProfileId: string,
): string[] {
  const raw: unknown[] = [];

  if (body.objectKey !== undefined && body.objectKey !== null) {
    raw.push(body.objectKey);
  }

  if (body.objectKeys !== undefined && body.objectKeys !== null) {
    if (!Array.isArray(body.objectKeys)) {
      throw Errors.validation('objectKeys must be an array of strings.');
    }
    raw.push(...body.objectKeys);
  }

  if (raw.length === 0) {
    throw Errors.validation('objectKey or objectKeys is required.');
  }

  const unique: string[] = [];
  const seen = new Set<string>();

  raw.forEach((entry, index) => {
    const key = requireOwnedAiProfileReferenceKey(
      entry,
      userId,
      aiProfileId,
      `objectKeys[${index}]`,
    );
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(key);
    }
  });

  if (unique.length > MAX_AI_PROFILE_REFERENCE_IMAGES) {
    throw Errors.validation(
      `referenceImages must contain ${MAX_AI_PROFILE_REFERENCE_IMAGES} items or fewer.`,
    );
  }

  return unique;
}

export interface SetMainReferenceImageBody {
  objectKey?: unknown;
  userId?: unknown;
}

export interface DeleteReferenceImageBody {
  objectKey?: unknown;
  promoteObjectKey?: unknown;
  userId?: unknown;
}

/**
 * objectKey must already sit on the profile gallery. Used by set-main and
 * delete-one (WARDROBE-157) — no re-upload, no prefix mutation.
 */
export function requireExistingReferenceImageKey(
  value: unknown,
  referenceImages: string[],
  field = 'objectKey',
): string {
  const objectKey = requireNonEmptyString(value, field, 1024);
  if (!referenceImages.includes(objectKey)) {
    throw Errors.validation(`${field} must already be in referenceImages.`);
  }
  return objectKey;
}

export function optionalInteger(
  value: unknown,
  field: string,
): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw Errors.validation(`${field} must be an integer.`);
  }

  return value;
}

export function optionalIntegerInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  const parsed = optionalInteger(value, field);
  if (parsed === undefined) {
    return undefined;
  }
  if (parsed < min || parsed > max) {
    throw Errors.validation(`${field} must be between ${min} and ${max}.`);
  }
  return parsed;
}

/** Finite JSON number (integers and decimals). Soft-omit null / blank. */
export function optionalFiniteNumber(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw Errors.validation(`${field} must be a number.`);
  }
  if (value < min || value > max) {
    throw Errors.validation(`${field} must be between ${min} and ${max}.`);
  }
  return value;
}

/** Recommended gender tokens (WARDROBE-80). Other non-empty strings are kept. */
export const AI_PROFILE_GENDERS = [
  'FEMALE',
  'MALE',
  'NON_BINARY',
  'UNSPECIFIED',
] as const;

/** Recommended body-type tokens (WARDROBE-80 / WARDROBE-299). Other non-empty strings are kept. */
export const AI_PROFILE_BODY_TYPES = [
  'SLIM',
  'AVERAGE',
  'ATHLETIC',
  'CURVY',
  'FULLER',
  'PLUS',
  'PLUS_SIZE',
  'PETITE',
] as const;

/** Recommended body-shape tokens (WARDROBE-299). Other non-empty strings are kept. */
export const AI_PROFILE_BODY_SHAPES = [
  'STRAIGHT',
  'PEAR',
  'BALANCED',
  'HOURGLASS',
  'APPLE',
  'FULLER_BALANCED',
  'INVERTED_TRIANGLE',
] as const;

/** Recommended height-category tokens (WARDROBE-299). Other non-empty strings are kept. */
export const AI_PROFILE_HEIGHT_CATEGORIES = [
  'PETITE',
  'REGULAR',
  'TALL',
] as const;

export const AI_PROFILE_HEIGHT_CM = { min: 50, max: 250 } as const;
export const AI_PROFILE_WEIGHT_KG = { min: 15, max: 400 } as const;
export const AI_PROFILE_BUST_CM = { min: 40, max: 200 } as const;
export const AI_PROFILE_WAIST_CM = { min: 40, max: 200 } as const;
export const AI_PROFILE_HIPS_CM = { min: 40, max: 200 } as const;
export const AI_PROFILE_AGE_YEARS = { min: 1, max: 120 } as const;
export const AI_PROFILE_CLOTHING_SIZE_BOUNDS = { min: 0, max: 80 } as const;

/** Optional display name. Same default as other optional strings. */
export const AI_PROFILE_LABEL_MAX = 100;
/** Optional PERSONAL free-text. Same default as other optional strings. */
export const AI_PROFILE_NOTES_MAX = 100;

export type AiProfileDisplayFieldName = 'label' | 'notes';

export interface AiProfileDisplayFields {
  label?: string;
  notes?: string;
}

export interface AiProfileDisplayWrite {
  set: AiProfileDisplayFields;
  remove: AiProfileDisplayFieldName[];
}

export interface AiProfileBodyContextWrite {
  set: AiProfileBodyContext;
  remove: AiProfileBodyFieldName[];
}

/**
 * Parse optional WARDROBE-80 / WARDROBE-82 body/context fields.
 *
 * Missing / null / blank values are soft-omitted on create.
 * On PATCH (`allowClear`), null / blank removes a previously stored field.
 * Present but invalid values are `400 VALIDATION_ERROR`.
 */
export function parseAiProfileBodyContext(
  body: Record<string, unknown> | undefined,
  options?: { allowClear?: boolean },
): AiProfileBodyContextWrite {
  const source = body ?? {};
  const set: AiProfileBodyContext = {};
  const remove: AiProfileBodyFieldName[] = [];
  const allowClear = options?.allowClear === true;

  assignMeasurement(source, 'heightCm', AI_PROFILE_HEIGHT_CM, set, remove, allowClear);
  assignMeasurement(source, 'weightKg', AI_PROFILE_WEIGHT_KG, set, remove, allowClear);
  assignMeasurement(source, 'bustCm', AI_PROFILE_BUST_CM, set, remove, allowClear);
  assignMeasurement(source, 'waistCm', AI_PROFILE_WAIST_CM, set, remove, allowClear);
  assignMeasurement(source, 'hipsCm', AI_PROFILE_HIPS_CM, set, remove, allowClear);

  assignOptionalString(source, 'clothingSize', 32, set, remove, allowClear);
  assignOptionalString(source, 'braSize', 32, set, remove, allowClear);
  assignAgeYears(source, set, remove, allowClear);
  assignToken(
    source,
    'bodyType',
    AI_PROFILE_BODY_TYPES,
    set,
    remove,
    allowClear,
  );
  assignToken(source, 'gender', AI_PROFILE_GENDERS, set, remove, allowClear);
  assignToken(
    source,
    'bodyShape',
    AI_PROFILE_BODY_SHAPES,
    set,
    remove,
    allowClear,
  );
  assignToken(
    source,
    'heightCategory',
    AI_PROFILE_HEIGHT_CATEGORIES,
    set,
    remove,
    allowClear,
  );
  assignClothingSizeRange(source, set, remove, allowClear);
  assignMeasurementsCm(source, set, remove, allowClear);

  return { set, remove };
}

export function hasAiProfileBodyWrite(write: AiProfileBodyContextWrite): boolean {
  return Object.keys(write.set).length > 0 || write.remove.length > 0;
}

/**
 * Parse optional WARDROBE-158 display fields (`label`, `notes`).
 *
 * Missing / null / blank values are soft-omitted on create.
 * On PATCH (`allowClear`), null / blank removes a previously stored field.
 * Present but invalid values are `400 VALIDATION_ERROR`.
 */
export function parseAiProfileDisplayFields(
  body: Record<string, unknown> | undefined,
  options?: { allowClear?: boolean },
): AiProfileDisplayWrite {
  const source = body ?? {};
  const set: AiProfileDisplayFields = {};
  const remove: AiProfileDisplayFieldName[] = [];
  const allowClear = options?.allowClear === true;

  assignClearableString(
    source,
    'label',
    AI_PROFILE_LABEL_MAX,
    set,
    remove,
    allowClear,
  );
  assignClearableString(
    source,
    'notes',
    AI_PROFILE_NOTES_MAX,
    set,
    remove,
    allowClear,
  );

  return { set, remove };
}

export function hasAiProfileDisplayWrite(
  write: AiProfileDisplayWrite,
): boolean {
  return Object.keys(write.set).length > 0 || write.remove.length > 0;
}

function assignMeasurement(
  source: Record<string, unknown>,
  field: 'heightCm' | 'weightKg' | 'bustCm' | 'waistCm' | 'hipsCm',
  range: { min: number; max: number },
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!(field in source)) {
    return;
  }
  const value = source[field];
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push(field);
    }
    return;
  }
  const parsed = optionalFiniteNumber(value, field, range.min, range.max);
  if (parsed !== undefined) {
    set[field] = parsed;
  }
}

function assignAgeYears(
  source: Record<string, unknown>,
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!('ageYears' in source)) {
    return;
  }
  const value = source.ageYears;
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push('ageYears');
    }
    return;
  }
  const parsed = optionalIntegerInRange(
    value,
    'ageYears',
    AI_PROFILE_AGE_YEARS.min,
    AI_PROFILE_AGE_YEARS.max,
  );
  if (parsed !== undefined) {
    set.ageYears = parsed;
  }
}

function assignOptionalString(
  source: Record<string, unknown>,
  field: 'clothingSize' | 'braSize',
  maxLength: number,
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!(field in source)) {
    return;
  }
  const value = source[field];
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push(field);
    }
    return;
  }
  const parsed = optionalNonEmptyString(value, field, maxLength);
  if (parsed !== undefined) {
    set[field] = parsed;
  }
}

function assignClearableString<T extends string>(
  source: Record<string, unknown>,
  field: T,
  maxLength: number,
  set: Partial<Record<T, string>>,
  remove: T[],
  allowClear: boolean,
): void {
  if (!(field in source)) {
    return;
  }
  const value = source[field];
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push(field);
    }
    return;
  }
  const parsed = optionalNonEmptyString(value, field, maxLength);
  if (parsed !== undefined) {
    set[field] = parsed;
  }
}

function assignToken(
  source: Record<string, unknown>,
  field: 'bodyType' | 'gender' | 'bodyShape' | 'heightCategory',
  known: readonly string[],
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!(field in source)) {
    return;
  }
  const value = source[field];
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push(field);
    }
    return;
  }
  const parsed = optionalNonEmptyString(value, field, 32);
  if (parsed !== undefined) {
    set[field] = canonicalizeKnownToken(parsed, known);
  }
}

function canonicalizeKnownToken(value: string, known: readonly string[]): string {
  const normalized = value.toUpperCase().replace(/[\s-]+/g, '_');
  return known.includes(normalized) ? normalized : value;
}

function assignClothingSizeRange(
  source: Record<string, unknown>,
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!('clothingSizeRange' in source)) {
    return;
  }
  const value = source.clothingSizeRange;
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push('clothingSizeRange');
    }
    return;
  }
  const parsed = requireClothingSizeRange(value);
  if (parsed) {
    set.clothingSizeRange = parsed;
  }
}

function assignMeasurementsCm(
  source: Record<string, unknown>,
  set: AiProfileBodyContext,
  remove: AiProfileBodyFieldName[],
  allowClear: boolean,
): void {
  if (!('measurementsCm' in source)) {
    return;
  }
  const value = source.measurementsCm;
  if (isClearValue(value)) {
    if (allowClear) {
      remove.push('measurementsCm');
    }
    return;
  }
  const parsed = requireBodyMeasurementsCm(value);
  if (parsed) {
    set.measurementsCm = parsed;
  }
}

function requireClothingSizeRange(value: unknown): ClothingSizeRange | undefined {
  if (!isPlainObject(value)) {
    throw Errors.validation('clothingSizeRange must be an object.');
  }
  const range: ClothingSizeRange = {};
  const uk = optionalSizeBounds(value.uk, 'clothingSizeRange.uk');
  const us = optionalSizeBounds(value.us, 'clothingSizeRange.us');
  const eu = optionalSizeBounds(value.eu, 'clothingSizeRange.eu');
  if (uk) {
    range.uk = uk;
  }
  if (us) {
    range.us = us;
  }
  if (eu) {
    range.eu = eu;
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

function optionalSizeBounds(
  value: unknown,
  field: string,
): ClothingSizeBounds | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw Errors.validation(`${field} must be an object.`);
  }
  if (!('min' in value) || !('max' in value)) {
    throw Errors.validation(`${field} must include min and max.`);
  }
  const min = optionalFiniteNumber(
    value.min,
    `${field}.min`,
    AI_PROFILE_CLOTHING_SIZE_BOUNDS.min,
    AI_PROFILE_CLOTHING_SIZE_BOUNDS.max,
  );
  const max = optionalFiniteNumber(
    value.max,
    `${field}.max`,
    AI_PROFILE_CLOTHING_SIZE_BOUNDS.min,
    AI_PROFILE_CLOTHING_SIZE_BOUNDS.max,
  );
  if (min === undefined || max === undefined) {
    throw Errors.validation(`${field} must include min and max.`);
  }
  if (min > max) {
    throw Errors.validation(`${field}.min must be less than or equal to ${field}.max.`);
  }
  return { min, max };
}

function requireBodyMeasurementsCm(
  value: unknown,
): BodyMeasurementsCm | undefined {
  if (!isPlainObject(value)) {
    throw Errors.validation('measurementsCm must be an object.');
  }
  const measurements: BodyMeasurementsCm = {};
  const bust = optionalMeasurementCm(value.bust, 'measurementsCm.bust');
  const waist = optionalMeasurementCm(value.waist, 'measurementsCm.waist');
  const hips = optionalMeasurementCm(value.hips, 'measurementsCm.hips');
  if (bust !== undefined) {
    measurements.bust = bust;
  }
  if (waist !== undefined) {
    measurements.waist = waist;
  }
  if (hips !== undefined) {
    measurements.hips = hips;
  }
  return Object.keys(measurements).length > 0 ? measurements : undefined;
}

function optionalMeasurementCm(
  value: unknown,
  field: string,
): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return optionalFiniteNumber(
    value,
    field,
    AI_PROFILE_BUST_CM.min,
    AI_PROFILE_BUST_CM.max,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isClearValue(value: unknown): boolean {
  return value === null || value === '';
}
