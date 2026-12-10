import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  userFindMany: vi.fn(),
  userUpsert: vi.fn(),
  userUpdate: vi.fn(),
  reservationUpdateMany: vi.fn(),
  auditLogCreate: vi.fn(),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  emitAdminCustomersUpdated: vi.fn(),
  sendMessage: vi.fn().mockResolvedValue({ message_id: 1, chat: { id: '1' } }),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    user: {
      findUnique: mocks.userFindUnique,
      findFirst: mocks.userFindFirst,
      findMany: mocks.userFindMany,
      upsert: mocks.userUpsert,
      update: mocks.userUpdate,
    },
    reservation: {
      updateMany: mocks.reservationUpdateMany,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
  },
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

vi.mock('../src/realtime/socket.js', () => ({
  emitAdminCustomersUpdated: mocks.emitAdminCustomersUpdated,
  emitDrawStarted: vi.fn(),
  emitLotteryNumbersChanged: vi.fn(),
  emitLotteryUpdated: vi.fn(),
  emitNotificationNew: vi.fn(),
  emitPaymentApproved: vi.fn(),
  emitPaymentRejected: vi.fn(),
  emitWalletUpdated: vi.fn(),
  emitWinnerAnnounced: vi.fn(),
}));

vi.mock('../src/modules/telegram/client.js', () => ({
  getTelegramClient: () => ({
    sendMessage: mocks.sendMessage,
  }),
  TelegramApiError: class TelegramApiError extends Error {},
  TelegramRateLimitError: class TelegramRateLimitError extends Error {},
}));

vi.mock('../src/modules/auth/telegram.js', () => ({
  verifyTelegramInitData: vi.fn(() => ({
    telegramUserId: 777888999n,
    username: 'real_tg_player',
    firstName: 'Hana',
    lastName: 'Bekele',
    authDate: Math.floor(Date.now() / 1000),
  })),
  TelegramAuthError: class TelegramAuthError extends Error {},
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
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

import { handleStartCommand } from '../src/modules/telegram/service.js';
import { authenticateTelegramCustomer } from '../src/modules/auth/service.js';
import { adminReviewRouter } from '../src/modules/admin-review/routes.js';
import {
  normalizeCustomerSupportTelegram,
  updatePlatformSettingsState,
  getPlatformSettings,
} from '../src/modules/platform/settings.js';

describe('Real Customer Registration via Bot /start & Mini App + Admin Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.userFindMany.mockResolvedValue([]);
    mocks.auditLogCreate.mockResolvedValue({});
  });

  it('registers real Telegram user on /start bot command and emits customers:updated', async () => {
    mocks.userUpsert.mockResolvedValue({
      id: 'cust-bot-1',
      telegramUserId: 555666777n,
      username: 'abebe_player',
      firstName: 'Abebe',
      lastName: 'Tadesse',
      role: UserRole.CUSTOMER,
    });

    await handleStartCommand(555666777, {
      id: 555666777,
      is_bot: false,
      username: 'abebe_player',
      first_name: 'Abebe',
      last_name: 'Tadesse',
    });

    expect(mocks.userUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { telegramUserId: 555666777n },
        create: expect.objectContaining({
          telegramUserId: 555666777n,
          username: 'abebe_player',
          firstName: 'Abebe',
          lastName: 'Tadesse',
          role: UserRole.CUSTOMER,
        }),
      }),
    );
    expect(mocks.cacheDel).toHaveBeenCalledWith('cache:admin:overview');
    expect(mocks.emitAdminCustomersUpdated).toHaveBeenCalledWith({
      userId: 'cust-bot-1',
      source: 'bot',
      isNew: true,
    });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('preserves existing ADMIN/SUPERADMIN official first & last name when they open Mini App or /start', async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: 'staff-1',
      telegramUserId: 777888999n,
      username: 'old_tg',
      firstName: 'Dawit',
      lastName: 'Getachew',
      role: UserRole.SUPERADMIN,
      isBlocked: false,
    });
    mocks.userUpsert.mockResolvedValue({
      id: 'staff-1',
      telegramUserId: 777888999n,
      username: 'real_tg_player',
      firstName: 'Dawit',
      lastName: 'Getachew',
      role: UserRole.SUPERADMIN,
      adminCredential: { email: 'dawit@lottery.et' },
    });

    await authenticateTelegramCustomer('mock-init-data');

    expect(mocks.userUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          firstName: 'Dawit',
          lastName: 'Getachew',
        }),
      }),
    );
  });

  it('emits customers:updated when a brand-new customer opens the Mini App', async () => {
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userUpsert.mockResolvedValue({
      id: 'cust-miniapp-1',
      telegramUserId: 777888999n,
      username: 'real_tg_player',
      firstName: 'Hana',
      lastName: 'Bekele',
      role: UserRole.CUSTOMER,
      adminCredential: null,
    });

    await authenticateTelegramCustomer('mock-init-data');

    expect(mocks.cacheDel).toHaveBeenCalledWith('cache:admin:overview');
    expect(mocks.emitAdminCustomersUpdated).toHaveBeenCalledWith({
      userId: 'cust-miniapp-1',
      source: 'miniapp',
      isNew: true,
    });
  });

  it('queries up to 500 real customers by default in GET /admin/customers (no 50-row cutoff)', async () => {
    mocks.userFindMany.mockResolvedValue([
      {
        id: 'real-cust-1',
        telegramUserId: 6465017236n,
        username: 'bornsinner32',
        firstName: 'Z_TENACIOUS',
        lastName: null,
        isBlocked: false,
        createdAt: new Date('2026-11-27T21:25:24.000Z'),
        reservations: [],
        _count: { reservations: 1, auditLogs: 2 },
      },
    ]);

    const app = express();
    app.use('/admin', adminReviewRouter);
    const server: HttpServer = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/admin/customers`);
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json).toHaveLength(1);
      expect(json[0]).toMatchObject({
        id: 'real-cust-1',
        username: 'bornsinner32',
        telegramUserId: '6465017236',
      });
      expect(mocks.userFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ role: UserRole.CUSTOMER }),
          take: 500,
        }),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('normalizes Customer Support Telegram handle saved in settings for Contact redirect links', () => {
    expect(normalizeCustomerSupportTelegram('orojackpotsupport')).toBe('@orojackpotsupport');
    expect(normalizeCustomerSupportTelegram('@orojackpotsupport')).toBe('@orojackpotsupport');
    expect(normalizeCustomerSupportTelegram('https://t.me/abera_support')).toBe('@abera_support');
    expect(normalizeCustomerSupportTelegram('https://t.me/+InviteHash123')).toBe('https://t.me/+InviteHash123');

    updatePlatformSettingsState({ customerSupportTelegram: 'https://t.me/custom_equb_help' });
    expect(getPlatformSettings().customerSupportTelegram).toBe('@custom_equb_help');
  });
});
