import crypto from 'node:crypto';
import { prisma } from '../../db/index.js';
import { LotteryStatus, NumberStatus, ReservationStatus } from '@prisma/client';
import {
  CreateLotteryRequest,
  UpdateLotteryRequest,
  LotteryNumbersSummary,
  NumberStatusRange,
  buildApprovedMembersXlsx,
  buildApprovedMembersExportFilename,
} from '@tg-lottery/shared';

import { cache, CACHE_KEYS } from '../cache/index.js';
import { deleteCampaignImageFromSupabase } from './storage.js';
import { DefaultTelegramClient, getTelegramClient, TelegramApiError } from '../telegram/client.js';
import {
  getBotUsername,
  getPlatformTelegramChannelId,
  ensurePlatformSettingsLoaded,
  refreshPlatformSettingsFromStore,
  normalizeTelegramChannelTarget,
  updatePlatformSettingsState,
} from '../platform/settings.js';
import { config } from '../../config/index.js';
import { logger } from '../../logger/index.js';
import {
  emitAdminCustomersUpdated,
  emitLotteryNumbersChanged,
  emitLotteryUpdated,
  emitWinnerAnnounced,
} from '../../realtime/socket.js';
import { escapeDrawHtml, formatDrawWinnersTelegramLines } from './drawBroadcastFormat.js';

export class LotteryError extends Error {
  constructor(
    public readonly code:
      | 'NOT_FOUND'
      | 'INVALID_STATE_TRANSITION'
      | 'INVALID_RANGE'
      | 'CANNOT_SHRINK_HELD_NUMBERS'
      | 'INVALID_STATE'
      | 'INVALID_WINNING_NUMBER'
      | 'CONFLICT',
    message: string,
    public readonly statusCode: number = 409,
  ) {
    super(message);
    this.name = 'LotteryError';
  }
}

/**
 * Invalidates public number summaries and campaign listings across Redis & in-memory cache.
 */
export async function clearSummaryCache(lotteryId?: string): Promise<void> {
  if (lotteryId) {
    await Promise.all([
      cache.del(CACHE_KEYS.NUMBERS_SUMMARY(lotteryId), CACHE_KEYS.LOTTERY(lotteryId)),
      cache.del(CACHE_KEYS.OPEN_LOTTERIES, CACHE_KEYS.ALL_LOTTERIES),
      cache.del(CACHE_KEYS.ADMIN_OVERVIEW || 'cache:admin:overview'),
    ]);
  } else {
    await Promise.all([
      cache.delPattern('cache:lottery:*'),
      cache.del(CACHE_KEYS.OPEN_LOTTERIES, CACHE_KEYS.ALL_LOTTERIES),
      cache.del(CACHE_KEYS.ADMIN_OVERVIEW || 'cache:admin:overview'),
    ]);
  }
}

// 1. Create Campaign (DRAFT)
export async function createLottery(
  data: CreateLotteryRequest,
  adminUserId: string,
  requestId?: string,
) {
  const existing = await prisma.lottery.findUnique({
    where: { slug: data.slug },
  });

  if (existing) {
    throw new LotteryError('CONFLICT', `A campaign with slug '${data.slug}' already exists.`, 409);
  }

  const lottery = await prisma.lottery.create({
    data: {
      slug: data.slug,
      title: data.title,
      description: data.description,
      prizeDescription: data.prizeDescription,
      imageUrl: data.imageUrl || null,
      status: LotteryStatus.DRAFT,
      currency: 'ETB',
      ticketPriceMinor: data.ticketPriceMinor,
      numberStart: data.numberStart,
      numberEnd: data.numberEnd,
      holdMinutes: data.holdMinutes,
      startsAt: data.startsAt ? new Date(data.startsAt) : null,
      endsAt: data.endsAt ? new Date(data.endsAt) : null,
      paymentInstructions: data.paymentInstructions,
      createdBy: adminUserId,
    },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_CREATED',
      entityType: 'LOTTERY',
      entityId: lottery.id,
      requestId,
      details: { slug: lottery.slug, title: lottery.title, status: lottery.status },
    },
  });

  return serializeLottery(lottery);
}

// 2. Publish Campaign (DRAFT -> OPEN) & Generate Numbers atomically
export async function publishLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const serialized = await prisma.$transaction(async (tx) => {
    const lottery = await tx.lottery.findUnique({
      where: { id: lotteryId },
    });

    if (!lottery) {
      throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
    }

    if (lottery.status !== LotteryStatus.DRAFT) {
      throw new LotteryError(
        'INVALID_STATE_TRANSITION',
        `Cannot publish campaign in status ${lottery.status}. Only DRAFT campaigns can be published.`,
        409,
      );
    }

    // Generate inventory numbers if not yet generated
    const existingCount = await tx.lotteryNumber.count({
      where: { lotteryId: lottery.id },
    });

    if (existingCount === 0) {
      const BATCH_SIZE = 2000;
      let batch = [];
      for (let num = lottery.numberStart; num <= lottery.numberEnd; num++) {
        batch.push({
          lotteryId: lottery.id,
          numberValue: num,
          status: NumberStatus.AVAILABLE,
        });
        if (batch.length >= BATCH_SIZE) {
          await tx.lotteryNumber.createMany({ data: batch });
          batch = [];
        }
      }
      if (batch.length > 0) {
        await tx.lotteryNumber.createMany({ data: batch });
      }
    }

    const updated = await tx.lottery.update({
      where: { id: lotteryId },
      data: { status: LotteryStatus.OPEN },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'LOTTERY_PUBLISHED',
        entityType: 'LOTTERY',
        entityId: lottery.id,
        requestId,
        details: { fromStatus: lottery.status, toStatus: LotteryStatus.OPEN },
      },
    });

    await tx.outboxEvent.create({
      data: {
        eventType: 'CAMPAIGN_ANNOUNCEMENT',
        payload: {
          lotteryId: lottery.id,
          title: lottery.title,
          prize: lottery.prizeDescription,
          ticketPriceMinor: lottery.ticketPriceMinor.toString(),
          totalNumbers: lottery.numberEnd - lottery.numberStart + 1,
          slug: lottery.slug,
          timestamp: new Date().toISOString(),
        },
      },
    });

    return serializeLottery(updated);
  });

  await clearSummaryCache(lotteryId);
  triggerAutopostInProduction(lotteryId, true);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_PUBLISHED', status: LotteryStatus.OPEN });
  return serialized;
}

// Channel posting is triggered manually via the Sync Channel button only
function triggerAutopostInProduction(_lotteryId: string, _force = false): void {
  // No-op: never auto-post on campaign or sale changes unless Sync Channel is explicitly clicked
}

// 3. Pause Campaign (OPEN -> PAUSED)
export async function pauseLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  if (lottery.status !== LotteryStatus.OPEN) {
    throw new LotteryError(
      'INVALID_STATE_TRANSITION',
      `Cannot pause campaign in status ${lottery.status}. Only OPEN campaigns can be paused.`,
      409,
    );
  }

  const updated = await prisma.lottery.update({
    where: { id: lotteryId },
    data: { status: LotteryStatus.PAUSED },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_PAUSED',
      entityType: 'LOTTERY',
      entityId: lottery.id,
      requestId,
    },
  });

  await clearSummaryCache(lotteryId);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_PAUSED', status: LotteryStatus.PAUSED });
  return serializeLottery(updated);
}

// 4. Resume Campaign (PAUSED -> OPEN)
export async function resumeLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  if (lottery.status !== LotteryStatus.PAUSED) {
    throw new LotteryError(
      'INVALID_STATE_TRANSITION',
      `Cannot resume campaign in status ${lottery.status}. Only PAUSED campaigns can be resumed.`,
      409,
    );
  }

  const updated = await prisma.lottery.update({
    where: { id: lotteryId },
    data: { status: LotteryStatus.OPEN },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_RESUMED',
      entityType: 'LOTTERY',
      entityId: lottery.id,
      requestId,
    },
  });

  await clearSummaryCache(lotteryId);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_RESUMED', status: LotteryStatus.OPEN });
  return serializeLottery(updated);
}

// 5. Close Campaign (OPEN | PAUSED -> CLOSED)
export async function closeLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  if (lottery.status !== LotteryStatus.OPEN && lottery.status !== LotteryStatus.PAUSED) {
    throw new LotteryError(
      'INVALID_STATE_TRANSITION',
      `Cannot close campaign in status ${lottery.status}. Only OPEN or PAUSED campaigns can be closed.`,
      409,
    );
  }

  const updated = await prisma.lottery.update({
    where: { id: lotteryId },
    data: { status: LotteryStatus.CLOSED },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_CLOSED',
      entityType: 'LOTTERY',
      entityId: lottery.id,
      requestId,
    },
  });

  await clearSummaryCache(lotteryId);
  triggerAutopostInProduction(lotteryId, true);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_CLOSED', status: LotteryStatus.CLOSED });
  return serializeLottery(updated);
}

// 6. Cancel Campaign (OPEN | PAUSED | CLOSED -> CANCELLED)
export async function cancelLottery(
  lotteryId: string,
  adminUserId: string,
  reason?: string,
  requestId?: string,
) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  const allowedStatuses: LotteryStatus[] = [
    LotteryStatus.OPEN,
    LotteryStatus.PAUSED,
    LotteryStatus.CLOSED,
  ];

  if (!allowedStatuses.includes(lottery.status)) {
    throw new LotteryError(
      'INVALID_STATE_TRANSITION',
      `Cannot cancel campaign in status ${lottery.status}.`,
      409,
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.lottery.update({
      where: { id: lotteryId },
      data: { status: LotteryStatus.CANCELLED },
    });

    // FR-29: Find confirmed reservations and create PENDING refund rows
    const confirmedReservations = await tx.reservation.findMany({
      where: { lotteryId, status: ReservationStatus.CONFIRMED },
    });

    for (const r of confirmedReservations) {
      await tx.refund.create({
        data: {
          reservationId: r.id,
          amountMinor: r.totalAmountMinor,
          status: 'PENDING',
          note: reason ? `Lottery cancelled: ${reason}` : 'Lottery cancelled',
        },
      });
    }

    // Release any active unreleased claims
    const activeClaims = await tx.numberClaim.findMany({
      where: {
        lotteryNumber: { lotteryId },
        releasedAt: null,
      },
      select: { id: true },
    });

    if (activeClaims.length > 0) {
      const now = new Date();
      await tx.numberClaim.updateMany({
        where: { id: { in: activeClaims.map((c) => c.id) } },
        data: { releasedAt: now },
      });
    }

    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'LOTTERY_CANCELLED',
        entityType: 'LOTTERY',
        entityId: lottery.id,
        requestId,
        details: { reason, refundCount: confirmedReservations.length },
      },
    });

    return res;
  });

  await clearSummaryCache(lotteryId);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_CANCELLED', status: LotteryStatus.CANCELLED });
  return serializeLottery(updated);
}


// 7. Archive / Soft-Delete Campaign (Any non-archived status -> ARCHIVED / DELETED)
export async function archiveLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  if (lottery.status === LotteryStatus.ARCHIVED) {
    return serializeLottery(lottery);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const archived = await tx.lottery.update({
      where: { id: lotteryId },
      data: { status: LotteryStatus.ARCHIVED },
    });

    // Release any pending/held number claims and free unconfirmed tickets
    await tx.numberClaim.updateMany({
      where: {
        lotteryNumber: { lotteryId },
        releasedAt: null,
        reservation: {
          status: { in: [ReservationStatus.AWAITING_PAYMENT, ReservationStatus.PENDING_REVIEW] },
        },
      },
      data: {
        status: 'RELEASED',
        releasedAt: new Date(),
      },
    });

    await tx.lotteryNumber.updateMany({
      where: {
        lotteryId,
        status: { in: [NumberStatus.HELD, NumberStatus.PENDING_REVIEW] },
      },
      data: { status: NumberStatus.AVAILABLE },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'LOTTERY_ARCHIVED',
        entityType: 'LOTTERY',
        entityId: lottery.id,
        requestId,
      },
    });

    return archived;
  });

  await clearSummaryCache(lotteryId);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_ARCHIVED', status: LotteryStatus.ARCHIVED });
  return serializeLottery(updated);
}

// 7.1 Permanent Deletion of Campaign (Allowed for ARCHIVED or CANCELLED campaigns)
export async function deleteLottery(lotteryId: string, adminUserId: string, requestId?: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  if (
    lottery.status !== LotteryStatus.ARCHIVED &&
    lottery.status !== LotteryStatus.CANCELLED
  ) {
    throw new LotteryError(
      'INVALID_STATE_TRANSITION',
      `Cannot permanently delete campaign in status "${lottery.status}". A campaign must be deleted/archived first.`,
      409,
    );
  }

  // Delete image from Supabase Storage bucket if it exists
  if (lottery.imageUrl) {
    try {
      await deleteCampaignImageFromSupabase(lottery.imageUrl);
    } catch {
      // ignore storage cleanup failure so DB deletion proceeds
    }
  }

  // Atomically delete all associated campaign records
  await prisma.$transaction(async (tx) => {
    // 1. Channel posts
    await tx.channelPost.deleteMany({ where: { lotteryId } });

    // 2. Draws & Draw Commitments
    await tx.draw.deleteMany({ where: { lotteryId } });
    await tx.drawCommitment.deleteMany({ where: { lotteryId } });

    // 3. Reservations & their dependents (payment reviews, submissions, claims, items)
    const reservations = await tx.reservation.findMany({
      where: { lotteryId },
      select: { id: true },
    });
    const reservationIds = reservations.map((r) => r.id);

    if (reservationIds.length > 0) {
      await tx.refund.deleteMany({
        where: { reservationId: { in: reservationIds } },
      });

      const submissions = await tx.paymentSubmission.findMany({
        where: { reservationId: { in: reservationIds } },
        select: { id: true },
      });
      const submissionIds = submissions.map((s) => s.id);

      if (submissionIds.length > 0) {
        await tx.paymentReview.deleteMany({
          where: { paymentSubmissionId: { in: submissionIds } },
        });
        await tx.paymentSubmission.deleteMany({
          where: { id: { in: submissionIds } },
        });
      }

      await tx.numberClaim.deleteMany({
        where: { reservationId: { in: reservationIds } },
      });
      await tx.reservationItem.deleteMany({
        where: { reservationId: { in: reservationIds } },
      });
      await tx.reservation.deleteMany({
        where: { id: { in: reservationIds } },
      });
    }

    // 4. Lottery numbers
    await tx.lotteryNumber.deleteMany({ where: { lotteryId } });

    // 5. Lottery record itself
    await tx.lottery.delete({ where: { id: lotteryId } });
  });

  // 6. Audit log
  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_DELETED',
      entityType: 'LOTTERY',
      entityId: lotteryId,
      details: { title: lottery.title, slug: lottery.slug },
      requestId,
    },
  });

  clearSummaryCache(lotteryId);

  return {
    success: true,
    message: `Campaign "${lottery.title}" and all its records have been permanently erased from the database.`,
  };
}

// 8. Edit Campaign with Range Rules (FR-14 & FR-15)
export async function updateLottery(
  lotteryId: string,
  data: UpdateLotteryRequest,
  adminUserId: string,
  requestId?: string,
) {
  const serialized = await prisma.$transaction(async (tx) => {
    const lottery = await tx.lottery.findUnique({
      where: { id: lotteryId },
    });

    if (!lottery) {
      throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
    }

    if (lottery.status === LotteryStatus.ARCHIVED || lottery.status === LotteryStatus.COMPLETED) {
      throw new LotteryError(
        'INVALID_STATE_TRANSITION',
        `Cannot edit a campaign in ${lottery.status} status.`,
        409,
      );
    }

    let newNumberEnd = lottery.numberEnd;

    if (data.numberEnd !== undefined && data.numberEnd !== lottery.numberEnd) {
      newNumberEnd = data.numberEnd;

      if (newNumberEnd < lottery.numberStart) {
        throw new LotteryError('INVALID_RANGE', 'numberEnd cannot be less than numberStart.', 400);
      }
      if (newNumberEnd - lottery.numberStart >= 10000) {
        throw new LotteryError('INVALID_RANGE', 'Campaign cannot exceed 10,000 numbers.', 400);
      }

      // If the campaign is already published, handle inventory adjustments
      if (lottery.status !== LotteryStatus.DRAFT) {
        if (newNumberEnd > lottery.numberEnd) {
          // Range expands: insert new AVAILABLE numbers
          const numbersToInsert = [];
          for (let n = lottery.numberEnd + 1; n <= newNumberEnd; n++) {
            numbersToInsert.push({
              lotteryId: lottery.id,
              numberValue: n,
              status: NumberStatus.AVAILABLE,
            });
          }
          await tx.lotteryNumber.createMany({ data: numbersToInsert });
        } else {
          // Range shrinks: only allowed if removed numbers are all AVAILABLE with no claims (FR-14)
          const removedNumbers = await tx.lotteryNumber.findMany({
            where: {
              lotteryId: lottery.id,
              numberValue: { gt: newNumberEnd },
            },
            include: { claims: { where: { status: 'ACTIVE' } } },
          });

          const hasNonAvailable = removedNumbers.some(
            (num) => num.status !== NumberStatus.AVAILABLE || num.claims.length > 0,
          );

          if (hasNonAvailable) {
            throw new LotteryError(
              'CANNOT_SHRINK_HELD_NUMBERS',
              'Cannot shrink number range because some of the removed numbers are held, reserved, or claimed.',
              409,
            );
          }

          // Delete removed numbers
          await tx.lotteryNumber.deleteMany({
            where: {
              lotteryId: lottery.id,
              numberValue: { gt: newNumberEnd },
            },
          });
        }
      }
    }

    const updated = await tx.lottery.update({
      where: { id: lotteryId },
      data: {
        title: data.title ?? lottery.title,
        description: data.description !== undefined ? data.description : lottery.description,
        prizeDescription: data.prizeDescription ?? lottery.prizeDescription,
        ticketPriceMinor: data.ticketPriceMinor ?? lottery.ticketPriceMinor,
        numberEnd: newNumberEnd,
        holdMinutes: data.holdMinutes ?? lottery.holdMinutes,
        startsAt: data.startsAt !== undefined ? (data.startsAt ? new Date(data.startsAt) : null) : lottery.startsAt,
        endsAt: data.endsAt !== undefined ? (data.endsAt ? new Date(data.endsAt) : null) : lottery.endsAt,
        imageUrl: data.imageUrl !== undefined ? data.imageUrl : lottery.imageUrl,
        drawLiveUrl: data.drawLiveUrl !== undefined ? data.drawLiveUrl : lottery.drawLiveUrl,
        paymentInstructions:
          data.paymentInstructions !== undefined
            ? data.paymentInstructions
            : lottery.paymentInstructions,
      },
    });

    // If campaign image was replaced with a new one or cleared, clean up old Supabase image
    if (data.imageUrl !== undefined && data.imageUrl !== lottery.imageUrl && lottery.imageUrl) {
      void deleteCampaignImageFromSupabase(lottery.imageUrl);
    }

    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'LOTTERY_UPDATED',
        entityType: 'LOTTERY',
        entityId: lottery.id,
        requestId,
        details: {
          changes: {
            ...data,
            ticketPriceMinor:
              data.ticketPriceMinor !== undefined ? String(data.ticketPriceMinor) : undefined,
          },
        },
      },
    });

    return serializeLottery(updated);
  });

  await clearSummaryCache(lotteryId);
  triggerAutopostInProduction(lotteryId, true);
  emitLotteryUpdated({ lotteryId, action: 'LOTTERY_UPDATED', status: serialized.status });
  return serialized;
}

/** Cached in Redis / Memory for 20s and invalidated immediately on state/number mutations. */
export async function getLotteries(filters?: {
  status?: LotteryStatus | LotteryStatus[];
  includeContactPhone?: boolean;
}) {
  const isCustomerHomeQuery =
    !filters?.includeContactPhone &&
    (!filters?.status ||
      (Array.isArray(filters.status) &&
        filters.status.includes(LotteryStatus.OPEN) &&
        filters.status.length <= 4) ||
      filters.status === LotteryStatus.OPEN);

  const cacheKey = isCustomerHomeQuery ? CACHE_KEYS.OPEN_LOTTERIES : null;
  if (cacheKey) {
    const cached = await cache.get<any[]>(cacheKey);
    if (cached) return cached;
  }

  const where = filters?.status
    ? Array.isArray(filters.status)
      ? { status: { in: filters.status } }
      : { status: filters.status }
    : {};
  const lotteries = await prisma.lottery.findMany({
    where,
    orderBy: { createdAt: 'desc' },
  });

  const lotteryIds = lotteries.map((l) => l.id);
  const reservedCounts = await prisma.lotteryNumber.groupBy({
    by: ['lotteryId'],
    where: {
      lotteryId: { in: lotteryIds },
      status: { in: [NumberStatus.RESERVED, NumberStatus.PENDING_REVIEW, NumberStatus.HELD] },
    },
    _count: {
      id: true,
    },
  });
  const countMap = new Map(reservedCounts.map((r) => [r.lotteryId, r._count.id]));

  // Query completed draws with narrow projection to attach latestDraw cleanly
  const draws = await prisma.draw.findMany({
    where: { lotteryId: { in: lotteryIds } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      lotteryId: true,
      prizeLabel: true,
      winningNumber: true,
      drawOrder: true,
      createdAt: true,
      verificationProof: true,
    },
  });
  const drawMap = new Map<string, ReturnType<typeof serializeLatestDraw>>();
  for (const d of draws) {
    if (!drawMap.has(d.lotteryId)) {
      drawMap.set(d.lotteryId, serializeLatestDraw(d, { includeContactPhone: filters?.includeContactPhone }));
    }
  }

  const result = lotteries.map((lottery) => {
    const totalNumbers = lottery.numberEnd - lottery.numberStart + 1;
    const reservedNumbers = countMap.get(lottery.id) || 0;
    const availableNumbers = Math.max(0, totalNumbers - reservedNumbers);
    return {
      ...serializeLottery(lottery),
      totalNumbers,
      reservedNumbers,
      availableNumbers,
      latestDraw: drawMap.get(lottery.id) || null,
    };
  });

  if (cacheKey) {
    await cache.set(cacheKey, result, 20); // 20s cache; invalidated immediately by mutations and pushed via Socket.IO
  }

  return result;
}

// 10. Get Single Campaign (Cached in Redis / Memory for 60s)
export async function getLotteryById(lotteryId: string) {
  const cacheKey = CACHE_KEYS.LOTTERY(lotteryId);
  const cached = await cache.get<any>(cacheKey);
  if (cached) {
    return cached;
  }

  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
  });

  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }

  const reservedCount = await prisma.lotteryNumber.count({
    where: {
      lotteryId,
      status: { in: [NumberStatus.RESERVED, NumberStatus.PENDING_REVIEW, NumberStatus.HELD] },
    },
  });

  const latestDraw = await prisma.draw.findFirst({
    where: { lotteryId },
    orderBy: { createdAt: 'desc' },
  });

  const totalNumbers = lottery.numberEnd - lottery.numberStart + 1;
  const availableNumbers = Math.max(0, totalNumbers - reservedCount);

  const result = {
    ...serializeLottery(lottery),
    totalNumbers,
    reservedNumbers: reservedCount,
    availableNumbers,
    latestDraw: latestDraw ? serializeLatestDraw(latestDraw) : null,
  };

  await cache.set(cacheKey, result, 15); // 15s TTL; invalidated immediately on write & pushed via Socket.IO
  return result;
}

// 11. Compact Numbers Summary (Micro-cached in Redis / Memory for 3 seconds)
export async function getLotteryNumbersSummary(lotteryId: string): Promise<LotteryNumbersSummary> {
  const cacheKey = CACHE_KEYS.NUMBERS_SUMMARY(lotteryId);
  const cached = await cache.get<LotteryNumbersSummary>(cacheKey);

  if (cached) {
    return cached;
  }

  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
  });

  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }

  const totalNumbers = lottery.numberEnd - lottery.numberStart + 1;

  // Ultra-Fast Sparse Query: Only fetch numbers that are NOT AVAILABLE (HELD, PENDING_REVIEW, RESERVED)
  // In an active campaign, 90-99% of numbers are AVAILABLE. Fetching exceptions reduces DB payload by up to 98%.
  const nonAvailableNumbers = await prisma.lotteryNumber.findMany({
    where: {
      lotteryId,
      status: { not: NumberStatus.AVAILABLE },
    },
    orderBy: { numberValue: 'asc' },
    select: { numberValue: true, status: true },
  });

  const counts: Record<string, number> = {
    AVAILABLE: 0,
    HELD: 0,
    PENDING_REVIEW: 0,
    RESERVED: 0,
  };

  const nonAvailableMap = new Map<number, NumberStatus>();
  for (const n of nonAvailableNumbers) {
    nonAvailableMap.set(n.numberValue, n.status);
    counts[n.status] = (counts[n.status] ?? 0) + 1;
  }
  counts.AVAILABLE = Math.max(0, totalNumbers - nonAvailableNumbers.length);

  const ranges: NumberStatusRange[] = [];
  let currentRange: NumberStatusRange | null = null;

  for (let num = lottery.numberStart; num <= lottery.numberEnd; num++) {
    const status = nonAvailableMap.get(num) || NumberStatus.AVAILABLE;

    if (!currentRange) {
      currentRange = { start: num, end: num, status };
    } else if (currentRange.status === status && num === currentRange.end + 1) {
      currentRange.end = num;
    } else {
      ranges.push(currentRange);
      currentRange = { start: num, end: num, status };
    }
  }

  if (currentRange) {
    ranges.push(currentRange);
  }

  const summaryResult: LotteryNumbersSummary = {
    lotteryId,
    totalNumbers,
    counts,
    ranges,
    cachedAt: new Date().toISOString(),
  };

  // Cache in Redis for 15s (invalidated immediately on reservation/cancel/expire/approval & pushed via Socket.IO)
  await cache.set(cacheKey, summaryResult, 15);

  return summaryResult;
}

export interface ManualDrawWinnerInput {
  ticketNumber: number;
  winnerName?: string | null;
  winnerPhone?: string | null;
  prizeLabel?: string | null;
}

export type NormalizedManualWinner = {
  ticketNumber: number;
  winnerName: string;
  winnerPhone?: string | null;
  prizeLabel?: string | null;
};

function normalizeManualDrawWinners({
  primaryWinningNumber,
  primaryWinnerName,
  primaryWinnerPhone,
  primaryPrizeLabel,
  winners,
  numberStart,
  numberEnd,
}: {
  primaryWinningNumber: number;
  primaryWinnerName?: string | null;
  primaryWinnerPhone?: string | null;
  primaryPrizeLabel: string;
  winners?: ManualDrawWinnerInput[];
  numberStart: number;
  numberEnd: number;
}): { winnerName: string | null; winnerPhone: string | null; winners: NormalizedManualWinner[] } {
  const cleanPrimaryName = (primaryWinnerName || '').trim();
  const cleanPrimaryPhone = (primaryWinnerPhone || '').trim();
  const normalizedList: NormalizedManualWinner[] = [];

  if (Array.isArray(winners)) {
    for (const entry of winners) {
      const ticketNum = Number(entry?.ticketNumber);
      const rawName = String(entry?.winnerName || '').trim();
      const entryPhone = String(entry?.winnerPhone || '').trim() || null;
      const entryPrize = entry?.prizeLabel ? String(entry.prizeLabel).trim() : null;
      const displayName = rawName || entryPhone || '';
      if (!displayName) continue;
      if (isNaN(ticketNum) || ticketNum < numberStart || ticketNum > numberEnd) {
        throw new LotteryError(
          'INVALID_WINNING_NUMBER',
          `Winning number #${entry?.ticketNumber} is outside the campaign range (${numberStart} - ${numberEnd}).`,
          400,
        );
      }
      normalizedList.push({
        ticketNumber: ticketNum,
        winnerName: displayName,
        ...(entryPhone ? { winnerPhone: entryPhone } : {}),
        ...(entryPrize ? { prizeLabel: entryPrize } : {}),
      });
    }
  }

  if (cleanPrimaryName || cleanPrimaryPhone) {
    const primaryDisplay = cleanPrimaryName || cleanPrimaryPhone;
    const existingPrimaryIdx = normalizedList.findIndex(
      (item) => item.ticketNumber === primaryWinningNumber,
    );
    if (existingPrimaryIdx === -1) {
      normalizedList.unshift({
        ticketNumber: primaryWinningNumber,
        winnerName: primaryDisplay,
        ...(cleanPrimaryPhone ? { winnerPhone: cleanPrimaryPhone } : {}),
        prizeLabel: primaryPrizeLabel,
      });
    } else {
      if (!normalizedList[existingPrimaryIdx]!.winnerName) {
        normalizedList[existingPrimaryIdx]!.winnerName = primaryDisplay;
      }
      if (cleanPrimaryPhone && !normalizedList[existingPrimaryIdx]!.winnerPhone) {
        normalizedList[existingPrimaryIdx]!.winnerPhone = cleanPrimaryPhone;
      }
    }
  }

  const effectivePrimaryWinner =
    normalizedList.find((w) => w.ticketNumber === primaryWinningNumber) || normalizedList[0];
  const effectivePrimaryName = cleanPrimaryName || effectivePrimaryWinner?.winnerName || null;
  const effectivePrimaryPhone =
    cleanPrimaryPhone || (effectivePrimaryWinner?.winnerPhone ? String(effectivePrimaryWinner.winnerPhone) : null);

  return {
    winnerName: effectivePrimaryName,
    winnerPhone: effectivePrimaryPhone,
    winners: normalizedList,
  };
}

function serializeLatestDraw(
  draw: {
    id: string;
    prizeLabel: string;
    winningNumber: number;
    drawOrder: number;
    createdAt: Date;
    verificationProof?: unknown;
  },
  options?: { includeContactPhone?: boolean },
) {
  const includePhone = Boolean(options?.includeContactPhone);
  const proof =
    draw.verificationProof && typeof draw.verificationProof === 'object'
      ? (draw.verificationProof as Record<string, unknown>)
      : null;

  const rawWinners = Array.isArray(proof?.winners) ? proof!.winners : [];
  const winners: Array<{
    ticketNumber: number;
    winnerName: string;
    winnerPhone?: string | null;
    prizeLabel?: string | null;
  }> = [];

  for (const item of rawWinners) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const ticketNumber = Number(rec.ticketNumber);
    const rawName = typeof rec.winnerName === 'string' ? rec.winnerName.trim() : '';
    const rawPhone = typeof rec.winnerPhone === 'string' && rec.winnerPhone.trim() ? rec.winnerPhone.trim() : null;
    const prizeLabel = typeof rec.prizeLabel === 'string' && rec.prizeLabel.trim()
      ? rec.prizeLabel.trim()
      : null;
    const winnerName = rawName || rawPhone || '';
    if (!isNaN(ticketNumber) && winnerName) {
      winners.push({
        ticketNumber,
        winnerName,
        ...(includePhone && rawPhone ? { winnerPhone: rawPhone } : {}),
        ...(prizeLabel ? { prizeLabel } : {}),
      });
    }
  }

  const explicitWinnerName =
    typeof proof?.winnerName === 'string' && proof.winnerName.trim()
      ? proof.winnerName.trim()
      : winners.find((w) => w.ticketNumber === draw.winningNumber)?.winnerName ||
      winners[0]?.winnerName ||
      null;

  const explicitWinnerPhone = includePhone
    ? (typeof proof?.winnerPhone === 'string' && proof.winnerPhone.trim()
      ? proof.winnerPhone.trim()
      : winners.find((w) => w.ticketNumber === draw.winningNumber)?.winnerPhone ||
      winners[0]?.winnerPhone ||
      null)
    : null;

  return {
    id: draw.id,
    prizeLabel: draw.prizeLabel,
    winningNumber: draw.winningNumber,
    winnerName: explicitWinnerName,
    ...(includePhone && explicitWinnerPhone ? { winnerPhone: explicitWinnerPhone } : {}),
    winners,
    drawOrder: draw.drawOrder,
    createdAt: draw.createdAt.toISOString(),
  };
}

export interface DrawBroadcastResult {
  announced: boolean;
  target?: string;
  error?: string;
}

async function resolveConfirmedWinnerContact(
  lotteryId: string,
  ticketNumber: number,
): Promise<{ name: string | null; phone: string | null } | null> {
  if (typeof (prisma as unknown as { reservationItem?: { findFirst?: unknown } }).reservationItem?.findFirst !== 'function') {
    return null;
  }
  try {
    const item = await prisma.reservationItem.findFirst({
      where: {
        lotteryId,
        numberValueSnapshot: ticketNumber,
        reservation: { status: ReservationStatus.CONFIRMED },
      },
      include: {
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
              where: { status: 'APPROVED' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { paymentReference: true },
            },
          },
        },
      },
    });
    if (!item?.reservation?.user) return null;
    const payRef = item.reservation.paymentSubmissions?.[0]?.paymentReference;
    const contact = extractApprovedMemberContact(payRef, item.reservation.user);
    const name = contact.fullName || contact.phoneNumber || null;
    const phone = contact.phoneNumber || null;
    return name || phone ? { name, phone } : null;
  } catch {
    return null;
  }
}

/**
 * Automatically broadcasts a completed manual draw or winner update to the configured
 * Telegram channel or supergroup (explicit exception to manual Sync Channel).
 */
async function broadcastDrawWinnerToTelegram(params: {
  lottery: {
    id: string;
    slug: string;
    title: string;
    drawVideoUrl?: string | null;
    drawLiveUrl?: string | null;
  };
  winningNumber: number;
  prizeLabel: string;
  winners: NormalizedManualWinner[];
  isWinnerUpdate?: boolean;
}): Promise<DrawBroadcastResult> {
  try {
    await ensurePlatformSettingsLoaded();
    if (!getPlatformTelegramChannelId()) {
      await refreshPlatformSettingsFromStore();
    }
    const rawConfigured = getPlatformTelegramChannelId();
    const { target: initialTarget, isInviteLink } = normalizeTelegramChannelTarget(rawConfigured);
    if (!initialTarget || isInviteLink) {
      return { announced: false };
    }

    const client = getTelegramClient();
    const isDummyToken = !config.TELEGRAM_BOT_TOKEN || config.TELEGRAM_BOT_TOKEN.includes('dummy');
    const isInjectedClient = !(client instanceof DefaultTelegramClient);
    if (isDummyToken && !isInjectedClient) {
      return { announced: false };
    }

    const safeTitle = escapeDrawHtml(params.lottery.title);
    const safePrize = escapeDrawHtml(params.prizeLabel);

    let effectiveWinners = [...params.winners];
    if (effectiveWinners.length === 0) {
      const buyerContact = await resolveConfirmedWinnerContact(params.lottery.id, params.winningNumber);
      if (buyerContact) {
        effectiveWinners = [
          {
            ticketNumber: params.winningNumber,
            winnerName: buyerContact.name || buyerContact.phone || `#${params.winningNumber}`,
            ...(buyerContact.phone ? { winnerPhone: buyerContact.phone } : {}),
            prizeLabel: params.prizeLabel,
          },
        ];
      }
    }

    const winnersLines = formatDrawWinnersTelegramLines(effectiveWinners, params.winningNumber);

    const trimmedLiveUrl = params.lottery.drawLiveUrl?.trim() || '';
    const trimmedVideoUrl = params.lottery.drawVideoUrl?.trim() || '';
    const linkLine = trimmedLiveUrl ? `\n🔗 <b>Draw Link:</b> ${escapeDrawHtml(trimmedLiveUrl)}` : '';
    const videoLine =
      trimmedVideoUrl.startsWith('http://') || trimmedVideoUrl.startsWith('https://')
        ? `\n🎬 <b>Draw Video:</b> ${escapeDrawHtml(trimmedVideoUrl)}`
        : trimmedVideoUrl
          ? `\n🎬 <i>Draw verification video attached</i>`
          : '';

    const heading = params.isWinnerUpdate
      ? `🏆 <b>ONLINE HOUSE WINNER ANNOUNCED!</b> 🏆`
      : `🎉 <b>ONLINE HOUSE WINNER ANNOUNCED!</b> 🎉`;

    const text =
      `${heading}\n\n` +
      `🏠 Campaign: <b>${safeTitle}</b>\n` +
      `🎁 Prize: <b>${safePrize}</b>\n` +
      `${winnersLines}${linkLine}${videoLine}\n\n` +
      `Congratulations to the lucky ticket holder!\nOpen the Mini App to verify your tickets.`;

    const corsHttps = (config.CORS_ORIGIN || '')
      .split(',')
      .map((s) => s.trim())
      .find((s) => /^https:\/\//i.test(s) && !s.includes('*') && !s.includes('telegram'));
    const miniAppBase = (
      process.env.MINI_APP_URL ||
      process.env.TELEGRAM_MINI_APP_URL ||
      corsHttps ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    const botUsername =
      config.TELEGRAM_BOT_TOKEN && !config.TELEGRAM_BOT_TOKEN.includes('dummy')
        ? (await getBotUsername().catch(() => '')).replace(/^@+/, '')
        : '';
    const compactId = params.lottery.id.replace(/-/g, '');
    const resultLaunchUrl =
      botUsername && /^[a-f0-9]{32}$/i.test(compactId)
        ? `https://t.me/${botUsername}?start=play_${compactId}`
        : botUsername && params.lottery.slug.length <= 50 && /^[a-zA-Z0-9_-]+$/.test(params.lottery.slug)
          ? `https://t.me/${botUsername}?start=lottery_${params.lottery.slug}`
          : miniAppBase && /^https:\/\//i.test(miniAppBase)
            ? `${miniAppBase}?lottery=${encodeURIComponent(params.lottery.slug)}`
            : '';
    const replyMarkup = resultLaunchUrl
      ? {
        inline_keyboard: [
          [
            {
              text: '🏆 View Official Result',
              url: resultLaunchUrl,
            },
          ],
        ],
      }
      : undefined;

    let activeTarget = initialTarget;
    try {
      await client.sendMessage(
        activeTarget,
        text,
        replyMarkup ? { reply_markup: replyMarkup } : undefined,
      );
    } catch (sendErr: unknown) {
      if (sendErr instanceof TelegramApiError && sendErr.migrateToChatId) {
        activeTarget = sendErr.migrateToChatId;
        updatePlatformSettingsState({ telegramChannelId: activeTarget });
        await client.sendMessage(
          activeTarget,
          text,
          replyMarkup ? { reply_markup: replyMarkup } : undefined,
        );
      } else {
        throw sendErr;
      }
    }

    return { announced: true, target: activeTarget };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.warn({ err, lotteryId: params.lottery.id }, 'Could not broadcast winner to Telegram channel');
    return { announced: false, error: errMsg };
  }
}

// 12. Complete Manual Offline Draw (Superadmin / Admin finishes campaign with manual winning number & draw video / live link)
export async function completeManualDraw({
  lotteryId,
  adminUserId,
  winningNumber,
  prizeLabel,
  winnerName,
  winnerPhone,
  winners,
  drawVideoUrl,
  drawLiveUrl,
  requestId,
}: {
  lotteryId: string;
  adminUserId: string;
  winningNumber: number;
  prizeLabel?: string;
  winnerName?: string;
  winnerPhone?: string;
  winners?: ManualDrawWinnerInput[];
  drawVideoUrl?: string;
  drawLiveUrl?: string;
  requestId?: string;
}) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }

  if (lottery.status === LotteryStatus.ARCHIVED || lottery.status === LotteryStatus.CANCELLED) {
    throw new LotteryError('INVALID_STATE', `Cannot complete a draw on a ${lottery.status} campaign.`, 400);
  }

  if (winningNumber < lottery.numberStart || winningNumber > lottery.numberEnd) {
    throw new LotteryError(
      'INVALID_WINNING_NUMBER',
      `Winning number #${winningNumber} is outside the campaign range (${lottery.numberStart} - ${lottery.numberEnd}).`,
      400,
    );
  }

  const label = (prizeLabel || lottery.prizeDescription || 'Grand Prize').trim();
  const normalizedWinners = normalizeManualDrawWinners({
    primaryWinningNumber: winningNumber,
    primaryWinnerName: winnerName,
    primaryWinnerPhone: winnerPhone,
    primaryPrizeLabel: label,
    winners,
    numberStart: lottery.numberStart,
    numberEnd: lottery.numberEnd,
  });

  // Insert immutable Draw record
  const draw = await prisma.draw.create({
    data: {
      lotteryId,
      prizeLabel: label,
      drawOrder: 1,
      eligibleCount: lottery.numberEnd - lottery.numberStart + 1,
      eligibleSetSha256: 'manual-offline-draw-v1.0',
      randomSeed: 'manual-offline-draw',
      winningNumber,
      winningIndex: Math.max(0, winningNumber - lottery.numberStart),
      algorithmVersion: 'MANUAL-DRAW-v1.0',
      runBy: adminUserId,
      verificationProof: {
        type: 'MANUAL_OFFLINE_DRAW',
        winningNumber,
        winnerName: normalizedWinners.winnerName,
        ...(normalizedWinners.winnerPhone ? { winnerPhone: normalizedWinners.winnerPhone } : {}),
        winners: normalizedWinners.winners,
        completedAt: new Date().toISOString(),
        hasDrawVideo: Boolean(drawVideoUrl),
        drawLiveUrl: drawLiveUrl || null,
      },
    },
  });

  // Mark lottery COMPLETED and record drawVideoUrl and drawLiveUrl
  const updatedLottery = await prisma.lottery.update({
    where: { id: lotteryId },
    data: {
      status: LotteryStatus.COMPLETED,
      ...(drawVideoUrl ? { drawVideoUrl } : {}),
      ...(drawLiveUrl !== undefined ? { drawLiveUrl: drawLiveUrl.trim() || null } : {}),
    },
  });

  // Invalidate caches
  await cache.del(CACHE_KEYS.LOTTERY(lotteryId));
  await cache.del(CACHE_KEYS.OPEN_LOTTERIES);
  await cache.del(CACHE_KEYS.ALL_LOTTERIES);
  await cache.del(CACHE_KEYS.NUMBERS_SUMMARY(lotteryId));

  // Write audit log
  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_MANUAL_DRAW_COMPLETED',
      entityType: 'LOTTERY',
      entityId: lotteryId,
      details: {
        winningNumber,
        winnerName: normalizedWinners.winnerName,
        winnerPhone: normalizedWinners.winnerPhone,
        winners: normalizedWinners.winners,
        prizeLabel: label,
        drawId: draw.id,
        drawVideoUrl: drawVideoUrl || null,
        drawLiveUrl: drawLiveUrl || null,
        requestId,
      },
    },
  });

  // Broadcast winner automatically to Telegram channel/supergroup (exception to manual Sync Channel)
  const channelBroadcast = await broadcastDrawWinnerToTelegram({
    lottery: updatedLottery,
    winningNumber,
    prizeLabel: label,
    winners: normalizedWinners.winners,
    isWinnerUpdate: false,
  });

  emitWinnerAnnounced({
    lotteryId,
    winningNumber,
    prizeLabel: label,
    winnerName: normalizedWinners.winnerName,
    winners: normalizedWinners.winners.map((w) => ({
      ticketNumber: w.ticketNumber,
      winnerName: w.winnerName,
      ...(w.prizeLabel ? { prizeLabel: w.prizeLabel } : {}),
    })),
  });
  emitLotteryUpdated({ lotteryId, action: 'MANUAL_DRAW_COMPLETED', status: LotteryStatus.COMPLETED });

  return {
    lottery: {
      ...serializeLottery(updatedLottery),
      latestDraw: serializeLatestDraw(draw, { includeContactPhone: true }),
    },
    draw,
    channelBroadcast,
  };
}

// 12b. Add or Update Winner Details on an existing Completed Draw
export async function updateManualDrawWinners({
  lotteryId,
  adminUserId,
  winningNumber,
  prizeLabel,
  winnerName,
  winnerPhone,
  winners,
  requestId,
}: {
  lotteryId: string;
  adminUserId: string;
  winningNumber?: number;
  prizeLabel?: string;
  winnerName?: string;
  winnerPhone?: string;
  winners?: ManualDrawWinnerInput[];
  requestId?: string;
}) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }

  const latestDraw = await prisma.draw.findFirst({
    where: { lotteryId },
    orderBy: { createdAt: 'desc' },
  });

  const targetWinningNumber =
    winningNumber !== undefined && !isNaN(winningNumber)
      ? winningNumber
      : latestDraw?.winningNumber;

  if (targetWinningNumber === undefined || targetWinningNumber === null) {
    throw new LotteryError('INVALID_WINNING_NUMBER', 'Winning ticket number is required.', 400);
  }

  if (targetWinningNumber < lottery.numberStart || targetWinningNumber > lottery.numberEnd) {
    throw new LotteryError(
      'INVALID_WINNING_NUMBER',
      `Winning number #${targetWinningNumber} is outside the campaign range (${lottery.numberStart} - ${lottery.numberEnd}).`,
      400,
    );
  }

  const label = (prizeLabel || latestDraw?.prizeLabel || lottery.prizeDescription || 'Grand Prize').trim();
  const normalizedWinners = normalizeManualDrawWinners({
    primaryWinningNumber: targetWinningNumber,
    primaryWinnerName: winnerName,
    primaryWinnerPhone: winnerPhone,
    primaryPrizeLabel: label,
    winners,
    numberStart: lottery.numberStart,
    numberEnd: lottery.numberEnd,
  });

  const existingProof =
    latestDraw?.verificationProof && typeof latestDraw.verificationProof === 'object'
      ? (latestDraw.verificationProof as Record<string, unknown>)
      : {};

  const { winnerPhone: _oldWinnerPhone, ...restExistingProof } = existingProof;
  const nextProof = {
    ...restExistingProof,
    type: (existingProof.type as string) || 'MANUAL_OFFLINE_DRAW',
    winningNumber: targetWinningNumber,
    winnerName: normalizedWinners.winnerName,
    ...(normalizedWinners.winnerPhone ? { winnerPhone: normalizedWinners.winnerPhone } : {}),
    winners: normalizedWinners.winners,
    updatedAt: new Date().toISOString(),
  };

  const savedDraw = latestDraw
    ? await prisma.draw.update({
      where: { id: latestDraw.id },
      data: {
        winningNumber: targetWinningNumber,
        winningIndex: Math.max(0, targetWinningNumber - lottery.numberStart),
        prizeLabel: label,
        verificationProof: nextProof,
      },
    })
    : await prisma.draw.create({
      data: {
        lotteryId,
        prizeLabel: label,
        drawOrder: 1,
        eligibleCount: lottery.numberEnd - lottery.numberStart + 1,
        eligibleSetSha256: 'manual-offline-draw-v1.0',
        randomSeed: 'manual-offline-draw',
        winningNumber: targetWinningNumber,
        winningIndex: Math.max(0, targetWinningNumber - lottery.numberStart),
        algorithmVersion: 'MANUAL-DRAW-v1.0',
        runBy: adminUserId,
        verificationProof: {
          ...nextProof,
          completedAt: new Date().toISOString(),
        },
      },
    });

  await cache.del(CACHE_KEYS.LOTTERY(lotteryId));
  await cache.del(CACHE_KEYS.OPEN_LOTTERIES);
  await cache.del(CACHE_KEYS.ALL_LOTTERIES);
  await cache.del(CACHE_KEYS.NUMBERS_SUMMARY(lotteryId));

  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_WINNERS_UPDATED',
      entityType: 'LOTTERY',
      entityId: lotteryId,
      details: {
        drawId: savedDraw.id,
        winningNumber: targetWinningNumber,
        winnerName: normalizedWinners.winnerName,
        winnerPhone: normalizedWinners.winnerPhone,
        winners: normalizedWinners.winners,
        prizeLabel: label,
        requestId,
      },
    },
  });

  // Broadcast updated winner automatically to Telegram channel/supergroup (exception to manual Sync Channel)
  const channelBroadcast = await broadcastDrawWinnerToTelegram({
    lottery,
    winningNumber: targetWinningNumber,
    prizeLabel: label,
    winners: normalizedWinners.winners,
    isWinnerUpdate: true,
  });

  emitWinnerAnnounced({
    lotteryId,
    winningNumber: targetWinningNumber,
    prizeLabel: label,
    winnerName: normalizedWinners.winnerName,
    winners: normalizedWinners.winners.map((w) => ({
      ticketNumber: w.ticketNumber,
      winnerName: w.winnerName,
      ...(w.prizeLabel ? { prizeLabel: w.prizeLabel } : {}),
    })),
  });
  emitLotteryUpdated({ lotteryId, action: 'WINNERS_UPDATED' });

  return {
    lottery: {
      ...serializeLottery(lottery),
      latestDraw: serializeLatestDraw(savedDraw, { includeContactPhone: true }),
    },
    draw: savedDraw,
    channelBroadcast,
  };
}

// 13. Update Lottery Draw Video (Attach or replace draw video on completed campaign)
export async function updateLotteryDrawVideo(lotteryId: string, drawVideoUrl: string, adminUserId: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }
  const updated = await prisma.lottery.update({
    where: { id: lotteryId },
    data: { drawVideoUrl },
  });
  await cache.del(CACHE_KEYS.LOTTERY(lotteryId));
  await cache.del(CACHE_KEYS.OPEN_LOTTERIES);
  await cache.del(CACHE_KEYS.ALL_LOTTERIES);
  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_DRAW_VIDEO_UPDATED',
      entityType: 'LOTTERY',
      entityId: lotteryId,
      details: { drawVideoUrl },
    },
  });
  return serializeLottery(updated);
}

// 14. Update Lottery Live Stream URL (Set TikTok / Social Live link during draw process)
export async function updateLotteryDrawLiveUrl(lotteryId: string, drawLiveUrl: string, adminUserId: string) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }
  const updated = await prisma.lottery.update({
    where: { id: lotteryId },
    data: { drawLiveUrl: drawLiveUrl.trim() || null },
  });
  await cache.del(CACHE_KEYS.LOTTERY(lotteryId));
  await cache.del(CACHE_KEYS.OPEN_LOTTERIES);
  await cache.del(CACHE_KEYS.ALL_LOTTERIES);
  await prisma.auditLog.create({
    data: {
      actorUserId: adminUserId,
      action: 'LOTTERY_DRAW_LIVE_URL_UPDATED',
      entityType: 'LOTTERY',
      entityId: lotteryId,
      details: { drawLiveUrl: drawLiveUrl.trim() || null },
    },
  });
  return serializeLottery(updated);
}

export interface ManualReserveInput {
  numberValue: number;
  customerIdentifier?: string; // Telegram ID or Username
  customerName?: string;
  customerPhone?: string;
  paymentReference?: string;
  notes?: string;
}

/**
 * Manually reserves a ticket number for a customer (e.g. offline purchase, bank transfer).
 * Atomically marks the number as RESERVED, creates a confirmed reservation, records payment,
 * and updates campaign progress and sparse inventory caches.
 */
export async function manualReserveNumber(
  lotteryId: string,
  adminUserId: string,
  input: ManualReserveInput,
  requestId?: string,
) {
  const { numberValue, customerIdentifier, customerName, customerPhone, paymentReference, notes } = input;

  if (typeof numberValue !== 'number' || isNaN(numberValue)) {
    throw new LotteryError('INVALID_STATE', 'Valid ticket number is required.', 400);
  }

  const cleanPhone = (customerPhone || '').trim();
  const cleanName = (customerName || '').trim();
  const rawId = (customerIdentifier || '').trim();

  if (!cleanPhone) {
    throw new LotteryError(
      'INVALID_STATE',
      'Customer Phone Number is required to reserve a ticket.',
      400,
    );
  }

  const normalizedPhoneDigits = cleanPhone.replace(/[\s\-()]/g, '');
  if (!/^\+?\d{7,15}$/.test(normalizedPhoneDigits)) {
    throw new LotteryError(
      'INVALID_STATE',
      'Please enter a valid Customer Phone Number (7-15 digits).',
      400,
    );
  }

  // 1. Validate lottery exists and can accept bookings
  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
  });
  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }
  if (lottery.status !== LotteryStatus.OPEN && lottery.status !== LotteryStatus.PAUSED) {
    throw new LotteryError('INVALID_STATE', `Cannot reserve numbers on a ${lottery.status} campaign.`, 400);
  }

  // 2. Validate and check number availability
  const lotteryNumber = await prisma.lotteryNumber.findUnique({
    where: {
      lotteryId_numberValue: {
        lotteryId,
        numberValue,
      },
    },
    include: {
      claims: {
        where: { status: 'ACTIVE' },
      },
    },
  });

  if (!lotteryNumber) {
    throw new LotteryError('NOT_FOUND', `Ticket number #${numberValue} was not found in this campaign.`, 404);
  }

  if (lotteryNumber.status !== NumberStatus.AVAILABLE || lotteryNumber.claims.length > 0) {
    throw new LotteryError(
      'CONFLICT',
      `Ticket #${numberValue} is currently ${lotteryNumber.status} and cannot be reserved.`,
      409,
    );
  }

  // 3. Resolve or auto-provision customer account
  let customerUser = null;
  const cleanUsername = rawId.replace(/^@/, '').trim();
  const isNumericTgId = /^\d{5,15}$/.test(rawId);

  if (isNumericTgId) {
    customerUser = await prisma.user.findUnique({
      where: { telegramUserId: BigInt(rawId) },
    });
  } else if (cleanUsername) {
    customerUser = await prisma.user.findFirst({
      where: {
        OR: [
          { username: cleanUsername },
          { username: { equals: cleanUsername, mode: 'insensitive' } },
        ],
      },
    });
  }

  const isNewCustomerUser = !customerUser;
  if (!customerUser) {
    const syntheticTgId = isNumericTgId
      ? BigInt(rawId)
      : BigInt(`99${Date.now().toString().slice(-10)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`);
    const displayName = cleanName || cleanPhone || cleanUsername || `Buyer #${numberValue}`;

    customerUser = await prisma.user.create({
      data: {
        telegramUserId: syntheticTgId,
        username: cleanUsername || null,
        firstName: displayName,
        role: 'CUSTOMER',
      },
    });
  } else if (!customerUser.firstName && cleanName) {
    customerUser = await prisma.user.update({
      where: { id: customerUser.id },
      data: { firstName: cleanName },
    });
  }

  // 4. Atomically commit reservation, payment, claim, and inventory update
  const result = await prisma.$transaction(async (tx) => {
    // Re-verify availability within transaction lock
    const lockedNum = await tx.lotteryNumber.findUnique({
      where: { id: lotteryNumber.id },
    });
    if (!lockedNum || lockedNum.status !== NumberStatus.AVAILABLE) {
      throw new LotteryError('CONFLICT', `Ticket #${numberValue} was reserved by another transaction.`, 409);
    }

    const now = new Date();
    const publicRef = `RES-MANUAL-${Math.floor(100000 + Math.random() * 900000)}`;
    const farFutureExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

    // Create confirmed reservation
    const reservation = await tx.reservation.create({
      data: {
        lotteryId: lottery.id,
        userId: customerUser.id,
        publicReference: publicRef,
        ticketCount: 1,
        currency: lottery.currency,
        unitPriceMinor: lottery.ticketPriceMinor,
        totalAmountMinor: lottery.ticketPriceMinor,
        status: ReservationStatus.CONFIRMED,
        holdExpiresAt: farFutureExpiry,
        reviewedAt: now,
        reviewedBy: adminUserId,
      },
    });

    // Create reservation item snapshot
    await tx.reservationItem.create({
      data: {
        reservationId: reservation.id,
        lotteryId: lottery.id,
        lotteryNumberId: lockedNum.id,
        numberValueSnapshot: lockedNum.numberValue,
        unitPriceMinor: lottery.ticketPriceMinor,
      },
    });

    // Create active claim
    await tx.numberClaim.create({
      data: {
        lotteryNumberId: lockedNum.id,
        reservationId: reservation.id,
        status: 'ACTIVE',
        expiresAt: farFutureExpiry,
      },
    });

    // Mark number as RESERVED (displayed as SOLD on user grid)
    const updatedNumber = await tx.lotteryNumber.update({
      where: { id: lockedNum.id },
      data: { status: NumberStatus.RESERVED },
    });

    const contactSummary = [
      cleanName ? `Name: ${cleanName}` : null,
      cleanPhone ? `Phone: ${cleanPhone}` : null,
      cleanUsername ? `TG: @${cleanUsername}` : null,
      paymentReference?.trim() || null,
    ]
      .filter(Boolean)
      .join(' • ');

    // Create approved payment submission record
    const submission = await tx.paymentSubmission.create({
      data: {
        reservationId: reservation.id,
        submittedBy: customerUser.id,
        storageKey: 'manual-admin-receipt',
        originalFilename: 'manual_receipt.txt',
        mimeType: 'text/plain',
        fileSizeBytes: BigInt(0),
        fileSha256: `manual-admin-${reservation.id}`,
        paymentReference: contactSummary || `MANUAL-${publicRef}`,
        claimedAmountMinor: lottery.ticketPriceMinor,
        status: 'APPROVED',
      },
    });

    // Record review approval
    await tx.paymentReview.create({
      data: {
        paymentSubmissionId: submission.id,
        reviewerId: adminUserId,
        decision: 'APPROVED',
        reason: notes?.trim() || 'Manual ticket reservation confirmed by administrator',
        comparedWithBankRecord: true,
      },
    });

    // Write audit log
    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'MANUAL_TICKET_RESERVED',
        entityType: 'LotteryNumber',
        entityId: lockedNum.id,
        requestId: requestId || null,
        details: {
          lotteryId,
          numberValue,
          reservationId: reservation.id,
          publicReference: publicRef,
          customerName: cleanName || customerUser.firstName,
          customerPhone: cleanPhone || null,
          customerUsername: customerUser.username,
          customerTelegramId: customerUser.telegramUserId.toString(),
          paymentReference: contactSummary || 'MANUAL',
        },
      },
    });

    // Write outbox progress update
    await tx.outboxEvent.create({
      data: {
        eventType: 'PROGRESS_UPDATE',
        payload: {
          lotteryId,
          reservationId: reservation.id,
          action: 'CONFIRMED',
          ticketCount: 1,
          timestamp: now.toISOString(),
        },
      },
    });

    return {
      reservation,
      updatedNumber,
      customerUser,
    };
  });

  // 5. Invalidate caches so user-side grid & progress update immediately
  await clearSummaryCache(lotteryId);
  triggerAutopostInProduction(lotteryId);
  emitLotteryNumbersChanged({ lotteryId, numbers: [numberValue], status: 'RESERVED' });
  emitLotteryUpdated({ lotteryId, action: 'MANUAL_RESERVE' });
  emitAdminCustomersUpdated({
    userId: result.customerUser.id,
    source: 'manual_reserve',
    isNew: isNewCustomerUser,
  });

  return {
    success: true,
    lotteryNumberId: result.updatedNumber.id,
    numberValue: result.updatedNumber.numberValue,
    status: result.updatedNumber.status,
    reservationReference: result.reservation.publicReference,
    customer: {
      id: result.customerUser.id,
      username: result.customerUser.username,
      telegramUserId: result.customerUser.telegramUserId.toString(),
      firstName: result.customerUser.firstName,
      phone: cleanPhone || null,
    },
  };
}

/**
 * Releases a reserved or held number back to AVAILABLE status if needed.
 */
export async function manualReleaseNumber(
  lotteryId: string,
  adminUserId: string,
  numberValue: number,
  requestId?: string,
) {
  const lottery = await prisma.lottery.findUnique({ where: { id: lotteryId } });
  if (!lottery) throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);

  const lotteryNumber = await prisma.lotteryNumber.findUnique({
    where: { lotteryId_numberValue: { lotteryId, numberValue } },
    include: { claims: { where: { status: 'ACTIVE' } } },
  });
  if (!lotteryNumber) throw new LotteryError('NOT_FOUND', `Ticket #${numberValue} not found.`, 404);

  const now = new Date();

  await prisma.$transaction(async (tx) => {
    // Release active claims
    for (const claim of lotteryNumber.claims) {
      await tx.numberClaim.update({
        where: { id: claim.id },
        data: { status: 'RELEASED', releasedAt: now },
      });
      // Cancel reservation if it was a single ticket reservation
      await tx.reservation.updateMany({
        where: { id: claim.reservationId, ticketCount: 1 },
        data: { status: ReservationStatus.CANCELLED },
      });
    }

    // Set number back to AVAILABLE
    await tx.lotteryNumber.update({
      where: { id: lotteryNumber.id },
      data: { status: NumberStatus.AVAILABLE },
    });

    // Write audit log
    await tx.auditLog.create({
      data: {
        actorUserId: adminUserId,
        action: 'MANUAL_NUMBER_RELEASED',
        entityType: 'LotteryNumber',
        entityId: lotteryNumber.id,
        requestId: requestId || null,
        details: { lotteryId, numberValue },
      },
    });
  });

  await clearSummaryCache(lotteryId);
  emitLotteryNumbersChanged({ lotteryId, numbers: [numberValue], status: 'AVAILABLE' });
  emitLotteryUpdated({ lotteryId, action: 'MANUAL_RELEASE' });

  return { success: true, numberValue, status: NumberStatus.AVAILABLE };
}

export interface ApprovedMemberExportRow {
  ticketNumber: number;
  ticketLabel: string;
  status?: string;
  fullName: string;
  phoneNumber: string;
  telegramContact: string;
  reservationReference: string;
}

/**
 * Extracts clean member contact columns (name, phone number, Telegram username/ID)
 * across both customer-submitted receipt flows and offline manual admin reservations.
 */
export function extractApprovedMemberContact(
  paymentReference: string | null | undefined,
  user: {
    telegramUserId: bigint;
    username: string | null;
    firstName: string | null;
    lastName: string | null;
  },
) {
  const payRef = (paymentReference || '').trim();
  const phoneMatch = payRef.match(/Phone:\s*([^•]+)/i);
  const explicitNameMatch = payRef.match(/Name:\s*([^•]+)/i);
  const profileName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  const looksLikePhone = (val: string) => /^\+?[\d][\d\s-]{6,15}$/.test(val.trim());

  let phoneNumber = phoneMatch?.[1]?.trim() || '';
  if (!phoneNumber && profileName && looksLikePhone(profileName)) {
    phoneNumber = profileName;
  }

  // Fallback for customer HoldScreen submissions where custom name is an unlabeled middle segment
  let customSegmentName = '';
  if (!explicitNameMatch && payRef.includes('•')) {
    const parts = payRef
      .split('•')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (
        part.startsWith('@') ||
        part.startsWith('TG:') ||
        part.startsWith('Phone:') ||
        part.startsWith('MANUAL-') ||
        /\(TG:\s*/i.test(part)
      ) {
        continue;
      }
      customSegmentName = part;
      break;
    }
  }

  let fullName = explicitNameMatch?.[1]?.trim() || customSegmentName;
  if (!fullName) {
    if (profileName && profileName !== phoneNumber) {
      fullName = profileName;
    } else if (user.username) {
      fullName = `@${user.username.replace(/^@/, '')}`;
    } else if (phoneNumber) {
      fullName = phoneNumber;
    }
  }

  const tgIdStr = user.telegramUserId.toString();
  const isSyntheticOfflineId = /^99\d{13}$/.test(tgIdStr);
  const telegramContact = user.username
    ? `@${user.username.replace(/^@/, '')}`
    : isSyntheticOfflineId
      ? ''
      : tgIdStr;

  return {
    fullName: fullName || 'Verified Buyer',
    phoneNumber,
    telegramContact,
  };
}

function getExportSigningSecret(): string {
  return config?.JWT_SECRET || process.env.JWT_SECRET || 'orojackpot-export-secret';
}

export function createExportDownloadToken(lotteryId: string, adminUserId = 'admin', ttlMs = 10 * 60 * 1000): string {
  const payload = Buffer.from(
    JSON.stringify({
      lotteryId,
      adminUserId,
      exp: Date.now() + ttlMs,
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getExportSigningSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyExportDownloadToken(token: string, expectedLotteryId: string): boolean {
  if (!token || !token.includes('.')) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getExportSigningSecret())
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      lotteryId?: string;
      exp?: number;
    };
    if (parsed.lotteryId !== expectedLotteryId) return false;
    if (typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Fetches all approved (CONFIRMED) ticket holders for a campaign ordered by ticket number
 * for structured Excel export, along with a short-lived signed HTTPS download path.
 */
export async function exportApprovedCampaignMembers(lotteryId: string, adminUserId = 'admin') {
  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
    select: { id: true, title: true, slug: true, numberStart: true, numberEnd: true },
  });

  if (!lottery) {
    throw new LotteryError('NOT_FOUND', 'Campaign not found.', 404);
  }

  const items = await prisma.reservationItem.findMany({
    where: {
      lotteryId,
      reservation: { status: ReservationStatus.CONFIRMED },
    },
    orderBy: { numberValueSnapshot: 'asc' },
    include: {
      reservation: {
        select: {
          publicReference: true,
          user: {
            select: {
              telegramUserId: true,
              username: true,
              firstName: true,
              lastName: true,
            },
          },
          paymentSubmissions: {
            where: { status: 'APPROVED' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { paymentReference: true },
          },
        },
      },
    },
  });

  const confirmedRows: ApprovedMemberExportRow[] = items.map((item) => {
    const payRef = item.reservation.paymentSubmissions?.[0]?.paymentReference;
    const contact = extractApprovedMemberContact(payRef, item.reservation.user);
    return {
      ticketNumber: item.numberValueSnapshot,
      ticketLabel: String(item.numberValueSnapshot),
      fullName: contact.fullName,
      phoneNumber: contact.phoneNumber,
      telegramContact: contact.telegramContact,
      reservationReference: item.reservation.publicReference,
    };
  });

  const hasRange = typeof lottery.numberStart === 'number' && typeof lottery.numberEnd === 'number';
  let rows: ApprovedMemberExportRow[] = confirmedRows;
  let totalUntaken: number | undefined;
  let totalNumbers: number | undefined;

  if (hasRange) {
    const confirmedByNumber = new Map<number, ApprovedMemberExportRow>();
    for (const r of confirmedRows) {
      confirmedByNumber.set(r.ticketNumber, r);
    }

    const statusByNumber = new Map<number, string>();
    if (typeof (prisma as unknown as { lotteryNumber?: { findMany?: unknown } }).lotteryNumber?.findMany === 'function') {
      const numRows = await prisma.lotteryNumber.findMany({
        where: { lotteryId },
        select: { numberValue: true, status: true },
      });
      for (const nr of numRows) {
        statusByNumber.set(nr.numberValue, nr.status);
      }
    }

    const fullRangeRows: ApprovedMemberExportRow[] = [];
    let untakenCount = 0;
    for (let num = lottery.numberStart!; num <= lottery.numberEnd!; num++) {
      const ticketLabel = String(num);
      const taken = confirmedByNumber.get(num);
      if (taken) {
        fullRangeRows.push({
          ...taken,
          status: 'Taken (Reserved)',
        });
        continue;
      }

      const rawStatus = statusByNumber.get(num);
      if (rawStatus === 'RESERVED') {
        fullRangeRows.push({
          ticketNumber: num,
          ticketLabel,
          status: 'Taken (Reserved)',
          fullName: '',
          phoneNumber: '',
          telegramContact: '',
          reservationReference: '',
        });
      } else if (rawStatus === 'PENDING_REVIEW') {
        fullRangeRows.push({
          ticketNumber: num,
          ticketLabel,
          status: 'Pending Review',
          fullName: '',
          phoneNumber: '',
          telegramContact: '',
          reservationReference: '',
        });
      } else if (rawStatus === 'HELD') {
        fullRangeRows.push({
          ticketNumber: num,
          ticketLabel,
          status: 'Held',
          fullName: '',
          phoneNumber: '',
          telegramContact: '',
          reservationReference: '',
        });
      } else {
        untakenCount++;
        fullRangeRows.push({
          ticketNumber: num,
          ticketLabel,
          status: 'Not Taken (Hinqabamne / አልተያዘም)',
          fullName: '',
          phoneNumber: '',
          telegramContact: '',
          reservationReference: '',
        });
      }
    }

    rows = fullRangeRows;
    totalUntaken = untakenCount;
    totalNumbers = fullRangeRows.length;
  }

  const filename = buildApprovedMembersExportFilename(lottery.slug, lottery.title);
  const token = createExportDownloadToken(lottery.id, adminUserId);

  return {
    lotteryId: lottery.id,
    lotteryTitle: lottery.title,
    lotterySlug: lottery.slug,
    exportedAt: new Date().toISOString(),
    totalApproved: confirmedRows.length,
    ...(totalUntaken !== undefined ? { totalUntaken } : {}),
    ...(totalNumbers !== undefined ? { totalNumbers } : {}),
    filename,
    downloadPath: `/lotteries/${lottery.id}/export-approved.xlsx?token=${encodeURIComponent(token)}`,
    rows,
  };
}

/**
 * Generates an in-memory .xlsx binary buffer for direct HTTPS streaming or Bot delivery.
 */
export async function generateApprovedMembersExcelFile(lotteryId: string) {
  const payload = await exportApprovedCampaignMembers(lotteryId);
  const bytes = buildApprovedMembersXlsx(payload.lotteryTitle, payload.rows);
  return {
    filename: payload.filename,
    payload,
    buffer: Buffer.from(bytes),
  };
}

/**
 * Sends a campaign's approved members Excel (.xlsx) file straight to the admin's Telegram Bot chat.
 * Essential fallback for mobile Telegram Mini App WebViews that block HTML blob: anchor downloads.
 */
export async function sendApprovedMembersExcelToTelegram(
  lotteryId: string,
  adminUserId: string,
  preferredChatId?: string | number,
) {
  const { filename, payload, buffer } = await generateApprovedMembersExcelFile(lotteryId);

  if (!config?.TELEGRAM_BOT_TOKEN || config.TELEGRAM_BOT_TOKEN.includes('dummy')) {
    return {
      sent: false,
      filename,
      totalApproved: payload.totalApproved,
      reason: 'Telegram bot token is not configured.',
    };
  }

  let targetChatId: string | number | null = preferredChatId ? String(preferredChatId).trim() : null;
  if (!targetChatId) {
    const adminUser = await prisma.user.findUnique({
      where: { id: adminUserId },
      select: { telegramUserId: true },
    });
    const tgStr = adminUser?.telegramUserId?.toString();
    if (tgStr && !/^99\d{13}$/.test(tgStr)) {
      targetChatId = tgStr;
    }
  }

  if (!targetChatId) {
    return {
      sent: false,
      filename,
      totalApproved: payload.totalApproved,
      reason: 'No linked Telegram chat ID found for this operator.',
    };
  }

  try {
    const client = getTelegramClient();
    const untakenLine =
      payload.totalUntaken !== undefined
        ? `\n⚪ Untaken (Hinqabamne / አልተያዘም): <b>${payload.totalUntaken}</b>`
        : '';
    const caption =
      `📊 <b>Approved Members Export</b>\n` +
      `🏆 Campaign: <b>${payload.lotteryTitle}</b>\n` +
      `🎟 Total Approved (Taken) Tickets: <b>${payload.totalApproved}</b>${untakenLine}`;
    await client.sendDocument(targetChatId, buffer, filename, caption, { parse_mode: 'HTML' });
    return {
      sent: true,
      filename,
      totalApproved: payload.totalApproved,
    };
  } catch (err) {
    logger.warn({ err, lotteryId, targetChatId }, 'Could not send Excel export document to Telegram chat');
    return {
      sent: false,
      filename,
      totalApproved: payload.totalApproved,
      reason: err instanceof Error ? err.message : 'Telegram Bot delivery failed',
    };
  }
}

// Helper: Serializes BigInt values into strings for JSON response
function serializeLottery(lottery: {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  prizeDescription: string;
  imageUrl?: string | null;
  drawVideoUrl?: string | null;
  drawLiveUrl?: string | null;
  status: LotteryStatus;
  currency: string;
  ticketPriceMinor: bigint;
  numberStart: number;
  numberEnd: number;
  maxNumbersPerPurchase?: number;
  holdMinutes: number;
  startsAt: Date | null;
  endsAt: Date | null;
  paymentInstructions: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const { maxNumbersPerPurchase: _omitMaxNumbers, ...rest } = lottery;
  return {
    ...rest,
    ticketPriceMinor: String(lottery.ticketPriceMinor),
  };
}
