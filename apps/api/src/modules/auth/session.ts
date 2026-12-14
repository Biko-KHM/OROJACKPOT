import { config } from '../../config/index.js';
import { cache } from '../cache/index.js';
import type { AdminSessionPayload } from './crypto.js';

const MAX_SESSION_TTL_SECONDS = 12 * 60 * 60;

export function getAdminIdleTimeoutMs(): number {
  return config.ADMIN_SESSION_IDLE_MINUTES * 60 * 1000;
}

export function getAdminIdleCacheKey(jti: string): string {
  return `admin_session:idle:${jti}`;
}

export function getAdminRevokedCacheKey(jti: string): string {
  return `admin_session:revoked:${jti}`;
}

export function getAdminPwdGraceKey(jti: string): string {
  return `admin_session:pwd_grace:${jti}`;
}

export async function grantPasswordChangeCallerGrace(jti?: string): Promise<void> {
  if (!jti) return;
  await cache.set(getAdminPwdGraceKey(jti), true, 15 * 60);
}

export async function hasPasswordChangeCallerGrace(jti?: string): Promise<boolean> {
  if (!jti) return false;
  return Boolean(await cache.get<boolean>(getAdminPwdGraceKey(jti)));
}

export async function touchAdminSessionActivity(jti: string, now = Date.now()): Promise<void> {
  const idleTimeoutSeconds = Math.max(60, Math.ceil(getAdminIdleTimeoutMs() / 1000));
  await cache.set(getAdminIdleCacheKey(jti), now, idleTimeoutSeconds);
}

export async function revokeAdminSession(jti?: string): Promise<void> {
  if (!jti) return;
  await cache.del(getAdminIdleCacheKey(jti));
  await cache.set(getAdminRevokedCacheKey(jti), true, MAX_SESSION_TTL_SECONDS);
}

export type AdminSessionValidationResult =
  | { ok: true }
  | { ok: false; code: 'SESSION_IDLE_EXPIRED' | 'SESSION_REVOKED'; message: string };

/**
 * Validates that an admin/superadmin session has not been logged out or idle
 * beyond the configured inactivity threshold (default 30 minutes).
 */
export async function validateAdminSessionActivity(
  payload: AdminSessionPayload,
  options?: { touch?: boolean; now?: number },
): Promise<AdminSessionValidationResult> {
  const now = options?.now ?? Date.now();
  const idleTimeoutMs = getAdminIdleTimeoutMs();
  const jti = payload.jti;

  if (jti) {
    const isRevoked = await cache.get<boolean>(getAdminRevokedCacheKey(jti));
    if (isRevoked) {
      return {
        ok: false,
        code: 'SESSION_REVOKED',
        message: 'Admin session has been logged out. Please sign in again.',
      };
    }

    const lastActiveMs = await cache.get<number>(getAdminIdleCacheKey(jti));
    if (typeof lastActiveMs === 'number') {
      if (now - lastActiveMs > idleTimeoutMs) {
        await cache.del(getAdminIdleCacheKey(jti));
        return {
          ok: false,
          code: 'SESSION_IDLE_EXPIRED',
          message: `Session expired after ${config.ADMIN_SESSION_IDLE_MINUTES} minutes of inactivity. Please sign in again.`,
        };
      }
    } else if (typeof payload.iat === 'number' && now - payload.iat * 1000 > idleTimeoutMs) {
      return {
        ok: false,
        code: 'SESSION_IDLE_EXPIRED',
        message: `Session expired after ${config.ADMIN_SESSION_IDLE_MINUTES} minutes of inactivity. Please sign in again.`,
      };
    }

    if (options?.touch !== false) {
      await touchAdminSessionActivity(jti, now);
    }
    return { ok: true };
  }

  // Fallback for tokens without jti: still enforce idle bound from issued-at when > idleTimeoutMs
  if (typeof payload.iat === 'number' && now - payload.iat * 1000 > idleTimeoutMs) {
    return {
      ok: false,
      code: 'SESSION_IDLE_EXPIRED',
      message: `Session expired after ${config.ADMIN_SESSION_IDLE_MINUTES} minutes of inactivity. Please sign in again.`,
    };
  }

  return { ok: true };
}
