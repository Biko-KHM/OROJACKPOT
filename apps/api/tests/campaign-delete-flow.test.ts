import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LotteryStatus, NumberStatus } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  lotteryUpdate: vi.fn(),
  lotteryDelete: vi.fn(),
  numberClaimUpdateMany: vi.fn(),
  lotteryNumberUpdateMany: vi.fn(),
  lotteryNumberDeleteMany: vi.fn(),
  channelPostDeleteMany: vi.fn(),
  drawDeleteMany: vi.fn(),
  drawCommitmentDeleteMany: vi.fn(),
  reservationFindMany: vi.fn(),
  refundDeleteMany: vi.fn(),
  paymentSubmissionFindMany: vi.fn(),
  paymentReviewDeleteMany: vi.fn(),
  paymentSubmissionDeleteMany: vi.fn(),
  numberClaimDeleteMany: vi.fn(),
  reservationItemDeleteMany: vi.fn(),
  reservationDeleteMany: vi.fn(),
  auditLogCreate: vi.fn(),
  cacheDel: vi.fn(),
  emitLotteryUpdated: vi.fn(),
}));

vi.mock('../src/db/index.js', () => {
  const tx = {
    lottery: { update: mocks.lotteryUpdate, delete: mocks.lotteryDelete },
    numberClaim: { updateMany: mocks.numberClaimUpdateMany, deleteMany: mocks.numberClaimDeleteMany },
    lotteryNumber: { updateMany: mocks.lotteryNumberUpdateMany, deleteMany: mocks.lotteryNumberDeleteMany },
    channelPost: { deleteMany: mocks.channelPostDeleteMany },
    draw: { deleteMany: mocks.drawDeleteMany },
    drawCommitment: { deleteMany: mocks.drawCommitmentDeleteMany },
    reservation: { findMany: mocks.reservationFindMany, deleteMany: mocks.reservationDeleteMany },
    refund: { deleteMany: mocks.refundDeleteMany },
    paymentSubmission: { findMany: mocks.paymentSubmissionFindMany, deleteMany: mocks.paymentSubmissionDeleteMany },
    paymentReview: { deleteMany: mocks.paymentReviewDeleteMany },
    reservationItem: { deleteMany: mocks.reservationItemDeleteMany },
    auditLog: { create: mocks.auditLogCreate },
  };
  return {
    prisma: {
      lottery: { findUnique: mocks.lotteryFindUnique },
      auditLog: { create: mocks.auditLogCreate },
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
});

vi.mock('../src/modules/cache/index.js', () => ({
  cache: { del: mocks.cacheDel },
  CACHE_KEYS: {
    ALL_LOTTERIES: 'all_lotteries',
    OPEN_LOTTERIES: 'open_lotteries',
    ADMIN_OVERVIEW: 'admin_overview',
    LOTTERY: (id: string) => `lottery_${id}`,
    NUMBERS_SUMMARY: (id: string) => `summary_${id}`,
  },
}));

vi.mock('../src/realtime/socket.js', () => ({
  emitAdminCustomersUpdated: vi.fn(),
  emitLotteryNumbersChanged: vi.fn(),
  emitLotteryUpdated: mocks.emitLotteryUpdated,
  emitWinnerAnnounced: vi.fn(),
}));

vi.mock('../src/modules/lotteries/storage.js', () => ({
  deleteCampaignImageFromSupabase: vi.fn().mockResolvedValue(true),
}));

import { archiveLottery, deleteLottery } from '../src/modules/lotteries/service.js';

describe('Direct campaign Delete & Deleted permanent cleanup (mocked DB)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheDel.mockResolvedValue(undefined);
    mocks.auditLogCreate.mockResolvedValue({});
    mocks.numberClaimUpdateMany.mockResolvedValue({ count: 0 });
    mocks.lotteryNumberUpdateMany.mockResolvedValue({ count: 0 });
    mocks.channelPostDeleteMany.mockResolvedValue({ count: 0 });
    mocks.drawDeleteMany.mockResolvedValue({ count: 0 });
    mocks.drawCommitmentDeleteMany.mockResolvedValue({ count: 0 });
    mocks.reservationFindMany.mockResolvedValue([]);
    mocks.lotteryNumberDeleteMany.mockResolvedValue({ count: 0 });
    mocks.lotteryDelete.mockResolvedValue({});
  });

  const makeLottery = (status: LotteryStatus) => ({
    id: 'lot-direct-del-1',
    slug: 'direct-del',
    title: 'Direct Delete Test',
    description: null,
    prizeDescription: 'House',
    imageUrl: null,
    currency: 'ETB',
    ticketPriceMinor: 500000n,
    numberStart: 1,
    numberEnd: 5000,
    holdMinutes: 10,
    status,
    paymentInstructions: null,
    winningNumber: null,
    drawVideoUrl: null,
    drawLiveUrl: null,
    createdBy: 'admin-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  it('allows direct soft-delete (archiveLottery) from OPEN status and releases unconfirmed holds', async () => {
    mocks.lotteryFindUnique.mockResolvedValue(makeLottery(LotteryStatus.OPEN));
    mocks.lotteryUpdate.mockResolvedValue(makeLottery(LotteryStatus.ARCHIVED));

    const result = await archiveLottery('lot-direct-del-1', 'admin-1', 'req-1');

    expect(result.status).toBe(LotteryStatus.ARCHIVED);
    expect(mocks.lotteryNumberUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          lotteryId: 'lot-direct-del-1',
          status: { in: [NumberStatus.HELD, NumberStatus.PENDING_REVIEW] },
        },
        data: { status: NumberStatus.AVAILABLE },
      }),
    );
    expect(mocks.emitLotteryUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ status: LotteryStatus.ARCHIVED }),
    );
  });

  it('allows direct soft-delete from COMPLETED and allows permanent delete from CANCELLED/ARCHIVED', async () => {
    mocks.lotteryFindUnique.mockResolvedValueOnce(makeLottery(LotteryStatus.COMPLETED));
    mocks.lotteryUpdate.mockResolvedValueOnce(makeLottery(LotteryStatus.ARCHIVED));

    const softDel = await archiveLottery('lot-direct-del-1', 'admin-1');
    expect(softDel.status).toBe(LotteryStatus.ARCHIVED);

    mocks.lotteryFindUnique.mockResolvedValueOnce(makeLottery(LotteryStatus.CANCELLED));
    const permDel = await deleteLottery('lot-direct-del-1', 'admin-1');
    expect(permDel).toMatchObject({
      success: true,
      message: expect.stringContaining('permanently erased'),
    });
    expect(mocks.lotteryDelete).toHaveBeenCalledWith({ where: { id: 'lot-direct-del-1' } });
  });
});
