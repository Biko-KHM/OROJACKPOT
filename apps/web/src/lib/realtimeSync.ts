import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import {
  clearClientCache,
  getStoredAdminSession,
  getStoredToken,
  resolveUrl,
} from '../api/client';
import type {
  AdminOverview,
  CampaignSummary,
  ChannelSyncJobStatus,
  NumberStatus,
  NumbersSummaryRange,
  NumbersSummaryResponse,
  PaymentSubmissionReviewItem,
  ReservationDetails,
} from '../types';
import {
  appQueryClient,
  type RealtimeNotificationItem,
  type WalletSyncState,
} from './queryClient';
import { queryKeys } from './queryKeys';

function isTestRuntime(): boolean {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    if (metaEnv?.MODE === 'test' || metaEnv?.VITEST) return true;
  } catch {
    // ignore
  }
  try {
    if (typeof process !== 'undefined' && process.env?.VITEST) return true;
  } catch {
    // ignore
  }
  return false;
}

function resolveSocketOrigin(): string {
  if (typeof window === 'undefined') return '';
  try {
    const url = new URL(resolveUrl('/lotteries'), window.location.origin);
    return url.origin;
  } catch {
    return window.location.origin;
  }
}

function statusCountKey(status: NumberStatus): keyof NumbersSummaryResponse['counts'] {
  switch (status) {
    case 'AVAILABLE':
      return 'available';
    case 'HELD':
      return 'held';
    case 'PENDING_REVIEW':
      return 'pendingReview';
    case 'RESERVED':
      return 'reserved';
  }
}

export function patchNumbersSummaryRanges(
  existing: NumbersSummaryResponse,
  numbers: number[],
  nextStatus: NumberStatus,
  updatedAt?: string,
): NumbersSummaryResponse {
  if (!numbers.length || !existing.ranges.length) {
    return existing;
  }

  let ranges = existing.ranges.map((r) => ({ ...r }));
  const counts = { ...existing.counts };
  let didChange = false;

  for (const num of numbers) {
    const idx = ranges.findIndex((r) => num >= r.start && num <= r.end);
    if (idx === -1) continue;
    const range = ranges[idx];
    if (range.status === nextStatus) continue;

    didChange = true;
    const oldKey = statusCountKey(range.status);
    const newKey = statusCountKey(nextStatus);
    counts[oldKey] = Math.max(0, counts[oldKey] - 1);
    counts[newKey] = counts[newKey] + 1;

    const split: NumbersSummaryRange[] = [];
    if (range.start < num) {
      split.push({ start: range.start, end: num - 1, status: range.status });
    }
    split.push({ start: num, end: num, status: nextStatus });
    if (num < range.end) {
      split.push({ start: num + 1, end: range.end, status: range.status });
    }

    ranges.splice(idx, 1, ...split);
  }

  if (!didChange) return existing;

  // Coalesce contiguous ranges with identical statuses to keep array compact
  const merged: NumbersSummaryRange[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && last.status === r.status && last.end + 1 === r.start) {
      last.end = r.end;
    } else {
      merged.push(r);
    }
  }

  return {
    ...existing,
    counts,
    ranges: merged,
    cachedAt: updatedAt || new Date().toISOString(),
  };
}

function clearMemoryOnly(prefix: string): void {
  clearClientCache(prefix, { memoryOnly: true });
}

const adminTopicListeners = new Map<string, Set<() => void>>();

function subscribeAdminTopics(topics: string[], callback: () => void): () => void {
  const uniqueTopics = Array.from(new Set(topics));
  for (const topic of uniqueTopics) {
    let set = adminTopicListeners.get(topic);
    if (!set) {
      set = new Set();
      adminTopicListeners.set(topic, set);
    }
    set.add(callback);
  }
  return () => {
    for (const topic of uniqueTopics) {
      const set = adminTopicListeners.get(topic);
      if (set) {
        set.delete(callback);
        if (set.size === 0) adminTopicListeners.delete(topic);
      }
    }
  };
}

const channelSyncListeners = new Set<(status: ChannelSyncJobStatus) => void>();

export function subscribeChannelSyncUpdates(
  onUpdate: (status: ChannelSyncJobStatus) => void,
): () => void {
  channelSyncListeners.add(onUpdate);
  return () => {
    channelSyncListeners.delete(onUpdate);
  };
}

function notifyAdminTopics(topics: string[]): void {
  const triggered = new Set<() => void>();
  for (const topic of topics) {
    const set = adminTopicListeners.get(topic);
    if (!set) continue;
    for (const cb of set) {
      triggered.add(cb);
    }
  }
  for (const cb of triggered) {
    try {
      cb();
    } catch {
      // non-fatal subscriber guard
    }
  }
}

export function applyRealtimeEvent(
  client: QueryClient,
  eventName: string,
  payload: any,
  context: { userId?: string | null; isAdmin?: boolean } = {},
): void {
  if (!payload || typeof payload !== 'object') return;

  switch (eventName) {
    case 'lottery:number-sold': {
      const lotteryId = payload.lotteryId as string | undefined;
      const numbers = Array.isArray(payload.numbers) ? (payload.numbers as number[]) : [];
      const nextStatus = payload.status as NumberStatus | undefined;
      if (!lotteryId || !nextStatus) return;

      clearMemoryOnly(`numbers_summary_${lotteryId}`);
      clearMemoryOnly(`admin_inventory_${lotteryId}`);

      let updatedCounts: NumbersSummaryResponse['counts'] | null = null;
      client.setQueryData<NumbersSummaryResponse>(queryKeys.numbersSummary(lotteryId), (prev) => {
        if (!prev) return prev;
        const next = patchNumbersSummaryRanges(prev, numbers, nextStatus, payload.updatedAt);
        updatedCounts = next.counts;
        return next;
      });

      if (updatedCounts) {
        const snapshot = updatedCounts as NumbersSummaryResponse['counts'];
        client.setQueryData<CampaignSummary[]>(queryKeys.openLotteries(), (prev) => {
          if (!Array.isArray(prev)) return prev;
          return prev.map((c) =>
            c.id === lotteryId
              ? {
                ...c,
                reservedNumbers: snapshot.reserved,
                availableNumbers: snapshot.available,
              }
              : c,
          );
        });
      }

      if (context.isAdmin) {
        void client.invalidateQueries({
          queryKey: queryKeys.admin.inventoryRoot(lotteryId),
          refetchType: 'active',
        });
        notifyAdminTopics(['inventory', 'lotteries', 'reservations']);
      }
      return;
    }

    case 'lottery:updated': {
      const lotteryId = payload.lotteryId as string | undefined;
      clearMemoryOnly('open_campaigns');
      if (lotteryId) clearMemoryOnly(`numbers_summary_${lotteryId}`);
      if (context.isAdmin) {
        clearMemoryOnly('admin_lotteries');
        clearMemoryOnly('admin_overview');
      }

      void client.invalidateQueries({
        queryKey: queryKeys.lotteriesRoot(),
        refetchType: 'active',
      });
      if (lotteryId) {
        void client.invalidateQueries({
          queryKey: queryKeys.lotteryDetail(lotteryId),
          refetchType: 'active',
        });
        void client.invalidateQueries({
          queryKey: queryKeys.numbersSummary(lotteryId),
          refetchType: 'active',
        });
      }
      if (context.isAdmin) {
        void client.invalidateQueries({
          queryKey: queryKeys.admin.lotteriesRoot(),
          refetchType: 'active',
        });
        void client.invalidateQueries({
          queryKey: queryKeys.admin.overview(),
          refetchType: 'active',
        });
        notifyAdminTopics(['lotteries', 'inventory', 'draws', 'auditLogs']);
      }
      return;
    }

    case 'payment:approved': {
      const reservationId = payload.reservationId as string | undefined;
      const lotteryId = payload.lotteryId as string | undefined;
      const numbers = Array.isArray(payload.numbers) ? (payload.numbers as number[]) : [];

      clearMemoryOnly('open_campaigns');
      clearMemoryOnly('active_hold');
      if (lotteryId) clearMemoryOnly(`numbers_summary_${lotteryId}`);
      if (context.isAdmin) {
        clearMemoryOnly('admin_submissions');
        clearMemoryOnly('admin_overview');
        clearMemoryOnly('admin_customers');
      }

      if (reservationId) {
        client.setQueryData<ReservationDetails>(
          queryKeys.reservationDetail(reservationId),
          (prev) => (prev ? { ...prev, status: 'CONFIRMED', updatedAt: payload.updatedAt } : prev),
        );
      }

      if (lotteryId && numbers.length > 0) {
        client.setQueryData<NumbersSummaryResponse>(queryKeys.numbersSummary(lotteryId), (prev) =>
          prev ? patchNumbersSummaryRanges(prev, numbers, 'RESERVED', payload.updatedAt) : prev,
        );
      }

      void client.invalidateQueries({
        queryKey: queryKeys.ticketsRoot(),
        refetchType: 'active',
      });
      void client.invalidateQueries({
        queryKey: ['activeHold'],
        refetchType: 'active',
      });

      if (context.isAdmin) {
        if (payload.submissionId) {
          client.setQueriesData<PaymentSubmissionReviewItem[]>(
            { queryKey: queryKeys.admin.submissionsRoot() },
            (prev) =>
              Array.isArray(prev)
                ? prev.map((item) =>
                  item.id === payload.submissionId ? { ...item, status: 'APPROVED' } : item,
                )
                : prev,
          );
        }
        void client.invalidateQueries({
          queryKey: queryKeys.admin.submissionsRoot(),
          refetchType: 'active',
        });
        void client.invalidateQueries({
          queryKey: queryKeys.admin.overview(),
          refetchType: 'active',
        });
        void client.invalidateQueries({
          queryKey: queryKeys.admin.customersRoot(),
          refetchType: 'active',
        });
        notifyAdminTopics(['submissions', 'inventory', 'customers', 'reservations', 'auditLogs']);
      }
      return;
    }

    case 'payment:rejected': {
      const reservationId = payload.reservationId as string | undefined;
      const lotteryId = payload.lotteryId as string | undefined;
      const numbers = Array.isArray(payload.numbers) ? (payload.numbers as number[]) : [];
      const reason = typeof payload.reason === 'string' ? payload.reason : undefined;

      clearMemoryOnly('open_campaigns');
      clearMemoryOnly('active_hold');
      if (lotteryId) clearMemoryOnly(`numbers_summary_${lotteryId}`);
      if (context.isAdmin) {
        clearMemoryOnly('admin_submissions');
        clearMemoryOnly('admin_overview');
      }

      if (reservationId) {
        client.setQueryData<ReservationDetails>(
          queryKeys.reservationDetail(reservationId),
          (prev) => {
            if (!prev) return prev;
            const nextSubmissions = prev.paymentSubmissions?.map((s) =>
              s.id === payload.submissionId
                ? {
                  ...s,
                  status: 'REJECTED',
                  reviews: [
                    ...(s.reviews || []),
                    {
                      decision: 'REJECTED',
                      reason,
                      createdAt: payload.updatedAt || new Date().toISOString(),
                    },
                  ],
                }
                : s,
            );
            return {
              ...prev,
              status: 'REJECTED',
              updatedAt: payload.updatedAt,
              paymentSubmissions: nextSubmissions,
            };
          },
        );
      }

      if (lotteryId && numbers.length > 0) {
        client.setQueryData<NumbersSummaryResponse>(queryKeys.numbersSummary(lotteryId), (prev) =>
          prev ? patchNumbersSummaryRanges(prev, numbers, 'AVAILABLE', payload.updatedAt) : prev,
        );
      }

      void client.invalidateQueries({
        queryKey: ['activeHold'],
        refetchType: 'active',
      });

      if (context.isAdmin) {
        void client.invalidateQueries({
          queryKey: queryKeys.admin.submissionsRoot(),
          refetchType: 'active',
        });
        void client.invalidateQueries({
          queryKey: queryKeys.admin.overview(),
          refetchType: 'active',
        });
        notifyAdminTopics(['submissions', 'inventory', 'reservations', 'auditLogs']);
      }
      return;
    }

    case 'lottery:draw-started': {
      const lotteryId = payload.lotteryId as string | undefined;
      clearMemoryOnly('open_campaigns');
      void client.invalidateQueries({
        queryKey: queryKeys.lotteriesRoot(),
        refetchType: 'active',
      });
      if (lotteryId) {
        void client.invalidateQueries({
          queryKey: queryKeys.lotteryDraws(lotteryId),
          refetchType: 'active',
        });
      }
      if (context.isAdmin) {
        notifyAdminTopics(['lotteries', 'draws', 'auditLogs']);
      }
      return;
    }

    case 'lottery:winner-announced': {
      const lotteryId = payload.lotteryId as string | undefined;
      clearMemoryOnly('open_campaigns');
      if (lotteryId) {
        client.setQueryData<CampaignSummary[]>(queryKeys.openLotteries(), (prev) => {
          if (!Array.isArray(prev)) return prev;
          return prev.map((c) =>
            c.id === lotteryId
              ? {
                ...c,
                status: 'COMPLETED',
                latestDraw: {
                  id: c.latestDraw?.id || `live-${Date.now()}`,
                  prizeLabel: payload.prizeLabel || c.prizeDescription,
                  winningNumber: payload.winningNumber,
                  winnerName: payload.winnerName ?? null,
                  winners: payload.winners || c.latestDraw?.winners,
                  createdAt: payload.timestamp || new Date().toISOString(),
                },
              }
              : c,
          );
        });
        void client.invalidateQueries({
          queryKey: queryKeys.lotteryDraws(lotteryId),
          refetchType: 'active',
        });
      }
      void client.invalidateQueries({
        queryKey: queryKeys.winners(),
        refetchType: 'active',
      });
      void client.invalidateQueries({
        queryKey: queryKeys.ticketsRoot(),
        refetchType: 'active',
      });
      if (context.isAdmin) {
        clearMemoryOnly('admin_lotteries');
        clearMemoryOnly('admin_overview');
        void client.invalidateQueries({
          queryKey: queryKeys.admin.lotteriesRoot(),
          refetchType: 'active',
        });
        notifyAdminTopics(['lotteries', 'draws', 'customers', 'auditLogs']);
      }
      return;
    }

    case 'wallet:updated': {
      const targetUserId = (payload.userId as string | undefined) || context.userId || 'anon';
      client.setQueryData<WalletSyncState>(queryKeys.wallet(targetUserId), (prev) => ({
        totalSpentMinor: payload.totalSpentMinor ?? prev?.totalSpentMinor,
        confirmedTicketsDelta:
          (prev?.confirmedTicketsDelta || 0) + (Number(payload.confirmedTicketsDelta) || 0),
        updatedAt: payload.timestamp || new Date().toISOString(),
      }));
      return;
    }

    case 'notification:new': {
      const scope = context.isAdmin ? 'admin' : context.userId || 'customer';
      const item: RealtimeNotificationItem = {
        id: String(payload.id || `notif-${Date.now()}`),
        type: String(payload.type || 'INFO'),
        title: String(payload.title || ''),
        message: String(payload.message || ''),
        lotteryId: payload.lotteryId,
        reservationId: payload.reservationId,
        createdAt: String(payload.createdAt || new Date().toISOString()),
      };

      client.setQueryData<RealtimeNotificationItem[]>(queryKeys.notifications(scope), (prev) => {
        const list = Array.isArray(prev) ? prev : [];
        if (list.some((n) => n.id === item.id && n.type === item.type)) return list;
        return [item, ...list].slice(0, 25);
      });

      if (context.isAdmin && item.type === 'PAYMENT_SUBMITTED') {
        clearMemoryOnly('admin_submissions');
        clearMemoryOnly('admin_overview');
        client.setQueryData<AdminOverview>(queryKeys.admin.overview(), (prev) =>
          prev
            ? {
              ...prev,
              pendingReviewsCount: prev.pendingReviewsCount + 1,
            }
            : prev,
        );
        void client.invalidateQueries({
          queryKey: queryKeys.admin.submissionsRoot(),
          refetchType: 'active',
        });
        notifyAdminTopics(['submissions', 'reservations', 'inventory', 'auditLogs']);
      } else if (context.isAdmin && item.type.includes('OUTBOX')) {
        notifyAdminTopics(['outbox']);
      }
      return;
    }

    case 'customers:updated': {
      if (!context.isAdmin) return;
      clearMemoryOnly('admin_customers');
      clearMemoryOnly('admin_overview');
      void client.invalidateQueries({
        queryKey: queryKeys.admin.overview(),
        refetchType: 'active',
      });
      notifyAdminTopics(['customers']);
      return;
    }

    case 'public-config:updated': {
      client.setQueryData<{
        botUsername?: string;
        telegramChannelId?: string;
        customerSupportTelegram?: string;
        appTitle?: string;
      }>(queryKeys.publicConfig(), (prev) => ({
        botUsername: prev?.botUsername || 'OrojackpotBot',
        ...prev,
        ...(typeof payload.customerSupportTelegram === 'string'
          ? { customerSupportTelegram: payload.customerSupportTelegram }
          : {}),
        ...(typeof payload.telegramChannelId === 'string'
          ? { telegramChannelId: payload.telegramChannelId }
          : {}),
      }));
      void client.invalidateQueries({
        queryKey: queryKeys.publicConfig(),
        refetchType: 'active',
      });
      return;
    }

    case 'channel-sync:updated': {
      if (!context.isAdmin) return;
      const syncStatus = payload as ChannelSyncJobStatus;
      if (!syncStatus?.lotteryId) return;
      for (const listener of channelSyncListeners) {
        try {
          listener(syncStatus);
        } catch {
          // non-fatal subscriber guard
        }
      }
      return;
    }
  }
}

class RealtimeSyncManager {
  private socket: Socket | null = null;
  private isConnected = false;
  private hasConnectedOnce = false;
  private authTokenKey = '';
  private currentUserId: string | null = null;
  private currentIsAdmin = false;
  private readonly listeners = new Set<() => void>();
  private readonly subscribedLotteries = new Map<string, number>();
  private lifecycleBound = false;
  private hiddenAt = 0;
  private hiddenDisconnectTimer: number | null = null;
  private lastResumeSyncAt = 0;

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  public subscribeConnectionState = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getConnectionSnapshot = (): boolean => {
    return this.isConnected;
  };

  private bindLifecycleHandlers(): void {
    if (this.lifecycleBound || typeof window === 'undefined' || isTestRuntime()) return;
    this.lifecycleBound = true;

    const handleVisible = (forceReason: 'visibility' | 'online' | 'telegram') => {
      const hiddenDuration = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
      this.hiddenAt = 0;
      if (this.hiddenDisconnectTimer !== null) {
        window.clearTimeout(this.hiddenDisconnectTimer);
        this.hiddenDisconnectTimer = null;
      }

      if (this.authTokenKey) {
        this.ensureSocket();
      }

      // Sync missed updates silently only after meaningful background suspension or network recovery
      const shouldSync =
        forceReason === 'online' || hiddenDuration >= 15_000;
      if (shouldSync && Date.now() - this.lastResumeSyncAt >= 5_000) {
        this.lastResumeSyncAt = Date.now();
        this.syncMissedUpdates();
      }
    };

    const handleHidden = () => {
      this.hiddenAt = Date.now();
      if (this.hiddenDisconnectTimer === null) {
        this.hiddenDisconnectTimer = window.setTimeout(() => {
          this.hiddenDisconnectTimer = null;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            this.disconnect(false);
          }
        }, 30_000);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          handleVisible('visibility');
        } else {
          handleHidden();
        }
      });
    }

    window.addEventListener('online', () => {
      handleVisible('online');
    });

    const tgWebApp = (window as unknown as {
      Telegram?: { WebApp?: { onEvent?: (evt: string, cb: () => void) => void } };
    }).Telegram?.WebApp;
    tgWebApp?.onEvent?.('activated', () => handleVisible('telegram'));
    tgWebApp?.onEvent?.('deactivated', handleHidden);
  }

  private ensureSocket(): void {
    if (isTestRuntime() || typeof window === 'undefined') return;
    const token = getStoredToken();
    const adminToken = getStoredAdminSession();
    const nextAuthKey = `${token || ''}::${adminToken || ''}`;
    if (!token && !adminToken) return;

    if (this.socket) {
      if (this.authTokenKey === nextAuthKey) {
        if (!this.socket.connected) {
          this.socket.connect();
        }
        return;
      }
      this.socket.disconnect();
      this.socket.removeAllListeners();
      this.socket = null;
    }

    this.authTokenKey = nextAuthKey;
    const origin = resolveSocketOrigin();
    if (!origin) return;

    const socket = io(origin, {
      auth: {
        ...(token ? { token } : {}),
        ...(adminToken ? { adminToken } : {}),
      },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 15000,
      withCredentials: true,
    });

    const events = [
      'lottery:number-sold',
      'lottery:updated',
      'payment:approved',
      'payment:rejected',
      'lottery:draw-started',
      'lottery:winner-announced',
      'wallet:updated',
      'notification:new',
      'customers:updated',
      'public-config:updated',
      'channel-sync:updated',
    ] as const;

    socket.on('connect', () => {
      const wasReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.isConnected = true;
      this.notifyListeners();

      // Re-join any subscribed campaign rooms
      for (const lotteryId of this.subscribedLotteries.keys()) {
        socket.emit('subscribe:lottery', lotteryId);
      }

      if (wasReconnect) {
        this.syncMissedUpdates();
      }
    });

    socket.on('disconnect', () => {
      this.isConnected = false;
      this.notifyListeners();
    });

    socket.on('connect_error', () => {
      if (this.isConnected) {
        this.isConnected = false;
        this.notifyListeners();
      }
    });

    for (const evt of events) {
      socket.on(evt, (payload) => {
        applyRealtimeEvent(appQueryClient, evt, payload, {
          userId: this.currentUserId,
          isAdmin: this.currentIsAdmin,
        });
      });
    }

    this.socket = socket;
  }

  public syncMissedUpdates(): void {
    clearMemoryOnly('open_campaigns');
    clearMemoryOnly('active_hold');
    void appQueryClient.invalidateQueries({
      queryKey: queryKeys.openLotteries(),
      refetchType: 'active',
    });
    void appQueryClient.invalidateQueries({
      queryKey: ['activeHold'],
      refetchType: 'active',
    });
    for (const lotteryId of this.subscribedLotteries.keys()) {
      clearMemoryOnly(`numbers_summary_${lotteryId}`);
      void appQueryClient.invalidateQueries({
        queryKey: queryKeys.numbersSummary(lotteryId),
        refetchType: 'active',
      });
    }
    if (this.currentIsAdmin) {
      clearMemoryOnly('admin_overview');
      clearMemoryOnly('admin_submissions');
      void appQueryClient.invalidateQueries({
        queryKey: queryKeys.admin.overview(),
        refetchType: 'active',
      });
      void appQueryClient.invalidateQueries({
        queryKey: queryKeys.admin.submissionsRoot(),
        refetchType: 'active',
      });
      notifyAdminTopics([
        'lotteries',
        'submissions',
        'inventory',
        'customers',
        'draws',
        'reservations',
        'auditLogs',
        'outbox',
      ]);
    }
  }

  public configureSession(options: { userId?: string | null; isAdmin?: boolean }): void {
    this.currentUserId = options.userId ?? null;
    this.currentIsAdmin = Boolean(options.isAdmin);
    this.bindLifecycleHandlers();

    const token = getStoredToken();
    const adminToken = getStoredAdminSession();
    if (!token && !adminToken) {
      this.disconnect(true);
      return;
    }

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.authTokenKey = `${token || ''}::${adminToken || ''}`;
      return;
    }

    this.ensureSocket();
  }

  public subscribeLottery(lotteryId: string): () => void {
    if (!lotteryId) return () => { };
    const count = this.subscribedLotteries.get(lotteryId) || 0;
    this.subscribedLotteries.set(lotteryId, count + 1);
    if (count === 0 && this.socket?.connected) {
      this.socket.emit('subscribe:lottery', lotteryId);
    }

    return () => {
      const current = this.subscribedLotteries.get(lotteryId) || 0;
      if (current <= 1) {
        this.subscribedLotteries.delete(lotteryId);
        if (this.socket?.connected) {
          this.socket.emit('unsubscribe:lottery', lotteryId);
        }
      } else {
        this.subscribedLotteries.set(lotteryId, current - 1);
      }
    };
  }

  public disconnect(clearSession = true): void {
    if (clearSession) {
      this.authTokenKey = '';
      this.hasConnectedOnce = false;
    }
    if (this.socket) {
      this.socket.disconnect();
      this.socket.removeAllListeners();
      this.socket = null;
    }
    if (this.isConnected) {
      this.isConnected = false;
      this.notifyListeners();
    }
  }
}

export const realtimeSync = new RealtimeSyncManager();

export function useRealtimeConnectionStatus(): boolean {
  return useSyncExternalStore(
    realtimeSync.subscribeConnectionState,
    realtimeSync.getConnectionSnapshot,
    () => false,
  );
}

export function useRealtimeLotterySubscription(lotteryId?: string | null): void {
  useEffect(() => {
    if (!lotteryId) return;
    return realtimeSync.subscribeLottery(lotteryId);
  }, [lotteryId]);
}

/**
 * Subscribes an admin dashboard view to background Socket.IO & reconnect catch-up events
 * for specific domain topics, preventing blind polling intervals or manual refresh buttons.
 */
export function useRealtimeAdminSync(topics: string[], onSync: () => void): void {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;
  const topicsKey = topics.slice().sort().join(',');

  useEffect(() => {
    const topicList = topicsKey ? topicsKey.split(',') : [];
    if (topicList.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeAdminTopics(topicList, () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onSyncRef.current();
      }, 200);
    });

    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [topicsKey]);
}
