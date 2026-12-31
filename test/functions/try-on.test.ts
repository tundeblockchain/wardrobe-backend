import { PermanentProcessingError, RetryableProcessingError } from '../../src/functions/processing/errors';
import {
  matchingTryOnPoses,
  selectTryOnPose,
  TRY_ON_POSE_NEGATIVE_INSTRUCTION,
  TRY_ON_POSE_SHARED_FRAMING,
  TRY_ON_POSES,
} from '../../src/functions/processing/try-on-pose';
import {
  createGeminiTryOnClient,
  DEFAULT_GEMINI_MODEL,
  geminiGenerateContentUrl,
  loadTryOnConfig,
  parseTryOnSecret,
  runItemTryOn,
  runOutfitTryOn,
  runWishTryOn,
  selectTryOnProfileImageKeys,
  type TryOnClient,
} from '../../src/functions/processing/try-on';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x01]);
const PNG_BASE64 = Buffer.from(PNG).toString('base64');
const DEFAULT_ENDPOINT = geminiGenerateContentUrl(DEFAULT_GEMINI_MODEL);

const USER_ID = 'firebase-uid-owner';
const OUTFIT_ID = 'outfit_xyz123ab';
const PROFILE_KEY = 'shared/ai-profiles/generic/alex/front.png';
const GARMENT_KEY = `users/${USER_ID}/items/item_top123abcd/processed.png`;
const RENDER_KEY = `users/${USER_ID}/outfits/${OUTFIT_ID}/render.png`;

function expectSeededFashionPose(prompt: string, seed?: string): void {
  const hits = matchingTryOnPoses(prompt);
  expect(hits).toHaveLength(1);
  if (seed !== undefined) {
    expect(hits[0]?.id).toBe(selectTryOnPose(seed).id);
  }
  expect(prompt).toContain(TRY_ON_POSE_SHARED_FRAMING);
  expect(prompt).toMatch(/20-30 degrees/);
  expect(prompt).toContain('head to feet');
  expect(prompt).toContain(TRY_ON_POSE_NEGATIVE_INSTRUCTION);
}

function capturingTryOnClient(): {
  client: TryOnClient;
  prompt: () => string;
} {
  let renderedPrompt = '';
  return {
    client: {
      async render(_images, prompt) {
        renderedPrompt = prompt ?? '';
        return PNG;
      },
    },
    prompt: () => renderedPrompt,
  };
}

function jpegStore() {
  return {
    async getObject() {
      return { bytes: JPEG, contentType: 'image/jpeg' };
    },
    async putObject() {},
  };
}

function geminiImageResponse(data = PNG_BASE64): string {
  return JSON.stringify({
    candidates: [
      {
        content: {
          parts: [{ inlineData: { mimeType: 'image/png', data } }],
        },
        finishReason: 'STOP',
      },
    ],
  });
}

describe('parseTryOnSecret', () => {
  it('defaults try-on to gemini-3.1-flash-image, not legacy 2.5 flash-image', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.1-flash-image');
    expect(DEFAULT_GEMINI_MODEL).not.toBe('gemini-2.5-flash-image');
  });

  it('accepts a plain Gemini API key and fills default model + endpoint', () => {
    expect(parseTryOnSecret('  gemini-key  ')).toEqual({
      apiKey: 'gemini-key',
      model: DEFAULT_GEMINI_MODEL,
      endpoint: DEFAULT_ENDPOINT,
    });
  });

  it('accepts JSON with apiKey, model, and endpoint', () => {
    expect(
      parseTryOnSecret(
        JSON.stringify({
          apiKey: 'json-key',
          model: 'gemini-3.1-flash-image',
          endpoint:
            'https://generativelanguage.googleapis.com/v1/models/gemini-3.1-flash-image:generateContent',
        }),
      ),
    ).toEqual({
      apiKey: 'json-key',
      model: 'gemini-3.1-flash-image',
      endpoint: geminiGenerateContentUrl('gemini-3.1-flash-image'),
    });
  });

  it('treats a missing apiKey as retryable so an empty placeholder can be filled', () => {
    expect(() => parseTryOnSecret('{}')).toThrow(RetryableProcessingError);
  });
});

describe('loadTryOnConfig', () => {
  const originalArn = process.env.GEMINI_TRY_ON_SECRET_ARN;
  const originalModel = process.env.GEMINI_TRY_ON_MODEL;
  const originalEndpoint = process.env.GEMINI_TRY_ON_ENDPOINT;

  afterEach(() => {
    if (originalArn === undefined) {
      delete process.env.GEMINI_TRY_ON_SECRET_ARN;
    } else {
      process.env.GEMINI_TRY_ON_SECRET_ARN = originalArn;
    }
    if (originalModel === undefined) {
      delete process.env.GEMINI_TRY_ON_MODEL;
    } else {
      process.env.GEMINI_TRY_ON_MODEL = originalModel;
    }
    if (originalEndpoint === undefined) {
      delete process.env.GEMINI_TRY_ON_ENDPOINT;
    } else {
      process.env.GEMINI_TRY_ON_ENDPOINT = originalEndpoint;
    }
  });

  it('throws retryable when the secret ARN is missing', async () => {
    delete process.env.GEMINI_TRY_ON_SECRET_ARN;
    await expect(loadTryOnConfig(async () => 'key')).rejects.toThrow(
      RetryableProcessingError,
    );
  });

  it('lets GEMINI_TRY_ON_MODEL override the secret model', async () => {
    process.env.GEMINI_TRY_ON_SECRET_ARN = 'arn:secret';
    process.env.GEMINI_TRY_ON_MODEL = 'gemini-override';
    delete process.env.GEMINI_TRY_ON_ENDPOINT;

    await expect(loadTryOnConfig(async () => 'plain-key')).resolves.toEqual({
      apiKey: 'plain-key',
      model: 'gemini-override',
      endpoint: geminiGenerateContentUrl('gemini-override'),
    });
  });
});

describe('runOutfitTryOn', () => {
  it('reads profile + garment images, calls Gemini, and writes render.png', async () => {
    const gets: string[] = [];
    const puts: Array<{ key: string; type: string }> = [];

    const imageKey = await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject(objectKey, _bytes, contentType) {
            puts.push({ key: objectKey, type: contentType });
          },
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(imageKey).toBe(RENDER_KEY);
    expect(gets).toEqual([PROFILE_KEY, GARMENT_KEY]);
    expect(puts).toEqual([{ key: RENDER_KEY, type: 'image/png' }]);
  });

  it('sends only the cover photo per garment even when extras exist (WARDROBE-307)', async () => {
    const topCover = `users/${USER_ID}/uploads/tee-front.jpg`;
    const topBack = `users/${USER_ID}/uploads/tee-back.jpg`;
    const bottomCover = `users/${USER_ID}/uploads/jeans-front.jpg`;
    const bottomBack = `users/${USER_ID}/uploads/jeans-back.jpg`;
    const gets: string[] = [];
    let labels: string[] = [];

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [
          {
            slot: 'TOP',
            objectKey: topCover,
            extraObjectKeys: [topBack],
            category: 'TOP',
            name: 'Tee',
          },
          {
            slot: 'BOTTOM',
            objectKey: bottomCover,
            extraObjectKeys: [bottomBack],
            category: 'BOTTOM',
            name: 'Jeans',
          },
        ],
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render(images) {
            labels = images.map((image) => image.label);
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([PROFILE_KEY, topCover, bottomCover]);
    expect(gets).not.toContain(topBack);
    expect(gets).not.toContain(bottomBack);
    expect(labels.filter((label) => label.includes('Garment'))).toHaveLength(2);
    expect(labels.some((label) => label.includes('photo '))).toBe(false);
  });

  it('writes a unique renders/{renderId}.png key so earlier try-ons are kept', async () => {
    const puts: string[] = [];
    const renderId = 'rend_hist01abcd';
    const uniqueKey = `users/${USER_ID}/outfits/${OUTFIT_ID}/renders/${renderId}.png`;

    const imageKey = await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        renderId,
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject(objectKey) {
            puts.push(objectKey);
          },
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(imageKey).toBe(uniqueKey);
    expect(puts).toEqual([uniqueKey]);
    expect(imageKey).not.toBe(RENDER_KEY);
  });
});

describe('runWishTryOn', () => {
  const WISH_ID = 'wish_abc123xyz0';

  it('writes users/{uid}/wishlist/{wishId}/renders/{renderId}.png', async () => {
    const puts: string[] = [];
    const renderId = 'rend_wish01abcd';
    const uniqueKey = `users/${USER_ID}/wishlist/${WISH_ID}/renders/${renderId}.png`;

    const imageKey = await runWishTryOn(
      {
        userId: USER_ID,
        wishId: WISH_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'OUTERWEAR', objectKey: GARMENT_KEY }],
        renderId,
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject(objectKey) {
            puts.push(objectKey);
          },
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(imageKey).toBe(uniqueKey);
    expect(puts).toEqual([uniqueKey]);
  });

  it('sends every wish photo as a Gemini reference (WARDROBE-306)', async () => {
    const cover = `users/${USER_ID}/wishlist/uploads/coat-front.jpg`;
    const back = `users/${USER_ID}/wishlist/uploads/coat-back.jpg`;
    const gets: string[] = [];

    await runWishTryOn(
      {
        userId: USER_ID,
        wishId: WISH_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [
          {
            slot: 'OUTERWEAR',
            objectKey: cover,
            extraObjectKeys: [back],
            category: 'OUTERWEAR',
            name: 'Coat',
          },
        ],
        renderId: 'rend_wish01abcd',
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([PROFILE_KEY, cover, back]);
  });

  it('sends one seeded fashion pose in the Gemini prompt (WARDROBE-304)', async () => {
    const capture = capturingTryOnClient();
    const renderId = 'rend_wish01abcd';

    await runWishTryOn(
      {
        userId: USER_ID,
        wishId: WISH_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'OUTERWEAR', objectKey: GARMENT_KEY }],
        renderId,
      },
      { store: jpegStore(), client: capture.client },
    );

    expectSeededFashionPose(capture.prompt(), renderId);
  });
});

describe('runItemTryOn', () => {
  const ITEM_ID = 'item_top123abcd';

  it('writes users/{uid}/items/{itemId}/renders/{renderId}.png', async () => {
    const puts: string[] = [];
    const renderId = 'rend_item01abcd';
    const uniqueKey = `users/${USER_ID}/items/${ITEM_ID}/renders/${renderId}.png`;

    const imageKey = await runItemTryOn(
      {
        userId: USER_ID,
        itemId: ITEM_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        renderId,
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject(objectKey) {
            puts.push(objectKey);
          },
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(imageKey).toBe(uniqueKey);
    expect(puts).toEqual([uniqueKey]);
  });

  it('sends every item photo as a Gemini reference (WARDROBE-306)', async () => {
    const cover = `users/${USER_ID}/uploads/front.jpg`;
    const back = `users/${USER_ID}/uploads/back.jpg`;
    const detail = `users/${USER_ID}/uploads/detail.jpg`;
    const gets: string[] = [];
    let labels: string[] = [];

    await runItemTryOn(
      {
        userId: USER_ID,
        itemId: ITEM_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [
          {
            slot: 'TOP',
            objectKey: cover,
            extraObjectKeys: [back, detail],
            category: 'TOP',
            name: 'Tee',
          },
        ],
        renderId: 'rend_item01abcd',
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render(images) {
            labels = images.map((image) => image.label);
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([PROFILE_KEY, cover, back, detail]);
    expect(labels.filter((label) => label.includes('Garment'))).toHaveLength(3);
    expect(labels.some((label) => label.includes('photo 1 of 3'))).toBe(true);
    expect(labels.some((label) => label.includes('photo 3 of 3'))).toBe(true);
  });

  it('sends one seeded fashion pose in the Gemini prompt (WARDROBE-304)', async () => {
    const capture = capturingTryOnClient();
    const renderId = 'rend_item01abcd';

    await runItemTryOn(
      {
        userId: USER_ID,
        itemId: ITEM_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        renderId,
      },
      { store: jpegStore(), client: capture.client },
    );

    expectSeededFashionPose(capture.prompt(), renderId);
  });

  it('uses the same pose for the same render id and spreads different ids', async () => {
    const first = capturingTryOnClient();
    const second = capturingTryOnClient();
    const other = capturingTryOnClient();
    const renderId = 'rend_item01abcd';
    const otherId = 'rend_item99zzzz';
    const base = {
      userId: USER_ID,
      itemId: ITEM_ID,
      profileImageKeys: [PROFILE_KEY],
      garmentImages: [{ slot: 'TOP' as const, objectKey: GARMENT_KEY }],
    };

    await runItemTryOn(
      { ...base, renderId },
      { store: jpegStore(), client: first.client },
    );
    await runItemTryOn(
      { ...base, renderId },
      { store: jpegStore(), client: second.client },
    );
    await runItemTryOn(
      { ...base, renderId: otherId },
      { store: jpegStore(), client: other.client },
    );

    expect(first.prompt()).toBe(second.prompt());
    expectSeededFashionPose(first.prompt(), renderId);
    expectSeededFashionPose(other.prompt(), otherId);

    const seen = new Set<string>();
    for (const pose of TRY_ON_POSES) {
      const capture = capturingTryOnClient();
      let seed = '';
      for (let i = 0; i < 200; i += 1) {
        seed = `rend_spread${pose.id}${i}`;
        if (selectTryOnPose(seed).id === pose.id) {
          break;
        }
      }
      await runItemTryOn(
        { ...base, renderId: seed },
        { store: jpegStore(), client: capture.client },
      );
      expectSeededFashionPose(capture.prompt(), seed);
      seen.add(matchingTryOnPoses(capture.prompt())[0]?.id ?? '');
    }
    expect(seen.size).toBe(TRY_ON_POSES.length);
  });
});

describe('runOutfitTryOn (Gemini output)', () => {
  it('accepts a JPEG from Gemini 3.1 flash-image and stores it as image/jpeg', async () => {
    const puts: Array<{ key: string; type: string }> = [];

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject(objectKey, _bytes, contentType) {
            puts.push({ key: objectKey, type: contentType });
          },
        },
        client: {
          async render() {
            return JPEG;
          },
        },
      },
    );

    expect(puts).toEqual([{ key: RENDER_KEY, type: 'image/jpeg' }]);
  });

  it('fails permanently when Gemini returns non-image bytes', async () => {
    await expect(
      runOutfitTryOn(
        {
          userId: USER_ID,
          outfitId: OUTFIT_ID,
          profileImageKeys: [PROFILE_KEY],
          garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        },
        {
          store: {
            async getObject() {
              return { bytes: JPEG, contentType: 'image/jpeg' };
            },
            async putObject() {},
          },
          client: {
            async render() {
              return Uint8Array.from([0x00, 0x01, 0x02]);
            },
          },
        },
      ),
    ).rejects.toThrow('Outfit try-on did not return a PNG or JPEG image.');
  });

  it('grounds Gemini in outfit categories and omits jeans when a dress is present', async () => {
    const dressKey = `users/${USER_ID}/items/item_dress/processed.png`;
    const jeansKey = `users/${USER_ID}/items/item_jeans/processed.png`;
    const gets: string[] = [];
    let renderedLabels: string[] = [];
    let renderedPrompt = '';

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [
          {
            slot: 'DRESS',
            objectKey: dressKey,
            category: 'DRESS',
            subcategory: 'DRESS',
            name: 'Midi dress',
          },
          {
            slot: 'BOTTOM',
            objectKey: jeansKey,
            category: 'BOTTOM',
            subcategory: 'JEANS',
            name: 'Blue jeans',
          },
        ],
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render(images, prompt) {
            renderedLabels = images.map((image) => image.label);
            renderedPrompt = prompt ?? '';
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([PROFILE_KEY, dressKey]);
    expect(gets).not.toContain(jeansKey);
    expect(renderedLabels).toEqual([
      'Person identity reference — use for face and body only, not as the output canvas',
      'Garment appearance reference — slot=DRESS; category=DRESS; subcategory=DRESS; name=Midi dress — reconstruct on the body, do not paste this image',
    ]);
    expect(renderedPrompt).toContain('slot=DRESS; category=DRESS; subcategory=DRESS; name=Midi dress');
    expect(renderedPrompt).toContain('slot=BOTTOM; category=BOTTOM; subcategory=JEANS; name=Blue jeans');
    expect(renderedPrompt).toContain('do not put jeans on a dress');
    expect(renderedPrompt).toContain('Do not put jeans on a dress.');
    expect(renderedPrompt).toContain('Do not overlay, paste, collage, or composite');
    expectSeededFashionPose(renderedPrompt);
  });

  it('sends one seeded fashion pose in the Gemini prompt (WARDROBE-304)', async () => {
    const capture = capturingTryOnClient();
    const renderId = 'rend_outf01abcd';

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        renderId,
      },
      { store: jpegStore(), client: capture.client },
    );

    expectSeededFashionPose(capture.prompt(), renderId);
  });

  it('includes AI profile body context in the Gemini prompt and omits empty fields', async () => {
    let renderedPrompt = '';

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY, category: 'TOP' }],
        profileBody: {
          heightCm: 175,
          clothingSize: 'M',
          braSize: '34B',
          ageYears: 28,
        },
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render(_images, prompt) {
            renderedPrompt = prompt ?? '';
            return PNG;
          },
        },
      },
    );

    expect(renderedPrompt).toContain('- height: 175 cm');
    expect(renderedPrompt).toContain('- clothing size: M');
    expect(renderedPrompt).toContain('- bra size: 34B');
    expect(renderedPrompt).toContain('- age: 28 years');
    expect(renderedPrompt).not.toContain('weight');
    expect(renderedPrompt).not.toContain('bust');
  });

  it('does not fail try-on when profile body context is omitted', async () => {
    let renderedPrompt = '';

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
      },
      {
        store: {
          async getObject() {
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render(_images, prompt) {
            renderedPrompt = prompt ?? '';
            return PNG;
          },
        },
      },
    );

    expect(renderedPrompt).not.toContain('Person body context');
  });

  it('sends only the frontal profile image when several references exist', async () => {
    const sideKey = 'shared/ai-profiles/generic/alex/side.png';
    const gets: string[] = [];

    await runOutfitTryOn(
      {
        userId: USER_ID,
        outfitId: OUTFIT_ID,
        profileImageKeys: [sideKey, PROFILE_KEY],
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([PROFILE_KEY, GARMENT_KEY]);
    expect(gets).not.toContain(sideKey);
  });

  it('prefers mainImageKey over a front.* filename for try-on', async () => {
    const sideKey = 'users/uid/ai-profiles/p/side.jpg';
    const frontKey = 'users/uid/ai-profiles/p/front.jpg';
    const gets: string[] = [];

    expect(selectTryOnProfileImageKeys([sideKey, frontKey], sideKey)).toEqual([
      sideKey,
    ]);
    expect(selectTryOnProfileImageKeys([sideKey, frontKey])).toEqual([frontKey]);

    await runItemTryOn(
      {
        userId: USER_ID,
        itemId: 'item_top123abcd',
        profileImageKeys: [sideKey, frontKey],
        mainImageKey: sideKey,
        garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
      },
      {
        store: {
          async getObject(objectKey) {
            gets.push(objectKey);
            return { bytes: JPEG, contentType: 'image/jpeg' };
          },
          async putObject() {},
        },
        client: {
          async render() {
            return PNG;
          },
        },
      },
    );

    expect(gets).toEqual([sideKey, GARMENT_KEY]);
    expect(gets).not.toContain(frontKey);
  });

  it('fails permanently when the profile has no reference images', async () => {
    await expect(
      runOutfitTryOn(
        {
          userId: USER_ID,
          outfitId: OUTFIT_ID,
          profileImageKeys: [],
          garmentImages: [{ slot: 'TOP', objectKey: GARMENT_KEY }],
        },
        {
          client: { async render() { return PNG; } },
          store: {
            async getObject() {
              return { bytes: JPEG, contentType: 'image/jpeg' };
            },
            async putObject() {},
          },
        },
      ),
    ).rejects.toThrow(
      'Virtual Profile has no reference images to render against.',
    );
  });
});

describe('createGeminiTryOnClient', () => {
  it('posts generateContent with labeled inline images and extracts the PNG', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => geminiImageResponse(),
    }));

    const client = createGeminiTryOnClient(
      {
        apiKey: 'gemini-key',
        model: DEFAULT_GEMINI_MODEL,
        endpoint: DEFAULT_ENDPOINT,
      },
      fetchImpl as unknown as typeof fetch,
    );

    const prompt =
      'Wear only the listed outfit pieces. Do not put jeans on a dress.';
    await expect(
      client.render(
        [
          { label: 'Person reference 1', bytes: JPEG, contentType: 'image/jpeg' },
          {
            label: 'Garment slot=TOP; category=TOP; subcategory=TSHIRT',
            bytes: PNG,
            contentType: 'image/png',
          },
        ],
        prompt,
      ),
    ).resolves.toEqual(PNG);

    expect(fetchImpl).toHaveBeenCalledWith(
      `${DEFAULT_ENDPOINT}?key=gemini-key`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
      }),
    );
    const fetchCall = fetchImpl.mock.calls[0] as unknown as [
      string,
      { body?: string },
    ];
    const body = JSON.parse(fetchCall[1]?.body ?? '{}') as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
      generationConfig?: {
        responseModalities?: string[];
        imageConfig?: { aspectRatio?: string; imageSize?: string };
      };
    };
    expect(body.contents[0].parts.length).toBe(5);
    expect(body.contents[0].parts[0]).toEqual({
      text: 'Person reference 1',
    });
    expect(body.contents[0].parts[2]).toEqual({
      text: 'Garment slot=TOP; category=TOP; subcategory=TSHIRT',
    });
    expect(body.contents[0].parts[4]).toEqual({ text: prompt });
    expect(body.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '3:4', imageSize: '1K' },
    });
  });

  it('extracts a JPEG when Gemini 3.1 flash-image returns image/jpeg', async () => {
    const jpegBase64 = Buffer.from(JPEG).toString('base64');
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { mimeType: 'image/jpeg', data: jpegBase64 } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        }),
    }));

    const client = createGeminiTryOnClient(
      {
        apiKey: 'gemini-key',
        model: DEFAULT_GEMINI_MODEL,
        endpoint: DEFAULT_ENDPOINT,
      },
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      client.render(
        [{ label: 'Person reference 1', bytes: JPEG, contentType: 'image/jpeg' }],
        'Generate a new fashion photograph.',
      ),
    ).resolves.toEqual(JPEG);
  });

  it('marks safety blocks as permanent failures', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }),
    }));

    const client = createGeminiTryOnClient(
      {
        apiKey: 'gemini-key',
        model: DEFAULT_GEMINI_MODEL,
        endpoint: DEFAULT_ENDPOINT,
      },
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      client.render([
        { label: 'Person reference 1', bytes: JPEG, contentType: 'image/jpeg' },
      ]),
    ).rejects.toThrow(PermanentProcessingError);
  });

  it('retries 429 / 5xx Gemini responses', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 429,
      text: async () => 'rate limited',
    }));

    const client = createGeminiTryOnClient(
      {
        apiKey: 'gemini-key',
        model: DEFAULT_GEMINI_MODEL,
        endpoint: DEFAULT_ENDPOINT,
      },
      fetchImpl as unknown as typeof fetch,
    );

    await expect(
      client.render([
        { label: 'Person reference 1', bytes: JPEG, contentType: 'image/jpeg' },
      ]),
    ).rejects.toThrow(RetryableProcessingError);
  });
});
