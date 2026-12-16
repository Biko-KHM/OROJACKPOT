import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { UserRole } from '@prisma/client';
import { config } from '../config/index.js';
import { logger } from '../logger/index.js';
import { verifyAdminSessionToken, verifyCustomerToken } from '../modules/auth/crypto.js';
import { validateAdminSessionActivity } from '../modules/auth/session.js';

export interface SocketAuthData {
  userId: string;
  role: UserRole;
  isAdmin: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ioInstance: SocketIOServer | null = null;

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const lower = origin.toLowerCase();
  const configured = config.CORS_ORIGIN.split(',').map((o) => o.trim().toLowerCase());
  if (configured.includes(lower) || configured.includes('*')) return true;
  if (lower === 'https://web.telegram.org' || lower.endsWith('.telegram.org') || lower.endsWith('.t.me')) {
    return true;
  }
  if (
    /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(
      lower,
    )
  ) {
    return true;
  }
  if (
    lower.endsWith('.vercel.app') ||
    lower.endsWith('.onrender.com') ||
    lower.endsWith('.ngrok-free.app') ||
    lower.endsWith('.trycloudflare.com')
  ) {
    return true;
  }
  return config.NODE_ENV !== 'production';
}

async function authenticateSocketToken(rawToken: string): Promise<SocketAuthData | null> {
  const token = rawToken.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  try {
    const adminPayload = verifyAdminSessionToken(token);
    const sessionCheck = await validateAdminSessionActivity(adminPayload, { touch: false });
    if (!sessionCheck.ok) {
      return null;
    }
    return {
      userId: adminPayload.sub,
      role: adminPayload.role,
      isAdmin: adminPayload.role === UserRole.ADMIN || adminPayload.role === UserRole.SUPERADMIN,
    };
  } catch {
    // Fall through to customer token verification
  }

  try {
    const customerPayload = verifyCustomerToken(token);
    const isAdmin =
      customerPayload.role === UserRole.ADMIN || customerPayload.role === UserRole.SUPERADMIN;
    return {
      userId: customerPayload.sub,
      role: customerPayload.role,
      isAdmin,
    };
  } catch {
    return null;
  }
}

export function initRealtimeSocket(httpServer: HttpServer): SocketIOServer {
  if (ioInstance) return ioInstance;

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed by WebSocket CORS'));
        }
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 25000,
    pingInterval: 20000,
  });

  io.use(async (socket, next) => {
    const handshakeAuth = (socket.handshake.auth || {}) as { token?: string; adminToken?: string };
    const authHeader = socket.handshake.headers.authorization;
    const candidateTokens = [
      handshakeAuth.adminToken,
      handshakeAuth.token,
      typeof authHeader === 'string' ? authHeader : undefined,
    ].filter((t): t is string => Boolean(t && t.trim()));

    let verified: SocketAuthData | null = null;
    for (const candidate of candidateTokens) {
      verified = await authenticateSocketToken(candidate);
      if (verified) break;
    }

    if (!verified) {
      next(new Error('Unauthorized WebSocket connection'));
      return;
    }

    socket.data.auth = verified;
    next();
  });

  io.on('connection', (socket: Socket) => {
    const auth = socket.data.auth as SocketAuthData | undefined;
    if (!auth) {
      socket.disconnect(true);
      return;
    }

    // Bind strictly authorized rooms from server-verified identity
    void socket.join(`user:${auth.userId}`);
    void socket.join('lotteries');
    if (auth.isAdmin) {
      void socket.join('admin');
    }

    socket.on('subscribe:lottery', (lotteryId: unknown) => {
      if (typeof lotteryId === 'string' && UUID_REGEX.test(lotteryId)) {
        void socket.join(`lottery:${lotteryId}`);
      }
    });

    socket.on('unsubscribe:lottery', (lotteryId: unknown) => {
      if (typeof lotteryId === 'string' && UUID_REGEX.test(lotteryId)) {
        void socket.leave(`lottery:${lotteryId}`);
      }
    });

    socket.emit('sync:ready', {
      userId: auth.userId,
      isAdmin: auth.isAdmin,
      serverTime: new Date().toISOString(),
    });
  });

  ioInstance = io;
  logger.info('Socket.IO real-time gateway initialized');
  return io;
}

export function getRealtimeIo(): SocketIOServer | null {
  return ioInstance;
}

export async function closeRealtimeSocket(): Promise<void> {
  if (!ioInstance) return;
  const current = ioInstance;
  ioInstance = null;
  await new Promise<void>((resolve) => {
    current.close(() => resolve());
  });
}

function safeEmit(rooms: string | string[], event: string, payload: unknown): void {
  if (!ioInstance) return;
  try {
    ioInstance.to(rooms).emit(event, payload);
  } catch (err) {
    logger.debug({ err, event }, 'Non-blocking real-time emit skipped');
  }
}

export function emitLotteryNumbersChanged(payload: {
  lotteryId: string;
  numbers?: number[];
  status: 'AVAILABLE' | 'HELD' | 'PENDING_REVIEW' | 'RESERVED';
  updatedAt?: string;
}): void {
  const eventPayload = {
    lotteryId: payload.lotteryId,
    numbers: payload.numbers || [],
    status: payload.status,
    updatedAt: payload.updatedAt || new Date().toISOString(),
  };
  safeEmit([`lottery:${payload.lotteryId}`, 'lotteries', 'admin'], 'lottery:number-sold', eventPayload);
}

export function emitLotteryUpdated(payload: {
  lotteryId: string;
  action: string;
  status?: string;
}): void {
  const eventPayload = {
    ...payload,
    updatedAt: new Date().toISOString(),
  };
  safeEmit(['lotteries', `lottery:${payload.lotteryId}`, 'admin'], 'lottery:updated', eventPayload);
}

export function emitPaymentApproved(payload: {
  userId: string;
  reservationId: string;
  submissionId: string;
  lotteryId: string;
  ticketCount: number;
  numbers?: number[];
}): void {
  const eventPayload = {
    reservationId: payload.reservationId,
    submissionId: payload.submissionId,
    lotteryId: payload.lotteryId,
    ticketCount: payload.ticketCount,
    numbers: payload.numbers || [],
    status: 'CONFIRMED',
    updatedAt: new Date().toISOString(),
  };
  safeEmit([`user:${payload.userId}`, 'admin'], 'payment:approved', eventPayload);
}

export function emitPaymentRejected(payload: {
  userId: string;
  reservationId: string;
  submissionId: string;
  lotteryId: string;
  reason?: string;
  numbers?: number[];
}): void {
  const eventPayload = {
    reservationId: payload.reservationId,
    submissionId: payload.submissionId,
    lotteryId: payload.lotteryId,
    reason: payload.reason || 'Verification failed',
    numbers: payload.numbers || [],
    status: 'REJECTED',
    updatedAt: new Date().toISOString(),
  };
  safeEmit([`user:${payload.userId}`, 'admin'], 'payment:rejected', eventPayload);
}

export function emitDrawStarted(payload: {
  lotteryId: string;
  prizeLabel: string;
  commitmentId: string;
}): void {
  safeEmit(['lotteries', `lottery:${payload.lotteryId}`, 'admin'], 'lottery:draw-started', {
    ...payload,
    timestamp: new Date().toISOString(),
  });
}

export function emitWinnerAnnounced(payload: {
  lotteryId: string;
  winningNumber: number;
  prizeLabel: string;
  winnerName?: string | null;
  winners?: Array<{ ticketNumber: number; winnerName: string; prizeLabel?: string }>;
}): void {
  safeEmit(['lotteries', `lottery:${payload.lotteryId}`, 'admin'], 'lottery:winner-announced', {
    ...payload,
    timestamp: new Date().toISOString(),
  });
}

export function emitWalletUpdated(payload: {
  userId: string;
  totalSpentMinor?: string;
  confirmedTicketsDelta?: number;
}): void {
  safeEmit(`user:${payload.userId}`, 'wallet:updated', {
    ...payload,
    timestamp: new Date().toISOString(),
  });
}

export function emitNotificationNew(
  target: { userId?: string; adminOnly?: boolean },
  payload: {
    id: string;
    type: string;
    title: string;
    message: string;
    lotteryId?: string;
    reservationId?: string;
  },
): void {
  const rooms: string[] = [];
  if (target.userId) rooms.push(`user:${target.userId}`);
  if (target.adminOnly) rooms.push('admin');
  if (rooms.length === 0) return;
  safeEmit(rooms, 'notification:new', {
    ...payload,
    createdAt: new Date().toISOString(),
  });
}

export function emitAdminCustomersUpdated(payload: {
  userId?: string;
  source: 'miniapp' | 'bot' | 'manual_reserve' | 'status';
  isNew?: boolean;
}): void {
  safeEmit('admin', 'customers:updated', {
    ...payload,
    updatedAt: new Date().toISOString(),
  });
}

export function emitPublicConfigUpdated(payload: {
  customerSupportTelegram?: string;
  telegramChannelId?: string;
}): void {
  safeEmit(['lotteries', 'admin'], 'public-config:updated', {
    ...payload,
    updatedAt: new Date().toISOString(),
  });
}

export function emitChannelSyncStatus(payload: {
  lotteryId: string;
  isPosting: boolean;
  status: 'posting' | 'completed' | 'failed';
  sentChunks: number;
  totalChunks: number;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
}): void {
  safeEmit('admin', 'channel-sync:updated', payload);
}
