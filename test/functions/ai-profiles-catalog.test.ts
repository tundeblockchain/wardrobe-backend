import {
  GENERIC_MODEL_CATALOG_CREATED_AT,
  GENERIC_MODEL_CATALOG_VERSION,
  GENERIC_MODEL_FRONTAL_FILE,
  GENERIC_MODEL_IMAGE_PREFIX,
  GENERIC_MODEL_SPECS,
  genericModelCatalog,
  genericModelIds,
  genericModelImageKey,
  legacyClothingSizeFromUkMax,
} from '../../src/functions/ai-profiles/catalog';
import { buildGenericModelProfile, toAiProfile } from '../../src/functions/ai-profiles/model';

const EXPANDED_SLUGS = [
  'simone',
  'nia',
  'amara',
  'zora',
  'talia',
  'maya',
  'imani',
  'asha',
  'sade',
  'mei',
  'hana',
  'priya',
  'yuna',
  'anika',
  'emi',
  'jade',
  'cleo',
  'samira',
  'kavya',
  'clara',
  'olivia',
  'evelyn',
  'brooke',
  'ruby',
  'chloe',
  'sophie',
  'hazel',
  'lauren',
  'amber',
] as const;

describe('GENERIC_MODEL catalog (WARDROBE-45 / WARDROBE-299)', () => {
  it('defines 33 stable READY models with unique ids and shared placeholder keys', () => {
    expect(GENERIC_MODEL_SPECS).toHaveLength(33);
    expect(GENERIC_MODEL_CATALOG_VERSION).toBe('4');
    expect(GENERIC_MODEL_CATALOG_VERSION).toMatch(/^\d+$/);
    expect(GENERIC_MODEL_CATALOG_CREATED_AT).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );

    const ids = genericModelIds();
    expect(ids).toHaveLength(33);
    expect(new Set(ids).size).toBe(ids.length);

    expect(GENERIC_MODEL_FRONTAL_FILE).toBe('front.png');
    expect(GENERIC_MODEL_FRONTAL_FILE).not.toBe('front.jpg');

    for (const spec of GENERIC_MODEL_SPECS) {
      expect(spec.aiProfileId).toMatch(/^profile_generic_\d{2}$/);
      expect(spec.label.trim().length).toBeGreaterThan(0);
      expect(spec.slug).toMatch(/^[a-z0-9-]+$/);
      expect(spec.fileName).toBe(GENERIC_MODEL_FRONTAL_FILE);
      expect(genericModelImageKey(spec.slug)).toBe(
        `${GENERIC_MODEL_IMAGE_PREFIX}${spec.slug}/front.png`,
      );
      expect(genericModelImageKey(spec.slug, spec.fileName)).toBe(
        `${GENERIC_MODEL_IMAGE_PREFIX}${spec.slug}/${spec.fileName}`,
      );
    }
  });

  it('keeps the original four generic profiles unchanged', () => {
    const original = GENERIC_MODEL_SPECS.slice(0, 4);
    expect(original.map((spec) => spec.aiProfileId)).toEqual([
      'profile_generic_01',
      'profile_generic_02',
      'profile_generic_03',
      'profile_generic_04',
    ]);
    expect(original.map((spec) => spec.slug)).toEqual([
      'alex',
      'jordan',
      'sam',
      'riley',
    ]);
    expect(original.map((spec) => spec.label)).toEqual([
      'Alex',
      'Jordan',
      'Sam',
      'Riley',
    ]);
    expect(original.map((spec) => spec.body)).toEqual([
      {
        heightCm: 175,
        weightKg: 70,
        clothingSize: 'M',
        ageYears: 28,
        bodyType: 'AVERAGE',
      },
      {
        heightCm: 168,
        weightKg: 62,
        clothingSize: 'S',
        ageYears: 26,
        bodyType: 'SLIM',
      },
      {
        heightCm: 180,
        weightKg: 78,
        clothingSize: 'L',
        ageYears: 30,
        bodyType: 'ATHLETIC',
      },
      {
        heightCm: 162,
        weightKg: 58,
        clothingSize: 'S',
        ageYears: 24,
        bodyType: 'PETITE',
      },
    ]);

    for (const spec of original) {
      expect(spec.body).not.toHaveProperty('gender');
      expect(spec.body).not.toHaveProperty('clothingSizeRange');
      expect(spec.body).not.toHaveProperty('measurementsCm');
      expect(spec.body).not.toHaveProperty('bodyShape');
      expect(spec.body).not.toHaveProperty('heightCategory');
      expect(spec.body).not.toHaveProperty('waistCm');
    }
  });

  it('maps profile_generic_05–33 to the source slugs in order', () => {
    const expanded = GENERIC_MODEL_SPECS.slice(4);
    expect(expanded).toHaveLength(29);
    expect(expanded.map((spec) => spec.aiProfileId)).toEqual(
      EXPANDED_SLUGS.map((_, index) => `profile_generic_${String(index + 5).padStart(2, '0')}`),
    );
    expect(expanded.map((spec) => spec.slug)).toEqual([...EXPANDED_SLUGS]);
    expect(expanded.map((spec) => spec.label)).toEqual(
      EXPANDED_SLUGS.map((slug) => slug[0].toUpperCase() + slug.slice(1)),
    );

    for (const spec of expanded) {
      expect(genericModelImageKey(spec.slug)).toBe(
        `shared/ai-profiles/generic/${spec.slug}/front.png`,
      );
      expect(spec.body?.gender).toBe('FEMALE');
      expect(spec.body?.clothingSizeRange).toBeDefined();
      expect(spec.body?.measurementsCm).toBeDefined();
      expect(spec.body?.bodyShape).toBeDefined();
      expect(spec.body?.heightCategory).toBeDefined();
      expect(spec.body?.bustCm).toBe(spec.body?.measurementsCm?.bust);
      expect(spec.body?.waistCm).toBe(spec.body?.measurementsCm?.waist);
      expect(spec.body?.hipsCm).toBe(spec.body?.measurementsCm?.hips);
    }
  });

  it('derives a legacy clothingSize letter where the UK range fits', () => {
    expect(legacyClothingSizeFromUkMax(6)).toBe('XS');
    expect(legacyClothingSizeFromUkMax(8)).toBe('S');
    expect(legacyClothingSizeFromUkMax(12)).toBe('M');
    expect(legacyClothingSizeFromUkMax(16)).toBe('L');
    expect(legacyClothingSizeFromUkMax(18)).toBe('XL');
    expect(legacyClothingSizeFromUkMax(20)).toBeUndefined();

    const byId = Object.fromEntries(
      GENERIC_MODEL_SPECS.map((spec) => [spec.aiProfileId, spec]),
    );
    expect(byId.profile_generic_05.body?.clothingSize).toBe('S');
    expect(byId.profile_generic_14.body?.clothingSize).toBe('XS');
    expect(byId.profile_generic_10.body?.clothingSize).toBeUndefined();
    expect(byId.profile_generic_12.body).not.toHaveProperty('clothingSize');
  });

  it('builds Flutter-ready catalog rows with GSI1 keys and no secrets', () => {
    const catalog = genericModelCatalog();
    expect(catalog).toHaveLength(33);

    for (const entry of catalog) {
      expect(entry.status).toBe('READY');
      expect(entry.referenceImages).toEqual([
        expect.stringMatching(/^shared\/ai-profiles\/generic\/[a-z0-9-]+\/front\.png$/),
      ]);
      expect(entry.referenceImages[0]).not.toMatch(/front\.jpg$/);

      const item = buildGenericModelProfile({
        aiProfileId: entry.aiProfileId,
        referenceImages: entry.referenceImages,
        status: entry.status,
        label: entry.label,
        body: entry.body,
        createdAt: GENERIC_MODEL_CATALOG_CREATED_AT,
        updatedAt: GENERIC_MODEL_CATALOG_CREATED_AT,
      });

      expect(item.PK).toBe('AIPROFILE#GENERIC_MODEL');
      expect(item.SK).toBe(`AIPROFILE#${entry.aiProfileId}`);
      expect(item.GSI1PK).toBe('TYPE#GENERIC_MODEL');
      expect(item.GSI1SK).toBe(`AIPROFILE#${entry.aiProfileId}`);
      expect(item.status).toBe('READY');
      expect(item.label).toBe(entry.label);

      const dto = toAiProfile(item);
      expect(dto).toEqual({
        aiProfileId: entry.aiProfileId,
        type: 'GENERIC_MODEL',
        label: entry.label,
        referenceImages: entry.referenceImages,
        status: 'READY',
        createdAt: GENERIC_MODEL_CATALOG_CREATED_AT,
        updatedAt: GENERIC_MODEL_CATALOG_CREATED_AT,
        ...entry.body,
      });
      expect(entry.body?.heightCm).toBeDefined();
      expect(dto).not.toHaveProperty('userId');
      expect(dto).not.toHaveProperty('PK');
    }

    const serialized = JSON.stringify(catalog);
    expect(serialized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(serialized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
    expect(serialized).not.toContain('apiKey');
  });

  it('serialises original profiles without the new optional fields', () => {
    const alex = genericModelCatalog()[0];
    const dto = toAiProfile(
      buildGenericModelProfile({
        aiProfileId: alex.aiProfileId,
        referenceImages: alex.referenceImages,
        status: alex.status,
        label: alex.label,
        body: alex.body,
        createdAt: GENERIC_MODEL_CATALOG_CREATED_AT,
        updatedAt: GENERIC_MODEL_CATALOG_CREATED_AT,
      }),
    );

    expect(JSON.parse(JSON.stringify(dto))).toEqual({
      aiProfileId: 'profile_generic_01',
      type: 'GENERIC_MODEL',
      label: 'Alex',
      referenceImages: ['shared/ai-profiles/generic/alex/front.png'],
      status: 'READY',
      createdAt: GENERIC_MODEL_CATALOG_CREATED_AT,
      updatedAt: GENERIC_MODEL_CATALOG_CREATED_AT,
      heightCm: 175,
      weightKg: 70,
      clothingSize: 'M',
      ageYears: 28,
      bodyType: 'AVERAGE',
    });
    expect(dto).not.toHaveProperty('bustCm');
    expect(dto).not.toHaveProperty('gender');
    expect(dto).not.toHaveProperty('clothingSizeRange');
    expect(dto).not.toHaveProperty('measurementsCm');
    expect(dto).not.toHaveProperty('bodyShape');
    expect(dto).not.toHaveProperty('heightCategory');
    expect(dto).not.toHaveProperty('waistCm');
  });

  it('serialises expanded profiles with the new optional fit fields', () => {
    const simone = genericModelCatalog().find(
      (entry) => entry.aiProfileId === 'profile_generic_05',
    );
    expect(simone).toBeDefined();
    const dto = toAiProfile(
      buildGenericModelProfile({
        aiProfileId: simone!.aiProfileId,
        referenceImages: simone!.referenceImages,
        status: simone!.status,
        label: simone!.label,
        body: simone!.body,
        createdAt: GENERIC_MODEL_CATALOG_CREATED_AT,
        updatedAt: GENERIC_MODEL_CATALOG_CREATED_AT,
      }),
    );

    expect(dto).toMatchObject({
      aiProfileId: 'profile_generic_05',
      label: 'Simone',
      gender: 'FEMALE',
      heightCm: 179,
      weightKg: 60,
      ageYears: 29,
      bodyType: 'SLIM',
      bodyShape: 'STRAIGHT',
      heightCategory: 'TALL',
      clothingSize: 'S',
      bustCm: 82,
      waistCm: 63,
      hipsCm: 90,
      measurementsCm: { bust: 82, waist: 63, hips: 90 },
      clothingSizeRange: {
        uk: { min: 6, max: 8 },
        us: { min: 2, max: 4 },
        eu: { min: 34, max: 36 },
      },
    });
    expect(JSON.parse(JSON.stringify(dto)).clothingSizeRange).toEqual({
      uk: { min: 6, max: 8 },
      us: { min: 2, max: 4 },
      eu: { min: 34, max: 36 },
    });
  });

  it('rejects unsafe slug segments', () => {
    expect(() => genericModelImageKey('../secret', 'front.png')).toThrow(
      /not a valid key segment/,
    );
    expect(() => genericModelImageKey('alex', 'a/b.jpg')).toThrow(
      /not a valid key segment/,
    );
  });
});
