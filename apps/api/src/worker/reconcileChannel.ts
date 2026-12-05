import { prisma } from '../db/index.js';
import { logger } from '../logger/index.js';
import {
  updateChannelProgressPost,
  cleanupExpiredChannelPosts,
} from '../modules/telegram/service.js';
import { ensurePlatformSettingsLoaded, getPlatformTelegramChannelId } from '../modules/platform/settings.js';
import { LotteryStatus } from '@prisma/client';

export interface ReconcileResult {
  checkedCount: number;
  updatedCount: number;
  deletedExpiredCount?: number;
}

/**
 * Channel reconciliation worker:
 * 1) Deletes Telegram group/channel autoposts older than 24 hours.
 * 2) Autoposts updated progress to the configured group/channel when active campaigns change
 *    (or force-syncs in test mode).
 */
export async function reconcileChannelPosts(): Promise<ReconcileResult> {
  const cleanup = await cleanupExpiredChannelPosts().catch((err) => {
    logger.warn({ err }, 'Expired 24h channel post cleanup failed during reconcile');
    return { checkedCount: 0, deletedCount: 0 };
  });

  await ensurePlatformSettingsLoaded();
  const channelId = getPlatformTelegramChannelId();
  if (!channelId) {
    return {
      checkedCount: 0,
      updatedCount: 0,
      deletedExpiredCount: cleanup.deletedCount,
    };
  }

  const result: ReconcileResult = {
    checkedCount: 0,
    updatedCount: 0,
    deletedExpiredCount: cleanup.deletedCount,
  };

  const activeLotteries = await prisma.lottery.findMany({
    where: {
      status: {
        in: [LotteryStatus.OPEN, LotteryStatus.PAUSED, LotteryStatus.CLOSED],
      },
    },
  });

  result.checkedCount = activeLotteries.length;

  for (const lottery of activeLotteries) {
    try {
      if (process.env.NODE_ENV !== 'test') {
        const latestPost = await prisma.channelPost.findFirst({
          where: { lotteryId: lottery.id, postType: 'PROGRESS' },
          orderBy: { lastPublishedAt: 'desc' },
        });
        const sixHoursMs = 6 * 60 * 60 * 1000;
        const recentlyPosted =
          latestPost?.lastPublishedAt &&
          Date.now() - latestPost.lastPublishedAt.getTime() < sixHoursMs;
        const latestReservation = await prisma.reservation.findFirst({
          where: { lotteryId: lottery.id, status: 'CONFIRMED' },
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        });
        const hasNewSalesSincePost =
          !latestPost?.lastPublishedAt ||
          (latestReservation?.updatedAt && latestReservation.updatedAt > latestPost.lastPublishedAt) ||
          lottery.updatedAt > latestPost.lastPublishedAt;

        if (recentlyPosted && !hasNewSalesSincePost) {
          continue;
        }
      }

      const updateResult = await updateChannelProgressPost(
        lottery.id,
        process.env.NODE_ENV === 'test' ? { force: true } : undefined,
      );
      if (updateResult.success && updateResult.channelConfigured !== false) {
        result.updatedCount++;
      }
    } catch (err: unknown) {
      logger.warn({ err, lotteryId: lottery.id }, 'Channel reconciliation skipped for lottery');
    }
  }

  return result;
}
