import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import {
  DynamoItem,
  SHOPPING_UPSTREAM_WARNING_CODE,
  ShoppingLinksItemResult,
} from '../../src/shared/types';
import { ShoppingCacheStore } from '../../src/functions/shopping-links/cache';
import {
  SHOPPING_LINKS_DEADLINE_SAFETY_MS,
  SHOPPING_LINKS_REQUEST_DEADLINE_MS,
} from '../../src/functions/shopping-links/deadline';
import {
  DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS,
  KeywordExtractor,
} from '../../src/functions/shopping-links/keywords';
import {
  DEFAULT_BRIGHT_DATA_ENDPOINT,
  DEFAULT_BRIGHT_DATA_TIMEOUT_MS,
  ShoppingSerpClient,
} from '../../src/functions/shopping-links/serp';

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

import { handleShoppingLinks } from '../../src/functions/shopping-links/handler';
import {
  SHOPPING_QUERY_VERSION,
  lookupShoppingCacheKey,
} from '../../src/functions/shopping-links/cache';
import { dynamoEntitlement, isEntitlementGet } from '../helpers/entitlements';
import { redactPresignedUrls, truncateUpstreamBody } from '../../src/functions/shopping-links/http';
import {
  DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS,
  LENS_BRD_JSON,
  LENS_COUNTRY,
  LENS_LANGUAGE,
  LENS_PRESIGNED_URL_EXPIRES_IN,
  LENS_TAB_PRODUCTS,
  MIN_LENS_PRODUCTS,
  ShoppingLensClient,
  buildGoogleLensUrl,
  collectLensRows,
  createBrightDataLensClient,
  mapLensToLinks,
  pickLensLinks,
} from '../../src/functions/shopping-links/lens';

const OWNER_ID = 'firebase-uid-owner';
const WARDROBE_ID = 'wd_abc123xyz0';
const ITEM_ID = 'item_xyz123abcd';
const WISH_ID = 'wish_abc123xyz0';

const PRESIGNED_URL =
  'https://wardrobe-media-test.s3.eu-west-2.amazonaws.com/users/uid/uploads/cover.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE%2F20270101%2Feu-west-2%2Fs3%2Faws4_request&X-Amz-Date=20270101T000000Z&X-Amz-Expires=180&X-Amz-SignedHeaders=host&X-Amz-Signature=deadbeefsignature';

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

type ShoppingPath = 'item' | 'wish';

function asResult(
  result: Awaited<ReturnType<typeof handleShoppingLinks>>,
): APIGatewayProxyStructuredResultV2 {
  if (typeof result === 'string') {
    throw new Error('expected a structured API Gateway result');
  }
  return result;
}

function bodyOf(result: APIGatewayProxyStructuredResultV2): unknown {
  return result.body ? JSON.parse(result.body) : undefined;
}

function dynamoWardrobe(): DynamoItem {
  return {
    PK: `USER#${OWNER_ID}`,
    SK: `WARDROBE#${WARDROBE_ID}`,
    entityType: 'WARDROBE',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    name: 'Summer Clothes',
    createdAt: '2026-09-03T18:35:00.000Z',
    updatedAt: '2026-09-03T18:35:00.000Z',
  };
}

function dynamoClothingItem(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: `WARDROBE#${WARDROBE_ID}`,
    SK: `ITEM#${ITEM_ID}`,
    entityType: 'ITEM',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    itemId: ITEM_ID,
    name: 'Black T-Shirt',
    category: 'TOP',
    originalKey: `users/${OWNER_ID}/uploads/photo.jpg`,
    processingStatus: 'READY',
    createdAt: '2026-09-03T18:45:00.000Z',
    updatedAt: '2026-09-03T18:45:00.000Z',
    ...overrides,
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

function event(path: ShoppingPath): APIGatewayProxyEventV2 {
  const method = 'GET';
  const authorizer = { lambda: { sub: OWNER_ID } };
  if (path === 'wish') {
    const rawPath = `/wishlist/${WISH_ID}/shopping-links`;
    const routeKey = `${method} /wishlist/{wishId}/shopping-links`;
    return {
      version: '2.0',
      routeKey,
      rawPath,
      rawQueryString: '',
      headers: { authorization: 'Bearer unused-in-handler' },
      pathParameters: { wishId: WISH_ID },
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

  const rawPath = `/wardrobes/${WARDROBE_ID}/items/${ITEM_ID}/shopping-links`;
  const routeKey = `${method} /wardrobes/{wardrobeId}/items/{itemId}/shopping-links`;
  return {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString: '',
    headers: { authorization: 'Bearer unused-in-handler' },
    pathParameters: { wardrobeId: WARDROBE_ID, itemId: ITEM_ID },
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

function mockOwned(path: ShoppingPath, item?: DynamoItem) {
  mockSend.mockImplementation(async (command: Command) => {
    if (isEntitlementGet(command)) {
      throw new Error('shopping-links must not read ENTITLEMENT');
    }
    if (path === 'wish') {
      if (command._op === 'Get' && command.input.Key?.SK === `WISH#${WISH_ID}`) {
        return { Item: item ?? dynamoWish() };
      }
    } else {
      if (command._op === 'Get' && command.input.Key?.SK === `WARDROBE#${WARDROBE_ID}`) {
        return { Item: dynamoWardrobe() };
      }
      if (command._op === 'Get' && command.input.Key?.SK === `ITEM#${ITEM_ID}`) {
        return { Item: item ?? dynamoClothingItem() };
      }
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

function memoryCache(): ShoppingCacheStore {
  const rows = new Map<string, unknown>();
  return {
    async read(userId, itemId) {
      return rows.get(`${userId}:${itemId}`) as never;
    },
    async write(entry) {
      rows.set(`${entry.userId}:${entry.cacheId ?? entry.itemId}`, entry);
    },
  };
}

function lensProducts(count = MIN_LENS_PRODUCTS) {
  return Array.from({ length: count }, (_, index) => ({
    title: `Lens product ${index + 1}`,
    url: `https://shop.example/p${index + 1}`,
    merchant: 'ASOS',
    price: '£12.00',
    currency: 'GBP',
    imageUrl: `https://img.example/p${index + 1}.jpg`,
  }));
}

function visualMatches(count = 3) {
  return Array.from({ length: count }, (_, index) => ({
    title: `Visual match ${index + 1}`,
    url: `https://shop.example/v${index + 1}`,
    merchant: 'Zara',
    imageUrl: `https://img.example/v${index + 1}.jpg`,
  }));
}

function keywordLink() {
  return {
    title: 'Keyword tee',
    url: 'https://shop.example/keyword',
    merchant: 'Nike',
    price: '£24.99',
    currency: 'GBP',
    imageUrl: 'https://img.example/tee.jpg',
  };
}

function vendors(options: {
  lens: ShoppingLensClient;
  keywords?: KeywordExtractor;
  serp?: ShoppingSerpClient;
  presignGet?: jest.Mock;
}) {
  return {
    keywords: options.keywords ?? {
      extract: jest.fn(async () => ['black nike t-shirt']),
    },
    serp: options.serp ?? {
      search: jest.fn(async () => [keywordLink()]),
    },
    lens: options.lens,
    presignGet: options.presignGet ?? jest.fn(async () => PRESIGNED_URL),
    cache: memoryCache(),
    getImage: jest.fn(async () => ({
      bytes: Buffer.from('jpeg-bytes'),
      contentType: 'image/jpeg',
    })),
  };
}

describe('Google Lens mapping (WARDROBE-309)', () => {
  it('maps products onto the existing Link DTO and tolerates missing price or image', () => {
    const links = mapLensToLinks(
      [
        {
          title: 'Burgundy latex mini',
          link: 'https://shop.example/latex',
          store: 'ASOS',
          price: '£49.00',
          thumbnail: 'https://img.example/latex.jpg',
        },
        {
          title: 'No extras',
          url: 'https://shop.example/plain',
        },
      ],
      8,
    );

    expect(links).toEqual([
      {
        title: 'Burgundy latex mini',
        url: 'https://shop.example/latex',
        merchant: 'ASOS',
        price: '£49.00',
        currency: 'GBP',
        imageUrl: 'https://img.example/latex.jpg',
      },
      {
        title: 'No extras',
        url: 'https://shop.example/plain',
      },
    ]);
    expect(links[1]).not.toHaveProperty('price');
    expect(links[1]).not.toHaveProperty('imageUrl');
  });

  it('drops rows with no usable title or link and does not invent a Shopping URL', () => {
    const links = mapLensToLinks(
      [
        { title: 'No link' },
        { link: 'https://shop.example/orphan' },
        { title: '  ', url: 'https://shop.example/blank' },
        { title: 'Good', url: 'https://shop.example/good' },
        { title: 'Data image only', image: 'data:image/jpeg;base64,abc' },
      ],
      8,
    );
    expect(links).toEqual([
      { title: 'Good', url: 'https://shop.example/good' },
    ]);
  });

  it('uses visual_matches when products are below MIN_LENS_PRODUCTS', () => {
    expect(MIN_LENS_PRODUCTS).toBe(3);
    const picked = pickLensLinks(
      {
        products: lensProducts(1),
        visualMatches: visualMatches(2),
      },
      8,
    );
    expect(picked?.source).toBe('lens-visual-matches');
    expect(picked?.links.map((link) => link.title)).toEqual([
      'Visual match 1',
      'Visual match 2',
    ]);
  });

  it('URL-encodes the cover photo inside uploadbyurl?url= with UK localisation', () => {
    const url = buildGoogleLensUrl(PRESIGNED_URL, LENS_TAB_PRODUCTS);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://lens.google.com/uploadbyurl');
    expect(parsed.searchParams.get('url')).toBe(PRESIGNED_URL);
    expect(parsed.searchParams.get('brd_json')).toBe(LENS_BRD_JSON);
    expect(parsed.searchParams.get('brd_lens')).toBe('products');
    expect(parsed.searchParams.get('hl')).toBe(LENS_LANGUAGE);
    expect(parsed.searchParams.get('gl')).toBe(LENS_COUNTRY);
    expect(url).toContain(`url=${encodeURIComponent(PRESIGNED_URL)}`);
    expect(url).not.toContain(PRESIGNED_URL);
  });

  it('redacts a presigned URL from log snippets', () => {
    const snippet = truncateUpstreamBody(
      `failed url=${PRESIGNED_URL} html=<html>ok</html>`,
    );
    expect(snippet).toContain('[presigned-url]');
    expect(snippet).not.toContain('X-Amz-Signature=deadbeefsignature');
    expect(snippet).not.toContain(PRESIGNED_URL);
    expect(redactPresignedUrls(encodeURIComponent(PRESIGNED_URL))).toBe(
      '[presigned-url]',
    );
  });
});

describe('createBrightDataLensClient (WARDROBE-309)', () => {
  it('POSTs the encoded Lens URL on the existing SERP zone and maps products', async () => {
    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({
          products: [
            {
              title: 'Lens tee',
              link: 'https://shop.example/lens',
              source: 'Nike',
              price: '£18.00',
              thumbnail: 'https://img.example/lens.jpg',
            },
            {
              title: 'Lens hoodie',
              url: 'https://shop.example/hoodie',
              store: 'ASOS',
            },
            {
              title: 'Lens jacket',
              link: 'https://shop.example/jacket',
            },
          ],
        }),
    });

    const client = createBrightDataLensClient({
      fetchSecret: async () => ({
        apiToken: 'brd-token-secret-value',
        zone: 'serp_api1',
        endpoint: DEFAULT_BRIGHT_DATA_ENDPOINT,
        country: 'gb',
        language: 'en',
      }),
      httpPost,
    });

    const result = await client.searchByImage({
      imageUrl: PRESIGNED_URL,
      maxLinks: 8,
    });

    expect(result.products).toHaveLength(3);
    expect(result.products[0]).toEqual({
      title: 'Lens tee',
      url: 'https://shop.example/lens',
      merchant: 'Nike',
      price: '£18.00',
      currency: 'GBP',
      imageUrl: 'https://img.example/lens.jpg',
    });

    expect(httpPost).toHaveBeenCalledTimes(1);
    const [endpoint, init] = httpPost.mock.calls[0] as [
      string,
      { headers?: Record<string, string>; body?: string },
    ];
    expect(endpoint).toBe(DEFAULT_BRIGHT_DATA_ENDPOINT);
    expect(init.headers?.Authorization).toBe('Bearer brd-token-secret-value');
    const posted = JSON.parse(init.body ?? '{}') as {
      zone: string;
      url: string;
      format: string;
      country: string;
    };
    expect(posted.zone).toBe('serp_api1');
    expect(posted.format).toBe('json');
    expect(posted.country).toBe(LENS_COUNTRY);
    expect(posted.url).toContain('lens.google.com/uploadbyurl');
    expect(posted.url).toContain(`url=${encodeURIComponent(PRESIGNED_URL)}`);
    expect(posted.url).toContain('brd_json=1');
    expect(posted.url).toContain('brd_lens=products');
    expect(posted.url).toContain('gl=uk');
    expect(posted.url).toContain('hl=en');
    expect(posted.url).not.toContain(PRESIGNED_URL);
    expect(LENS_PRESIGNED_URL_EXPIRES_IN).toBe(180);
    expect(DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS).toBe(12_000);
  });

  it('reads visual_matches from the same payload when products are sparse', async () => {
    const payload = {
      products: [{ title: 'Only one', link: 'https://shop.example/one' }],
      visual_matches: [
        { title: 'Match A', link: 'https://shop.example/a', source: 'Zara' },
        { title: 'Match B', url: 'https://shop.example/b' },
      ],
    };
    expect(collectLensRows(payload, ['products'])).toHaveLength(1);
    expect(collectLensRows(payload, ['visual_matches'])).toHaveLength(2);

    const httpPost = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(payload),
    });
    const client = createBrightDataLensClient({
      fetchSecret: async () => ({
        apiToken: 'brd-token',
        zone: 'serp_api1',
        endpoint: DEFAULT_BRIGHT_DATA_ENDPOINT,
        country: 'gb',
        language: 'en',
      }),
      httpPost,
    });
    const result = await client.searchByImage({
      imageUrl: PRESIGNED_URL,
      maxLinks: 8,
    });
    expect(result.products).toHaveLength(1);
    expect(result.visualMatches).toHaveLength(2);
    expect(httpPost).toHaveBeenCalledTimes(1);
  });
});

describe('shopping-links Lens pipeline (WARDROBE-309)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
  });

  afterEach(() => {
    delete process.env.TABLE_NAME;
    delete process.env.MEDIA_BUCKET_NAME;
  });

  describe.each(['item', 'wish'] as const)('%s path', (path) => {
    it('returns mapped Lens products and does not call OpenAI', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: lensProducts(),
          visualMatches: [],
        })),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.cached).toBe(false);
      expect(body.warning).toBeUndefined();
      expect(body.links).toEqual(lensProducts());
      expect(body.keywords).toEqual([]);
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(deps.serp.search).not.toHaveBeenCalled();
      expect(lens.searchByImage).toHaveBeenCalledWith({
        imageUrl: PRESIGNED_URL,
        maxLinks: 8,
        timeoutMs: expect.any(Number),
      });
      expect(deps.presignGet).toHaveBeenCalled();
      expect(
        mockSend.mock.calls.some((call) => isEntitlementGet(call[0] as Command)),
      ).toBe(false);
      expect(dynamoEntitlement(OWNER_ID, 'FREE').tier).toBe('FREE');
    });

    it('uses visual_matches when Lens products are too few', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: lensProducts(1),
          visualMatches: visualMatches(),
        })),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.links).toEqual(visualMatches());
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(deps.serp.search).not.toHaveBeenCalled();
    });

    it('falls back to keyword search and calls OpenAI when Lens fails', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => {
          throw new Error('Bright Data Lens timed out after 12000ms');
        }),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.links[0].title).toBe('Keyword tee');
      expect(deps.keywords.extract).toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalled();
    });

    it('skips Lens and uses keyword search when there is no cover key', async () => {
      mockOwned(
        path,
        path === 'wish'
          ? dynamoWish({ originalKey: undefined, imageKeys: undefined })
          : dynamoClothingItem({ originalKey: undefined, imageKeys: undefined }),
      );
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: lensProducts(),
          visualMatches: [],
        })),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.warning).toBeUndefined();
      expect(body.links[0].title).toBe('Keyword tee');
      expect(lens.searchByImage).not.toHaveBeenCalled();
      expect(deps.presignGet).not.toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalled();
    });

    it('URL-encodes the presigned cover URL and never logs it', async () => {
      mockOwned(path);
      const logs: Array<Record<string, unknown>> = [];
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation((line: string) => {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      });
      const html = `<!DOCTYPE html><html><body>blocked ${PRESIGNED_URL}</body></html>`;
      const lens = createBrightDataLensClient({
        fetchSecret: async () => ({
          apiToken: 'brd-token-secret-value',
          zone: 'serp_api1',
          endpoint: DEFAULT_BRIGHT_DATA_ENDPOINT,
          country: 'gb',
          language: 'en',
        }),
        httpPost: async (_url, init) => {
          const posted = JSON.parse((init?.body as string) ?? '{}') as { url: string };
          expect(posted.url).toContain(`url=${encodeURIComponent(PRESIGNED_URL)}`);
          expect(posted.url).not.toContain(PRESIGNED_URL);
          return {
            ok: true,
            status: 200,
            headers: { 'content-type': 'text/html' },
            text: async () => html,
          };
        },
      });
      const deps = vendors({
        lens,
        keywords: {
          extract: jest.fn(async () => ['black nike t-shirt']),
        },
      });

      try {
        const result = asResult(await handleShoppingLinks(event(path), deps));
        expect(result.statusCode).toBe(200);
        expect(deps.keywords.extract).toHaveBeenCalled();
        const dumped = JSON.stringify(logs);
        expect(dumped).not.toContain(PRESIGNED_URL);
        expect(dumped).not.toContain('deadbeefsignature');
        expect(dumped).not.toContain('brd-token-secret-value');
        const warn = logs.find(
          (entry) =>
            entry.message ===
            'Shopping-links Lens unavailable; falling back to keyword search',
        );
        expect(warn?.bodySnippet).toEqual(expect.stringContaining('[presigned-url]'));
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('includes the cover key and v5-preferred marker in the cache fingerprint', () => {
      expect(SHOPPING_QUERY_VERSION).toBe('v5-preferred');
      const coverA = `users/${OWNER_ID}/uploads/cover-a.jpg`;
      const coverB = `users/${OWNER_ID}/uploads/cover-b.jpg`;
      const source =
        path === 'wish'
          ? wishShoppingSource(
              dynamoWish({ originalKey: coverA, imageKeys: [coverA] }),
            )
          : dynamoClothingItem({ originalKey: coverA, imageKeys: [coverA] });
      const other =
        path === 'wish'
          ? wishShoppingSource(
              dynamoWish({ originalKey: coverB, imageKeys: [coverB] }),
            )
          : dynamoClothingItem({ originalKey: coverB, imageKeys: [coverB] });
      expect(lookupShoppingCacheKey(source, OWNER_ID)).not.toBe(
        lookupShoppingCacheKey(other, OWNER_ID),
      );
      expect(lookupShoppingCacheKey(source, OWNER_ID)).toMatch(/^[a-f0-9]{64}$/);
    });

    it('caps OpenAI and SERP at the time left after a Lens timeout', async () => {
      mockOwned(path);
      let now = 0;
      let remainingAfterLens = 0;
      let openaiTimeout: number | undefined;
      let serpTimeout: number | undefined;
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async (input) => {
          now += input.timeoutMs ?? 0;
          remainingAfterLens = SHOPPING_LINKS_REQUEST_DEADLINE_MS - now;
          throw new Error(`Bright Data Lens timed out after ${input.timeoutMs}ms`);
        }),
      };
      const keywords: KeywordExtractor = {
        extract: jest.fn(async (input) => {
          openaiTimeout = input.timeoutMs;
          return ['black nike t-shirt'];
        }),
      };
      const serp: ShoppingSerpClient = {
        search: jest.fn(async (input) => {
          serpTimeout = input.timeoutMs;
          return [keywordLink()];
        }),
      };
      const deps = {
        ...vendors({ lens, keywords, serp }),
        nowMs: () => now,
      };
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.warning).toBeUndefined();
      expect(body.links[0].title).toBe('Keyword tee');
      expect(lens.searchByImage).toHaveBeenCalledWith(
        expect.objectContaining({
          timeoutMs: expect.any(Number),
        }),
      );
      const lensTimeout = (lens.searchByImage as jest.Mock).mock.calls[0][0]
        .timeoutMs as number;
      expect(lensTimeout).toBeLessThanOrEqual(DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS);
      expect(openaiTimeout).toEqual(expect.any(Number));
      expect(serpTimeout).toEqual(expect.any(Number));
      expect(openaiTimeout).toBeLessThanOrEqual(remainingAfterLens);
      expect(serpTimeout).toBeLessThanOrEqual(remainingAfterLens);
      expect(openaiTimeout).toBeLessThanOrEqual(DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS);
      expect(serpTimeout).toBeLessThanOrEqual(DEFAULT_BRIGHT_DATA_TIMEOUT_MS);
      expect(openaiTimeout).toBeLessThanOrEqual(
        remainingAfterLens - SHOPPING_LINKS_DEADLINE_SAFETY_MS,
      );
      expect(serpTimeout).toBeLessThanOrEqual(
        remainingAfterLens - SHOPPING_LINKS_DEADLINE_SAFETY_MS,
      );
    });

    it('returns the soft upstream warning when the request budget is exhausted', async () => {
      mockOwned(path);
      let now = 0;
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async (input) => {
          now = SHOPPING_LINKS_REQUEST_DEADLINE_MS;
          throw new Error(`Bright Data Lens timed out after ${input.timeoutMs}ms`);
        }),
      };
      const deps = {
        ...vendors({ lens }),
        nowMs: () => now,
      };
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.cached).toBe(false);
      expect(body.links).toEqual([]);
      expect(body.warning).toEqual({
        code: SHOPPING_UPSTREAM_WARNING_CODE,
        message: 'Shopping links are temporarily unavailable.',
      });
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(deps.serp.search).not.toHaveBeenCalled();
      expect(deps.getImage).not.toHaveBeenCalled();
    });
  });
});
