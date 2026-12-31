import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ClothingItem, DynamoItem } from '../../src/shared/types';

const mockSend = jest.fn();
const mockSqsSend = jest.fn();
const mockGetSignedUrl = jest.fn();
const mockDeleteObjectBestEffort = jest.fn();
const mockS3Send = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: jest.fn(() => ({ send: mockSend })),
  },
  PutCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Put',
    input,
  })),
  GetCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Get',
    input,
  })),
  QueryCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Query',
    input,
  })),
  UpdateCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Update',
    input,
  })),
  DeleteCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'Delete',
    input,
  })),
}));

jest.mock('@aws-sdk/client-sqs', () => ({
  SQSClient: jest.fn(() => ({ send: mockSqsSend })),
  SendMessageCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'SendMessage',
    input,
  })),
}));

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: mockS3Send })),
  GetObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'GetObject',
    input,
  })),
  PutObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'HeadObject',
    input,
  })),
  ListObjectsV2Command: jest.fn(),
  DeleteObjectsCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
  CopyObjectCommand: jest.fn(),
}));

jest.mock('../../src/shared/s3', () => {
  const actual = jest.requireActual('../../src/shared/s3') as typeof import('../../src/shared/s3');
  return {
    ...actual,
    deleteObjectBestEffort: (...args: unknown[]) => mockDeleteObjectBestEffort(...args),
  };
});

import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { handler } from '../../src/functions/items/handler';
import {
  dynamoEntitlement,
  entitlementReadResult,
  isEntitlementGet,
} from '../helpers/entitlements';

const OWNER_ID = 'firebase-uid-owner';
const OTHER_ID = 'firebase-uid-other';
const WARDROBE_ID = 'wd_abc123xyz0';
const ITEM_ID = 'item_xyz123abcd';
const COVER_KEY = `users/${OWNER_ID}/uploads/front.jpg`;
const BACK_KEY = `users/${OWNER_ID}/uploads/back.jpg`;
const DETAIL_KEY = `users/${OWNER_ID}/uploads/detail.jpg`;
const NEW_COVER_KEY = `users/${OWNER_ID}/uploads/new-front.jpg`;
const PROCESSED_KEY = `users/${OWNER_ID}/items/${ITEM_ID}/processed.png`;
const PROCESSING_QUEUE_URL =
  'https://sqs.eu-west-1.amazonaws.com/123456789012/wardrobe-item-processing-test';

interface Command {
  _op: 'Put' | 'Get' | 'Query' | 'Update' | 'Delete';
  input: {
    TableName?: string;
    Item?: DynamoItem;
    Key?: { PK: string; SK: string };
    UpdateExpression?: string;
    ExpressionAttributeValues?: Record<string, unknown>;
    ExpressionAttributeNames?: Record<string, string>;
  };
}

function asResult(
  result: Awaited<ReturnType<typeof handler>>,
): APIGatewayProxyStructuredResultV2 {
  if (typeof result === 'string') {
    throw new Error('expected a structured API Gateway result');
  }
  return result;
}

function bodyOf(result: APIGatewayProxyStructuredResultV2): unknown {
  return result.body ? JSON.parse(result.body) : undefined;
}

function dynamoWardrobe(userId = OWNER_ID): DynamoItem {
  return {
    PK: `USER#${userId}`,
    SK: `WARDROBE#${WARDROBE_ID}`,
    entityType: 'WARDROBE',
    userId,
    wardrobeId: WARDROBE_ID,
    name: 'Summer Clothes',
    createdAt: '2026-09-03T18:35:00.000Z',
    updatedAt: '2026-09-03T18:35:00.000Z',
  };
}

function dynamoItem(
  userId = OWNER_ID,
  overrides: Partial<DynamoItem> = {},
): DynamoItem {
  return {
    PK: `WARDROBE#${WARDROBE_ID}`,
    SK: `ITEM#${ITEM_ID}`,
    entityType: 'ITEM',
    userId,
    wardrobeId: WARDROBE_ID,
    itemId: ITEM_ID,
    name: 'Black T-Shirt',
    category: 'TOP',
    originalKey: COVER_KEY,
    processedKey: PROCESSED_KEY,
    processingStatus: 'READY',
    createdAt: '2026-09-03T18:45:00.000Z',
    updatedAt: '2026-09-03T18:45:00.000Z',
    ...overrides,
  };
}

function event(options: {
  method: string;
  itemId?: string;
  suffix?: string;
  body?: unknown;
  sub?: string | null;
}): APIGatewayProxyEventV2 {
  const wardrobeId = WARDROBE_ID;
  const authorizer =
    options.sub === null
      ? undefined
      : { lambda: { sub: options.sub ?? OWNER_ID } };
  const suffix = options.suffix ? `/${options.suffix}` : '';
  const itemId = options.itemId ?? ITEM_ID;
  const rawPath = `/wardrobes/${wardrobeId}/items/${itemId}${suffix}`;
  const routeKey = options.suffix
    ? `${options.method} /wardrobes/{wardrobeId}/items/{itemId}/${options.suffix}`
    : `${options.method} /wardrobes/{wardrobeId}/items/{itemId}`;

  return {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString: '',
    headers: { authorization: 'Bearer unused-in-handler' },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    pathParameters: { wardrobeId, itemId },
    requestContext: {
      accountId: '123',
      apiId: 'api',
      domainName: 'example.com',
      domainPrefix: 'example',
      http: {
        method: options.method,
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'jest',
      },
      requestId: 'req-1',
      routeKey,
      stage: '$default',
      time: 'now',
      timeEpoch: 0,
      authorizer,
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
}

function imagesEvent(body: unknown, sub?: string | null) {
  return event({ method: 'PUT', suffix: 'images', body, sub });
}

function applyUpdate(existing: DynamoItem, command: Command): DynamoItem {
  const values = command.input.ExpressionAttributeValues ?? {};
  const names = command.input.ExpressionAttributeNames ?? {};
  const expression = command.input.UpdateExpression ?? '';
  const next: DynamoItem = { ...existing };
  for (const [placeholder, attr] of Object.entries(names)) {
    const valueKey = `:${placeholder.slice(1)}`;
    if (expression.includes(`${placeholder} = ${valueKey}`)) {
      (next as Record<string, unknown>)[attr] = values[valueKey];
    }
  }
  if (expression.includes('REMOVE')) {
    for (const [placeholder, attr] of Object.entries(names)) {
      if (new RegExp(`REMOVE[\\s\\S]*${placeholder}\\b`).test(expression)) {
        delete (next as Record<string, unknown>)[attr];
      }
    }
  }
  return next;
}

function mockOwnedItem(
  existing: DynamoItem,
  options: { tier?: 'FREE' | 'BASIC' | 'PREMIUM' } = {},
) {
  const tier = options.tier ?? 'PREMIUM';
  mockSend.mockImplementation(async (command: Command) => {
    if (isEntitlementGet(command)) {
      return entitlementReadResult(
        tier === 'FREE' ? undefined : dynamoEntitlement(OWNER_ID, tier),
      );
    }
    if (command._op === 'Get' && command.input.Key?.SK?.startsWith('WARDROBE#')) {
      return { Item: dynamoWardrobe() };
    }
    if (command._op === 'Get' && command.input.Key?.SK?.startsWith('ITEM#')) {
      return { Item: existing };
    }
    if (command._op === 'Update') {
      return { Attributes: applyUpdate(existing, command) };
    }
    if (command._op === 'Delete') {
      return {};
    }
    throw new Error(`unexpected op ${command._op}`);
  });
}

describe('PUT /wardrobes/{wardrobeId}/items/{itemId}/images (WARDROBE-306)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    process.env.PROCESSING_QUEUE_URL = PROCESSING_QUEUE_URL;
    process.env.TRY_ON_QUEUE_URL = 'https://sqs.test/try-on';
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
    delete process.env.BACKGROUND_REMOVAL_ENABLED;
    mockSqsSend.mockResolvedValue({ MessageId: 'msg-1' });
    mockDeleteObjectBestEffort.mockResolvedValue(undefined);
    mockS3Send.mockResolvedValue({});
    mockGetSignedUrl.mockImplementation(
      async (_client: unknown, command: { input?: { Key?: string } }) => {
        const key = command.input?.Key ?? '';
        return `https://signed.example/${key.split('/').pop()}`;
      },
    );
  });

  afterEach(() => {
    delete process.env.TABLE_NAME;
    delete process.env.PROCESSING_QUEUE_URL;
    delete process.env.TRY_ON_QUEUE_URL;
    delete process.env.MEDIA_BUCKET_NAME;
    delete process.env.BACKGROUND_REMOVAL_ENABLED;
  });

  it('persists ordered keys, sets the cover, and returns images plus legacy fields', async () => {
    mockOwnedItem(dynamoItem());

    const result = asResult(
      await handler(
        imagesEvent({ keys: [COVER_KEY, BACK_KEY, DETAIL_KEY] }),
      ),
    );

    expect(result.statusCode).toBe(200);
    const body = bodyOf(result) as ClothingItem;
    expect(body.image).toEqual({
      originalKey: COVER_KEY,
      processedKey: PROCESSED_KEY,
    });
    expect(body.originalImageUrl).toBe('https://signed.example/front.jpg');
    expect(body.processedImageUrl).toBe('https://signed.example/processed.png');
    expect(body.images).toEqual([
      { key: COVER_KEY, url: 'https://signed.example/front.jpg' },
      { key: BACK_KEY, url: 'https://signed.example/back.jpg' },
      { key: DETAIL_KEY, url: 'https://signed.example/detail.jpg' },
    ]);
    expect(mockSqsSend).not.toHaveBeenCalled();
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalled();

    const update = mockSend.mock.calls
      .map((call) => call[0] as Command)
      .find((command) => command._op === 'Update');
    expect(update?.input.ExpressionAttributeValues).toEqual(
      expect.objectContaining({
        ':originalKey': COVER_KEY,
        ':imageKeys': [COVER_KEY, BACK_KEY, DETAIL_KEY],
      }),
    );
  });

  it('returns 400 for 0 keys', async () => {
    mockOwnedItem(dynamoItem());
    const result = asResult(await handler(imagesEvent({ keys: [] })));
    expect(result.statusCode).toBe(400);
    expect(bodyOf(result)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'keys must contain between 1 and 5 entries.',
      },
    });
  });

  it('returns 400 for 6 keys', async () => {
    mockOwnedItem(dynamoItem());
    const keys = [
      COVER_KEY,
      BACK_KEY,
      DETAIL_KEY,
      `users/${OWNER_ID}/uploads/4.jpg`,
      `users/${OWNER_ID}/uploads/5.jpg`,
      `users/${OWNER_ID}/uploads/6.jpg`,
    ];
    const result = asResult(await handler(imagesEvent({ keys })));
    expect(result.statusCode).toBe(400);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('returns 400 for duplicates', async () => {
    mockOwnedItem(dynamoItem());
    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY, COVER_KEY] })),
    );
    expect(result.statusCode).toBe(400);
    expect(bodyOf(result)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'keys must not contain duplicates.',
      },
    });
  });

  it('returns 400 for a foreign-prefix key', async () => {
    mockOwnedItem(dynamoItem());
    const result = asResult(
      await handler(
        imagesEvent({
          keys: [COVER_KEY, `users/${OTHER_ID}/uploads/stolen.jpg`],
        }),
      ),
    );
    expect(result.statusCode).toBe(400);
    expect(bodyOf(result)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'keys[1] must belong to the authenticated user.',
      },
    });
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('returns 400 when HeadObject is 404', async () => {
    mockOwnedItem(dynamoItem());
    const missing = Object.assign(new Error('NotFound'), {
      name: 'NotFound',
      $metadata: { httpStatusCode: 404 },
    });
    mockS3Send.mockRejectedValueOnce(missing);

    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY, BACK_KEY] })),
    );
    expect(result.statusCode).toBe(400);
    expect(bodyOf(result)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: expect.stringMatching(/^keys\[\d] does not exist\.$/),
      },
    });
    expect(
      mockSend.mock.calls.some((call) => (call[0] as Command)._op === 'Update'),
    ).toBe(false);
  });

  it('returns 404 for an unknown item', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('WARDROBE#')) {
        return { Item: dynamoWardrobe() };
      }
      return {};
    });
    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY] })),
    );
    expect(result.statusCode).toBe(404);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'ITEM_NOT_FOUND',
    );
  });

  it('returns 404 for a foreign item and does not leak it', async () => {
    mockSend.mockResolvedValue({});
    const result = asResult(
      await handler(
        imagesEvent(
          { keys: [`users/${OTHER_ID}/uploads/front.jpg`] },
          OTHER_ID,
        ),
      ),
    );
    expect(result.statusCode).toBe(404);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'WARDROBE_NOT_FOUND',
    );
    expect(
      mockSend.mock.calls.some((call) => (call[0] as Command)._op === 'Update'),
    ).toBe(false);
  });

  it('deletes dropped keys and keeps keys still in use', async () => {
    mockOwnedItem(
      dynamoItem(OWNER_ID, {
        imageKeys: [COVER_KEY, BACK_KEY, DETAIL_KEY],
      }),
    );

    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY, DETAIL_KEY] })),
    );
    expect(result.statusCode).toBe(200);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledTimes(1);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(BACK_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(COVER_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(DETAIL_KEY);
    expect(mockSqsSend).not.toHaveBeenCalled();
  });

  it('enqueues background-removal-only when the cover changes', async () => {
    process.env.BACKGROUND_REMOVAL_ENABLED = 'true';
    mockOwnedItem(dynamoItem());

    const result = asResult(
      await handler(imagesEvent({ keys: [NEW_COVER_KEY, BACK_KEY] })),
    );

    expect(result.statusCode).toBe(200);
    const body = bodyOf(result) as ClothingItem;
    expect(body.processingStatus).toBe('PENDING');
    expect(body.image?.originalKey).toBe(NEW_COVER_KEY);
    expect(body.image).not.toHaveProperty('processedKey');
    expect(SendMessageCommand).toHaveBeenCalledWith({
      QueueUrl: PROCESSING_QUEUE_URL,
      MessageBody: JSON.stringify({
        jobType: 'PROCESS_WARDROBE_ITEM',
        userId: OWNER_ID,
        wardrobeId: WARDROBE_ID,
        itemId: ITEM_ID,
        originalImageKey: NEW_COVER_KEY,
        mode: 'BACKGROUND_REMOVAL_ONLY',
      }),
    });
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(COVER_KEY);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(PROCESSED_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(NEW_COVER_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(BACK_KEY);
  });

  it('does not enqueue processing when the cover is unchanged', async () => {
    process.env.BACKGROUND_REMOVAL_ENABLED = 'true';
    mockOwnedItem(dynamoItem());

    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY, BACK_KEY] })),
    );
    expect(result.statusCode).toBe(200);
    expect((bodyOf(result) as ClothingItem).processingStatus).toBe('READY');
    expect((bodyOf(result) as ClothingItem).image).toEqual({
      originalKey: COVER_KEY,
      processedKey: PROCESSED_KEY,
    });
    expect(mockSqsSend).not.toHaveBeenCalled();
  });

  it('omits images on GET when the row has no extra photos', async () => {
    mockOwnedItem(dynamoItem());
    const result = asResult(
      await handler(event({ method: 'GET', itemId: ITEM_ID })),
    );
    expect(result.statusCode).toBe(200);
    expect(bodyOf(result)).not.toHaveProperty('images');
    expect((bodyOf(result) as ClothingItem).image?.originalKey).toBe(COVER_KEY);
  });

  it('deletes all stored photo objects when the item is deleted', async () => {
    mockOwnedItem(
      dynamoItem(OWNER_ID, {
        imageKeys: [COVER_KEY, BACK_KEY],
      }),
    );
    const result = asResult(
      await handler(event({ method: 'DELETE', itemId: ITEM_ID })),
    );
    expect(result.statusCode).toBe(204);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(COVER_KEY);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(BACK_KEY);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(PROCESSED_KEY);
  });
});
