import {
  applySuperwallEvent,
  compEntitlement,
  defaultGrantExpiresAt,
  effectiveEntitlement,
  featuresForTier,
  selectEffectiveEntitlement,
  StoredEntitlement,
  toEntitlementDto,
} from '../../src/shared/entitlements';
import { EntitlementStore } from '../../src/shared/types';

/**
 * WARDROBE-295: Superwall is the App Store / Play entitlement path
 * (no App Store Server Notifications, Play RTDN, or expiry job).
 * Read-time lapse is `effectiveEntitlement`.
 */
const STORES: Array<{
  label: string;
  store: EntitlementStore;
  source: 'ios' | 'android';
}> = [
  { label: 'App Store', store: 'APP_STORE', source: 'ios' },
  { label: 'Play', store: 'PLAY_STORE', source: 'android' },
];

const UID = 'uid';
const PRODUCT_ID = 'premium_monthly';
const TRIAL_START = '2026-12-01T00:00:00.000Z';
const TRIAL_END = '2026-12-08T00:00:00.000Z';
const PAID_END = '2027-01-08T00:00:00.000Z';
const DURING_TRIAL_MS = Date.parse('2026-12-04T12:00:00.000Z');
const AFTER_TRIAL_MS = Date.parse('2026-12-08T00:00:01.000Z');
const DURING_PAID_MS = Date.parse('2026-12-20T00:00:00.000Z');
const TRIAL_END_MS = Date.parse(TRIAL_END);
const PAID_END_MS = Date.parse(PAID_END);

function startTrial(
  store: EntitlementStore,
  overrides: {
    eventId?: string;
    nowIso?: string;
    expirationAtMs?: number;
  } = {},
): StoredEntitlement {
  return applySuperwallEvent({
    userId: UID,
    eventName: 'initial_purchase',
    productId: PRODUCT_ID,
    productTiers: {},
    store,
    expirationAtMs: overrides.expirationAtMs ?? TRIAL_END_MS,
    originalTransactionId: 'txn_intro',
    eventId: overrides.eventId ?? 'evt_trial',
    nowIso: overrides.nowIso ?? TRIAL_START,
  }).stored;
}

function convertTrial(
  existing: StoredEntitlement,
  expirationAtMs: number | 'omit' = PAID_END_MS,
): StoredEntitlement {
  return applySuperwallEvent({
    existing,
    userId: UID,
    eventName: 'renewal',
    productId: PRODUCT_ID,
    productTiers: {},
    store: existing.store,
    expirationAtMs: expirationAtMs === 'omit' ? undefined : expirationAtMs,
    eventId: 'evt_convert',
    nowIso: TRIAL_END,
  }).stored;
}

describe('intro-offer / free trial entitlements (WARDROBE-295)', () => {
  describe.each(STORES)('$label', ({ store, source }) => {
    it('grants PREMIUM at trial start with expiresAt at the trial end', () => {
      const trial = startTrial(store);

      expect(trial.tier).toBe('PREMIUM');
      expect(trial.status).toBe('ACTIVE');
      expect(trial.store).toBe(store);
      expect(trial.source).toBe(source);
      expect(trial.expiresAt).toBe(TRIAL_END);

      const live = effectiveEntitlement(trial, DURING_TRIAL_MS);
      expect(live.tier).toBe('PREMIUM');
      expect(live.status).toBe('ACTIVE');
      expect(live.expiresAt).toBe(TRIAL_END);

      const dto = toEntitlementDto(live, { wardrobes: 0, items: 0, outfits: 0 });
      expect(dto.tier).toBe('PREMIUM');
      expect(dto.features).toEqual(featuresForTier('PREMIUM'));
      expect(dto.limits).toBeNull();
      expect(dto.expiresAt).toBe(TRIAL_END);
      expect(dto.store).toBe(store);
      expect(dto.paidTier).toEqual({
        tier: 'premium',
        source,
        expiresAt: TRIAL_END,
      });
    });

    it('keeps PREMIUM on trial conversion and moves expiresAt to the paid period end', () => {
      const converted = convertTrial(startTrial(store));

      expect(converted.tier).toBe('PREMIUM');
      expect(converted.status).toBe('ACTIVE');
      expect(converted.expiresAt).toBe(PAID_END);
      expect(converted.expiresAt).not.toBe(TRIAL_END);

      const live = effectiveEntitlement(converted, DURING_PAID_MS);
      expect(live.tier).toBe('PREMIUM');
      expect(live.expiresAt).toBe(PAID_END);
      expect(toEntitlementDto(live, { wardrobes: 0, items: 0, outfits: 0 }).paidTier).toEqual({
        tier: 'premium',
        source,
        expiresAt: PAID_END,
      });
    });

    it('does not keep a stale trial expiresAt when conversion omits expirationAt', () => {
      const converted = convertTrial(startTrial(store), 'omit');

      expect(converted.tier).toBe('PREMIUM');
      expect(converted.status).toBe('ACTIVE');
      expect(converted.expiresAt).toBe(defaultGrantExpiresAt('MONTHLY', TRIAL_END));
      expect(converted.expiresAt).not.toBe(TRIAL_END);
    });

    it('keeps PREMIUM after cancel-at-period-end until the real trial end', () => {
      const canceled = applySuperwallEvent({
        existing: startTrial(store),
        userId: UID,
        eventName: 'cancellation',
        productId: PRODUCT_ID,
        productTiers: {},
        store,
        expirationAtMs: TRIAL_END_MS,
        eventId: 'evt_cancel',
        nowIso: '2026-12-03T00:00:00.000Z',
      }).stored;

      expect(canceled.tier).toBe('PREMIUM');
      expect(canceled.status).toBe('CANCELED');
      expect(canceled.expiresAt).toBe(TRIAL_END);

      const stillLive = effectiveEntitlement(canceled, DURING_TRIAL_MS);
      expect(stillLive.tier).toBe('PREMIUM');
      expect(stillLive.status).toBe('CANCELED');
      expect(stillLive.expiresAt).toBe(TRIAL_END);

      const dto = toEntitlementDto(stillLive, {
        wardrobes: 0,
        items: 0,
        outfits: 0,
      });
      expect(dto.tier).toBe('PREMIUM');
      expect(dto.features).toEqual(featuresForTier('PREMIUM'));
      expect(dto.expiresAt).toBe(TRIAL_END);
      expect(dto.paidTier).toEqual({
        tier: 'premium',
        source,
        expiresAt: TRIAL_END,
      });

      const lapsed = effectiveEntitlement(canceled, AFTER_TRIAL_MS);
      expect(lapsed.tier).toBe('FREE');
      expect(lapsed.status).toBe('EXPIRED');
      expect(lapsed.expiresAt).toBe(TRIAL_END);
    });

    it('inherits the trial end when cancellation omits expirationAt (auto-renew off)', () => {
      const canceled = applySuperwallEvent({
        existing: startTrial(store),
        userId: UID,
        eventName: 'cancellation',
        productTiers: {},
        store,
        eventId: 'evt_cancel_inherit',
        nowIso: '2026-12-03T00:00:00.000Z',
      }).stored;

      expect(canceled.tier).toBe('PREMIUM');
      expect(canceled.status).toBe('CANCELED');
      expect(canceled.expiresAt).toBe(TRIAL_END);
      expect(effectiveEntitlement(canceled, DURING_TRIAL_MS).tier).toBe('PREMIUM');
      expect(effectiveEntitlement(canceled, AFTER_TRIAL_MS).tier).toBe('FREE');
    });

    it('drops to Free on Superwall expiration without conversion', () => {
      const expired = applySuperwallEvent({
        existing: startTrial(store),
        userId: UID,
        eventName: 'expiration',
        productTiers: {},
        store,
        expirationAtMs: TRIAL_END_MS,
        eventId: 'evt_expire',
        nowIso: TRIAL_END,
      }).stored;

      expect(expired.tier).toBe('FREE');
      expect(expired.status).toBe('EXPIRED');
      expect(expired.expiresAt).toBe(TRIAL_END);

      const live = effectiveEntitlement(expired, AFTER_TRIAL_MS);
      expect(live.tier).toBe('FREE');
      const dto = toEntitlementDto(live, { wardrobes: 0, items: 0, outfits: 0 });
      expect(dto.tier).toBe('FREE');
      expect(dto.features).toEqual(featuresForTier('FREE'));
      expect(dto.paidTier).toBeNull();
    });

    it('lapses an unconverted trial at read time with no expiry job', () => {
      const trial = startTrial(store);
      const lapsed = effectiveEntitlement(trial, AFTER_TRIAL_MS);
      expect(lapsed.tier).toBe('FREE');
      expect(lapsed.status).toBe('EXPIRED');
      expect(lapsed.expiresAt).toBe(TRIAL_END);
    });
  });

  it('treats a free intro offer the same as a trial (PREMIUM until intro end)', () => {
    for (const { store, source } of STORES) {
      const intro = startTrial(store, { eventId: 'evt_intro' });
      expect(intro.tier).toBe('PREMIUM');
      expect(intro.store).toBe(store);
      expect(intro.source).toBe(source);
      expect(intro.expiresAt).toBe(TRIAL_END);
    }
  });

  it('lets a COMP row win over an active App Store or Play trial (WARDROBE-291)', () => {
    const comp = compEntitlement(UID, '2026-11-01T00:00:00.000Z');
    for (const { store } of STORES) {
      const trial = startTrial(store, { eventId: `evt_trial_${store}` });
      const resolved = selectEffectiveEntitlement(
        [comp, trial],
        DURING_TRIAL_MS,
        UID,
      );
      expect(resolved.tier).toBe('PREMIUM');
      expect(resolved.store).toBe('COMP');
      expect(resolved.source).toBe('comp');
      expect(resolved.expiresAt).toBeUndefined();
    }
  });
});
