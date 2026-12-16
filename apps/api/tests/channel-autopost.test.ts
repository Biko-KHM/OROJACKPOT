import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const mocks = vi.hoisted(() => ({
  auditLogFindFirst: vi.fn(),
  auditLogFindMany: vi.fn(),
  lotteryFindUnique: vi.fn(),
  lotteryFindMany: vi.fn().mockResolvedValue([]),
  lotteryNumberCount: vi.fn(),
  reservationItemFindMany: vi.fn(),
  channelPostFindFirst: vi.fn().mockResolvedValue(null),
  channelPostFindMany: vi.fn(),
  channelPostCreate: vi.fn(),
  channelPostDelete: vi.fn(),
  sendMessage: vi.fn(),
  getMe: vi.fn(),
  getChatMember: vi.fn(),
  deleteMessage: vi.fn(),
  deleteMessageWithResult: vi.fn(),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    auditLog: {
      findFirst: mocks.auditLogFindFirst,
      findMany: mocks.auditLogFindMany,
    },
    lottery: {
      findUnique: mocks.lotteryFindUnique,
      findMany: mocks.lotteryFindMany,
    },
    lotteryNumber: { count: mocks.lotteryNumberCount },
    reservationItem: { findMany: mocks.reservationItemFindMany },
    channelPost: {
      findFirst: mocks.channelPostFindFirst,
      findMany: mocks.channelPostFindMany,
      create: mocks.channelPostCreate,
      delete: mocks.channelPostDelete,
    },
  },
}));

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    delPattern: vi.fn().mockResolvedValue(undefined),
    setNx: vi.fn().mockResolvedValue(true),
  },
  CACHE_KEYS: {
    PLATFORM_SETTINGS: 'platform:settings',
    OPEN_LOTTERIES: 'cache:lotteries:open',
    ALL_LOTTERIES: 'cache:lotteries:all',
    LOTTERY: (id: string) => `cache:lottery:${id}`,
    NUMBERS_SUMMARY: (id: string) => `cache:lottery:${id}:numbers-summary`,
    BOT_DEDUP: (id: number) => `bot:dedup:${id}`,
  },
}));

import {
  setTelegramClient,
  resetTelegramClient,
  ITelegramClient,
  TelegramApiError,
  TelegramRateLimitError,
} from '../src/modules/telegram/client.js';
import {
  updateChannelProgressPost,
  triggerManualChannelSync,
  getAllActiveChannelSyncStatuses,
  resetChannelSyncStateForTests,
  cleanupExpiredChannelPosts,
  runScheduledChannelAutopost,
  handleStartCommand,
} from '../src/modules/telegram/service.js';
import { processOutboxEvent } from '../src/worker/outboxProcessor.js';
import { reconcileChannelPosts } from '../src/worker/reconcileChannel.js';
import {
  updatePlatformSettingsState,
  normalizeTelegramChannelTarget,
} from '../src/modules/platform/settings.js';

describe('Telegram Group/Channel Sync, Autopost Details & 24h Auto-Delete', () => {
  const mockClient: Partial<ITelegramClient> = {
    sendMessage: mocks.sendMessage,
    getMe: mocks.getMe,
    getChatMember: mocks.getChatMember,
    deleteMessage: mocks.deleteMessage,
    deleteMessageWithResult: mocks.deleteMessageWithResult,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetChannelSyncStateForTests();
    setTelegramClient(mockClient as ITelegramClient);
    updatePlatformSettingsState({ telegramChannelId: '' });
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@abera_ekub_group' },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      {
        details: { telegramChannelId: '@abera_ekub_group' },
      },
    ]);
    mocks.getMe.mockResolvedValue({ id: 999, is_bot: true, first_name: 'EkubBot', username: 'abera_bot' });
    mocks.getChatMember.mockResolvedValue({ status: 'administrator' });
    mocks.channelPostFindMany.mockResolvedValue([]);
    mocks.channelPostCreate.mockImplementation(async ({ data }: any) => ({ id: 'cp-new', ...data }));
    mocks.channelPostDelete.mockResolvedValue({});
    mocks.deleteMessageWithResult.mockResolvedValue({ ok: true });
    mocks.deleteMessage.mockResolvedValue(true);
  });

  afterAll(() => {
    resetTelegramClient();
  });

  it('normalizes group URLs, @usernames, and numeric group IDs while rejecting invite links', () => {
    expect(normalizeTelegramChannelTarget('https://t.me/abera_ekub_group')).toEqual({
      target: '@abera_ekub_group',
      isInviteLink: false,
    });
    expect(normalizeTelegramChannelTarget('abera_ekub_group')).toEqual({
      target: '@abera_ekub_group',
      isInviteLink: false,
    });
    expect(normalizeTelegramChannelTarget('-1001987654321')).toEqual({
      target: '-1001987654321',
      isInviteLink: false,
    });
    expect(normalizeTelegramChannelTarget('https://t.me/+SecretInviteHash').isInviteLink).toBe(true);
  });

  it('loads configured Telegram group from DB, autoposts all numbers (taken with phone or fallback name/username, untaken as Hinqabamne, no #), and tracks 24h post', async () => {
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@abera_ekub_group', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-1',
      slug: '9pm-perfume',
      title: '9pm perfume',
      prizeDescription: 'One Dozen perfume',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 5,
      status: 'OPEN',
    });
    mocks.lotteryNumberCount
      .mockResolvedValueOnce(3) // RESERVED
      .mockResolvedValueOnce(0); // HELD

    mocks.reservationItemFindMany.mockResolvedValue([
      {
        numberValueSnapshot: 2,
        reservation: {
          user: { telegramUserId: 11111n, username: 'abebe_u', firstName: 'Abebe', lastName: null },
          paymentSubmissions: [{ paymentReference: 'Name: Abebe • Phone: 0912345678' }],
        },
      },
      {
        numberValueSnapshot: 4,
        reservation: {
          user: { telegramUserId: 22222n, username: 'chaltu_u', firstName: 'Chaltu', lastName: null },
          paymentSubmissions: [],
        },
      },
      {
        numberValueSnapshot: 5,
        reservation: {
          user: { telegramUserId: 33333n, username: 'biko_u', firstName: null, lastName: null },
          paymentSubmissions: [],
        },
      },
    ]);

    mocks.sendMessage.mockResolvedValue({
      message_id: 777,
      chat: { id: -1001987654321 },
    });

    const res = await updateChannelProgressPost('lot-1', { force: true });

    expect(res.success).toBe(true);
    expect(res.channelConfigured).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);

    const [chatId, messageHtml, sendOptions] = mocks.sendMessage.mock.calls[0]!;
    expect(chatId).toBe('@abera_ekub_group');
    // Minimal autopost: omits extra details (Remaining, Sold, Progress, Prize, Price, Status)
    expect(messageHtml).not.toContain('Remaining Tickets:');
    expect(messageHtml).not.toContain('Sold Tickets:');
    expect(messageHtml).not.toContain('Grand Prize:');
    expect(messageHtml).not.toContain('Ticket Price:');
    expect(messageHtml).not.toContain('Progress:');

    // No '#' prefix on ticket numbers; untaken labeled Hinqabamne / አልተያዘም; reserved tickets show phone numbers only (never buyer name or @username)
    expect(messageHtml).not.toContain('<b>#');
    expect(messageHtml).toContain('<b>1</b> - Hinqabamne / አልተያዘም');
    expect(messageHtml).toContain('<b>2</b> - <code>0912345678</code>');
    expect(messageHtml).not.toContain('<b>2</b> - <code>Abebe</code>');
    expect(messageHtml).toContain('<b>3</b> - Hinqabamne / አልተያዘም');
    expect(messageHtml).toContain('<b>4</b> - Reserved');
    expect(messageHtml).toContain('<b>5</b> - Reserved');
    expect(messageHtml).not.toContain('Chaltu');
    expect(messageHtml).not.toContain('@biko_u');
    expect(sendOptions).toEqual(
      expect.objectContaining({
        reply_markup: expect.objectContaining({
          inline_keyboard: [[expect.objectContaining({ text: '🎟 Pick Lucky Numbers' })]],
        }),
      }),
    );

    expect(mocks.channelPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lotteryId: 'lot-1',
          chatId: -1001987654321n,
          messageId: 777n,
          postType: 'PROGRESS',
        }),
      }),
    );
  });

  it('never drops saved telegramChannelId on non-explicit partial settings updates unless explicitly cleared', () => {
    updatePlatformSettingsState({ telegramChannelId: '@bikoandlami', explicitChannelUpdate: true });
    // Partial update (like toggling moderation) omits telegramChannelId -> must preserve @bikoandlami
    const afterToggle = updatePlatformSettingsState({ autoDeleteLinks: false });
    expect(afterToggle.telegramChannelId).toBe('@bikoandlami');

    // Non-explicit empty telegramChannelId must also preserve @bikoandlami
    const afterNonExplicitEmpty = updatePlatformSettingsState({ telegramChannelId: '' });
    expect(afterNonExplicitEmpty.telegramChannelId).toBe('@bikoandlami');

    // Explicit clear by Superadmin updates/clears it cleanly
    const afterExplicitClear = updatePlatformSettingsState({
      telegramChannelId: '',
      explicitChannelUpdate: true,
    });
    expect(afterExplicitClear.telegramChannelId).toBe('');
  });

  it('auto-migrates chat ID when Telegram reports group upgraded to supergroup', async () => {
    updatePlatformSettingsState({ telegramChannelId: '-400112233' });
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-2',
      slug: 'car-draw',
      title: 'Car Draw',
      prizeDescription: 'Toyota Corolla',
      ticketPriceMinor: 50000n,
      numberStart: 1,
      numberEnd: 50,
      status: 'OPEN',
    });
    mocks.lotteryNumberCount.mockResolvedValue(0);
    mocks.reservationItemFindMany.mockResolvedValue([]);

    mocks.sendMessage
      .mockRejectedValueOnce(
        new TelegramApiError(400, 'Bad Request: group chat was upgraded to a supergroup chat', -1002233445566),
      )
      .mockResolvedValueOnce({
        message_id: 888,
        chat: { id: -1002233445566 },
      });

    const res = await updateChannelProgressPost('lot-2', { force: true });

    expect(res.success).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls[1]![0]).toBe('-1002233445566');
  });

  it('deletes Telegram autoposts older than 24 hours via cleanupExpiredChannelPosts()', async () => {
    const expiredDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    mocks.channelPostFindMany.mockResolvedValue([
      {
        id: 'cp-expired-1',
        lotteryId: 'lot-1',
        chatId: -1001987654321n,
        messageId: 501n,
        postType: 'PROGRESS',
        lastPublishedAt: expiredDate,
      },
    ]);

    const res = await cleanupExpiredChannelPosts();

    expect(res.checkedCount).toBe(1);
    expect(res.deletedCount).toBe(1);
    expect(mocks.deleteMessageWithResult).toHaveBeenCalledWith('-1001987654321', 501);
    expect(mocks.channelPostDelete).toHaveBeenCalledWith({ where: { id: 'cp-expired-1' } });
  });

  it('reads configured @username from DB on Sync Channel, verifies bot Admin role, and blocks non-admin cleanly', async () => {
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@abera_group_live', explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@abera_group_live', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-admin-check',
      slug: 'house-round',
      title: 'House Round',
      prizeDescription: 'House Prize',
      ticketPriceMinor: 20000n,
      numberStart: 1,
      numberEnd: 100,
      status: 'OPEN',
    });
    mocks.lotteryNumberCount.mockResolvedValue(0);
    mocks.reservationItemFindMany.mockResolvedValue([]);

    // 1. Not an admin yet -> returns clear actionable error and does not post
    mocks.getChatMember.mockResolvedValueOnce({ status: 'member' });
    const nonAdminRes = await updateChannelProgressPost('lot-admin-check', { force: true });
    expect(nonAdminRes.success).toBe(false);
    expect(nonAdminRes.channelConfigured).toBe(true);
    expect(nonAdminRes.error).toContain('not an Administrator');
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    // 2. Promoted to Administrator -> posts directly to @abera_group_live
    mocks.getChatMember.mockResolvedValueOnce({ status: 'administrator' });
    mocks.sendMessage.mockResolvedValueOnce({ message_id: 999, chat: { id: -100555666777 } });
    const adminRes = await updateChannelProgressPost('lot-admin-check', { force: true });
    expect(adminRes.success).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledWith('@abera_group_live', expect.any(String), expect.any(Object));
  });

  it('places Pick Lucky Numbers CTA & footer ONLY on the final chunk after all numbers are listed, and never double-posts chunk 0', async () => {
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-multichunk',
      slug: 'mega-round',
      title: 'Mega Round',
      prizeDescription: 'Mega Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 260,
      status: 'OPEN',
    });
    mocks.lotteryNumberCount.mockResolvedValue(0);
    mocks.reservationItemFindMany.mockResolvedValue([]);

    let seq = 1000;
    mocks.sendMessage.mockImplementation(async () => ({
      message_id: seq++,
      chat: { id: -100999888777 },
    }));

    const res = await updateChannelProgressPost('lot-multichunk', { force: true });
    expect(res.success).toBe(true);

    const calls = mocks.sendMessage.mock.calls;
    expect(calls.length).toBeGreaterThan(1);

    // First and intermediate chunks: NO reply_markup and NO footer text; also verify number 1 appears exactly once overall
    let chunk0CountWithNumber1 = 0;
    for (let i = 0; i < calls.length; i++) {
      const [_target, text, options] = calls[i]!;
      if (String(text).includes('<b>1</b> - Hinqabamne / አልተያዘም')) {
        chunk0CountWithNumber1++;
      }
      if (i < calls.length - 1) {
        expect(options).toBeUndefined();
      } else {
        expect(options).toEqual(
          expect.objectContaining({
            reply_markup: expect.objectContaining({
              inline_keyboard: [[expect.objectContaining({ text: '🎟 Pick Lucky Numbers' })]],
            }),
          }),
        );
        expect(String(text)).toContain('<b>260</b> - Hinqabamne / አልተያዘም');
      }
    }
    expect(chunk0CountWithNumber1).toBe(1);
  });

  it('deduplicates concurrent sync triggers and retries 429 on failing chunk without resending chunk 0', async () => {
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-concurrent-sync',
      slug: 'conc-round',
      title: 'Concurrent Round',
      prizeDescription: 'Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 260,
      status: 'OPEN',
    });
    mocks.lotteryNumberCount.mockResolvedValue(0);
    mocks.reservationItemFindMany.mockResolvedValue([]);

    let callIdx = 0;
    mocks.sendMessage.mockImplementation(async () => {
      callIdx++;
      // Fail once with 429 on chunk 2 (callIdx === 2) to ensure only chunk 2 is retried, never chunk 0
      if (callIdx === 2) {
        throw new TelegramRateLimitError(1, 'Too Many Requests: retry after 1');
      }
      return {
        message_id: 2000 + callIdx,
        chat: { id: -100111222333 },
      };
    });

    const [r1, r2] = await Promise.all([
      updateChannelProgressPost('lot-concurrent-sync', { force: true }),
      updateChannelProgressPost('lot-concurrent-sync', { force: true }),
    ]);

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);

    // Number 1 (chunk 0) was only sent ONCE even across two parallel sync invocations + a 429 on chunk 2!
    const number1Calls = mocks.sendMessage.mock.calls.filter(([, text]) =>
      String(text).includes('<b>1</b> - Hinqabamne / አልተያዘም'),
    );
    expect(number1Calls).toHaveLength(1);
  });

  it('never posts New Payment Submission for Review to the Telegram group and removes SHA-256 from DRAW_ANNOUNCEMENT', async () => {
    updatePlatformSettingsState({ telegramChannelId: '@bikoandlami', explicitChannelUpdate: true });

    await processOutboxEvent({
      id: 'evt-pay-1',
      eventType: 'ADMIN_NOTIFICATION',
      payload: {
        type: 'PAYMENT_SUBMISSION_RECEIVED',
        lotteryId: 'lot-1',
        submissionId: 'sub-999',
        ticketCount: 2,
        totalAmountMinor: '20000',
      },
    });
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    await processOutboxEvent({
      id: 'evt-draw-1',
      eventType: 'DRAW_ANNOUNCEMENT',
      payload: {
        lotteryTitle: '9pm perfume',
        prizeDescription: 'One Dozen perfume',
        winningNumber: 42,
        winnerName: 'Abebe Kebede',
        winners: [{ ticketNumber: 42, winnerName: 'Abebe Kebede', prizeLabel: '1st Prize' }],
        drawLiveUrl: 'https://t.me/bikoandlami/live',
        drawVideoUrl: 'tg:video-file-123',
        eligibleSetSha256: 'deadbeef123456',
      },
    });

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const [targetChat, drawMsg] = mocks.sendMessage.mock.calls[0]!;
    expect(targetChat).toBe('@bikoandlami');
    expect(drawMsg).toContain('Abebe Kebede');
    expect(drawMsg).toContain('#42');
    expect(drawMsg).toContain('https://t.me/bikoandlami/live');
    expect(drawMsg).toContain('Draw verification video attached');
    expect(drawMsg).not.toContain('SHA-256');
    expect(drawMsg).not.toContain('deadbeef123456');
  });

  it('never posts automatically on background outbox/reconcile/non-forced events; only manual Sync Channel posts reserved+approved phone numbers', async () => {
    updatePlatformSettingsState({ telegramChannelId: '@bikoandlami', explicitChannelUpdate: true });
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@bikoandlami', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-manual-only',
      slug: 'manual-only',
      title: 'Manual Sync Round',
      prizeDescription: 'Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 3,
      status: 'OPEN',
    });

    // Background triggers must NOT post
    await processOutboxEvent({
      id: 'evt-prog-1',
      eventType: 'PROGRESS_UPDATE',
      payload: { lotteryId: 'lot-manual-only' },
    });
    await processOutboxEvent({
      id: 'evt-camp-1',
      eventType: 'CAMPAIGN_ANNOUNCEMENT',
      payload: { lotteryId: 'lot-manual-only' },
    });
    await reconcileChannelPosts();
    await updateChannelProgressPost('lot-manual-only');
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    // Only manual Sync Channel (force: true) posts, and non-RESERVED numbers show Hinqabamne / አልተያዘም
    mocks.reservationItemFindMany.mockResolvedValue([
      {
        numberValueSnapshot: 1,
        lotteryNumber: { status: 'RESERVED' },
        reservation: {
          user: { telegramUserId: 111n, username: 'u1', firstName: 'Abebe', lastName: null },
          paymentSubmissions: [{ paymentReference: 'Name: Abebe • Phone: 0911223344' }],
        },
      },
      {
        numberValueSnapshot: 2,
        lotteryNumber: { status: 'HELD' },
        reservation: {
          user: { telegramUserId: 222n, username: 'u2', firstName: 'Kebede', lastName: null },
          paymentSubmissions: [{ paymentReference: 'Name: Kebede • Phone: 0922334455' }],
        },
      },
    ]);
    mocks.sendMessage.mockResolvedValueOnce({ message_id: 3333, chat: { id: -100123 } });

    const manualRes = await updateChannelProgressPost('lot-manual-only', { force: true });
    expect(manualRes.success).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const [, html] = mocks.sendMessage.mock.calls[0]!;
    expect(html).toContain('<b>1</b> - <code>0911223344</code>');
    expect(html).toContain('<b>2</b> - Hinqabamne / አልተያዘም');
    expect(html).toContain('<b>3</b> - Hinqabamne / አልተያዘም');
    expect(html).not.toContain('0922334455');
  });

  it('triggers scheduled autopost for open campaigns only when interval > 0, bot is admin, and interval has elapsed', async () => {
    const campaignDue = {
      id: 'lot-auto-due',
      slug: 'auto-due',
      title: 'Due Auto Campaign',
      prizeDescription: 'Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 2,
      status: 'OPEN',
    };
    const campaignRecent = {
      id: 'lot-auto-recent',
      slug: 'auto-recent',
      title: 'Recent Auto Campaign',
      prizeDescription: 'Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 2,
      status: 'OPEN',
    };

    // 1. When channelAutopostIntervalMinutes is 0 (default / manual only), scheduled runner does nothing
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '-1001987654321', channelAutopostIntervalMinutes: 0, explicitChannelUpdate: true },
    });
    const disabledRes = await runScheduledChannelAutopost();
    expect(disabledRes).toEqual({ checkedCount: 0, postedCount: 0, skippedReason: 'disabled' });
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    // 2. Configure 30-minute interval on a supergroup where bot is NOT admin yet -> skipped
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '-1001987654321', channelAutopostIntervalMinutes: 30, explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '-1001987654321', channelAutopostIntervalMinutes: 30, explicitChannelUpdate: true } },
    ]);
    mocks.getChatMember.mockResolvedValueOnce({ status: 'member' });
    const notAdminRes = await runScheduledChannelAutopost();
    expect(notAdminRes).toEqual({ checkedCount: 0, postedCount: 0, skippedReason: 'bot_not_admin' });
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    // 3. Bot is Admin -> campaign posted 10m ago is skipped, while campaign posted 40m ago is broadcast
    mocks.getChatMember.mockResolvedValue({ status: 'administrator' });
    mocks.lotteryFindMany.mockResolvedValue([campaignDue, campaignRecent]);
    mocks.lotteryFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'lot-auto-due' ? campaignDue : campaignRecent,
    );
    mocks.channelPostFindFirst.mockImplementation(async ({ where }: { where: { lotteryId: string } }) => {
      if (where.lotteryId === 'lot-auto-due') {
        return { lastPublishedAt: new Date(Date.now() - 40 * 60 * 1000) };
      }
      return { lastPublishedAt: new Date(Date.now() - 10 * 60 * 1000) };
    });
    mocks.reservationItemFindMany.mockResolvedValue([]);
    mocks.sendMessage.mockResolvedValue({ message_id: 5555, chat: { id: -1001987654321 } });

    const ranRes = await runScheduledChannelAutopost();
    expect(ranRes).toEqual({ checkedCount: 2, postedCount: 1 });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const [targetChat, bodyHtml] = mocks.sendMessage.mock.calls[0]!;
    expect(targetChat).toBe('-1001987654321');
    expect(bodyHtml).toContain('Due Auto Campaign');
    expect(bodyHtml).not.toContain('Recent Auto Campaign');
  });

  it('posts ALL 1-5000 numbers across ~49 chunks even after >15s Telegram 429 retry_after without cutting off at ~1497', async () => {
    vi.useFakeTimers();
    try {
      mocks.auditLogFindFirst.mockResolvedValue({
        details: { telegramChannelId: '-1001987654321', explicitChannelUpdate: true },
      });
      mocks.auditLogFindMany.mockResolvedValue([
        { details: { telegramChannelId: '-1001987654321', explicitChannelUpdate: true } },
      ]);
      mocks.lotteryFindUnique.mockResolvedValue({
        id: 'lot-5000',
        slug: 'abera-hailu-5000',
        title: 'ABERA HAILU ONLINE HOUSE',
        prizeDescription: '5000',
        ticketPriceMinor: 500000n,
        numberStart: 1,
        numberEnd: 5000,
        status: 'OPEN',
      });
      mocks.reservationItemFindMany.mockResolvedValue([]);

      let msgIdSeq = 5000;
      let hit429Once = false;
      mocks.sendMessage.mockImplementation(async (_chat: string, text: string) => {
        // Trigger a 25-second 429 rate limit right around chunk ~15 (~ticket 1497)
        if (!hit429Once && String(text).includes('<b>1497</b>')) {
          hit429Once = true;
          throw new TelegramRateLimitError(25, 'Too Many Requests: retry after 25');
        }
        return {
          message_id: msgIdSeq++,
          chat: { id: -1001987654321 },
        };
      });

      const syncPromise = updateChannelProgressPost('lot-5000', { force: true });
      await vi.runAllTimersAsync();
      const res = await syncPromise;

      expect(hit429Once).toBe(true);
      expect(res.success).toBe(true);
      expect(res.messagesSent).toBeGreaterThan(40);
      const sentTexts = mocks.sendMessage.mock.calls.map((c) => String(c[1]));
      expect(sentTexts.some((t) => t.includes('<b>1</b> - Hinqabamne / አልተያዘም'))).toBe(true);
      expect(sentTexts.some((t) => t.includes('<b>1497</b> - Hinqabamne / አልተያዘም'))).toBe(true);
      expect(sentTexts[sentTexts.length - 1]).toContain('<b>5000</b> - Hinqabamne / አልተያዘም');
      const finalOptions = mocks.sendMessage.mock.calls[mocks.sendMessage.mock.calls.length - 1]?.[2];
      expect(finalOptions).toEqual(
        expect.objectContaining({
          reply_markup: expect.objectContaining({
            inline_keyboard: [[expect.objectContaining({ text: '🎟 Pick Lucky Numbers' })]],
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggerManualChannelSync starts posting in background (surviving Mini App close) and rate-limits duplicate clicks within 1 minute', async () => {
    mocks.auditLogFindFirst.mockResolvedValue({
      details: { telegramChannelId: '@abera_ekub_group', explicitChannelUpdate: true },
    });
    mocks.auditLogFindMany.mockResolvedValue([
      { details: { telegramChannelId: '@abera_ekub_group', explicitChannelUpdate: true } },
    ]);
    mocks.lotteryFindUnique.mockResolvedValue({
      id: 'lot-bg-sync',
      slug: 'bg-sync',
      title: 'Background Sync House',
      prizeDescription: 'Prize',
      ticketPriceMinor: 10000n,
      numberStart: 1,
      numberEnd: 10,
      status: 'OPEN',
    });
    mocks.reservationItemFindMany.mockResolvedValue([]);

    let releaseBackgroundSend!: (value: unknown) => void;
    const deferredSend = new Promise((resolve) => {
      releaseBackgroundSend = resolve;
    });
    mocks.sendMessage.mockImplementation(() => deferredSend);

    // 1. First click returns immediately without awaiting slow Telegram HTTP calls
    const firstClick = await triggerManualChannelSync('lot-bg-sync');
    expect(firstClick).toMatchObject({
      ok: true,
      started: true,
      background: true,
      isPosting: true,
      channelConfigured: true,
      cooldownSeconds: 60,
    });

    // Active status endpoint sees job as posting
    const activeDuring = await getAllActiveChannelSyncStatuses();
    expect(activeDuring.active['lot-bg-sync']).toMatchObject({
      lotteryId: 'lot-bg-sync',
      isPosting: true,
      status: 'posting',
    });

    // 2. Second click while posting is in progress tells Superadmin it is still in progress & does NOT duplicate send
    const secondClick = await triggerManualChannelSync('lot-bg-sync');
    expect(secondClick).toMatchObject({
      ok: true,
      alreadyPosting: true,
      isPosting: true,
      rateLimited: true,
      channelConfigured: true,
    });
    expect(secondClick.message).toMatch(/still in progress/i);

    // Resolve background send -> completes cleanly and clears active posting state
    releaseBackgroundSend({ message_id: 9001, chat: { id: -100123 } });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);

    const activeAfter = await getAllActiveChannelSyncStatuses();
    expect(activeAfter.active['lot-bg-sync']).toBeUndefined();

    // 3. Even after posting finishes quickly (< 60s), another click within 1 minute stays rate-limited
    const thirdClick = await triggerManualChannelSync('lot-bg-sync');
    expect(thirdClick).toMatchObject({
      ok: true,
      alreadyPosting: false,
      isPosting: false,
      rateLimited: true,
    });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('routes /start play_<uuid> and /start mytickets deep links directly to Mini App web_app buttons', async () => {
    const lotteryUuid = '11223344-5566-4777-8888-99aabbccddee';
    mocks.lotteryFindUnique.mockResolvedValue({
      slug: 'house-round-7',
      title: 'Abera Hailu Online House #7',
    });

    await handleStartCommand(777888999, { id: 777888999, first_name: 'Miki' }, `play_${lotteryUuid.replace(/-/g, '')}`);

    expect(mocks.lotteryFindUnique).toHaveBeenCalledWith({
      where: { id: lotteryUuid },
      select: { slug: true, title: true },
    });
    const [chatPlay, htmlPlay, optsPlay] = mocks.sendMessage.mock.calls[0]!;
    expect(chatPlay).toBe(777888999);
    expect(String(htmlPlay)).toContain('Abera Hailu Online House #7');
    expect(optsPlay?.reply_markup?.inline_keyboard?.[0]?.[0]).toEqual(
      expect.objectContaining({
        text: '🎟 Pick Lucky Numbers',
        web_app: expect.objectContaining({
          url: expect.stringContaining('?lottery=house-round-7'),
        }),
      }),
    );

    mocks.sendMessage.mockClear();
    await handleStartCommand(777888999, { id: 777888999, first_name: 'Miki' }, 'mytickets');
    const [, , optsTickets] = mocks.sendMessage.mock.calls[0]!;
    expect(optsTickets?.reply_markup?.inline_keyboard?.[0]?.[0]).toEqual(
      expect.objectContaining({
        text: '🎫 Open My Tickets',
        web_app: expect.objectContaining({
          url: expect.stringContaining('?tab=tickets'),
        }),
      }),
    );
  });
});
