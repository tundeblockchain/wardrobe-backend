import { createHash } from 'crypto';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { logger } from '../../shared/logger';
import { ShoppingLink } from '../../shared/types';

/**
 * Built-in preferred store domains (WARDROBE-310). Used when SSM is unset,
 * unreadable, or malformed. Never fail the request because of config.
 */
export const DEFAULT_PREFERRED_STORE_DOMAINS = [
  'prettylittlething.com',
  'shein.co.uk',
  'shein.com',
  'next.co.uk',
  'boohoo.com',
  'asos.com',
  'fashionnova.com',
  'riverisland.com',
  'newlook.com',
  'zara.com',
  'hm.com',
  'houseofcb.com',
  'ohpolly.com',
  'karenmillen.com',
  'reiss.com',
  'self-portrait.com',
] as const;

export type PreferredStoreDomain = (typeof DEFAULT_PREFERRED_STORE_DOMAINS)[number];

/** Env var holding the SSM parameter name (not the domain list). */
export const SHOPPING_PREFERRED_STORES_PARAM_ENV =
  'SHOPPING_PREFERRED_STORES_PARAM';

/** Fewer preferred hits than this triggers one site-restricted SERP top-up. */
export const MIN_PREFERRED_RESULTS = 3;
/** Google `gl` for the preferred-store top-up (existing SERP zone). */
export const PREFERRED_TOP_UP_COUNTRY = 'uk';
/**
 * Combined metadata + `site:` query cap. 16 domains with ORs is long;
 * drop sites from the end rather than blow the search URL.
 */
export const MAX_PREFERRED_SITE_QUERY_CHARS = 1024;
const PREFERRED_STORES_FINGERPRINT_CHARS = 12;
const SSM_REQUEST_TIMEOUT_MS = 1_500;
const SSM_MAX_ATTEMPTS = 1;

export function shoppingPreferredStoresParamName(stage: string): string {
  return `/wardrobe/${stage}/shopping-preferred-stores`;
}

export function preferredStoresStringValue(
  domains: readonly string[] = DEFAULT_PREFERRED_STORE_DOMAINS,
): string {
  return domains.join(',');
}

export function preferredStoresFingerprint(domains: readonly string[]): string {
  const normalised = domains.map((domain) => domain.trim().toLowerCase()).join('|');
  return createHash('sha256')
    .update(normalised)
    .digest('hex')
    .slice(0, PREFERRED_STORES_FINGERPRINT_CHARS);
}

let cachedPreferredStores: string[] | undefined;
let inflightPreferredStores: Promise<string[]> | undefined;

/** Test-only: drop the cold-start cache so SSM loader cases can re-run. */
export function resetPreferredStoresCacheForTests(): void {
  cachedPreferredStores = undefined;
  inflightPreferredStores = undefined;
}

export interface PreferredStoresLoader {
  getParameter?: (name: string) => Promise<string | undefined>;
}

/**
 * Load the preferred-store list once per cold start. SSM failures and
 * malformed values fall back to {@link DEFAULT_PREFERRED_STORE_DOMAINS}
 * and stay cached for this Lambda instance until the next cold start.
 */
export async function loadPreferredStoreDomains(
  options: PreferredStoresLoader = {},
): Promise<string[]> {
  if (cachedPreferredStores) {
    return cachedPreferredStores;
  }
  if (!inflightPreferredStores) {
    inflightPreferredStores = readPreferredStoreDomains(options).then(
      (domains) => {
        cachedPreferredStores = domains;
        return domains;
      },
    );
  }
  return inflightPreferredStores;
}

export function parsePreferredStoreDomains(
  raw: string | undefined,
): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  let parts: string[];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) {
        return undefined;
      }
      parts = parsed.filter((value): value is string => typeof value === 'string');
    } catch {
      return undefined;
    }
  } else {
    parts = trimmed.split(/[\s,]+/);
  }

  const domains: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const domain = normalizePreferredDomain(part);
    if (!domain || seen.has(domain)) {
      continue;
    }
    seen.add(domain);
    domains.push(domain);
  }
  return domains.length > 0 ? domains : undefined;
}

/**
 * Unwrap Google redirect URLs (`google.com/url?q=`) to the real target.
 * Non-Google links are returned unchanged.
 */
export function unwrapShoppingUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed);
    if (!isGoogleHost(url.hostname)) {
      return trimmed;
    }
    if (url.pathname === '/url' || url.pathname.endsWith('/url')) {
      for (const key of ['q', 'url']) {
        const value = url.searchParams.get(key);
        if (!value || !isHttpUrl(value)) {
          continue;
        }
        try {
          const inner = new URL(value);
          if (!isGoogleHost(inner.hostname)) {
            return value;
          }
        } catch {
          return value;
        }
      }
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function normalisedShoppingLink(url: string): string {
  const unwrapped = unwrapShoppingUrl(url);
  try {
    const parsed = new URL(unwrapped);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return unwrapped.trim().toLowerCase();
  }
}

export function isPreferredStore(
  link: Pick<ShoppingLink, 'url' | 'merchant'>,
  domains: readonly string[],
): boolean {
  const host = usableProductHost(link.url);
  if (host && domains.some((domain) => hostMatchesPreferredDomain(host, domain))) {
    return true;
  }
  const merchant = link.merchant?.trim();
  if (!merchant) {
    return false;
  }
  return domains.some((domain) => merchantMatchesStore(merchant, domain));
}

/**
 * Preferred stores first, original relevance order kept within each group.
 */
export function rankPreferredStores(
  links: ShoppingLink[],
  domains: readonly string[],
): ShoppingLink[] {
  if (domains.length === 0 || links.length < 2) {
    return [...links];
  }
  const preferred: ShoppingLink[] = [];
  const rest: ShoppingLink[] = [];
  for (const link of links) {
    if (isPreferredStore(link, domains)) {
      preferred.push(link);
    } else {
      rest.push(link);
    }
  }
  return [...preferred, ...rest];
}

export function countPreferredStores(
  links: ShoppingLink[],
  domains: readonly string[],
): number {
  return links.reduce(
    (count, link) => count + (isPreferredStore(link, domains) ? 1 : 0),
    0,
  );
}

/**
 * Keep `primary` order, append `extra` that are not duplicates by
 * normalised link, then title+store.
 */
export function mergeShoppingLinks(
  primary: ShoppingLink[],
  extra: ShoppingLink[],
): ShoppingLink[] {
  const seenUrls = new Set<string>();
  const seenTitleStore = new Set<string>();
  const merged: ShoppingLink[] = [];

  for (const link of [...primary, ...extra]) {
    const urlKey = normalisedShoppingLink(link.url);
    const titleStoreKey = titleStoreSignature(link);
    if (urlKey && seenUrls.has(urlKey)) {
      continue;
    }
    if (titleStoreKey && seenTitleStore.has(titleStoreKey)) {
      continue;
    }
    if (urlKey) {
      seenUrls.add(urlKey);
    }
    if (titleStoreKey) {
      seenTitleStore.add(titleStoreKey);
    }
    merged.push(link);
  }
  return merged;
}

/**
 * Append `site:domain OR site:domain …` to the WARDROBE-308 metadata query.
 * Drops site terms from the end when the combined query is too long.
 */
export function buildPreferredSiteQuery(
  baseQuery: string,
  domains: readonly string[],
): string {
  const base = baseQuery.replace(/\s+/g, ' ').trim();
  const sites = domains
    .map((domain) => normalizePreferredDomain(domain))
    .filter((domain): domain is string => Boolean(domain))
    .map((domain) => `site:${domain}`);

  let used = [...sites];
  while (used.length > 0) {
    const clause = used.join(' OR ');
    const combined = base ? `${base} ${clause}` : clause;
    if (combined.length <= MAX_PREFERRED_SITE_QUERY_CHARS) {
      return combined;
    }
    used = used.slice(0, -1);
  }
  return base.slice(0, MAX_PREFERRED_SITE_QUERY_CHARS).trim();
}

async function readPreferredStoreDomains(
  options: PreferredStoresLoader,
): Promise<string[]> {
  const name = process.env[SHOPPING_PREFERRED_STORES_PARAM_ENV]?.trim();
  if (!name) {
    return [...DEFAULT_PREFERRED_STORE_DOMAINS];
  }

  try {
    const getter = options.getParameter ?? getSsmParameter;
    const raw = await getter(name);
    const parsed = parsePreferredStoreDomains(raw);
    if (!parsed) {
      logger.warn(
        'Shopping-links preferred stores SSM value missing or malformed; using defaults',
      );
      return [...DEFAULT_PREFERRED_STORE_DOMAINS];
    }
    return parsed;
  } catch (error) {
    logger.warn(
      'Shopping-links preferred stores SSM read failed; using defaults',
      {
        error: error instanceof Error ? error.message : 'unknown',
      },
    );
    return [...DEFAULT_PREFERRED_STORE_DOMAINS];
  }
}

async function getSsmParameter(name: string): Promise<string | undefined> {
  const ssm = new SSMClient({
    maxAttempts: SSM_MAX_ATTEMPTS,
    requestHandler: {
      connectionTimeout: SSM_REQUEST_TIMEOUT_MS,
      requestTimeout: SSM_REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
  const result = await ssm.send(new GetParameterCommand({ Name: name }));
  const value = result.Parameter?.Value;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizePreferredDomain(raw: string): string | undefined {
  let value = raw.trim().toLowerCase();
  if (!value) {
    return undefined;
  }
  value = value.replace(/^https?:\/\//, '');
  const slash = value.indexOf('/');
  if (slash >= 0) {
    value = value.slice(0, slash);
  }
  value = value.replace(/^www\./, '');
  if (
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      value,
    )
  ) {
    return undefined;
  }
  return value;
}

function usableProductHost(url: string): string | undefined {
  const unwrapped = unwrapShoppingUrl(url);
  try {
    const host = new URL(unwrapped).hostname.toLowerCase();
    if (!host || isGoogleHost(host)) {
      return undefined;
    }
    return host;
  } catch {
    return undefined;
  }
}

function hostMatchesPreferredDomain(host: string, preferredDomain: string): boolean {
  const preferred = preferredDomain.trim().toLowerCase();
  const hostname = host.trim().toLowerCase();
  if (!preferred || !hostname) {
    return false;
  }
  return hostname === preferred || hostname.endsWith(`.${preferred}`);
}

function isGoogleHost(host: string): boolean {
  const hostname = host.trim().toLowerCase();
  return (
    hostname === 'google.com' ||
    hostname.endsWith('.google.com') ||
    hostname === 'google.co.uk' ||
    hostname.endsWith('.google.co.uk')
  );
}

function merchantMatchesStore(merchant: string, domain: string): boolean {
  const store = storeNameFromDomain(domain);
  if (!store) {
    return false;
  }
  const compactMerchant = compactAlphanumeric(merchant);
  const compactStore = compactAlphanumeric(store);
  if (compactStore && compactMerchant === compactStore) {
    return true;
  }
  const pattern = store.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '[-\\s]?');
  return new RegExp(`(?:^|[^a-z0-9])${pattern}(?:[^a-z0-9]|$)`, 'i').test(merchant);
}

function storeNameFromDomain(domain: string): string {
  const labels = domain.toLowerCase().split('.').filter(Boolean);
  if (labels.length >= 3 && labels[labels.length - 2] === 'co') {
    return labels.slice(0, -2).join('.');
  }
  if (labels.length >= 2) {
    return labels.slice(0, -1).join('.');
  }
  return domain.toLowerCase();
}

function compactAlphanumeric(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function titleStoreSignature(link: ShoppingLink): string | undefined {
  const title = link.title.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!title) {
    return undefined;
  }
  const store = (link.merchant ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return `${title}|${store}`;
}

function isHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}
