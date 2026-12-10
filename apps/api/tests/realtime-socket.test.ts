import { createServer, type Server as HttpServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { UserRole } from '@prisma/client';

vi.mock('../src/config/index.js', () => ({
  config: {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
  },
}));

vi.mock('../src/logger/index.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../src/modules/auth/crypto.js', () => ({
  verifyAdminSessionToken: vi.fn((token: string) => {
    if (token === 'valid-admin-token') {
      return { sub: 'admin-1', role: UserRole.ADMIN };
    }
    throw new Error('Not an admin token');
  }),
  verifyCustomerToken: vi.fn((token: string) => {
    if (token === 'valid-customer-a') {
      return { sub: 'user-a', role: UserRole.USER };
    }
    if (token === 'valid-customer-b') {
      return { sub: 'user-b', role: UserRole.USER };
    }
    throw new Error('Invalid customer token');
  }),
}));

import {
  closeRealtimeSocket,
  emitAdminCustomersUpdated,
  emitDrawStarted,
  emitLotteryNumbersChanged,
  emitLotteryUpdated,
  emitNotificationNew,
  emitPaymentApproved,
  emitPaymentRejected,
  emitWalletUpdated,
  emitWinnerAnnounced,
  initRealtimeSocket,
} from '../src/realtime/socket.js';

let httpServer: HttpServer;
let baseUrl: string;

async function connectClient(auth: Record<string, string>): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioc(baseUrl, {
      auth,
      transports: ['websocket'],
      reconnection: false,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

async function expectEvent<T = unknown>(socket: ClientSocket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for event "${event}"`)), 2500);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

describe('Socket.IO Real-Time Sync Gateway', () => {
  beforeAll(async () => {
    httpServer = createServer();
    initRealtimeSocket(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await closeRealtimeSocket();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  it('rejects unauthenticated and invalid-token connections during handshake', async () => {
    await expect(connectClient({})).rejects.toThrow(/Unauthorized WebSocket connection/);
    await expect(connectClient({ token: 'forged-token' })).rejects.toThrow(/Unauthorized WebSocket connection/);
  });

  it('authenticates customers and isolates private payment, wallet, and admin events', async () => {
    const clientA = await connectClient({ token: 'valid-customer-a' });
    const clientB = await connectClient({ token: 'valid-customer-b' });
    const adminClient = await connectClient({ adminToken: 'valid-admin-token' });

    const clientBPaymentEvents: unknown[] = [];
    const clientBWalletEvents: unknown[] = [];
    const clientAAdminNotifs: unknown[] = [];
    const customerRoomCustomerEvents: unknown[] = [];

    clientB.on('payment:approved', (p) => clientBPaymentEvents.push(p));
    clientB.on('wallet:updated', (p) => clientBWalletEvents.push(p));
    clientA.on('notification:new', (p) => clientAAdminNotifs.push(p));
    clientA.on('customers:updated', (p) => customerRoomCustomerEvents.push(p));
    clientB.on('customers:updated', (p) => customerRoomCustomerEvents.push(p));

    try {
      const paymentApprovedA = expectEvent<any>(clientA, 'payment:approved');
      const paymentApprovedAdmin = expectEvent<any>(adminClient, 'payment:approved');
      const walletUpdatedA = expectEvent<any>(clientA, 'wallet:updated');

      emitPaymentApproved({
        userId: 'user-a',
        reservationId: 'res-1',
        submissionId: 'sub-1',
        lotteryId: '11111111-1111-1111-1111-111111111111',
        ticketCount: 2,
        numbers: [12, 13],
      });
      emitWalletUpdated({ userId: 'user-a', confirmedTicketsDelta: 2 });

      expect(await paymentApprovedA).toMatchObject({
        reservationId: 'res-1',
        ticketCount: 2,
        numbers: [12, 13],
        status: 'CONFIRMED',
      });
      expect(await paymentApprovedAdmin).toMatchObject({ reservationId: 'res-1' });
      expect(await walletUpdatedA).toMatchObject({ userId: 'user-a', confirmedTicketsDelta: 2 });

      const adminNotifPromise = expectEvent<any>(adminClient, 'notification:new');
      emitNotificationNew(
        { adminOnly: true },
        {
          id: 'sub-2',
          type: 'PAYMENT_SUBMITTED',
          title: 'New submission',
          message: 'Test',
        },
      );
      expect(await adminNotifPromise).toMatchObject({ id: 'sub-2', type: 'PAYMENT_SUBMITTED' });

      const rejectedB = expectEvent<any>(clientB, 'payment:rejected');
      emitPaymentRejected({
        userId: 'user-b',
        reservationId: 'res-2',
        submissionId: 'sub-2',
        lotteryId: '11111111-1111-1111-1111-111111111111',
        reason: 'Receipt mismatch',
        numbers: [5],
      });
      expect(await rejectedB).toMatchObject({
        reservationId: 'res-2',
        reason: 'Receipt mismatch',
        status: 'REJECTED',
      });

      const adminCustomerEventP = expectEvent<any>(adminClient, 'customers:updated');
      emitAdminCustomersUpdated({ userId: 'cust-live-1', source: 'bot', isNew: true });
      expect(await adminCustomerEventP).toMatchObject({
        userId: 'cust-live-1',
        source: 'bot',
        isNew: true,
      });

      // Wait briefly to confirm cross-user and admin-only isolation held
      await new Promise((r) => setTimeout(r, 100));
      expect(clientBPaymentEvents).toHaveLength(0);
      expect(clientBWalletEvents).toHaveLength(0);
      expect(clientAAdminNotifs).toHaveLength(0);
      expect(customerRoomCustomerEvents).toHaveLength(0);
    } finally {
      clientA.close();
      clientB.close();
      adminClient.close();
    }
  });

  it('delivers lottery number, draw-start, and winner-announced updates without leaking PII', async () => {
    const lotteryId = '22222222-2222-2222-2222-222222222222';
    const customer = await connectClient({ token: 'valid-customer-a' });

    try {
      customer.emit('subscribe:lottery', lotteryId);
      await new Promise((r) => setTimeout(r, 50));

      const numberEventP = expectEvent<any>(customer, 'lottery:number-sold');
      const lotteryEventP = expectEvent<any>(customer, 'lottery:updated');
      const drawStartP = expectEvent<any>(customer, 'lottery:draw-started');
      const winnerP = expectEvent<any>(customer, 'lottery:winner-announced');

      emitLotteryNumbersChanged({ lotteryId, numbers: [7, 8], status: 'HELD' });
      emitLotteryUpdated({ lotteryId, action: 'HOLDS_EXPIRED', status: 'OPEN' });
      emitDrawStarted({ lotteryId, prizeLabel: 'Grand Prize', commitmentId: 'comm-1' });
      emitWinnerAnnounced({ lotteryId, winningNumber: 7, prizeLabel: 'Grand Prize', winnerName: 'Abebe' });

      const numEvt = await numberEventP;
      expect(numEvt).toMatchObject({ lotteryId, numbers: [7, 8], status: 'HELD' });
      expect(numEvt).not.toHaveProperty('phone');
      expect(numEvt).not.toHaveProperty('userId');

      expect(await lotteryEventP).toMatchObject({ lotteryId, action: 'HOLDS_EXPIRED' });
      expect(await drawStartP).toMatchObject({ lotteryId, commitmentId: 'comm-1' });
      expect(await winnerP).toMatchObject({ lotteryId, winningNumber: 7, winnerName: 'Abebe' });
    } finally {
      customer.close();
    }
  });
});
