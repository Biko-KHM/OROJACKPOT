import { logger } from '../logger/index.js';
import { cleanupExpiredChannelPosts } from '../modules/telegram/service.js';

export interface ReconcileResult {
  checkedCount: number;
  updatedCount: number;
  deletedExpiredCount?: number;
}

/**
 * Channel reconciliation worker:
 * Deletes Telegram group/channel posts older than 24 hours.
 * New group posts are only published manually when the Sync Channel button is clicked.
 */
export async function reconcileChannelPosts(): Promise<ReconcileResult> {
  const cleanup = await cleanupExpiredChannelPosts().catch((err) => {
    logger.warn({ err }, 'Expired 24h channel post cleanup failed during reconcile');
    return { checkedCount: 0, deletedCount: 0 };
  });

  return {
    checkedCount: 0,
    updatedCount: 0,
    deletedExpiredCount: cleanup.deletedCount,
  };
}
