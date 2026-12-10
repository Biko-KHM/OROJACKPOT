import { useEffect, useRef } from 'react';
import {
  ADMIN_IDLE_TIMEOUT_MS,
  ADMIN_LAST_ACTIVITY_KEY,
  getAdminLastActivity,
  isAdminSessionIdleExpired,
  recordAdminActivity,
} from '../api/client.js';

interface UseAdminIdleTimeoutOptions {
  enabled: boolean;
  idleTimeoutMs?: number;
  onIdleExpire: () => void;
}

const ACTIVITY_WRITE_THROTTLE_MS = 10_000;

/**
 * Automatically expires an admin/superadmin session after prolonged inactivity
 * (default 30 minutes), resilient across browser tabs, device sleep, and WebView pause/resume.
 */
export function useAdminIdleTimeout({
  enabled,
  idleTimeoutMs = ADMIN_IDLE_TIMEOUT_MS,
  onIdleExpire,
}: UseAdminIdleTimeoutOptions): void {
  const onIdleExpireRef = useRef(onIdleExpire);
  onIdleExpireRef.current = onIdleExpire;

  const hasExpiredRef = useRef(false);
  const lastActivityRef = useRef<number>(Date.now());
  const lastStorageWriteRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      hasExpiredRef.current = false;
      return;
    }

    hasExpiredRef.current = false;

    const triggerExpiration = () => {
      if (hasExpiredRef.current) return;
      hasExpiredRef.current = true;
      onIdleExpireRef.current();
    };

    const existingLastActivity = getAdminLastActivity();
    if (existingLastActivity !== null && isAdminSessionIdleExpired(idleTimeoutMs)) {
      triggerExpiration();
      return;
    }

    const initialActivity = existingLastActivity ?? Date.now();
    lastActivityRef.current = initialActivity;
    if (existingLastActivity === null) {
      recordAdminActivity(initialActivity);
      lastStorageWriteRef.current = initialActivity;
    }

    let timeoutId: number | null = null;

    const scheduleTimer = () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      const latestShared = getAdminLastActivity();
      if (latestShared !== null && latestShared > lastActivityRef.current) {
        lastActivityRef.current = latestShared;
      }
      const elapsed = Date.now() - lastActivityRef.current;
      const remaining = idleTimeoutMs - elapsed;
      if (remaining <= 0) {
        triggerExpiration();
        return;
      }
      timeoutId = window.setTimeout(() => {
        // Re-check shared localStorage activity (e.g., operator active in another tab)
        const sharedLatest = getAdminLastActivity();
        if (sharedLatest !== null && Date.now() - sharedLatest < idleTimeoutMs) {
          lastActivityRef.current = sharedLatest;
          scheduleTimer();
          return;
        }
        triggerExpiration();
      }, remaining);
    };

    const handleUserActivity = () => {
      if (hasExpiredRef.current) return;
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastStorageWriteRef.current >= ACTIVITY_WRITE_THROTTLE_MS) {
        recordAdminActivity(now);
        lastStorageWriteRef.current = now;
      }
      scheduleTimer();
    };

    const handleVisibilityOrFocus = () => {
      if (hasExpiredRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const sharedLatest = getAdminLastActivity() ?? lastActivityRef.current;
      if (Date.now() - sharedLatest >= idleTimeoutMs) {
        triggerExpiration();
      } else {
        lastActivityRef.current = sharedLatest;
        scheduleTimer();
      }
    };

    const handleStorageSync = (event: StorageEvent) => {
      if (event.key === ADMIN_LAST_ACTIVITY_KEY) {
        if (!event.newValue) {
          return;
        }
        const parsed = Number(event.newValue);
        if (Number.isFinite(parsed) && parsed > lastActivityRef.current) {
          lastActivityRef.current = parsed;
          scheduleTimer();
        }
      }
    };

    scheduleTimer();

    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
      'mousemove',
    ];
    for (const evt of activityEvents) {
      window.addEventListener(evt, handleUserActivity, { passive: true });
    }
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('storage', handleStorageSync);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }

    return () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      for (const evt of activityEvents) {
        window.removeEventListener(evt, handleUserActivity);
      }
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('storage', handleStorageSync);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
    };
  }, [enabled, idleTimeoutMs]);
}
