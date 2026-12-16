// @vitest-environment jsdom
import './setup.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import React from 'react';
import { AdminLogin } from '../src/components/admin/AdminLogin.js';
import { AdminDashboard } from '../src/components/admin/AdminDashboard.js';
import { PaymentReviewsView } from '../src/components/admin/PaymentReviewsView.js';
import { CampaignsView } from '../src/components/admin/CampaignsView.js';
import { SettingsView } from '../src/components/admin/SettingsView.js';
import { InventoryView } from '../src/components/admin/InventoryView.js';
import { ForceChangePassword } from '../src/components/admin/ForceChangePassword.js';
import { AdminUser, AdminOverview, AdminLottery, PaymentSubmissionReviewItem } from '../src/types/index.js';
import { appQueryClient } from '../src/lib/queryClient.js';
import { applyRealtimeEvent } from '../src/lib/realtimeSync.js';
import {
  clearClientCache,
  setStoredAdminSession,
  getStoredAdminSession,
  ADMIN_IDLE_TIMEOUT_MS,
  ADMIN_SESSION_EXPIRED_EVENT,
} from '../src/api/client.js';

const mockSuperadmin: AdminUser = {
  id: 'admin-uuid-1',
  email: 'superadmin@lottery.et',
  role: 'SUPERADMIN',
  username: 'superadmin',
  firstName: 'Super',
  lastName: 'Admin',
};

const mockOperator: AdminUser = {
  id: 'admin-uuid-2',
  email: 'operator@lottery.et',
  role: 'ADMIN',
  username: 'operator',
  firstName: 'Dawit',
  lastName: 'Bekele',
};

const mockOverview: AdminOverview = {
  activeCampaignsCount: 3,
  totalTicketsSold: 1250,
  totalRevenueMinor: '31250000', // 312,500.00 ETB
  pendingReviewsCount: 4,
  failedOutboxCount: 0,
  totalCustomersCount: 890,
};

const mockCampaignDraft: AdminLottery = {
  id: 'camp-draft-1',
  slug: 'test-draft',
  title: 'Test Draft Campaign',
  prizeDescription: 'Toyota Land Cruiser',
  ticketPriceMinor: '25000',
  numberStart: 0,
  numberEnd: 999,
  holdMinutes: 10,
  status: 'DRAFT',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockSubmission: PaymentSubmissionReviewItem = {
  id: 'sub-review-1',
  reservationId: 'res-rev-1',
  submittedBy: 'user-1',
  originalFilename: 'telebirr_receipt.jpg',
  mimeType: 'image/jpeg',
  fileSizeBytes: '124000',
  fileSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  claimedAmountMinor: '25000',
  paymentReference: 'CBE-TX-984210',
  status: 'SUBMITTED',
  createdAt: new Date().toISOString(),
  reservation: {
    id: 'res-rev-1',
    publicReference: 'RES-ETHIO-984210',
    totalAmountMinor: '25000',
    ticketCount: 3,
    ticketNumbers: [1, 6, 8],
    status: 'PENDING_REVIEW',
    lotteryTitle: 'Ethiopian New Year Grand Draw',
    customerUsername: 'abebe123',
    customerTelegramId: '987654321',
  },
  reviews: [],
};

describe('Step 10: Admin Dashboard & Verification Engine', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    clearClientCache();
  });

  it('1. Direct admin login: credentials form authenticates directly and calls onLoginSuccess', async () => {
    const loginMock = vi.fn();

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/admin/auth/login') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            csrfToken: 'csrf-secret-token-123',
            user: mockSuperadmin,
          }),
        } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<AdminLogin onLoginSuccess={loginMock} />);

    expect(screen.getByText('Operator & Admin Portal')).toBeInTheDocument();
    expect(screen.getByText(/Abera Hailu House Equb Management System/i)).toBeInTheDocument();

    // Fill credentials
    const emailInput = screen.getByPlaceholderText('admin@lottery.et');
    const passwordInput = screen.getByPlaceholderText('••••••••••••');

    fireEvent.change(emailInput, { target: { value: 'superadmin@lottery.et' } });
    fireEvent.change(passwordInput, { target: { value: 'CorrectPassword123!' } });

    const signInBtn = screen.getByRole('button', { name: /Sign In/i });
    fireEvent.click(signInBtn);

    await waitFor(() => {
      expect(loginMock).toHaveBeenCalledWith(mockSuperadmin);
    });
  });

  it('1b. Admin Login: toggles password visibility and renders saved accounts quick-switch', async () => {
    localStorage.setItem(
      'tg_admin_saved_accounts',
      JSON.stringify([
        { email: 'operator@lottery.et', role: 'ADMIN', name: 'Dawit Bekele', lastUsedAt: Date.now() },
      ]),
    );

    render(<AdminLogin onLoginSuccess={vi.fn()} />);

    const card = screen.getByTestId('admin-login-card');
    expect(card.className).toContain('max-w-[400px]');
    expect(card.className).toContain('p-4');

    // Check saved accounts section
    expect(screen.getAllByText(/Saved Accounts/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('operator@lottery.et')).toBeInTheDocument();

    const passwordInput = screen.getByPlaceholderText('••••••••••••') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    // Click "See" button
    const toggleBtn = screen.getByTestId('toggle-password-btn');
    fireEvent.click(toggleBtn);

    expect(passwordInput.type).toBe('text');

    // Click "Hide" button
    fireEvent.click(toggleBtn);

    expect(passwordInput.type).toBe('password');
  });


  it('2. Admin Overview displays database KPI metrics, revenue in ETB, and recent approved payments with approver', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/overview')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ...mockOverview,
            recentApprovedPayments: [
              {
                id: 'sub-ov-1',
                reservationId: 'res-ov-1',
                publicReference: 'RES-OV-101',
                lotteryTitle: 'Abbaa Carraa',
                customerUsername: 'Milk2992',
                customerFirstName: 'Milk',
                customerTelegramId: '807034954',
                ticketCount: 4,
                totalAmountMinor: '200000',
                approvedAt: '2026-12-09T10:05:00.000Z',
                approvedBy: {
                  id: 'sa-1',
                  displayName: 'Lami Getch',
                  username: 'lami_sa',
                  email: 'laml@gmail.com',
                  role: 'SUPERADMIN',
                  decision: 'APPROVED',
                  reviewedAt: '2026-12-09T10:05:00.000Z',
                },
              },
            ],
          }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
    });

    render(
      <AdminDashboard
        admin={mockSuperadmin}
        onLogout={vi.fn()}
        onSwitchToMiniApp={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Total Confirmed Revenue')).toBeInTheDocument();
      expect(screen.queryByText('Platform Operations & KPIs')).not.toBeInTheDocument();
      expect(screen.queryByText(/Real-time aggregate data synchronized automatically/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Settled Bank & Telebirr transfers/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Across all active & completed campaigns/i)).not.toBeInTheDocument();
      expect(screen.getByText(/312,500.00 ETB/)).toBeInTheDocument();
      expect(screen.getAllByText('4').length).toBeGreaterThanOrEqual(1); // pending reviews badge + KPI card
      expect(screen.getByText('Recent Approved Payments')).toBeInTheDocument();
      expect(screen.getByText('RES-OV-101')).toBeInTheDocument();
      expect(screen.getByText('Lami Getch')).toBeInTheDocument();
      // Desktop PC view keeps the Audit Trail & Fraud Prevention banner (hidden lg:flex hides on <1024px)
      const desktopAuditBanner = screen.getByText(/Audit Trail & Fraud Prevention Active/i).closest('.fulus-card');
      expect(desktopAuditBanner).toHaveClass('hidden', 'lg:flex');
      expect(screen.getByText('Mandatory Bank Statement Verification')).toBeInTheDocument();
    });

    // When opened inside Telegram Mini App, hide the Audit Trail / Mandatory Bank Statement Verification card completely
    const prevTelegram = (window as unknown as { Telegram?: unknown }).Telegram;
    (window as unknown as { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'user=%7B%22id%22%3A123%7D', platform: 'android' },
    };
    try {
      cleanup();
      render(
        <AdminDashboard
          admin={mockSuperadmin}
          onLogout={vi.fn()}
          onSwitchToMiniApp={vi.fn()}
        />,
      );
      await waitFor(() => {
        expect(screen.getByText('Total Confirmed Revenue')).toBeInTheDocument();
      });
      expect(screen.queryByText(/Audit Trail & Fraud Prevention Active/i)).not.toBeInTheDocument();
      expect(screen.queryByText('Mandatory Bank Statement Verification')).not.toBeInTheDocument();
    } finally {
      if (prevTelegram === undefined) {
        delete (window as unknown as { Telegram?: unknown }).Telegram;
      } else {
        (window as unknown as { Telegram?: unknown }).Telegram = prevTelegram;
      }
    }
  });

  it('3. Mandatory Bank Statement Verification (Requirement FR-21): Approve button is disabled until checkbox is ticked', async () => {
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/admin/payment-submissions') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, status: 'APPROVED' }),
        } as Response);
      }

      if (urlStr.includes('/evidence-url')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            downloadUrl: 'https://storage.private/receipt.jpg',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            mimeType: 'image/jpeg',
          }),
        } as Response);
      }

      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockSubmission],
        } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<PaymentReviewsView />);

    // Wait for submission to appear
    await waitFor(() => {
      expect(screen.getByText('RES-ETHIO-984210')).toBeInTheDocument();
      expect(screen.getByText('CBE-TX-984210')).toBeInTheDocument();
    });

    // Click "Review Submission"
    const reviewBtn = screen.getByRole('button', { name: /Review Submission/i });
    fireEvent.click(reviewBtn);

    // Modal opens
    await waitFor(() => {
      expect(screen.getByText(/I confirm I have compared this evidence/i)).toBeInTheDocument();
      expect(screen.getByText('Reserved Tickets:')).toBeInTheDocument();
      expect(screen.getByText('1, 6, 8')).toBeInTheDocument();
      expect(screen.queryByText(/Claimed Amount:/i)).not.toBeInTheDocument();
    });

    // Check that "Approve Tickets" is initially disabled
    const approveBtn = screen.getByRole('button', { name: /Approve Tickets/i });
    expect(approveBtn).toBeDisabled();

    // Tick mandatory confirmation checkbox
    const confirmCheckbox = screen.getByRole('checkbox', {
      name: /I confirm I have compared this evidence with the actual CBE \/ Telebirr bank record/i,
    });
    fireEvent.click(confirmCheckbox);

    // Now Approve button must be enabled
    expect(approveBtn).toBeEnabled();

    // Click approve
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(screen.getByText(/approved successfully/i)).toBeInTheDocument();
    });
  });

  it('4. Rejection requires a mandatory reason (FR-17) and calls reject endpoint', async () => {
    let rejectCalled = false;

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/reject') && options?.method === 'POST') {
        rejectCalled = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, status: 'REJECTED' }),
        } as Response);
      }

      if (urlStr.includes('/evidence-url')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            downloadUrl: 'https://storage.private/receipt.jpg',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            mimeType: 'image/jpeg',
          }),
        } as Response);
      }

      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockSubmission],
        } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<PaymentReviewsView />);

    await waitFor(() => {
      expect(screen.getByText('RES-ETHIO-984210')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Review Submission/i }));

    const rejectBtn = await screen.findByRole('button', { name: /Reject Submission/i });
    fireEvent.click(rejectBtn);

    // Rejection reason modal prompt appears
    await waitFor(() => {
      expect(screen.getByText(/A clear rejection reason is mandatory/i)).toBeInTheDocument();
    });

    const confirmRejectBtn = screen.getByRole('button', { name: /Confirm Rejection/i });
    expect(confirmRejectBtn).toBeDisabled();

    // Type non-empty reason
    const reasonInput = screen.getByPlaceholderText(/Transaction reference not found on bank statement/i);
    fireEvent.change(reasonInput, { target: { value: 'Reference code CBE-TX-984210 not in CBE settlement statement' } });

    expect(confirmRejectBtn).toBeEnabled();
    fireEvent.click(confirmRejectBtn);

    await waitFor(() => {
      expect(rejectCalled).toBe(true);
    });
  });

  it('5. Role Restrictions: SUPERADMIN can configure dual approval and view add user controls; ADMIN sees read-only banner', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: true,
            dualApprovalThresholdMinor: '5000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 'u-1',
              role: 'SUPERADMIN',
              email: 'superadmin@lottery.et',
              firstName: 'Super',
              lastName: 'Admin',
              isBlocked: false,
              lockedUntil: null,
              createdAt: new Date().toISOString(),
            },
          ],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    // Test with OPERATOR (ADMIN role)
    const { rerender } = render(<SettingsView currentAdmin={mockOperator} />);

    await waitFor(() => {
      expect(screen.getByText(/Role: ADMIN \(Read-Only Settings\)/i)).toBeInTheDocument();
      // Default tab is Channels; switch to Operators tab and verify Add Admin is absent for ADMIN role
      expect(screen.getByRole('tab', { name: /Channels/i })).toHaveAttribute('aria-selected', 'true');
    });

    fireEvent.click(screen.getByRole('tab', { name: /Operators/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Add Admin \/ Operator/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Channels & Support Configuration/i)).not.toBeInTheDocument();
    });

    // Rerender with SUPERADMIN
    rerender(<SettingsView currentAdmin={mockSuperadmin} />);

    await waitFor(() => {
      expect(screen.queryByText(/Read-Only Settings/i)).not.toBeInTheDocument();
      expect(screen.getByText(/Add Admin \/ Operator/i)).toBeInTheDocument();
    });

    // Switch back to Channels tab -> Save Platform Settings is visible and Operators table hides
    fireEvent.click(screen.getByRole('tab', { name: /Channels/i }));
    await waitFor(() => {
      expect(screen.getByText(/Save Platform Settings/i)).toBeInTheDocument();
      expect(screen.queryByText(/Add Admin \/ Operator/i)).not.toBeInTheDocument();
    });
  });

  it('5b. Group Moderation Toggles: clicking Moderation top tab shows instant switches and updates settings via PATCH', async () => {
    const patchCalls: Array<Record<string, unknown>> = [];

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings') && options?.method === 'PATCH') {
        const body = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        patchCalls.push(body);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: false,
            dualApprovalThresholdMinor: '1000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
            autoDeleteLinks: body.autoDeleteLinks ?? true,
            autoDeleteJoinLeave: body.autoDeleteJoinLeave ?? true,
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/settings')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: false,
            dualApprovalThresholdMinor: '1000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
            autoDeleteLinks: true,
            autoDeleteJoinLeave: true,
          }),
        } as Response);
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

    render(<SettingsView currentAdmin={mockSuperadmin} />);

    // Switch to the Moderation top tab
    const moderationTab = await screen.findByRole('tab', { name: /Moderation/i });
    fireEvent.click(moderationTab);

    const linkSwitch = await screen.findByRole('switch', {
      name: /Toggle Auto-Delete Member Spam Links/i,
    });
    const joinLeaveSwitch = await screen.findByRole('switch', {
      name: /Toggle Auto-Delete Join and Leave Notices/i,
    });

    expect(linkSwitch).toHaveAttribute('aria-checked', 'true');
    expect(joinLeaveSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/Diagnostics & Webhook Status/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Verify Webhook/i })).not.toBeInTheDocument();

    fireEvent.click(linkSwitch);
    await waitFor(() => {
      expect(patchCalls.some((p) => p.autoDeleteLinks === false)).toBe(true);
      expect(linkSwitch).toHaveAttribute('aria-checked', 'false');
    });

    fireEvent.click(joinLeaveSwitch);
    await waitFor(() => {
      expect(patchCalls.some((p) => p.autoDeleteJoinLeave === false)).toBe(true);
      expect(joinLeaveSwitch).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('5c. Channel Broadcast Time Interval: SUPERADMIN can select preset or custom hours interval and save via PATCH /admin/settings', async () => {
    const patchCalls: Array<Record<string, unknown>> = [];

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings') && options?.method === 'PATCH') {
        const body = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        patchCalls.push(body);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: false,
            dualApprovalThresholdMinor: '1000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
            telegramChannelId: '@abera_ekub',
            channelAutopostIntervalMinutes: body.channelAutopostIntervalMinutes ?? 0,
            autoDeleteLinks: true,
            autoDeleteJoinLeave: true,
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/settings')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            dualApprovalRequired: false,
            dualApprovalThresholdMinor: '1000000',
            reviewEscalationDelayMinutes: 120,
            maintenanceMode: false,
            customerSupportTelegram: '@Support',
            telegramChannelId: '@abera_ekub',
            channelAutopostIntervalMinutes: 0,
            autoDeleteLinks: true,
            autoDeleteJoinLeave: true,
          }),
        } as Response);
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

    render(<SettingsView currentAdmin={mockSuperadmin} />);

    const intervalSelect = (await screen.findByLabelText(/Auto-Post Time Interval/i)) as HTMLSelectElement;
    expect(intervalSelect.value).toBe('0');

    // Switch to custom hours and type 3 hours (180 minutes)
    fireEvent.change(intervalSelect, { target: { value: 'custom' } });
    const customInput = await screen.findByLabelText(/Custom Auto-Post Interval \(Hours\)/i);
    fireEvent.change(customInput, { target: { value: '3' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Platform Settings/i }));

    await waitFor(() => {
      expect(patchCalls.some((p) => p.channelAutopostIntervalMinutes === 180)).toBe(true);
    });
  });

  it('6. Sidebar navigation: clicking every sidebar button routes to its specified view for Superadmin and Coordinator', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();

      if (urlStr.includes('/admin/overview')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => mockOverview,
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
          json: async () => [mockCampaignDraft],
        } as Response);
      }

      if (urlStr.includes('/admin/draws')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      if (urlStr.includes('/admin/refunds')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ refunds: [], total: 0 }),
        } as Response);
      }

      if (urlStr.includes('/admin/inventory')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockSubmission],
        } as Response);
      }

      if (urlStr.includes('/admin/reservations')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      if (urlStr.includes('/admin/customers')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      if (urlStr.includes('/admin/outbox/failed')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ events: [], total: 0 }),
        } as Response);
      }

      if (urlStr.includes('/admin/audit-logs')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      if (urlStr.includes('/admin/settings')) {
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

      if (urlStr.includes('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(
      <AdminDashboard
        admin={mockSuperadmin}
        onLogout={vi.fn()}
        onSwitchToMiniApp={vi.fn()}
      />,
    );

    // Initial view: Dashboard / Overview
    await waitFor(() => {
      expect(screen.getByText('Total Confirmed Revenue')).toBeInTheDocument();
    });

    // 1. Click "Campaigns"
    fireEvent.click(screen.getByRole('button', { name: /Campaigns/i }));
    await waitFor(() => {
      expect(screen.queryByText('Campaign Manager')).not.toBeInTheDocument();
      expect(screen.getByText('Create a Online House')).toBeInTheDocument();
    });

    // 2. Verify "Draws & Winners" and "Refunds" are removed from sidebar
    expect(screen.queryByRole('button', { name: /Draws & Winners/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Refunds$/i })).not.toBeInTheDocument();

    // 4. Click "Inventory"
    fireEvent.click(screen.getByRole('button', { name: /^Inventory$/i }));
    await waitFor(() => {
      expect(screen.queryByText('Number Inventory Inspector')).not.toBeInTheDocument();
      expect(screen.queryByText(/Inspect live claims/i)).not.toBeInTheDocument();
      expect(screen.getByText('Selected Campaign')).toBeInTheDocument();
    });

    // 5. Click "Payment Reviews"
    fireEvent.click(screen.getByRole('button', { name: /Payment Reviews/i }));
    await waitFor(() => {
      expect(screen.queryByText('Payment Evidence Reviews')).not.toBeInTheDocument();
      expect(screen.getByText('Categorize by Campaign')).toBeInTheDocument();
    });

    // 6. Verify "Reservations" / "Ticket Ledger" is removed from navigation
    expect(screen.queryByRole('button', { name: /Reservations|Ticket Ledger/i })).not.toBeInTheDocument();

    // 7. Click "Customers"
    fireEvent.click(screen.getByRole('button', { name: /Customers/i }));
    await waitFor(() => {
      expect(screen.getByText('Customer Accounts & Activity')).toBeInTheDocument();
      expect(screen.queryByText(/Registered Telegram players/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /With Tickets/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Active Holds/i })).not.toBeInTheDocument();
    });

    // 8. Verify "Outbox Queue" is removed from sidebar
    expect(screen.queryByRole('button', { name: /Outbox Queue/i })).not.toBeInTheDocument();

    // 8. Verify "Audit Trail" is removed from sidebar
    expect(screen.queryByRole('button', { name: /Audit Trail/i })).not.toBeInTheDocument();

    // 10. Click "Settings"
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    await waitFor(() => {
      expect(screen.getByText('Platform Settings & Security')).toBeInTheDocument();
    });

    // 11. Click "Dashboard" back
    fireEvent.click(screen.getByRole('button', { name: /Dashboard/i }));
    await waitFor(() => {
      expect(screen.getByText('Total Confirmed Revenue')).toBeInTheDocument();
    });
  });

  it('6b. Mobile Viewport: renders bottom navigation bar matching mobile design and hides desktop sidebar', async () => {
    // Simulate mobile viewport (e.g. smartphone or Telegram Mini App)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
    window.dispatchEvent(new Event('resize'));

    const onLogoutMock = vi.fn();
    const onSwitchMock = vi.fn();

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/overview')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => mockOverview,
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
    });

    render(
      <AdminDashboard
        admin={mockSuperadmin}
        onLogout={onLogoutMock}
        onSwitchToMiniApp={onSwitchMock}
      />,
    );

    // Desktop sidebar must NOT be rendered on mobile
    expect(screen.queryByRole('navigation', { name: /Admin Desktop Sidebar/i })).not.toBeInTheDocument();

    // Mobile bottom navigation bar MUST be rendered
    const mobileNav = screen.getByRole('navigation', { name: /Admin Mobile Navigation/i });
    expect(mobileNav).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Collapse sidebar|Expand sidebar/i })).not.toBeInTheDocument();

    // Verify quick action buttons exist on mobile header with informative labels (only App + Logout)
    const customerViewBtn = screen.getByRole('button', { name: /Customer View/i });
    const logoutBtn = screen.getByRole('button', { name: /Logout/i });
    expect(customerViewBtn).toHaveTextContent('App');
    expect(logoutBtn).toHaveTextContent('Logout');
    fireEvent.click(customerViewBtn);
    expect(onSwitchMock).toHaveBeenCalled();

    // Test clicking mobile bottom nav item
    fireEvent.click(screen.getByRole('button', { name: /Campaigns/i }));
    await waitFor(() => {
      expect(screen.getByText('Create a Online House')).toBeInTheDocument();
    });

    // Reset window width back to desktop
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1024 });
    window.dispatchEvent(new Event('resize'));
  });

  it('6c. Desktop Viewport: collapses desktop sidebar into icon-only rail when toggle clicked and restores labels on expand', async () => {
    window.localStorage.removeItem('admin_sidebar_collapsed');
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 });
    window.dispatchEvent(new Event('resize'));

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/overview')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => mockOverview,
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaignDraft],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
    });

    try {
      render(
        <AdminDashboard
          admin={mockSuperadmin}
          onLogout={vi.fn()}
          onSwitchToMiniApp={vi.fn()}
        />,
      );

      const desktopSidebar = await screen.findByRole('navigation', { name: /Admin Desktop Sidebar/i });
      expect(desktopSidebar).toHaveAttribute('data-collapsed', 'false');
      expect(desktopSidebar).toHaveTextContent('Campaigns');
      expect(desktopSidebar).toHaveTextContent('Customer View');

      // Click Collapse sidebar icon button
      const collapseBtn = screen.getByRole('button', { name: /Collapse sidebar/i });
      fireEvent.click(collapseBtn);

      expect(desktopSidebar).toHaveAttribute('data-collapsed', 'true');
      expect(desktopSidebar.className).toContain('w-[68px]');
      // Text labels are hidden in icon-only rail, while icon buttons keep accessible labels & work cleanly
      expect(desktopSidebar).not.toHaveTextContent('Customer View');
      expect(desktopSidebar).not.toHaveTextContent('Settings');

      fireEvent.click(screen.getByRole('button', { name: /^Campaigns$/i }));
      expect(await screen.findByText('Create a Online House')).toBeInTheDocument();

      // Click Expand sidebar to restore full labels
      const expandBtn = screen.getByRole('button', { name: /Expand sidebar/i });
      fireEvent.click(expandBtn);
      expect(desktopSidebar).toHaveAttribute('data-collapsed', 'false');
      expect(desktopSidebar).toHaveTextContent('Campaigns');
      expect(desktopSidebar).toHaveTextContent('Customer View');
    } finally {
      window.localStorage.removeItem('admin_sidebar_collapsed');
    }
  });

  it('7. SettingsView Add Admin Modal provides role selection for both ADMIN and SUPERADMIN', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings')) {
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
      if (urlStr.includes('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<SettingsView currentAdmin={mockSuperadmin} />);

    fireEvent.click(await screen.findByRole('tab', { name: /Operators/i }));

    await waitFor(() => {
      expect(screen.getByText(/Add Admin \/ Operator/i)).toBeInTheDocument();
    });

    // Open Modal
    fireEvent.click(screen.getByText(/Add Admin \/ Operator/i));

    await waitFor(() => {
      expect(screen.getByText('Authority Role *')).toBeInTheDocument();
      expect(screen.getByText('Operator & Payment Reviewer')).toBeInTheDocument();
      expect(screen.getByText('Full Platform & Settings Control')).toBeInTheDocument();
      expect(screen.getByText('SUPERADMIN')).toBeInTheDocument();
    });

    // First Name & Last Name must be mandatory before calling POST /admin/users
    const firstNameInput = screen.getByPlaceholderText('e.g. Dawit') as HTMLInputElement;
    const lastNameInput = screen.getByPlaceholderText('e.g. Bekele') as HTMLInputElement;
    expect(firstNameInput).toBeRequired();
    expect(lastNameInput).toBeRequired();

    fireEvent.change(screen.getByPlaceholderText('e.g. 6488956493 or @username'), {
      target: { value: '6488956493' },
    });
    fireEvent.change(screen.getByPlaceholderText('operator@lottery.et'), {
      target: { value: 'dawit@lottery.et' },
    });
    fireEvent.change(screen.getByPlaceholderText('At least 8 characters'), {
      target: { value: 'Secret123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    expect(await screen.findByText(/Please enter both First Name and Last Name\./i)).toBeInTheDocument();
  });

  it('8. ForceChangePassword renders mandatory update screen, enforces password validation, and calls change-password API', async () => {
    const changePasswordMock = vi.fn();
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/auth/change-password') && options?.method === 'POST') {
        changePasswordMock(JSON.parse(options.body as string));
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, message: 'Password updated' }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    const successMock = vi.fn();
    const logoutMock = vi.fn();

    const pendingAdmin: AdminUser = {
      ...mockOperator,
      mustChangePassword: true,
    };

    render(
      <ForceChangePassword
        admin={pendingAdmin}
        onSuccess={successMock}
        onLogout={logoutMock}
      />
    );

    expect(screen.getByText(/Mandatory Password Update/i)).toBeInTheDocument();
    expect(screen.getByText(/First Login Security Requirement/i)).toBeInTheDocument();

    const submitBtn = screen.getByRole('button', { name: /Update Password & Enter Portal/i });
    expect(submitBtn).toBeDisabled();

    expect(screen.getByText('At least 4 characters in length')).toBeInTheDocument();
    expect(screen.getByText('Passwords match')).toBeInTheDocument();
    expect(screen.queryByText(/Contains at least one number/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Contains special character/i)).not.toBeInTheDocument();

    // Fill new password (simple 4+ character pass supported)
    const newPassInput = screen.getByPlaceholderText(/At least 4 characters/i);
    const confirmPassInput = screen.getByPlaceholderText(/Repeat new password/i);

    fireEvent.change(newPassInput, { target: { value: 'pass' } });
    fireEvent.change(confirmPassInput, { target: { value: 'pass' } });

    expect(submitBtn).not.toBeDisabled();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(changePasswordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          newPassword: 'pass',
        })
      );
    });
  });

  it('9. Payment Reviews: categorizes payments by campaign cards, provides structured table, and switches between To Be Approved and Payment History', async () => {
    const multiSubmissions: PaymentSubmissionReviewItem[] = [
      {
        ...mockSubmission,
        id: 'sub-camp-1',
        reservation: {
          ...mockSubmission.reservation,
          id: 'res-camp-1',
          publicReference: 'RES-CAMP-111111',
          lotteryTitle: 'Abbaa Carraa Lotu',
        },
      },
      {
        ...mockSubmission,
        id: 'sub-camp-2',
        status: 'APPROVED',
        reservation: {
          ...mockSubmission.reservation,
          id: 'res-camp-2',
          publicReference: 'RES-CAMP-222222',
          lotteryTitle: 'Admin Review Campaign',
        },
      },
    ];

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => multiSubmissions,
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<PaymentReviewsView />);

    // 1. Verify Campaign Categorization Dropdown exists and removed header/subtitles stay hidden
    await waitFor(() => {
      expect(screen.getByText('Categorize by Campaign')).toBeInTheDocument();
      expect(screen.getAllByText('All Campaigns').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('Abbaa Carraa Lotu').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('Admin Review Campaign').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByText('Payment Evidence Reviews')).not.toBeInTheDocument();
    expect(screen.queryByText(/Audit customer proof/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing payments across all/i)).not.toBeInTheDocument();

    // 2. Verify Expected ETB Volume, Fraud Alerts, and Filtered Queue are removed; summary buttons & Reference header exist
    expect(screen.queryByText(/Expected ETB Volume/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Fraud Alerts$/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Filtered Queue')).not.toBeInTheDocument();
    expect(screen.queryByText('Customer')).not.toBeInTheDocument();
    expect(screen.getByText('Reference')).toBeInTheDocument();
    expect(screen.getByText('Campaign')).toBeInTheDocument();
    expect(screen.getByText('Tickets & Total')).toBeInTheDocument();
    expect(screen.getByText('Status & Flags')).toBeInTheDocument();
    expect(screen.getByText('Submitted At')).toBeInTheDocument();

    // Verify customer username and Telegram ID are hidden from the payment table rows
    expect(screen.queryByText(/@campuser1/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/TG: 111111/i)).not.toBeInTheDocument();

    // 3. Verify compact summary buttons (Total Approved Today / To Be Approved) & tabs
    const approvedTodayBtn = screen.getByRole('button', { name: /Total Approved Today/i });
    const pendingButtons = screen.getAllByRole('button', { name: /To Be Approved/i });
    const historyTab = screen.getByRole('button', { name: /Payment History/i });
    expect(approvedTodayBtn).toBeInTheDocument();
    expect(pendingButtons.length).toBe(2);
    expect(historyTab).toBeInTheDocument();

    // In SUBMITTED mode (default), pending item is rendered
    expect(screen.getByText('RES-CAMP-111111')).toBeInTheDocument();

    // Clicking Total Approved Today jumps to approved payment history
    fireEvent.click(approvedTodayBtn);
    await waitFor(() => {
      expect(screen.getByText('RES-CAMP-222222')).toBeInTheDocument();
    });

    // Clicking summary To Be Approved button switches back to pending queue
    fireEvent.click(screen.getAllByRole('button', { name: /To Be Approved/i })[0]);
    await waitFor(() => {
      expect(screen.getByText('RES-CAMP-111111')).toBeInTheDocument();
    });

    // 4. Click specific campaign card to filter
    const abbaaCard = screen.getAllByText('Abbaa Carraa Lotu')[0];
    fireEvent.click(abbaaCard);
    expect(screen.getByText('RES-CAMP-111111')).toBeInTheDocument();

    // Switch to Payment History
    fireEvent.click(historyTab);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Payment History/i })).toBeInTheDocument();
    });
  });

  it('10. Performance SWR Caching & Dedup: switching tabs and re-mounting renders immediately without duplicate fetches or loaders', async () => {
    let overviewCalls = 0;
    let lotteriesCalls = 0;

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/overview')) {
        overviewCalls++;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => mockOverview,
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        lotteriesCalls++;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaignDraft],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    const { unmount } = render(
      <AdminDashboard
        admin={mockSuperadmin}
        onLogout={vi.fn()}
        onSwitchToMiniApp={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Total Confirmed Revenue')).toBeInTheDocument();
    });

    // AdminDashboard + AdminOverviewView mounted simultaneously must dedup into 1 overview fetch
    expect(overviewCalls).toBe(1);

    // Navigate to Campaigns
    fireEvent.click(screen.getByRole('button', { name: /Campaigns/i }));
    await waitFor(() => {
      expect(screen.getByText('Test Draft Campaign')).toBeInTheDocument();
    });
    expect(lotteriesCalls).toBe(1);

    // Unmount and remount CampaignsView -> renders immediately with 0 extra fetch calls & no loader
    unmount();
    render(<CampaignsView onInspectInventory={vi.fn()} />);
    expect(screen.getByText('Test Draft Campaign')).toBeInTheDocument();
    expect(screen.queryByText(/Loading campaigns/i)).not.toBeInTheDocument();
    expect(lotteriesCalls).toBe(1);
  });

  it('11. Inventory Manual Reservation: requires Full Name or Phone Number, treats Telegram as optional, omits Payment Reference', async () => {
    let reservePayload: any = null;
    let inventoryStatus: 'AVAILABLE' | 'RESERVED' = 'AVAILABLE';

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();

      if (urlStr.includes('/admin/lotteries/') && urlStr.includes('/manual-reserve') && options?.method === 'POST') {
        reservePayload = JSON.parse(String(options.body || '{}'));
        inventoryStatus = 'RESERVED';
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            lotteryNumberId: 'num-1',
            numberValue: reservePayload.numberValue,
            status: 'RESERVED',
            reservationReference: 'RES-MANUAL-123456',
            customer: {
              id: 'cust-1',
              username: null,
              telegramUserId: '99123456789',
              firstName: reservePayload.customerName || reservePayload.customerPhone,
              phone: reservePayload.customerPhone || null,
            },
          }),
        } as Response);
      }

      if (urlStr.includes('/inventory')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 'num-1',
              numberValue: 1,
              status: inventoryStatus,
              activeClaim:
                inventoryStatus === 'RESERVED'
                  ? {
                    reservationReference: 'RES-MANUAL-123456',
                    reservationStatus: 'CONFIRMED',
                    customerUsername: null,
                    customerFirstName: 'Abebe Kebede',
                    customerPhone: '0912345678',
                    customerTelegramId: '99123456789',
                    heldUntil: null,
                    approvedBy: {
                      id: 'sa-dawit',
                      displayName: 'Dawit Bekele',
                      username: 'dawit_sa',
                      email: 'dawit@lottery.et',
                      role: 'SUPERADMIN',
                    },
                  }
                  : null,
            },
          ],
        } as Response);
      }

      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaignDraft],
        } as Response);
      }

      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<InventoryView initialLotteryId={mockCampaignDraft.id} />);

    // Wait for inventory table row to appear without #000 padding
    const reserveBtn = await screen.findByRole('button', { name: /^Reserve$/i });
    expect(screen.queryByText('Number Inventory Inspector')).not.toBeInTheDocument();
    expect(screen.queryByText(/Inspect live claims/i)).not.toBeInTheDocument();
    expect(screen.queryByText('#0001')).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '1' })).toBeInTheDocument();

    // Open Manual Reserve Modal on ticket #1
    fireEvent.click(reserveBtn);

    expect(await screen.findByText('Manual Ticket Reservation')).toBeInTheDocument();
    expect(screen.getByText('#1')).toBeInTheDocument();
    expect(screen.queryByText('#0001')).not.toBeInTheDocument();

    // Removed clutter fields & descriptions must NOT exist
    expect(screen.queryByText(/Payment Reference/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/CBE-TX-98432/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Telegram Username or ID/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Admin Notes \/ Remarks/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Marks this number as/i)).not.toBeInTheDocument();

    // Required Phone Number & Optional Full Name labels are white
    const phoneLabel = screen.getByText(/Customer Phone Number/i);
    const nameLabel = screen.getByText(/Customer Full Name/i);
    expect(phoneLabel).toHaveClass('text-white');
    expect(nameLabel).toHaveClass('text-white');
    expect(screen.getByText(/Phone Number required \*/i)).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: /Confirm & Reserve Ticket/i });
    expect(confirmBtn).toBeDisabled();

    // Filling ONLY Full Name keeps Confirm disabled because Phone Number is mandatory
    const nameInput = screen.getByPlaceholderText('e.g. Abebe Kebede');
    const phoneInput = screen.getByPlaceholderText('e.g. 0912 345 678');
    expect(nameInput).toHaveClass('placeholder-white');
    expect(phoneInput).toHaveClass('placeholder-white');
    fireEvent.change(nameInput, { target: { value: 'Abebe Kebede' } });
    expect(confirmBtn).toBeDisabled();

    // Filling Phone Number enables Confirm
    fireEvent.change(phoneInput, { target: { value: '0912345678' } });
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(reservePayload).toEqual({
        numberValue: 1,
        customerPhone: '0912345678',
        customerName: 'Abebe Kebede',
      });
    });

    // Inventory updates to RESERVED / SOLD showing customer name, phone & approver badge without removed columns
    await waitFor(() => {
      expect(screen.getByText('RESERVED / SOLD')).toBeInTheDocument();
      expect(screen.getByText('Abebe Kebede')).toBeInTheDocument();
      expect(screen.getByText('0912345678')).toBeInTheDocument();
      expect(screen.getByText('Dawit Bekele')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Active Claim \/ Reservation/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Hold \/ Expiry Time/i)).not.toBeInTheDocument();
    expect(screen.queryByText('RES-MANUAL-123456')).not.toBeInTheDocument();
    const columnHeaders = screen.getAllByRole('columnheader').map((header) => header.textContent?.trim());
    expect(columnHeaders).toEqual(['Number', 'Status', 'Customer', 'Action']);
  });

  it('11b. InventoryView pagination keeps Previous and Next on a single non-wrapping row and lists 1, 2, 3 without zero-padding', async () => {
    const manyNumbers = Array.from({ length: 45 }, (_, idx) => ({
      id: `num-${idx + 1}`,
      numberValue: idx + 1,
      status: 'AVAILABLE',
      activeClaim: null,
    }));

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/inventory')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => manyNumbers,
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaignDraft],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<InventoryView initialLotteryId={mockCampaignDraft.id} />);

    const prevBtn = await screen.findByRole('button', { name: /Previous/i });
    const nextBtn = screen.getByRole('button', { name: /Next/i });
    expect(prevBtn.parentElement).toBe(nextBtn.parentElement);
    expect(prevBtn.parentElement).toHaveClass('flex-nowrap');
    expect(screen.queryByText('#0001')).not.toBeInTheDocument();
    expect(screen.queryByText('#0002')).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '20' })).toBeInTheDocument();
  });

  it('12. CampaignsView card hides Campaign Slug / mini app link path while keeping Ticket Range, Hold Timeout, and action groups structured', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [mockCampaignDraft],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    expect(await screen.findByText('Test Draft Campaign')).toBeInTheDocument();
    expect(screen.queryByText(/Campaign Slug/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/mini app link path/i)).not.toBeInTheDocument();
    expect(screen.getByText('Ticket Range')).toBeInTheDocument();
    expect(screen.getByText('Hold Timeout')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Inspect Inventory/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Excel/i })).toBeInTheDocument();
  });

  it('13. CampaignsView Delete deletes directly with simple confirmation modal (no Close/Pause/Cancel/Archive) and moves card to Deleted filter', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const promptSpy = vi.spyOn(window, 'prompt');
    const alertSpy = vi.spyOn(window, 'alert');

    let isSoftDeleted = false;
    let isPermDeleted = false;

    const openCamp = { ...mockCampaignDraft, id: 'camp-open-1', title: '9pm Perfume', status: 'OPEN' as const };
    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/archive') && options?.method === 'POST') {
        isSoftDeleted = true;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...openCamp, status: 'ARCHIVED' }) } as Response);
      }
      if (urlStr.endsWith(`/admin/lotteries/${openCamp.id}`) && options?.method === 'DELETE') {
        isPermDeleted = true;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ deleted: true }) } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        const list = isPermDeleted
          ? []
          : [isSoftDeleted ? { ...openCamp, status: 'ARCHIVED' } : openCamp];
        return Promise.resolve({ ok: true, status: 200, json: async () => list } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);
    expect(await screen.findByText('9pm Perfume')).toBeInTheDocument();

    // Removed lifecycle buttons must not appear
    expect(screen.queryByRole('button', { name: /Close Sales/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cancel$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Archive$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Inspect Inventory/i })).not.toBeInTheDocument();

    // Direct Delete opens simple "Are you sure you want to delete" confirmation without reason prompt
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/i }));
    expect(await screen.findByText('Delete Online House?')).toBeInTheDocument();
    expect(screen.getByText(/Are you sure you want to delete "9pm Perfume"\?/i)).toBeInTheDocument();
    const confirmDeleteBtns = screen.getAllByRole('button', { name: /^Delete$/i });
    fireEvent.click(confirmDeleteBtns[confirmDeleteBtns.length - 1]);

    await waitFor(() => expect(isSoftDeleted).toBe(true));

    // Moves out of All tab and appears under Deleted tab with DELETED badge
    await waitFor(() => {
      expect(screen.queryByText('9pm Perfume')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Deleted' }));
    expect(await screen.findByText('9pm Perfume')).toBeInTheDocument();
    expect(screen.getByText('DELETED')).toBeInTheDocument();

    // Permanent delete inside Deleted tab
    fireEvent.click(screen.getByRole('button', { name: /Delete Permanently/i }));
    expect(await screen.findByText('Delete permanently?')).toBeInTheDocument();
    const permConfirmBtns = screen.getAllByRole('button', { name: /^Delete$/i });
    fireEvent.click(permConfirmBtns[permConfirmBtns.length - 1]);
    await waitFor(() => expect(isPermDeleted).toBe(true));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(promptSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();

    confirmSpy.mockRestore();
    promptSpy.mockRestore();
    alertSpy.mockRestore();
  });

  it('14. Superadmin Manual Draw labels Winner 1, Winner 2, Winner 3 with Ticket #, Name, Phone Number, and Prize and shows them on Completed card', async () => {
    const openCamp = { ...mockCampaignDraft, id: 'camp-draw-1', title: '9pm Perfume', status: 'OPEN' as const };
    let completed = false;
    let capturedDrawPayload: any = null;

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/manual-draw') && options?.method === 'POST') {
        capturedDrawPayload = JSON.parse(String(options.body || '{}'));
        completed = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            lottery: {
              ...openCamp,
              status: 'COMPLETED',
              latestDraw: {
                id: 'draw-99',
                winningNumber: capturedDrawPayload.winningNumber,
                winnerName: capturedDrawPayload.winnerName,
                winnerPhone: capturedDrawPayload.winnerPhone,
                winners: [
                  {
                    ticketNumber: capturedDrawPayload.winningNumber,
                    winnerName: capturedDrawPayload.winnerName,
                    winnerPhone: capturedDrawPayload.winnerPhone,
                    prizeLabel: capturedDrawPayload.prizeLabel,
                  },
                  ...(capturedDrawPayload.winners || []),
                ],
                prizeLabel: capturedDrawPayload.prizeLabel,
                createdAt: new Date().toISOString(),
              },
            },
          }),
        } as Response);
      }

      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            completed
              ? {
                ...openCamp,
                status: 'COMPLETED',
                latestDraw: {
                  id: 'draw-99',
                  winningNumber: capturedDrawPayload.winningNumber,
                  winnerName: capturedDrawPayload.winnerName,
                  winnerPhone: capturedDrawPayload.winnerPhone,
                  winners: [
                    {
                      ticketNumber: capturedDrawPayload.winningNumber,
                      winnerName: capturedDrawPayload.winnerName,
                      winnerPhone: capturedDrawPayload.winnerPhone,
                      prizeLabel: capturedDrawPayload.prizeLabel,
                    },
                    ...(capturedDrawPayload.winners || []),
                  ],
                  prizeLabel: capturedDrawPayload.prizeLabel,
                  createdAt: new Date().toISOString(),
                },
              }
              : openCamp,
          ],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);
    expect(await screen.findByText('9pm Perfume')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Manual Draw & Finish/i }));
    expect(await screen.findByRole('heading', { name: 'Manual Draw & Finish' })).toBeInTheDocument();

    // First person is grouped as Winner 1 with Ticket #, Name, Phone Number, and Prize
    expect(screen.getByText('Winner 1')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '42' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Abebe Kebede/i), { target: { value: 'Abebe Kebede' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 0912 345 678/i), { target: { value: '0911223344' } });

    // Adding winners labels them Winner 2, Winner 3 with Ticket #, Name, Phone Number, Prize
    const addWinnerBtn = screen.getByRole('button', { name: /Add Winner/i });
    fireEvent.click(addWinnerBtn);
    expect(screen.getByText('Winner 2')).toBeInTheDocument();
    fireEvent.click(addWinnerBtn);
    expect(screen.getByText('Winner 3')).toBeInTheDocument();

    const extraTickets = screen.getAllByPlaceholderText('Ticket #');
    const extraNames = screen.getAllByPlaceholderText('Winner Name');
    const extraPhones = screen.getAllByPlaceholderText('Phone Number');
    const extraPrizes = screen.getAllByPlaceholderText('Prize (opt.)');

    fireEvent.change(extraTickets[0], { target: { value: '77' } });
    fireEvent.change(extraNames[0], { target: { value: 'Chaltu Tadesse' } });
    fireEvent.change(extraPhones[0], { target: { value: '0922334455' } });
    fireEvent.change(extraPrizes[0], { target: { value: '2nd Prize' } });

    fireEvent.change(extraTickets[1], { target: { value: '88' } });
    fireEvent.change(extraNames[1], { target: { value: 'Bikila Gemechu' } });
    fireEvent.change(extraPhones[1], { target: { value: '0933445566' } });
    fireEvent.change(extraPrizes[1], { target: { value: '3rd Prize' } });

    fireEvent.click(screen.getByRole('button', { name: /Announce Winner & Finish/i }));

    await waitFor(() => {
      expect(capturedDrawPayload).toMatchObject({
        winningNumber: 42,
        winnerName: 'Abebe Kebede',
        winnerPhone: '0911223344',
        winners: [
          { ticketNumber: 77, winnerName: 'Chaltu Tadesse', winnerPhone: '0922334455', prizeLabel: '2nd Prize' },
          { ticketNumber: 88, winnerName: 'Bikila Gemechu', winnerPhone: '0933445566', prizeLabel: '3rd Prize' },
        ],
      });
    });

    expect(await screen.findByText(/Winner: #42 — Abebe Kebede/i)).toBeInTheDocument();
    expect(screen.getByText('Winner 1:')).toBeInTheDocument();
    expect(screen.getByText('Winner 2:')).toBeInTheDocument();
    expect(screen.getByText('Winner 3:')).toBeInTheDocument();
    expect(screen.getByText('Chaltu Tadesse')).toBeInTheDocument();
    expect(screen.getByText('Bikila Gemechu')).toBeInTheDocument();
    expect(screen.getByText(/0922334455/)).toBeInTheDocument();
    expect(screen.getByText(/0933445566/)).toBeInTheDocument();
  });

  it('15. CampaignsView renders minimal filters (All/Open/Completed/Deleted), bold cards without Close/Pause/Inspect, and streamlined Manual Draw modal', async () => {
    const camp = {
      id: 'camp-card-ui',
      title: 'Luxury Villa Round',
      prizeDescription: 'Furnished Villa',
      ticketPriceMinor: '10000',
      numberStart: 1,
      numberEnd: 5000,
      holdMinutes: 10,
      status: 'OPEN',
      createdAt: new Date().toISOString(),
    };

    global.fetch = vi.fn().mockImplementation((url: RequestInfo | URL) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/lotteries') && !urlStr.includes('/admin/lotteries/')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [camp] } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    const titleEl = await screen.findByText('Luxury Villa Round');
    const cardEl = titleEl.closest('.rounded-3xl');
    expect(cardEl).not.toBeNull();
    expect(cardEl?.className).toContain('bg-[#070b10]');
    expect(cardEl?.className).toContain('border-2');
    expect(cardEl?.className).toContain('border-[#020408]');
    expect(cardEl?.parentElement?.className).toContain('lg:grid-cols-2');

    // Only Create a Online House button at top; no Campaign Manager header
    expect(screen.getByRole('button', { name: /Create a Online House/i })).toBeInTheDocument();
    expect(screen.queryByText('Campaign Manager')).not.toBeInTheDocument();

    const exportBtn = screen.getByRole('button', { name: /Export Excel/i });
    const editBtn = screen.getByRole('button', { name: /Edit Prize & Details/i });
    const syncBtn = screen.getByRole('button', { name: /Sync Channel/i });
    const drawBtn = screen.getByRole('button', { name: /Manual Draw & Finish/i });
    const deleteBtn = screen.getByRole('button', { name: /^Delete$/i });

    for (const btn of [exportBtn, editBtn, syncBtn, drawBtn, deleteBtn]) {
      expect(btn.className).toContain('h-10');
      expect(btn.className).toContain('w-full');
    }
    for (const btn of [exportBtn, editBtn, syncBtn]) {
      expect(btn.className).toContain('bg-[#0d141f]');
      expect(btn.className).toContain('border-[#223045]');
    }
    expect(drawBtn.className).toContain('bg-[#0c251b]');
    expect(deleteBtn.className).toContain('bg-[#1f0d13]');
    expect(exportBtn.closest('.grid-cols-2')).toBe(deleteBtn.closest('.grid-cols-2'));

    // Removed actions are not present
    expect(screen.queryByRole('button', { name: /Inspect Inventory/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close Sales/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cancel$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Archive$/i })).not.toBeInTheDocument();

    // Only All, Open, Completed, Deleted filter buttons remain
    for (const label of ['All', 'Open', 'Completed', 'Deleted']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    for (const removedFilter of ['DRAFT', 'PAUSED', 'CLOSED', 'CANCELLED', 'ARCHIVED']) {
      expect(screen.queryByRole('button', { name: removedFilter })).not.toBeInTheDocument();
    }

    // Open Manual Draw & Finish modal -> verify removed descriptions and retained video upload
    fireEvent.click(drawBtn);
    expect(await screen.findByRole('heading', { name: 'Manual Draw & Finish' })).toBeInTheDocument();
    expect(screen.queryByText(/The draw will mark this campaign as COMPLETED/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live Draw Stream Link/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Video is hosted directly on Telegram Bot CDN/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Select Draw Video/i)).toBeInTheDocument();
  });

  it('16. PaymentReviewsView shows signed Superadmin approver stamp, filters by approver, and renders verification seal in details modal', async () => {
    const approvedByLami: PaymentSubmissionReviewItem = {
      ...mockSubmission,
      id: 'sub-sa-1',
      status: 'APPROVED',
      approvedBy: {
        id: 'sa-1',
        displayName: 'Lami Getch',
        username: 'lami_sa',
        email: 'laml@gmail.com',
        role: 'SUPERADMIN',
        decision: 'APPROVED',
        reviewedAt: '2026-12-09T10:05:00.000Z',
      },
      reservation: {
        ...mockSubmission.reservation,
        id: 'res-sa-1',
        publicReference: 'RES-LAMI-1001',
        status: 'CONFIRMED',
        customerUsername: 'buyer_lami',
      },
      reviews: [
        {
          id: 'rev-sa-1',
          reviewerId: 'sa-1',
          decision: 'APPROVED',
          reason: 'Matched CBE branch transfer TX-1001',
          comparedWithBankRecord: true,
          createdAt: '2026-12-09T10:05:00.000Z',
          reviewer: {
            id: 'sa-1',
            displayName: 'Lami Getch',
            username: 'lami_sa',
            email: 'laml@gmail.com',
            role: 'SUPERADMIN',
          },
        },
      ],
    };

    const approvedByMekdes: PaymentSubmissionReviewItem = {
      ...mockSubmission,
      id: 'sub-sa-2',
      status: 'APPROVED',
      approvedBy: {
        id: 'sa-2',
        displayName: 'Mekdes Alemu',
        username: 'mekdes_sa',
        email: 'mekdes@orojackpot.com',
        role: 'SUPERADMIN',
        decision: 'APPROVED',
        reviewedAt: '2026-12-09T11:15:00.000Z',
      },
      reservation: {
        ...mockSubmission.reservation,
        id: 'res-sa-2',
        publicReference: 'RES-MEKD-2002',
        status: 'CONFIRMED',
        customerUsername: 'buyer_mekdes',
      },
      reviews: [
        {
          id: 'rev-sa-2',
          reviewerId: 'sa-2',
          decision: 'APPROVED',
          reason: null,
          comparedWithBankRecord: true,
          createdAt: '2026-12-09T11:15:00.000Z',
          reviewer: {
            id: 'sa-2',
            displayName: 'Mekdes Alemu',
            username: 'mekdes_sa',
            email: 'mekdes@orojackpot.com',
            role: 'SUPERADMIN',
          },
        },
      ],
    };

    global.fetch = vi.fn().mockImplementation((url: RequestInfo | URL) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/payment-submissions') && urlStr.includes('/evidence-url')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ downloadUrl: 'https://example.com/receipt.jpg', mimeType: 'image/jpeg' }),
        } as Response);
      }
      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [approvedByLami, approvedByMekdes],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
    });

    render(<PaymentReviewsView />);

    fireEvent.click(await screen.findByRole('button', { name: /Payment History/i }));

    await waitFor(() => {
      expect(screen.getByText('RES-LAMI-1001')).toBeInTheDocument();
      expect(screen.getByText('RES-MEKD-2002')).toBeInTheDocument();
      expect(screen.getByText('Approved / Reviewed By:')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Approved / Reviewed By' })).toBeInTheDocument();
      expect(screen.getAllByText('Lami Getch').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('Mekdes Alemu').length).toBeGreaterThanOrEqual(1);
    });

    // Approver filter uses an enlarged <select> dropdown next to Approved / Reviewed By: defaulting to All Admins
    const approverSelect = screen.getByLabelText('Approved / Reviewed By') as HTMLSelectElement;
    expect(approverSelect.tagName).toBe('SELECT');
    expect(approverSelect.value).toBe('ALL');
    expect(approverSelect.className).toContain('py-2.5');
    expect(approverSelect.className).toContain('sm:text-sm');
    expect(screen.getByRole('option', { name: /All Admins \(2\)/i })).toBeInTheDocument();

    // Selecting Lami from dropdown filters table to only Lami's approved row
    fireEvent.change(approverSelect, { target: { value: 'sa-1' } });
    await waitFor(() => {
      expect(screen.getByText('RES-LAMI-1001')).toBeInTheDocument();
      expect(screen.queryByText('RES-MEKD-2002')).not.toBeInTheDocument();
    });

    // Open details modal -> displays Verified & Approved Seal with Superadmin identity + audit note
    fireEvent.click(screen.getByRole('button', { name: 'View Details' }));
    await waitFor(() => {
      expect(screen.getByText('Verified & Approved Seal')).toBeInTheDocument();
      expect(screen.getByText('laml@gmail.com')).toBeInTheDocument();
      expect(screen.getByText('Matched CBE branch transfer TX-1001')).toBeInTheDocument();
    });
  });

  it('17. Auto-expires Admin/Superadmin session after 30 minutes of inactivity while resetting on user activity', async () => {
    vi.useFakeTimers();
    try {
      setStoredAdminSession('header.eyJjc3JmVG9rZW4iOiJjc3JmLTEyMyJ9.sig');
      let logoutCalls = 0;

      global.fetch = vi.fn().mockImplementation((url: RequestInfo | URL, options?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes('/admin/auth/logout') && options?.method === 'POST') {
          logoutCalls += 1;
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) } as Response);
        }
        if (urlStr.includes('/admin/overview')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => mockOverview } as Response);
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => [] } as Response);
      });

      const onLogoutMock = vi.fn();
      const expiredEvents: string[] = [];
      const eventHandler = (e: Event) => {
        expiredEvents.push((e as CustomEvent<{ message?: string }>).detail?.message || '');
      };
      window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, eventHandler);

      render(
        <AdminDashboard
          admin={mockSuperadmin}
          onLogout={onLogoutMock}
          onSwitchToMiniApp={vi.fn()}
        />,
      );

      // Advance 20 minutes -> still active; then user taps/clicks (resets idle countdown!)
      await act(async () => {
        vi.advanceTimersByTime(20 * 60 * 1000);
        fireEvent.pointerDown(window);
      });
      expect(onLogoutMock).not.toHaveBeenCalled();

      // Advance 25 minutes from click -> total 45m since login, only 25m idle -> MUST stay logged in
      await act(async () => {
        vi.advanceTimersByTime(25 * 60 * 1000);
      });
      expect(onLogoutMock).not.toHaveBeenCalled();

      // Advance final 5 minutes -> hits full 30 minutes idle -> auto-logs out & revokes session
      await act(async () => {
        vi.advanceTimersByTime(5 * 60 * 1000 + 100);
        await Promise.resolve();
      });

      expect(onLogoutMock).toHaveBeenCalledTimes(1);
      expect(logoutCalls).toBe(1);
      expect(getStoredAdminSession()).toBeNull();
      expect(expiredEvents[0]).toMatch(/30 minutes of inactivity/i);

      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, eventHandler);
    } finally {
      vi.useRealTimers();
    }
  });

  it('18. AdminLogin renders visible idle session expiry notice when passed', () => {
    render(
      <AdminLogin
        onLoginSuccess={vi.fn()}
        sessionNotice="Session expired after 30 minutes of inactivity. Please sign in again."
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      /Session expired after 30 minutes of inactivity/i,
    );
    expect(ADMIN_IDLE_TIMEOUT_MS).toBe(30 * 60 * 1000);
  });

  it('19. Settings Security tab: lets ADMIN and SUPERADMIN change password with 4+ chars (no strong complexity rules) and updates session tokens', async () => {
    const changeCalls: Array<Record<string, unknown>> = [];

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings')) {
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
      if (urlStr.includes('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [],
        } as Response);
      }
      if (urlStr.includes('/admin/auth/change-password') && options?.method === 'POST') {
        const body = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        changeCalls.push(body);
        if (body.currentPassword === 'wrong') {
          return Promise.resolve({
            ok: false,
            status: 400,
            json: async () => ({
              error: { code: 'INVALID_CREDENTIALS', message: 'Current password does not match' },
            }),
          } as Response);
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            message: 'Password updated cleanly. All other active sessions have been signed out.',
            passwordUpdatedAt: '2026-12-14T08:00:00.000Z',
            sessionToken: 'rotated-session-jwt-123',
            csrfToken: 'rotated-csrf-123',
            sessionsRevoked: true,
          }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    const onAdminUpdatedMock = vi.fn();
    render(<SettingsView currentAdmin={mockOperator} onAdminUpdated={onAdminUpdatedMock} />);

    // Open Security tab (available even for ADMIN despite Read-Only platform settings badge)
    const tablist = await screen.findByRole('tablist', { name: /Settings sections/i });
    expect(tablist.className).toContain('grid-cols-4');
    const securityTab = screen.getByRole('tab', { name: /Security/i });
    fireEvent.click(securityTab);

    expect(screen.getByText(/Account Password & Compromise Protection/i)).toBeInTheDocument();
    expect(screen.queryByText(/Credential Rotation Status/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Last Password Update/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Not rotated since initial account setup/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Existing tokens issued before this change/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Argon2id hashing at rest/i)).not.toBeInTheDocument();
    const submitBtn = screen.getByRole('button', { name: /Update Account Password/i });
    expect(submitBtn).toBeDisabled();

    const curInput = screen.getByLabelText(/Current Password \*/i);
    const newInput = screen.getByLabelText(/^New Password \*/i);
    const confirmInput = screen.getByLabelText(/Confirm New Password \*/i);

    // 3 chars stays disabled (< 4 chars min)
    fireEvent.change(curInput, { target: { value: 'wrong' } });
    fireEvent.change(newInput, { target: { value: 'abc' } });
    fireEvent.change(confirmInput, { target: { value: 'abc' } });
    expect(submitBtn).toBeDisabled();

    // 4 lowercase chars ('pass', zero numbers/uppercase/symbols) enables submission & surfaces backend wrong currentPassword error
    fireEvent.change(newInput, { target: { value: 'pass' } });
    fireEvent.change(confirmInput, { target: { value: 'pass' } });
    expect(submitBtn).toBeEnabled();

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Current password does not match/i);
    });

    // Valid currentPassword succeeds, rotates tokens, invokes onAdminUpdated, and clears inputs
    fireEvent.change(curInput, { target: { value: 'oldpass' } });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(changeCalls[changeCalls.length - 1]).toEqual({
        newPassword: 'pass',
        currentPassword: 'oldpass',
        revokeOtherSessions: true,
      });
    });

    expect(getStoredAdminSession()).toBe('rotated-session-jwt-123');
    expect(onAdminUpdatedMock).toHaveBeenCalledWith(
      expect.objectContaining({
        passwordUpdatedAt: '2026-12-14T08:00:00.000Z',
        mustChangePassword: false,
      }),
    );
    expect((curInput as HTMLInputElement).value).toBe('');
    expect((newInput as HTMLInputElement).value).toBe('');
    expect((confirmInput as HTMLInputElement).value).toBe('');
  });

  it('20. Settings Operators tab: SUPERADMIN can remove another SUPERADMIN or ADMIN until only 1 active superadmin remains', async () => {
    let teamMembers = [
      {
        id: 'super-1',
        role: 'SUPERADMIN',
        email: 'super1@lottery.et',
        firstName: 'First',
        lastName: 'Superadmin',
        telegramUserId: '111111',
        isBlocked: false,
        lockedUntil: null,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'super-2',
        role: 'SUPERADMIN',
        email: 'admin@orojackpot.com',
        firstName: 'Root',
        lastName: 'Superadmin',
        telegramUserId: '123456789',
        isBlocked: false,
        lockedUntil: null,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'op-1',
        role: 'ADMIN',
        email: 'operator@lottery.et',
        firstName: 'Regular',
        lastName: 'Operator',
        telegramUserId: '222222',
        isBlocked: false,
        lockedUntil: null,
        createdAt: new Date().toISOString(),
      },
    ];

    const deletedIds: string[] = [];

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/settings')) {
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
      if (urlStr.endsWith('/admin/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => teamMembers,
        } as Response);
      }
      if (urlStr.includes('/admin/users/') && options?.method === 'DELETE') {
        const deletedId = urlStr.split('/admin/users/')[1] || '';
        deletedIds.push(deletedId);
        teamMembers = teamMembers.filter((m) => m.id !== deletedId);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, message: 'Administrator account removed' }),
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    // Signed in as external superadmin managing the directory
    const actingSuperadmin = {
      ...mockSuperadmin,
      id: 'acting-super',
      email: 'acting@lottery.et',
    };

    render(<SettingsView currentAdmin={actingSuperadmin} />);

    fireEvent.click(await screen.findByRole('tab', { name: /Operators/i }));

    await waitFor(() => {
      expect(screen.getAllByText('admin@orojackpot.com').length).toBeGreaterThanOrEqual(1);
    });

    // Both superadmins are removable while 2 active superadmins exist
    const removeRootBtns = screen.getAllByRole('button', { name: /Remove admin@orojackpot\.com/i });
    expect(removeRootBtns[0]).toBeEnabled();

    fireEvent.click(removeRootBtns[0]!);
    const confirmRemoveBtn = await screen.findByRole('button', { name: /Remove Account/i });
    fireEvent.click(confirmRemoveBtn);

    await waitFor(() => {
      expect(deletedIds).toContain('super-2');
      expect(screen.queryByText('admin@orojackpot.com')).not.toBeInTheDocument();
    });

    // Now only 1 active superadmin (super-1) remains -> its Remove button MUST be disabled, while ADMIN remains removable
    const removeLastSuperBtns = screen.getAllByRole('button', { name: /Remove super1@lottery\.et/i });
    expect(removeLastSuperBtns[0]).toBeDisabled();

    const removeAdminBtns = screen.getAllByRole('button', { name: /Remove operator@lottery\.et/i });
    expect(removeAdminBtns[0]).toBeEnabled();
  });

  it('21. InventoryView requests up to 10,000 numbers and displays full 1-5000 campaign inventory', async () => {
    let requestedInventoryUrl = '';
    const full5000Numbers = Array.from({ length: 5000 }, (_, idx) => ({
      id: `num-${idx + 1}`,
      numberValue: idx + 1,
      status: 'AVAILABLE' as const,
      activeClaim: null,
    }));

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const urlStr = url.toString();
      if (urlStr.includes('/inventory')) {
        requestedInventoryUrl = urlStr;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => full5000Numbers,
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              ...mockCampaignOpen,
              id: 'camp-5000',
              title: 'ABERA HAILU ONLINE HOUSE',
              numberStart: 1,
              numberEnd: 5000,
            },
          ],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<InventoryView initialLotteryId="camp-5000" />);

    await waitFor(() => {
      expect(requestedInventoryUrl).toContain('limit=10000');
      expect(screen.getByText('5000')).toBeInTheDocument();
      expect(screen.getByText(/5000 Available/i)).toBeInTheDocument();
    });

    // Filtering to #5000 confirms numbers beyond 2500 are loaded and interactive
    const searchInput = screen.getByPlaceholderText(/e\.g\. 42/i);
    fireEvent.change(searchInput, { target: { value: '5000' } });

    await waitFor(() => {
      expect(screen.getByRole('cell', { name: '5000' })).toBeInTheDocument();
    });
  });

  it('22. CampaignsView Sync Channel shows live Posting (sent/total) until backend completes (>1m), allows clicking while posting, and restores Sync Channel when done', async () => {
    localStorage.removeItem('orojackpot_channel_sync_cooldowns_v1');
    let syncPostCalls = 0;
    let serverActiveStatus: Record<string, any> = {};

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/channel-sync-status')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ active: serverActiveStatus }),
        } as Response);
      }
      if (urlStr.includes('/sync-channel') && options?.method === 'POST') {
        syncPostCalls++;
        serverActiveStatus = {
          'camp-sync-5000': {
            lotteryId: 'camp-sync-5000',
            isPosting: true,
            status: 'posting',
            sentChunks: 0,
            totalChunks: 49,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        };
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            started: true,
            background: true,
            isPosting: true,
            sentChunks: 0,
            totalChunks: 49,
            channelConfigured: true,
            cooldownSeconds: 60,
            message:
              'Posting all numbers to your Telegram group/channel now. You can safely close the Mini App — posting continues automatically until finished.',
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              ...mockCampaignDraft,
              id: 'camp-sync-5000',
              title: 'ABERA HAILU ONLINE HOUSE',
              status: 'OPEN' as const,
              numberStart: 1,
              numberEnd: 5000,
            },
          ],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<CampaignsView onInspectInventory={vi.fn()} />);

    const syncBtn = await screen.findByRole('button', { name: /Sync Channel/i });
    fireEvent.click(syncBtn);

    expect(
      await screen.findByText(/safely close the Mini App — posting continues automatically until finished/i),
    ).toBeInTheDocument();
    expect(syncPostCalls).toBe(1);
    expect(screen.getByText('Posting (0/49)')).toBeInTheDocument();

    // Live Socket.IO progress updates chunk count without reverting after 60s
    act(() => {
      serverActiveStatus['camp-sync-5000'].sentChunks = 22;
      applyRealtimeEvent(
        appQueryClient,
        'channel-sync:updated',
        {
          lotteryId: 'camp-sync-5000',
          isPosting: true,
          status: 'posting',
          sentChunks: 22,
          totalChunks: 49,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        { isAdmin: true },
      );
    });
    expect(screen.getByText('Posting (22/49)')).toBeInTheDocument();

    // Clicking the button WHILE numbers are posting tells Superadmin it is still in progress and does not double-post
    fireEvent.click(screen.getByRole('button', { name: /Sync Channel/i }));
    expect(
      await screen.findByText(/Posting numbers to your Telegram group\/channel is still in progress \(22\/49 messages sent\)/i),
    ).toBeInTheDocument();
    expect(syncPostCalls).toBe(1);

    // Closing & reopening Mini App while backend is still posting restores Posting (22/49) automatically
    cleanup();
    render(<CampaignsView onInspectInventory={vi.fn()} />);
    expect(await screen.findByText('Posting (22/49)')).toBeInTheDocument();

    // When all 49 chunks finish posting, button switches back from Posting to Sync Channel
    act(() => {
      serverActiveStatus = {};
      applyRealtimeEvent(
        appQueryClient,
        'channel-sync:updated',
        {
          lotteryId: 'camp-sync-5000',
          isPosting: false,
          status: 'completed',
          sentChunks: 49,
          totalChunks: 49,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
        },
        { isAdmin: true },
      );
    });

    expect(await screen.findByText(/All numbers finished posting to your Telegram group\/channel \(49 message\(s\) sent\)/i)).toBeInTheDocument();
    expect(screen.getByText('Sync Channel')).toBeInTheDocument();
  });

  it('23. PaymentReviewsView Erase Payments opens minimal Delete Payments confirmation without elongated scope/purge details', async () => {
    let purgePayload: { lotteryId?: string; mode?: string } | null = null;
    const completedLottery = {
      ...mockCampaignDraft,
      id: 'camp-completed-1',
      slug: 'test111',
      title: 'test111',
      status: 'COMPLETED' as const,
    };

    global.fetch = vi.fn().mockImplementation((url: string, options?: RequestInit) => {
      const urlStr = url.toString();
      if (urlStr.includes('/admin/payment-submissions/purge-campaign') && options?.method === 'POST') {
        purgePayload = JSON.parse(String(options.body || '{}'));
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            message: 'Erased payments for test111.',
          }),
        } as Response);
      }
      if (urlStr.includes('/admin/payment-submissions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [
            {
              ...mockSubmission,
              reservation: {
                ...mockSubmission.reservation,
                lotteryId: 'camp-completed-1',
                lotteryTitle: 'test111',
              },
            },
          ],
        } as Response);
      }
      if (urlStr.includes('/admin/lotteries')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [completedLottery],
        } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response);
    });

    render(<PaymentReviewsView currentAdmin={mockSuperadmin} />);

    // Open campaign selector dropdown and pick "test111"
    await waitFor(() => {
      expect(screen.getByText('Categorize by Campaign')).toBeInTheDocument();
    });
    const campaignDropdownBtn = screen.getAllByRole('button', { name: /All Campaigns/i })[0]!;
    fireEvent.click(campaignDropdownBtn);

    const testCampaignOptions = await screen.findAllByText('test111');
    fireEvent.click(testCampaignOptions[0]!);

    const eraseBtn = await screen.findByRole('button', { name: /Erase Payments for This Campaign/i });
    fireEvent.click(eraseBtn);

    // Verify minimal modal content without elongated scope/purge blocks
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Delete Payments?')).toBeInTheDocument();
    expect(screen.getByText(/Are you sure you want to delete all payments for/i)).toBeInTheDocument();
    expect(screen.queryByText(/Strict Single-Campaign Scope/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Target Single Campaign/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Purge Mode/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Campaign ID:/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Type PURGE to confirm/i)).not.toBeInTheDocument();

    // Clicking Delete executes purge directly
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/i }));
    await waitFor(() => {
      expect(purgePayload).toEqual({ lotteryId: 'camp-completed-1', mode: 'ALL' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});

