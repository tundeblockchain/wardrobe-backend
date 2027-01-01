import { logger } from '../../shared/logger';
import { ShoppingLink } from '../../shared/types';
import {
  FetchLike,
  asRecord,
  firstString,
  headerValue,
  looksLikeHtml,
  parseJsonContent,
  timeoutErrorFromAbort,
} from './http';
import {
  BRIGHT_DATA_SERP_FORMAT,
  BrightDataSecret,
  BrightDataSerpError,
  brightDataFailureLogFields,
  buildBrightDataRequestBody,
  loadBrightDataSecret,
} from './serp';

/** Fewer mapped products than this falls through to `visual_matches`. */
export const MIN_LENS_PRODUCTS = 3;
/** Shared deadline for the Lens products call and optional visual_matches follow-up. */
export const DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS = 12_000;
/** Short-lived S3 GET so Bright Data can fetch the cover photo. */
export const LENS_PRESIGNED_URL_EXPIRES_IN = 180;
export const LENS_COUNTRY = 'uk';
export const LENS_LANGUAGE = 'en';
export const LENS_BRD_JSON = '1';
export const LENS_TAB_PRODUCTS = 'products';
export const LENS_TAB_VISUAL_MATCHES = 'visual_matches';

const LENS_PRODUCT_BUCKETS = [
  'products',
  'shopping',
  'shopping_results',
  'product_results',
] as const;
const LENS_VISUAL_BUCKETS = [
  'visual_matches',
  'visualMatches',
  'images',
  'exact_matches',
] as const;
const MIN_VISUAL_MATCHES_FOLLOW_UP_MS = 1_500;

export type ShoppingLinksSource =
  | 'lens-products'
  | 'lens-visual-matches'
  | 'keyword';

export type LensTab = typeof LENS_TAB_PRODUCTS | typeof LENS_TAB_VISUAL_MATCHES;

export interface LensSearchResult {
  products: ShoppingLink[];
  visualMatches: ShoppingLink[];
}

export interface ShoppingLensClient {
  searchByImage(input: {
    imageUrl: string;
    maxLinks: number;
    timeoutMs?: number;
  }): Promise<LensSearchResult>;
}

export interface BrightDataLensOptions {
  fetchSecret?: () => Promise<BrightDataSecret>;
  httpPost?: FetchLike;
}

/**
 * Bright Data Google Lens via the existing SERP zone (`POST /request`).
 * Cover photo is a short-lived presigned S3 GET, URL-encoded in
 * `uploadbyurl?url=`. Tests inject fetchSecret / httpPost.
 */
export function createBrightDataLensClient(
  options: BrightDataLensOptions = {},
): ShoppingLensClient {
  const fetchSecret = options.fetchSecret ?? loadBrightDataSecret;
  const defaultTimeoutMs = readLensTimeoutMs();
  const httpPost = options.httpPost ?? defaultLensFetch;

  return {
    async searchByImage(input): Promise<LensSearchResult> {
      const timeoutMs = input.timeoutMs ?? defaultTimeoutMs;
      const secret = await fetchSecret();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const deadline = Date.now() + timeoutMs;

      try {
        const productsPayload = await postLens(
          secret,
          httpPost,
          input.imageUrl,
          LENS_TAB_PRODUCTS,
          controller.signal,
          timeoutMs,
        );
        const products = mapLensToLinks(
          collectLensRows(productsPayload, LENS_PRODUCT_BUCKETS),
          input.maxLinks,
        );
        let visualMatches = mapLensToLinks(
          collectLensRows(productsPayload, LENS_VISUAL_BUCKETS),
          input.maxLinks,
        );

        const remaining = deadline - Date.now();
        if (
          products.length < MIN_LENS_PRODUCTS &&
          visualMatches.length === 0 &&
          remaining >= MIN_VISUAL_MATCHES_FOLLOW_UP_MS &&
          !controller.signal.aborted
        ) {
          try {
            const visualPayload = await postLens(
              secret,
              httpPost,
              input.imageUrl,
              LENS_TAB_VISUAL_MATCHES,
              controller.signal,
              remaining,
            );
            visualMatches = mapLensToLinks(
              collectLensRows(visualPayload, LENS_VISUAL_BUCKETS),
              input.maxLinks,
            );
          } catch (error) {
            logger.warn('Shopping-links Lens visual_matches unavailable', {
              error: error instanceof Error ? error.message : 'unknown',
              ...brightDataFailureLogFields(error),
            });
          }
        }

        return { products, visualMatches };
      } catch (error) {
        throw timeoutErrorFromAbort(error, timeoutMs, 'Bright Data Lens');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function buildGoogleLensUrl(imageUrl: string, tab: LensTab): string {
  const url = new URL('https://lens.google.com/uploadbyurl');
  url.searchParams.set('url', imageUrl);
  url.searchParams.set('brd_json', LENS_BRD_JSON);
  url.searchParams.set('brd_lens', tab);
  url.searchParams.set('hl', LENS_LANGUAGE);
  url.searchParams.set('gl', LENS_COUNTRY);
  return url.toString();
}

export function pickLensLinks(
  result: LensSearchResult,
  maxLinks: number,
): { links: ShoppingLink[]; source: ShoppingLinksSource } | undefined {
  const products = result.products.slice(0, maxLinks);
  const visualMatches = result.visualMatches.slice(0, maxLinks);
  if (products.length >= MIN_LENS_PRODUCTS) {
    return { links: products, source: 'lens-products' };
  }
  if (visualMatches.length > 0) {
    return { links: visualMatches, source: 'lens-visual-matches' };
  }
  return undefined;
}

export function mapLensToLinks(
  rows: Record<string, unknown>[],
  maxLinks: number,
): ShoppingLink[] {
  const links: ShoppingLink[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const mapped = toLensShoppingLink(row);
    if (!mapped) {
      continue;
    }
    const signature = `${mapped.url}|${mapped.title.toLowerCase()}`;
    if (seen.has(signature)) {
      continue;
    }
    seen.add(signature);
    links.push(mapped);
    if (links.length >= maxLinks) {
      break;
    }
  }

  return links;
}

export function collectLensRows(
  payload: unknown,
  buckets: readonly string[],
): Record<string, unknown>[] {
  const unwrapped = unwrapLensPayload(payload);
  if (Array.isArray(unwrapped)) {
    // Bright Data sometimes unwraps to a bare row array with no products /
    // visual_matches buckets. The same rows are then considered for both
    // buckets; pickLensLinks still prefers mapped products first.
    return unwrapped.flatMap((entry) => {
      const rec = asRecord(entry);
      return rec ? [rec] : [];
    });
  }
  const record = asRecord(unwrapped);
  if (!record) {
    return [];
  }

  const rows: Record<string, unknown>[] = [];
  for (const key of buckets) {
    const bucket = record[key];
    if (!Array.isArray(bucket)) {
      continue;
    }
    for (const entry of bucket) {
      const rec = asRecord(entry);
      if (rec) {
        rows.push(rec);
      }
    }
  }
  return rows;
}

async function postLens(
  secret: BrightDataSecret,
  httpPost: FetchLike,
  imageUrl: string,
  tab: LensTab,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const targetUrl = buildGoogleLensUrl(imageUrl, tab);
  const body = buildBrightDataRequestBody(
    { zone: secret.zone, country: LENS_COUNTRY },
    targetUrl,
  );

  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await httpPost(secret.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret.apiToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw timeoutErrorFromAbort(error, timeoutMs, 'Bright Data Lens');
  }

  const contentType = headerValue(response.headers, 'content-type');
  const rawBody = await response.text();

  if (!response.ok) {
    throw new BrightDataSerpError(`Bright Data Lens HTTP ${response.status}`, {
      status: response.status,
      contentType,
      body: rawBody,
    });
  }

  let parsed: unknown;
  try {
    parsed = parseJsonContent(rawBody);
  } catch {
    throw new BrightDataSerpError('Bright Data Lens returned a non-JSON body', {
      status: response.status,
      contentType,
      body: rawBody,
    });
  }

  const nestedHtml = nestedHtmlWithoutLensRows(parsed);
  if (nestedHtml) {
    throw new BrightDataSerpError('Bright Data Lens returned a non-JSON body', {
      status: response.status,
      contentType: contentType ?? 'text/html',
      body: nestedHtml,
    });
  }

  return parsed;
}

function unwrapLensPayload(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record) {
    return payload;
  }
  const nestedBody = record.body ?? record.data ?? record.result;
  if (typeof nestedBody === 'string') {
    try {
      return parseJsonContent(nestedBody);
    } catch {
      return payload;
    }
  }
  if (nestedBody && typeof nestedBody === 'object') {
    return nestedBody;
  }
  return payload;
}

function nestedHtmlWithoutLensRows(payload: unknown): string | undefined {
  const record = asRecord(payload);
  if (!record || typeof record.body !== 'string' || !looksLikeHtml(record.body)) {
    return undefined;
  }
  const unwrapped = unwrapLensPayload(payload);
  if (
    collectLensRows(unwrapped, LENS_PRODUCT_BUCKETS).length > 0 ||
    collectLensRows(unwrapped, LENS_VISUAL_BUCKETS).length > 0
  ) {
    return undefined;
  }
  return record.body;
}

function toLensShoppingLink(row: Record<string, unknown>): ShoppingLink | undefined {
  const title = firstString(row, ['title', 'name', 'product_title', 'productName']);
  if (!title) {
    return undefined;
  }

  const url = firstHttpUrl(row, [
    'url',
    'link',
    'href',
    'product_link',
    'product_url',
    'productLink',
    'offer_link',
  ]);
  if (!url) {
    return undefined;
  }

  const link: ShoppingLink = { title, url };

  const merchant = merchantName(row);
  if (merchant) {
    link.merchant = merchant;
  }

  const price = priceString(row);
  if (price) {
    link.price = price;
  }

  const currency = currencyCode(row, price);
  if (currency) {
    link.currency = currency;
  }

  const imageUrl = firstHttpUrl(row, [
    'imageUrl',
    'image_url',
    'thumbnail',
    'thumbnail_url',
    'image',
    'img',
  ]);
  if (imageUrl) {
    link.imageUrl = imageUrl;
  }

  return link;
}

function merchantName(row: Record<string, unknown>): string | undefined {
  const direct = firstString(row, [
    'merchant',
    'shop',
    'source',
    'store',
    'seller',
    'vendor',
  ]);
  if (direct) {
    return direct;
  }
  for (const key of ['merchant', 'shop', 'source', 'store', 'seller']) {
    const nested = asRecord(row[key]);
    const name = nested
      ? firstString(nested, ['name', 'title', 'shop', 'source'])
      : undefined;
    if (name) {
      return name;
    }
  }
  return undefined;
}

function priceString(row: Record<string, unknown>): string | undefined {
  const direct = firstString(row, ['price', 'price_str', 'extracted_price']);
  if (direct) {
    return direct;
  }
  const nested = asRecord(row.price);
  if (nested) {
    return (
      firstString(nested, ['raw', 'value', 'display', 'amount', 'current']) ??
      (typeof nested.value === 'number' ? String(nested.value) : undefined)
    );
  }
  if (typeof row.price === 'number' && Number.isFinite(row.price)) {
    return String(row.price);
  }
  return undefined;
}

function currencyCode(row: Record<string, unknown>, price?: string): string | undefined {
  const explicit = firstString(row, ['currency', 'currencyCode', 'currency_code']);
  if (explicit) {
    return explicit.toUpperCase();
  }
  const nested = asRecord(row.price);
  const nestedCode = nested
    ? firstString(nested, ['currency', 'currencyCode', 'code'])
    : undefined;
  if (nestedCode) {
    return nestedCode.toUpperCase();
  }
  if (!price) {
    return undefined;
  }
  if (price.includes('£')) {
    return 'GBP';
  }
  if (price.includes('€')) {
    return 'EUR';
  }
  if (price.includes('$')) {
    return 'USD';
  }
  return undefined;
}

function firstHttpUrl(
  record: Record<string, unknown>,
  keysToTry: string[],
): string | undefined {
  for (const key of keysToTry) {
    const value = record[key];
    if (typeof value === 'string' && isHttpUrl(value)) {
      return value.trim();
    }
    const nested = asRecord(value);
    if (nested) {
      const nestedUrl = firstString(nested, ['url', 'href', 'link', 'src']);
      if (nestedUrl && isHttpUrl(nestedUrl)) {
        return nestedUrl;
      }
    }
  }
  return undefined;
}

function isHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

const defaultLensFetch: FetchLike = async (url, init) => fetch(url, init);

function readLensTimeoutMs(): number {
  const raw = process.env.BRIGHT_DATA_LENS_TIMEOUT_MS?.trim();
  if (!raw) {
    return DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS;
}
