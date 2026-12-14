import React, { useState, useEffect, useCallback } from 'react';
import {
  Settings,
  UserPlus,
  Shield,
  CheckCircle,
  AlertTriangle,
  Lock,
  Copy,
  Check,
  Loader2,
  X,
  Crown,
  ShieldCheck,
  Search,
  Calendar,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  UserX,
  Trash2,
  Unlock,
  Eye,
  EyeOff,
  Power,
  ShieldAlert,
  Link2Off,
  UserMinus,
  HelpCircle,
  MessageCircle,
  Megaphone,
  Activity,
} from 'lucide-react';
import { api, peekCached } from '../../api/client.js';
import { appQueryClient } from '../../lib/queryClient.js';
import { queryKeys } from '../../lib/queryKeys.js';
import {
  AdminUser,
  AdminTeamMember,
  PlatformSettings,
  TestChannelResult,
  ModerationDiagnosticsResult,
} from '../../types/index.js';
import { CustomLoader } from '../CustomLoader.js';
import { ConfirmDialog, ConfirmDialogTone } from '../ConfirmDialog.js';

interface SettingsViewProps {
  currentAdmin: AdminUser;
  onAdminUpdated?: (patch: Partial<AdminUser>) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ currentAdmin, onAdminUpdated }) => {
  const isSuperadmin = currentAdmin.role === 'SUPERADMIN';
  const cachedSettings = peekCached<PlatformSettings>('admin_settings');
  const cachedUsers = peekCached<AdminTeamMember[]>('admin_users');
  const hasCachedInitial = Boolean(cachedSettings && cachedUsers);

  const [settings, setSettings] = useState<PlatformSettings>(() => ({
    dualApprovalRequired: false,
    dualApprovalThresholdMinor: '1000000',
    reviewEscalationDelayMinutes: 120,
    maintenanceMode: false,
    customerSupportTelegram: '@orojackpotsupport',
    telegramChannelId: '',
    autoDeleteJoinLeave: true,
    autoDeleteLinks: true,
    ...(cachedSettings || {}),
  }));
  const [togglingModerationKey, setTogglingModerationKey] = useState<
    'autoDeleteJoinLeave' | 'autoDeleteLinks' | null
  >(null);

  const [isTestingChannel, setIsTestingChannel] = useState(false);
  const [channelTestResult, setChannelTestResult] = useState<TestChannelResult | null>(null);
  const [showWiringGuide, setShowWiringGuide] = useState(false);
  const [activeSection, setActiveSection] = useState<'channels' | 'moderation' | 'operators' | 'security'>('channels');

  // Account Password Change State (Available to both SUPERADMIN & ADMIN)
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showCurrentPasswordInput, setShowCurrentPasswordInput] = useState(false);
  const [showNewPasswordInput, setShowNewPasswordInput] = useState(false);
  const [showConfirmPasswordInput, setShowConfirmPasswordInput] = useState(false);
  const [isChangingOwnPassword, setIsChangingOwnPassword] = useState(false);
  const [passwordChangeError, setPasswordChangeError] = useState<string | null>(null);
  const [passwordChangeSuccess, setPasswordChangeSuccess] = useState<string | null>(null);
  const [lastPasswordUpdatedAt, setLastPasswordUpdatedAt] = useState<string | null>(
    currentAdmin.passwordUpdatedAt ?? null,
  );
  const [showModerationDiagnostics, setShowModerationDiagnostics] = useState(false);
  const [isLoadingDiagnostics, setIsLoadingDiagnostics] = useState(false);
  const [diagnosticsData, setDiagnosticsData] = useState<ModerationDiagnosticsResult | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [users, setUsers] = useState<AdminTeamMember[]>(() => cachedUsers ?? []);

  const [isLoading, setIsLoading] = useState(!hasCachedInitial);
  const [isDataLoaded, setIsDataLoaded] = useState(hasCachedInitial);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Search & Filter State for Admin Team Table
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'SUPERADMIN' | 'ADMIN' | 'LOCKED' | 'DEACTIVATED'>('ALL');
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [isProcessingAction, setIsProcessingAction] = useState<string | null>(null);

  // Reset Password Modal State
  const [selectedUserForResetPassword, setSelectedUserForResetPassword] = useState<AdminTeamMember | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [showResetPasswordEye, setShowResetPasswordEye] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{
    tone: ConfirmDialogTone;
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Reset pagination when searching or changing role filters
  useEffect(() => {
    setCurrentPage(1);
  }, [userSearch, roleFilter]);

  // Create User Modal State
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [createIdMode, setCreateIdMode] = useState<'ID' | 'USERNAME'>('ID');
  const [newTelegramId, setNewTelegramId] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showCreatePasswordEye, setShowCreatePasswordEye] = useState(false);
  const [newFirstName, setNewFirstName] = useState('');
  const [newLastName, setNewLastName] = useState('');
  const [newRole, setNewRole] = useState<'ADMIN' | 'SUPERADMIN'>('ADMIN');
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [createUserError, setCreateUserError] = useState<string | null>(null);

  const fetchData = useCallback(async (useCache = false) => {
    if (!useCache && !isDataLoaded) {
      setIsLoading(true);
    }
    setError(null);
    try {
      const [settingsData, usersData] = await Promise.all([
        api.getAdminSettings({ forceRefresh: !useCache }),
        api.getAdminUsers({ forceRefresh: !useCache }),
      ]);
      setSettings({
        autoDeleteJoinLeave: true,
        autoDeleteLinks: true,
        ...settingsData,
      });
      setUsers(usersData);
      setIsDataLoaded(true);
    } catch (err: unknown) {
      if (!isDataLoaded) {
        setError(err instanceof Error ? err.message : 'Failed to fetch settings and users');
      }
    } finally {
      setIsLoading(false);
    }
  }, [isDataLoaded]);

  useEffect(() => {
    void fetchData(true);
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperadmin || !isDataLoaded) return;

    setIsSavingSettings(true);
    setActionSuccess(null);
    try {
      const updated = await api.updateAdminSettings({
        customerSupportTelegram: settings.customerSupportTelegram,
        telegramChannelId: settings.telegramChannelId,
        explicitChannelUpdate: true,
        autoDeleteJoinLeave: settings.autoDeleteJoinLeave,
        autoDeleteLinks: settings.autoDeleteLinks,
        dualApprovalRequired: settings.dualApprovalRequired,
        dualApprovalThresholdMinor: settings.dualApprovalThresholdMinor,
        maintenanceMode: settings.maintenanceMode,
      });
      setSettings((prev) => ({ ...prev, ...updated }));
      appQueryClient.setQueryData<{
        botUsername?: string;
        telegramChannelId?: string;
        customerSupportTelegram?: string;
        appTitle?: string;
      }>(queryKeys.publicConfig(), (prev) => ({
        botUsername: prev?.botUsername || 'OrojackpotBot',
        ...prev,
        customerSupportTelegram: updated.customerSupportTelegram,
        telegramChannelId: updated.telegramChannelId,
      }));
      void appQueryClient.invalidateQueries({ queryKey: queryKeys.publicConfig() });
      setActionSuccess('System settings updated and audited successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleInstantModerationToggle = async (key: 'autoDeleteJoinLeave' | 'autoDeleteLinks') => {
    if (!isSuperadmin || togglingModerationKey) return;
    const currentVal = settings[key] !== false;
    const nextVal = !currentVal;
    const previousSettings = settings;

    // Optimistic immediate UI feedback
    setSettings({ ...settings, [key]: nextVal });
    setTogglingModerationKey(key);
    setActionSuccess(null);
    setError(null);

    try {
      const updated = await api.updateAdminSettings({ [key]: nextVal });
      setSettings((prev) => ({ ...prev, ...updated }));
      const label =
        key === 'autoDeleteLinks'
          ? 'Group Spam/Link Auto-Deletion'
          : 'Group Join/Leave Message Auto-Deletion';
      setActionSuccess(`${label} turned ${nextVal ? 'ON' : 'OFF'} — active immediately.`);
    } catch (err) {
      setSettings(previousSettings);
      setError(err instanceof Error ? err.message : 'Failed to update moderation setting');
    } finally {
      setTogglingModerationKey(null);
    }
  };

  const loadModerationDiagnostics = useCallback(async (sync = false) => {
    setIsLoadingDiagnostics(true);
    setDiagnosticsError(null);
    try {
      const data = await api.getModerationDiagnostics(sync);
      setDiagnosticsData(data);
    } catch (err) {
      setDiagnosticsError(err instanceof Error ? err.message : 'Failed to load diagnostics');
    } finally {
      setIsLoadingDiagnostics(false);
    }
  }, []);

  const handleToggleDiagnosticsPanel = () => {
    const next = !showModerationDiagnostics;
    setShowModerationDiagnostics(next);
    if (next && !diagnosticsData && !isLoadingDiagnostics) {
      void loadModerationDiagnostics(false);
    }
  };

  const handleTestChannel = async () => {
    const channelToTest = settings.telegramChannelId?.trim();
    if (!channelToTest) {
      setChannelTestResult({
        ok: false,
        error: 'Please enter a Telegram Channel Username (e.g. @MyChannel) or ID (-100...) before testing.',
      });
      return;
    }

    setIsTestingChannel(true);
    setChannelTestResult(null);
    try {
      const res = await api.testTelegramChannel(channelToTest);
      setChannelTestResult(res);
      if (res.ok) {
        const resolvedHandle = res.channelUsername ? `@${res.channelUsername}` : channelToTest;
        setSettings((prev) => ({ ...prev, telegramChannelId: resolvedHandle }));
        await api.getAdminSettings({ forceRefresh: true }).catch(() => {});
        setActionSuccess(
          `Telegram group/channel "${res.channelTitle || resolvedHandle}" verified & saved! Sync Channel & autoposting are active.`,
        );
      }
    } catch (err: unknown) {
      setChannelTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to test Telegram channel connection.',
      });
    } finally {
      setIsTestingChannel(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingUser) return;

    const identifier = newTelegramId.trim();
    const emailTrimmed = newEmail.trim();
    const trimmedFirstName = newFirstName.trim();
    const trimmedLastName = newLastName.trim();
    setCreateUserError(null);

    if (!identifier) {
      setCreateUserError(
        createIdMode === 'USERNAME'
          ? 'Please enter the operator\'s Telegram @username.'
          : 'Please enter the operator\'s Telegram User ID or @username.',
      );
      return;
    }

    const isNumericId = /^\d+$/.test(identifier);
    const cleanedUsername = identifier.replace(/^@+/, '');
    if (!isNumericId && !/^[a-zA-Z0-9_]{3,32}$/.test(cleanedUsername)) {
      setCreateUserError(
        'Enter either a numerical Telegram ID (e.g. 6488956493) or a valid Telegram @username (3-32 letters, numbers, or underscores).',
      );
      return;
    }

    if (!trimmedFirstName || !trimmedLastName) {
      setCreateUserError('Please enter both First Name and Last Name.');
      return;
    }

    if (!emailTrimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      setCreateUserError('Please enter a valid email address.');
      return;
    }

    if (!newPassword || newPassword.length < 8) {
      setCreateUserError('Temporary password must be at least 8 characters.');
      return;
    }

    setIsCreatingUser(true);
    try {
      const res = await api.createAdminUser({
        telegramIdentifier: identifier,
        ...(isNumericId ? { telegramUserId: identifier } : { username: cleanedUsername }),
        email: emailTrimmed,
        password: newPassword,
        role: newRole,
        firstName: trimmedFirstName,
        lastName: trimmedLastName,
      });

      const optimisticMember: AdminTeamMember = {
        id: res.id,
        role: (res.role === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN'),
        actualRole: res.role,
        isDeactivated: false,
        heldRole: null,
        telegramUserId: res.telegramUserId || (isNumericId ? identifier : null),
        username: res.username || (isNumericId ? emailTrimmed.split('@')[0] : cleanedUsername),
        firstName: res.firstName || trimmedFirstName,
        lastName: res.lastName || trimmedLastName,
        isBlocked: false,
        email: res.email,
        lockedUntil: null,
        failedAttempts: 0,
        mustChangePassword: true,
        createdAt: new Date().toISOString(),
      };

      setUsers((prev) => {
        const filtered = prev.filter((item) => item.id !== optimisticMember.id);
        return [...filtered, optimisticMember];
      });

      setIsCreateModalOpen(false);
      setActionSuccess(
        `${newRole === 'SUPERADMIN' ? 'Superadmin' : 'Staff'} account created for ${res.email} (${
          isNumericId ? `Telegram ID: ${res.telegramUserId || identifier}` : `Username: @${cleanedUsername}`
        }). The operator will be required to change their temporary password upon first login.`,
      );
      setNewTelegramId('');
      setNewEmail('');
      setNewPassword('');
      setNewFirstName('');
      setNewLastName('');
      setNewRole('ADMIN');
      setCreateIdMode('ID');
      setCreateUserError(null);
      setCurrentPage(1);
      setUserSearch('');
      setRoleFilter('ALL');

      // Sync authoritative directory silently in the background without blocking modal dismissal
      void api
        .getAdminUsers({ forceRefresh: true })
        .then((freshUsers) => {
          setUsers(freshUsers);
        })
        .catch(() => {
          // Optimistic member row already shown
        });
    } catch (err) {
      setCreateUserError(err instanceof Error ? err.message : 'Failed to create staff account');
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleDeactivate = (u: AdminTeamMember) => {
    const name = u.email || u.username || u.id;
    setConfirmModal({
      tone: 'amber',
      title: 'Revoke administrative access?',
      description: `Deactivate console access for ${name}? They will remain a regular user until resumed.`,
      confirmLabel: 'Revoke Access',
      onConfirm: async () => {
        setIsProcessingAction(u.id);
        setError(null);
        try {
          const res = await api.deactivateAdminUser(u.id);
          setConfirmModal(null);
          setActionSuccess(res.message);
          await fetchData();
        } catch (err) {
          setConfirmModal(null);
          setError(err instanceof Error ? err.message : 'Failed to deactivate admin account');
        } finally {
          setIsProcessingAction(null);
        }
      },
    });
  };

  const handleResume = async (u: AdminTeamMember) => {
    setIsProcessingAction(u.id);
    setError(null);
    try {
      const res = await api.resumeAdminUser(u.id);
      setActionSuccess(res.message);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resume admin account');
    } finally {
      setIsProcessingAction(null);
    }
  };

  const handleDelete = (u: AdminTeamMember) => {
    const name = u.email || u.username || u.id;
    setConfirmModal({
      tone: 'rose',
      title: 'Delete administrator account?',
      description: `Permanently delete ${name} from the database? This cannot be undone.`,
      confirmLabel: 'Delete Account',
      onConfirm: async () => {
        setIsProcessingAction(u.id);
        setError(null);
        try {
          const res = await api.deleteAdminUser(u.id);
          setConfirmModal(null);
          setActionSuccess(res.message);
          await fetchData();
        } catch (err) {
          setConfirmModal(null);
          setError(err instanceof Error ? err.message : 'Failed to delete admin account');
        } finally {
          setIsProcessingAction(null);
        }
      },
    });
  };

  const handleUnlock = async (u: AdminTeamMember) => {
    setIsProcessingAction(u.id);
    setError(null);
    try {
      const res = await api.unlockAdminUser(u.id);
      setActionSuccess(res.message);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock account');
    } finally {
      setIsProcessingAction(null);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUserForResetPassword || !resetPasswordValue) return;
    setIsResettingPassword(true);
    setError(null);
    try {
      const res = await api.resetAdminUserPassword(selectedUserForResetPassword.id, resetPasswordValue);
      setActionSuccess(res.message);
      setSelectedUserForResetPassword(null);
      setResetPasswordValue('');
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset password');
    } finally {
      setIsResettingPassword(false);
    }
  };

  const safeUsers = Array.isArray(users) ? users : [];
  const matchedCurrentMember = safeUsers.find((u) => u.id === currentAdmin.id);
  const effectivePasswordUpdatedAt =
    lastPasswordUpdatedAt ||
    matchedCurrentMember?.passwordUpdatedAt ||
    currentAdmin.passwordUpdatedAt ||
    null;

  const ownHasMinLength = newPasswordInput.length >= 4;
  const ownPasswordsMatch =
    newPasswordInput.length > 0 && newPasswordInput === confirmPasswordInput;
  const ownSameAsCurrent =
    currentPasswordInput.length > 0 && newPasswordInput === currentPasswordInput;
  const isOwnPasswordFormValid =
    currentPasswordInput.length > 0 &&
    ownHasMinLength &&
    ownPasswordsMatch &&
    !ownSameAsCurrent;

  const handleOwnPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isChangingOwnPassword) return;

    setPasswordChangeError(null);
    setPasswordChangeSuccess(null);

    if (!currentPasswordInput) {
      setPasswordChangeError('Please enter your current password.');
      return;
    }
    if (!ownHasMinLength) {
      setPasswordChangeError('New password must be at least 4 characters long.');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordChangeError('New password and confirmation do not match.');
      return;
    }
    if (newPasswordInput === currentPasswordInput) {
      setPasswordChangeError('New password must be different from your current password.');
      return;
    }

    setIsChangingOwnPassword(true);
    try {
      const res = await api.adminChangePassword(newPasswordInput, currentPasswordInput, {
        revokeOtherSessions: true,
      });
      const updatedIso = res.passwordUpdatedAt || new Date().toISOString();
      setLastPasswordUpdatedAt(updatedIso);
      onAdminUpdated?.({ passwordUpdatedAt: updatedIso, mustChangePassword: false });
      setCurrentPasswordInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      setShowCurrentPasswordInput(false);
      setShowNewPasswordInput(false);
      setShowConfirmPasswordInput(false);
      setPasswordChangeSuccess(
        res.message || 'Password updated. All other active sessions have been signed out.',
      );
      setActionSuccess(
        res.message || 'Account password updated cleanly and older sessions invalidated.',
      );
      void fetchData(false);
    } catch (err) {
      setPasswordChangeError(
        err instanceof Error ? err.message : 'Failed to update password',
      );
    } finally {
      setIsChangingOwnPassword(false);
    }
  };

  const filteredUsers = safeUsers.filter((u) => {
    const isLocked = Boolean(u.lockedUntil && new Date(u.lockedUntil) > new Date() && !u.isDeactivated);
    if (roleFilter === 'DEACTIVATED' && !u.isDeactivated) return false;
    if (roleFilter === 'SUPERADMIN' && (u.isDeactivated || u.role !== 'SUPERADMIN')) return false;
    if (roleFilter === 'ADMIN' && (u.isDeactivated || u.role !== 'ADMIN')) return false;
    if (roleFilter === 'LOCKED' && !isLocked) return false;

    if (!userSearch.trim()) return true;
    const q = userSearch.toLowerCase();
    const fullName = `${u.firstName || ''} ${u.lastName || ''}`.toLowerCase();
    const email = (u.email || '').toLowerCase();
    const username = (u.username || '').toLowerCase();
    const tgId = (u.telegramUserId || '').toLowerCase();
    return fullName.includes(q) || email.includes(q) || username.includes(q) || tgId.includes(q);
  });

  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedUsers = filteredUsers.slice(startIndex, startIndex + pageSize);

  const getUserRowMeta = (u: AdminTeamMember) => {
    const isCurrent = currentAdmin.email === u.email || currentAdmin.id === u.id;
    const isDeactivated = Boolean(u.isDeactivated);
    const isLocked = Boolean(u.lockedUntil && new Date(u.lockedUntil) > new Date() && !isDeactivated);
    const isRootSuperadmin = (u.email || '').toLowerCase() === 'admin@orojackpot.com';
    const initials = ((u.firstName?.[0] || '') + (u.lastName?.[0] || '')).toUpperCase() || (u.email ? u.email.substring(0, 2).toUpperCase() : 'OP');
    const displayName = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || 'System Operator';
    return { isCurrent, isDeactivated, isLocked, isRootSuperadmin, initials, displayName };
  };

  const renderUserActions = (u: AdminTeamMember, meta: ReturnType<typeof getUserRowMeta>) => {
    const { isCurrent, isDeactivated, isLocked, isRootSuperadmin } = meta;
    return (
      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
        {isSuperadmin && !isCurrent && !isRootSuperadmin && (
          isDeactivated ? (
            <button
              type="button"
              disabled={isProcessingAction === u.id}
              onClick={() => void handleResume(u)}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-bold text-[11px] inline-flex items-center gap-1 transition-all active:scale-95"
              title="Resume Administrator Role & Restore Console Access"
            >
              {isProcessingAction === u.id ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Power className="w-3 h-3 text-emerald-400" />
              )}
              <span>Resume</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isProcessingAction === u.id}
              onClick={() => void handleDeactivate(u)}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 font-bold text-[11px] inline-flex items-center gap-1 transition-all active:scale-95"
              title="Revoke Admin Role & Deactivate Console (User treated as normal customer)"
            >
              {isProcessingAction === u.id ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <UserX className="w-3 h-3 text-amber-400" />
              )}
              <span>Deactivate</span>
            </button>
          )
        )}

        {isSuperadmin && !isDeactivated && (isLocked || (u.failedAttempts && u.failedAttempts > 0)) && (
          <button
            type="button"
            disabled={isProcessingAction === u.id}
            onClick={() => void handleUnlock(u)}
            className="px-2 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-[11px] inline-flex items-center gap-1 transition-all active:scale-95"
            title="Reset Failed Attempts and Unlock Operator"
          >
            <Unlock className="w-3 h-3 text-rose-400" />
            <span>Unlock</span>
          </button>
        )}

        {isSuperadmin && (
          <button
            type="button"
            onClick={() => {
              setSelectedUserForResetPassword(u);
              setResetPasswordValue('');
            }}
            className="p-1.5 rounded-lg bg-[#131923] hover:bg-[#1a2230] text-[#94a3b8] hover:text-[#00d26a] border border-[#1a2230] transition-colors"
            title="Set New Temporary Password"
          >
            <KeyRound className="w-3.5 h-3.5" />
          </button>
        )}

        {isSuperadmin && !isCurrent && !isRootSuperadmin && (
          <button
            type="button"
            disabled={isProcessingAction === u.id}
            onClick={() => void handleDelete(u)}
            className="p-1.5 rounded-lg bg-[#131923] hover:bg-rose-500/20 text-[#94a3b8] hover:text-rose-400 border border-[#1a2230] transition-colors"
            title="Permanently Delete Admin Account from Database"
          >
            {isProcessingAction === u.id ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (u.email) {
              void navigator.clipboard.writeText(u.email);
              setCopiedEmail(u.email);
              setTimeout(() => setCopiedEmail(null), 2000);
            }
          }}
          className="p-1.5 rounded-lg bg-[#131923] hover:bg-[#1a2230] text-[#94a3b8] hover:text-white border border-[#1a2230] transition-colors"
          title="Copy Email"
        >
          {copiedEmail === u.email ? (
            <Check className="w-3.5 h-3.5 text-[#00d26a]" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    );
  };

  const renderRoleBadge = (u: AdminTeamMember, isDeactivated: boolean, compact = false) => {
    if (isDeactivated) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#2a1b0e] text-amber-400 border border-[#4a2e15]">
            <UserX className="w-3 h-3 text-amber-400" />
            <span>ROLE REVOKED</span>
          </span>
          {!compact && (
            <span className="block text-[10px] text-amber-400/80 font-mono">
              Held: {u.heldRole || u.role}
            </span>
          )}
        </div>
      );
    }
    if (u.role === 'SUPERADMIN') {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#261a0c] text-[#f59e0b] border border-[#422b13]">
            <Crown className="w-3 h-3 text-[#f59e0b]" />
            <span>SUPERADMIN</span>
          </span>
          {!compact && <span className="block text-[10px] text-[#64748b]">Full Root Access</span>}
        </div>
      );
    }
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#0c251b] text-[#00d26a] border border-[#123c2a]">
          <ShieldCheck className="w-3 h-3 text-[#00d26a]" />
          <span>ADMIN</span>
        </span>
        {!compact && <span className="block text-[10px] text-[#64748b]">Reviews &amp; Operations</span>}
      </div>
    );
  };

  const renderSecurityBadge = (u: AdminTeamMember, isDeactivated: boolean, isLocked: boolean, compact = false) => {
    if (isDeactivated) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1a1310] text-amber-300 border border-[#3b2315]">
            <Lock className="w-3 h-3 text-amber-400" />
            <span>Console Revoked</span>
          </span>
          {!compact && <span className="block text-[10px] text-[#64748b]">Treated as Normal User</span>}
        </div>
      );
    }
    if (isLocked) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-300 border border-rose-500/30">
            <Lock className="w-3 h-3 text-rose-400" />
            <span>Account Locked</span>
          </span>
          {!compact && <span className="block text-[10px] text-rose-400/80">Exceeded login attempts</span>}
        </div>
      );
    }
    if (u.mustChangePassword) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#261a0c] text-[#f59e0b] border border-[#422b13]">
            <KeyRound className="w-3 h-3 text-[#f59e0b]" />
            <span>Must Change Pwd</span>
          </span>
          {!compact && <span className="block text-[10px] text-[#f59e0b]/80">First Login Pending</span>}
        </div>
      );
    }
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#0c251b] text-[#00d26a] border border-[#123c2a]">
          <CheckCircle className="w-3 h-3 text-[#00d26a]" />
          <span>Active</span>
        </span>
        {!compact && <span className="block text-[10px] text-[#64748b]">Password Verified</span>}
      </div>
    );
  };

  const activeModerationCount =
    (settings.autoDeleteLinks !== false ? 1 : 0) +
    (settings.autoDeleteJoinLeave !== false ? 1 : 0);

  return (
    <div className="space-y-4">
      {/* Compact Top Header + Read-Only Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h2 className="text-lg sm:text-xl font-black text-white tracking-tight">Platform Settings &amp; Security</h2>
          <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5">
            Switch between Channels, Group Moderation, Operators, and Password Security
          </p>
        </div>
        {!isSuperadmin && (
          <div className="px-2.5 py-1 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-bold flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5" />
            <span>Role: ADMIN (Read-Only Settings)</span>
          </div>
        )}
      </div>

      {/* Creative 4-Button Top Section Switcher */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2 p-1.5 rounded-2xl bg-[#090d14] border border-[#1a2230] shadow-inner"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'channels'}
          onClick={() => setActiveSection('channels')}
          className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
            activeSection === 'channels'
              ? 'bg-gradient-to-br from-[#0c251b] to-[#111b27] border-[#00d26a]/50 text-white shadow-lg shadow-[#00d26a]/10'
              : 'bg-transparent border-transparent text-slate-400 hover:text-white hover:bg-[#131923]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shrink-0 ${
                activeSection === 'channels'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/30'
                  : 'bg-[#131923] text-slate-400'
              }`}
            >
              <Megaphone className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] sm:text-xs font-extrabold truncate">Channels</span>
          </div>
          <span
            className={`self-start sm:self-auto px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wide ${
              settings.telegramChannelId?.trim()
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                : 'bg-slate-800 text-slate-400 border border-slate-700'
            }`}
          >
            {settings.telegramChannelId?.trim() ? 'Synced' : 'Setup'}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'moderation'}
          onClick={() => setActiveSection('moderation')}
          className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
            activeSection === 'moderation'
              ? 'bg-gradient-to-br from-[#0c251b] to-[#111b27] border-[#00d26a]/50 text-white shadow-lg shadow-[#00d26a]/10'
              : 'bg-transparent border-transparent text-slate-400 hover:text-white hover:bg-[#131923]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shrink-0 ${
                activeSection === 'moderation'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/30'
                  : 'bg-[#131923] text-slate-400'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] sm:text-xs font-extrabold truncate">Moderation</span>
          </div>
          <span
            className={`self-start sm:self-auto px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wide ${
              activeModerationCount > 0
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                : 'bg-slate-800 text-slate-400 border border-slate-700'
            }`}
          >
            {activeModerationCount}/2 ON
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'operators'}
          onClick={() => setActiveSection('operators')}
          className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
            activeSection === 'operators'
              ? 'bg-gradient-to-br from-[#0c251b] to-[#111b27] border-[#00d26a]/50 text-white shadow-lg shadow-[#00d26a]/10'
              : 'bg-transparent border-transparent text-slate-400 hover:text-white hover:bg-[#131923]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shrink-0 ${
                activeSection === 'operators'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/30'
                  : 'bg-[#131923] text-slate-400'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] sm:text-xs font-extrabold truncate">Operators</span>
          </div>
          <span className="self-start sm:self-auto px-1.5 py-0.5 rounded-full text-[9px] font-black bg-[#0c251b] text-[#00d26a] border border-[#123c2a]">
            {safeUsers.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'security'}
          onClick={() => setActiveSection('security')}
          className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
            activeSection === 'security'
              ? 'bg-gradient-to-br from-[#0c251b] to-[#111b27] border-[#00d26a]/50 text-white shadow-lg shadow-[#00d26a]/10'
              : 'bg-transparent border-transparent text-slate-400 hover:text-white hover:bg-[#131923]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shrink-0 ${
                activeSection === 'security'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/30'
                  : 'bg-[#131923] text-slate-400'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] sm:text-xs font-extrabold truncate">Security</span>
          </div>
          <span className="self-start sm:self-auto px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wide bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
            {effectivePasswordUpdatedAt ? 'Rotated' : 'Password'}
          </span>
        </button>
      </div>

      {actionSuccess && (
        <div className="p-2.5 px-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button type="button" onClick={() => setActionSuccess(null)} className="text-emerald-400 font-bold">✕</button>
        </div>
      )}

      {error && (
        <div className="p-2.5 px-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {isLoading && !isDataLoaded ? (
        <CustomLoader
          fullScreen={false}
          message="Loading platform settings & security"
          subtitle="Fetching bot channels, moderation rules, and admin credentials"
        />
      ) : null}

      {/* Panel 1: Channels & Support */}
      {activeSection === 'channels' && (
      <form
        id="settings-channels"
        role="tabpanel"
        onSubmit={handleSaveSettings}
        className="p-3.5 sm:p-5 rounded-2xl bg-[#0e131b] border border-[#1a2230] space-y-4 shadow-xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a]">
              <Settings className="w-3.5 h-3.5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-white leading-tight">Channels &amp; Support Configuration</h3>
              <p className="text-[10.5px] text-slate-400">Customer support Telegram handle and channel broadcast sync</p>
            </div>
          </div>

          {isSuperadmin && (
            <button
              type="submit"
              disabled={isSavingSettings || !isDataLoaded}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 flex items-center gap-1.5 transition-all disabled:opacity-50 active:scale-95"
            >
              {isSavingSettings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Save Platform Settings</span>
            </button>
          )}
        </div>

        {/* Row 1: Support Handle + Channel Auto-Posting Side-by-Side */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Customer Support Handle */}
          <div className="lg:col-span-5 p-3 rounded-xl bg-slate-950/90 border border-slate-800/80 space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-bold text-white">
              <MessageCircle className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Customer Support Handle</span>
            </label>
            <input
              type="text"
              disabled={!isSuperadmin}
              value={settings.customerSupportTelegram}
              onChange={(e) =>
                setSettings({ ...settings, customerSupportTelegram: e.target.value })
              }
              placeholder="@YourSupportHandle"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white font-mono focus:outline-none focus:border-emerald-500 disabled:opacity-50"
            />
            <p className="text-[10.5px] text-slate-500 leading-snug">
              Shown to players on receipts and help screens.
            </p>
          </div>

          {/* Telegram Channel & Auto-Posting */}
          <div className="lg:col-span-7 p-3 rounded-xl bg-slate-950/90 border border-slate-800/80 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-bold text-white min-w-0">
                <Megaphone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Channel Broadcast</span>
                <span className="px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-950 text-emerald-400 border border-emerald-800/60 shrink-0">
                  Live Sync
                </span>
              </label>
              <button
                type="button"
                onClick={() => setShowWiringGuide((v) => !v)}
                className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-sky-400 hover:text-sky-300 shrink-0"
              >
                <HelpCircle className="w-3 h-3" />
                <span>{showWiringGuide ? 'Hide steps' : 'How to wire?'}</span>
              </button>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                disabled={!isSuperadmin}
                placeholder="@channel or -1001234567890"
                value={settings.telegramChannelId || ''}
                onChange={(e) =>
                  setSettings({ ...settings, telegramChannelId: e.target.value })
                }
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 font-mono focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              />
              <button
                type="button"
                onClick={handleTestChannel}
                disabled={isTestingChannel || !settings.telegramChannelId?.trim()}
                className="px-3 py-2 rounded-xl bg-[#0c251b] hover:bg-[#123c2a] border border-[#123c2a] text-emerald-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-40 whitespace-nowrap active:scale-95 shrink-0"
                title="Verify bot is administrator with post messages permission"
              >
                {isTestingChannel ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle className="w-3.5 h-3.5" />
                )}
                <span>Check Wiring</span>
              </button>
            </div>

            <p className="text-[10.5px] text-slate-500 leading-snug">
              Broadcasts new campaigns, ticket progress, and draw winners.
            </p>

            {showWiringGuide && (
              <ol className="mt-1.5 p-2.5 rounded-lg bg-slate-900/90 border border-slate-800 list-decimal pl-6 space-y-0.5 text-[10.5px] text-slate-300">
                <li>Open Telegram channel settings and add the bot as <b>Administrator</b>.</li>
                <li>Enable <b>Post Messages</b> permission.</li>
                <li>Enter <code>@handle</code> or <code>-100...</code> ID above, click <b>Check Wiring</b>, then save.</li>
              </ol>
            )}

            {channelTestResult && (
              <div
                className={`mt-1.5 p-2.5 rounded-xl border text-[11px] flex items-start gap-2 ${
                  channelTestResult.ok
                    ? 'bg-[#0c251b]/80 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-950/40 border-rose-900/60 text-rose-300'
                }`}
              >
                {channelTestResult.ok ? (
                  <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <span className="font-bold text-white block">
                    {channelTestResult.ok ? 'Wiring Verified & Active' : 'Channel Wiring Notice'}
                    {channelTestResult.channelTitle ? ` • ${channelTestResult.channelTitle}` : ''}
                  </span>
                  <span className="opacity-90">
                    {channelTestResult.ok
                      ? channelTestResult.message || `Bot @${channelTestResult.botUsername} can post to this channel.`
                      : channelTestResult.error}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </form>
      )}

      {/* Panel 2: Telegram Group Auto-Moderation (Compact Instant ON/OFF Switches) */}
      {activeSection === 'moderation' && (
        <div
          id="settings-moderation"
          role="tabpanel"
          className="p-3.5 sm:p-5 rounded-2xl bg-[#0e131b] border border-[#1a2230] space-y-4 shadow-xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a] shrink-0">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm sm:text-base font-extrabold text-white leading-tight">Group Auto-Moderation</h3>
                  <span className="px-1.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-950 text-emerald-400 border border-emerald-800/60">
                    Instant
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Switches apply immediately in connected Telegram groups
                </p>
              </div>
            </div>

            <span className="text-[10.5px] text-slate-400 bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800">
              Bot needs Admin Delete Messages permission
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Auto-Delete Member Links Toggle */}
            <div className="p-3.5 rounded-xl bg-slate-950/90 border border-slate-800/80 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <Link2Off className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-xs font-bold text-white truncate">Auto-Delete Spam Links</span>
                </div>
                <p className="text-[10.5px] text-slate-400 mt-1 leading-snug">
                  Deletes non-admin URLs &amp; invite links automatically
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={settings.autoDeleteLinks !== false}
                aria-label="Toggle Auto-Delete Member Spam Links"
                disabled={!isSuperadmin || togglingModerationKey === 'autoDeleteLinks'}
                onClick={() => void handleInstantModerationToggle('autoDeleteLinks')}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-extrabold text-[11px] border transition-all active:scale-95 disabled:opacity-50 ${
                  settings.autoDeleteLinks !== false
                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border-emerald-500/40'
                    : 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {togglingModerationKey === 'autoDeleteLinks' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Power className="w-3 h-3" />
                )}
                <span>{settings.autoDeleteLinks !== false ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            {/* Auto-Delete Join / Leave Service Messages Toggle */}
            <div className="p-3.5 rounded-xl bg-slate-950/90 border border-slate-800/80 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <UserMinus className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="text-xs font-bold text-white truncate">Auto-Delete Join &amp; Leave</span>
                </div>
                <p className="text-[10.5px] text-slate-400 mt-1 leading-snug">
                  Cleans member join &amp; left service notices from chat
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={settings.autoDeleteJoinLeave !== false}
                aria-label="Toggle Auto-Delete Join and Leave Notices"
                disabled={!isSuperadmin || togglingModerationKey === 'autoDeleteJoinLeave'}
                onClick={() => void handleInstantModerationToggle('autoDeleteJoinLeave')}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-extrabold text-[11px] border transition-all active:scale-95 disabled:opacity-50 ${
                  settings.autoDeleteJoinLeave !== false
                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border-emerald-500/40'
                    : 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {togglingModerationKey === 'autoDeleteJoinLeave' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Power className="w-3 h-3" />
                )}
                <span>{settings.autoDeleteJoinLeave !== false ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>

          {/* Expandable Webhook & Group Moderation Diagnostics */}
          <div className="pt-1 border-t border-slate-800/70">
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={handleToggleDiagnosticsPanel}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-900 border border-slate-800 text-[11px] font-bold text-slate-300 transition-colors"
              >
                <Activity className="w-3.5 h-3.5 text-emerald-400" />
                <span>{showModerationDiagnostics ? 'Hide Webhook & Group Diagnostics' : 'Diagnostics & Webhook Status'}</span>
              </button>

              {showModerationDiagnostics && (
                <button
                  type="button"
                  disabled={isLoadingDiagnostics}
                  onClick={() => void loadModerationDiagnostics(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-[11px] font-bold text-emerald-400 disabled:opacity-50 transition-colors"
                >
                  <Activity className={`w-3 h-3 ${isLoadingDiagnostics ? 'animate-pulse' : ''}`} />
                  <span>{isLoadingDiagnostics ? 'Checking...' : 'Verify Webhook'}</span>
                </button>
              )}
            </div>

            {showModerationDiagnostics && (
              <div className="mt-2.5 p-3 rounded-xl bg-slate-950/90 border border-slate-800/80 space-y-2.5 text-[11px]">
                <p className="text-[10.5px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5 leading-snug">
                  <strong>Telegram requirement:</strong> Your group must be a <strong>Supergroup</strong> (set Group Chat History to <em>Visible</em> once to upgrade a basic group) with the bot promoted as Admin with <strong>Delete Messages</strong> permission. Messages older than 48h cannot be deleted.
                </p>

                {diagnosticsError && (
                  <p className="text-rose-400 font-semibold">{diagnosticsError}</p>
                )}

                {diagnosticsData && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="p-2 rounded-lg bg-[#0e131b] border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Webhook URL</span>
                        <span className={`font-bold ${diagnosticsData.webhook.urlPresent ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {diagnosticsData.webhook.urlPresent ? 'Active' : 'Missing / Not Set'}
                        </span>
                      </div>
                      <div className="p-2 rounded-lg bg-[#0e131b] border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Runtime Join/Leave Flag</span>
                        <span className={`font-bold ${diagnosticsData.settings.autoDeleteJoinLeave ? 'text-emerald-400' : 'text-amber-400'}`}>
                          {diagnosticsData.settings.autoDeleteJoinLeave ? 'ENABLED (ON)' : 'DISABLED (OFF)'}
                        </span>
                      </div>
                      <div className="p-2 rounded-lg bg-[#0e131b] border border-slate-800/80">
                        <span className="text-[10px] text-slate-500 block">Allowed Updates</span>
                        <span className={`font-bold ${diagnosticsData.webhook.missingUpdates.length === 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                          {diagnosticsData.webhook.missingUpdates.length === 0
                            ? 'All Subscribed'
                            : `Missing: ${diagnosticsData.webhook.missingUpdates.join(', ')}`}
                        </span>
                      </div>
                    </div>

                    {(diagnosticsData.settings.miniAppUrl || diagnosticsData.settings.menuButtonUrl) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="p-2 rounded-lg bg-[#0e131b] border border-slate-800/80 min-w-0">
                          <span className="text-[10px] text-slate-500 block">Resolved Mini App URL</span>
                          <span className="font-mono text-[10px] text-emerald-400 truncate block">
                            {diagnosticsData.settings.miniAppUrl || 'Not resolved'}
                          </span>
                        </div>
                        <div className="p-2 rounded-lg bg-[#0e131b] border border-slate-800/80 min-w-0">
                          <span className="text-[10px] text-slate-500 block">Bot Menu Button URL</span>
                          <span className="font-mono text-[10px] text-slate-200 truncate block">
                            {diagnosticsData.settings.menuButtonUrl || `(${diagnosticsData.settings.menuButtonType || 'default'})`}
                          </span>
                        </div>
                      </div>
                    )}

                    {diagnosticsData.webhook.error && (
                      <p className="text-[10.5px] text-amber-400">
                        Webhook check note: {diagnosticsData.webhook.error}
                      </p>
                    )}

                    <div className="space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Recent Moderation Events ({diagnosticsData.recentEvents.length})
                      </span>
                      {diagnosticsData.recentEvents.length === 0 ? (
                        <p className="text-[10.5px] text-slate-500">
                          No recent moderation events recorded since last API restart.
                        </p>
                      ) : (
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {diagnosticsData.recentEvents.slice(0, 8).map((ev) => (
                            <div
                              key={`${ev.updateId}-${ev.timestamp}`}
                              className="px-2 py-1.5 rounded-lg bg-[#0e131b] border border-slate-800/70 flex flex-wrap items-center justify-between gap-1.5 text-[10px]"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="px-1.5 py-0.5 rounded bg-slate-900 text-slate-300 font-mono">
                                  {ev.chatType}
                                </span>
                                <span className="font-bold text-white truncate">{ev.status}</span>
                              </div>
                              <div className="text-slate-400 truncate max-w-full">
                                {ev.deleteError ? (
                                  <span className="text-rose-400">{ev.deleteError}</span>
                                ) : (
                                  <span>
                                    {ev.updateKind} • {new Date(ev.timestamp).toLocaleTimeString()}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Panel 3: Admin Users Section (Compact Cards on Mobile, Full Table on Desktop) */}
      {activeSection === 'operators' && (
      <div id="settings-operators" role="tabpanel" className="p-3.5 sm:p-5 rounded-2xl bg-[#0e131b] border border-[#1a2230] space-y-3.5 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a] shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-extrabold text-white tracking-tight">Administrative Team &amp; Operators</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-[#0c251b] text-[#00d26a] border border-[#123c2a]">
                  {safeUsers.length}
                </span>
              </div>
              <p className="text-[11px] text-[#94a3b8]">
                Manage credentials, Telegram bindings, and operator access
              </p>
            </div>
          </div>

          {isSuperadmin && (
            <button
              onClick={() => setIsCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs shadow-md shadow-[#00d26a]/20 transition-all shrink-0 group active:scale-95"
            >
              <UserPlus className="w-3.5 h-3.5 text-black group-hover:scale-110 transition-transform" />
              <span>Add Admin / Operator</span>
            </button>
          )}
        </div>

        {/* Search & Role Filter Toolbar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 bg-[#131923] p-2 rounded-xl border border-[#1a2230]">
          <div className="flex items-center gap-1 overflow-x-auto text-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <button
              type="button"
              onClick={() => setRoleFilter('ALL')}
              className={`px-2.5 py-1 rounded-lg font-bold text-[11px] whitespace-nowrap transition-all ${
                roleFilter === 'ALL'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/20'
                  : 'text-[#94a3b8] hover:text-white hover:bg-[#1a2230]'
              }`}
            >
              All ({safeUsers.length})
            </button>
            <button
              type="button"
              onClick={() => setRoleFilter('SUPERADMIN')}
              className={`px-2.5 py-1 rounded-lg font-bold text-[11px] whitespace-nowrap transition-all ${
                roleFilter === 'SUPERADMIN'
                  ? 'bg-[#f59e0b] text-black shadow-sm shadow-[#f59e0b]/20'
                  : 'text-[#94a3b8] hover:text-white hover:bg-[#1a2230]'
              }`}
            >
              Superadmins ({safeUsers.filter((u) => u.role === 'SUPERADMIN').length})
            </button>
            <button
              type="button"
              onClick={() => setRoleFilter('ADMIN')}
              className={`px-2.5 py-1 rounded-lg font-bold text-[11px] whitespace-nowrap transition-all ${
                roleFilter === 'ADMIN'
                  ? 'bg-[#00d26a] text-black shadow-sm shadow-[#00d26a]/20'
                  : 'text-[#94a3b8] hover:text-white hover:bg-[#1a2230]'
              }`}
            >
              Admins ({safeUsers.filter((u) => !u.isDeactivated && u.role === 'ADMIN').length})
            </button>
            {safeUsers.some((u) => u.isDeactivated) && (
              <button
                type="button"
                onClick={() => setRoleFilter('DEACTIVATED')}
                className={`px-2.5 py-1 rounded-lg font-bold text-[11px] whitespace-nowrap transition-all ${
                  roleFilter === 'DEACTIVATED'
                    ? 'bg-amber-400 text-black shadow-sm shadow-amber-400/20'
                    : 'text-amber-400 hover:bg-amber-500/10'
                }`}
              >
                Deactivated ({safeUsers.filter((u) => u.isDeactivated).length})
              </button>
            )}
            {safeUsers.some((u) => u.lockedUntil && new Date(u.lockedUntil) > new Date() && !u.isDeactivated) && (
              <button
                type="button"
                onClick={() => setRoleFilter('LOCKED')}
                className={`px-2.5 py-1 rounded-lg font-bold text-[11px] whitespace-nowrap transition-all ${
                  roleFilter === 'LOCKED'
                    ? 'bg-rose-500 text-white'
                    : 'text-rose-400 hover:bg-rose-500/10'
                }`}
              >
                Locked Out
              </button>
            )}
          </div>

          <div className="relative sm:min-w-[210px]">
            <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search name, email, TG..."
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090d14] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] transition-all"
            />
          </div>
        </div>

        {/* Mobile Compact Cards (< md) */}
        <div className="md:hidden space-y-2">
          {filteredUsers.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#64748b] rounded-xl border border-[#1a2230] bg-[#090d14]">
              No operators match your filter criteria.
            </div>
          ) : (
            paginatedUsers.map((u) => {
              const meta = getUserRowMeta(u);
              const { isCurrent, isDeactivated, isLocked, initials, displayName } = meta;
              return (
                <div
                  key={u.id}
                  className={`p-3 rounded-xl border transition-colors space-y-2.5 ${
                    isCurrent
                      ? 'bg-[#0c251b]/20 border-[#123c2a]'
                      : isDeactivated
                      ? 'bg-amber-950/10 border-amber-500/20 opacity-80'
                      : 'bg-[#090d14] border-[#1a2230]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 ${
                          isDeactivated
                            ? 'bg-[#1f1710] text-[#f59e0b] border border-[#3d2712]'
                            : u.role === 'SUPERADMIN'
                            ? 'bg-[#261a0c] text-[#f59e0b] border border-[#422b13]'
                            : 'bg-[#0c251b] text-[#00d26a] border border-[#123c2a]'
                        }`}
                      >
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`font-bold text-xs truncate ${isDeactivated ? 'text-[#cbd5e1] line-through decoration-amber-500/60' : 'text-white'}`}>
                            {displayName}
                          </span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-[#00d26a]/15 text-[#00d26a] border border-[#00d26a]/30">
                              YOU
                            </span>
                          )}
                          {isDeactivated && (
                            <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                              DEACTIVATED
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#94a3b8] font-mono truncate">
                          {u.email || u.username || 'No email registered'}
                        </p>
                      </div>
                    </div>
                    {renderRoleBadge(u, isDeactivated, true)}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#1a2230]/80">
                    <div className="flex items-center gap-2 flex-wrap">
                      {renderSecurityBadge(u, isDeactivated, isLocked, true)}
                      {u.telegramUserId && (
                        <span className="text-[10px] font-mono font-bold text-[#00d26a] bg-[#0c251b]/70 px-1.5 py-0.5 rounded border border-[#123c2a]">
                          TG: {u.telegramUserId}
                        </span>
                      )}
                    </div>
                    {renderUserActions(u, meta)}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Users Table (>= md) */}
        <div className="hidden md:block overflow-x-auto rounded-2xl border border-[#1a2230] bg-[#090d14] no-scrollbar">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#1a2230] bg-[#0e131b]/90 text-[#64748b] font-bold uppercase tracking-wider text-[10px]">
                <th className="py-3 px-4">Admin Email &amp; Name</th>
                <th className="py-3 px-4">Role &amp; Access</th>
                <th className="py-3 px-4">Security / Lockout</th>
                <th className="py-3 px-4">Created Date</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2230]/70">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-[#64748b]">
                    No operators match your filter criteria.
                  </td>
                </tr>
              ) : (
                paginatedUsers.map((u) => {
                  const meta = getUserRowMeta(u);
                  const { isCurrent, isDeactivated, isLocked, initials, displayName } = meta;

                  return (
                    <tr
                      key={u.id}
                      className={`hover:bg-[#131923]/60 transition-colors ${
                        isCurrent
                          ? 'bg-[#0c251b]/15'
                          : isDeactivated
                          ? 'bg-amber-950/10 opacity-75'
                          : ''
                      }`}
                    >
                      {/* Operator column with Avatar, Name, Email */}
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                              isDeactivated
                                ? 'bg-[#1f1710] text-[#f59e0b] border border-[#3d2712]'
                                : u.role === 'SUPERADMIN'
                                ? 'bg-[#261a0c] text-[#f59e0b] border border-[#422b13] shadow-sm shadow-[#f59e0b]/10'
                                : 'bg-[#0c251b] text-[#00d26a] border border-[#123c2a] shadow-sm shadow-[#00d26a]/10'
                            }`}
                          >
                            {initials}
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className={`font-bold text-xs truncate ${isDeactivated ? 'text-[#cbd5e1] line-through decoration-amber-500/60' : 'text-white'}`}>
                                {displayName}
                              </span>
                              {isCurrent && (
                                <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-[#00d26a]/15 text-[#00d26a] border border-[#00d26a]/30">
                                  YOU
                                </span>
                              )}
                              {isDeactivated && (
                                <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                  DEACTIVATED
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-[#94a3b8] font-mono truncate">
                              <span>{u.email || u.username || 'No email registered'}</span>
                              {u.telegramUserId && (
                                <>
                                  <span className="text-[#64748b]">•</span>
                                  <span className="text-[#00d26a] font-bold">TG: {u.telegramUserId}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Role & Access Column */}
                      <td className="py-2.5 px-4">{renderRoleBadge(u, isDeactivated)}</td>

                      {/* Security Status */}
                      <td className="py-2.5 px-4">{renderSecurityBadge(u, isDeactivated, isLocked)}</td>

                      {/* Registered Date */}
                      <td className="py-2.5 px-4 text-[#94a3b8] text-[11px] font-medium">
                        <div className="flex items-center gap-1.5">
                          <Calendar className="w-3 h-3 text-[#64748b]" />
                          <span>{new Date(u.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                        </div>
                      </td>

                      {/* Interactive Management Actions */}
                      <td className="py-2.5 px-4 text-right">{renderUserActions(u, meta)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Toolbar */}
        {filteredUsers.length > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 px-1 border-t border-[#1a2230]">
            <div className="text-xs text-[#94a3b8]">
              Showing <span className="font-bold text-white">{startIndex + 1}</span> to{' '}
              <span className="font-bold text-white">
                {Math.min(startIndex + pageSize, filteredUsers.length)}
              </span>{' '}
              of <span className="font-bold text-white">{filteredUsers.length}</span> operators
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#131923] hover:bg-[#1a2230] text-[#94a3b8] hover:text-white font-bold text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed border border-[#1a2230]"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>

              <div className="flex items-center gap-1">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
                  if (totalPages > 5 && Math.abs(pageNum - currentPage) > 2) return null;
                  const isActive = currentPage === pageNum;
                  return (
                    <button
                      key={pageNum}
                      type="button"
                      onClick={() => setCurrentPage(pageNum)}
                      className={`w-7 h-7 rounded-lg text-xs font-bold transition-all ${
                        isActive
                          ? 'bg-[#00d26a] text-black shadow-md shadow-[#00d26a]/20'
                          : 'text-[#94a3b8] hover:text-white hover:bg-[#131923]'
                      }`}
                    >
                      {pageNum}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs shadow-md shadow-[#00d26a]/20 transition-all disabled:opacity-40 disabled:bg-[#131923] disabled:text-[#64748b] disabled:shadow-none disabled:cursor-not-allowed"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Panel 4: Account Password & Security (Available for both SUPERADMIN and ADMIN) */}
      {activeSection === 'security' && (
        <div
          id="settings-security"
          role="tabpanel"
          className="p-3.5 sm:p-5 rounded-2xl bg-[#0e131b] border border-[#1a2230] space-y-4 shadow-xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2.5 border-b border-slate-800/80">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a] shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-white leading-tight">
                  Account Password &amp; Compromise Protection
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Change your password anytime if you suspect unauthorized access. Older sessions are signed out automatically.
                </p>
              </div>
            </div>

            <div className="px-2.5 py-1 rounded-xl bg-slate-950 border border-slate-800 text-[10.5px] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#00d26a] shrink-0" />
              <span className="font-mono text-slate-300">{currentAdmin.email}</span>
              <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-[#0c251b] text-[#00d26a] border border-[#123c2a]">
                {currentAdmin.role}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <form
              onSubmit={handleOwnPasswordChange}
              noValidate
              className="lg:col-span-7 space-y-3 p-3.5 rounded-xl bg-slate-950/90 border border-slate-800/80"
            >
              {passwordChangeError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{passwordChangeError}</span>
                </div>
              )}

              {passwordChangeSuccess && (
                <div
                  role="status"
                  className="p-2.5 rounded-xl bg-[#0c251b] border border-[#123c2a] text-[#00d26a] text-xs flex items-start gap-2"
                >
                  <CheckCircle className="w-4 h-4 text-[#00d26a] shrink-0 mt-0.5" />
                  <span className="font-semibold">{passwordChangeSuccess}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="settings-current-password"
                  className="block text-xs font-bold text-[#94a3b8] mb-1 uppercase tracking-wider"
                >
                  Current Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="settings-current-password"
                    type={showCurrentPasswordInput ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    disabled={isChangingOwnPassword}
                    value={currentPasswordInput}
                    onChange={(e) => {
                      setCurrentPasswordInput(e.target.value);
                      if (passwordChangeError) setPasswordChangeError(null);
                    }}
                    placeholder="Enter your current password"
                    className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-[#090d14] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-colors font-mono disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPasswordInput((v) => !v)}
                    aria-label={showCurrentPasswordInput ? 'Hide current password' : 'Show current password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#00d26a] p-1 transition-colors"
                  >
                    {showCurrentPasswordInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-new-password"
                  className="block text-xs font-bold text-[#94a3b8] mb-1 uppercase tracking-wider"
                >
                  New Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="settings-new-password"
                    type={showNewPasswordInput ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={4}
                    disabled={isChangingOwnPassword}
                    value={newPasswordInput}
                    onChange={(e) => {
                      setNewPasswordInput(e.target.value);
                      if (passwordChangeError) setPasswordChangeError(null);
                    }}
                    placeholder="Minimum 4 characters"
                    className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-[#090d14] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-colors font-mono disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPasswordInput((v) => !v)}
                    aria-label={showNewPasswordInput ? 'Hide new password' : 'Show new password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#00d26a] p-1 transition-colors"
                  >
                    {showNewPasswordInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-confirm-password"
                  className="block text-xs font-bold text-[#94a3b8] mb-1 uppercase tracking-wider"
                >
                  Confirm New Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="settings-confirm-password"
                    type={showConfirmPasswordInput ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={4}
                    disabled={isChangingOwnPassword}
                    value={confirmPasswordInput}
                    onChange={(e) => {
                      setConfirmPasswordInput(e.target.value);
                      if (passwordChangeError) setPasswordChangeError(null);
                    }}
                    placeholder="Re-enter new password"
                    className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-[#090d14] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-colors font-mono disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPasswordInput((v) => !v)}
                    aria-label={showConfirmPasswordInput ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#00d26a] p-1 transition-colors"
                  >
                    {showConfirmPasswordInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Simple 2-Rule Password Requirements (4+ characters & match, no strict complexity rules) */}
              <div className="p-2.5 rounded-xl bg-[#090d14] border border-[#1a2230] space-y-1 text-[11px]">
                <div className={`flex items-center gap-2 ${ownHasMinLength ? 'text-[#00d26a]' : 'text-[#64748b]'}`}>
                  <Check className={`w-3.5 h-3.5 ${ownHasMinLength ? 'opacity-100' : 'opacity-30'}`} />
                  <span>At least 4 characters long</span>
                </div>
                <div className={`flex items-center gap-2 ${ownPasswordsMatch ? 'text-[#00d26a]' : 'text-[#64748b]'}`}>
                  <Check className={`w-3.5 h-3.5 ${ownPasswordsMatch ? 'opacity-100' : 'opacity-30'}`} />
                  <span>New password and confirmation match</span>
                </div>
                {ownSameAsCurrent && (
                  <p className="text-[10.5px] text-amber-400 pt-0.5">
                    New password must differ from your current password.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={isChangingOwnPassword || !isOwnPasswordFormValid}
                className="w-full py-2.5 px-4 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs shadow-md shadow-[#00d26a]/20 flex items-center justify-center gap-2 transition-all disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.99]"
              >
                {isChangingOwnPassword ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-black" />
                    <span>Updating Password...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-3.5 h-3.5 text-black" />
                    <span>Update Account Password</span>
                  </>
                )}
              </button>
            </form>

            <div className="lg:col-span-5 space-y-3">
              <div className="p-3.5 rounded-xl bg-slate-950/90 border border-slate-800/80 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-extrabold text-white">
                  <ShieldCheck className="w-4 h-4 text-[#00d26a]" />
                  <span>Credential Rotation Status</span>
                </div>

                <div className="p-2.5 rounded-lg bg-[#090d14] border border-[#1a2230] text-[11px] space-y-1">
                  <span className="text-slate-400 block">Last Password Update</span>
                  <span className="font-bold text-white block">
                    {effectivePasswordUpdatedAt
                      ? new Date(effectivePasswordUpdatedAt).toLocaleString()
                      : 'Not rotated since initial account setup'}
                  </span>
                </div>

                <ul className="space-y-1.5 text-[11px] text-slate-400 leading-snug">
                  <li className="flex items-start gap-2">
                    <CheckCircle className="w-3.5 h-3.5 text-[#00d26a] shrink-0 mt-0.5" />
                    <span>Existing tokens issued before this change are invalidated immediately across other devices.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle className="w-3.5 h-3.5 text-[#00d26a] shrink-0 mt-0.5" />
                    <span>Every password rotation and invalid-password attempt is written to the immutable audit log.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle className="w-3.5 h-3.5 text-[#00d26a] shrink-0 mt-0.5" />
                    <span>Simple 4+ character passwords are accepted with Argon2id hashing at rest.</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add Admin Modal (SUPERADMIN only) */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#0e131b] border border-[#1a2230] rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#1a2230]">
              <div className="flex items-center gap-2.5 text-white font-extrabold text-base">
                <div className="w-8 h-8 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a]">
                  <UserPlus className="w-4 h-4" />
                </div>
                <span>Create Staff Account</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isCreatingUser) {
                    setCreateUserError(null);
                    setIsCreateModalOpen(false);
                  }
                }}
                disabled={isCreatingUser}
                className="p-1.5 rounded-xl text-[#94a3b8] hover:text-white hover:bg-[#131923] transition-colors disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} noValidate className="space-y-3.5">
              <div className="p-2.5 rounded-xl bg-[#261a0c] border border-[#422b13] text-[#f59e0b] text-[11px] flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-[#f59e0b] shrink-0" />
                <span><strong>First-Login Policy:</strong> Operator must change this temporary password before accessing console.</span>
              </div>

              {createUserError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-snug">{createUserError}</span>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-xs font-bold text-slate-300">
                    Telegram ID or @Username *
                  </label>
                  <div className="inline-flex rounded-lg bg-[#080b10] border border-[#1a2230] p-0.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setCreateIdMode('ID');
                        setCreateUserError(null);
                      }}
                      className={`px-2 py-0.5 rounded-md transition-colors ${
                        createIdMode === 'ID'
                          ? 'bg-[#0c251b] text-[#00d26a] border border-[#123c2a]'
                          : 'text-[#94a3b8] hover:text-white'
                      }`}
                    >
                      Telegram ID
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCreateIdMode('USERNAME');
                        setCreateUserError(null);
                      }}
                      className={`px-2 py-0.5 rounded-md transition-colors ${
                        createIdMode === 'USERNAME'
                          ? 'bg-[#0c251b] text-[#00d26a] border border-[#123c2a]'
                          : 'text-[#94a3b8] hover:text-white'
                      }`}
                    >
                      @Username
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  required
                  disabled={isCreatingUser}
                  value={newTelegramId}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewTelegramId(val);
                    setCreateUserError(null);
                    if (val.trim().startsWith('@') || /[a-zA-Z_]/.test(val.trim())) {
                      setCreateIdMode('USERNAME');
                    } else if (/^\d+$/.test(val.trim())) {
                      setCreateIdMode('ID');
                    }
                  }}
                  placeholder={createIdMode === 'USERNAME' ? 'e.g. @lami_operator' : 'e.g. 6488956493 or @username'}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all font-mono disabled:opacity-60"
                />
                <p className="text-[10px] text-[#64748b] mt-1">
                  {createIdMode === 'USERNAME'
                    ? 'Matches an existing @username immediately or binds their Telegram account automatically on first Mini App open.'
                    : 'Enter either numerical Telegram User ID or @username — works instantly in both cases.'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Email Address *</label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="operator@lottery.et"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">Temporary Password *</label>
                <div className="relative">
                  <input
                    type={showCreatePasswordEye ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePasswordEye(!showCreatePasswordEye)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#00d26a] p-1 transition-colors"
                    title={showCreatePasswordEye ? 'Hide password' : 'Show password'}
                  >
                    {showCreatePasswordEye ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5 text-[#64748b]" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1.5">Authority Role *</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewRole('ADMIN')}
                    className={`p-2.5 rounded-xl border text-left transition-all flex flex-col gap-1 ${
                      newRole === 'ADMIN'
                        ? 'bg-[#0c251b] border-[#00d26a] text-white ring-1 ring-[#00d26a]'
                        : 'bg-[#080b10] border-[#1a2230] text-[#94a3b8] hover:border-[#222e40]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <ShieldCheck className={`w-4 h-4 ${newRole === 'ADMIN' ? 'text-[#00d26a]' : 'text-[#64748b]'}`} />
                      <span className="font-bold text-xs">ADMIN</span>
                    </div>
                    <span className="text-[10px] text-[#64748b] leading-tight">Operator & Payment Reviewer</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewRole('SUPERADMIN')}
                    className={`p-2.5 rounded-xl border text-left transition-all flex flex-col gap-1 ${
                      newRole === 'SUPERADMIN'
                        ? 'bg-[#1c1404] border-amber-400 text-white ring-1 ring-amber-400'
                        : 'bg-[#080b10] border-[#1a2230] text-[#94a3b8] hover:border-[#222e40]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <Crown className={`w-4 h-4 ${newRole === 'SUPERADMIN' ? 'text-amber-400' : 'text-[#64748b]'}`} />
                      <span className="font-bold text-xs text-amber-300">SUPERADMIN</span>
                    </div>
                    <span className="text-[10px] text-[#64748b] leading-tight">Full Platform & Settings Control</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    First Name <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newFirstName}
                    onChange={(e) => {
                      setNewFirstName(e.target.value);
                      if (createUserError) setCreateUserError(null);
                    }}
                    placeholder="e.g. Dawit"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Last Name <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newLastName}
                    onChange={(e) => {
                      setNewLastName(e.target.value);
                      if (createUserError) setCreateUserError(null);
                    }}
                    placeholder="e.g. Bekele"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#1a2230]">
                <button
                  type="button"
                  disabled={isCreatingUser}
                  onClick={() => {
                    setCreateUserError(null);
                    setIsCreateModalOpen(false);
                  }}
                  className="px-4 py-2 rounded-xl bg-[#131923] hover:bg-[#1a2230] text-[#94a3b8] hover:text-white font-bold text-xs transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingUser}
                  className="px-5 py-2 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs shadow-lg shadow-[#00d26a]/20 flex items-center gap-1.5 transition-all disabled:opacity-70 cursor-pointer"
                >
                  {isCreatingUser && <Loader2 className="w-3.5 h-3.5 animate-spin text-black" />}
                  <span>{isCreatingUser ? 'Creating Account...' : 'Create Staff Account'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set Temporary Password Modal (SUPERADMIN only) */}
      {selectedUserForResetPassword && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#0e131b] border border-[#1a2230] rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#1a2230]">
              <div className="flex items-center gap-2.5 text-white font-extrabold text-base">
                <div className="w-8 h-8 rounded-xl bg-[#261a0c] border border-[#422b13] flex items-center justify-center text-[#f59e0b]">
                  <KeyRound className="w-4 h-4" />
                </div>
                <span>Reset Operator Password</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedUserForResetPassword(null);
                  setResetPasswordValue('');
                }}
                className="p-1.5 rounded-xl text-[#94a3b8] hover:text-white hover:bg-[#131923] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
              <div className="p-3 rounded-2xl bg-[#131923] border border-[#1a2230] text-xs space-y-1">
                <span className="text-[#94a3b8] block">Target Operator:</span>
                <span className="font-bold text-white block">
                  {[selectedUserForResetPassword.firstName, selectedUserForResetPassword.lastName].filter(Boolean).join(' ') || selectedUserForResetPassword.username || 'Operator'}
                </span>
                <span className="font-mono text-[11px] text-[#00d26a]">
                  {selectedUserForResetPassword.email}
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1.5 uppercase tracking-wider">
                  New Temporary Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showResetPasswordEye ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={resetPasswordValue}
                    onChange={(e) => setResetPasswordValue(e.target.value)}
                    placeholder="Enter at least 8 characters"
                    className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-[#080b10] border border-[#1a2230] text-xs text-white placeholder-[#64748b] focus:outline-none focus:border-[#00d26a] focus:ring-1 focus:ring-[#00d26a] transition-all font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPasswordEye(!showResetPasswordEye)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#64748b] hover:text-[#00d26a] p-1 transition-colors"
                    title={showResetPasswordEye ? 'Hide password' : 'Show password'}
                  >
                    {showResetPasswordEye ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4 text-[#64748b]" />}
                  </button>
                </div>
                <p className="text-[11px] text-[#94a3b8] mt-1.5">
                  The operator will be required to establish a new private password upon their next login.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#1a2230]">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUserForResetPassword(null);
                    setResetPasswordValue('');
                  }}
                  className="px-4 py-2 rounded-xl bg-[#131923] hover:bg-[#1a2230] text-[#94a3b8] hover:text-white font-bold text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isResettingPassword || resetPasswordValue.length < 8}
                  className="px-5 py-2 rounded-xl bg-[#00d26a] hover:bg-[#00bf60] text-black font-extrabold text-xs shadow-lg shadow-[#00d26a]/20 flex items-center gap-1.5 transition-all disabled:opacity-50"
                >
                  {isResettingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin text-black" />}
                  <span>Set Password & Require Reset</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmModal && (
        <ConfirmDialog
          open={Boolean(confirmModal)}
          tone={confirmModal.tone}
          title={confirmModal.title}
          description={confirmModal.description}
          confirmLabel={confirmModal.confirmLabel}
          isProcessing={Boolean(isProcessingAction)}
          onConfirm={confirmModal.onConfirm}
          onCancel={() => {
            if (!isProcessingAction) setConfirmModal(null);
          }}
        />
      )}
    </div>
  );
};
