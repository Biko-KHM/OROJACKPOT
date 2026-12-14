// @vitest-environment jsdom
import './setup.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import App from '../src/App.js';
import { NumberGrid } from '../src/components/NumberGrid.js';
import { AdminDashboard } from '../src/components/admin/AdminDashboard.js';
import { SettingsView } from '../src/components/admin/SettingsView.js';
import { LanguageProvider } from '../src/context/LanguageContext.js';
import { api, clearClientCache, setStoredAdminSession, setStoredToken } from '../src/api/client.js';
import { appQueryClient } from '../src/lib/queryClient.js';
import { queryKeys } from '../src/lib/queryKeys.js';
import { applyRealtimeEvent, patchNumbersSummaryRanges } from '../src/lib/realtimeSync.js';
import type { AdminOverview, CampaignSummary, NumbersSummaryResponse, ReservationDetails } from '../src/types/index.js';

function createValidJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
}

const sampleCampaign: CampaignSummary = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'equb-gold-2026',
  title: 'Equb Gold Draw',
  description: 'Grand draw',
  prizeDescription: 'Apartment',
  ticketPriceMinor: '10000',
  numberStart: 1,
  numberEnd: 100,
  holdMinutes: 10,
  status: 'OPEN',
  totalNumbers: 100,
  reservedNumbers: 10,
  availableNumbers: 90,
};

describe('Performance Optimization & Real-Time Sync Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    clearClientCache();
    appQueryClient.clear();
    window.history.pushState(null, '', '/app');
  });

  it('eliminates duplicate startup /auth/telegram & dashboard calls under React StrictMode and preserves dashboard during navigation', async () => {
    const validJwt = createValidJwt({
      sub: 'user-fast-1',
      telegramUserId: '555111222',
      exp: Math.floor(Date.now() / 1000) + 900,
    });
    setStoredToken(validJwt);
    localStorage.setItem(
      'orojackpot_cached_user',
      JSON.stringify({
        id: 'user-fast-1',
        telegramUserId: '555111222',
        firstName: 'Hanna',
        username: 'hanna_tg',
        role: 'CUSTOMER',
      }),
    );

    const tgReadySpy = vi.fn();
    const tgExpandSpy = vi.fn();
    (window as unknown as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'auth_date=999999&user=%7B%22id%22%3A555111222%7D&hash=abc',
        initDataUnsafe: { user: { id: 555111222, first_name: 'Hanna' } },
        ready: tgReadySpy,
        expand: tgExpandSpy,
        BackButton: { isVisible: false, show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() },
        MainButton: { text: '', show: vi.fn(), hide: vi.fn(), enable: vi.fn(), disable: vi.fn(), showProgress: vi.fn(), hideProgress: vi.fn(), onClick: vi.fn(), offClick: vi.fn() },
      },
    };

    const counts: Record<string, number> = {};
    global.fetch = vi.fn().mockImplementation((url: string | URL | Request) => {
      const urlStr = url.toString();
      const key = urlStr.replace(/^https?:\/\/[^/]+/, '');
      counts[key] = (counts[key] || 0) + 1;

      if (key.includes('/public-config')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ botUsername: 'OrojackpotBot' }),
        } as Response);
      }
      if (key.includes('/me/active-hold')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ activeHold: null }),
        } as Response);
      }
      if (key.includes(`/lotteries/${sampleCampaign.id}/numbers-summary`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: sampleCampaign.id,
            totalNumbers: 100,
            counts: { available: 100, held: 0, pendingReview: 0, reserved: 0 },
            ranges: [{ start: 1, end: 100, status: 'AVAILABLE' }],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }
      if (key.endsWith('/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [sampleCampaign],
        } as Response);
      }
      if (key.includes('/me/tickets')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByText('Equb Gold Draw')).toBeInTheDocument();
    });

    // 1. Valid cached JWT + Telegram ID fast-path skips redundant POST /auth/telegram completely
    const authCalls = Object.entries(counts).filter(([k]) => k.includes('/auth/telegram'));
    expect(authCalls).toHaveLength(0);

    // 2. Telegram WebApp ready/expand invoked at most once even under React StrictMode
    expect(tgReadySpy.mock.calls.length).toBeLessThanOrEqual(1);
    expect(tgExpandSpy.mock.calls.length).toBeLessThanOrEqual(1);

    // 3. Deduplicated single startup requests
    const lotteryCalls = counts['/api/v1/lotteries'] ?? counts['/lotteries'] ?? 0;
    const holdCalls = counts['/api/v1/me/active-hold'] ?? counts['/me/active-hold'] ?? 0;
    expect(lotteryCalls).toBeLessThanOrEqual(1);
    expect(holdCalls).toBeLessThanOrEqual(1);

    // 4. Switch to My Tickets and back to Online House -> zero full-screen CustomLoader re-appears for campaigns
    fireEvent.click(screen.getByLabelText('My Tickets'));
    fireEvent.click(screen.getByLabelText('Online House'));
    expect(screen.getByText('Equb Gold Draw')).toBeInTheDocument();
    expect(screen.queryByText('Loading active Ekubs')).not.toBeInTheDocument();

    // 5. No manual Refresh button rendered on NumberGrid header
    fireEvent.click(screen.getByText('Equb Gold Draw'));
    await waitFor(() => {
      expect(screen.getByLabelText('Number 1, Status: AVAILABLE')).toBeInTheDocument();
    });
    expect(screen.queryByTitle('Refresh Availability')).not.toBeInTheDocument();
  });

  it('recovers cleanly from expired JWT (401) using single-flight Telegram token renewal', async () => {
    setStoredToken('expired-token-value');
    (window as unknown as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'auth_date=1000&user=%7B%22id%22%3A777%7D&hash=sig',
        initDataUnsafe: { user: { id: 777 } },
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };

    let authRenewalCount = 0;
    let activeToken = 'expired-token-value';

    global.fetch = vi.fn().mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/auth/telegram')) {
        authRenewalCount += 1;
        activeToken = 'fresh-renewed-jwt';
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            token: activeToken,
            user: { id: 'u-777', telegramUserId: '777', role: 'CUSTOMER' },
          }),
        } as Response);
      }

      const authHeader =
        init?.headers instanceof Headers
          ? init.headers.get('Authorization')
          : (init?.headers as Record<string, string> | undefined)?.Authorization;

      if (authHeader !== 'Bearer fresh-renewed-jwt') {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }),
        } as Response);
      }

      if (urlStr.includes('/me/active-hold')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ activeHold: null }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => [],
      } as Response);
    });

    const [holdRes, ticketsRes] = await Promise.all([
      api.getActiveHold({ forceRefresh: true }),
      api.getMyConfirmedTickets(),
    ]);

    expect(holdRes).toEqual({ activeHold: null });
    expect(ticketsRes).toEqual([]);
    // Concurrent 401 failures coalesce into ONE /auth/telegram renewal
    expect(authRenewalCount).toBe(1);
  });

  it('applies targeted Socket.IO cache updates in-place without invalidating unrelated datasets', () => {
    const lotteryId = sampleCampaign.id;
    const summarySeed: NumbersSummaryResponse = {
      lotteryId,
      totalNumbers: 100,
      counts: { available: 100, held: 0, pendingReview: 0, reserved: 0 },
      ranges: [{ start: 1, end: 100, status: 'AVAILABLE' }],
      cachedAt: '2026-12-07T10:00:00.000Z',
    };

    const patched = patchNumbersSummaryRanges(summarySeed, [5, 6], 'RESERVED');
    expect(patched.counts).toEqual({ available: 98, held: 0, pendingReview: 0, reserved: 2 });
    expect(patched.ranges).toEqual([
      { start: 1, end: 4, status: 'AVAILABLE' },
      { start: 5, end: 6, status: 'RESERVED' },
      { start: 7, end: 100, status: 'AVAILABLE' },
    ]);

    appQueryClient.setQueryData(queryKeys.numbersSummary(lotteryId), summarySeed);
    appQueryClient.setQueryData(queryKeys.openLotteries(), [sampleCampaign]);
    appQueryClient.setQueryData<ReservationDetails>(queryKeys.reservationDetail('res-1'), {
      id: 'res-1',
      publicReference: 'REF-1',
      lotteryId,
      status: 'PENDING_REVIEW',
      currency: 'ETB',
      unitPriceMinor: '10000',
      ticketCount: 1,
      totalAmountMinor: '10000',
      items: [{ id: 'it-1', numberValueSnapshot: 10, unitPriceMinor: '10000' }],
    });

    applyRealtimeEvent(appQueryClient, 'lottery:number-sold', {
      lotteryId,
      numbers: [5, 6],
      status: 'RESERVED',
    });
    expect(appQueryClient.getQueryData<NumbersSummaryResponse>(queryKeys.numbersSummary(lotteryId))?.counts.reserved).toBe(2);
    expect(appQueryClient.getQueryData<CampaignSummary[]>(queryKeys.openLotteries())?.[0]?.availableNumbers).toBe(98);

    applyRealtimeEvent(appQueryClient, 'payment:approved', {
      reservationId: 'res-1',
      submissionId: 'sub-1',
      lotteryId,
      numbers: [10],
      ticketCount: 1,
    });
    expect(appQueryClient.getQueryData<ReservationDetails>(queryKeys.reservationDetail('res-1'))?.status).toBe('CONFIRMED');
    expect(appQueryClient.getQueryData<NumbersSummaryResponse>(queryKeys.numbersSummary(lotteryId))?.counts.reserved).toBe(3);

    applyRealtimeEvent(
      appQueryClient,
      'wallet:updated',
      { userId: 'u-1', confirmedTicketsDelta: 2, totalSpentMinor: '20000' },
      { userId: 'u-1' },
    );
    expect(appQueryClient.getQueryData<{ confirmedTicketsDelta: number; totalSpentMinor?: string }>(queryKeys.wallet('u-1'))).toMatchObject({
      confirmedTicketsDelta: 2,
      totalSpentMinor: '20000',
    });

    applyRealtimeEvent(appQueryClient, 'lottery:winner-announced', {
      lotteryId,
      winningNumber: 10,
      prizeLabel: 'Apartment',
      winnerName: 'Dawit',
    });
    expect(appQueryClient.getQueryData<CampaignSummary[]>(queryKeys.openLotteries())?.[0]?.latestDraw).toMatchObject({
      winningNumber: 10,
      winnerName: 'Dawit',
    });

    applyRealtimeEvent(
      appQueryClient,
      'notification:new',
      { id: 'notif-1', type: 'PAYMENT_APPROVED', title: 'Approved', message: 'Confirmed!' },
      { userId: 'u-1' },
    );
    expect(appQueryClient.getQueryData<Array<{ id: string }>>(queryKeys.notifications('u-1'))).toHaveLength(1);

    // Real-time customer arrival event clears cached admin customer list only for admins
    appQueryClient.setQueryData(queryKeys.admin.overview(), { activeCampaignsCount: 1 });
    const invalidateSpy = vi.spyOn(appQueryClient, 'invalidateQueries');
    applyRealtimeEvent(
      appQueryClient,
      'customers:updated',
      { userId: 'cust-new-1', source: 'bot', isNew: true },
      { isAdmin: false },
    );
    expect(invalidateSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: queryKeys.admin.overview() }),
    );
    applyRealtimeEvent(
      appQueryClient,
      'customers:updated',
      { userId: 'cust-new-1', source: 'bot', isNew: true },
      { isAdmin: true },
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: queryKeys.admin.overview() }),
    );

    applyRealtimeEvent(
      appQueryClient,
      'public-config:updated',
      { customerSupportTelegram: '@newsupport', telegramChannelId: '@bikoandlami' },
      { isAdmin: false },
    );
    expect(appQueryClient.getQueryData<{ customerSupportTelegram?: string }>(queryKeys.publicConfig())).toMatchObject({
      customerSupportTelegram: '@newsupport',
    });
    invalidateSpy.mockRestore();
  });

  it('re-mounting NumberGrid serves warm cache immediately without flashing spinner and AdminDashboard avoids startup request stampede', async () => {
    const fetchSpy = vi.fn().mockImplementation((url: string | URL | Request) => {
      const urlStr = url.toString();
      if (urlStr.includes('/numbers-summary')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            lotteryId: sampleCampaign.id,
            totalNumbers: 100,
            counts: { available: 100, held: 0, pendingReview: 0, reserved: 0 },
            ranges: [{ start: 1, end: 100, status: 'AVAILABLE' }],
            cachedAt: new Date().toISOString(),
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/overview')) {
        const overview: AdminOverview = {
          activeCampaignsCount: 1,
          totalTicketsSold: 10,
          totalRevenueMinor: '100000',
          pendingReviewsCount: 2,
          failedOutboxCount: 0,
          totalCustomersCount: 5,
        };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => overview,
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
    });
    global.fetch = fetchSpy;

    const firstMount = render(
      <LanguageProvider>
        <NumberGrid
          campaign={sampleCampaign}
          selectedNumbers={[]}
          onToggleNumber={vi.fn()}
          onBack={vi.fn()}
          onCheckout={vi.fn()}
        />
      </LanguageProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Number 1, Status: AVAILABLE')).toBeInTheDocument();
    });
    firstMount.unmount();

    // Re-mounting same campaign displays cached grid synchronously with 0 loader
    render(
      <LanguageProvider>
        <NumberGrid
          campaign={sampleCampaign}
          selectedNumbers={[]}
          onToggleNumber={vi.fn()}
          onBack={vi.fn()}
          onCheckout={vi.fn()}
        />
      </LanguageProvider>,
    );
    expect(screen.getByLabelText('Number 1, Status: AVAILABLE')).toBeInTheDocument();

    // AdminDashboard startup shares /admin/overview query and does NOT eagerly stampede unused tabs
    setStoredAdminSession('admin-session-jwt');
    fetchSpy.mockClear();
    render(
      <AdminDashboard
        admin={{ id: 'adm-1', email: 'admin@test.com', role: 'SUPERADMIN' }}
        onLogout={vi.fn()}
        onSwitchToMiniApp={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Platform Operations & KPIs')).toBeInTheDocument();
    });

    // Wait past the old 350ms stampede window to confirm unused endpoints were NOT fetched
    await new Promise((r) => setTimeout(r, 400));
    const adminRequestedUrls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(adminRequestedUrls.every((u) => u.includes('/admin/overview'))).toBe(true);
    expect(adminRequestedUrls.length).toBe(1);
    expect(screen.queryByText('Refresh Metrics')).not.toBeInTheDocument();
  });

  it('Create Staff Account supports Telegram ID or @Username, shows instant button loading feedback, displays inline modal errors, and avoids slow blocking settings refetch', async () => {
    setStoredAdminSession('admin-session-jwt');

    let resolveCreate: ((val: Response) => void) | null = null;
    let settingsFetchCount = 0;

    global.fetch = vi.fn().mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings') && (!init?.method || init.method === 'GET')) {
        settingsFetchCount += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: false,
            dualApprovalThresholdMinor: '1000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
          }),
        } as Response);
      }
      if (urlStr.endsWith('/admin/users') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        if (body.username === 'taken_user') {
          return Promise.resolve({
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: 'USERNAME_EXISTS', message: 'Telegram @taken_user is already linked.' },
            }),
          } as Response);
        }
        return new Promise<Response>((resolve) => {
          resolveCreate = resolve;
        });
      }
      if (urlStr.includes('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<SettingsView currentAdmin={{ id: 'adm-root', email: 'root@test.com', role: 'SUPERADMIN' }} />);
    fireEvent.click(await screen.findByRole('tab', { name: /Operators/i }));
    fireEvent.click(await screen.findByText(/Add Admin \/ Operator/i));

    // Toggle to @Username mode, fill mandatory First/Last Name, and test inline error inside modal
    fireEvent.click(screen.getByRole('button', { name: '@Username' }));
    const idInput = screen.getByPlaceholderText('e.g. @lami_operator');
    fireEvent.change(idInput, { target: { value: '@taken_user' } });
    fireEvent.change(screen.getByPlaceholderText('operator@lottery.et'), { target: { value: 'lami@test.com' } });
    fireEvent.change(screen.getByPlaceholderText('At least 8 characters'), { target: { value: 'llllllll' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. Dawit'), { target: { value: 'Lami' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. Bekele'), { target: { value: 'Getch' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Telegram @taken_user is already linked.');
    });

    // Submit valid @username and verify immediate loading label + fast optimistic completion without extra /admin/settings fetch
    const settingsBeforeCreate = settingsFetchCount;
    fireEvent.change(idInput, { target: { value: '@lami_fresh' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Creating Account\.\.\./i })).toBeDisabled();
    });

    resolveCreate?.({
      ok: true,
      status: 201,
      json: async () => ({
        id: 'new-op-1',
        email: 'lami@test.com',
        firstName: 'Lami',
        lastName: 'Getch',
        telegramUserId: '990000000000123',
        username: 'lami_fresh',
        role: 'ADMIN',
        totpSecret: 'SECRET',
        mustChangePassword: true,
      }),
    } as Response);

    await waitFor(() => {
      expect(screen.getByText(/Staff account created for lami@test.com/i)).toBeInTheDocument();
    });
    expect(settingsFetchCount).toBe(settingsBeforeCreate);
  });
});
