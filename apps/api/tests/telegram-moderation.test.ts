import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { prisma } from '../src/db/index.js';
import { config } from '../src/config/index.js';
import {
  setTelegramClient,
  resetTelegramClient,
  ITelegramClient,
} from '../src/modules/telegram/client.js';
import {
  updateDeduplicator,
  clearModerationCache,
  containsLink,
  ensureTelegramWebhookAllowedUpdates,
  ensureTelegramMenuButton,
  getCleanMiniAppUrl,
  getTelegramModerationDiagnostics,
  clearTelegramModerationDiagnostics,
} from '../src/modules/telegram/service.js';
import {
  updatePlatformSettingsState,
  refreshPlatformSettingsFromStore,
} from '../src/modules/platform/settings.js';
import { cache, CACHE_KEYS } from '../src/modules/cache/index.js';
import {
  signAdminSessionToken,
  generateCsrfToken,
} from '../src/modules/auth/crypto.js';
import { UserRole } from '@prisma/client';

class MockModerationTelegramClient implements ITelegramClient {
  public deletedMessages: Array<{ chatId: string; messageId: number }> = [];
  public memberRoles = new Map<string, string>();
  public getChatMemberCalls = 0;
  public failNextDeleteCount = 0;
  public nextDeleteError: string | null = null;
  public webhookInfo: { url?: string; allowed_updates?: string[] } = {};
  public setWebhookCalls: Array<{ url: string; allowed_updates?: string[] }> = [];
  public chatMenuButton: { type: string; text?: string; web_app?: { url: string } } = { type: 'default' };
  public setChatMenuButtonCalls: Array<{ type: 'web_app'; text: string; web_app: { url: string } }> = [];

  async sendMessage(chatId: string | number | bigint, text: string) {
    return { message_id: 1, chat: { id: chatId.toString() }, text };
  }
  async editMessageText(chatId: string | number | bigint, messageId: number | bigint, text: string) {
    return { message_id: Number(messageId), chat: { id: chatId.toString() }, text };
  }
  async answerCallbackQuery() {
    return true;
  }
  async sendPhoto() {
    return { file_id: 'photo', message_id: 1 };
  }
  async sendVideo() {
    return { file_id: 'video', message_id: 1 };
  }
  async sendDocument() {
    return { file_id: 'doc', message_id: 1 };
  }
  async getFile(fileId: string) {
    return { file_id: fileId, file_path: 'file.jpg', file_size: 100 };
  }
  async downloadFile() {
    return Buffer.from('');
  }
  async getMe() {
    return { id: 999888777, is_bot: true, first_name: 'OroJackpotBot', username: 'orojackpot_bot' };
  }
  async getChat(chatId: string | number | bigint) {
    return { id: chatId, type: 'supergroup', title: 'Oro Group' };
  }
  async getChatMember(chatId: string | number | bigint, userId: number | bigint) {
    this.getChatMemberCalls++;
    const role = this.memberRoles.get(`${chatId.toString()}:${userId.toString()}`) || 'member';
    return {
      status: role,
      can_post_messages: role === 'administrator' || role === 'creator',
      can_edit_messages: role === 'administrator' || role === 'creator',
    };
  }
  async deleteMessageWithResult(
    chatId: string | number | bigint,
    messageId: number | bigint,
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.failNextDeleteCount > 0) {
      this.failNextDeleteCount--;
      return {
        ok: false,
        error: this.nextDeleteError || "Telegram API Error 400: Bad Request: message can't be deleted",
      };
    }
    this.deletedMessages.push({
      chatId: chatId.toString(),
      messageId: Number(messageId),
    });
    return { ok: true };
  }
  async deleteMessage(chatId: string | number | bigint, messageId: number | bigint): Promise<boolean> {
    const res = await this.deleteMessageWithResult(chatId, messageId);
    return res.ok;
  }
  async getWebhookInfo() {
    return this.webhookInfo;
  }
  async setWebhook(url: string, options?: { secret_token?: string; allowed_updates?: string[] }) {
    this.setWebhookCalls.push({ url, allowed_updates: options?.allowed_updates });
    return true;
  }
  async getChatMenuButton() {
    return this.chatMenuButton;
  }
  async setChatMenuButton(menuButton: { type: 'web_app'; text: string; web_app: { url: string } }) {
    this.setChatMenuButtonCalls.push(menuButton);
    this.chatMenuButton = menuButton;
    return true;
  }

  reset() {
    this.deletedMessages = [];
    this.memberRoles.clear();
    this.getChatMemberCalls = 0;
    this.failNextDeleteCount = 0;
    this.nextDeleteError = null;
    this.webhookInfo = {};
    this.setWebhookCalls = [];
    this.chatMenuButton = { type: 'default' };
    this.setChatMenuButtonCalls = [];
  }
}

describe('Telegram Group Moderation & Instant Settings Toggles', () => {
  const mockTelegram = new MockModerationTelegramClient();
  const superadminId = '00000000-0000-4000-8000-000000000001';
  const csrfToken = generateCsrfToken();
  const sessionToken = signAdminSessionToken(
    { id: superadminId, email: 'superadmin@orojackpot.com', role: UserRole.SUPERADMIN },
    csrfToken,
  );
  const superadminCookie = `admin_session=${sessionToken}`;

  beforeAll(() => {
    setTelegramClient(mockTelegram);
    // Avoid writing mock settings test events into production Supabase DB
    vi.spyOn(prisma.adminCredential, 'findUnique').mockResolvedValue({
      id: 'cred-1',
      userId: superadminId,
      email: 'superadmin@orojackpot.com',
      passwordHash: 'hash',
      mustChangePassword: false,
      lockedUntil: null,
      user: {
        id: superadminId,
        telegramUserId: BigInt(1315281002),
        role: UserRole.SUPERADMIN,
        username: 'superadmin',
        firstName: 'Super',
        lastName: 'Admin',
        isBlocked: false,
      },
    } as never);
    vi.spyOn(prisma.auditLog, 'create').mockResolvedValue({ id: 'audit-1' } as never);
    vi.spyOn(prisma.auditLog, 'findFirst').mockResolvedValue(null);
  });

  beforeEach(async () => {
    mockTelegram.reset();
    updateDeduplicator.clear();
    clearTelegramModerationDiagnostics();
    await clearModerationCache();
    updatePlatformSettingsState({ autoDeleteJoinLeave: true, autoDeleteLinks: true });
  });

  afterAll(() => {
    vi.restoreAllMocks();
    resetTelegramClient();
    updatePlatformSettingsState({ autoDeleteJoinLeave: true, autoDeleteLinks: true });
  });

  it('1. containsLink fast helper accurately detects URLs, domains, buttons, and ignores plain text/amounts', () => {
    expect(
      containsLink({
        message_id: 1,
        chat: { id: -1001, type: 'supergroup' },
        date: 0,
        text: 'Hello everyone, ticket costs 100.00 ETB (e.g. number 42)!',
      }),
    ).toBe(false);

    expect(
      containsLink({
        message_id: 2,
        chat: { id: -1001, type: 'supergroup' },
        date: 0,
        text: 'Join now https://scam.xyz/win',
      }),
    ).toBe(true);

    expect(
      containsLink({
        message_id: 3,
        chat: { id: -1001, type: 'supergroup' },
        date: 0,
        text: 'Check promo.com/gift today',
      }),
    ).toBe(true);

    expect(
      containsLink({
        message_id: 4,
        chat: { id: -1001, type: 'supergroup' },
        date: 0,
        text: 'Hidden link here',
        entities: [{ type: 'text_link', offset: 0, length: 6, url: 'https://evil.com' }],
      }),
    ).toBe(true);

    expect(
      containsLink({
        message_id: 5,
        chat: { id: -1001, type: 'supergroup' },
        date: 0,
        text: 'Promo card',
        reply_markup: { inline_keyboard: [[{ text: 'Join', url: 'https://t.me/spamgroup' }]] },
      }),
    ).toBe(true);
  });

  it('2. Auto-deletes joined & left service messages and honors instant ON/OFF settings toggle', async () => {
    const groupId = -10099887766;

    // Join message deleted
    const joinRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 91001,
        message: {
          message_id: 101,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup', title: 'Oro Group' },
          from: { id: 55501, first_name: 'NewUser' },
          new_chat_members: [{ id: 55501, first_name: 'NewUser' }],
        },
      });

    expect(joinRes.status).toBe(200);
    expect(joinRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 101 });

    // Leave message deleted
    const leaveRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 91002,
        message: {
          message_id: 102,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup', title: 'Oro Group' },
          from: { id: 55501, first_name: 'NewUser' },
          left_chat_member: { id: 55501, first_name: 'NewUser' },
        },
      });

    expect(leaveRes.status).toBe(200);
    expect(leaveRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 102 });

    // Toggle OFF via Superadmin Settings API
    const toggleOff = await request(app)
      .patch('/admin/settings')
      .set('Cookie', superadminCookie)
      .set('x-csrf-token', csrfToken)
      .send({ autoDeleteJoinLeave: false });

    expect(toggleOff.status).toBe(200);
    expect(toggleOff.body.autoDeleteJoinLeave).toBe(false);

    mockTelegram.deletedMessages = [];

    // Subsequent join message is NOT deleted immediately
    const disabledRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 91003,
        message: {
          message_id: 103,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: 55502, first_name: 'AnotherUser' },
          new_chat_members: [{ id: 55502, first_name: 'AnotherUser' }],
        },
      });

    expect(disabledRes.status).toBe(200);
    expect(disabledRes.body.status).toBe('SERVICE_JOIN_LEAVE_DISABLED');
    expect(mockTelegram.deletedMessages.length).toBe(0);

    // Toggle back ON via Settings API -> deletes immediately again
    const toggleOn = await request(app)
      .patch('/admin/settings')
      .set('Cookie', superadminCookie)
      .set('x-csrf-token', csrfToken)
      .send({ autoDeleteJoinLeave: true });

    expect(toggleOn.status).toBe(200);
    expect(toggleOn.body.autoDeleteJoinLeave).toBe(true);

    const reEnabledRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 91004,
        message: {
          message_id: 104,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: 55503, first_name: 'ThirdUser' },
          left_chat_member: { id: 55503, first_name: 'ThirdUser' },
        },
      });

    expect(reEnabledRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 104 });
  });

  it('3. Deletes non-admin spam/links (incl. edits & buttons), caches roles, exempts admins, and toggles fast', async () => {
    const groupId = -10055443322;
    const memberId = 666001;
    const adminId = 666002;
    mockTelegram.memberRoles.set(`${groupId}:${memberId}`, 'member');
    mockTelegram.memberRoles.set(`${groupId}:${adminId}`, 'administrator');

    // 1. Clean text message -> 0 getChatMember calls, 0 deletions
    const cleanRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92001,
        message: {
          message_id: 201,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'normal_member' },
          text: 'When is the draw? Ticket is 100.00 ETB.',
        },
      });
    expect(cleanRes.body.status).toBe('NO_ACTION');
    expect(mockTelegram.getChatMemberCalls).toBe(0);
    expect(mockTelegram.deletedMessages.length).toBe(0);

    // 2. Regular member posts URL -> deleted; triggers 1st getChatMember lookup
    const linkRes1 = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92002,
        message: {
          message_id: 202,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'spammer' },
          text: 'Free money https://scam.xyz/win',
        },
      });
    expect(linkRes1.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 202 });
    expect(mockTelegram.getChatMemberCalls).toBe(1);

    // 3. Same member posts bare domain & edits a message with t.me link -> deleted with 0 extra getChatMember calls (cached!)
    const linkRes2 = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92003,
        message: {
          message_id: 203,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'spammer' },
          text: 'Visit promo.com/claim',
        },
      });
    expect(linkRes2.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 203 });

    const editLinkRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92004,
        edited_message: {
          message_id: 201,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'spammer' },
          text: 'Edited spam: t.me/+SecretInvite',
        },
      });
    expect(editLinkRes.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 201 });
    expect(mockTelegram.getChatMemberCalls).toBe(1); // Still 1 thanks to 60s role cache!

    // 4. Inline URL button spam -> deleted
    const btnLinkRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92005,
        message: {
          message_id: 204,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'spammer' },
          text: 'Tap below',
          reply_markup: { inline_keyboard: [[{ text: 'Click', url: 'https://evil.com' }]] },
        },
      });
    expect(btnLinkRes.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 204 });

    // 5. Group admin & linked channel automatic forward -> EXEMPT
    const deletedCount = mockTelegram.deletedMessages.length;

    const adminRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92006,
        message: {
          message_id: 205,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: adminId, username: 'group_admin' },
          text: 'Official results: https://orojackpot.et/draws',
        },
      });
    expect(adminRes.body.status).toBe('NO_ACTION');

    const forwardRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92007,
        message: {
          message_id: 206,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: 777000, first_name: 'Telegram' },
          is_automatic_forward: true,
          text: 'Channel post: https://t.me/orojackpot',
        },
      });
    expect(forwardRes.body.status).toBe('NO_ACTION');
    expect(mockTelegram.deletedMessages.length).toBe(deletedCount);

    // 6. chat_member update invalidates cache immediately on promotion
    mockTelegram.memberRoles.set(`${groupId}:${memberId}`, 'administrator');
    await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92008,
        chat_member: {
          chat: { id: groupId, type: 'supergroup' },
          from: { id: adminId },
          date: Math.floor(Date.now() / 1000),
          new_chat_member: { user: { id: memberId }, status: 'administrator' },
        },
      });

    const promotedRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92009,
        message: {
          message_id: 207,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: memberId, username: 'promoted_admin' },
          text: 'Admin link: https://orojackpot.et',
        },
      });
    expect(promotedRes.body.status).toBe('NO_ACTION');
    expect(mockTelegram.deletedMessages.length).toBe(deletedCount);

    // 7. Toggle autoDeleteLinks OFF via Settings API -> regular member link allowed immediately
    const otherMember = 666003;
    mockTelegram.memberRoles.set(`${groupId}:${otherMember}`, 'member');

    const toggleOff = await request(app)
      .patch('/admin/settings')
      .set('Cookie', superadminCookie)
      .set('x-csrf-token', csrfToken)
      .send({ autoDeleteLinks: false });
    expect(toggleOff.status).toBe(200);
    expect(toggleOff.body.autoDeleteLinks).toBe(false);

    const allowedWhenOff = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92010,
        message: {
          message_id: 208,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: otherMember, username: 'member2' },
          text: 'Link allowed when OFF: https://example.com',
        },
      });
    expect(allowedWhenOff.body.status).toBe('NO_ACTION');
    expect(mockTelegram.deletedMessages.length).toBe(deletedCount);

    // 8. Private chat links are never deleted even when group moderation is ON
    await request(app)
      .patch('/admin/settings')
      .set('Cookie', superadminCookie)
      .set('x-csrf-token', csrfToken)
      .send({ autoDeleteLinks: true });

    const privateRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 92011,
        message: {
          message_id: 209,
          date: Math.floor(Date.now() / 1000),
          chat: { id: otherMember, type: 'private' },
          from: { id: otherMember, username: 'member2' },
          text: 'Private DM link https://example.com',
        },
      });
    expect(privateRes.body.status).toBe('NO_ACTION');
    expect(mockTelegram.deletedMessages.length).toBe(deletedCount);
  });

  it('4. Detects shortened, obfuscated, defanged, quote-embedded links & edited-message cheats, and retries transient delete failures on leave/join', async () => {
    const groupId = -10077889900;
    const cheaterId = 888001;
    mockTelegram.memberRoles.set(`${groupId}:${cheaterId}`, 'member');

    // A. Shortened & obfuscated URLs detected cleanly
    const shortenedVariants = [
      'bit.ly/free-cash',
      'shorturl.at/xyz99',
      'is.gd/win100',
      'rb.gy/bonus',
      'youtu.be/dQw4w9WgXcQ',
      'clck.ru/3AbCd',
      'cutt.ly/claimnow',
      'goo.gl/maps/abc',
      'wa.me/251912345678',
      'linktr.ee/promoter',
      'b\u200Bit.ly/hidden',
      'shorturl[.]at/obfuscated',
      'promo.et/tickets',
    ];
    for (const variant of shortenedVariants) {
      expect(
        containsLink({
          message_id: 300,
          chat: { id: groupId, type: 'supergroup' },
          date: 0,
          text: `Check this ${variant}`,
        }),
      ).toBe(true);
    }

    // B. Normal Ethiopian currency prices & sentences remain unblocked
    for (const safeText of [
      'Ticket price is 100.00 ETB or 250.50 birr.',
      'Join us at 5:38 PM for round 1 in Addis.',
      'I picked 42.It was lucky.',
    ]) {
      expect(
        containsLink({
          message_id: 301,
          chat: { id: groupId, type: 'supergroup' },
          date: 0,
          text: safeText,
        }),
      ).toBe(false);
    }

    // C. User sends innocent text, then edits it later to insert a shortened link -> deleted (unsent)
    const initialMsgRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 93001,
        message: {
          message_id: 501,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: cheaterId, username: 'sneaky_user' },
          text: 'Good morning everyone!',
        },
      });
    expect(initialMsgRes.body.status).toBe('NO_ACTION');
    expect(mockTelegram.deletedMessages.length).toBe(0);

    const editedCheatRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 93002,
        edited_message: {
          message_id: 501,
          date: Math.floor(Date.now() / 1000) + 120,
          chat: { id: groupId, type: 'supergroup' },
          from: { id: cheaterId, username: 'sneaky_user' },
          text: 'Good morning! Win prize here -> shorturl.at/win99',
        },
      });
    expect(editedCheatRes.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 501 });

    // D. Send-as-Channel external spammer (sender_chat !== chat.id) is also deleted
    const spoofChannelRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 93003,
        message: {
          message_id: 502,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          sender_chat: { id: -100999888, type: 'channel', title: 'External Spam Channel' },
          from: { id: 136817688, first_name: 'Channel' },
          text: 'Join cutt.ly/spamchannel',
        },
      });
    expect(spoofChannelRes.body.status).toBe('UNAUTHORIZED_LINK_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 502 });

    // E. Transient delete failure on left_chat_member retries automatically and succeeds
    mockTelegram.failNextDeleteCount = 1;
    const leaveRetryRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 93004,
        message: {
          message_id: 503,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: cheaterId, first_name: 'lami' },
          left_chat_member: { id: cheaterId, first_name: 'lami' },
        },
      });
    expect(leaveRetryRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 503 });
  });

  it('5. ensureTelegramWebhookAllowedUpdates updates webhook when edited_message or chat_member updates are missing', async () => {
    const prevToken = config.TELEGRAM_BOT_TOKEN;
    (config as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = '123456:real-bot-token';
    mockTelegram.webhookInfo = {
      url: 'https://mini-tg-app.onrender.com/webhooks/telegram',
      allowed_updates: ['message', 'callback_query'],
    };

    await ensureTelegramWebhookAllowedUpdates();

    expect(mockTelegram.setWebhookCalls).toHaveLength(1);
    expect(mockTelegram.setWebhookCalls[0]?.allowed_updates).toEqual(
      expect.arrayContaining([
        'message',
        'edited_message',
        'channel_post',
        'edited_channel_post',
        'callback_query',
        'chat_member',
        'my_chat_member',
      ]),
    );
    (config as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = prevToken;
  });

  it('6. Join/leave 3-attempt backoff succeeds after 2 transient failures and records diagnostics', async () => {
    const groupId = -100777888999;
    mockTelegram.failNextDeleteCount = 2;

    const joinRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 94001,
        message: {
          message_id: 601,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'supergroup' },
          from: { id: 551122, first_name: 'Lami' },
          new_chat_members: [{ id: 551122, first_name: 'Lami' }],
        },
      });

    expect(joinRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETED');
    expect(mockTelegram.deletedMessages).toContainEqual({ chatId: String(groupId), messageId: 601 });

    const diagnostics = getTelegramModerationDiagnostics();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      updateId: 94001,
      chatType: 'supergroup',
      isServiceJoinLeave: true,
      status: 'SERVICE_JOIN_LEAVE_DELETED',
      deleteAttempted: true,
      deleteOk: true,
      attempts: 3,
    });
  });

  it('7. Records exact Telegram deleteMessage error and surfaces it via GET /admin/settings/moderation-diagnostics', async () => {
    const groupId = -512345678;
    mockTelegram.failNextDeleteCount = 5;
    mockTelegram.nextDeleteError = "Telegram API Error 400: Bad Request: message can't be deleted";
    mockTelegram.webhookInfo = {
      url: 'https://mini-tg-app.onrender.com/webhooks/telegram',
      allowed_updates: ['message', 'edited_message', 'channel_post', 'edited_channel_post', 'callback_query', 'chat_member', 'my_chat_member'],
    };

    const failRes = await request(app)
      .post('/webhooks/telegram')
      .set('x-telegram-bot-api-secret-token', config.TELEGRAM_WEBHOOK_SECRET)
      .send({
        update_id: 94002,
        message: {
          message_id: 602,
          date: Math.floor(Date.now() / 1000),
          chat: { id: groupId, type: 'group' },
          from: { id: 551122, first_name: 'Lami' },
          left_chat_member: { id: 551122, first_name: 'Lami' },
        },
      });

    expect(failRes.body.status).toBe('SERVICE_JOIN_LEAVE_DELETE_FAILED');

    const diagRes = await request(app)
      .get('/admin/settings/moderation-diagnostics')
      .set('Cookie', superadminCookie);

    expect(diagRes.status).toBe(200);
    expect(diagRes.body.settings.autoDeleteJoinLeave).toBe(true);
    expect(diagRes.body.webhook.urlPresent).toBe(true);
    expect(diagRes.body.webhook.missingUpdates).toEqual([]);
    expect(diagRes.body.recentEvents[0]).toMatchObject({
      updateId: 94002,
      chatType: 'group',
      status: 'SERVICE_JOIN_LEAVE_DELETE_FAILED',
      deleteOk: false,
      deleteError: "Telegram API Error 400: Bad Request: message can't be deleted",
    });
  });

  it('8. Postgres latestAudit wins over stale Redis cache during refreshPlatformSettingsFromStore', async () => {
    updatePlatformSettingsState({ autoDeleteJoinLeave: false, autoDeleteLinks: false });
    await cache.set(
      CACHE_KEYS.PLATFORM_SETTINGS,
      JSON.stringify({ autoDeleteJoinLeave: false, autoDeleteLinks: true }),
      60,
    );

    const findFirstSpy = vi.spyOn(prisma.auditLog, 'findFirst').mockResolvedValueOnce({
      id: 'audit-sync-1',
      details: { autoDeleteJoinLeave: true, autoDeleteLinks: true },
    } as never);

    const synced = await refreshPlatformSettingsFromStore();
    expect(findFirstSpy).toHaveBeenCalled();
    expect(synced.autoDeleteJoinLeave).toBe(true);
    expect(synced.autoDeleteLinks).toBe(true);

    // Confirm Redis cache was also repaired
    const cachedRaw = await cache.get<string>(CACHE_KEYS.PLATFORM_SETTINGS);
    const parsed = typeof cachedRaw === 'string' ? JSON.parse(cachedRaw) : cachedRaw;
    expect(parsed.autoDeleteJoinLeave).toBe(true);
  });

  it('9. getCleanMiniAppUrl skips web.telegram.org and stale Vercel preview hashes', () => {
    const prevCors = config.CORS_ORIGIN;
    const prevMiniApp = process.env.MINI_APP_URL;
    delete process.env.MINI_APP_URL;

    (config as { CORS_ORIGIN: string }).CORS_ORIGIN =
      'https://web.telegram.org,https://hiree-lottery-web.vercel.app,https://orojackpot-git-main-team.vercel.app,https://orojackpot.vercel.app';
    expect(getCleanMiniAppUrl('?lottery=test')).toBe('https://orojackpot.vercel.app/?lottery=test');

    (config as { CORS_ORIGIN: string }).CORS_ORIGIN =
      'https://hiree-lottery-web.vercel.app,https://mini-tg-app.vercel.app,https://oro-jackpot.vercel.app';
    expect(getCleanMiniAppUrl()).toBe('https://orojackpot.vercel.app');

    (config as { CORS_ORIGIN: string }).CORS_ORIGIN = 'http://localhost:5173,https://web.telegram.org';
    expect(getCleanMiniAppUrl()).toBe('https://orojackpot.vercel.app');

    (config as { CORS_ORIGIN: string }).CORS_ORIGIN = prevCors;
    if (prevMiniApp !== undefined) process.env.MINI_APP_URL = prevMiniApp;
  });

  it('10. ensureTelegramMenuButton repairs stale Vercel preview menu button URLs on startup', async () => {
    const prevToken = config.TELEGRAM_BOT_TOKEN;
    (config as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = '123456:real-bot-token';
    mockTelegram.chatMenuButton = {
      type: 'web_app',
      text: 'Open App',
      web_app: { url: 'https://orojackpot-9ab12cd34-team.vercel.app' },
    };

    await ensureTelegramMenuButton();

    expect(mockTelegram.setChatMenuButtonCalls).toHaveLength(1);
    expect(mockTelegram.setChatMenuButtonCalls[0]?.web_app.url).toBe(getCleanMiniAppUrl());
    (config as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = prevToken;
  });
});
