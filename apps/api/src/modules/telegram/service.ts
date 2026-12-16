import crypto from 'node:crypto';
import { prisma } from '../../db/index.js';
import { config } from '../../config/index.js';
import { logger } from '../../logger/index.js';
import { getTelegramClient, TelegramApiError, TelegramNetworkError, TelegramRateLimitError } from './client.js';
import {
  getBotUsername,
  getPlatformTelegramChannelId,
  ensurePlatformSettingsLoaded,
  refreshPlatformSettingsFromStore,
  normalizeTelegramChannelTarget,
  normalizeAutopostIntervalMinutes,
  updatePlatformSettingsState,
} from '../platform/settings.js';
import {
  approvePaymentSubmission,
  rejectPaymentSubmission,
} from '../admin-review/service.js';
import { LotteryStatus, NumberStatus, ReservationStatus, PaymentStatus, UserRole } from '@prisma/client';
import { clearSummaryCache, extractApprovedMemberContact } from '../lotteries/service.js';
import { cache, CACHE_KEYS } from '../cache/index.js';
import { emitAdminCustomersUpdated, emitChannelSyncStatus } from '../../realtime/socket.js';

export interface TelegramUser {
  id: number | bigint;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number | bigint;
  type: string;
  title?: string;
  username?: string;
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
  user?: TelegramUser;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  sender_chat?: TelegramChat;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  entities?: TelegramMessageEntity[];
  caption_entities?: TelegramMessageEntity[];
  is_automatic_forward?: boolean;
  link_preview_options?: {
    url?: string;
  };
  external_reply?: {
    link_preview_options?: {
      url?: string;
    };
  };
  quote?: {
    text?: string;
    entities?: TelegramMessageEntity[];
  };
  reply_markup?: {
    inline_keyboard?: Array<
      Array<{ text?: string; url?: string; web_app?: { url?: string }; login_url?: { url?: string } }>
    >;
  };
  new_chat_members?: TelegramUser[];
  new_chat_participant?: TelegramUser;
  new_chat_member?: TelegramUser;
  left_chat_member?: TelegramUser;
  left_chat_participant?: TelegramUser;
  photo?: Array<{
    file_id: string;
    file_unique_id: string;
    width: number;
    height: number;
    file_size?: number;
  }>;
  document?: {
    file_id: string;
    file_unique_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramChatMemberUpdated {
  chat: TelegramChat;
  from: TelegramUser;
  date: number;
  old_chat_member?: { user: TelegramUser; status: string };
  new_chat_member?: { user: TelegramUser; status: string };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  chat_member?: TelegramChatMemberUpdated;
  my_chat_member?: TelegramChatMemberUpdated;
}

export interface ItemSnapshot {
  numberValueSnapshot: number;
}

/**
 * Enterprise Distributed Deduplicator for incoming Telegram updates.
 * Leverages Redis atomic setNx with 24-hour TTL, seamlessly backed by MemoryCacheAdapter.
 */
class TelegramUpdateDeduplicator {
  async isDuplicate(updateId: number): Promise<boolean> {
    const key = CACHE_KEYS.BOT_DEDUP(updateId);
    const wasSet = await cache.setNx(key, '1', 86400); // 24-hour TTL
    return !wasSet;
  }

  clear(): void {
    void cache.delPattern('bot:dedup:*');
  }
}

export const updateDeduplicator = new TelegramUpdateDeduplicator();

const LINK_PROTOCOL_REGEX =
  /(?:https?\s*:\s*\/\/|ftp:\/\/|www\.|t\.me\/|telegram\.me\/|telegram\.dog\/|tx\.me\/|telesco\.pe\/|wa\.me\/|m\.me\/|fb\.me\/|youtu\.be\/|tg:\/\/)[^\s]+/i;

const KNOWN_SHORTENER_HOST_REGEX =
  /(?:^|[\s(<\[])(?:[a-z0-9-]+\.)?(?:bit\.ly|bitly\.com|bit\.do|tinyurl\.com|tiny\.cc|tiny\.one|t\.co|x\.co|is\.gd|v\.gd|soo\.gd|shorturl\.at|cutt\.ly|cutt\.us|rebrand\.ly|rb\.gy|ow\.ly|buff\.ly|goo\.gl|t\.ly|bl\.ink|shrtco\.de|urlz\.fr|qr\.ae|po\.st|chilp\.it|db\.tt|tr\.im|u\.to|bc\.vc|adf\.ly|q\.gs|ity\.im|lnk\.to|t2m\.io|short\.io|short\.gy|dub\.sh|s\.id|clck\.ru|vk\.cc|vk\.me|linktr\.ee|bio\.fm|beacons\.ai|taplink\.cc|carrd\.co|git\.io|fb\.watch|fb\.me|wa\.me|m\.me|youtu\.be|g\.co|aka\.ms|lnkd\.in|instagr\.am|vm\.tiktok\.com|vt\.tiktok\.com|t\.me|telegram\.me|telegram\.dog)(?:[/?#][^\s]*)?(?=$|[\s)>\].,!?;:])/i;

// Matches any domain.tld/path or domain.tld?query with alphabetic TLD (safe on numbers like 100.00 ETB)
const DOMAIN_WITH_PATH_REGEX =
  /(?:^|[\s(<\[])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,15}(?:\/[^\s]*|\?[^\s]+)/i;

const BARE_DOMAIN_REGEX =
  /(?:^|[\s(<\[])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|me|gg|ly|co|info|biz|xyz|top|vip|bet|club|online|site|app|tv|cc|tk|ml|ga|cf|gq|pro|click|link|shop|win|live|et|ru|uk|de|fr|gy|gl|gd|vc|fm|ee|sh|ai|dev|ws|nu|cx|pm|watch|one|ink|su|tz|ke|ng|za|br|es|nl|pl|se|ch)(?:[/?#][^\s]*)?(?=$|[\s)>\].,!?;:])/i;

function normalizeScannableText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/\[\.\]|\(\.\)|\{\.\}/g, '.')
    .replace(/\[\:\]|\(\:\)/g, ':');
}

/**
 * Clears cached group admin/member role lookups used by anti-link moderation.
 */
export async function clearModerationCache(): Promise<void> {
  await cache.delPattern('tg:chat-admin:*');
}

/**
 * Fast, zero-I/O check determining whether a Telegram message (or edited message) contains
 * any URL, URL shortener, obfuscated/defanged domain, hyperlink entity, link preview, or URL button.
 */
export function containsLink(msg: TelegramMessage): boolean {
  const entities = [
    ...(msg.entities || []),
    ...(msg.caption_entities || []),
    ...(msg.quote?.entities || []),
  ];
  if (entities.some((e) => e.type === 'url' || e.type === 'text_link' || Boolean(e.url))) {
    return true;
  }

  if (msg.link_preview_options?.url || msg.external_reply?.link_preview_options?.url) {
    return true;
  }

  const keyboard = msg.reply_markup?.inline_keyboard;
  if (Array.isArray(keyboard)) {
    for (const row of keyboard) {
      if (
        Array.isArray(row) &&
        row.some((btn) => Boolean(btn.url || btn.web_app?.url || btn.login_url?.url))
      ) {
        return true;
      }
    }
  }

  const rawText = `${msg.text || ''} ${msg.caption || ''} ${msg.quote?.text || ''}`.trim();
  if (!rawText) {
    return false;
  }

  const normalized = normalizeScannableText(rawText);
  return (
    LINK_PROTOCOL_REGEX.test(normalized) ||
    KNOWN_SHORTENER_HOST_REGEX.test(normalized) ||
    DOMAIN_WITH_PATH_REGEX.test(normalized) ||
    BARE_DOMAIN_REGEX.test(normalized)
  );
}

const REQUIRED_WEBHOOK_UPDATES = [
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'callback_query',
  'chat_member',
  'my_chat_member',
];

export interface ModerationDiagnosticEntry {
  timestamp: string;
  updateId: number;
  updateKind: 'message' | 'edited_message' | 'channel_post' | 'edited_channel_post' | 'chat_member';
  chatId: string;
  chatType: string;
  messageId?: number;
  isServiceJoinLeave: boolean;
  hasLink: boolean;
  autoDeleteJoinLeave: boolean;
  autoDeleteLinks: boolean;
  status: string;
  deleteAttempted: boolean;
  deleteOk?: boolean;
  attempts?: number;
  deleteError?: string;
}

const MAX_MODERATION_DIAGNOSTICS = 25;
const moderationDiagnostics: ModerationDiagnosticEntry[] = [];

function recordModerationDiagnostic(entry: ModerationDiagnosticEntry): void {
  moderationDiagnostics.unshift(entry);
  if (moderationDiagnostics.length > MAX_MODERATION_DIAGNOSTICS) {
    moderationDiagnostics.length = MAX_MODERATION_DIAGNOSTICS;
  }
}

export function getTelegramModerationDiagnostics(): ModerationDiagnosticEntry[] {
  return [...moderationDiagnostics];
}

export function clearTelegramModerationDiagnostics(): void {
  moderationDiagnostics.length = 0;
}

function isPermanentDeleteError(error?: string): boolean {
  if (!error) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes('403') ||
    lower.includes('chat not found') ||
    lower.includes('message to delete not found') ||
    lower.includes('not enough rights') ||
    lower.includes('no rights')
  );
}

async function deleteMessageReliably(
  chatId: string | number | bigint,
  messageId: number | bigint,
): Promise<{ ok: boolean; attempts: number; lastError?: string }> {
  const client = getTelegramClient();
  const delaysMs = [0, 250, 600];
  let lastError: string | undefined;

  for (let i = 0; i < delaysMs.length; i++) {
    const delayMs = delaysMs[i] ?? 0;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const result = client.deleteMessageWithResult
      ? await client.deleteMessageWithResult(chatId, messageId)
      : await client.deleteMessage(chatId, messageId).then((ok) => ({
        ok: Boolean(ok),
        error: ok ? undefined : 'deleteMessage returned false',
      }));

    if (result.ok) {
      return { ok: true, attempts: i + 1 };
    }
    lastError = result.error;
    if (isPermanentDeleteError(lastError)) {
      return { ok: false, attempts: i + 1, lastError };
    }
  }

  return { ok: false, attempts: delaysMs.length, lastError };
}

const DEFAULT_MINI_APP_URL = 'https://orojackpot.vercel.app';
const runtimeDeadMiniAppOrigins = new Set<string>();

function isStaleOrPreviewMiniAppUrl(url: string): boolean {
  const lower = url.toLowerCase().replace(/\/+$/, '');
  if (
    lower.includes('mini-tg-app.vercel.app') ||
    lower.includes('hiree-lottery-web.vercel.app') ||
    lower.includes('oro-jackpot.vercel.app') ||
    lower.includes('-git-') ||
    /^https:\/\/[a-z0-9-]+-[a-z0-9]{8,}-[a-z0-9-]+\.vercel\.app(\/|$)/i.test(lower)
  ) {
    return true;
  }
  try {
    const parsedOrigin = new URL(lower).origin;
    if (runtimeDeadMiniAppOrigins.has(parsedOrigin)) {
      return true;
    }
  } catch {
    // ignore malformed URLs
  }
  return false;
}

/**
 * Probes candidate Mini App URLs in production and blacklists any origin returning
 * Vercel DEPLOYMENT_NOT_FOUND / 404 so bot inline buttons never send broken links.
 */
async function verifyCandidateMiniAppUrls(): Promise<void> {
  if (config.NODE_ENV === 'test') return;
  const rawList = [
    process.env.MINI_APP_URL,
    process.env.TELEGRAM_MINI_APP_URL,
    ...(config.CORS_ORIGIN ? config.CORS_ORIGIN.split(',') : []),
  ]
    .map((s) => (s || '').trim())
    .filter((s) => s.startsWith('https://') && !isTelegramDomainOrWildcard(s));

  for (const candidate of rawList) {
    if (isStaleOrPreviewMiniAppUrl(candidate)) continue;
    try {
      const origin = new URL(candidate).origin;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(origin, { method: 'HEAD', signal: controller.signal }).finally(() =>
        clearTimeout(timer),
      );
      const vercelErr = res.headers.get('x-vercel-error');
      if (res.status === 404 || vercelErr === 'DEPLOYMENT_NOT_FOUND') {
        runtimeDeadMiniAppOrigins.add(origin);
        logger.warn(
          { origin, status: res.status, vercelErr },
          '[Telegram] Ignoring Mini App candidate URL returning 404/DEPLOYMENT_NOT_FOUND',
        );
      }
    } catch {
      // Transient network error on boot — keep candidate intact
    }
  }
}

/**
 * Ensures the Telegram Bot default chat menu button points to the canonical production
 * Mini App URL rather than a deleted/ephemeral Vercel preview deployment URL.
 */
export async function ensureTelegramMenuButton(): Promise<void> {
  if (!config.TELEGRAM_BOT_TOKEN || config.TELEGRAM_BOT_TOKEN.includes('dummy')) {
    return;
  }
  const client = getTelegramClient();
  if (!client.getChatMenuButton || !client.setChatMenuButton) {
    return;
  }
  try {
    await verifyCandidateMiniAppUrls();
    const targetUrl = getCleanMiniAppUrl();
    const current = await client.getChatMenuButton();
    const currentUrl = current?.web_app?.url?.replace(/\/+$/, '') || '';
    const hasExplicitMiniAppEnv = Boolean(
      process.env.MINI_APP_URL || process.env.TELEGRAM_MINI_APP_URL,
    );

    const needsRepair =
      (current?.type === 'web_app' &&
        (!currentUrl || isStaleOrPreviewMiniAppUrl(currentUrl) || currentUrl !== targetUrl)) ||
      (current?.type === 'default' && hasExplicitMiniAppEnv);

    if (needsRepair) {
      await client.setChatMenuButton({
        type: 'web_app',
        text: current?.text || 'Open App',
        web_app: { url: targetUrl },
      });
      logger.info(
        { previousUrl: currentUrl || null, targetUrl },
        '[Telegram] Repaired bot chat menu button URL to canonical production alias',
      );
    }
  } catch (err) {
    logger.debug({ err }, '[Telegram] Could not verify chat menu button on startup');
  }
}

/**
 * Ensures any active Telegram webhook subscribes to edited_message, message,
 * channel_post, chat_member, and callback_query so spam edits & join/leave updates are never dropped.
 */
export async function ensureTelegramWebhookAllowedUpdates(): Promise<void> {
  if (!config.TELEGRAM_BOT_TOKEN || config.TELEGRAM_BOT_TOKEN.includes('dummy')) {
    return;
  }
  const client = getTelegramClient();
  if (client.getWebhookInfo && client.setWebhook) {
    try {
      const info = await client.getWebhookInfo();
      if (info?.url) {
        const current = Array.isArray(info.allowed_updates) ? info.allowed_updates : [];
        const missing = REQUIRED_WEBHOOK_UPDATES.filter((u) => !current.includes(u));
        if (missing.length > 0) {
          await client.setWebhook(info.url, {
            allowed_updates: REQUIRED_WEBHOOK_UPDATES,
            secret_token: config.TELEGRAM_WEBHOOK_SECRET,
          });
          logger.info(
            { url: info.url, addedUpdates: missing },
            '[Telegram] Updated webhook allowed_updates to receive edited_message & moderation events',
          );
        }
      }
    } catch (err) {
      logger.warn({ err }, '[Telegram] Could not verify webhook allowed_updates on startup');
    }
  }

  await ensureTelegramMenuButton();
}

/**
 * Checks if a user is a creator/administrator of a Telegram group, caching the
 * result for 60 seconds so burst spam floods do not trigger repeated getChatMember calls.
 */
async function isChatAdminCached(
  chatId: string | number | bigint,
  userId: number | bigint,
): Promise<boolean> {
  const cacheKey = CACHE_KEYS.TG_CHAT_ADMIN(chatId, userId);
  const cachedRole = await cache.get<string>(cacheKey);
  if (cachedRole === 'ADMIN') return true;
  if (cachedRole === 'MEMBER') return false;

  try {
    const client = getTelegramClient();
    const member = await client.getChatMember(chatId, userId);
    const isAdmin = member.status === 'creator' || member.status === 'administrator';
    await cache.set(cacheKey, isAdmin ? 'ADMIN' : 'MEMBER', 60);
    return isAdmin;
  } catch {
    // Do not cache transient network/API failures
    return false;
  }
}

/**
 * Helper to build an ASCII visual progress bar.
 */
export function buildProgressBar(percentage: number, length = 10): string {
  const filledCount = Math.min(length, Math.max(0, Math.round((percentage / 100) * length)));
  const emptyCount = length - filledCount;
  return '🟩'.repeat(filledCount) + '⬜'.repeat(emptyCount);
}

function isTelegramDomainOrWildcard(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('*') ||
    lower.includes('web.telegram.org') ||
    lower.includes('telegram.org') ||
    lower.includes('telegram.me') ||
    lower.includes('t.me')
  );
}

/**
 * Safely resolves the single canonical HTTPS URL for the Telegram Mini App.
 * Ignores Telegram client origins (e.g. web.telegram.org), wildcards, and ephemeral
 * Vercel preview deployment URLs when a canonical production alias exists.
 */
export function getCleanMiniAppUrl(path = ''): string {
  const customUrl = (process.env.MINI_APP_URL || process.env.TELEGRAM_MINI_APP_URL || '').trim();
  let base = DEFAULT_MINI_APP_URL;
  if (customUrl && customUrl.startsWith('http') && !isStaleOrPreviewMiniAppUrl(customUrl)) {
    base = customUrl;
  } else if (config.CORS_ORIGIN) {
    const candidates = config.CORS_ORIGIN.split(',')
      .map((s) => s.trim())
      .filter((s) => s.startsWith('https://') && !isTelegramDomainOrWildcard(s));
    const canonicalHttps = candidates.find((s) => !isStaleOrPreviewMiniAppUrl(s));
    if (canonicalHttps) {
      base = canonicalHttps;
    }
  }
  const cleanBase = base.replace(/\/+$/, '');
  const cleanPath = path ? path.replace(/^\/+/, '') : '';
  return cleanPath ? `${cleanBase}/${cleanPath}` : cleanBase;
}

export async function registerBotUserIfPresent(from?: TelegramUser | null): Promise<void> {
  if (!from || from.id === undefined || from.id === null || from.is_bot) return;
  if (typeof prisma?.user?.findUnique !== 'function' || typeof prisma?.user?.upsert !== 'function') {
    return;
  }

  try {
    const tgId = BigInt(from.id);
    if (tgId <= 0n) return;

    const cleanUsername = from.username?.trim() || null;
    const cleanFirstName = from.first_name?.trim() || null;
    const cleanLastName = from.last_name?.trim() || null;

    let existingUser = await prisma.user.findUnique({
      where: { telegramUserId: tgId },
      select: {
        id: true,
        role: true,
        username: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!existingUser && cleanUsername && typeof prisma.user.findFirst === 'function') {
      const syntheticMatch = await prisma.user.findFirst({
        where: {
          telegramUserId: { gte: 990000000000000n },
          username: { equals: cleanUsername, mode: 'insensitive' },
        },
        select: {
          id: true,
          role: true,
          username: true,
          firstName: true,
          lastName: true,
        },
      });
      if (syntheticMatch) {
        existingUser = await prisma.user.update({
          where: { id: syntheticMatch.id },
          data: { telegramUserId: tgId },
          select: {
            id: true,
            role: true,
            username: true,
            firstName: true,
            lastName: true,
          },
        });
      }
    }

    const preserveStaffProfile = Boolean(
      existingUser &&
        (existingUser.role === UserRole.ADMIN || existingUser.role === UserRole.SUPERADMIN),
    );

    const savedUser = await prisma.user.upsert({
      where: { telegramUserId: tgId },
      create: {
        telegramUserId: tgId,
        username: cleanUsername,
        firstName: cleanFirstName,
        lastName: cleanLastName,
        role: UserRole.CUSTOMER,
      },
      update: {
        username: cleanUsername ?? (preserveStaffProfile ? existingUser?.username : null),
        firstName:
          preserveStaffProfile && existingUser?.firstName?.trim()
            ? existingUser.firstName
            : cleanFirstName,
        lastName:
          preserveStaffProfile && existingUser?.lastName?.trim()
            ? existingUser.lastName
            : cleanLastName,
      },
    });

    const isNew = !existingUser;
    const profileChanged = Boolean(
      existingUser &&
        savedUser.role === UserRole.CUSTOMER &&
        (existingUser.username !== savedUser.username ||
          existingUser.firstName !== savedUser.firstName ||
          existingUser.lastName !== savedUser.lastName),
    );

    if (isNew || profileChanged) {
      if (isNew && CACHE_KEYS.ADMIN_OVERVIEW) {
        void cache.del(CACHE_KEYS.ADMIN_OVERVIEW);
      }
      emitAdminCustomersUpdated({
        userId: savedUser.id,
        source: 'bot',
        isNew,
      });
    }
  } catch (err) {
    logger.warn({ err, telegramUserId: from?.id }, 'Non-blocking Telegram bot user registration failed');
  }
}

export async function handleStartCommand(
  chatId: number | string | bigint,
  from?: TelegramUser | null,
  startParam?: string,
): Promise<void> {
  await registerBotUserIfPresent(from);
  const client = getTelegramClient();
  const cleanParam = (startParam || '').trim();

  if (cleanParam === 'mytickets') {
    const myTicketsUrl = getCleanMiniAppUrl('?tab=tickets');
    await client.sendMessage(
      chatId,
      `🎫 <b>My Tickets & Holds</b>\nTap below to open your tickets inside the Telegram Mini App:`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🎫 Open My Tickets',
                web_app: { url: myTicketsUrl },
              },
            ],
            [
              { text: '🎟 Browse Online Houses', web_app: { url: getCleanMiniAppUrl() } },
            ],
          ],
        },
      },
    );
    return;
  }

  if (cleanParam.startsWith('play_') || cleanParam.startsWith('lottery_')) {
    let targetSlug = '';
    let targetTitle = 'Abera Hailu Online House';

    if (cleanParam.startsWith('play_')) {
      const hex = cleanParam.slice(5).replace(/[^a-f0-9]/gi, '');
      if (hex.length === 32 && typeof prisma?.lottery?.findUnique === 'function') {
        const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        try {
          const found = await prisma.lottery.findUnique({
            where: { id: uuid },
            select: { slug: true, title: true },
          });
          if (found?.slug) {
            targetSlug = found.slug;
            targetTitle = found.title || targetTitle;
          }
        } catch {
          // Non-fatal fallback to root Mini App
        }
      }
    } else {
      targetSlug = cleanParam.slice(8).trim();
    }

    const targetUrl = targetSlug
      ? getCleanMiniAppUrl(`?lottery=${encodeURIComponent(targetSlug)}`)
      : getCleanMiniAppUrl();

    await client.sendMessage(
      chatId,
      `🎟 <b>${escapeTelegramHtml(targetTitle)}</b>\nTap below to open the Mini App and pick your lucky numbers:`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🎟 Pick Lucky Numbers',
                web_app: { url: targetUrl },
              },
            ],
            [
              { text: '🎫 My Tickets', callback_data: 'cmd:mytickets' },
            ],
          ],
        },
      },
    );
    return;
  }

  const miniAppUrl = getCleanMiniAppUrl();

  const welcomeText =
    `👋 <b>Welcome to Abera Hailu House Equb!</b>\n` +
    `<i>Your chance. Your destiny.</i>\n\n` +
    `Baga nagaan dhuftan! Official verifiable digital equb platform.\n\n` +
    `• Select as many lucky numbers as you like\n` +
    `• Complete payment safely via Telebirr or CBE\n` +
    `• Upload receipt and receive instant confirmation\n` +
    `• Fair, transparent prize draws\n\n` +
    `Tap <b>Open App</b> below to begin!`;

  await client.sendMessage(chatId, welcomeText, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎟 Open Abera Hailu House Equb',
            web_app: { url: miniAppUrl },
          },
        ],
        [
          { text: '🎫 My Tickets', callback_data: 'cmd:mytickets' },
          { text: '📊 Active Holds', callback_data: 'cmd:status' },
        ],
        [
          { text: 'ℹ️ How to Play & Help', callback_data: 'cmd:help' },
        ],
      ],
    },
  });
}

export async function handleMyTicketsCommand(chatId: number | string | bigint, fromId: bigint | null): Promise<void> {
  const client = getTelegramClient();
  const miniAppUrl = getCleanMiniAppUrl();

  if (!fromId) {
    await client.sendMessage(chatId, 'Unable to identify Telegram user account.');
    return;
  }

  const user = await prisma.user.findUnique({
    where: { telegramUserId: fromId },
    include: {
      reservations: {
        where: { status: ReservationStatus.CONFIRMED },
        include: {
          lottery: true,
          items: {
            orderBy: { numberValueSnapshot: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      },
    },
  });

  if (!user || user.reservations.length === 0) {
    await client.sendMessage(
      chatId,
      `🎟 <b>You have no confirmed tickets yet.</b>\n\nOpen the Mini App to choose your lucky numbers and join the next draw!`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🎟 Pick Lucky Numbers',
                web_app: { url: miniAppUrl },
              },
            ],
            [
              { text: 'ℹ️ How to Play', callback_data: 'cmd:help' },
            ],
          ],
        },
      },
    );
    return;
  }

  let responseText = `🎟 <b>Your Confirmed Lucky Tickets:</b>\n\n`;
  for (const res of user.reservations) {
    const numbers = (res.items as ItemSnapshot[]).map((i) => i.numberValueSnapshot).join(', ');
    responseText +=
      `🏆 <b>${res.lottery.title}</b>\n` +
      `Numbers: <b>[ ${numbers} ]</b> (${res.ticketCount} ticket${res.ticketCount > 1 ? 's' : ''})\n` +
      `Confirmed on: ${res.createdAt.toLocaleDateString()}\n\n`;
  }

  await client.sendMessage(chatId, responseText, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎟 Open Online House App',
            web_app: { url: miniAppUrl },
          },
        ],
      ],
    },
  });
}

export async function handleStatusCommand(chatId: number | string | bigint, fromId: bigint | null): Promise<void> {
  const client = getTelegramClient();
  const miniAppUrl = getCleanMiniAppUrl();

  if (!fromId) {
    await client.sendMessage(chatId, 'Unable to identify Telegram user account.');
    return;
  }

  const activeReservations = await prisma.reservation.findMany({
    where: {
      user: { telegramUserId: fromId },
      status: {
        in: [
          ReservationStatus.AWAITING_PAYMENT,
          ReservationStatus.PENDING_REVIEW,
          ReservationStatus.CONFIRMED,
        ],
      },
    },
    include: {
      lottery: true,
      items: { orderBy: { numberValueSnapshot: 'asc' } },
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });

  if (activeReservations.length === 0) {
    await client.sendMessage(
      chatId,
      `📊 <b>No Active Reservations</b>\n\nYou currently have no active reservations or ticket holds.\n\nOpen the Mini App to explore open campaigns!`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🎟 Browse Open Draws',
                web_app: { url: miniAppUrl },
              },
            ],
          ],
        },
      },
    );
    return;
  }

  let statusText = `📊 <b>Your Active Ticket Status:</b>\n\n`;
  for (const r of activeReservations) {
    const numbers = (r.items as ItemSnapshot[]).map((i) => i.numberValueSnapshot).join(', ');
    let statusEmoji = '⏳';
    let statusDesc = 'Awaiting Transfer & Receipt';
    if (r.status === ReservationStatus.CONFIRMED) {
      statusEmoji = '✅';
      statusDesc = 'Confirmed (In Draw)';
    }
    if (r.status === ReservationStatus.PENDING_REVIEW) {
      statusEmoji = '🔍';
      statusDesc = 'Under Review by Admin';
    }

    const amountEtb = Number(r.totalAmountMinor) / 100;
    statusText +=
      `${statusEmoji} <b>${r.lottery.title}</b>\n` +
      `Status: <b>${statusDesc}</b>\n` +
      `Numbers: [ ${numbers} ]\n` +
      `Amount: ${amountEtb.toFixed(2)} ETB\n`;

    if (r.status === ReservationStatus.AWAITING_PAYMENT && r.holdExpiresAt) {
      const remainingSec = Math.max(0, Math.floor((r.holdExpiresAt.getTime() - Date.now()) / 1000));
      const min = Math.floor(remainingSec / 60);
      const sec = remainingSec % 60;
      statusText += `⏳ Hold expires in: <b>${min}m ${sec}s</b>\n`;
    }
    statusText += `\n`;
  }

  await client.sendMessage(chatId, statusText, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎟 View in Mini App',
            web_app: { url: miniAppUrl },
          },
        ],
      ],
    },
  });
}

export async function handleHelpCommand(chatId: number | string | bigint): Promise<void> {
  const client = getTelegramClient();
  const miniAppUrl = getCleanMiniAppUrl();

  const helpText =
    `ℹ️ <b>How to Play Abera Hailu House Equb:</b>\n\n` +
    `1️⃣ <b>Select Numbers:</b> Open the Mini App and pick as many lucky numbers as you like from the transparent grid.\n` +
    `2️⃣ <b>Hold & Transfer:</b> Once held, you have 10 minutes to transfer the exact amount via Telebirr or Commercial Bank of Ethiopia (CBE).\n` +
    `3️⃣ <b>Upload Evidence:</b> Submit your transfer screenshot directly in the app or send the receipt here in chat.\n` +
    `4️⃣ <b>Admin Verification:</b> Our team verifies your transaction against official bank records.\n` +
    `5️⃣ <b>Fair Draw:</b> Winning numbers are selected transparently once the campaign closes.\n\n` +
    `💬 <i>Need assistance?</i> Contact official support: @orojackpotsupport`;

  await client.sendMessage(chatId, helpText, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎟 Open Abera Hailu House Equb',
            web_app: { url: miniAppUrl },
          },
        ],
        [
          { text: '🎫 My Tickets', callback_data: 'cmd:mytickets' },
          { text: '📊 Active Holds', callback_data: 'cmd:status' },
        ],
      ],
    },
  });
}

/**
 * Handles incoming Telegram updates from the webhook.
 */
export async function processTelegramUpdate(update: TelegramUpdate): Promise<{ ok: boolean; status: string }> {
  if (await updateDeduplicator.isDuplicate(update.update_id)) {
    logger.debug({ updateId: update.update_id }, 'Duplicate Telegram update received; skipping');
    return { ok: true, status: 'DUPLICATE_SKIPPED' };
  }

  const client = getTelegramClient();

  // 1. Handle Callback Query (e.g. Admin Review buttons & user command buttons)
  if (update.callback_query) {
    const cb = update.callback_query;
    const fromId = BigInt(cb.from.id);
    const data = cb.data || '';
    const chatId = cb.message ? cb.message.chat.id : cb.from.id;

    // Check if it's a customer command button callback: cmd:start, cmd:mytickets, cmd:status, cmd:help
    if (data === 'cmd:start') {
      await client.answerCallbackQuery(cb.id);
      await handleStartCommand(chatId, cb.from);
      return { ok: true, status: 'START_CALLBACK_HANDLED' };
    }

    if (data === 'cmd:mytickets') {
      await client.answerCallbackQuery(cb.id);
      await registerBotUserIfPresent(cb.from);
      await handleMyTicketsCommand(chatId, fromId);
      return { ok: true, status: 'MYTICKETS_CALLBACK_HANDLED' };
    }

    if (data === 'cmd:status') {
      await client.answerCallbackQuery(cb.id);
      await registerBotUserIfPresent(cb.from);
      await handleStatusCommand(chatId, fromId);
      return { ok: true, status: 'STATUS_CALLBACK_HANDLED' };
    }

    if (data === 'cmd:help') {
      await client.answerCallbackQuery(cb.id);
      await registerBotUserIfPresent(cb.from);
      await handleHelpCommand(chatId);
      return { ok: true, status: 'HELP_CALLBACK_HANDLED' };
    }

    // Check if it's an admin review action: rev:app:<submissionId> or rev:rej:<submissionId>
    if (data.startsWith('rev:app:') || data.startsWith('rev:rej:')) {
      const isApprove = data.startsWith('rev:app:');
      const submissionId = data.split(':')[2];

      // Security check: Must be an ADMIN or SUPERADMIN in the database
      const user = await prisma.user.findUnique({
        where: { telegramUserId: fromId },
      });

      if (!user || (user.role !== 'ADMIN' && user.role !== 'SUPERADMIN')) {
        logger.warn(
          { fromId: fromId.toString(), submissionId },
          'Non-admin user attempted to press admin review button in Telegram',
        );
        await client.answerCallbackQuery(cb.id, {
          text: 'Unauthorized: you are not an administrator',
          show_alert: true,
        });
        return { ok: true, status: 'UNAUTHORIZED_ADMIN_BUTTON' };
      }

      if (!submissionId) {
        await client.answerCallbackQuery(cb.id, {
          text: 'Invalid review payload',
          show_alert: true,
        });
        return { ok: true, status: 'INVALID_PAYLOAD' };
      }

      try {
        const adminName = cb.from.username ? `@${cb.from.username}` : cb.from.first_name || 'Admin';

        if (isApprove) {
          const result = await approvePaymentSubmission({
            submissionId,
            adminUserId: user.id,
            comparedWithBankRecord: true,
            note: 'Approved via Telegram Bot',
          });

          if (result.status === 'NEEDS_SECOND_APPROVAL') {
            await client.answerCallbackQuery(cb.id, {
              text: 'First approval recorded. Second admin approval required.',
              show_alert: false,
            });

            if (cb.message) {
              const currentText = cb.message.text || '';
              await client.editMessageText(
                cb.message.chat.id,
                cb.message.message_id,
                `${currentText}\n\n⚠️ <i>First approval recorded by ${adminName}. Awaiting second admin approval.</i>`,
              );
            }
          } else {
            await client.answerCallbackQuery(cb.id, {
              text: 'Payment approved and tickets confirmed!',
              show_alert: false,
            });

            if (cb.message) {
              const currentText = cb.message.text || '';
              await client.editMessageText(
                cb.message.chat.id,
                cb.message.message_id,
                `${currentText}\n\n✅ <b>APPROVED</b> by ${adminName} on ${new Date().toLocaleString()}`,
              );
            }
          }
        } else {
          await rejectPaymentSubmission({
            submissionId,
            adminUserId: user.id,
            reason: 'Payment could not be verified on bank records (rejected via Telegram Bot)',
          });

          await client.answerCallbackQuery(cb.id, {
            text: 'Payment submission rejected and numbers released.',
            show_alert: false,
          });

          if (cb.message) {
            const currentText = cb.message.text || '';
            await client.editMessageText(
              cb.message.chat.id,
              cb.message.message_id,
              `${currentText}\n\n❌ <b>REJECTED</b> by ${adminName} on ${new Date().toLocaleString()}`,
            );
          }
        }

        return { ok: true, status: 'REVIEW_PROCESSED' };
      } catch (err: unknown) {
        logger.error({ err, submissionId }, 'Error handling admin review callback query');
        const message = err instanceof Error ? err.message : 'Operation failed';
        await client.answerCallbackQuery(cb.id, {
          text: `Action failed: ${message}`,
          show_alert: true,
        });
        return { ok: true, status: 'REVIEW_FAILED' };
      }
    }

    // Default response for unhandled callbacks
    await client.answerCallbackQuery(cb.id);
    return { ok: true, status: 'CALLBACK_HANDLED' };
  }

  // 2a. Keep cached group admin role status in sync when Telegram sends chat_member updates
  const memberEvent = update.chat_member || update.my_chat_member;
  if (memberEvent?.chat?.id && memberEvent.new_chat_member?.user?.id) {
    await cache.del(
      CACHE_KEYS.TG_CHAT_ADMIN(memberEvent.chat.id, memberEvent.new_chat_member.user.id),
    );
    if (update.chat_member) {
      const oldStatus = update.chat_member.old_chat_member?.status;
      const newStatus = update.chat_member.new_chat_member?.status;
      const isJoinOrLeaveEvent = oldStatus !== newStatus && Boolean(oldStatus || newStatus);
      if (isJoinOrLeaveEvent) {
        const currentSettings = await ensurePlatformSettingsLoaded();
        recordModerationDiagnostic({
          timestamp: new Date().toISOString(),
          updateId: update.update_id,
          updateKind: 'chat_member',
          chatId: String(update.chat_member.chat.id),
          chatType: update.chat_member.chat.type || 'unknown',
          isServiceJoinLeave: false,
          hasLink: false,
          autoDeleteJoinLeave: currentSettings.autoDeleteJoinLeave !== false,
          autoDeleteLinks: currentSettings.autoDeleteLinks !== false,
          status: `CHAT_MEMBER_TRANSITION:${oldStatus || 'none'}->${newStatus || 'none'}`,
          deleteAttempted: false,
        });
      }
    }
  }

  // 2b. Group / Channel Moderation: Autodelete Join/Leave Service Messages & Unauthorized Links
  // Inspect new, edited, and channel/linked messages so spammers cannot cheat by editing after sending.
  const updateKind: ModerationDiagnosticEntry['updateKind'] | null = update.message
    ? 'message'
    : update.edited_message
      ? 'edited_message'
      : update.channel_post
        ? 'channel_post'
        : update.edited_channel_post
          ? 'edited_channel_post'
          : null;
  const moderatedMsg =
    update.message ||
    update.edited_message ||
    update.channel_post ||
    update.edited_channel_post;
  if (moderatedMsg && updateKind) {
    const chatType = moderatedMsg.chat?.type || 'unknown';
    const isGroupOrChannel =
      chatType === 'group' || chatType === 'supergroup' || chatType === 'channel';
    const settings = await ensurePlatformSettingsLoaded();
    const autoDeleteJoinLeaveEnabled = settings.autoDeleteJoinLeave !== false;
    const autoDeleteLinksEnabled = settings.autoDeleteLinks !== false;

    // A. Autodelete user join and leave service notifications in groups and channels
    const isServiceJoinLeave = Boolean(
      (moderatedMsg.new_chat_members && moderatedMsg.new_chat_members.length > 0) ||
      moderatedMsg.new_chat_participant ||
      moderatedMsg.new_chat_member ||
      moderatedMsg.left_chat_member ||
      moderatedMsg.left_chat_participant
    );

    if (isServiceJoinLeave) {
      if (!autoDeleteJoinLeaveEnabled) {
        recordModerationDiagnostic({
          timestamp: new Date().toISOString(),
          updateId: update.update_id,
          updateKind,
          chatId: String(moderatedMsg.chat.id),
          chatType,
          messageId: moderatedMsg.message_id,
          isServiceJoinLeave: true,
          hasLink: false,
          autoDeleteJoinLeave: false,
          autoDeleteLinks: autoDeleteLinksEnabled,
          status: 'SERVICE_JOIN_LEAVE_DISABLED',
          deleteAttempted: false,
        });
        return { ok: true, status: 'SERVICE_JOIN_LEAVE_DISABLED' };
      }
      logger.info(
        { chatId: moderatedMsg.chat.id, chatType, messageId: moderatedMsg.message_id },
        'Autodeleting user join/leave service message in group/channel',
      );
      const delRes = await deleteMessageReliably(moderatedMsg.chat.id, moderatedMsg.message_id);
      const status = delRes.ok ? 'SERVICE_JOIN_LEAVE_DELETED' : 'SERVICE_JOIN_LEAVE_DELETE_FAILED';
      if (!delRes.ok) {
        logger.warn(
          {
            chatId: moderatedMsg.chat.id,
            chatType,
            messageId: moderatedMsg.message_id,
            attempts: delRes.attempts,
            lastError: delRes.lastError,
          },
          'Failed to delete Telegram join/leave service message',
        );
      }
      recordModerationDiagnostic({
        timestamp: new Date().toISOString(),
        updateId: update.update_id,
        updateKind,
        chatId: String(moderatedMsg.chat.id),
        chatType,
        messageId: moderatedMsg.message_id,
        isServiceJoinLeave: true,
        hasLink: false,
        autoDeleteJoinLeave: true,
        autoDeleteLinks: autoDeleteLinksEnabled,
        status,
        deleteAttempted: true,
        deleteOk: delRes.ok,
        attempts: delRes.attempts,
        ...(delRes.lastError ? { deleteError: delRes.lastError } : {}),
      });
      return { ok: true, status };
    }

    // B. Autodelete messages/edits containing links or shorteners when sent by non-administrators
    if (isGroupOrChannel && autoDeleteLinksEnabled && containsLink(moderatedMsg)) {
      let isSenderAdmin = false;

      // Allow anonymous group admins posting as the group itself and linked-channel auto-forwards
      // External sender_chat (Send-as-Channel spam) must NOT be treated as group admin
      const isPostedAsGroupItself = Boolean(
        moderatedMsg.sender_chat &&
        String(moderatedMsg.sender_chat.id) === String(moderatedMsg.chat.id),
      );
      const isExternalChannelMask = Boolean(
        moderatedMsg.sender_chat &&
        String(moderatedMsg.sender_chat.id) !== String(moderatedMsg.chat.id) &&
        !moderatedMsg.is_automatic_forward,
      );

      if (
        isPostedAsGroupItself ||
        moderatedMsg.is_automatic_forward === true ||
        moderatedMsg.from?.id === 777000
      ) {
        isSenderAdmin = true;
      } else if (!isExternalChannelMask && moderatedMsg.from) {
        isSenderAdmin = await isChatAdminCached(moderatedMsg.chat.id, moderatedMsg.from.id);
      }

      if (!isSenderAdmin) {
        const wasEdited = Boolean(update.edited_message || update.edited_channel_post);
        logger.info(
          {
            chatId: moderatedMsg.chat.id,
            chatType,
            messageId: moderatedMsg.message_id,
            from: moderatedMsg.from?.id,
            edited: wasEdited,
          },
          wasEdited
            ? 'Autodeleting (unsending) edited message containing unauthorized link'
            : 'Autodeleting unauthorized link message in group/channel',
        );
        const delRes = await deleteMessageReliably(moderatedMsg.chat.id, moderatedMsg.message_id);
        const status = delRes.ok ? 'UNAUTHORIZED_LINK_DELETED' : 'UNAUTHORIZED_LINK_DELETE_FAILED';
        recordModerationDiagnostic({
          timestamp: new Date().toISOString(),
          updateId: update.update_id,
          updateKind,
          chatId: String(moderatedMsg.chat.id),
          chatType,
          messageId: moderatedMsg.message_id,
          isServiceJoinLeave: false,
          hasLink: true,
          autoDeleteJoinLeave: autoDeleteJoinLeaveEnabled,
          autoDeleteLinks: true,
          status,
          deleteAttempted: true,
          deleteOk: delRes.ok,
          attempts: delRes.attempts,
          ...(delRes.lastError ? { deleteError: delRes.lastError } : {}),
        });
        return { ok: true, status };
      }
    }
  }

  // 3. Handle Text Messages / Commands
  if (update.message && update.message.text) {
    const msg = update.message;
    const text = (msg.text || '').trim();
    const chatId = msg.chat.id;
    const fromId = msg.from ? BigInt(msg.from.id) : null;

    if (text === '/start' || text.startsWith('/start')) {
      const startParts = text.split(/\s+/);
      const startParam = startParts.length > 1 ? startParts.slice(1).join(' ').trim() : undefined;
      await handleStartCommand(chatId, msg.from, startParam);
      return { ok: true, status: 'START_COMMAND_HANDLED' };
    }

    if (text === '/mytickets' || text.startsWith('/mytickets')) {
      await registerBotUserIfPresent(msg.from);
      await handleMyTicketsCommand(chatId, fromId);
      return { ok: true, status: 'MYTICKETS_SHOWN' };
    }

    if (text === '/status' || text.startsWith('/status')) {
      await registerBotUserIfPresent(msg.from);
      await handleStatusCommand(chatId, fromId);
      return { ok: true, status: 'STATUS_SHOWN' };
    }

    if (text === '/help' || text.startsWith('/help')) {
      await registerBotUserIfPresent(msg.from);
      await handleHelpCommand(chatId);
      return { ok: true, status: 'HELP_SHOWN' };
    }
  }

  // 3. Handle Direct Receipt Media (Photo or Document) Uploaded in Bot Chat
  if (update.message && (update.message.photo || update.message.document)) {
    const msg = update.message;
    const chatId = msg.chat.id;
    const fromId = msg.from ? BigInt(msg.from.id) : null;

    if (!fromId) {
      await client.sendMessage(chatId, 'Unable to identify Telegram user.');
      return { ok: true, status: 'NO_USER' };
    }

    const user = await prisma.user.findUnique({
      where: { telegramUserId: fromId },
    });

    if (!user) {
      await client.sendMessage(
        chatId,
        'Please start the bot using /start before sending receipts.',
      );
      return { ok: true, status: 'USER_NOT_REGISTERED' };
    }

    // Find user's active reservation awaiting payment
    const pendingReservation = await prisma.reservation.findFirst({
      where: {
        userId: user.id,
        status: ReservationStatus.AWAITING_PAYMENT,
        holdExpiresAt: { gt: new Date() },
      },
      include: {
        items: true,
        lottery: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!pendingReservation) {
      await client.sendMessage(
        chatId,
        `ℹ️ <b>Receipt received</b>, but you do not have an active Online House reservation awaiting payment.\n\nOpen the Mini App to select your lucky numbers first!`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '🎟 Open Online House App',
                  web_app: { url: getCleanMiniAppUrl() },
                },
              ],
            ],
          },
        },
      );
      return { ok: true, status: 'NO_PENDING_RESERVATION' };
    }

    // Extract photo or document file_id
    let fileId = '';
    let originalFilename = 'telegram_receipt.jpg';
    let mimeType = 'image/jpeg';
    let fileSizeBytes = 0;

    if (msg.photo && msg.photo.length > 0) {
      const largestPhoto = msg.photo[msg.photo.length - 1]!;
      fileId = largestPhoto.file_id;
      fileSizeBytes = largestPhoto.file_size || 0;
    } else if (msg.document) {
      fileId = msg.document.file_id;
      originalFilename = msg.document.file_name || 'receipt.pdf';
      mimeType = msg.document.mime_type || 'application/pdf';
      fileSizeBytes = msg.document.file_size || 0;
    }

    // Download buffer to compute SHA-256 for audit & duplicate checks
    let fileSha256 = crypto.randomBytes(16).toString('hex');
    try {
      const fileInfo = await client.getFile(fileId);
      if (fileInfo?.file_path) {
        const buf = await client.downloadFile(fileInfo.file_path);
        fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
        fileSizeBytes = buf.length;
      }
    } catch (err) {
      logger.warn({ err, fileId }, 'Could not download photo to compute sha256; generated fallback hash');
    }

    const storageKey = `tg:${fileId}`;
    const paymentReference = (msg.caption || '').trim() || null;

    // Transition reservation and create payment submission
    await prisma.$transaction(async (tx) => {
      await tx.paymentSubmission.create({
        data: {
          reservationId: pendingReservation.id,
          submittedBy: user.id,
          storageKey,
          originalFilename,
          mimeType,
          fileSizeBytes: BigInt(fileSizeBytes),
          fileSha256,
          paymentReference,
          status: PaymentStatus.SUBMITTED,
        },
      });

      await tx.reservation.update({
        where: { id: pendingReservation.id },
        data: {
          status: ReservationStatus.PENDING_REVIEW,
          submittedAt: new Date(),
        },
      });

      const numberIds = pendingReservation.items.map((i) => i.lotteryNumberId);
      await tx.lotteryNumber.updateMany({
        where: { id: { in: numberIds } },
        data: { status: NumberStatus.PENDING_REVIEW },
      });
    });

    clearSummaryCache(pendingReservation.lotteryId);

    const numbersList = pendingReservation.items
      .map((i) => i.numberValueSnapshot)
      .sort((a, b) => a - b)
      .join(', ');
    const amountFormatted = (Number(pendingReservation.totalAmountMinor) / 100).toFixed(2);

    await client.sendMessage(
      chatId,
      `✅ <b>Payment Receipt Registered!</b>\n\n` +
      `🏆 <b>Campaign:</b> ${pendingReservation.lottery.title}\n` +
      `🔢 <b>Selected Numbers (${pendingReservation.ticketCount}):</b> [ ${numbersList} ]\n` +
      `💰 <b>Amount:</b> ${amountFormatted} ETB\n` +
      `⏳ <b>Status:</b> <i>Pending Verification</i>\n\n` +
      `<i>Your payment proof has been attached and will be verified by our team. You'll receive a confirmation notification here once approved!</i>`,
    );

    return { ok: true, status: 'PAYMENT_RECEIPT_ATTACHED' };
  }

  return { ok: true, status: 'NO_ACTION' };
}

export const CHANNEL_POST_TTL_MS = 24 * 60 * 60 * 1000;

function escapeTelegramHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildChannelPostChunks(
  headerText: string,
  numberLines: string[],
  footerText: string,
  maxLength = 3850,
): string[] {
  if (numberLines.length === 0) {
    return [`${headerText}\n\n<i>No numbers configured.</i>${footerText}`];
  }

  const sectionHeader = '\n\n';
  const contHeader = '';
  const chunks: string[] = [];
  let currentPrefix = `${headerText}${sectionHeader}`;
  let currentNumberLines: string[] = [];

  for (const line of numberLines) {
    const candidate =
      currentNumberLines.length === 0
        ? `${currentPrefix}${line}`
        : `${currentPrefix}${currentNumberLines.join('\n')}\n${line}`;
    if (candidate.length > maxLength && currentNumberLines.length > 0) {
      chunks.push(`${currentPrefix}${currentNumberLines.join('\n')}`);
      currentPrefix = contHeader;
      currentNumberLines = [line];
    } else {
      currentNumberLines.push(line);
    }
  }

  if (currentNumberLines.length > 0) {
    const finalBody = `${currentPrefix}${currentNumberLines.join('\n')}`;
    if (!footerText || finalBody.length + footerText.length <= maxLength || currentNumberLines.length === 1) {
      chunks.push(`${finalBody}${footerText}`);
    } else {
      const lastLine = currentNumberLines.pop()!;
      chunks.push(`${currentPrefix}${currentNumberLines.join('\n')}`);
      chunks.push(`${contHeader}${lastLine}${footerText}`);
    }
  }

  return chunks;
}

/**
 * Deletes Telegram group/channel autoposts that are older than 24 hours and prunes their DB tracking rows.
 */
export async function cleanupExpiredChannelPosts(ttlMs = CHANNEL_POST_TTL_MS): Promise<{
  checkedCount: number;
  deletedCount: number;
}> {
  const cutoff = new Date(Date.now() - ttlMs);
  const expiredPosts = await prisma.channelPost.findMany({
    where: {
      lastPublishedAt: { lt: cutoff },
    },
  });

  if (expiredPosts.length === 0) {
    return { checkedCount: 0, deletedCount: 0 };
  }

  const client = getTelegramClient();
  let deletedCount = 0;

  for (const post of expiredPosts) {
    try {
      if (post.chatId !== 0n && post.messageId > 0n) {
        if (client.deleteMessageWithResult) {
          await client.deleteMessageWithResult(post.chatId.toString(), Number(post.messageId));
        } else {
          await client.deleteMessage(post.chatId.toString(), Number(post.messageId));
        }
      }
      await prisma.channelPost.delete({ where: { id: post.id } }).catch(() => {});
      deletedCount++;
    } catch (err) {
      logger.warn({ err, postId: post.id }, 'Failed to delete expired 24h Telegram channel post');
    }
  }

  return { checkedCount: expiredPosts.length, deletedCount };
}

type ChannelProgressResult = {
  success: boolean;
  throttled?: boolean;
  nextAllowedAt?: Date;
  channelConfigured?: boolean;
  error?: string;
  messagesSent?: number;
  deduplicated?: boolean;
};

export interface ChannelSyncJobStatus {
  lotteryId: string;
  isPosting: boolean;
  status: 'posting' | 'completed' | 'failed';
  sentChunks: number;
  totalChunks: number;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
}

export interface ManualChannelSyncTriggerResult {
  ok: boolean;
  channelConfigured: boolean;
  started?: boolean;
  background?: boolean;
  isPosting?: boolean;
  sentChunks?: number;
  totalChunks?: number;
  alreadyPosting?: boolean;
  rateLimited?: boolean;
  cooldownSeconds?: number;
  messagesSent?: number;
  message: string;
}

const MANUAL_SYNC_COOLDOWN_MS = 60_000;
const CHANNEL_SYNC_LOCK_TTL_SECONDS = 900;

const inFlightChannelProgressSyncs = new Map<string, Promise<ChannelProgressResult>>();
const manualSyncCooldownUntil = new Map<string, number>();
const channelSyncStatusById = new Map<string, ChannelSyncJobStatus>();

export function resetChannelSyncStateForTests(): void {
  inFlightChannelProgressSyncs.clear();
  manualSyncCooldownUntil.clear();
  channelSyncStatusById.clear();
}

function updateChannelSyncJobStatus(status: ChannelSyncJobStatus): ChannelSyncJobStatus {
  channelSyncStatusById.set(status.lotteryId, status);
  void cache.set(`channel_sync:status:${status.lotteryId}`, JSON.stringify(status), CHANNEL_SYNC_LOCK_TTL_SECONDS).catch(() => undefined);
  emitChannelSyncStatus(status);
  return status;
}

export async function getAllActiveChannelSyncStatuses(): Promise<{
  active: Record<string, ChannelSyncJobStatus>;
}> {
  const active: Record<string, ChannelSyncJobStatus> = {};
  for (const [lotteryId, status] of channelSyncStatusById.entries()) {
    const stillRunning = inFlightChannelProgressSyncs.has(lotteryId);
    if (status.isPosting && stillRunning) {
      active[lotteryId] = status;
    } else if (status.isPosting && !stillRunning) {
      // Heal stale in-memory state if an unexpected crash cleared inFlight map
      const closed: ChannelSyncJobStatus = {
        ...status,
        isPosting: false,
        status: 'failed',
        updatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      };
      channelSyncStatusById.set(lotteryId, closed);
    }
  }
  return { active };
}

type ChannelSyncPreflightOk = {
  ok: true;
  normalizedChannelId: string;
  lottery: NonNullable<Awaited<ReturnType<typeof prisma.lottery.findUnique>>>;
};

type ChannelSyncPreflightFail = {
  ok: false;
  result: ChannelProgressResult;
};

async function prepareChannelSyncPreflight(
  lotteryId: string,
  options?: { force?: boolean },
): Promise<ChannelSyncPreflightOk | ChannelSyncPreflightFail> {
  // Always ensure settings (including telegramChannelId) are loaded from Postgres/cache;
  // force-sync reads directly from Postgres so saved Settings take effect immediately across all workers/instances
  if (options?.force) {
    await refreshPlatformSettingsFromStore();
  } else {
    await ensurePlatformSettingsLoaded();
  }

  const rawConfigured = getPlatformTelegramChannelId();
  const { target: normalizedChannelId, isInviteLink } = normalizeTelegramChannelTarget(rawConfigured);

  if (!normalizedChannelId) {
    logger.debug('No Telegram channel/group configured in Superadmin Settings; skipping channel progress update');
    return { ok: false, result: { success: true, channelConfigured: false } };
  }

  if (isInviteLink) {
    return {
      ok: false,
      result: {
        success: false,
        channelConfigured: true,
        error:
          'Telegram invite links (t.me/+...) cannot be used by the Bot API. Please enter the public @username or numeric group ID (-100...) in Settings.',
      },
    };
  }

  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
  });
  if (!lottery) {
    return { ok: false, result: { success: false, channelConfigured: true, error: 'Campaign not found.' } };
  }

  const client = getTelegramClient();
  // Check that the bot is actually an Administrator in the configured group/channel before posting
  if (options?.force && typeof client.getMe === 'function' && typeof client.getChatMember === 'function') {
    try {
      const bot = await client.getMe();
      const member = await client.getChatMember(normalizedChannelId, bot.id);
      const isAdmin = member?.status === 'administrator' || member?.status === 'creator';
      if (!isAdmin) {
        return {
          ok: false,
          result: {
            success: false,
            channelConfigured: true,
            error: `Bot @${bot.username || bot.first_name} is not an Administrator in "${normalizedChannelId}". Make the bot an Admin in Telegram first.`,
          },
        };
      }
    } catch (memberErr: unknown) {
      const mErrMsg = memberErr instanceof Error ? memberErr.message : String(memberErr);
      if (mErrMsg.includes('chat not found') || mErrMsg.includes('bot is not a member') || mErrMsg.includes('Forbidden')) {
        return {
          ok: false,
          result: {
            success: false,
            channelConfigured: true,
            error: mErrMsg.includes('chat not found')
              ? `Telegram group/channel "${normalizedChannelId}" was not found. Make sure the bot is added to the group as Admin and double-check the @username or numeric ID (-100...).`
              : `Bot is not a member of "${normalizedChannelId}". Add the bot to the Telegram group/channel as Administrator.`,
          },
        };
      }
    }
  }

  return { ok: true, normalizedChannelId, lottery };
}

async function getManualSyncCooldownRemainingSec(lotteryId: string): Promise<number> {
  const now = Date.now();
  let expiresAtMs = manualSyncCooldownUntil.get(lotteryId) ?? 0;
  if (expiresAtMs <= now) {
    manualSyncCooldownUntil.delete(lotteryId);
    const cachedCooldown = await cache.get<string>(`channel_sync:cooldown:${lotteryId}`).catch(() => null);
    const parsed = cachedCooldown ? Number(cachedCooldown) : 0;
    if (Number.isFinite(parsed) && parsed > now) {
      expiresAtMs = parsed;
      manualSyncCooldownUntil.set(lotteryId, parsed);
    }
  }
  return expiresAtMs > now ? Math.max(1, Math.ceil((expiresAtMs - now) / 1000)) : 0;
}

/**
 * Validates settings/admin permissions upfront, enforces a 1-minute cooldown + active-job check,
 * and launches the chunked Telegram channel sync in the background so closing the Mini App never
 * aborts posting all numbers.
 */
export async function triggerManualChannelSync(
  lotteryId: string,
): Promise<ManualChannelSyncTriggerResult> {
  const inFlightLockRaw = await cache.get<string>(`channel_sync:inflight:${lotteryId}`).catch(() => null);
  const currentJob = channelSyncStatusById.get(lotteryId);
  const isActivelyPosting =
    inFlightChannelProgressSyncs.has(lotteryId) || Boolean(currentJob?.isPosting) || Boolean(inFlightLockRaw);
  const remainingCooldownSec = await getManualSyncCooldownRemainingSec(lotteryId);

  if (isActivelyPosting) {
    const sent = currentJob?.sentChunks ?? 0;
    const total = currentJob?.totalChunks ?? 0;
    const progressText = total > 0 ? ` (${sent}/${total} messages sent)` : '';
    return {
      ok: true,
      alreadyPosting: true,
      isPosting: true,
      sentChunks: sent,
      totalChunks: total,
      rateLimited: true,
      channelConfigured: true,
      cooldownSeconds: remainingCooldownSec || 60,
      message: `Posting numbers to your Telegram group/channel is still in progress${progressText}. Please wait until all numbers finish posting.`,
    };
  }

  if (remainingCooldownSec > 0) {
    return {
      ok: true,
      alreadyPosting: false,
      isPosting: false,
      rateLimited: true,
      channelConfigured: true,
      cooldownSeconds: remainingCooldownSec,
      message: `Numbers were just posted to Telegram. Please wait ${remainingCooldownSec}s before clicking Sync Channel again.`,
    };
  }

  const preflight = await prepareChannelSyncPreflight(lotteryId, { force: true });
  if (!preflight.ok) {
    return {
      ok: preflight.result.channelConfigured === false,
      channelConfigured: preflight.result.channelConfigured ?? true,
      isPosting: false,
      messagesSent: 0,
      message:
        preflight.result.channelConfigured === false
          ? 'No Telegram group or channel is configured in Settings.'
          : preflight.result.error || 'Failed to publish to the configured Telegram group/channel.',
    };
  }

  const expiresAt = Date.now() + MANUAL_SYNC_COOLDOWN_MS;
  manualSyncCooldownUntil.set(lotteryId, expiresAt);
  await cache.set(`channel_sync:cooldown:${lotteryId}`, String(expiresAt), 60).catch(() => undefined);

  const totalNumbersCount = Math.max(1, preflight.lottery.numberEnd - preflight.lottery.numberStart + 1);
  const estimatedChunks = Math.max(1, Math.ceil(totalNumbersCount / 100));
  const startedAtIso = new Date().toISOString();
  updateChannelSyncJobStatus({
    lotteryId,
    isPosting: true,
    status: 'posting',
    sentChunks: 0,
    totalChunks: estimatedChunks,
    startedAt: startedAtIso,
    updatedAt: startedAtIso,
  });

  // Fire and forget in the Node server process; `inFlightChannelProgressSyncs` is populated synchronously
  void updateChannelProgressPost(lotteryId, { force: true, preloadedPreflight: preflight }).catch((err) => {
    logger.error({ err, lotteryId }, 'Background manual channel sync failed');
  });

  return {
    ok: true,
    started: true,
    background: true,
    isPosting: true,
    sentChunks: 0,
    totalChunks: estimatedChunks,
    channelConfigured: true,
    cooldownSeconds: 60,
    message:
      'Posting all numbers to your Telegram group/channel now. You can safely close the Mini App — posting continues automatically until finished.',
  };
}

/**
 * Publishes or updates a lottery campaign's progress autopost in the configured Telegram Group or Channel.
 * Includes remaining tickets, sold tickets, progress percentage, and each confirmed ticket alongside buyer contact.
 * Posts are automatically deleted after 24 hours by cleanupExpiredChannelPosts().
 */
export async function updateChannelProgressPost(
  lotteryId: string,
  options?: { force?: boolean; preloadedPreflight?: ChannelSyncPreflightOk },
): Promise<ChannelProgressResult> {
  // Only manual Sync Channel clicks pass { force: true }; never let automatic triggers post to the group
  if (!options?.force) {
    logger.debug({ lotteryId }, 'Skipping non-manual channel post; Sync Channel button click required');
    return {
      success: true,
      throttled: true,
      deduplicated: true,
      channelConfigured: true,
      messagesSent: 0,
    };
  }

  const existing = inFlightChannelProgressSyncs.get(lotteryId);
  if (existing) {
    return existing;
  }

  const syncPromise = executeChannelProgressPost(lotteryId, options).finally(() => {
    inFlightChannelProgressSyncs.delete(lotteryId);
  });
  inFlightChannelProgressSyncs.set(lotteryId, syncPromise);
  return syncPromise;
}

async function executeChannelProgressPost(
  lotteryId: string,
  options?: { force?: boolean; preloadedPreflight?: ChannelSyncPreflightOk },
): Promise<ChannelProgressResult> {
  const syncLockKey = `channel_sync:inflight:${lotteryId}`;
  const lockAcquired = await cache
    .setNx(syncLockKey, String(Date.now()), CHANNEL_SYNC_LOCK_TTL_SECONDS)
    .catch(() => true);
  if (!lockAcquired) {
    logger.debug({ lotteryId }, 'Channel progress sync already in progress; skipping duplicate trigger');
    return {
      success: true,
      throttled: true,
      deduplicated: true,
      channelConfigured: true,
      messagesSent: 0,
    };
  }

  try {
    const preflight =
      options?.preloadedPreflight ?? (await prepareChannelSyncPreflight(lotteryId, options));
    if (!preflight.ok) {
      return preflight.result;
    }

    const { normalizedChannelId, lottery } = preflight;

    // Clean up any expired (>= 24h old) group/channel posts opportunistically
    await cleanupExpiredChannelPosts().catch((err) => {
      logger.debug({ err }, 'Non-blocking cleanupExpiredChannelPosts failed');
    });

    const confirmedItems = await prisma.reservationItem.findMany({
      where: {
        lotteryId,
        reservation: { status: ReservationStatus.CONFIRMED },
        lotteryNumber: { status: NumberStatus.RESERVED },
      },
      orderBy: { numberValueSnapshot: 'asc' },
      include: {
        lotteryNumber: {
          select: { status: true },
        },
        reservation: {
          select: {
            user: {
              select: {
                telegramUserId: true,
                username: true,
                firstName: true,
                lastName: true,
              },
            },
            paymentSubmissions: {
              where: { status: PaymentStatus.APPROVED },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { paymentReference: true },
            },
          },
        },
      },
    });

    const confirmedByNumber = new Map<number, string>();
    for (const item of confirmedItems) {
      const numStatus = (item as { lotteryNumber?: { status?: string } }).lotteryNumber?.status;
      if (numStatus && numStatus !== NumberStatus.RESERVED) {
        continue;
      }
      const payRef = item.reservation.paymentSubmissions?.[0]?.paymentReference;
      const contact = extractApprovedMemberContact(payRef, item.reservation.user);
      const phone = (contact.phoneNumber || '').trim();
      // Reserved numbers display phone number only (never fall back to buyer name or Telegram username)
      confirmedByNumber.set(item.numberValueSnapshot, phone || 'Reserved');
    }

    const allNumberLines: string[] = [];
    for (let num = lottery.numberStart; num <= lottery.numberEnd; num++) {
      const assigned = confirmedByNumber.get(num);
      if (assigned) {
        allNumberLines.push(
          assigned === 'Reserved'
            ? `<b>${num}</b> - Reserved`
            : `<b>${num}</b> - <code>${escapeTelegramHtml(assigned)}</code>`,
        );
      } else {
        allNumberLines.push(`<b>${num}</b> - Hinqabamne / አልተያዘም`);
      }
    }

    const headerText = `🎟 <b>${escapeTelegramHtml(lottery.title)}</b>`;
    const footerText = '';

    const chunks = buildChannelPostChunks(headerText, allNumberLines, footerText);
    const client = getTelegramClient();
    const miniAppUrl = getCleanMiniAppUrl(`?lottery=${lottery.slug}`);
    const botUsername =
      config.TELEGRAM_BOT_TOKEN && !config.TELEGRAM_BOT_TOKEN.includes('dummy')
        ? (await getBotUsername().catch(() => '')).replace(/^@+/, '')
        : '';
    const compactId = lottery.id.replace(/-/g, '');
    const channelLaunchUrl =
      botUsername && /^[a-f0-9]{32}$/i.test(compactId)
        ? `https://t.me/${botUsername}?start=play_${compactId}`
        : botUsername && lottery.slug.length <= 50 && /^[a-zA-Z0-9_-]+$/.test(lottery.slug)
          ? `https://t.me/${botUsername}?start=lottery_${lottery.slug}`
          : miniAppUrl;
    const replyMarkup = {
      inline_keyboard: [
        [
          {
            text: '🎟 Pick Lucky Numbers',
            url: channelLaunchUrl,
          },
        ],
      ],
    };

    const existingStatus = channelSyncStatusById.get(lotteryId);
    const startedAtIso = existingStatus?.isPosting ? existingStatus.startedAt : new Date().toISOString();
    let jobSettled = false;

    updateChannelSyncJobStatus({
      lotteryId,
      isPosting: true,
      status: 'posting',
      sentChunks: 0,
      totalChunks: chunks.length,
      startedAt: startedAtIso,
      updatedAt: new Date().toISOString(),
    });

    let activeTargetChat = normalizedChannelId;
    const createdMessageIds: Array<{ chatId: bigint; messageId: bigint }> = [];

    const sendChunkedAutopost = async (chatTarget: string) => {
      createdMessageIds.length = 0;
      const interChunkDelayMs = chunks.length > 15 ? 1100 : chunks.length > 3 ? 120 : 0;
      const maxAttempts = chunks.length > 15 ? 10 : 5;

      for (let i = 0; i < chunks.length; i++) {
        if (i > 0 && interChunkDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, interChunkDelayMs));
        }
        const chunkText = chunks[i]!;
        const isLastChunk = i === chunks.length - 1;
        const sendOptions = isLastChunk ? { reply_markup: replyMarkup } : undefined;

        let result: Record<string, unknown> | undefined;
        let chunkSent = false;
        for (let attempt = 0; attempt < maxAttempts && !chunkSent; attempt++) {
          try {
            result = await client.sendMessage(chatTarget, chunkText, sendOptions);
            chunkSent = true;
          } catch (sendErr: unknown) {
            if (sendErr instanceof TelegramRateLimitError && attempt < maxAttempts - 1) {
              // Honor Telegram's exact retry_after (without prematurely capping to 15s) so large 5000+ ticket syncs never abort midway
              const waitMs = Math.min(Math.max(1, sendErr.retryAfter || 5) * 1000 + 500, 120_000);
              logger.warn(
                { lotteryId, chatTarget, chunkIndex: i, totalChunks: chunks.length, retryAfter: sendErr.retryAfter, waitMs },
                'Telegram 429 during multi-chunk autopost; waiting full retry_after to resume on same chunk',
              );
              await new Promise((resolve) => setTimeout(resolve, waitMs));
              continue;
            }
            if (sendErr instanceof TelegramNetworkError && attempt < maxAttempts - 1) {
              logger.warn(
                { lotteryId, chatTarget, chunkIndex: i, totalChunks: chunks.length, err: sendErr.message },
                'Transient Telegram network error during chunked autopost; retrying chunk',
              );
              await new Promise((resolve) => setTimeout(resolve, 2000));
              continue;
            }
            throw sendErr;
          }
        }

        if (result && typeof result.message_id === 'number') {
          const chatObj = result.chat as { id?: number | string } | undefined;
          let numericChatId = 0n;
          if (chatObj?.id !== undefined && /^-?\d+$/.test(String(chatObj.id))) {
            numericChatId = BigInt(chatObj.id);
          } else if (/^-?\d+$/.test(chatTarget)) {
            numericChatId = BigInt(chatTarget);
          }
          createdMessageIds.push({
            chatId: numericChatId,
            messageId: BigInt(result.message_id),
          });
        }

        updateChannelSyncJobStatus({
          lotteryId,
          isPosting: true,
          status: 'posting',
          sentChunks: i + 1,
          totalChunks: chunks.length,
          startedAt: startedAtIso,
          updatedAt: new Date().toISOString(),
        });
      }
    };

    const publishedAt = new Date();
    try {
      try {
        await sendChunkedAutopost(activeTargetChat);
      } catch (err: unknown) {
        // Automatically migrate if a Telegram Basic Group was upgraded to a Supergroup (-100...)
        if (err instanceof TelegramApiError && err.migrateToChatId && createdMessageIds.length === 0) {
          activeTargetChat = err.migrateToChatId;
          updatePlatformSettingsState({ telegramChannelId: activeTargetChat });
          await sendChunkedAutopost(activeTargetChat);
        } else {
          throw err;
        }
      }

      await cache
        .set(`channel_autopost:last_posted:${lotteryId}`, String(Date.now()), 7 * 24 * 60 * 60)
        .catch(() => undefined);

      const finalMessagesSent = createdMessageIds.length || chunks.length;
      const doneAtIso = new Date().toISOString();
      updateChannelSyncJobStatus({
        lotteryId,
        isPosting: false,
        status: 'completed',
        sentChunks: finalMessagesSent,
        totalChunks: chunks.length,
        startedAt: startedAtIso,
        updatedAt: doneAtIso,
        completedAt: doneAtIso,
      });
      jobSettled = true;

      return {
        success: true,
        channelConfigured: true,
        messagesSent: finalMessagesSent,
      };
    } catch (err: unknown) {
      if (err instanceof TelegramRateLimitError) {
        const waitSeconds = err.retryAfter || 5;
        const failMsg = `Telegram rate limit reached after sending ${createdMessageIds.length} message(s). Please wait ~${waitSeconds}s before syncing again.`;
        const failAtIso = new Date().toISOString();
        updateChannelSyncJobStatus({
          lotteryId,
          isPosting: false,
          status: 'failed',
          sentChunks: createdMessageIds.length,
          totalChunks: chunks.length,
          startedAt: startedAtIso,
          updatedAt: failAtIso,
          completedAt: failAtIso,
          error: failMsg,
        });
        jobSettled = true;
        return {
          success: false,
          throttled: true,
          channelConfigured: true,
          messagesSent: createdMessageIds.length,
          error: failMsg,
        };
      }

      const errMsg = err instanceof Error ? err.message : String(err);
      const isPermissionOrTargetError =
        errMsg.includes('403') ||
        errMsg.includes('not a member') ||
        errMsg.includes('bot was kicked') ||
        errMsg.includes('chat not found') ||
        errMsg.includes('not enough rights') ||
        errMsg.includes('CHAT_WRITE_FORBIDDEN') ||
        errMsg.includes('need administrator rights') ||
        errMsg.includes('Unauthorized') ||
        errMsg.includes('401');

      if (isPermissionOrTargetError) {
        let friendlyError = `Telegram could not post to "${activeTargetChat}": ${errMsg}`;
        if (errMsg.includes('not enough rights') || errMsg.includes('CHAT_WRITE_FORBIDDEN') || errMsg.includes('need administrator')) {
          friendlyError = `Bot does not have permission to send messages in "${activeTargetChat}". Grant Administrator rights with "Send/Post Messages" enabled.`;
        } else if (errMsg.includes('chat not found')) {
          friendlyError = `Telegram group/channel "${activeTargetChat}" was not found. Make sure the bot is added to the group as Admin and double-check the @username or numeric ID (-100...).`;
        } else if (errMsg.includes('403') || errMsg.includes('not a member') || errMsg.includes('bot was kicked')) {
          friendlyError = `Bot is not a member of "${activeTargetChat}". Add the bot to the Telegram group/channel as Administrator.`;
        }
        logger.warn({ lotteryId, channelId: activeTargetChat, errMsg }, friendlyError);
        const failAtIso = new Date().toISOString();
        updateChannelSyncJobStatus({
          lotteryId,
          isPosting: false,
          status: 'failed',
          sentChunks: createdMessageIds.length,
          totalChunks: chunks.length,
          startedAt: startedAtIso,
          updatedAt: failAtIso,
          completedAt: failAtIso,
          error: friendlyError,
        });
        jobSettled = true;
        return { success: false, channelConfigured: true, error: friendlyError };
      }

      const failAtIso = new Date().toISOString();
      updateChannelSyncJobStatus({
        lotteryId,
        isPosting: false,
        status: 'failed',
        sentChunks: createdMessageIds.length,
        totalChunks: chunks.length,
        startedAt: startedAtIso,
        updatedAt: failAtIso,
        completedAt: failAtIso,
        error: errMsg,
      });
      jobSettled = true;
      logger.error({ err, lotteryId, channelId: activeTargetChat }, 'Failed to post Telegram group/channel progress message');
      throw err;
    } finally {
      if (!jobSettled) {
        const closedAtIso = new Date().toISOString();
        updateChannelSyncJobStatus({
          lotteryId,
          isPosting: false,
          status: 'failed',
          sentChunks: createdMessageIds.length,
          totalChunks: chunks.length,
          startedAt: startedAtIso,
          updatedAt: closedAtIso,
          completedAt: closedAtIso,
        });
      }
      // Track every newly posted message ID with timestamp (even if a later chunk failed) so 24h cleanup deletes them all cleanly
      for (const msg of createdMessageIds) {
        await prisma.channelPost
          .create({
            data: {
              lotteryId,
              chatId: msg.chatId,
              messageId: msg.messageId,
              postType: 'PROGRESS',
              lastPublishedAt: publishedAt,
            },
          })
          .catch((persistErr) => {
            logger.warn(
              { persistErr, lotteryId, messageId: String(msg.messageId) },
              'Failed to track ChannelPost for 24h cleanup',
            );
          });
      }
    }
  } finally {
    await cache.del(syncLockKey).catch(() => undefined);
  }
}

export interface ScheduledAutopostResult {
  checkedCount: number;
  postedCount: number;
  skippedReason?: 'running' | 'disabled' | 'no_channel' | 'bot_not_admin' | 'no_open_lotteries';
}

let isScheduledAutopostRunning = false;

/**
 * Periodically broadcasts open campaign ticket boards to the Superadmin-configured
 * Telegram channel or supergroup according to `channelAutopostIntervalMinutes`.
 * When interval is 0 (Manual Only), this returns immediately without posting.
 */
export async function runScheduledChannelAutopost(): Promise<ScheduledAutopostResult> {
  if (isScheduledAutopostRunning) {
    return { checkedCount: 0, postedCount: 0, skippedReason: 'running' };
  }

  isScheduledAutopostRunning = true;
  try {
    const settings = await refreshPlatformSettingsFromStore();
    const intervalMinutes = normalizeAutopostIntervalMinutes(settings.channelAutopostIntervalMinutes);
    if (intervalMinutes <= 0) {
      return { checkedCount: 0, postedCount: 0, skippedReason: 'disabled' };
    }

    const rawConfigured = getPlatformTelegramChannelId();
    const { target: channelTarget, isInviteLink } = normalizeTelegramChannelTarget(rawConfigured);
    if (!channelTarget || isInviteLink) {
      return { checkedCount: 0, postedCount: 0, skippedReason: 'no_channel' };
    }

    const client = getTelegramClient();
    if (typeof client.getMe === 'function' && typeof client.getChatMember === 'function') {
      try {
        const bot = await client.getMe();
        const member = await client.getChatMember(channelTarget, bot.id);
        const isAdmin = member?.status === 'administrator' || member?.status === 'creator';
        if (!isAdmin) {
          logger.warn(
            { channelTarget, botUsername: bot.username },
            'Scheduled autopost skipped: bot is not an administrator in configured channel/supergroup',
          );
          return { checkedCount: 0, postedCount: 0, skippedReason: 'bot_not_admin' };
        }
      } catch (memberErr: unknown) {
        const msg = memberErr instanceof Error ? memberErr.message : String(memberErr);
        if (
          msg.includes('chat not found') ||
          msg.includes('bot is not a member') ||
          msg.includes('Forbidden') ||
          msg.includes('kicked')
        ) {
          logger.warn({ channelTarget, errMsg: msg }, 'Scheduled autopost skipped: bot cannot access configured channel/supergroup');
          return { checkedCount: 0, postedCount: 0, skippedReason: 'bot_not_admin' };
        }
      }
    }

    if (typeof (prisma as unknown as { lottery?: { findMany?: unknown } }).lottery?.findMany !== 'function') {
      return { checkedCount: 0, postedCount: 0, skippedReason: 'no_open_lotteries' };
    }

    const openLotteries = await prisma.lottery.findMany({
      where: { status: LotteryStatus.OPEN },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true },
    });

    if (!Array.isArray(openLotteries) || openLotteries.length === 0) {
      return { checkedCount: 0, postedCount: 0, skippedReason: 'no_open_lotteries' };
    }

    const intervalMs = intervalMinutes * 60 * 1000;
    const nowMs = Date.now();
    let postedCount = 0;

    for (let idx = 0; idx < openLotteries.length; idx++) {
      const lottery = openLotteries[idx]!;
      const lastPostedCacheKey = `channel_autopost:last_posted:${lottery.id}`;
      const lockKey = `channel_autopost:lock:${lottery.id}`;

      const cachedLastStr = await cache.get<string>(lastPostedCacheKey).catch(() => null);
      const cachedLastMs = cachedLastStr ? Number(cachedLastStr) : 0;

      let dbLastMs = 0;
      if (typeof (prisma as unknown as { channelPost?: { findFirst?: unknown } }).channelPost?.findFirst === 'function') {
        const latestPost = await prisma.channelPost
          .findFirst({
            where: { lotteryId: lottery.id, postType: 'PROGRESS' },
            orderBy: { lastPublishedAt: 'desc' },
            select: { lastPublishedAt: true },
          })
          .catch(() => null);
        if (latestPost?.lastPublishedAt) {
          dbLastMs = new Date(latestPost.lastPublishedAt).getTime();
        }
      }

      const lastPostedMs = Math.max(Number.isFinite(cachedLastMs) ? cachedLastMs : 0, dbLastMs);
      if (lastPostedMs > 0 && nowMs - lastPostedMs < intervalMs) {
        continue;
      }

      const lockAcquired = await cache.setNx(lockKey, String(nowMs), 60).catch(() => true);
      if (!lockAcquired) {
        continue;
      }

      try {
        const res = await updateChannelProgressPost(lottery.id, { force: true });
        if (res.success && (res.messagesSent ?? 0) > 0) {
          postedCount += 1;
          await cache
            .set(lastPostedCacheKey, String(Date.now()), 7 * 24 * 60 * 60)
            .catch(() => undefined);
          if (idx < openLotteries.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        } else if (res.throttled) {
          break;
        }
      } catch (err) {
        logger.warn({ err, lotteryId: lottery.id }, 'Scheduled autopost failed for campaign');
      } finally {
        await cache.del(lockKey).catch(() => undefined);
      }
    }

    return { checkedCount: openLotteries.length, postedCount };
  } finally {
    isScheduledAutopostRunning = false;
  }
}
