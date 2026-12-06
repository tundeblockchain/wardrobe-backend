import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { handleSuperwallWebhook } from '../../src/functions/entitlements-webhook/handler';
import { keys } from '../../src/shared/dynamodb';
import {
  deriveSuperwallAppUserId,
  resolveEntitlement,
  StoredEntitlement,
} from '../../src/shared/entitlements';
import { EntitlementStore } from '../../src/shared/types';
import { signSvixWebhook } from '../../src/shared/svix';

const mockQueryByPk = jest.fn();
const mockPutItem = jest.fn();
const mockPutItemIfNotExists = jest.fn();
const mockGetItem = jest.fn();
const mockDeleteItem = jest.fn();

jest.mock('../../src/shared/dynamodb', () => {
  const actual = jest.requireActual('../../src/shared/dynamodb') as typeof import('../../src/shared/dynamodb');
  return {
    ...actual,
    queryByPk: (...args: unknown[]) => mockQueryByPk(...args),
    putItem: (...args: unknown[]) => mockPutItem(...args),
    putItemIfNotExists: (...args: unknown[]) => mockPutItemIfNotExists(...args),
    getItem: (...args: unknown[]) => mockGetItem(...args),
    deleteItem: (...args: unknown[]) => mockDeleteItem(...args),
  };
});

const SECRET = `whsec_${Buffer.from('unit-test-superwall-secret').toString('base64')}`;
const TIMESTAMP = '1710000000';
const SVIX_ID = 'msg_intro_trial_1';
const UID = 'firebase-uid-owner';
const PRODUCT_ID = 'premium_monthly';
const TRIAL_END = '2026-12-08T00:00:00.000Z';
const PAID_END = '2027-01-08T00:00:00.000Z';
const TRIAL_END_MS = Date.parse(TRIAL_END);
const PAID_END_MS = Date.parse(PAID_END);
const DURING_TRIAL_MS = Date.parse('2026-12-04T12:00:00.000Z');
const AFTER_TRIAL_MS = Date.parse('2026-12-08T00:00:01.000Z');

const STORES: Array<{
  label: string;
  store: EntitlementStore;
  source: 'ios' | 'android';
}> = [
  { label: 'App Store', store: 'APP_STORE', source: 'ios' },
  { label: 'Play', store: 'PLAY_STORE', source: 'android' },
];

function asResult(
  result: Awaited<ReturnType<typeof handleSuperwallWebhook>>,
): APIGatewayProxyStructuredResultV2 {
  if (typeof result === 'string') {
    throw new Error('expected a structured API Gateway result');
  }
  return result;
}

function bodyOf(result: APIGatewayProxyStructuredResultV2): unknown {
  return result.body ? JSON.parse(result.body) : undefined;
}

function webhookEvent(payload: string): APIGatewayProxyEventV2 {
  const signature = signSvixWebhook({
    payload,
    id: SVIX_ID,
    timestamp: TIMESTAMP,
    webhookSecret: SECRET,
  });
  return {
    version: '2.0',
    routeKey: 'POST /webhooks/superwall',
    rawPath: '/webhooks/superwall',
    rawQueryString: '',
    headers: {
      'svix-id': SVIX_ID,
      'svix-timestamp': TIMESTAMP,
      'svix-signature': signature,
    },
    body: payload,
    isBase64Encoded: false,
    requestContext: {
      accountId: '123',
      apiId: 'api',
      domainName: 'example.com',
      domainPrefix: 'example',
      http: {
        method: 'POST',
        path: '/webhooks/superwall',
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'svix',
      },
      requestId: 'req-intro-trial',
      routeKey: 'POST /webhooks/superwall',
      stage: '$default',
      time: 'now',
      timeEpoch: 0,
    },
  } as unknown as APIGatewayProxyEventV2;
}

function payload(options: {
  id: string;
  name: string;
  store: EntitlementStore;
  expirationAt?: number | null;
  periodType?: string;
  isTrialConversion?: boolean;
  price?: number;
}): string {
  return JSON.stringify({
    object: 'event',
    type: options.name,
    data: {
      id: options.id,
      name: options.name,
      productId: PRODUCT_ID,
      originalAppUserId: deriveSuperwallAppUserId(UID),
      userAttributes: { firebaseUid: UID },
      store: options.store,
      originalTransactionId: 'txn_intro',
      transactionId: options.id,
      periodType: options.periodType ?? 'TRIAL',
      isTrialConversion: options.isTrialConversion ?? false,
      price: options.price ?? 0,
      priceInPurchasedCurrency: options.price ?? 0,
      expirationAt:
        options.expirationAt === undefined ? TRIAL_END_MS : options.expirationAt,
      purchasedAt: Date.parse('2026-12-01T00:00:00.000Z'),
    },
  });
}

function superwallDeps(save: (stored: StoredEntitlement) => Promise<void>) {
  return {
    loadConfig: async () => ({
      webhookSecret: SECRET,
      productTiers: {},
    }),
    save,
    loadTrackingConsent: async () => false,
    nowSeconds: Number(TIMESTAMP),
  };
}

describe('Superwall intro-offer trial webhooks (WARDROBE-295)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQueryByPk.mockResolvedValue([]);
    mockPutItemIfNotExists.mockResolvedValue(true);
    mockGetItem.mockResolvedValue(undefined);
  });

  describe.each(STORES)('$label', ({ store, source }) => {
    it('grants PREMIUM on a free trial initial_purchase', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const result = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: 'evt_trial',
              name: 'initial_purchase',
              store,
              periodType: 'TRIAL',
              price: 0,
            }),
          ),
          superwallDeps(save),
        ),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual({
        status: 'applied',
        eventName: 'initial_purchase',
        tier: 'PREMIUM',
      });
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: UID,
          tier: 'PREMIUM',
          status: 'ACTIVE',
          store,
          source,
          expiresAt: TRIAL_END,
          productId: PRODUCT_ID,
        }),
      );
    });

    it('grants PREMIUM on a free intro-offer initial_purchase', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const result = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: 'evt_intro',
              name: 'initial_purchase',
              store,
              periodType: 'INTRO',
              price: 0,
            }),
          ),
          superwallDeps(save),
        ),
      );

      expect(bodyOf(result)).toEqual(
        expect.objectContaining({
          status: 'applied',
          eventName: 'initial_purchase',
          tier: 'PREMIUM',
        }),
      );
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          tier: 'PREMIUM',
          status: 'ACTIVE',
          store,
          expiresAt: TRIAL_END,
        }),
      );
    });

    it('moves expiresAt to the paid period end on trial conversion', async () => {
      const rows: StoredEntitlement[] = [];
      const save = jest.fn(async (stored: StoredEntitlement) => {
        rows.push(stored);
      });
      const deps = {
        ...superwallDeps(save),
        loadStored: async () => rows[rows.length - 1],
      };

      await handleSuperwallWebhook(
        webhookEvent(
          payload({
            id: 'evt_trial',
            name: 'initial_purchase',
            store,
            periodType: 'TRIAL',
            price: 0,
          }),
        ),
        deps,
      );
      const converted = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: 'evt_convert',
              name: 'renewal',
              store,
              periodType: 'NORMAL',
              isTrialConversion: true,
              price: 9.99,
              expirationAt: PAID_END_MS,
            }),
          ),
          deps,
        ),
      );

      expect(bodyOf(converted)).toEqual({
        status: 'applied',
        eventName: 'renewal',
        tier: 'PREMIUM',
      });
      expect(rows[0].expiresAt).toBe(TRIAL_END);
      expect(rows[1]).toEqual(
        expect.objectContaining({
          tier: 'PREMIUM',
          status: 'ACTIVE',
          store,
          source,
          expiresAt: PAID_END,
        }),
      );
      expect(rows[1].expiresAt).not.toBe(TRIAL_END);
    });

    it('keeps PREMIUM and the trial end after cancel-at-period-end', async () => {
      const rows: StoredEntitlement[] = [];
      const save = jest.fn(async (stored: StoredEntitlement) => {
        rows.push(stored);
      });
      const deps = {
        ...superwallDeps(save),
        loadStored: async () => rows[rows.length - 1],
      };

      await handleSuperwallWebhook(
        webhookEvent(
          payload({
            id: 'evt_trial',
            name: 'initial_purchase',
            store,
            periodType: 'TRIAL',
            price: 0,
          }),
        ),
        deps,
      );
      const canceled = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: 'evt_cancel',
              name: 'cancellation',
              store,
              periodType: 'TRIAL',
              expirationAt: TRIAL_END_MS,
            }),
          ),
          deps,
        ),
      );

      expect(bodyOf(canceled)).toEqual({
        status: 'applied',
        eventName: 'cancellation',
        tier: 'PREMIUM',
      });
      expect(rows[1]).toEqual(
        expect.objectContaining({
          tier: 'PREMIUM',
          status: 'CANCELED',
          expiresAt: TRIAL_END,
        }),
      );
    });

    it('inherits the trial end when cancellation omits expirationAt', async () => {
      const rows: StoredEntitlement[] = [];
      const save = jest.fn(async (stored: StoredEntitlement) => {
        rows.push(stored);
      });
      const deps = {
        ...superwallDeps(save),
        loadStored: async () => rows[rows.length - 1],
      };

      await handleSuperwallWebhook(
        webhookEvent(
          payload({
            id: 'evt_trial',
            name: 'initial_purchase',
            store,
            periodType: 'TRIAL',
            price: 0,
          }),
        ),
        deps,
      );
      await handleSuperwallWebhook(
        webhookEvent(
          payload({
            id: 'evt_cancel_inherit',
            name: 'cancellation',
            store,
            periodType: 'TRIAL',
            expirationAt: null,
          }),
        ),
        deps,
      );

      expect(rows[1]).toEqual(
        expect.objectContaining({
          tier: 'PREMIUM',
          status: 'CANCELED',
          expiresAt: TRIAL_END,
        }),
      );
    });

    it('drops to Free on Superwall expiration without conversion', async () => {
      const rows: StoredEntitlement[] = [];
      const save = jest.fn(async (stored: StoredEntitlement) => {
        rows.push(stored);
      });
      const deps = {
        ...superwallDeps(save),
        loadStored: async () => rows[rows.length - 1],
      };

      await handleSuperwallWebhook(
        webhookEvent(
          payload({
            id: 'evt_trial',
            name: 'initial_purchase',
            store,
            periodType: 'TRIAL',
            price: 0,
          }),
        ),
        deps,
      );
      const expired = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: 'evt_expire',
              name: 'expiration',
              store,
              periodType: 'TRIAL',
              expirationAt: TRIAL_END_MS,
            }),
          ),
          deps,
        ),
      );

      expect(bodyOf(expired)).toEqual({
        status: 'applied',
        eventName: 'expiration',
        tier: 'FREE',
      });
      expect(rows[1]).toEqual(
        expect.objectContaining({
          tier: 'FREE',
          status: 'EXPIRED',
          expiresAt: TRIAL_END,
        }),
      );
    });
  });
});

describe('COMP wins over Superwall intro trials (WARDROBE-291 / WARDROBE-295)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPutItem.mockResolvedValue(undefined);
    mockPutItemIfNotExists.mockResolvedValue(true);
    mockGetItem.mockResolvedValue(undefined);
    mockDeleteItem.mockResolvedValue(undefined);
  });

  function compRow() {
    return {
      PK: `USER#${UID}`,
      SK: keys.entitlementCompSk,
      entityType: 'ENTITLEMENT',
      userId: UID,
      tier: 'PREMIUM',
      status: 'ACTIVE',
      store: 'COMP',
      source: 'comp',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    };
  }

  it.each(STORES)(
    '$label trial start does not overwrite COMP; GET /me stays comp Premium',
    async ({ store, source }) => {
      mockQueryByPk.mockResolvedValue([compRow()]);

      const result = asResult(
        await handleSuperwallWebhook(
          webhookEvent(
            payload({
              id: `evt_trial_${store}`,
              name: 'initial_purchase',
              store,
              periodType: 'TRIAL',
              price: 0,
            }),
          ),
          {
            loadConfig: async () => ({
              webhookSecret: SECRET,
              productTiers: {},
            }),
            loadTrackingConsent: async () => false,
            nowSeconds: Number(TIMESTAMP),
          },
        ),
      );

      expect(result.statusCode).toBe(200);
      expect(bodyOf(result)).toEqual(
        expect.objectContaining({
          status: 'applied',
          eventName: 'initial_purchase',
          tier: 'PREMIUM',
        }),
      );
      expect(mockPutItem).toHaveBeenCalledWith(
        expect.objectContaining({
          store,
          source,
          tier: 'PREMIUM',
          expiresAt: TRIAL_END,
        }),
      );
      for (const call of mockPutItem.mock.calls) {
        expect(call[0].SK).not.toBe(keys.entitlementCompSk);
        expect(call[0].store).not.toBe('COMP');
      }

      mockQueryByPk.mockResolvedValue([
        compRow(),
        {
          PK: `USER#${UID}`,
          SK: `ENTITLEMENT#${TRIAL_END}#evt_trial_${store}`,
          entityType: 'ENTITLEMENT',
          userId: UID,
          tier: 'PREMIUM',
          status: 'ACTIVE',
          store,
          source,
          expiresAt: TRIAL_END,
          lastEventId: `evt_trial_${store}`,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ]);

      const resolved = await resolveEntitlement(UID, DURING_TRIAL_MS);
      expect(resolved.tier).toBe('PREMIUM');
      expect(resolved.store).toBe('COMP');
      expect(resolved.source).toBe('comp');
      expect(resolved.expiresAt).toBeUndefined();
    },
  );

  it.each(STORES)(
    '$label trial expiry at read time does not drop COMP',
    async ({ store, source }) => {
      mockQueryByPk.mockResolvedValue([
        compRow(),
        {
          PK: `USER#${UID}`,
          SK: 'ENTITLEMENT#2026-12-01T00:00:00.000Z#evt_trial',
          entityType: 'ENTITLEMENT',
          userId: UID,
          tier: 'PREMIUM',
          status: 'CANCELED',
          store,
          source,
          expiresAt: TRIAL_END,
          lastEventId: 'evt_trial',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-03T00:00:00.000Z',
        },
      ]);

      const resolved = await resolveEntitlement(UID, AFTER_TRIAL_MS);
      expect(resolved.tier).toBe('PREMIUM');
      expect(resolved.source).toBe('comp');
      expect(mockPutItem).not.toHaveBeenCalled();
      expect(mockDeleteItem).not.toHaveBeenCalled();
    },
  );
});
