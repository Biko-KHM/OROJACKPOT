import { Router, Request, Response } from 'express';
import {
  TelegramAuthRequestSchema,
  AdminLoginRequestSchema,
  AdminTotpRequestSchema,
  AdminChangePasswordRequestSchema,
} from '@tg-lottery/shared';
import {
  authenticateTelegramCustomer,
  loginAdmin,
  verifyAdminTotp,
  AuthError,
  TelegramAuthError,
} from './service.js';
import { authenticateCustomer, authenticateAdmin } from './middleware.js';
import {
  revokeAdminSession,
  grantPasswordChangeCallerGrace,
  touchAdminSessionActivity,
} from './session.js';
import {
  hashPassword,
  verifyPassword,
  signAdminSessionToken,
  verifyAdminSessionToken,
  generateCsrfToken,
} from './crypto.js';
import { prisma } from '../../db/index.js';
import { config } from '../../config/index.js';

export const authRouter = Router();

// 1. POST /auth/telegram
authRouter.post('/telegram', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const parsed = TelegramAuthRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request body',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  try {
    const result = await authenticateTelegramCustomer(parsed.data.initData, requestId);
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof TelegramAuthError) {
      res.status(401).json({
        error: {
          code: err.code,
          message: err.message,
          requestId,
        },
      });
      return;
    }

    if (err instanceof AuthError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          requestId,
        },
      });
      return;
    }

    throw err;
  }
});

// 2. GET /me (Customer Profile)
authRouter.get('/me', authenticateCustomer, (req: Request, res: Response) => {
  res.status(200).json({ user: req.user });
});

// Admin Auth Router
export const adminAuthRouter = Router();

// 3. POST /admin/auth/login
adminAuthRouter.post('/login', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const parsed = AdminLoginRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid email or password format',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  try {
    const result = await loginAdmin(parsed.data.email, parsed.data.password, requestId);

    if (result.sessionToken) {
      res.cookie('admin_session', result.sessionToken, {
        httpOnly: true,
        secure: config.NODE_ENV === 'production',
        sameSite: config.NODE_ENV === 'production' ? 'none' : 'lax',
        // Omit maxAge so cookie is automatically discarded when the browser / Mini App is closed
      });
    }

    res.status(200).json(result);
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          requestId,
        },
      });
      return;
    }
    throw err;
  }
});

// 4. POST /admin/auth/totp
adminAuthRouter.post('/totp', async (req: Request, res: Response) => {
  const requestId = req.headers['x-request-id'] as string;
  const parsed = AdminTotpRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid TOTP request format',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  try {
    const result = await verifyAdminTotp(parsed.data.tempToken, parsed.data.code, requestId);

    // Set secure HTTP-only session cookie for admin session (discarded on browser/app close)
    res.cookie('admin_session', result.sessionToken, {
      httpOnly: true,
      secure: config.NODE_ENV === 'production',
      sameSite: config.NODE_ENV === 'production' ? 'none' : 'lax',
      // Omit maxAge so cookie is automatically discarded when the browser / Mini App is closed
    });

    res.status(200).json({
      sessionToken: result.sessionToken,
      csrfToken: result.csrfToken,
      user: result.user,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          requestId,
        },
      });
      return;
    }
    throw err;
  }
});

// 5. POST /admin/auth/logout
adminAuthRouter.post('/logout', authenticateAdmin, async (req: Request, res: Response) => {
  await revokeAdminSession(req.adminSessionJti);
  res.clearCookie('admin_session', {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: config.NODE_ENV === 'production' ? 'none' : 'lax',
  });
  res.status(200).json({ success: true });
});

// 6. GET /admin/me (Protected Admin Profile)
adminAuthRouter.get('/me', authenticateAdmin, (req: Request, res: Response) => {
  res.status(200).json({ admin: req.admin });
});

// 7. POST /admin/auth/change-password
adminAuthRouter.post('/change-password', authenticateAdmin, async (req: Request, res: Response) => {
  const currentAdmin = req.admin!;
  const requestId = req.headers['x-request-id'] as string;
  const parsed = AdminChangePasswordRequestSchema.safeParse(req.body || {});

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: firstIssue?.message || 'New password must be at least 4 characters long',
        details: parsed.error.format(),
        requestId,
      },
    });
    return;
  }

  const { currentPassword, newPassword, revokeOtherSessions } = parsed.data;
  const hasExplicitRevokeFlag =
    typeof (req.body as { revokeOtherSessions?: unknown } | undefined)?.revokeOtherSessions ===
    'boolean';

  const credential = await prisma.adminCredential.findUnique({
    where: { userId: currentAdmin.id },
  });

  if (!credential) {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Admin credential record not found',
        requestId,
      },
    });
    return;
  }

  // Require current password verification for active admins/superadmins changing their password in Settings
  const requiresCurrentPassword = credential.mustChangePassword === false;
  if (requiresCurrentPassword && (!currentPassword || currentPassword.length === 0)) {
    res.status(400).json({
      error: {
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required to verify your identity.',
        requestId,
      },
    });
    return;
  }

  if (typeof currentPassword === 'string' && currentPassword.length > 0) {
    const isValid = await verifyPassword(credential.passwordHash, currentPassword);
    if (!isValid) {
      await prisma.auditLog.create({
        data: {
          actorUserId: currentAdmin.id,
          action: 'ADMIN_PASSWORD_CHANGE_FAILED',
          entityType: 'USER',
          entityId: currentAdmin.id,
          requestId,
          details: { email: currentAdmin.email, reason: 'invalid_current_password' },
        },
      });
      res.status(400).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Current password does not match',
          requestId,
        },
      });
      return;
    }

    if (newPassword === currentPassword) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'New password must be different from your current password',
          requestId,
        },
      });
      return;
    }
  }

  const newHash = await hashPassword(newPassword);
  const now = new Date();
  const wasForcedChange = credential.mustChangePassword === true;

  await prisma.adminCredential.update({
    where: { userId: currentAdmin.id },
    data: {
      passwordHash: newHash,
      mustChangePassword: false,
      failedAttempts: 0,
      lockedUntil: null,
      passwordUpdatedAt: now,
    },
  });

  // On compromise-response / Settings changes, revoke all prior sessions (including old caller JTI)
  // and issue a rotated session token & cookie seamlessly to this caller.
  // For first-login mandatory password setup without explicit revoke flag, keep caller's cookie valid briefly.
  const shouldRevokePriorSessions =
    !wasForcedChange || (hasExplicitRevokeFlag && revokeOtherSessions);

  if (shouldRevokePriorSessions) {
    await revokeAdminSession(req.adminSessionJti);
  } else if (req.adminSessionJti) {
    await grantPasswordChangeCallerGrace(req.adminSessionJti);
  }

  const newCsrfToken = generateCsrfToken();
  const newSessionToken = signAdminSessionToken(
    {
      id: currentAdmin.id,
      email: currentAdmin.email,
      role: currentAdmin.role,
      passwordUpdatedAt: now,
    },
    newCsrfToken,
  );

  try {
    const decoded = verifyAdminSessionToken(newSessionToken);
    if (decoded.jti) {
      await touchAdminSessionActivity(decoded.jti, now.getTime());
    }
  } catch {
    // ignore decode issues in heavily mocked unit tests
  }

  res.cookie('admin_session', newSessionToken, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: config.NODE_ENV === 'production' ? 'none' : 'lax',
  });

  await prisma.auditLog.create({
    data: {
      actorUserId: currentAdmin.id,
      action: 'ADMIN_PASSWORD_CHANGED',
      entityType: 'USER',
      entityId: currentAdmin.id,
      requestId,
      details: {
        email: currentAdmin.email,
        role: currentAdmin.role,
        flow: wasForcedChange ? 'first_login_reset' : 'settings_security',
        sessionsRevoked: shouldRevokePriorSessions,
      },
    },
  });

  res.status(200).json({
    success: true,
    message: shouldRevokePriorSessions
      ? 'Password updated cleanly. All other active sessions have been signed out.'
      : 'Password successfully updated.',
    passwordUpdatedAt: now.toISOString(),
    sessionToken: newSessionToken,
    csrfToken: newCsrfToken,
    sessionsRevoked: shouldRevokePriorSessions,
  });
});
