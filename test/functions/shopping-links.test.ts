import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { DynamoItem, HomeShoppingLinksResponse, ShoppingLinksItemResult } from '../../src/shared/types';
import { ShoppingCacheEntry, ShoppingCacheStore } from '../../src/functions/shopping-links/cache';
import { KeywordExtractor } from '../../src/functions/shopping-links/keywords';
import { ShoppingLensClient } from '../../src/functions/shopping-links/lens';
import { ShoppingSerpClient } from '../../src/functions/shopping-links/serp';

const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: jest.fn(() => ({ send: mockSend })),
  },
  PutCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Put',
    input,
  })),
  GetCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Get',
    input,
  })),
  QueryCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Query',
    input,
  })),
  UpdateCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Update',
    input,
  })),
  DeleteCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Delete',
    input,
  })),
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({})),
  GetObjectCommand: jest.fn(),
  PutObjectCommand: jest.fn(),
  ListObjectsV2Command: jest.fn(),
  DeleteObjectsCommand: jest.fn(),
}));

import { handleShoppingLinks, handler } from '../../src/functions/shopping-links/handler';
import {
  lookupShoppingCacheKey,
  shoppingCacheRowId,
} from '../../src/functions/shopping-links/cache';
import { fallbackShoppingQuery } from '../../src/functions/shopping-links/keywords';
import { dynamoEntitlement, isEntitlementGet } from '../helpers/entitlements';
import {
  DEFAULT_OPENAI_SHOPPING_ENDPOINT,
  DEFAULT_OPENAI_SHOPPING_MODEL,
  createOpenAiKeywordExtractor,
} from '../../src/functions/shopping-links/keywords';
import {
  DEFAULT_BRIGHT_DATA_ENDPOINT,
  createBrightDataSerpClient,
} from '../../src/functions/shopping-links/serp';

const OWNER_ID = 'firebase-uid-owner';
const OTHER_ID = 'firebase-uid-other';
const WARDROBE_ID = 'wd_abc123xyz0';
const ITEM_ID = 'item_xyz123abcd';
const WISH_ID = 'wish_abc123xyz0';

/** WARDROBE-308 fixture: cover photo of a burgundy latex slip mini with a black lace hem. */
const LATEX_DRESS_NAME = 'Latex Dress';
const LATEX_DRESS_QUERY = 'burgundy latex slip mini dress black lace hem';
const LATEX_DRESS_NOTES = 'burgundy latex slip mini with a black lace hem';

function expectLatexDressQuery(query: string): void {
  const lower = query.toLowerCase();
  expect(lower).toContain('burgundy');
  expect(lower).toContain('latex');
  expect(lower).toContain('mini');
  expect(lower).toMatch(/lace/);
  expect(lower).toMatch(/hem|trim/);
}

function expectLatexDressKeywords(keywords: string[]): void {
  const joined = keywords.join(' ').toLowerCase();
  expect(joined).toContain('latex');
  expect(joined).toContain('burgundy');
  expect(joined).toContain('mini');
}

interface Command {
  _op: 'Put' | 'Get' | 'Query' | 'Update' | 'Delete';
  input: {
    TableName?: string;
    Item?: DynamoItem;
    Key?: { PK: string; SK: string };
    KeyConditionExpression?: string;
    ExpressionAttributeValues?: Record<string, unknown>;
  };
}

function asResult(
  result: Awaited<ReturnType<typeof handler>>,
): APIGatewayProxyStructuredResultV2 {
  if (typeof result === 'string') {
    throw new Error('expected a structured API Gateway result');
  }
  return result;
}

function bodyOf(result: APIGatewayProxyStructuredResultV2): unknown {
  return result.body ? JSON.parse(result.body) : undefined;
}

function expectEnvelope(
  result: APIGatewayProxyStructuredResultV2,
  statusCode: number,
  code: string,
): void {
  expect(result.statusCode).toBe(statusCode);
  expect(bodyOf(result)).toEqual({
    error: {
      code,
      message: expect.any(String),
    },
  });
}

function dynamoWardrobe(userId = OWNER_ID): DynamoItem {
  return {
    PK: `USER#${userId}`,
    SK: `WARDROBE#${WARDROBE_ID}`,
    entityType: 'WARDROBE',
    userId,
    wardrobeId: WARDROBE_ID,
    name: 'Summer Clothes',
    createdAt: '2026-09-03T18:35:00.000Z',
    updatedAt: '2026-09-03T18:35:00.000Z',
  };
}

function dynamoClothingItem(
  itemId = ITEM_ID,
  overrides: Partial<DynamoItem> = {},
): DynamoItem {
  return {
    PK: `WARDROBE#${WARDROBE_ID}`,
    SK: `ITEM#${itemId}`,
    entityType: 'ITEM',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    itemId,
    name: 'Black T-Shirt',
    category: 'TOP',
    originalKey: `users/${OWNER_ID}/uploads/photo.jpg`,
    processingStatus: 'READY',
    createdAt: '2026-09-03T18:45:00.000Z',
    updatedAt: '2026-09-03T18:45:00.000Z',
    ...overrides,
  };
}

function event(options: {
  path?: 'item' | 'home' | 'wish';
  method?: string;
  wardrobeId?: string;
  itemId?: string;
  wishId?: string;
  sub?: string | null;
  query?: Record<string, string | undefined>;
} = {}): APIGatewayProxyEventV2 {
  const method = options.method ?? 'GET';
  const authorizer =
    options.sub === null
      ? undefined
      : {
          lambda: { sub: options.sub ?? OWNER_ID },
        };

  if (options.path === 'wish') {
    const wishId = options.wishId ?? WISH_ID;
    const rawPath = `/wishlist/${wishId}/shopping-links`;
    const routeKey = `${method} /wishlist/{wishId}/shopping-links`;
    const query = options.query ?? {};
    return {
      version: '2.0',
      routeKey,
      rawPath,
      rawQueryString: '',
      headers: { authorization: 'Bearer unused-in-handler' },
      pathParameters: { wishId },
      queryStringParameters: Object.keys(query).length > 0 ? query : undefined,
      requestContext: {
        accountId: '123',
        apiId: 'api',
        domainName: 'example.com',
        domainPrefix: 'example',
        http: {
          method,
          path: rawPath,
          protocol: 'HTTP/1.1',
          sourceIp: '127.0.0.1',
          userAgent: 'jest',
        },
        requestId: 'req-1',
        routeKey,
        stage: '$default',
        time: 'now',
        timeEpoch: 0,
        authorizer,
      },
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2;
  }

  if (options.path === 'home') {
    const rawPath = '/shopping-links';
    const routeKey = `${method} /shopping-links`;
    const query = options.query ?? {};
    const rawQueryString = Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${value}`)
      .join('&');
    return {
      version: '2.0',
      routeKey,
      rawPath,
      rawQueryString,
      headers: { authorization: 'Bearer unused-in-handler' },
      queryStringParameters: Object.keys(query).length > 0 ? query : undefined,
      requestContext: {
        accountId: '123',
        apiId: 'api',
        domainName: 'example.com',
        domainPrefix: 'example',
        http: {
          method,
          path: rawPath,
          protocol: 'HTTP/1.1',
          sourceIp: '127.0.0.1',
          userAgent: 'jest',
        },
        requestId: 'req-1',
        routeKey,
        stage: '$default',
        time: 'now',
        timeEpoch: 0,
        authorizer,
      },
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2;
  }

  const wardrobeId = options.wardrobeId ?? WARDROBE_ID;
  const itemId = options.itemId ?? ITEM_ID;
  const rawPath = `/wardrobes/${wardrobeId}/items/${itemId}/shopping-links`;
  const routeKey = `${method} /wardrobes/{wardrobeId}/items/{itemId}/shopping-links`;
  const query = options.query ?? {};
  return {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString: '',
    headers: { authorization: 'Bearer unused-in-handler' },
    pathParameters: { wardrobeId, itemId },
    queryStringParameters: Object.keys(query).length > 0 ? query : undefined,
    requestContext: {
      accountId: '123',
      apiId: 'api',
      domainName: 'example.com',
      domainPrefix: 'example',
      http: {
        method,
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'jest',
      },
      requestId: 'req-1',
      routeKey,
      stage: '$default',
      time: 'now',
      timeEpoch: 0,
      authorizer,
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
}

function mockOwnedItem(item: DynamoItem = dynamoClothingItem()) {
  mockSend.mockImplementation(async (command: Command) => {
    if (isEntitlementGet(command)) {
      throw new Error('shopping-links must not read ENTITLEMENT');
    }
    if (command._op === 'Get' && command.input.Key?.SK === `WARDROBE#${WARDROBE_ID}`) {
      return { Item: dynamoWardrobe() };
    }
    if (command._op === 'Get' && command.input.Key?.SK === `ITEM#${ITEM_ID}`) {
      return { Item: item };
    }
    if (command._op === 'Get' && command.input.Key?.SK?.startsWith('SHOPPING#')) {
      return {};
    }
    if (command._op === 'Put') {
      return {};
    }
    throw new Error(`unexpected op ${command._op} ${command.input.Key?.SK}`);
  });
}

function emptyLens(): ShoppingLensClient {
  return {
    searchByImage: jest.fn(async () => ({ products: [], visualMatches: [] })),
  };
}

function happyVendors() {
  const keywords: KeywordExtractor = {
    extract: jest.fn(async () => ['black nike t-shirt']),
  };
  const serp: ShoppingSerpClient = {
    search: jest.fn(async () => [
      {
        title: 'Nike Club Tee',
        url: 'https://www.nike.com/tee',
        merchant: 'Nike',
        price: '£24.99',
        currency: 'GBP',
        imageUrl: 'https://img.example/tee.jpg',
      },
    ]),
  };
  const lens = emptyLens();
  const presignGet = jest.fn(async () => 'https://signed.example/cover.jpg');
  const cache = memoryCache();
  const getImage = jest.fn(async () => ({
    bytes: Buffer.from('jpeg-bytes'),
    contentType: 'image/jpeg',
  }));
  return { keywords, serp, lens, presignGet, cache, getImage };
}

function memoryCache(seed: ShoppingCacheEntry[] = []): ShoppingCacheStore {
  const rowKey = (userId: string, id: string) => `${userId}:${id}`;
  const rows = new Map(
    seed.map((entry) => [
      rowKey(entry.userId, entry.cacheId ?? entry.itemId),
      entry,
    ]),
  );
  return {
    async read(userId, itemId) {
      return rows.get(rowKey(userId, itemId));
    },
    async write(entry) {
      rows.set(rowKey(entry.userId, entry.cacheId ?? entry.itemId), entry);
    },
  };
}

function dynamoWish(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: `USER#${OWNER_ID}`,
    SK: `WISH#${WISH_ID}`,
    entityType: 'WISH',
    userId: OWNER_ID,
    wishId: WISH_ID,
    name: 'Navy zip hoodie',
    category: 'TOP',
    originalKey: `users/${OWNER_ID}/wishlist/uploads/hoodie.jpg`,
    createdAt: '2026-12-31T12:00:00.000Z',
    updatedAt: '2026-12-31T12:00:00.000Z',
    ...overrides,
  };
}

function wishShoppingSource(wish: DynamoItem = dynamoWish()): DynamoItem {
  return {
    ...wish,
    itemId: String(wish.wishId),
    wardrobeId: '',
  };
}

function mockOwnedWish(wish: DynamoItem = dynamoWish()) {
  mockSend.mockImplementation(async (command: Command) => {
    if (isEntitlementGet(command)) {
      throw new Error('shopping-links must not read ENTITLEMENT');
    }
    if (command._op === 'Get' && command.input.Key?.SK === `WISH#${WISH_ID}`) {
      return { Item: wish };
    }
    if (command._op === 'Get' && command.input.Key?.SK?.startsWith('SHOPPING#')) {
      return {};
    }
    if (command._op === 'Put') {
      return {};
    }
    throw new Error(`unexpected op ${command._op} ${command.input.Key?.SK}`);
  });
}

describe('shopping-links handler (WARDROBE-96)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
  });

  afterEach(() => {
    delete process.env.TABLE_NAME;
    delete process.env.MEDIA_BUCKET_NAME;
  });

  describe('GET /wardrobes/{wardrobeId}/items/{itemId}/shopping-links', () => {
    it('passes the cover photo (not processedKey) into the keyword step (WARDROBE-308)', async () => {
      const coverKey = `users/${OWNER_ID}/uploads/cover.jpg`;
      const processedKey = `users/${OWNER_ID}/items/${ITEM_ID}/processed.png`;
      mockOwnedItem(
        dynamoClothingItem(ITEM_ID, {
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
          originalKey: `users/${OWNER_ID}/uploads/back.jpg`,
          processedKey,
          imageKeys: [coverKey, `users/${OWNER_ID}/uploads/back.jpg`],
        }),
      );
      const deps = happyVendors();
      deps.keywords.extract = jest.fn(async () => [LATEX_DRESS_QUERY]);
      const result = asResult(await handleShoppingLinks(event(), deps));

      expect(result.statusCode).toBe(200);
      expect(deps.getImage).toHaveBeenCalledWith(coverKey);
      expect(deps.getImage).not.toHaveBeenCalledWith(processedKey);
      expect(deps.keywords.extract).toHaveBeenCalledWith({
        item: expect.objectContaining({ name: LATEX_DRESS_NAME }),
        image: expect.objectContaining({ contentType: 'image/jpeg' }),
        timeoutMs: expect.any(Number),
      });
      const query = (deps.serp.search as jest.Mock).mock.calls[0][0]
        .metadataQuery as string;
      expectLatexDressQuery(query);
    });

    it('maps OpenAI keywords and Bright Data products onto the Flutter DTO', async () => {
      mockOwnedItem();
      const deps = happyVendors();
      const result = asResult(await handleShoppingLinks(event(), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body).toEqual({
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        keywords: ['black nike t-shirt'],
        cached: false,
        links: [
          {
            title: 'Nike Club Tee',
            url: 'https://www.nike.com/tee',
            merchant: 'Nike',
            price: '£24.99',
            currency: 'GBP',
            imageUrl: 'https://img.example/tee.jpg',
          },
        ],
      });
      expect(JSON.stringify(body)).not.toContain('null');
      expect(deps.keywords.extract).toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalled();
    });

    it('allows a Free user (does not read entitlements)', async () => {
      mockOwnedItem();
      const result = asResult(await handleShoppingLinks(event(), happyVendors()));
      expect(result.statusCode).toBe(200);
      expect(
        mockSend.mock.calls.some((call) => isEntitlementGet(call[0] as Command)),
      ).toBe(false);
      expect(dynamoEntitlement(OWNER_ID, 'FREE').tier).toBe('FREE');
    });

    it('puts latex, burgundy and mini into Latex Dress keywords from stored attributes (WARDROBE-308)', async () => {
      mockOwnedItem(
        dynamoClothingItem(ITEM_ID, {
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
          colours: ['BURGUNDY'],
          material: 'latex',
          pattern: 'solid',
          trim: 'black lace hem',
          length: 'mini',
          description: LATEX_DRESS_NOTES,
        }),
      );
      const deps = happyVendors();
      deps.keywords.extract = jest.fn(async () => ['dress']);
      const result = asResult(await handleShoppingLinks(event(), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expectLatexDressKeywords(body.keywords);
      const query = (deps.serp.search as jest.Mock).mock.calls[0][0]
        .metadataQuery as string;
      expectLatexDressQuery(query);
    });

    it('does not reuse a pre-fix item cache entry (WARDROBE-308)', async () => {
      mockOwnedItem();
      const cached: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        cacheKey: 'pre-v3-metadata-attrs',
        keywords: ['dress'],
        links: [{ title: 'Beige midi', url: 'https://cached.example' }],
        createdAt: '2026-09-16T00:00:00.000Z',
        updatedAt: '2026-09-16T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) + 3600,
      };
      const deps = happyVendors();
      const result = asResult(
        await handleShoppingLinks(event(), {
          ...deps,
          cache: memoryCache([cached]),
        }),
      );
      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual(
        expect.objectContaining({
          cached: false,
          keywords: ['black nike t-shirt'],
        }),
      );
      expect(deps.keywords.extract).toHaveBeenCalled();
    });

    it('returns cached: true on a fresh cache hit and skips vendors', async () => {
      mockOwnedItem();
      const cached: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        cacheKey: '',
        keywords: ['cached phrase'],
        links: [{ title: 'Cached Tee', url: 'https://cached.example' }],
        createdAt: '2026-09-16T00:00:00.000Z',
        updatedAt: '2026-09-16T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) + 3600,
      };
      cached.cacheKey = lookupShoppingCacheKey(dynamoClothingItem(), OWNER_ID);

      const keywords: KeywordExtractor = { extract: jest.fn() };
      const serp: ShoppingSerpClient = { search: jest.fn() };
      const result = asResult(
        await handleShoppingLinks(event(), {
          keywords,
          serp,
          cache: memoryCache([cached]),
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        keywords: ['cached phrase'],
        cached: true,
        links: [{ title: 'Cached Tee', url: 'https://cached.example' }],
      });
      expect(keywords.extract).not.toHaveBeenCalled();
      expect(serp.search).not.toHaveBeenCalled();
    });

    it('falls back to a title query when cover analysis fails (WARDROBE-308)', async () => {
      mockOwnedItem();
      const logs: Array<Record<string, unknown>> = [];
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      });
      const keywords: KeywordExtractor = {
        extract: jest.fn(async () => {
          throw new Error('OpenAI timeout');
        }),
      };
      const serp: ShoppingSerpClient = {
        search: jest.fn(async () => [
          {
            title: 'Black T-Shirt similar',
            url: 'https://shop.example/tee',
          },
        ]),
      };

      try {
        const result = asResult(
          await handleShoppingLinks(event(), {
            keywords,
            serp,
            lens: emptyLens(),
            presignGet: async () => 'https://signed.example/cover.jpg',
            cache: memoryCache(),
            getImage: async () => ({
              bytes: Buffer.from('jpeg-bytes'),
              contentType: 'image/jpeg',
            }),
          }),
        );

        expect(result.statusCode).toBe(200);
        const body = bodyOf(result) as ShoppingLinksItemResult;
        expect(body.warning).toBeUndefined();
        expect(body.keywords.join(' ')).toContain('Black T-Shirt');
        expect(serp.search).toHaveBeenCalledWith(
          expect.objectContaining({
            metadataQuery: expect.stringContaining('Black T-Shirt'),
          }),
        );
        expect(JSON.stringify(logs)).not.toContain(OWNER_ID);
        expect(
          logs.some(
            (entry) =>
              entry.message ===
              'Shopping-links cover analysis failed; falling back to title query',
          ),
        ).toBe(true);
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('soft-fails to 200 with empty links when title fallback SERP is unavailable', async () => {
      mockOwnedItem();
      const keywords: KeywordExtractor = {
        extract: jest.fn(async () => {
          throw new Error('OpenAI timeout');
        }),
      };
      const result = asResult(
        await handleShoppingLinks(event(), {
          keywords,
          serp: {
            search: async () => {
              throw new Error('Bright Data 401');
            },
          },
          lens: emptyLens(),
          presignGet: async () => 'https://signed.example/cover.jpg',
          cache: memoryCache(),
          getImage: async () => ({
            bytes: Buffer.from('jpeg-bytes'),
            contentType: 'image/jpeg',
          }),
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        keywords: [],
        cached: false,
        links: [],
        warning: {
          code: 'SHOPPING_UPSTREAM_UNAVAILABLE',
          message: 'Shopping links are temporarily unavailable.',
        },
      });
    });

    it('soft-fails HTML SERP bodies and logs status, content-type, and a truncated snippet (WARDROBE-98)', async () => {
      mockOwnedItem();
      const logs: Array<Record<string, unknown>> = [];
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      });

      const html = '<!DOCTYPE html><html><body>Google Shopping captcha</body></html>';
      const serp = createBrightDataSerpClient({
        fetchSecret: async () => ({
          apiToken: 'brd-token-secret-value',
          zone: 'serp_api1',
          endpoint: DEFAULT_BRIGHT_DATA_ENDPOINT,
          country: 'gb',
          language: 'en',
        }),
        httpPost: async () => ({
          ok: true,
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          text: async () => html,
        }),
      });

      try {
        const result = asResult(
          await handleShoppingLinks(event(), {
            keywords: { extract: async () => ['black tee'] },
            serp,
            lens: emptyLens(),
            presignGet: async () => 'https://signed.example/cover.jpg',
            cache: memoryCache(),
            getImage: async () => ({
              bytes: Buffer.from('jpeg-bytes'),
              contentType: 'image/jpeg',
            }),
          }),
        );

        expect(result.statusCode).toBe(200);
        expect(bodyOf(result)).toEqual({
          itemId: ITEM_ID,
          wardrobeId: WARDROBE_ID,
          keywords: [],
          cached: false,
          links: [],
          warning: {
            code: 'SHOPPING_UPSTREAM_UNAVAILABLE',
            message: 'Shopping links are temporarily unavailable.',
          },
        });

        const warn = logs.find(
          (entry) => entry.message === 'Shopping-links upstream unavailable',
        );
        expect(warn).toMatchObject({
          level: 'WARN',
          itemId: ITEM_ID,
          error: 'Bright Data SERP returned a non-JSON body',
          errorName: 'BrightDataSerpError',
          status: 200,
          contentType: 'text/html; charset=utf-8',
          bodySnippet: expect.stringContaining('<!DOCTYPE html>'),
        });
        expect(JSON.stringify(warn)).not.toContain('brd-token-secret-value');
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('logs timeout step and model when OpenAI aborts, then falls back to the title', async () => {
      mockOwnedItem();
      const logs: Array<Record<string, unknown>> = [];
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      });
      const abort = new Error('This operation was aborted');
      abort.name = 'AbortError';
      const serp: ShoppingSerpClient = {
        search: jest.fn(async () => [
          { title: 'Title fallback tee', url: 'https://shop.example/tee' },
        ]),
      };

      try {
        const result = asResult(
          await handleShoppingLinks(event(), {
            keywords: createOpenAiKeywordExtractor({
              fetchSecret: async () => ({
                apiKey: 'sk-test',
                model: DEFAULT_OPENAI_SHOPPING_MODEL,
                endpoint: DEFAULT_OPENAI_SHOPPING_ENDPOINT,
              }),
              httpPost: async () => {
                throw abort;
              },
            }),
            serp,
            lens: emptyLens(),
            presignGet: async () => 'https://signed.example/cover.jpg',
            cache: memoryCache(),
            getImage: async () => ({
              bytes: Buffer.from('jpeg-bytes'),
              contentType: 'image/jpeg',
            }),
          }),
        );

        expect(result.statusCode).toBe(200);
        const warn = logs.find(
          (entry) =>
            entry.message ===
            'Shopping-links cover analysis failed; falling back to title query',
        );
        expect(warn).toMatchObject({
          level: 'WARN',
          itemId: ITEM_ID,
          reason: 'cover_analysis_failed',
          error: expect.stringMatching(
            /OpenAI shopping keywords timed out after \d+ms \(model=gpt-4\.1-mini\)/,
          ),
          errorName: 'UpstreamTimeoutError',
          step: 'OpenAI shopping keywords',
          model: DEFAULT_OPENAI_SHOPPING_MODEL,
          timeoutMs: expect.any(Number),
          cause: 'This operation was aborted',
          causeName: 'AbortError',
        });
        expect(JSON.stringify(warn)).not.toContain('sk-test');
        expect(serp.search).toHaveBeenCalledWith(
          expect.objectContaining({
            metadataQuery: 'Black T-Shirt',
          }),
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('returns stale cache when upstream fails', async () => {
      mockOwnedItem();
      const stale: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        cacheKey: 'stale-mismatch',
        keywords: ['old phrase'],
        links: [{ title: 'Old Tee', url: 'https://old.example' }],
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) - 10,
      };
      const result = asResult(
        await handleShoppingLinks(event(), {
          keywords: {
            extract: async () => {
              throw new Error('OpenAI timeout');
            },
          },
          serp: {
            search: async () => {
              throw new Error('Bright Data 401');
            },
          },
          lens: emptyLens(),
          presignGet: async () => 'https://signed.example/cover.jpg',
          cache: memoryCache([stale]),
          getImage: async () => ({
            bytes: Buffer.from('jpeg-bytes'),
            contentType: 'image/jpeg',
          }),
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        itemId: ITEM_ID,
        wardrobeId: WARDROBE_ID,
        keywords: ['old phrase'],
        cached: true,
        links: [{ title: 'Old Tee', url: 'https://old.example' }],
        warning: {
          code: 'SHOPPING_UPSTREAM_UNAVAILABLE',
          message: 'Shopping links are temporarily unavailable.',
        },
      });
    });

    it('returns 404 WARDROBE_NOT_FOUND for a missing wardrobe', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (command._op === 'Get') {
          return {};
        }
        throw new Error(`unexpected op ${command._op}`);
      });
      const result = asResult(await handleShoppingLinks(event(), happyVendors()));
      expectEnvelope(result, 404, 'WARDROBE_NOT_FOUND');
    });

    it('returns 404 ITEM_NOT_FOUND for another user\'s item', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (command._op === 'Get' && command.input.Key?.SK === `WARDROBE#${WARDROBE_ID}`) {
          return { Item: dynamoWardrobe() };
        }
        if (command._op === 'Get' && command.input.Key?.SK === `ITEM#${ITEM_ID}`) {
          return { Item: dynamoClothingItem(ITEM_ID, { userId: OTHER_ID }) };
        }
        return {};
      });
      const result = asResult(await handleShoppingLinks(event(), happyVendors()));
      expectEnvelope(result, 404, 'ITEM_NOT_FOUND');
    });

    it('returns 401 without a Firebase identity', async () => {
      const result = asResult(await handler(event({ sub: null })));
      expectEnvelope(result, 401, 'UNAUTHENTICATED');
    });
  });

  describe('GET /shopping-links query validation', () => {
    it('rejects invalid limit and linksPerItem', async () => {
      const over = asResult(
        await handleShoppingLinks(event({ path: 'home', query: { limit: '11' } })),
      );
      expectEnvelope(over, 400, 'VALIDATION_ERROR');

      const notInt = asResult(
        await handleShoppingLinks(event({ path: 'home', query: { linksPerItem: '8.5' } })),
      );
      expectEnvelope(notInt, 400, 'VALIDATION_ERROR');

      const zero = asResult(
        await handleShoppingLinks(event({ path: 'home', query: { limit: '0' } })),
      );
      expectEnvelope(zero, 400, 'VALIDATION_ERROR');
    });
  });

  describe('GET /shopping-links', () => {
    it('returns recent items across wardrobes for a Free user', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (isEntitlementGet(command)) {
          throw new Error('shopping-links must not read ENTITLEMENT');
        }
        if (command._op === 'Query') {
          const pk = command.input.ExpressionAttributeValues?.[':pk'];
          const sk = command.input.ExpressionAttributeValues?.[':sk'];
          if (pk === `USER#${OWNER_ID}` && sk === 'WARDROBE#') {
            return { Items: [dynamoWardrobe()] };
          }
          if (pk === `WARDROBE#${WARDROBE_ID}` && sk === 'ITEM#') {
            return { Items: [dynamoClothingItem()] };
          }
          return { Items: [] };
        }
        if (command._op === 'Get') {
          return {};
        }
        if (command._op === 'Put') {
          return {};
        }
        throw new Error(`unexpected op ${command._op}`);
      });

      const result = asResult(
        await handleShoppingLinks(event({ path: 'home' }), happyVendors()),
      );
      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as HomeShoppingLinksResponse;
      expect(body.items).toHaveLength(1);
      expect(body.items[0].itemId).toBe(ITEM_ID);
      expect(body.items[0].links[0].title).toBe('Nike Club Tee');
    });

    it('returns items: [] when every considered item fails upstream', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (command._op === 'Query') {
          const pk = command.input.ExpressionAttributeValues?.[':pk'];
          if (pk === `USER#${OWNER_ID}`) {
            return { Items: [dynamoWardrobe()] };
          }
          if (pk === `WARDROBE#${WARDROBE_ID}`) {
            return { Items: [dynamoClothingItem()] };
          }
          return { Items: [] };
        }
        if (command._op === 'Get' || command._op === 'Put') {
          return {};
        }
        throw new Error(`unexpected op ${command._op}`);
      });

      const result = asResult(
        await handleShoppingLinks(event({ path: 'home' }), {
          keywords: {
            extract: async () => {
              throw new Error('placeholder secret');
            },
          },
          serp: {
            search: async () => {
              throw new Error('Bright Data 401');
            },
          },
          lens: emptyLens(),
          presignGet: async () => 'https://signed.example/cover.jpg',
          cache: memoryCache(),
          getImage: async () => ({
            bytes: Buffer.from('jpeg-bytes'),
            contentType: 'image/jpeg',
          }),
        }),
      );
      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({ items: [] });
    });
  });

  describe('GET /wishlist/{wishId}/shopping-links (WARDROBE-302)', () => {
    it('returns the same JSON shape as the item endpoint', async () => {
      const itemDeps = happyVendors();
      const wishDeps = happyVendors();

      mockSend.mockImplementation(async (command: Command) => {
        if (isEntitlementGet(command)) {
          throw new Error('shopping-links must not read ENTITLEMENT');
        }
        if (command._op === 'Get' && command.input.Key?.SK === `WARDROBE#${WARDROBE_ID}`) {
          return { Item: dynamoWardrobe() };
        }
        if (command._op === 'Get' && command.input.Key?.SK === `ITEM#${ITEM_ID}`) {
          return { Item: dynamoClothingItem() };
        }
        if (command._op === 'Get' && command.input.Key?.SK === `WISH#${WISH_ID}`) {
          return { Item: dynamoWish() };
        }
        if (command._op === 'Get' && command.input.Key?.SK?.startsWith('SHOPPING#')) {
          return {};
        }
        if (command._op === 'Put') {
          return {};
        }
        throw new Error(`unexpected op ${command._op} ${command.input.Key?.SK}`);
      });

      const itemResult = asResult(await handleShoppingLinks(event(), itemDeps));
      const wishResult = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), wishDeps),
      );

      expect(itemResult.statusCode).toBe(200);
      expect(wishResult.statusCode).toBe(200);
      const itemBody = bodyOf(itemResult) as ShoppingLinksItemResult;
      const wishBody = bodyOf(wishResult) as ShoppingLinksItemResult;
      expect(Object.keys(wishBody).sort()).toEqual(Object.keys(itemBody).sort());
      expect(Object.keys(wishBody.links[0]).sort()).toEqual(
        Object.keys(itemBody.links[0]).sort(),
      );
      expect(JSON.stringify(wishBody)).not.toContain('null');
      expect(wishBody).toEqual({
        itemId: WISH_ID,
        wardrobeId: '',
        keywords: ['black nike t-shirt Navy zip hoodie', 'black nike t-shirt'],
        cached: false,
        links: [
          {
            title: 'Nike Club Tee',
            url: 'https://www.nike.com/tee',
            merchant: 'Nike',
            price: '£24.99',
            currency: 'GBP',
            imageUrl: 'https://img.example/tee.jpg',
          },
        ],
      });
      expect(wishDeps.keywords.extract).toHaveBeenCalledWith({
        item: expect.objectContaining({
          name: 'Navy zip hoodie',
          category: 'TOP',
          itemId: WISH_ID,
        }),
        image: expect.objectContaining({ contentType: 'image/jpeg' }),
        timeoutMs: expect.any(Number),
      });
    });

    it('returns 404 WISH_NOT_FOUND for an unknown wish', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (command._op === 'Get') {
          return {};
        }
        throw new Error(`unexpected op ${command._op}`);
      });
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), happyVendors()),
      );
      expectEnvelope(result, 404, 'WISH_NOT_FOUND');
    });

    it('returns 404 WISH_NOT_FOUND for another user\'s wish', async () => {
      mockSend.mockImplementation(async (command: Command) => {
        if (command._op === 'Get' && command.input.Key?.PK === `USER#${OWNER_ID}`) {
          expect(command.input.Key.SK).toBe(`WISH#${WISH_ID}`);
          return { Item: dynamoWish({ userId: OTHER_ID }) };
        }
        return {};
      });
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), happyVendors()),
      );
      expectEnvelope(result, 404, 'WISH_NOT_FOUND');
      const pks = mockSend.mock.calls.map(
        (call) => (call[0] as Command).input.Key?.PK,
      );
      expect(pks).not.toContain(`USER#${OTHER_ID}`);
    });

    it('returns cached: true on a wish-scoped cache hit and skips vendors', async () => {
      mockOwnedWish();
      const source = wishShoppingSource();
      const cached: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: WISH_ID,
        wardrobeId: '',
        cacheId: shoppingCacheRowId(source),
        cacheKey: lookupShoppingCacheKey(source, OWNER_ID),
        keywords: ['cached hoodie'],
        links: [{ title: 'Cached Hoodie', url: 'https://cached.example' }],
        createdAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) + 3600,
      };
      const keywords: KeywordExtractor = { extract: jest.fn() };
      const serp: ShoppingSerpClient = { search: jest.fn() };
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), {
          keywords,
          serp,
          cache: memoryCache([cached]),
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        itemId: WISH_ID,
        wardrobeId: '',
        keywords: ['cached hoodie'],
        cached: true,
        links: [{ title: 'Cached Hoodie', url: 'https://cached.example' }],
      });
      expect(keywords.extract).not.toHaveBeenCalled();
      expect(serp.search).not.toHaveBeenCalled();
    });

    it('does not hit an item cache row that shares the wish id string', async () => {
      mockOwnedWish();
      const itemRow: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: WISH_ID,
        wardrobeId: WARDROBE_ID,
        cacheKey: 'item-row',
        keywords: ['from item cache'],
        links: [{ title: 'Item Tee', url: 'https://item.example' }],
        createdAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) + 3600,
      };
      const deps = happyVendors();
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), {
          ...deps,
          cache: memoryCache([itemRow]),
        }),
      );
      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual(
        expect.objectContaining({
          itemId: WISH_ID,
          cached: false,
          keywords: ['black nike t-shirt Navy zip hoodie', 'black nike t-shirt'],
        }),
      );
      expect(deps.keywords.extract).toHaveBeenCalled();
    });

    it('writes Dynamo cache under SHOPPING#WISH#{wishId}', async () => {
      mockOwnedWish();
      const { cache: _ignored, ...deps } = happyVendors();
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), deps),
      );
      expect(result.statusCode).toBe(200);

      const commands = mockSend.mock.calls.map((call) => call[0] as Command);
      const cacheGets = commands.filter(
        (command) =>
          command._op === 'Get' && command.input.Key?.SK?.startsWith('SHOPPING#'),
      );
      expect(cacheGets.map((command) => command.input.Key?.SK)).toEqual([
        `SHOPPING#WISH#${WISH_ID}`,
      ]);
      const put = commands.find((command) => command._op === 'Put');
      expect(put?.input.Item?.SK).toBe(`SHOPPING#WISH#${WISH_ID}`);
      expect(put?.input.Item?.itemId).toBe(WISH_ID);
      expect(put?.input.Item?.entityType).toBe('SHOPPING_CACHE');
    });

    it('passes the wish cover photo (imageKeys[0]) into the keyword step (WARDROBE-308)', async () => {
      const coverKey = `users/${OWNER_ID}/wishlist/uploads/cover.jpg`;
      const staleOriginal = `users/${OWNER_ID}/wishlist/uploads/back.jpg`;
      mockOwnedWish(
        dynamoWish({
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
          originalKey: staleOriginal,
          imageKeys: [coverKey, staleOriginal],
        }),
      );
      const deps = happyVendors();
      deps.keywords.extract = jest.fn(async () => [LATEX_DRESS_QUERY]);
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), deps),
      );

      expect(result.statusCode).toBe(200);
      expect(deps.getImage).toHaveBeenCalledWith(coverKey);
      expect(deps.getImage).not.toHaveBeenCalledWith(staleOriginal);
      expect(deps.keywords.extract).toHaveBeenCalledWith({
        item: expect.objectContaining({
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
        }),
        image: expect.objectContaining({ contentType: 'image/jpeg' }),
        timeoutMs: expect.any(Number),
      });
      const query = (deps.serp.search as jest.Mock).mock.calls[0][0]
        .metadataQuery as string;
      expectLatexDressQuery(query);
    });

    it('puts latex, burgundy and mini into Latex Dress keywords from wish notes (WARDROBE-308)', async () => {
      mockOwnedWish(
        dynamoWish({
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
          notes: LATEX_DRESS_NOTES,
        }),
      );
      const deps = happyVendors();
      deps.keywords.extract = jest.fn(async () => ['dress']);
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), deps),
      );

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expectLatexDressKeywords(body.keywords);
      const query = (deps.serp.search as jest.Mock).mock.calls[0][0]
        .metadataQuery as string;
      expectLatexDressQuery(query);
    });

    it('does not reuse a pre-fix shopping cache entry (WARDROBE-308)', async () => {
      mockOwnedWish(
        dynamoWish({
          name: LATEX_DRESS_NAME,
          category: 'DRESS',
        }),
      );
      const stale: ShoppingCacheEntry = {
        userId: OWNER_ID,
        itemId: WISH_ID,
        wardrobeId: '',
        cacheId: shoppingCacheRowId(wishShoppingSource()),
        cacheKey: 'pre-v3-metadata-attrs',
        keywords: ['dress'],
        links: [
          {
            title: 'Beige polka-dot belted midi',
            url: 'https://debenhams.example/midi',
          },
        ],
        createdAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        ttl: Math.floor(Date.now() / 1000) + 3600,
      };
      const deps = happyVendors();
      deps.keywords.extract = jest.fn(async () => [LATEX_DRESS_QUERY]);
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), {
          ...deps,
          cache: memoryCache([stale]),
        }),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual(
        expect.objectContaining({
          cached: false,
          keywords: [LATEX_DRESS_QUERY],
        }),
      );
      expect(deps.keywords.extract).toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalled();
      expectLatexDressQuery(
        (deps.serp.search as jest.Mock).mock.calls[0][0].metadataQuery as string,
      );
    });

    it('falls back to the wish title when cover analysis fails (WARDROBE-308)', async () => {
      mockOwnedWish(dynamoWish({ name: LATEX_DRESS_NAME, category: 'DRESS' }));
      const logs: Array<Record<string, unknown>> = [];
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      });
      const deps = happyVendors();
      deps.getImage = jest.fn(async () => {
        throw new Error('NoSuchKey');
      });

      try {
        const result = asResult(
          await handleShoppingLinks(event({ path: 'wish' }), deps),
        );
        expect(result.statusCode).toBe(200);
        expect(deps.keywords.extract).not.toHaveBeenCalled();
        expect(deps.serp.search).toHaveBeenCalledWith(
          expect.objectContaining({
            metadataQuery: LATEX_DRESS_NAME,
          }),
        );
        expect(fallbackShoppingQuery(dynamoWish({ name: LATEX_DRESS_NAME }))).toBe(
          LATEX_DRESS_NAME,
        );
        const warn = logs.find(
          (entry) =>
            entry.message ===
            'Shopping-links cover image unavailable; falling back to title query',
        );
        expect(warn).toMatchObject({
          level: 'WARN',
          itemId: WISH_ID,
          reason: 'cover_image_unavailable',
        });
        expect(JSON.stringify(warn)).not.toContain(OWNER_ID);
        expect(JSON.stringify(warn)).not.toContain('wishlist/uploads');
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('uses the title when the wish has no image, without calling OpenAI', async () => {
      mockOwnedWish(dynamoWish({ originalKey: undefined }));
      const deps = happyVendors();
      const result = asResult(
        await handleShoppingLinks(event({ path: 'wish' }), deps),
      );
      expect(result.statusCode).toBe(200);
      expect(deps.getImage).not.toHaveBeenCalled();
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalledWith(
        expect.objectContaining({
          metadataQuery: 'Navy zip hoodie',
        }),
      );
    });

    it('accepts linksPerItem and rejects invalid query values like the item endpoint', async () => {
      mockOwnedWish();
      const deps = happyVendors();
      const okResult = asResult(
        await handleShoppingLinks(
          event({ path: 'wish', query: { linksPerItem: '3' } }),
          deps,
        ),
      );
      expect(okResult.statusCode).toBe(200);
      expect(deps.serp.search).toHaveBeenCalledWith(
        expect.objectContaining({ maxLinks: 3 }),
      );

      const invalid = asResult(
        await handleShoppingLinks(
          event({ path: 'wish', query: { linksPerItem: '0' } }),
          happyVendors(),
        ),
      );
      expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
    });

    it('namespaces wish cache fingerprints away from item rows', () => {
      const item = dynamoClothingItem();
      const wish = wishShoppingSource();
      expect(shoppingCacheRowId(item)).toBe(ITEM_ID);
      expect(shoppingCacheRowId(wish)).toBe(`WISH#${WISH_ID}`);
      expect(lookupShoppingCacheKey(item, OWNER_ID)).not.toBe(
        lookupShoppingCacheKey(wish, OWNER_ID),
      );
    });
  });
});
