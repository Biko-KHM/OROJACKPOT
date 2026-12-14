import React from 'react';
import {
  TrendingUp,
  Ticket,
  Clock,
  AlertTriangle,
  Users,
  Layers,
  ArrowRight,
  Coins,
} from 'lucide-react';
import { api, peekCached } from '../../api/client.js';
import { AdminOverview } from '../../types/index.js';
import { CustomLoader } from '../CustomLoader.js';
import { useAppQuery } from '../../lib/queryClient.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { ReviewerBadge } from './ReviewerBadge.js';

interface AdminOverviewViewProps {
  onNavigateTab: (tab: string) => void;
}

export const AdminOverviewView: React.FC<AdminOverviewViewProps> = React.memo(({ onNavigateTab }) => {
  const initialCached = peekCached<AdminOverview>('admin_overview') ?? undefined;
  const {
    data: metrics,
    isLoading: isQueryLoading,
    error: queryError,
    refetch,
  } = useAppQuery<AdminOverview>({
    queryKey: queryKeys.admin.overview(),
    queryFn: () => api.getAdminOverview({ forceRefresh: false }),
    initialData: initialCached,
    initialDataUpdatedAt: initialCached ? 0 : undefined,
    staleTime: 25_000,
  });

  const isLoading = isQueryLoading && !metrics;
  const error =
    !metrics && queryError
      ? queryError instanceof Error
        ? queryError.message
        : 'Failed to load metrics'
      : null;

  const formatETB = (minor: string | undefined): string => {
    if (!minor) return '0.00 ETB';
    const num = (Number(minor) || 0) / 100;
    return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-black text-white tracking-tight">Platform Operations & KPIs</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time aggregate data synchronized automatically
          </p>
        </div>
      </div>

      {isLoading && !metrics ? (
        <CustomLoader
          fullScreen={false}
          message="Loading platform operations"
          subtitle="Aggregating GMV, tickets, and operational analytics"
        />
      ) : null}

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={() => void refetch()}
            className="font-bold underline ml-2 text-rose-200"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Total Revenue */}
        <div className="fulus-card-nested p-5 rounded-2xl flex flex-col justify-between relative overflow-hidden group hover:border-[#00d26a]/40 transition-all">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-[#94a3b8] uppercase tracking-wider">
              Total Confirmed Revenue
            </span>
            <div className="w-10 h-10 rounded-2xl bg-[#0c251b] border border-[#123c2a] text-[#00d26a] flex items-center justify-center">
              <Coins className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white tracking-tight font-display">
            {formatETB(metrics?.totalRevenueMinor)}
          </div>
          <div className="mt-3 text-[11px] text-[#00d26a] flex items-center gap-1 font-medium">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Settled Bank & Telebirr transfers</span>
          </div>
        </div>

        {/* Tickets Sold */}
        <div className="fulus-card-nested p-5 rounded-2xl flex flex-col justify-between hover:border-[#00d26a]/40 transition-all">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-[#94a3b8] uppercase tracking-wider">
              Tickets Sold
            </span>
            <div className="w-10 h-10 rounded-2xl bg-[#0c251b] border border-[#123c2a] text-[#00d26a] flex items-center justify-center">
              <Ticket className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white tracking-tight font-display">
            {(metrics?.totalTicketsSold || 0).toLocaleString()}
          </div>
          <div className="mt-3 text-[11px] text-[#94a3b8]">
            Across all active & completed campaigns
          </div>
        </div>

        {/* Pending Reviews - High Attention */}
        <div
          onClick={() => onNavigateTab('reviews')}
          className={`p-5 rounded-2xl border cursor-pointer transition-all ${(metrics?.pendingReviewsCount || 0) > 0
            ? 'bg-[#261a0c]/40 border-[#422b13] hover:border-[#f59e0b]'
            : 'fulus-card-nested hover:border-[#1a2230]'
            }`}
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-[#94a3b8] uppercase tracking-wider">
              Pending Evidence Reviews
            </span>
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center ${(metrics?.pendingReviewsCount || 0) > 0
                ? 'bg-[#261a0c] border border-[#422b13] text-[#f59e0b] animate-pulse'
                : 'bg-[#151c27] border border-[#1a2230] text-[#94a3b8]'
                }`}
            >
              <Clock className="w-5 h-5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <div className="text-2xl font-black text-white tracking-tight font-display">
              {metrics?.pendingReviewsCount || 0}
            </div>
            {(metrics?.pendingReviewsCount || 0) > 0 && (
              <span className="text-xs font-bold text-[#f59e0b] bg-[#261a0c] border border-[#422b13] px-2 py-0.5 rounded-full">
                Action Required
              </span>
            )}
          </div>
          <div className="mt-3 text-[11px] text-[#f59e0b] flex items-center gap-1 font-bold">
            <span>Open Review Queue</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </div>
        </div>

        {/* Active Campaigns */}
        <div
          onClick={() => onNavigateTab('campaigns')}
          className="fulus-card-nested p-5 rounded-2xl hover:border-[#00d26a]/40 cursor-pointer transition-all"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-[#94a3b8] uppercase tracking-wider">
              Open Campaigns
            </span>
            <div className="w-10 h-10 rounded-2xl bg-[#0c251b] border border-[#123c2a] text-[#00d26a] flex items-center justify-center">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white tracking-tight font-display">
            {metrics?.activeCampaignsCount || 0}
          </div>
          <div className="mt-3 text-[11px] text-[#94a3b8] flex items-center gap-1 font-bold">
            <span>Manage Online House</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </div>
        </div>

        {/* Total Customers */}
        <div
          onClick={() => onNavigateTab('customers')}
          className="fulus-card-nested p-5 rounded-2xl hover:border-[#1a2230] cursor-pointer transition-all"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-[#94a3b8] uppercase tracking-wider">
              Registered Customers
            </span>
            <div className="w-10 h-10 rounded-2xl bg-[#151c27] border border-[#1a2230] text-[#94a3b8] flex items-center justify-center">
              <Users className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white tracking-tight font-display">
            {(metrics?.totalCustomersCount || 0).toLocaleString()}
          </div>
          <div className="mt-3 text-[11px] text-[#94a3b8] flex items-center gap-1 font-bold">
            <span>View Customers</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </div>
        </div>
      </div>

      {/* Recent Approved Payments & Approver Attribution */}
      {metrics?.recentApprovedPayments && metrics.recentApprovedPayments.length > 0 && (
        <div className="rounded-2xl border border-[#1a2230] bg-[#0e131b] p-4 sm:p-5 space-y-3 shadow-lg">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h3 className="text-sm sm:text-base font-black text-white tracking-tight font-display">
                Recent Approved Payments
              </h3>
              <p className="text-[11px] text-slate-400">
                Shows which Admin or Superadmin verified and approved each payment
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('reviews')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0c251b] hover:bg-[#123627] border border-[#1a523a] text-[#00d26a] text-xs font-bold transition-colors"
            >
              <span>View Payment Reviews</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#1a2230] bg-[#080b10]">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="border-b border-[#1a2230] text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 px-3">Customer</th>
                  <th className="py-2.5 px-3">Campaign</th>
                  <th className="py-2.5 px-3">Amount & Tickets</th>
                  <th className="py-2.5 px-3">Approved By</th>
                  <th className="py-2.5 px-3 text-right">Approved At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2230]/70 text-xs">
                {metrics.recentApprovedPayments.map((item) => {
                  const customerLabel = item.customerUsername
                    ? `@${item.customerUsername}`
                    : item.customerFirstName || `TG: ${item.customerTelegramId}`;
                  return (
                    <tr key={item.id} className="hover:bg-[#131923]/60 transition-colors">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-white">{customerLabel}</div>
                        <div className="text-[10px] text-slate-400 font-mono">
                          {item.publicReference}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-block px-2 py-0.5 rounded-md bg-[#131923] border border-[#1a2230] text-slate-300 text-[11px] font-medium max-w-[180px] truncate">
                          {item.lotteryTitle}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-extrabold text-emerald-400 font-mono">
                          {formatETB(item.totalAmountMinor)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.ticketCount} {item.ticketCount === 1 ? 'ticket' : 'tickets'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        {item.approvedBy ? (
                          <ReviewerBadge reviewer={item.approvedBy} prefix="Approved by" />
                        ) : (
                          <span className="text-[10px] text-slate-400">Verified • Legacy</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[10.5px] text-slate-400 font-mono whitespace-nowrap">
                        {new Date(item.approvedAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Operational Highlights Banner */}
      <div className="p-6 rounded-3xl fulus-card border-[#123c2a] flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1">
          <span className="text-[10px] font-black text-[#00d26a] tracking-wider uppercase">
            Audit Trail & Fraud Prevention Active
          </span>
          <h3 className="text-base font-bold text-white font-display">
            Mandatory Bank Statement Verification
          </h3>
          <p className="text-xs text-[#94a3b8] max-w-xl">
            To prevent fraud from fabricated screenshots, operator reviews require explicit confirmation
            that payment evidence matches official CBE/Telebirr statements before approval is enabled.
          </p>
        </div>
        <button
          onClick={() => onNavigateTab('reviews')}
          className="fulus-btn-primary px-5 py-3 text-xs font-bold shrink-0"
        >
          Review Submissions
        </button>
      </div>
    </div>
  );
});
