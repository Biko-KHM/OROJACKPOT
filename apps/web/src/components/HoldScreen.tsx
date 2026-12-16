import React, { useState, useEffect } from 'react';
import {
  Clock,
  Copy,
  Check,
  UploadCloud,
  FileCheck,
  AlertTriangle,
  CreditCard,
  Phone,
  ShieldCheck,
  Loader2,
  XCircle,
  Eye,
  Trash2,
  User,
  Building2,
} from 'lucide-react';
import { ReservationDetails, PaymentAccount, StructuredPaymentInstructions } from '../types/index.js';
import { api } from '../api/client.js';
import { useLanguage } from '../context/LanguageContext.js';
import { useAuth } from '../context/AuthContext.js';
import { triggerHaptic } from '../utils/haptics.js';
import { compressImageFile } from '../utils/imageCompressor.js';
import { safeLocalStorage, safeCopyText } from '../utils/safeStorage.js';

interface HoldDraftState {
  fullNameInput?: string;
  phoneInput?: string;
  copiedAccountId?: string | null;
  receiptDataUrl?: string;
  receiptFilename?: string;
  receiptMimeType?: string;
}

const getHoldDraftKey = (reservationId: string) => `orojackpot_hold_draft_${reservationId}`;

function readHoldDraft(reservationId: string): HoldDraftState | null {
  try {
    const raw = safeLocalStorage.getItem(getHoldDraftKey(reservationId));
    return raw ? (JSON.parse(raw) as HoldDraftState) : null;
  } catch {
    return null;
  }
}

function writeHoldDraft(reservationId: string, draft: HoldDraftState): void {
  try {
    safeLocalStorage.setItem(getHoldDraftKey(reservationId), JSON.stringify(draft));
  } catch {
    // If receipt dataUrl exceeds quota, retry saving text fields without image bytes
    try {
      const textOnly: HoldDraftState = {
        fullNameInput: draft.fullNameInput,
        phoneInput: draft.phoneInput,
        copiedAccountId: draft.copiedAccountId,
      };
      safeLocalStorage.setItem(getHoldDraftKey(reservationId), JSON.stringify(textOnly));
    } catch {
      // ignore
    }
  }
}

function clearHoldDraft(reservationId: string): void {
  safeLocalStorage.removeItem(getHoldDraftKey(reservationId));
}

function fileFromDataUrl(dataUrl: string, filename: string, mimeType: string): File | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length < 2 || !parts[1]) return null;
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename || 'receipt.jpg', { type: mimeType || 'image/jpeg' });
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('Failed to encode draft receipt'));
    reader.readAsDataURL(blob);
  });
}

export function parsePaymentInstructions(raw?: string | null): StructuredPaymentInstructions {
  const defaultAccounts: PaymentAccount[] = [
    {
      id: 'acc-cbe',
      type: 'bank',
      title: 'Commercial Bank of Ethiopia (CBE)',
      accountNumber: '1000 0000 0000 0',
      accountName: 'Abera Hailu House Equb Bank Account',
    },
    {
      id: 'acc-telebirr',
      type: 'telebirr',
      title: 'Telebirr SuperApp Transfer',
      accountNumber: '0900 00 00 00',
      accountName: 'Abera Hailu House Equb Telebirr',
    },
  ];

  if (!raw || !raw.trim()) {
    return { accounts: defaultAccounts };
  }

  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
      return {
        accounts: parsed.accounts,
        note: parsed.note,
      };
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      return {
        accounts: parsed,
      };
    }
  } catch {
    // Legacy plain text
  }

  return {
    accounts: defaultAccounts,
    note: raw,
  };
}

interface HoldScreenProps {
  reservation: ReservationDetails;
  onPaymentSubmitted: (submissionId: string) => void;
  onHoldCancelled: () => void;
}

export const HoldScreen: React.FC<HoldScreenProps> = ({
  reservation,
  onPaymentSubmitted,
  onHoldCancelled,
}) => {
  const { t } = useLanguage();
  const { user } = useAuth();

  const computeRemainingSeconds = React.useCallback(() => {
    if (reservation.holdExpiresAt) {
      const diff = Math.floor((new Date(reservation.holdExpiresAt).getTime() - Date.now()) / 1000);
      return Math.max(0, diff);
    }
    const mins = reservation.lottery?.holdMinutes || 10;
    return mins * 60;
  }, [reservation.holdExpiresAt, reservation.lottery?.holdMinutes]);

  const initialDraft = React.useMemo(
    () => readHoldDraft(reservation.id),
    [reservation.id],
  );

  // Expiry timer (computed directly from wall-clock holdExpiresAt so backgrounded apps never drift)
  const [secondsRemaining, setSecondsRemaining] = useState<number>(computeRemainingSeconds);

  const [copiedAccountId, setCopiedAccountId] = useState<string | null>(
    () => initialDraft?.copiedAccountId || null,
  );

  const paymentData = React.useMemo(() => {
    return parsePaymentInstructions(reservation.lottery?.paymentInstructions);
  }, [reservation.lottery?.paymentInstructions]);

  // Verified Telegram identity taken automatically from authenticated session
  const autoTelegramHandle = user?.username ? `@${user.username}` : '';
  const autoTelegramId = user?.telegramUserId ? String(user.telegramUserId) : '';
  const autoFullName =
    user?.firstName || user?.lastName
      ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
      : '';

  // File upload & Contact Info state (restored seamlessly from draft if user switched apps)
  const [file, setFile] = useState<File | null>(() =>
    initialDraft?.receiptDataUrl
      ? fileFromDataUrl(
        initialDraft.receiptDataUrl,
        initialDraft.receiptFilename || 'receipt.jpg',
        initialDraft.receiptMimeType || 'image/jpeg',
      )
      : null,
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fullNameInput, setFullNameInput] = useState<string>(
    () => (initialDraft?.fullNameInput !== undefined ? initialDraft.fullNameInput : autoFullName),
  );
  const hasUserEditedNameRef = React.useRef<boolean>(initialDraft?.fullNameInput !== undefined);
  const [phoneInput, setPhoneInput] = useState<string>(() => initialDraft?.phoneInput || '');
  const [draftReceiptDataUrl, setDraftReceiptDataUrl] = useState<string | undefined>(
    () => initialDraft?.receiptDataUrl,
  );
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState<boolean>(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState<boolean>(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Sync if user object resolves asynchronously (only when user hasn't edited or cleared Full Name)
  useEffect(() => {
    if (!hasUserEditedNameRef.current && !fullNameInput && autoFullName) {
      hasUserEditedNameRef.current = true;
      setFullNameInput(autoFullName);
    }
  }, [autoFullName, fullNameInput]);

  // Persist user's in-progress hold payment inputs & optional compressed screenshot draft across app switches
  useEffect(() => {
    if (secondsRemaining <= 0) {
      clearHoldDraft(reservation.id);
      return;
    }
    writeHoldDraft(reservation.id, {
      fullNameInput,
      phoneInput,
      copiedAccountId,
      ...(file && draftReceiptDataUrl
        ? {
          receiptDataUrl: draftReceiptDataUrl,
          receiptFilename: file.name,
          receiptMimeType: file.type,
        }
        : {}),
    });
  }, [reservation.id, fullNameInput, phoneInput, copiedAccountId, file, draftReceiptDataUrl, secondsRemaining]);

  // Cleanup object URL when file changes
  useEffect(() => {
    if (file && file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      setPreviewUrl(url);
      return () => URL.revokeObjectURL(url);
    } else {
      setPreviewUrl(null);
    }
  }, [file]);

  // Enable closing confirmation while active hold countdown is running
  useEffect(() => {
    if (typeof window !== 'undefined' && window.Telegram?.WebApp?.enableClosingConfirmation) {
      window.Telegram.WebApp.enableClosingConfirmation();
    }
    return () => {
      if (typeof window !== 'undefined' && window.Telegram?.WebApp?.disableClosingConfirmation) {
        window.Telegram.WebApp.disableClosingConfirmation();
      }
    };
  }, []);

  // Countdown effect synced against wall-clock holdExpiresAt (resilient across mobile app switching)
  useEffect(() => {
    const syncTimerFromClock = () => {
      const next = computeRemainingSeconds();
      setSecondsRemaining(next);
      if (next <= 0) {
        triggerHaptic('error');
      }
      return next;
    };

    syncTimerFromClock();
    const timer = setInterval(() => {
      if (syncTimerFromClock() <= 0) {
        clearInterval(timer);
      }
    }, 1000);

    const handleVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        syncTimerFromClock();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibilityOrFocus);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibilityOrFocus);
      }
    };
  }, [computeRemainingSeconds]);

  useEffect(() => {
    if (!showCancelConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCancelling) {
        setCancelError(null);
        setShowCancelConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCancelConfirm, isCancelling]);

  const minutes = Math.floor(secondsRemaining / 60);
  const seconds = secondsRemaining % 60;
  const timeFormatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  const copyToClipboard = async (text: string, accountId: string) => {
    triggerHaptic('success');
    await safeCopyText(text);
    setCopiedAccountId(accountId);
    setTimeout(() => setCopiedAccountId(null), 2000);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMessage(null);
    const selected = e.target.files?.[0];
    if (!selected) return;

    let processedFile: File | Blob = selected;
    if (selected.type.startsWith('image/')) {
      try {
        processedFile = await compressImageFile(selected, {
          maxDimension: 1200,
          quality: 0.85,
          mimeType: 'image/jpeg',
        });
      } catch {
        processedFile = selected;
      }
    }

    // Check size limit: 5MB after compression
    if (processedFile.size > 5 * 1024 * 1024) {
      triggerHaptic('warning');
      setErrorMessage(t('fileSizeError'));
      return;
    }

    // Check mime type
    const validTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (!validTypes.includes(processedFile.type) && !validTypes.includes(selected.type)) {
      triggerHaptic('warning');
      setErrorMessage(t('fileTypeError'));
      return;
    }

    triggerHaptic('selection');
    const finalFile =
      processedFile instanceof File
        ? processedFile
        : new File([processedFile], selected.name.replace(/\.[^/.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    setFile(finalFile);
    if (finalFile.size <= 1_200_000) {
      void blobToDataUrl(finalFile)
        .then((encoded) => {
          if (encoded) setDraftReceiptDataUrl(encoded);
        })
        .catch(() => { });
    } else {
      setDraftReceiptDataUrl(undefined);
    }
  };

  const handleRemoveFile = () => {
    triggerHaptic('light');
    setFile(null);
    setPreviewUrl(null);
    setDraftReceiptDataUrl(undefined);
  };

  const calculateSha256 = async (blob: Blob): Promise<string> => {
    const buffer = await blob.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  };

  const handleSubmitProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setErrorMessage(t('uploadProof'));
      return;
    }

    const customName = fullNameInput.trim();
    const phone = phoneInput.trim();
    const normalizedPhoneDigits = phone.replace(/[\s\-()]/g, '');

    if (!customName && !phone) {
      setErrorMessage(t('contactRequiredError'));
      return;
    }

    if (!customName) {
      setErrorMessage(t('nameRequiredError'));
      return;
    }

    if (!phone) {
      setErrorMessage(t('phoneRequiredError'));
      return;
    }

    if (!/^\+?\d{7,15}$/.test(normalizedPhoneDigits)) {
      setErrorMessage(t('phoneInvalidError'));
      return;
    }

    // Automatically take the verified Telegram username or ID
    const verifiedIdentity = autoTelegramHandle
      ? `${autoTelegramHandle} (TG: ${autoTelegramId || 'Verified'})`
      : autoTelegramId
        ? `TG: ${autoTelegramId}`
        : customName || 'Authenticated Player';

    // Construct tamper-proof combined reference with verified Telegram identity, required Full Name, and Phone Number
    const referenceParts = [
      verifiedIdentity,
      customName && customName !== verifiedIdentity ? customName : null,
      phone ? `Phone: ${phone}` : null,
    ].filter(Boolean);
    const combinedReference = referenceParts.join(' • ');

    triggerHaptic('medium');
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      // 1. Calculate SHA-256 hash of the evidence file
      const sha256 = await calculateSha256(file);

      // 2. Request presigned upload URL from server
      const presign = await api.getPresignedUploadUrl(file.name, file.type);

      // 3. Upload file directly to presigned URL
      await api.uploadFileToPresignedUrl(presign.uploadUrl, file, file.type);

      // 5. Submit payment evidence transactionally
      const submission = await api.submitPayment(reservation.id, {
        storageKey: presign.storageKey,
        originalFilename: file.name,
        mimeType: file.type,
        fileSizeBytes: file.size,
        fileSha256: sha256,
        paymentReference: combinedReference,
      });

      triggerHaptic('success');
      clearHoldDraft(reservation.id);
      if (typeof window !== 'undefined' && window.Telegram?.WebApp?.disableClosingConfirmation) {
        window.Telegram.WebApp.disableClosingConfirmation();
      }
      onPaymentSubmitted(submission.submissionId);
    } catch (err: unknown) {
      triggerHaptic('error');
      const msg = err instanceof Error ? err.message : 'Failed to submit payment proof';
      setErrorMessage(msg);
      setIsSubmitting(false);
    }
  };

  const handleRequestCancel = () => {
    triggerHaptic('light');
    setCancelError(null);
    setShowCancelConfirm(true);
  };

  const handleCloseCancelModal = () => {
    if (isCancelling) return;
    setCancelError(null);
    setShowCancelConfirm(false);
  };

  const handleConfirmCancelReservation = async () => {
    triggerHaptic('medium');
    setIsCancelling(true);
    setCancelError(null);
    try {
      await api.cancelReservation(reservation.id);
      clearHoldDraft(reservation.id);
      if (typeof window !== 'undefined' && window.Telegram?.WebApp?.disableClosingConfirmation) {
        window.Telegram.WebApp.disableClosingConfirmation();
      }
      setShowCancelConfirm(false);
      onHoldCancelled();
    } catch (err: unknown) {
      triggerHaptic('error');
      const msg = err instanceof Error ? err.message : 'Failed to cancel hold';
      setCancelError(msg);
      setIsCancelling(false);
    }
  };

  const unitPriceMinor = reservation.lottery?.ticketPriceMinor
    ? Number(reservation.lottery.ticketPriceMinor)
    : reservation.unitPriceMinor
      ? Number(reservation.unitPriceMinor)
      : reservation.items?.[0]?.unitPriceMinor
        ? Number(reservation.items[0].unitPriceMinor)
        : Number(reservation.totalAmountMinor) / Math.max(1, reservation.ticketCount);
  const unitPriceEtb = (unitPriceMinor / 100).toFixed(2);
  const amountEtb = (Number(reservation.totalAmountMinor) / 100).toFixed(2);
  const isUrgent = secondsRemaining < 120 && secondsRemaining > 0;
  const isExpired = secondsRemaining === 0;

  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-4 sm:space-y-5 text-slate-100 pb-36 sm:pb-44 select-none">
      {/* Hold Notice Card with Countdown */}
      <div
        className={`ticket-stub p-4 sm:p-5 transition-all shadow-xl ${isExpired
          ? 'border-rose-500/50 bg-rose-950/20'
          : isUrgent
            ? 'border-amber-500/50 bg-amber-950/20 animate-pulse'
            : 'border-[#1a2d24] bg-gradient-to-br from-[#0c251b] via-[#0e1724] to-[#121c2c]'
          }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <div
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-2xl flex items-center justify-center shrink-0 ${isExpired
                ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                : isUrgent
                  ? 'fulus-icon-box-amber'
                  : 'fulus-icon-box-green'
                }`}
            >
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-extrabold text-white leading-tight font-display">
                {isExpired ? t('statusExpired') : t('holdTimeRemaining')}
              </h3>
              <p className="text-[11px] sm:text-xs text-white/90 mt-0.5">{t('holdNotice')}</p>
            </div>
          </div>

          <div
            className={`text-xl sm:text-2xl font-black font-mono tracking-tight shrink-0 px-2.5 py-1 rounded-xl bg-[#080b10] border border-[#1a2230] ${isExpired ? 'text-rose-400' : isUrgent ? 'text-amber-400' : 'text-fulus-green'
              }`}
          >
            {timeFormatted}
          </div>
        </div>

        <div className="ticket-notch-divider" />

        {/* Selected numbers chips & total price breakdown */}
        <div className="flex items-center justify-between gap-3 text-xs sm:text-sm">
          <div className="text-white/90 flex items-center flex-wrap gap-1.5 min-w-0">
            <span className="font-semibold text-slate-300 shrink-0">
              Tickets ({reservation.ticketCount} × {unitPriceEtb} ETB):
            </span>
            <span className="text-white font-mono font-bold">
              [ {reservation.items.map((i) => i.numberValueSnapshot).join(', ')} ]
            </span>
          </div>
          <span className="font-black text-fulus-green text-base sm:text-lg font-mono shrink-0">
            {amountEtb} ETB
          </span>
        </div>
      </div>


      {/* Official Bank & Telebirr Accounts */}
      <div className="fulus-card p-4 sm:p-5 space-y-3.5 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2 font-display">
            <ShieldCheck className="w-4 h-4 text-fulus-green" />
            {t('paymentInstructions')}
          </h3>
          <span className="text-xs font-mono font-bold text-fulus-green bg-fulus-green/10 px-2.5 py-1 rounded-lg border border-fulus-green/20">
            {amountEtb} ETB
          </span>
        </div>

        {paymentData.accounts.map((acc, idx) => {
          const isCopied = copiedAccountId === acc.id || copiedAccountId === String(idx);
          const cleanNumber = acc.accountNumber.replace(/\s+/g, '');
          const isTelebirr = acc.type === 'telebirr' || /telebirr|phone|mobile/i.test(acc.title);
          const isBank = !isTelebirr;

          return (
            <div
              key={acc.id || idx}
              className="p-3.5 sm:p-4 rounded-2xl bg-[#131923] border border-fulus-border flex items-center justify-between gap-3 transition-colors hover:border-[#1e293b]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`p-2 sm:p-2.5 rounded-xl shrink-0 ${isBank
                    ? 'bg-purple-500/15 text-purple-400'
                    : isTelebirr
                      ? 'bg-blue-500/15 text-blue-400'
                      : 'bg-emerald-500/15 text-emerald-400'
                    }`}
                >
                  {isBank ? (
                    <CreditCard className="w-5 h-5" />
                  ) : isTelebirr ? (
                    <Phone className="w-5 h-5" />
                  ) : (
                    <Building2 className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <span className="text-sm font-bold text-white block truncate">{acc.title}</span>
                  <span className="text-sm font-mono font-semibold text-slate-200 block truncate">
                    {acc.accountNumber}
                  </span>
                  {acc.accountName && (
                    <span className="text-xs text-white/90 block truncate mt-0.5">{acc.accountName}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => copyToClipboard(cleanNumber, acc.id || String(idx))}
                className="fulus-btn-primary py-2 px-3.5 text-xs font-bold active:scale-95 shrink-0"
                title={`Copy ${acc.title}`}
                aria-label={`Copy ${acc.title}`}
              >
                {isCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
          );
        })}

        {paymentData.note && (
          <div className="p-2.5 rounded-xl bg-[#0b0e14] border border-fulus-border/60 text-[11px] text-white/90 flex items-start gap-2">
            <span className="text-fulus-green font-bold shrink-0">ℹ</span>
            <span className="leading-relaxed">
              {paymentData.note.replace(/Please include your reservation code in deposit description\.?/gi, 'Please upload your payment screenshot after completing transfer.').trim()}
            </span>
          </div>
        )}
      </div>

      {/* Upload Payment Evidence Form */}
      <form onSubmit={handleSubmitProof} noValidate className="fulus-card p-4 sm:p-5 space-y-4 shadow-xl">
        <div>
          <h3 className="text-xs sm:text-sm font-extrabold text-white flex items-center gap-2 font-display">
            <UploadCloud className="w-4 h-4 text-fulus-green" />
            {t('uploadProof')}
          </h3>
          <p className="text-[11px] sm:text-xs text-white/90 mt-0.5">{t('uploadHint')}</p>
        </div>

        {/* File Picker Card with Mobile Live Preview */}
        <label className="block relative border-2 border-dashed border-fulus-border hover:border-fulus-green rounded-2xl p-4 sm:p-6 text-center cursor-pointer transition-colors bg-[#080b10] active:scale-[0.99]">
          <input
            type="file"
            accept="image/*,application/pdf"
            onChange={handleFileChange}
            className="hidden"
            disabled={isSubmitting || isExpired}
          />
          {file ? (
            <div className="flex flex-col items-center justify-center space-y-2 text-fulus-green">
              {previewUrl ? (
                <div className="relative group max-h-36 overflow-hidden rounded-xl border border-[#1a2230]">
                  <img
                    src={previewUrl}
                    alt="Receipt preview"
                    className="max-h-36 object-contain rounded-xl"
                  />
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    <Eye className="w-5 h-5 text-white" />
                  </div>
                </div>
              ) : (
                <FileCheck className="w-8 h-8" />
              )}
              <span className="text-xs font-bold text-white max-w-xs truncate">{file.name}</span>
              <span className="text-[10px] text-white/90">
                {(file.size / 1024).toFixed(1)} KB • Tap to change
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  handleRemoveFile();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-300 text-[10px] font-bold hover:bg-rose-500/25 transition-colors mt-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center space-y-2 text-white/90 py-2">
              <div className="w-10 h-10 rounded-full bg-[#131923] flex items-center justify-center text-fulus-green">
                <UploadCloud className="w-5 h-5" />
              </div>
              <span className="text-xs font-bold text-slate-300">
                Tap to capture or upload receipt screenshot
              </span>
              <span className="text-[10px] text-white/90">
                Supports JPEG, PNG, WebP or PDF (max 5 MB)
              </span>
            </div>
          )}
        </label>

        {/* Customer Contact Details (Structured & Clean) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-[#080b10]/90 border border-[#1a2230] space-y-3 shadow-inner">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* Full Name */}
            <div>
              <label className="block text-xs font-bold text-white uppercase tracking-wider mb-1.5 flex items-center justify-between">
                <span>{t('fullNameLabel')}</span>
                <span
                  className={`text-xs font-bold lowercase font-mono ${
                    fullNameInput.trim() ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {t('requiredBadge')}
                </span>
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-white/90 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={fullNameInput}
                  onChange={(e) => {
                    hasUserEditedNameRef.current = true;
                    setFullNameInput(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={t('namePlaceholder')}
                  className={`w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0c1017] border text-xs sm:text-sm text-white placeholder-white focus:outline-none focus:border-emerald-500 font-medium transition-colors ${
                    !fullNameInput.trim() && errorMessage ? 'border-rose-500/60' : 'border-fulus-border'
                  }`}
                  disabled={isSubmitting || isExpired}
                />
              </div>
            </div>

            {/* Phone Number */}
            <div>
              <label className="block text-xs font-bold text-white uppercase tracking-wider mb-1.5 flex items-center justify-between">
                <span>{t('phoneNumberLabel')}</span>
                <span
                  className={`text-xs font-bold lowercase font-mono ${
                    phoneInput.trim() ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {t('requiredBadge')}
                </span>
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-white/90 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  required
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={t('phonePlaceholder')}
                  className={`w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0c1017] border text-xs sm:text-sm text-white placeholder-white focus:outline-none focus:border-emerald-500 font-mono font-medium transition-colors ${
                    !phoneInput.trim() && errorMessage ? 'border-rose-500/60' : 'border-fulus-border'
                  }`}
                  disabled={isSubmitting || isExpired}
                />
              </div>
            </div>
          </div>
        </div>

        {errorMessage && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={!file || isSubmitting || isExpired}
          className="fulus-btn-primary w-full py-3.5 rounded-2xl text-xs sm:text-sm active:scale-98 shadow-xl"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
              <span>{t('submitting')}</span>
            </>
          ) : (
            <span>{t('submitPayment')}</span>
          )}
        </button>

        {/* Cancel hold button */}
        <div className="pt-2">
          <button
            type="button"
            onClick={handleRequestCancel}
            disabled={isCancelling || isSubmitting}
            className="w-full py-3 px-4 rounded-2xl bg-rose-500/10 hover:bg-rose-500/20 active:bg-rose-500/25 border border-rose-500/25 hover:border-rose-500/40 text-rose-300 hover:text-rose-200 transition-all text-xs font-bold inline-flex items-center justify-center gap-2 active:scale-98 disabled:opacity-40"
          >
            {isCancelling ? (
              <Loader2 className="w-4 h-4 animate-spin text-rose-400" />
            ) : (
              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{t('cancelHold')}</span>
          </button>
        </div>
      </form>

      {/* Custom Minimal & Informative Hold Cancel Confirmation Modal */}
      {showCancelConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-hold-dialog-title"
          onClick={handleCloseCancelModal}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-3 sm:p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-[#0d131d] border border-[#1e293b] shadow-2xl p-5 space-y-4 text-slate-100"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                  <XCircle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h4
                    id="cancel-hold-dialog-title"
                    className="text-sm sm:text-base font-extrabold text-white leading-tight font-display"
                  >
                    {t('cancelConfirmTitle')}
                  </h4>
                  <p className="text-[11px] font-mono text-white/90 mt-0.5">
                    {amountEtb} ETB • {reservation.ticketCount}{' '}
                    {reservation.ticketCount === 1 ? 'ticket' : 'tickets'}
                  </p>
                </div>
              </div>

              {!isExpired && (
                <span
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold border shrink-0 ${isUrgent
                    ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                    : 'bg-[#080b10] border-[#1a2230] text-fulus-green'
                    }`}
                >
                  {timeFormatted}
                </span>
              )}
            </div>

            {/* Compact number preview + informative message */}
            <div className="rounded-2xl bg-[#080b10] border border-[#1a2230] p-3 space-y-2">
              {reservation.items.length > 0 && (
                <div className="flex items-center flex-wrap gap-1.5">
                  {reservation.items.slice(0, 6).map((item) => (
                    <span
                      key={item.id || item.numberValueSnapshot}
                      className="px-2 py-0.5 rounded-lg bg-[#131923] border border-[#1e293b] text-[11px] font-mono font-bold text-white"
                    >
                      #{item.numberValueSnapshot}
                    </span>
                  ))}
                  {reservation.items.length > 6 && (
                    <span className="text-[11px] font-mono font-semibold text-white/90 px-1">
                      +{reservation.items.length - 6} more
                    </span>
                  )}
                </div>
              )}
              <p className="text-xs text-slate-300 leading-relaxed">
                {t('cancelConfirmBody', { count: reservation.ticketCount })}
              </p>
            </div>

            {cancelError && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{cancelError}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleCloseCancelModal}
                disabled={isCancelling}
                className="py-3 px-3 rounded-2xl bg-[#131923] hover:bg-[#1a2230] border border-[#243044] text-slate-200 font-bold text-xs transition-all active:scale-98 disabled:opacity-50"
              >
                {t('cancelKeepHold')}
              </button>
              <button
                type="button"
                onClick={handleConfirmCancelReservation}
                disabled={isCancelling}
                className="py-3 px-3 rounded-2xl bg-rose-500 hover:bg-rose-600 text-white font-extrabold text-xs shadow-lg shadow-rose-500/25 inline-flex items-center justify-center gap-1.5 transition-all active:scale-98 disabled:opacity-60"
              >
                {isCancelling && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                <span>{t('cancelReleaseNow')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ample bottom spacer to ensure clearance above the floating bottom dock navigation */}
      <div className="h-16 sm:h-20" aria-hidden="true" />
    </div>
  );
};

