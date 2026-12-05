import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  reservationFindUnique: vi.fn(),
  reservationFindMany: vi.fn(),
  reservationCount: vi.fn(),
  lotteryFindUnique: vi.fn(),
  prismaQueryRaw: vi.fn(),
  transaction: vi.fn(),
  auditCreate: vi.fn(),
  outboxCreate: vi.fn(),
  expireHolds: vi.fn(),
  clearSummaryCache: vi.fn(),
  cacheSet: vi.fn(),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    reservation: {
      findUnique: mocks.reservationFindUnique,
      findMany: mocks.reservationFindMany,
      count: mocks.reservationCount,
    },
    lottery: { findUnique: mocks.lotteryFindUnique },
    $queryRaw: mocks.prismaQueryRaw,
    $transaction: mocks.transaction,
    auditLog: { create: mocks.auditCreate },
    outboxEvent: { create: mocks.outboxCreate },
  },
}));

vi.mock('../src/worker/expireHolds.js', () => ({
  expireHolds: mocks.expireHolds,
}));

vi.mock('../src/modules/lotteries/service.js', () => ({
  clearSummaryCache: mocks.clearSummaryCache,
}));

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: vi.fn().mockResolvedValue(null),
    set: mocks.cacheSet.mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
  },
  CACHE_KEYS: {
    ACTIVE_HOLD: (userId: string) => `cache:active-hold:${userId}`,
  },
}));

import {
  createReservation,
  getUserConfirmedTickets,
  ReservationError,
} from '../src/modules/reservations/service.js';
import { ReservationStatus } from '@prisma/client';

const LOTTERY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

const baseLottery = {
  id: LOTTERY_ID,
  slug: 'fast-hold-draw',
  title: 'Fast Equb',
  status: 'OPEN',
  currency: 'ETB',
  ticketPriceMinor: 10000n,
  numberStart: 0,
  numberEnd: 1999,
  holdMinutes: 10,
  startsAt: null,
  endsAt: null,
  prizeDescription: '20k Prize',
  paymentInstructions: '{"accounts":[]}',
};

describe('createReservation fast-path & expired-hold retry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue({ id: USER_ID, isBlocked: false, role: 'CUSTOMER' });
    mocks.reservationFindUnique.mockResolvedValue(null);
    mocks.lotteryFindUnique.mockResolvedValue(baseLottery);
    mocks.prismaQueryRaw.mockResolvedValue([
      { awaiting_count: 0, pending_count: 0, expired_count: 0, confirmed_count: 0 },
    ]);
    mocks.auditCreate.mockResolvedValue({});
    mocks.outboxCreate.mockResolvedValue({});
  });

  it('fast-path skips blocking expireHolds() and reserves atomically in parallel', async () => {
    const now = new Date();
    mocks.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([
          { id: 'num-1', number_value: 7, status: 'AVAILABLE' },
          { id: 'num-2', number_value: 12, status: 'AVAILABLE' },
        ]),
        reservation: {
          create: vi.fn().mockResolvedValue({
            id: 'res-fast-1',
            publicReference: 'RES-FAST-1',
            userId: USER_ID,
            lotteryId: LOTTERY_ID,
            status: 'AWAITING_PAYMENT',
            currency: 'ETB',
            unitPriceMinor: 10000n,
            ticketCount: 2,
            totalAmountMinor: 20000n,
            holdExpiresAt: new Date(now.getTime() + 600_000),
            submittedAt: null,
            createdAt: now,
            updatedAt: now,
          }),
        },
        lotteryNumber: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        reservationItem: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
        numberClaim: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
      };
      return cb(tx);
    });

    const res = await createReservation({
      lotteryId: LOTTERY_ID,
      userId: USER_ID,
      numbers: [12, 7],
      idempotencyKey: 'fast-key-1',
    });

    expect(res.id).toBe('res-fast-1');
    expect(res.status).toBe('AWAITING_PAYMENT');
    expect(res.ticketCount).toBe(2);
    expect(res.items.map((i) => i.numberValueSnapshot)).toEqual([7, 12]);
    // Critical: expireHolds must NOT block normal reservations
    expect(mocks.expireHolds).not.toHaveBeenCalled();
    expect(mocks.clearSummaryCache).toHaveBeenCalledWith(LOTTERY_ID);
  });

  it('sweeps expired holds and retries once when encountering a stale HELD number', async () => {
    const now = new Date();
    let txAttempt = 0;
    mocks.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      txAttempt++;
      const statusForAttempt = txAttempt === 1 ? 'HELD' : 'AVAILABLE';
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'num-7', number_value: 7, status: statusForAttempt }]),
        reservation: {
          create: vi.fn().mockResolvedValue({
            id: 'res-retried',
            publicReference: 'RES-RETRY',
            userId: USER_ID,
            lotteryId: LOTTERY_ID,
            status: 'AWAITING_PAYMENT',
            currency: 'ETB',
            unitPriceMinor: 10000n,
            ticketCount: 1,
            totalAmountMinor: 10000n,
            holdExpiresAt: new Date(now.getTime() + 600_000),
            submittedAt: null,
            createdAt: now,
            updatedAt: now,
          }),
        },
        lotteryNumber: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        reservationItem: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
        numberClaim: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return cb(tx);
    });
    mocks.expireHolds.mockResolvedValue({ expiredCount: 1, releasedClaimsCount: 1, affectedLotteryIds: [LOTTERY_ID] });

    const res = await createReservation({
      lotteryId: LOTTERY_ID,
      userId: USER_ID,
      numbers: [7],
      idempotencyKey: 'retry-key-1',
    });

    expect(txAttempt).toBe(2);
    expect(mocks.expireHolds).toHaveBeenCalledTimes(1);
    expect(res.id).toBe('res-retried');

    // If sweep freed 0 holds, conflict throws cleanly without infinite loops
    mocks.expireHolds.mockResolvedValueOnce({ expiredCount: 0, releasedClaimsCount: 0, affectedLotteryIds: [] });
    mocks.transaction.mockImplementationOnce(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'num-7', number_value: 7, status: 'HELD' }]),
      }),
    );

    await expect(
      createReservation({
        lotteryId: LOTTERY_ID,
        userId: USER_ID,
        numbers: [7],
        idempotencyKey: 'retry-key-2',
      }),
    ).rejects.toThrow(ReservationError);
  });

  it('getUserConfirmedTickets supports multi-status filtering including PENDING_REVIEW and CONFIRMED', async () => {
    const now = new Date();
    mocks.reservationFindMany.mockResolvedValueOnce([
      {
        id: 'res-review-1',
        publicReference: 'RES-REV-1',
        userId: USER_ID,
        lotteryId: LOTTERY_ID,
        status: ReservationStatus.PENDING_REVIEW,
        currency: 'ETB',
        unitPriceMinor: 10000n,
        ticketCount: 1,
        totalAmountMinor: 10000n,
        holdExpiresAt: null,
        submittedAt: now,
        reviewedAt: null,
        rejectionReason: null,
        idempotencyKey: 'rev-1',
        createdAt: now,
        updatedAt: now,
        items: [{ id: 'i1', lotteryNumberId: 'ln1', numberValueSnapshot: 15, unitPriceMinor: 10000n }],
        lottery: {
          id: LOTTERY_ID,
          title: 'Fast Equb',
          slug: 'fast-equb',
          status: 'OPEN',
          prizeDescription: '20k Prize',
          ticketPriceMinor: 10000n,
          holdMinutes: 10,
          paymentInstructions: null,
          draws: [],
        },
      },
    ]);

    const res = await getUserConfirmedTickets(USER_ID, [
      ReservationStatus.PENDING_REVIEW,
      ReservationStatus.CONFIRMED,
    ]);

    expect(mocks.reservationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: USER_ID,
          status: { in: [ReservationStatus.PENDING_REVIEW, ReservationStatus.CONFIRMED] },
        },
      }),
    );
    expect(res).toHaveLength(1);
    expect(res[0]?.status).toBe('PENDING_REVIEW');
  });
});
