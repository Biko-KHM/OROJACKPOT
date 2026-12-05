import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  lotteryNumberFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  transaction: vi.fn(),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheDelPattern: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: { findUnique: mocks.lotteryFindUnique },
    lotteryNumber: { findUnique: mocks.lotteryNumberFindUnique },
    user: {
      findUnique: mocks.userFindUnique,
      findFirst: mocks.userFindFirst,
      create: mocks.userCreate,
      update: mocks.userUpdate,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock('../src/modules/cache/index.js', () => ({
  cache: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    del: mocks.cacheDel,
    delPattern: mocks.cacheDelPattern,
  },
  CACHE_KEYS: {
    OPEN_LOTTERIES: 'cache:lotteries:open',
    ALL_LOTTERIES: 'cache:lotteries:all',
    LOTTERY: (id: string) => `cache:lottery:${id}`,
    NUMBERS_SUMMARY: (id: string) => `cache:lottery:${id}:numbers-summary`,
  },
}));

import { manualReserveNumber, LotteryError } from '../src/modules/lotteries/service.js';

const LOTTERY_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '99999999-9999-4999-8999-999999999999';

describe('Admin Manual Ticket Reservation (phone/name mandatory, optional Telegram, sold wiring)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.lotteryFindUnique.mockResolvedValue({
      id: LOTTERY_ID,
      title: '9pm perfume',
      status: 'OPEN',
      currency: 'ETB',
      ticketPriceMinor: 10000n,
      numberStart: 0,
      numberEnd: 999,
    });

    mocks.lotteryNumberFindUnique.mockResolvedValue({
      id: 'num-1',
      lotteryId: LOTTERY_ID,
      numberValue: 1,
      status: 'AVAILABLE',
      claims: [],
    });
  });

  it('rejects reservation when both phone number and full name (and Telegram ID) are missing', async () => {
    await expect(
      manualReserveNumber(LOTTERY_ID, ADMIN_ID, {
        numberValue: 1,
        customerPhone: '   ',
        customerName: '',
      }),
    ).rejects.toThrow(LotteryError);
  });

  it('reserves ticket with Phone Number only (no Telegram username, no payment reference) and marks it RESERVED/SOLD', async () => {
    let createdUserData: any = null;
    let createdPaymentSubData: any = null;
    let updatedNumberData: any = null;

    mocks.userCreate.mockImplementation(async ({ data }: any) => {
      createdUserData = data;
      return {
        id: 'cust-1',
        telegramUserId: data.telegramUserId,
        username: data.username,
        firstName: data.firstName,
        role: data.role,
      };
    });

    mocks.transaction.mockImplementation(async (callback: (tx: any) => Promise<any>) => {
      const tx = {
        lotteryNumber: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'num-1',
            numberValue: 1,
            status: 'AVAILABLE',
          }),
          update: vi.fn().mockImplementation(async ({ data }: any) => {
            updatedNumberData = data;
            return { id: 'num-1', numberValue: 1, status: data.status };
          }),
        },
        reservation: {
          create: vi.fn().mockResolvedValue({
            id: 'res-manual-1',
            publicReference: 'RES-MANUAL-123456',
            status: 'CONFIRMED',
          }),
        },
        reservationItem: { create: vi.fn().mockResolvedValue({}) },
        numberClaim: { create: vi.fn().mockResolvedValue({}) },
        paymentSubmission: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            createdPaymentSubData = data;
            return { id: 'sub-1' };
          }),
        },
        paymentReview: { create: vi.fn().mockResolvedValue({}) },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
        outboxEvent: { create: vi.fn().mockResolvedValue({}) },
      };
      return callback(tx);
    });

    const result = await manualReserveNumber(LOTTERY_ID, ADMIN_ID, {
      numberValue: 1,
      customerPhone: '0912345678',
      notes: 'Paid cash at office',
    });

    expect(result.success).toBe(true);
    expect(result.status).toBe('RESERVED');
    expect(updatedNumberData).toEqual({ status: 'RESERVED' });
    expect(createdUserData.username).toBeNull();
    expect(createdUserData.firstName).toBe('0912345678');
    expect(createdPaymentSubData.paymentReference).toContain('Phone: 0912345678');
    expect(result.customer.phone).toBe('0912345678');

    // Public number summary & campaigns cache must be cleared so user grid reflects SOLD immediately
    expect(mocks.cacheDel).toHaveBeenCalledWith(
      `cache:lottery:${LOTTERY_ID}:numbers-summary`,
      `cache:lottery:${LOTTERY_ID}`,
    );
    expect(mocks.cacheDel).toHaveBeenCalledWith('cache:lotteries:open', 'cache:lotteries:all');
  });

  it('reserves ticket with Full Name only when Phone Number and Telegram username are omitted', async () => {
    let createdUserData: any = null;
    mocks.userCreate.mockImplementation(async ({ data }: any) => {
      createdUserData = data;
      return {
        id: 'cust-2',
        telegramUserId: data.telegramUserId,
        username: data.username,
        firstName: data.firstName,
        role: data.role,
      };
    });

    mocks.transaction.mockImplementation(async (callback: (tx: any) => Promise<any>) => {
      const tx = {
        lotteryNumber: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'num-1',
            numberValue: 1,
            status: 'AVAILABLE',
          }),
          update: vi.fn().mockResolvedValue({ id: 'num-1', numberValue: 1, status: 'RESERVED' }),
        },
        reservation: {
          create: vi.fn().mockResolvedValue({
            id: 'res-manual-2',
            publicReference: 'RES-MANUAL-654321',
            status: 'CONFIRMED',
          }),
        },
        reservationItem: { create: vi.fn().mockResolvedValue({}) },
        numberClaim: { create: vi.fn().mockResolvedValue({}) },
        paymentSubmission: { create: vi.fn().mockResolvedValue({ id: 'sub-2' }) },
        paymentReview: { create: vi.fn().mockResolvedValue({}) },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
        outboxEvent: { create: vi.fn().mockResolvedValue({}) },
      };
      return callback(tx);
    });

    const result = await manualReserveNumber(LOTTERY_ID, ADMIN_ID, {
      numberValue: 1,
      customerName: 'Abebe Kebede',
    });

    expect(result.success).toBe(true);
    expect(createdUserData.username).toBeNull();
    expect(createdUserData.firstName).toBe('Abebe Kebede');
    expect(result.customer.firstName).toBe('Abebe Kebede');
  });

  it('immediately confirms high-value manual reservation (>= 500 ETB threshold) with APPROVED payment status and zero approval prompts', async () => {
    mocks.lotteryFindUnique.mockResolvedValue({
      id: LOTTERY_ID,
      title: 'High Value Campaign',
      status: 'OPEN',
      currency: 'ETB',
      ticketPriceMinor: 250000n, // 2,500 ETB (above dual-approval threshold)
      numberStart: 0,
      numberEnd: 999,
    });
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue({
      id: 'cust-vip',
      telegramUserId: 99123456789n,
      username: null,
      firstName: 'VIP Buyer',
      role: 'CUSTOMER',
    });

    let createdReservationData: any = null;
    let createdPaymentSubData: any = null;
    let createdPaymentReviewData: any = null;

    mocks.transaction.mockImplementation(async (callback: (tx: any) => Promise<any>) => {
      const tx = {
        lotteryNumber: {
          findUnique: vi.fn().mockResolvedValue({ id: 'num-1', numberValue: 1, status: 'AVAILABLE' }),
          update: vi.fn().mockResolvedValue({ id: 'num-1', numberValue: 1, status: 'RESERVED' }),
        },
        reservation: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            createdReservationData = data;
            return { id: 'res-vip', publicReference: data.publicReference, status: data.status };
          }),
        },
        reservationItem: { create: vi.fn().mockResolvedValue({}) },
        numberClaim: { create: vi.fn().mockResolvedValue({}) },
        paymentSubmission: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            createdPaymentSubData = data;
            return { id: 'sub-vip', status: data.status };
          }),
        },
        paymentReview: {
          create: vi.fn().mockImplementation(async ({ data }: any) => {
            createdPaymentReviewData = data;
            return { id: 'rev-vip' };
          }),
        },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
        outboxEvent: { create: vi.fn().mockResolvedValue({}) },
      };
      return callback(tx);
    });

    const result = await manualReserveNumber(LOTTERY_ID, ADMIN_ID, {
      numberValue: 1,
      customerName: 'VIP Buyer',
      customerPhone: '0911000000',
    });

    expect(result.status).toBe('RESERVED');
    expect(createdReservationData.status).toBe('CONFIRMED');
    expect(createdPaymentSubData.status).toBe('APPROVED');
    expect(createdPaymentReviewData.decision).toBe('APPROVED');
  });
});
