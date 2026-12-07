import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ticket,
  Trophy,
  Calendar,
  Loader2,
  AlertCircle,
  Sparkles,
  Copy,
  Check,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import { ReservationDetails } from '../types/index.js';
import { api } from '../api/client.js';
import { useLanguage } from '../context/LanguageContext.js';
import { CustomLoader } from './CustomLoader.js';
import { triggerHaptic } from '../utils/haptics.js';
import { safeLocalStorage, safeCopyText } from '../utils/safeStorage.js';
import { useAppQuery } from '../lib/queryClient.js';
import { queryKeys } from '../lib/queryKeys.js';

const getTicketsCacheKey = (userId?: string | null) =>
  `orojackpot_cached_tickets_${userId || 'anon'}`;

const getInitialCachedTickets = (userId?: string | null): ReservationDetails[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = safeLocalStorage.getItem(getTicketsCacheKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as ReservationDetails[];
      }
    }
  } catch {
    // ignore
  }
  return [];
};

interface TicketHistoryProps {
  isActive?: boolean;
  userId?: string | null;
  refreshTrigger?: number;
  onExploreCampaigns?: () => void;
}

type TicketFilter = 'ALL' | 'UNDER_REVIEW' | 'ONGOING' | 'DRAWN';

const PAGE_SIZE = 15;
const TICKET_STATUS_QUERY = 'PENDING_REVIEW,CONFIRMED';

export const TicketHistory: React.FC<TicketHistoryProps> = React.memo(({
  isActive = true,
  userId,
  refreshTrigger = 0,
  onExploreCampaigns,
}) => {
  const { t } = useLanguage();
  const initialCached = useMemo(() => getInitialCachedTickets(userId), [userId]);
  const [extraTickets, setExtraTickets] = useState<ReservationDetails[]>([]);
  const [statusFilter, setStatusFilter] = useState<TicketFilter>('ALL');
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [hasMoreOverride, setHasMoreOverride] = useState<boolean | null>(null);
  const [copiedRef, setCopiedRef] = useState<string | null>(null);
  const lastRefreshTriggerRef = useRef<number>(refreshTrigger);

  const {
    data: firstPageData,
    isLoading: isQueryLoading,
    error: queryError,
    refetch: refetchTickets,
  } = useAppQuery<ReservationDetails[]>({
    queryKey: queryKeys.myTickets(userId),
    queryFn: async () => {
      const data = await api.getMyConfirmedTickets({
        status: TICKET_STATUS_QUERY,
        limit: PAGE_SIZE,
        offset: 0,
      });
      return Array.isArray(data) ? data : [];
    },
    enabled: isActive,
    initialData: initialCached.length > 0 ? initialCached : undefined,
    initialDataUpdatedAt: initialCached.length > 0 ? 0 : undefined,
    staleTime: 45_000,
  });

  const tickets = useMemo(() => {
    const base = firstPageData ?? initialCached;
    if (extraTickets.length === 0) return base;
    const seen = new Set(base.map((item) => item.id));
    return [...base, ...extraTickets.filter((item) => !seen.has(item.id))];
  }, [firstPageData, initialCached, extraTickets]);

  const hasMore =
    hasMoreOverride !== null
      ? hasMoreOverride
      : (firstPageData ?? initialCached).length >= PAGE_SIZE;

  useEffect(() => {
    setExtraTickets([]);
    setHasMoreOverride(null);
  }, [userId]);

  useEffect(() => {
    if (Array.isArray(firstPageData)) {
      safeLocalStorage.setItem(getTicketsCacheKey(userId), JSON.stringify(firstPageData));
    }
  }, [firstPageData, userId]);

  useEffect(() => {
    if (lastRefreshTriggerRef.current !== refreshTrigger) {
      lastRefreshTriggerRef.current = refreshTrigger;
      if (isActive) {
        void refetchTickets();
      }
    }
  }, [refreshTrigger, isActive, refetchTickets]);

  const handleLoadMore = async () => {
    if (isLoadingMore || !hasMore) return;
    setIsLoadingMore(true);
    triggerHaptic('selection');
    try {
      const nextBatch = await api.getMyConfirmedTickets({
        status: TICKET_STATUS_QUERY,
        limit: PAGE_SIZE,
        offset: tickets.length,
      });
      const list = Array.isArray(nextBatch) ? nextBatch : [];
      if (list.length > 0) {
        setExtraTickets((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...list.filter((item) => !seen.has(item.id))];
        });
        setHasMoreOverride(list.length === PAGE_SIZE);
      } else {
        setHasMoreOverride(false);
      }
    } catch (err) {
      console.warn('Failed to load more tickets:', err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const isLoading = isQueryLoading && tickets.length === 0;
  const error =
    tickets.length === 0 && queryError
      ? queryError instanceof Error
        ? queryError.message
        : 'Failed to fetch tickets'
      : null;

  const handleCopy = async (ref: string) => {
    triggerHaptic('success');
    await safeCopyText(ref);
    setCopiedRef(ref);
    setTimeout(() => setCopiedRef(null), 2000);
  };

  if (isLoading && tickets.length === 0) {
    return <CustomLoader fullScreen={false} message="Loading your tickets" subtitle="Checking confirmed entries" />;
  }

  if (error) {
    return (
      <div className="max-w-md mx-auto m-4 sm:m-6 p-4 sm:p-5 rounded-2xl bg-[#0e131b] border border-rose-500/30 text-rose-300 space-y-3">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div className="flex-1 text-xs">
            <p className="font-bold text-white">{t('error')}</p>
            <p className="text-rose-300/80 mt-1">{error}</p>
          </div>
        </div>
        <button
          onClick={() => {
            triggerHaptic('light');
            void refetchTickets();
          }}
          className="w-full py-2.5 rounded-xl bg-[#131923] hover:bg-[#1a2230] border border-[#1a2230] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors active:scale-95"
        >
          <span>{t('tryAgain')}</span>
        </button>
      </div>
    );
  }

  if (tickets.length === 0) {
    return (
      <div className="max-w-md mx-auto my-8 p-6 sm:p-8 text-center fulus-card space-y-4">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-[#131923] border border-[#1a2230] flex items-center justify-center text-[#94a3b8]">
          <Ticket className="w-7 h-7 text-fulus-muted" />
        </div>
        <div>
          <h3 className="text-base font-bold text-white font-display">{t('myHistory')}</h3>
          <p className="text-xs text-[#94a3b8] mt-1">{t('noPurchasesYet')}</p>
        </div>
        {onExploreCampaigns && (
          <button
            onClick={() => {
              triggerHaptic('light');
              onExploreCampaigns();
            }}
            className="fulus-btn-primary px-5 py-2.5 text-xs font-bold inline-flex items-center gap-2 active:scale-95"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{t('openCampaigns')}</span>
          </button>
        )}
      </div>
    );
  }

  const underReviewCount = tickets.filter((item) => item.status === 'PENDING_REVIEW').length;
  const drawnCount = tickets.filter(
    (item) =>
      item.status === 'CONFIRMED' &&
      ((item.lottery?.draws && item.lottery.draws.length > 0) || item.lottery?.status === 'COMPLETED'),
  ).length;
  const ongoingCount = tickets.filter(
    (item) =>
      item.status === 'CONFIRMED' &&
      !((item.lottery?.draws && item.lottery.draws.length > 0) || item.lottery?.status === 'COMPLETED'),
  ).length;

  const filteredTickets = tickets.filter((item) => {
    const isItemDrawn =
      (item.lottery?.draws && item.lottery.draws.length > 0) || item.lottery?.status === 'COMPLETED';
    if (statusFilter === 'UNDER_REVIEW') return item.status === 'PENDING_REVIEW';
    if (statusFilter === 'DRAWN') return item.status === 'CONFIRMED' && isItemDrawn;
    if (statusFilter === 'ONGOING') return item.status === 'CONFIRMED' && !isItemDrawn;
    return true;
  });

  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-4 py-4 space-y-4 text-white pb-safe-dock select-none">
      <div className="flex items-center justify-between">
        <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2 font-display">
          <Sparkles className="w-4 h-4 text-[#00d26a]" />
          {t('myHistory')} ({tickets.length})
        </h2>
      </div>

      {/* Status Filter Pills: All / Under Review / Ongoing / Drawn */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {(
          [
            { key: 'ALL', label: `All (${tickets.length})` },
            { key: 'UNDER_REVIEW', label: `Under Review (${underReviewCount})` },
            { key: 'ONGOING', label: `Ongoing (${ongoingCount})` },
            { key: 'DRAWN', label: `Drawn (${drawnCount})` },
          ] as Array<{ key: TicketFilter; label: string }>
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => {
              triggerHaptic('selection');
              setStatusFilter(tab.key);
            }}
            className={`px-3 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap transition-all border ${statusFilter === tab.key
                ? 'bg-[#00d26a] text-black border-[#00d26a] shadow-sm shadow-[#00d26a]/20'
                : 'bg-[#0e131b] text-slate-300 border-[#1a2230] hover:text-white'
              }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {filteredTickets.length === 0 ? (
        <div className="p-6 rounded-2xl bg-[#0e131b] border border-[#1a2230] text-center space-y-2">
          <p className="text-xs font-semibold text-slate-300">
            No tickets in this filter.
          </p>
          <button
            type="button"
            onClick={() => setStatusFilter('ALL')}
            className="text-xs font-bold text-[#00d26a] hover:underline"
          >
            Show all tickets ({tickets.length})
          </button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {filteredTickets.map((res) => {
            const numbers = (res.items || [])
              .map((i) => i.numberValueSnapshot ?? (i as { numberValue?: number }).numberValue ?? 0)
              .sort((a, b) => a - b);
            const dateStr = res.submittedAt
              ? new Date(res.submittedAt).toLocaleDateString()
              : res.createdAt
                ? new Date(res.createdAt).toLocaleDateString()
                : 'Recent';

            const isCopied = copiedRef === res.publicReference;
            const isUnderReview = res.status === 'PENDING_REVIEW';
            const isRejected = res.status === 'REJECTED';
            const draws = res.lottery?.draws || [];
            const isDrawn = draws.length > 0 || res.lottery?.status === 'COMPLETED';
            const winningNumbers = draws.map((d) => d.winningNumber);
            const wonNumbers = !isUnderReview && !isRejected ? numbers.filter((n) => winningNumbers.includes(n)) : [];
            const isWinner = wonNumbers.length > 0;

            return (
              <div
                key={res.id}
                className={`ticket-stub p-4 sm:p-5 shadow-xl transition-colors ${isUnderReview
                    ? 'border-purple-500/35 hover:border-purple-400/60'
                    : 'hover:border-fulus-green/40'
                  }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${isUnderReview
                          ? 'bg-purple-500/15 border-purple-500/30 text-purple-300'
                          : 'bg-[#0c251b] border-[#123c2a] text-[#00d26a]'
                        }`}
                    >
                      {isUnderReview ? <Clock className="w-5 h-5" /> : <Ticket className="w-5 h-5" />}
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-xs sm:text-sm font-bold text-white font-display truncate">
                        {res.lottery?.title || 'Lottery'}
                      </h4>
                      {res.lottery?.prizeDescription && (
                        <div className="flex items-center gap-1.5 text-xs text-[#f59e0b] font-medium mt-0.5 truncate">
                          <Trophy className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{res.lottery.prizeDescription}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {isUnderReview ? (
                    <span className="px-2.5 py-1 rounded-full bg-purple-500/15 border border-purple-500/40 text-purple-300 font-black text-[11px] tracking-wider shrink-0 shadow-sm flex items-center gap-1">
                      <Clock className="w-3 h-3 text-purple-300" />
                      UNDER REVIEW
                    </span>
                  ) : isRejected ? (
                    <span className="px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/40 text-rose-300 font-black text-[11px] tracking-wider shrink-0 shadow-sm">
                      REJECTED
                    </span>
                  ) : isWinner ? (
                    <span className="px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/50 text-amber-300 font-black text-xs tracking-wider shrink-0 shadow-sm flex items-center gap-1 animate-pulse">
                      <Trophy className="w-3.5 h-3.5 text-amber-400" />
                      WINNER
                    </span>
                  ) : isDrawn ? (
                    <span className="px-2.5 py-1 rounded-full bg-blue-500/15 border border-blue-500/30 text-blue-400 font-black text-xs tracking-wider shrink-0 shadow-sm flex items-center gap-1">
                      <Check className="w-3.5 h-3.5 text-blue-400" />
                      ALREADY DRAWN
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-[#0c251b] border border-[#123c2a] text-[#00d26a] font-black text-xs tracking-wider shrink-0 shadow-sm">
                      CONFIRMED • ONGOING
                    </span>
                  )}
                </div>

                {isUnderReview && (
                  <p className="mt-2.5 px-2.5 py-1.5 rounded-lg bg-purple-500/10 border border-purple-500/20 text-[11px] text-purple-200/90 leading-snug">
                    Payment submitted — under admin review. Your ticket will become Confirmed once verified.
                  </p>
                )}

                {/* Perforated Divider */}
                <div className="ticket-notch-divider" />

                {/* Lucky Numbers Display */}
                <div className="fulus-card-nested p-3">
                  <span className="text-xs text-[#94a3b8] block mb-1.5 font-semibold">
                    {t('luckyNumbers')} ({res.ticketCount || numbers.length}):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {numbers.map((n) => {
                      const isWinningNumber = !isUnderReview && !isRejected && winningNumbers.includes(n);
                      return (
                        <span
                          key={n}
                          className={`px-2.5 py-1 rounded-lg font-mono font-bold text-xs sm:text-sm shadow-sm flex items-center gap-1 transition-all ${isWinningNumber
                            ? 'bg-amber-500/25 border-2 border-amber-400 text-amber-300 shadow-amber-500/20 ring-2 ring-amber-400/30'
                            : isUnderReview
                              ? 'bg-purple-500/15 border border-purple-500/30 text-purple-200'
                              : 'bg-[#0c251b] border border-[#123c2a] text-[#00d26a]'
                            }`}
                        >
                          {isWinningNumber && <Trophy className="w-3 h-3 text-amber-400" />}
                          <span>{n}</span>
                        </span>
                      );
                    })}
                  </div>
                  {res.totalAmountMinor && (
                    <div className="flex items-center justify-between text-xs pt-2 mt-2 border-t border-[#1a2230]">
                      <span className="text-[#94a3b8]">
                        {isUnderReview ? 'Amount Submitted:' : 'Total Paid:'}
                      </span>
                      <span className={`font-mono font-bold ${isUnderReview ? 'text-purple-300' : 'text-[#00d26a]'}`}>
                        {(Number(res.totalAmountMinor) / 100).toFixed(2)} ETB
                        {(res.ticketCount || numbers.length) > 1 && res.lottery?.ticketPriceMinor && (
                          <span className="text-[10px] text-slate-400 font-normal ml-1">
                            ({res.ticketCount || numbers.length} × {(Number(res.lottery.ticketPriceMinor) / 100).toFixed(2)} ETB)
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                </div>

                {/* Bottom Stub Info with 1-Tap Copy & Status Pill */}
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#94a3b8]">
                  <button
                    onClick={() => handleCopy(res.publicReference)}
                    className="font-mono text-[#94a3b8] hover:text-white flex items-center gap-1 transition-colors active:scale-95 text-xs font-semibold"
                    title="Click to copy ref"
                  >
                    <span>Ref: {res.publicReference}</span>
                    {isCopied ? (
                      <Check className="w-3.5 h-3.5 text-[#00d26a]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </button>

                  <div className="flex items-center gap-2 flex-wrap">
                    {isUnderReview ? (
                      <div className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/30 text-purple-300 text-xs font-bold flex items-center gap-1 shadow-sm select-none cursor-default">
                        <Clock className="w-3.5 h-3.5 text-purple-300" />
                        <span>Pending Verification</span>
                      </div>
                    ) : (
                      <div
                        className="px-2.5 py-1 rounded-lg bg-[#0c251b] border border-[#123c2a] text-[#00d26a] text-xs font-bold flex items-center gap-1 shadow-sm select-none cursor-default"
                        title="100% Trusted Official Draw"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-[#00d26a]" />
                        <span>100% Trusted</span>
                      </div>
                    )}

                    {/* On already drawn tickets, show the drawn lucky number directly in place */}
                    {!isUnderReview && isDrawn && winningNumbers.length > 0 && (
                      <div
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 shadow-sm select-none ${isWinner
                          ? 'bg-amber-500/20 border border-amber-500/40 text-amber-300'
                          : 'bg-[#131923] border border-[#1a2230] text-slate-300'
                          }`}
                      >
                        <Trophy className="w-3.5 h-3.5 text-amber-400" />
                        <span>Lucky #{winningNumbers.join(', #')}</span>
                      </div>
                    )}

                    <span className="flex items-center gap-1 text-[#94a3b8] text-xs font-medium">
                      <Calendar className="w-3.5 h-3.5" />
                      {dateStr}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Load More Pagination Button */}
          {hasMore && (
            <div className="pt-2 pb-4 text-center">
              <button
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                className="px-6 py-2.5 rounded-xl bg-[#131923] hover:bg-[#1a2230] border border-[#1a2230] text-xs font-bold text-slate-200 hover:text-white transition-all shadow-md active:scale-95 disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isLoadingMore ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00d26a]" />
                    <span>Loading more tickets...</span>
                  </>
                ) : (
                  <span>Load More Tickets</span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

