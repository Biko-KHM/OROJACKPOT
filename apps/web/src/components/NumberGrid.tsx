import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search,
  X,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  Sparkles,
  Loader2,
  AlertTriangle,
  ArrowLeft,
} from 'lucide-react';
import { CampaignSummary, NumberStatus } from '../types/index.js';
import { api } from '../api/client.js';
import { useLanguage } from '../context/LanguageContext.js';
import { triggerHaptic } from '../utils/haptics.js';
import { useAppQuery } from '../lib/queryClient.js';
import { queryKeys } from '../lib/queryKeys.js';
import {
  useRealtimeConnectionStatus,
  useRealtimeLotterySubscription,
} from '../lib/realtimeSync.js';

interface NumberGridProps {
  campaign: CampaignSummary;
  selectedNumbers: number[];
  onToggleNumber: (numberValue: number) => void;
  onBack: () => void;
  onCheckout: () => void;
  isCheckingOut?: boolean;
  conflictBanner?: string | null;
  onClearConflictBanner?: () => void;
}

const ITEMS_PER_ROW = 5;
const ROW_HEIGHT = 68; // px per row (height + gap)
const BUFFER_ROWS = 4;

interface NumberCellProps {
  numberValue: number;
  rowIndex: number;
  colIndex: number;
  state: NumberStatus | 'SELECTED';
  onSelect: (numberValue: number) => void;
}

const NumberCell = React.memo<NumberCellProps>(
  ({ numberValue, rowIndex, colIndex, state, onSelect }) => {
    let buttonStyle =
      'bg-[#050505] border-emerald-500/65 text-white shadow-md shadow-black/70 hover:bg-[#0d1414] hover:border-fulus-green active:scale-95';
    let numberClass =
      'text-[15px] sm:text-base font-extrabold tracking-tight leading-none font-mono text-white';
    let badgeIcon: React.ReactNode = (
      <CheckCircle2
        data-testid="available-circle-icon"
        className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-fulus-green"
      />
    );

    if (state === 'SELECTED') {
      buttonStyle =
        'bg-fulus-green border-white text-white shadow-lg shadow-fulus-green/40 scale-[0.97] ring-2 ring-emerald-300/70 active:scale-90';
      numberClass =
        'text-[15px] sm:text-base font-black tracking-tight leading-none font-mono text-white';
      badgeIcon = <Sparkles className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-white" strokeWidth={2.5} />;
    } else if (state === 'HELD') {
      buttonStyle =
        'bg-[#1a1308] border-amber-500/65 text-amber-200 cursor-not-allowed';
      numberClass =
        'text-[15px] sm:text-base font-bold tracking-tight leading-none font-mono text-amber-200';
      badgeIcon = <Clock className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-amber-400" strokeWidth={2.5} />;
    } else if (state === 'PENDING_REVIEW') {
      buttonStyle =
        'bg-[#160f24] border-purple-500/65 text-purple-200 cursor-not-allowed';
      numberClass =
        'text-[15px] sm:text-base font-bold tracking-tight leading-none font-mono text-purple-200';
      badgeIcon = <Eye className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-purple-400" strokeWidth={2.5} />;
    } else if (state === 'RESERVED') {
      buttonStyle =
        'bg-[#111824] border-[#364966] text-slate-200 cursor-not-allowed shadow-inner';
      numberClass =
        'text-[15px] sm:text-base font-bold tracking-tight leading-none font-mono text-slate-200';
      badgeIcon = (
        <span
          data-testid="sold-check-icon"
          className="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/50"
          aria-hidden="true"
        >
          <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={3.5} />
        </span>
      );
    }

    const top = rowIndex * ROW_HEIGHT;
    const leftPercent = colIndex * 20;

    return (
      <div
        style={{
          position: 'absolute',
          top: `${top}px`,
          left: `${leftPercent}%`,
          width: '20%',
          height: '60px',
          padding: '3px',
        }}
      >
        <button
          onClick={() => onSelect(numberValue)}
          disabled={state !== 'AVAILABLE' && state !== 'SELECTED'}
          className={`w-full h-full rounded-2xl border-2 flex flex-col items-center justify-center gap-1 transition-all ${buttonStyle}`}
          aria-label={`Number ${numberValue}, Status: ${state}`}
        >
          <span className={numberClass}>{numberValue}</span>
          <span className="flex items-center justify-center">{badgeIcon}</span>
        </button>
      </div>
    );
  },
);

export const NumberGrid: React.FC<NumberGridProps> = React.memo(({
  campaign,
  selectedNumbers,
  onToggleNumber,
  onBack,
  onCheckout,
  isCheckingOut = false,
  conflictBanner: _conflictBanner,
  onClearConflictBanner: _onClearConflictBanner,
}) => {
  const { t } = useLanguage();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const isRealtimeConnected = useRealtimeConnectionStatus();
  useRealtimeLotterySubscription(campaign.id);

  const containerRef = useRef<HTMLDivElement>(null);
  const rafScrollRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [containerHeight, setContainerHeight] = useState<number>(500);

  // Generate all number values in the campaign range
  const allNumbers = useMemo(() => {
    const list: number[] = [];
    for (let i = campaign.numberStart; i <= campaign.numberEnd; i++) {
      list.push(i);
    }
    return list;
  }, [campaign.numberStart, campaign.numberEnd]);

  // Filtered numbers based on search query
  const filteredNumbers = useMemo(() => {
    if (!searchQuery.trim()) return allNumbers;
    const query = searchQuery.trim().toLowerCase();
    return allNumbers.filter((num) => num.toString().includes(query));
  }, [allNumbers, searchQuery]);

  const {
    data: summaryData,
    isLoading: isSummaryLoading,
    error: summaryError,
    refetch: refetchSummary,
  } = useAppQuery({
    queryKey: queryKeys.numbersSummary(campaign.id),
    queryFn: () => api.getNumbersSummary(campaign.id),
    staleTime: 10_000,
    refetchInterval: !isRealtimeConnected
      ? () =>
          typeof document === 'undefined' || document.visibilityState === 'visible'
            ? 12_000
            : false
      : false,
  });

  const statusMap = useMemo(() => {
    const map = new Map<number, NumberStatus>();
    if (!summaryData?.ranges) return map;
    for (const range of summaryData.ranges) {
      for (let n = range.start; n <= range.end; n++) {
        map.set(n, range.status);
      }
    }
    return map;
  }, [summaryData]);

  const selectedSet = useMemo(() => new Set(selectedNumbers), [selectedNumbers]);
  const isLoading = isSummaryLoading && statusMap.size === 0;
  const errorMessage =
    !summaryData && summaryError
      ? summaryError instanceof Error
        ? summaryError.message
        : 'Failed to fetch inventory'
      : null;

  // Measure container height
  useEffect(() => {
    if (!containerRef.current) return;
    const updateSize = () => {
      if (containerRef.current) {
        setContainerHeight(containerRef.current.clientHeight);
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => {
      window.removeEventListener('resize', updateSize);
      if (rafScrollRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafScrollRef.current);
      }
    };
  }, []);

  // Track scroll position smoothly via requestAnimationFrame
  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const nextScrollTop = e.currentTarget.scrollTop;
    if (typeof requestAnimationFrame !== 'function') {
      setScrollTop(nextScrollTop);
      return;
    }
    if (rafScrollRef.current !== null) return;
    rafScrollRef.current = requestAnimationFrame(() => {
      rafScrollRef.current = null;
      setScrollTop(nextScrollTop);
    });
  }, []);

  // Virtualization Calculations
  const totalRows = Math.ceil(filteredNumbers.length / ITEMS_PER_ROW);
  const totalGridHeight = totalRows * ROW_HEIGHT;

  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
  const endRow = Math.min(
    totalRows,
    Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + BUFFER_ROWS,
  );

  const visibleNumbers = useMemo(() => {
    const items: Array<{ numberValue: number; rowIndex: number; colIndex: number }> = [];
    for (let row = startRow; row < endRow; row++) {
      for (let col = 0; col < ITEMS_PER_ROW; col++) {
        const index = row * ITEMS_PER_ROW + col;
        if (index < filteredNumbers.length) {
          items.push({
            numberValue: filteredNumbers[index]!,
            rowIndex: row,
            colIndex: col,
          });
        }
      }
    }
    return items;
  }, [filteredNumbers, startRow, endRow]);

  const pricePerTicket = Number(campaign.ticketPriceMinor) / 100;
  const totalPrice = (pricePerTicket * selectedNumbers.length).toFixed(2);

  const getNumberState = useCallback(
    (num: number): NumberStatus | 'SELECTED' => {
      if (selectedSet.has(num)) return 'SELECTED';
      return statusMap.get(num) || 'AVAILABLE';
    },
    [selectedSet, statusMap],
  );

  const handleNumberClick = useCallback(
    (num: number) => {
      const state = selectedSet.has(num) ? 'SELECTED' : statusMap.get(num) || 'AVAILABLE';
      if (state === 'AVAILABLE' || state === 'SELECTED') {
        triggerHaptic('selection');
        onToggleNumber(num);
      } else {
        triggerHaptic('warning');
      }
    },
    [selectedSet, statusMap, onToggleNumber],
  );

  const handleClearSelection = () => {
    triggerHaptic('light');
    for (const num of [...selectedNumbers]) {
      onToggleNumber(num);
    }
  };

  return (
    <div className="flex flex-col h-screen h-[100dvh] max-w-4xl mx-auto bg-[#080b10] text-slate-100 select-none pb-safe">
      {/* Top Bar with Campaign Info & Back */}
      <div className="p-2.5 sm:p-3.5 bg-[#0e131b]/95 border-b border-[#1a2230] flex items-center justify-between gap-2.5 shrink-0 backdrop-blur-xl">
        <button
          onClick={() => {
            triggerHaptic('light');
            onBack();
          }}
          className="p-2 rounded-xl bg-[#131923] hover:bg-[#1a2230] text-slate-300 transition-colors shrink-0 active:scale-95"
          aria-label="Back to campaigns"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>

        <div className="flex-1 min-w-0">
          <h2 className="text-xs sm:text-sm font-extrabold text-white truncate font-display">
            {campaign.title}
          </h2>
          <p className="text-[11px] sm:text-xs text-amber-400 flex items-center gap-1 truncate font-medium">
            <Sparkles className="w-3 h-3 shrink-0" />
            <span className="truncate">{campaign.prizeDescription}</span>
            <span>•</span>
            <span className="font-mono text-fulus-green font-bold shrink-0">
              {pricePerTicket.toFixed(2)} ETB
            </span>
          </p>
        </div>
      </div>

      {/* Search Input & Selection Counter */}
      <div className="px-2.5 sm:px-4 py-1.5 bg-[#0a0d14] border-b border-[#1a2230] flex items-center gap-2 shrink-0">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="number"
            inputMode="numeric"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('searchNumber')}
            className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-[#0e131b] border border-[#1a2230] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-fulus-green transition-colors font-mono"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-0.5"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="px-2.5 py-1.5 rounded-xl bg-[#0c251b] border border-[#123c2a] text-fulus-green text-[10.5px] sm:text-xs font-bold whitespace-nowrap font-mono shadow-sm flex items-center gap-1.5">
          <span>
            {t('numbersSelected', {
              count: selectedNumbers.length,
            })}
          </span>
          {selectedNumbers.length > 0 && (
            <button
              onClick={handleClearSelection}
              className="text-[10px] text-rose-400 hover:text-rose-300 font-bold ml-0.5 hover:underline"
              title="Clear selection"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Minimal Accessible Status Legend */}
      <div className="px-2.5 sm:px-4 py-1 bg-[#080b10] border-b border-[#1a2230] flex items-center justify-between text-[9px] sm:text-[9.5px] overflow-x-auto no-scrollbar gap-1.5 shrink-0">
        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider shrink-0 mr-0.5">
          {t('legend')}:
        </span>
        <div className="flex items-center gap-1 text-emerald-400 font-medium shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>
          <span>{t('statusAvailable')}</span>
        </div>
        <div className="flex items-center gap-1 text-amber-400 font-medium shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block"></span>
          <span>{t('statusHeld')}</span>
        </div>
        <div className="flex items-center gap-1 text-purple-400 font-medium shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-purple-500 inline-block"></span>
          <span>{t('statusPendingReview')}</span>
        </div>
        <div className="flex items-center gap-1 text-slate-200 font-semibold shrink-0">
          <span className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-emerald-500/15 border border-emerald-400/50">
            <Check className="w-2.5 h-2.5 text-emerald-400" strokeWidth={3.5} />
          </span>
          <span>{t('statusReserved')}</span>
        </div>
      </div>

      {/* Error notification banner */}
      {errorMessage && (
        <div className="mx-3 sm:mx-4 my-2 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span className="flex-1">{errorMessage}</span>
          <button
            onClick={() => {
              triggerHaptic('light');
              void refetchSummary();
            }}
            className="font-bold underline ml-1"
          >
            Retry
          </button>
        </div>
      )}

      {/* Virtualized Grid Viewport */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-2 sm:px-4 py-2 relative scroll-touch"
        style={{ contain: 'strict' }}
      >
        {isLoading ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-400 space-y-2">
            <Loader2 className="w-6 h-6 animate-spin text-fulus-green" />
            <p className="text-xs">{t('loading')}</p>
          </div>
        ) : filteredNumbers.length === 0 ? (
          <div className="text-center py-12 text-slate-400 text-xs">
            No numbers match your search "{searchQuery}".
          </div>
        ) : (
          <>
            <div
              className="w-full relative"
              style={{ height: `${totalGridHeight}px` }}
            >
              {visibleNumbers.map(({ numberValue, rowIndex, colIndex }) => (
                <NumberCell
                  key={numberValue}
                  numberValue={numberValue}
                  rowIndex={rowIndex}
                  colIndex={colIndex}
                  state={getNumberState(numberValue)}
                  onSelect={handleNumberClick}
                />
              ))}
            </div>
            {/* Bottom clearance spacer so final row scrolls cleanly above the floating bottom menubar */}
            <div
              aria-hidden="true"
              style={{
                height:
                  selectedNumbers.length > 0
                    ? '16px'
                    : 'max(calc(env(safe-area-inset-bottom, 0px) + 5.5rem), 5.75rem)',
              }}
            />
          </>
        )}
      </div>

      {/* Floating Bottom Selection Bar (Mobile Ergonomics, Above Safe Area & Dock) */}
      {selectedNumbers.length > 0 && (
        <div className="p-3 sm:p-4 bg-[#0e131b]/95 border-t border-fulus-border backdrop-blur-2xl flex items-center justify-between gap-3 shadow-2xl shrink-0 z-30 mb-14 sm:mb-16">
          <div>
            <div className="text-[10px] text-fulus-muted uppercase font-bold tracking-wider flex items-center gap-1.5">
              <span>
                {t('totalPrice')} ({selectedNumbers.length} {selectedNumbers.length === 1 ? 'ticket' : 'tickets'} × {pricePerTicket.toFixed(2)} ETB)
              </span>
              <span className="text-[#00d26a] text-[9px] font-semibold bg-[#00d26a]/15 px-1.5 py-0.5 rounded-md border border-[#00d26a]/30">
                Draft Saved
              </span>
            </div>
            <span className="text-base sm:text-lg font-black text-fulus-green font-mono">
              {totalPrice} <span className="text-xs font-semibold text-fulus-muted">ETB</span>
            </span>
          </div>

          <button
            onClick={() => {
              if (isCheckingOut) return;
              triggerHaptic('medium');
              onCheckout();
            }}
            disabled={isCheckingOut}
            className="fulus-btn-primary px-5 py-2.5 sm:px-6 sm:py-3 text-xs sm:text-sm font-bold shadow-xl active:scale-95 disabled:opacity-60 flex items-center gap-2"
          >
            {isCheckingOut && <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />}
            <span>{isCheckingOut ? t('holdingTickets') : t('holdButton')}</span>
          </button>
        </div>
      )}
    </div>
  );
});

