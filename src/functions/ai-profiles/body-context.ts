import {
  AI_PROFILE_BODY_FIELD_NAMES,
  AiProfileBodyContext,
  AiProfileBodyFieldName,
  BodyMeasurementsCm,
  ClothingSizeBounds,
  ClothingSizeRange,
} from '../../shared/types';

/**
 * Read persisted WARDROBE-80 / WARDROBE-82 / WARDROBE-299 fields. Invalid /
 * empty stored values are soft-omitted so a bad catalog row cannot break
 * get / list / try-on.
 */
export function pickAiProfileBodyContext(
  item: Record<string, unknown>,
): AiProfileBodyContext {
  const context: AiProfileBodyContext = {};

  const heightCm = asFiniteNumber(item.heightCm);
  const weightKg = asFiniteNumber(item.weightKg);
  const bustCm = asFiniteNumber(item.bustCm);
  const waistCm = asFiniteNumber(item.waistCm);
  const hipsCm = asFiniteNumber(item.hipsCm);
  const ageYears = asFiniteNumber(item.ageYears);
  const clothingSize = asNonEmptyString(item.clothingSize);
  const braSize = asNonEmptyString(item.braSize);
  const bodyType = asNonEmptyString(item.bodyType);
  const gender = asNonEmptyString(item.gender);
  const bodyShape = asNonEmptyString(item.bodyShape);
  const heightCategory = asNonEmptyString(item.heightCategory);
  const clothingSizeRange = pickClothingSizeRange(item.clothingSizeRange);
  const measurementsCm = pickBodyMeasurementsCm(item.measurementsCm);

  if (heightCm !== undefined) {
    context.heightCm = heightCm;
  }
  if (weightKg !== undefined) {
    context.weightKg = weightKg;
  }
  if (bustCm !== undefined) {
    context.bustCm = bustCm;
  }
  if (waistCm !== undefined) {
    context.waistCm = waistCm;
  }
  if (hipsCm !== undefined) {
    context.hipsCm = hipsCm;
  }
  if (ageYears !== undefined && Number.isInteger(ageYears)) {
    context.ageYears = ageYears;
  }
  if (clothingSize) {
    context.clothingSize = clothingSize;
  }
  if (clothingSizeRange) {
    context.clothingSizeRange = clothingSizeRange;
  }
  if (braSize) {
    context.braSize = braSize;
  }
  if (bodyType) {
    context.bodyType = bodyType;
  }
  if (gender) {
    context.gender = gender;
  }
  if (bodyShape) {
    context.bodyShape = bodyShape;
  }
  if (heightCategory) {
    context.heightCategory = heightCategory;
  }
  if (measurementsCm) {
    context.measurementsCm = measurementsCm;
  }

  return context;
}

export function applyAiProfileBodyContext<T extends Record<string, unknown>>(
  target: T,
  context: AiProfileBodyContext | undefined,
): T {
  if (!context) {
    return target;
  }
  for (const field of AI_PROFILE_BODY_FIELD_NAMES) {
    const value = context[field];
    if (value !== undefined) {
      (target as Record<string, unknown>)[field] = value;
    }
  }
  return target;
}

export function isEmptyAiProfileBodyContext(
  context: AiProfileBodyContext | undefined,
): boolean {
  if (!context) {
    return true;
  }
  return AI_PROFILE_BODY_FIELD_NAMES.every(
    (field) => context[field] === undefined,
  );
}

export function sameAiProfileBodyContext(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  const a = pickAiProfileBodyContext(left);
  const b = pickAiProfileBodyContext(right);
  return AI_PROFILE_BODY_FIELD_NAMES.every((field) =>
    sameBodyValue(a[field], b[field]),
  );
}

const PROMPT_LABELS: Record<AiProfileBodyFieldName, string> = {
  heightCm: 'height',
  weightKg: 'weight',
  bustCm: 'bust',
  waistCm: 'waist',
  hipsCm: 'hips',
  clothingSize: 'clothing size',
  clothingSizeRange: 'clothing size range',
  braSize: 'bra size',
  ageYears: 'age',
  bodyType: 'body type',
  gender: 'gender',
  bodyShape: 'body shape',
  heightCategory: 'height category',
  measurementsCm: 'measurements',
};

const PROMPT_UNITS: Partial<Record<AiProfileBodyFieldName, string>> = {
  heightCm: 'cm',
  weightKg: 'kg',
  bustCm: 'cm',
  waistCm: 'cm',
  hipsCm: 'cm',
  ageYears: 'years',
};

/**
 * Prompt lines for Gemini try-on. Soft-omits the whole section when empty.
 * Nested fit fields (size range, measurements) are formatted only when
 * present so older profiles produce the same prompt as before.
 */
export function formatAiProfileBodyContextForPrompt(
  context: AiProfileBodyContext | undefined,
): string[] {
  if (isEmptyAiProfileBodyContext(context) || !context) {
    return [];
  }

  const lines = [
    'Person body context (ground the body in these measurements; do not invent missing ones):',
  ];

  for (const field of AI_PROFILE_BODY_FIELD_NAMES) {
    const value = context[field];
    if (value === undefined) {
      continue;
    }
    if (field === 'clothingSizeRange') {
      const rendered = formatClothingSizeRangeForPrompt(
        value as ClothingSizeRange,
      );
      if (rendered) {
        lines.push(`- ${PROMPT_LABELS.clothingSizeRange}: ${rendered}`);
      }
      continue;
    }
    if (field === 'measurementsCm') {
      lines.push(
        ...formatMeasurementsFallbackForPrompt(
          value as BodyMeasurementsCm,
          context,
        ),
      );
      continue;
    }
    const unit = PROMPT_UNITS[field];
    const rendered = unit ? `${value} ${unit}` : String(value);
    lines.push(`- ${PROMPT_LABELS[field]}: ${rendered}`);
  }

  return lines;
}

export function formatClothingSizeRangeForPrompt(
  range: ClothingSizeRange | undefined,
): string | undefined {
  if (!range) {
    return undefined;
  }
  const parts: string[] = [];
  const uk = formatSizeBounds(range.uk);
  const us = formatSizeBounds(range.us);
  const eu = formatSizeBounds(range.eu);
  if (uk) {
    parts.push(`UK ${uk}`);
  }
  if (us) {
    parts.push(`US ${us}`);
  }
  if (eu) {
    parts.push(`EU ${eu}`);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function formatMeasurementsFallbackForPrompt(
  measurements: BodyMeasurementsCm,
  context: AiProfileBodyContext,
): string[] {
  const lines: string[] = [];
  if (context.bustCm === undefined && measurements.bust !== undefined) {
    lines.push(`- bust: ${measurements.bust} cm`);
  }
  if (context.waistCm === undefined && measurements.waist !== undefined) {
    lines.push(`- waist: ${measurements.waist} cm`);
  }
  if (context.hipsCm === undefined && measurements.hips !== undefined) {
    lines.push(`- hips: ${measurements.hips} cm`);
  }
  return lines;
}

function formatSizeBounds(bounds: ClothingSizeBounds | undefined): string | undefined {
  if (!bounds) {
    return undefined;
  }
  if (bounds.min === bounds.max) {
    return String(bounds.min);
  }
  return `${bounds.min}-${bounds.max}`;
}

function pickClothingSizeRange(value: unknown): ClothingSizeRange | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const range: ClothingSizeRange = {};
  const uk = pickSizeBounds(value.uk);
  const us = pickSizeBounds(value.us);
  const eu = pickSizeBounds(value.eu);
  if (uk) {
    range.uk = uk;
  }
  if (us) {
    range.us = us;
  }
  if (eu) {
    range.eu = eu;
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

function pickSizeBounds(value: unknown): ClothingSizeBounds | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const min = asFiniteNumber(value.min);
  const max = asFiniteNumber(value.max);
  if (min === undefined || max === undefined) {
    return undefined;
  }
  return { min, max };
}

function pickBodyMeasurementsCm(value: unknown): BodyMeasurementsCm | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const measurements: BodyMeasurementsCm = {};
  const bust = asFiniteNumber(value.bust);
  const waist = asFiniteNumber(value.waist);
  const hips = asFiniteNumber(value.hips);
  if (bust !== undefined) {
    measurements.bust = bust;
  }
  if (waist !== undefined) {
    measurements.waist = waist;
  }
  if (hips !== undefined) {
    measurements.hips = hips;
  }
  return Object.keys(measurements).length > 0 ? measurements : undefined;
}

function sameBodyValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined) {
    return false;
  }
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null
  ) {
    return false;
  }
  return stableStringify(left) === stableStringify(right);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return value;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}
