const mockGetSignedUrl = jest.fn();
const mockSend = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: mockSend })),
  PutObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'PutObject',
    input,
  })),
  GetObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'GetObject',
    input,
  })),
  ListObjectsV2Command: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'ListObjectsV2',
    input,
  })),
  DeleteObjectsCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'DeleteObjects',
    input,
  })),
  DeleteObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'DeleteObject',
    input,
  })),
  CopyObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'CopyObject',
    input,
  })),
  HeadObjectCommand: jest.fn().mockImplementation((input: unknown) => ({
    _op: 'HeadObject',
    input,
  })),
}));

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));

import { AppError } from '../../src/shared/errors';
import {
  aiProfileReferencePrefix,
  assertObjectsExist,
  assertUploadContentLength,
  bucketName,
  copyObject,
  createPresignedGetUrl,
  extensionFromObjectKey,
  itemOriginalObjectKey,
  wishlistMediaPrefix,
  wishRenderObjectKey,
  wishRenderPrefix,
  createPresignedPutUrl,
  deleteObjectsUnderAiProfilePrefix,
  deleteObjectBestEffort,
  deleteObjectsByKeys,
  deleteObjectsUnderUserPrefix,
  extensionForContentType,
  getObjectBytes,
  itemMediaPrefix,
  itemRenderObjectKey,
  itemRenderPrefix,
  MAX_UPLOAD_BYTES,
  outfitRenderObjectKey,
  outfitRenderPrefix,
  PRESIGNED_URL_EXPIRES_IN,
  processedImageObjectKey,
  putObjectBytes,
  S3_DELETE_OBJECTS_LIMIT,
  userMediaPrefix,
  wardrobeMediaPrefix,
} from '../../src/shared/s3';

describe('s3 helpers (WARDROBE-8)', () => {
  const originalBucket = process.env.MEDIA_BUCKET_NAME;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MEDIA_BUCKET_NAME = 'wardrobe-media-test';
    mockGetSignedUrl.mockResolvedValue('https://signed.example/put');
  });

  afterEach(() => {
    if (originalBucket === undefined) {
      delete process.env.MEDIA_BUCKET_NAME;
    } else {
      process.env.MEDIA_BUCKET_NAME = originalBucket;
    }
  });

  describe('bucketName', () => {
    it('returns MEDIA_BUCKET_NAME', () => {
      expect(bucketName()).toBe('wardrobe-media-test');
    });

    it('throws INTERNAL_ERROR when the bucket is not configured', () => {
      delete process.env.MEDIA_BUCKET_NAME;
      expect(() => bucketName()).toThrow(AppError);
      try {
        bucketName();
      } catch (error) {
        const appError = error as AppError;
        expect(appError.code).toBe('INTERNAL_ERROR');
        expect(appError.statusCode).toBe(500);
      }
    });
  });

  describe('assertObjectsExist (WARDROBE-306)', () => {
    it('Heads each key and succeeds when every object exists', async () => {
      mockSend.mockResolvedValue({});
      await expect(
        assertObjectsExist(['users/uid/uploads/a.jpg', 'users/uid/uploads/b.jpg']),
      ).resolves.toBeUndefined();
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'HeadObject',
          input: {
            Bucket: 'wardrobe-media-test',
            Key: 'users/uid/uploads/a.jpg',
          },
        }),
      );
    });

    it('throws VALIDATION_ERROR when HeadObject is 404', async () => {
      const missing = Object.assign(new Error('NotFound'), {
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      });
      mockSend.mockRejectedValueOnce(missing);

      await expect(
        assertObjectsExist(['users/uid/uploads/missing.jpg']),
      ).rejects.toMatchObject({
        name: 'AppError',
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'keys[0] does not exist.',
      });
    });
  });

  describe('wishlist media keys (WARDROBE-244)', () => {
    it('builds users/{uid}/wishlist/', () => {
      expect(wishlistMediaPrefix('uid-1')).toBe('users/uid-1/wishlist/');
    });

    it('builds item original keys under users/{uid}/items/{itemId}/', () => {
      expect(itemOriginalObjectKey('uid-1', 'item_abc', 'jpg')).toBe(
        'users/uid-1/items/item_abc/original.jpg',
      );
    });

    it('reads the extension from an object key', () => {
      expect(extensionFromObjectKey('users/uid/wishlist/uploads/x.png')).toBe(
        'png',
      );
      expect(extensionFromObjectKey('no-extension')).toBe('jpg');
    });

    it('builds wish try-on keys under users/{uid}/wishlist/{wishId}/renders/', () => {
      expect(wishRenderPrefix('uid-1', 'wish_abc')).toBe(
        'users/uid-1/wishlist/wish_abc/renders/',
      );
      expect(wishRenderObjectKey('uid-1', 'wish_abc', 'rend_new1abcd')).toBe(
        'users/uid-1/wishlist/wish_abc/renders/rend_new1abcd.png',
      );
    });

    it('copies within the media bucket', async () => {
      mockSend.mockResolvedValue({});
      await copyObject({
        sourceKey: 'users/uid/wishlist/uploads/a.jpg',
        destinationKey: 'users/uid/items/item_1/original.jpg',
      });
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'CopyObject',
          input: expect.objectContaining({
            Bucket: 'wardrobe-media-test',
            CopySource:
              'wardrobe-media-test/users/uid/wishlist/uploads/a.jpg',
            Key: 'users/uid/items/item_1/original.jpg',
          }),
        }),
      );
    });
  });

  describe('aiProfileReferencePrefix', () => {
    it('builds users/{uid}/ai-profiles/{aiProfileId}/', () => {
      expect(aiProfileReferencePrefix('uid-1', 'profile_abc')).toBe(
        'users/uid-1/ai-profiles/profile_abc/',
      );
    });

    it('rejects path-like ids', () => {
      expect(() => aiProfileReferencePrefix('uid-1', '../secret')).toThrow(
        AppError,
      );
    });
  });

  describe('extensionForContentType', () => {
    it('maps the image allowlist', () => {
      expect(extensionForContentType('image/jpeg')).toBe('jpg');
      expect(extensionForContentType('image/png')).toBe('png');
      expect(extensionForContentType('image/webp')).toBe('webp');
      expect(extensionForContentType('image/heic')).toBe('heic');
    });

    it('throws UPLOAD_INVALID for types outside the allowlist', () => {
      expect(() => extensionForContentType('image/gif')).toThrow(AppError);
      try {
        extensionForContentType('image/gif');
      } catch (error) {
        const appError = error as AppError;
        expect(appError.code).toBe('UPLOAD_INVALID');
        expect(appError.statusCode).toBe(400);
      }
    });
  });

  describe('assertUploadContentLength', () => {
    it('accepts the 10MB boundary', () => {
      expect(assertUploadContentLength(1)).toBe(1);
      expect(assertUploadContentLength(MAX_UPLOAD_BYTES)).toBe(MAX_UPLOAD_BYTES);
    });

    it('rejects oversized and empty uploads', () => {
      expect(() => assertUploadContentLength(0)).toThrow(AppError);
      expect(() => assertUploadContentLength(MAX_UPLOAD_BYTES + 1)).toThrow(
        AppError,
      );
      try {
        assertUploadContentLength(MAX_UPLOAD_BYTES + 1);
      } catch (error) {
        const appError = error as AppError;
        expect(appError.code).toBe('UPLOAD_INVALID');
      }
    });
  });

  describe('createPresignedPutUrl', () => {
    it('signs a private PutObject with ContentType only', async () => {
      const result = await createPresignedPutUrl({
        objectKey: 'users/uid/uploads/abc.jpg',
        contentType: 'image/jpeg',
      });

      expect(result).toEqual({
        uploadUrl: 'https://signed.example/put',
        expiresIn: PRESIGNED_URL_EXPIRES_IN,
      });

      const command = mockGetSignedUrl.mock.calls[0][1] as {
        input: Record<string, unknown>;
      };
      expect(command.input).toEqual({
        Bucket: 'wardrobe-media-test',
        Key: 'users/uid/uploads/abc.jpg',
        ContentType: 'image/jpeg',
      });
    });

    it('includes ContentLength in the signed PutObject when provided', async () => {
      await createPresignedPutUrl({
        objectKey: 'users/uid/uploads/abc.jpg',
        contentType: 'image/jpeg',
        contentLength: 4096,
      });

      const command = mockGetSignedUrl.mock.calls[0][1] as {
        input: { ContentLength?: number };
      };
      expect(command.input.ContentLength).toBe(4096);
    });

    it('does not call S3 when contentType is not allowed', async () => {
      await expect(
        createPresignedPutUrl({
          objectKey: 'users/uid/uploads/abc.bin',
          contentType: 'application/octet-stream',
        }),
      ).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });
      expect(mockGetSignedUrl).not.toHaveBeenCalled();
    });
  });

  describe('processedImageObjectKey', () => {
    it('uses users/{userId}/items/{itemId}/processed.png', () => {
      expect(processedImageObjectKey('uid-1', 'item_abc')).toBe(
        'users/uid-1/items/item_abc/processed.png',
      );
    });
  });

  describe('itemRenderObjectKey', () => {
    it('uses users/{userId}/items/{itemId}/render.png', () => {
      expect(itemRenderObjectKey('uid-1', 'item_abc')).toBe(
        'users/uid-1/items/item_abc/render.png',
      );
    });

    it('uses a unique renders/{renderId}.png key when a renderId is given', () => {
      expect(itemRenderObjectKey('uid-1', 'item_abc', 'rend_new1abcd')).toBe(
        'users/uid-1/items/item_abc/renders/rend_new1abcd.png',
      );
    });

    it('does not collide with processed.png', () => {
      expect(itemRenderObjectKey('uid-1', 'item_abc', 'rend_new1abcd')).not.toBe(
        processedImageObjectKey('uid-1', 'item_abc'),
      );
    });

    it('rejects path-like ids', () => {
      expect(() => itemRenderObjectKey('uid-1', '../secret')).toThrow(AppError);
      expect(() =>
        itemRenderObjectKey('uid-1', 'item_abc', '../secret'),
      ).toThrow(AppError);
    });
  });

  describe('itemMediaPrefix', () => {
    it('builds users/{uid}/items/{itemId}/', () => {
      expect(itemMediaPrefix('uid-1', 'item_abc')).toBe(
        'users/uid-1/items/item_abc/',
      );
    });

    it('rejects path-like ids', () => {
      expect(() => itemMediaPrefix('uid-1', '../secret')).toThrow(AppError);
    });
  });

  describe('itemRenderPrefix', () => {
    it('builds users/{uid}/items/{itemId}/renders/', () => {
      expect(itemRenderPrefix('uid-1', 'item_abc')).toBe(
        'users/uid-1/items/item_abc/renders/',
      );
    });
  });

  describe('wardrobeMediaPrefix', () => {
    it('builds users/{uid}/wardrobes/{wardrobeId}/', () => {
      expect(wardrobeMediaPrefix('uid-1', 'wd_abc')).toBe(
        'users/uid-1/wardrobes/wd_abc/',
      );
    });

    it('rejects path-like ids', () => {
      expect(() => wardrobeMediaPrefix('uid-1', '../secret')).toThrow(AppError);
    });
  });

  describe('outfitRenderPrefix', () => {
    it('builds users/{uid}/outfits/{outfitId}/', () => {
      expect(outfitRenderPrefix('uid-1', 'outfit_abc')).toBe(
        'users/uid-1/outfits/outfit_abc/',
      );
    });

    it('rejects path-like ids', () => {
      expect(() => outfitRenderPrefix('uid-1', '../secret')).toThrow(AppError);
    });
  });

  describe('deleteObjectBestEffort', () => {
    it('deletes a single object and does not throw when S3 fails', async () => {
      mockSend.mockResolvedValueOnce({});
      await deleteObjectBestEffort('users/uid-1/outfits/outfit_abc/render.png');
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'DeleteObject',
          input: {
            Bucket: 'wardrobe-media-test',
            Key: 'users/uid-1/outfits/outfit_abc/render.png',
          },
        }),
      );

      mockSend.mockRejectedValueOnce(new Error('S3 unavailable'));
      await expect(
        deleteObjectBestEffort('users/uid-1/outfits/outfit_abc/render.png'),
      ).resolves.toBeUndefined();
    });
  });

  describe('outfitRenderObjectKey', () => {
    it('uses users/{userId}/outfits/{outfitId}/render.png', () => {
      expect(outfitRenderObjectKey('uid-1', 'outfit_abc')).toBe(
        'users/uid-1/outfits/outfit_abc/render.png',
      );
    });

    it('uses a unique renders/{renderId}.png key when a renderId is given', () => {
      expect(outfitRenderObjectKey('uid-1', 'outfit_abc', 'rend_new1abcd')).toBe(
        'users/uid-1/outfits/outfit_abc/renders/rend_new1abcd.png',
      );
    });

    it('rejects path-like ids', () => {
      expect(() => outfitRenderObjectKey('uid-1', '../secret')).toThrow(AppError);
      expect(() =>
        outfitRenderObjectKey('uid-1', 'outfit_abc', '../secret'),
      ).toThrow(AppError);
    });
  });

  describe('createPresignedGetUrl', () => {
    it('signs a private GetObject', async () => {
      mockGetSignedUrl.mockResolvedValue('https://signed.example/get');

      await expect(
        createPresignedGetUrl({ objectKey: 'users/uid/outfits/o1/render.png' }),
      ).resolves.toEqual({
        imageUrl: 'https://signed.example/get',
        expiresIn: PRESIGNED_URL_EXPIRES_IN,
      });

      const command = mockGetSignedUrl.mock.calls[0][1] as {
        input: Record<string, unknown>;
      };
      expect(command.input).toEqual({
        Bucket: 'wardrobe-media-test',
        Key: 'users/uid/outfits/o1/render.png',
      });
    });
  });

  describe('userMediaPrefix', () => {
    it('returns users/{uid}/', () => {
      expect(userMediaPrefix('firebase-uid-1')).toBe('users/firebase-uid-1/');
    });

    it('rejects path-like user ids so a wipe cannot escape the prefix', () => {
      expect(() => userMediaPrefix('../other')).toThrow(AppError);
      expect(() => userMediaPrefix('uid/../other')).toThrow(AppError);
      expect(() => userMediaPrefix('uid/extra')).toThrow(AppError);
    });
  });

  describe('deleteObjectsUnderUserPrefix', () => {
    it('lists and deletes only keys under users/{uid}/', async () => {
      mockSend
        .mockResolvedValueOnce({
          Contents: [
            { Key: 'users/uid-1/uploads/a.jpg' },
            { Key: 'users/uid-1/items/item_1/processed.png' },
            { Key: 'users/other/uploads/leak.jpg' },
          ],
          IsTruncated: false,
        })
        .mockResolvedValueOnce({
          Deleted: [
            { Key: 'users/uid-1/uploads/a.jpg' },
            { Key: 'users/uid-1/items/item_1/processed.png' },
          ],
        });

      await expect(deleteObjectsUnderUserPrefix('uid-1')).resolves.toEqual({
        deleted: 2,
        failed: 0,
      });

      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'ListObjectsV2',
          input: expect.objectContaining({
            Bucket: 'wardrobe-media-test',
            Prefix: 'users/uid-1/',
          }),
        }),
      );
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'DeleteObjects',
          input: {
            Bucket: 'wardrobe-media-test',
            Delete: {
              Objects: [
                { Key: 'users/uid-1/uploads/a.jpg' },
                { Key: 'users/uid-1/items/item_1/processed.png' },
              ],
              Quiet: false,
            },
          },
        }),
      );
    });

    it('counts individual object errors and continues', async () => {
      mockSend
        .mockResolvedValueOnce({
          Contents: [{ Key: 'users/uid-1/uploads/a.jpg' }],
          IsTruncated: false,
        })
        .mockResolvedValueOnce({
          Deleted: [],
          Errors: [{ Key: 'users/uid-1/uploads/a.jpg', Code: 'AccessDenied' }],
        });

      await expect(deleteObjectsUnderUserPrefix('uid-1')).resolves.toEqual({
        deleted: 0,
        failed: 1,
      });
    });

    it('does not throw when listing fails', async () => {
      mockSend.mockRejectedValueOnce(new Error('S3 unavailable'));

      await expect(deleteObjectsUnderUserPrefix('uid-1')).resolves.toEqual({
        deleted: 0,
        failed: 1,
      });
    });

    it('returns zeros when the prefix is already empty', async () => {
      mockSend.mockResolvedValueOnce({ Contents: [], IsTruncated: false });

      await expect(deleteObjectsUnderUserPrefix('uid-1')).resolves.toEqual({
        deleted: 0,
        failed: 0,
      });
      expect(mockSend).toHaveBeenCalledTimes(1);
    });
  });

  describe('deleteObjectsByKeys', () => {
    it('dedupes keys and deletes them in one batch under the limit', async () => {
      mockSend.mockResolvedValueOnce({
        Deleted: [
          { Key: 'users/uid-1/uploads/a.jpg' },
          { Key: 'users/uid-1/uploads/b.jpg' },
        ],
      });

      await expect(
        deleteObjectsByKeys([
          'users/uid-1/uploads/a.jpg',
          ' users/uid-1/uploads/a.jpg ',
          'users/uid-1/uploads/b.jpg',
          '',
        ]),
      ).resolves.toEqual({ deleted: 2, failed: 0 });

      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'DeleteObjects',
          input: {
            Bucket: 'wardrobe-media-test',
            Delete: {
              Objects: [
                { Key: 'users/uid-1/uploads/a.jpg' },
                { Key: 'users/uid-1/uploads/b.jpg' },
              ],
              Quiet: false,
            },
          },
        }),
      );
    });

    it('chunks at the S3 DeleteObjects limit', async () => {
      const keys = Array.from(
        { length: S3_DELETE_OBJECTS_LIMIT + 1 },
        (_, index) => `users/uid-1/uploads/${index}.jpg`,
      );
      mockSend
        .mockResolvedValueOnce({
          Deleted: keys.slice(0, S3_DELETE_OBJECTS_LIMIT).map((Key) => ({ Key })),
        })
        .mockResolvedValueOnce({
          Deleted: [{ Key: keys[S3_DELETE_OBJECTS_LIMIT] }],
        });

      await expect(deleteObjectsByKeys(keys)).resolves.toEqual({
        deleted: S3_DELETE_OBJECTS_LIMIT + 1,
        failed: 0,
      });
      expect(mockSend).toHaveBeenCalledTimes(2);
      const first = mockSend.mock.calls[0][0] as {
        input: { Delete?: { Objects?: Array<{ Key: string }> } };
      };
      expect(first.input.Delete?.Objects).toHaveLength(S3_DELETE_OBJECTS_LIMIT);
    });

    it('counts individual object errors and continues', async () => {
      mockSend.mockResolvedValueOnce({
        Deleted: [],
        Errors: [{ Key: 'users/uid-1/uploads/a.jpg', Code: 'AccessDenied' }],
      });

      await expect(
        deleteObjectsByKeys(['users/uid-1/uploads/a.jpg']),
      ).resolves.toEqual({ deleted: 0, failed: 1 });
    });
  });

  describe('deleteObjectsUnderAiProfilePrefix', () => {
    it('lists and deletes only keys under the Virtual Profile prefix', async () => {
      mockSend
        .mockResolvedValueOnce({
          Contents: [
            { Key: 'users/uid-1/ai-profiles/profile_abc/a.jpg' },
            { Key: 'users/uid-1/ai-profiles/other/leak.jpg' },
          ],
          IsTruncated: false,
        })
        .mockResolvedValueOnce({
          Deleted: [{ Key: 'users/uid-1/ai-profiles/profile_abc/a.jpg' }],
        });

      await expect(
        deleteObjectsUnderAiProfilePrefix('uid-1', 'profile_abc'),
      ).resolves.toEqual({
        deleted: 1,
        failed: 0,
      });

      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'ListObjectsV2',
          input: expect.objectContaining({
            Prefix: 'users/uid-1/ai-profiles/profile_abc/',
          }),
        }),
      );
    });
  });

  describe('getObjectBytes / putObjectBytes', () => {
    it('reads object bytes from the private media bucket', async () => {
      const bytes = Uint8Array.from([1, 2, 3]);
      mockSend.mockResolvedValue({
        Body: { transformToByteArray: async () => bytes },
        ContentType: 'image/jpeg',
      });

      await expect(getObjectBytes('users/uid/uploads/a.jpg')).resolves.toEqual({
        bytes,
        contentType: 'image/jpeg',
      });
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'GetObject',
          input: {
            Bucket: 'wardrobe-media-test',
            Key: 'users/uid/uploads/a.jpg',
          },
        }),
      );
    });

    it('writes processed bytes without deleting the original', async () => {
      mockSend.mockResolvedValue({});
      const body = Uint8Array.from([0x89, 0x50]);

      await putObjectBytes({
        objectKey: 'users/uid/items/item_1/processed.png',
        body,
        contentType: 'image/png',
      });

      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          _op: 'PutObject',
          input: {
            Bucket: 'wardrobe-media-test',
            Key: 'users/uid/items/item_1/processed.png',
            Body: body,
            ContentType: 'image/png',
          },
        }),
      );
    });
  });
});
