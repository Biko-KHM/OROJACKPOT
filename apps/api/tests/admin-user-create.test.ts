import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  adminCredFindUnique: vi.fn(),
  adminCredCreate: vi.fn(),
  adminCredUpdate: vi.fn().mockResolvedValue({}),
  userFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  auditLogCreate: vi.fn(),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  hashPassword: vi.fn().mockResolvedValue('hashed-pw'),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    adminCredential: {
      findUnique: mocks.adminCredFindUnique,
      create: mocks.adminCredCreate,
      update: mocks.adminCredUpdate,
    },
    user: {
      findUnique: mocks.userFindUnique,
      findFirst: mocks.userFindFirst,
      create: mocks.userCreate,
      update: mocks.userUpdate,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
    $transaction: async (cb: (tx: any) => Promise<any>) =>
      cb({
        adminCredential: { create: mocks.adminCredCreate },
        user: { create: mocks.userCreate, update: mocks.userUpdate },
        auditLog: { create: mocks.auditLogCreate },
      }),
  },
}));

vi.mock('../src/modules/auth/middleware.js', () => ({
  authenticateAdmin: (req: any, _res: any, next: any) => {
    req.admin = {
      id: 'superadmin-1',
      email: 'root@orojackpot.com',
      role: UserRole.SUPERADMIN,
      firstName: 'Root',
      lastName: 'Superadmin',
      mustChangePassword: false,
    };
    next();
  },
  authenticateCustomer: (_req: any, _res: any, next: any) => next(),
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../src/modules/auth/crypto.js', async () => {
  const actual = await vi.importActual<typeof import('../src/modules/auth/crypto.js')>(
    '../src/modules/auth/crypto.js',
  );
  return {
    ...actual,
    hashPassword: mocks.hashPassword,
    verifyPassword: vi.fn().mockResolvedValue(true),
    encryptTotpSecret: vi.fn(() => 'iv:tag:cipher'),
  };
});

vi.mock('otplib', () => ({
  generateSecret: vi.fn(() => 'JBSWY3DPEHPK3PXP'),
}));

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    del: mocks.cacheDel,
    delPattern: vi.fn().mockResolvedValue(undefined),
  },
  CACHE_KEYS: {
    USER_PROFILE: (id: string) => `user:profile:${id}`,
    ADMIN_OVERVIEW: 'cache:admin:overview',
  },
}));

vi.mock('../src/modules/telegram/client.js', () => ({
  getTelegramClient: vi.fn(),
}));

vi.mock('../src/modules/telegram/service.js', () => ({
  getTelegramModerationDiagnostics: vi.fn(),
  ensureTelegramWebhookAllowedUpdates: vi.fn(),
  getCleanMiniAppUrl: vi.fn(),
}));

import { AdminLoginRequestSchema } from '@tg-lottery/shared';
import { adminReviewRouter } from '../src/modules/admin-review/routes.js';
import { adminAuthRouter } from '../src/modules/auth/routes.js';
import { bootstrapSuperadmin } from '../src/modules/auth/service.js';

async function postJson(
  body: Record<string, unknown>,
): Promise<{ status: number; json: any }> {
  const app = express();
  app.use(express.json());
  app.use('/admin', adminReviewRouter);

  const server: HttpServer = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : 0;
    const response = await fetch(`http://127.0.0.1:${port}/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await response.json();
    return { status: response.status, json };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('POST /admin/users — ID or @Username Staff Account Creation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.adminCredFindUnique.mockResolvedValue(null);
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.auditLogCreate.mockResolvedValue({});
  });

  it('creates a SUPERADMIN cleanly from a numeric Telegram User ID and clears user profile cache', async () => {
    mocks.userCreate.mockResolvedValue({
      id: 'new-sa-1',
      telegramUserId: 6488956493n,
      username: 'lami_tg',
      firstName: 'Lami',
      lastName: 'Getch',
      role: UserRole.SUPERADMIN,
      adminCredential: { email: 'laml@gmail.com' },
    });

    const { status, json } = await postJson({
      telegramIdentifier: '6488956493',
      email: 'laml@gmail.com',
      password: 'llllllll',
      role: 'SUPERADMIN',
      firstName: 'Lami',
      lastName: 'Getch',
    });

    expect(status).toBe(201);
    expect(json).toMatchObject({
      id: 'new-sa-1',
      email: 'laml@gmail.com',
      firstName: 'Lami',
      lastName: 'Getch',
      telegramUserId: '6488956493',
      role: 'SUPERADMIN',
      mustChangePassword: true,
    });
    expect(mocks.cacheDel).toHaveBeenCalledWith('user:profile:new-sa-1');
  });

  it('creates an ADMIN/SUPERADMIN from @username when user has not opened Mini App yet using synthetic key >= 990000000000000', async () => {
    mocks.userCreate.mockImplementation(async ({ data }: any) => ({
      id: 'new-sa-username',
      telegramUserId: data.telegramUserId,
      username: data.username,
      firstName: data.firstName,
      lastName: data.lastName,
      role: data.role,
      adminCredential: { email: 'op@orojackpot.com' },
    }));

    const { status, json } = await postJson({
      telegramIdentifier: '@lami_operator',
      email: 'op@orojackpot.com',
      password: 'Password123',
      role: 'ADMIN',
      firstName: 'Lami',
      lastName: 'Operator',
    });

    expect(status).toBe(201);
    expect(json.username).toBe('lami_operator');
    expect(json.firstName).toBe('Lami');
    expect(json.lastName).toBe('Operator');
    expect(BigInt(json.telegramUserId) >= 990000000000000n).toBe(true);
  });

  it('elevates an existing customer matched case-insensitively by @username and applies mandatory first/last name', async () => {
    mocks.userFindFirst.mockResolvedValue({
      id: 'existing-cust-1',
      telegramUserId: 777666555n,
      username: 'AbebeOp',
      firstName: 'M',
      lastName: '',
      adminCredential: null,
    });
    mocks.userUpdate.mockImplementation(async ({ data }: any) => ({
      id: 'existing-cust-1',
      telegramUserId: 777666555n,
      username: data.username,
      firstName: data.firstName,
      lastName: data.lastName,
      role: UserRole.SUPERADMIN,
    }));

    const { status, json } = await postJson({
      telegramIdentifier: '@abebeop',
      email: 'abebe@orojackpot.com',
      password: 'Password123',
      role: 'SUPERADMIN',
      firstName: 'Abebe',
      lastName: 'Kebede',
    });

    expect(status).toBe(201);
    expect(json).toMatchObject({
      id: 'existing-cust-1',
      telegramUserId: '777666555',
      firstName: 'Abebe',
      lastName: 'Kebede',
      role: 'SUPERADMIN',
    });
    expect(mocks.adminCredCreate).toHaveBeenCalledTimes(1);
    expect(mocks.cacheDel).toHaveBeenCalledWith('user:profile:existing-cust-1');
  });

  it('rejects missing or whitespace-only firstName or lastName with 400 VALIDATION_ERROR', async () => {
    const missingBoth = await postJson({
      telegramIdentifier: '@op_noname',
      email: 'noname@orojackpot.com',
      password: 'Password123',
      role: 'ADMIN',
    });
    expect(missingBoth.status).toBe(400);
    expect(missingBoth.json.error.code).toBe('VALIDATION_ERROR');
    expect(missingBoth.json.error.message).toMatch(/First name and last name are required/i);

    const blankLastName = await postJson({
      telegramIdentifier: '@op_noname',
      email: 'noname@orojackpot.com',
      password: 'Password123',
      role: 'SUPERADMIN',
      firstName: 'Dawit',
      lastName: '   ',
    });
    expect(blankLastName.status).toBe(400);
    expect(blankLastName.json.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects malformed Telegram identifiers with 400 VALIDATION_ERROR', async () => {
    const { status, json } = await postJson({
      telegramIdentifier: '@invalid user!!',
      email: 'bad@orojackpot.com',
      password: 'Password123',
      role: 'ADMIN',
      firstName: 'Invalid',
      lastName: 'User',
    });

    expect(status).toBe(400);
    expect(json.error.code).toBe('VALIDATION_ERROR');
  });

  it('allows 4-character passwords on POST /admin/auth/change-password and AdminLoginRequestSchema while rejecting < 4 chars', async () => {
    expect(AdminLoginRequestSchema.safeParse({ email: 'op@test.com', password: 'pass' }).success).toBe(true);
    expect(AdminLoginRequestSchema.safeParse({ email: 'op@test.com', password: '123' }).success).toBe(false);

    const app = express();
    app.use(express.json());
    app.use('/admin/auth', adminAuthRouter);
    mocks.adminCredFindUnique.mockResolvedValue({ userId: 'superadmin-1', passwordHash: 'hashed' });
    mocks.adminCredUpdate.mockResolvedValue({});

    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      const badRes = await fetch(`http://127.0.0.1:${port}/admin/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: '123' }),
      });
      expect(badRes.status).toBe(400);

      const okRes = await fetch(`http://127.0.0.1:${port}/admin/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'pass' }),
      });
      expect(okRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces currentPassword when mustChangePassword is false, rejects identical password, and accepts 4-char simple passwords cleanly', async () => {
    const { hashPassword } = await vi.importActual<typeof import('../src/modules/auth/crypto.js')>(
      '../src/modules/auth/crypto.js',
    );
    const currentHash = await hashPassword('OldPass123');
    const app = express();
    app.use(express.json());
    app.use('/admin/auth', adminAuthRouter);

    mocks.adminCredFindUnique.mockResolvedValue({
      userId: 'superadmin-1',
      passwordHash: currentHash,
      mustChangePassword: false,
    });
    mocks.adminCredUpdate.mockResolvedValue({});

    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      // 1. Missing currentPassword on active (mustChangePassword: false) account -> 400
      const missingCurRes = await fetch(`http://127.0.0.1:${port}/admin/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'abcd' }),
      });
      expect(missingCurRes.status).toBe(400);
      const missingJson = await missingCurRes.json();
      expect(missingJson.error.code).toBe('CURRENT_PASSWORD_REQUIRED');

      // 2. Reusing same password -> 400
      const sameRes = await fetch(`http://127.0.0.1:${port}/admin/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'OldPass123', newPassword: 'OldPass123' }),
      });
      expect(sameRes.status).toBe(400);

      // 3. Valid currentPassword + 4-character lowercase password ('test') -> 200 with rotated tokens
      const okRes = await fetch(`http://127.0.0.1:${port}/admin/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'OldPass123', newPassword: 'test' }),
      });
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson.success).toBe(true);
      expect(okJson.passwordUpdatedAt).toBeTruthy();
      expect(okJson.sessionToken).toBeTruthy();
      expect(okJson.csrfToken).toBeTruthy();
      expect(okJson.sessionsRevoked).toBe(true);
      expect(mocks.adminCredUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'superadmin-1' },
          data: expect.objectContaining({
            mustChangePassword: false,
            failedAttempts: 0,
            lockedUntil: null,
            passwordUpdatedAt: expect.any(Date),
          }),
        }),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('bootstrapSuperadmin preserves a manually rotated passwordHash when passwordUpdatedAt is already set', async () => {
    mocks.adminCredFindUnique.mockResolvedValue({
      userId: 'root-id',
      email: 'admin@orojackpot.com',
      passwordHash: 'custom-rotated-hash',
      passwordUpdatedAt: new Date('2026-12-14T08:00:00.000Z'),
      user: { id: 'root-id', role: UserRole.SUPERADMIN },
    });

    await bootstrapSuperadmin();

    expect(mocks.adminCredUpdate).not.toHaveBeenCalled();
  });
});
