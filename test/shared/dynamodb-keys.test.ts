import {
  GSI1_INDEX_NAME,
  isConditionalCheckFailed,
  isTransactionCanceled,
  keys,
  transactWrite,
} from '../../src/shared/dynamodb';

describe('DynamoDB key design (backend.md §16–17)', () => {
  it('models user profile and wardrobe access under USER#', () => {
    expect(keys.userPk('firebase-uid-123')).toBe('USER#firebase-uid-123');
    expect(keys.profileSk).toBe('PROFILE');
    expect(keys.entitlementSk).toBe('ENTITLEMENT');
    expect(keys.entitlementSkPrefix).toBe('ENTITLEMENT');
    expect(
      keys.entitlementHistorySk('2026-10-02T00:00:00.000Z', 'evt_1'),
    ).toBe('ENTITLEMENT#2026-10-02T00:00:00.000Z#evt_1');
    expect(keys.entitlementCompSk).toBe('ENTITLEMENT#COMP');
    expect(keys.transactionOwnerPk('700002050981465')).toBe(
      'TXN#700002050981465',
    );
    expect(keys.transactionOwnerSk).toBe('OWNER');
    expect(keys.deletionSk).toBe('DELETION');
    expect(keys.shoppingCacheSk('item_xyz123')).toBe('SHOPPING#item_xyz123');
    expect(keys.shoppingWishCacheSk('wish_abc123xyz0')).toBe(
      'SHOPPING#WISH#wish_abc123xyz0',
    );
    expect(keys.shoppingCacheSk('WISH#wish_abc123xyz0')).toBe(
      'SHOPPING#WISH#wish_abc123xyz0',
    );
    expect(keys.shoppingCacheSkPrefix).toBe('SHOPPING#');
    expect(keys.eventSk('evt_item_item_xyz_READY')).toBe(
      'EVENT#evt_item_item_xyz_READY',
    );
    expect(keys.eventSkPrefix).toBe('EVENT#');
    expect(keys.deviceSk('dev_abc')).toBe('DEVICE#dev_abc');
    expect(keys.deviceSkPrefix).toBe('DEVICE#');
    expect(keys.sharePk('shr_abc')).toBe('SHARE#shr_abc');
    expect(keys.shareSk).toBe('SHARE');
    expect(keys.gsi1ShareUserPk('firebase-uid-123')).toBe(
      'SHARE#USER#firebase-uid-123',
    );
    expect(keys.gsi1ShareSk('shr_abc')).toBe('SHARE#shr_abc');
    expect(keys.gsi1ShareSkPrefix).toBe('SHARE#');
    expect(keys.rateLimitPk('SUPPORT_CONTACT', 'abc123')).toBe(
      'RATE#SUPPORT_CONTACT#abc123',
    );
    expect(keys.rateLimitSk(1_700_000_000)).toBe('WINDOW#1700000000');
    expect(keys.stripeEventPk('evt_1')).toBe('STRIPE_EVENT#evt_1');
    expect(keys.stripeEventSk).toBe('PROCESSED');
    expect(keys.stripeCustomerPk('cus_123')).toBe('STRIPE_CUSTOMER#cus_123');
    expect(keys.stripeCustomerSk).toBe('UID');
    expect(keys.wardrobeSk('wd_abc123')).toBe('WARDROBE#wd_abc123');
    expect(keys.wishSk('wish_abc123xyz0')).toBe('WISH#wish_abc123xyz0');
    expect(keys.wishSkPrefix).toBe('WISH#');
  });

  it('models item and outfit access under WARDROBE#', () => {
    expect(keys.wardrobePk('wd_abc123')).toBe('WARDROBE#wd_abc123');
    expect(keys.itemSk('item_xyz123')).toBe('ITEM#item_xyz123');
    expect(keys.outfitSk('outfit_123')).toBe('OUTFIT#outfit_123');
    expect(keys.outfitWornOnSk('outfit_123', '2026-09-18')).toBe(
      'OUTFIT#outfit_123#WORN#2026-09-18',
    );
    expect(keys.outfitWornOnSkPrefix('outfit_123')).toBe(
      'OUTFIT#outfit_123#WORN#',
    );
  });

  it('requires at least one transactWrite operation (WARDROBE-118 move)', async () => {
    await expect(transactWrite([])).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
  });

  it('models PERSONAL AI profiles under USER# and GENERIC_MODEL on GSI1', () => {
    expect(keys.aiProfileSk('profile_123')).toBe('AIPROFILE#profile_123');
    expect(keys.genericModelPk()).toBe('AIPROFILE#GENERIC_MODEL');
    expect(keys.gsi1GenericTypePk()).toBe('TYPE#GENERIC_MODEL');
    expect(keys.gsi1AiProfileSk('profile_123')).toBe('AIPROFILE#profile_123');
    expect(GSI1_INDEX_NAME).toBe('GSI1');
  });
});

describe('isConditionalCheckFailed', () => {
  it('detects DynamoDB conditional check failures', () => {
    const error = new Error('The conditional request failed');
    error.name = 'ConditionalCheckFailedException';
    expect(isConditionalCheckFailed(error)).toBe(true);
    expect(isConditionalCheckFailed(new Error('boom'))).toBe(false);
    expect(isConditionalCheckFailed('nope')).toBe(false);
  });
});

describe('isTransactionCanceled', () => {
  it('detects DynamoDB transaction cancellations', () => {
    const error = new Error('Transaction cancelled');
    error.name = 'TransactionCanceledException';
    expect(isTransactionCanceled(error)).toBe(true);
    expect(isTransactionCanceled(new Error('boom'))).toBe(false);
    expect(isTransactionCanceled('nope')).toBe(false);
  });
});
