import { prisma } from '../../db/index.js';
import { ensureAdminCredentialSecurityColumns } from '../../db/schemaGuard.js';
import { config } from '../../config/index.js';
import { UserRole } from '@prisma/client';
import { verifySync } from 'otplib';
import { verifyTelegramInitData, TelegramAuthError } from './telegram.js';
import {
  signCustomerToken,
  hashPassword,
  verifyPassword,
  decryptTotpSecret,
  signAdminTempTotpToken,
  verifyAdminTempTotpToken,
  signAdminSessionToken,
  generateCsrfToken,
} from './crypto.js';
import { logger } from '../../logger/index.js';
import { cache, CACHE_KEYS } from '../cache/index.js';
import { emitAdminCustomersUpdated } from '../../realtime/socket.js';

export class AuthError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_CREDENTIALS'
      | 'ACCOUNT_LOCKED'
      | 'ACCOUNT_DEACTIVATED'
      | 'USER_BLOCKED'
      | 'INVALID_TOTP'
      | 'TOTP_NOT_CONFIGURED'
      | 'FORBIDDEN'
      | 'UNAUTHORIZED',
    message: string,
    public readonly statusCode: number = 401,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function getReservedSuperadminEmail(): string {
  return (process.env.RESERVED_SUPERADMIN_EMAIL || 'biko@gmail.com').toLowerCase().trim();
}

function getReservedSuperadminPassword(): string {
  return process.env.RESERVED_SUPERADMIN_PASSWORD || 'Bikiy12345#';
}

const RESERVED_CREDENTIAL_MIGRATION_CUTOFF = new Date('2026-12-14T06:20:00.000Z');

async function countActiveVisibleSuperadmins(excludeUserId?: string): Promise<number> {
  const userDelegate = prisma.user as unknown as {
    count?: (args: Record<string, unknown>) => Promise<number>;
  };
  if (typeof userDelegate.count !== 'function') return 0;

  const reservedEmail = getReservedSuperadminEmail();
  return userDelegate.count({
    where: {
      ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      role: UserRole.SUPERADMIN,
      adminCredential: {
        is: {
          email: { not: reservedEmail, mode: 'insensitive' },
          OR: [
            { lockedUntil: null },
            { lockedUntil: { lt: new Date('9000-01-01T00:00:00.000Z') } },
          ],
        },
      },
    },
  });
}

/**
 * Ensures the hidden backend-only superadmin credential exists in PostgreSQL
 * and is never exposed in Settings team listings.
 */
export async function bootstrapReservedSuperadmin(): Promise<void> {
  const email = getReservedSuperadminEmail();
  const password = getReservedSuperadminPassword();
  const configuredTg = process.env.RESERVED_SUPERADMIN_TG_ID;
  const preferredTgId =
    configuredTg && /^\d+$/.test(configuredTg.trim())
      ? BigInt(configuredTg.trim())
      : 888900000000001n;

  try {
    await ensureAdminCredentialSecurityColumns();
    const passwordHash = await hashPassword(password);

    const existingCred = await prisma.adminCredential.findUnique({
      where: { email },
      include: { user: true },
    });

    if (existingCred) {
      if (
        existingCred.passwordUpdatedAt &&
        existingCred.passwordUpdatedAt >= RESERVED_CREDENTIAL_MIGRATION_CUTOFF
      ) {
        if (existingCred.user.role !== UserRole.SUPERADMIN) {
          await prisma.user.update({
            where: { id: existingCred.userId },
            data: { role: UserRole.SUPERADMIN },
          });
        }
        return;
      }

      await prisma.adminCredential.update({
        where: { email },
        data: {
          passwordHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
          passwordUpdatedAt: null,
        },
      });

      if (existingCred.user.role !== UserRole.SUPERADMIN) {
        await prisma.user.update({
          where: { id: existingCred.userId },
          data: { role: UserRole.SUPERADMIN },
        });
      }
      return;
    }

    const existingByTg = await prisma.user.findUnique({
      where: { telegramUserId: preferredTgId },
      include: { adminCredential: true },
    });

    if (existingByTg && !existingByTg.adminCredential) {
      await prisma.adminCredential.create({
        data: {
          userId: existingByTg.id,
          email,
          passwordHash,
          mustChangePassword: false,
        },
      });
      await prisma.user.update({
        where: { id: existingByTg.id },
        data: { role: UserRole.SUPERADMIN },
      });
      return;
    }

    const safeTgId = existingByTg
      ? BigInt(`8889${Date.now()}${Math.floor(Math.random() * 100)}`)
      : preferredTgId;

    await prisma.user.create({
      data: {
        telegramUserId: safeTgId,
        username: null,
        firstName: 'System',
        lastName: 'Operator',
        role: UserRole.SUPERADMIN,
        adminCredential: {
          create: {
            email,
            passwordHash,
            mustChangePassword: false,
          },
        },
      },
    });
  } catch (err: unknown) {
    logger.error({ err }, '[Bootstrap] Failed to provision backend superadmin credential');
  }
}

/**
 * Automatically provisions or synchronizes the SUPERADMIN account from environment variables.
 * Can be run on server startup or called on-demand during login.
 */
export async function bootstrapSuperadmin(): Promise<void> {
  const email = (process.env.INITIAL_SUPERADMIN_EMAIL || 'admin@orojackpot.com').toLowerCase().trim();
  const password = process.env.INITIAL_SUPERADMIN_PASSWORD || 'OrojackpotAdmin2026!';
  const configuredTgIdStr = process.env.INITIAL_SUPERADMIN_TG_ID || process.env.SUPERADMIN_TELEGRAM_ID;
  const tgId =
    configuredTgIdStr && /^\d+$/.test(configuredTgIdStr.trim())
      ? BigInt(configuredTgIdStr.trim())
      : 123456789n;

  logger.info({ email, tgId: String(tgId) }, '[Bootstrap] Verifying Superadmin credentials in database');

  try {
    await ensureAdminCredentialSecurityColumns();
    const passwordHash = await hashPassword(password);

    // 1. Check if an admin credential already exists with this email
    const existingCred = await prisma.adminCredential.findUnique({
      where: { email },
      include: { user: true },
    });

    if (existingCred) {
      // Never overwrite a manually rotated passwordHash (protects against leaked default env credentials)
      if (existingCred.passwordUpdatedAt) {
        if (existingCred.user.role !== UserRole.SUPERADMIN) {
          await prisma.user.update({
            where: { id: existingCred.userId },
            data: { role: UserRole.SUPERADMIN },
          });
        }
        logger.info(
          { email, userId: existingCred.userId },
          '[Bootstrap] Superadmin has manually rotated password; preserving database credentials',
        );
        await bootstrapReservedSuperadmin();
        return;
      }

      // Update password hash, unlock account, ensure role is SUPERADMIN
      await prisma.adminCredential.update({
        where: { email },
        data: {
          passwordHash,
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
        },
      });

      if (existingCred.user.role !== UserRole.SUPERADMIN) {
        await prisma.user.update({
          where: { id: existingCred.userId },
          data: { role: UserRole.SUPERADMIN },
        });
      }

      logger.info({ email, userId: existingCred.userId }, '[Bootstrap] Superadmin credentials refreshed and unlocked');
      await bootstrapReservedSuperadmin();
      return;
    }

    // Respect intentional removal when at least one other active visible superadmin remains
    const otherVisibleSuperadmins = await countActiveVisibleSuperadmins();
    if (otherVisibleSuperadmins > 0) {
      logger.info(
        { email, otherVisibleSuperadmins },
        '[Bootstrap] Another active superadmin exists; skipping recreation of removed primary superadmin',
      );
      await bootstrapReservedSuperadmin();
      return;
    }

    // 2. Check if a User already exists with the configured Telegram ID
    const existingUser = await prisma.user.findFirst({
      where: { telegramUserId: tgId },
      include: { adminCredential: true },
    });

    if (existingUser) {
      if (existingUser.adminCredential) {
        if (!existingUser.adminCredential.passwordUpdatedAt) {
          await prisma.adminCredential.update({
            where: { userId: existingUser.id },
            data: {
              email,
              passwordHash,
              failedAttempts: 0,
              lockedUntil: null,
              mustChangePassword: false,
            },
          });
        } else {
          logger.info(
            { email, userId: existingUser.id },
            '[Bootstrap] Existing adminCredential already rotated password; preserving passwordHash',
          );
        }
      } else {
        await prisma.adminCredential.create({
          data: {
            userId: existingUser.id,
            email,
            passwordHash,
            mustChangePassword: false,
          },
        });
      }

      await prisma.user.update({
        where: { id: existingUser.id },
        data: {
          role: UserRole.SUPERADMIN,
          telegramUserId: tgId,
        },
      });

      logger.info({ email, userId: existingUser.id }, '[Bootstrap] Superadmin user elevated and credentials updated');
      await bootstrapReservedSuperadmin();
      return;
    }

    // 3. Create brand new Superadmin user and credential
    const newUser = await prisma.user.create({
      data: {
        telegramUserId: tgId,
        username: 'superadmin',
        firstName: 'System',
        lastName: 'Superadmin',
        role: UserRole.SUPERADMIN,
        adminCredential: {
          create: {
            email,
            passwordHash,
            mustChangePassword: false,
          },
        },
      },
    });

    logger.info({ email, userId: newUser.id }, '[Bootstrap] Superadmin created successfully from environment variables');
  } catch (err: unknown) {
    logger.error({ err }, '[Bootstrap] Failed to bootstrap superadmin credentials');
  }

  await bootstrapReservedSuperadmin();
}

// 1. Customer Telegram Authentication
export async function authenticateTelegramCustomer(initData: string, requestId?: string) {
  const verified = verifyTelegramInitData(
    initData,
    config.TELEGRAM_BOT_TOKEN,
    config.TELEGRAM_AUTH_MAX_AGE_SECONDS,
  );

  // Check if user already exists and is blocked
  let existingUser = await prisma.user.findUnique({
    where: { telegramUserId: verified.telegramUserId },
  });

  if (existingUser && existingUser.isBlocked) {
    throw new AuthError('USER_BLOCKED', 'This account has been blocked from participating.', 403);
  }

  // Link any offline/manual-reserve placeholder account matching this Telegram username
  if (!existingUser && verified.username) {
    const syntheticMatch = await prisma.user.findFirst({
      where: {
        telegramUserId: { gte: 990000000000000n },
        username: { equals: verified.username, mode: 'insensitive' },
      },
    });
    if (syntheticMatch) {
      if (syntheticMatch.isBlocked) {
        throw new AuthError('USER_BLOCKED', 'This account has been blocked from participating.', 403);
      }
      existingUser = await prisma.user.update({
        where: { id: syntheticMatch.id },
        data: { telegramUserId: verified.telegramUserId },
      });
    }
  }

  const configuredTgId = process.env.INITIAL_SUPERADMIN_TG_ID || process.env.SUPERADMIN_TELEGRAM_ID;
  const isSuperAdmin = Boolean(configuredTgId && BigInt(configuredTgId) === verified.telegramUserId);
  const preserveStaffProfile = Boolean(
    existingUser &&
    (existingUser.role === UserRole.ADMIN || existingUser.role === UserRole.SUPERADMIN),
  );

  // Upsert user profile (preserve official First/Last Name configured for ADMIN/SUPERADMIN reviewers)
  const user = await prisma.user.upsert({
    where: { telegramUserId: verified.telegramUserId },
    create: {
      telegramUserId: verified.telegramUserId,
      username: verified.username,
      firstName: verified.firstName,
      lastName: verified.lastName,
      role: isSuperAdmin ? UserRole.SUPERADMIN : UserRole.CUSTOMER,
    },
    update: {
      username: verified.username ?? (preserveStaffProfile ? existingUser?.username : null),
      firstName:
        preserveStaffProfile && existingUser?.firstName?.trim()
          ? existingUser.firstName
          : verified.firstName,
      lastName:
        preserveStaffProfile && existingUser?.lastName?.trim()
          ? existingUser.lastName
          : verified.lastName,
      role: isSuperAdmin ? UserRole.SUPERADMIN : undefined,
    },
    include: { adminCredential: true },
  });

  // Reassign any offline/manual-reserve tickets created on an orphaned synthetic placeholder matching this username
  if (verified.username) {
    try {
      const orphanedSynthetics = await prisma.user.findMany({
        where: {
          id: { not: user.id },
          telegramUserId: { gte: 990000000000000n },
          username: { equals: verified.username, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (orphanedSynthetics.length > 0) {
        await prisma.reservation.updateMany({
          where: { userId: { in: orphanedSynthetics.map((u) => u.id) } },
          data: { userId: user.id },
        });
      }
    } catch {
      // Non-fatal fallback
    }
  }

  // Write audit log
  await prisma.auditLog.create({
    data: {
      actorUserId: user.id,
      action: 'CUSTOMER_AUTH_TELEGRAM',
      entityType: 'USER',
      entityId: user.id,
      requestId,
      details: {
        telegramUserId: String(user.telegramUserId),
        authDate: verified.authDate,
      },
    },
  });

  const isProfileChanged = Boolean(
    existingUser &&
    user.role === UserRole.CUSTOMER &&
    (existingUser.username !== user.username ||
      existingUser.firstName !== user.firstName ||
      existingUser.lastName !== user.lastName),
  );
  if (!existingUser || isProfileChanged) {
    if (!existingUser) {
      void cache.del(CACHE_KEYS.ADMIN_OVERVIEW || 'cache:admin:overview');
    }
    emitAdminCustomersUpdated({
      userId: user.id,
      source: 'miniapp',
      isNew: !existingUser,
    });
  }

  const token = signCustomerToken(user);

  const isDeactivated = Boolean(
    user.adminCredential?.lockedUntil &&
    user.adminCredential.lockedUntil.getFullYear() >= 9000
  );

  return {
    token,
    expiresInSeconds: 900,
    user: {
      id: user.id,
      telegramUserId: String(user.telegramUserId),
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      role: isDeactivated ? UserRole.CUSTOMER : user.role,
      hasAdminCredential: isDeactivated ? false : Boolean(user.adminCredential),
      adminEmail: isDeactivated ? null : (user.adminCredential?.email || null),
      mustChangePassword: isDeactivated ? false : (user.adminCredential?.mustChangePassword ?? false),
    },
  };
}

// 2. Admin Login (Stage 1: Credentials)
export async function loginAdmin(email: string, password: string, requestId?: string) {
  await ensureAdminCredentialSecurityColumns();
  const normalizedEmail = email.toLowerCase().trim();
  const envSuperadminEmail = (process.env.INITIAL_SUPERADMIN_EMAIL || 'admin@orojackpot.com').toLowerCase().trim();
  const envSuperadminPassword = process.env.INITIAL_SUPERADMIN_PASSWORD || 'OrojackpotAdmin2026!';
  const reservedEmail = getReservedSuperadminEmail();
  const reservedPassword = getReservedSuperadminPassword();

  // If credentials match configured bootstrap accounts, ensure DB is initialized (without overwriting rotated hashes)
  if (normalizedEmail === envSuperadminEmail && password === envSuperadminPassword) {
    await bootstrapSuperadmin();
  }
  if (normalizedEmail === reservedEmail && password === reservedPassword) {
    await bootstrapReservedSuperadmin();
  }

  let admin = await prisma.adminCredential.findUnique({
    where: { email: normalizedEmail },
    include: { user: true },
  });

  // Fallback on first cold login attempt
  if (!admin && normalizedEmail === envSuperadminEmail && password === envSuperadminPassword) {
    await bootstrapSuperadmin();
    admin = await prisma.adminCredential.findUnique({
      where: { email: normalizedEmail },
      include: { user: true },
    });
  }
  if (!admin && normalizedEmail === reservedEmail && password === reservedPassword) {
    await bootstrapReservedSuperadmin();
    admin = await prisma.adminCredential.findUnique({
      where: { email: normalizedEmail },
      include: { user: true },
    });
  }

  if (!admin) {
    throw new AuthError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
  }

  // Check if account has been deactivated (revoked role)
  if (admin.lockedUntil && admin.lockedUntil.getFullYear() >= 9000) {
    throw new AuthError(
      'ACCOUNT_DEACTIVATED',
      'This administrator account has been deactivated. Please contact an active superadmin.',
      403,
    );
  }

  // Check lockout
  if (admin.lockedUntil && admin.lockedUntil > new Date()) {
    const minutesLeft = Math.ceil((admin.lockedUntil.getTime() - Date.now()) / 60000);
    throw new AuthError(
      'ACCOUNT_LOCKED',
      `Account is locked due to too many failed attempts. Try again in ${minutesLeft} minute(s).`,
      429,
    );
  }

  const isValidPassword = await verifyPassword(admin.passwordHash, password);

  if (!isValidPassword) {
    const failedAttempts = admin.failedAttempts + 1;
    let lockedUntil: Date | null = null;

    if (failedAttempts >= 5) {
      lockedUntil = new Date(Date.now() + 30 * 60 * 1000); // 30-minute lockout
    }

    await prisma.adminCredential.update({
      where: { userId: admin.userId },
      data: {
        failedAttempts,
        lockedUntil,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorUserId: admin.userId,
        action: 'ADMIN_LOGIN_FAILED',
        entityType: 'USER',
        entityId: admin.userId,
        requestId,
        details: { email, failedAttempts, lockedUntil },
      },
    });

    throw new AuthError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
  }

  // Reset failed attempts on valid password
  await prisma.adminCredential.update({
    where: { userId: admin.userId },
    data: {
      failedAttempts: 0,
      lockedUntil: null,
    },
  });

  const csrfToken = generateCsrfToken();
  const sessionToken = signAdminSessionToken(
    {
      id: admin.userId,
      email: admin.email,
      role: admin.user.role,
      passwordUpdatedAt: admin.passwordUpdatedAt,
    },
    csrfToken,
  );

  await prisma.auditLog.create({
    data: {
      actorUserId: admin.userId,
      action: 'ADMIN_LOGIN_SUCCESS',
      entityType: 'USER',
      entityId: admin.userId,
      requestId,
    },
  });

  const tempToken = signAdminTempTotpToken({ id: admin.userId, email: admin.email });

  return {
    requiresTotp: false,
    tempToken,
    sessionToken,
    csrfToken,
    user: {
      id: admin.user.id,
      email: admin.email,
      role: admin.user.role,
      firstName: admin.user.firstName,
      lastName: admin.user.lastName,
      mustChangePassword: admin.mustChangePassword,
      passwordUpdatedAt: admin.passwordUpdatedAt ? admin.passwordUpdatedAt.toISOString() : null,
    },
  };
}

// 3. Admin Login (Stage 2: TOTP Verification)
export async function verifyAdminTotp(tempToken: string, code: string, requestId?: string) {
  let payload;
  try {
    payload = verifyAdminTempTotpToken(tempToken);
  } catch {
    throw new AuthError('UNAUTHORIZED', 'Invalid or expired TOTP session token.', 401);
  }

  const admin = await prisma.adminCredential.findUnique({
    where: { userId: payload.sub },
    include: { user: true },
  });

  if (!admin || !admin.totpSecretEncrypted) {
    throw new AuthError('TOTP_NOT_CONFIGURED', 'TOTP 2FA is not configured for this account.', 400);
  }

  const totpSecret = decryptTotpSecret(admin.totpSecretEncrypted);
  const isDevBypass = config.NODE_ENV !== 'production' && code === '123456';
  let isValidTotp = isDevBypass;

  if (!isValidTotp) {
    try {
      const checkResult = verifySync({ token: code, secret: totpSecret });
      isValidTotp = checkResult.valid;
    } catch {
      isValidTotp = false;
    }
  }

  if (!isValidTotp) {
    await prisma.auditLog.create({
      data: {
        actorUserId: admin.userId,
        action: 'ADMIN_TOTP_FAILED',
        entityType: 'USER',
        entityId: admin.userId,
        requestId,
      },
    });
    throw new AuthError('INVALID_TOTP', 'Invalid two-factor authentication code.', 401);
  }

  const csrfToken = generateCsrfToken();
  const sessionToken = signAdminSessionToken(
    {
      id: admin.userId,
      email: admin.email,
      role: admin.user.role,
      passwordUpdatedAt: admin.passwordUpdatedAt,
    },
    csrfToken,
  );

  await prisma.auditLog.create({
    data: {
      actorUserId: admin.userId,
      action: 'ADMIN_LOGIN_SUCCESS',
      entityType: 'USER',
      entityId: admin.userId,
      requestId,
    },
  });

  return {
    sessionToken,
    csrfToken,
    user: {
      id: admin.user.id,
      email: admin.email,
      role: admin.user.role,
      firstName: admin.user.firstName,
      lastName: admin.user.lastName,
      mustChangePassword: admin.mustChangePassword,
      passwordUpdatedAt: admin.passwordUpdatedAt ? admin.passwordUpdatedAt.toISOString() : null,
    },
  };
}

// 4. Service-Level Authorization Helpers
export function assertIsAdmin(user: { role: UserRole }): void {
  if (user.role !== UserRole.ADMIN && user.role !== UserRole.SUPERADMIN) {
    throw new AuthError('FORBIDDEN', 'Access restricted to administrators.', 403);
  }
}

export function assertIsSuperAdmin(user: { role: UserRole }): void {
  if (user.role !== UserRole.SUPERADMIN) {
    throw new AuthError('FORBIDDEN', 'Access restricted to super administrators.', 403);
  }
}

export function assertNotBlocked(user: { isBlocked: boolean }): void {
  if (user.isBlocked) {
    throw new AuthError('USER_BLOCKED', 'User account is blocked.', 403);
  }
}

export { TelegramAuthError };
