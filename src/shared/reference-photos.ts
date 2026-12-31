import { logger } from './logger';
import { createPresignedGetUrl } from './s3';
import {
  DynamoItem,
  MAX_REFERENCE_PHOTOS,
  ReferencePhoto,
} from './types';

/**
 * Ordered original photo keys for an item or wish (cover first).
 *
 * `imageKeys` is the source of truth when present (WARDROBE-306). Legacy
 * single-image rows have only `originalKey` and are treated as `[cover]`.
 */
export function storedReferencePhotoKeys(item: DynamoItem): string[] {
  const fromList = parseStoredImageKeys(item.imageKeys);
  if (fromList.length > 0) {
    return fromList;
  }
  if (typeof item.originalKey === 'string' && item.originalKey.trim()) {
    return [item.originalKey.trim()];
  }
  return [];
}

/**
 * Stable fingerprint of ordered reference photos. Changing order or
 * membership must not reuse a try-on or shopping cache entry.
 */
export function referencePhotoCacheKey(item: DynamoItem): string {
  return storedReferencePhotoKeys(item).join('\n');
}

export function tryOnPhotoCacheKey(
  garments: Array<{ objectKey: string; extraObjectKeys?: string[] }>,
): string {
  return garments
    .flatMap((garment) => garmentReferenceObjectKeys(garment))
    .join('\n');
}

export function garmentReferenceObjectKeys(garment: {
  objectKey: string;
  extraObjectKeys?: string[];
}): string[] {
  return uniquePreserveOrder([
    garment.objectKey,
    ...(garment.extraObjectKeys ?? []),
  ]);
}

export function droppedPhotoKeys(
  previous: string[],
  next: string[],
): string[] {
  const keep = new Set(next);
  return previous.filter((key) => !keep.has(key));
}

/** Original, extra, and processed keys — used when deleting the row. */
export function photoObjectKeysToDelete(item: DynamoItem): string[] {
  const keys = storedReferencePhotoKeys(item);
  if (typeof item.processedKey === 'string' && item.processedKey.trim()) {
    keys.push(item.processedKey.trim());
  }
  return uniquePreserveOrder(keys);
}

export function referencePhotoAttributeUpdates(keys: string[]): {
  updates: Record<string, unknown>;
  remove: string[];
} {
  const updates: Record<string, unknown> = {
    originalKey: keys[0],
  };
  const remove: string[] = [];
  if (keys.length > 1) {
    updates.imageKeys = keys;
  } else {
    remove.push('imageKeys');
  }
  return { updates, remove };
}

export function sameReferencePhotoKeys(
  previous: string[],
  next: string[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every((key, index) => key === next[index])
  );
}

/**
 * `images` on GET / list / update. Omitted when there are no extra photos
 * so clients can treat a missing field as `[cover]`.
 */
export async function toReferencePhotoDtos(
  item: DynamoItem,
): Promise<ReferencePhoto[] | undefined> {
  const keys = storedReferencePhotoKeys(item);
  if (keys.length <= 1) {
    return undefined;
  }

  const images: ReferencePhoto[] = [];
  for (const key of keys) {
    const entry: ReferencePhoto = { key };
    try {
      const { imageUrl } = await createPresignedGetUrl({ objectKey: key });
      entry.url = imageUrl;
    } catch (error) {
      logger.warn('Failed to presign reference photo GET URL', {
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    images.push(entry);
  }
  return images;
}

function parseStoredImageKeys(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    keys.push(trimmed);
    if (keys.length >= MAX_REFERENCE_PHOTOS) {
      break;
    }
  }
  return keys;
}

function uniquePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
