import { lookupShoppingCacheKey, SHOPPING_QUERY_VERSION } from '../../src/functions/shopping-links/cache';
import {
  DEFAULT_OPENAI_SHOPPING_ENDPOINT,
  DEFAULT_OPENAI_SHOPPING_MODEL,
  composeShoppingQuery,
  createOpenAiKeywordExtractor,
  fallbackShoppingQuery,
  garmentAttributesFromOpenAiResponse,
  itemMetadataForKeywords,
  keywordsFromOpenAiResponse,
  parseOpenAiShoppingSecret,
  preferredItemImageKey,
  sanitizeKeywords,
} from '../../src/functions/shopping-links/keywords';
import { DynamoItem } from '../../src/shared/types';

function clothingItem(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: 'WARDROBE#wd_1',
    SK: 'ITEM#item_1',
    entityType: 'ITEM',
    userId: 'uid',
    wardrobeId: 'wd_1',
    itemId: 'item_1',
    name: 'Black Nike T-Shirt',
    category: 'TOP',
    subcategory: 'TSHIRT',
    colours: ['BLACK'],
    brand: 'Nike',
    originalKey: 'users/uid/uploads/photo.jpg',
    processedKey: 'users/uid/items/item_1/processed.png',
    createdAt: '2026-09-16T00:00:00.000Z',
    updatedAt: '2026-09-16T00:00:00.000Z',
    ...overrides,
  };
}

function openAiEnvelope(content: unknown) {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  return { choices: [{ message: { content: text } }] };
}

describe('parseOpenAiShoppingSecret', () => {
  const previousEndpoint = process.env.OPENAI_SHOPPING_ENDPOINT;
  const previousModel = process.env.OPENAI_SHOPPING_MODEL;

  afterEach(() => {
    if (previousEndpoint === undefined) {
      delete process.env.OPENAI_SHOPPING_ENDPOINT;
    } else {
      process.env.OPENAI_SHOPPING_ENDPOINT = previousEndpoint;
    }
    if (previousModel === undefined) {
      delete process.env.OPENAI_SHOPPING_MODEL;
    } else {
      process.env.OPENAI_SHOPPING_MODEL = previousModel;
    }
  });

  it('accepts a raw API key and defaults model/endpoint', () => {
    expect(parseOpenAiShoppingSecret(' sk-raw ')).toEqual({
      apiKey: 'sk-raw',
      model: DEFAULT_OPENAI_SHOPPING_MODEL,
      endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
    });
  });

  it('accepts JSON apiKey / model / endpoint', () => {
    expect(
      parseOpenAiShoppingSecret(
        JSON.stringify({
          api_key: 'sk-json',
          model: 'gpt-4o',
          endpoint: 'https://openai.example/v1/chat/completions',
        }),
      ),
    ).toEqual({
      apiKey: 'sk-json',
      model: 'gpt-4o',
      endpoint: 'https://openai.example/v1/chat/completions',
    });
  });

  it('rejects empty, placeholder, and missing apiKey secrets', () => {
    expect(() => parseOpenAiShoppingSecret('')).toThrow('empty');
    expect(() => parseOpenAiShoppingSecret('placeholder-key')).toThrow('placeholder');
    expect(() =>
      parseOpenAiShoppingSecret(JSON.stringify({ model: 'gpt-4o-mini' })),
    ).toThrow('missing apiKey');
  });
});

describe('keywordsFromOpenAiResponse / sanitizeKeywords', () => {
  it('reads chat completions JSON keywords', () => {
    expect(
      keywordsFromOpenAiResponse(
        openAiEnvelope({
          keywords: ['Black Nike T-Shirt', 'mens black crew neck tee', 'Black Nike T-Shirt'],
        }),
      ),
    ).toEqual(['Black Nike T-Shirt', 'mens black crew neck tee']);
  });

  it('drops empty and overly long phrases', () => {
    expect(sanitizeKeywords(['', 'ok tee', 'x'.repeat(81)])).toEqual(['ok tee']);
  });
});

describe('item metadata + preferred image key', () => {
  it('changes the shopping cache key when photo order changes', () => {
    const front = 'users/uid/uploads/front.jpg';
    const back = 'users/uid/uploads/back.jpg';
    const coverFirst = lookupShoppingCacheKey(
      clothingItem({
        originalKey: front,
        imageKeys: [front, back],
      }),
      'uid',
    );
    const backFirst = lookupShoppingCacheKey(
      clothingItem({
        originalKey: back,
        imageKeys: [back, front],
      }),
      'uid',
    );
    expect(coverFirst).not.toBe(backFirst);
  });

  it('uses the WARDROBE-306 cover photo, not processedKey', () => {
    expect(preferredItemImageKey(clothingItem())).toBe(
      'users/uid/uploads/photo.jpg',
    );
    expect(
      preferredItemImageKey(
        clothingItem({
          processedKey: 'users/uid/items/item_1/processed.png',
          originalKey: 'users/uid/uploads/back.jpg',
          imageKeys: [
            'users/uid/uploads/cover.jpg',
            'users/uid/uploads/back.jpg',
          ],
        }),
      ),
    ).toBe('users/uid/uploads/cover.jpg');
  });

  it('uses wish imageKeys[0] as the cover even when originalKey is stale', () => {
    const wish: DynamoItem = {
      PK: 'USER#uid',
      SK: 'WISH#wish_1',
      entityType: 'WISH',
      userId: 'uid',
      wishId: 'wish_1',
      itemId: 'wish_1',
      wardrobeId: '',
      name: 'Latex Dress',
      category: 'DRESS',
      originalKey: 'users/uid/wishlist/uploads/back.jpg',
      imageKeys: [
        'users/uid/wishlist/uploads/cover.jpg',
        'users/uid/wishlist/uploads/back.jpg',
      ],
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };
    expect(preferredItemImageKey(wish)).toBe(
      'users/uid/wishlist/uploads/cover.jpg',
    );
  });

  it('uses wish name, category, and originalKey the same way as an item', () => {
    const wish: DynamoItem = {
      PK: 'USER#uid',
      SK: 'WISH#wish_1',
      entityType: 'WISH',
      userId: 'uid',
      wishId: 'wish_1',
      itemId: 'wish_1',
      wardrobeId: '',
      name: 'Navy zip hoodie',
      category: 'TOP',
      subcategory: 'HOODIE',
      originalKey: 'users/uid/wishlist/uploads/hoodie.jpg',
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };
    expect(itemMetadataForKeywords(wish)).toEqual({
      name: 'Navy zip hoodie',
      category: 'TOP',
      subcategory: 'HOODIE',
      colours: undefined,
      brand: undefined,
    });
    expect(preferredItemImageKey(wish)).toBe(
      'users/uid/wishlist/uploads/hoodie.jpg',
    );
    expect(
      preferredItemImageKey({ ...wish, originalKey: undefined }),
    ).toBeUndefined();
    expect(preferredItemImageKey({ ...wish, processedKey: 'users/uid/x.png' })).toBe(
      'users/uid/wishlist/uploads/hoodie.jpg',
    );
  });

  it('falls back to AI detections when user fields are missing', () => {
    expect(
      itemMetadataForKeywords(
        clothingItem({
          subcategory: undefined,
          colours: undefined,
          ai: { detectedSubcategory: 'HOODIE', detectedColours: ['NAVY'] },
        }),
      ),
    ).toEqual(
      expect.objectContaining({
        subcategory: 'HOODIE',
        colours: ['NAVY'],
        brand: 'Nike',
      }),
    );
  });

  it('passes notes, description, material, pattern, trim and length to the extractor', () => {
    const wish = itemMetadataForKeywords({
      PK: 'USER#uid',
      SK: 'WISH#wish_1',
      entityType: 'WISH',
      userId: 'uid',
      wishId: 'wish_1',
      itemId: 'wish_1',
      wardrobeId: '',
      name: 'Latex Dress',
      category: 'DRESS',
      notes: 'burgundy latex slip mini with a black lace hem',
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    });
    expect(wish).toEqual(
      expect.objectContaining({
        name: 'Latex Dress',
        category: 'DRESS',
        notes: 'burgundy latex slip mini with a black lace hem',
      }),
    );

    expect(
      itemMetadataForKeywords(
        clothingItem({
          name: 'Latex Dress',
          category: 'DRESS',
          colours: ['BURGUNDY'],
          brand: undefined,
          description: 'oxblood PU slip',
          material: 'latex',
          pattern: 'solid',
          trim: 'black lace hem',
          length: 'mini',
        }),
      ),
    ).toEqual(
      expect.objectContaining({
        name: 'Latex Dress',
        colours: ['BURGUNDY'],
        description: 'oxblood PU slip',
        material: 'latex',
        pattern: 'solid',
        trim: 'black lace hem',
        length: 'mini',
      }),
    );

    expect(
      itemMetadataForKeywords(
        clothingItem({
          material: undefined,
          pattern: undefined,
          trim: undefined,
          length: undefined,
          ai: {
            detectedMaterial: 'silk',
            detectedPattern: 'floral',
            detectedTrim: 'bow',
            detectedLength: 'midi',
          },
        }),
      ),
    ).toEqual(
      expect.objectContaining({
        material: 'silk',
        pattern: 'floral',
        trim: 'bow',
        length: 'midi',
      }),
    );
  });
});

describe('composeShoppingQuery / fallbackShoppingQuery', () => {
  const latexDress: DynamoItem = {
    PK: 'USER#uid',
    SK: 'WISH#wish_latex',
    entityType: 'WISH',
    userId: 'uid',
    wishId: 'wish_latex',
    itemId: 'wish_latex',
    wardrobeId: '',
    name: 'Latex Dress',
    category: 'DRESS',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
  };

  it('keeps colour, material, length and lace hem for a burgundy latex slip mini', () => {
    const query = composeShoppingQuery(
      {
        colour: 'burgundy',
        material: 'latex',
        garmentType: 'slip dress',
        length: 'mini',
        detail: 'black lace hem',
      },
      latexDress,
    );
    expect(query.toLowerCase()).toContain('burgundy');
    expect(query.toLowerCase()).toContain('latex');
    expect(query.toLowerCase()).toContain('mini');
    expect(query.toLowerCase()).toContain('slip');
    expect(query.toLowerCase()).toContain('lace');
    expect(query.toLowerCase()).toContain('hem');
    expect(query.toLowerCase()).toContain('dress');
  });

  it('does not let category replace the title when analysis is missing', () => {
    expect(fallbackShoppingQuery(latexDress)).toBe('Latex Dress');
    expect(composeShoppingQuery({}, latexDress).toLowerCase()).toContain(
      'latex',
    );
    expect(composeShoppingQuery({}, latexDress)).not.toBe('DRESS');
  });

  it('puts latex, burgundy and mini into Latex Dress keywords from stored attributes', () => {
    const wishQuery = composeShoppingQuery(
      {},
      {
        ...latexDress,
        notes: 'burgundy latex slip mini with a black lace hem',
      },
      ['dress'],
    );
    expect(wishQuery.toLowerCase()).toContain('latex');
    expect(wishQuery.toLowerCase()).toContain('burgundy');
    expect(wishQuery.toLowerCase()).toContain('mini');

    const itemQuery = composeShoppingQuery(
      {},
      clothingItem({
        name: 'Latex Dress',
        category: 'DRESS',
        colours: ['BURGUNDY'],
        material: 'latex',
        pattern: 'solid',
        trim: 'black lace hem',
        length: 'mini',
        description: 'burgundy latex slip mini',
      }),
      ['dress'],
    );
    expect(itemQuery.toLowerCase()).toContain('latex');
    expect(itemQuery.toLowerCase()).toContain('burgundy');
    expect(itemQuery.toLowerCase()).toContain('mini');
  });

  it('includes the bumped query version in the shopping cache key', () => {
    const withoutNotes = lookupShoppingCacheKey(clothingItem(), 'uid');
    const withNotes = lookupShoppingCacheKey(
      clothingItem({ notes: 'burgundy latex mini' }),
      'uid',
    );
    expect(SHOPPING_QUERY_VERSION).toBe('v5-preferred');
    expect(withoutNotes).toMatch(/^[a-f0-9]{64}$/);
    expect(withNotes).not.toBe(withoutNotes);
  });
});

describe('garmentAttributesFromOpenAiResponse', () => {
  it('reads colour, material, length and trim aliases', () => {
    expect(
      garmentAttributesFromOpenAiResponse(
        openAiEnvelope({
          color: 'oxblood',
          material: 'latex',
          garment_type: 'slip mini dress',
          silhouette: 'mini',
          trim: 'black lace hem',
          keywords: ['oxblood latex mini dress'],
        }),
      ),
    ).toEqual({
      colour: 'oxblood',
      material: 'latex',
      garmentType: 'slip mini dress',
      length: 'mini',
      detail: 'black lace hem',
    });
  });
});

describe('createOpenAiKeywordExtractor', () => {
  it('posts vision chat completions with injected secret and HTTP client', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify(openAiEnvelope({ keywords: ['navy hoodie', 'zip hoodie'] })),
    });

    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    const keywords = await extractor.extract({
      item: clothingItem(),
      image: { bytes: Buffer.from('jpeg'), contentType: 'image/jpeg' },
    });

    expect(keywords[0]?.toLowerCase()).toContain('navy');
    expect(keywords).toEqual(
      expect.arrayContaining(['navy hoodie', 'zip hoodie']),
    );
    expect(httpPost).toHaveBeenCalledTimes(1);
    const [, init] = httpPost.mock.calls[0] as [
      string,
      { headers?: Record<string, string>; body?: string },
    ];
    expect(init.headers?.Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(init.body ?? '{}') as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[1].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text' }),
        expect.objectContaining({ type: 'image_url' }),
      ]),
    );
  });

  it('composes colour, material, length and trim from a cover-photo analysis', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify(
          openAiEnvelope({
            colour: 'burgundy',
            material: 'latex',
            garmentType: 'slip dress',
            length: 'mini',
            detail: 'black lace hem',
            keywords: ['dress'],
          }),
        ),
    });
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    const latexWish: DynamoItem = {
      PK: 'USER#uid',
      SK: 'WISH#wish_1',
      entityType: 'WISH',
      userId: 'uid',
      wishId: 'wish_1',
      itemId: 'wish_1',
      wardrobeId: '',
      name: 'Latex Dress',
      category: 'DRESS',
      originalKey: 'users/uid/wishlist/uploads/cover.jpg',
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };

    const keywords = await extractor.extract({
      item: latexWish,
      image: { bytes: Buffer.from('jpeg'), contentType: 'image/jpeg' },
    });
    const query = keywords[0] ?? '';
    expect(query.toLowerCase()).toContain('burgundy');
    expect(query.toLowerCase()).toContain('latex');
    expect(query.toLowerCase()).toContain('mini');
    expect(query.toLowerCase()).toContain('slip');
    expect(query.toLowerCase()).toContain('lace');
    expect(query.toLowerCase()).toContain('hem');
    expect(keywords.join(' ').toLowerCase()).toContain('latex');
    expect(keywords.join(' ').toLowerCase()).toContain('burgundy');
    expect(keywords.join(' ').toLowerCase()).toContain('mini');
  });

  it('sends stored notes, material, pattern, trim and length in the OpenAI user payload', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(openAiEnvelope({ keywords: ['dress'] })),
    });
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    await extractor.extract({
      item: clothingItem({
        name: 'Latex Dress',
        category: 'DRESS',
        colours: ['BURGUNDY'],
        notes: 'burgundy latex slip mini with a black lace hem',
        material: 'latex',
        pattern: 'solid',
        trim: 'black lace hem',
        length: 'mini',
        description: 'oxblood PU slip',
      }),
      image: { bytes: Buffer.from('jpeg'), contentType: 'image/jpeg' },
    });

    const [, init] = httpPost.mock.calls[0] as [string, { body?: string }];
    const body = JSON.parse(init.body ?? '{}') as {
      messages: Array<{ content: Array<{ type: string; text?: string }> }>;
    };
    const textPart = body.messages[1].content.find((part) => part.type === 'text');
    const payload = JSON.parse(textPart?.text ?? '{}') as {
      item: Record<string, unknown>;
    };
    expect(payload.item).toEqual(
      expect.objectContaining({
        notes: 'burgundy latex slip mini with a black lace hem',
        description: 'oxblood PU slip',
        material: 'latex',
        pattern: 'solid',
        trim: 'black lace hem',
        length: 'mini',
        colours: ['BURGUNDY'],
      }),
    );
  });

  it('uses metadata only when no image is provided', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(openAiEnvelope({ keywords: ['black tee'] })),
    });
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    await extractor.extract({ item: clothingItem() });
    const [, init] = httpPost.mock.calls[0] as [string, { body?: string }];
    const body = JSON.parse(init.body ?? '{}') as {
      messages: Array<{ content: unknown }>;
    };
    expect(typeof body.messages[1].content).toBe('string');
  });

  it('includes model and OpenAI body on HTTP errors', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () =>
        JSON.stringify({
          error: { message: 'The model `gpt-4o-mini` does not exist', code: 'model_not_found' },
        }),
    });
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: DEFAULT_OPENAI_SHOPPING_MODEL,
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    await expect(extractor.extract({ item: clothingItem() })).rejects.toThrow(
      /OpenAI shopping keywords HTTP 404 \(model=gpt-4\.1-mini\).*model_not_found/,
    );
  });

  it('maps abort to a timeout error with model', async () => {
    const abort = new Error('This operation was aborted');
    abort.name = 'AbortError';
    const httpPost = jest.fn().mockRejectedValue(abort);
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: DEFAULT_OPENAI_SHOPPING_MODEL,
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    await expect(extractor.extract({ item: clothingItem() })).rejects.toMatchObject({
      name: 'UpstreamTimeoutError',
      message: expect.stringMatching(
        /OpenAI shopping keywords timed out after \d+ms \(model=gpt-4\.1-mini\)/,
      ),
      timeoutMs: expect.any(Number),
      model: DEFAULT_OPENAI_SHOPPING_MODEL,
    });
  });

  it('honours a per-call timeoutMs on abort', async () => {
    const abort = new Error('This operation was aborted');
    abort.name = 'AbortError';
    const httpPost = jest.fn().mockRejectedValue(abort);
    const extractor = createOpenAiKeywordExtractor({
      fetchSecret: async () => ({
        apiKey: 'sk-test',
        model: DEFAULT_OPENAI_SHOPPING_MODEL,
        endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
      }),
      httpPost,
    });

    await expect(
      extractor.extract({ item: clothingItem(), timeoutMs: 3_500 }),
    ).rejects.toMatchObject({
      name: 'UpstreamTimeoutError',
      timeoutMs: 3_500,
    });
  });
});
