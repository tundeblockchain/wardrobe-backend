import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import {
  DynamoItem,
  ShoppingLink,
  ShoppingLinksItemResult,
} from '../../src/shared/types';
import { ShoppingCacheStore } from '../../src/functions/shopping-links/cache';
import { SHOPPING_LINKS_REQUEST_DEADLINE_MS } from '../../src/functions/shopping-links/deadline';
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

import { handleShoppingLinks } from '../../src/functions/shopping-links/handler';
import {
  SHOPPING_QUERY_VERSION,
  lookupShoppingCacheKey,
} from '../../src/functions/shopping-links/cache';
import { dynamoEntitlement, isEntitlementGet } from '../helpers/entitlements';
import {
  DEFAULT_PREFERRED_STORE_DOMAINS,
  MAX_PREFERRED_SITE_QUERY_CHARS,
  MIN_PREFERRED_RESULTS,
  PREFERRED_TOP_UP_COUNTRY,
  SHOPPING_PREFERRED_STORES_PARAM_ENV,
  buildPreferredSiteQuery,
  isPreferredStore,
  loadPreferredStoreDomains,
  mergeShoppingLinks,
  parsePreferredStoreDomains,
  preferredStoresFingerprint,
  rankPreferredStores,
  resetPreferredStoresCacheForTests,
  unwrapShoppingUrl,
} from '../../src/functions/shopping-links/preferred-stores';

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
    colours: ['BLACK'],
    material: 'cotton',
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

function link(title: string, url: string, merchant?: string): ShoppingLink {
  const item: ShoppingLink = { title, url };
  if (merchant) {
    item.merchant = merchant;
  }
  return item;
}

const DOMAINS = ['asos.com', 'next.co.uk', 'zara.com'];

function vendors(options: {
  lens?: ShoppingLensClient;
  keywords?: KeywordExtractor;
  serp?: ShoppingSerpClient;
  preferredStores?: string[];
  getPreferredStoresParameter?: (name: string) => Promise<string | undefined>;
  nowMs?: () => number;
}) {
  return {
    keywords: options.keywords ?? {
      extract: jest.fn(async () => ['black nike t-shirt']),
    },
    serp:
      options.serp ??
      ({
        search: jest.fn(async () => [
          link('Top-up ASOS', 'https://www.asos.com/top-up', 'ASOS'),
        ]),
      } satisfies ShoppingSerpClient),
    lens:
      options.lens ??
      ({
        searchByImage: jest.fn(async () => ({
          products: [],
          visualMatches: [],
        })),
      } satisfies ShoppingLensClient),
    presignGet: jest.fn(async () => PRESIGNED_URL),
    cache: memoryCache(),
    getImage: jest.fn(async () => ({
      bytes: Buffer.from('jpeg-bytes'),
      contentType: 'image/jpeg',
    })),
    ...(options.preferredStores
      ? { preferredStores: options.preferredStores }
      : {}),
    getPreferredStoresParameter: options.getPreferredStoresParameter,
    nowMs: options.nowMs,
  };
}

describe('preferred-store matching and ranking (WARDROBE-310)', () => {
  it('ranks preferred stores first and keeps relevance order within each group', () => {
    const ranked = rankPreferredStores(
      [
        link('Nike 1', 'https://www.nike.com/a', 'Nike'),
        link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
        link('Zara 1', 'https://www.zara.com/a', 'Zara'),
        link('Nike 2', 'https://www.nike.com/b', 'Nike'),
        link('ASOS 2', 'https://www.asos.com/b', 'ASOS'),
      ],
      DOMAINS,
    );
    expect(ranked.map((entry) => entry.title)).toEqual([
      'ASOS 1',
      'Zara 1',
      'ASOS 2',
      'Nike 1',
      'Nike 2',
    ]);
  });

  it('matches www. and uk. subdomains on the registrable domain', () => {
    expect(
      isPreferredStore(
        link('ASOS', 'https://www.asos.com/product/1', 'ASOS'),
        DOMAINS,
      ),
    ).toBe(true);
    expect(
      isPreferredStore(
        link('ASOS UK', 'https://uk.asos.com/product/1'),
        DOMAINS,
      ),
    ).toBe(true);
    expect(
      isPreferredStore(
        link('Next', 'https://www.next.co.uk/g123', 'Next'),
        DOMAINS,
      ),
    ).toBe(true);
  });

  it('does not match substring hosts like notnext.co.uk', () => {
    expect(
      isPreferredStore(link('Impostor', 'https://notnext.co.uk/g123'), DOMAINS),
    ).toBe(false);
    expect(
      isPreferredStore(link('Impostor', 'https://next.co.uk.evil.com/x'), DOMAINS),
    ).toBe(false);
  });

  it('unwraps a Google redirect to the real target domain', () => {
    const wrapped =
      'https://www.google.com/url?q=https%3A%2F%2Fwww.next.co.uk%2Fstyle%2F123&sa=U';
    expect(unwrapShoppingUrl(wrapped)).toBe('https://www.next.co.uk/style/123');
    expect(
      isPreferredStore(link('Next redirect', wrapped, 'Google'), DOMAINS),
    ).toBe(true);
  });

  it('falls back to the store name when the URL has no usable domain', () => {
    expect(
      isPreferredStore(
        link('PLT', 'https://www.google.com/url?sa=U', 'Pretty Little Thing'),
        ['prettylittlething.com'],
      ),
    ).toBe(true);
    expect(
      isPreferredStore(
        link('ASOS', 'https://www.google.com/search?q=asos+dress', 'ASOS'),
        DOMAINS,
      ),
    ).toBe(true);
    expect(
      isPreferredStore(
        link('Unknown', 'https://www.google.com/url?sa=U', 'Nike'),
        DOMAINS,
      ),
    ).toBe(false);
  });

  it('removes duplicates by normalised link and title+store', () => {
    const merged = mergeShoppingLinks(
      [
        link('ASOS dress', 'https://www.asos.com/p1/', 'ASOS'),
        link('Zara dress', 'https://www.zara.com/p1', 'Zara'),
      ],
      [
        link('ASOS dress', 'https://asos.com/p1', 'ASOS'),
        link('ASOS dress', 'https://www.asos.com/p1?utm=1', 'ASOS'),
        link('ASOS dress', 'https://www.next.co.uk/other', 'ASOS'),
        link('New ASOS', 'https://www.asos.com/p2', 'ASOS'),
      ],
    );
    expect(merged.map((entry) => entry.url)).toEqual([
      'https://www.asos.com/p1/',
      'https://www.zara.com/p1',
      'https://www.asos.com/p2',
    ]);
  });

  it('caps the site: query rather than overflowing with 16 domains', () => {
    const query = buildPreferredSiteQuery(
      'burgundy latex slip mini dress black lace hem',
      DEFAULT_PREFERRED_STORE_DOMAINS,
    );
    expect(query.length).toBeLessThanOrEqual(MAX_PREFERRED_SITE_QUERY_CHARS);
    expect(query).toContain('burgundy');
    expect(query).toContain('site:prettylittlething.com');
    expect(query).toContain('site:asos.com');
    expect(query).toMatch(/site:[a-z0-9.-]+ OR site:[a-z0-9.-]+/);

    const oversized = Array.from(
      { length: 80 },
      (_, index) => `brand${index}.example`,
    );
    const capped = buildPreferredSiteQuery('black cotton t-shirt', oversized);
    expect(capped.length).toBeLessThanOrEqual(MAX_PREFERRED_SITE_QUERY_CHARS);
    expect(capped.startsWith('black cotton t-shirt')).toBe(true);
    expect(capped).toContain('site:brand0.example');
  });
});

describe('preferred-store config and cache fingerprint (WARDROBE-310)', () => {
  beforeEach(() => {
    resetPreferredStoresCacheForTests();
    delete process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV];
  });

  afterEach(() => {
    resetPreferredStoresCacheForTests();
    delete process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV];
  });

  it('parses comma-separated domains and rejects malformed values', () => {
    expect(parsePreferredStoreDomains('ASOS.com, www.next.co.uk')).toEqual([
      'asos.com',
      'next.co.uk',
    ]);
    expect(parsePreferredStoreDomains('not a domain')).toBeUndefined();
    expect(parsePreferredStoreDomains('{"oops":true}')).toBeUndefined();
    expect(parsePreferredStoreDomains('[]')).toBeUndefined();
    expect(parsePreferredStoreDomains('')).toBeUndefined();
  });

  it('falls back to built-in defaults when SSM fails', async () => {
    process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV] =
      '/wardrobe/test/shopping-preferred-stores';
    const domains = await loadPreferredStoreDomains({
      getParameter: async () => {
        throw new Error('SSM unavailable');
      },
    });
    expect(domains).toEqual([...DEFAULT_PREFERRED_STORE_DOMAINS]);
  });

  it('falls back to built-in defaults when SSM is malformed', async () => {
    process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV] =
      '/wardrobe/test/shopping-preferred-stores';
    const domains = await loadPreferredStoreDomains({
      getParameter: async () => '????',
    });
    expect(domains).toEqual([...DEFAULT_PREFERRED_STORE_DOMAINS]);
  });

  it('loads the SSM list once per cold start', async () => {
    process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV] =
      '/wardrobe/test/shopping-preferred-stores';
    const getParameter = jest.fn(async () => 'asos.com,zara.com');
    const first = await loadPreferredStoreDomains({ getParameter });
    const second = await loadPreferredStoreDomains({ getParameter });
    expect(first).toEqual(['asos.com', 'zara.com']);
    expect(second).toEqual(first);
    expect(getParameter).toHaveBeenCalledTimes(1);
  });

  it('changes the cache fingerprint when the preferred list changes', () => {
    expect(SHOPPING_QUERY_VERSION).toBe('v5-preferred');
    const item = dynamoClothingItem();
    const asos = lookupShoppingCacheKey(item, OWNER_ID, ['asos.com']);
    const zara = lookupShoppingCacheKey(item, OWNER_ID, ['zara.com']);
    const asosAgain = lookupShoppingCacheKey(item, OWNER_ID, ['asos.com']);
    expect(asos).toMatch(/^[a-f0-9]{64}$/);
    expect(asos).not.toBe(zara);
    expect(asos).toBe(asosAgain);
    expect(preferredStoresFingerprint(['asos.com'])).not.toBe(
      preferredStoresFingerprint(['zara.com']),
    );
  });
});

describe('shopping-links preferred pipeline (WARDROBE-310)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
    resetPreferredStoresCacheForTests();
  });

  afterEach(() => {
    delete process.env.TABLE_NAME;
    delete process.env.MEDIA_BUCKET_NAME;
    resetPreferredStoresCacheForTests();
  });

  describe.each(['item', 'wish'] as const)('%s path', (path) => {
    it('runs the preferred top-up when there are fewer than 3 preferred results', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
            link('Nike 2', 'https://www.nike.com/b', 'Nike'),
            link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
          ],
          visualMatches: [],
        })),
      };
      const serp: ShoppingSerpClient = {
        search: jest.fn(async () => [
          link('Next 1', 'https://www.next.co.uk/a', 'Next'),
          link('Zara 1', 'https://www.zara.com/a', 'Zara'),
        ]),
      };
      const deps = vendors({ lens, serp });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.warning).toBeUndefined();
      expect(serp.search).toHaveBeenCalledTimes(1);
      expect(serp.search).toHaveBeenCalledWith(
        expect.objectContaining({
          country: PREFERRED_TOP_UP_COUNTRY,
          metadataQuery: expect.stringContaining('site:asos.com'),
        }),
      );
      expect(body.links.map((entry) => entry.title)).toEqual([
        'ASOS 1',
        'Next 1',
        'Zara 1',
        'Nike 1',
        'Nike 2',
      ]);
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(
        mockSend.mock.calls.some((call) => isEntitlementGet(call[0] as Command)),
      ).toBe(false);
      expect(dynamoEntitlement(OWNER_ID, 'FREE').tier).toBe('FREE');
    });

    it('skips the preferred top-up when there are already 3 preferred results', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
            link('Next 1', 'https://www.next.co.uk/a', 'Next'),
            link('Zara 1', 'https://www.zara.com/a', 'Zara'),
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
          ],
          visualMatches: [],
        })),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(deps.serp.search).not.toHaveBeenCalled();
      expect(body.links.map((entry) => entry.title)).toEqual([
        'ASOS 1',
        'Next 1',
        'Zara 1',
        'Nike 1',
      ]);
      expect(MIN_PREFERRED_RESULTS).toBe(3);
    });

    it('removes duplicates across Lens and top-up results', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('ASOS dress', 'https://www.asos.com/p1/', 'ASOS'),
            link('Nike tee', 'https://www.nike.com/t1', 'Nike'),
            link('Nike hoodie', 'https://www.nike.com/h1', 'Nike'),
          ],
          visualMatches: [],
        })),
      };
      const serp: ShoppingSerpClient = {
        search: jest.fn(async () => [
          link('ASOS dress', 'https://asos.com/p1', 'ASOS'),
          link('Next dress', 'https://www.next.co.uk/p2', 'Next'),
        ]),
      };
      const deps = vendors({ lens, serp });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.links.map((entry) => entry.title)).toEqual([
        'ASOS dress',
        'Next dress',
        'Nike tee',
        'Nike hoodie',
      ]);
    });

    it('skips the top-up when the budget is exhausted without throwing', async () => {
      mockOwned(path);
      let now = 0;
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => {
          now = SHOPPING_LINKS_REQUEST_DEADLINE_MS;
          return {
            products: [
              link('Nike 1', 'https://www.nike.com/a', 'Nike'),
              link('Nike 2', 'https://www.nike.com/b', 'Nike'),
              link('Nike 3', 'https://www.nike.com/c', 'Nike'),
            ],
            visualMatches: [],
          };
        }),
      };
      const deps = vendors({ lens, nowMs: () => now });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.warning).toBeUndefined();
      expect(body.links).toHaveLength(3);
      expect(body.links[0].merchant).toBe('Nike');
      expect(deps.serp.search).not.toHaveBeenCalled();
      expect(deps.keywords.extract).not.toHaveBeenCalled();
    });

    it('does not call OpenAI on a Lens hit even when the top-up runs', async () => {
      mockOwned(path);
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
            link('Nike 2', 'https://www.nike.com/b', 'Nike'),
            link('Nike 3', 'https://www.nike.com/c', 'Nike'),
          ],
          visualMatches: [],
        })),
      };
      const deps = vendors({ lens });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      expect(deps.keywords.extract).not.toHaveBeenCalled();
      expect(deps.serp.search).toHaveBeenCalledTimes(1);
      const metadataQuery = (deps.serp.search as jest.Mock).mock.calls[0][0]
        .metadataQuery as string;
      expect(metadataQuery).toContain('site:');
      expect(JSON.stringify(bodyOf(result))).not.toContain(PRESIGNED_URL);
      expect(JSON.stringify(bodyOf(result))).not.toContain('deadbeefsignature');
    });

    it('ranks the keyword-only fallback without dropping other stores', async () => {
      mockOwned(
        path,
        path === 'wish'
          ? dynamoWish({ originalKey: undefined, imageKeys: undefined })
          : dynamoClothingItem({ originalKey: undefined, imageKeys: undefined }),
      );
      const serp: ShoppingSerpClient = {
        search: jest.fn(async (input) => {
          if (input.country === PREFERRED_TOP_UP_COUNTRY) {
            throw new Error('top-up should be skipped when 3 preferred exist');
          }
          return [
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
            link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
            link('Zara 1', 'https://www.zara.com/a', 'Zara'),
            link('Next 1', 'https://www.next.co.uk/a', 'Next'),
          ];
        }),
      };
      const deps = vendors({ serp });
      const result = asResult(await handleShoppingLinks(event(path), deps));

      expect(result.statusCode).toBe(200);
      const body = bodyOf(result) as ShoppingLinksItemResult;
      expect(body.links.map((entry) => entry.title)).toEqual([
        'ASOS 1',
        'Zara 1',
        'Next 1',
        'Nike 1',
      ]);
      expect(serp.search).toHaveBeenCalledTimes(1);
      expect(deps.lens.searchByImage).not.toHaveBeenCalled();
    });

    it('uses built-in defaults when the SSM read fails and still returns 200', async () => {
      mockOwned(path);
      resetPreferredStoresCacheForTests();
      const previous = process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV];
      process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV] =
        '/wardrobe/test/shopping-preferred-stores';
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
            link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
            link('Zara 1', 'https://www.zara.com/a', 'Zara'),
            link('Next 1', 'https://www.next.co.uk/a', 'Next'),
          ],
          visualMatches: [],
        })),
      };
      try {
        const deps = vendors({
          lens,
          preferredStores: undefined,
          getPreferredStoresParameter: async () => {
            throw new Error('SSM down');
          },
        });
        const result = asResult(await handleShoppingLinks(event(path), deps));
        expect(result.statusCode).toBe(200);
        const body = bodyOf(result) as ShoppingLinksItemResult;
        expect(body.links.map((entry) => entry.title)).toEqual([
          'ASOS 1',
          'Zara 1',
          'Next 1',
          'Nike 1',
        ]);
        expect(deps.serp.search).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) {
          delete process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV];
        } else {
          process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV] = previous;
        }
      }
    });

    it('hits cache on a second call when the preferred list is not the defaults', async () => {
      mockOwned(path);
      const customStores = ['example-boutique.test'];
      const lens: ShoppingLensClient = {
        searchByImage: jest.fn(async () => ({
          products: [
            link('Nike 1', 'https://www.nike.com/a', 'Nike'),
            link('Nike 2', 'https://www.nike.com/b', 'Nike'),
            link('ASOS 1', 'https://www.asos.com/a', 'ASOS'),
          ],
          visualMatches: [],
        })),
      };
      const serp: ShoppingSerpClient = {
        search: jest.fn(async () => [
          link('Boutique 1', 'https://example-boutique.test/p1', 'Boutique'),
        ]),
      };
      const deps = vendors({
        lens,
        serp,
        preferredStores: customStores,
      });

      const first = asResult(await handleShoppingLinks(event(path), deps));
      expect(first.statusCode).toBe(200);
      const firstBody = bodyOf(first) as ShoppingLinksItemResult;
      expect(firstBody.cached).toBe(false);
      expect(firstBody.links.length).toBeGreaterThan(0);
      const lensCalls = (lens.searchByImage as jest.Mock).mock.calls.length;
      const serpCalls = (serp.search as jest.Mock).mock.calls.length;
      expect(lensCalls).toBe(1);

      const second = asResult(await handleShoppingLinks(event(path), deps));
      expect(second.statusCode).toBe(200);
      const secondBody = bodyOf(second) as ShoppingLinksItemResult;
      expect(secondBody.cached).toBe(true);
      expect(secondBody.links).toEqual(firstBody.links);
      expect(lens.searchByImage).toHaveBeenCalledTimes(lensCalls);
      expect(serp.search).toHaveBeenCalledTimes(serpCalls);
      expect(deps.keywords.extract).not.toHaveBeenCalled();
    });
  });
});
