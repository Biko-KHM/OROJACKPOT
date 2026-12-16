import React, { useState, useEffect, useRef, useCallback } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Header } from './components/Header.js';
import { CampaignList } from './components/CampaignList.js';
import { NumberGrid } from './components/NumberGrid.js';
import { HoldScreen } from './components/HoldScreen.js';
import { ReservationStatusScreen } from './components/ReservationStatusScreen.js';
import { TicketHistory } from './components/TicketHistory.js';
import { AboutView } from './components/AboutView.js';
import { BottomNav, NavTab } from './components/BottomNav.js';
import { CustomLoader } from './components/CustomLoader.js';
import { LanguageProvider, useLanguage } from './context/LanguageContext.js';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { CampaignSummary, ReservationDetails, AdminUser } from './types/index.js';
import {
  api,
  ApiError,
  getStoredToken,
  getStoredAdminSession,
  clearStoredAdminSession,
  clearStoredCsrf,
  isAdminSessionIdleExpired,
  recordAdminActivity,
  ADMIN_SESSION_EXPIRED_EVENT,
  ADMIN_SESSION_IDLE_MESSAGE,
} from './api/client.js';
import { useAdminIdleTimeout } from './hooks/useAdminIdleTimeout.js';
import { AlertTriangle, ShieldCheck, ExternalLink } from 'lucide-react';
import { triggerHaptic } from './utils/haptics.js';
import { safeLocalStorage, safeSessionStorage } from './utils/safeStorage.js';
import { appQueryClient, useAppQuery } from './lib/queryClient.js';
import { queryKeys } from './lib/queryKeys.js';
import { realtimeSync } from './lib/realtimeSync.js';

const getActiveHoldCacheKey = (userId?: string | null) =>
  `orojackpot_active_hold_v1_${userId || 'anon'}`;

const readCachedActiveHold = (userId?: string | null): ReservationDetails | null => {
  try {
    const raw =
      safeLocalStorage.getItem(getActiveHoldCacheKey(userId)) ||
      safeLocalStorage.getItem(getActiveHoldCacheKey(null));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ReservationDetails;
    if (
      parsed &&
      parsed.id &&
      parsed.status === 'AWAITING_PAYMENT' &&
      parsed.holdExpiresAt &&
      new Date(parsed.holdExpiresAt).getTime() > Date.now() + 1000
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
};

const writeCachedActiveHold = (
  userId: string | null | undefined,
  reservation: ReservationDetails | null,
) => {
  const keys = [getActiveHoldCacheKey(userId), getActiveHoldCacheKey(null)];
  if (!reservation) {
    for (const k of keys) safeLocalStorage.removeItem(k);
    return;
  }
  try {
    const serialized = JSON.stringify(reservation);
    for (const k of keys) safeLocalStorage.setItem(k, serialized);
  } catch {
    // ignore quota errors
  }
};

// Lazy-load heavy administrative components to keep customer mini app bundle ultra-lightweight (<80KB)
const AdminLogin = React.lazy(() =>
  import('./components/admin/AdminLogin.js').then((m) => ({ default: m.AdminLogin }))
);
const AdminDashboard = React.lazy(() =>
  import('./components/admin/AdminDashboard.js').then((m) => ({ default: m.AdminDashboard }))
);
const ForceChangePassword = React.lazy(() =>
  import('./components/admin/ForceChangePassword.js').then((m) => ({ default: m.ForceChangePassword }))
);

type Screen = 'campaigns' | 'grid' | 'hold' | 'status' | 'history' | 'about';

interface CheckoutNotice {
  title: string;
  message: string;
  variant: 'warning' | 'auth' | 'error';
  showOpenTelegram?: boolean;
}

const clearLegacyDraftTickets = (campaignId?: string) => {
  if (!campaignId) return;
  safeLocalStorage.removeItem(`draft_tickets_${campaignId}`);
  safeSessionStorage.removeItem(`draft_tickets_${campaignId}`);
};

// Fast synchronous initial mode resolution without overhead
const getInitialMode = (): 'app' | 'admin' => {
  if (typeof window === 'undefined') return 'app';
  const pathname = window.location.pathname;
  if (pathname.startsWith('/admin')) return 'admin';

  const params = new URLSearchParams(window.location.search);
  const tgStartParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param;

  // Direct operator intent via URL query, startapp param, or operator preference
  if (
    params.get('mode') === 'admin' ||
    params.get('startapp') === 'admin' ||
    tgStartParam === 'admin' ||
    safeSessionStorage.getItem('preferred_admin_mode') === 'true'
  ) {
    return 'admin';
  }
  return 'app';
};

const MainApp: React.FC = () => {
  const { t } = useLanguage();
  const {
    user,
    isLoading: isAuthLoading,
    hasSessionToken,
    authVersion,
    loginAsDemoUser,
    ensureCustomerSession,
  } = useAuth();

  // Mode state: 'app' (Customer Mini App) | 'admin' (Admin Dashboard Portal)
  const [mode, setMode] = useState<'app' | 'admin'>(getInitialMode);
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
  const [adminSessionNotice, setAdminSessionNotice] = useState<string | null>(() => {
    if (getInitialMode() === 'admin' && getStoredAdminSession() && isAdminSessionIdleExpired()) {
      clearStoredAdminSession();
      clearStoredCsrf();
      return ADMIN_SESSION_IDLE_MESSAGE;
    }
    return null;
  });
  const [isAdminChecking, setIsAdminChecking] = useState<boolean>(() => {
    return getInitialMode() === 'admin' && Boolean(getStoredAdminSession()) && !isAdminSessionIdleExpired();
  });

  const initialCachedHold = React.useMemo(() => {
    if (typeof window === 'undefined') return null;
    if (!user || user.id === 'guest-browse-user' || !getStoredToken()) return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('lottery') || params.get('tab') || getInitialMode() === 'admin') return null;
    return readCachedActiveHold(user?.id);
  }, []);

  // Customer Mini App Screens
  const [currentScreen, setCurrentScreen] = useState<Screen>(() =>
    initialCachedHold ? 'hold' : 'campaigns',
  );
  const [activeTab, setActiveTab] = useState<'campaigns' | 'history' | 'my-tickets'>('campaigns');
  const [selectedCampaign, setSelectedCampaign] = useState<CampaignSummary | null>(null);
  const [selectedNumbers, setSelectedNumbers] = useState<number[]>([]);
  const [activeReservation, setActiveReservation] = useState<ReservationDetails | null>(
    initialCachedHold,
  );
  const [checkoutNotice, setCheckoutNotice] = useState<CheckoutNotice | null>(null);
  const [isCheckingOut, setIsCheckingOut] = useState<boolean>(false);
  const [sessionRecoveredBanner, setSessionRecoveredBanner] = useState<boolean>(() =>
    Boolean(initialCachedHold),
  );
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>({ campaigns: true });
  const [ticketsRefreshKey, setTicketsRefreshKey] = useState<number>(0);
  const lastNotifiedHoldIdRef = useRef<string | null>(initialCachedHold?.id ?? null);

  const { data: publicConfig } = useAppQuery({
    queryKey: queryKeys.publicConfig(),
    queryFn: () => api.getPublicConfig(),
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
  });
  const botUsername =
    publicConfig?.botUsername ||
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_TELEGRAM_BOT_USERNAME) ||
    'OrojackpotBot';

  // Keep authenticated Socket.IO connection bound to current customer/admin session
  useEffect(() => {
    realtimeSync.configureSession({
      userId: mode === 'admin' ? adminUser?.id : user?.id,
      isAdmin: mode === 'admin' && Boolean(adminUser),
    });
  }, [mode, user?.id, adminUser?.id]);

  useEffect(() => {
    if (['campaigns', 'history', 'about'].includes(currentScreen)) {
      setVisitedTabs((prev) => (prev[currentScreen] ? prev : { ...prev, [currentScreen]: true }));
    }
  }, [currentScreen]);

  // Sync mode with browser history and popstate
  const switchMode = (newMode: 'app' | 'admin') => {
    setMode(newMode);
    if (newMode === 'app') {
      void appQueryClient.invalidateQueries({ queryKey: queryKeys.publicConfig() });
    }
    if (typeof window !== 'undefined') {
      const targetPath = newMode === 'admin' ? '/admin' : '/app';
      if (window.location.pathname !== targetPath) {
        window.history.pushState(null, '', targetPath);
      }
    }
  };

  useEffect(() => {
    const handlePopState = () => {
      setMode(getInitialMode());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Check admin session if in admin mode
  useEffect(() => {
    if (mode === 'admin' && !adminUser) {
      const stored = getStoredAdminSession();
      if (!stored) {
        setIsAdminChecking(false);
        return;
      }
      if (isAdminSessionIdleExpired()) {
        clearStoredAdminSession();
        clearStoredCsrf();
        setAdminUser(null);
        setAdminSessionNotice(ADMIN_SESSION_IDLE_MESSAGE);
        setIsAdminChecking(false);
        return;
      }
      setIsAdminChecking(true);
      void api
        .getAdminMe()
        .then((res) => {
          recordAdminActivity();
          setAdminUser(res.admin);
        })
        .catch(() => {
          clearStoredAdminSession();
          clearStoredCsrf();
          setAdminUser(null);
        })
        .finally(() => {
          setIsAdminChecking(false);
        });
    }
  }, [mode, adminUser]);

  // Listen for server 401 or idle timeout session-expired events
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAdminSessionExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      clearStoredAdminSession();
      clearStoredCsrf();
      appQueryClient.removeQueries({ queryKey: ['admin'] });
      setAdminUser(null);
      setAdminSessionNotice(detail?.message || ADMIN_SESSION_IDLE_MESSAGE);
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleAdminSessionExpired);
    return () => {
      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleAdminSessionExpired);
    };
  }, []);

  // Also enforce 30-min inactivity expiry while stuck on ForceChangePassword
  useAdminIdleTimeout({
    enabled: mode === 'admin' && Boolean(adminUser?.mustChangePassword),
    onIdleExpire: () => {
      void api.adminLogout().catch(() => {
        clearStoredAdminSession();
        clearStoredCsrf();
      });
      appQueryClient.removeQueries({ queryKey: ['admin'] });
      setAdminUser(null);
      setAdminSessionNotice(ADMIN_SESSION_IDLE_MESSAGE);
    },
  });

  // Synchronously record staff status without triggering disruptive screen redirection or layout thrashing
  useEffect(() => {
    if (!user) return;
    const isStaffUser = user.role === 'ADMIN' || user.role === 'SUPERADMIN' || user.hasAdminCredential;
    if (isStaffUser) {
      safeSessionStorage.setItem('is_admin_user', 'true');
    }
  }, [user]);

  // Enterprise Session Continuity: Instant local cache + deduplicated React Query active-hold sync
  const { data: activeHoldData } = useAppQuery({
    queryKey: queryKeys.activeHold(user?.id),
    queryFn: () => api.getActiveHold(),
    enabled: Boolean(user) && hasSessionToken && user?.id !== 'guest-browse-user' && mode !== 'admin',
    staleTime: 15_000,
  });

  useEffect(() => {
    if (!hasSessionToken && !isAuthLoading && activeReservation) {
      writeCachedActiveHold(user?.id, null);
      setActiveReservation(null);
      setSessionRecoveredBanner(false);
      setCurrentScreen((prev) => (prev === 'hold' ? 'campaigns' : prev));
    }
  }, [hasSessionToken, isAuthLoading, activeReservation, user?.id]);

  useEffect(() => {
    if (!user || mode === 'admin' || !activeHoldData) return;

    const hold = activeHoldData.activeHold;
    if (hold && hold.holdExpiresAt) {
      const diffMs = new Date(hold.holdExpiresAt).getTime() - Date.now();
      if (diffMs > 1000) {
        setActiveReservation(hold);
        writeCachedActiveHold(user.id, hold);
        if (lastNotifiedHoldIdRef.current !== hold.id) {
          lastNotifiedHoldIdRef.current = hold.id;
          setSessionRecoveredBanner(true);
          triggerHaptic('success');
        }
        // Seamless resume back into active hold when user returns at root/campaigns
        setCurrentScreen((prev) => (prev === 'campaigns' ? 'hold' : prev));
        return;
      }
    }

    // Explicitly clear cached hold if backend confirms none exists
    if ('activeHold' in activeHoldData && activeHoldData.activeHold === null) {
      const hadHoldBefore = lastNotifiedHoldIdRef.current !== null || activeReservation !== null;
      lastNotifiedHoldIdRef.current = null;
      writeCachedActiveHold(user.id, null);
      setActiveReservation(null);
      setSessionRecoveredBanner(false);
      setCurrentScreen((prev) => (prev === 'hold' ? 'campaigns' : prev));
      if (hadHoldBefore) {
        setTicketsRefreshKey((k) => k + 1);
      }
    }
  }, [activeHoldData, user, mode]);

  // Parse query params (e.g. ?lottery=slug or ?tab=tickets from Telegram links) reusing shared Query cache
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'tickets') {
      setCurrentScreen('history');
      setActiveTab('history');
      return;
    }
    const lotterySlug = params.get('lottery');
    if (lotterySlug) {
      void appQueryClient
        .ensureQueryData({
          queryKey: queryKeys.openLotteries(),
          queryFn: () => api.getOpenCampaigns(),
          staleTime: 20_000,
        })
        .then((campaigns) => {
          const match = campaigns.find((c) => c.slug === lotterySlug);
          if (match && match.status === 'OPEN') {
            setSelectedCampaign(match);
            setCurrentScreen('grid');
          }
        })
        .catch(console.error);
    }
  }, []);

  const clearUnsavedSelection = useCallback((campaignId?: string) => {
    setSelectedNumbers([]);
    clearLegacyDraftTickets(campaignId);
  }, []);

  // Erase any un-held selected numbers immediately whenever the user leaves the ticket grid without holding
  useEffect(() => {
    if (currentScreen !== 'grid' && selectedNumbers.length > 0) {
      clearUnsavedSelection(selectedCampaign?.id);
    }
  }, [currentScreen, selectedCampaign?.id, selectedNumbers.length, clearUnsavedSelection]);

  const handleSelectCampaign = (campaign: CampaignSummary) => {
    clearUnsavedSelection(selectedCampaign?.id);
    clearLegacyDraftTickets(campaign.id);
    setSelectedCampaign(campaign);
    setCheckoutNotice(null);
    setCurrentScreen('grid');
  };

  const handleToggleNumber = (num: number) => {
    setCheckoutNotice(null);
    setSelectedNumbers((prev) =>
      prev.includes(num) ? prev.filter((n) => n !== num) : [...prev, num],
    );
  };

  const handleCheckout = async () => {
    if (!selectedCampaign || selectedNumbers.length === 0 || isCheckingOut) return;

    setCheckoutNotice(null);
    setIsCheckingOut(true);

    try {
      const sessionReady =
        (hasSessionToken && Boolean(getStoredToken())) || (await ensureCustomerSession());
      if (!sessionReady) {
        triggerHaptic('warning');
        setCheckoutNotice({
          title: 'Open in Telegram to Hold Numbers',
          message: `Please open this Mini App inside Telegram (@${botUsername.replace(/^@+/, '')}) to reserve numbers and complete payment.`,
          variant: 'auth',
          showOpenTelegram: true,
        });
        return;
      }

      const reservation = await api.createReservation(selectedCampaign.id, selectedNumbers);
      setActiveReservation(reservation);
      writeCachedActiveHold(user?.id, reservation);
      clearUnsavedSelection(selectedCampaign.id);
      setCurrentScreen('hold');
      if (
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function' &&
        !/jsdom/i.test(navigator?.userAgent || '')
      ) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    } catch (err: unknown) {
      triggerHaptic('error');
      if (err instanceof ApiError) {
        if (
          err.status === 409 &&
          err.code !== 'RESERVATION_LIMIT_EXCEEDED' &&
          err.code !== 'CAMPAIGN_NOT_OPEN' &&
          err.code !== 'CAMPAIGN_ENDED'
        ) {
          setCheckoutNotice({
            title: 'Tickets Taken',
            message: t('conflictError'),
            variant: 'warning',
          });
          clearUnsavedSelection(selectedCampaign?.id); // reset selected numbers so user can re-pick
        } else if (err.code === 'RESERVATION_LIMIT_EXCEEDED') {
          setCheckoutNotice({
            title: 'Active Hold Limit Reached',
            message:
              err.message ||
              'Maximum active reservations reached. Please complete payment on your existing hold or cancel it first.',
            variant: 'warning',
          });
        } else if (err.status === 401) {
          setCheckoutNotice({
            title: 'Session Expired',
            message: 'Your session expired or needs Telegram sign-in. Please re-open the Mini App in Telegram or refresh.',
            variant: 'auth',
            showOpenTelegram: true,
          });
        } else {
          setCheckoutNotice({
            title: 'Could Not Hold Numbers',
            message: err.message || 'Reservation failed. Please try again.',
            variant: 'error',
          });
        }
      } else {
        const rawMsg = err instanceof Error ? err.message : 'Reservation failed';
        const msg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
          ? 'Network connection error. Please ensure the backend server is reachable and try again.'
          : rawMsg;
        setCheckoutNotice({
          title: 'Could Not Hold Numbers',
          message: msg,
          variant: 'error',
        });
      }
    } finally {
      setIsCheckingOut(false);
    }
  };

  const handleTabSelect = (tab: 'campaigns' | 'history' | 'my-tickets') => {
    clearUnsavedSelection(selectedCampaign?.id);
    setCheckoutNotice(null);
    setActiveTab(tab);
    if (tab === 'campaigns') {
      setCurrentScreen('campaigns');
    } else if (tab === 'history' || tab === 'my-tickets') {
      setCurrentScreen('history');
    }
  };

  // --------------------------------------------------------------------------
  // Telegram Native BackButton & Closing Confirmation Lifecycle
  // --------------------------------------------------------------------------
  useEffect(() => {
    const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

    // Disable closing confirmation when user returns home or is not on the Hold countdown screen
    if (currentScreen !== 'hold' && tg?.disableClosingConfirmation) {
      tg.disableClosingConfirmation();
    }

    if (!tg?.BackButton) return;

    // Root screen: CampaignList in app mode
    const isRoot = mode === 'app' && currentScreen === 'campaigns';

    if (isRoot) {
      tg.BackButton.hide();
      return;
    }

    // On nested screens (NumberGrid, HoldScreen, TicketHistory, AboutView, Admin mode):
    // show BackButton and bind native Telegram onBack click handler.
    const handleNativeBack = () => {
      triggerHaptic('light');

      if (mode === 'admin') {
        switchMode('app');
        return;
      }

      if (currentScreen === 'grid') {
        clearUnsavedSelection(selectedCampaign?.id);
        setCheckoutNotice(null);
        setCurrentScreen('campaigns');
      } else if (currentScreen === 'hold') {
        // Keep active hold intact so user can browse or resume seamlessly via the dock
        setCurrentScreen('campaigns');
      } else if (currentScreen === 'status') {
        setActiveReservation(null);
        setCurrentScreen('campaigns');
      } else if (currentScreen === 'history' || currentScreen === 'about') {
        setCurrentScreen('campaigns');
        setActiveTab('campaigns');
      } else {
        setCurrentScreen('campaigns');
      }
    };

    tg.BackButton.show();
    tg.BackButton.onClick(handleNativeBack);

    return () => {
      tg.BackButton.offClick(handleNativeBack);
    };
  }, [mode, currentScreen, activeReservation, selectedCampaign?.id, clearUnsavedSelection]);

  // --------------------------------------------------------------------------
  // --------------------------------------------------------------------------
  // ADMIN PORTAL MODE ROUTE (Code-split with React.Suspense)
  // --------------------------------------------------------------------------
  if (mode === 'admin') {
    if (isAdminChecking && !adminUser) {
      return (
        <CustomLoader
          message="Verifying session"
          subtitle="Operator & Admin Portal"
        />
      );
    }

    return (
      <React.Suspense
        fallback={
          <CustomLoader
            message="Loading Operator Portal"
            subtitle="Abera Hailu House Equb Management System"
          />
        }
      >
        {!adminUser ? (
          <AdminLogin
            onLoginSuccess={(admin) => {
              recordAdminActivity();
              setAdminSessionNotice(null);
              setAdminUser(admin);
            }}
            sessionNotice={adminSessionNotice}
            onBackToApp={() => {
              safeSessionStorage.removeItem('preferred_admin_mode');
              switchMode('app');
            }}
            initialEmail={user?.adminEmail || ''}
            telegramUser={user}
          />
        ) : adminUser.mustChangePassword ? (
          <ForceChangePassword
            admin={adminUser}
            onSuccess={() => {
              recordAdminActivity();
              setAdminUser({ ...adminUser, mustChangePassword: false });
            }}
            onLogout={async () => {
              try {
                await api.adminLogout();
              } catch {
                // ignore
              }
              setAdminSessionNotice(null);
              setAdminUser(null);
            }}
          />
        ) : (
          <AdminDashboard
            admin={adminUser}
            onLogout={() => {
              setAdminUser(null);
            }}
            onAdminUpdated={(patch) => {
              setAdminUser((prev) => (prev ? { ...prev, ...patch } : prev));
            }}
            onSwitchToMiniApp={() => {
              safeSessionStorage.removeItem('preferred_admin_mode');
              switchMode('app');
            }}
          />
        )}
      </React.Suspense>
    );
  }

  // --------------------------------------------------------------------------
  // CUSTOMER MINI APP MODE ROUTE
  // --------------------------------------------------------------------------
  if (isAuthLoading && !user) {
    return (
      <CustomLoader
        message="Getting things ready"
        subtitle="Abera Hailu House Equb • Your chance. Your destiny."
      />
    );
  }

  // Map current screen to BottomNav active tab
  const getActiveBottomTab = (): NavTab => {
    if (currentScreen === 'history') return 'tickets';
    if (currentScreen === 'about') return 'about';
    return 'home';
  };

  const handleBottomNavSelect = (tab: NavTab) => {
    clearUnsavedSelection(selectedCampaign?.id);
    setCheckoutNotice(null);
    if (tab === 'home') {
      setCurrentScreen('campaigns');
      setActiveTab('campaigns');
    } else if (tab === 'tickets') {
      setCurrentScreen('history');
      setActiveTab('history');
    } else if (tab === 'about') {
      setCurrentScreen('about');
    }
  };

  const cleanBotUsername = (botUsername || 'OrojackpotBot').replace(/^@+/, '');
  const telegramStartParam = selectedCampaign
    ? `play_${selectedCampaign.id.replace(/-/g, '')}`
    : currentScreen === 'history'
      ? 'mytickets'
      : 'open';
  const telegramDeepLink = `https://t.me/${cleanBotUsername}?start=${telegramStartParam}`;

  // Senior Dev Telegram ID check: pure in-memory equality (<0.001ms, zero overhead)
  const configuredSuperAdminTgId = import.meta.env.VITE_SUPERADMIN_TELEGRAM_ID;
  const tgUserId = typeof window !== 'undefined' ? window.Telegram?.WebApp?.initDataUnsafe?.user?.id : undefined;
  const isSuperadminByTgId = Boolean(
    configuredSuperAdminTgId && tgUserId && String(tgUserId) === String(configuredSuperAdminTgId)
  );

  // Administrative verification (Telegram ID environment binding OR database authenticated role)
  const isUserAdmin = Boolean(
    isSuperadminByTgId ||
    (user && (user.role === 'ADMIN' || user.role === 'SUPERADMIN' || user.hasAdminCredential))
  );

  // Graceful guest/demo fallback if opened outside Telegram client
  if (!user) {
    return (
      <div className="min-h-screen min-h-[100dvh] bg-[#080b10] text-slate-100 flex flex-col justify-between font-sans select-none">
        <Header
          currentTab={activeTab}
          onSelectTab={handleTabSelect}
        />
        <div className="max-w-md mx-auto p-4 sm:p-6 text-center space-y-4 my-auto w-full px-4">
          <div className="ticket-stub p-6 space-y-4 shadow-2xl bg-gradient-to-b from-[#0e141f] to-[#080b10]">
            <div className="relative w-16 h-16 mx-auto rounded-2xl overflow-hidden p-0.5 bg-gradient-to-tr from-[#00d26a]/60 via-amber-400/40 to-[#00d26a]/50 shadow-lg shadow-[#00d26a]/20">
              <img
                src="/logoah.png"
                alt="Abera Hailu House Equb"
                width={64}
                height={64}
                className="w-full h-full object-cover rounded-[14px]"
              />
            </div>
            <h2 className="text-xl font-black text-white font-display tracking-tight">{t('appTitle')}</h2>
            <p className="text-xs text-white/90 leading-relaxed">
              Launch this app inside Telegram for instant account sync, or continue to browse campaigns.
            </p>
            <div className="space-y-2.5 pt-2">
              <a
                href={telegramDeepLink}
                target="_blank"
                rel="noopener noreferrer"
                className="fulus-btn-primary w-full py-3.5 rounded-xl font-bold text-xs sm:text-sm active:scale-95 shadow-xl flex items-center justify-center gap-2"
              >
                <span>Open in Telegram</span>
                <span>↗</span>
              </a>

              <button
                type="button"
                onClick={() => void loginAsDemoUser()}
                className="w-full py-2.5 rounded-xl text-xs font-semibold text-white/90 hover:text-white transition-colors border border-[#1a2230] hover:border-[#222e40] bg-[#131923] active:scale-95"
              >
                Continue to Mini App
              </button>
            </div>
          </div>
        </div>
        <div className="p-4 text-center text-[10px] text-white/90 font-medium pb-safe">
          Abera Hailu House Equb • Your chance. Your destiny.
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen min-h-[100dvh] bg-[#080b10] text-slate-100 flex flex-col font-sans selection:bg-[#00d26a]/30">
      {currentScreen !== 'grid' && (
        <Header
          currentTab={activeTab}
          onSelectTab={handleTabSelect}
          onOpenAdmin={isUserAdmin ? () => switchMode('admin') : undefined}
        />
      )}

      {/* Admin / Superadmin Quick Login Card (Rendered exclusively for Admin / Superadmin accounts) */}
      {isUserAdmin && currentScreen !== 'grid' && (
        <div className="max-w-4xl mx-auto my-2 px-3 sm:px-4 w-full">
          <button
            type="button"
            onClick={() => switchMode('admin')}
            className="w-full p-3 rounded-2xl bg-gradient-to-r from-[#0c251b] via-[#0e1d17] to-[#0c251b] border border-[#123c2a] hover:border-[#00d26a]/50 shadow-lg flex items-center justify-between gap-3 text-left transition-all active:scale-[0.99]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#00d26a]/15 text-[#00d26a] flex items-center justify-center shrink-0 border border-[#00d26a]/30">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold text-white tracking-tight truncate">
                  {user?.role === 'ADMIN' ? 'Admin Account' : 'Superadmin Account'}
                </div>
                <p className="text-xs text-white/90 truncate mt-0.5">
                  {user?.mustChangePassword
                    ? 'Tap to set up your admin password'
                    : 'Log in to manage campaigns & payments'}
                </p>
              </div>
            </div>

            <span className="px-3.5 py-2 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs sm:text-sm shrink-0 flex items-center gap-1.5 shadow-md shadow-[#00d26a]/20">
              <span>{user?.mustChangePassword ? 'Set Up' : 'Log In'}</span>
              <span>→</span>
            </span>
          </button>
        </div>
      )}



      {/* Session Recovery Notification Banner */}
      {sessionRecoveredBanner && activeReservation && (
        <div className="max-w-2xl mx-auto my-2.5 px-3 sm:px-4 w-full">
          <div className="p-3 sm:p-3.5 rounded-2xl bg-[#00d26a]/15 border border-[#00d26a]/40 text-[#00d26a] text-xs flex items-center justify-between gap-2.5 shadow-lg">
            <div className="flex items-center gap-2">
              <span className="text-sm">⚡</span>
              <div>
                <span className="font-bold block text-white">Active Hold Session Restored</span>
                <span className="text-[11px] text-white/90">
                  Resumed your ticket hold ({activeReservation.ticketCount} {activeReservation.ticketCount === 1 ? 'ticket' : 'tickets'})
                </span>
              </div>
            </div>
            <button
              onClick={() => setSessionRecoveredBanner(false)}
              className="text-white/90 hover:text-white font-bold text-xs p-1 active:scale-95"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Checkout Conflict / Auth / Error Banner */}
      {checkoutNotice && (
        <div className="max-w-2xl mx-auto my-3 px-3 sm:px-4 w-full">
          <div
            className={`p-3 sm:p-3.5 rounded-2xl text-xs flex items-start gap-2.5 shadow-lg ${
              checkoutNotice.variant === 'error'
                ? 'bg-rose-500/15 border border-rose-500/40 text-rose-200'
                : 'bg-amber-500/15 border border-amber-500/40 text-amber-200'
            }`}
          >
            <AlertTriangle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                checkoutNotice.variant === 'error' ? 'text-rose-400' : 'text-amber-400'
              }`}
            />
            <div className="flex-1 space-y-2">
              <div>
                <span className="font-bold block mb-0.5 text-white">{checkoutNotice.title}</span>
                <span>{checkoutNotice.message}</span>
              </div>
              {checkoutNotice.showOpenTelegram && (
                <a
                  href={telegramDeepLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#00d26a] hover:bg-[#00bf60] text-black font-bold text-[11px] transition-colors active:scale-95"
                >
                  <span>Open in Telegram</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            <button
              onClick={() => setCheckoutNotice(null)}
              className="text-amber-400 hover:text-white font-bold text-xs p-1 active:scale-95"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Screen Router with High-Performance Tab State Preservation (Instant 0ms tab switch & preserved scroll) */}
      <main className="flex-1">
        {/* Campaigns Tab (Always preserved to maintain scroll & prevent redundant network refetches) */}
        <div className={currentScreen === 'campaigns' ? 'block' : 'hidden'}>
          <CampaignList
            onSelectCampaign={handleSelectCampaign}
            isActive={currentScreen === 'campaigns'}
          />
        </div>

        {/* Ticket History Tab (Lazily mounted on first tap, then preserved) */}
        <div className={currentScreen === 'history' ? 'block' : 'hidden'}>
          {visitedTabs.history && (
            <TicketHistory
              isActive={currentScreen === 'history'}
              userId={user?.id}
              hasSessionToken={hasSessionToken}
              isAuthLoading={isAuthLoading}
              botUsername={cleanBotUsername}
              onRetryAuth={ensureCustomerSession}
              refreshTrigger={ticketsRefreshKey + authVersion}
              onExploreCampaigns={() => {
                setCurrentScreen('campaigns');
                setActiveTab('campaigns');
              }}
            />
          )}
        </div>

        {/* About Tab (Lazily mounted on first tap, then preserved) */}
        <div className={currentScreen === 'about' ? 'block' : 'hidden'}>
          {visitedTabs.about && (
            <AboutView
              supportHandle={publicConfig?.customerSupportTelegram}
              botUsername={botUsername}
            />
          )}
        </div>

        {/* Action / Checkout Flow Screens (Mounted only when active) */}
        {currentScreen === 'grid' && selectedCampaign && (
          <NumberGrid
            campaign={selectedCampaign}
            selectedNumbers={selectedNumbers}
            onToggleNumber={handleToggleNumber}
            onBack={() => {
              clearUnsavedSelection(selectedCampaign?.id);
              setCheckoutNotice(null);
              setCurrentScreen('campaigns');
            }}
            onCheckout={handleCheckout}
            isCheckingOut={isCheckingOut}
            conflictBanner={checkoutNotice?.message ?? null}
            onClearConflictBanner={() => setCheckoutNotice(null)}
          />
        )}

        {currentScreen === 'hold' && activeReservation && (
          <HoldScreen
            key={activeReservation.id}
            reservation={activeReservation}
            onPaymentSubmitted={() => {
              writeCachedActiveHold(user?.id, null);
              setSessionRecoveredBanner(false);
              setTicketsRefreshKey((k) => k + 1);
              setCurrentScreen('status');
            }}
            onHoldCancelled={() => {
              writeCachedActiveHold(user?.id, null);
              setSessionRecoveredBanner(false);
              setActiveReservation(null);
              setTicketsRefreshKey((k) => k + 1);
              setCurrentScreen('campaigns');
            }}
          />
        )}

        {currentScreen === 'status' && activeReservation && (
          <ReservationStatusScreen
            reservationId={activeReservation.id}
            onGoHome={() => {
              setActiveReservation(null);
              setTicketsRefreshKey((k) => k + 1);
              setCurrentScreen('campaigns');
            }}
            onViewMyTickets={() => {
              setActiveReservation(null);
              setTicketsRefreshKey((k) => k + 1);
              setCurrentScreen('history');
              setActiveTab('history');
            }}
          />
        )}
      </main>

      {/* Floating Active Hold Resumption Dock (persists when browsing other screens) */}
      {activeReservation && currentScreen !== 'hold' && currentScreen !== 'status' && (
        <div className="fixed bottom-24 left-3 right-3 sm:left-auto sm:right-6 sm:w-96 z-40 pointer-events-auto">
          <div className="p-3 sm:p-3.5 rounded-2xl bg-gradient-to-r from-[#1c1404] via-[#241a05] to-[#1c1404] border border-amber-500/50 shadow-2xl backdrop-blur-xl flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold text-sm shrink-0 border border-amber-500/40 animate-pulse">
                ⚡
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-amber-300 truncate">
                  Active Hold ({activeReservation.ticketCount} {activeReservation.ticketCount === 1 ? 'ticket' : 'tickets'})
                </p>
                <p className="text-[10.5px] text-amber-200/80 truncate">
                  Complete payment to finalize tickets • In Progress
                </p>
              </div>
            </div>
            <button
              onClick={() => {
                triggerHaptic('light');
                setCurrentScreen('hold');
                if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
                  window.scrollTo({ top: 0, behavior: 'auto' });
                }
              }}
              className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-black font-black text-xs shrink-0 shadow-lg shadow-amber-500/20 active:scale-95 transition-all"
            >
              Resume →
            </button>
          </div>
        </div>
      )}

      {/* Floating Bottom Navigation Dock (FulusApp Style) */}
      <BottomNav
        activeTab={getActiveBottomTab()}
        onSelectTab={handleBottomNavSelect}
      />
    </div>
  );

};

interface AppErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  AppErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen min-h-[100dvh] bg-[#080b10] text-slate-100 flex items-center justify-center p-6 font-sans">
          <div className="max-w-sm w-full p-6 rounded-2xl bg-[#0e131b] border border-[#1a2230] text-center space-y-4 shadow-2xl">
            <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
            <h2 className="text-base font-extrabold text-white">Connection or Display Interrupted</h2>
            <p className="text-xs text-white/90 leading-relaxed">
              Your device had trouble loading the latest view. Tap below to reload cleanly.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-3 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs active:scale-95 transition-all"
            >
              Reload Mini App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  return (
    <QueryClientProvider client={appQueryClient}>
      <AppErrorBoundary>
        <LanguageProvider>
          <AuthProvider>
            <MainApp />
          </AuthProvider>
        </LanguageProvider>
      </AppErrorBoundary>
    </QueryClientProvider>
  );
};

export default App;
