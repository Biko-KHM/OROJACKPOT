import { useContext } from 'react';
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  type UseMutationOptions,
  type UseMutationResult,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiError, registerQueryCacheClearer } from '../api/client';
import { queryKeys } from './queryKeys';

function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError) {
    // Do not retry deterministic client/authorization/conflict responses
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      return false;
    }
  }
  return true;
}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 10 * 60_000,
        retry: shouldRetryQuery,
        retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 8000),
        // Telegram Mini App visibility recovery is managed centrally by realtimeSync
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        networkMode: 'online',
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

export const appQueryClient = createAppQueryClient();

registerQueryCacheClearer((keyPrefix?: string) => {
  if (!keyPrefix) {
    appQueryClient.clear();
    return;
  }
  if (keyPrefix.startsWith('open_campaigns')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.lotteriesRoot(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('numbers_summary_')) {
    const lotteryId = keyPrefix.slice('numbers_summary_'.length);
    if (lotteryId) {
      void appQueryClient.invalidateQueries({
        queryKey: queryKeys.numbersSummary(lotteryId),
        refetchType: 'active',
      });
    }
    return;
  }
  if (keyPrefix.startsWith('active_hold')) {
    void appQueryClient.invalidateQueries({ queryKey: ['activeHold'], refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_overview')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.overview(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_lotteries')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.lotteriesRoot(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_submissions')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.submissionsRoot(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_inventory')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.inventoryRoot(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_customers')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.customersRoot(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_users')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.users(), refetchType: 'active' });
    return;
  }
  if (keyPrefix.startsWith('admin_settings')) {
    void appQueryClient.invalidateQueries({ queryKey: queryKeys.admin.settings(), refetchType: 'active' });
  }
});

export function useAppQueryClient(): QueryClient {
  return useContext(QueryClientContext) ?? appQueryClient;
}

/**
 * Drop-in React Query hook that safely resolves the app-level QueryClient even when
 * a component is mounted directly inside isolated unit tests without <QueryClientProvider>.
 */
export function useAppQuery<
  TQueryFnData = unknown,
  TError = Error,
  TData = TQueryFnData,
  TQueryKey extends readonly unknown[] = readonly unknown[],
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UseQueryResult<TData, TError> {
  const client = useAppQueryClient();
  return useQuery(options, client);
}

export function useAppMutation<
  TData = unknown,
  TError = Error,
  TVariables = void,
  TContext = unknown,
>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const client = useAppQueryClient();
  return useMutation(options, client);
}

export interface WalletSyncState {
  totalSpentMinor?: string;
  confirmedTicketsDelta: number;
  updatedAt: string;
}

export interface RealtimeNotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  lotteryId?: string;
  reservationId?: string;
  createdAt: string;
}
