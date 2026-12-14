import { Router, Request, Response } from 'express';
import { z } from 'zod';
import {
  ApprovePaymentRequestSchema,
  RejectPaymentRequestSchema,
} from '@tg-lottery/shared';
import {
  approvePaymentSubmission,
  rejectPaymentSubmission,
  getPaymentEvidenceUrl,
  AdminReviewError,
} from './service.js';
import { authenticateAdmin, requireRole } from '../auth/middleware.js';
import { getReservedSuperadminEmail } from '../auth/service.js';
import { hashPassword, encryptTotpSecret } from '../auth/crypto.js';
import { generateSecret } from 'otplib';
import { prisma } from '../../db/index.js';
import {
  PaymentStatus,
  ReservationStatus,
  UserRole,
  LotteryStatus,
  NumberStatus,
} from '@prisma/client';
import { cache, CACHE_KEYS } from '../cache/index.js';
import { clearSummaryCache } from '../lotteries/service.js';
import { getTelegramClient } from '../telegram/client.js';
import {
  getTelegramModerationDiagnostics,
  ensureTelegramWebhookAllowedUpdates,
  getCleanMiniAppUrl,
} from '../telegram/service.js';
import { emitAdminCustomersUpdated, emitPublicConfigUpdated } from '../../realtime/socket.js';

const uuidSchema = z.string().uuid();

interface ReviewerProfileDto {
  id: string;
  displayName: string;
  username: string | null;
  email: string | null;
  role: string;
}

function buildReviewerProfile(user: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  role: string;
  adminCredential?: { email: string } | null;
}): ReviewerProfileDto {
  const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
  const displayName =
    fullName ||
    (user.username ? `@${user.username}` : null) ||
    user.adminCredential?.email ||
    'Administrator';

  return {
    id: user.id,
    displayName,
    username: user.username || null,
    email: user.adminCredential?.email || null,
    role: user.role,
  };
}

async function batchLoadReviewersById(
  ids: Array<string | null | undefined>,
): Promise<Map<string, ReviewerProfileDto>> {
  const uniqueIds = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  const map = new Map<string, ReviewerProfileDto>();
  if (uniqueIds.length === 0) return map;

  const users = await prisma.user.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      username: true,
      role: true,
      adminCredential: { select: { email: true } },
    },
  });

  for (const u of users) {
    map.set(u.id, buildReviewerProfile(u));
  }
  return map;
}

export const adminReviewRouter = Router();

// Protect all admin review routes
adminReviewRouter.use(authenticateAdmin);

// POST /admin/payment-submissions/:id/approve
adminReviewRouter.post('/payment-submissions/:id/approve', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const submissionId = req.params.id as string;
  const admin = req.admin!;

  if (!uuidSchema.safeParse(submissionId).success) {
    res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid submission ID format', requestId } });
    return;
  }

  const parsed = ApprovePaymentRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid approval payload',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  try {
    const result = await approvePaymentSubmission({
      submissionId,
      adminUserId: admin.id,
      adminRole: admin.role,
      comparedWithBankRecord: parsed.data.comparedWithBankRecord,
      note: parsed.data.note,
      requestId,
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof AdminReviewError) {
      res.status(err.statusCode).json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    throw err;
  }
});

// POST /admin/payment-submissions/:id/reject
adminReviewRouter.post('/payment-submissions/:id/reject', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const submissionId = req.params.id as string;
  const admin = req.admin!;

  if (!uuidSchema.safeParse(submissionId).success) {
    res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid submission ID format', requestId } });
    return;
  }

  const parsed = RejectPaymentRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid rejection payload',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  try {
    const result = await rejectPaymentSubmission({
      submissionId,
      adminUserId: admin.id,
      reason: parsed.data.reason,
      comparedWithBankRecord: parsed.data.comparedWithBankRecord,
      requestId,
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof AdminReviewError) {
      res.status(err.statusCode).json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    throw err;
  }
});

// GET /admin/payment-submissions/:id/evidence-url
adminReviewRouter.get('/payment-submissions/:id/evidence-url', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const submissionId = req.params.id as string;
  const admin = req.admin!;

  if (!uuidSchema.safeParse(submissionId).success) {
    res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid submission ID format', requestId } });
    return;
  }

  try {
    const result = await getPaymentEvidenceUrl(submissionId, admin.id, requestId);
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof AdminReviewError) {
      res.status(err.statusCode).json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    throw err;
  }
});

// GET /admin/payment-submissions (List submissions with pagination)
adminReviewRouter.get('/payment-submissions', async (req: Request, res: Response) => {
  const status = req.query.status as PaymentStatus | undefined;
  const reservationId = req.query.reservationId as string | undefined;
  const limit = req.query.limit ? Math.min(Math.max(1, parseInt(req.query.limit as string, 10)), 100) : 50;
  const page = req.query.page ? Math.max(1, parseInt(req.query.page as string, 10)) : 1;
  const skip = (page - 1) * limit;

  const submissions = await prisma.paymentSubmission.findMany({
    where: {
      status: status || undefined,
      reservationId: reservationId || undefined,
    },
    include: {
      reservation: {
        include: {
          lottery: { select: { title: true, slug: true } },
          user: { select: { username: true, telegramUserId: true } },
          items: {
            orderBy: { numberValueSnapshot: 'asc' },
            select: { numberValueSnapshot: true },
          },
        },
      },
      reviews: {
        include: {
          reviewer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              username: true,
              role: true,
              adminCredential: { select: { email: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: skip > 0 ? skip : undefined,
  });

  const fallbackReviewerIds = submissions
    .filter((sub) => sub.reviews.length === 0 && sub.reservation.reviewedBy)
    .map((sub) => sub.reservation.reviewedBy);
  const fallbackReviewerMap = await batchLoadReviewersById(fallbackReviewerIds);

  const serialized = submissions.map((sub) => {
    const serializedReviews = sub.reviews.map((r) => {
      const reviewerProfile = r.reviewer ? buildReviewerProfile(r.reviewer) : null;
      return {
        id: r.id,
        reviewerId: r.reviewerId,
        decision: r.decision,
        reason: r.reason,
        comparedWithBankRecord: r.comparedWithBankRecord,
        createdAt: r.createdAt.toISOString(),
        reviewer: reviewerProfile,
      };
    });

    const approvedReview = serializedReviews.find((r) => r.decision === 'APPROVED');
    const latestReview = serializedReviews[0] || null;
    const fallbackReviewer = sub.reservation.reviewedBy
      ? fallbackReviewerMap.get(sub.reservation.reviewedBy) ?? null
      : null;

    const approvedBy = approvedReview?.reviewer
      ? {
          ...approvedReview.reviewer,
          decision: approvedReview.decision,
          reviewedAt: approvedReview.createdAt,
        }
      : sub.status === 'APPROVED' && fallbackReviewer
        ? {
            ...fallbackReviewer,
            decision: 'APPROVED',
            reviewedAt: sub.reservation.reviewedAt
              ? sub.reservation.reviewedAt.toISOString()
              : undefined,
          }
        : null;

    const reviewedBy = latestReview?.reviewer
      ? {
          ...latestReview.reviewer,
          decision: latestReview.decision,
          reviewedAt: latestReview.createdAt,
        }
      : approvedBy;

    return {
      id: sub.id,
      reservationId: sub.reservationId,
      submittedBy: sub.submittedBy,
      originalFilename: sub.originalFilename,
      mimeType: sub.mimeType,
      fileSizeBytes: sub.fileSizeBytes.toString(),
      fileSha256: sub.fileSha256,
      claimedAmountMinor: sub.claimedAmountMinor ? sub.claimedAmountMinor.toString() : null,
      paymentReference: sub.paymentReference,
      status: sub.status,
      createdAt: sub.createdAt.toISOString(),
      approvedBy,
      reviewedBy,
      reservation: {
        id: sub.reservation.id,
        publicReference: sub.reservation.publicReference,
        totalAmountMinor: sub.reservation.totalAmountMinor.toString(),
        ticketCount: sub.reservation.ticketCount,
        ticketNumbers: sub.reservation.items.map((i) => i.numberValueSnapshot),
        status: sub.reservation.status,
        lotteryId: sub.reservation.lotteryId,
        lotteryTitle: sub.reservation.lottery.title,
        customerUsername: sub.reservation.user.username,
        customerTelegramId: sub.reservation.user.telegramUserId.toString(),
      },
      reviews: serializedReviews,
    };
  });

  res.status(200).json(serialized);
});

// GET /admin/reservations (List reservations for admin review & search)
adminReviewRouter.get('/reservations', async (req: Request, res: Response) => {
  const status = req.query.status as ReservationStatus | undefined;
  const lotteryId = req.query.lotteryId as string | undefined;
  const search = ((req.query.search as string) || '').trim();

  const reservations = await prisma.reservation.findMany({
    where: {
      status: status || undefined,
      lotteryId: lotteryId || undefined,
      ...(search
        ? {
          OR: [
            { publicReference: { contains: search, mode: 'insensitive' } },
            { user: { username: { contains: search, mode: 'insensitive' } } },
          ],
        }
        : {}),
    },
    include: {
      items: { orderBy: { numberValueSnapshot: 'asc' } },
      lottery: { select: { title: true, slug: true } },
      user: { select: { username: true, telegramUserId: true } },
      paymentSubmissions: { orderBy: { createdAt: 'desc' } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const reviewerMap = await batchLoadReviewersById(reservations.map((r) => r.reviewedBy));

  const serialized = reservations.map((resItem) => {
    const reviewer = resItem.reviewedBy ? reviewerMap.get(resItem.reviewedBy) ?? null : null;
    return {
      id: resItem.id,
      publicReference: resItem.publicReference,
      status: resItem.status,
      ticketCount: resItem.ticketCount,
      totalAmountMinor: resItem.totalAmountMinor.toString(),
      holdExpiresAt: resItem.holdExpiresAt ? resItem.holdExpiresAt.toISOString() : null,
      submittedAt: resItem.submittedAt ? resItem.submittedAt.toISOString() : null,
      reviewedAt: resItem.reviewedAt ? resItem.reviewedAt.toISOString() : null,
      reviewedByUser: reviewer
        ? {
            ...reviewer,
            reviewedAt: resItem.reviewedAt ? resItem.reviewedAt.toISOString() : undefined,
          }
        : null,
      lottery: resItem.lottery,
      user: {
        username: resItem.user.username,
        telegramUserId: resItem.user.telegramUserId.toString(),
      },
      items: resItem.items.map((i) => ({
        numberValue: i.numberValueSnapshot,
        lotteryNumberId: i.lotteryNumberId,
      })),
      paymentSubmissionsCount: resItem.paymentSubmissions.length,
    };
  });

  res.status(200).json(serialized);
});

// GET /admin/overview (KPI Metrics from database, micro-cached 10s & invalidated on mutations)
adminReviewRouter.get('/overview', async (_req: Request, res: Response) => {
  const overviewCacheKey = CACHE_KEYS.ADMIN_OVERVIEW || 'cache:admin:overview';
  const cached = await cache.get<Record<string, unknown>>(overviewCacheKey).catch(() => null);
  if (cached) {
    res.status(200).json(cached);
    return;
  }

  const [
    activeCampaignsCount,
    confirmedReservations,
    confirmedClaimsCount,
    pendingReviewsCount,
    failedOutboxCount,
    totalCustomersCount,
    recentApprovedRaw,
  ] = await Promise.all([
    prisma.lottery.count({ where: { status: LotteryStatus.OPEN } }),
    prisma.reservation.aggregate({
      where: { status: ReservationStatus.CONFIRMED },
      _sum: { totalAmountMinor: true },
    }),
    prisma.numberClaim.count({
      where: { status: 'ACTIVE', reservation: { status: ReservationStatus.CONFIRMED } },
    }),
    prisma.paymentSubmission.count({
      where: { status: PaymentStatus.SUBMITTED },
    }),
    prisma.outboxEvent.count({
      where: { status: 'FAILED' },
    }),
    prisma.user.count({
      where: { role: UserRole.CUSTOMER },
    }),
    prisma.paymentSubmission.findMany({
      where: { status: PaymentStatus.APPROVED },
      orderBy: { createdAt: 'desc' },
      take: 8,
      include: {
        reservation: {
          include: {
            lottery: { select: { title: true } },
            user: { select: { username: true, firstName: true, telegramUserId: true } },
          },
        },
        reviews: {
          where: { decision: 'APPROVED' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            reviewer: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                username: true,
                role: true,
                adminCredential: { select: { email: true } },
              },
            },
          },
        },
      },
    }),
  ]);

  const approvedList = Array.isArray(recentApprovedRaw) ? recentApprovedRaw : [];
  const fallbackIds = approvedList
    .filter((sub) => (!sub.reviews || sub.reviews.length === 0) && sub.reservation.reviewedBy)
    .map((sub) => sub.reservation.reviewedBy);
  const overviewFallbackMap = await batchLoadReviewersById(fallbackIds);

  const recentApprovedPayments = approvedList.map((sub) => {
    const approvedReview = sub.reviews?.[0];
    const fallbackReviewer = sub.reservation.reviewedBy
      ? overviewFallbackMap.get(sub.reservation.reviewedBy) ?? null
      : null;

    const approvedBy = approvedReview?.reviewer
      ? {
          ...buildReviewerProfile(approvedReview.reviewer),
          decision: approvedReview.decision,
          reviewedAt: approvedReview.createdAt.toISOString(),
        }
      : fallbackReviewer
        ? {
            ...fallbackReviewer,
            decision: 'APPROVED',
            reviewedAt: sub.reservation.reviewedAt
              ? sub.reservation.reviewedAt.toISOString()
              : undefined,
          }
        : null;

    return {
      id: sub.id,
      reservationId: sub.reservationId,
      publicReference: sub.reservation.publicReference,
      lotteryTitle: sub.reservation.lottery.title,
      customerUsername: sub.reservation.user.username,
      customerFirstName: sub.reservation.user.firstName,
      customerTelegramId: sub.reservation.user.telegramUserId.toString(),
      ticketCount: sub.reservation.ticketCount,
      totalAmountMinor: sub.reservation.totalAmountMinor.toString(),
      approvedAt:
        approvedBy?.reviewedAt ||
        sub.reservation.reviewedAt?.toISOString() ||
        sub.createdAt.toISOString(),
      approvedBy,
    };
  });

  const totalRevenueMinor = (confirmedReservations._sum.totalAmountMinor || 0n).toString();
  const payload = {
    activeCampaignsCount,
    totalTicketsSold: confirmedClaimsCount,
    totalRevenueMinor,
    pendingReviewsCount,
    failedOutboxCount,
    totalCustomersCount,
    recentApprovedPayments,
  };

  await cache.set(overviewCacheKey, payload, 10).catch(() => {});
  res.status(200).json(payload);
});

// GET /admin/audit-logs (Immutable Audit Trail with Real User Actor Resolution & History Filters)
adminReviewRouter.get('/audit-logs', async (req: Request, res: Response) => {
  const entityType = req.query.entityType as string | undefined;
  const action = req.query.action as string | undefined;
  const actorUserId = req.query.actorUserId as string | undefined;
  const search = ((req.query.search as string) || '').trim();
  const category = req.query.category as string | undefined;
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);

  // Rolling retention timeframe window (default: 7 days / 1 week)
  const timeframe = (req.query.timeframe as string) || '7d';
  let sinceDate: Date | undefined;
  if (timeframe === '24h') {
    sinceDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
  } else if (timeframe === '3d') {
    sinceDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  } else if (timeframe === '7d' || !timeframe) {
    sinceDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  }

  // Category filter mapping
  let categoryActionFilter: string[] | undefined = undefined;
  if (category === 'SECURITY') {
    categoryActionFilter = [
      'ADMIN_LOGIN_SUCCESS',
      'ADMIN_LOGIN_FAILED',
      'ADMIN_TOTP_SUCCESS',
      'ADMIN_TOTP_FAILED',
      'CUSTOMER_AUTH_TELEGRAM',
      'ADMIN_PASSWORD_CHANGED',
      'AUDIT_RETENTION_PURGE_EXECUTED',
    ];
  } else if (category === 'DRAWS') {
    categoryActionFilter = ['DRAW_COMMITMENT_CREATED', 'DRAW_EXECUTED', 'DRAW_CANCELLED'];
  } else if (category === 'RESERVATIONS') {
    categoryActionFilter = [
      'RESERVATION_CREATED',
      'RESERVATION_EXPIRED',
      'RESERVATION_CANCELLED',
      'HOARDING_FLAG_TRIGGERED',
      'RESERVATION_HELD',
    ];
  } else if (category === 'PAYMENTS') {
    categoryActionFilter = ['PAYMENT_SUBMITTED', 'PAYMENT_APPROVED', 'PAYMENT_REJECTED'];
  } else if (category === 'ADMIN') {
    categoryActionFilter = [
      'ADMIN_USER_CREATED',
      'CUSTOMER_BLOCKED',
      'CUSTOMER_UNBLOCKED',
      'PLATFORM_SETTINGS_UPDATED',
      'LOTTERY_CREATED',
      'LOTTERY_UPDATED',
      'LOTTERY_PUBLISHED',
      'LOTTERY_PAUSED',
      'LOTTERY_RESUMED',
      'LOTTERY_CLOSED',
      'LOTTERY_CANCELLED',
      'AUDIT_RETENTION_PURGE_EXECUTED',
    ];
  }

  const logs = await prisma.auditLog.findMany({
    where: {
      entityType: entityType || undefined,
      actorUserId: category === 'SYSTEM' ? null : actorUserId || undefined,
      ...(sinceDate ? { createdAt: { gte: sinceDate } } : {}),
      ...(categoryActionFilter ? { action: { in: categoryActionFilter } } : {}),
      ...(action && !categoryActionFilter ? { action: { contains: action, mode: 'insensitive' } } : {}),
      ...(search
        ? {
          OR: [
            { action: { contains: search, mode: 'insensitive' } },
            { requestId: { contains: search, mode: 'insensitive' } },
            {
              actor: {
                OR: [
                  { username: { contains: search, mode: 'insensitive' } },
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { adminCredential: { email: { contains: search, mode: 'insensitive' } } },
                ],
              },
            },
          ],
        }
        : {}),
    },
    include: {
      actor: {
        select: {
          id: true,
          username: true,
          firstName: true,
          lastName: true,
          telegramUserId: true,
          role: true,
          adminCredential: { select: { email: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  const serialized = logs.map((log) => ({
    id: log.id,
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId,
    details: log.details,
    requestId: log.requestId,
    createdAt: log.createdAt.toISOString(),
    actor: {
      userId: log.actorUserId,
      username: log.actor?.username || null,
      firstName: log.actor?.firstName || null,
      lastName: log.actor?.lastName || null,
      telegramUserId: log.actor?.telegramUserId ? log.actor.telegramUserId.toString() : null,
      email: log.actor?.adminCredential?.email || null,
      role: log.actor ? log.actor.role : 'SYSTEM',
      isSystem: !log.actorUserId,
    },
  }));

  res.status(200).json(serialized);
});

// POST /admin/audit-logs/purge-expired (Superadmin 1-Week Rolling Retention Purge)
adminReviewRouter.post('/audit-logs/purge-expired', requireRole(UserRole.SUPERADMIN), async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const admin = req.admin!;
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  try {
    const expiredCount = await prisma.auditLog.count({
      where: { createdAt: { lt: sevenDaysAgo } },
    });

    let purgedCount = 0;
    if (expiredCount > 0) {
      const deleteResult = await prisma.auditLog.deleteMany({
        where: { createdAt: { lt: sevenDaysAgo } },
      });
      purgedCount = deleteResult.count;
    }

    // Write an audit log for this retention cleanup operation
    await prisma.auditLog.create({
      data: {
        actorUserId: admin.id,
        action: 'AUDIT_RETENTION_PURGE_EXECUTED',
        entityType: 'AUDIT_LOG',
        entityId: admin.id,
        requestId,
        details: {
          purgedCount,
          retentionWindowDays: 7,
          cutoffTimestamp: sevenDaysAgo.toISOString(),
          executedBy: admin.email,
        },
      },
    });

    const activeCount = await prisma.auditLog.count();

    res.status(200).json({
      success: true,
      purgedCount,
      retentionDays: 7,
      cutoffDate: sevenDaysAgo.toISOString(),
      activeCount,
      message: `Successfully purged ${purgedCount} expired audit logs older than 7 days.`,
    });
  } catch (err: unknown) {
    res.status(500).json({
      error: {
        code: 'PURGE_FAILED',
        message: err instanceof Error ? err.message : 'Failed to purge expired audit logs',
        requestId,
      },
    });
  }
});

// GET /admin/customers (Customers overview & enriched statistics)
adminReviewRouter.get('/customers', async (req: Request, res: Response) => {
  const search = ((req.query.search as string) || '').trim().toLowerCase();
  const statusFilter = (req.query.status as string) || 'ALL';
  const sortBy = (req.query.sortBy as string) || 'createdAt';
  const sortOrder = (req.query.sortOrder as string)?.toLowerCase() === 'asc' ? 'asc' : 'desc';
  const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 1000);

  const isNumeric = /^\d+$/.test(search);

  // Status conditions
  let isBlockedCondition: boolean | undefined = undefined;
  if (statusFilter === 'ACTIVE') isBlockedCondition = false;
  if (statusFilter === 'BLOCKED') isBlockedCondition = true;

  const customers = await prisma.user.findMany({
    where: {
      role: UserRole.CUSTOMER,
      ...(isBlockedCondition !== undefined ? { isBlocked: isBlockedCondition } : {}),
      ...(statusFilter === 'WITH_TICKETS'
        ? { reservations: { some: { status: ReservationStatus.CONFIRMED } } }
        : {}),
      ...(statusFilter === 'WITH_HOLDS'
        ? {
          reservations: {
            some: {
              status: {
                in: [ReservationStatus.AWAITING_PAYMENT, ReservationStatus.PENDING_REVIEW],
              },
            },
          },
        }
        : {}),
      ...(search
        ? {
          OR: [
            { username: { contains: search, mode: 'insensitive' } },
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            ...(isNumeric
              ? [
                {
                  telegramUserId: {
                    equals: BigInt(search),
                  },
                },
              ]
              : []),
          ],
        }
        : {}),
    },
    include: {
      reservations: {
        select: {
          id: true,
          status: true,
          totalAmountMinor: true,
          ticketCount: true,
          createdAt: true,
        },
      },
      _count: {
        select: {
          reservations: true,
          auditLogs: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  const serialized = customers.map((c) => {
    let totalSpent = 0n;
    let confirmedTickets = 0;
    let activeHolds = 0;
    let expiredReservations = 0;
    let lastActiveAt: Date = c.createdAt;

    for (const r of c.reservations) {
      if (r.status === ReservationStatus.CONFIRMED) {
        totalSpent += r.totalAmountMinor;
        confirmedTickets += r.ticketCount;
      } else if (
        r.status === ReservationStatus.AWAITING_PAYMENT ||
        r.status === ReservationStatus.PENDING_REVIEW
      ) {
        activeHolds += 1;
      } else if (
        r.status === ReservationStatus.EXPIRED ||
        r.status === ReservationStatus.CANCELLED ||
        r.status === ReservationStatus.REJECTED
      ) {
        expiredReservations += 1;
      }
      if (r.createdAt > lastActiveAt) {
        lastActiveAt = r.createdAt;
      }
    }

    return {
      id: c.id,
      telegramUserId: c.telegramUserId.toString(),
      username: c.username,
      firstName: c.firstName,
      lastName: c.lastName,
      isBlocked: c.isBlocked,
      totalReservations: c._count.reservations,
      confirmedTickets,
      activeHolds,
      expiredReservations,
      totalSpentMinor: totalSpent.toString(),
      auditLogsCount: c._count.auditLogs,
      lastActiveAt: lastActiveAt.toISOString(),
      createdAt: c.createdAt.toISOString(),
    };
  });

  // Client-requested in-memory sorting
  if (sortBy === 'totalSpent') {
    serialized.sort((a, b) => {
      const diff = BigInt(a.totalSpentMinor) - BigInt(b.totalSpentMinor);
      return sortOrder === 'asc' ? (diff > 0n ? 1 : diff < 0n ? -1 : 0) : diff < 0n ? 1 : diff > 0n ? -1 : 0;
    });
  } else if (sortBy === 'confirmedTickets') {
    serialized.sort((a, b) => (sortOrder === 'asc' ? a.confirmedTickets - b.confirmedTickets : b.confirmedTickets - a.confirmedTickets));
  } else if (sortBy === 'totalReservations') {
    serialized.sort((a, b) => (sortOrder === 'asc' ? a.totalReservations - b.totalReservations : b.totalReservations - a.totalReservations));
  } else if (sortBy === 'activeHolds') {
    serialized.sort((a, b) => (sortOrder === 'asc' ? a.activeHolds - b.activeHolds : b.activeHolds - a.activeHolds));
  }

  res.status(200).json(serialized);
});

// GET /admin/customers/:id (Customer 360 Full Profile)
adminReviewRouter.get('/customers/:id', async (req: Request, res: Response) => {
  const customerId = req.params.id as string;
  const requestId = req.headers['x-request-id'] as string;

  if (!uuidSchema.safeParse(customerId).success) {
    res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid customer ID format', requestId } });
    return;
  }

  const customer = await prisma.user.findFirst({
    where: {
      id: customerId,
      role: UserRole.CUSTOMER,
    },
    include: {
      reservations: {
        include: {
          lottery: {
            select: {
              id: true,
              title: true,
              slug: true,
              ticketPriceMinor: true,
            },
          },
          items: {
            select: {
              numberValueSnapshot: true,
            },
            orderBy: { numberValueSnapshot: 'asc' },
          },
          paymentSubmissions: {
            select: {
              id: true,
              status: true,
              claimedAmountMinor: true,
              paymentReference: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      },
    },
  });

  if (!customer) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Customer not found', requestId } });
    return;
  }

  // Fetch real audit trail history for this customer (actor or target entity)
  const auditLogs = await prisma.auditLog.findMany({
    where: {
      OR: [{ actorUserId: customer.id }, { entityId: customer.id }],
    },
    include: {
      actor: {
        select: {
          id: true,
          username: true,
          firstName: true,
          lastName: true,
          role: true,
          telegramUserId: true,
          adminCredential: { select: { email: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 40,
  });

  // Calculate customer statistics
  let totalSpent = 0n;
  let confirmedTickets = 0;
  let activeHolds = 0;
  let expiredReservations = 0;

  for (const r of customer.reservations) {
    if (r.status === ReservationStatus.CONFIRMED) {
      totalSpent += r.totalAmountMinor;
      confirmedTickets += r.ticketCount;
    } else if (
      r.status === ReservationStatus.AWAITING_PAYMENT ||
      r.status === ReservationStatus.PENDING_REVIEW
    ) {
      activeHolds += 1;
    } else if (
      r.status === ReservationStatus.EXPIRED ||
      r.status === ReservationStatus.CANCELLED ||
      r.status === ReservationStatus.REJECTED
    ) {
      expiredReservations += 1;
    }
  }

  // Customer's winning ticket numbers per lottery
  const confirmedNumbersByLottery = new Map<string, Set<number>>();
  for (const r of customer.reservations) {
    if (r.status === ReservationStatus.CONFIRMED) {
      if (!confirmedNumbersByLottery.has(r.lottery.id)) {
        confirmedNumbersByLottery.set(r.lottery.id, new Set());
      }
      for (const item of r.items) {
        confirmedNumbersByLottery.get(r.lottery.id)!.add(item.numberValueSnapshot);
      }
    }
  }

  const customerLotteryIds = Array.from(confirmedNumbersByLottery.keys());
  const allDraws =
    customerLotteryIds.length > 0
      ? await prisma.draw.findMany({
          where: { lotteryId: { in: customerLotteryIds } },
          include: {
            lottery: { select: { id: true, title: true } },
          },
          orderBy: { createdAt: 'desc' },
        })
      : [];

  const wonDraws = allDraws.filter((d) => {
    const nums = confirmedNumbersByLottery.get(d.lotteryId);
    return nums && nums.has(d.winningNumber);
  });

  res.status(200).json({
    id: customer.id,
    telegramUserId: customer.telegramUserId.toString(),
    username: customer.username,
    firstName: customer.firstName,
    lastName: customer.lastName,
    role: customer.role,
    isBlocked: customer.isBlocked,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
    stats: {
      totalReservations: customer.reservations.length,
      confirmedTickets,
      activeHolds,
      expiredReservations,
      totalSpentMinor: totalSpent.toString(),
      wonDrawsCount: wonDraws.length,
    },
    reservations: customer.reservations.map((r) => ({
      id: r.id,
      publicReference: r.publicReference,
      status: r.status,
      ticketCount: r.ticketCount,
      totalAmountMinor: r.totalAmountMinor.toString(),
      createdAt: r.createdAt.toISOString(),
      holdExpiresAt: r.holdExpiresAt ? r.holdExpiresAt.toISOString() : null,
      submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
      lottery: {
        id: r.lottery.id,
        title: r.lottery.title,
        slug: r.lottery.slug,
        ticketPriceMinor: r.lottery.ticketPriceMinor.toString(),
      },
      items: r.items.map((i) => ({ numberValue: i.numberValueSnapshot })),
      paymentSubmission: r.paymentSubmissions[0]
        ? {
          id: r.paymentSubmissions[0].id,
          status: r.paymentSubmissions[0].status,
          paymentReference: r.paymentSubmissions[0].paymentReference,
          claimedAmountMinor: r.paymentSubmissions[0].claimedAmountMinor
            ? r.paymentSubmissions[0].claimedAmountMinor.toString()
            : null,
          createdAt: r.paymentSubmissions[0].createdAt.toISOString(),
        }
        : null,
    })),
    auditLogs: auditLogs.map((log) => ({
      id: log.id,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      details: log.details,
      requestId: log.requestId,
      createdAt: log.createdAt.toISOString(),
      actor: {
        userId: log.actorUserId,
        username: log.actor?.username || null,
        firstName: log.actor?.firstName || null,
        lastName: log.actor?.lastName || null,
        telegramUserId: log.actor?.telegramUserId ? log.actor.telegramUserId.toString() : null,
        email: log.actor?.adminCredential?.email || null,
        role: log.actor ? log.actor.role : 'SYSTEM',
        isSystem: !log.actorUserId,
      },
    })),
    wonDraws: wonDraws.map((d) => ({
      id: d.id,
      lotteryTitle: d.lottery.title,
      prizeLabel: d.prizeLabel,
      winningNumber: d.winningNumber,
      createdAt: d.createdAt.toISOString(),
    })),
  });
});

// POST /admin/customers/:id/toggle-block (Block or unblock customer account with audit trail)
adminReviewRouter.post('/customers/:id/toggle-block', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const customerId = req.params.id as string;
  const requestId = req.headers['x-request-id'] as string;

  if (!uuidSchema.safeParse(customerId).success) {
    res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid customer ID format', requestId } });
    return;
  }

  const { isBlocked, reason } = req.body;
  if (typeof isBlocked !== 'boolean') {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'isBlocked boolean is required', requestId },
    });
    return;
  }

  const customer = await prisma.user.findFirst({
    where: { id: customerId, role: UserRole.CUSTOMER },
  });

  if (!customer) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Customer not found', requestId } });
    return;
  }

  const updatedCustomer = await prisma.user.update({
    where: { id: customer.id },
    data: { isBlocked },
  });

  const actionName = isBlocked ? 'CUSTOMER_BLOCKED' : 'CUSTOMER_UNBLOCKED';
  const defaultReason = isBlocked
    ? 'Customer account flagged and blocked by operator'
    : 'Customer account access restored by operator';

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: actionName,
      entityType: 'USER',
      entityId: customer.id,
      details: {
        reason: reason || defaultReason,
        customerUsername: customer.username,
        customerTelegramId: customer.telegramUserId.toString(),
        customerFirstName: customer.firstName,
        performedByRole: currentAdmin.role,
      },
      requestId,
    },
  });

  emitAdminCustomersUpdated({
    userId: updatedCustomer.id,
    source: 'status',
    isNew: false,
  });

  res.status(200).json({
    success: true,
    isBlocked: updatedCustomer.isBlocked,
    customerId: updatedCustomer.id,
    message: isBlocked ? 'Customer account successfully blocked' : 'Customer account successfully unblocked',
  });
});

// GET /admin/users (Admins & Operators)
adminReviewRouter.get('/users', async (_req: Request, res: Response) => {
  const reservedEmail = getReservedSuperadminEmail();
  const admins = await prisma.user.findMany({
    where: {
      AND: [
        {
          OR: [
            { role: { in: [UserRole.SUPERADMIN, UserRole.ADMIN] } },
            { adminCredential: { isNot: null } },
          ],
        },
        {
          OR: [
            { adminCredential: { is: null } },
            { adminCredential: { is: { email: { not: reservedEmail, mode: 'insensitive' } } } },
          ],
        },
      ],
    },
    include: {
      adminCredential: {
        select: {
          email: true,
          failedAttempts: true,
          lockedUntil: true,
          mustChangePassword: true,
          totpSecretEncrypted: true,
          passwordUpdatedAt: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  const serialized = admins
    .filter((a) => (a.adminCredential?.email || '').toLowerCase() !== reservedEmail)
    .map((a) => {
    const isDeactivated = Boolean(
      a.adminCredential?.lockedUntil &&
      a.adminCredential.lockedUntil.getFullYear() >= 9000
    );
    const heldRole = isDeactivated && a.adminCredential?.totpSecretEncrypted?.startsWith('DEACTIVATED:')
      ? (a.adminCredential.totpSecretEncrypted.replace('DEACTIVATED:', '') as 'SUPERADMIN' | 'ADMIN')
      : null;

    return {
      id: a.id,
      role: isDeactivated ? (heldRole || 'ADMIN') : a.role,
      actualRole: a.role,
      isDeactivated,
      heldRole,
      telegramUserId: a.telegramUserId ? a.telegramUserId.toString() : null,
      username: a.username,
      firstName: a.firstName,
      lastName: a.lastName,
      isBlocked: a.isBlocked,
      email: a.adminCredential?.email || null,
      lockedUntil: isDeactivated ? null : (a.adminCredential?.lockedUntil ? a.adminCredential.lockedUntil.toISOString() : null),
      failedAttempts: a.adminCredential?.failedAttempts ?? 0,
      mustChangePassword: a.adminCredential?.mustChangePassword ?? false,
      passwordUpdatedAt: a.adminCredential?.passwordUpdatedAt
        ? a.adminCredential.passwordUpdatedAt.toISOString()
        : null,
      createdAt: a.createdAt.toISOString(),
    };
  });

  res.status(200).json(serialized);
});

// POST /admin/users (Create Admin/Operator - SUPERADMIN only)
adminReviewRouter.post('/users', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const requestId = req.headers['x-request-id'] as string;

  if (currentAdmin.role !== UserRole.SUPERADMIN) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only SUPERADMIN can create administrative users', requestId },
    });
    return;
  }

  const {
    email,
    password,
    role,
    firstName,
    lastName,
    username,
    telegramUserId,
    telegramIdentifier,
  } = req.body;

  if (!email || !password || !role) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Email, password, and role are required', requestId },
    });
    return;
  }

  // Allowed roles for administrative creation: ADMIN and SUPERADMIN
  const allowedRoles = [UserRole.ADMIN, UserRole.SUPERADMIN, 'ADMIN', 'SUPERADMIN'];
  if (!allowedRoles.includes(role)) {
    res.status(400).json({
      error: {
        code: 'INVALID_ROLE',
        message: 'Invalid role. Only ADMIN or SUPERADMIN accounts can be created.',
        requestId,
      },
    });
    return;
  }

  const trimmedFirstName = typeof firstName === 'string' ? firstName.trim() : '';
  const trimmedLastName = typeof lastName === 'string' ? lastName.trim() : '';
  if (!trimmedFirstName || !trimmedLastName) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'First name and last name are required',
        requestId,
      },
    });
    return;
  }

  if (String(password).length < 8) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Password must be at least 8 characters long', requestId },
    });
    return;
  }

  const targetRole =
    role === 'SUPERADMIN' || role === UserRole.SUPERADMIN
      ? UserRole.SUPERADMIN
      : UserRole.ADMIN;

  const normalizedEmail = String(email).toLowerCase().trim();
  const rawIdentifier = String(telegramIdentifier || telegramUserId || '').trim();
  const explicitUsername = typeof username === 'string' ? username.replace(/^@+/, '').trim() : '';

  let parsedTgId: bigint | null = null;
  let cleanUsername: string | null = explicitUsername || null;

  if (rawIdentifier) {
    if (/^\d+$/.test(rawIdentifier)) {
      parsedTgId = BigInt(rawIdentifier);
    } else {
      const stripped = rawIdentifier.replace(/^@+/, '').trim();
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(stripped)) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Enter a valid numeric Telegram ID (e.g. 6488956493) or Telegram @username (3-32 letters/numbers/underscores).',
            requestId,
          },
        });
        return;
      }
      cleanUsername = stripped;
    }
  } else if (cleanUsername && !/^[a-zA-Z0-9_]{3,32}$/.test(cleanUsername)) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Enter a valid Telegram @username (3-32 letters/numbers/underscores).',
        requestId,
      },
    });
    return;
  }

  // Run credential/user lookups and crypto generation concurrently for snappy response
  const [existingEmailCred, existingUserMatch, passwordHash] = await Promise.all([
    prisma.adminCredential.findUnique({ where: { email: normalizedEmail } }),
    parsedTgId !== null
      ? prisma.user.findUnique({
          where: { telegramUserId: parsedTgId },
          include: { adminCredential: true },
        })
      : cleanUsername
        ? prisma.user.findFirst({
            where: { username: { equals: cleanUsername, mode: 'insensitive' } },
            orderBy: { telegramUserId: 'asc' },
            include: { adminCredential: true },
          })
        : Promise.resolve(null),
    hashPassword(String(password)),
  ]);

  if (existingEmailCred) {
    res.status(409).json({
      error: { code: 'EMAIL_EXISTS', message: 'An admin with this email already exists', requestId },
    });
    return;
  }

  if (existingUserMatch?.adminCredential) {
    const conflictDesc =
      parsedTgId !== null
        ? `Telegram ID ${parsedTgId.toString()}`
        : `Telegram @${cleanUsername}`;
    const isReservedConflict =
      existingUserMatch.adminCredential.email.toLowerCase() === getReservedSuperadminEmail();
    res.status(409).json({
      error: {
        code: parsedTgId !== null ? 'TELEGRAM_ID_EXISTS' : 'USERNAME_EXISTS',
        message: isReservedConflict
          ? `${conflictDesc} is unavailable for linking`
          : `${conflictDesc} is already linked to an administrator account (${existingUserMatch.adminCredential.email})`,
        requestId,
      },
    });
    return;
  }

  // Resolve target Telegram ID: real ID if provided/matched, else >= 990000000000000n synthetic key
  // so authenticateTelegramCustomer links automatically by @username when the operator opens the Mini App.
  const targetTgId =
    parsedTgId !== null
      ? parsedTgId
      : existingUserMatch
        ? existingUserMatch.telegramUserId
        : cleanUsername
          ? 990000000000000n + BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000))
          : BigInt(Math.floor(100000000 + Math.random() * 900000000));

  const totpSecret = generateSecret();
  const totpSecretEncrypted = encryptTotpSecret(totpSecret);

  const createdUser = await prisma.$transaction(async (tx) => {
    let userRecord;
    if (existingUserMatch) {
      await tx.adminCredential.create({
        data: {
          userId: existingUserMatch.id,
          email: normalizedEmail,
          passwordHash,
          totpSecretEncrypted,
          mustChangePassword: true,
        },
      });

      userRecord = await tx.user.update({
        where: { id: existingUserMatch.id },
        data: {
          role: targetRole,
          firstName: trimmedFirstName,
          lastName: trimmedLastName,
          username: cleanUsername || existingUserMatch.username,
        },
        include: { adminCredential: true },
      });
    } else {
      userRecord = await tx.user.create({
        data: {
          telegramUserId: targetTgId,
          username: cleanUsername || normalizedEmail.split('@')[0],
          firstName: trimmedFirstName,
          lastName: trimmedLastName,
          role: targetRole,
          adminCredential: {
            create: {
              email: normalizedEmail,
              passwordHash,
              totpSecretEncrypted,
              mustChangePassword: true,
            },
          },
        },
        include: { adminCredential: true },
      });
    }

    await tx.auditLog.create({
      data: {
        actorUserId: currentAdmin.id,
        action: 'ADMIN_USER_CREATED',
        entityType: 'USER',
        entityId: userRecord.id,
        details: {
          email: normalizedEmail,
          firstName: trimmedFirstName,
          lastName: trimmedLastName,
          telegramUserId: targetTgId.toString(),
          username: userRecord.username,
          role: targetRole,
          mustChangePassword: true,
        },
        requestId,
      },
    });

    return userRecord;
  });

  // Immediately clear cached customer profile so newly elevated privileges take effect right away
  void cache.del(CACHE_KEYS.USER_PROFILE(createdUser.id));

  res.status(201).json({
    id: createdUser.id,
    email: normalizedEmail,
    firstName: createdUser.firstName || trimmedFirstName,
    lastName: createdUser.lastName || trimmedLastName,
    telegramUserId: targetTgId.toString(),
    username: createdUser.username || undefined,
    role: createdUser.role,
    totpSecret,
    mustChangePassword: true,
  });
});

const DEACTIVATED_SENTINEL_CUTOFF = new Date('9000-01-01T00:00:00.000Z');

async function resolveManageableAdminTarget(
  req: Request,
  res: Response,
  options: { actionVerb: string; enforceAtLeastOneSuperadmin?: boolean },
) {
  const currentAdmin = req.admin!;
  const targetId = req.params.id as string;
  const requestId = req.headers['x-request-id'] as string;

  if (currentAdmin.role !== UserRole.SUPERADMIN) {
    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        message: `Only SUPERADMIN can ${options.actionVerb} administrative accounts`,
        requestId,
      },
    });
    return null;
  }

  if (targetId === currentAdmin.id) {
    res.status(400).json({
      error: {
        code: 'BAD_REQUEST',
        message: `Cannot ${options.actionVerb} your own active account`,
        requestId,
      },
    });
    return null;
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: targetId },
    include: { adminCredential: true },
  });

  const reservedEmail = getReservedSuperadminEmail();
  const isReservedTarget =
    (targetUser?.adminCredential?.email || '').toLowerCase() === reservedEmail;

  if (!targetUser || !targetUser.adminCredential || isReservedTarget) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Administrator account not found', requestId },
    });
    return null;
  }

  const isTargetDeactivated = Boolean(
    targetUser.adminCredential.lockedUntil &&
      targetUser.adminCredential.lockedUntil.getFullYear() >= 9000,
  );
  const isTargetActiveSuperadmin =
    targetUser.role === UserRole.SUPERADMIN && !isTargetDeactivated;

  if (options.enforceAtLeastOneSuperadmin && isTargetActiveSuperadmin) {
    const remainingActiveSuperadmins = await prisma.user.count({
      where: {
        id: { not: targetId },
        role: UserRole.SUPERADMIN,
        adminCredential: {
          is: {
            email: { not: reservedEmail, mode: 'insensitive' },
            OR: [
              { lockedUntil: null },
              { lockedUntil: { lt: DEACTIVATED_SENTINEL_CUTOFF } },
            ],
          },
        },
      },
    });

    if (remainingActiveSuperadmins < 1) {
      res.status(409).json({
        error: {
          code: 'LAST_SUPERADMIN',
          message: `Cannot ${options.actionVerb} the last remaining superadmin. At least one active superadmin must remain.`,
          requestId,
        },
      });
      return null;
    }
  }

  return { currentAdmin, targetId, targetUser, requestId, isTargetDeactivated };
}

// POST /admin/users/:id/deactivate (Revoke Role & Deactivate Console - SUPERADMIN only)
adminReviewRouter.post('/users/:id/deactivate', async (req: Request, res: Response) => {
  const ctx = await resolveManageableAdminTarget(req, res, {
    actionVerb: 'deactivate',
    enforceAtLeastOneSuperadmin: true,
  });
  if (!ctx) return;

  const { currentAdmin, targetId, targetUser, requestId } = ctx;

  // Preserve their assigned role for resumption
  const heldRole = targetUser.role !== UserRole.CUSTOMER
    ? targetUser.role
    : (targetUser.adminCredential?.totpSecretEncrypted?.startsWith('DEACTIVATED:')
      ? (targetUser.adminCredential.totpSecretEncrypted.replace('DEACTIVATED:', '') as UserRole)
      : UserRole.ADMIN);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: targetId },
      data: { role: UserRole.CUSTOMER },
    }),
    prisma.adminCredential.update({
      where: { userId: targetId },
      data: {
        lockedUntil: new Date('9999-12-31T23:59:59.999Z'),
        totpSecretEncrypted: `DEACTIVATED:${heldRole}`,
      },
    }),
  ]);

  void cache.del(CACHE_KEYS.USER_PROFILE(targetId));

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'ADMIN_ROLE_DEACTIVATED',
      entityType: 'USER',
      entityId: targetId,
      details: {
        email: targetUser.adminCredential?.email,
        heldRole,
        reason: 'Revoked administrative role and deactivated console access',
      },
      requestId,
    },
  });

  res.status(200).json({
    success: true,
    message: `Account deactivated. Role revoked; user is now treated as a normal customer.`,
    isDeactivated: true,
    heldRole,
  });
});

// POST /admin/users/:id/resume (Resume Role & Reactivate Console - SUPERADMIN only)
adminReviewRouter.post('/users/:id/resume', async (req: Request, res: Response) => {
  const ctx = await resolveManageableAdminTarget(req, res, { actionVerb: 'resume' });
  if (!ctx) return;

  const { currentAdmin, targetId, targetUser, requestId } = ctx;

  // Restore their preserved role
  let restoredRole: UserRole = UserRole.ADMIN;
  if (targetUser.adminCredential?.totpSecretEncrypted?.startsWith('DEACTIVATED:')) {
    const rawRole = targetUser.adminCredential.totpSecretEncrypted.replace('DEACTIVATED:', '');
    if (rawRole === 'SUPERADMIN' || rawRole === UserRole.SUPERADMIN) {
      restoredRole = UserRole.SUPERADMIN;
    }
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: targetId },
      data: { role: restoredRole },
    }),
    prisma.adminCredential.update({
      where: { userId: targetId },
      data: {
        lockedUntil: null,
        failedAttempts: 0,
        totpSecretEncrypted: null,
      },
    }),
  ]);

  void cache.del(CACHE_KEYS.USER_PROFILE(targetId));

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'ADMIN_ROLE_RESUMED',
      entityType: 'USER',
      entityId: targetId,
      details: {
        email: targetUser.adminCredential?.email,
        restoredRole,
      },
      requestId,
    },
  });

  res.status(200).json({
    success: true,
    message: `Account resumed. Role restored as ${restoredRole}.`,
    isDeactivated: false,
    role: restoredRole,
  });
});

// DELETE /admin/users/:id (Remove admin/superadmin credentials and revoke role until 1 superadmin remains - SUPERADMIN only)
adminReviewRouter.delete('/users/:id', async (req: Request, res: Response) => {
  const ctx = await resolveManageableAdminTarget(req, res, {
    actionVerb: 'remove',
    enforceAtLeastOneSuperadmin: true,
  });
  if (!ctx) return;

  const { currentAdmin, targetId, targetUser, requestId } = ctx;
  const deletedEmail =
    targetUser.adminCredential?.email || targetUser.username || targetUser.id;
  const previousRole = targetUser.role;

  await prisma.$transaction(async (tx) => {
    await tx.adminCredential.deleteMany({
      where: { userId: targetId },
    });

    await tx.user.update({
      where: { id: targetId },
      data: { role: UserRole.CUSTOMER },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: currentAdmin.id,
        action: 'ADMIN_USER_DELETED',
        entityType: 'USER',
        entityId: targetId,
        details: {
          deletedEmail,
          deletedUserId: targetId,
          previousRole,
        },
        requestId,
      },
    });
  });

  void cache.del(CACHE_KEYS.USER_PROFILE(targetId));

  res.status(200).json({
    success: true,
    message: `Administrator account (${deletedEmail}) has been permanently removed.`,
  });
});

// POST /admin/users/:id/reset-lockout (Unlock admin account & reset failed attempts - SUPERADMIN only)
adminReviewRouter.post('/users/:id/reset-lockout', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const targetId = req.params.id as string;
  const requestId = req.headers['x-request-id'] as string;

  if (currentAdmin.role !== UserRole.SUPERADMIN) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only SUPERADMIN can unlock accounts', requestId },
    });
    return;
  }

  const credential = await prisma.adminCredential.findUnique({
    where: { userId: targetId },
  });

  if (!credential || credential.email.toLowerCase() === getReservedSuperadminEmail()) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Administrator credentials not found', requestId },
    });
    return;
  }

  // If account is deactivated (lockedUntil year >= 9000), inform operator to use resume
  if (credential.lockedUntil && credential.lockedUntil.getFullYear() >= 9000) {
    res.status(400).json({
      error: { code: 'ACCOUNT_DEACTIVATED', message: 'Account is deactivated. Please click "Resume" to restore access.', requestId },
    });
    return;
  }

  await prisma.adminCredential.update({
    where: { userId: targetId },
    data: {
      failedAttempts: 0,
      lockedUntil: null,
    },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'ADMIN_LOCKOUT_RESET',
      entityType: 'USER',
      entityId: targetId,
      details: { email: credential.email },
      requestId,
    },
  });

  res.status(200).json({
    success: true,
    message: 'Account unlocked and failed attempts reset to 0.',
  });
});

// POST /admin/users/:id/reset-password (Set temporary password for admin - SUPERADMIN only)
adminReviewRouter.post('/users/:id/reset-password', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const targetId = req.params.id as string;
  const requestId = req.headers['x-request-id'] as string;
  const { password } = req.body || {};

  if (currentAdmin.role !== UserRole.SUPERADMIN) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only SUPERADMIN can reset operator passwords', requestId },
    });
    return;
  }

  if (!password || typeof password !== 'string' || password.length < 8) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Password must be at least 8 characters long', requestId },
    });
    return;
  }

  const credential = await prisma.adminCredential.findUnique({
    where: { userId: targetId },
  });

  if (!credential || credential.email.toLowerCase() === getReservedSuperadminEmail()) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Administrator credentials not found', requestId },
    });
    return;
  }

  const newHash = await hashPassword(password);
  const isDeactivated = Boolean(credential.lockedUntil && credential.lockedUntil.getFullYear() >= 9000);

  await prisma.adminCredential.update({
    where: { userId: targetId },
    data: {
      passwordHash: newHash,
      mustChangePassword: true,
      failedAttempts: 0,
      lockedUntil: isDeactivated ? credential.lockedUntil : null,
      passwordUpdatedAt: new Date(),
    },
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'ADMIN_PASSWORD_RESET_BY_SUPERADMIN',
      entityType: 'USER',
      entityId: targetId,
      details: { email: credential.email },
      requestId,
    },
  });

  res.status(200).json({
    success: true,
    message: `Password reset successfully for ${credential.email}. Operator must change password upon next login.`,
  });
});

// GET /admin/lotteries/:id/inventory (Inspect Campaign Numbers)
adminReviewRouter.get('/lotteries/:id/inventory', async (req: Request, res: Response) => {
  const lotteryId = req.params.id as string;
  const status = req.query.status as NumberStatus | undefined;
  const search = req.query.search ? Number(req.query.search) : undefined;
  const limit = Math.min(Math.max(1, Number(req.query.limit) || 10000), 10000);

  const numbers = await prisma.lotteryNumber.findMany({
    where: {
      lotteryId,
      status: status || undefined,
      numberValue: search !== undefined && !isNaN(search) ? search : undefined,
    },
    include: {
      claims: {
        where: { status: 'ACTIVE' },
        include: {
          reservation: {
            select: {
              publicReference: true,
              status: true,
              reviewedBy: true,
              reviewedAt: true,
              user: { select: { username: true, firstName: true, telegramUserId: true } },
              paymentSubmissions: {
                select: {
                  paymentReference: true,
                  reviews: {
                    where: { decision: 'APPROVED' },
                    orderBy: { createdAt: 'desc' },
                    take: 1,
                    select: { reviewerId: true, createdAt: true },
                  },
                },
                orderBy: { createdAt: 'desc' },
                take: 1,
              },
            },
          },
        },
        take: 1,
      },
    },
    orderBy: { numberValue: 'asc' },
    take: limit,
  });

  const resolveInventoryReviewerId = (
    reservation?: {
      reviewedBy?: string | null;
      paymentSubmissions?: Array<{ reviews?: Array<{ reviewerId?: string | null }> }>;
    } | null,
  ) =>
    reservation?.reviewedBy ||
    reservation?.paymentSubmissions?.[0]?.reviews?.[0]?.reviewerId ||
    null;

  const inventoryReviewerMap = await batchLoadReviewersById(
    numbers.map((n) => resolveInventoryReviewerId(n.claims[0]?.reservation)),
  );

  const serialized = numbers.map((n) => {
    const activeClaim = n.claims[0];
    const latestSubmission = activeClaim?.reservation.paymentSubmissions?.[0];
    const payRef = latestSubmission?.paymentReference || '';
    const phoneMatch = payRef.match(/Phone:\s*([^•]+)/i);
    const resolvedReviewerId = resolveInventoryReviewerId(activeClaim?.reservation);
    const resolvedReviewedAt =
      activeClaim?.reservation.reviewedAt || latestSubmission?.reviews?.[0]?.createdAt || null;
    const approver = resolvedReviewerId
      ? inventoryReviewerMap.get(resolvedReviewerId) ?? null
      : null;
    return {
      id: n.id,
      numberValue: n.numberValue,
      status: n.status,
      activeClaim: activeClaim
        ? {
          reservationReference: activeClaim.reservation.publicReference,
          reservationStatus: activeClaim.reservation.status,
          customerUsername: activeClaim.reservation.user.username,
          customerFirstName: activeClaim.reservation.user.firstName,
          customerPhone: phoneMatch?.[1]?.trim() || null,
          customerTelegramId: activeClaim.reservation.user.telegramUserId.toString(),
          heldUntil: activeClaim.expiresAt ? activeClaim.expiresAt.toISOString() : null,
          reviewedAt: resolvedReviewedAt ? new Date(resolvedReviewedAt).toISOString() : null,
          approvedBy: approver
            ? {
                ...approver,
                reviewedAt: resolvedReviewedAt
                  ? new Date(resolvedReviewedAt).toISOString()
                  : undefined,
              }
            : null,
        }
        : null,
    };
  });

  res.status(200).json(serialized);
});

import {
  PlatformSettingsState,
  getPlatformTelegramChannelId,
  updatePlatformSettingsState,
  ensurePlatformSettingsLoaded,
  refreshPlatformSettingsFromStore,
  normalizeTelegramChannelTarget,
} from '../platform/settings.js';

export type { PlatformSettingsState };
export { getPlatformTelegramChannelId };

const EXPECTED_MODERATION_UPDATES = [
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'callback_query',
  'chat_member',
  'my_chat_member',
];

// GET /admin/settings
adminReviewRouter.get('/settings', async (_req: Request, res: Response) => {
  const loaded = await refreshPlatformSettingsFromStore();
  res.status(200).json(loaded);
});

// PATCH /admin/settings (SUPERADMIN only)
adminReviewRouter.patch('/settings', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const requestId = req.headers['x-request-id'] as string;

  if (currentAdmin.role !== UserRole.SUPERADMIN) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only SUPERADMIN can update system settings', requestId },
    });
    return;
  }

  await refreshPlatformSettingsFromStore();
  const updatedSettings = updatePlatformSettingsState(req.body);
  const explicitChannelUpdate = Boolean(req.body?.explicitChannelUpdate);

  await cache.set(CACHE_KEYS.PLATFORM_SETTINGS, JSON.stringify(updatedSettings), 60);

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'PLATFORM_SETTINGS_UPDATED',
      entityType: 'SETTINGS',
      entityId: currentAdmin.id,
      details: JSON.parse(
        JSON.stringify({
          ...updatedSettings,
          ...(explicitChannelUpdate ? { explicitChannelUpdate: true } : {}),
        }),
      ),
      requestId,
    },
  });

  emitPublicConfigUpdated({
    customerSupportTelegram: updatedSettings.customerSupportTelegram,
    telegramChannelId: updatedSettings.telegramChannelId,
  });

  res.status(200).json(updatedSettings);
});

// GET /admin/settings/moderation-diagnostics
adminReviewRouter.get('/settings/moderation-diagnostics', async (req: Request, res: Response) => {
  const loadedSettings = await ensurePlatformSettingsLoaded();
  const refreshWebhook = req.query.sync === 'true';

  if (refreshWebhook) {
    await ensureTelegramWebhookAllowedUpdates().catch(() => { });
  }

  let webhookStatus: {
    urlPresent: boolean;
    allowedUpdates: string[];
    missingUpdates: string[];
    error?: string;
  } = {
    urlPresent: false,
    allowedUpdates: [],
    missingUpdates: [...EXPECTED_MODERATION_UPDATES],
  };

  let menuButtonUrl: string | null = null;
  let menuButtonType = 'unknown';

  try {
    const client = getTelegramClient();
    if (client.getWebhookInfo) {
      const info = await client.getWebhookInfo();
      const allowedUpdates = Array.isArray(info?.allowed_updates) ? info.allowed_updates : [];
      webhookStatus = {
        urlPresent: Boolean(info?.url),
        allowedUpdates,
        missingUpdates: EXPECTED_MODERATION_UPDATES.filter((u) => !allowedUpdates.includes(u)),
      };
    } else {
      webhookStatus.error = 'getWebhookInfo unsupported by active Telegram client';
    }
    if (client.getChatMenuButton) {
      const btn = await client.getChatMenuButton().catch(() => null);
      if (btn) {
        menuButtonType = btn.type;
        menuButtonUrl = btn.web_app?.url || null;
      }
    }
  } catch (err: unknown) {
    webhookStatus.error = err instanceof Error ? err.message : 'Failed to fetch webhook info';
  }

  res.status(200).json({
    settings: {
      autoDeleteJoinLeave: loadedSettings.autoDeleteJoinLeave !== false,
      autoDeleteLinks: loadedSettings.autoDeleteLinks !== false,
      telegramChannelId: loadedSettings.telegramChannelId || '',
      miniAppUrl: getCleanMiniAppUrl(),
      menuButtonType,
      menuButtonUrl,
    },
    webhook: webhookStatus,
    recentEvents: getTelegramModerationDiagnostics(),
  });
});

// POST /admin/settings/test-telegram-channel (Verify Telegram Channel / Group Wiring)
adminReviewRouter.post('/settings/test-telegram-channel', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  await ensurePlatformSettingsLoaded();
  const rawChannel = ((req.body?.channelId as string) || getPlatformTelegramChannelId() || '').trim();
  const { target: targetChannel, isInviteLink } = normalizeTelegramChannelTarget(rawChannel);

  if (!targetChannel) {
    res.status(400).json({
      ok: false,
      error: 'Please enter a Telegram Group/Channel username (e.g. @MyGroup) or ID (-100...) first.',
      requestId,
    });
    return;
  }

  if (isInviteLink) {
    res.status(200).json({
      ok: false,
      error: 'Invite links (t.me/+...) cannot be used by the Telegram Bot API. Enter the @username or numeric group ID (-100...).',
      requestId,
    });
    return;
  }

  const client = getTelegramClient();

  try {
    // 1. Check bot token
    const bot = await client.getMe();

    // 2. Resolve channel info
    const chat = await client.getChat(targetChannel);

    // 3. Check membership & admin status
    let memberStatus = 'unknown';
    let canPost = false;
    let canEdit = false;

    try {
      const member = await client.getChatMember(targetChannel, bot.id);
      memberStatus = member.status;
      const isGroupChat = chat.type === 'group' || chat.type === 'supergroup';
      canPost =
        member.status === 'creator' ||
        (member.status === 'administrator' &&
          (isGroupChat
            ? (member as { can_send_messages?: boolean }).can_send_messages !== false
            : member.can_post_messages !== false));
      canEdit =
        member.status === 'creator' ||
        (member.status === 'administrator' &&
          (isGroupChat ? true : member.can_edit_messages !== false));
    } catch {
      // Failed to get specific member info, bot might not have permissions to query members
    }

    const isBotAdmin = memberStatus === 'administrator' || memberStatus === 'creator';

    if (!isBotAdmin) {
      res.status(200).json({
        ok: false,
        botUsername: bot.username || bot.first_name,
        channelTitle: chat.title || targetChannel,
        channelUsername: chat.username || null,
        channelId: String(chat.id),
        chatType: chat.type,
        memberStatus,
        canPost,
        error: `Bot @${bot.username || bot.first_name} is in the group/channel but is NOT an Administrator. Please promote the bot to Administrator with "Post Messages" permission in Telegram settings.`,
        requestId,
      });
      return;
    }

    // Persist verified group/channel automatically for SUPERADMIN so Sync Channel & autoposting use it right away
    let autoSaved = false;
    if (req.admin?.role === UserRole.SUPERADMIN && canPost) {
      try {
        const persistedTarget = chat.username ? `@${chat.username}` : targetChannel;
        const savedState = updatePlatformSettingsState({
          telegramChannelId: persistedTarget,
          explicitChannelUpdate: true,
        });
        await cache.set(CACHE_KEYS.PLATFORM_SETTINGS, JSON.stringify(savedState), 60);
        await prisma.auditLog.create({
          data: {
            actorUserId: req.admin.id,
            action: 'PLATFORM_SETTINGS_UPDATED',
            entityType: 'SETTINGS',
            entityId: req.admin.id,
            details: JSON.parse(JSON.stringify({ ...savedState, explicitChannelUpdate: true })),
            requestId,
          },
        });
        autoSaved = true;
      } catch {
        // Non-fatal if DB persistence fails during read-only checks
      }
    }

    res.status(200).json({
      ok: true,
      saved: autoSaved,
      botUsername: bot.username || bot.first_name,
      channelTitle: chat.title || targetChannel,
      channelUsername: chat.username || null,
      channelId: String(chat.id),
      chatType: chat.type,
      memberStatus,
      canPost,
      canEdit,
      message: `Verified & Saved! Bot @${bot.username || bot.first_name} is an Administrator in "${chat.title || targetChannel}". Sync & autoposting are ready!`,
      requestId,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    let friendlyError = errorMsg;
    if (errorMsg.includes('chat not found')) {
      friendlyError = `Channel "${targetChannel}" was not found. If it is private, add the bot to the channel first. If public, make sure the @username is spelled correctly.`;
    } else if (errorMsg.includes('bot is not a member') || errorMsg.includes('Forbidden')) {
      friendlyError = `The bot is not yet added to channel "${targetChannel}". Open Telegram, go to Channel Settings > Administrators, and add your bot.`;
    } else if (errorMsg.includes('Unauthorized') || errorMsg.includes('401')) {
      friendlyError = `Telegram Bot Token is invalid or unauthorized. Please verify TELEGRAM_BOT_TOKEN in .env.`;
    }

    res.status(200).json({
      ok: false,
      error: friendlyError,
      requestId,
    });
  }
});

// POST /admin/payment-submissions/purge-campaign
adminReviewRouter.post('/payment-submissions/purge-campaign', async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const requestId = req.headers['x-request-id'] as string;
  const { lotteryId, mode = 'ALL' } = req.body || {};

  if (!lotteryId || typeof lotteryId !== 'string') {
    res.status(400).json({
      error: { code: 'INVALID_PAYLOAD', message: 'lotteryId is required', requestId },
    });
    return;
  }

  const lottery = await prisma.lottery.findUnique({
    where: { id: lotteryId },
    select: { id: true, title: true, status: true },
  });

  if (!lottery) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Campaign not found', requestId },
    });
    return;
  }

  try {
    const isPendingOnly = mode === 'PENDING_ONLY';

    // 1. Find target reservations
    const reservations = await prisma.reservation.findMany({
      where: {
        lotteryId,
        ...(isPendingOnly
          ? { status: { in: [ReservationStatus.AWAITING_PAYMENT, ReservationStatus.PENDING_REVIEW] } }
          : {}),
      },
      select: {
        id: true,
        items: { select: { lotteryNumberId: true } },
      },
    });

    const resIds = reservations.map((r) => r.id);

    // 2. Find target payment submissions
    const submissions = await prisma.paymentSubmission.findMany({
      where: {
        reservationId: { in: resIds },
        ...(isPendingOnly ? { status: PaymentStatus.SUBMITTED } : {}),
      },
      select: { id: true },
    });
    const subIds = submissions.map((s) => s.id);

    // 3. Delete reviews and submissions
    if (subIds.length > 0) {
      await prisma.paymentReview.deleteMany({
        where: { paymentSubmissionId: { in: subIds } },
      });
      await prisma.paymentSubmission.deleteMany({
        where: { id: { in: subIds } },
      });
    }

    // 4. Delete claims, refunds, items, and reservations
    if (resIds.length > 0) {
      await prisma.refund.deleteMany({
        where: { reservationId: { in: resIds } },
      }).catch(() => { });

      await prisma.numberClaim.deleteMany({
        where: { reservationId: { in: resIds } },
      });

      await prisma.reservationItem.deleteMany({
        where: { reservationId: { in: resIds } },
      });

      await prisma.reservation.deleteMany({
        where: { id: { in: resIds } },
      });
    }

    // 5. Free up lottery numbers
    if (isPendingOnly) {
      const affectedNumberIds = reservations.flatMap((r) => r.items.map((it) => it.lotteryNumberId));
      if (affectedNumberIds.length > 0) {
        await prisma.lotteryNumber.updateMany({
          where: {
            id: { in: affectedNumberIds },
            status: { in: [NumberStatus.HELD, NumberStatus.PENDING_REVIEW] },
          },
          data: { status: NumberStatus.AVAILABLE },
        });
      }
    } else {
      // Full reset of all numbers back to AVAILABLE
      await prisma.lotteryNumber.updateMany({
        where: { lotteryId },
        data: { status: NumberStatus.AVAILABLE },
      });
    }

    // 6. Invalidate caches
    await clearSummaryCache(lotteryId);
    await cache.del(CACHE_KEYS.LOTTERY(lotteryId));
    await cache.del(CACHE_KEYS.NUMBERS_SUMMARY(lotteryId));
    await cache.del(CACHE_KEYS.ALL_LOTTERIES);
    await cache.del(CACHE_KEYS.OPEN_LOTTERIES);

    // 7. Audit log
    await prisma.auditLog.create({
      data: {
        actorUserId: currentAdmin.id,
        action: 'CAMPAIGN_PAYMENTS_PURGED',
        entityType: 'LOTTERY',
        entityId: lotteryId,
        details: {
          lotteryTitle: lottery.title,
          mode,
          deletedSubmissionsCount: subIds.length,
          deletedReservationsCount: resIds.length,
        },
        requestId,
      },
    });

    res.status(200).json({
      ok: true,
      lotteryId,
      lotteryTitle: lottery.title,
      mode,
      deletedSubmissionsCount: subIds.length,
      deletedReservationsCount: resIds.length,
      message: `Successfully erased ${subIds.length} payment submissions and ${resIds.length} reservations for "${lottery.title}". All associated numbers are now restored to AVAILABLE.`,
      requestId,
    });
  } catch (err: unknown) {
    res.status(500).json({
      error: {
        code: 'PURGE_FAILED',
        message: err instanceof Error ? err.message : 'Failed to purge campaign payments',
        requestId,
      },
    });
  }
});

