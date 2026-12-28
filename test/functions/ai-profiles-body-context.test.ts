import {
  applyAiProfileBodyContext,
  formatAiProfileBodyContextForPrompt,
  isEmptyAiProfileBodyContext,
  pickAiProfileBodyContext,
  sameAiProfileBodyContext,
} from '../../src/functions/ai-profiles/body-context';
import {
  buildPersonalAiProfile,
  toAiProfile,
} from '../../src/functions/ai-profiles/model';

describe('AI profile body context (WARDROBE-80 / WARDROBE-82 / WARDROBE-299)', () => {
  const full = {
    heightCm: 170,
    weightKg: 65,
    bustCm: 90,
    waistCm: 70,
    hipsCm: 98,
    clothingSize: 'M',
    braSize: '34B',
    ageYears: 28,
    bodyType: 'AVERAGE',
    gender: 'FEMALE',
    bodyShape: 'HOURGLASS',
    heightCategory: 'REGULAR',
    clothingSizeRange: {
      uk: { min: 10, max: 12 },
      us: { min: 6, max: 8 },
      eu: { min: 38, max: 40 },
    },
    measurementsCm: { bust: 90, waist: 70, hips: 98 },
  };

  it('soft-omits empty and invalid stored values', () => {
    expect(pickAiProfileBodyContext({})).toEqual({});
    expect(
      pickAiProfileBodyContext({
        heightCm: '',
        weightKg: null,
        bustCm: '90',
        waistCm: Number.NaN,
        hipsCm: Number.NaN,
        clothingSize: '   ',
        braSize: '   ',
        ageYears: 28.5,
        bodyType: 1,
        gender: undefined,
        bodyShape: '',
        heightCategory: 2,
        clothingSizeRange: 'M',
        measurementsCm: [],
      }),
    ).toEqual({});
    expect(isEmptyAiProfileBodyContext({})).toBe(true);
    expect(isEmptyAiProfileBodyContext(full)).toBe(false);
  });

  it('maps persisted fields onto the Flutter DTO and omits empties', () => {
    const withBody = toAiProfile(
      buildPersonalAiProfile({
        userId: 'uid-1',
        aiProfileId: 'profile_abc',
        body: full,
        createdAt: '2026-09-06T08:00:00.000Z',
        updatedAt: '2026-09-06T08:00:00.000Z',
      }),
    );
    expect(withBody).toMatchObject(full);
    expect(withBody.referenceImages).toEqual([]);

    const empty = toAiProfile(
      buildPersonalAiProfile({
        userId: 'uid-1',
        aiProfileId: 'profile_abc',
        createdAt: '2026-09-06T08:00:00.000Z',
        updatedAt: '2026-09-06T08:00:00.000Z',
      }),
    );
    expect(empty).not.toHaveProperty('heightCm');
    expect(empty).not.toHaveProperty('weightKg');
    expect(empty).not.toHaveProperty('clothingSize');
    expect(empty).not.toHaveProperty('braSize');
    expect(empty).not.toHaveProperty('gender');
    expect(empty).not.toHaveProperty('clothingSizeRange');
    expect(empty).not.toHaveProperty('measurementsCm');
    expect(empty).not.toHaveProperty('bodyShape');
    expect(empty).not.toHaveProperty('heightCategory');
    expect(empty).not.toHaveProperty('waistCm');
  });

  it('formats only present fields for the try-on prompt', () => {
    expect(formatAiProfileBodyContextForPrompt(undefined)).toEqual([]);
    expect(formatAiProfileBodyContextForPrompt({})).toEqual([]);

    const lines = formatAiProfileBodyContextForPrompt({
      heightCm: 175,
      clothingSize: 'M',
      braSize: '34B',
      gender: 'FEMALE',
    });
    expect(lines[0]).toContain('Person body context');
    expect(lines).toContain('- height: 175 cm');
    expect(lines).toContain('- clothing size: M');
    expect(lines).toContain('- bra size: 34B');
    expect(lines).toContain('- gender: FEMALE');
    expect(lines.join('\n')).not.toContain('weight');
    expect(lines.join('\n')).not.toContain('bust');
    expect(lines.join('\n')).not.toContain('age');
    expect(lines.join('\n')).not.toContain('body shape');
    expect(lines.join('\n')).not.toContain('height category');
    expect(lines.join('\n')).not.toContain('clothing size range');
    expect(lines.join('\n')).not.toContain('waist');
  });

  it('includes WARDROBE-299 fit context when present and omits it when absent', () => {
    const withFit = formatAiProfileBodyContextForPrompt({
      heightCm: 179,
      gender: 'FEMALE',
      bustCm: 82,
      waistCm: 63,
      hipsCm: 90,
      bodyShape: 'STRAIGHT',
      heightCategory: 'TALL',
      clothingSizeRange: {
        uk: { min: 6, max: 8 },
        us: { min: 2, max: 4 },
        eu: { min: 34, max: 36 },
      },
      measurementsCm: { bust: 82, waist: 63, hips: 90 },
    });
    expect(withFit).toContain('- gender: FEMALE');
    expect(withFit).toContain('- bust: 82 cm');
    expect(withFit).toContain('- waist: 63 cm');
    expect(withFit).toContain('- hips: 90 cm');
    expect(withFit).toContain('- body shape: STRAIGHT');
    expect(withFit).toContain('- height category: TALL');
    expect(withFit).toContain('- clothing size range: UK 6-8, US 2-4, EU 34-36');
    expect(withFit.filter((line) => line.startsWith('- bust:'))).toHaveLength(1);
    expect(withFit.filter((line) => line.startsWith('- waist:'))).toHaveLength(1);
    expect(withFit.filter((line) => line.startsWith('- hips:'))).toHaveLength(1);

    const fromNestedOnly = formatAiProfileBodyContextForPrompt({
      measurementsCm: { bust: 90, waist: 70, hips: 98 },
    });
    expect(fromNestedOnly).toContain('- bust: 90 cm');
    expect(fromNestedOnly).toContain('- waist: 70 cm');
    expect(fromNestedOnly).toContain('- hips: 98 cm');

    const unchanged = formatAiProfileBodyContextForPrompt({
      heightCm: 175,
      clothingSize: 'M',
      braSize: '34B',
      gender: 'FEMALE',
    });
    expect(unchanged).toEqual([
      'Person body context (ground the body in these measurements; do not invent missing ones):',
      '- height: 175 cm',
      '- clothing size: M',
      '- bra size: 34B',
      '- gender: FEMALE',
    ]);
  });

  it('compares body fields for catalog seed idempotency', () => {
    const left = applyAiProfileBodyContext({ id: 'a' }, { heightCm: 175 });
    const right = applyAiProfileBodyContext({ id: 'b' }, { heightCm: 175 });
    expect(sameAiProfileBodyContext(left, right)).toBe(true);
    expect(sameAiProfileBodyContext(left, { heightCm: 180 })).toBe(false);
    expect(sameAiProfileBodyContext({}, {})).toBe(true);
    expect(
      sameAiProfileBodyContext(
        { clothingSizeRange: { uk: { min: 6, max: 8 } } },
        { clothingSizeRange: { uk: { max: 8, min: 6 } } },
      ),
    ).toBe(true);
    expect(
      sameAiProfileBodyContext(
        { clothingSizeRange: { uk: { min: 6, max: 8 } } },
        { clothingSizeRange: { uk: { min: 6, max: 10 } } },
      ),
    ).toBe(false);
  });
});
