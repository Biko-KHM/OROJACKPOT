import {
  CampaignSummary,
  NumbersSummaryResponse,
  ReservationDetails,
  CustomerUser,
  AdminUser,
  AdminTeamMember,
  AdminOverview,
  AdminLottery,
  PaymentSubmissionReviewItem,
  AdminReservationItem,
  AdminCustomerItem,
  CustomerDetail,
  FailedOutboxItem,
  AuditLogItem,
  NumberInventoryItem,
  PlatformSettings,
  TestChannelResult,
  ModerationDiagnosticsResult,
  PurgeCampaignResult,
  AdminDrawItem,
  DrawCommitmentItem,
  DrawVerificationData,
  AdminRefundItem,
  ApprovedMembersExportPayload,
  ChannelSyncJobStatus,
} from '../types/index.js';
import {
  createUploadFile,
  inferImageMimeType,
  readBlobBytesImmediately,
} from '../utils/imageCompressor.js';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage.js';

const TOKEN_KEY = 'tg_lottery_token';
const CSRF_KEY = 'tg_admin_csrf';
const ADMIN_SESSION_KEY = 'tg_admin_session';

export function getStoredToken(): string | null {
  const token = safeLocalStorage.getItem(TOKEN_KEY);
  if (!token || token === 'undefined' || token === 'null') {
    return null;
  }
  return token;
}

export function setStoredToken(token: string): void {
  if (!token || token === 'undefined' || token === 'null') {
    safeLocalStorage.removeItem(TOKEN_KEY);
    return;
  }
  safeLocalStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  safeLocalStorage.removeItem(TOKEN_KEY);
}

export function getStoredCsrf(): string | null {
  const stored = safeSessionStorage.getItem(CSRF_KEY) || safeLocalStorage.getItem(CSRF_KEY);
  if (stored) return stored;

  // Resilient fallback for mobile WebViews: Extract csrfToken from active admin session JWT
  const session =
    safeSessionStorage.getItem(ADMIN_SESSION_KEY) ||
    safeLocalStorage.getItem(ADMIN_SESSION_KEY) ||
    safeLocalStorage.getItem(TOKEN_KEY);
  if (session && session.includes('.')) {
    try {
      const parts = session.split('.');
      if (parts[1]) {
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload?.csrfToken && typeof payload.csrfToken === 'string') {
          safeSessionStorage.setItem(CSRF_KEY, payload.csrfToken);
          safeLocalStorage.setItem(CSRF_KEY, payload.csrfToken);
          return payload.csrfToken;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function setStoredCsrf(token: string): void {
  safeSessionStorage.setItem(CSRF_KEY, token);
  safeLocalStorage.setItem(CSRF_KEY, token);
}

export function clearStoredCsrf(): void {
  safeSessionStorage.removeItem(CSRF_KEY);
  safeLocalStorage.removeItem(CSRF_KEY);
}

export const ADMIN_LAST_ACTIVITY_KEY = 'tg_admin_last_activity';
export const ADMIN_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const ADMIN_SESSION_EXPIRED_EVENT = 'orojackpot:admin-session-expired';
export const ADMIN_SESSION_IDLE_MESSAGE =
  'Session expired after 30 minutes of inactivity. Please sign in again.';

export function recordAdminActivity(timestamp = Date.now()): void {
  const val = String(timestamp);
  safeSessionStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, val);
  safeLocalStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, val);
}

export function getAdminLastActivity(): number | null {
  const raw =
    safeLocalStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) ||
    safeSessionStorage.getItem(ADMIN_LAST_ACTIVITY_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function clearAdminActivity(): void {
  safeSessionStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
  safeLocalStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
}

export function isAdminSessionIdleExpired(idleTimeoutMs = ADMIN_IDLE_TIMEOUT_MS): boolean {
  const lastActivity = getAdminLastActivity();
  if (lastActivity === null) return false;
  return Date.now() - lastActivity >= idleTimeoutMs;
}

export function dispatchAdminSessionExpired(message = ADMIN_SESSION_IDLE_MESSAGE): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ADMIN_SESSION_EXPIRED_EVENT, { detail: { message } }));
}

export function getStoredAdminSession(): string | null {
  // Support both session-scoped and persistent mobile storage to survive Android WebView pause/resume
  return safeSessionStorage.getItem(ADMIN_SESSION_KEY) || safeLocalStorage.getItem(ADMIN_SESSION_KEY);
}

export function setStoredAdminSession(token: string): void {
  safeSessionStorage.setItem(ADMIN_SESSION_KEY, token);
  recordAdminActivity();
  try {
    safeLocalStorage.setItem(ADMIN_SESSION_KEY, token);
    if (token && token.includes('.')) {
      const parts = token.split('.');
      if (parts[1]) {
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload?.csrfToken && typeof payload.csrfToken === 'string') {
          safeSessionStorage.setItem(CSRF_KEY, payload.csrfToken);
          safeLocalStorage.setItem(CSRF_KEY, payload.csrfToken);
        }
      }
    }
  } catch {
    // ignore
  }
}

export function clearStoredAdminSession(): void {
  safeSessionStorage.removeItem(ADMIN_SESSION_KEY);
  safeLocalStorage.removeItem(ADMIN_SESSION_KEY);
  clearAdminActivity();
}

export class ApiError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL) || '';

export function resolveUrl(endpoint: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    return endpoint;
  }
  const cleanBase = API_BASE_URL.replace(/\/+$/, '');
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${cleanBase}${cleanEndpoint}`;
}

export const CUSTOMER_SESSION_EXPIRED_EVENT = 'orojackpot:customer-session-expired';

export function dispatchCustomerSessionExpired(message?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CUSTOMER_SESSION_EXPIRED_EVENT, { detail: { message } }));
}

type InternalRequestInit = RequestInit & { _retriedAuth?: boolean; timeoutMs?: number };

const inFlightTelegramAuthByInitData = new Map<
  string,
  Promise<{ ok: true; data: { token: string; user: CustomerUser } } | { ok: false; error: ApiError }>
>();

function isCustomerProtectedEndpoint(endpoint: string): boolean {
  const path = endpoint.split('?')[0] || '';
  return (
    path === '/me' ||
    path.startsWith('/me/') ||
    path === '/reservations' ||
    path.startsWith('/reservations/') ||
    /^\/lotteries\/[^/]+\/reservations$/.test(path) ||
    path.startsWith('/uploads/')
  );
}

async function exchangeTelegramInitDataOnce(
  initData: string,
): Promise<{ ok: true; data: { token: string; user: CustomerUser } } | { ok: false; error: ApiError }> {
  const existing = inFlightTelegramAuthByInitData.get(initData);
  if (existing) {
    return existing;
  }

  const pending = (async (): Promise<
    { ok: true; data: { token: string; user: CustomerUser } } | { ok: false; error: ApiError }
  > => {
    try {
      const res = await fetch(resolveUrl('/auth/telegram'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ initData }),
      });

      let body: any = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }

      if (!res.ok) {
        return {
          ok: false,
          error: new ApiError(
            res.status,
            body?.error?.code || `HTTP_${res.status}`,
            body?.error?.message || res.statusText || 'Telegram authentication failed',
            body?.error?.details,
          ),
        };
      }

      if (body?.token) {
        setStoredToken(body.token);
      }
      return {
        ok: true,
        data: body as { token: string; user: CustomerUser },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network authentication error';
      return {
        ok: false,
        error: new ApiError(0, 'NETWORK_ERROR', msg),
      };
    } finally {
      inFlightTelegramAuthByInitData.delete(initData);
    }
  })();

  inFlightTelegramAuthByInitData.set(initData, pending);
  return pending;
}

export async function attemptTelegramTokenRenewal(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const initData = (window as unknown as { Telegram?: { WebApp?: { initData?: string } } }).Telegram
    ?.WebApp?.initData;
  if (!initData || typeof initData !== 'string' || !initData.trim()) {
    return null;
  }

  const result = await exchangeTelegramInitDataOnce(initData);
  if (result.ok && result.data?.token) {
    return result.data.token;
  }
  return null;
}

async function request<T>(endpoint: string, options: InternalRequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');

  const isAdminEndpoint = endpoint.startsWith('/admin') || endpoint.includes('/admin/');

  if (isAdminEndpoint) {
    const adminSession = getStoredAdminSession() || getStoredToken();
    if (adminSession) {
      headers.set('Authorization', `Bearer ${adminSession}`);
      headers.set('x-admin-session', adminSession);
    }
  } else {
    let token = getStoredToken();
    if (!token && isCustomerProtectedEndpoint(endpoint) && !options._retriedAuth) {
      token = await attemptTelegramTokenRenewal();
    }
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const csrf = getStoredCsrf();
  const method = (options.method || 'GET').toUpperCase();
  if (csrf && !headers.has('x-csrf-token') && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
    headers.set('x-csrf-token', csrf);
  }

  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const { _retriedAuth: _ignoredRetried, timeoutMs: customTimeoutMs, ...fetchInit } = options;
  const timeoutMs = typeof customTimeoutMs === 'number' ? customTimeoutMs : 25000;

  const targetUrl = resolveUrl(endpoint);
  const executeFetch = async (): Promise<Response> => {
    const canAbort = typeof AbortController !== 'undefined' && !fetchInit.signal;
    const controller = canAbort ? new AbortController() : null;
    const timeoutId =
      controller && timeoutMs > 0
        ? setTimeout(() => {
          try {
            controller.abort(
              new Error('Request timed out. Please check your connection and try again.'),
            );
          } catch {
            controller.abort();
          }
        }, timeoutMs)
        : null;
    try {
      return await fetch(targetUrl, {
        credentials: 'include',
        ...fetchInit,
        ...(controller ? { signal: controller.signal } : {}),
        headers,
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  };

  let response: Response;
  try {
    response = await executeFetch();
  } catch (fetchErr: any) {
    const rawMsg = String(fetchErr?.message || '');
    const isAbortOrTimeout =
      fetchErr?.name === 'AbortError' ||
      fetchErr?.name === 'TimeoutError' ||
      rawMsg.toLowerCase().includes('signal is aborted');

    // Only auto-retry transient network failures for safe GET/HEAD or unreached network glitches (never duplicate timed-out POST mutations)
    const isSafeMethod = method === 'GET' || method === 'HEAD';
    const isTransientConnectionDrop =
      fetchErr instanceof TypeError ||
      rawMsg.includes('Failed to fetch') ||
      rawMsg.includes('NetworkError');

    if ((isTransientConnectionDrop || (isAbortOrTimeout && isSafeMethod)) && !fetchInit.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      response = await executeFetch();
    } else if (isAbortOrTimeout) {
      throw new Error('Request timed out. Please check your connection and try again.');
    } else {
      throw fetchErr;
    }
  }

  // Transparently recover expired Telegram JWTs on mobile WebView resume via single-flight renewal
  if (
    response.status === 401 &&
    !isAdminEndpoint &&
    endpoint !== '/auth/telegram' &&
    !options._retriedAuth
  ) {
    const renewedToken = await attemptTelegramTokenRenewal();
    if (renewedToken) {
      const retryHeaders = new Headers(headers);
      retryHeaders.set('Authorization', `Bearer ${renewedToken}`);
      return request<T>(endpoint, {
        ...options,
        _retriedAuth: true,
        headers: retryHeaders,
      });
    }
  }

  interface ErrorPayload {
    error?: {
      code?: string;
      message?: string;
      details?: unknown;
    };
  }

  let data: (T & ErrorPayload) | null = null;
  try {
    data = (await response.json()) as T & ErrorPayload;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const code = data?.error?.code || `HTTP_${response.status}`;
    let message = data?.error?.message || response.statusText || 'Request failed';
    if (
      response.status === 401 &&
      isAdminEndpoint &&
      !endpoint.startsWith('/admin/auth/login') &&
      !endpoint.startsWith('/admin/auth/totp') &&
      !endpoint.startsWith('/admin/auth/logout')
    ) {
      clearStoredAdminSession();
      clearStoredCsrf();
      dispatchAdminSessionExpired(data?.error?.message || ADMIN_SESSION_IDLE_MESSAGE);
    } else if (
      response.status === 401 &&
      !isAdminEndpoint &&
      endpoint !== '/auth/telegram'
    ) {
      clearStoredToken();
      dispatchCustomerSessionExpired(data?.error?.message);
    }
    if (data?.error?.details && typeof data.error.details === 'object') {
      const fieldErrors: string[] = [];
      for (const [key, val] of Object.entries(data.error.details as Record<string, any>)) {
        if (key !== '_errors' && val?._errors?.length) {
          fieldErrors.push(`${key}: ${val._errors.join(', ')}`);
        }
      }
      if (fieldErrors.length > 0) {
        message = `${message} (${fieldErrors.join(' • ')})`;
      }
    }
    throw new ApiError(response.status, code, message, data?.error?.details);
  }

  return data as T;
}



interface CacheEntry<T> {
  data: T;
  timestamp: number;
}
const memoryCache = new Map<string, CacheEntry<any>>();
const inFlightRequests = new Map<string, Promise<any>>();

export function getCached<T>(key: string, maxAgeMs: number): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > maxAgeMs) {
    return null;
  }
  return entry.data as T;
}

/**
 * Synchronously peeks at cached data (up to 10 minutes stale) for 0ms component hydration
 * so tab switches never flash a loading spinner when data is already available.
 */
export function peekCached<T>(key: string, maxStaleMs = 10 * 60 * 1000): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > maxStaleMs) {
    return null;
  }
  return entry.data as T;
}

export function setCached<T>(key: string, data: T): void {
  memoryCache.set(key, { data, timestamp: Date.now() });
}

let externalQueryCacheClearer: ((keyPrefix?: string) => void) | null = null;

export function registerQueryCacheClearer(fn: (keyPrefix?: string) => void): void {
  externalQueryCacheClearer = fn;
}

export function clearClientCache(
  keyPrefix?: string,
  options?: { memoryOnly?: boolean },
): void {
  if (!keyPrefix) {
    memoryCache.clear();
    inFlightRequests.clear();
  } else {
    for (const key of memoryCache.keys()) {
      if (key.startsWith(keyPrefix)) {
        memoryCache.delete(key);
      }
    }
    for (const key of inFlightRequests.keys()) {
      if (key.startsWith(keyPrefix)) {
        inFlightRequests.delete(key);
      }
    }
  }

  if (!options?.memoryOnly && externalQueryCacheClearer) {
    externalQueryCacheClearer(keyPrefix);
  }
}

async function dedupedCachedFetch<T>(
  cacheKey: string,
  ttlMs: number,
  forceRefresh: boolean | undefined,
  fetcher: () => Promise<T>,
): Promise<T> {
  if (!forceRefresh) {
    const cached = getCached<T>(cacheKey, ttlMs);
    if (cached !== null) return cached;

    const existing = inFlightRequests.get(cacheKey);
    if (existing) return existing as Promise<T>;
  }

  const promise = fetcher()
    .then((data) => {
      setCached(cacheKey, data);
      return data;
    })
    .finally(() => {
      if (inFlightRequests.get(cacheKey) === promise) {
        inFlightRequests.delete(cacheKey);
      }
    });

  inFlightRequests.set(cacheKey, promise);
  return promise;
}

export const api = {
  // Public App Configuration (Dynamic bot username from Bot Token via getMe, channel & support from Superadmin settings)
  async getPublicConfig(): Promise<{
    botUsername: string;
    telegramChannelId?: string;
    customerSupportTelegram?: string;
    appTitle?: string;
  }> {
    try {
      const res = await request<{
        botUsername: string;
        telegramChannelId?: string;
        customerSupportTelegram?: string;
        appTitle?: string;
      }>('/public-config');
      return res;
    } catch {
      return { botUsername: 'OrojackpotBot', customerSupportTelegram: '@OrojackpotBot' };
    }
  },

  // 0. Customer profile
  async getMe(): Promise<CustomerUser> {
    const res = await request<CustomerUser | { user: CustomerUser }>('/me');
    if ('user' in res && (res as { user: CustomerUser }).user) {
      return (res as { user: CustomerUser }).user;
    }
    return res as CustomerUser;
  },

  // 1. Auth via Telegram InitData (deduplicated single-flight with auto-renewal)
  async authWithTelegram(initData: string): Promise<{ token: string; user: CustomerUser }> {
    const result = await exchangeTelegramInitDataOnce(initData);
    if (!result.ok) {
      throw result.error;
    }
    if (result.data?.token) {
      setStoredToken(result.data.token);
    }
    return result.data;
  },

  // 2. Open Campaigns (Accelerated with 20s in-memory SWR + in-flight dedup)
  async getOpenCampaigns(options?: { forceRefresh?: boolean }): Promise<CampaignSummary[]> {
    return dedupedCachedFetch('open_campaigns', 20000, options?.forceRefresh, () =>
      request<CampaignSummary[]>('/lotteries'),
    );
  },

  // 3. Campaign Detail
  async getCampaign(id: string): Promise<CampaignSummary> {
    return request<CampaignSummary>(`/lotteries/${id}`);
  },

  // 4. Numbers Summary (deduplicated + cached cleanly)
  async getNumbersSummary(
    lotteryId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<NumbersSummaryResponse> {
    return dedupedCachedFetch(
      `numbers_summary_${lotteryId}`,
      10000,
      options?.forceRefresh,
      () => request<NumbersSummaryResponse>(`/lotteries/${lotteryId}/numbers-summary`),
    );
  },

  // 5. Create Hold Reservation
  async createReservation(
    lotteryId: string,
    numbers: number[],
    idempotencyKey?: string,
  ): Promise<ReservationDetails> {
    const key = idempotencyKey || `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const res = await request<ReservationDetails>(`/lotteries/${lotteryId}/reservations`, {
      method: 'POST',
      body: JSON.stringify({
        numbers,
        idempotencyKey: key,
      }),
    });
    clearClientCache('open_campaigns');
    return res;
  },

  // 6. Get Reservation details
  async getReservation(id: string): Promise<ReservationDetails> {
    return request<ReservationDetails>(`/reservations/${id}`);
  },

  // 7. Cancel Reservation
  async cancelReservation(id: string): Promise<{ success: boolean; status: string }> {
    const res = await request<{ success: boolean; status: string }>(`/reservations/${id}/cancel`, {
      method: 'POST',
    });
    clearClientCache('open_campaigns');
    return res;
  },

  // 8. Storage: get presigned upload URL
  async getPresignedUploadUrl(
    filename: string,
    contentType: string,
  ): Promise<{ uploadUrl: string; storageKey: string; maxSizeBytes: number }> {
    return request<{ uploadUrl: string; storageKey: string; maxSizeBytes: number }>(
      '/uploads/presign',
      {
        method: 'POST',
        body: JSON.stringify({ filename, contentType }),
      },
    );
  },

  // 9. Upload File directly to presigned storage endpoint
  async uploadFileToPresignedUrl(
    uploadUrl: string,
    file: File | Blob,
    contentType: string,
  ): Promise<{ storageKey: string; fileSizeBytes: number; sha256: string }> {
    const targetUrl = resolveUrl(uploadUrl);
    const response = await fetch(targetUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
      },
      body: file,
    });

    if (!response.ok) {
      let errData: { error?: { code?: string; message?: string } } | null = null;
      try {
        errData = (await response.json()) as { error?: { code?: string; message?: string } };
      } catch {
        errData = null;
      }
      throw new ApiError(
        response.status,
        errData?.error?.code || 'UPLOAD_FAILED',
        errData?.error?.message || 'File upload failed',
      );
    }

    try {
      return (await response.json()) as { storageKey: string; fileSizeBytes: number; sha256: string };
    } catch {
      return { storageKey: '', fileSizeBytes: file.size, sha256: '' };
    }
  },

  // 10. Submit Payment Proof
  async submitPayment(
    reservationId: string,
    payload: {
      storageKey: string;
      originalFilename: string;
      mimeType: string;
      fileSizeBytes: number;
      fileSha256: string;
      claimedAmountMinor?: number;
      paymentReference?: string;
    },
  ): Promise<{ submissionId: string; status: string }> {
    const res = await request<{ submissionId: string; status: string }>(
      `/reservations/${reservationId}/payment-submissions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    clearClientCache('open_campaigns');
    return res;
  },

  // 11. Customer History (Supports pagination with limit & offset)
  async getMyConfirmedTickets(params?: {
    limit?: number;
    offset?: number;
    status?: string;
  }): Promise<ReservationDetails[]> {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    if (params?.status) query.set('status', params.status);
    const qs = query.toString() ? `?${query.toString()}` : '';
    return request<ReservationDetails[]>(`/me/tickets${qs}`);
  },

  async getMyReservations(params?: {
    limit?: number;
    offset?: number;
  }): Promise<ReservationDetails[]> {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString() ? `?${query.toString()}` : '';
    return request<ReservationDetails[]>(`/me/reservations${qs}`);
  },

  // 11b. Enterprise Session Continuity: Active Ticket Hold Recovery
  async getActiveHold(options?: {
    forceRefresh?: boolean;
  }): Promise<{ activeHold: ReservationDetails | null }> {
    return dedupedCachedFetch('active_hold', 10000, options?.forceRefresh, () =>
      request<{ activeHold: ReservationDetails | null }>('/me/active-hold'),
    );
  },

  // 12. Admin Authentication
  async adminLogin(
    email: string,
    password: string,
  ): Promise<{ sessionToken?: string; csrfToken: string; user: AdminUser; tempToken?: string }> {
    const res = await request<{ sessionToken?: string; csrfToken: string; user: AdminUser; tempToken?: string }>(
      '/admin/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      },
    );
    if (res.csrfToken) {
      setStoredCsrf(res.csrfToken);
    }
    if (res.sessionToken) {
      setStoredAdminSession(res.sessionToken);
    }
    return res;
  },

  async adminVerifyTotp(
    tempToken: string,
    code: string,
  ): Promise<{ sessionToken?: string; csrfToken: string; user: AdminUser }> {
    const res = await request<{ sessionToken?: string; csrfToken: string; user: AdminUser }>('/admin/auth/totp', {
      method: 'POST',
      body: JSON.stringify({ tempToken, code }),
    });
    if (res.csrfToken) {
      setStoredCsrf(res.csrfToken);
    }
    if (res.sessionToken) {
      setStoredAdminSession(res.sessionToken);
    }
    return res;
  },

  async adminLogout(): Promise<{ success: boolean }> {
    try {
      const res = await request<{ success: boolean }>('/admin/auth/logout', { method: 'POST' });
      return res;
    } finally {
      clearStoredAdminSession();
      clearStoredCsrf();
    }
  },

  async getAdminMe(): Promise<{ admin: AdminUser }> {
    return request<{ admin: AdminUser }>('/admin/me');
  },

  async adminChangePassword(
    newPassword: string,
    currentPassword?: string,
    options?: { revokeOtherSessions?: boolean },
  ): Promise<{
    success: boolean;
    message: string;
    passwordUpdatedAt?: string | null;
    sessionToken?: string;
    csrfToken?: string;
    sessionsRevoked?: boolean;
  }> {
    const res = await request<{
      success: boolean;
      message: string;
      passwordUpdatedAt?: string | null;
      sessionToken?: string;
      csrfToken?: string;
      sessionsRevoked?: boolean;
    }>('/admin/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        newPassword,
        currentPassword,
        ...(options?.revokeOtherSessions !== undefined
          ? { revokeOtherSessions: options.revokeOtherSessions }
          : {}),
      }),
    });
    if (res.csrfToken) {
      setStoredCsrf(res.csrfToken);
    }
    if (res.sessionToken) {
      setStoredAdminSession(res.sessionToken);
    }
    return res;
  },

  // 13. Admin Overview KPIs (Accelerated with in-memory SWR + in-flight dedup for 0ms transitions)
  async getAdminOverview(options?: { forceRefresh?: boolean }): Promise<AdminOverview> {
    return dedupedCachedFetch('admin_overview', 60000, options?.forceRefresh, () =>
      request<AdminOverview>('/admin/overview'),
    );
  },

  // 14. Admin Campaigns (Accelerated with in-memory SWR + in-flight dedup for 0ms transitions)
  async getAdminLotteries(status?: string, options?: { forceRefresh?: boolean }): Promise<AdminLottery[]> {
    const query = status && status !== 'ALL' ? `?status=${status}` : '';
    const cacheKey = `admin_lotteries_${status || 'ALL'}`;
    return dedupedCachedFetch(cacheKey, 60000, options?.forceRefresh, () =>
      request<AdminLottery[]>(`/admin/lotteries${query}`),
    );
  },

  async createAdminLottery(payload: {
    slug: string;
    title: string;
    description?: string;
    prizeDescription: string;
    ticketPriceMinor: number;
    numberStart: number;
    numberEnd: number;
    holdMinutes?: number;
    startsAt?: string;
    endsAt?: string;
    paymentInstructions?: string;
    imageUrl?: string | null;
  }): Promise<AdminLottery> {
    const res = await request<AdminLottery>('/admin/lotteries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async updateAdminLottery(
    id: string,
    payload: {
      title?: string;
      description?: string;
      prizeDescription?: string;
      ticketPriceMinor?: number;
      holdMinutes?: number;
      startsAt?: string;
      endsAt?: string;
      paymentInstructions?: string;
      imageUrl?: string | null;
    },
  ): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async postCampaignImageFormData(
    fileOrBlob: File | Blob,
    filename: string,
    campaignId?: string,
  ): Promise<{ success: boolean; url: string; storagePath?: string }> {
    const adminSession = getStoredAdminSession();
    const token = getStoredToken();
    const activeSession = adminSession || token;
    const csrf = getStoredCsrf();

    const queryParams = new URLSearchParams();
    if (filename) queryParams.set('filename', filename);
    if (campaignId) queryParams.set('campaignId', campaignId);
    const queryStr = queryParams.toString() ? `?${queryParams.toString()}` : '';
    const targetUrl = resolveUrl(`/admin/lotteries/upload-image${queryStr}`);

    const formData = new FormData();
    formData.append('file', fileOrBlob, filename);

    // Do NOT set Content-Type manually so the browser generates the multipart boundary automatically.
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'x-filename': encodeURIComponent(filename),
    };
    if (activeSession) {
      headers['Authorization'] = `Bearer ${activeSession}`;
      headers['x-admin-session'] = activeSession;
    }
    if (csrf) {
      headers['x-csrf-token'] = csrf;
    }

    console.info('[ImageUpload] Sending FormData request to backend:', targetUrl);
    const response = await fetch(targetUrl, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });

    if (response.ok) {
      console.info('[ImageUpload] FormData backend upload succeeded');
      return (await response.json()) as { success: boolean; url: string; storagePath?: string };
    }

    const errText = await response.text().catch(() => '');
    throw new Error(`FormData relay (${response.status}): ${errText || response.statusText}`);
  },

  async uploadCampaignImageDirectFormData(
    file: File,
    filename?: string,
    campaignId?: string,
  ): Promise<{ success: boolean; url: string; storagePath?: string }> {
    const resolvedFilename = filename || file.name || 'campaign.jpg';
    return this.postCampaignImageFormData(file, resolvedFilename, campaignId);
  },

  async uploadCampaignImage(
    fileOrBlob: File | Blob | string,
    filename?: string,
    campaignId?: string,
  ): Promise<{ success: boolean; url: string; storagePath?: string }> {
    // 1. If already an HTTP/HTTPS URL, return directly
    if (typeof fileOrBlob === 'string' && (fileOrBlob.startsWith('http://') || fileOrBlob.startsWith('https://'))) {
      return { success: true, url: fileOrBlob };
    }

    const resolvedFilename = filename || (fileOrBlob instanceof File ? fileOrBlob.name : 'campaign.jpg');
    const contentType =
      typeof fileOrBlob !== 'string'
        ? inferImageMimeType(resolvedFilename, fileOrBlob.type)
        : 'image/jpeg';

    // Handle string dataUrl directly
    if (typeof fileOrBlob === 'string' && fileOrBlob.startsWith('data:')) {
      console.info('[ImageUpload] Uploading pre-encoded dataUrl to backend relay:', {
        filename: resolvedFilename,
        contentType,
      });
      return request<{ success: boolean; url: string; storagePath?: string }>(
        '/admin/lotteries/upload-image',
        {
          method: 'POST',
          body: JSON.stringify({
            dataUrl: fileOrBlob,
            filename: resolvedFilename,
            campaignId,
          }),
        },
      );
    }

    if (!(fileOrBlob instanceof Blob)) {
      throw new Error('Invalid image input: expected File, Blob, or URL');
    }

    // Buffer into detached in-memory Blob/File BEFORE any async network request (prevents NotReadableError)
    const inMemoryBuffer = await readBlobBytesImmediately(fileOrBlob);
    if (!inMemoryBuffer || inMemoryBuffer.byteLength === 0) {
      throw new Error('Image buffer is empty (0 bytes) [DEVICE_FILE_READ_ERROR]');
    }
    const inMemoryBlob = new Blob([inMemoryBuffer], { type: contentType });
    const uploadFile = createUploadFile(inMemoryBlob, resolvedFilename, contentType);

    console.info('[ImageUpload] Ready for upload:', {
      filename: resolvedFilename,
      sizeBytes: inMemoryBlob.size,
      mimeType: contentType,
      isFileInstance: typeof File !== 'undefined' && uploadFile instanceof File,
    });

    // 2. TIER 1: Direct Presigned PUT to Supabase Storage Bucket 'campaign-images'
    let tier1Error: string | null = null;
    try {
      const presignRes = await request<{
        success: boolean;
        uploadUrl: string;
        publicUrl: string;
        storedFileName: string;
        bucket: string;
      }>('/admin/lotteries/presign-upload', {
        method: 'POST',
        body: JSON.stringify({
          filename: resolvedFilename,
          contentType,
          campaignId,
        }),
      });

      if (presignRes?.uploadUrl && presignRes?.publicUrl) {
        const directUploadRes = await fetch(presignRes.uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
          },
          body: uploadFile,
        });

        if (directUploadRes.ok) {
          console.info('[ImageUpload] Tier 1 Supabase direct upload succeeded:', presignRes.storedFileName);
          return {
            success: true,
            url: presignRes.publicUrl,
            storagePath: presignRes.storedFileName,
          };
        }

        const putErr = await directUploadRes.text().catch(() => '');
        tier1Error = `Supabase PUT (${directUploadRes.status}): ${putErr || directUploadRes.statusText}`;
        console.warn('[ImageUpload] Tier 1 direct Supabase upload failed, falling back to FormData relay:', tier1Error);
      }
    } catch (presignErr: any) {
      tier1Error = `Presign request failed: ${presignErr?.message || presignErr}`;
      console.warn('[ImageUpload] Tier 1 presign/PUT error, falling back to FormData relay:', presignErr);
    }

    // 3. TIER 2: Standard FormData multipart upload to Backend Relay (/admin/lotteries/upload-image)
    let tier2Error: string | null = null;
    try {
      return await this.postCampaignImageFormData(uploadFile, resolvedFilename, campaignId);
    } catch (formErr: any) {
      tier2Error = formErr?.message || String(formErr);
      console.warn('[ImageUpload] Tier 2 FormData relay failed, trying JSON dataUrl fallback:', tier2Error);
    }

    // 4. TIER 3: JSON dataUrl Fallback reading strictly from the already-buffered in-memory Blob
    let tier3Error: string | null = null;
    let dataUrl: string | null = null;
    try {
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error || new Error('Failed to encode buffered Blob as data URL'));
        reader.readAsDataURL(inMemoryBlob);
      });
    } catch (readErr: any) {
      tier3Error = `DataURL encode: ${readErr?.message || readErr}`;
    }

    if (dataUrl) {
      try {
        console.info('[ImageUpload] Sending Tier 3 JSON dataUrl request to backend');
        return await request<{ success: boolean; url: string; storagePath?: string }>(
          '/admin/lotteries/upload-image',
          {
            method: 'POST',
            body: JSON.stringify({
              dataUrl,
              filename: resolvedFilename,
              campaignId,
            }),
          },
        );
      } catch (reqErr: any) {
        tier3Error = reqErr?.message || String(reqErr);
      }
    }

    const detailMsg = [tier1Error, tier2Error, tier3Error].filter(Boolean).join(' | ');
    console.error('[ImageUpload] All upload tiers failed:', detailMsg);
    throw new Error(detailMsg || 'Upload failed across all strategies. Please check your admin session.');
  },

  async deleteCampaignImage(urlOrPath: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>('/admin/lotteries/image', {
      method: 'DELETE',
      body: JSON.stringify({ url: urlOrPath }),
    });
  },

  async publishLottery(id: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/publish`, { method: 'POST' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async pauseLottery(id: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/pause`, { method: 'POST' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async resumeLottery(id: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/resume`, { method: 'POST' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async closeLottery(id: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/close`, { method: 'POST' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async cancelLottery(id: string, reason?: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || 'Cancelled by admin' }),
    });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async archiveLottery(id: string): Promise<AdminLottery> {
    const res = await request<AdminLottery>(`/admin/lotteries/${id}/archive`, { method: 'POST' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async deleteLottery(id: string): Promise<{ success: boolean; message: string }> {
    const res = await request<{ success: boolean; message: string }>(`/admin/lotteries/${id}`, { method: 'DELETE' });
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    return res;
  },

  async syncLotteryToChannel(
    id: string,
  ): Promise<{
    ok: boolean;
    message: string;
    channelConfigured?: boolean;
    started?: boolean;
    background?: boolean;
    isPosting?: boolean;
    sentChunks?: number;
    totalChunks?: number;
    alreadyPosting?: boolean;
    rateLimited?: boolean;
    cooldownSeconds?: number;
    messagesSent?: number;
  }> {
    return request<{
      ok: boolean;
      message: string;
      channelConfigured?: boolean;
      started?: boolean;
      background?: boolean;
      isPosting?: boolean;
      sentChunks?: number;
      totalChunks?: number;
      alreadyPosting?: boolean;
      rateLimited?: boolean;
      cooldownSeconds?: number;
      messagesSent?: number;
    }>(`/admin/lotteries/${id}/sync-channel`, { method: 'POST', timeoutMs: 45_000 });
  },

  async getChannelSyncStatuses(): Promise<{ active: Record<string, ChannelSyncJobStatus> }> {
    try {
      const res = await request<{ active?: Record<string, ChannelSyncJobStatus> }>(
        '/admin/channel-sync-status',
        { timeoutMs: 10_000 },
      );
      return { active: res?.active || {} };
    } catch {
      return { active: {} };
    }
  },

  async completeManualDraw(
    lotteryId: string,
    payload: {
      winningNumber: number;
      prizeLabel?: string;
      winnerName?: string;
      winnerPhone?: string;
      winners?: Array<{ ticketNumber: number; winnerName: string; winnerPhone?: string; prizeLabel?: string }>;
      drawVideoUrl?: string;
      drawLiveUrl?: string;
    },
  ): Promise<{
    success: boolean;
    lottery: AdminLottery;
    draw: any;
    channelBroadcast?: { announced: boolean; target?: string; error?: string };
  }> {
    const res = await request<{
      success: boolean;
      lottery: AdminLottery;
      draw: any;
      channelBroadcast?: { announced: boolean; target?: string; error?: string };
    }>(
      `/admin/lotteries/${lotteryId}/manual-draw`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    try {
      localStorage.removeItem('tg_lottery_cached_campaigns_v1');
    } catch {
      // ignore storage quota/privacy errors
    }
    return res;
  },

  async updateLotteryWinners(
    lotteryId: string,
    payload: {
      winningNumber?: number;
      prizeLabel?: string;
      winnerName?: string;
      winnerPhone?: string;
      winners?: Array<{ ticketNumber: number; winnerName: string; winnerPhone?: string; prizeLabel?: string }>;
    },
  ): Promise<{
    success: boolean;
    lottery: AdminLottery;
    draw: any;
    channelBroadcast?: { announced: boolean; target?: string; error?: string };
  }> {
    const res = await request<{
      success: boolean;
      lottery: AdminLottery;
      draw: any;
      channelBroadcast?: { announced: boolean; target?: string; error?: string };
    }>(
      `/admin/lotteries/${lotteryId}/winners`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('open_campaigns');
    try {
      localStorage.removeItem('tg_lottery_cached_campaigns_v1');
    } catch {
      // ignore storage quota/privacy errors
    }
    return res;
  },

  async setLotteryLiveStream(
    lotteryId: string,
    drawLiveUrl: string,
  ): Promise<{ success: boolean; lottery: AdminLottery }> {
    const res = await request<{ success: boolean; lottery: AdminLottery }>(
      `/admin/lotteries/${lotteryId}/live-stream`,
      {
        method: 'POST',
        body: JSON.stringify({ drawLiveUrl }),
      },
    );
    clearClientCache('admin_lotteries');
    clearClientCache('open_campaigns');
    return res;
  },

  async uploadDrawVideo(
    lotteryId: string,
    videoFile: File,
  ): Promise<{ success: boolean; drawVideoUrl: string; videoPlaybackUrl: string; lottery: AdminLottery }> {
    const query = new URLSearchParams({ filename: videoFile.name });
    const endpoint = `/admin/lotteries/${lotteryId}/draw-video?${query.toString()}`;
    const url = resolveUrl(endpoint);
    const headers: Record<string, string> = {
      'Content-Type': videoFile.type || 'video/mp4',
      'x-filename': encodeURIComponent(videoFile.name),
    };
    const adminToken = localStorage.getItem('tg_admin_token') || sessionStorage.getItem('tg_admin_token');
    if (adminToken) {
      headers['Authorization'] = `Bearer ${adminToken}`;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: videoFile,
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error?.message || `Video upload failed with status ${res.status}`);
    }

    return res.json();
  },

  getDrawVideoPlaybackUrl(lotteryId: string): string {
    return resolveUrl(`/lotteries/${lotteryId}/draw-video`);
  },

  // 15. Number Inventory (Cached + deduplicated for instant switching)
  async getLotteryInventory(
    lotteryId: string,
    status?: string,
    search?: number,
    options?: { forceRefresh?: boolean },
  ): Promise<NumberInventoryItem[]> {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search !== undefined && !isNaN(search)) params.set('search', search.toString());
    params.set('limit', '10000');
    const query = params.toString() ? `?${params.toString()}` : '';
    const cacheKey = `admin_inventory_${lotteryId}_${status || 'ALL'}_${search !== undefined && !isNaN(search) ? search : ''}`;
    return dedupedCachedFetch(cacheKey, 30000, options?.forceRefresh, () =>
      request<NumberInventoryItem[]>(`/admin/lotteries/${lotteryId}/inventory${query}`),
    );
  },

  async manualReserveNumber(
    lotteryId: string,
    payload: {
      numberValue: number;
      customerIdentifier?: string;
      customerName?: string;
      customerPhone?: string;
      notes?: string;
    },
  ): Promise<{
    success: boolean;
    lotteryNumberId: string;
    numberValue: number;
    status: string;
    reservationReference: string;
    customer: {
      id: string;
      username: string | null;
      telegramUserId: string;
      firstName: string | null;
      phone?: string | null;
    };
  }> {
    const res = await request<{
      success: boolean;
      lotteryNumberId: string;
      numberValue: number;
      status: string;
      reservationReference: string;
      customer: {
        id: string;
        username: string | null;
        telegramUserId: string;
        firstName: string | null;
        phone?: string | null;
      };
    }>(`/admin/lotteries/${lotteryId}/manual-reserve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    clearClientCache(`admin_inventory_${lotteryId}`);
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('admin_submissions');
    clearClientCache('open_campaigns');
    try {
      localStorage.removeItem('tg_lottery_cached_campaigns_v1');
    } catch {
      // ignore storage quota/privacy errors
    }
    return res;
  },

  async manualReleaseNumber(
    lotteryId: string,
    numberValue: number,
  ): Promise<{ success: boolean; numberValue: number; status: string }> {
    const res = await request<{ success: boolean; numberValue: number; status: string }>(
      `/admin/lotteries/${lotteryId}/release-number`,
      {
        method: 'POST',
        body: JSON.stringify({ numberValue }),
      },
    );
    clearClientCache(`admin_inventory_${lotteryId}`);
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    clearClientCache('admin_submissions');
    clearClientCache('open_campaigns');
    try {
      localStorage.removeItem('tg_lottery_cached_campaigns_v1');
    } catch {
      // ignore storage quota/privacy errors
    }
    return res;
  },

  async exportApprovedMembers(lotteryId: string): Promise<ApprovedMembersExportPayload> {
    const res = await request<ApprovedMembersExportPayload>(`/admin/lotteries/${lotteryId}/export-approved`);
    return {
      ...res,
      downloadPath: res.downloadPath ? resolveUrl(res.downloadPath) : undefined,
    };
  },

  async sendApprovedExportToTelegram(
    lotteryId: string,
    telegramChatId?: string | number,
  ): Promise<{ sent: boolean; filename: string; totalApproved: number; reason?: string }> {
    return request<{ sent: boolean; filename: string; totalApproved: number; reason?: string }>(
      `/admin/lotteries/${lotteryId}/export-approved-telegram`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(telegramChatId ? { telegramChatId: String(telegramChatId) } : {}),
        }),
      },
    );
  },

  // 16. Payment Review (Accelerated with in-memory SWR + in-flight dedup for 0ms transitions)
  async getAdminSubmissions(
    status?: string,
    reservationId?: string,
    limit?: number,
    page?: number,
    options?: { forceRefresh?: boolean },
  ): Promise<PaymentSubmissionReviewItem[]> {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (reservationId) params.set('reservationId', reservationId);
    if (limit) params.set('limit', String(limit));
    if (page) params.set('page', String(page));
    const query = params.toString() ? `?${params.toString()}` : '';
    const cacheKey = `admin_submissions_${query}`;
    return dedupedCachedFetch(cacheKey, 60000, options?.forceRefresh, () =>
      request<PaymentSubmissionReviewItem[]>(`/admin/payment-submissions${query}`),
    );
  },

  async getAdminSubmissionEvidenceUrl(
    submissionId: string,
  ): Promise<{ downloadUrl: string; expiresAt?: string; expiresInSeconds?: number; mimeType: string }> {
    const res = await request<{ downloadUrl: string; expiresAt?: string; expiresInSeconds?: number; mimeType: string }>(
      `/admin/payment-submissions/${submissionId}/evidence-url`,
    );
    return {
      ...res,
      downloadUrl: resolveUrl(res.downloadUrl),
    };
  },

  async approvePaymentSubmission(
    submissionId: string,
    comparedWithBankRecord: boolean,
    note?: string,
  ): Promise<{ success: boolean; status: string }> {
    const res = await request<{ success: boolean; status: string }>(
      `/admin/payment-submissions/${submissionId}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ comparedWithBankRecord, note }),
      },
    );
    clearClientCache('admin_submissions');
    clearClientCache('admin_inventory');
    clearClientCache('admin_overview');
    return res;
  },

  async rejectPaymentSubmission(
    submissionId: string,
    reason: string,
    comparedWithBankRecord: boolean,
  ): Promise<{ success: boolean; status: string }> {
    const res = await request<{ success: boolean; status: string }>(
      `/admin/payment-submissions/${submissionId}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ reason, comparedWithBankRecord }),
      },
    );
    clearClientCache('admin_submissions');
    clearClientCache('admin_inventory');
    clearClientCache('admin_overview');
    return res;
  },

  async purgeCampaignPayments(
    lotteryId: string,
    mode: 'ALL' | 'PENDING_ONLY' = 'ALL',
  ): Promise<PurgeCampaignResult> {
    const res = await request<PurgeCampaignResult>('/admin/payment-submissions/purge-campaign', {
      method: 'POST',
      body: JSON.stringify({ lotteryId, mode }),
    });
    clearClientCache('admin_submissions');
    clearClientCache(`admin_inventory_${lotteryId}`);
    clearClientCache('admin_lotteries');
    clearClientCache('admin_overview');
    return res;
  },

  // 17. Reservations & Search
  async getAdminReservations(
    status?: string,
    search?: string,
  ): Promise<AdminReservationItem[]> {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    const query = params.toString() ? `?${params.toString()}` : '';
    return request<AdminReservationItem[]>(`/admin/reservations${query}`);
  },

  // 18. Customers (Accelerated with in-memory SWR cache for 0ms transitions)
  async getAdminCustomers(
    params?:
      | {
        search?: string;
        status?: string;
        sortBy?: string;
        sortOrder?: string;
        limit?: number;
      }
      | string,
    options?: { forceRefresh?: boolean },
  ): Promise<AdminCustomerItem[]> {
    let query = '';
    if (typeof params === 'string') {
      query = params ? `?search=${encodeURIComponent(params)}` : '';
    } else if (params) {
      const searchParams = new URLSearchParams();
      if (params?.search) searchParams.set('search', params.search);
      if (params?.status && params.status !== 'ALL') searchParams.set('status', params.status);
      if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
      if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);
      if (params?.limit) searchParams.set('limit', params.limit.toString());
      query = searchParams.toString() ? `?${searchParams.toString()}` : '';
    }
    const cacheKey = `admin_customers_${query}`;
    return dedupedCachedFetch(cacheKey, 60000, options?.forceRefresh, () =>
      request<AdminCustomerItem[]>(`/admin/customers${query}`),
    );
  },

  async getCustomerDetail(id: string): Promise<CustomerDetail> {
    return request<CustomerDetail>(`/admin/customers/${id}`);
  },

  async toggleBlockCustomer(
    id: string,
    isBlocked: boolean,
    reason?: string,
  ): Promise<{ success: boolean; isBlocked: boolean; customerId: string; message: string }> {
    const res = await request<{ success: boolean; isBlocked: boolean; customerId: string; message: string }>(
      `/admin/customers/${id}/toggle-block`,
      {
        method: 'POST',
        body: JSON.stringify({ isBlocked, reason }),
      },
    );
    clearClientCache('admin_customers');
    clearClientCache('admin_overview');
    return res;
  },

  // 19. Outbox & Failed Events
  async getFailedOutbox(limit = 50, offset = 0): Promise<{ events: FailedOutboxItem[]; total: number }> {
    const res = await request<{ events?: FailedOutboxItem[]; items?: FailedOutboxItem[]; total?: number }>(
      `/admin/outbox/failed?limit=${limit}&offset=${offset}`,
    );
    const eventsList = Array.isArray(res?.events)
      ? res.events
      : Array.isArray(res?.items)
        ? res.items
        : [];
    return {
      events: eventsList,
      total: typeof res?.total === 'number' ? res.total : eventsList.length,
    };
  },

  async retryFailedOutbox(id: string): Promise<{ success: boolean; event: FailedOutboxItem }> {
    return request<{ success: boolean; event: FailedOutboxItem }>(`/admin/outbox/${id}/retry`, {
      method: 'POST',
    });
  },

  // 20. Audit Trail
  async getAuditLogs(
    entityOrParams?:
      | {
        entityType?: string;
        action?: string;
        actorUserId?: string;
        search?: string;
        category?: string;
        timeframe?: string;
        limit?: number;
      }
      | string,
    legacyAction?: string,
    legacyLimit = 50,
  ): Promise<AuditLogItem[]> {
    const params = new URLSearchParams();
    if (typeof entityOrParams === 'object' && entityOrParams !== null) {
      if (entityOrParams.entityType) params.set('entityType', entityOrParams.entityType);
      if (entityOrParams.action) params.set('action', entityOrParams.action);
      if (entityOrParams.actorUserId) params.set('actorUserId', entityOrParams.actorUserId);
      if (entityOrParams.search) params.set('search', entityOrParams.search);
      if (entityOrParams.category && entityOrParams.category !== 'ALL') {
        params.set('category', entityOrParams.category);
      }
      if (entityOrParams.timeframe) {
        params.set('timeframe', entityOrParams.timeframe);
      }
      params.set('limit', (entityOrParams.limit || 100).toString());
    } else {
      if (entityOrParams) params.set('entityType', entityOrParams);
      if (legacyAction) params.set('action', legacyAction);
      params.set('limit', legacyLimit.toString());
    }
    return request<AuditLogItem[]>(`/admin/audit-logs?${params.toString()}`);
  },

  async purgeExpiredAuditLogs(): Promise<{
    success: boolean;
    purgedCount: number;
    retentionDays: number;
    cutoffDate: string;
    activeCount: number;
    message: string;
  }> {
    return request('/admin/audit-logs/purge-expired', {
      method: 'POST',
    });
  },

  // 21. Administrative Users & Settings (Accelerated with in-memory SWR + in-flight dedup for 0ms transitions)
  async getAdminUsers(options?: { forceRefresh?: boolean }): Promise<AdminTeamMember[]> {
    return dedupedCachedFetch('admin_users', 60000, options?.forceRefresh, () =>
      request<AdminTeamMember[]>('/admin/users'),
    );
  },

  async createAdminUser(payload: {
    telegramUserId?: string;
    telegramIdentifier?: string;
    email: string;
    password: string;
    role?: 'ADMIN' | 'SUPERADMIN';
    firstName: string;
    lastName: string;
    username?: string;
  }): Promise<{
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    telegramUserId?: string;
    username?: string;
    role: string;
    totpSecret: string;
    mustChangePassword?: boolean;
  }> {
    const res = await request<{
      id: string;
      email: string;
      firstName?: string;
      lastName?: string;
      telegramUserId?: string;
      username?: string;
      role: string;
      totpSecret: string;
      mustChangePassword?: boolean;
    }>('/admin/users', {
      method: 'POST',
      body: JSON.stringify({ ...payload, role: payload.role || 'ADMIN' }),
    });
    clearClientCache('admin_users');
    return res;
  },

  async deactivateAdminUser(userId: string): Promise<{ success: boolean; message: string; isDeactivated: boolean; heldRole: string }> {
    const res = await request<{ success: boolean; message: string; isDeactivated: boolean; heldRole: string }>(`/admin/users/${userId}/deactivate`, {
      method: 'POST',
    });
    clearClientCache('admin_users');
    return res;
  },

  async resumeAdminUser(userId: string): Promise<{ success: boolean; message: string; isDeactivated: boolean; role: string }> {
    const res = await request<{ success: boolean; message: string; isDeactivated: boolean; role: string }>(`/admin/users/${userId}/resume`, {
      method: 'POST',
    });
    clearClientCache('admin_users');
    return res;
  },

  async deleteAdminUser(userId: string): Promise<{ success: boolean; message: string }> {
    const res = await request<{ success: boolean; message: string }>(`/admin/users/${userId}`, {
      method: 'DELETE',
    });
    clearClientCache('admin_users');
    return res;
  },

  async unlockAdminUser(userId: string): Promise<{ success: boolean; message: string }> {
    const res = await request<{ success: boolean; message: string }>(`/admin/users/${userId}/reset-lockout`, {
      method: 'POST',
    });
    clearClientCache('admin_users');
    return res;
  },

  async resetAdminUserPassword(userId: string, password: string): Promise<{ success: boolean; message: string }> {
    const res = await request<{ success: boolean; message: string }>(`/admin/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    clearClientCache('admin_users');
    return res;
  },

  async getAdminSettings(options?: { forceRefresh?: boolean }): Promise<PlatformSettings> {
    return dedupedCachedFetch('admin_settings', 60000, options?.forceRefresh, () =>
      request<PlatformSettings>('/admin/settings'),
    );
  },

  async updateAdminSettings(
    payload: Partial<PlatformSettings> & { explicitChannelUpdate?: boolean },
  ): Promise<PlatformSettings> {
    const res = await request<PlatformSettings>('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    clearClientCache('admin_settings');
    return res;
  },

  async testTelegramChannel(channelId?: string): Promise<TestChannelResult> {
    return request<TestChannelResult>('/admin/settings/test-telegram-channel', {
      method: 'POST',
      body: JSON.stringify({ channelId }),
    });
  },

  async getModerationDiagnostics(sync = false): Promise<ModerationDiagnosticsResult> {
    const query = sync ? '?sync=true' : '';
    return request<ModerationDiagnosticsResult>(`/admin/settings/moderation-diagnostics${query}`);
  },

  // 22. Provably Fair Draws & Announcements
  async prepareDrawCommitment(
    lotteryId: string,
    prizeLabel: string,
    drawOrder = 1,
    publicEntropy?: string,
  ): Promise<DrawCommitmentItem> {
    const res = await request<{ data: DrawCommitmentItem }>(
      `/admin/lotteries/${lotteryId}/draw-commit`,
      {
        method: 'POST',
        body: JSON.stringify({ prizeLabel, drawOrder, publicEntropy }),
      },
    );
    return res.data;
  },

  async executeCommittedDraw(
    commitmentId: string,
    publicEntropy?: string,
  ): Promise<AdminDrawItem> {
    const res = await request<{ data: AdminDrawItem }>(
      `/admin/commitments/${commitmentId}/execute`,
      {
        method: 'POST',
        body: JSON.stringify({ publicEntropy }),
      },
    );
    return res.data;
  },

  async getDrawCommitments(lotteryId: string): Promise<DrawCommitmentItem[]> {
    const res = await request<{ data: DrawCommitmentItem[] }>(
      `/admin/lotteries/${lotteryId}/commitments`,
    );
    return res.data;
  },

  async executeLotteryDraw(
    lotteryId: string,
    prizeLabel: string,
    publicEntropy?: string,
  ): Promise<AdminDrawItem> {
    const res = await request<{ data: AdminDrawItem }>(`/admin/lotteries/${lotteryId}/draw`, {
      method: 'POST',
      body: JSON.stringify({ prizeLabel, publicEntropy }),
    });
    return res.data;
  },

  async getLotteryDraws(lotteryId: string): Promise<AdminDrawItem[]> {
    const res = await request<{ data: AdminDrawItem[] }>(`/admin/lotteries/${lotteryId}/draws`);
    return res.data;
  },

  async getPublicLotteryDraws(lotteryId: string): Promise<AdminDrawItem[]> {
    return request<AdminDrawItem[]>(`/lotteries/${lotteryId}/draws`);
  },

  async getDrawVerificationData(drawId: string): Promise<DrawVerificationData> {
    const res = await request<{ data: DrawVerificationData }>(`/draws/${drawId}/verify`);
    return res.data;
  },

  async getPublicDrawSnapshot(drawId: string): Promise<any> {
    const res = await request<{ data: any }>(`/draws/${drawId}/snapshot`);
    return res.data;
  },

  async announceDraw(drawId: string): Promise<{ success: boolean; message: string }> {
    const res = await request<{ data: { success: boolean; message: string } }>(
      `/admin/draws/${drawId}/announce`,
      { method: 'POST' },
    );
    return res.data;
  },

  // 23. Refunds Queue
  async getRefunds(
    status?: string,
    lotteryId?: string,
    limit = 50,
    offset = 0,
  ): Promise<{ refunds: AdminRefundItem[]; total: number }> {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (lotteryId) params.set('lotteryId', lotteryId);
    params.set('limit', limit.toString());
    params.set('offset', offset.toString());
    const res = await request<{ data: AdminRefundItem[]; total: number }>(
      `/admin/refunds?${params.toString()}`,
    );
    return { refunds: res.data, total: res.total };
  },

  async markRefundPaid(
    refundId: string,
    note?: string,
  ): Promise<{ id: string; status: string; amountMinor: string; note: string | null }> {
    const res = await request<{
      data: { id: string; status: string; amountMinor: string; note: string | null };
    }>(`/admin/refunds/${refundId}/mark-paid`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    return res.data;
  },
};
