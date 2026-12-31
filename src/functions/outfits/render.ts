import { getReadableAiProfile } from '../../shared/dynamodb';
import { Errors } from '../../shared/errors';
import { nowIso } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { createPresignedGetUrl } from '../../shared/s3';
import {
  DynamoItem,
  OutfitRender,
  OutfitRenderHistoryEntry,
  RENDER_STATUSES,
  RenderStatus,
} from '../../shared/types';

export function toOutfitRender(value: unknown): OutfitRender | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  if (!isRenderStatus(raw.status)) {
    return undefined;
  }

  const aiProfileId =
    typeof raw.aiProfileId === 'string' ? raw.aiProfileId.trim() : '';
  const render: OutfitRender = {
    status: raw.status,
    aiProfileId,
  };

  if (typeof raw.imageKey === 'string' && raw.imageKey.trim()) {
    render.imageKey = raw.imageKey.trim();
  }
  if (typeof raw.error === 'string' && raw.error.trim()) {
    render.error = raw.error.trim();
  }

  return render;
}

function isRenderStatus(value: unknown): value is RenderStatus {
  return (RENDER_STATUSES as readonly string[]).includes(String(value));
}

/** Internal request id stored on Dynamo `render` — not part of the Flutter DTO. */
export function renderRequestId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.renderId !== 'string' || !raw.renderId.trim()) {
    return undefined;
  }
  return raw.renderId.trim();
}

/** Internal WARDROBE-306 photo fingerprint on Dynamo `render` — not part of the Flutter DTO. */
export function renderPhotoCacheKey(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.photoCacheKey !== 'string' || !raw.photoCacheKey.trim()) {
    return undefined;
  }
  return raw.photoCacheKey.trim();
}

/** Internal WARDROBE-304 pose id on Dynamo `render` — not part of the Flutter DTO. */
export function renderPoseId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.poseId !== 'string' || !raw.poseId.trim()) {
    return undefined;
  }
  return raw.poseId.trim();
}

export function toRenderHistory(value: unknown): OutfitRenderHistoryEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const entries: OutfitRenderHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const entry = toRenderHistoryEntry(raw);
    if (!entry || seen.has(entry.imageKey)) {
      continue;
    }
    seen.add(entry.imageKey);
    entries.push(entry);
  }
  return entries;
}

function toRenderHistoryEntry(
  value: unknown,
): OutfitRenderHistoryEntry | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  const imageKey =
    typeof raw.imageKey === 'string' ? raw.imageKey.trim() : '';
  const createdAt =
    typeof raw.createdAt === 'string' ? raw.createdAt.trim() : '';
  const aiProfileId =
    typeof raw.aiProfileId === 'string' ? raw.aiProfileId.trim() : '';
  if (!imageKey || !createdAt) {
    return undefined;
  }

  return { imageKey, createdAt, aiProfileId };
}

/** Append a successful try-on. Dedupes by imageKey so redeliveries stay append-only. */
export function appendSuccessfulRender(
  history: OutfitRenderHistoryEntry[],
  entry: OutfitRenderHistoryEntry,
): OutfitRenderHistoryEntry[] {
  if (history.some((existing) => existing.imageKey === entry.imageKey)) {
    return history;
  }
  return [...history, entry];
}

/**
 * Keep a previous READY try-on when `render` is about to be overwritten
 * (POST PENDING) or when a legacy row has no `renderHistory` yet.
 */
export function seedHistoryFromCurrentRender(
  history: OutfitRenderHistoryEntry[],
  render: OutfitRender | undefined,
  fallbackCreatedAt: string,
): OutfitRenderHistoryEntry[] {
  if (!render || render.status !== 'READY' || !render.imageKey) {
    return history;
  }
  return appendSuccessfulRender(history, {
    imageKey: render.imageKey,
    createdAt: fallbackCreatedAt,
    aiProfileId: render.aiProfileId,
  });
}

export function newestFirstHistory(
  history: OutfitRenderHistoryEntry[],
): OutfitRenderHistoryEntry[] {
  return [...history].reverse();
}

export function removeHistoryEntry(
  history: OutfitRenderHistoryEntry[],
  imageKey: string,
): OutfitRenderHistoryEntry[] {
  return history.filter((entry) => entry.imageKey !== imageKey);
}

/**
 * After deleting `imageKey`, rebuild current `render` when that key was the
 * hero image. Leave PENDING / FAILED (or a READY hero that is a different
 * key) untouched. `undefined` means omit / REMOVE `render`.
 */
export function currentRenderAfterDelete(
  current: OutfitRender | undefined,
  remainingHistory: OutfitRenderHistoryEntry[],
  deletedImageKey: string,
): { render?: OutfitRender; removeRender: boolean } {
  if (!current || current.imageKey !== deletedImageKey) {
    return { render: current, removeRender: false };
  }

  const newest = remainingHistory[remainingHistory.length - 1];
  if (newest) {
    return {
      render: {
        status: 'READY',
        aiProfileId: newest.aiProfileId,
        imageKey: newest.imageKey,
      },
      removeRender: false,
    };
  }

  return { removeRender: true };
}

/**
 * Dynamo SET / REMOVE for deleting one try-on photo (WARDROBE-149).
 * `undefined` means the key is already gone — caller still 204s.
 */
export function planRenderPhotoDelete(
  item: DynamoItem,
  imageKey: string,
): { updates: Record<string, unknown>; remove: string[] } | undefined {
  const current = toOutfitRender(item.render);
  const history = seedHistoryFromCurrentRender(
    toRenderHistory(item.renderHistory),
    current,
    item.updatedAt,
  );
  const remaining = removeHistoryEntry(history, imageKey);
  const currentKeyMatches = current?.imageKey === imageKey;
  if (remaining.length === history.length && !currentKeyMatches) {
    return undefined;
  }

  const next = currentRenderAfterDelete(current, remaining, imageKey);
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  const remove: string[] = [];

  if (remaining.length > 0) {
    updates.renderHistory = remaining;
  } else {
    remove.push('renderHistory');
  }

  if (next.removeRender) {
    remove.push('render');
  } else if (next.render && currentKeyMatches) {
    updates.render = next.render;
  }

  return { updates, remove };
}

export async function signedRenderImageUrl(
  objectKey: string,
): Promise<string | undefined> {
  if (!objectKey.trim()) {
    return undefined;
  }

  try {
    const { imageUrl } = await createPresignedGetUrl({ objectKey });
    return imageUrl;
  } catch (error) {
    logger.warn('Failed to presign outfit render image GET URL', {
      objectKey,
      error: error instanceof Error ? error.message : 'unknown',
    });
    return undefined;
  }
}

export async function withSignedRenderUrl(
  render: OutfitRender,
): Promise<OutfitRender> {
  if (render.status !== 'READY' || !render.imageKey) {
    return render;
  }

  const imageUrl = await signedRenderImageUrl(render.imageKey);
  return imageUrl ? { ...render, imageUrl } : render;
}

/**
 * Newest-first history plus the ordered URL list. A failed presign omits
 * that URL only — the rest of the outfit still returns.
 */
export async function withSignedRenderHistory(
  history: OutfitRenderHistoryEntry[],
): Promise<{
  renderHistory?: OutfitRenderHistoryEntry[];
  renderImageUrls?: string[];
}> {
  if (history.length === 0) {
    return {};
  }

  const signed: OutfitRenderHistoryEntry[] = [];
  const urls: string[] = [];
  for (const entry of newestFirstHistory(history)) {
    const imageUrl = await signedRenderImageUrl(entry.imageKey);
    signed.push(imageUrl ? { ...entry, imageUrl } : { ...entry });
    if (imageUrl) {
      urls.push(imageUrl);
    }
  }

  return {
    renderHistory: signed,
    ...(urls.length > 0 ? { renderImageUrls: urls } : {}),
  };
}

export function profileReferenceImages(profile: DynamoItem): string[] {
  if (!Array.isArray(profile.referenceImages)) {
    return [];
  }
  return profile.referenceImages
    .map((entry) => String(entry).trim())
    .filter(Boolean);
}

/**
 * Owner PERSONAL or shared GENERIC_MODEL. Must be READY with at least
 * one reference image. Identity is the Firebase UID — never a body userId.
 */
export async function requireReadyRenderableProfile(
  userId: string,
  aiProfileId: string,
): Promise<DynamoItem> {
  const profile = await getReadableAiProfile(userId, aiProfileId);
  if (profile.status !== 'READY') {
    throw Errors.validation(
      `Virtual Profile must be READY before requesting a try-on (current status: ${String(profile.status)}).`,
    );
  }
  if (profileReferenceImages(profile).length === 0) {
    throw Errors.validation('Virtual Profile has no reference images.');
  }
  return profile;
}

/** Prefer the original product photo for try-on; cutouts overlay too easily. */
export function clothingItemImageKey(item: DynamoItem): string | undefined {
  if (typeof item.originalKey === 'string' && item.originalKey.trim()) {
    return item.originalKey.trim();
  }
  if (typeof item.processedKey === 'string' && item.processedKey.trim()) {
    return item.processedKey.trim();
  }
  return undefined;
}

export function pendingRender(
  aiProfileId: string,
  renderId: string,
): OutfitRender & { renderId: string } {
  return {
    status: 'PENDING',
    aiProfileId,
    renderId,
  };
}
