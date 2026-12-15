import { logger } from '../logger/index.js';
import {
  cleanupExpiredChannelPosts,
  runScheduledChannelAutopost,
} from '../modules/telegram/service.js';

export interface ReconcileResult {
  checkedCount: number;
  updatedCount: number;
  deletedExpiredCount?: number;
}

/**
 * Channel reconciliation worker:
 * Deletes Telegram group/channel posts older than 24 hours,
 * and triggers scheduled channel/supergroup broadcasts when Superadmin has configured a time interval > 0.
 */
export async function reconcileChannelPosts(): Promise<ReconcileResult> {
  const cleanup = await cleanupExpiredChannelPosts().catch((err) => {
    logger.warn({ err }, 'Expired 24h channel post cleanup failed during reconcile');
    return { checkedCount: 0, deletedCount: 0 };
  });

  const autopost = await runScheduledChannelAutopost().catch((err) => {
    logger.warn({ err }, 'Scheduled channel autopost failed during reconcile');
    return { checkedCount: 0, postedCount: 0 };
  });

  return {
    checkedCount: autopost.checkedCount,
    updatedCount: autopost.postedCount,
    deletedExpiredCount: cleanup.deletedCount,
  };
}
