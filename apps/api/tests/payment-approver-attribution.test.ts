import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  lotteryCount: vi.fn(),
  paymentSubmissionCount: vi.fn(),
  paymentSubmissionFindMany: vi.fn(),
  reservationAggregate: vi.fn(),
  reservationFindMany: vi.fn(),
  numberClaimCount: vi.fn(),
  outboxEventCount: vi.fn(),
  lotteryNumberFindMany: vi.fn(),
  userCount: vi.fn(),
  userFindMany: vi.fn(),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: {
      count: mocks.lotteryCount,
    },
    paymentSubmission: {
      count: mocks.paymentSubmissionCount,
      findMany: mocks.paymentSubmissionFindMany,
    },
    reservation: {
      aggregate: mocks.reservationAggregate,
      findMany: mocks.reservationFindMany,
    },
    numberClaim: {
      count: mocks.numberClaimCount,
    },
    outboxEvent: {
      count: mocks.outboxEventCount,
    },
    lotteryNumber: {
      findMany: mocks.lotteryNumberFindMany,
    },
    user: {
      count: mocks.userCount,
      findMany: mocks.userFindMany,
    },
  },
}));

vi.mock('../src/modules/auth/middleware.js', () => ({
  authenticateAdmin: (req: any, _res: any, next: any) => {
    req.admin = {
      id: 'superadmin-viewer',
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

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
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

import { adminReviewRouter } from '../src/modules/admin-review/routes.js';

async function getJson(path: string): Promise<{ status: number; json: any }> {
  const app = express();
  app.use(express.json());
  app.use('/admin', adminReviewRouter);

  const server: HttpServer = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : 0;
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    const json = await response.json();
    return { status: response.status, json };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Admin-Only Payment Approver Accountability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindMany.mockResolvedValue([]);
    mocks.lotteryCount.mockResolvedValue(1);
    mocks.paymentSubmissionCount.mockResolvedValue(2);
    mocks.reservationAggregate.mockResolvedValue({ _sum: { totalAmountMinor: 50000n } });
    mocks.numberClaimCount.mockResolvedValue(4);
    mocks.outboxEventCount.mockResolvedValue(0);
    mocks.userCount.mockResolvedValue(10);
  });

  it('includes Superadmin/Admin approver identity in GET /admin/payment-submissions', async () => {
    mocks.paymentSubmissionFindMany.mockResolvedValue([
      {
        id: 'sub-approved-1',
        reservationId: 'res-1',
        submittedBy: 'cust-1',
        originalFilename: 'receipt.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 2048n,
        fileSha256: 'hash-abc',
        claimedAmountMinor: 50000n,
        paymentReference: 'CBE-9911',
        status: 'APPROVED',
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
        reservation: {
          id: 'res-1',
          publicReference: 'RES-9911',
          totalAmountMinor: 50000n,
          ticketCount: 2,
          status: 'CONFIRMED',
          lotteryId: 'lot-1',
          lottery: { title: 'Gold Draw', slug: 'gold-draw' },
          user: { username: 'buyer_tg', telegramUserId: 123456n },
          items: [{ numberValueSnapshot: 11 }, { numberValueSnapshot: 22 }],
          reviewedBy: 'sa-2',
          reviewedAt: new Date('2026-12-09T10:05:00.000Z'),
        },
        reviews: [
          {
            id: 'rev-1',
            reviewerId: 'sa-2',
            decision: 'APPROVED',
            reason: 'Verified via CBE statement',
            comparedWithBankRecord: true,
            createdAt: new Date('2026-12-09T10:05:00.000Z'),
            reviewer: {
              id: 'sa-2',
              firstName: 'Lami',
              lastName: 'Getch',
              username: 'lami_sa',
              role: UserRole.SUPERADMIN,
              adminCredential: { email: 'laml@gmail.com' },
            },
          },
        ],
      },
    ]);

    const { status, json } = await getJson('/admin/payment-submissions');
    expect(status).toBe(200);
    expect(json).toHaveLength(1);
    expect(json[0].approvedBy).toMatchObject({
      id: 'sa-2',
      displayName: 'Lami Getch',
      username: 'lami_sa',
      email: 'laml@gmail.com',
      role: 'SUPERADMIN',
      decision: 'APPROVED',
    });
    expect(json[0].reviews[0].reviewer).toMatchObject({
      displayName: 'Lami Getch',
      role: 'SUPERADMIN',
    });
  });

  it('batch-resolves reviewedByUser on GET /admin/reservations and approvedBy on GET /admin/lotteries/:id/inventory', async () => {
    mocks.reservationFindMany.mockResolvedValue([
      {
        id: 'res-2',
        publicReference: 'RES-8822',
        status: 'CONFIRMED',
        ticketCount: 1,
        totalAmountMinor: 10000n,
        holdExpiresAt: null,
        submittedAt: new Date('2026-12-09T11:00:00.000Z'),
        reviewedAt: new Date('2026-12-09T11:02:00.000Z'),
        reviewedBy: 'sa-3',
        lottery: { title: 'Silver Draw', slug: 'silver-draw' },
        user: { username: 'player2', telegramUserId: 654321n },
        items: [{ numberValueSnapshot: 44, lotteryNumberId: 'num-44' }],
        paymentSubmissions: [{ id: 'sub-2' }],
      },
    ]);

    mocks.userFindMany.mockResolvedValue([
      {
        id: 'sa-3',
        firstName: 'Mekdes',
        lastName: 'Alemu',
        username: 'mekdes_sa',
        role: UserRole.SUPERADMIN,
        adminCredential: { email: 'mekdes@orojackpot.com' },
      },
    ]);

    const resResp = await getJson('/admin/reservations');
    expect(resResp.status).toBe(200);
    expect(resResp.json[0].reviewedByUser).toMatchObject({
      id: 'sa-3',
      displayName: 'Mekdes Alemu',
      role: 'SUPERADMIN',
    });

    mocks.lotteryNumberFindMany.mockResolvedValue([
      {
        id: 'num-44',
        numberValue: 44,
        status: 'RESERVED',
        claims: [
          {
            expiresAt: null,
            reservation: {
              publicReference: 'RES-8822',
              status: 'CONFIRMED',
              reviewedBy: 'sa-3',
              reviewedAt: new Date('2026-12-09T11:02:00.000Z'),
              user: { username: 'player2', firstName: 'Abebe', telegramUserId: 654321n },
              paymentSubmissions: [{ paymentReference: 'Phone: 0911223344' }],
            },
          },
        ],
      },
    ]);

    const invResp = await getJson('/admin/lotteries/lot-1/inventory');
    expect(invResp.status).toBe(200);
    expect(mocks.lotteryNumberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 10000,
      }),
    );
    expect(invResp.json[0].activeClaim.approvedBy).toMatchObject({
      id: 'sa-3',
      displayName: 'Mekdes Alemu',
      role: 'SUPERADMIN',
    });

    // Also verifies review fallback when reservation.reviewedBy is absent on an approved ticket
    mocks.lotteryNumberFindMany.mockResolvedValue([
      {
        id: 'num-45',
        numberValue: 45,
        status: 'RESERVED',
        claims: [
          {
            expiresAt: null,
            reservation: {
              publicReference: 'RES-8823',
              status: 'CONFIRMED',
              reviewedBy: null,
              reviewedAt: null,
              user: { username: 'player3', firstName: 'Chaltu', telegramUserId: 654322n },
              paymentSubmissions: [
                {
                  paymentReference: 'Phone: 0911223355',
                  reviews: [{ reviewerId: 'sa-3', createdAt: new Date('2026-12-09T11:08:00.000Z') }],
                },
              ],
            },
          },
        ],
      },
    ]);

    const invFallbackResp = await getJson('/admin/lotteries/lot-1/inventory');
    expect(invFallbackResp.status).toBe(200);
    expect(invFallbackResp.json[0].activeClaim.approvedBy).toMatchObject({
      id: 'sa-3',
      displayName: 'Mekdes Alemu',
      role: 'SUPERADMIN',
    });
  });

  it('includes recentApprovedPayments with approver attribution and fallback in GET /admin/overview', async () => {
    mocks.paymentSubmissionFindMany.mockResolvedValue([
      {
        id: 'sub-ov-1',
        reservationId: 'res-ov-1',
        createdAt: new Date('2026-12-10T09:00:00.000Z'),
        reservation: {
          publicReference: 'RES-OV-001',
          totalAmountMinor: 200000n,
          ticketCount: 4,
          reviewedBy: 'sa-1',
          reviewedAt: new Date('2026-12-10T09:05:00.000Z'),
          lottery: { title: 'Abbaa Carraa' },
          user: { username: 'Milk2992', firstName: 'Milk', telegramUserId: 807034954n },
        },
        reviews: [
          {
            decision: 'APPROVED',
            createdAt: new Date('2026-12-10T09:05:00.000Z'),
            reviewer: {
              id: 'sa-1',
              firstName: 'Lami',
              lastName: 'Getch',
              username: 'lami_sa',
              role: UserRole.SUPERADMIN,
              adminCredential: { email: 'laml@gmail.com' },
            },
          },
        ],
      },
      {
        id: 'sub-ov-2',
        reservationId: 'res-ov-2',
        createdAt: new Date('2026-12-10T08:00:00.000Z'),
        reservation: {
          publicReference: 'RES-OV-002',
          totalAmountMinor: 100000n,
          ticketCount: 2,
          reviewedBy: 'sa-2',
          reviewedAt: new Date('2026-12-10T08:15:00.000Z'),
          lottery: { title: 'Abbaa Carraa' },
          user: { username: 'bornsinner32', firstName: 'Born', telegramUserId: 6465017236n },
        },
        reviews: [],
      },
    ]);

    mocks.userFindMany.mockResolvedValue([
      {
        id: 'sa-2',
        firstName: 'Mekdes',
        lastName: 'Alemu',
        username: 'mekdes_sa',
        role: UserRole.ADMIN,
        adminCredential: { email: 'mekdes@orojackpot.com' },
      },
    ]);

    const overviewResp = await getJson('/admin/overview');
    expect(overviewResp.status).toBe(200);
    expect(overviewResp.json.recentApprovedPayments).toHaveLength(2);
    expect(overviewResp.json.recentApprovedPayments[0]).toMatchObject({
      id: 'sub-ov-1',
      publicReference: 'RES-OV-001',
      lotteryTitle: 'Abbaa Carraa',
      ticketCount: 4,
      approvedBy: {
        id: 'sa-1',
        displayName: 'Lami Getch',
        role: 'SUPERADMIN',
      },
    });
    expect(overviewResp.json.recentApprovedPayments[1]).toMatchObject({
      id: 'sub-ov-2',
      publicReference: 'RES-OV-002',
      approvedBy: {
        id: 'sa-2',
        displayName: 'Mekdes Alemu',
        role: 'ADMIN',
      },
    });
  });
});
