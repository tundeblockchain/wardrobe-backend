import { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { DynamoItem, Wish } from '../../src/shared/types';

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
  TransactWriteCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'TransactWrite',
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
  CopyObjectCommand: jest.fn(),
  ListObjectsV2Command: jest.fn(),
  DeleteObjectsCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
}));

jest.mock('../../src/shared/s3', () => {
  const actual = jest.requireActual('../../src/shared/s3') as typeof import('../../src/shared/s3');
  return {
    ...actual,
    deleteObjectBestEffort: (...args: unknown[]) =>
      mockDeleteObjectBestEffort(...args),
    copyObject: jest.fn(),
    deleteObjectsUnderPrefix: jest.fn().mockResolvedValue({ deleted: 0, failed: 0 }),
  };
});

import { handler } from '../../src/functions/wishlist/handler';

const OWNER_ID = 'firebase-uid-owner';
const OTHER_ID = 'firebase-uid-other';
const WISH_ID = 'wish_abc123xyz0';
const COVER_KEY = `users/${OWNER_ID}/wishlist/uploads/front.jpg`;
const BACK_KEY = `users/${OWNER_ID}/wishlist/uploads/back.jpg`;
const DROPPED_KEY = `users/${OWNER_ID}/wishlist/uploads/old.jpg`;

interface Command {
  _op: 'Put' | 'Get' | 'Query' | 'Update' | 'Delete' | 'TransactWrite';
  input: {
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

function dynamoWish(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: `USER#${OWNER_ID}`,
    SK: `WISH#${WISH_ID}`,
    entityType: 'WISH',
    userId: OWNER_ID,
    wishId: WISH_ID,
    name: 'Wanted coat',
    category: 'OUTERWEAR',
    originalKey: COVER_KEY,
    createdAt: '2026-11-06T10:00:00.000Z',
    updatedAt: '2026-11-06T10:00:00.000Z',
    ...overrides,
  };
}

function event(options: {
  method: string;
  path?: string;
  wishId?: string;
  body?: unknown;
  sub?: string | null;
}): APIGatewayProxyEventV2 {
  const authorizer =
    options.sub === null
      ? undefined
      : { lambda: { sub: options.sub ?? OWNER_ID } };
  const wishId = options.wishId ?? WISH_ID;
  const rawPath = options.path ?? `/wishlist/${wishId}`;
  const routeKey = `${options.method} ${rawPath
    .replace(/\/wish_[^/]+/, '/{wishId}')
    .replace(/\/wishlist\/[^/]+\/images/, '/wishlist/{wishId}/images')}`;

  return {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString: '',
    headers: { authorization: 'Bearer unused-in-handler' },
    pathParameters: { wishId },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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
  return event({
    method: 'PUT',
    path: `/wishlist/${WISH_ID}/images`,
    wishId: WISH_ID,
    body,
    sub,
  });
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

function mockOwnedWish(existing: DynamoItem) {
  mockSend.mockImplementation(async (command: Command) => {
    if (command._op === 'Get') {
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

describe('PUT /wishlist/{wishId}/images (WARDROBE-306)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
    process.env.PROCESSING_QUEUE_URL = 'https://sqs.test/processing';
    process.env.TRY_ON_QUEUE_URL = 'https://sqs.test/try-on';
    mockS3Send.mockResolvedValue({});
    mockDeleteObjectBestEffort.mockResolvedValue(undefined);
    mockSqsSend.mockResolvedValue({});
    mockGetSignedUrl.mockImplementation(
      async (_client: unknown, command: { input?: { Key?: string } }) => {
        const key = command.input?.Key ?? '';
        return `https://signed.example/${key.split('/').pop()}`;
      },
    );
  });

  afterEach(() => {
    delete process.env.TABLE_NAME;
    delete process.env.MEDIA_BUCKET_NAME;
    delete process.env.PROCESSING_QUEUE_URL;
    delete process.env.TRY_ON_QUEUE_URL;
  });

  it('persists ordered keys and returns images plus legacy fields', async () => {
    mockOwnedWish(dynamoWish());
    const result = asResult(
      await handler(imagesEvent({ keys: [COVER_KEY, BACK_KEY] })),
    );
    expect(result.statusCode).toBe(200);
    const body = bodyOf(result) as Wish;
    expect(body.image).toEqual({ originalKey: COVER_KEY });
    expect(body.originalImageUrl).toBe('https://signed.example/front.jpg');
    expect(body.images).toEqual([
      { key: COVER_KEY, url: 'https://signed.example/front.jpg' },
      { key: BACK_KEY, url: 'https://signed.example/back.jpg' },
    ]);
  });

  it('returns 400 for 0 keys', async () => {
    mockOwnedWish(dynamoWish());
    const result = asResult(await handler(imagesEvent({ keys: [] })));
    expect(result.statusCode).toBe(400);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('returns 400 for 6 keys', async () => {
    mockOwnedWish(dynamoWish());
    const keys = Array.from(
      { length: 6 },
      (_, index) => `users/${OWNER_ID}/wishlist/uploads/${index}.jpg`,
    );
    const result = asResult(await handler(imagesEvent({ keys })));
    expect(result.statusCode).toBe(400);
  });

  it('returns 400 for duplicates', async () => {
    mockOwnedWish(dynamoWish());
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
    mockOwnedWish(dynamoWish());
    const result = asResult(
      await handler(
        imagesEvent({
          keys: [`users/${OTHER_ID}/wishlist/uploads/stolen.jpg`],
        }),
      ),
    );
    expect(result.statusCode).toBe(400);
    expect(bodyOf(result)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'keys[0] must belong to the authenticated user.',
      },
    });
  });

  it('returns 400 when HeadObject is 404', async () => {
    mockOwnedWish(dynamoWish());
    mockS3Send.mockRejectedValueOnce(
      Object.assign(new Error('NotFound'), {
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      }),
    );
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
  });

  it('returns 404 for an unknown wish', async () => {
    mockSend.mockResolvedValue({});
    const result = asResult(await handler(imagesEvent({ keys: [COVER_KEY] })));
    expect(result.statusCode).toBe(404);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'WISH_NOT_FOUND',
    );
  });

  it('returns 404 for a foreign wish', async () => {
    mockSend.mockResolvedValue({});
    const result = asResult(
      await handler(
        imagesEvent(
          { keys: [`users/${OTHER_ID}/wishlist/uploads/front.jpg`] },
          OTHER_ID,
        ),
      ),
    );
    expect(result.statusCode).toBe(404);
    expect((bodyOf(result) as { error: { code: string } }).error.code).toBe(
      'WISH_NOT_FOUND',
    );
  });

  it('deletes dropped keys and keeps remaining keys', async () => {
    mockOwnedWish(
      dynamoWish({
        originalKey: COVER_KEY,
        imageKeys: [COVER_KEY, DROPPED_KEY, BACK_KEY],
      }),
    );
    const result = asResult(
      await handler(imagesEvent({ keys: [BACK_KEY, COVER_KEY] })),
    );
    expect(result.statusCode).toBe(200);
    expect((bodyOf(result) as Wish).image?.originalKey).toBe(BACK_KEY);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(DROPPED_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(COVER_KEY);
    expect(mockDeleteObjectBestEffort).not.toHaveBeenCalledWith(BACK_KEY);
  });

  it('omits images on GET when there are no extra photos', async () => {
    mockOwnedWish(dynamoWish());
    const result = asResult(
      await handler(event({ method: 'GET', wishId: WISH_ID })),
    );
    expect(result.statusCode).toBe(200);
    expect(bodyOf(result)).not.toHaveProperty('images');
    expect((bodyOf(result) as Wish).image?.originalKey).toBe(COVER_KEY);
  });

  it('deletes all stored photos when the wish is deleted', async () => {
    mockOwnedWish(
      dynamoWish({
        imageKeys: [COVER_KEY, BACK_KEY],
      }),
    );
    const result = asResult(
      await handler(event({ method: 'DELETE', wishId: WISH_ID })),
    );
    expect(result.statusCode).toBe(204);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(COVER_KEY);
    expect(mockDeleteObjectBestEffort).toHaveBeenCalledWith(BACK_KEY);
  });
});
