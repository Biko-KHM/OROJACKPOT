import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  reservationItemFindMany: vi.fn(),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: { findUnique: mocks.lotteryFindUnique },
    reservationItem: { findMany: mocks.reservationItemFindMany },
  },
}));

import { exportApprovedCampaignMembers, LotteryError } from '../src/modules/lotteries/service.js';

const LOTTERY_ID = '11111111-1111-4111-8111-111111111111';

describe('Campaign Approved Members Excel Export Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws NOT_FOUND when campaign does not exist', async () => {
    mocks.lotteryFindUnique.mockResolvedValue(null);
    await expect(exportApprovedCampaignMembers(LOTTERY_ID)).rejects.toThrow(LotteryError);
  });

  it('returns CONFIRMED ticket holders with extracted Ticket Number, Full Name, Phone Number, and Telegram Username / ID', async () => {
    mocks.lotteryFindUnique.mockResolvedValue({
      id: LOTTERY_ID,
      title: '9pm perfume',
      slug: '9pm-perfume',
    });

    mocks.reservationItemFindMany.mockResolvedValue([
      {
        numberValueSnapshot: 7,
        reservation: {
          publicReference: 'RES-TG-1001',
          user: {
            telegramUserId: 98234812n,
            username: 'abebe_k',
            firstName: 'Abebe',
            lastName: null,
          },
          paymentSubmissions: [
            {
              paymentReference: '@abebe_k (TG: 98234812) • Abebe Kebede • Phone: 0912345678',
            },
          ],
        },
      },
      {
        numberValueSnapshot: 12,
        reservation: {
          publicReference: 'RES-MANUAL-2002',
          user: {
            telegramUserId: 991733200123456n, // synthetic offline buyer ID
            username: null,
            firstName: 'Kebede Tadesse',
            lastName: null,
          },
          paymentSubmissions: [
            {
              paymentReference: 'Name: Kebede Tadesse • Phone: 0911223344',
            },
          ],
        },
      },
      {
        numberValueSnapshot: 42,
        reservation: {
          publicReference: 'RES-TG-3003',
          user: {
            telegramUserId: 554433221n,
            username: null,
            firstName: 'Dawit',
            lastName: 'Bekele',
          },
          paymentSubmissions: [],
        },
      },
    ]);

    const result = await exportApprovedCampaignMembers(LOTTERY_ID);

    expect(mocks.reservationItemFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          lotteryId: LOTTERY_ID,
          reservation: { status: 'CONFIRMED' },
        },
        orderBy: { numberValueSnapshot: 'asc' },
      }),
    );

    expect(result.lotteryTitle).toBe('9pm perfume');
    expect(result.totalApproved).toBe(3);
    expect(result.rows).toEqual([
      {
        ticketNumber: 7,
        ticketLabel: '#0007',
        fullName: 'Abebe Kebede',
        phoneNumber: '0912345678',
        telegramContact: '@abebe_k',
        reservationReference: 'RES-TG-1001',
      },
      {
        ticketNumber: 12,
        ticketLabel: '#0012',
        fullName: 'Kebede Tadesse',
        phoneNumber: '0911223344',
        telegramContact: '',
        reservationReference: 'RES-MANUAL-2002',
      },
      {
        ticketNumber: 42,
        ticketLabel: '#0042',
        fullName: 'Dawit Bekele',
        phoneNumber: '',
        telegramContact: '554433221',
        reservationReference: 'RES-TG-3003',
      },
    ]);
  });
});
