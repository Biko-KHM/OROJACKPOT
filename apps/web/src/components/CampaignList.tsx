import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Trophy,
  ChevronRight,
  Sparkles,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
  Clock,
  X,
  Megaphone,
  PartyPopper,
  Lock,
  Video,
  Radio,
  ExternalLink,
  User,
} from 'lucide-react';
import { CampaignSummary } from '../types/index.js';
import { api } from '../api/client.js';
import { useLanguage } from '../context/LanguageContext.js';
import { CustomLoader } from './CustomLoader.js';
import { triggerHaptic } from '../utils/haptics.js';
import { ConfettiCanvas } from './ConfettiCanvas.js';
import { ConfirmDialog } from './ConfirmDialog.js';

const CACHED_CAMPAIGNS_KEY = 'hiree_cached_campaigns';

const getInitialCachedCampaigns = (): CampaignSummary[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CACHED_CAMPAIGNS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as CampaignSummary[];
      }
    }
  } catch {
    // ignore
  }
  return [];
};

const openExternalLink = (url: string) => {
  try {
    const tg = (window as unknown as { Telegram?: { WebApp?: { openLink?: (u: string) => void } } })?.Telegram?.WebApp;
    if (tg?.openLink) {
      tg.openLink(url);
      return;
    }
  } catch {
    // fallback
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};

interface CampaignListProps {
  onSelectCampaign: (campaign: CampaignSummary) => void;
  isActive?: boolean;
}

export const CampaignList: React.FC<CampaignListProps> = ({
  onSelectCampaign,
  isActive = true,
}) => {
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const { t } = useLanguage();
  const initialCached = getInitialCachedCampaigns();
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>(initialCached);
  // Zero-wait startup: If cached campaigns exist, render immediately (isLoading = false)!
  const [isLoading, setIsLoading] = useState<boolean>(initialCached.length === 0);
  const [error, setError] = useState<string | null>(null);
  const [selectedComingSoon, setSelectedComingSoon] = useState<CampaignSummary | null>(null);
  const [confettiBurstKeys, setConfettiBurstKeys] = useState<Record<string, number>>({});
  const [myWinningNumbers, setMyWinningNumbers] = useState<Set<number>>(new Set());
  const [verifyDrawCampaign, setVerifyDrawCampaign] = useState<CampaignSummary | null>(null);
  const hasMountedRef = useRef(false);
  const hasCampaignsRef = useRef(initialCached.length > 0);

  const fetchCampaigns = useCallback(async (silent = false, forceRefresh = false) => {
    if (!silent && !hasCampaignsRef.current) {
      setIsLoading(true);
    }
    setError(null);
    try {
      const data = await api.getOpenCampaigns({ forceRefresh });
      hasCampaignsRef.current = data.length > 0;
      setCampaigns(data);
      try {
        localStorage.setItem(CACHED_CAMPAIGNS_KEY, JSON.stringify(data));
      } catch {
        // ignore
      }
    } catch (err: unknown) {
      if (!hasCampaignsRef.current) {
        const msg = err instanceof Error ? err.message : 'Failed to load campaigns';
        setError(msg);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // Always fetch live counts from API on initial mount (silent if cache populated)
    void fetchCampaigns(initialCached.length > 0, true);

    // Defer checking winning ticket numbers by 1200ms so initial campaign rendering is 100% unimpeded
    const timer = setTimeout(() => {
      void api
        .getMyConfirmedTickets()
        .then((reservations) => {
          const numbers = new Set<number>();
          reservations.forEach((r) => {
            r.items.forEach((item) => numbers.add(item.numberValueSnapshot));
          });
          setMyWinningNumbers(numbers);
        })
        .catch(() => {
          // Guest / unauthenticated fallback
        });
    }, 1200);

    return () => clearTimeout(timer);
  }, [fetchCampaigns]);

  // Refresh silently whenever user navigates back to the Campaigns screen or while viewing
  useEffect(() => {
    if (!isActive) return;

    if (hasMountedRef.current) {
      void fetchCampaigns(true, true);
    } else {
      hasMountedRef.current = true;
    }

    const interval = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void fetchCampaigns(true, true);
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [isActive, fetchCampaigns]);

  const triggerCelebration = (campaignId: string) => {
    triggerHaptic('success');
    setConfettiBurstKeys((prev) => ({
      ...prev,
      [campaignId]: (prev[campaignId] || 0) + 1,
    }));
  };

  const handleCampaignClick = (camp: CampaignSummary) => {
    if (camp.status === 'COMPLETED' || Boolean(camp.latestDraw)) {
      triggerCelebration(camp.id);
      return;
    }
    if (camp.status === 'CLOSED') {
      triggerHaptic('light');
      void fetchCampaigns();
      return;
    }
    if (camp.status === 'DRAFT') {
      triggerHaptic('light');
      setSelectedComingSoon(camp);
      return;
    }
    triggerHaptic('medium');
    onSelectCampaign(camp);
  };

  if (isLoading && campaigns.length === 0) {
    return <CustomLoader fullScreen={false} message="Loading active lotteries" />;
  }

  if (error) {
    return (
      <div className="max-w-lg mx-auto m-4 sm:m-6 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-300 flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
        <div className="flex-1 text-sm">
          <p className="font-semibold">{t('error')}</p>
          <p className="text-xs text-rose-300/80 mt-0.5">{error}</p>
          <button
            onClick={() => {
              triggerHaptic('light');
              void fetchCampaigns();
            }}
            className="mt-3 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs font-bold transition-colors active:scale-95"
          >
            {t('refreshAvailability')}
          </button>
        </div>
      </div>
    );
  }

  if (campaigns.length === 0) {
    return (
      <div className="max-w-md mx-auto my-8 sm:my-12 p-6 sm:p-8 text-center rounded-2xl bg-slate-900/60 border border-slate-800 backdrop-blur-sm">
        <div className="w-12 h-12 mx-auto mb-3 rounded-2xl bg-slate-800 flex items-center justify-center text-slate-400">
          <Sparkles className="w-6 h-6 text-emerald-400" />
        </div>
        <h3 className="text-base font-bold text-slate-200">{t('openCampaigns')}</h3>
        <p className="text-xs text-slate-400 mt-1">{t('noActiveCampaigns')}</p>
        <button
          onClick={() => {
            triggerHaptic('light');
            void fetchCampaigns();
          }}
          className="mt-4 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-md shadow-emerald-600/20 active:scale-95"
        >
          {t('refreshAvailability')}
        </button>
      </div>
    );
  }

  // Sort priority: OPEN (active buy) -> CLOSED (waiting for draw) -> COMPLETED (drawn winners) -> DRAFT (coming soon)
  const sortedCampaigns = [...campaigns].sort((a, b) => {
    const order: Record<string, number> = {
      OPEN: 1,
      CLOSED: 2,
      COMPLETED: 3,
      DRAFT: 4,
    };
    const orderA = order[a.status] || 5;
    const orderB = order[b.status] || 5;
    return orderA - orderB;
  });

  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-4 py-3 sm:py-5 space-y-4 sm:space-y-5 pb-safe-dock">
      {/* ------------------------------------------------------------------------ */}
      {/* Compact Authentic Hero Trust Card                                        */}
      {/* ------------------------------------------------------------------------ */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#0c231a] via-[#0d1623] to-[#111b2a] border border-emerald-500/20 px-3.5 py-3 shadow-lg">
        <div className="pointer-events-none absolute -top-10 -right-10 w-28 h-28 rounded-full bg-[#00d26a]/10 blur-2xl" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-emerald-400/40 to-transparent" />

        <div className="relative z-10 flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl overflow-hidden p-0.5 bg-gradient-to-tr from-[#00d26a]/70 via-amber-400/50 to-[#00d26a]/50 shadow-md shadow-[#00d26a]/15 shrink-0">
            <img
              src="/logoah-128.png"
              alt="Abera Hailu House Equb"
              loading="eager"
              decoding="async"
              width={44}
              height={44}
              className="w-full h-full object-cover rounded-[10px]"
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm sm:text-base font-black text-white tracking-tight font-display truncate">
                {t('openCampaigns')}
              </h2>
              <span className="shrink-0 inline-flex items-center gap-1 text-[10.5px] text-[#00d26a] font-extrabold bg-[#091f16] px-2 py-0.5 rounded-lg border border-emerald-500/25 select-none">
                <ShieldCheck className="w-3 h-3 text-[#00d26a]" />
                100% Trusted
              </span>
            </div>

            <p className="mt-1 text-[11.5px] sm:text-xs text-slate-300 font-medium leading-snug">
              <span className="text-emerald-300 font-semibold">Online &amp; easy on-hand lottery</span>{' '}
              to change your future.
            </p>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------------------------ */}
      {/* Campaign Cards List (Optimized for Mobile Touch)                        */}
      {/* ------------------------------------------------------------------------ */}
      <div className="space-y-3 sm:space-y-4">
        {sortedCampaigns.map((camp) => {
          const isDraft = camp.status === 'DRAFT';
          const isCompleted = camp.status === 'COMPLETED' || Boolean(camp.latestDraw);
          const isClosedWaiting = camp.status === 'CLOSED' && !camp.latestDraw;
          const priceEtb = (Number(camp.ticketPriceMinor) / 100).toFixed(2);
          const total = camp.totalNumbers || Math.max(1, camp.numberEnd - camp.numberStart + 1);
          const rawReserved = Number(camp.reservedNumbers ?? 0);
          const availableCount =
            typeof camp.availableNumbers === 'number'
              ? Math.max(0, Math.min(total, camp.availableNumbers))
              : Math.max(0, total - Math.min(total, Math.max(0, rawReserved)));
          const sold = Math.max(0, Math.min(total, Math.max(rawReserved, total - availableCount)));
          const rawPercentage = total > 0 ? Math.min(100, (sold / total) * 100) : 0;
          const percentage =
            sold <= 0
              ? '0'
              : sold >= total
              ? '100'
              : rawPercentage < 1
              ? rawPercentage.toFixed(1)
              : rawPercentage > 99
              ? rawPercentage.toFixed(1)
              : String(Math.round(rawPercentage));
          const progressFillWidth = sold <= 0 ? 0 : Math.min(100, Math.max(rawPercentage, 2));
          const hasWinningTicket = camp.latestDraw
            ? myWinningNumbers.has(camp.latestDraw.winningNumber)
            : false;
          const burstKey = confettiBurstKeys[camp.id] || 0;

          // ------------------------------------------------------------------
          // 1. CELEBRATORY WINNER DRAWN CARD (Confetti & Congratulations)
          // ------------------------------------------------------------------
          if (isCompleted) {
            return (
              <div
                key={camp.id}
                onClick={() => handleCampaignClick(camp)}
                className="ticket-stub p-4 sm:p-5 relative overflow-hidden bg-gradient-to-br from-[#1a1c12] via-[#0f1418] to-[#0c1a14] border border-amber-500/40 hover:border-amber-400/60 shadow-xl shadow-amber-500/5 group cursor-pointer transition-all duration-200 select-none"
              >
                {/* Floating Confetti Particle Shower */}
                <ConfettiCanvas
                  key={`confetti-${camp.id}-${burstKey}`}
                  active={true}
                  particleCount={60}
                />

                {/* Top Row: Golden Trophy + Winner Drawn Badge */}
                <div className="flex items-start justify-between gap-3 mb-3 relative z-10">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-500/20 to-amber-600/30 border border-amber-500/40 flex items-center justify-center text-amber-300 shadow-md shadow-amber-500/20 shrink-0">
                      <Trophy className="w-6 h-6 text-amber-300 animate-pulse" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-500/20 to-emerald-500/20 border border-amber-500/40 text-amber-300 text-xs font-black uppercase tracking-wider">
                          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                          <span>{t('winnerAnnounced')}</span>
                        </span>
                      </div>
                      <h3 className="text-sm sm:text-base font-extrabold text-white leading-tight truncate font-display mt-0.5">
                        {camp.prizeDescription}
                      </h3>
                      <p className="text-xs text-fulus-muted font-medium truncate">{camp.title}</p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="px-2.5 py-1 rounded-xl bg-amber-500/10 border border-amber-500/30 shadow-sm">
                      <span className="text-xs sm:text-sm font-black text-amber-300 font-mono">
                        COMPLETED
                      </span>
                    </div>
                  </div>
                </div>

                {/* Celebratory Congratulations Hero Display */}
                <div className="my-3 p-3.5 rounded-2xl bg-gradient-to-r from-amber-500/15 via-[#0e1f18] to-emerald-500/15 border border-amber-500/30 text-center relative overflow-hidden z-10">
                  <div className="absolute top-0 right-0 w-24 h-24 bg-amber-500/10 rounded-full blur-xl pointer-events-none" />

                  <span className="text-[11px] font-black uppercase tracking-widest text-amber-300 block mb-1">
                    🎉 {t('congratulationsWinner')} 🎉
                  </span>

                  <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-xl bg-gradient-to-r from-[#17140b] to-[#0c1f16] border border-amber-400/50 shadow-lg shadow-amber-500/20 my-1">
                    <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="text-xs text-amber-200/90 font-medium">Lucky Ticket</span>
                    <span className="text-lg sm:text-xl font-black text-amber-300 font-mono tracking-tight drop-shadow-[0_0_8px_rgba(251,191,36,0.6)]">
                      #{camp.latestDraw?.winningNumber}
                    </span>
                  </div>

                  {camp.latestDraw?.winnerName && (
                    <div className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 text-xs font-bold">
                      <User className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>
                        {t('winnerLabel')}: {camp.latestDraw.winnerName}
                      </span>
                    </div>
                  )}

                  {camp.latestDraw?.winners && camp.latestDraw.winners.length > 1 && (
                    <div className="mt-2 space-y-1 text-left max-w-sm mx-auto">
                      <span className="text-[10px] font-black uppercase tracking-wider text-amber-300/90 block text-center">
                        {t('winnersHeading')}
                      </span>
                      <div className="space-y-1">
                        {camp.latestDraw.winners.map((w, idx) => (
                          <div
                            key={`${camp.id}-winner-${idx}-${w.ticketNumber}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-[#0d141d]/90 border border-amber-500/20 text-[11px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-black text-amber-300 shrink-0">
                                #{w.ticketNumber}
                              </span>
                              <span className="font-bold text-white truncate">{w.winnerName}</span>
                            </div>
                            {w.prizeLabel && (
                              <span className="text-[10px] text-emerald-300/90 font-semibold shrink-0 truncate max-w-[120px]">
                                {w.prizeLabel}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {camp.latestDraw?.prizeLabel && (
                    <p className="text-[11px] text-emerald-300/90 font-semibold mt-1.5">
                      {t('prizeLabel')}: {camp.latestDraw.prizeLabel}
                    </p>
                  )}

                  {hasWinningTicket && (
                    <div className="mt-2 text-xs font-black text-emerald-400 bg-emerald-500/20 py-1 px-3 rounded-lg border border-emerald-500/40 animate-bounce inline-block">
                      🌟 {t('youWonThisDraw')} 🌟
                    </div>
                  )}
                </div>

                {/* Perforated divider */}
                <div className="ticket-notch-divider" />

                {/* Bottom Row: 100% Trusted Badge & Celebrate Buttons */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-1 relative z-10">
                  <div className="flex items-center gap-1.5 text-[10.5px] text-fulus-muted">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#00d26a] shrink-0" />
                    <span>Verified Random • 100% Fair</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerCelebration(camp.id);
                      }}
                      className="py-2 px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 active:scale-95 transition-all shadow-sm"
                      title="Throw Confetti"
                    >
                      <PartyPopper className="w-3.5 h-3.5" />
                      <span>{t('throwConfetti')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setVerifyDrawCampaign(camp);
                      }}
                      className="py-2 px-3.5 rounded-xl bg-gradient-to-r from-emerald-600/30 to-[#0c251b] hover:from-emerald-600/50 hover:to-[#123c2a] border border-[#00d26a]/40 text-[#00d26a] hover:text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer"
                      title="Verify the Draw Video"
                    >
                      <Video className="w-3.5 h-3.5 text-[#00d26a]" />
                      <span>Verify the Draw</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          }

          // ------------------------------------------------------------------
          // 2. DRAW IN PROGRESS / WAITING FOR DRAW CARD
          // ------------------------------------------------------------------
          if (isClosedWaiting) {
            return (
              <div
                key={camp.id}
                onClick={() => handleCampaignClick(camp)}
                className="relative rounded-[24px] p-4 sm:p-5 overflow-hidden bg-[#120c03] border border-[#FDCE02]/50 hover:border-[#FDCE02]/85 shadow-[0_18px_42px_rgba(253,206,2,0.14)] group cursor-pointer transition-all duration-200 select-none"
              >
                {/* Creative Campaign Image Background Layer */}
                {camp.imageUrl ? (
                  <>
                    <img
                      src={camp.imageUrl}
                      alt={camp.prizeDescription || camp.title}
                      loading="lazy"
                      decoding="async"
                      data-testid="draw-progress-bg-image"
                      className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-105 group-hover:scale-110 transition-transform duration-700 opacity-50 saturate-125"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#0e0902]/92 via-[#150d03]/72 to-[#1f1203]/88" />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-transparent via-[#FDCE02]/10 to-orange-500/25" />
                  </>
                ) : (
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#1f1504] via-[#120b03] to-[#1e1003]" />
                )}

                {/* Ambient Warm Gold & Orange Spotlight Glow */}
                <div className="absolute -top-6 -right-6 w-40 h-40 bg-[#FDCE02]/20 rounded-full blur-3xl animate-pulse pointer-events-none" />
                <div className="absolute -bottom-8 -left-8 w-36 h-36 bg-orange-500/15 rounded-full blur-3xl pointer-events-none" />

                {/* Top Row: Thumbnail / Clock Badge + Draw In Progress Pill */}
                <div className="flex items-start justify-between gap-3 mb-3 relative z-10">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative w-12 h-12 sm:w-13 sm:h-13 rounded-2xl bg-[#FDCE02]/15 border border-[#FDCE02]/50 flex items-center justify-center text-[#FDCE02] shadow-lg shadow-[#FDCE02]/20 shrink-0 overflow-hidden">
                      {camp.imageUrl ? (
                        <>
                          <img
                            src={camp.imageUrl}
                            alt={camp.prizeDescription || camp.title}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-0.5 right-0.5 w-4 h-4 rounded-full bg-[#120b01]/90 border border-[#FDCE02]/70 flex items-center justify-center">
                            <Clock className="w-2.5 h-2.5 text-[#FDCE02] animate-spin [animation-duration:8s]" />
                          </span>
                        </>
                      ) : (
                        <Clock className="w-5 h-5 sm:w-6 sm:h-6 text-[#FDCE02] animate-spin [animation-duration:8s]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-black/60 backdrop-blur-md border border-[#FDCE02]/55 text-[#FDCE02] text-[10px] font-black uppercase tracking-wider animate-pulse">
                          <Lock className="w-3 h-3 text-orange-400" />
                          <span>{t('drawInProgress')}</span>
                        </span>
                      </div>
                      <h3 className="text-sm sm:text-base font-extrabold text-white leading-tight truncate font-display mt-1 drop-shadow-sm">
                        {camp.prizeDescription}
                      </h3>
                      <p className="text-xs text-amber-100/80 font-medium truncate">{camp.title}</p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="px-2.5 py-1 rounded-xl bg-gradient-to-r from-[#FDCE02]/25 to-orange-500/25 backdrop-blur-md border border-[#FDCE02]/55 shadow-sm shadow-[#FDCE02]/15">
                      <span className="text-xs sm:text-sm font-black text-[#FDCE02] font-mono tracking-wide">
                        DRAWING
                      </span>
                    </div>
                  </div>
                </div>

                {/* Suspenseful Draw Waiting Box */}
                <div className="my-3 p-3.5 rounded-2xl bg-[#0c0802]/80 backdrop-blur-md border border-[#FDCE02]/30 space-y-2 relative z-10 shadow-inner">
                  <div className="flex items-center justify-between gap-2 text-xs font-mono">
                    <span className="text-[#FDCE02] text-[11px] flex items-center gap-1.5 font-semibold">
                      <span className="w-2 h-2 rounded-full bg-orange-400 animate-ping inline-block shrink-0" />
                      <span>{t('drawInProgressSubtitle')}</span>
                    </span>
                    <span className="text-orange-200 font-bold text-[11px] bg-orange-500/20 px-2 py-0.5 rounded-lg border border-orange-400/35 shrink-0">
                      {sold} tickets locked
                    </span>
                  </div>
                  <p className="text-[10.5px] text-amber-100/75 leading-relaxed">
                    {t('drawSecurityNotice')}
                  </p>
                </div>

                {/* Perforated divider */}
                <div className="border-t border-dashed border-[#FDCE02]/30 my-2.5 relative z-10" />

                {/* Bottom Row: Security Assurance & Watch Live / View Draw Process & Check Results */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 relative z-10">
                  <span className="text-[10.5px] text-amber-100/85 font-semibold flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#FDCE02] shrink-0" />
                    <span>Ticket Pool Locked</span>
                  </span>

                  <div className="flex items-center gap-2">
                    {camp.drawLiveUrl ? (
                      <a
                        href={camp.drawLiveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          triggerHaptic('medium');
                          openExternalLink(camp.drawLiveUrl!);
                        }}
                        className="py-1.5 px-3 rounded-xl bg-gradient-to-r from-orange-500/35 to-rose-600/35 hover:from-orange-500/50 hover:to-rose-600/50 backdrop-blur-md border border-[#FDCE02]/55 text-amber-100 text-xs font-black flex items-center gap-1.5 transition-all active:scale-95 shadow-md shadow-orange-900/25"
                        title="Watch the live draw on TikTok / social media"
                      >
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#FDCE02] opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-orange-400"></span>
                        </span>
                        <span>{t('viewLiveDraw')}</span>
                        <ExternalLink className="w-3 h-3 text-[#FDCE02]" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerHaptic('light');
                          setInfoNotice(t('liveDrawPreparingNotice'));
                        }}
                        className="py-1.5 px-3 rounded-xl bg-gradient-to-r from-[#FDCE02] via-amber-400 to-orange-500 hover:from-[#ffe047] hover:to-orange-400 text-[#120b01] text-xs font-black flex items-center gap-1.5 transition-all active:scale-95 shadow-lg shadow-[#FDCE02]/25"
                        title="View the draw process"
                      >
                        <Radio className="w-3.5 h-3.5 text-[#120b01] animate-pulse" />
                        <span>{t('viewDrawProcess')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerHaptic('light');
                        void fetchCampaigns();
                      }}
                      className="py-1.5 px-2.5 rounded-xl bg-black/55 hover:bg-black/75 backdrop-blur-md border border-[#FDCE02]/30 text-amber-100 text-xs font-bold flex items-center gap-1 transition-colors active:scale-95"
                      title="Check latest results"
                    >
                      <RefreshCw className="w-3 h-3 text-[#FDCE02]" />
                      <span className="hidden sm:inline">Refresh</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          }

          // ------------------------------------------------------------------
          // 3. DRAFT / OPEN TICKETING CAMPAIGN CARD (Visual Showcase Layout)
          // ------------------------------------------------------------------

          return (
            <div
              key={camp.id}
              onClick={() => handleCampaignClick(camp)}
              className={`group relative rounded-[28px] p-2.5 sm:p-3 cursor-pointer transition-all duration-200 active:scale-[0.99] select-none shadow-[0_18px_40px_rgba(0,0,0,0.55)] border ${
                isDraft
                  ? 'bg-[#151520] border-amber-500/35 hover:border-amber-400/60'
                  : 'bg-[#101824] border-[#213042] hover:border-emerald-500/45'
              }`}
            >
              {/* Upper Visual Showcase Frame */}
              <div className="relative h-44 sm:h-52 w-full rounded-[22px] overflow-hidden bg-[#0a131d]">
                {camp.imageUrl ? (
                  <img
                    src={camp.imageUrl}
                    alt={camp.prizeDescription || camp.title}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div
                    className={`w-full h-full relative flex items-center justify-center ${
                      isDraft
                        ? 'bg-gradient-to-br from-[#231b0e] via-[#121622] to-[#1a1426]'
                        : 'bg-gradient-to-br from-[#0c2d20] via-[#0c1a28] to-[#10261e]'
                    }`}
                  >
                    <div
                      className={`w-28 h-28 rounded-full blur-2xl opacity-50 ${
                        isDraft ? 'bg-amber-500/30' : 'bg-[#00d26a]/30'
                      }`}
                    />
                    <div
                      className={`relative w-16 h-16 rounded-2xl flex items-center justify-center border backdrop-blur-sm shadow-xl ${
                        isDraft
                          ? 'bg-amber-500/15 border-amber-400/35 text-amber-300'
                          : 'bg-[#00d26a]/15 border-[#00d26a]/35 text-[#00d26a]'
                      }`}
                    >
                      <Trophy className="w-8 h-8" />
                    </div>
                  </div>
                )}

                {/* Bottom Gradient Scrim for Crisp Typography */}
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/10" />

                {/* Top-Left Live / Coming Soon Pill */}
                <div className="absolute top-3 left-3 z-10">
                  {isDraft ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md border border-amber-400/40 text-amber-300 text-[10px] font-black uppercase tracking-wider">
                      <Sparkles className="w-3 h-3 text-amber-300" />
                      <span>{t('comingSoonBadge')}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/50 backdrop-blur-md border border-emerald-400/30 text-emerald-300 text-[10px] font-extrabold uppercase tracking-wider">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#00d26a] animate-pulse" />
                      <span>LIVE</span>
                    </span>
                  )}
                </div>

                {/* Bottom Overlay: Prize + Title (Left) & Frosted Price Pill (Right) */}
                <div className="absolute inset-x-0 bottom-0 z-10 p-3.5 sm:p-4 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base sm:text-lg font-black text-white leading-tight truncate font-display drop-shadow-sm">
                      {camp.prizeDescription}
                    </h3>
                    <p className="text-xs text-slate-200/90 font-medium truncate mt-0.5 drop-shadow-sm">
                      {camp.title}
                    </p>
                  </div>

                  <div
                    className={`shrink-0 px-3.5 py-1.5 rounded-full backdrop-blur-md border shadow-lg ${
                      isDraft
                        ? 'bg-amber-500/20 border-amber-300/35 text-amber-100'
                        : 'bg-white/15 border-white/25 text-white'
                    }`}
                  >
                    <span className="text-xs sm:text-sm font-black tracking-tight font-mono">
                      {priceEtb} <span className="text-[10px] font-bold opacity-85">ETB</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Lower Recessed Info Tray */}
              <div
                className={`mt-2.5 rounded-[20px] px-3.5 py-3 border shadow-inner flex items-center justify-between gap-3 ${
                  isDraft
                    ? 'bg-[#101019] border-amber-500/20'
                    : 'bg-[#0a1018]/95 border-[#1c293a]'
                }`}
              >
                {/* Left Details + Thin Progress Line + 3-Column Metrics */}
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs sm:text-[13px] font-extrabold truncate ${
                          isDraft ? 'text-amber-300' : 'text-white'
                        }`}
                      >
                        {isDraft ? t('comingSoonSubtitle') : t('viewCampaign')}
                      </span>
                      <span
                        className={`text-[11px] font-black font-mono shrink-0 ${
                          isDraft ? 'text-amber-400' : 'text-[#00d26a]'
                        }`}
                      >
                        {isDraft ? `${total.toLocaleString()} tix` : `${percentage}%`}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 font-medium truncate mt-0.5">
                      {camp.description?.trim() || `Range #${camp.numberStart} – #${camp.numberEnd}`}
                    </p>
                  </div>

                  {/* Thin Progress Divider */}
                  <div
                    className={`w-full h-1.5 rounded-full overflow-hidden ${
                      isDraft ? 'bg-[#1f1910]' : 'bg-[#172130]'
                    }`}
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        isDraft
                          ? 'bg-gradient-to-r from-amber-500/60 via-amber-400 to-amber-500/60 animate-pulse'
                          : 'bg-gradient-to-r from-[#00d26a] to-[#10b981]'
                      }`}
                      style={{ width: isDraft ? '100%' : `${progressFillWidth}%` }}
                    />
                  </div>

                  {/* Clean 2-Column Metrics Strip */}
                  <div className="grid grid-cols-2 gap-3 pt-0.5">
                    <div className="min-w-0">
                      <span className="block text-xs font-extrabold text-white font-mono truncate">
                        {isDraft ? total.toLocaleString() : `${sold}/${total}`}
                      </span>
                      <span className="block text-[9.5px] text-slate-500 font-medium truncate">
                        {isDraft ? 'Total Pool' : 'Tickets Sold'}
                      </span>
                    </div>

                    <div className="min-w-0">
                      <span
                        className={`block text-xs font-extrabold font-mono truncate ${
                          isDraft ? 'text-amber-300' : 'text-[#00d26a]'
                        }`}
                      >
                        {isDraft ? `#${camp.numberStart}–#${camp.numberEnd}` : availableCount.toLocaleString()}
                      </span>
                      <span className="block text-[9.5px] text-slate-500 font-medium truncate">
                        {isDraft ? 'Range' : 'Tickets Left'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right "Pick Number" Action Button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCampaignClick(camp);
                  }}
                  aria-label={isDraft ? t('comingSoon') : t('pickNumberBtn')}
                  className={`shrink-0 px-3.5 py-2.5 rounded-2xl text-xs font-extrabold tracking-tight flex items-center gap-1 transition-all duration-200 active:scale-95 border whitespace-nowrap ${
                    isDraft
                      ? 'bg-gradient-to-tr from-amber-500 to-amber-400 text-slate-950 border-amber-300/60 shadow-[0_6px_18px_rgba(245,158,11,0.3)] group-hover:scale-[1.03]'
                      : 'bg-gradient-to-tr from-[#00d26a] via-[#12e87a] to-[#34ffa8] text-[#041910] border-emerald-300/50 shadow-[0_6px_20px_rgba(0,210,106,0.35)] group-hover:scale-[1.03]'
                  }`}
                >
                  {isDraft ? (
                    <>
                      <Clock className="w-3.5 h-3.5 stroke-[2.4] shrink-0" />
                      <span>{t('comingSoon')}</span>
                    </>
                  ) : (
                    <>
                      <span>{t('pickNumberBtn')}</span>
                      <ChevronRight className="w-3.5 h-3.5 stroke-[2.6] shrink-0" />
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* ------------------------------------------------------------------------ */}
      {/* Coming Soon Interactive Preview Modal                                    */}
      {/* ------------------------------------------------------------------------ */}
      {selectedComingSoon && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn"
          onClick={() => setSelectedComingSoon(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-gradient-to-b from-[#191924] to-[#0f1118] border border-amber-500/30 p-5 shadow-2xl relative space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={() => setSelectedComingSoon(null)}
              className="absolute top-4 right-4 p-1.5 rounded-full bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Modal Header */}
            <div className="text-center pt-2">
              {selectedComingSoon.imageUrl ? (
                <img
                  src={selectedComingSoon.imageUrl}
                  alt={selectedComingSoon.prizeDescription}
                  loading="lazy"
                  decoding="async"
                  width={64}
                  height={64}
                  className="w-16 h-16 mx-auto rounded-2xl object-cover border-2 border-amber-500/40 shadow-lg shadow-amber-500/20 mb-3"
                />
              ) : (
                <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/15 border-2 border-amber-500/40 flex items-center justify-center text-amber-400 shadow-lg shadow-amber-500/20 mb-3">
                  <Trophy className="w-8 h-8 text-amber-400" />
                </div>
              )}
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-xs font-black uppercase tracking-wider mb-2">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>{t('comingSoonBadge')}</span>
              </div>
              <h3 className="text-lg font-black text-white">{selectedComingSoon.prizeDescription}</h3>
              <p className="text-xs text-slate-400 mt-0.5">{selectedComingSoon.title}</p>
            </div>

            {/* Campaign Key Details */}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <div className="p-3 rounded-2xl bg-slate-900/80 border border-slate-800 text-center">
                <span className="text-[10px] text-slate-400 block font-medium">{t('ticketPrice')}</span>
                <span className="text-sm font-black text-amber-400 font-mono mt-0.5 block">
                  {(Number(selectedComingSoon.ticketPriceMinor) / 100).toFixed(2)} ETB
                </span>
              </div>
              <div className="p-3 rounded-2xl bg-slate-900/80 border border-slate-800 text-center">
                <span className="text-[10px] text-slate-400 block font-medium">{t('numbersRange')}</span>
                <span className="text-sm font-black text-white font-mono mt-0.5 block">
                  #{selectedComingSoon.numberStart} – #{selectedComingSoon.numberEnd}
                </span>
              </div>
            </div>

            {/* Explanatory Message */}
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-200/90 leading-relaxed flex items-start gap-2.5">
              <Megaphone className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-300">{t('comingSoonModalTitle')}</p>
                <p className="text-[11px] text-amber-200/80 mt-1">{t('comingSoonModalDesc')}</p>
              </div>
            </div>

            {/* CTA Close Button */}
            <button
              onClick={() => setSelectedComingSoon(null)}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs shadow-lg shadow-amber-500/25 active:scale-98 transition-all"
            >
              {t('gotIt')}
            </button>
          </div>
        </div>
      )}

      {/* Verify Draw Video Modal */}
      {verifyDrawCampaign && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in"
          onClick={() => setVerifyDrawCampaign(null)}
        >
          <div
            className="w-full max-w-lg bg-[#0e131b] border border-[#1a2230] rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 relative overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-[#1a2230]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-300">
                  <Video className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-white">
                    Verify Manual Draw
                  </h3>
                  <p className="text-[11px] text-fulus-muted font-medium truncate max-w-xs">
                    {verifyDrawCampaign.title}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setVerifyDrawCampaign(null)}
                className="p-1.5 rounded-xl text-[#94a3b8] hover:text-white hover:bg-[#131923] transition-colors"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Winning Number Callout */}
            <div className="p-3 rounded-2xl bg-gradient-to-r from-amber-500/15 via-[#0e1f18] to-emerald-500/15 border border-amber-500/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[10px] font-black uppercase text-amber-400 block tracking-wider">
                    Official Winning Number
                  </span>
                  <span className="text-xs text-slate-300 font-medium block truncate">
                    {verifyDrawCampaign.latestDraw?.prizeLabel || verifyDrawCampaign.prizeDescription}
                  </span>
                  {verifyDrawCampaign.latestDraw?.winnerName && (
                    <span className="text-xs text-emerald-300 font-bold flex items-center gap-1 mt-0.5">
                      <User className="w-3 h-3 text-emerald-400 shrink-0" />
                      <span>{verifyDrawCampaign.latestDraw.winnerName}</span>
                    </span>
                  )}
                </div>
                <div className="px-3.5 py-1.5 rounded-xl bg-amber-400/20 border border-amber-400/40 text-amber-300 font-mono font-black text-lg shrink-0">
                  #{verifyDrawCampaign.latestDraw?.winningNumber}
                </div>
              </div>

              {verifyDrawCampaign.latestDraw?.winners && verifyDrawCampaign.latestDraw.winners.length > 1 && (
                <div className="pt-2 border-t border-amber-500/20 space-y-1">
                  {verifyDrawCampaign.latestDraw.winners.map((w, idx) => (
                    <div
                      key={`verify-winner-${idx}-${w.ticketNumber}`}
                      className="flex items-center justify-between text-[11px] text-slate-200"
                    >
                      <span>
                        <strong className="font-mono text-amber-300">#{w.ticketNumber}</strong> — {w.winnerName}
                      </span>
                      {w.prizeLabel && <span className="text-emerald-300 text-[10px]">{w.prizeLabel}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Video Player or Placeholder */}
            {verifyDrawCampaign.drawVideoUrl ? (
              <div className="space-y-2">
                <div className="relative rounded-2xl overflow-hidden bg-black border border-slate-800 shadow-2xl aspect-video flex items-center justify-center">
                  <video
                    src={api.getDrawVideoPlaybackUrl(verifyDrawCampaign.id)}
                    controls
                    playsInline
                    autoPlay
                    className="w-full h-full object-contain"
                  />
                </div>
                <p className="text-[10.5px] text-fulus-muted text-center">
                  Official drawing video recorded and verified by lottery administration.
                </p>
              </div>
            ) : (
              <div className="py-10 px-4 text-center rounded-2xl bg-[#131923] border border-[#1a2230] space-y-2.5">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
                  <Video className="w-6 h-6 animate-pulse" />
                </div>
                <h4 className="text-sm font-bold text-white">Draw Video Being Uploaded</h4>
                <p className="text-xs text-fulus-muted max-w-sm mx-auto">
                  The manual draw has concluded! The administrator is uploading the video evidence to Telegram. Please check back shortly.
                </p>
              </div>
            )}

            {/* Live Stream / TikTok Recording Link if available */}
            {verifyDrawCampaign.drawLiveUrl && (
              <a
                href={verifyDrawCampaign.drawLiveUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  openExternalLink(verifyDrawCampaign.drawLiveUrl!);
                }}
                className="flex items-center justify-between p-3 rounded-xl bg-rose-950/30 border border-rose-900/40 text-rose-300 hover:bg-rose-950/50 text-xs font-semibold transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-rose-400" />
                  <span>Original Live Stream (TikTok / Social)</span>
                </div>
                <ExternalLink className="w-3.5 h-3.5 text-rose-400" />
              </a>
            )}

            {/* Close Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setVerifyDrawCampaign(null)}
                className="w-full py-2.5 rounded-xl bg-[#131923] hover:bg-[#1a2230] text-white font-bold text-xs transition-colors border border-[#1a2230]"
              >
                Close Verification
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(infoNotice)}
        tone="blue"
        title={t('viewDrawProcess')}
        description={infoNotice || ''}
        confirmLabel="Got it"
        showCancel={false}
        onConfirm={() => setInfoNotice(null)}
        onCancel={() => setInfoNotice(null)}
      />
    </div>
  );
};
