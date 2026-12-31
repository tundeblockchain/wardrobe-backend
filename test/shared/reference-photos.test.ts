import {
  droppedPhotoKeys,
  photoObjectKeysToDelete,
  referencePhotoAttributeUpdates,
  referencePhotoCacheKey,
  sameReferencePhotoKeys,
  storedReferencePhotoKeys,
  tryOnPhotoCacheKey,
} from '../../src/shared/reference-photos';
import { DynamoItem } from '../../src/shared/types';

function item(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: 'WARDROBE#wd_1',
    SK: 'ITEM#item_1',
    entityType: 'ITEM',
    userId: 'uid',
    wardrobeId: 'wd_1',
    itemId: 'item_1',
    name: 'Tee',
    category: 'TOP',
    originalKey: 'users/uid/uploads/front.jpg',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
    ...overrides,
  };
}

describe('reference photos (WARDROBE-306)', () => {
  it('treats a legacy originalKey-only row as a single cover', () => {
    expect(storedReferencePhotoKeys(item())).toEqual([
      'users/uid/uploads/front.jpg',
    ]);
  });

  it('uses stored imageKeys in order when present', () => {
    expect(
      storedReferencePhotoKeys(
        item({
          imageKeys: [
            'users/uid/uploads/front.jpg',
            'users/uid/uploads/back.jpg',
            'users/uid/uploads/detail.jpg',
          ],
        }),
      ),
    ).toEqual([
      'users/uid/uploads/front.jpg',
      'users/uid/uploads/back.jpg',
      'users/uid/uploads/detail.jpg',
    ]);
  });

  it('changes the cache key when photo order changes', () => {
    const front = 'users/uid/uploads/front.jpg';
    const back = 'users/uid/uploads/back.jpg';
    const coverFirst = referencePhotoCacheKey(
      item({ originalKey: front, imageKeys: [front, back] }),
    );
    const backFirst = referencePhotoCacheKey(
      item({ originalKey: back, imageKeys: [back, front] }),
    );
    expect(coverFirst).not.toBe(backFirst);

    const tryOnCoverFirst = tryOnPhotoCacheKey([
      { objectKey: front, extraObjectKeys: [back] },
    ]);
    const tryOnBackFirst = tryOnPhotoCacheKey([
      { objectKey: back, extraObjectKeys: [front] },
    ]);
    expect(tryOnCoverFirst).not.toBe(tryOnBackFirst);
  });

  it('keys outfit try-on cache on covers only (WARDROBE-307)', () => {
    const front = 'users/uid/uploads/front.jpg';
    const back = 'users/uid/uploads/back.jpg';
    const detail = 'users/uid/uploads/detail.jpg';
    const coverWithExtras = tryOnPhotoCacheKey(
      [{ objectKey: front, extraObjectKeys: [back, detail] }],
      'cover',
    );
    const extrasReordered = tryOnPhotoCacheKey(
      [{ objectKey: front, extraObjectKeys: [detail, back] }],
      'cover',
    );
    const coverChanged = tryOnPhotoCacheKey(
      [{ objectKey: back, extraObjectKeys: [front, detail] }],
      'cover',
    );

    expect(coverWithExtras).toBe(front);
    expect(extrasReordered).toBe(front);
    expect(coverWithExtras).toBe(extrasReordered);
    expect(coverChanged).toBe(back);
    expect(coverChanged).not.toBe(coverWithExtras);

    const itemAndWishFullList = tryOnPhotoCacheKey([
      { objectKey: front, extraObjectKeys: [back, detail] },
    ]);
    const itemAndWishReordered = tryOnPhotoCacheKey([
      { objectKey: front, extraObjectKeys: [detail, back] },
    ]);
    expect(itemAndWishFullList).toBe(`${front}\n${back}\n${detail}`);
    expect(itemAndWishReordered).toBe(`${front}\n${detail}\n${back}`);
    expect(itemAndWishFullList).not.toBe(itemAndWishReordered);
    expect(itemAndWishFullList).not.toBe(coverWithExtras);
  });

  it('does not delete keys that are still in use', () => {
    expect(
      droppedPhotoKeys(
        ['users/uid/uploads/a.jpg', 'users/uid/uploads/b.jpg', 'users/uid/uploads/c.jpg'],
        ['users/uid/uploads/c.jpg', 'users/uid/uploads/a.jpg'],
      ),
    ).toEqual(['users/uid/uploads/b.jpg']);
  });

  it('omits imageKeys when persisting a single cover', () => {
    expect(referencePhotoAttributeUpdates(['users/uid/uploads/front.jpg'])).toEqual({
      updates: { originalKey: 'users/uid/uploads/front.jpg' },
      remove: ['imageKeys'],
    });
  });

  it('stores the full ordered list when there are extras', () => {
    const keys = [
      'users/uid/uploads/front.jpg',
      'users/uid/uploads/back.jpg',
    ];
    expect(referencePhotoAttributeUpdates(keys)).toEqual({
      updates: { originalKey: keys[0], imageKeys: keys },
      remove: [],
    });
  });

  it('includes original, extras, and processed keys on delete', () => {
    expect(
      photoObjectKeysToDelete(
        item({
          originalKey: 'users/uid/uploads/front.jpg',
          processedKey: 'users/uid/items/item_1/processed.png',
          imageKeys: [
            'users/uid/uploads/front.jpg',
            'users/uid/uploads/back.jpg',
          ],
        }),
      ),
    ).toEqual([
      'users/uid/uploads/front.jpg',
      'users/uid/uploads/back.jpg',
      'users/uid/items/item_1/processed.png',
    ]);
  });

  it('detects an unchanged ordered key list', () => {
    const keys = ['users/uid/uploads/a.jpg', 'users/uid/uploads/b.jpg'];
    expect(sameReferencePhotoKeys(keys, [...keys])).toBe(true);
    expect(sameReferencePhotoKeys(keys, [keys[1], keys[0]])).toBe(false);
  });
});
