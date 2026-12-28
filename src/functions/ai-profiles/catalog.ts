import {
  AiProfileBodyContext,
  BodyMeasurementsCm,
  ClothingSizeRange,
} from '../../shared/types';

/**
 * Stable GENERIC_MODEL catalog (WARDROBE-45 / WARDROBE-80 / WARDROBE-299).
 * WARDROBE-82 `braSize` is PERSONAL-only and is not seeded here.
 *
 * Flutter caches these `aiProfileId`s. Do not rename IDs once shipped.
 * Reference keys are documented placeholders under a shared S3 prefix —
 * operators upload real full-body photos after deploy. Never commit image
 * binaries or API keys.
 *
 * Body/context defaults (cm / kg / years) ground Gemini try-on when a
 * picker model is used. They are optional on PERSONAL profiles.
 */

export const GENERIC_MODEL_IMAGE_PREFIX = 'shared/ai-profiles/generic/';

/** Fixed createdAt for first insert so Flutter timestamps stay stable. */
export const GENERIC_MODEL_CATALOG_CREATED_AT = '2026-09-06T00:00:00.000Z';

/** Bump when the catalog set changes so the CDK custom resource re-runs. */
export const GENERIC_MODEL_CATALOG_VERSION = '4';

/** Canonical frontal reference for seeded GENERIC_MODEL profiles (WARDROBE-72). */
export const GENERIC_MODEL_FRONTAL_FILE = 'front.png';

export interface GenericModelSpec {
  aiProfileId: string;
  label: string;
  slug: string;
  fileName: string;
  /** Seeded try-on body context. Soft-omit a field by leaving it unset. */
  body?: AiProfileBodyContext;
}

const ORIGINAL_GENERIC_MODEL_SPECS: readonly GenericModelSpec[] = [
  {
    aiProfileId: 'profile_generic_01',
    label: 'Alex',
    slug: 'alex',
    fileName: GENERIC_MODEL_FRONTAL_FILE,
    body: {
      heightCm: 175,
      weightKg: 70,
      clothingSize: 'M',
      ageYears: 28,
      bodyType: 'AVERAGE',
    },
  },
  {
    aiProfileId: 'profile_generic_02',
    label: 'Jordan',
    slug: 'jordan',
    fileName: GENERIC_MODEL_FRONTAL_FILE,
    body: {
      heightCm: 168,
      weightKg: 62,
      clothingSize: 'S',
      ageYears: 26,
      bodyType: 'SLIM',
    },
  },
  {
    aiProfileId: 'profile_generic_03',
    label: 'Sam',
    slug: 'sam',
    fileName: GENERIC_MODEL_FRONTAL_FILE,
    body: {
      heightCm: 180,
      weightKg: 78,
      clothingSize: 'L',
      ageYears: 30,
      bodyType: 'ATHLETIC',
    },
  },
  {
    aiProfileId: 'profile_generic_04',
    label: 'Riley',
    slug: 'riley',
    fileName: GENERIC_MODEL_FRONTAL_FILE,
    body: {
      heightCm: 162,
      weightKg: 58,
      clothingSize: 'S',
      ageYears: 24,
      bodyType: 'PETITE',
    },
  },
];

interface ExpandedGenericModelInput {
  aiProfileId: string;
  slug: string;
  label: string;
  ageYears: number;
  gender: string;
  heightCm: number;
  weightKg: number;
  clothingSizeRange: ClothingSizeRange;
  measurementsCm: Required<Pick<BodyMeasurementsCm, 'bust' | 'waist' | 'hips'>>;
  heightCategory: string;
  bodyType: string;
  bodyShape: string;
}

/**
 * Coarse letter size for older clients that still read `clothingSize`.
 * Plus-size UK ranges do not map onto S–XL, so those stay unset.
 */
export function legacyClothingSizeFromUkMax(
  ukMax: number | undefined,
): string | undefined {
  if (ukMax === undefined) {
    return undefined;
  }
  if (ukMax <= 6) {
    return 'XS';
  }
  if (ukMax <= 8) {
    return 'S';
  }
  if (ukMax <= 12) {
    return 'M';
  }
  if (ukMax <= 16) {
    return 'L';
  }
  if (ukMax <= 18) {
    return 'XL';
  }
  return undefined;
}

function expandedGenericSpec(input: ExpandedGenericModelInput): GenericModelSpec {
  const clothingSize = legacyClothingSizeFromUkMax(input.clothingSizeRange.uk?.max);
  return {
    aiProfileId: input.aiProfileId,
    label: input.label,
    slug: input.slug,
    fileName: GENERIC_MODEL_FRONTAL_FILE,
    body: {
      heightCm: input.heightCm,
      weightKg: input.weightKg,
      ageYears: input.ageYears,
      gender: input.gender,
      bodyType: input.bodyType,
      bodyShape: input.bodyShape,
      heightCategory: input.heightCategory,
      bustCm: input.measurementsCm.bust,
      waistCm: input.measurementsCm.waist,
      hipsCm: input.measurementsCm.hips,
      measurementsCm: { ...input.measurementsCm },
      clothingSizeRange: input.clothingSizeRange,
      ...(clothingSize ? { clothingSize } : {}),
    },
  };
}

/** WARDROBE-299 fictional GENERIC_MODEL rows (`profile_generic_05`–`33`). */
const EXPANDED_GENERIC_MODEL_INPUTS: readonly ExpandedGenericModelInput[] = [
  {
    aiProfileId: 'profile_generic_05',
    slug: 'simone',
    label: 'Simone',
    ageYears: 29,
    gender: 'FEMALE',
    heightCm: 179,
    weightKg: 60,
    clothingSizeRange: {
      uk: { min: 6, max: 8 },
      us: { min: 2, max: 4 },
      eu: { min: 34, max: 36 },
    },
    measurementsCm: { bust: 82, waist: 63, hips: 90 },
    heightCategory: 'TALL',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_06',
    slug: 'nia',
    label: 'Nia',
    ageYears: 32,
    gender: 'FEMALE',
    heightCm: 163,
    weightKg: 61,
    clothingSizeRange: {
      uk: { min: 10, max: 10 },
      us: { min: 6, max: 6 },
      eu: { min: 38, max: 38 },
    },
    measurementsCm: { bust: 90, waist: 73, hips: 98 },
    heightCategory: 'REGULAR',
    bodyType: 'AVERAGE',
    bodyShape: 'BALANCED',
  },
  {
    aiProfileId: 'profile_generic_07',
    slug: 'amara',
    label: 'Amara',
    ageYears: 27,
    gender: 'FEMALE',
    heightCm: 165,
    weightKg: 62,
    clothingSizeRange: {
      uk: { min: 8, max: 10 },
      us: { min: 4, max: 6 },
      eu: { min: 36, max: 38 },
    },
    measurementsCm: { bust: 87, waist: 70, hips: 94 },
    heightCategory: 'REGULAR',
    bodyType: 'ATHLETIC',
    bodyShape: 'INVERTED_TRIANGLE',
  },
  {
    aiProfileId: 'profile_generic_08',
    slug: 'zora',
    label: 'Zora',
    ageYears: 38,
    gender: 'FEMALE',
    heightCm: 166,
    weightKg: 79,
    clothingSizeRange: {
      uk: { min: 16, max: 16 },
      us: { min: 12, max: 12 },
      eu: { min: 44, max: 44 },
    },
    measurementsCm: { bust: 104, waist: 89, hips: 112 },
    heightCategory: 'REGULAR',
    bodyType: 'FULLER',
    bodyShape: 'APPLE',
  },
  {
    aiProfileId: 'profile_generic_09',
    slug: 'talia',
    label: 'Talia',
    ageYears: 28,
    gender: 'FEMALE',
    heightCm: 152,
    weightKg: 78,
    clothingSizeRange: {
      uk: { min: 14, max: 16 },
      us: { min: 10, max: 12 },
      eu: { min: 42, max: 44 },
    },
    measurementsCm: { bust: 99, waist: 87, hips: 110 },
    heightCategory: 'PETITE',
    bodyType: 'FULLER',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_10',
    slug: 'maya',
    label: 'Maya',
    ageYears: 31,
    gender: 'FEMALE',
    heightCm: 169,
    weightKg: 95,
    clothingSizeRange: {
      uk: { min: 18, max: 20 },
      us: { min: 14, max: 16 },
      eu: { min: 46, max: 48 },
    },
    measurementsCm: { bust: 110, waist: 97, hips: 127 },
    heightCategory: 'REGULAR',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_11',
    slug: 'imani',
    label: 'Imani',
    ageYears: 33,
    gender: 'FEMALE',
    heightCm: 180,
    weightKg: 89,
    clothingSizeRange: {
      uk: { min: 16, max: 18 },
      us: { min: 12, max: 14 },
      eu: { min: 44, max: 46 },
    },
    measurementsCm: { bust: 110, waist: 88, hips: 117 },
    heightCategory: 'TALL',
    bodyType: 'CURVY',
    bodyShape: 'HOURGLASS',
  },
  {
    aiProfileId: 'profile_generic_12',
    slug: 'asha',
    label: 'Asha',
    ageYears: 35,
    gender: 'FEMALE',
    heightCm: 175,
    weightKg: 123,
    clothingSizeRange: {
      uk: { min: 26, max: 28 },
      us: { min: 22, max: 24 },
      eu: { min: 54, max: 56 },
    },
    measurementsCm: { bust: 138, waist: 119, hips: 149 },
    heightCategory: 'TALL',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'FULLER_BALANCED',
  },
  {
    aiProfileId: 'profile_generic_13',
    slug: 'sade',
    label: 'Sade',
    ageYears: 34,
    gender: 'FEMALE',
    heightCm: 155,
    weightKg: 57,
    clothingSizeRange: {
      uk: { min: 8, max: 10 },
      us: { min: 4, max: 6 },
      eu: { min: 36, max: 38 },
    },
    measurementsCm: { bust: 88, waist: 70, hips: 96 },
    heightCategory: 'PETITE',
    bodyType: 'CURVY',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_14',
    slug: 'mei',
    label: 'Mei',
    ageYears: 29,
    gender: 'FEMALE',
    heightCm: 150,
    weightKg: 46,
    clothingSizeRange: {
      uk: { min: 4, max: 6 },
      us: { min: 0, max: 2 },
      eu: { min: 32, max: 34 },
    },
    measurementsCm: { bust: 81, waist: 63, hips: 86 },
    heightCategory: 'PETITE',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_15',
    slug: 'hana',
    label: 'Hana',
    ageYears: 30,
    gender: 'FEMALE',
    heightCm: 165,
    weightKg: 54,
    clothingSizeRange: {
      uk: { min: 6, max: 8 },
      us: { min: 2, max: 4 },
      eu: { min: 34, max: 36 },
    },
    measurementsCm: { bust: 84, waist: 65, hips: 91 },
    heightCategory: 'REGULAR',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_16',
    slug: 'priya',
    label: 'Priya',
    ageYears: 28,
    gender: 'FEMALE',
    heightCm: 178,
    weightKg: 60,
    clothingSizeRange: {
      uk: { min: 6, max: 8 },
      us: { min: 2, max: 4 },
      eu: { min: 34, max: 36 },
    },
    measurementsCm: { bust: 84, waist: 65, hips: 91 },
    heightCategory: 'TALL',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_17',
    slug: 'yuna',
    label: 'Yuna',
    ageYears: 30,
    gender: 'FEMALE',
    heightCm: 176,
    weightKg: 70,
    clothingSizeRange: {
      uk: { min: 10, max: 12 },
      us: { min: 6, max: 8 },
      eu: { min: 38, max: 40 },
    },
    measurementsCm: { bust: 94, waist: 74, hips: 100 },
    heightCategory: 'TALL',
    bodyType: 'ATHLETIC',
    bodyShape: 'INVERTED_TRIANGLE',
  },
  {
    aiProfileId: 'profile_generic_18',
    slug: 'anika',
    label: 'Anika',
    ageYears: 33,
    gender: 'FEMALE',
    heightCm: 162,
    weightKg: 69,
    clothingSizeRange: {
      uk: { min: 12, max: 14 },
      us: { min: 8, max: 10 },
      eu: { min: 40, max: 42 },
    },
    measurementsCm: { bust: 98, waist: 81, hips: 105 },
    heightCategory: 'REGULAR',
    bodyType: 'AVERAGE',
    bodyShape: 'BALANCED',
  },
  {
    aiProfileId: 'profile_generic_19',
    slug: 'emi',
    label: 'Emi',
    ageYears: 35,
    gender: 'FEMALE',
    heightCm: 176,
    weightKg: 78,
    clothingSizeRange: {
      uk: { min: 14, max: 16 },
      us: { min: 10, max: 12 },
      eu: { min: 42, max: 44 },
    },
    measurementsCm: { bust: 97, waist: 85, hips: 108 },
    heightCategory: 'TALL',
    bodyType: 'FULLER',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_20',
    slug: 'jade',
    label: 'Jade',
    ageYears: 31,
    gender: 'FEMALE',
    heightCm: 173,
    weightKg: 90,
    clothingSizeRange: {
      uk: { min: 16, max: 18 },
      us: { min: 12, max: 14 },
      eu: { min: 44, max: 46 },
    },
    measurementsCm: { bust: 110, waist: 88, hips: 117 },
    heightCategory: 'TALL',
    bodyType: 'CURVY',
    bodyShape: 'HOURGLASS',
  },
  {
    aiProfileId: 'profile_generic_21',
    slug: 'cleo',
    label: 'Cleo',
    ageYears: 32,
    gender: 'FEMALE',
    heightCm: 164,
    weightKg: 96,
    clothingSizeRange: {
      uk: { min: 18, max: 22 },
      us: { min: 14, max: 18 },
      eu: { min: 46, max: 50 },
    },
    measurementsCm: { bust: 114, waist: 101, hips: 130 },
    heightCategory: 'REGULAR',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_22',
    slug: 'samira',
    label: 'Samira',
    ageYears: 34,
    gender: 'FEMALE',
    heightCm: 153,
    weightKg: 92,
    clothingSizeRange: {
      uk: { min: 20, max: 22 },
      us: { min: 16, max: 18 },
      eu: { min: 48, max: 50 },
    },
    measurementsCm: { bust: 117, waist: 108, hips: 128 },
    heightCategory: 'PETITE',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'APPLE',
  },
  {
    aiProfileId: 'profile_generic_23',
    slug: 'kavya',
    label: 'Kavya',
    ageYears: 36,
    gender: 'FEMALE',
    heightCm: 170,
    weightKg: 121,
    clothingSizeRange: {
      uk: { min: 26, max: 28 },
      us: { min: 22, max: 24 },
      eu: { min: 54, max: 56 },
    },
    measurementsCm: { bust: 138, waist: 119, hips: 149 },
    heightCategory: 'REGULAR',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'FULLER_BALANCED',
  },
  {
    aiProfileId: 'profile_generic_24',
    slug: 'clara',
    label: 'Clara',
    ageYears: 23,
    gender: 'FEMALE',
    heightCm: 157,
    weightKg: 51,
    clothingSizeRange: {
      uk: { min: 6, max: 8 },
      us: { min: 2, max: 4 },
      eu: { min: 34, max: 36 },
    },
    measurementsCm: { bust: 83, waist: 65, hips: 89 },
    heightCategory: 'PETITE',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_25',
    slug: 'olivia',
    label: 'Olivia',
    ageYears: 25,
    gender: 'FEMALE',
    heightCm: 165,
    weightKg: 56,
    clothingSizeRange: {
      uk: { min: 8, max: 10 },
      us: { min: 4, max: 6 },
      eu: { min: 36, max: 38 },
    },
    measurementsCm: { bust: 88, waist: 66, hips: 94 },
    heightCategory: 'REGULAR',
    bodyType: 'SLIM',
    bodyShape: 'HOURGLASS',
  },
  {
    aiProfileId: 'profile_generic_26',
    slug: 'evelyn',
    label: 'Evelyn',
    ageYears: 23,
    gender: 'FEMALE',
    heightCm: 178,
    weightKg: 60,
    clothingSizeRange: {
      uk: { min: 8, max: 8 },
      us: { min: 4, max: 4 },
      eu: { min: 36, max: 36 },
    },
    measurementsCm: { bust: 83, waist: 65, hips: 92 },
    heightCategory: 'TALL',
    bodyType: 'SLIM',
    bodyShape: 'STRAIGHT',
  },
  {
    aiProfileId: 'profile_generic_27',
    slug: 'brooke',
    label: 'Brooke',
    ageYears: 26,
    gender: 'FEMALE',
    heightCm: 150,
    weightKg: 54,
    clothingSizeRange: {
      uk: { min: 8, max: 10 },
      us: { min: 4, max: 6 },
      eu: { min: 36, max: 38 },
    },
    measurementsCm: { bust: 88, waist: 68, hips: 94 },
    heightCategory: 'PETITE',
    bodyType: 'ATHLETIC',
    bodyShape: 'BALANCED',
  },
  {
    aiProfileId: 'profile_generic_28',
    slug: 'ruby',
    label: 'Ruby',
    ageYears: 25,
    gender: 'FEMALE',
    heightCm: 163,
    weightKg: 65,
    clothingSizeRange: {
      uk: { min: 12, max: 12 },
      us: { min: 8, max: 8 },
      eu: { min: 40, max: 40 },
    },
    measurementsCm: { bust: 93, waist: 76, hips: 101 },
    heightCategory: 'REGULAR',
    bodyType: 'AVERAGE',
    bodyShape: 'BALANCED',
  },
  {
    aiProfileId: 'profile_generic_29',
    slug: 'chloe',
    label: 'Chloe',
    ageYears: 27,
    gender: 'FEMALE',
    heightCm: 172,
    weightKg: 81,
    clothingSizeRange: {
      uk: { min: 14, max: 16 },
      us: { min: 10, max: 12 },
      eu: { min: 42, max: 44 },
    },
    measurementsCm: { bust: 103, waist: 82, hips: 113 },
    heightCategory: 'REGULAR',
    bodyType: 'CURVY',
    bodyShape: 'HOURGLASS',
  },
  {
    aiProfileId: 'profile_generic_30',
    slug: 'sophie',
    label: 'Sophie',
    ageYears: 24,
    gender: 'FEMALE',
    heightCm: 177,
    weightKg: 83,
    clothingSizeRange: {
      uk: { min: 14, max: 16 },
      us: { min: 10, max: 12 },
      eu: { min: 42, max: 44 },
    },
    measurementsCm: { bust: 98, waist: 83, hips: 115 },
    heightCategory: 'TALL',
    bodyType: 'FULLER',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_31',
    slug: 'hazel',
    label: 'Hazel',
    ageYears: 22,
    gender: 'FEMALE',
    heightCm: 156,
    weightKg: 89,
    clothingSizeRange: {
      uk: { min: 20, max: 22 },
      us: { min: 16, max: 18 },
      eu: { min: 48, max: 50 },
    },
    measurementsCm: { bust: 116, waist: 108, hips: 123 },
    heightCategory: 'PETITE',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'APPLE',
  },
  {
    aiProfileId: 'profile_generic_32',
    slug: 'lauren',
    label: 'Lauren',
    ageYears: 27,
    gender: 'FEMALE',
    heightCm: 168,
    weightKg: 98,
    clothingSizeRange: {
      uk: { min: 20, max: 22 },
      us: { min: 16, max: 18 },
      eu: { min: 48, max: 50 },
    },
    measurementsCm: { bust: 114, waist: 100, hips: 132 },
    heightCategory: 'REGULAR',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'PEAR',
  },
  {
    aiProfileId: 'profile_generic_33',
    slug: 'amber',
    label: 'Amber',
    ageYears: 28,
    gender: 'FEMALE',
    heightCm: 175,
    weightKg: 120,
    clothingSizeRange: {
      uk: { min: 26, max: 28 },
      us: { min: 22, max: 24 },
      eu: { min: 54, max: 56 },
    },
    measurementsCm: { bust: 138, waist: 122, hips: 149 },
    heightCategory: 'TALL',
    bodyType: 'PLUS_SIZE',
    bodyShape: 'FULLER_BALANCED',
  },
];

export const GENERIC_MODEL_SPECS: readonly GenericModelSpec[] = [
  ...ORIGINAL_GENERIC_MODEL_SPECS,
  ...EXPANDED_GENERIC_MODEL_INPUTS.map(expandedGenericSpec),
];

function isSafeSlug(value: string): boolean {
  return (
    value.length > 0 &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !value.includes('\0')
  );
}

export function genericModelImageKey(
  slug: string,
  fileName = GENERIC_MODEL_FRONTAL_FILE,
): string {
  if (!isSafeSlug(slug) || !isSafeSlug(fileName)) {
    throw new Error('generic model image slug/fileName is not a valid key segment.');
  }
  return `${GENERIC_MODEL_IMAGE_PREFIX}${slug}/${fileName}`;
}

export interface GenericModelCatalogEntry {
  aiProfileId: string;
  label: string;
  referenceImages: string[];
  status: 'READY';
  body?: AiProfileBodyContext;
}

export function genericModelCatalog(): GenericModelCatalogEntry[] {
  return GENERIC_MODEL_SPECS.map((spec) => ({
    aiProfileId: spec.aiProfileId,
    label: spec.label,
    referenceImages: [genericModelImageKey(spec.slug, spec.fileName)],
    status: 'READY' as const,
    ...(spec.body ? { body: spec.body } : {}),
  }));
}

export function genericModelIds(): string[] {
  return GENERIC_MODEL_SPECS.map((spec) => spec.aiProfileId);
}
