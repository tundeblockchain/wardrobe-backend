import { logger } from '../../shared/logger';
import {
  getObjectBytes,
  itemRenderObjectKey,
  MAX_UPLOAD_BYTES,
  outfitRenderObjectKey,
  putObjectBytes,
  wishRenderObjectKey,
} from '../../shared/s3';
import { getSecretString } from '../../shared/secrets';
import { PermanentProcessingError, RetryableProcessingError } from './errors';
import {
  DEFAULT_GEMINI_TRY_ON_MODEL,
  detectGeminiImageMimeType,
  extractGeminiInlineImage,
  fetchGeminiGenerateContent,
  geminiBlockReason,
  geminiGenerateContentUrl,
  parseGeminiApiSecret,
  resolveGeminiGenerateContentConfig,
  resolveGeminiImageMimeType,
} from './gemini';
import { resolveMainImageKey } from '../ai-profiles/model';
import {
  garmentTryOnObjectKeys,
  type TryOnPhotoMode,
} from '../../shared/reference-photos';
import {
  buildTryOnPrompt,
  composeOutfitTryOn,
  garmentImageLabel,
  personImageLabel,
  type OutfitTryOnGarment,
} from './outfit-context';
import {
  buildTryOnPosePromptLines,
  selectTryOnPose,
} from './try-on-pose';
import { AiProfileBodyContext } from '../../shared/types';
import { isEmptyAiProfileBodyContext } from '../ai-profiles/body-context';

const RENDER_OBJECT_CONTENT_TYPE = 'image/png';

export const DEFAULT_GEMINI_MODEL = DEFAULT_GEMINI_TRY_ON_MODEL;
export { geminiGenerateContentUrl };
export type { OutfitTryOnGarment };

const TRY_ON_PROMPT = [
  'Generate a NEW photorealistic fashion photograph of this person wearing the garments. The person image is identity only. Reconstruct each garment on the body with realistic drape. Do not overlay or paste garment images onto the person photo. A cute indoor room is optional. Return one full-body image.',
  ...buildTryOnPosePromptLines(selectTryOnPose(undefined)),
].join('\n');

export interface TryOnImage {
  label: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface TryOnClient {
  render(images: TryOnImage[], prompt?: string): Promise<Uint8Array>;
}

export interface GeminiTryOnConfig {
  apiKey: string;
  model: string;
  endpoint: string;
}

export interface ObjectStore {
  getObject(objectKey: string): Promise<{
    bytes: Uint8Array;
    contentType?: string;
  }>;
  putObject(
    objectKey: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void>;
}

export interface TryOnDeps {
  store?: ObjectStore;
  client?: TryOnClient;
  loadConfig?: () => Promise<GeminiTryOnConfig>;
  fetchImpl?: typeof fetch;
}

export function parseTryOnSecret(secretString: string): GeminiTryOnConfig {
  return parseGeminiApiSecret(secretString, DEFAULT_GEMINI_MODEL);
}

export async function loadTryOnConfig(
  getSecret: (secretId: string) => Promise<string> = getSecretString,
): Promise<GeminiTryOnConfig> {
  const secretId = process.env.GEMINI_TRY_ON_SECRET_ARN;
  if (!secretId) {
    throw new RetryableProcessingError(
      'GEMINI_TRY_ON_SECRET_ARN is not configured.',
    );
  }

  let raw: string;
  try {
    raw = await getSecret(secretId);
  } catch (error) {
    if (error instanceof RetryableProcessingError) {
      throw error;
    }
    throw new RetryableProcessingError(
      error instanceof Error
        ? error.message
        : 'Failed to read Gemini try-on secret',
      error,
    );
  }

  const fromSecret = parseTryOnSecret(raw);
  if (!fromSecret.apiKey) {
    throw new RetryableProcessingError('Gemini API key is empty.');
  }

  return resolveGeminiGenerateContentConfig(fromSecret, {
    defaultModel: DEFAULT_GEMINI_MODEL,
    modelOverride: process.env.GEMINI_TRY_ON_MODEL,
    endpointOverride: process.env.GEMINI_TRY_ON_ENDPOINT,
  });
}

export function createGeminiTryOnClient(
  config: GeminiTryOnConfig,
  fetchImpl: typeof fetch = fetch,
): TryOnClient {
  return {
    render(images, prompt) {
      return generateTryOnPng(images, config, fetchImpl, prompt);
    },
  };
}

export async function runOutfitTryOn(
  input: {
    userId: string;
    outfitId: string;
    profileImageKeys: string[];
    garmentImages: OutfitTryOnGarment[];
    profileBody?: AiProfileBodyContext;
    /** Unique per try-on so S3 does not overwrite earlier READY images. */
    renderId?: string;
    /** PERSONAL main photo (WARDROBE-157). Preferred over frontal filename. */
    mainImageKey?: string;
  },
  deps: TryOnDeps = {},
): Promise<string> {
  return runTryOnRender(
    {
      imageKey: outfitRenderObjectKey(
        input.userId,
        input.outfitId,
        input.renderId,
      ),
      emptyGarmentsMessage: 'Outfit has no garment images to render.',
      emptyWornMessage: 'Outfit has no compatible garments to render together.',
      writeFailureMessage: 'Failed to write outfit render image',
      logLabel: 'Outfit try-on render stored',
      logContext: { outfitId: input.outfitId },
      profileImageKeys: input.profileImageKeys,
      garmentImages: input.garmentImages,
      profileBody: input.profileBody,
      mainImageKey: input.mainImageKey,
      renderId: input.renderId,
      photoMode: 'cover',
    },
    deps,
  );
}

/** WARDROBE-253 — same Gemini path as item try-on, wish S3 prefix. */
export async function runWishTryOn(
  input: {
    userId: string;
    wishId: string;
    profileImageKeys: string[];
    garmentImages: OutfitTryOnGarment[];
    profileBody?: AiProfileBodyContext;
    renderId: string;
    mainImageKey?: string;
  },
  deps: TryOnDeps = {},
): Promise<string> {
  return runTryOnRender(
    {
      imageKey: wishRenderObjectKey(input.userId, input.wishId, input.renderId),
      emptyGarmentsMessage: 'Wish has no garment image to render.',
      emptyWornMessage: 'Wish has no compatible garment to render.',
      writeFailureMessage: 'Failed to write wish render image',
      logLabel: 'Wish try-on render stored',
      logContext: { wishId: input.wishId },
      profileImageKeys: input.profileImageKeys,
      garmentImages: input.garmentImages,
      profileBody: input.profileBody,
      mainImageKey: input.mainImageKey,
      renderId: input.renderId,
    },
    deps,
  );
}

/** WARDROBE-150 — same Gemini path as outfits, one garment, item S3 prefix. */
export async function runItemTryOn(
  input: {
    userId: string;
    itemId: string;
    profileImageKeys: string[];
    garmentImages: OutfitTryOnGarment[];
    profileBody?: AiProfileBodyContext;
    renderId?: string;
    /** PERSONAL main photo (WARDROBE-157). Preferred over frontal filename. */
    mainImageKey?: string;
  },
  deps: TryOnDeps = {},
): Promise<string> {
  return runTryOnRender(
    {
      imageKey: itemRenderObjectKey(input.userId, input.itemId, input.renderId),
      emptyGarmentsMessage: 'Item has no garment image to render.',
      emptyWornMessage: 'Item has no compatible garment to render.',
      writeFailureMessage: 'Failed to write item render image',
      logLabel: 'Item try-on render stored',
      logContext: { itemId: input.itemId },
      profileImageKeys: input.profileImageKeys,
      garmentImages: input.garmentImages,
      profileBody: input.profileBody,
      mainImageKey: input.mainImageKey,
      renderId: input.renderId,
    },
    deps,
  );
}

async function runTryOnRender(
  input: {
    imageKey: string;
    emptyGarmentsMessage: string;
    emptyWornMessage: string;
    writeFailureMessage: string;
    logLabel: string;
    logContext: Record<string, unknown>;
    profileImageKeys: string[];
    garmentImages: OutfitTryOnGarment[];
    profileBody?: AiProfileBodyContext;
    mainImageKey?: string;
    renderId?: string;
    /**
     * WARDROBE-307 — outfit try-on sends the cover only; item and wish
     * send every ordered original (`all`, the default).
     */
    photoMode?: TryOnPhotoMode;
  },
  deps: TryOnDeps = {},
): Promise<string> {
  const photoMode = input.photoMode ?? 'all';
  const profileKeys = selectTryOnProfileImageKeys(
    input.profileImageKeys,
    input.mainImageKey,
  );
  if (profileKeys.length === 0) {
    throw new PermanentProcessingError(
      'Virtual Profile has no reference images to render against.',
    );
  }
  if (input.garmentImages.length === 0) {
    throw new PermanentProcessingError(input.emptyGarmentsMessage);
  }

  const composed = composeOutfitTryOn(input.garmentImages);
  const pose = selectTryOnPose(input.renderId);
  const prompt = buildTryOnPrompt(
    composed,
    isEmptyAiProfileBodyContext(input.profileBody)
      ? undefined
      : input.profileBody,
    pose,
  );
  if (composed.worn.length === 0) {
    throw new PermanentProcessingError(input.emptyWornMessage);
  }

  const store = deps.store ?? defaultObjectStore();
  const client = deps.client ?? (await defaultClient(deps));

  const images: TryOnImage[] = [];
  for (const objectKey of profileKeys) {
    const original = await readImage(store, objectKey);
    images.push({
      label: personImageLabel(),
      bytes: original.bytes,
      contentType: original.contentType,
    });
  }
  for (const garment of composed.worn) {
    const photoKeys = garmentTryOnObjectKeys(garment, photoMode);
    for (let index = 0; index < photoKeys.length; index += 1) {
      const original = await readImage(store, photoKeys[index]);
      const base = garmentImageLabel(garment);
      images.push({
        label:
          photoKeys.length > 1
            ? `${base} — photo ${index + 1} of ${photoKeys.length}`
            : base,
        bytes: original.bytes,
        contentType: original.contentType,
      });
    }
  }

  const rendered = await invokeClient(client, images, prompt);
  const contentType =
    detectGeminiImageMimeType(rendered) ?? RENDER_OBJECT_CONTENT_TYPE;

  try {
    await store.putObject(input.imageKey, rendered, contentType);
  } catch (error) {
    throw toRetryable(error, input.writeFailureMessage);
  }

  logger.info(input.logLabel, {
    ...input.logContext,
    imageKey: input.imageKey,
    profileImages: profileKeys.length,
    garments: input.garmentImages.length,
    wornGarments: composed.worn.length,
    wornGarmentPhotos: composed.worn.reduce(
      (count, garment) =>
        count + garmentTryOnObjectKeys(garment, photoMode).length,
      0,
    ),
    omittedGarments: composed.omitted.length,
    poseId: pose.id,
  });

  return input.imageKey;
}

function defaultObjectStore(): ObjectStore {
  return {
    async getObject(objectKey) {
      return getObjectBytes(objectKey);
    },
    async putObject(objectKey, bytes, contentType) {
      await putObjectBytes({ objectKey, body: bytes, contentType });
    },
  };
}

/**
 * Virtual Try On uses one person photo. Prefer an explicit `mainImageKey`
 * that is still in the gallery (WARDROBE-157). Otherwise the frontal
 * filename rule (`front.*`, else first).
 */
export function selectTryOnProfileImageKeys(
  profileImageKeys: string[],
  mainImageKey?: string,
): string[] {
  const front = resolveMainImageKey(profileImageKeys, mainImageKey);
  return front ? [front] : [];
}

async function defaultClient(deps: TryOnDeps): Promise<TryOnClient> {
  const loadConfig = deps.loadConfig ?? loadTryOnConfig;
  const config = await loadConfig();
  return createGeminiTryOnClient(config, deps.fetchImpl ?? fetch);
}

async function readImage(
  store: ObjectStore,
  objectKey: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  let original: { bytes: Uint8Array; contentType?: string };
  try {
    original = await store.getObject(objectKey);
  } catch (error) {
    throw mapReadError(error, objectKey);
  }

  if (!original.bytes?.length) {
    throw new PermanentProcessingError(`Image ${objectKey} is empty.`);
  }
  if (original.bytes.length > MAX_UPLOAD_BYTES) {
    throw new PermanentProcessingError(
      `Image exceeds the ${MAX_UPLOAD_BYTES} byte limit: ${objectKey}`,
    );
  }

  return {
    bytes: original.bytes,
    contentType: original.contentType?.trim() || 'application/octet-stream',
  };
}

async function invokeClient(
  client: TryOnClient,
  images: TryOnImage[],
  prompt: string,
): Promise<Uint8Array> {
  let rendered: Uint8Array;
  try {
    rendered = await client.render(images, prompt);
  } catch (error) {
    if (
      error instanceof PermanentProcessingError ||
      error instanceof RetryableProcessingError
    ) {
      throw error;
    }
    throw toRetryable(error, 'Outfit try-on failed');
  }

  if (!detectGeminiImageMimeType(rendered)) {
    throw new PermanentProcessingError(
      'Outfit try-on did not return a PNG or JPEG image.',
    );
  }

  return rendered;
}

async function generateTryOnPng(
  images: TryOnImage[],
  config: GeminiTryOnConfig,
  fetchImpl: typeof fetch,
  prompt = TRY_ON_PROMPT,
): Promise<Uint8Array> {
  const parts: Array<Record<string, unknown>> = [];
  for (const image of images) {
    const mimeType = resolveGeminiImageMimeType(image.bytes, image.contentType);
    parts.push({ text: image.label });
    parts.push({
      inlineData: {
        mimeType,
        data: Buffer.from(image.bytes).toString('base64'),
      },
    });
  }
  parts.push({ text: prompt });

  const body = {
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: {
        aspectRatio: '3:4',
        imageSize: '1K',
      },
    },
  };

  const response = await fetchGeminiGenerateContent(config, body, fetchImpl, {
    stage: 'try-on',
    label: 'Gemini try-on',
    networkErrorMessage: 'Gemini try-on request failed',
  });

  let payload: unknown;
  try {
    payload = JSON.parse(await response.text());
  } catch {
    throw new PermanentProcessingError('Gemini try-on returned a non-JSON body.');
  }

  const blocked = geminiBlockReason(payload);
  if (blocked) {
    throw new PermanentProcessingError(
      `Gemini blocked the try-on request (${blocked})`,
    );
  }

  const rendered = extractGeminiInlineImage(payload);
  if (!rendered?.length) {
    throw new PermanentProcessingError(
      'Gemini did not return an image for try-on.',
    );
  }

  return rendered;
}

function mapReadError(error: unknown, objectKey: string): never {
  if (
    error instanceof PermanentProcessingError ||
    error instanceof RetryableProcessingError
  ) {
    throw error;
  }

  const name = error instanceof Error ? error.name : '';
  if (name === 'NoSuchKey' || name === 'NotFound') {
    throw new PermanentProcessingError(`Image not found: ${objectKey}`);
  }

  throw toRetryable(error, `Failed to read image ${objectKey}`);
}

function toRetryable(error: unknown, fallback: string): RetryableProcessingError {
  if (error instanceof RetryableProcessingError) {
    return error;
  }
  return new RetryableProcessingError(
    error instanceof Error ? error.message : fallback,
    error,
  );
}
