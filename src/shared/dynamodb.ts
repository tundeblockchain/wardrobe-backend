import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { Errors } from './errors';
import { nowIso } from './ids';
import { DynamoItem } from './types';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export function tableName(): string {
  const name = process.env.TABLE_NAME;
  if (!name) {
    throw Errors.internal('TABLE_NAME is not configured.');
  }
  return name;
}

/** Sparse GSI for listing GENERIC_MODEL AI profiles available to every user. */
export const GSI1_INDEX_NAME = 'GSI1';

export const keys = {
  userPk: (userId: string) => `USER#${userId}`,
  wardrobeSk: (wardrobeId: string) => `WARDROBE#${wardrobeId}`,
  wardrobePk: (wardrobeId: string) => `WARDROBE#${wardrobeId}`,
  itemSk: (itemId: string) => `ITEM#${itemId}`,
  /**
   * Per-user wish (WARDROBE-244). Lives under `USER#{uid}` so item lists,
   * wardrobe counts, outfits, and plan/item-limit counting never see it.
   * Virtual Try On addresses a wish only when the caller sends `wishId`.
   */
  wishSk: (wishId: string) => `WISH#${wishId}`,
  wishSkPrefix: 'WISH#',
  outfitSk: (outfitId: string) => `OUTFIT#${outfitId}`,
  /**
   * Date-only worn-on entry under the same wardrobe PK as the outfit
   * (WARDROBE-120). SK extends `OUTFIT#{outfitId}` so list-outfits
   * (`begins_with OUTFIT#`) still works — filter `entityType === 'OUTFIT'`.
   */
  outfitWornOnSk: (outfitId: string, wornOn: string) =>
    `OUTFIT#${outfitId}#WORN#${wornOn}`,
  outfitWornOnSkPrefix: (outfitId: string) => `OUTFIT#${outfitId}#WORN#`,
  profileSk: 'PROFILE',
  /**
   * Free-seed singleton (WARDROBE-91 / WARDROBE-159).
   * Superwall events append `ENTITLEMENT#{updatedAt}#{eventId}` instead of
   * overwriting this key. Resolve queries `begins_with ENTITLEMENT`.
   */
  entitlementSk: 'ENTITLEMENT',
  entitlementSkPrefix: 'ENTITLEMENT',
  entitlementHistorySk: (updatedAt: string, unique: string) =>
    `ENTITLEMENT#${updatedAt}#${unique}`,
  /**
   * Operator comp Premium (WARDROBE-291). Dedicated item — store webhooks
   * and lapse-at-read never overwrite or delete this SK.
   */
  entitlementCompSk: 'ENTITLEMENT#COMP',
  /**
   * Store receipt → first granted Firebase uid (WARDROBE-165).
   * Same `originalTransactionId` must not grant a later account on the
   * device. No GSI: webhook GetItem on this PK/SK.
   */
  transactionOwnerPk: (originalTransactionId: string) =>
    `TXN#${originalTransactionId}`,
  transactionOwnerSk: 'OWNER',
  /**
   * Transient DELETE /me marker (WARDROBE-154). Written after AWS data is
   * gone and removed after Firebase Auth delete succeeds.
   */
  deletionSk: 'DELETION',
  /**
   * WARDROBE-96 related-shopping cache (24h Dynamo TTL on `ttl`).
   * Item rows: `SHOPPING#{itemId}`. Wish rows (WARDROBE-302): pass
   * `WISH#{wishId}` so SK is `SHOPPING#WISH#{wishId}` and never collides
   * with an item cache row. Fingerprint mismatch or expiry is a miss.
   */
  shoppingCacheSk: (itemId: string) => `SHOPPING#${itemId}`,
  shoppingWishCacheSk: (wishId: string) => `SHOPPING#WISH#${wishId}`,
  shoppingCacheSkPrefix: 'SHOPPING#',
  /** WARDROBE-114 durable job-done inbox (30-day TTL on `ttl`). */
  eventSk: (eventId: string) => `EVENT#${eventId}`,
  eventSkPrefix: 'EVENT#',
  /** WARDROBE-114 FCM device token. */
  deviceSk: (deviceId: string) => `DEVICE#${deviceId}`,
  deviceSkPrefix: 'DEVICE#',
  /**
   * WARDROBE-126 share-link token (public GET + owner revoke).
   * Canonical row is `SHARE#{token}` / `SHARE`. Owner wipe uses sparse GSI1
   * `SHARE#USER#{uid}` / `SHARE#{token}` (does not collide with GENERIC_MODEL).
   */
  sharePk: (token: string) => `SHARE#${token}`,
  shareSk: 'SHARE',
  gsi1ShareUserPk: (userId: string) => `SHARE#USER#${userId}`,
  gsi1ShareSk: (token: string) => `SHARE#${token}`,
  gsi1ShareSkPrefix: 'SHARE#',
  aiProfileSk: (aiProfileId: string) => `AIPROFILE#${aiProfileId}`,
  /** Catalog partition for seeded GENERIC_MODEL rows (WARDROBE-45). */
  genericModelPk: () => 'AIPROFILE#GENERIC_MODEL',
  gsi1GenericTypePk: () => 'TYPE#GENERIC_MODEL',
  gsi1AiProfileSk: (aiProfileId: string) => `AIPROFILE#${aiProfileId}`,
  /**
   * WARDROBE-143 anonymous POST /support/contact rate-limit window.
   * PK stores a SHA-256 of the source IP — never the raw address.
   */
  rateLimitPk: (scope: string, hashedId: string) => `RATE#${scope}#${hashedId}`,
  rateLimitSk: (windowStart: number) => `WINDOW#${windowStart}`,
  /**
   * Processed Stripe webhook event (WARDROBE-190). Conditional create +
   * Dynamo TTL so retries are skipped and rows expire.
   */
  stripeEventPk: (eventId: string) => `STRIPE_EVENT#${eventId}`,
  stripeEventSk: 'PROCESSED',
  /**
   * Reverse mapping Stripe customer → Firebase uid (WARDROBE-190).
   * Complements `USER#{uid} / PROFILE.stripeCustomerId`.
   */
  stripeCustomerPk: (stripeCustomerId: string) =>
    `STRIPE_CUSTOMER#${stripeCustomerId}`,
  stripeCustomerSk: 'UID',
};

export async function putItem(item: DynamoItem): Promise<void> {
  await client.send(
    new PutCommand({
      TableName: tableName(),
      Item: item,
    }),
  );
}

/** Idempotent create. Returns false when the PK/SK already exists. */
export async function putItemIfNotExists(item: DynamoItem): Promise<boolean> {
  try {
    await client.send(
      new PutCommand({
        TableName: tableName(),
        Item: item,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return false;
    }
    throw error;
  }
}

export async function getItem<T extends DynamoItem>(
  pk: string,
  sk: string,
): Promise<T | undefined> {
  const result = await client.send(
    new GetCommand({
      TableName: tableName(),
      Key: { PK: pk, SK: sk },
    }),
  );
  return result.Item as T | undefined;
}

export async function queryByPk<T extends DynamoItem>(
  pk: string,
  skPrefix?: string,
): Promise<T[]> {
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const result = await client.send(
      new QueryCommand({
        TableName: tableName(),
        KeyConditionExpression: skPrefix
          ? 'PK = :pk AND begins_with(SK, :sk)'
          : 'PK = :pk',
        ExpressionAttributeValues: skPrefix
          ? { ':pk': pk, ':sk': skPrefix }
          : { ':pk': pk },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      }),
    );
    items.push(...((result.Items ?? []) as T[]));
    exclusiveStartKey = result.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey);

  return items;
}

/**
 * Full-table scan filtered by `entityType`. Operator backfills only —
 * not request-path. Paginates until Dynamo is exhausted.
 */
export async function scanByEntityType(
  entityType: string,
): Promise<DynamoItem[]> {
  const items: DynamoItem[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const result = await client.send(
      new ScanCommand({
        TableName: tableName(),
        FilterExpression: 'entityType = :entityType',
        ExpressionAttributeValues: { ':entityType': entityType },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      }),
    );
    items.push(...((result.Items ?? []) as DynamoItem[]));
    exclusiveStartKey = result.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey);

  return items;
}

export async function queryByGsi1<T extends DynamoItem>(
  gsi1pk: string,
  options?: { skPrefix?: string; sk?: string },
): Promise<T[]> {
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  const values: Record<string, unknown> = { ':pk': gsi1pk };
  let keyCondition = 'GSI1PK = :pk';

  if (options?.sk) {
    keyCondition += ' AND GSI1SK = :sk';
    values[':sk'] = options.sk;
  } else if (options?.skPrefix) {
    keyCondition += ' AND begins_with(GSI1SK, :sk)';
    values[':sk'] = options.skPrefix;
  }

  do {
    const result = await client.send(
      new QueryCommand({
        TableName: tableName(),
        IndexName: GSI1_INDEX_NAME,
        KeyConditionExpression: keyCondition,
        ExpressionAttributeValues: values,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      }),
    );
    items.push(...((result.Items ?? []) as T[]));
    exclusiveStartKey = result.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey);

  return items;
}

export async function deleteItem(pk: string, sk: string): Promise<void> {
  await client.send(
    new DeleteCommand({
      TableName: tableName(),
      Key: { PK: pk, SK: sk },
    }),
  );
}

export async function deleteMany(
  pairs: Array<{ pk: string; sk: string }>,
): Promise<void> {
  for (const { pk, sk } of pairs) {
    await deleteItem(pk, sk);
  }
}

/** DynamoDB BatchWriteItem limit. */
export const DYNAMO_BATCH_WRITE_LIMIT = 25;

const BATCH_WRITE_MAX_ATTEMPTS = 5;

/**
 * Chunked BatchWriteItem deletes with UnprocessedItems retry.
 * Used by account wipe so large catalogs stay within Lambda time.
 */
export async function deleteManyBatched(
  pairs: Array<{ pk: string; sk: string }>,
): Promise<void> {
  for (let i = 0; i < pairs.length; i += DYNAMO_BATCH_WRITE_LIMIT) {
    await deleteBatchWithRetry(pairs.slice(i, i + DYNAMO_BATCH_WRITE_LIMIT));
  }
}

async function deleteBatchWithRetry(
  pairs: Array<{ pk: string; sk: string }>,
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }

  let pending = pairs;
  for (let attempt = 1; attempt <= BATCH_WRITE_MAX_ATTEMPTS; attempt += 1) {
    const result = await client.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableName()]: pending.map(({ pk, sk }) => ({
            DeleteRequest: { Key: { PK: pk, SK: sk } },
          })),
        },
      }),
    );

    const unprocessed =
      result.UnprocessedItems?.[tableName()]?.flatMap((item) => {
        const key = item.DeleteRequest?.Key;
        if (
          !key ||
          typeof key.PK !== 'string' ||
          typeof key.SK !== 'string'
        ) {
          return [];
        }
        return [{ pk: key.PK, sk: key.SK }];
      }) ?? [];

    if (unprocessed.length === 0) {
      return;
    }

    pending = unprocessed;
  }

  throw Errors.internal(
    `DynamoDB batch delete left ${pending.length} unprocessed item(s).`,
  );
}

export function isConditionalCheckFailed(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

export function isTransactionCanceled(error: unknown): boolean {
  return error instanceof Error && error.name === 'TransactionCanceledException';
}

/**
 * Atomic put + delete for same-table moves (WARDROBE-118).
 * Clothing items are keyed by `WARDROBE#{id}` — a wardrobe change is a
 * new partition, not an in-place attribute update.
 */
export type TransactWriteOp =
  | {
      put: {
        item: DynamoItem;
        conditionExpression?: string;
      };
    }
  | {
      delete: {
        pk: string;
        sk: string;
        conditionExpression?: string;
      };
    };

export async function transactWrite(ops: TransactWriteOp[]): Promise<void> {
  if (ops.length === 0) {
    throw Errors.internal('transactWrite requires at least one operation.');
  }
  if (ops.length > 100) {
    throw Errors.internal('transactWrite supports at most 100 operations.');
  }

  await client.send(
    new TransactWriteCommand({
      TransactItems: ops.map((op) => {
        if ('put' in op) {
          return {
            Put: {
              TableName: tableName(),
              Item: op.put.item,
              ...(op.put.conditionExpression
                ? { ConditionExpression: op.put.conditionExpression }
                : {}),
            },
          };
        }
        return {
          Delete: {
            TableName: tableName(),
            Key: { PK: op.delete.pk, SK: op.delete.sk },
            ...(op.delete.conditionExpression
              ? { ConditionExpression: op.delete.conditionExpression }
              : {}),
          },
        };
      }),
    }),
  );
}

/**
 * Atomic fixed-window counter (WARDROBE-143). ADD is safe under concurrency.
 * Returns the post-increment count. Sets `ttl` once so Dynamo expires the row.
 */
export async function incrementCounter(input: {
  pk: string;
  sk: string;
  ttl: number;
  entityType: string;
}): Promise<number> {
  const now = nowIso();
  const result = await client.send(
    new UpdateCommand({
      TableName: tableName(),
      Key: { PK: input.pk, SK: input.sk },
      UpdateExpression:
        'ADD #count :one SET #ttl = if_not_exists(#ttl, :ttl), #entityType = if_not_exists(#entityType, :entityType), #createdAt = if_not_exists(#createdAt, :now), #updatedAt = :now',
      ExpressionAttributeNames: {
        '#count': 'count',
        '#ttl': 'ttl',
        '#entityType': 'entityType',
        '#createdAt': 'createdAt',
        '#updatedAt': 'updatedAt',
      },
      ExpressionAttributeValues: {
        ':one': 1,
        ':ttl': input.ttl,
        ':entityType': input.entityType,
        ':now': now,
      },
      ReturnValues: 'ALL_NEW',
    }),
  );

  const count = result.Attributes?.count;
  return typeof count === 'number' ? count : 0;
}

/**
 * Persist `stripeCustomerId` on `USER#{uid} / PROFILE` only when missing
 * (WARDROBE-189). Creates a minimal PROFILE row when the uid record does
 * not exist. Returns false on ConditionalCheckFailed so the caller can
 * re-read the stored id.
 */
export async function setStripeCustomerIdIfAbsent(
  userId: string,
  stripeCustomerId: string,
): Promise<boolean> {
  const now = nowIso();
  try {
    await client.send(
      new UpdateCommand({
        TableName: tableName(),
        Key: { PK: keys.userPk(userId), SK: keys.profileSk },
        UpdateExpression:
          'SET stripeCustomerId = :stripeCustomerId, entityType = if_not_exists(entityType, :entityType), #userId = if_not_exists(#userId, :userId), createdAt = if_not_exists(createdAt, :now), updatedAt = if_not_exists(updatedAt, :now)',
        ConditionExpression: 'attribute_not_exists(stripeCustomerId)',
        ExpressionAttributeNames: {
          '#userId': 'userId',
        },
        ExpressionAttributeValues: {
          ':stripeCustomerId': stripeCustomerId,
          ':entityType': 'PROFILE',
          ':userId': userId,
          ':now': now,
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * Persist app tracking consent on `USER#{uid} / PROFILE` (WARDROBE-252).
 * Creates a minimal PROFILE row when the uid record does not exist and
 * always refreshes `updatedAt` plus `trackingConsentUpdatedAt`.
 */
export async function setUserTrackingConsent(
  userId: string,
  trackingConsent: boolean,
): Promise<void> {
  const now = nowIso();
  await client.send(
    new UpdateCommand({
      TableName: tableName(),
      Key: { PK: keys.userPk(userId), SK: keys.profileSk },
      UpdateExpression:
        'SET trackingConsent = :trackingConsent, trackingConsentUpdatedAt = :now, updatedAt = :now, entityType = if_not_exists(entityType, :entityType), #userId = if_not_exists(#userId, :userId), createdAt = if_not_exists(createdAt, :now)',
      ExpressionAttributeNames: {
        '#userId': 'userId',
      },
      ExpressionAttributeValues: {
        ':trackingConsent': trackingConsent,
        ':now': now,
        ':entityType': 'PROFILE',
        ':userId': userId,
      },
    }),
  );
}

export async function updateAttributes(
  pk: string,
  sk: string,
  attributes: Record<string, unknown>,
  options?: {
    remove?: string[];
    conditionExpression?: string;
    extraValues?: Record<string, unknown>;
  },
): Promise<DynamoItem> {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ...(options?.extraValues ?? {}) };
  const sets: string[] = [];

  for (const [key, value] of Object.entries(attributes)) {
    names[`#${key}`] = key;
    values[`:${key}`] = value;
    sets.push(`#${key} = :${key}`);
  }

  const remove = options?.remove ?? [];
  for (const key of remove) {
    names[`#${key}`] = key;
  }

  const clauses: string[] = [];
  if (sets.length > 0) {
    clauses.push(`SET ${sets.join(', ')}`);
  }
  if (remove.length > 0) {
    clauses.push(`REMOVE ${remove.map((key) => `#${key}`).join(', ')}`);
  }
  if (clauses.length === 0) {
    throw Errors.internal('updateAttributes requires attributes to set or remove.');
  }

  const result = await client.send(
    new UpdateCommand({
      TableName: tableName(),
      Key: { PK: pk, SK: sk },
      UpdateExpression: clauses.join(' '),
      ExpressionAttributeNames: names,
      ...(Object.keys(values).length > 0
        ? { ExpressionAttributeValues: values }
        : {}),
      ConditionExpression:
        options?.conditionExpression ?? 'attribute_exists(PK)',
      ReturnValues: 'ALL_NEW',
    }),
  );

  return result.Attributes as DynamoItem;
}

export async function getOwnedWardrobe(
  userId: string,
  wardrobeId: string,
): Promise<DynamoItem> {
  const item = await getItem(keys.userPk(userId), keys.wardrobeSk(wardrobeId));
  if (!item || item.entityType !== 'WARDROBE') {
    throw Errors.wardrobeNotFound();
  }
  return item;
}

export async function listOwnedWardrobes(userId: string): Promise<DynamoItem[]> {
  const items = await queryByPk(keys.userPk(userId), 'WARDROBE#');
  return items.filter(
    (item) => item.entityType === 'WARDROBE' && item.userId === userId,
  );
}

export async function getOwnedItem(
  userId: string,
  wardrobeId: string,
  itemId: string,
): Promise<DynamoItem> {
  await getOwnedWardrobe(userId, wardrobeId);

  const item = await getItem(keys.wardrobePk(wardrobeId), keys.itemSk(itemId));
  if (
    !item ||
    item.entityType !== 'ITEM' ||
    item.userId !== userId ||
    item.wardrobeId !== wardrobeId
  ) {
    throw Errors.itemNotFound();
  }
  return item;
}

/**
 * Owner-only clothing-item lookup without a wardrobeId (WARDROBE-173).
 * Walks the caller's wardrobe partition only — never another user's.
 */
export async function getOwnedItemById(
  userId: string,
  itemId: string,
): Promise<DynamoItem> {
  const wardrobes = await listOwnedWardrobes(userId);
  for (const wardrobe of wardrobes) {
    const wardrobeId = String(wardrobe.wardrobeId ?? '');
    if (!wardrobeId) {
      continue;
    }
    const item = await getItem(keys.wardrobePk(wardrobeId), keys.itemSk(itemId));
    if (
      item &&
      item.entityType === 'ITEM' &&
      item.userId === userId &&
      item.wardrobeId === wardrobeId
    ) {
      return item;
    }
  }
  throw Errors.itemNotFound();
}

export async function getOwnedWish(
  userId: string,
  wishId: string,
): Promise<DynamoItem> {
  const item = await getItem(keys.userPk(userId), keys.wishSk(wishId));
  if (!item || item.entityType !== 'WISH' || item.userId !== userId) {
    throw Errors.wishNotFound();
  }
  return item;
}

export async function listOwnedWishes(userId: string): Promise<DynamoItem[]> {
  const items = await queryByPk(keys.userPk(userId), keys.wishSkPrefix);
  return items.filter(
    (item) => item.entityType === 'WISH' && item.userId === userId,
  );
}

export async function getOwnedOutfit(
  userId: string,
  wardrobeId: string,
  outfitId: string,
): Promise<DynamoItem> {
  await getOwnedWardrobe(userId, wardrobeId);

  const item = await getItem(keys.wardrobePk(wardrobeId), keys.outfitSk(outfitId));
  if (
    !item ||
    item.entityType !== 'OUTFIT' ||
    item.userId !== userId ||
    item.wardrobeId !== wardrobeId
  ) {
    throw Errors.outfitNotFound();
  }
  return item;
}

export function isAiProfileItem(
  item: DynamoItem | undefined,
): item is DynamoItem {
  return !!item && item.entityType === 'AIPROFILE';
}

export function isPersonalAiProfile(
  item: DynamoItem | undefined,
  userId: string,
): item is DynamoItem {
  return (
    isAiProfileItem(item) &&
    item.type === 'PERSONAL' &&
    item.userId === userId
  );
}

export function isGenericAiProfile(
  item: DynamoItem | undefined,
): item is DynamoItem {
  return isAiProfileItem(item) && item.type === 'GENERIC_MODEL';
}

export async function getOwnedPersonalAiProfile(
  userId: string,
  aiProfileId: string,
): Promise<DynamoItem> {
  const item = await getItem(keys.userPk(userId), keys.aiProfileSk(aiProfileId));
  if (!isPersonalAiProfile(item, userId)) {
    throw Errors.aiProfileNotFound();
  }
  return item;
}

export async function findGenericAiProfile(
  aiProfileId: string,
): Promise<DynamoItem | undefined> {
  const catalog = await getItem(
    keys.genericModelPk(),
    keys.aiProfileSk(aiProfileId),
  );
  if (isGenericAiProfile(catalog)) {
    return catalog;
  }

  const fromGsi = await queryByGsi1(keys.gsi1GenericTypePk(), {
    sk: keys.gsi1AiProfileSk(aiProfileId),
  });
  return fromGsi.find(isGenericAiProfile);
}

/**
 * PERSONAL: owner-only (lookup under the caller's USER#).
 * GENERIC_MODEL: any authenticated user (catalog PK, then GSI1).
 */
export async function getReadableAiProfile(
  userId: string,
  aiProfileId: string,
): Promise<DynamoItem> {
  const personal = await getItem(
    keys.userPk(userId),
    keys.aiProfileSk(aiProfileId),
  );
  if (isPersonalAiProfile(personal, userId)) {
    return personal;
  }

  const generic = await findGenericAiProfile(aiProfileId);
  if (generic) {
    return generic;
  }

  throw Errors.aiProfileNotFound();
}
