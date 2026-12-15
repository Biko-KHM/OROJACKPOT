import { config } from '../../config/index.js';
import { prisma } from '../../db/index.js';
import { cache, CACHE_KEYS } from '../cache/index.js';
import { getTelegramClient } from '../telegram/client.js';
import { logger } from '../../logger/index.js';

export interface PlatformSettingsState {
  dualApprovalRequired?: boolean;
  dualApprovalThresholdMinor?: string;
  reviewEscalationDelayMinutes?: number;
  maintenanceMode?: boolean;
  customerSupportTelegram?: string;
  telegramChannelId?: string;
  channelAutopostIntervalMinutes?: number;
  autoDeleteJoinLeave?: boolean;
  autoDeleteLinks?: boolean;
}

export function normalizeAutopostIntervalMinutes(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.min(10_080, Math.floor(num));
}

let platformSettings: PlatformSettingsState = {
  dualApprovalRequired: false,
  dualApprovalThresholdMinor: '1000000',
  reviewEscalationDelayMinutes: 120,
  maintenanceMode: false,
  customerSupportTelegram: '@orojackpotsupport',
  telegramChannelId: config.TELEGRAM_CHANNEL_ID || '',
  channelAutopostIntervalMinutes: 0,
  autoDeleteJoinLeave: true,
  autoDeleteLinks: true,
};

const PLATFORM_SETTINGS_CACHE_TTL_SECONDS = 60;
const STORE_SYNC_TTL_MS = 30_000;

let cachedBotUsername: string | null = null;
let lastBotInfoFetch = 0;
let settingsInitPromise: Promise<void> | null = null;
let settingsMutationVersion = 0;
let hasLoadedFromBackingStore = false;
let lastStoreSyncAt = 0;

export function normalizeTelegramChannelTarget(raw?: string | null): {
  target: string;
  isInviteLink: boolean;
} {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { target: '', isInviteLink: false };
  }

  // Never allow unit-test placeholder ID to leak into non-test environments
  if (trimmed === '-1001234567890' && config.NODE_ENV !== 'test') {
    return { target: '', isInviteLink: false };
  }

  // Handle full t.me / telegram.me links cleanly
  const linkMatch = trimmed.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/(.+)$/i);
  if (linkMatch && linkMatch[1]) {
    const slug = linkMatch[1].split(/[?#]/)[0]?.replace(/^\/+|\/+$/g, '') || '';
    if (!slug || slug.startsWith('+') || slug.toLowerCase().startsWith('joinchat/')) {
      return { target: trimmed, isInviteLink: true };
    }
    return { target: slug.startsWith('@') ? slug : `@${slug}`, isInviteLink: false };
  }

  // Numeric group / supergroup / channel ID (e.g. -1001234567890 or -412345678)
  if (/^-?\d+$/.test(trimmed)) {
    return { target: trimmed, isInviteLink: false };
  }

  return {
    target: trimmed.startsWith('@') ? trimmed : `@${trimmed}`,
    isInviteLink: false,
  };
}

export function normalizeCustomerSupportTelegram(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';

  const inviteMatch = trimmed.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/(\+.+|joinchat\/.+)$/i);
  if (inviteMatch && inviteMatch[1]) {
    return `https://t.me/${inviteMatch[1].replace(/^\/+/, '')}`;
  }

  const linkMatch = trimmed.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/@?([a-zA-Z0-9_]{3,64})/i);
  if (linkMatch && linkMatch[1]) {
    return `@${linkMatch[1]}`;
  }

  const cleaned = trimmed.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '');
  return cleaned ? `@${cleaned}` : '';
}

function applySettingsSnapshot(
  snapshot: Partial<PlatformSettingsState> & { explicitChannelUpdate?: boolean },
): void {
  const prevChannel = platformSettings.telegramChannelId || '';
  const hasChannelField = Object.prototype.hasOwnProperty.call(snapshot, 'telegramChannelId');
  const hasSupportField = Object.prototype.hasOwnProperty.call(snapshot, 'customerSupportTelegram');

  platformSettings = {
    ...platformSettings,
    ...snapshot,
  };

  if (Object.prototype.hasOwnProperty.call(snapshot, 'channelAutopostIntervalMinutes')) {
    platformSettings.channelAutopostIntervalMinutes = normalizeAutopostIntervalMinutes(
      snapshot.channelAutopostIntervalMinutes,
    );
  }

  if (hasSupportField && typeof snapshot.customerSupportTelegram === 'string') {
    platformSettings.customerSupportTelegram = normalizeCustomerSupportTelegram(snapshot.customerSupportTelegram);
  }

  if (hasChannelField && typeof snapshot.telegramChannelId === 'string') {
    const { target } = normalizeTelegramChannelTarget(snapshot.telegramChannelId);
    if (!target && prevChannel && !snapshot.explicitChannelUpdate) {
      // Never silently clear an already-saved group/channel unless Superadmin explicitly cleared it
      platformSettings.telegramChannelId = prevChannel;
    } else {
      platformSettings.telegramChannelId = target;
    }
  } else if (prevChannel && !platformSettings.telegramChannelId) {
    platformSettings.telegramChannelId = prevChannel;
  }

  if (platformSettings.telegramChannelId) {
    (config as { TELEGRAM_CHANNEL_ID?: string }).TELEGRAM_CHANNEL_ID = platformSettings.telegramChannelId;
  }
}

/**
 * Returns the currently active Telegram Channel or Group ID (from database / superadmin settings).
 * Does not require TELEGRAM_CHANNEL_ID in environment variables.
 */
export function getPlatformTelegramChannelId(): string {
  const raw = platformSettings.telegramChannelId || config.TELEGRAM_CHANNEL_ID || '';
  return normalizeTelegramChannelTarget(raw).target;
}

export function getPlatformSettings(): PlatformSettingsState {
  return { ...platformSettings };
}

export function updatePlatformSettingsState(
  patch: Partial<PlatformSettingsState> & { explicitChannelUpdate?: boolean },
): PlatformSettingsState {
  settingsMutationVersion += 1;
  hasLoadedFromBackingStore = true;
  lastStoreSyncAt = Date.now();
  applySettingsSnapshot(patch);
  return { ...platformSettings };
}

/**
 * Dynamically resolves the Telegram Bot's username using getMe() via Bot Token.
 * Cached for 5 minutes to avoid rate limits.
 * If the username is changed in @BotFather, this updates automatically without frontend redeployment.
 */
export async function getBotUsername(): Promise<string> {
  const now = Date.now();
  if (cachedBotUsername && now - lastBotInfoFetch < 300_000) {
    return cachedBotUsername;
  }

  try {
    const client = getTelegramClient();
    if (config.TELEGRAM_BOT_TOKEN && !config.TELEGRAM_BOT_TOKEN.includes('dummy')) {
      const me = await client.getMe();
      if (me && me.username) {
        cachedBotUsername = me.username;
        lastBotInfoFetch = now;
        return cachedBotUsername;
      }
    }
  } catch (err) {
    logger.debug({ err }, 'Failed to fetch bot username via Telegram getMe');
  }

  return cachedBotUsername || 'OrojackpotBot';
}

async function syncSettingsFromBackingStore(): Promise<void> {
  const startVersion = settingsMutationVersion;
  try {
    // Postgres auditLog is the durable source of truth so stale Redis keys never win
    const latestAudit = await prisma.auditLog.findFirst({
      where: { action: 'PLATFORM_SETTINGS_UPDATED', entityType: 'SETTINGS' },
      orderBy: { createdAt: 'desc' },
    });
    if (settingsMutationVersion !== startVersion) return;

    if (latestAudit && latestAudit.details && typeof latestAudit.details === 'object') {
      const latestDetails = latestAudit.details as Partial<PlatformSettingsState> & {
        explicitChannelUpdate?: boolean;
      };
      const isDummyOrNonExplicitEmpty =
        (config.NODE_ENV !== 'test' && latestDetails.telegramChannelId === '-1001234567890') ||
        (!latestDetails.telegramChannelId && !latestDetails.explicitChannelUpdate);

      let recoveredChannel: string | undefined;
      if (isDummyOrNonExplicitEmpty && typeof prisma.auditLog.findMany === 'function') {
        const recentAudits = await prisma.auditLog.findMany({
          where: { action: 'PLATFORM_SETTINGS_UPDATED', entityType: 'SETTINGS' },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        if (settingsMutationVersion !== startVersion) return;
        for (const row of recentAudits) {
          const d = row.details as (Partial<PlatformSettingsState> & { explicitChannelUpdate?: boolean }) | null;
          if (!d) continue;
          if (d.explicitChannelUpdate && !d.telegramChannelId) {
            recoveredChannel = '';
            break;
          }
          const { target } = normalizeTelegramChannelTarget(d.telegramChannelId);
          if (target) {
            recoveredChannel = target;
            break;
          }
        }
      }

      applySettingsSnapshot({
        ...latestDetails,
        ...(recoveredChannel !== undefined ? { telegramChannelId: recoveredChannel, explicitChannelUpdate: true } : {}),
      });
      hasLoadedFromBackingStore = true;
      lastStoreSyncAt = Date.now();
      await cache.set(
        CACHE_KEYS.PLATFORM_SETTINGS,
        JSON.stringify(platformSettings),
        PLATFORM_SETTINGS_CACHE_TTL_SECONDS,
      );
      return;
    }

    const cached = await cache.get<string>(CACHE_KEYS.PLATFORM_SETTINGS);
    if (settingsMutationVersion !== startVersion) return;

    if (cached) {
      const parsed = typeof cached === 'string' ? JSON.parse(cached) : cached;
      applySettingsSnapshot(parsed as Partial<PlatformSettingsState>);
      hasLoadedFromBackingStore = true;
      lastStoreSyncAt = Date.now();
    }
  } catch {
    // Fallback to Redis cache if DB is unreachable
    try {
      const cached = await cache.get<string>(CACHE_KEYS.PLATFORM_SETTINGS);
      if (settingsMutationVersion !== startVersion || !cached) return;
      const parsed = typeof cached === 'string' ? JSON.parse(cached) : cached;
      applySettingsSnapshot(parsed as Partial<PlatformSettingsState>);
      hasLoadedFromBackingStore = true;
      lastStoreSyncAt = Date.now();
    } catch {
      // Non-fatal fallback to in-memory defaults
    }
  }
}

/**
 * Bootstrap saved settings from Postgres audit log (source of truth) or Redis cache on startup
 */
export function initPlatformSettings(): Promise<void> {
  if (settingsInitPromise) return settingsInitPromise;

  // Cap startup wait so slow DB/pool cold starts never time out incoming Telegram webhooks
  settingsInitPromise = Promise.race([
    syncSettingsFromBackingStore(),
    new Promise<void>((resolve) => setTimeout(resolve, 1500)),
  ]);

  return settingsInitPromise;
}

export async function refreshPlatformSettingsFromStore(): Promise<PlatformSettingsState> {
  await syncSettingsFromBackingStore();
  return getPlatformSettings();
}

export async function ensurePlatformSettingsLoaded(): Promise<PlatformSettingsState> {
  await initPlatformSettings();
  const isStale = !hasLoadedFromBackingStore || Date.now() - lastStoreSyncAt > STORE_SYNC_TTL_MS;
  if (isStale) {
    lastStoreSyncAt = Date.now();
    await refreshPlatformSettingsFromStore();
  }
  return getPlatformSettings();
}

void initPlatformSettings();
