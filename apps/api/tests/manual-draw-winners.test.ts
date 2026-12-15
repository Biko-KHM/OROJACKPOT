import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  lotteryUpdate: vi.fn(),
  drawCreate: vi.fn(),
  drawFindFirst: vi.fn(),
  drawUpdate: vi.fn(),
  reservationItemFindFirst: vi.fn().mockResolvedValue(null),
  auditLogCreate: vi.fn(),
  auditLogFindFirst: vi.fn().mockResolvedValue(null),
  auditLogFindMany: vi.fn().mockResolvedValue([]),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  sendMessage: vi.fn().mockResolvedValue({ message_id: 901 }),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: {
      findUnique: mocks.lotteryFindUnique,
      findMany: vi.fn().mockResolvedValue([]),
      update: mocks.lotteryUpdate,
    },
    lotteryNumber: {
      groupBy: vi.fn().mockResolvedValue([]),
    },
    draw: {
      create: mocks.drawCreate,
      findFirst: mocks.drawFindFirst,
      findMany: vi.fn().mockResolvedValue([]),
      update: mocks.drawUpdate,
    },
    reservationItem: {
      findFirst: mocks.reservationItemFindFirst,
    },
    auditLog: {
      create: mocks.auditLogCreate,
      findFirst: mocks.auditLogFindFirst,
      findMany: mocks.auditLogFindMany,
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

import { completeManualDraw, updateManualDrawWinners, getLotteries } from '../src/modules/lotteries/service.js';
import { prisma } from '../src/db/index.js';
import {
  setTelegramClient,
  resetTelegramClient,
  ITelegramClient,
  TelegramApiError,
} from '../src/modules/telegram/client.js';
import { updatePlatformSettingsState } from '../src/modules/platform/settings.js';

const LOTTERY_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '88888888-8888-4888-8888-888888888888';

describe('Manual Draw Winners Persistence & Card Serialization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auditLogCreate.mockResolvedValue({});
    mocks.auditLogFindFirst.mockResolvedValue(null);
    mocks.auditLogFindMany.mockResolvedValue([]);
    updatePlatformSettingsState({ telegramChannelId: '', channelAutopostIntervalMinutes: 0, explicitChannelUpdate: true });
    resetTelegramClient();
  });

  afterAll(() => {
    resetTelegramClient();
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
      winnerPhone: '0911223344',
      winners: [
        { ticketNumber: 88, winnerName: 'Chaltu Tadesse', winnerPhone: '0922334455', prizeLabel: '2nd Prize' },
        { ticketNumber: 101, winnerName: 'Bikila Gemechu', winnerPhone: '0933445566', prizeLabel: '3rd Prize' },
      ],
    });

    expect(res.lottery.status).toBe('COMPLETED');
    expect(res.lottery.latestDraw.winningNumber).toBe(42);
    expect(res.lottery.latestDraw.winnerName).toBe('Abebe Kebede');
    expect(res.lottery.latestDraw.winnerPhone).toBe('0911223344');
    expect(res.lottery.latestDraw.winners).toEqual([
      { ticketNumber: 42, winnerName: 'Abebe Kebede', winnerPhone: '0911223344', prizeLabel: '1st Grand Prize' },
      { ticketNumber: 88, winnerName: 'Chaltu Tadesse', winnerPhone: '0922334455', prizeLabel: '2nd Prize' },
      { ticketNumber: 101, winnerName: 'Bikila Gemechu', winnerPhone: '0933445566', prizeLabel: '3rd Prize' },
    ]);

    // Verify public getLotteries omits raw phone numbers while includeContactPhone retains them without polluting public cache
    (prisma.lottery.findMany as any).mockResolvedValueOnce([{ ...baseLottery, status: 'COMPLETED' }]);
    (prisma.draw.findMany as any).mockResolvedValueOnce([res.draw]);
    const publicList = await getLotteries();
    expect(publicList[0].latestDraw.winnerPhone).toBeUndefined();
    expect(publicList[0].latestDraw.winners[0].winnerPhone).toBeUndefined();

    (prisma.lottery.findMany as any).mockResolvedValueOnce([{ ...baseLottery, status: 'COMPLETED' }]);
    (prisma.draw.findMany as any).mockResolvedValueOnce([res.draw]);
    const adminList = await getLotteries({ includeContactPhone: true });
    expect(adminList[0].latestDraw.winnerPhone).toBe('0911223344');
    expect(adminList[0].latestDraw.winners[1].winnerPhone).toBe('0922334455');
    expect(mocks.cacheSet).toHaveBeenCalledTimes(1); // Only public call sets OPEN_LOTTERIES cache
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

  it('automatically broadcasts winner announcements to Telegram group/channel on completeManualDraw and updateManualDrawWinners even when interval is manual-only (0)', async () => {
    const mockClient: Partial<ITelegramClient> = {
      sendMessage: mocks.sendMessage,
    };
    setTelegramClient(mockClient as ITelegramClient);

    mocks.auditLogFindFirst.mockResolvedValue({
      details: {
        telegramChannelId: '-1001987654321',
        channelAutopostIntervalMinutes: 0,
        explicitChannelUpdate: true,
      },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      {
        details: {
          telegramChannelId: '-1001987654321',
          channelAutopostIntervalMinutes: 0,
          explicitChannelUpdate: true,
        },
      },
    ]);

    const openLottery = {
      id: LOTTERY_ID,
      slug: 'house-ekub-auto-announce',
      title: 'Abera & Hailu Online House',
      description: null,
      prizeDescription: 'House & Car',
      status: 'OPEN',
      currency: 'ETB',
      ticketPriceMinor: 50000n,
      numberStart: 1,
      numberEnd: 500,
      holdMinutes: 10,
      startsAt: null,
      endsAt: null,
      paymentInstructions: null,
      drawVideoUrl: 'tg:video-abc-123',
      drawLiveUrl: 'https://t.me/bikoandlami/live',
      createdBy: ADMIN_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mocks.lotteryFindUnique.mockResolvedValue(openLottery);
    mocks.lotteryUpdate.mockResolvedValue({ ...openLottery, status: 'COMPLETED' });
    mocks.drawCreate.mockImplementation(async ({ data }: any) => ({
      id: 'draw-200',
      ...data,
      createdAt: new Date(),
    }));

    // 1. Complete Manual Draw -> automatically sends announcement (handles migrateToChatId cleanly)
    mocks.sendMessage
      .mockRejectedValueOnce(new TelegramApiError(400, 'Bad Request: group chat was upgraded to a supergroup chat', '-100999888777'))
      .mockResolvedValueOnce({ message_id: 7001 });

    const drawRes = await completeManualDraw({
      lotteryId: LOTTERY_ID,
      adminUserId: ADMIN_ID,
      winningNumber: 15,
      prizeLabel: '1st Grand Prize',
      winnerName: 'Abebe & Sons',
      winnerPhone: '0911223344',
      winners: [
        { ticketNumber: 99, winnerName: 'Mekdes Alemu', winnerPhone: '0955667788', prizeLabel: '2nd Prize' },
      ],
      drawVideoUrl: 'tg:video-abc-123',
      drawLiveUrl: 'https://t.me/bikoandlami/live',
    });

    expect(drawRes.channelBroadcast).toEqual({
      announced: true,
      target: '-100999888777',
    });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    const [migratedChatId, drawHtml] = mocks.sendMessage.mock.calls[1]!;
    expect(migratedChatId).toBe('-100999888777');
    expect(drawHtml).toContain('ONLINE HOUSE WINNER ANNOUNCED!');
    expect(drawHtml).toContain('Abera &amp; Hailu Online House');
    expect(drawHtml).toContain('Winner 1:');
    expect(drawHtml).toContain('Winner 2:');
    expect(drawHtml).toContain('#15');
    expect(drawHtml).toContain('Abebe &amp; Sons');
    expect(drawHtml).toContain('0911223344');
    expect(drawHtml).toContain('Mekdes Alemu');
    expect(drawHtml).toContain('0955667788');
    expect(drawHtml).toContain('https://t.me/bikoandlami/live');
    expect(drawHtml).toContain('Draw verification video attached');
    expect(drawHtml).not.toContain('SHA-256');

    // 2. Put/Update Winners on completed draw -> automatically announces update to channel too
    mocks.sendMessage.mockClear();
    mocks.sendMessage.mockResolvedValueOnce({ message_id: 7002 });
    mocks.lotteryFindUnique.mockResolvedValue({ ...openLottery, status: 'COMPLETED' });
    mocks.drawFindFirst.mockResolvedValue({
      id: 'draw-200',
      lotteryId: LOTTERY_ID,
      prizeLabel: '1st Grand Prize',
      winningNumber: 15,
      drawOrder: 1,
      verificationProof: { type: 'MANUAL_OFFLINE_DRAW', winningNumber: 15 },
      createdAt: new Date(),
    });
    mocks.drawUpdate.mockImplementation(async ({ data }: any) => ({
      id: 'draw-200',
      lotteryId: LOTTERY_ID,
      prizeLabel: data.prizeLabel,
      winningNumber: data.winningNumber,
      drawOrder: 1,
      verificationProof: data.verificationProof,
      createdAt: new Date(),
    }));

    const updateRes = await updateManualDrawWinners({
      lotteryId: LOTTERY_ID,
      adminUserId: ADMIN_ID,
      winningNumber: 15,
      winnerName: 'Chaltu Bekele',
    });

    expect(updateRes.channelBroadcast).toEqual({
      announced: true,
      target: '-100999888777',
    });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const [updateChat, updateHtml] = mocks.sendMessage.mock.calls[0]!;
    expect(updateChat).toBe('-100999888777');
    expect(updateHtml).toContain('Chaltu Bekele');
    expect(updateHtml).toContain('#15');
  });
});
