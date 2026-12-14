import { prisma } from './index.js';
import { logger } from '../logger/index.js';

let ensurePromise: Promise<void> | null = null;

/**
 * Ensures additive security columns exist in PostgreSQL once per process,
 * even when an app or test suite runs against a database before manual `prisma db push`.
 */
export function ensureAdminCredentialSecurityColumns(): Promise<void> {
  if (ensurePromise) return ensurePromise;

  ensurePromise = (async () => {
    const rawExecutor = (
      prisma as { $executeRawUnsafe?: (query: string) => Promise<unknown> }
    ).$executeRawUnsafe;

    if (typeof rawExecutor !== 'function') {
      return;
    }

    try {
      await rawExecutor.call(
        prisma,
        'ALTER TABLE "admin_credentials" ADD COLUMN IF NOT EXISTS "password_updated_at" TIMESTAMPTZ;',
      );
    } catch (err) {
      logger.warn(
        { err },
        '[Startup] Could not verify admin_credentials.password_updated_at column',
      );
    }
  })();

  return ensurePromise;
}
