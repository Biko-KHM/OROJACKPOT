import crypto from 'node:crypto';
import { prisma } from '../../db/index.js';
import { LotteryStatus, ReservationStatus, UserRole, Reservation, ReservationItem, Lottery, LotteryNumber, Draw } from '@prisma/client';
import { clearSummaryCache } from '../lotteries/service.js';
import { cache, CACHE_KEYS } from '../cache/index.js';
import { expireHolds } from '../../worker/expireHolds.js';
import { emitLotteryNumbersChanged, emitLotteryUpdated } from '../../realtime/socket.js';

type ReservationItemWithNumber = Partial<ReservationItem> & {
  lotteryNumberId?: string;
  numberValueSnapshot?: number;
  lotteryNumber?: Partial<LotteryNumber> | null;
  unitPriceMinor?: bigint;
};

type ReservationWithRelations = Reservation & {
  items?: ReservationItemWithNumber[];
  lottery?: (Lottery & { draws?: Draw[] }) | null;
};

export class ReservationError extends Error {
  constructor(
    public readonly code:
      | 'NOT_FOUND'
      | 'CAMPAIGN_NOT_OPEN'
      | 'CAMPAIGN_NOT_STARTED'
      | 'CAMPAIGN_ENDED'
      | 'INVALID_NUMBER_COUNT'
      | 'INVALID_NUMBER_RANGE'
      | 'DUPLICATE_NUMBERS'
      | 'USER_BLOCKED'
      | 'RESERVATION_LIMIT_EXCEEDED'
      | 'IDEMPOTENCY_MISMATCH'
      | 'NUMBER_UNAVAILABLE'
      | 'INVALID_STATUS'
      | 'HOARDING_DETECTED'
      | 'FORBIDDEN',
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'ReservationError';
  }
}

export interface CreateReservationInput {
  lotteryId: string;
  userId: string;
  numbers: number[];
  idempotencyKey: string;
  requestId?: string;
}

export interface SerializedReservation {
  id: string;
  publicReference: string;
  userId: string;
  lotteryId: string;
  status: ReservationStatus;
  currency: string;
  unitPriceMinor: string;
  ticketCount: number;
  totalAmountMinor: string;
  holdExpiresAt: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
  items: Array<{
    id?: string;
    lotteryNumberId: string;
    numberValue: number;
    numberValueSnapshot: number;
    unitPriceMinor: string;
  }>;
  lottery?: {
    id: string;
    title: string;
    slug: string;
    status: LotteryStatus;
    prizeDescription?: string;
    ticketPriceMinor: string;
    holdMinutes: number;
    paymentInstructions: string | null;
    draws?: Array<{
      id: string;
      winningNumber: number;
      winningIndex: number;
      prizeLabel: string;
      createdAt: string;
    }>;
  };
}

function serializeReservation(reservation: ReservationWithRelations): SerializedReservation {
  return {
    id: reservation.id,
    publicReference: reservation.publicReference,
    userId: reservation.userId,
    lotteryId: reservation.lotteryId,
    status: reservation.status,
    currency: reservation.currency,
    unitPriceMinor: reservation.unitPriceMinor.toString(),
    ticketCount: reservation.ticketCount,
    totalAmountMinor: reservation.totalAmountMinor.toString(),
    holdExpiresAt: reservation.holdExpiresAt ? reservation.holdExpiresAt.toISOString() : null,
    submittedAt: reservation.submittedAt ? reservation.submittedAt.toISOString() : null,
    reviewedAt: reservation.reviewedAt ? reservation.reviewedAt.toISOString() : null,
    rejectionReason: reservation.rejectionReason ?? null,
    idempotencyKey: reservation.idempotencyKey,
    createdAt: reservation.createdAt.toISOString(),
    updatedAt: reservation.updatedAt.toISOString(),
    items: (reservation.items || []).map((item) => {
      const numVal = item.numberValueSnapshot ?? item.lotteryNumber?.numberValue ?? 0;
      return {
        id: item.id || '',
        lotteryNumberId: item.lotteryNumberId || '',
        numberValue: numVal,
        numberValueSnapshot: numVal,
        unitPriceMinor: item.unitPriceMinor ? item.unitPriceMinor.toString() : reservation.unitPriceMinor.toString(),
      };
    }),
    lottery: reservation.lottery
      ? {
          id: reservation.lottery.id,
          title: reservation.lottery.title,
          slug: reservation.lottery.slug,
          status: reservation.lottery.status,
          prizeDescription: reservation.lottery.prizeDescription,
          ticketPriceMinor: reservation.lottery.ticketPriceMinor.toString(),
          holdMinutes: reservation.lottery.holdMinutes,
          paymentInstructions: reservation.lottery.paymentInstructions,
          draws: (reservation.lottery.draws || []).map((d) => ({
            id: d.id,
            winningNumber: d.winningNumber,
            winningIndex: d.winningIndex,
            prizeLabel: d.prizeLabel,
            createdAt: d.createdAt.toISOString(),
          })),
        }
      : undefined,
  };
}

/**
 * Creates a lottery reservation atomically following Section 7.1.
 */
export async function createReservation(
  input: CreateReservationInput,
): Promise<SerializedReservation> {
  const { lotteryId, userId, numbers, idempotencyKey, requestId } = input;

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lotteryId)) {
    throw new ReservationError('NOT_FOUND', 'Invalid Online House campaign ID format.', 404);
  }

  // 1. Validate request shape synchronously before touching PostgreSQL
  if (numbers.length < 1) {
    throw new ReservationError(
      'INVALID_NUMBER_COUNT',
      'Must select at least 1 number.',
      400,
    );
  }

  const uniqueNumbers = Array.from(new Set(numbers));
  if (uniqueNumbers.length !== numbers.length) {
    throw new ReservationError('DUPLICATE_NUMBERS', 'Duplicate numbers requested.', 400);
  }

  // Sort numbers ascending to guarantee lock acquisition order and prevent deadlocks
  const sortedNumbers = [...numbers].sort((a, b) => a - b);

  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ lotteryId, numbers: sortedNumbers }))
    .digest('hex');

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

  // 2. Single parallel DB round-trip for user guard, idempotency, campaign metadata, and user limits
  const [user, existingReservation, lottery, userStatsRows] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isBlocked: true, role: true },
    }),
    prisma.reservation.findUnique({
      where: {
        userId_idempotencyKey: {
          userId,
          idempotencyKey,
        },
      },
      include: {
        items: {
          orderBy: { numberValueSnapshot: 'asc' },
        },
        lottery: true,
      },
    }),
    prisma.lottery.findUnique({
      where: { id: lotteryId },
    }),
    prisma.$queryRaw<
      Array<{
        awaiting_count: number;
        pending_count: number;
        expired_count: number;
        confirmed_count: number;
      }>
    >`
      SELECT
        COUNT(*) FILTER (WHERE status = 'AWAITING_PAYMENT' AND hold_expires_at > NOW())::int AS awaiting_count,
        COUNT(*) FILTER (WHERE status = 'PENDING_REVIEW')::int AS pending_count,
        COUNT(*) FILTER (WHERE status = 'EXPIRED' AND created_at >= ${oneHourAgo})::int AS expired_count,
        COUNT(*) FILTER (WHERE status = 'CONFIRMED' AND created_at >= ${oneHourAgo})::int AS confirmed_count
      FROM reservations
      WHERE user_id = ${userId}::uuid
    `,
  ]);

  if (!user) {
    throw new ReservationError('NOT_FOUND', 'User not found', 404);
  }

  if (user.isBlocked) {
    throw new ReservationError('USER_BLOCKED', 'User account is suspended.', 403);
  }

  if (existingReservation) {
    if (existingReservation.requestHash === requestHash) {
      return serializeReservation(existingReservation);
    }
    throw new ReservationError(
      'IDEMPOTENCY_MISMATCH',
      'Idempotency key has already been used with different parameters.',
      422,
    );
  }

  if (!lottery) {
    throw new ReservationError('NOT_FOUND', 'Online House campaign not found.', 404);
  }

  if (lottery.status !== LotteryStatus.OPEN) {
    throw new ReservationError(
      'CAMPAIGN_NOT_OPEN',
      `Campaign is currently ${lottery.status}, not accepting reservations.`,
      409,
    );
  }

  const now = new Date();
  if (lottery.startsAt && now < lottery.startsAt) {
    throw new ReservationError('CAMPAIGN_NOT_STARTED', 'Campaign sale window has not started yet.', 409);
  }
  if (lottery.endsAt && now > lottery.endsAt) {
    throw new ReservationError('CAMPAIGN_ENDED', 'Campaign sale window has ended.', 409);
  }

  // Validate range within campaign bounds
  if (sortedNumbers.some((n) => n < lottery.numberStart || n > lottery.numberEnd)) {
    throw new ReservationError(
      'INVALID_NUMBER_RANGE',
      `Selected numbers must be within campaign range #${lottery.numberStart} to #${lottery.numberEnd}.`,
      400,
    );
  }

  // 3. Enforce user limits (only run expireHolds synchronously when approaching limit so fast path stays unblocked)
  const stats = userStatsRows[0] ?? {
    awaiting_count: 0,
    pending_count: 0,
    expired_count: 0,
    confirmed_count: 0,
  };
  let awaitingCount = Number(stats.awaiting_count) || 0;
  const pendingCount = Number(stats.pending_count) || 0;
  const expiredCount = Number(stats.expired_count) || 0;
  const confirmedCount = Number(stats.confirmed_count) || 0;

  if (awaitingCount >= 3) {
    try {
      await expireHolds();
      awaitingCount = await prisma.reservation.count({
        where: {
          userId,
          status: ReservationStatus.AWAITING_PAYMENT,
          holdExpiresAt: { gt: new Date() },
        },
      });
    } catch {
      // Non-fatal if concurrent sweep occurs
    }
  }

  if (awaitingCount >= 3) {
    throw new ReservationError(
      'RESERVATION_LIMIT_EXCEEDED',
      'Maximum limit of 3 unpaid reservations reached. Please complete payment or cancel existing reservations.',
      409,
    );
  }

  if (pendingCount >= 5) {
    throw new ReservationError(
      'RESERVATION_LIMIT_EXCEEDED',
      'Maximum limit of 5 reservations under review reached.',
      409,
    );
  }

  if (expiredCount >= 5 && confirmedCount === 0) {
    await prisma.auditLog.create({
      data: {
        actorUserId: userId,
        action: 'HOARDING_FLAG_TRIGGERED',
        entityType: 'USER',
        entityId: userId,
        details: {
          expiredCount,
          reason: '>= 5 expired holds without confirmed purchases in past hour.',
        },
        requestId,
      },
    });

    throw new ReservationError(
      'HOARDING_DETECTED',
      'Excessive abandoned ticket holds detected. You are temporarily restricted from reserving tickets.',
      429,
    );
  }

  // 4. Execute atomic reservation inside database transaction
  // Use FOR UPDATE NOWAIT on ordered numbers to prevent deadlocks and race conditions
  const unitPriceMinor = lottery.ticketPriceMinor;
  const ticketCount = sortedNumbers.length;
  const totalAmountMinor = unitPriceMinor * BigInt(ticketCount);
  const publicReference = `RES-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const executeAtomicReserve = async () => {
    const holdExpiresAt = new Date(Date.now() + (lottery.holdMinutes || 10) * 60 * 1000);

    return prisma.$transaction(async (tx) => {
      // Acquire row locks in ascending order with NOWAIT
      let lockedNumbers: Array<{ id: string; number_value: number; status: string }>;
      try {
        lockedNumbers = await tx.$queryRaw<Array<{ id: string; number_value: number; status: string }>>`
          SELECT id, number_value, status
          FROM lottery_numbers
          WHERE lottery_id = ${lotteryId}::uuid
            AND number_value = ANY(${sortedNumbers}::int[])
          ORDER BY number_value ASC
          FOR UPDATE NOWAIT
        `;
      } catch (err: unknown) {
        const errorObj = err as { code?: string; meta?: { code?: string }; message?: string };
        if (
          errorObj?.code === '55P03' ||
          errorObj?.meta?.code === '55P03' ||
          /lock_not_available|could not obtain lock/i.test(errorObj?.message || '')
        ) {
          throw new ReservationError(
            'NUMBER_UNAVAILABLE',
            'One or more requested numbers are currently locked or held by another buyer.',
            409,
          );
        }
        throw err;
      }

      if (lockedNumbers.length !== sortedNumbers.length) {
        throw new ReservationError(
          'NUMBER_UNAVAILABLE',
          'One or more requested numbers do not exist in this campaign.',
          409,
        );
      }

      const unavailable = lockedNumbers.filter((n) => n.status !== 'AVAILABLE');
      if (unavailable.length > 0) {
        const allExpiredCandidateHolds = unavailable.every((u) => u.status === 'HELD');
        const err = new ReservationError(
          'NUMBER_UNAVAILABLE',
          `One or more requested numbers are not available (unavailable: ${unavailable.map((u) => u.number_value).join(', ')}).`,
          409,
        );
        (err as ReservationError & { canRetryAfterSweep?: boolean }).canRetryAfterSweep =
          allExpiredCandidateHolds;
        throw err;
      }

      const reservation = await tx.reservation.create({
        data: {
          publicReference,
          userId,
          lotteryId,
          status: ReservationStatus.AWAITING_PAYMENT,
          currency: lottery.currency,
          unitPriceMinor,
          ticketCount,
          totalAmountMinor,
          holdExpiresAt,
          idempotencyKey,
          requestHash,
        },
      });

      const numberIds = lockedNumbers.map((n) => n.id);

      // Update numbers and create reservation items + active claims atomically
      await Promise.all([
        tx.lotteryNumber.updateMany({
          where: { id: { in: numberIds } },
          data: { status: 'HELD' },
        }),
        tx.reservationItem.createMany({
          data: lockedNumbers.map((n) => ({
            reservationId: reservation.id,
            lotteryId,
            lotteryNumberId: n.id,
            numberValueSnapshot: n.number_value,
            unitPriceMinor,
          })),
        }),
        tx.numberClaim.createMany({
          data: lockedNumbers.map((n) => ({
            lotteryNumberId: n.id,
            reservationId: reservation.id,
            status: 'ACTIVE',
            expiresAt: holdExpiresAt,
          })),
        }),
      ]);

      return {
        ...reservation,
        items: lockedNumbers.map((n) => ({
          lotteryNumberId: n.id,
          numberValueSnapshot: n.number_value,
          unitPriceMinor,
        })),
        lottery,
      };
    });
  };

  let created: Awaited<ReturnType<typeof executeAtomicReserve>>;
  try {
    created = await executeAtomicReserve();
  } catch (err) {
    // If a requested HELD number actually belonged to an expired hold, sweep on-demand and retry once
    if (
      err instanceof ReservationError &&
      (err as ReservationError & { canRetryAfterSweep?: boolean }).canRetryAfterSweep
    ) {
      const sweep = await expireHolds().catch(() => ({ expiredCount: 0 }));
      if (sweep.expiredCount > 0) {
        created = await executeAtomicReserve();
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  // Clear public summary cache so new held status is reflected
  await clearSummaryCache(lotteryId);

  const serialized = serializeReservation(created);

  emitLotteryNumbersChanged({ lotteryId, numbers: sortedNumbers, status: 'HELD' });
  emitLotteryUpdated({ lotteryId, action: 'RESERVATION_CREATED' });

  // Cache active hold session and persist non-critical telemetry/audit asynchronously after commit
  if (created.holdExpiresAt) {
    const holdSecs = Math.max(1, Math.floor((created.holdExpiresAt.getTime() - Date.now()) / 1000));
    void cache.set(CACHE_KEYS.ACTIVE_HOLD(userId), serialized, holdSecs);
  }

  void Promise.all([
    prisma.auditLog.create({
      data: {
        actorUserId: userId,
        action: 'RESERVATION_CREATED',
        entityType: 'Reservation',
        entityId: created.id,
        requestId: requestId || null,
        details: {
          ticketCount,
          numbers: sortedNumbers,
          totalAmountMinor: totalAmountMinor.toString(),
          unitPriceMinor: unitPriceMinor.toString(),
          holdExpiresAt: created.holdExpiresAt?.toISOString() ?? null,
        },
      },
    }),
    prisma.outboxEvent.create({
      data: {
        eventType: 'PROGRESS_UPDATE',
        payload: {
          lotteryId,
          reservationId: created.id,
          ticketCount,
          action: 'RESERVED',
          timestamp: new Date().toISOString(),
        },
      },
    }),
  ]).catch(() => {
    // Non-fatal background audit/telemetry write
  });

  return serialized;
}

/**
 * Cancels a reservation while in AWAITING_PAYMENT status.
 */
export async function cancelReservation(
  reservationId: string,
  userId: string,
  userRole: UserRole,
  requestId?: string,
): Promise<SerializedReservation> {
  const isAdmin = userRole === UserRole.ADMIN || userRole === UserRole.SUPERADMIN;

  const result = await prisma.$transaction(async (tx) => {
    const reservation = await tx.reservation.findUnique({
      where: { id: reservationId },
      include: {
        items: true,
        lottery: true,
      },
    });

    if (!reservation) {
      throw new ReservationError('NOT_FOUND', 'Reservation not found.', 404);
    }

    if (reservation.userId !== userId && !isAdmin) {
      throw new ReservationError('FORBIDDEN', 'You do not have permission to cancel this reservation.', 403);
    }

    if (reservation.status !== ReservationStatus.AWAITING_PAYMENT) {
      throw new ReservationError(
        'INVALID_STATUS',
        `Cannot cancel reservation with status ${reservation.status}. Only AWAITING_PAYMENT reservations can be cancelled.`,
        409,
      );
    }

    // Update reservation status to CANCELLED
    const updated = await tx.reservation.update({
      where: { id: reservationId },
      data: { status: ReservationStatus.CANCELLED },
      include: {
        items: true,
        lottery: true,
      },
    });

    // Release active claims
    await tx.numberClaim.updateMany({
      where: {
        reservationId,
        status: 'ACTIVE',
      },
      data: {
        status: 'RELEASED',
        releasedAt: new Date(),
      },
    });

    // Set numbers back to AVAILABLE (only if still HELD)
    const numberIds = reservation.items.map((i) => i.lotteryNumberId);
    await tx.lotteryNumber.updateMany({
      where: {
        id: { in: numberIds },
        status: 'HELD',
      },
      data: {
        status: 'AVAILABLE',
      },
    });

    // Write audit log
    await tx.auditLog.create({
      data: {
        actorUserId: userId,
        action: 'RESERVATION_CANCELLED',
        entityType: 'Reservation',
        entityId: reservation.id,
        requestId: requestId || null,
        details: {
          ticketCount: reservation.ticketCount,
          reason: 'Reservation cancelled by user or admin',
        },
      },
    });

    // Write outbox event
    await tx.outboxEvent.create({
      data: {
        eventType: 'PROGRESS_UPDATE',
        payload: {
          lotteryId: reservation.lotteryId,
          reservationId: reservation.id,
          ticketCount: reservation.ticketCount,
          action: 'CANCELLED',
          timestamp: new Date().toISOString(),
        },
      },
    });

    return updated;
  });

  await clearSummaryCache(result.lotteryId);
  void cache.del(CACHE_KEYS.ACTIVE_HOLD(result.userId));

  const releasedNumbers = (result.items || []).map((i) => i.numberValueSnapshot);
  emitLotteryNumbersChanged({ lotteryId: result.lotteryId, numbers: releasedNumbers, status: 'AVAILABLE' });
  emitLotteryUpdated({ lotteryId: result.lotteryId, action: 'RESERVATION_CANCELLED' });

  return serializeReservation(result);
}

/**
 * Retrieves a reservation by ID.
 */
export async function getReservationById(
  reservationId: string,
  userId: string,
  userRole: UserRole,
): Promise<SerializedReservation> {
  const isAdmin = userRole === UserRole.ADMIN || userRole === UserRole.SUPERADMIN;

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: {
      items: {
        orderBy: { numberValueSnapshot: 'asc' },
      },
      lottery: true,
    },
  });

  if (!reservation) {
    throw new ReservationError('NOT_FOUND', 'Reservation not found.', 404);
  }

  if (reservation.userId !== userId && !isAdmin) {
    throw new ReservationError('FORBIDDEN', 'Access denied to this reservation.', 403);
  }

  return serializeReservation(reservation);
}

/**
 * Retrieves all reservations for a given user.
 */
export async function getUserReservations(
  userId: string,
  pagination?: { limit?: number; offset?: number },
): Promise<SerializedReservation[]> {
  const limit = pagination?.limit ? Math.min(Math.max(1, pagination.limit), 100) : 30;
  const offset = pagination?.offset && pagination.offset > 0 ? pagination.offset : undefined;

  const reservations = await prisma.reservation.findMany({
    where: { userId },
    include: {
      items: {
        orderBy: { numberValueSnapshot: 'asc' },
      },
      lottery: true,
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: offset,
  });

  return reservations.map(serializeReservation);
}

/**
 * Retrieves tickets for a given user filtered by one or more ReservationStatus values (with optional pagination).
 */
export async function getUserConfirmedTickets(
  userId: string,
  status?: ReservationStatus | ReservationStatus[],
  pagination?: { limit?: number; offset?: number },
): Promise<SerializedReservation[]> {
  const whereClause: {
    userId: string;
    status?: ReservationStatus | { in: ReservationStatus[] };
  } = { userId };

  if (Array.isArray(status)) {
    if (status.length > 0) {
      whereClause.status = { in: status };
    }
  } else if (status) {
    whereClause.status = status;
  }

  const limit = pagination?.limit ? Math.min(Math.max(1, pagination.limit), 100) : undefined;
  const offset = pagination?.offset && pagination.offset > 0 ? pagination.offset : undefined;

  const reservations = await prisma.reservation.findMany({
    where: whereClause,
    include: {
      items: {
        orderBy: { numberValueSnapshot: 'asc' },
        select: {
          id: true,
          lotteryNumberId: true,
          numberValueSnapshot: true,
          unitPriceMinor: true,
        },
      },
      lottery: {
        select: {
          id: true,
          title: true,
          slug: true,
          status: true,
          prizeDescription: true,
          ticketPriceMinor: true,
          holdMinutes: true,
          paymentInstructions: true,
          draws: {
            orderBy: { drawOrder: 'asc' },
            select: {
              id: true,
              winningNumber: true,
              winningIndex: true,
              prizeLabel: true,
              createdAt: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: offset,
  });

  return reservations.map((res) => serializeReservation(res as unknown as ReservationWithRelations));
}

/**
 * Enterprise Session Continuity:
 * Retrieves active ticket hold for a user with cache-first acceleration.
 * If user switched apps, lost internet, or closed Telegram, this instantly recovers their countdown session.
 */
export async function getUserActiveHold(userId: string): Promise<SerializedReservation | null> {
  // 1. Fast path: Redis / Memory cache hit (< 1ms)
  const cached = await cache.get<SerializedReservation>(CACHE_KEYS.ACTIVE_HOLD(userId));
  if (cached && cached.holdExpiresAt) {
    const remainingMs = new Date(cached.holdExpiresAt).getTime() - Date.now();
    if (remainingMs > 0) {
      return cached;
    }
    // Expired from real clock perspective, purge
    void cache.del(CACHE_KEYS.ACTIVE_HOLD(userId));
  }

  // 2. Reliable path: PostgreSQL database check
  const active = await prisma.reservation.findFirst({
    where: {
      userId,
      status: ReservationStatus.AWAITING_PAYMENT,
      holdExpiresAt: { gt: new Date() },
    },
    include: {
      items: {
        orderBy: { numberValueSnapshot: 'asc' },
      },
      lottery: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!active) {
    return null;
  }

  const serialized = serializeReservation(active);
  if (active.holdExpiresAt) {
    const holdSecs = Math.max(1, Math.floor((active.holdExpiresAt.getTime() - Date.now()) / 1000));
    void cache.set(CACHE_KEYS.ACTIVE_HOLD(userId), serialized, holdSecs);
  }

  return serialized;
}
