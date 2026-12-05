import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  lotteryUpdate: vi.fn(),
  drawCreate: vi.fn(),
  drawFindFirst: vi.fn(),
  drawUpdate: vi.fn(),
  auditLogCreate: vi.fn(),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: {
      findUnique: mocks.lotteryFindUnique,
      update: mocks.lotteryUpdate,
    },
    draw: {
      create: mocks.drawCreate,
      findFirst: mocks.drawFindFirst,
      update: mocks.drawUpdate,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
  },
}));

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: mocks.cacheGet,
    set: mocks.cacheSet,
    del: mocks.cacheDel,
    delPattern: vi.fn().mockResolvedValue(undefined),
  },
  CACHE_KEYS: {
    OPEN_LOTTERIES: 'cache:lotteries:open',
    ALL_LOTTERIES: 'cache:lotteries:all',
    LOTTERY: (id: string) => `cache:lottery:${id}`,
    NUMBERS_SUMMARY: (id: string) => `cache:lottery:${id}:numbers-summary`,
  },
}));

import { completeManualDraw, updateManualDrawWinners } from '../src/modules/lotteries/service.js';

const LOTTERY_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '88888888-8888-4888-8888-888888888888';

describe('Manual Draw Winners Persistence & Card Serialization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auditLogCreate.mockResolvedValue({});
  });

  it('stores superadmin-added primary winnerName and multiple winners in completeManualDraw and serializes latestDraw', async () => {
    const baseLottery = {
      id: LOTTERY_ID,
      slug: 'house-ekub-1',
      title: 'House Ekub Round 1',
      description: 'Monthly draw',
      prizeDescription: 'Brand New Villa',
      status: 'OPEN',
      currency: 'ETB',
      ticketPriceMinor: 50000n,
      numberStart: 1,
      numberEnd: 500,
      holdMinutes: 10,
      startsAt: null,
      endsAt: null,
      paymentInstructions: null,
      createdBy: ADMIN_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mocks.lotteryFindUnique.mockResolvedValue(baseLottery);
    mocks.lotteryUpdate.mockResolvedValue({ ...baseLottery, status: 'COMPLETED' });
    mocks.drawCreate.mockImplementation(async ({ data }: any) => ({
      id: 'draw-100',
      ...data,
      createdAt: new Date(),
    }));

    const res = await completeManualDraw({
      lotteryId: LOTTERY_ID,
      adminUserId: ADMIN_ID,
      winningNumber: 42,
      prizeLabel: '1st Grand Prize',
      winnerName: 'Abebe Kebede',
      winners: [{ ticketNumber: 88, winnerName: 'Chaltu Tadesse', prizeLabel: '2nd Prize' }],
    });

    expect(res.lottery.status).toBe('COMPLETED');
    expect(res.lottery.latestDraw.winningNumber).toBe(42);
    expect(res.lottery.latestDraw.winnerName).toBe('Abebe Kebede');
    expect(res.lottery.latestDraw.winners).toEqual([
      { ticketNumber: 42, winnerName: 'Abebe Kebede', prizeLabel: '1st Grand Prize' },
      { ticketNumber: 88, winnerName: 'Chaltu Tadesse', prizeLabel: '2nd Prize' },
    ]);
  });

  it('allows superadmin to add/update winners on an already completed draw via updateManualDrawWinners', async () => {
    const completedLottery = {
      id: LOTTERY_ID,
      slug: 'house-ekub-1',
      title: 'House Ekub Round 1',
      description: null,
      prizeDescription: 'Grand Prize',
      status: 'COMPLETED',
      currency: 'ETB',
      ticketPriceMinor: 50000n,
      numberStart: 1,
      numberEnd: 500,
      holdMinutes: 10,
      startsAt: null,
      endsAt: null,
      paymentInstructions: null,
      createdBy: ADMIN_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mocks.lotteryFindUnique.mockResolvedValue(completedLottery);
    mocks.drawFindFirst.mockResolvedValue({
      id: 'draw-existing',
      lotteryId: LOTTERY_ID,
      prizeLabel: 'Grand Prize',
      winningNumber: 42,
      drawOrder: 1,
      verificationProof: { type: 'MANUAL_OFFLINE_DRAW', winningNumber: 42 },
      createdAt: new Date(),
    });
    mocks.drawUpdate.mockImplementation(async ({ data }: any) => ({
      id: 'draw-existing',
      lotteryId: LOTTERY_ID,
      prizeLabel: data.prizeLabel,
      winningNumber: data.winningNumber,
      drawOrder: 1,
      verificationProof: data.verificationProof,
      createdAt: new Date(),
    }));

    const res = await updateManualDrawWinners({
      lotteryId: LOTTERY_ID,
      adminUserId: ADMIN_ID,
      winningNumber: 42,
      winnerName: 'Bikila Gemechu',
    });

    expect(res.lottery.latestDraw.winnerName).toBe('Bikila Gemechu');
    expect(res.lottery.latestDraw.winners).toEqual([
      { ticketNumber: 42, winnerName: 'Bikila Gemechu', prizeLabel: 'Grand Prize' },
    ]);
  });
});
