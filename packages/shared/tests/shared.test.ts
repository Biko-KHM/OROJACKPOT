import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HOLD_MINUTES,
  CURRENCY_ETB,
  UserRole,
  LotteryStatus,
  HealthCheckResponseSchema,
  ApiErrorResponseSchema,
  CreateLotteryRequestSchema,
  CreateReservationRequestSchema,
} from '../src/index.js';

describe('Shared Constants and Enums', () => {
  it('should export expected business constants', () => {
    expect(DEFAULT_HOLD_MINUTES).toBe(10);
    expect(CURRENCY_ETB).toBe('ETB');
    expect(UserRole.CUSTOMER).toBe('CUSTOMER');
    expect(LotteryStatus.OPEN).toBe('OPEN');
  });

  it('should validate health check response schema correctly', () => {
    const valid = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: 120,
      database: 'connected',
    };
    const parsed = HealthCheckResponseSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
  });

  it('should validate API error response schema', () => {
    const errorPayload = {
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
        requestId: 'req-123',
      },
    };
    const parsed = ApiErrorResponseSchema.safeParse(errorPayload);
    expect(parsed.success).toBe(true);
  });

  it('should allow creating lotteries and reservations without any max-buy cap', () => {
    const lotteryParsed = CreateLotteryRequestSchema.safeParse({
      title: 'Open Pool Lottery',
      prizeDescription: '100,000 ETB',
      ticketPriceMinor: 5000,
      numberStart: 0,
      numberEnd: 999,
      holdMinutes: 10,
    });
    expect(lotteryParsed.success).toBe(true);

    const fiftyNumbers = Array.from({ length: 50 }, (_, i) => i);
    const reservationParsed = CreateReservationRequestSchema.safeParse({
      numbers: fiftyNumbers,
      idempotencyKey: 'idemp-no-max-buy-50',
    });
    expect(reservationParsed.success).toBe(true);

    const emptyReservation = CreateReservationRequestSchema.safeParse({
      numbers: [],
      idempotencyKey: 'idemp-empty',
    });
    expect(emptyReservation.success).toBe(false);
  });
});
