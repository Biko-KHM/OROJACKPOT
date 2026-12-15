import { prisma } from '../db/index.js';
import { logger } from '../logger/index.js';
import {
  getTelegramClient,
  TelegramApiError,
  TelegramRateLimitError,
} from '../modules/telegram/client.js';
import {
  getPlatformTelegramChannelId,
  ensurePlatformSettingsLoaded,
  refreshPlatformSettingsFromStore,
  normalizeTelegramChannelTarget,
  updatePlatformSettingsState,
} from '../modules/platform/settings.js';
import {
  escapeDrawHtml,
  formatDrawWinnersTelegramLines,
  TelegramWinnerDisplayEntry,
} from '../modules/lotteries/drawBroadcastFormat.js';

export interface OutboxProcessResult {
  processed: number;
  failed: number;
  retried: number;
}

export interface OutboxPayload {
  type?: string;
  lotteryId?: string;
  reservationId?: string;
  ticketCount?: number;
  totalAmountMinor?: string;
  isDuplicateHash?: boolean;
  submissionId?: string;
  userId?: string;
  reason?: string;
  lotteryTitle?: string;
  winningNumber?: number;
  prizeDescription?: string;
  eligibleSetSha256?: string;
  [key: string]: unknown;
}

interface ItemSnapshot {
  numberValueSnapshot: number;
}

const MAX_ATTEMPTS = 8;

/**
 * Processes a single outbox event.
 */
export async function processOutboxEvent(event: {
  id: string;
  eventType: string;
  payload: OutboxPayload;
}): Promise<void> {
  const client = getTelegramClient();
  const { eventType, payload } = event;

  switch (eventType) {
    case 'ADMIN_NOTIFICATION': {
      // Do not post payment review submissions or pending-review cards to the public Telegram group
      logger.debug(
        { type: payload.type, submissionId: payload.submissionId },
        'Skipping public group notification for admin payment review event',
      );
      break;
    }

    case 'CUSTOMER_NOTIFICATION': {
      const user = await prisma.user.findUnique({
        where: { id: payload.userId },
      });

      if (!user) {
        logger.warn({ userId: payload.userId }, 'Target user not found for CUSTOMER_NOTIFICATION');
        return;
      }

      const telegramUserId = user.telegramUserId.toString();

      if (payload.type === 'TICKETS_CONFIRMED') {
        const lottery = await prisma.lottery.findUnique({
          where: { id: payload.lotteryId },
        });
        const reservation = await prisma.reservation.findUnique({
          where: { id: payload.reservationId },
          include: { items: { orderBy: { numberValueSnapshot: 'asc' } } },
        });

        const numbersStr =
          ((reservation?.items as ItemSnapshot[]) ?? [])
            .map((i) => i.numberValueSnapshot)
            .join(', ') || '';

        const confirmMsg =
          `🎉 <b>Payment Confirmed!</b>\n\n` +
          `Your tickets for <b>${lottery?.title || 'Lottery'}</b> have been confirmed!\n\n` +
          `Your lucky numbers: <b>[ ${numbersStr} ]</b> (${reservation?.ticketCount} tickets)\n\n` +
          `Good luck in the upcoming prize draw!`;

        await client.sendMessage(telegramUserId, confirmMsg);
      } else if (payload.type === 'PAYMENT_REJECTED') {
        const lottery = await prisma.lottery.findUnique({
          where: { id: payload.lotteryId },
        });

        const rejectMsg =
          `❌ <b>Payment Rejected</b>\n\n` +
          `Your payment submission for <b>${lottery?.title || 'Lottery'}</b> was rejected.\n\n` +
          `<b>Reason:</b> ${payload.reason || 'Verification failed.'}\n\n` +
          `Your held numbers have been released back to inventory. If you have questions, please reach out to support.`;

        await client.sendMessage(telegramUserId, rejectMsg);
      }
      break;
    }

    case 'PROGRESS_UPDATE':
    case 'CAMPAIGN_ANNOUNCEMENT': {
      // Group ticket status posts are triggered manually via the Sync Channel button only
      logger.debug({ eventType, lotteryId: payload.lotteryId }, 'Skipping automatic group post; manual Sync Channel only');
      break;
    }

    case 'DRAW_ANNOUNCEMENT':
    case 'PUBLISH_DRAW_RESULT_TO_CHANNEL': {
      await ensurePlatformSettingsLoaded();
      if (!getPlatformTelegramChannelId()) {
        await refreshPlatformSettingsFromStore();
      }
      const { target: channelId, isInviteLink } = normalizeTelegramChannelTarget(
        getPlatformTelegramChannelId(),
      );
      if (channelId && !isInviteLink && payload.lotteryTitle && payload.winningNumber !== undefined) {
        const escapeHtml = escapeDrawHtml;
        try {
          const winnersList = Array.isArray(payload.winners)
            ? (payload.winners as TelegramWinnerDisplayEntry[])
            : [];
          const winnerDisplay =
            winnersList.length > 0
              ? formatDrawWinnersTelegramLines(winnersList, payload.winningNumber)
              : `🎯 <b>Winning Number:</b> <code>#${payload.winningNumber}</code>` +
              (payload.winnerName
                ? ` — <b>${escapeHtml(String(payload.winnerName))}</b>`
                : payload.winnerUsername
                  ? ` — @${escapeHtml(String(payload.winnerUsername).replace(/^@/, ''))}`
                  : '') +
              (payload.winnerPhone
                ? ` — 📞 <code>${escapeHtml(String(payload.winnerPhone))}</code>`
                : '');

          const drawLinkLine =
            typeof payload.drawLiveUrl === 'string' && payload.drawLiveUrl.trim()
              ? `\n🔗 <b>Draw Link:</b> ${escapeHtml(payload.drawLiveUrl.trim())}`
              : '';
          const drawVideoUrl =
            typeof payload.drawVideoUrl === 'string' ? payload.drawVideoUrl.trim() : '';
          const drawVideoLine =
            drawVideoUrl.startsWith('http://') || drawVideoUrl.startsWith('https://')
              ? `\n🎬 <b>Draw Video:</b> ${escapeHtml(drawVideoUrl)}`
              : drawVideoUrl
                ? `\n🎬 <i>Draw verification video attached</i>`
                : '';

          const prizeText = String(payload.prizeDescription || payload.prizeLabel || 'Grand Prize');
          const drawMsg =
            `🏆 <b>ONLINE HOUSE WINNER ANNOUNCED!</b>\n\n` +
            `Campaign: <b>${escapeHtml(String(payload.lotteryTitle))}</b>\n` +
            `Prize: <b>${escapeHtml(prizeText)}</b>\n\n` +
            `${winnerDisplay}${drawLinkLine}${drawVideoLine}\n\n` +
            `Congratulations to the winner!`;

          try {
            await client.sendMessage(channelId, drawMsg);
          } catch (sendErr: unknown) {
            if (sendErr instanceof TelegramApiError && sendErr.migrateToChatId) {
              updatePlatformSettingsState({ telegramChannelId: sendErr.migrateToChatId });
              await client.sendMessage(sendErr.migrateToChatId, drawMsg);
            } else {
              throw sendErr;
            }
          }
        } catch (err) {
          logger.warn({ err, channelId }, 'Could not post draw announcement to channel (bot may not be an admin)');
        }
      }
      break;
    }

    default:
      logger.info({ eventType }, 'Unhandled outbox event type; marking processed');
      break;
  }
}

/**
 * Scans and executes a batch of pending outbox events using FOR UPDATE SKIP LOCKED.
 */
export async function processOutboxBatch(batchSize = 50): Promise<OutboxProcessResult> {
  const result: OutboxProcessResult = {
    processed: 0,
    failed: 0,
    retried: 0,
  };

  // 1. Fetch batch using row locking to prevent concurrent workers from contending
  const pendingEvents = await prisma.$queryRaw<
    Array<{
      id: string;
      event_type: string;
      payload: OutboxPayload;
      status: string;
      attempts: number;
      next_attempt_at: Date;
      last_error: string | null;
    }>
  >`
    SELECT id, event_type, payload, status, attempts, next_attempt_at, last_error
    FROM outbox_events
    WHERE status = 'PENDING' AND next_attempt_at <= NOW()
    ORDER BY created_at ASC
    LIMIT ${batchSize}
    FOR UPDATE SKIP LOCKED
  `;

  if (pendingEvents.length === 0) {
    return result;
  }

  for (const event of pendingEvents) {
    try {
      await processOutboxEvent({
        id: event.id,
        eventType: event.event_type,
        payload: event.payload,
      });

      // Success: mark PROCESSED
      await prisma.$executeRaw`
        UPDATE outbox_events
        SET status = 'PROCESSED', last_error = NULL
        WHERE id = ${event.id}::uuid
      `;
      result.processed++;
    } catch (err: unknown) {
      const newAttempts = event.attempts + 1;
      const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 500);

      if (newAttempts >= MAX_ATTEMPTS) {
        // Exceeded max 8 attempts: mark FAILED
        logger.error(
          { eventId: event.id, eventType: event.event_type, attempts: newAttempts, err: errorMessage },
          'Outbox event reached maximum attempts (8) and marked FAILED',
        );
        await prisma.$executeRaw`
          UPDATE outbox_events
          SET status = 'FAILED', attempts = ${newAttempts}, last_error = ${errorMessage}
          WHERE id = ${event.id}::uuid
        `;
        result.failed++;
      } else {
        // Compute backoff: check if error specified retryAfter (Telegram 429) or exponential backoff
        let delaySeconds: number;
        if (err instanceof TelegramRateLimitError && err.retryAfter) {
          delaySeconds = err.retryAfter;
          logger.warn(
            { eventId: event.id, retryAfter: delaySeconds },
            'Outbox event honoring Telegram 429 retry_after',
          );
        } else {
          // Exponential backoff: 5 * 2^attempts seconds (e.g. 10s, 20s, 40s, 80s...)
          delaySeconds = Math.min(3600, Math.pow(2, newAttempts) * 5);
        }

        logger.warn(
          {
            eventId: event.id,
            eventType: event.event_type,
            attempts: newAttempts,
            delaySeconds,
            err: errorMessage,
          },
          'Outbox event failed; scheduling retry with backoff',
        );

        await prisma.$executeRaw`
          UPDATE outbox_events
          SET attempts = ${newAttempts},
              next_attempt_at = NOW() + (${delaySeconds} || ' seconds')::interval,
              last_error = ${errorMessage}
          WHERE id = ${event.id}::uuid
        `;
        result.retried++;
      }
    }
  }

  return result;
}
