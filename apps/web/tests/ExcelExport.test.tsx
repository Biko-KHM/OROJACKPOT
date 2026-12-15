// @vitest-environment jsdom
import './setup.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { buildApprovedMembersXlsx } from '../src/utils/excelExport.js';
import { CampaignsView } from '../src/components/admin/CampaignsView.js';
import { InventoryView } from '../src/components/admin/InventoryView.js';
import { clearClientCache } from '../src/api/client.js';
import { AdminLottery } from '../src/types/index.js';

function parseStoredZipEntries(zipBytes: Uint8Array): Map<string, string> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 30 <= zipBytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const compression = view.getUint16(offset + 8, true);
    expect(compression).toBe(0);
    const dataLength = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(zipBytes.slice(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + dataLength;
    entries.set(name, decoder.decode(zipBytes.slice(dataStart, dataEnd)));
    offset = dataEnd;
  }

  return entries;
}

const mockCampaign: AdminLottery = {
  id: 'camp-excel-1',
  slug: 'house-equb-round-1',
  title: 'House Equb Round 1',
  description: 'Verified house equb round',
  prizeDescription: '20k Cash & House',
  ticketPriceMinor: '10000',
  numberStart: 0,
  numberEnd: 999,
  holdMinutes: 10,
  status: 'OPEN',
  createdAt: new Date().toISOString(),
};

describe('Campaign Excel (.xlsx) Export for Approved Members', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    clearClientCache();
  });

  it('builds a valid OOXML .xlsx ZIP workbook with ONLY 3 columns (Ticket Number, Name, Phone Number), unpadded ticket numbers, and Hinqabamne / አልተያዘም for untaken numbers', () => {
    const xlsxBytes = buildApprovedMembersXlsx('House Equb Round 1', [
      {
        ticketNumber: 7,
        ticketLabel: '7',
        status: 'Taken (Reserved)',
        fullName: 'Abebe Kebede & Sons',
        phoneNumber: '0912345678',
        telegramContact: '@abebe_k',
        reservationReference: 'RES-007',
      },
      {
        ticketNumber: 8,
        ticketLabel: '8',
        status: 'Not Taken (Hinqabamne / አልተያዘም)',
        fullName: '',
        phoneNumber: '',
        telegramContact: '',
        reservationReference: '',
      },
      {
        ticketNumber: 12,
        ticketLabel: '12',
        status: 'Taken (Reserved)',
        fullName: 'አበበ ከበደ',
        phoneNumber: '0911223344',
        telegramContact: '98234812',
        reservationReference: 'RES-012',
      },
    ]);

    const entries = parseStoredZipEntries(xlsxBytes);
    expect(Array.from(entries.keys())).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);

    const workbookXml = entries.get('xl/workbook.xml')!;
    expect(workbookXml).toContain('House Equb Round 1');

    const sheetXml = entries.get('xl/worksheets/sheet1.xml')!;
    expect(sheetXml).toContain('A1:C4');
    expect(sheetXml).toContain('Ticket Number');
    expect(sheetXml).toContain('>Name<');
    expect(sheetXml).toContain('Phone Number');
    expect(sheetXml).not.toContain('>Status<');
    expect(sheetXml).not.toContain('Telegram Username / ID');
    expect(sheetXml).not.toContain('@abebe_k');
    expect(sheetXml).not.toContain('98234812');
    expect(sheetXml).not.toContain('#0007');
    expect(sheetXml).toContain('>7<');
    expect(sheetXml).toContain('Abebe Kebede &amp; Sons');
    expect(sheetXml).toContain('0912345678');
    expect(sheetXml).toContain('>8<');
    expect(sheetXml).toContain('Hinqabamne / አልተያዘም');
    expect(sheetXml).toContain('>12<');
    expect(sheetXml).toContain('አበበ ከበደ');
    expect(sheetXml).toContain('0911223344');
  });

  it('exports approved campaign members as .xlsx from CampaignsView', async () => {
    const createObjectUrlMock = vi.fn().mockReturnValue('blob:mock-xlsx');
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, configurable: true, value: createObjectUrlMock });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, configurable: true, value: revokeObjectUrlMock });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    let exportedEndpointHit = false;
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries/camp-excel-1/export-approved')) {
        exportedEndpointHit = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-excel-1',
            lotteryTitle: 'House Equb Round 1',
            lotterySlug: 'house-equb-round-1',
            exportedAt: new Date().toISOString(),
            totalApproved: 1,
            rows: [
              {
                ticketNumber: 1,
                ticketLabel: '#0001',
                fullName: 'Abebe Kebede',
                phoneNumber: '0912345678',
                telegramContact: '@abebe_k',
                reservationReference: 'RES-MANUAL-111111',
              },
            ],
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    const exportBtn = await screen.findByRole('button', { name: /Export Excel/i });
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(exportedEndpointHit).toBe(true);
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Exported 1 approved ticket\(s\) for "House Equb Round 1" to Excel \(house-equb-round-1-approved-members\.xlsx\)/i),
      ).toBeInTheDocument();
    });

    const blobArg = createObjectUrlMock.mock.calls[0]?.[0] as Blob;
    expect(blobArg.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  it('exports approved campaign members as .xlsx from InventoryView', async () => {
    const createObjectUrlMock = vi.fn().mockReturnValue('blob:mock-inv-xlsx');
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { writable: true, configurable: true, value: createObjectUrlMock });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, configurable: true, value: revokeObjectUrlMock });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    let exportedEndpointHit = false;
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries/camp-excel-1/export-approved')) {
        exportedEndpointHit = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-excel-1',
            lotteryTitle: 'House Equb Round 1',
            lotterySlug: 'house-equb-round-1',
            exportedAt: new Date().toISOString(),
            totalApproved: 2,
            rows: [
              {
                ticketNumber: 1,
                ticketLabel: '#0001',
                fullName: 'Abebe Kebede',
                phoneNumber: '0912345678',
                telegramContact: '@abebe_k',
                reservationReference: 'RES-1',
              },
              {
                ticketNumber: 2,
                ticketLabel: '#0002',
                fullName: 'Kebede Tadesse',
                phoneNumber: '0911002233',
                telegramContact: '554433221',
                reservationReference: 'RES-2',
              },
            ],
          }),
        } as Response);
      }
      if (urlStr.includes('/inventory')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<InventoryView initialLotteryId="camp-excel-1" />);

    const exportBtn = await screen.findByRole('button', { name: /Export Excel/i });
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(exportedEndpointHit).toBe(true);
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Exported 2 approved ticket\(s\) for "House Equb Round 1" to Excel/i),
      ).toBeInTheDocument();
    });
  });

  it('uses Telegram downloadFile / openLink + Bot chat delivery instead of blocked blob URL inside Telegram Mini App WebView', async () => {
    const createObjectUrlMock = vi.fn().mockReturnValue('blob:should-not-be-used');
    Object.defineProperty(URL, 'createObjectURL', {
      writable: true,
      configurable: true,
      value: createObjectUrlMock,
    });

    const downloadFileMock = vi.fn((_params: { url: string; file_name: string }, cb?: (ok: boolean) => void) => {
      cb?.(true);
    });
    const openLinkMock = vi.fn();

    (window as unknown as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'user=%7B%22id%22%3A987654321%7D&auth_date=1700000000&hash=abc',
        platform: 'android',
        initDataUnsafe: { user: { id: 987654321 } },
        downloadFile: downloadFileMock,
        openLink: openLinkMock,
      },
    };

    let botDeliveryCalled = false;
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/export-approved-telegram') && options?.method === 'POST') {
        botDeliveryCalled = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            sent: true,
            filename: 'house-equb-round-1-approved-members.xlsx',
            totalApproved: 1,
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries/camp-excel-1/export-approved')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-excel-1',
            lotteryTitle: 'House Equb Round 1',
            lotterySlug: 'house-equb-round-1',
            exportedAt: new Date().toISOString(),
            totalApproved: 1,
            filename: 'house-equb-round-1-approved-members.xlsx',
            downloadPath: '/lotteries/camp-excel-1/export-approved.xlsx?token=signed-hmac-token',
            rows: [
              {
                ticketNumber: 1,
                ticketLabel: '#0001',
                fullName: 'Abebe Kebede',
                phoneNumber: '0912345678',
                telegramContact: '@abebe_k',
                reservationReference: 'RES-1',
              },
            ],
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    const exportBtn = await screen.findByRole('button', { name: /Export Excel/i });
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(botDeliveryCalled).toBe(true);
      expect(downloadFileMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('/lotteries/camp-excel-1/export-approved.xlsx?token=signed-hmac-token'),
          file_name: 'house-equb-round-1-approved-members.xlsx',
        }),
        expect.any(Function),
      );
      expect(createObjectUrlMock).not.toHaveBeenCalled();
      expect(
        screen.getByText(/Sent directly to your Telegram Bot chat and triggered file download/i),
      ).toBeInTheDocument();
    });

    // Clean up window.Telegram mock
    delete (window as unknown as { Telegram?: unknown }).Telegram;
  });
});
