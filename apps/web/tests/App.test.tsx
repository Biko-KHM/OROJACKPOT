// @vitest-environment jsdom
import './setup.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import App from '../src/App.js';
import { CampaignSummary } from '../src/types/index.js';
import { clearClientCache } from '../src/api/client.js';
import { appQueryClient } from '../src/lib/queryClient.js';

const mockCampaign: CampaignSummary = {
  id: 'camp-123',
  slug: 'new-year-2026',
  title: 'Ethiopian New Year Grand Draw',
  description: 'Annual national lottery with massive prizes',
  prizeDescription: 'Toyota Land Cruiser V8',
  ticketPriceMinor: '25000', // 250.00 ETB
  numberStart: 0,
  numberEnd: 1999, // 2,000 numbers
  holdMinutes: 10,
  status: 'OPEN',
  totalNumbers: 2000,
  reservedNumbers: 150,
  availableNumbers: 1850,
};

describe('Step 9: Telegram Lottery Mini App Frontend', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    clearClientCache();
    appQueryClient.clear();
    delete (window as unknown as { Telegram?: unknown }).Telegram;
    window.history.replaceState(null, '', '/');

    // Default mock fetch for open campaigns and numbers summary
    global.fetch = vi.fn().mockImplementation((url: string, _options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/lotteries/camp-123/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-123',
            totalNumbers: 2000,
            counts: { available: 2000, held: 0, pendingReview: 0, reserved: 0 },
            ranges: [{ start: 0, end: 1999, status: 'AVAILABLE' }],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }

      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }

      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: {
              id: 'user-1',
              telegramUserId: '987654321',
              firstName: 'Abebe',
              username: 'abebe123',
              role: 'CUSTOMER',
            },
          }),
        } as Response);
      }

      if (urlStr.includes('/me')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            id: 'user-1',
            telegramUserId: '987654321',
            firstName: 'Abebe',
            username: 'abebe123',
            role: 'CUSTOMER',
          }),
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });
  });

  it('1. Renders active campaigns and supports trilingual language toggle (English <-> Afaan Oromoo <-> Amharic)', async () => {
    render(<App />);

    // Click "Continue to Mini App" from welcome screen if present
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    // Verify campaign is loaded and displayed without Tickets Sold / Tickets Left counters
    await waitFor(() => {
      expect(screen.getByText('Ethiopian New Year Grand Draw')).toBeInTheDocument();
      expect(screen.getAllByText('Toyota Land Cruiser V8').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/250.00/)).toBeInTheDocument();
      expect(screen.queryByText('Tickets Sold')).not.toBeInTheDocument();
      expect(screen.queryByText('Tickets Left')).not.toBeInTheDocument();
    });

    // Open interactive language switcher and select Afaan Oromoo
    fireEvent.click(screen.getByRole('button', { name: /Language Selector/i }));
    const omBtn = screen.getByRole('menuitem', { name: /Select Afaan Oromoo/i });
    fireEvent.click(omBtn);

    // Verify header two-row brand title and campaign card text changed to Afaan Oromoo
    await waitFor(() => {
      expect(screen.getByText('Abera Hailu')).toBeInTheDocument();
      expect(screen.getAllByText('Online House').length).toBeGreaterThanOrEqual(1);
      expect(document.querySelector('header h1')).toHaveTextContent('Online House');
      expect(screen.getByText('Lootoriiwwan Hojii Irra Jiran')).toBeInTheDocument();
      expect(screen.getAllByText('Lakkoofsa Filadhu').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('button', { name: /Language Selector/i })).toHaveTextContent('AO');
    });

    // Re-open switcher and select Amharic
    fireEvent.click(screen.getByRole('button', { name: /Language Selector/i }));
    const amBtn = screen.getByRole('menuitem', { name: /Select Amharic/i });
    fireEvent.click(amBtn);
    await waitFor(() => {
      expect(screen.getByText('Abera Hailu')).toBeInTheDocument();
      expect(screen.getAllByText('Online House').length).toBeGreaterThanOrEqual(1);
      expect(document.querySelector('header h1')).toHaveTextContent('Online House');
      expect(screen.getByText('ንቁ ሎተሪዎች')).toBeInTheDocument();
      expect(screen.getByText('እድለኛ ቁጥሮችን ይምረጡ')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'ቁጥር ይምረጡ' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Language Selector/i })).toHaveTextContent('አማ');
    });

    // Re-open switcher and select back to English
    fireEvent.click(screen.getByRole('button', { name: /Language Selector/i }));
    const enBtn = screen.getByRole('menuitem', { name: /Select English/i });
    fireEvent.click(enBtn);
    await waitFor(() => {
      expect(screen.getByText('Abera Hailu')).toBeInTheDocument();
      expect(screen.getAllByText('Online House').length).toBeGreaterThanOrEqual(1);
      expect(document.querySelector('header h1')).toHaveTextContent('Online House');
      expect(screen.getByRole('button', { name: /Language Selector/i })).toHaveTextContent('ENG');
      expect(screen.getByRole('button', { name: 'Pick Number' })).toBeInTheDocument();
      expect(screen.queryByText('150/2000')).not.toBeInTheDocument();
      expect(screen.queryByText('1,850')).not.toBeInTheDocument();
      expect(screen.getByText('8%')).toBeInTheDocument();
    });
  });

  it('2. Navigates to virtualized 2,000 Number Grid and selects numbers', async () => {
    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    // Verify Number Grid top bar & legend loaded
    await waitFor(() => {
      expect(screen.getByText(/Status/i)).toBeInTheDocument();
      expect(screen.getByText('Available')).toBeInTheDocument();
      expect(screen.getByText('Held')).toBeInTheDocument();
      expect(screen.getByText('Sold')).toBeInTheDocument();
    });

    // Select an available number (e.g. 5)
    const num5Btn = await screen.findByRole('button', { name: /Number 5,/i });
    expect(num5Btn).toBeInTheDocument();
    fireEvent.click(num5Btn);

    // Verify bottom checkout tray appears with 1 ticket selected
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
      expect(screen.getByText(/Hold Selected Tickets/i)).toBeInTheDocument();
    });
  });

  it('3. Acceptance Criteria: a 409 at checkout shows a clear message and refreshes the grid', async () => {
    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    // Pick number 6
    const num6Btn = await screen.findByRole('button', { name: /Number 6,/i });
    fireEvent.click(num6Btn);

    const holdBtn = await screen.findByText(/Hold Selected Tickets/i);

    // Mock API returning 409 CONFLICT (another buyer just took number 6)
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/reservations') && options?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 409,
          statusText: 'Conflict',
          json: async () => ({
            error: {
              code: 'NUMBER_UNAVAILABLE',
              message: 'Number 6 is already held by another user.',
            },
          }),
        } as Response);
      }

      if (urlStr.includes('/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-123',
            totalNumbers: 2000,
            counts: { available: 1999, held: 1, pendingReview: 0, reserved: 0 },
            ranges: [
              { start: 0, end: 5, status: 'AVAILABLE' },
              { start: 6, end: 6, status: 'HELD' },
              { start: 7, end: 1999, status: 'AVAILABLE' },
            ],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    // User clicks checkout
    fireEvent.click(holdBtn);

    // Verify 409 conflict banner appears with clear instruction
    await waitFor(() => {
      expect(screen.getByText(/Tickets Taken/i)).toBeInTheDocument();
      expect(
        screen.getByText(/One or more of your chosen numbers was just taken by another player/i),
      ).toBeInTheDocument();
    });
  });

  it('4. Successfully holds tickets and displays countdown and payment instructions', async () => {
    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    // Pick number 7
    const num7Btn = await screen.findByRole('button', { name: /Number 7,/i });
    fireEvent.click(num7Btn);

    const holdBtn = await screen.findByText(/Hold Selected Tickets/i);

    // Mock successful reservation creation
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/reservations') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            id: 'res-abc-123',
            publicReference: 'RES-ETHIO-987654',
            lotteryId: 'camp-123',
            status: 'AWAITING_PAYMENT',
            currency: 'ETB',
            unitPriceMinor: '25000',
            ticketCount: 1,
            totalAmountMinor: '25000',
            holdExpiresAt: new Date(Date.now() + 600 * 1000).toISOString(),
            items: [
              {
                id: 'item-1',
                numberValueSnapshot: 7,
                unitPriceMinor: '25000',
              },
            ],
          }),
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    fireEvent.click(holdBtn);

    // Verify hold screen displays payment accounts and structured inputs without RES code or contact badges
    await waitFor(() => {
      expect(screen.queryByText('RES-ETHIO-987654')).not.toBeInTheDocument();
      expect(screen.getByText(/Commercial Bank of Ethiopia/i)).toBeInTheDocument();
      expect(screen.getByText(/Telebirr SuperApp/i)).toBeInTheDocument();
      expect(screen.getByText(/Upload Payment Receipt/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/e\.g\. Abebe Kebede/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/e\.g\. 0912 345 678/i)).toBeInTheDocument();
      expect(screen.queryByText(/Your Payment Reference/i)).not.toBeInTheDocument();
      expect(screen.queryByPlaceholderText(/FT26291ABC10/i)).not.toBeInTheDocument();
    });
  });

  it('5. Navigates to My Tickets tab, fetches /me/tickets, and renders confirmed tickets with lucky numbers', async () => {
    global.fetch = vi.fn().mockImplementation((url: string, _options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/me/tickets')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 'res-conf-1',
              publicReference: 'TKT-ETHIO-123456',
              lotteryId: 'camp-123',
              status: 'CONFIRMED',
              currency: 'ETB',
              unitPriceMinor: '25000',
              ticketCount: 2,
              totalAmountMinor: '50000',
              submittedAt: new Date().toISOString(),
              lottery: {
                id: 'camp-123',
                title: 'Ethiopian New Year Grand Draw',
                slug: 'new-year-2026',
                prizeDescription: 'Toyota Land Cruiser V8',
              },
              items: [
                { id: 'item-1', numberValueSnapshot: 42, unitPriceMinor: '25000' },
                { id: 'item-2', numberValueSnapshot: 77, unitPriceMinor: '25000' },
              ],
            },
          ],
        } as Response);
      }

      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: {
              id: 'user-1',
              telegramUserId: '987654321',
              firstName: 'Abebe',
              username: 'abebe123',
              role: 'CUSTOMER',
            },
          }),
        } as Response);
      }

      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    // Wait for main screen to mount after demo auth
    await screen.findAllByText('Ethiopian New Year Grand Draw');

    // Click My Tickets
    const ticketsNavBtns = screen.getAllByRole('button', { name: 'My Tickets' });
    fireEvent.click(ticketsNavBtns[0]);

    // Verify tickets load and render
    await waitFor(() => {
      expect(screen.getByText(/TKT-ETHIO-123456/i)).toBeInTheDocument();
      expect(screen.getByText('42')).toBeInTheDocument();
      expect(screen.getByText('77')).toBeInTheDocument();
      expect(screen.getAllByText('Toyota Land Cruiser V8').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/CONFIRMED/i)).toBeInTheDocument();
    });
  });

  it('6. Draft campaigns: renders as "COMING SOON" on user side and opens preview modal without routing to number grid', async () => {
    const mockDraftCampaign: CampaignSummary = {
      id: 'camp-draft-999',
      slug: 'easter-special-2026',
      title: 'Easter Mega Special',
      prizeDescription: 'Electric Hyundai Ioniq 5',
      ticketPriceMinor: '50000',
      numberStart: 0,
      numberEnd: 999,
      holdMinutes: 10,
      status: 'DRAFT',
      totalNumbers: 1000,
      reservedNumbers: 0,
      availableNumbers: 1000,
    };

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: {
              id: 'user-1',
              telegramUserId: '987654321',
              firstName: 'Abebe',
              username: 'abebe123',
              role: 'CUSTOMER',
            },
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockDraftCampaign],
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    // Verify Coming Soon badge and title
    await waitFor(() => {
      expect(screen.getByText('COMING SOON')).toBeInTheDocument();
      expect(screen.getByText('Electric Hyundai Ioniq 5')).toBeInTheDocument();
      expect(screen.getByText('Easter Mega Special')).toBeInTheDocument();
    });

    // Clicking Coming Soon card opens the preview dialog
    const comingSoonBtn = screen.getByRole('button', { name: /Coming Soon/i });
    fireEvent.click(comingSoonBtn);

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText('Coming Soon!')).toBeInTheDocument();
      expect(screen.getByText(/Ticket sales have not opened yet for this Online House/i)).toBeInTheDocument();
      expect(screen.getByText('Got It')).toBeInTheDocument();
    });

    // Clicking Got It closes the modal
    fireEvent.click(screen.getByText('Got It'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('7. Canceling a held reservation shows custom minimal confirmation dialog without browser confirm()', async () => {
    const nativeConfirmSpy = vi.spyOn(window, 'confirm');

    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    const num7Btn = await screen.findByRole('button', { name: /Number 7,/i });
    fireEvent.click(num7Btn);

    const holdBtn = await screen.findByText(/Hold Selected Tickets/i);

    let cancelledCalled = false;
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/reservations/res-abc-123/cancel') || (urlStr.includes('/reservations/res-abc-123') && options?.method === 'POST')) {
        cancelledCalled = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ status: 'CANCELLED' }),
        } as Response);
      }

      if (urlStr.includes('/reservations') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            id: 'res-abc-123',
            publicReference: 'RES-ETHIO-987654',
            lotteryId: 'camp-123',
            status: 'AWAITING_PAYMENT',
            currency: 'ETB',
            unitPriceMinor: '25000',
            ticketCount: 1,
            totalAmountMinor: '25000',
            holdExpiresAt: new Date(Date.now() + 600 * 1000).toISOString(),
            items: [
              {
                id: 'item-1',
                numberValueSnapshot: 7,
                unitPriceMinor: '25000',
              },
            ],
          }),
        } as Response);
      }

      if (urlStr.includes('/lotteries') && !urlStr.includes('/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    fireEvent.click(holdBtn);

    const cancelHoldBtn = await screen.findByRole('button', { name: /Release Hold & Cancel/i });
    fireEvent.click(cancelHoldBtn);

    // Native window.confirm must NOT be invoked
    expect(nativeConfirmSpy).not.toHaveBeenCalled();

    // Custom informative modal should appear with number chip & actions
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText(/Release held numbers\?/i)).toBeInTheDocument();
    expect(screen.getByText('#7')).toBeInTheDocument();
    expect(screen.getByText(/Your 1 ticket\(s\) will return to the board immediately/i)).toBeInTheDocument();

    // Clicking "Keep Hold" closes dialog without canceling
    fireEvent.click(screen.getByRole('button', { name: /Keep Hold/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(cancelledCalled).toBe(false);

    // Opening again and confirming "Release Numbers" calls cancel API
    fireEvent.click(screen.getByRole('button', { name: /Release Hold & Cancel/i }));
    const releaseBtn = await screen.findByRole('button', { name: /Release Numbers/i });
    fireEvent.click(releaseBtn);

    await waitFor(() => {
      expect(cancelledCalled).toBe(true);
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    nativeConfirmSpy.mockRestore();
  });

  it('8. Cross-device resilience: renders cleanly even when browser storage throws SecurityError', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked by strict privacy WebView', 'SecurityError');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked by strict privacy WebView', 'SecurityError');
    });

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaign],
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response);
    });

    try {
      render(<App />);
      const titles = await screen.findAllByText(/Abera Hailu House Equb/i);
      expect(titles.length).toBeGreaterThanOrEqual(1);
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });

  it('9. My Tickets shows UNDER REVIEW, CONFIRMED • ONGOING, and ALREADY DRAWN tickets with working filter tabs', async () => {
    let meTicketsUrl = '';
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();

      if (urlStr.includes('/me/tickets')) {
        meTicketsUrl = urlStr;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 'res-review-1',
              publicReference: 'TKT-REV-100',
              lotteryId: 'camp-123',
              status: 'PENDING_REVIEW',
              currency: 'ETB',
              unitPriceMinor: '25000',
              ticketCount: 1,
              totalAmountMinor: '25000',
              submittedAt: new Date().toISOString(),
              lottery: {
                id: 'camp-123',
                title: 'Perfume Draw',
                slug: 'perfume-draw',
                status: 'OPEN',
                prizeDescription: 'Perfume Box',
                draws: [],
              },
              items: [{ id: 'item-rev', numberValueSnapshot: 12, unitPriceMinor: '25000' }],
            },
            {
              id: 'res-ongoing-1',
              publicReference: 'TKT-ONG-200',
              lotteryId: 'camp-123',
              status: 'CONFIRMED',
              currency: 'ETB',
              unitPriceMinor: '25000',
              ticketCount: 1,
              totalAmountMinor: '25000',
              submittedAt: new Date().toISOString(),
              lottery: {
                id: 'camp-123',
                title: 'Ongoing Draw',
                slug: 'ongoing-draw',
                status: 'OPEN',
                prizeDescription: 'Phone Prize',
                draws: [],
              },
              items: [{ id: 'item-ong', numberValueSnapshot: 24, unitPriceMinor: '25000' }],
            },
            {
              id: 'res-drawn-1',
              publicReference: 'TKT-DRN-300',
              lotteryId: 'camp-999',
              status: 'CONFIRMED',
              currency: 'ETB',
              unitPriceMinor: '25000',
              ticketCount: 1,
              totalAmountMinor: '25000',
              submittedAt: new Date().toISOString(),
              lottery: {
                id: 'camp-999',
                title: 'Completed Draw',
                slug: 'completed-draw',
                status: 'COMPLETED',
                prizeDescription: 'Car Prize',
                draws: [{ id: 'd1', winningNumber: 99, winningIndex: 0, prizeLabel: 'Grand', createdAt: new Date().toISOString() }],
              },
              items: [{ id: 'item-drn', numberValueSnapshot: 55, unitPriceMinor: '25000' }],
            },
          ],
        } as Response);
      }

      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-99', telegramUserId: '555666', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }

      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    await screen.findAllByText('Ethiopian New Year Grand Draw');
    fireEvent.click(screen.getAllByRole('button', { name: 'My Tickets' })[0]);

    await waitFor(() => {
      expect(meTicketsUrl).toContain('PENDING_REVIEW');
      expect(screen.getByText('UNDER REVIEW')).toBeInTheDocument();
      expect(screen.getByText('CONFIRMED • ONGOING')).toBeInTheDocument();
      expect(screen.getByText('ALREADY DRAWN')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Under Review \(1\)/i }));
    expect(screen.getByText(/TKT-REV-100/i)).toBeInTheDocument();
    expect(screen.queryByText(/TKT-ONG-200/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Drawn \(1\)/i }));
    expect(screen.getByText(/TKT-DRN-300/i)).toBeInTheDocument();
    expect(screen.queryByText(/TKT-REV-100/i)).not.toBeInTheDocument();
  });

  it('10. Hold Continuity: leaving and reopening Mini App restores HoldScreen and entered payer details seamlessly', async () => {
    const activeHoldRes = {
      id: 'hold-resume-77',
      publicReference: 'RES-770011',
      lotteryId: 'camp-123',
      status: 'AWAITING_PAYMENT',
      currency: 'ETB',
      unitPriceMinor: '25000',
      ticketCount: 1,
      totalAmountMinor: '25000',
      holdExpiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
      lottery: mockCampaign,
      items: [{ id: 'i-77', lotteryNumberId: 'ln-77', numberValueSnapshot: 17, unitPriceMinor: '25000' }],
    };

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/me/active-hold')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ activeHold: activeHoldRes }),
        } as Response);
      }
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-77', telegramUserId: '777888', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    const firstRender = render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    // Wait for automatic resume onto HoldScreen showing restored hold & Upload Payment Receipt
    await screen.findByText(/Upload Payment Receipt/i);
    expect(screen.getByText(/Active Hold Session Restored/i)).toBeInTheDocument();

    // User types full name & phone before switching out to pay via banking app
    const nameInput = screen.getByPlaceholderText(/Abebe Kebede/i) as HTMLInputElement;
    const phoneInput = screen.getByPlaceholderText(/0912 345 678/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Abebe Bikila' } });
    fireEvent.change(phoneInput, { target: { value: '0911223344' } });

    // Simulate user leaving Mini App (unmount) and re-opening it (fresh mount)
    firstRender.unmount();

    render(<App />);
    await screen.findByText(/Upload Payment Receipt/i);

    expect((screen.getByPlaceholderText(/Abebe Kebede/i) as HTMLInputElement).value).toBe('Abebe Bikila');
    expect((screen.getByPlaceholderText(/0912 345 678/i) as HTMLInputElement).value).toBe('0911223344');
  });

  it('11. Bilingual About View switches between EN and OM, wires Settings support handle, and uses logoah-128 branding', async () => {
    appQueryClient.clear();
    const openTelegramLinkSpy = vi.fn();
    const prevTelegram = (window as unknown as { Telegram?: unknown }).Telegram;
    (window as unknown as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'mock-tg-init',
        platform: 'android',
        openTelegramLink: openTelegramLinkSpy,
      },
    };

    try {
      global.fetch = vi.fn().mockImplementation((url: string) => {
        const urlStr = url.toString();
        if (urlStr.includes('/public-config')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              botUsername: 'OrojackpotBot',
              customerSupportTelegram: '@orojackpotsupport',
              telegramChannelId: '@bikoandlami',
            }),
          } as Response);
        }
        if (urlStr.includes('/auth/telegram')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              token: 'mock-jwt-token',
              user: { id: 'user-11', telegramUserId: '112233', firstName: 'Biko', role: 'CUSTOMER' },
            }),
          } as Response);
        }
        if (urlStr.includes('/lotteries')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
      });

      const { container } = render(<App />);
      const continueBtn = screen.queryByText('Continue to Mini App');
      if (continueBtn) fireEvent.click(continueBtn);

      await screen.findAllByText('Ethiopian New Year Grand Draw');

      // Header + landing hero card logos must point to logoah-128.png (not old ablogo) and share 44x44 size
      const logoImgs = Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src'));
      expect(logoImgs.some((src) => src === '/logoah-128.png')).toBe(true);
      expect(logoImgs.some((src) => src === '/ablogo.png' || src === '/ablogo-128.png')).toBe(false);
      const headerLogo = container.querySelector('header img');
      expect(headerLogo).toHaveAttribute('width', '44');
      expect(headerLogo).toHaveAttribute('height', '44');
      expect(headerLogo?.parentElement?.className).toContain('w-11 h-11');
      const headerTitle = container.querySelector('header h1');
      expect(headerTitle?.className).toContain('text-sm');
      expect(headerTitle?.className).toContain('sm:text-base');
      expect(screen.getByText('Abera Hailu')).toBeInTheDocument();
      expect(headerTitle).toHaveTextContent('Online House');

      // Interactive language switcher shows ENG pill and opens flag menu displaying AO for Afaan Oromoo
      const langTrigger = screen.getByRole('button', { name: /Language Selector/i });
      expect(langTrigger).toHaveTextContent('ENG');
      fireEvent.click(langTrigger);
      const aoBtn = screen.getByRole('menuitem', { name: /Select Afaan Oromoo/i });
      expect(aoBtn).toHaveTextContent('AO');

      // Navigate to About tab (outside click closes menu cleanly)
      fireEvent.click(screen.getByRole('button', { name: /About/i }));

      // English About content: support handle comes from Settings (/public-config) and redirects to Telegram on click
      expect(await screen.findByText('How it works')).toBeInTheDocument();
      expect(screen.getByText(/Need help\?/i)).toBeInTheDocument();
      expect(screen.queryByText(/@Milk2992/i)).not.toBeInTheDocument();
      const supportLink = screen.getByRole('link', { name: /^Contact$/i });
      await waitFor(() => {
        expect(supportLink).toHaveAttribute('href', 'https://t.me/orojackpotsupport');
      });
      fireEvent.click(supportLink);
      expect(openTelegramLinkSpy).toHaveBeenCalledWith('https://t.me/orojackpotsupport');

      // Open language menu and switch language to Afaan Oromoo (AO)
      fireEvent.click(screen.getByRole('button', { name: /Language Selector/i }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Select Afaan Oromoo/i }));
      expect(await screen.findByText('Akkaataa Itti Hojjetu')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Language Selector/i })).toHaveTextContent('AO');
      expect(screen.getByText(/Gargaarsa barbaadduu\?/i)).toBeInTheDocument();
      expect(screen.queryByText(/@Milk2992/i)).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: /^Quunnamaa$/i })).toHaveAttribute(
        'href',
        'https://t.me/orojackpotsupport',
      );

      // Open language menu and switch back to English cleanly
      fireEvent.click(screen.getByRole('button', { name: /Language Selector/i }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Select English/i }));
      expect(await screen.findByText('How it works')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Language Selector/i })).toHaveTextContent('ENG');
    } finally {
      (window as unknown as { Telegram?: unknown }).Telegram = prevTelegram;
    }
  });

  it('12. Completed Campaign Card renders Superadmin-added winner name(s) alongside winning number', async () => {
    const completedCampaign = {
      ...mockCampaign,
      id: 'camp-completed-winners',
      title: '9pm Perfume Draw',
      status: 'COMPLETED',
      reservedNumbers: 1000,
      availableNumbers: 0,
      latestDraw: {
        id: 'draw-1',
        prizeLabel: 'Brand New Car',
        winningNumber: 42,
        winnerName: 'Abebe Kebede',
        winners: [
          { ticketNumber: 42, winnerName: 'Abebe Kebede', prizeLabel: '1st Grand Prize' },
          { ticketNumber: 77, winnerName: 'Chaltu Tadesse', prizeLabel: '2nd Prize' },
        ],
        createdAt: new Date().toISOString(),
      },
    };

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-12', telegramUserId: '223344', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [completedCampaign] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    expect(await screen.findByText('9pm Perfume Draw')).toBeInTheDocument();
    expect(screen.getByText(/Winner: Abebe Kebede/i)).toBeInTheDocument();
    expect(screen.getByText('Chaltu Tadesse')).toBeInTheDocument();
  });

  it('13. Draw In Progress card renders gold/orange (#FDCE02) styling with campaign background image', async () => {
    const closingCampaign = {
      ...mockCampaign,
      id: 'camp-closing-bg',
      title: '9pm perfume',
      prizeDescription: 'One Dozen perfume',
      imageUrl: 'https://cdn.example.com/perfume-cover.jpg',
      status: 'CLOSED',
      reservedNumbers: 8,
      availableNumbers: 1992,
      latestDraw: null,
    };

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-13', telegramUserId: '334455', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [closingCampaign] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    expect(await screen.findByText('One Dozen perfume')).toBeInTheDocument();
    expect(screen.getByText('DRAWING')).toBeInTheDocument();

    const bgImg = screen.getByTestId('draw-progress-bg-image');
    expect(bgImg).toHaveAttribute('src', 'https://cdn.example.com/perfume-cover.jpg');
    expect(bgImg.closest('div')?.className).toContain('#FDCE02');
  });

  it('14. Customer HoldScreen requires Full Name and Phone Number before uploading payment proof', async () => {
    const activeHoldRes = {
      id: 'hold-phone-req',
      publicReference: 'RES-998877',
      lotteryId: 'camp-123',
      status: 'AWAITING_PAYMENT',
      currency: 'ETB',
      unitPriceMinor: '25000',
      ticketCount: 1,
      totalAmountMinor: '25000',
      holdExpiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
      lottery: mockCampaign,
      items: [{ id: 'i-99', lotteryNumberId: 'ln-99', numberValueSnapshot: 19, unitPriceMinor: '25000' }],
    };

    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/me/active-hold')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ activeHold: activeHoldRes }),
        } as Response);
      }
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-14', telegramUserId: '141414', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });
    global.fetch = fetchSpy;

    const { container } = render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    await screen.findByText(/Upload Payment Receipt/i);
    // Both Full Name and Phone Number show required * (never optional)
    expect(screen.getAllByText(/required \*/i)).toHaveLength(2);
    expect(screen.queryByText(/^optional$/i)).not.toBeInTheDocument();

    // Attach receipt file
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const mockPdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'receipt.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, { target: { files: [mockPdf] } });
    await screen.findByText('receipt.pdf');

    const submitBtn = screen.getByRole('button', { name: /Submit Payment for Verification/i });
    expect(submitBtn).not.toBeDisabled();

    // Missing Phone Number blocks submission
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Please enter your Phone Number to submit payment/i)).toBeInTheDocument();

    // Enter Phone Number but clear Full Name -> Full Name required error blocks submission
    const phoneInput = screen.getByPlaceholderText(/e\.g\. 0912 345 678/i);
    const nameInput = screen.getByPlaceholderText(/e\.g\. Abebe Kebede/i);
    fireEvent.change(phoneInput, { target: { value: '0911223344' } });
    fireEvent.change(nameInput, { target: { value: '' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Please enter your Full Name to submit payment/i)).toBeInTheDocument();

    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/uploads/payment-proof'),
      expect.anything(),
    );
  });

  it('15. NumberGrid renders high-contrast bold white numbers on dark cards and thick ticked checkmarks on sold numbers without blur', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/lotteries/camp-123/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-123',
            totalNumbers: 2000,
            counts: { available: 1999, held: 0, pendingReview: 0, reserved: 1 },
            ranges: [
              { start: 0, end: 2, status: 'AVAILABLE' },
              { start: 3, end: 3, status: 'RESERVED' },
              { start: 4, end: 1999, status: 'AVAILABLE' },
            ],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-jwt-token',
            user: { id: 'user-15', telegramUserId: '151515', firstName: 'Biko', role: 'CUSTOMER' },
          }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    const { container } = render(<App />);
    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    const availableBtn = await screen.findByRole('button', { name: 'Number 2, Status: AVAILABLE' });
    expect(availableBtn.className).toContain('bg-[#050505]');
    expect(availableBtn.className).toContain('border-2');
    expect(availableBtn.className).toContain('border-emerald-500/65');
    expect(availableBtn.className).toContain('text-white');
    const availableNumSpan = availableBtn.querySelector('span');
    expect(availableNumSpan?.className).toContain('font-extrabold');
    expect(availableNumSpan?.className).toContain('text-white');
    expect(availableNumSpan?.className).toContain('text-[15px]');
    expect(availableBtn.querySelector('[data-testid="available-circle-icon"]')).toBeInTheDocument();

    // Selecting a number must NOT display the Sparkles glow icon anywhere in NumberGrid
    fireEvent.click(availableBtn);
    await screen.findByRole('button', { name: 'Number 2, Status: SELECTED' });
    expect(container.querySelector('.lucide-sparkles')).toBeNull();

    const soldBtn = await screen.findByRole('button', { name: 'Number 3, Status: RESERVED' });
    expect(soldBtn).toBeDisabled();
    expect(soldBtn.className).not.toContain('opacity-50');
    expect(soldBtn.className).not.toContain('line-through');
    expect(soldBtn.querySelector('[data-testid="sold-check-icon"]')).toBeInTheDocument();
  });

  it('16. Landing page shows straightforward Superadmin Account login card without raw Telegram ID or Console jargon', async () => {
    window.Telegram = {
      WebApp: {
        initData: 'mock_superadmin_init_data',
        initDataUnsafe: { user: { id: 1315281002, first_name: 'Biko' } },
        ready: vi.fn(),
        expand: vi.fn(),
        HapticFeedback: { impactOccurred: vi.fn(), notificationOccurred: vi.fn(), selectionChanged: vi.fn() },
        BackButton: { show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() },
      },
    } as any;

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/public-config')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ botUsername: 'OroJackpotBot', customerSupportTelegram: '@support' }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      if (urlStr.includes('/auth/telegram')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: 'mock-superadmin-jwt',
            user: {
              id: 'user-sa-1',
              telegramUserId: '1315281002',
              firstName: 'Biko',
              role: 'SUPERADMIN',
              hasAdminCredential: true,
              adminEmail: 'biko@gmail.com',
            },
          }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);

    const superadminBtn = await screen.findByRole('button', { name: /Superadmin Account/i });
    expect(superadminBtn).toBeInTheDocument();
    expect(screen.getByText(/Log in to manage campaigns & payments/i)).toBeInTheDocument();
    expect(screen.getByText('Log In')).toBeInTheDocument();

    // No technical Telegram ID or Console wording on the landing banner
    expect(screen.queryByText(/Staff Account Verified/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Telegram ID:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Open Console/i)).not.toBeInTheDocument();

    // Tapping the card goes cleanly to AdminLogin without displaying raw Telegram ID
    fireEvent.click(superadminBtn);
    await waitFor(() => {
      expect(screen.getByTestId('admin-login-card')).toBeInTheDocument();
      expect(screen.queryByText(/1315281002/)).not.toBeInTheDocument();
    });

    delete (window as unknown as { Telegram?: unknown }).Telegram;
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('17. Un-held selected numbers are erased when navigating away (e.g. My Tickets or Back) without clicking Hold', async () => {
    delete (window as unknown as { Telegram?: unknown }).Telegram;
    appQueryClient.clear();

    render(<App />);

    const continueBtn = screen.queryByText('Continue to Mini App');
    if (continueBtn) fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    const num4Btn = await screen.findByRole('button', { name: /Number 4,/i });
    fireEvent.click(num4Btn);

    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
      expect(screen.queryByText('Draft Saved')).not.toBeInTheDocument();
    });

    // Navigate to My Tickets via BottomNav WITHOUT clicking Hold Selected Tickets
    const myTicketsBtns = screen.getAllByRole('button', { name: 'My Tickets' });
    fireEvent.click(myTicketsBtns[0]!);

    // Must not fail and draft selection must be erased
    expect(screen.queryByText(/Missing or malformed Authorization header/i)).not.toBeInTheDocument();
    expect(localStorage.getItem('draft_tickets_camp-123')).toBeNull();
    expect(sessionStorage.getItem('draft_tickets_camp-123')).toBeNull();

    // Return to Campaigns -> pick same campaign -> previously clicked #4 must NOT remain selected
    const onlineHouseBtn = screen.getByRole('button', { name: 'Online House' });
    fireEvent.click(onlineHouseBtn);
    const campaignCardAgain = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCardAgain);

    await screen.findByRole('button', { name: /Number 4, Status: AVAILABLE/i });
    expect(screen.queryByText(/Hold Selected Tickets/i)).not.toBeInTheDocument();
    expect(screen.getByText(/0 selected/i)).toBeInTheDocument();
  });

  it('18. External browser / stale tokenless Player never triggers Missing Authorization header error on My Tickets or Hold', async () => {
    delete (window as unknown as { Telegram?: unknown }).Telegram;
    appQueryClient.clear();
    localStorage.clear();
    // Simulate stale cached tokenless Player from older buggy build
    localStorage.setItem(
      'orojackpot_cached_user',
      JSON.stringify({ id: 'player-user-id', telegramUserId: '888888888', firstName: 'Player', role: 'CUSTOMER' }),
    );

    const protectedCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/public-config')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ botUsername: 'AberaEqubBot', customerSupportTelegram: '@support' }),
        } as Response);
      }
      if (urlStr.includes('/auth/telegram')) {
        // Production backend rejects mock hash outside Telegram
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid Telegram initData signature' } }),
        } as Response);
      }
      if (urlStr.includes('/lotteries/camp-123/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: 'camp-123',
            totalNumbers: 2000,
            counts: { available: 2000, held: 0, pendingReview: 0, reserved: 0 },
            ranges: [{ start: 0, end: 1999, status: 'AVAILABLE' }],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }
      if (urlStr.includes('/lotteries') && options?.method === 'POST') {
        protectedCalls.push(urlStr);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      if (urlStr.includes('/me/')) {
        protectedCalls.push(urlStr);
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Missing or malformed Authorization header.' } }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);

    // Stale cached Player without token must be wiped, showing the Telegram welcome card cleanly
    const continueBtn = await screen.findByText('Continue to Mini App');
    fireEvent.click(continueBtn);

    const campaignCard = (await screen.findAllByText('Ethiopian New Year Grand Draw'))[0];
    fireEvent.click(campaignCard);

    // Click #5 -> tap Hold Selected Tickets -> shows clean Telegram sign-in prompt, NOT "Tickets Taken"
    const num5Btn = await screen.findByRole('button', { name: /Number 5,/i });
    fireEvent.click(num5Btn);
    const holdBtn = await screen.findByText(/Hold Selected Tickets/i);
    fireEvent.click(holdBtn);

    await waitFor(() => {
      expect(screen.getByText(/Open in Telegram to Hold Numbers/i)).toBeInTheDocument();
      expect(screen.queryByText(/Tickets Taken/i)).not.toBeInTheDocument();
    });

    // Navigate to My Tickets -> clears #5 AND shows helpful Telegram launch prompt instead of raw header error
    fireEvent.click(screen.getByRole('button', { name: 'My Tickets' }));

    await waitFor(() => {
      expect(screen.getByText(/Open in Telegram to View Your Tickets/i)).toBeInTheDocument();
      expect(screen.queryByText(/Missing or malformed Authorization header/i)).not.toBeInTheDocument();
    });
    expect(protectedCalls).toHaveLength(0);
  });

  it('19. TicketHistory handles 401 session expiration cleanly without exposing raw Authorization header errors', async () => {
    delete (window as unknown as { Telegram?: unknown }).Telegram;
    appQueryClient.clear();
    localStorage.setItem('tg_lottery_token', 'valid-shaped-but-rejected-token');

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/public-config')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ botUsername: 'AberaEqubBot' }),
        } as Response);
      }
      if (urlStr.includes('/me/active-hold')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ activeHold: null }) } as Response);
      }
      if (urlStr.includes('/me/tickets')) {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Missing or malformed Authorization header.' } }),
        } as Response);
      }
      if (urlStr.includes('/me')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ id: 'user-expired-1', telegramUserId: '123456', firstName: 'Miki', role: 'CUSTOMER' }),
        } as Response);
      }
      if (urlStr.includes('/lotteries')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockCampaign] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<App />);
    await screen.findAllByText('Ethiopian New Year Grand Draw');

    fireEvent.click(screen.getAllByRole('button', { name: 'My Tickets' })[0]!);

    await waitFor(() => {
      expect(screen.queryByText(/Missing or malformed Authorization header/i)).not.toBeInTheDocument();
      expect(
        screen.queryByText(/Telegram Session Expired|Open in Telegram to View Your Tickets/i),
      ).toBeInTheDocument();
    });
  });
});
