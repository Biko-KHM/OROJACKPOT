import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  lotteryFindUnique: vi.fn(),
  lotteryNumberFindMany: vi.fn().mockResolvedValue([]),
  reservationItemFindMany: vi.fn(),
  userFindUnique: vi.fn(),
  sendDocument: vi.fn().mockResolvedValue({ file_id: 'tg-file-1', message_id: 99 }),
}));

vi.mock('../src/db/index.js', () => ({
  prisma: {
    lottery: { findUnique: mocks.lotteryFindUnique },
    lotteryNumber: { findMany: mocks.lotteryNumberFindMany },
    reservationItem: { findMany: mocks.reservationItemFindMany },
    user: { findUnique: mocks.userFindUnique },
  },
}));

vi.mock('../src/modules/telegram/client.js', () => ({
  getTelegramClient: () => ({
    sendDocument: mocks.sendDocument,
  }),
}));

vi.mock('../src/config/index.js', () => ({
  config: {
    JWT_SECRET: 'test-jwt-secret-key-for-hmac-signing',
    TELEGRAM_BOT_TOKEN: '123456:real-bot-token',
  },
}));

import {
  exportApprovedCampaignMembers,
  verifyExportDownloadToken,
  createExportDownloadToken,
  generateApprovedMembersExcelFile,
  sendApprovedMembersExcelToTelegram,
  LotteryError,
} from '../src/modules/lotteries/service.js';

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
    expect(result.filename).toBe('9pm-perfume-approved-members.xlsx');
    expect(result.downloadPath).toContain(`/lotteries/${LOTTERY_ID}/export-approved.xlsx?token=`);
    const signedToken = decodeURIComponent(result.downloadPath.split('token=')[1] || '');
    expect(verifyExportDownloadToken(signedToken, LOTTERY_ID)).toBe(true);
    expect(verifyExportDownloadToken(signedToken, 'other-lottery')).toBe(false);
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

  it('rejects expired/tampered download tokens, builds valid .xlsx binary buffer, and sends to admin Telegram chat', async () => {
    const expired = createExportDownloadToken(LOTTERY_ID, 'admin-1', -1000);
    expect(verifyExportDownloadToken(expired, LOTTERY_ID)).toBe(false);
    expect(verifyExportDownloadToken('tampered.token', LOTTERY_ID)).toBe(false);

    mocks.lotteryFindUnique.mockResolvedValue({
      id: LOTTERY_ID,
      title: '9pm perfume',
      slug: '9pm-perfume',
    });
    mocks.reservationItemFindMany.mockResolvedValue([]);
    mocks.userFindUnique.mockResolvedValue({
      telegramUserId: 987654321n,
    });

    const { filename, buffer } = await generateApprovedMembersExcelFile(LOTTERY_ID);
    expect(filename).toBe('9pm-perfume-approved-members.xlsx');
    // Valid PKZip header signature PK\x03\x04
    expect(buffer[0]).toBe(0x50);
    expect(buffer[1]).toBe(0x4b);
    expect(buffer[2]).toBe(0x03);
    expect(buffer[3]).toBe(0x04);

    const tgResult = await sendApprovedMembersExcelToTelegram(LOTTERY_ID, 'admin-1');
    expect(tgResult.sent).toBe(true);
    expect(mocks.sendDocument).toHaveBeenCalledWith(
      '987654321',
      expect.any(Buffer),
      '9pm-perfume-approved-members.xlsx',
      expect.stringContaining('Approved Members Export'),
      { parse_mode: 'HTML' },
    );
  });

  it('exports full campaign number range with Taken (Reserved), Held, Pending Review, and Not Taken (Hinqabamne / አልተያዘም) rows', async () => {
    mocks.lotteryFindUnique.mockResolvedValue({
      id: LOTTERY_ID,
      title: 'House Round',
      slug: 'house-round',
      numberStart: 1,
      numberEnd: 5,
    });
    mocks.lotteryNumberFindMany.mockResolvedValue([
      { numberValue: 1, status: 'AVAILABLE' },
      { numberValue: 2, status: 'RESERVED' },
      { numberValue: 3, status: 'HELD' },
      { numberValue: 4, status: 'PENDING_REVIEW' },
      { numberValue: 5, status: 'AVAILABLE' },
    ]);
    mocks.reservationItemFindMany.mockResolvedValue([
      {
        numberValueSnapshot: 2,
        reservation: {
          publicReference: 'RES-2',
          user: { telegramUserId: 111n, username: 'abebe', firstName: 'Abebe', lastName: 'K' },
          paymentSubmissions: [{ paymentReference: 'Name: Abebe K • Phone: 0912345678' }],
        },
      },
    ]);

    const result = await exportApprovedCampaignMembers(LOTTERY_ID);
    expect(result.totalApproved).toBe(1);
    expect(result.totalUntaken).toBe(2);
    expect(result.totalNumbers).toBe(5);
    expect(result.rows).toHaveLength(5);
    expect(result.rows[0]).toMatchObject({
      ticketNumber: 1,
      status: 'Not Taken (Hinqabamne / አልተያዘም)',
      fullName: '',
      phoneNumber: '',
    });
    expect(result.rows[1]).toMatchObject({
      ticketNumber: 2,
      status: 'Taken (Reserved)',
      fullName: 'Abebe K',
      phoneNumber: '0912345678',
    });
    expect(result.rows[2]).toMatchObject({ ticketNumber: 3, status: 'Held' });
    expect(result.rows[3]).toMatchObject({ ticketNumber: 4, status: 'Pending Review' });
    expect(result.rows[4]).toMatchObject({
      ticketNumber: 5,
      status: 'Not Taken (Hinqabamne / አልተያዘም)',
    });
  });
});
