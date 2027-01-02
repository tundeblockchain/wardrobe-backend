import { storedReferencePhotoKeys } from '../../shared/reference-photos';
import { getSecretString, parseJsonObjectOrString } from '../../shared/secrets';
import { DynamoItem } from '../../shared/types';
import {
  FetchLike,
  firstString,
  looksLikePlaceholderSecret,
  parseJsonContent,
  timedFetch,
  timeoutErrorFromAbort,
} from './http';

export const DEFAULT_OPENAI_SHOPPING_ENDPOINT =
  'https://api.openai.com/v1/chat/completions';
export const DEFAULT_OPENAI_SHOPPING_MODEL = 'gpt-4.1-mini';
export const DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS = 15_000;
export const MAX_SHOPPING_KEYWORDS = 8;
export const MAX_SHOPPING_IMAGE_BYTES = 4 * 1024 * 1024;
/** Bumped when Shop the look search source or query composition changes. */
export const SHOPPING_QUERY_VERSION = 'v5-preferred';
export const MAX_SHOPPING_QUERY_CHARS = 160;
const MAX_SHOPPING_NOTES_CHARS = 1000;

export interface ShoppingGarmentAttributes {
  colour?: string;
  material?: string;
  garmentType?: string;
  length?: string;
  detail?: string;
}

export interface OpenAiShoppingSecret {
  apiKey: string;
  model: string;
  endpoint: string;
}

export interface ItemImageBytes {
  bytes: Uint8Array;
  contentType?: string;
}

export interface KeywordExtractor {
  extract(input: {
    item: DynamoItem;
    image?: ItemImageBytes;
    timeoutMs?: number;
  }): Promise<string[]>;
}

export interface OpenAiKeywordExtractorOptions {
  fetchSecret?: () => Promise<OpenAiShoppingSecret>;
  httpPost?: FetchLike;
}

const SYSTEM_PROMPT = [
  'You write Google Shopping search queries for a clothing garment.',
  'The cover photo is the source of truth.',
  'Title, category, notes, description, and stored material, pattern, trim, and length are hints only.',
  'Do not drop colour, material, length or silhouette, or a distinctive detail such as trim.',
  'Do not replace a specific garment with a generic category word like dress or top.',
  'Return JSON only: {"colour":"...","material":"...","garmentType":"...","length":"...","detail":"...","keywords":["full search phrase", "..."]}',
  'colour, material, garmentType, length (or silhouette), and one distinctive detail are required when visible in the photo or present in the stored hints.',
  `Return 3 to ${MAX_SHOPPING_KEYWORDS} concise retail search phrases.`,
  'keywords[0] must include colour, material, garment type, length, and the distinctive detail.',
  'No hashtags. No URLs. Do not mention the user. Do not invent a price.',
].join(' ');

export function createOpenAiKeywordExtractor(
  options: OpenAiKeywordExtractorOptions = {},
): KeywordExtractor {
  const fetchSecret = options.fetchSecret ?? loadOpenAiShoppingSecret;
  const defaultTimeoutMs = readOpenAiTimeoutMs();

  return {
    async extract(input): Promise<string[]> {
      const timeoutMs = input.timeoutMs ?? defaultTimeoutMs;
      const httpPost =
        options.httpPost ??
        timedFetch(timeoutMs, fetch, 'OpenAI shopping keywords');
      const secret = await fetchSecret();
      let response: Awaited<ReturnType<FetchLike>>;
      try {
        response = await httpPost(secret.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${secret.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            model: secret.model,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              {
                role: 'user',
                content: buildUserContent(input.item, input.image),
              },
            ],
          }),
        });
      } catch (error) {
        throw timeoutErrorFromAbort(error, timeoutMs, 'OpenAI shopping keywords', {
          model: secret.model,
        });
      }

      if (!response.ok) {
        throw new Error(await openAiHttpError(response, secret.model));
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(await response.text());
      } catch {
        throw new Error('OpenAI shopping keywords returned a non-JSON body');
      }

      const keywords = keywordsFromOpenAiResponse(parsed);
      const attributes = garmentAttributesFromOpenAiResponse(parsed);
      const query = composeShoppingQuery(attributes, input.item, keywords);
      const merged = mergeQueryIntoKeywords(query, keywords);
      if (merged.length === 0) {
        throw new Error('OpenAI shopping keywords response had no usable phrases');
      }
      return merged;
    },
  };
}

export function parseOpenAiShoppingSecret(
  secretString: string | undefined,
): OpenAiShoppingSecret {
  const endpointFromEnv =
    process.env.OPENAI_SHOPPING_ENDPOINT?.trim() ||
    process.env.OPENAI_API_BASE?.trim();
  const modelFromEnv = process.env.OPENAI_SHOPPING_MODEL?.trim();

  if (!secretString?.trim()) {
    throw new Error('OpenAI shopping secret is empty');
  }
  if (looksLikePlaceholderSecret(secretString)) {
    throw new Error('OpenAI shopping secret is a placeholder');
  }

  const parsed = parseJsonObjectOrString(secretString);
  if (typeof parsed === 'string') {
    if (looksLikePlaceholderSecret(parsed)) {
      throw new Error('OpenAI shopping secret is a placeholder');
    }
    return {
      apiKey: parsed,
      model: modelFromEnv || DEFAULT_OPENAI_SHOPPING_MODEL,
      endpoint: endpointFromEnv || DEFAULT_OPENAI_SHOPPING_ENDPOINT,
    };
  }

  const apiKey = firstString(parsed, [
    'apiKey',
    'api_key',
    'key',
    'openaiApiKey',
    'OPENAI_API_KEY',
  ]);
  const model =
    firstString(parsed, ['model', 'openaiModel']) ||
    modelFromEnv ||
    DEFAULT_OPENAI_SHOPPING_MODEL;
  const endpoint =
    firstString(parsed, ['endpoint', 'url', 'baseUrl']) ||
    endpointFromEnv ||
    DEFAULT_OPENAI_SHOPPING_ENDPOINT;

  if (!apiKey || looksLikePlaceholderSecret(apiKey)) {
    throw new Error('OpenAI shopping secret is missing apiKey');
  }

  return { apiKey, model, endpoint };
}

export function keywordsFromOpenAiResponse(payload: unknown): string[] {
  const content = extractOpenAiMessageContent(payload);
  if (content === undefined) {
    return sanitizeKeywords(extractKeywordList(payload));
  }
  try {
    return sanitizeKeywords(extractKeywordList(parseJsonContent(content)));
  } catch {
    return sanitizeKeywords(splitKeywordText(content));
  }
}

export function sanitizeKeywords(values: string[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const raw of values) {
    const phrase = raw.replace(/\s+/g, ' ').trim();
    if (phrase.length < 2 || phrase.length > 80) {
      continue;
    }
    const key = phrase.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    keywords.push(phrase);
    if (keywords.length >= MAX_SHOPPING_KEYWORDS) {
      break;
    }
  }
  return keywords;
}

/** Keep the composed SERP query in `keywords[0]` even when it exceeds 80 chars. */
export function mergeQueryIntoKeywords(
  query: string,
  keywords: string[],
): string[] {
  const phrase = query.replace(/\s+/g, ' ').trim().slice(0, MAX_SHOPPING_QUERY_CHARS);
  const rest = sanitizeKeywords(keywords);
  if (phrase.length < 2) {
    return rest;
  }
  const key = phrase.toLowerCase();
  if (rest.some((entry) => entry.toLowerCase() === key)) {
    return rest;
  }
  return [phrase, ...rest].slice(0, MAX_SHOPPING_KEYWORDS);
}

export function itemMetadataForKeywords(item: DynamoItem): Record<string, unknown> {
  const ai = asAiMap(item.ai);
  const colours = stringList(item.colours) ?? stringList(ai?.detectedColours);
  const metadata: Record<string, unknown> = {
    name: typeof item.name === 'string' ? item.name : undefined,
    category: item.category ?? ai?.detectedCategory,
    subcategory: item.subcategory ?? ai?.detectedSubcategory,
    colours,
    brand: typeof item.brand === 'string' ? item.brand : undefined,
  };
  const notes = optionalItemText(item.notes, MAX_SHOPPING_NOTES_CHARS);
  const description = optionalItemText(item.description, MAX_SHOPPING_NOTES_CHARS);
  const material =
    optionalShortPhrase(item.material) ??
    optionalShortPhrase(ai?.detectedMaterial) ??
    optionalShortPhrase(ai?.material);
  const pattern =
    optionalShortPhrase(item.pattern) ??
    optionalShortPhrase(ai?.detectedPattern) ??
    optionalShortPhrase(ai?.pattern);
  const trim =
    optionalShortPhrase(item.trim) ??
    optionalShortPhrase(ai?.detectedTrim) ??
    optionalShortPhrase(ai?.trim);
  const length =
    optionalShortPhrase(item.length) ??
    optionalShortPhrase(item.silhouette) ??
    optionalShortPhrase(ai?.detectedLength) ??
    optionalShortPhrase(ai?.length) ??
    optionalShortPhrase(ai?.silhouette);

  if (notes) {
    metadata.notes = notes;
  }
  if (description) {
    metadata.description = description;
  }
  if (material) {
    metadata.material = material;
  }
  if (pattern) {
    metadata.pattern = pattern;
  }
  if (trim) {
    metadata.trim = trim;
  }
  if (length) {
    metadata.length = length;
  }
  return metadata;
}

/**
 * Cover garment photo for Shop the look (WARDROBE-306).
 * `imageKeys[0]` when present, otherwise legacy `originalKey`.
 * Never the processed cut-out, a try-on render, or a non-cover extra photo.
 */
export function preferredItemImageKey(item: DynamoItem): string | undefined {
  const cover = storedReferencePhotoKeys(item)[0];
  return cover || undefined;
}

export function garmentAttributesFromOpenAiResponse(
  payload: unknown,
): ShoppingGarmentAttributes {
  const content = extractOpenAiMessageContent(payload);
  let record = asObject(payload);
  if (content !== undefined) {
    try {
      record = asObject(parseJsonContent(content)) ?? record;
    } catch {
      // Keep the envelope object; attributes may still sit on it.
    }
  }
  if (!record) {
    return {};
  }

  const colour = optionalPhrase(record, ['colour', 'color']);
  const material = optionalPhrase(record, ['material']);
  const garmentType = optionalPhrase(record, [
    'garmentType',
    'garment_type',
    'type',
  ]);
  const length = optionalPhrase(record, ['length', 'silhouette']);
  const detail = optionalPhrase(record, [
    'detail',
    'trim',
    'distinctiveDetail',
    'distinctive_detail',
  ]);

  const attributes: ShoppingGarmentAttributes = {};
  if (colour) {
    attributes.colour = colour;
  }
  if (material) {
    attributes.material = material;
  }
  if (garmentType) {
    attributes.garmentType = garmentType;
  }
  if (length) {
    attributes.length = length;
  }
  if (detail) {
    attributes.detail = detail;
  }
  return attributes;
}

/**
 * SERP query from cover-photo attributes, then stored hints, then title.
 * Category is not mixed in — a generic category word must not replace
 * colour, material, length, or trim.
 */
export function composeShoppingQuery(
  attributes: ShoppingGarmentAttributes,
  item: DynamoItem,
  keywords: string[] = [],
): string {
  const title = fallbackShoppingQuery(item);
  const stored = storedShoppingHints(item);
  const phrases = [
    attributes.colour ?? stored.colour,
    attributes.material ?? stored.material,
    attributes.length ?? stored.length,
    attributes.garmentType,
    attributes.detail ?? stored.detail,
    stored.pattern,
    ...keywords,
    title,
    stored.notes,
    stored.description,
  ];
  const composed = uniqueQueryTerms(phrases);
  if (composed) {
    return composed;
  }
  return title;
}

/** Title-only query used when cover analysis fails. Never category alone. */
export function fallbackShoppingQuery(item: DynamoItem): string {
  if (typeof item.name === 'string' && item.name.trim()) {
    return item.name.replace(/\s+/g, ' ').trim();
  }
  if (typeof item.subcategory === 'string' && item.subcategory.trim()) {
    return item.subcategory.replace(/\s+/g, ' ').trim();
  }
  return '';
}

export function uniqueQueryTerms(phrases: Array<string | undefined>): string {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const phrase of phrases) {
    if (!phrase) {
      continue;
    }
    for (const token of phrase.replace(/\s+/g, ' ').trim().split(' ')) {
      if (!token) {
        continue;
      }
      const key = token.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      tokens.push(token);
      const candidate = tokens.join(' ');
      if (candidate.length >= MAX_SHOPPING_QUERY_CHARS) {
        return candidate.slice(0, MAX_SHOPPING_QUERY_CHARS).trim();
      }
    }
  }
  return tokens.join(' ');
}

async function loadOpenAiShoppingSecret(): Promise<OpenAiShoppingSecret> {
  const secretId = process.env.OPENAI_SHOPPING_SECRET_ARN;
  if (!secretId) {
    throw new Error('OPENAI_SHOPPING_SECRET_ARN is not configured');
  }
  return parseOpenAiShoppingSecret(await getSecretString(secretId));
}

function buildUserContent(
  item: DynamoItem,
  image?: ItemImageBytes,
): string | Array<Record<string, unknown>> {
  const metadata = {
    item: itemMetadataForKeywords(item),
    instruction:
      'Describe the garment in the photo. Title, category, notes, description, material, pattern, trim, and length are hints only. Keep colour, material, length or silhouette, and a distinctive detail in the query.',
  };
  const text = JSON.stringify(metadata);

  if (!image || image.bytes.length === 0) {
    return text;
  }
  if (image.bytes.length > MAX_SHOPPING_IMAGE_BYTES) {
    throw new Error('Shopping-links cover image exceeds OpenAI size cap');
  }

  const mime = resolveShoppingImageMimeType(image.bytes, image.contentType);
  const dataUrl = `data:${mime};base64,${Buffer.from(image.bytes).toString('base64')}`;
  return [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: dataUrl } },
  ];
}

function extractOpenAiMessageContent(payload: unknown): string | undefined {
  const record = asObject(payload);
  if (!record) {
    return undefined;
  }
  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return undefined;
  }
  const first = asObject(choices[0]);
  const message = asObject(first?.message);
  const content = message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts = content
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      const rec = asObject(part);
      return typeof rec?.text === 'string' ? rec.text : '';
    })
    .join('');
  return parts.trim() ? parts : undefined;
}

function extractKeywordList(payload: unknown): string[] {
  if (Array.isArray(payload)) {
    return payload.filter((value): value is string => typeof value === 'string');
  }
  const record = asObject(payload);
  if (!record) {
    return [];
  }
  const keywords = record.keywords ?? record.queries ?? record.searchQueries;
  if (typeof keywords === 'string') {
    return splitKeywordText(keywords);
  }
  if (Array.isArray(keywords)) {
    return keywords.flatMap((value) =>
      typeof value === 'string' ? [value] : [],
    );
  }
  return [];
}

function splitKeywordText(text: string): string[] {
  return text
    .split(/[\n,;|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function asAiMap(value: unknown): Record<string, unknown> | undefined {
  return asObject(value);
}

function storedShoppingHints(item: DynamoItem): ShoppingGarmentAttributes & {
  pattern?: string;
  notes?: string;
  description?: string;
} {
  const metadata = itemMetadataForKeywords(item);
  const colour = firstColour(metadata.colours);
  return {
    colour,
    material:
      typeof metadata.material === 'string' ? metadata.material : undefined,
    length: typeof metadata.length === 'string' ? metadata.length : undefined,
    detail: typeof metadata.trim === 'string' ? metadata.trim : undefined,
    pattern:
      typeof metadata.pattern === 'string' ? metadata.pattern : undefined,
    notes: typeof metadata.notes === 'string' ? metadata.notes : undefined,
    description:
      typeof metadata.description === 'string'
        ? metadata.description
        : undefined,
  };
}

function firstColour(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  return optionalShortPhrase(value[0]);
}

function optionalShortPhrase(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const phrase = value.replace(/\s+/g, ' ').trim();
  if (phrase.length < 2 || phrase.length > 80) {
    return undefined;
  }
  return phrase;
}

function optionalItemText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const phrase = value.replace(/\s+/g, ' ').trim();
  if (phrase.length < 2) {
    return undefined;
  }
  return phrase.length > maxLen ? phrase.slice(0, maxLen).trim() : phrase;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.map(String).filter((entry) => entry.trim());
  return items.length > 0 ? items : undefined;
}

function optionalPhrase(
  record: Record<string, unknown>,
  keysToTry: string[],
): string | undefined {
  for (const key of keysToTry) {
    const value = record[key];
    if (typeof value !== 'string') {
      continue;
    }
    const phrase = value.replace(/\s+/g, ' ').trim();
    if (phrase.length >= 2 && phrase.length <= 80) {
      return phrase;
    }
  }
  return undefined;
}

function resolveShoppingImageMimeType(
  bytes: Uint8Array,
  contentType?: string,
): string {
  const normalized = contentType?.trim().toLowerCase();
  if (normalized === 'image/jpg') {
    return 'image/jpeg';
  }
  if (
    normalized === 'image/jpeg' ||
    normalized === 'image/png' ||
    normalized === 'image/webp' ||
    normalized === 'image/gif' ||
    normalized === 'image/heic' ||
    normalized === 'image/heif'
  ) {
    return normalized;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return 'image/webp';
  }
  return 'image/jpeg';
}

async function openAiHttpError(
  response: { status: number; text(): Promise<string> },
  model: string,
): Promise<string> {
  let detail = '';
  try {
    detail = (await response.text()).trim().slice(0, 300);
  } catch {
    detail = '';
  }
  const suffix = detail ? `: ${detail}` : '';
  return `OpenAI shopping keywords HTTP ${response.status} (model=${model})${suffix}`;
}

function readOpenAiTimeoutMs(): number {
  const raw = process.env.OPENAI_SHOPPING_TIMEOUT_MS?.trim();
  if (!raw) {
    return DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS;
}
