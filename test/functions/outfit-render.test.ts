import { SQSEvent, SQSRecord } from 'aws-lambda';
import { DynamoItem } from '../../src/shared/types';

const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: jest.fn(() => ({ send: mockSend })),
  },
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
}));

const mockRunTryOn = jest.fn();
const mockRunItemTryOn = jest.fn();
const mockRunWishTryOn = jest.fn();

jest.mock('../../src/functions/processing/try-on', () => ({
  runOutfitTryOn: (...args: unknown[]) => mockRunTryOn(...args),
  runItemTryOn: (...args: unknown[]) => mockRunItemTryOn(...args),
  runWishTryOn: (...args: unknown[]) => mockRunWishTryOn(...args),
}));

const mockRecordJobDone = jest.fn();

jest.mock('../../src/functions/events/record', () => ({
  recordJobDone: (...args: unknown[]) => mockRecordJobDone(...args),
}));

import { PermanentProcessingError } from '../../src/functions/processing/errors';
import { handler } from '../../src/functions/outfit-render/handler';
import { selectTryOnPose, TRY_ON_POSE_IDS } from '../../src/functions/processing/try-on-pose';

const OWNER_ID = 'firebase-uid-owner';
const OTHER_ID = 'firebase-uid-other';
const WARDROBE_ID = 'wd_abc123xyz0';
const OUTFIT_ID = 'outfit_xyz123ab';
const PROFILE_ID = 'profile_generic_01';
const TOP_ITEM_ID = 'item_top123abcd';
const RENDER_KEY = `users/${OWNER_ID}/outfits/${OUTFIT_ID}/render.png`;

interface Command {
  _op: 'Get' | 'Query' | 'Update';
  input: {
    TableName?: string;
    Key?: { PK: string; SK: string };
    UpdateExpression?: string;
    ExpressionAttributeValues?: Record<string, unknown>;
    ExpressionAttributeNames?: Record<string, string>;
  };
}

function dynamoOutfit(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: `WARDROBE#${WARDROBE_ID}`,
    SK: `OUTFIT#${OUTFIT_ID}`,
    entityType: 'OUTFIT',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    outfitId: OUTFIT_ID,
    name: 'Friday Night',
    items: [{ itemId: TOP_ITEM_ID, slot: 'TOP' }],
    render: { status: 'PENDING', aiProfileId: PROFILE_ID },
    createdAt: '2026-09-06T08:00:00.000Z',
    updatedAt: '2026-09-06T08:00:00.000Z',
    ...overrides,
  };
}

function dynamoItem(overrides: Partial<DynamoItem> = {}): DynamoItem {
  return {
    PK: `WARDROBE#${WARDROBE_ID}`,
    SK: `ITEM#${TOP_ITEM_ID}`,
    entityType: 'ITEM',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    itemId: TOP_ITEM_ID,
    name: 'Tee',
    category: 'TOP',
    originalKey: `users/${OWNER_ID}/uploads/tee.jpg`,
    processedKey: `users/${OWNER_ID}/items/${TOP_ITEM_ID}/processed.png`,
    processingStatus: 'READY',
    createdAt: '2026-09-06T08:00:00.000Z',
    updatedAt: '2026-09-06T08:00:00.000Z',
    ...overrides,
  };
}

function dynamoGenericProfile(): DynamoItem {
  return {
    PK: 'AIPROFILE#GENERIC_MODEL',
    SK: `AIPROFILE#${PROFILE_ID}`,
    entityType: 'AIPROFILE',
    userId: 'SYSTEM',
    aiProfileId: PROFILE_ID,
    type: 'GENERIC_MODEL',
    referenceImages: ['shared/ai-profiles/generic/alex/front.png'],
    status: 'READY',
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: '2026-09-06T00:00:00.000Z',
  };
}

function job(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    jobType: 'RENDER_OUTFIT',
    userId: OWNER_ID,
    wardrobeId: WARDROBE_ID,
    outfitId: OUTFIT_ID,
    aiProfileId: PROFILE_ID,
    ...overrides,
  });
}

function record(body: string, messageId = 'msg-1'): SQSRecord {
  return {
    messageId,
    receiptHandle: 'rh',
    body,
    attributes: {
      ApproximateReceiveCount: '1',
      SentTimestamp: '0',
      SenderId: 'sender',
      ApproximateFirstReceiveTimestamp: '0',
    },
    messageAttributes: {},
    md5OfBody: '',
    eventSource: 'aws:sqs',
    eventSourceARN: 'arn:aws:sqs:eu-west-1:123:wardrobe-outfit-render-dev',
    awsRegion: 'eu-west-1',
  };
}

function eventFor(...bodies: string[]): SQSEvent {
  return {
    Records: bodies.map((body, index) => record(body, `msg-${index + 1}`)),
  };
}

function commands(): Command[] {
  return mockSend.mock.calls.map((call) => call[0] as Command);
}

function renderUpdates(): Array<Record<string, unknown>> {
  return commands()
    .filter((command) => command._op === 'Update')
    .map(
      (command) =>
        (command.input.ExpressionAttributeValues?.[':render'] as Record<
          string,
          unknown
        >) ?? {},
    );
}

function historyUpdates(): unknown[] {
  return commands()
    .filter((command) => command._op === 'Update')
    .map(
      (command) => command.input.ExpressionAttributeValues?.[':renderHistory'],
    );
}

function throttleError(): Error {
  const error = new Error('Throughput exceeds the current capacity');
  error.name = 'ThrottlingException';
  return error;
}

describe('outfit render worker (WARDROBE-47)', () => {
  const originalTable = process.env.TABLE_NAME;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    mockRunTryOn.mockResolvedValue(RENDER_KEY);
    mockRecordJobDone.mockResolvedValue(true);
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });
  });

  afterEach(() => {
    if (originalTable === undefined) {
      delete process.env.TABLE_NAME;
    } else {
      process.env.TABLE_NAME = originalTable;
    }
  });

  it('loads Dynamo, sets PROCESSING then READY, and calls try-on', async () => {
    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual([
      'PROCESSING',
      'READY',
    ]);
    expect(renderUpdates()[1]).toMatchObject({
      status: 'READY',
      aiProfileId: PROFILE_ID,
      imageKey: RENDER_KEY,
    });
    expect(TRY_ON_POSE_IDS).toContain(renderUpdates()[1].poseId);
    expect(renderUpdates()[1].poseId).toBe(
      selectTryOnPose(String(renderUpdates()[1].renderId)).id,
    );
    expect(mockRunTryOn).toHaveBeenCalledWith({
      userId: OWNER_ID,
      outfitId: OUTFIT_ID,
      profileImageKeys: ['shared/ai-profiles/generic/alex/front.png'],
      mainImageKey: 'shared/ai-profiles/generic/alex/front.png',
      garmentImages: [
        {
          slot: 'TOP',
          objectKey: `users/${OWNER_ID}/uploads/tee.jpg`,
          category: 'TOP',
          name: 'Tee',
        },
      ],
      renderId: expect.stringMatching(/^rend_[A-Za-z0-9_-]{12}$/),
    });
    expect(renderUpdates()[1].photoCacheKey).toBe(
      `users/${OWNER_ID}/uploads/tee.jpg`,
    );
    expect(mockRecordJobDone).toHaveBeenCalledWith({
      userId: OWNER_ID,
      jobType: 'RENDER_OUTFIT',
      status: 'READY',
      wardrobeId: WARDROBE_ID,
      outfitId: OUTFIT_ID,
      aiProfileId: PROFILE_ID,
      renderId: expect.stringMatching(/^rend_[A-Za-z0-9_-]{12}$/),
    });
  });

  it('forwards AI profile body context into try-on and soft-omits when empty', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return {
            Item: {
              ...dynamoGenericProfile(),
              heightCm: 175,
              weightKg: 70,
              clothingSize: 'M',
              braSize: '34B',
              ageYears: 28,
              bodyType: 'AVERAGE',
            },
          };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    await handler(eventFor(job()));

    expect(mockRunTryOn).toHaveBeenCalledWith(
      expect.objectContaining({
        profileBody: {
          heightCm: 175,
          weightKg: 70,
          clothingSize: 'M',
          braSize: '34B',
          ageYears: 28,
          bodyType: 'AVERAGE',
        },
      }),
    );
  });

  it('passes each item category/subcategory so try-on can ground outfit context', async () => {
    const dressId = 'item_dress12abcd';
    const jeansId = 'item_jeans12abcd';
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return {
            Item: dynamoOutfit({
              items: [
                { itemId: dressId, slot: 'DRESS' },
                { itemId: jeansId, slot: 'BOTTOM' },
              ],
            }),
          };
        }
        if (sk === `ITEM#${dressId}`) {
          return {
            Item: {
              ...dynamoItem(),
              SK: `ITEM#${dressId}`,
              itemId: dressId,
              name: 'Midi dress',
              category: 'DRESS',
              subcategory: 'DRESS',
              originalKey: `users/${OWNER_ID}/uploads/dress.jpg`,
              processedKey: `users/${OWNER_ID}/items/${dressId}/processed.png`,
            },
          };
        }
        if (sk === `ITEM#${jeansId}`) {
          return {
            Item: {
              ...dynamoItem(),
              SK: `ITEM#${jeansId}`,
              itemId: jeansId,
              name: 'Blue jeans',
              category: 'BOTTOM',
              subcategory: 'JEANS',
              originalKey: `users/${OWNER_ID}/uploads/jeans.jpg`,
              processedKey: `users/${OWNER_ID}/items/${jeansId}/processed.png`,
            },
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).toHaveBeenCalledWith({
      userId: OWNER_ID,
      outfitId: OUTFIT_ID,
      profileImageKeys: ['shared/ai-profiles/generic/alex/front.png'],
      mainImageKey: 'shared/ai-profiles/generic/alex/front.png',
      garmentImages: [
        {
          slot: 'DRESS',
          objectKey: `users/${OWNER_ID}/uploads/dress.jpg`,
          category: 'DRESS',
          subcategory: 'DRESS',
          name: 'Midi dress',
        },
        {
          slot: 'BOTTOM',
          objectKey: `users/${OWNER_ID}/uploads/jeans.jpg`,
          category: 'BOTTOM',
          subcategory: 'JEANS',
          name: 'Blue jeans',
        },
      ],
      renderId: expect.stringMatching(/^rend_[A-Za-z0-9_-]{12}$/),
    });
  });

  it('falls back to processedKey when the original garment photo is missing', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return {
            Item: {
              ...dynamoItem(),
              originalKey: undefined,
            },
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).toHaveBeenCalledWith(
      expect.objectContaining({
        garmentImages: [
          expect.objectContaining({
            objectKey: `users/${OWNER_ID}/items/${TOP_ITEM_ID}/processed.png`,
          }),
        ],
      }),
    );
  });

  it('acks invalid JSON as poison without touching DynamoDB', async () => {
    const result = await handler(eventFor('not-json'));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRunTryOn).not.toHaveBeenCalled();
  });

  it('acks PROCESS_WARDROBE_ITEM as poison on the try-on queue', async () => {
    const result = await handler(
      eventFor(JSON.stringify({ jobType: 'PROCESS_WARDROBE_ITEM', itemId: 'x' })),
    );

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('acks a missing outfit without writing FAILED', async () => {
    mockSend.mockResolvedValue({ Item: undefined });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates()).toEqual([]);
    expect(mockRunTryOn).not.toHaveBeenCalled();
  });

  it('acks owner mismatch without updating the outfit', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('OUTFIT#')) {
        return { Item: dynamoOutfit({ userId: OTHER_ID }) };
      }
      throw new Error('should not continue after owner mismatch');
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates()).toEqual([]);
  });

  it('appends a new READY imageKey without overwriting earlier history', async () => {
    const previousKey = `users/${OWNER_ID}/outfits/${OUTFIT_ID}/render.png`;
    const nextKey = `users/${OWNER_ID}/outfits/${OUTFIT_ID}/renders/rend_new1abcd.png`;
    mockRunTryOn.mockResolvedValue(nextKey);
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return {
            Item: dynamoOutfit({
              render: {
                status: 'PENDING',
                aiProfileId: PROFILE_ID,
                renderId: 'rend_new1abcd',
              },
              renderHistory: [
                {
                  imageKey: previousKey,
                  createdAt: '2026-09-10T08:00:00.000Z',
                  aiProfileId: PROFILE_ID,
                },
              ],
            }),
          };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job({ renderId: 'rend_new1abcd' })));

    expect(result).toEqual({ batchItemFailures: [] });
    const readyHistory = historyUpdates().find((value) => Array.isArray(value));
    expect(readyHistory).toEqual([
      {
        imageKey: previousKey,
        createdAt: '2026-09-10T08:00:00.000Z',
        aiProfileId: PROFILE_ID,
      },
      {
        imageKey: nextKey,
        createdAt: expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        ),
        aiProfileId: PROFILE_ID,
      },
    ]);
    expect(renderUpdates()[1]).toMatchObject({
      status: 'READY',
      imageKey: nextKey,
      renderId: 'rend_new1abcd',
    });
    expect(renderUpdates()[1].imageKey).not.toBe(previousKey);
  });

  it('runs a new request id even when the outfit is already READY for the same profile', async () => {
    const previousKey = RENDER_KEY;
    const nextKey = `users/${OWNER_ID}/outfits/${OUTFIT_ID}/renders/rend_new2abcd.png`;
    mockRunTryOn.mockResolvedValue(nextKey);
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return {
            Item: dynamoOutfit({
              render: {
                status: 'READY',
                aiProfileId: PROFILE_ID,
                imageKey: previousKey,
                renderId: 'rend_old1abcd',
              },
              renderHistory: [
                {
                  imageKey: previousKey,
                  createdAt: '2026-09-10T08:00:00.000Z',
                  aiProfileId: PROFILE_ID,
                },
              ],
            }),
          };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job({ renderId: 'rend_new2abcd' })));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).toHaveBeenCalled();
    const readyHistory = historyUpdates().find((value) => Array.isArray(value));
    expect(readyHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ imageKey: previousKey }),
        expect.objectContaining({ imageKey: nextKey }),
      ]),
    );
  });

  it('skips try-on when the outfit is already READY for the same profile', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('OUTFIT#')) {
        return {
          Item: dynamoOutfit({
            render: {
              status: 'READY',
              aiProfileId: PROFILE_ID,
              imageKey: RENDER_KEY,
            },
          }),
        };
      }
      throw new Error('READY outfits must not be rewritten');
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).not.toHaveBeenCalled();
    expect(mockRecordJobDone).toHaveBeenCalledWith({
      userId: OWNER_ID,
      jobType: 'RENDER_OUTFIT',
      status: 'READY',
      wardrobeId: WARDROBE_ID,
      outfitId: OUTFIT_ID,
      aiProfileId: PROFILE_ID,
    });
  });

  it('does not skip when the cover photo changes (WARDROBE-307 cache key)', async () => {
    const front = `users/${OWNER_ID}/uploads/tee.jpg`;
    const back = `users/${OWNER_ID}/uploads/tee-back.jpg`;
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return {
            Item: dynamoOutfit({
              render: {
                status: 'READY',
                aiProfileId: PROFILE_ID,
                imageKey: RENDER_KEY,
                photoCacheKey: front,
              },
            }),
          };
        }
        if (sk.startsWith('ITEM#')) {
          return {
            Item: dynamoItem({
              originalKey: back,
              imageKeys: [back, front],
            }),
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).toHaveBeenCalled();
    expect(mockRunTryOn.mock.calls[0][0].garmentImages[0].objectKey).toBe(back);
    expect(renderUpdates()[1].photoCacheKey).toBe(back);
    expect(renderUpdates()[1].photoCacheKey).not.toBe(`${back}\n${front}`);
  });

  it('skips try-on when only a non-cover photo is reordered (WARDROBE-307)', async () => {
    const front = `users/${OWNER_ID}/uploads/tee.jpg`;
    const back = `users/${OWNER_ID}/uploads/tee-back.jpg`;
    const detail = `users/${OWNER_ID}/uploads/tee-detail.jpg`;
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return {
            Item: dynamoOutfit({
              render: {
                status: 'READY',
                aiProfileId: PROFILE_ID,
                imageKey: RENDER_KEY,
                photoCacheKey: front,
              },
            }),
          };
        }
        if (sk.startsWith('ITEM#')) {
          return {
            Item: dynamoItem({
              originalKey: front,
              imageKeys: [front, detail, back],
            }),
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      throw new Error('Unchanged cover must not rewrite a READY outfit');
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(mockRunTryOn).not.toHaveBeenCalled();
    expect(renderUpdates()).toEqual([]);
  });

  it('keys outfit render cache on the cover only even with extra photos (WARDROBE-307)', async () => {
    const front = `users/${OWNER_ID}/uploads/tee.jpg`;
    const back = `users/${OWNER_ID}/uploads/tee-back.jpg`;
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return {
            Item: dynamoItem({
              originalKey: front,
              imageKeys: [front, back],
            }),
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    await handler(eventFor(job({ renderId: 'rend_new3abcd' })));

    expect(mockRunTryOn).toHaveBeenCalledWith(
      expect.objectContaining({
        garmentImages: [
          expect.objectContaining({
            objectKey: front,
            extraObjectKeys: [back],
          }),
        ],
      }),
    );
    expect(renderUpdates()[1].photoCacheKey).toBe(front);
    expect(renderUpdates()[1].photoCacheKey).not.toBe(`${front}\n${back}`);
  });

  it('sets FAILED when the profile is not READY', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: { ...dynamoGenericProfile(), status: 'PENDING' } };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual([
      'PROCESSING',
      'FAILED',
    ]);
    expect(renderUpdates()[1].error).toBe(
      'Virtual Profile must be READY (current status: PENDING).',
    );
    expect(mockRecordJobDone).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'FAILED',
        error: 'Virtual Profile must be READY (current status: PENDING).',
      }),
    );
  });

  it('sets FAILED when the profile has no reference images', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('OUTFIT#')) {
          return { Item: dynamoOutfit() };
        }
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: { ...dynamoGenericProfile(), referenceImages: [] } };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates()[1]).toMatchObject({
      status: 'FAILED',
      error: 'Virtual Profile has no reference images.',
    });
  });

  it('sets FAILED and acks permanent Gemini errors', async () => {
    mockRunTryOn.mockRejectedValue(
      new PermanentProcessingError('Gemini blocked the try-on request (SAFETY)'),
    );

    const result = await handler(eventFor(job()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual([
      'PROCESSING',
      'FAILED',
    ]);
    expect(renderUpdates()[1].error).toBe(
      'Gemini blocked the try-on request (SAFETY)',
    );
    expect(mockRecordJobDone).toHaveBeenCalledWith({
      userId: OWNER_ID,
      jobType: 'RENDER_OUTFIT',
      status: 'FAILED',
      wardrobeId: WARDROBE_ID,
      outfitId: OUTFIT_ID,
      aiProfileId: PROFILE_ID,
      renderId: expect.stringMatching(/^rend_[A-Za-z0-9_-]{12}$/),
      error: 'Gemini blocked the try-on request (SAFETY)',
    });
  });

  it('reports retryable failures so SQS can redeliver toward the DLQ', async () => {
    mockSend.mockRejectedValue(throttleError());

    const result = await handler(eventFor(job()));

    expect(result).toEqual({
      batchItemFailures: [{ itemIdentifier: 'msg-1' }],
    });
    expect(mockRunTryOn).not.toHaveBeenCalled();
  });

  it('acks poison records and retries only the retryable record in a batch', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('OUTFIT#')) {
        throw throttleError();
      }
      return { Attributes: dynamoOutfit() };
    });

    const result = await handler({
      Records: [record('not-json', 'poison'), record(job(), 'retry-me')],
    });

    expect(result).toEqual({
      batchItemFailures: [{ itemIdentifier: 'retry-me' }],
    });
  });
});

describe('item render worker (WARDROBE-150)', () => {
  const ITEM_RENDER_KEY = `users/${OWNER_ID}/items/${TOP_ITEM_ID}/renders/rend_item1abcd.png`;

  function itemJob(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      jobType: 'RENDER_ITEM',
      userId: OWNER_ID,
      wardrobeId: WARDROBE_ID,
      itemId: TOP_ITEM_ID,
      aiProfileId: PROFILE_ID,
      renderId: 'rend_item1abcd',
      ...overrides,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    mockRunItemTryOn.mockResolvedValue(ITEM_RENDER_KEY);
    mockRecordJobDone.mockResolvedValue(true);
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('ITEM#')) {
          return { Item: dynamoItem() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoItem() };
    });
  });

  it('loads the item, sets PROCESSING then READY, and calls item try-on', async () => {
    const result = await handler(eventFor(itemJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual([
      'PROCESSING',
      'READY',
    ]);
    expect(renderUpdates()[1]).toMatchObject({
      status: 'READY',
      aiProfileId: PROFILE_ID,
      imageKey: ITEM_RENDER_KEY,
    });
    expect(renderUpdates()[1].poseId).toBe(
      selectTryOnPose('rend_item1abcd').id,
    );
    expect(mockRunItemTryOn).toHaveBeenCalledWith({
      userId: OWNER_ID,
      itemId: TOP_ITEM_ID,
      profileImageKeys: ['shared/ai-profiles/generic/alex/front.png'],
      mainImageKey: 'shared/ai-profiles/generic/alex/front.png',
      garmentImages: [
        {
          slot: 'TOP',
          objectKey: `users/${OWNER_ID}/uploads/tee.jpg`,
          category: 'TOP',
          name: 'Tee',
        },
      ],
      renderId: 'rend_item1abcd',
    });
    expect(renderUpdates()[1].photoCacheKey).toBe(
      `users/${OWNER_ID}/uploads/tee.jpg`,
    );
    expect(mockRunTryOn).not.toHaveBeenCalled();
    expect(mockRecordJobDone).toHaveBeenCalledWith({
      userId: OWNER_ID,
      jobType: 'RENDER_ITEM',
      status: 'READY',
      wardrobeId: WARDROBE_ID,
      itemId: TOP_ITEM_ID,
      aiProfileId: PROFILE_ID,
      renderId: 'rend_item1abcd',
    });
  });

  it('passes every item photo into item try-on (WARDROBE-306)', async () => {
    const front = `users/${OWNER_ID}/uploads/tee.jpg`;
    const back = `users/${OWNER_ID}/uploads/tee-back.jpg`;
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('ITEM#')) {
          return {
            Item: dynamoItem({
              originalKey: front,
              imageKeys: [front, back],
            }),
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoItem() };
    });

    await handler(eventFor(itemJob()));

    expect(mockRunItemTryOn).toHaveBeenCalledWith(
      expect.objectContaining({
        garmentImages: [
          expect.objectContaining({
            objectKey: front,
            extraObjectKeys: [back],
          }),
        ],
      }),
    );
    expect(renderUpdates()[1].photoCacheKey).toBe(`${front}\n${back}`);
  });

  it('acks a missing item without writing FAILED', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('ITEM#')) {
        return {};
      }
      return { Attributes: dynamoItem() };
    });

    const result = await handler(eventFor(itemJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates()).toEqual([]);
    expect(mockRunItemTryOn).not.toHaveBeenCalled();
  });

  it('sets FAILED when the item has no image', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('ITEM#')) {
          return {
            Item: {
              ...dynamoItem(),
              originalKey: undefined,
              processedKey: undefined,
            },
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoItem() };
    });

    const result = await handler(eventFor(itemJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual(['FAILED']);
    expect(renderUpdates()[0].error).toBe(
      `Clothing item ${TOP_ITEM_ID} has no image to render.`,
    );
    expect(mockRunItemTryOn).not.toHaveBeenCalled();
  });

  it('appends a successful item try-on to renderHistory', async () => {
    const result = await handler(eventFor(itemJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(historyUpdates().filter(Boolean)).toEqual([
      [
        {
          imageKey: ITEM_RENDER_KEY,
          createdAt: expect.stringMatching(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
          ),
          aiProfileId: PROFILE_ID,
        },
      ],
    ]);
  });
});

describe('wish render worker (WARDROBE-253)', () => {
  const WISH_ID = 'wish_abc123xyz0';
  const WISH_RENDER_KEY = `users/${OWNER_ID}/wishlist/${WISH_ID}/renders/rend_wish1abcd.png`;

  function dynamoWish(overrides: Partial<DynamoItem> = {}): DynamoItem {
    return {
      PK: `USER#${OWNER_ID}`,
      SK: `WISH#${WISH_ID}`,
      entityType: 'WISH',
      userId: OWNER_ID,
      wishId: WISH_ID,
      name: 'Wanted coat',
      category: 'OUTERWEAR',
      originalKey: `users/${OWNER_ID}/wishlist/uploads/coat.jpg`,
      createdAt: '2026-11-06T10:00:00.000Z',
      updatedAt: '2026-11-06T10:00:00.000Z',
      ...overrides,
    };
  }

  function wishJob(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      jobType: 'RENDER_WISH',
      userId: OWNER_ID,
      wishId: WISH_ID,
      aiProfileId: PROFILE_ID,
      renderId: 'rend_wish1abcd',
      ...overrides,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TABLE_NAME = 'wardrobe-app-test';
    mockRunWishTryOn.mockResolvedValue(WISH_RENDER_KEY);
    mockRecordJobDone.mockResolvedValue(true);
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('WISH#')) {
          return { Item: dynamoWish() };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoWish() };
    });
  });

  it('loads the wish, sets PROCESSING then READY, and calls wish try-on', async () => {
    const result = await handler(eventFor(wishJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates().map((render) => render.status)).toEqual([
      'PROCESSING',
      'READY',
    ]);
    expect(renderUpdates()[1].poseId).toBe(
      selectTryOnPose('rend_wish1abcd').id,
    );
    expect(mockRunWishTryOn).toHaveBeenCalledWith({
      userId: OWNER_ID,
      wishId: WISH_ID,
      profileImageKeys: ['shared/ai-profiles/generic/alex/front.png'],
      mainImageKey: 'shared/ai-profiles/generic/alex/front.png',
      garmentImages: [
        {
          slot: 'OUTERWEAR',
          objectKey: `users/${OWNER_ID}/wishlist/uploads/coat.jpg`,
          category: 'OUTERWEAR',
          name: 'Wanted coat',
        },
      ],
      renderId: 'rend_wish1abcd',
    });
    expect(renderUpdates()[1].photoCacheKey).toBe(
      `users/${OWNER_ID}/wishlist/uploads/coat.jpg`,
    );
    expect(mockRunItemTryOn).not.toHaveBeenCalled();
    expect(mockRecordJobDone).toHaveBeenCalledWith({
      userId: OWNER_ID,
      jobType: 'RENDER_WISH',
      status: 'READY',
      wishId: WISH_ID,
      aiProfileId: PROFILE_ID,
      renderId: 'rend_wish1abcd',
    });
  });

  it('passes every wish photo into wish try-on (WARDROBE-306)', async () => {
    const front = `users/${OWNER_ID}/wishlist/uploads/coat.jpg`;
    const back = `users/${OWNER_ID}/wishlist/uploads/coat-back.jpg`;
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get') {
        const sk = command.input.Key?.SK ?? '';
        const pk = command.input.Key?.PK ?? '';
        if (sk.startsWith('WISH#')) {
          return {
            Item: dynamoWish({
              originalKey: front,
              imageKeys: [front, back],
            }),
          };
        }
        if (pk === 'AIPROFILE#GENERIC_MODEL') {
          return { Item: dynamoGenericProfile() };
        }
        return { Item: undefined };
      }
      return { Attributes: dynamoWish() };
    });

    await handler(eventFor(wishJob()));

    expect(mockRunWishTryOn).toHaveBeenCalledWith(
      expect.objectContaining({
        garmentImages: [
          expect.objectContaining({
            objectKey: front,
            extraObjectKeys: [back],
          }),
        ],
      }),
    );
    expect(renderUpdates()[1].photoCacheKey).toBe(`${front}\n${back}`);
  });

  it('acks a missing wish without writing FAILED', async () => {
    mockSend.mockImplementation(async (command: Command) => {
      if (command._op === 'Get' && command.input.Key?.SK?.startsWith('WISH#')) {
        return {};
      }
      return { Attributes: dynamoWish() };
    });

    const result = await handler(eventFor(wishJob()));

    expect(result).toEqual({ batchItemFailures: [] });
    expect(renderUpdates()).toEqual([]);
    expect(mockRunWishTryOn).not.toHaveBeenCalled();
  });
});
