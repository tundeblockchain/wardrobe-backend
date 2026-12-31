import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Errors } from './errors';
import { logger } from './logger';

const s3 = new S3Client({});

export const ALLOWED_CONTENT_TYPES: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
};

/** MVP max object size for wardrobe item photos (10 MiB). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const PRESIGNED_URL_EXPIRES_IN = 900;

export function bucketName(): string {
  const name = process.env.MEDIA_BUCKET_NAME;
  if (!name) {
    throw Errors.internal('MEDIA_BUCKET_NAME is not configured.');
  }
  return name;
}

export function normalizeContentType(contentType: string): string {
  return contentType.trim().toLowerCase();
}

export function extensionForContentType(contentType: string): string {
  const extension = ALLOWED_CONTENT_TYPES[normalizeContentType(contentType)];
  if (!extension) {
    throw Errors.uploadInvalid(
      'Unsupported content type. Use image/jpeg, image/png, image/webp, or image/heic.',
    );
  }
  return extension;
}

export function assertUploadContentLength(contentLength: number): number {
  if (contentLength < 1) {
    throw Errors.uploadInvalid('contentLength must be at least 1 byte.');
  }
  if (contentLength > MAX_UPLOAD_BYTES) {
    throw Errors.uploadInvalid(
      `Upload exceeds the ${MAX_UPLOAD_BYTES} byte (10MB) limit.`,
    );
  }
  return contentLength;
}

export async function createPresignedPutUrl(params: {
  objectKey: string;
  contentType: string;
  contentLength?: number;
  expiresIn?: number;
}): Promise<{ uploadUrl: string; expiresIn: number }> {
  const contentType = normalizeContentType(params.contentType);
  extensionForContentType(contentType);

  const contentLength =
    params.contentLength === undefined
      ? undefined
      : assertUploadContentLength(params.contentLength);

  const expiresIn = params.expiresIn ?? PRESIGNED_URL_EXPIRES_IN;

  const uploadUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: bucketName(),
      Key: params.objectKey,
      ContentType: contentType,
      ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
    }),
    { expiresIn },
  );

  return { uploadUrl, expiresIn };
}

export function processedImageObjectKey(userId: string, itemId: string): string {
  return `users/${userId}/items/${itemId}/processed.png`;
}

/**
 * Destination for a wish image copied onto a clothing item (WARDROBE-244).
 * `users/{uid}/items/{itemId}/original.{ext}`
 */
export function itemOriginalObjectKey(
  userId: string,
  itemId: string,
  extension: string,
): string {
  const ext = extension.replace(/^\./, '').trim().toLowerCase();
  if (!ext || !isSafeObjectKeySegment(ext)) {
    throw Errors.internal(
      'Refusing to build an item original key for an invalid extension.',
    );
  }
  return `${itemMediaPrefix(userId, itemId)}original.${ext}`;
}

/**
 * Owner-scoped prefix for wish-list uploads (WARDROBE-244).
 * `users/{uid}/wishlist/`
 */
export function wishlistMediaPrefix(userId: string): string {
  const uid = userId.trim();
  if (!isSafeObjectKeySegment(uid)) {
    throw Errors.internal('Refusing to build a wishlist prefix for an invalid user id.');
  }
  return `users/${uid}/wishlist/`;
}

/**
 * Unique Virtual Try On photos for a wish (WARDROBE-253).
 * `users/{uid}/wishlist/{wishId}/renders/` — not the wish upload.
 */
export function wishRenderPrefix(userId: string, wishId: string): string {
  const uid = userId.trim();
  const id = wishId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.validation('wishId is not a valid object-key segment.');
  }
  return `${wishlistMediaPrefix(uid)}${id}/renders/`;
}

/**
 * Wish try-on object key: `users/{uid}/wishlist/{wishId}/renders/{renderId}.png`.
 */
export function wishRenderObjectKey(
  userId: string,
  wishId: string,
  renderId: string,
): string {
  const uid = userId.trim();
  const id = wishId.trim();
  const entryId = renderId.trim();
  if (
    !isSafeObjectKeySegment(uid) ||
    !isSafeObjectKeySegment(id) ||
    !isSafeObjectKeySegment(entryId)
  ) {
    throw Errors.internal(
      'Refusing to build a wish render key for an invalid id.',
    );
  }
  return `users/${uid}/wishlist/${id}/renders/${entryId}.png`;
}

export function extensionFromObjectKey(objectKey: string): string {
  const trimmed = objectKey.trim();
  const slash = trimmed.lastIndexOf('/');
  const name = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return 'jpg';
  }
  const ext = name.slice(dot + 1).toLowerCase();
  return ext || 'jpg';
}

/**
 * Same-bucket copy used when acquiring a wish into a wardrobe. Source and
 * destination must already be owner-scoped keys.
 */
export async function copyObject(params: {
  sourceKey: string;
  destinationKey: string;
}): Promise<void> {
  const bucket = bucketName();
  const encodedSource = params.sourceKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  await s3.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${encodedSource}`,
      Key: params.destinationKey,
    }),
  );
}

/**
 * Owner-scoped prefix for a clothing item's processed image and try-ons.
 * `users/{uid}/items/{itemId}/` — includes `processed.png` and `renders/`.
 */
export function itemMediaPrefix(userId: string, itemId: string): string {
  const uid = userId.trim();
  const id = itemId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.validation('itemId is not a valid object-key segment.');
  }
  return `users/${uid}/items/${id}/`;
}

/**
 * Unique Virtual Try On photos for a clothing item (WARDROBE-149 / 150).
 * `users/{uid}/items/{itemId}/renders/` — not `processed.png`.
 */
export function itemRenderPrefix(userId: string, itemId: string): string {
  return `${itemMediaPrefix(userId, itemId)}renders/`;
}

/**
 * Owner-scoped prefix for a wardrobe cover photo (WARDROBE-178 / 183).
 * `users/{uid}/wardrobes/{wardrobeId}/`.
 */
export function wardrobeMediaPrefix(userId: string, wardrobeId: string): string {
  const uid = userId.trim();
  const id = wardrobeId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.validation('wardrobeId is not a valid object-key segment.');
  }
  return `users/${uid}/wardrobes/${id}/`;
}

/**
 * Item try-on object key. Unique: `…/renders/{renderId}.png`.
 * Optional legacy single file: `users/{uid}/items/{itemId}/render.png`.
 */
export function itemRenderObjectKey(
  userId: string,
  itemId: string,
  renderId?: string,
): string {
  const uid = userId.trim();
  const id = itemId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.internal(
      'Refusing to build an item render key for an invalid id.',
    );
  }
  if (renderId !== undefined) {
    const entryId = renderId.trim();
    if (!isSafeObjectKeySegment(entryId)) {
      throw Errors.internal(
        'Refusing to build an item render key for an invalid id.',
      );
    }
    return `users/${uid}/items/${id}/renders/${entryId}.png`;
  }
  return `users/${uid}/items/${id}/render.png`;
}

/**
 * Owner-scoped prefix for Virtual Try On outfit renders (WARDROBE-149).
 * Keys must stay under `users/{uid}/outfits/{outfitId}/`.
 */
export function outfitRenderPrefix(userId: string, outfitId: string): string {
  const uid = userId.trim();
  const id = outfitId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.validation(
      'outfitId is not a valid object-key segment.',
    );
  }
  return `users/${uid}/outfits/${id}/`;
}

/**
 * Architecture §24 / WARDROBE-85.
 * Legacy single file: users/{uid}/outfits/{outfitId}/render.png
 * Append-only try-on: users/{uid}/outfits/{outfitId}/renders/{renderId}.png
 */
export function outfitRenderObjectKey(
  userId: string,
  outfitId: string,
  renderId?: string,
): string {
  const uid = userId.trim();
  const id = outfitId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(id)) {
    throw Errors.internal(
      'Refusing to build an outfit render key for an invalid id.',
    );
  }
  if (renderId !== undefined) {
    const entryId = renderId.trim();
    if (!isSafeObjectKeySegment(entryId)) {
      throw Errors.internal(
        'Refusing to build an outfit render key for an invalid id.',
      );
    }
    return `users/${uid}/outfits/${id}/renders/${entryId}.png`;
  }
  return `users/${uid}/outfits/${id}/render.png`;
}

function isS3NotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const named = error as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  if (named.name === 'NotFound' || named.name === 'NoSuchKey') {
    return true;
  }
  return named.$metadata?.httpStatusCode === 404;
}

/**
 * WARDROBE-306 — HeadObject each key. Missing objects are 400; other S3
 * failures propagate. Does not log object keys (they include the user id).
 */
export async function assertObjectsExist(objectKeys: string[]): Promise<void> {
  await Promise.all(
    objectKeys.map((objectKey, index) => assertObjectExists(objectKey, index)),
  );
}

async function assertObjectExists(
  objectKey: string,
  index: number,
): Promise<void> {
  try {
    await s3.send(
      new HeadObjectCommand({
        Bucket: bucketName(),
        Key: objectKey,
      }),
    );
  } catch (error) {
    if (isS3NotFound(error)) {
      throw Errors.validation(`keys[${index}] does not exist.`);
    }
    throw error;
  }
}

/**
 * Best-effort single-object delete. S3 DeleteObject is already idempotent
 * when the key is missing. Logs and continues on other failures.
 */
export async function deleteObjectBestEffort(objectKey: string): Promise<void> {
  try {
    await s3.send(
      new DeleteObjectCommand({
        Bucket: bucketName(),
        Key: objectKey,
      }),
    );
  } catch (error) {
    logger.warn('S3 object delete failed', {
      key: objectKey,
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}

export async function createPresignedGetUrl(params: {
  objectKey: string;
  expiresIn?: number;
}): Promise<{ imageUrl: string; expiresIn: number }> {
  const expiresIn = params.expiresIn ?? PRESIGNED_URL_EXPIRES_IN;
  const imageUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucketName(),
      Key: params.objectKey,
    }),
    { expiresIn },
  );
  return { imageUrl, expiresIn };
}

function isSafeObjectKeySegment(value: string): boolean {
  return (
    value.length > 0 &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !value.includes('\0')
  );
}

/**
 * Owner-scoped prefix for PERSONAL AI profile reference photos (WARDROBE-44).
 * Keys must stay under `users/{uid}/ai-profiles/{aiProfileId}/`.
 */
export function aiProfileReferencePrefix(
  userId: string,
  aiProfileId: string,
): string {
  const uid = userId.trim();
  const profileId = aiProfileId.trim();
  if (!isSafeObjectKeySegment(uid) || !isSafeObjectKeySegment(profileId)) {
    throw Errors.validation(
      'aiProfileId is not a valid object-key segment.',
    );
  }
  return `users/${uid}/ai-profiles/${profileId}/`;
}

export async function getObjectBytes(objectKey: string): Promise<{
  bytes: Uint8Array;
  contentType?: string;
}> {
  const result = await s3.send(
    new GetObjectCommand({
      Bucket: bucketName(),
      Key: objectKey,
    }),
  );

  if (!result.Body) {
    throw new Error(`S3 object ${objectKey} has no body.`);
  }

  return {
    bytes: await result.Body.transformToByteArray(),
    contentType: result.ContentType,
  };
}

export async function putObjectBytes(params: {
  objectKey: string;
  body: Uint8Array;
  contentType: string;
}): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucketName(),
      Key: params.objectKey,
      Body: params.body,
      ContentType: params.contentType,
    }),
  );
}

/** Uploads and processed images live under users/{uid}/… */
export function userMediaPrefix(userId: string): string {
  const trimmed = userId.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw Errors.internal('Refusing to build an S3 prefix for an invalid user id.');
  }
  return `users/${trimmed}/`;
}

export interface DeleteUserPrefixResult {
  deleted: number;
  failed: number;
}

/** S3 DeleteObjects limit. */
export const S3_DELETE_OBJECTS_LIMIT = 1000;

/**
 * Best-effort delete of every object under users/{uid}/.
 * Logs and continues on individual object or list failures.
 */
export async function deleteObjectsUnderUserPrefix(
  userId: string,
): Promise<DeleteUserPrefixResult> {
  return deleteObjectsUnderPrefix(userMediaPrefix(userId), 'user media wipe');
}

/**
 * Best-effort delete of PERSONAL Virtual Profile reference photos
 * (WARDROBE-157) under `users/{uid}/ai-profiles/{aiProfileId}/`.
 */
export async function deleteObjectsUnderAiProfilePrefix(
  userId: string,
  aiProfileId: string,
): Promise<DeleteUserPrefixResult> {
  return deleteObjectsUnderPrefix(
    aiProfileReferencePrefix(userId, aiProfileId),
    'Virtual Profile media wipe',
  );
}

/**
 * Best-effort list + batch-delete under a trailing-slash prefix. Keys must
 * start with the prefix and be longer than it so the prefix itself is never
 * targeted. Logs and continues on individual object or list failures.
 */
export async function deleteObjectsUnderPrefix(
  prefix: string,
  logContext = 'prefix wipe',
): Promise<DeleteUserPrefixResult> {
  if (!prefix.endsWith('/') || prefix.length < 2) {
    throw Errors.internal('Refusing to wipe an invalid S3 prefix.');
  }

  let deleted = 0;
  let failed = 0;
  let continuationToken: string | undefined;

  do {
    let keys: string[];
    try {
      const listed = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucketName(),
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      keys = (listed.Contents ?? [])
        .map((object) => object.Key)
        .filter((key): key is string =>
          Boolean(key && key.startsWith(prefix) && key.length > prefix.length),
        );
      continuationToken = listed.IsTruncated
        ? listed.NextContinuationToken
        : undefined;
    } catch (error) {
      logger.warn(`S3 list failed during ${logContext}`, {
        prefix,
        error: error instanceof Error ? error.message : 'unknown',
      });
      return { deleted, failed: failed + 1 };
    }

    for (let i = 0; i < keys.length; i += S3_DELETE_OBJECTS_LIMIT) {
      const chunk = keys.slice(i, i + S3_DELETE_OBJECTS_LIMIT);
      try {
        const result = await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucketName(),
            Delete: {
              Objects: chunk.map((Key) => ({ Key })),
              Quiet: false,
            },
          }),
        );
        deleted += result.Deleted?.length ?? 0;
        for (const objectError of result.Errors ?? []) {
          failed += 1;
          logger.warn('S3 object delete failed', {
            key: objectError.Key,
            code: objectError.Code,
            message: objectError.Message,
          });
        }
      } catch (error) {
        failed += chunk.length;
        logger.warn(`S3 delete batch failed during ${logContext}`, {
          prefix,
          count: chunk.length,
          error: error instanceof Error ? error.message : 'unknown',
        });
      }
    }
  } while (continuationToken);

  return { deleted, failed };
}

/**
 * Best-effort batched DeleteObjects for explicit keys (uploads, leftover
 * cover keys). Dedupes, skips blanks, and chunks at the S3 1000-key limit.
 */
export async function deleteObjectsByKeys(
  objectKeys: string[],
  logContext = 'object wipe',
): Promise<DeleteUserPrefixResult> {
  const unique = [
    ...new Set(
      objectKeys
        .map((key) => key.trim())
        .filter((key) => key.length > 0),
    ),
  ];

  let deleted = 0;
  let failed = 0;

  for (let i = 0; i < unique.length; i += S3_DELETE_OBJECTS_LIMIT) {
    const chunk = unique.slice(i, i + S3_DELETE_OBJECTS_LIMIT);
    try {
      const result = await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucketName(),
          Delete: {
            Objects: chunk.map((Key) => ({ Key })),
            Quiet: false,
          },
        }),
      );
      deleted += result.Deleted?.length ?? 0;
      for (const objectError of result.Errors ?? []) {
        failed += 1;
        logger.warn('S3 object delete failed', {
          key: objectError.Key,
          code: objectError.Code,
          message: objectError.Message,
        });
      }
    } catch (error) {
      failed += chunk.length;
      logger.warn(`S3 delete batch failed during ${logContext}`, {
        count: chunk.length,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  return { deleted, failed };
}
