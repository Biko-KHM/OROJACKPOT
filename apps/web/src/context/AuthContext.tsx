import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { CustomerUser } from '../types/index.js';
import { api, getStoredToken, clearStoredToken } from '../api/client.js';
import { safeLocalStorage } from '../utils/safeStorage.js';
import { appQueryClient } from '../lib/queryClient.js';
import { realtimeSync } from '../lib/realtimeSync.js';

interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
    start_param?: string;
  };
  expand: () => void;
  close: () => void;
  ready: () => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
  isVerticalSwipesEnabled?: boolean;
  enableClosingConfirmation?: () => void;
  disableClosingConfirmation?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  MainButton: {
    text: string;
    show: () => void;
    hide: () => void;
    enable: () => void;
    disable: () => void;
    showProgress: (leaveActive?: boolean) => void;
    hideProgress: () => void;
    onClick: (fn: () => void) => void;
    offClick: (fn: () => void) => void;
  };
  BackButton: {
    isVisible: boolean;
    show: () => void;
    hide: () => void;
    onClick: (fn: () => void) => void;
    offClick: (fn: () => void) => void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

const CACHED_USER_KEY = 'orojackpot_cached_user';

let hasInitializedTelegramWebApp = false;
let bootstrapAuthPromise: Promise<CustomerUser | null> | null = null;
let bootstrapAuthInitDataKey: string | null = null;

function initTelegramWebAppOnce(webApp: TelegramWebApp | undefined): void {
  if (!webApp || hasInitializedTelegramWebApp) return;
  hasInitializedTelegramWebApp = true;
  try {
    webApp.ready();
    webApp.expand();
    if ('isVerticalSwipesEnabled' in webApp) {
      (webApp as unknown as { isVerticalSwipesEnabled?: boolean }).isVerticalSwipesEnabled = false;
    }
  } catch {
    // ignore on restricted older WebViews
  }
  if (webApp.setHeaderColor) {
    try {
      webApp.setHeaderColor('#080b10');
    } catch {
      // ignore
    }
  }
  if (webApp.setBackgroundColor) {
    try {
      webApp.setBackgroundColor('#080b10');
    } catch {
      // ignore
    }
  }
}

function parseJwtPayload(token: string): { sub?: string; exp?: number; telegramUserId?: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = atob(padded);
    return JSON.parse(decoded) as { sub?: string; exp?: number; telegramUserId?: string };
  } catch {
    return null;
  }
}

function isTokenUsable(token: string | null): boolean {
  if (!token) return false;
  const payload = parseJwtPayload(token);
  if (!payload) return false;
  if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now() + 120_000) {
    return false;
  }
  return Boolean(payload.sub);
}

const getInitialOptimisticUser = (): CustomerUser | null => {
  if (typeof window === 'undefined') return null;

  // 1. Try authoritative cached user profile from previous session
  try {
    const raw = safeLocalStorage.getItem(CACHED_USER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.id || parsed.telegramUserId)) {
        return parsed as CustomerUser;
      }
    }
  } catch {
    // ignore
  }

  // 2. Synchronous Telegram WebApp native user context (instant 0ms initialization)
  const tgUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
  if (tgUser && tgUser.id) {
    return {
      id: String(tgUser.id),
      telegramUserId: String(tgUser.id),
      firstName: tgUser.first_name,
      lastName: tgUser.last_name,
      username: tgUser.username,
      role: 'CUSTOMER',
    };
  }

  return null;
};

interface AuthContextType {
  user: CustomerUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  authVersion: number;
  webApp: TelegramWebApp | undefined;
  loginAsDemoUser: () => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const initialUser = getInitialOptimisticUser();
  const [user, setUser] = useState<CustomerUser | null>(initialUser);
  // Zero-wait startup: If we have an initial user synchronously, start with isLoading = false!
  const [isLoading, setIsLoading] = useState<boolean>(!initialUser);
  const [authVersion, setAuthVersion] = useState<number>(0);
  const activeUserIdRef = useRef<string | null>(initialUser?.id ?? null);

  const webApp = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

  const commitUser = (nextUser: CustomerUser) => {
    const didChangeUser = activeUserIdRef.current !== nextUser.id;
    activeUserIdRef.current = nextUser.id;
    setUser(nextUser);
    safeLocalStorage.setItem(CACHED_USER_KEY, JSON.stringify(nextUser));
    if (didChangeUser) {
      setAuthVersion((v) => v + 1);
    }
  };

  useEffect(() => {
    let cancelled = false;
    initTelegramWebAppOnce(webApp);

    const initData = webApp?.initData || '';
    const tgUser = webApp?.initDataUnsafe?.user;
    const tgUserIdStr = tgUser?.id ? String(tgUser.id) : null;

    async function runSingleFlightAuth(): Promise<CustomerUser | null> {
      const existingToken = getStoredToken();
      const tokenMatchesTgUser =
        !tgUserIdStr ||
        (initialUser && initialUser.telegramUserId === tgUserIdStr) ||
        parseJwtPayload(existingToken || '')?.telegramUserId === tgUserIdStr;

      // Fast path: reuse valid non-expired token without spamming POST /auth/telegram on every mount
      if (isTokenUsable(existingToken) && tokenMatchesTgUser) {
        if (initialUser && initialUser.id && (!tgUserIdStr || initialUser.telegramUserId === tgUserIdStr)) {
          return initialUser;
        }
        try {
          const userData = await api.getMe();
          if (userData && userData.id) {
            return userData;
          }
        } catch {
          clearStoredToken();
        }
      }

      if (initData) {
        try {
          const authResult = await api.authWithTelegram(initData);
          return authResult.user;
        } catch (err) {
          console.warn('Failed to authenticate with Telegram initData:', err);
        }
      }

      if (existingToken) {
        try {
          const userData = await api.getMe();
          if (userData && userData.id) {
            return userData;
          }
        } catch {
          clearStoredToken();
        }
      }

      if (!initData && !getStoredToken()) {
        try {
          const now = Math.floor(Date.now() / 1000);
          const mockInitData = `query_id=AAHdF6IQAAAAAN0XohDhrPzN&user=%7B%22id%22%3A888888888%2C%22first_name%22%3A%22Player%22%2C%22last_name%22%3A%22%22%2C%22username%22%3A%22player%22%7D&auth_date=${now}&hash=mock`;
          const result = await api.authWithTelegram(mockInitData).catch(() => null);
          if (result?.user) {
            return result.user;
          }
        } catch {
          // ignore
        }
      }

      return null;
    }

    if (!bootstrapAuthPromise || bootstrapAuthInitDataKey !== initData) {
      bootstrapAuthInitDataKey = initData;
      const pendingPromise = runSingleFlightAuth().finally(() => {
        if (bootstrapAuthPromise === pendingPromise) {
          bootstrapAuthPromise = null;
          bootstrapAuthInitDataKey = null;
        }
      });
      bootstrapAuthPromise = pendingPromise;
    }

    void bootstrapAuthPromise
      .then((resolvedUser) => {
        if (cancelled) return;
        if (resolvedUser) {
          commitUser(resolvedUser);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [webApp]);

  const loginAsDemoUser = async () => {
    setIsLoading(true);
    try {
      // Generate customer session for guest access (ID 888888888 avoids collision with superadmin)
      const now = Math.floor(Date.now() / 1000);
      const mockInitData = `query_id=AAHdF6IQAAAAAN0XohDhrPzN&user=%7B%22id%22%3A888888888%2C%22first_name%22%3A%22Player%22%2C%22last_name%22%3A%22%22%2C%22username%22%3A%22player%22%7D&auth_date=${now}&hash=mock`;
      const result = await api.authWithTelegram(mockInitData).catch(() => null);
      if (result) {
        commitUser(result.user);
      } else {
        // Fallback local state if API is offline
        const demoUser: CustomerUser = {
          id: 'player-user-id',
          telegramUserId: '888888888',
          firstName: 'Player',
          username: 'player',
          role: 'CUSTOMER',
        };
        commitUser(demoUser);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const logout = () => {
    clearStoredToken();
    safeLocalStorage.removeItem(CACHED_USER_KEY);
    bootstrapAuthPromise = null;
    bootstrapAuthInitDataKey = null;
    activeUserIdRef.current = null;
    realtimeSync.disconnect(true);
    appQueryClient.clear();
    setUser(null);
    setAuthVersion((v) => v + 1);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: Boolean(user),
        authVersion,
        webApp,
        loginAsDemoUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
