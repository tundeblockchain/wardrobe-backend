import {
  AI_PROFILE_LABEL_MAX,
  AI_PROFILE_NOTES_MAX,
  hasAiProfileBodyWrite,
  hasAiProfileDisplayWrite,
  optionalBoolean,
  optionalFiniteNumber,
  optionalInteger,
  optionalIntegerInRange,
  optionalIsoDate,
  optionalNonEmptyString,
  optionalQueryBoolean,
  optionalQueryString,
  optionalReferenceImages,
  optionalStringArray,
  parseAiProfileBodyContext,
  parseAiProfileDisplayFields,
  requireAiProfileType,
  requireAttachReferenceImageKeys,
  optionalCategory,
  optionalHttpsUrl,
  optionalSubcategory,
  optionalWishPrice,
  requireCategory,
  requireColour,
  requireHttpsUrl,
  requireCreatePersonalType,
  requireExistingReferenceImageKey,
  requireIsoDate,
  requireNonEmptyString,
  requireOutfitItems,
  requireOwnedAiProfileReferenceKey,
  requireOwnedImageKey,
  requireOwnedImageKeys,
  requireOwnedItemRenderKey,
  requireOwnedOutfitRenderKey,
  requireOwnedWishRenderKey,
  parseTryOnSource,
  requireSlot,
  requireSubcategory,
} from '../../src/shared/validation';
import { AppError } from '../../src/shared/errors';

describe('validation', () => {
  describe('requireNonEmptyString', () => {
    it('should return trimmed string for valid input', () => {
      expect(requireNonEmptyString('  hello  ', 'name')).toBe('hello');
    });

    it('should accept string at max length boundary', () => {
      const input = 'a'.repeat(100);
      expect(requireNonEmptyString(input, 'name', 100)).toBe(input);
    });

    it('should throw VALIDATION_ERROR for non-string input', () => {
      expect(() => requireNonEmptyString(123, 'name')).toThrow(AppError);
      try {
        requireNonEmptyString(123, 'name');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('name must be a string.');
        expect(appErr.statusCode).toBe(400);
      }
    });

    it('should throw VALIDATION_ERROR for empty string', () => {
      expect(() => requireNonEmptyString('   ', 'name')).toThrow(AppError);
      try {
        requireNonEmptyString('   ', 'name');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('name is required.');
      }
    });

    it('should throw VALIDATION_ERROR for string exceeding max length', () => {
      const longString = 'a'.repeat(101);
      expect(() => requireNonEmptyString(longString, 'name', 100)).toThrow(AppError);
      try {
        requireNonEmptyString(longString, 'name', 100);
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('name must be 100 characters or fewer.');
      }
    });

    it('should throw VALIDATION_ERROR for null', () => {
      expect(() => requireNonEmptyString(null, 'name')).toThrow(AppError);
    });

    it('should throw VALIDATION_ERROR for undefined', () => {
      expect(() => requireNonEmptyString(undefined, 'name')).toThrow(AppError);
    });

    it('should use custom maxLength', () => {
      const input = 'ab';
      expect(requireNonEmptyString(input, 'name', 5)).toBe('ab');
      expect(() => requireNonEmptyString('abcdef', 'name', 5)).toThrow(AppError);
    });
  });

  describe('optionalInteger', () => {
    it('returns undefined for missing values', () => {
      expect(optionalInteger(undefined, 'contentLength')).toBeUndefined();
      expect(optionalInteger(null, 'contentLength')).toBeUndefined();
      expect(optionalInteger('', 'contentLength')).toBeUndefined();
    });

    it('returns an integer as-is', () => {
      expect(optionalInteger(0, 'contentLength')).toBe(0);
      expect(optionalInteger(10, 'contentLength')).toBe(10);
    });

    it('throws VALIDATION_ERROR for non-integers', () => {
      expect(() => optionalInteger(1.5, 'contentLength')).toThrow(AppError);
      expect(() => optionalInteger('10', 'contentLength')).toThrow(AppError);
      try {
        optionalInteger(1.5, 'contentLength');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('contentLength must be an integer.');
      }
    });
  });

  describe('optionalNonEmptyString', () => {
    it('returns undefined for missing values', () => {
      expect(optionalNonEmptyString(undefined, 'brand')).toBeUndefined();
      expect(optionalNonEmptyString(null, 'brand')).toBeUndefined();
      expect(optionalNonEmptyString('', 'brand')).toBeUndefined();
    });

    it('returns a trimmed string when present', () => {
      expect(optionalNonEmptyString('  Nike  ', 'brand')).toBe('Nike');
    });
  });

  describe('requireCategory', () => {
    it('accepts each controlled category', () => {
      for (const category of [
        'TOP',
        'BOTTOM',
        'DRESS',
        'OUTERWEAR',
        'SHOES',
        'ACCESSORY',
        'BAG',
      ]) {
        expect(requireCategory(category)).toBe(category);
      }
    });

    it('rejects free-text categories', () => {
      expect(() => requireCategory('HAT')).toThrow(AppError);
      try {
        requireCategory('HAT');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe(
          'category must be one of: TOP, BOTTOM, DRESS, OUTERWEAR, SHOES, ACCESSORY, BAG.',
        );
      }
    });

    it('optionalCategory omits blanks and validates present values', () => {
      expect(optionalCategory(undefined)).toBeUndefined();
      expect(optionalCategory(null)).toBeUndefined();
      expect(optionalCategory('')).toBeUndefined();
      expect(optionalCategory('TOP')).toBe('TOP');
      expect(() => optionalCategory('HAT')).toThrow(AppError);
    });

    it('optionalSubcategory uses the same list as items', () => {
      expect(optionalSubcategory(undefined)).toBeUndefined();
      expect(optionalSubcategory('TSHIRT')).toBe('TSHIRT');
      expect(() => optionalSubcategory('NOT_A_SUB')).toThrow(AppError);
    });
  });

  describe('https URLs (WARDROBE-244)', () => {
    it('accepts https links', () => {
      expect(requireHttpsUrl('https://shop.example/item', 'link')).toBe(
        'https://shop.example/item',
      );
    });

    it('rejects anything that is not https', () => {
      expect(() => requireHttpsUrl('http://shop.example/item', 'link')).toThrow(
        AppError,
      );
      expect(() => requireHttpsUrl('javascript:alert(1)', 'link')).toThrow(
        AppError,
      );
      expect(() => requireHttpsUrl('ftp://shop.example/item', 'link')).toThrow(
        AppError,
      );
      expect(optionalHttpsUrl(undefined, 'link')).toBeUndefined();
    });
  });

  describe('wish price (WARDROBE-244)', () => {
    it('stores amount and uppercase currency', () => {
      expect(optionalWishPrice({ amount: 19.99, currency: 'gbp' })).toEqual({
        amount: 19.99,
        currency: 'GBP',
      });
    });

    it('rejects negative amounts and non-ISO currency', () => {
      expect(() =>
        optionalWishPrice({ amount: -1, currency: 'GBP' }),
      ).toThrow(AppError);
      expect(() =>
        optionalWishPrice({ amount: 10, currency: 'US' }),
      ).toThrow(AppError);
      expect(optionalWishPrice(undefined)).toBeUndefined();
    });
  });

  describe('requireColour', () => {
    it('accepts each controlled colour token', () => {
      expect(requireColour('BLACK')).toBe('BLACK');
      expect(requireColour('MULTICOLOUR')).toBe('MULTICOLOUR');
    });

    it('rejects unknown colour tokens', () => {
      expect(() => requireColour('TURQUOISE')).toThrow(AppError);
      try {
        requireColour('TURQUOISE');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toContain('colour must be one of:');
      }
    });
  });

  describe('requireSubcategory', () => {
    it('accepts a controlled subcategory token', () => {
      expect(requireSubcategory('TSHIRT')).toBe('TSHIRT');
    });

    it('rejects unknown subcategory tokens', () => {
      expect(() => requireSubcategory('CAP')).toThrow(AppError);
    });
  });

  describe('optionalQueryString', () => {
    it('returns undefined for missing or blank values', () => {
      expect(optionalQueryString(undefined, 'colour')).toBeUndefined();
      expect(optionalQueryString(null, 'colour')).toBeUndefined();
      expect(optionalQueryString('', 'colour')).toBeUndefined();
    });

    it('returns a trimmed string when present', () => {
      expect(optionalQueryString('  BLACK  ', 'colour')).toBe('BLACK');
    });
  });

  describe('optionalQueryBoolean', () => {
    it('returns undefined for missing or blank values', () => {
      expect(optionalQueryBoolean(undefined, 'unreadOnly')).toBeUndefined();
      expect(optionalQueryBoolean(null, 'unreadOnly')).toBeUndefined();
      expect(optionalQueryBoolean('', 'unreadOnly')).toBeUndefined();
    });

    it('accepts true/1 and false/0', () => {
      expect(optionalQueryBoolean('true', 'unreadOnly')).toBe(true);
      expect(optionalQueryBoolean('1', 'unreadOnly')).toBe(true);
      expect(optionalQueryBoolean('false', 'unreadOnly')).toBe(false);
      expect(optionalQueryBoolean('0', 'unreadOnly')).toBe(false);
    });

    it('throws VALIDATION_ERROR for other values', () => {
      expect(() => optionalQueryBoolean('yes', 'unreadOnly')).toThrow(AppError);
    });
  });

  describe('optionalIsoDate (WARDROBE-92)', () => {
    it('returns undefined for missing, null, blank, or whitespace', () => {
      expect(optionalIsoDate(undefined, 'acquiredAt')).toBeUndefined();
      expect(optionalIsoDate(null, 'acquiredAt')).toBeUndefined();
      expect(optionalIsoDate('', 'acquiredAt')).toBeUndefined();
      expect(optionalIsoDate('   ', 'acquiredAt')).toBeUndefined();
    });

    it('returns a trimmed YYYY-MM-DD calendar date', () => {
      expect(optionalIsoDate('  2024-06-15  ', 'acquiredAt')).toBe('2024-06-15');
      expect(requireIsoDate('2024-02-29', 'acquiredAt')).toBe('2024-02-29');
    });

    it('throws VALIDATION_ERROR for datetimes and invalid calendars', () => {
      expect(() => optionalIsoDate('2024-06-15T12:00:00.000Z', 'acquiredAt')).toThrow(
        AppError,
      );
      expect(() => optionalIsoDate('15/06/2024', 'acquiredAt')).toThrow(AppError);
      expect(() => optionalIsoDate('2024-02-31', 'acquiredAt')).toThrow(AppError);
      expect(() => optionalIsoDate('2025-02-29', 'acquiredAt')).toThrow(AppError);
      expect(() => optionalIsoDate(20240615, 'acquiredAt')).toThrow(AppError);
      try {
        optionalIsoDate('2024-13-01', 'acquiredAt');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.statusCode).toBe(400);
        expect(appErr.message).toBe(
          'acquiredAt must be a valid calendar date (YYYY-MM-DD).',
        );
      }
      try {
        optionalIsoDate('not-a-date', 'acquiredAfter');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('acquiredAfter must be an ISO date (YYYY-MM-DD).');
      }
    });
  });

  describe('requireSlot', () => {
    it('accepts each controlled outfit slot', () => {
      for (const slot of [
        'TOP',
        'BOTTOM',
        'DRESS',
        'OUTERWEAR',
        'SHOES',
        'ACCESSORY',
        'BAG',
      ]) {
        expect(requireSlot(slot)).toBe(slot);
      }
    });

    it('rejects unknown slots with the field name', () => {
      expect(() => requireSlot('HAT', 'items[0].slot')).toThrow(AppError);
      try {
        requireSlot('HAT', 'items[0].slot');
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe(
          'items[0].slot must be one of: TOP, BOTTOM, DRESS, OUTERWEAR, SHOES, ACCESSORY, BAG.',
        );
      }
    });
  });

  describe('requireOutfitItems', () => {
    it('returns trimmed item IDs and slots', () => {
      expect(
        requireOutfitItems([
          { itemId: '  item_top  ', slot: 'TOP' },
          { itemId: 'item_acc', slot: 'ACCESSORY' },
        ]),
      ).toEqual([
        { itemId: 'item_top', slot: 'TOP' },
        { itemId: 'item_acc', slot: 'ACCESSORY' },
      ]);
    });

    it('allows multiple ACCESSORY slots', () => {
      expect(
        requireOutfitItems([
          { itemId: 'item_a', slot: 'ACCESSORY' },
          { itemId: 'item_b', slot: 'ACCESSORY' },
        ]),
      ).toHaveLength(2);
    });

    it('rejects an empty array', () => {
      expect(() => requireOutfitItems([])).toThrow(AppError);
      try {
        requireOutfitItems([]);
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.message).toBe('items must contain at least one item.');
      }
    });

    it('rejects duplicate non-ACCESSORY slots', () => {
      expect(() =>
        requireOutfitItems([
          { itemId: 'item_a', slot: 'TOP' },
          { itemId: 'item_b', slot: 'TOP' },
        ]),
      ).toThrow(AppError);
    });

    it('rejects duplicate item IDs', () => {
      expect(() =>
        requireOutfitItems([
          { itemId: 'item_a', slot: 'TOP' },
          { itemId: 'item_a', slot: 'BOTTOM' },
        ]),
      ).toThrow(AppError);
    });
  });

  describe('optionalStringArray', () => {
    it('returns undefined for missing values', () => {
      expect(optionalStringArray(undefined, 'colours')).toBeUndefined();
      expect(optionalStringArray(null, 'colours')).toBeUndefined();
    });

    it('returns trimmed strings', () => {
      expect(optionalStringArray(['  BLACK  '], 'colours')).toEqual(['BLACK']);
    });

    it('throws VALIDATION_ERROR for non-arrays', () => {
      expect(() => optionalStringArray('BLACK', 'colours')).toThrow(AppError);
    });
  });

  describe('requireOwnedImageKey', () => {
    const userId = 'firebase-uid-owner';

    it('accepts keys under users/{userId}/uploads/', () => {
      expect(
        requireOwnedImageKey(`users/${userId}/uploads/photo.jpg`, userId),
      ).toBe(`users/${userId}/uploads/photo.jpg`);
    });

    it('accepts another owned user path', () => {
      expect(
        requireOwnedImageKey(`users/${userId}/items/item_1/original.jpg`, userId),
      ).toBe(`users/${userId}/items/item_1/original.jpg`);
    });

    it('rejects a cross-user key', () => {
      expect(() =>
        requireOwnedImageKey('users/other-user/uploads/photo.jpg', userId),
      ).toThrow(AppError);
    });

    it('rejects path traversal', () => {
      expect(() =>
        requireOwnedImageKey(`users/${userId}/uploads/../secret.jpg`, userId),
      ).toThrow(AppError);
    });
  });

  describe('requireOwnedImageKeys (WARDROBE-306)', () => {
    const userId = 'firebase-uid-owner';
    const owned = (name: string) => `users/${userId}/uploads/${name}`;

    it('accepts 1 to 5 owned keys in order', () => {
      expect(requireOwnedImageKeys([owned('a.jpg')], userId)).toEqual([
        owned('a.jpg'),
      ]);
      expect(
        requireOwnedImageKeys(
          [owned('a.jpg'), owned('b.jpg'), owned('c.jpg')],
          userId,
        ),
      ).toEqual([owned('a.jpg'), owned('b.jpg'), owned('c.jpg')]);
    });

    it('rejects an empty array', () => {
      expect(() => requireOwnedImageKeys([], userId)).toThrow(AppError);
    });

    it('rejects more than 5 keys', () => {
      expect(() =>
        requireOwnedImageKeys(
          [
            owned('1.jpg'),
            owned('2.jpg'),
            owned('3.jpg'),
            owned('4.jpg'),
            owned('5.jpg'),
            owned('6.jpg'),
          ],
          userId,
        ),
      ).toThrow(AppError);
    });

    it('rejects duplicates', () => {
      expect(() =>
        requireOwnedImageKeys([owned('a.jpg'), owned('a.jpg')], userId),
      ).toThrow(AppError);
    });

    it('rejects a foreign-prefix key', () => {
      expect(() =>
        requireOwnedImageKeys(
          [owned('a.jpg'), 'users/other-user/uploads/stolen.jpg'],
          userId,
        ),
      ).toThrow(AppError);
    });
  });

  describe('requireOwnedOutfitRenderKey (WARDROBE-149)', () => {
    const userId = 'firebase-uid-owner';
    const outfitId = 'outfit_xyz123ab';
    const renderKey = `users/${userId}/outfits/${outfitId}/renders/rend_new1abcd.png`;
    const legacyKey = `users/${userId}/outfits/${outfitId}/render.png`;

    it('accepts a unique renders/{renderId}.png key', () => {
      expect(requireOwnedOutfitRenderKey(renderKey, userId, outfitId)).toBe(
        renderKey,
      );
    });

    it('accepts the legacy render.png key', () => {
      expect(requireOwnedOutfitRenderKey(legacyKey, userId, outfitId)).toBe(
        legacyKey,
      );
    });

    it('rejects a clothing-item key under the same user', () => {
      expect(() =>
        requireOwnedOutfitRenderKey(
          `users/${userId}/uploads/photo.jpg`,
          userId,
          outfitId,
        ),
      ).toThrow(AppError);
    });

    it('rejects another outfit’s render key', () => {
      expect(() =>
        requireOwnedOutfitRenderKey(
          `users/${userId}/outfits/outfit_other99zz/renders/rend_new1abcd.png`,
          userId,
          outfitId,
        ),
      ).toThrow(AppError);
    });

    it('rejects a cross-user key', () => {
      expect(() =>
        requireOwnedOutfitRenderKey(
          'users/other-user/outfits/outfit_xyz123ab/renders/rend_new1abcd.png',
          userId,
          outfitId,
        ),
      ).toThrow(AppError);
    });
  });

  describe('requireOwnedItemRenderKey (WARDROBE-149)', () => {
    const userId = 'firebase-uid-owner';
    const itemId = 'item_xyz123abcd';
    const renderKey = `users/${userId}/items/${itemId}/renders/rend_new1abcd.png`;
    const legacyKey = `users/${userId}/items/${itemId}/render.png`;

    it('accepts a unique renders/{renderId}.png key', () => {
      expect(requireOwnedItemRenderKey(renderKey, userId, itemId)).toBe(renderKey);
    });

    it('accepts the legacy render.png key', () => {
      expect(requireOwnedItemRenderKey(legacyKey, userId, itemId)).toBe(legacyKey);
    });

    it('rejects processed.png on the same item', () => {
      expect(() =>
        requireOwnedItemRenderKey(
          `users/${userId}/items/${itemId}/processed.png`,
          userId,
          itemId,
        ),
      ).toThrow(AppError);
    });

    it('rejects an upload / clothing-item original key', () => {
      expect(() =>
        requireOwnedItemRenderKey(
          `users/${userId}/uploads/photo.jpg`,
          userId,
          itemId,
        ),
      ).toThrow(AppError);
    });
  });

  describe('requireOwnedWishRenderKey (WARDROBE-253)', () => {
    const userId = 'firebase-uid-owner';
    const wishId = 'wish_abc123xyz0';
    const renderKey = `users/${userId}/wishlist/${wishId}/renders/rend_new1abcd.png`;

    it('accepts a unique renders/{renderId}.png key', () => {
      expect(requireOwnedWishRenderKey(renderKey, userId, wishId)).toBe(
        renderKey,
      );
    });

    it('rejects the wish upload key', () => {
      expect(() =>
        requireOwnedWishRenderKey(
          `users/${userId}/wishlist/uploads/photo.jpg`,
          userId,
          wishId,
        ),
      ).toThrow(AppError);
    });
  });

  describe('parseTryOnSource (WARDROBE-253)', () => {
    it('accepts exactly one of itemId or wishId', () => {
      expect(parseTryOnSource({ itemId: 'item_abc' })).toEqual({
        itemId: 'item_abc',
      });
      expect(parseTryOnSource({ wishId: 'wish_abc' })).toEqual({
        wishId: 'wish_abc',
      });
    });

    it('rejects both or neither with TRYON_SOURCE_INVALID', () => {
      expect(() => parseTryOnSource({})).toThrow(AppError);
      expect(() =>
        parseTryOnSource({ itemId: 'item_abc', wishId: 'wish_abc' }),
      ).toThrow(AppError);
      try {
        parseTryOnSource({});
      } catch (error) {
        const appError = error as AppError;
        expect(appError.code).toBe('TRYON_SOURCE_INVALID');
        expect(appError.statusCode).toBe(400);
      }
    });
  });

  describe('AI profile type and referenceImages', () => {
    const userId = 'firebase-uid-owner';

    it('accepts PERSONAL and GENERIC_MODEL', () => {
      expect(requireAiProfileType('PERSONAL')).toBe('PERSONAL');
      expect(requireAiProfileType('GENERIC_MODEL')).toBe('GENERIC_MODEL');
    });

    it('defaults create type to PERSONAL and rejects GENERIC_MODEL', () => {
      expect(requireCreatePersonalType(undefined)).toBe('PERSONAL');
      expect(() => requireCreatePersonalType('GENERIC_MODEL')).toThrow(AppError);
    });

    it('treats missing referenceImages as an empty array', () => {
      expect(optionalReferenceImages(undefined, userId)).toEqual([]);
    });

    it('accepts owned reference image keys', () => {
      expect(
        optionalReferenceImages(
          [`users/${userId}/ai-profiles/p/reference-1.jpg`],
          userId,
        ),
      ).toEqual([`users/${userId}/ai-profiles/p/reference-1.jpg`]);
    });

    it('rejects more than 10 reference images', () => {
      const keys = Array.from(
        { length: 11 },
        (_, i) => `users/${userId}/ai-profiles/p/r-${i}.jpg`,
      );
      expect(() => optionalReferenceImages(keys, userId)).toThrow(AppError);
    });

    it('requires attach keys under users/{uid}/ai-profiles/{aiProfileId}/', () => {
      const profileId = 'profile_abc';
      const owned = `users/${userId}/ai-profiles/${profileId}/ref.jpg`;
      expect(
        requireOwnedAiProfileReferenceKey(owned, userId, profileId),
      ).toBe(owned);
    });

    it('rejects a wardrobe-item upload key on attach', () => {
      expect(() =>
        requireOwnedAiProfileReferenceKey(
          `users/${userId}/uploads/photo.jpg`,
          userId,
          'profile_abc',
        ),
      ).toThrow(AppError);
    });

    it('rejects a key for a different profile id', () => {
      expect(() =>
        requireOwnedAiProfileReferenceKey(
          `users/${userId}/ai-profiles/other/ref.jpg`,
          userId,
          'profile_abc',
        ),
      ).toThrow(AppError);
    });

    it('accepts objectKey or objectKeys and ignores body userId', () => {
      const profileId = 'profile_abc';
      const key = `users/${userId}/ai-profiles/${profileId}/a.jpg`;
      expect(
        requireAttachReferenceImageKeys(
          { objectKey: key, userId: 'attacker' },
          userId,
          profileId,
        ),
      ).toEqual([key]);
      expect(
        requireAttachReferenceImageKeys(
          { objectKeys: [key, key] },
          userId,
          profileId,
        ),
      ).toEqual([key]);
    });

    it('rejects an empty attach body', () => {
      expect(() =>
        requireAttachReferenceImageKeys({}, userId, 'profile_abc'),
      ).toThrow(AppError);
    });

    it('requires an existing gallery key for set-main / delete-one', () => {
      const key = `users/${userId}/ai-profiles/profile_abc/a.jpg`;
      expect(requireExistingReferenceImageKey(key, [key])).toBe(key);
      expect(() => requireExistingReferenceImageKey(key, [])).toThrow(AppError);
      expect(optionalBoolean(true, 'setAsMain')).toBe(true);
      expect(optionalBoolean(undefined, 'setAsMain')).toBeUndefined();
      expect(() => optionalBoolean('yes', 'setAsMain')).toThrow(AppError);
    });
  });

  describe('WARDROBE-80 / WARDROBE-82 body context', () => {
    it('soft-omits missing, null, and blank fields on create', () => {
      expect(parseAiProfileBodyContext(undefined)).toEqual({
        set: {},
        remove: [],
      });
      expect(
        parseAiProfileBodyContext({
          heightCm: null,
          weightKg: '',
          clothingSize: '',
          braSize: '',
          gender: null,
        }),
      ).toEqual({ set: {}, remove: [] });
      expect(hasAiProfileBodyWrite({ set: {}, remove: [] })).toBe(false);
    });

    it('parses metric numbers and canonicalizes known tokens', () => {
      expect(
        parseAiProfileBodyContext({
          heightCm: 172.5,
          weightKg: 64,
          ageYears: 28,
          bodyType: 'slim',
          gender: 'non-binary',
          clothingSize: 'UK 10',
          braSize: '34B',
        }),
      ).toEqual({
        set: {
          heightCm: 172.5,
          weightKg: 64,
          ageYears: 28,
          bodyType: 'SLIM',
          gender: 'NON_BINARY',
          clothingSize: 'UK 10',
          braSize: '34B',
        },
        remove: [],
      });
    });

    it('parses WARDROBE-299 size range, measurements, and new tokens', () => {
      expect(
        parseAiProfileBodyContext({
          waistCm: 63,
          bodyType: 'plus_size',
          bodyShape: 'inverted-triangle',
          heightCategory: 'tall',
          clothingSizeRange: {
            uk: { min: 6, max: 8 },
            us: { min: 2, max: 4 },
            eu: { min: 34, max: 36 },
          },
          measurementsCm: { bust: 82, waist: 63, hips: 90 },
        }),
      ).toEqual({
        set: {
          waistCm: 63,
          bodyType: 'PLUS_SIZE',
          bodyShape: 'INVERTED_TRIANGLE',
          heightCategory: 'TALL',
          clothingSizeRange: {
            uk: { min: 6, max: 8 },
            us: { min: 2, max: 4 },
            eu: { min: 34, max: 36 },
          },
          measurementsCm: { bust: 82, waist: 63, hips: 90 },
        },
        remove: [],
      });
    });

    it('clears WARDROBE-299 nested fields on PATCH when null', () => {
      expect(
        parseAiProfileBodyContext(
          { clothingSizeRange: null, measurementsCm: '', bodyShape: null },
          { allowClear: true },
        ),
      ).toEqual({
        set: {},
        remove: ['bodyShape', 'clothingSizeRange', 'measurementsCm'],
      });
    });

    it('clears fields on PATCH when null or blank', () => {
      expect(
        parseAiProfileBodyContext(
          { heightCm: null, clothingSize: '', braSize: null, weightKg: 70 },
          { allowClear: true },
        ),
      ).toEqual({
        set: { weightKg: 70 },
        remove: ['heightCm', 'clothingSize', 'braSize'],
      });
    });

    it('rejects out-of-range and non-numeric measurements', () => {
      expect(() => optionalFiniteNumber('170', 'heightCm', 50, 250)).toThrow(
        AppError,
      );
      expect(() => optionalFiniteNumber(10, 'heightCm', 50, 250)).toThrow(
        AppError,
      );
      expect(() => optionalIntegerInRange(0, 'ageYears', 1, 120)).toThrow(
        AppError,
      );
      expect(() =>
        parseAiProfileBodyContext({ heightCm: 999 }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileBodyContext({ ageYears: 28.5 }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileBodyContext({ braSize: 34 }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileBodyContext({ clothingSizeRange: 'UK 10' }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileBodyContext({
          clothingSizeRange: { uk: { min: 10, max: 8 } },
        }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileBodyContext({ measurementsCm: 90 }),
      ).toThrow(AppError);
    });
  });

  describe('WARDROBE-158 display fields', () => {
    it('soft-omits missing, null, and blank fields on create', () => {
      expect(parseAiProfileDisplayFields(undefined)).toEqual({
        set: {},
        remove: [],
      });
      expect(
        parseAiProfileDisplayFields({
          label: null,
          notes: '',
        }),
      ).toEqual({ set: {}, remove: [] });
      expect(hasAiProfileDisplayWrite({ set: {}, remove: [] })).toBe(false);
    });

    it('parses trimmed label and notes', () => {
      expect(
        parseAiProfileDisplayFields({
          label: '  Home look  ',
          notes: '  prefer natural light  ',
        }),
      ).toEqual({
        set: {
          label: 'Home look',
          notes: 'prefer natural light',
        },
        remove: [],
      });
      expect(
        hasAiProfileDisplayWrite({
          set: { label: 'Home look' },
          remove: [],
        }),
      ).toBe(true);
    });

    it('clears fields on PATCH when null or blank', () => {
      expect(
        parseAiProfileDisplayFields(
          { label: null, notes: '', heightCm: 170 },
          { allowClear: true },
        ),
      ).toEqual({
        set: {},
        remove: ['label', 'notes'],
      });
    });

    it('rejects non-string and over-limit values', () => {
      expect(() => parseAiProfileDisplayFields({ label: 12 })).toThrow(
        AppError,
      );
      expect(() => parseAiProfileDisplayFields({ notes: 12 })).toThrow(
        AppError,
      );
      expect(() =>
        parseAiProfileDisplayFields({
          label: 'x'.repeat(AI_PROFILE_LABEL_MAX + 1),
        }),
      ).toThrow(AppError);
      expect(() =>
        parseAiProfileDisplayFields({
          notes: 'x'.repeat(AI_PROFILE_NOTES_MAX + 1),
        }),
      ).toThrow(AppError);
    });
  });
});
