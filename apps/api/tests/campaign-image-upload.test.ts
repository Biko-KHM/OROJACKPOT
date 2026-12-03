import '../src/config/index.js';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { prisma } from '../src/db/index.js';
import { UserRole } from '@prisma/client';
import { signAdminSessionToken, generateCsrfToken } from '../src/modules/auth/crypto.js';
import * as storageModule from '../src/modules/lotteries/storage.js';

describe('Campaign Image Multipart FormData Upload Route', () => {
  const adminId = '00000000-0000-4000-8000-000000000099';
  const csrfToken = generateCsrfToken();
  const sessionToken = signAdminSessionToken(
    { id: adminId, email: 'uploadadmin@orojackpot.com', role: UserRole.ADMIN },
    csrfToken,
  );
  const adminCookie = `admin_session=${sessionToken}`;

  beforeAll(() => {
    vi.spyOn(prisma.adminCredential, 'findUnique').mockResolvedValue({
      id: 'cred-upload-1',
      userId: adminId,
      email: 'uploadadmin@orojackpot.com',
      passwordHash: 'hash',
      mustChangePassword: false,
      lockedUntil: null,
      user: {
        id: adminId,
        telegramUserId: BigInt(1315281002),
        role: UserRole.ADMIN,
        username: 'uploadadmin',
        firstName: 'Upload',
        lastName: 'Admin',
        isBlocked: false,
      },
    } as never);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  it('1. Rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .post('/admin/lotteries/upload-image')
      .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'test.jpg');

    expect(res.status).toBe(401);
  });

  it('2. Accepts standard multipart/form-data FormData ("file" field) and preserves filename and MIME type', async () => {
    const uploadSpy = vi
      .spyOn(storageModule, 'uploadCampaignImageToSupabase')
      .mockResolvedValue({
        url: 'https://supabase.example.co/storage/v1/object/public/campaign-images/banner.png',
        storagePath: 'banner.png',
        bucket: 'campaign-images',
        fileSizeBytes: 12,
        mimeType: 'image/png',
      });

    try {
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

      const res = await request(app)
        .post('/admin/lotteries/upload-image')
        .set('Cookie', adminCookie)
        .set('x-csrf-token', csrfToken)
        .attach('file', pngHeader, { filename: 'my_banner.png', contentType: 'image/png' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.url).toBe(
        'https://supabase.example.co/storage/v1/object/public/campaign-images/banner.png',
      );
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const [receivedBuffer, receivedFilename, receivedMime] = uploadSpy.mock.calls[0]!;
      expect(Buffer.compare(receivedBuffer, pngHeader)).toBe(0);
      expect(receivedFilename).toBe('my_banner.png');
      expect(receivedMime).toBe('image/png');
    } finally {
      uploadSpy.mockRestore();
    }
  });

  it('3. Auto-provisions missing Supabase bucket (NoSuchBucket / 404) and retries upload cleanly', async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevBucket = process.env.SUPABASE_STORAGE_BUCKET;
    process.env.SUPABASE_URL = 'https://mock-proj.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-key';
    process.env.SUPABASE_STORAGE_BUCKET = 'campaign-images';

    let uploadAttempts = 0;
    let bucketCreateCalled = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = url.toString();
      if (u.endsWith('/storage/v1/bucket')) {
        bucketCreateCalled = true;
        return new Response(JSON.stringify({ name: 'campaign-images' }), { status: 200 });
      }
      if (u.includes('/storage/v1/object/campaign-images/')) {
        uploadAttempts++;
        if (uploadAttempts === 1) {
          return new Response(
            JSON.stringify({ statusCode: '404', error: 'Bucket not found', code: 'NoSuchBucket' }),
            { status: 400 },
          );
        }
        return new Response(JSON.stringify({ Key: 'campaign-images/test.png' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    try {
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      const result = await storageModule.uploadCampaignImageToSupabase(pngHeader, 'test.png', 'image/png');
      expect(bucketCreateCalled).toBe(true);
      expect(uploadAttempts).toBe(2);
      expect(result.url).toContain('https://mock-proj.supabase.co/storage/v1/object/public/campaign-images/');
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevBucket === undefined) delete process.env.SUPABASE_STORAGE_BUCKET;
      else process.env.SUPABASE_STORAGE_BUCKET = prevBucket;
    }
  });
});
