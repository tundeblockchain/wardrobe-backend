import { createPresignedGetUrl, getObjectBytes } from '../../shared/s3';
import { logger } from '../../shared/logger';
import {
  DynamoItem,
  SHOPPING_UPSTREAM_WARNING_CODE,
  ShoppingLink,
  ShoppingLinksItemResult,
  ShoppingLinksWarning,
} from '../../shared/types';
import {
  ShoppingCacheEntry,
  ShoppingCacheStore,
  createDynamoShoppingCacheStore,
  isFreshShoppingCache,
  lookupShoppingCacheKey,
  newShoppingCacheEntry,
  shoppingCacheRowId,
} from './cache';
import {
  ShoppingLinksBudget,
  createShoppingLinksBudget,
} from './deadline';
import { upstreamFailureLogFields } from './http';
import {
  DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS,
  ItemImageBytes,
  KeywordExtractor,
  MAX_SHOPPING_IMAGE_BYTES,
  composeShoppingQuery,
  createOpenAiKeywordExtractor,
  fallbackShoppingQuery,
  mergeQueryIntoKeywords,
  preferredItemImageKey,
} from './keywords';
import {
  DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS,
  LENS_PRESIGNED_URL_EXPIRES_IN,
  ShoppingLensClient,
  ShoppingLinksSource,
  createBrightDataLensClient,
  pickLensLinks,
} from './lens';
import {
  DEFAULT_PREFERRED_STORE_DOMAINS,
  MIN_PREFERRED_RESULTS,
  PREFERRED_TOP_UP_COUNTRY,
  PreferredStoresLoader,
  buildPreferredSiteQuery,
  countPreferredStores,
  loadPreferredStoreDomains,
  mergeShoppingLinks,
  rankPreferredStores,
} from './preferred-stores';
import {
  DEFAULT_BRIGHT_DATA_TIMEOUT_MS,
  ShoppingSerpClient,
  brightDataFailureLogFields,
  buildShoppingQuery,
  createBrightDataSerpClient,
} from './serp';

const UPSTREAM_WARNING: ShoppingLinksWarning = {
  code: SHOPPING_UPSTREAM_WARNING_CODE,
  message: 'Shopping links are temporarily unavailable.',
};

export interface ShoppingLinksPipelineDeps {
  keywords?: KeywordExtractor;
  serp?: ShoppingSerpClient;
  lens?: ShoppingLensClient;
  presignGet?: (objectKey: string) => Promise<string>;
  cache?: ShoppingCacheStore;
  getImage?: (objectKey: string) => Promise<ItemImageBytes>;
  nowMs?: () => number;
  remainingTimeInMillis?: () => number;
  budget?: ShoppingLinksBudget;
  /** Injected preferred-store list (tests). Runtime loads from SSM once. */
  preferredStores?: string[];
  getPreferredStoresParameter?: PreferredStoresLoader['getParameter'];
}

export function resultFromCache(
  entry: {
    itemId: string;
    wardrobeId: string;
    keywords: string[];
    links: ShoppingLinkLike[];
  },
  options: { warning?: ShoppingLinksWarning } = {},
): ShoppingLinksItemResult {
  const result: ShoppingLinksItemResult = {
    itemId: entry.itemId,
    wardrobeId: entry.wardrobeId,
    keywords: entry.keywords,
    cached: true,
    links: entry.links.map(cloneLink),
  };
  if (options.warning) {
    result.warning = options.warning;
  }
  return result;
}

export function emptyShoppingResult(
  item: DynamoItem,
  options: { warning?: ShoppingLinksWarning; keywords?: string[] } = {},
): ShoppingLinksItemResult {
  const result: ShoppingLinksItemResult = {
    itemId: String(item.itemId),
    wardrobeId: String(item.wardrobeId),
    keywords: options.keywords ?? [],
    cached: false,
    links: [],
  };
  if (options.warning) {
    result.warning = options.warning;
  }
  return result;
}

export async function resolveItemShoppingLinks(
  userId: string,
  item: DynamoItem,
  linksPerItem: number,
  deps: ShoppingLinksPipelineDeps = {},
): Promise<ShoppingLinksItemResult> {
  const cache = deps.cache ?? createDynamoShoppingCacheStore();
  const clock = deps.nowMs ?? Date.now;
  const nowMs = clock();
  const budget =
    deps.budget ??
    createShoppingLinksBudget({
      nowMs: clock,
      remainingTimeInMillis: deps.remainingTimeInMillis,
    });
  const preferredStores = await resolvePreferredStores(deps);
  const lookupKey = lookupShoppingCacheKey(item, userId, preferredStores);
  const stored = await cache.read(userId, shoppingCacheRowId(item));

  if (isFreshShoppingCache(stored, lookupKey, nowMs)) {
    return resultFromCache(stored);
  }

  try {
    const lensHit = await tryLensShoppingLinks(item, linksPerItem, deps, budget);
    if (lensHit) {
      const links = await applyPreferredRanking(
        item,
        lensHit.links,
        linksPerItem,
        budget,
        deps,
        preferredStores,
      );
      return cacheAndReturn(
        userId,
        item,
        {
          keywords: [],
          query: lensHit.source,
          links,
          source: lensHit.source,
        },
        cache,
        nowMs,
        lookupKey,
      );
    }

    const keywordsClient = deps.keywords ?? createOpenAiKeywordExtractor();
    const openaiTimeout = budget.timeoutFor(DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS);
    const cover =
      openaiTimeout === undefined
        ? { failed: false }
        : await loadCoverImage(item, deps.getImage);
    const { keywords, query } = await keywordsAndQueryFromCover(
      item,
      cover,
      keywordsClient,
      openaiTimeout,
    );
    const serpTimeout = budget.timeoutFor(DEFAULT_BRIGHT_DATA_TIMEOUT_MS);
    if (serpTimeout === undefined) {
      logger.warn('Shopping-links keyword SERP skipped; request budget exhausted', {
        itemId: item.itemId,
        remainingMs: budget.remainingMs(),
      });
      return warningResult(item, stored);
    }
    const serp = deps.serp ?? createBrightDataSerpClient();
    const searched = await serp.search({
      keywords,
      metadataQuery: query,
      maxLinks: linksPerItem,
      timeoutMs: serpTimeout,
    });
    const links = await applyPreferredRanking(
      item,
      searched,
      linksPerItem,
      budget,
      deps,
      preferredStores,
      query,
    );

    return cacheAndReturn(
      userId,
      item,
      { keywords, query, links, source: 'keyword' },
      cache,
      nowMs,
      lookupKey,
    );
  } catch (error) {
    logger.warn('Shopping-links upstream unavailable', {
      itemId: item.itemId,
      error: error instanceof Error ? error.message : 'unknown',
      ...upstreamFailureLogFields(error),
      ...brightDataFailureLogFields(error),
    });
    return warningResult(item, stored);
  }
}

export function isUpstreamFailure(result: ShoppingLinksItemResult): boolean {
  return (
    result.links.length === 0 &&
    result.warning?.code === SHOPPING_UPSTREAM_WARNING_CODE &&
    !result.cached
  );
}

function warningResult(
  item: DynamoItem,
  stored: ShoppingCacheEntry | undefined,
): ShoppingLinksItemResult {
  if (stored) {
    return resultFromCache(stored, { warning: UPSTREAM_WARNING });
  }
  return emptyShoppingResult(item, { warning: UPSTREAM_WARNING });
}

async function tryLensShoppingLinks(
  item: DynamoItem,
  maxLinks: number,
  deps: ShoppingLinksPipelineDeps,
  budget: ShoppingLinksBudget,
): Promise<{ links: ShoppingLink[]; source: ShoppingLinksSource } | undefined> {
  const coverKey = preferredItemImageKey(item);
  if (!coverKey) {
    return undefined;
  }

  const timeoutMs = budget.timeoutFor(DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS);
  if (timeoutMs === undefined) {
    logger.warn('Shopping-links Lens skipped; request budget exhausted', {
      itemId: item.itemId,
      remainingMs: budget.remainingMs(),
    });
    return undefined;
  }

  try {
    const presign = deps.presignGet ?? defaultPresignGet;
    const imageUrl = await presign(coverKey);
    const lens = deps.lens ?? createBrightDataLensClient();
    const result = await lens.searchByImage({ imageUrl, maxLinks, timeoutMs });
    const picked = pickLensLinks(result, maxLinks);
    if (picked) {
      logger.info('Shopping-links served from Lens', {
        itemId: item.itemId,
        source: picked.source,
        linkCount: picked.links.length,
      });
    }
    return picked;
  } catch (error) {
    logger.warn('Shopping-links Lens unavailable; falling back to keyword search', {
      itemId: item.itemId,
      error: error instanceof Error ? error.message : 'unknown',
      ...upstreamFailureLogFields(error),
      ...brightDataFailureLogFields(error),
    });
    return undefined;
  }
}

async function cacheAndReturn(
  userId: string,
  item: DynamoItem,
  resolved: {
    keywords: string[];
    query: string;
    links: ShoppingLink[];
    source: ShoppingLinksSource;
  },
  cache: ShoppingCacheStore,
  nowMs: number,
  cacheKey: string,
): Promise<ShoppingLinksItemResult> {
  await cache.write(
    newShoppingCacheEntry({
      userId,
      item,
      cacheKey,
      keywords: resolved.keywords,
      query: resolved.query,
      links: resolved.links,
      nowMs,
      source: resolved.source,
    }),
  );

  return {
    itemId: String(item.itemId),
    wardrobeId: String(item.wardrobeId),
    keywords: resolved.keywords,
    cached: false,
    links: resolved.links,
  };
}

async function defaultPresignGet(objectKey: string): Promise<string> {
  const { imageUrl } = await createPresignedGetUrl({
    objectKey,
    expiresIn: LENS_PRESIGNED_URL_EXPIRES_IN,
  });
  return imageUrl;
}

interface CoverImageLoad {
  image?: ItemImageBytes;
  failed: boolean;
}

async function keywordsAndQueryFromCover(
  item: DynamoItem,
  cover: CoverImageLoad,
  keywordsClient: KeywordExtractor,
  timeoutMs?: number,
): Promise<{ keywords: string[]; query: string }> {
  const titleQuery =
    composeShoppingQuery({}, item) || fallbackShoppingQuery(item);

  if (timeoutMs === undefined || !cover.image) {
    return titleFallback(titleQuery);
  }

  try {
    const keywords = await keywordsClient.extract({
      item,
      image: cover.image,
      timeoutMs,
    });
    const query = buildShoppingQuery(
      keywords,
      composeShoppingQuery({}, item, keywords.slice(0, 1)) || titleQuery,
    );
    if (!query) {
      logger.warn(
        'Shopping-links cover analysis produced an empty query; falling back to title query',
        {
          itemId: item.itemId,
          reason: 'empty_cover_query',
        },
      );
      return titleFallback(titleQuery);
    }
    return { keywords: mergeQueryIntoKeywords(query, keywords), query };
  } catch (error) {
    logger.warn(
      'Shopping-links cover analysis failed; falling back to title query',
      {
        itemId: item.itemId,
        reason: 'cover_analysis_failed',
        error: error instanceof Error ? error.message : 'unknown',
        ...upstreamFailureLogFields(error),
      },
    );
    return titleFallback(titleQuery);
  }
}

function titleFallback(titleQuery: string): { keywords: string[]; query: string } {
  if (!titleQuery) {
    throw new Error('Shopping query is empty');
  }
  return { keywords: [titleQuery], query: titleQuery };
}

async function loadCoverImage(
  item: DynamoItem,
  getImage?: (objectKey: string) => Promise<ItemImageBytes>,
): Promise<CoverImageLoad> {
  const objectKey = preferredItemImageKey(item);
  if (!objectKey) {
    return { failed: false };
  }
  try {
    const loaded = getImage
      ? await getImage(objectKey)
      : await getObjectBytes(objectKey);
    if (!loaded.bytes || loaded.bytes.length === 0) {
      logger.warn(
        'Shopping-links cover image unavailable; falling back to title query',
        {
          itemId: item.itemId,
          reason: 'empty_cover_bytes',
        },
      );
      return { failed: true };
    }
    if (loaded.bytes.length > MAX_SHOPPING_IMAGE_BYTES) {
      logger.warn(
        'Shopping-links cover image exceeds OpenAI size cap; falling back to title query',
        {
          itemId: item.itemId,
          reason: 'cover_image_too_large',
          bytes: loaded.bytes.length,
        },
      );
      return { failed: true };
    }
    return {
      image: {
        bytes: loaded.bytes,
        contentType: loaded.contentType,
      },
      failed: false,
    };
  } catch (error) {
    logger.warn(
      'Shopping-links cover image unavailable; falling back to title query',
      {
        itemId: item.itemId,
        reason: 'cover_image_unavailable',
        error: error instanceof Error ? error.message : 'unknown',
      },
    );
    return { failed: true };
  }
}

async function applyPreferredRanking(
  item: DynamoItem,
  assembled: ShoppingLink[],
  maxLinks: number,
  budget: ShoppingLinksBudget,
  deps: ShoppingLinksPipelineDeps,
  preferredStores: string[],
  keywordQuery?: string,
): Promise<ShoppingLink[]> {
  let links = rankPreferredStores(assembled, preferredStores);
  links = await maybePreferredTopUp(
    item,
    links,
    maxLinks,
    budget,
    deps,
    preferredStores,
    keywordQuery,
  );
  return links.slice(0, maxLinks);
}

async function maybePreferredTopUp(
  item: DynamoItem,
  ranked: ShoppingLink[],
  maxLinks: number,
  budget: ShoppingLinksBudget,
  deps: ShoppingLinksPipelineDeps,
  preferredStores: string[],
  keywordQuery?: string,
): Promise<ShoppingLink[]> {
  if (
    preferredStores.length === 0 ||
    countPreferredStores(ranked, preferredStores) >= MIN_PREFERRED_RESULTS
  ) {
    return ranked;
  }

  const timeoutMs = budget.timeoutFor(DEFAULT_BRIGHT_DATA_TIMEOUT_MS);
  if (timeoutMs === undefined) {
    logger.warn(
      'Shopping-links preferred top-up skipped; request budget exhausted',
      {
        itemId: item.itemId,
        remainingMs: budget.remainingMs(),
      },
    );
    return ranked;
  }

  const metadataQuery = metadataQueryForPreferredTopUp(item, keywordQuery);
  if (!metadataQuery) {
    return ranked;
  }

  const siteQuery = buildPreferredSiteQuery(metadataQuery, preferredStores);
  if (!siteQuery) {
    return ranked;
  }

  try {
    const serp = deps.serp ?? createBrightDataSerpClient();
    const extra = await serp.search({
      keywords: [],
      metadataQuery: siteQuery,
      maxLinks,
      timeoutMs,
      country: PREFERRED_TOP_UP_COUNTRY,
    });
    return rankPreferredStores(
      mergeShoppingLinks(ranked, extra),
      preferredStores,
    );
  } catch (error) {
    logger.warn('Shopping-links preferred top-up unavailable', {
      itemId: item.itemId,
      error: error instanceof Error ? error.message : 'unknown',
      ...upstreamFailureLogFields(error),
      ...brightDataFailureLogFields(error),
    });
    return ranked;
  }
}

function metadataQueryForPreferredTopUp(
  item: DynamoItem,
  keywordQuery?: string,
): string {
  const reused = keywordQuery?.replace(/\s+/g, ' ').trim();
  if (reused && !reused.startsWith('lens-')) {
    return reused;
  }
  return composeShoppingQuery({}, item) || fallbackShoppingQuery(item);
}

async function resolvePreferredStores(
  deps: ShoppingLinksPipelineDeps,
): Promise<string[]> {
  if (deps.preferredStores) {
    return deps.preferredStores;
  }
  try {
    return await loadPreferredStoreDomains({
      getParameter: deps.getPreferredStoresParameter,
    });
  } catch {
    return [...DEFAULT_PREFERRED_STORE_DOMAINS];
  }
}

type ShoppingLinkLike = {
  title: string;
  url: string;
  merchant?: string;
  price?: string;
  currency?: string;
  imageUrl?: string;
};

function cloneLink(link: ShoppingLinkLike): ShoppingLinkLike {
  const cloned: ShoppingLinkLike = { title: link.title, url: link.url };
  if (link.merchant) {
    cloned.merchant = link.merchant;
  }
  if (link.price) {
    cloned.price = link.price;
  }
  if (link.currency) {
    cloned.currency = link.currency;
  }
  if (link.imageUrl) {
    cloned.imageUrl = link.imageUrl;
  }
  return cloned;
}
