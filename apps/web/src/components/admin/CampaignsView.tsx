import React, { useState, useEffect, useCallback } from 'react';
import {
  Layers,
  Plus,
  Play,
  Pause,
  StopCircle,
  Archive,
  Ban,
  Search,
  RefreshCw,
  AlertCircle,
  CheckCircle,
  Grid,
  X,
  Loader2,
  Send,
  Trophy,
  Upload,
  ShieldCheck,
  Trash2,
  Clock,
  Edit3,
  Video,
  Eye,
  Ticket,
  Radio,
  FileSpreadsheet,
  User,
} from 'lucide-react';
import { api, ApiError, peekCached } from '../../api/client.js';
import { AdminLottery, PaymentAccount, StructuredPaymentInstructions } from '../../types/index.js';
import { CustomLoader } from '../CustomLoader.js';
import { ConfirmDialog, ConfirmDialogTone } from '../ConfirmDialog.js';
import { exportCampaignApprovedExcel } from '../../utils/excelExport.js';
import {
  compressImageFile,
  createUploadFile,
  DeviceFileReadError,
  isValidImageSelection,
  readSelectedFileIntoMemory,
} from '../../utils/imageCompressor.js';

interface CampaignsViewProps {
  onInspectInventory: (lotteryId: string, title: string) => void;
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({ onInspectInventory }) => {
  const [campaigns, setCampaigns] = useState<AdminLottery[]>(
    () => peekCached<AdminLottery[]>('admin_lotteries_ALL') ?? [],
  );
  const [isLoading, setIsLoading] = useState(
    () => (peekCached<AdminLottery[]>('admin_lotteries_ALL') ?? []).length === 0,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [exportingLotteryId, setExportingLotteryId] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    tone: ConfirmDialogTone;
    title: string;
    description: string;
    confirmLabel: string;
    showCancel?: boolean;
    inputLabel?: string;
    inputPlaceholder?: string;
    inputRequired?: boolean;
    error?: string | null;
    onConfirm: (inputValue?: string) => Promise<void> | void;
  } | null>(null);
  const [isModalProcessing, setIsModalProcessing] = useState(false);

  // Filter state
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Create Campaign Modal
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newPrize, setNewPrize] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPriceEtb, setNewPriceEtb] = useState('100');
  const [newStart, setNewStart] = useState('0');
  const [newEnd, setNewEnd] = useState('1999');
  const [newHoldMinutes, setNewHoldMinutes] = useState('10');
  const [paymentAccounts, setPaymentAccounts] = useState<PaymentAccount[]>([
    {
      id: 'acc-1',
      type: 'bank',
      title: 'Commercial Bank of Ethiopia (CBE)',
      accountNumber: '',
      accountName: 'Abera Hailu House Equb Official CBE Account',
    },
  ]);
  const [paymentNote, setPaymentNote] = useState<string>(
    'Please upload your payment screenshot after completing transfer.',
  );

  const handleUpdateAccount = (
    id: string,
    field: keyof PaymentAccount,
    value: string,
  ) => {
    setPaymentAccounts((prev) =>
      prev.map((acc) => {
        if (acc.id !== id) return acc;
        const updated = { ...acc, [field]: value };
        if (field === 'title') {
          updated.type = /telebirr|phone|mobile/i.test(value) ? 'telebirr' : 'bank';
        }
        return updated;
      }),
    );
  };

  const handleAddAccount = () => {
    if (paymentAccounts.length >= 4) return;
    const newId = `acc-${Date.now()}`;
    const nextDefaultTitle = paymentAccounts.length === 1 ? 'Telebirr SuperApp Transfer' : '';
    const nextDefaultNumber = paymentAccounts.length === 1 ? '' : '';
    const nextDefaultName = paymentAccounts.length === 1 ? 'Abera Hailu House Equb Official Telebirr' : '';
    const isTelebirr = /telebirr|phone|mobile/i.test(nextDefaultTitle);
    const newAcc: PaymentAccount = {
      id: newId,
      type: isTelebirr ? 'telebirr' : 'bank',
      title: nextDefaultTitle,
      accountNumber: nextDefaultNumber,
      accountName: nextDefaultName,
    };
    setPaymentAccounts((prev) => [...prev, newAcc]);
  };

  const handleRemoveAccount = (id: string) => {
    setPaymentAccounts((prev) => prev.filter((acc) => acc.id !== id));
  };
  const [newImageUrl, setNewImageUrl] = useState<string>('');
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [publishImmediately, setPublishImmediately] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  /**
   * Shared upload pipeline for Create and Edit modals:
   * Immediately reads and buffers the selected File into RAM inside the change handler
   * before creating previews, compressing, or running any async network calls.
   */
  const processAndUploadCampaignImage = async (
    e: React.ChangeEvent<HTMLInputElement>,
    options: {
      campaignId?: string;
      clearImageOnError: boolean;
      setUploading: (v: boolean) => void;
      setError: (msg: string | null) => void;
      setPreviewUrl: (url: string | null) => void;
      setImageUrl: (url: string) => void;
    },
  ) => {
    const inputEl = e.currentTarget || e.target;
    const file = inputEl?.files?.[0];
    if (!file) {
      console.info('[ImageUpload] Picker closed without selecting a file (cancelled)');
      return;
    }

    if (!isValidImageSelection(file)) {
      options.setError('Selected file must be an image (PNG, JPG, WebP, GIF, AVIF, or SVG)');
      try {
        inputEl.value = '';
      } catch {
        // ignore
      }
      return;
    }

    // Start reading/pinning the file handle synchronously BEFORE scheduling React state re-renders
    const readPromise = readSelectedFileIntoMemory(file);

    options.setUploading(true);
    options.setError(null);

    let tempBlobUrl: string | null = null;

    try {
      // 1. Read & buffer raw bytes immediately BEFORE any preview, compression, or network I/O
      let buffered: Awaited<ReturnType<typeof readSelectedFileIntoMemory>>;
      try {
        buffered = await readPromise;
      } catch (readErr) {
        // Last-resort native browser FormData stream attempt if OS reported file size > 0
        // (Chromium's C++ multipart stream can sometimes read descriptors blocked in JS FileReader)
        if (file.size > 0 && readErr instanceof DeviceFileReadError) {
          console.warn('[ImageUpload] JS readers blocked on non-empty File; attempting direct native FormData upload fallback...');
          try {
            const directRes = await api.uploadCampaignImageDirectFormData(
              file,
              file.name || 'campaign.jpg',
              options.campaignId,
            );
            if (directRes?.url) {
              options.setImageUrl(directRes.url);
              options.setPreviewUrl(null);
              return;
            }
          } catch (directErr) {
            console.warn('[ImageUpload] Direct native FormData fallback also failed:', directErr);
          }
        }
        throw readErr;
      }

      // 2. Instant preview created safely from the detached in-memory Blob (never raw File)
      try {
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          tempBlobUrl = URL.createObjectURL(buffered.blob);
          options.setPreviewUrl(tempBlobUrl);
        }
      } catch {
        // ignore preview failure
      }

      // 3. Compress/resize in-memory Blob while preserving JPEG/PNG/WebP MIME type
      const optimizedBlob = await compressImageFile(buffered.blob, {
        maxDimension: 1200,
        quality: 0.85,
      });

      if (optimizedBlob.size > 10 * 1024 * 1024) {
        options.setError('Image file is too large (maximum limit is 10MB)');
        options.setPreviewUrl(null);
        return;
      }

      // 4. Wrap as a File preserving original filename + correct MIME type, then upload
      const finalMime = optimizedBlob.type || buffered.mimeType;
      const uploadFile = createUploadFile(optimizedBlob, buffered.filename, finalMime);
      const uploadRes = await api.uploadCampaignImage(uploadFile, buffered.filename, options.campaignId);
      options.setImageUrl(uploadRes.url);
      options.setPreviewUrl(null);
    } catch (err: unknown) {
      console.error('[ImageUpload] Campaign image upload failed:', err);
      options.setPreviewUrl(null);
      if (options.clearImageOnError) {
        options.setImageUrl('');
      }
      const rawMsg = err instanceof Error ? err.message : '';
      if (
        err instanceof DeviceFileReadError ||
        rawMsg.includes('DEVICE_FILE_READ_ERROR') ||
        rawMsg.includes('NotReadableError')
      ) {
        options.setError(
          'Could not read the selected photo from device storage (NotReadableError). ' +
            'Try tapping "From Files" to pick from Downloads/Gallery, or paste the image URL directly below. [DEVICE_FILE_READ_ERROR]',
        );
      } else if (rawMsg === 'Failed to fetch' || rawMsg === 'NetworkError') {
        options.setError(
          'Backend connection failed. The server may be waking up from sleep. Please wait 10 seconds and try uploading again.',
        );
      } else {
        options.setError(rawMsg || 'Failed to upload image file to Supabase Storage');
      }
    } finally {
      if (tempBlobUrl) {
        setTimeout(() => {
          try {
            URL.revokeObjectURL(tempBlobUrl!);
          } catch {
            // ignore
          }
        }, 1500);
      }
      options.setUploading(false);
      // Always reset input value AFTER reading finishes so user can re-pick the same file on retry
      try {
        if (inputEl) inputEl.value = '';
      } catch {
        // ignore
      }
    }
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await processAndUploadCampaignImage(e, {
      clearImageOnError: true,
      setUploading: setIsUploadingImage,
      setError: setCreateError,
      setPreviewUrl: setLocalPreviewUrl,
      setImageUrl: setNewImageUrl,
    });
  };

  const handleInputFocus = (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setTimeout(() => {
      e.target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 200);
  };

  // Edit Campaign Modal state
  const [editingLottery, setEditingLottery] = useState<AdminLottery | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editPrize, setEditPrize] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPriceEtb, setEditPriceEtb] = useState('100');
  const [editHoldMinutes, setEditHoldMinutes] = useState('10');
  const [editImageUrl, setEditImageUrl] = useState('');
  const [localEditPreviewUrl, setLocalEditPreviewUrl] = useState<string | null>(null);
  const [isUploadingEditImage, setIsUploadingEditImage] = useState(false);
  const [editPaymentAccounts, setEditPaymentAccounts] = useState<PaymentAccount[]>([]);
  const [editPaymentNote, setEditPaymentNote] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Manual Draw Modal state
  const [manualDrawLottery, setManualDrawLottery] = useState<AdminLottery | null>(null);
  const [drawWinningNumber, setDrawWinningNumber] = useState('');
  const [drawWinnerName, setDrawWinnerName] = useState('');
  const [drawExtraWinners, setDrawExtraWinners] = useState<
    Array<{ ticketNumber: string; winnerName: string; prizeLabel: string }>
  >([]);
  const [drawPrizeLabel, setDrawPrizeLabel] = useState('');
  const [drawLiveUrl, setDrawLiveUrl] = useState('');
  const [isSavingLiveUrl, setIsSavingLiveUrl] = useState(false);
  const [drawVideoFile, setDrawVideoFile] = useState<File | null>(null);
  const [isSubmittingDraw, setIsSubmittingDraw] = useState(false);
  const [drawSubmitError, setDrawSubmitError] = useState<string | null>(null);
  const [drawUploadProgress, setDrawUploadProgress] = useState<string | null>(null);

  // Edit Winners Modal state (for COMPLETED campaigns)
  const [editWinnersLottery, setEditWinnersLottery] = useState<AdminLottery | null>(null);
  const [editWinnerNumber, setEditWinnerNumber] = useState('');
  const [editWinnerName, setEditWinnerName] = useState('');
  const [editWinnerPrize, setEditWinnerPrize] = useState('');
  const [editExtraWinners, setEditExtraWinners] = useState<
    Array<{ ticketNumber: string; winnerName: string; prizeLabel: string }>
  >([]);
  const [isSavingWinners, setIsSavingWinners] = useState(false);
  const [editWinnersError, setEditWinnersError] = useState<string | null>(null);

  // Standalone Upload / Replace Draw Video Modal state
  const [uploadVideoLottery, setUploadVideoLottery] = useState<AdminLottery | null>(null);
  const [videoFileToUpload, setVideoFileToUpload] = useState<File | null>(null);
  const [isUploadingVideoStandalone, setIsUploadingVideoStandalone] = useState(false);
  const [uploadVideoStandaloneError, setUploadVideoStandaloneError] = useState<string | null>(null);

  // Preview Video Modal state
  const [previewVideoModal, setPreviewVideoModal] = useState<{ url: string; title: string } | null>(null);

  const handleOpenEdit = (camp: AdminLottery) => {
    setEditingLottery(camp);
    setEditTitle(camp.title);
    setEditPrize(camp.prizeDescription || '');
    setEditDesc(camp.description || '');
    setEditPriceEtb((Number(camp.ticketPriceMinor || 0) / 100).toFixed(2));
    setEditHoldMinutes(String(camp.holdMinutes || 10));
    setEditImageUrl(camp.imageUrl || '');
    setLocalEditPreviewUrl(null);
    setUpdateError(null);
    try {
      if (camp.paymentInstructions) {
        const parsed = JSON.parse(camp.paymentInstructions);
        if (parsed && Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
          setEditPaymentAccounts(parsed.accounts);
          setEditPaymentNote(parsed.note || '');
          return;
        }
      }
    } catch {
      // fallback
    }
    setEditPaymentAccounts(paymentAccounts);
    setEditPaymentNote(paymentNote);
  };

  const handleEditImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await processAndUploadCampaignImage(e, {
      campaignId: editingLottery?.id,
      clearImageOnError: false,
      setUploading: setIsUploadingEditImage,
      setError: setUpdateError,
      setPreviewUrl: setLocalEditPreviewUrl,
      setImageUrl: setEditImageUrl,
    });
  };

  const handleUpdateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLottery) return;
    setUpdateError(null);
    setIsUpdating(true);

    const priceMinor = Math.round(parseFloat(editPriceEtb) * 100);
    const holdMins = parseInt(editHoldMinutes, 10);

    if (isNaN(priceMinor) || priceMinor <= 0) {
      setUpdateError('Invalid ticket price');
      setIsUpdating(false);
      return;
    }

    if (isNaN(holdMins) || holdMins < 1 || holdMins > 60) {
      setUpdateError('Hold time must be between 1 and 60 minutes');
      setIsUpdating(false);
      return;
    }

    const paymentPayload: StructuredPaymentInstructions = {
      accounts: editPaymentAccounts.map((acc) => ({
        id: acc.id,
        type: acc.type,
        title: acc.title.trim(),
        accountNumber: acc.accountNumber.trim(),
        accountName: acc.accountName.trim(),
      })),
      note: editPaymentNote.trim() || undefined,
    };

    try {
      await api.updateAdminLottery(editingLottery.id, {
        title: editTitle.trim(),
        prizeDescription: editPrize.trim(),
        description: editDesc.trim() || undefined,
        ticketPriceMinor: priceMinor,
        holdMinutes: holdMins,
        imageUrl: editImageUrl.trim() || null,
        paymentInstructions: JSON.stringify(paymentPayload),
      });

      setActionSuccess('Campaign prize and details updated successfully!');
      setEditingLottery(null);
      await fetchCampaigns();
    } catch (err: unknown) {
      setUpdateError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setIsUpdating(false);
    }
  };

  const fetchCampaigns = useCallback(async (useCache = false) => {
    if (!useCache && campaigns.length === 0) {
      setIsLoading(true);
    } else if (!useCache) {
      setIsRefreshing(true);
    }
    try {
      const data = await api.getAdminLotteries(undefined, { forceRefresh: !useCache });
      setCampaigns(Array.isArray(data) ? data : []);
      setError(null);
    } catch (err: unknown) {
      if (campaigns.length === 0) {
        setError(err instanceof Error ? err.message : 'Failed to fetch campaigns');
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [campaigns.length]);

  useEffect(() => {
    void fetchCampaigns(true);
  }, []);

  const openActionModal = (
    cfg: NonNullable<typeof confirmModal>,
  ) => {
    setConfirmModal({ ...cfg, error: null });
  };

  const runCampaignAction = async (
    id: string,
    fn: () => Promise<unknown>,
    successMsg: string,
    closeModal = true,
  ) => {
    setActionLoadingId(id);
    setActionSuccess(null);
    setError(null);
    if (closeModal) setIsModalProcessing(true);
    try {
      await fn();
      if (closeModal) setConfirmModal(null);
      setActionSuccess(successMsg);
      await fetchCampaigns();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action failed';
      if (closeModal && confirmModal) {
        setConfirmModal((prev) => (prev ? { ...prev, error: msg } : null));
      } else {
        setError(msg);
      }
    } finally {
      setIsModalProcessing(false);
      setActionLoadingId(null);
    }
  };

  const handlePublish = (id: string, title?: string) => {
    openActionModal({
      tone: 'emerald',
      title: 'Publish campaign?',
      description: `${title ? `"${title}" will ` : 'This will '}generate ticket numbers and open sales immediately.`,
      confirmLabel: 'Publish & Open',
      onConfirm: () =>
        runCampaignAction(id, () => api.publishLottery(id), 'Campaign published and sales opened.'),
    });
  };

  const handlePause = (id: string, title?: string) => {
    openActionModal({
      tone: 'amber',
      title: 'Pause ticket sales?',
      description: `${title ? `Temporarily pause "${title}"? ` : ''}Players cannot create new holds until you resume.`,
      confirmLabel: 'Pause Sales',
      onConfirm: () => runCampaignAction(id, () => api.pauseLottery(id), 'Campaign paused.'),
    });
  };

  const handleResume = (id: string, title?: string) => {
    openActionModal({
      tone: 'emerald',
      title: 'Resume ticket sales?',
      description: `${title ? `"${title}" will ` : 'This campaign will '}re-open for players immediately.`,
      confirmLabel: 'Resume Sales',
      onConfirm: () => runCampaignAction(id, () => api.resumeLottery(id), 'Campaign resumed.'),
    });
  };

  const handleClose = (id: string, title?: string) => {
    openActionModal({
      tone: 'blue',
      title: 'Close ticket sales?',
      description: `${title ? `Stop ticket sales for "${title}"? ` : ''}No new holds can be made once closed.`,
      confirmLabel: 'Close Sales',
      onConfirm: () =>
        runCampaignAction(id, () => api.closeLottery(id), 'Campaign closed for ticket sales.'),
    });
  };

  const handleSyncChannel = async (id: string) => {
    setActionLoadingId(id);
    setActionSuccess(null);
    setError(null);
    try {
      const res = await api.syncLotteryToChannel(id);
      if (res.channelConfigured === false) {
        openActionModal({
          tone: 'amber',
          title: 'Telegram Group / Channel Not Configured',
          description:
            'Go to Settings -> Telegram Channels, enter your group/channel username or ID (-100...), save settings, and verify the bot is an Administrator.',
          confirmLabel: 'Got it',
          showCancel: false,
          onConfirm: () => setConfirmModal(null),
        });
      } else if (!res.ok) {
        setError(res.message || 'Failed to sync to Telegram group/channel');
      } else {
        setActionSuccess(
          res.message || 'Telegram group/channel post synced with latest numbers and buyer phones (auto-deletes in 24h).',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync to Telegram channel');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCancel = (id: string, title?: string) => {
    openActionModal({
      tone: 'rose',
      title: 'Cancel campaign?',
      description: `${title ? `Cancel "${title}" and ` : 'Cancelling '}creates refund records for confirmed buyers.`,
      confirmLabel: 'Cancel Campaign',
      inputLabel: 'Cancellation Reason',
      inputPlaceholder: 'e.g. Postponed or minimum tickets not reached',
      inputRequired: true,
      onConfirm: (reason) =>
        runCampaignAction(id, () => api.cancelLottery(id, reason || 'Cancelled by admin'), 'Campaign cancelled.'),
    });
  };

  const handleArchive = (id: string, title?: string) => {
    openActionModal({
      tone: 'amber',
      title: 'Archive campaign?',
      description: `Move ${title ? `"${title}"` : 'this campaign'} to archived records.`,
      confirmLabel: 'Archive',
      onConfirm: () => runCampaignAction(id, () => api.archiveLottery(id), 'Campaign archived.'),
    });
  };

  const handleDeleteCampaign = (id: string, title: string) => {
    openActionModal({
      tone: 'rose',
      title: 'Delete campaign permanently?',
      description: `Permanently delete "${title}" and all its ticket records and image? This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      onConfirm: () =>
        runCampaignAction(id, async () => {
          await api.deleteLottery(id);
        }, 'Campaign permanently deleted.'),
    });
  };

  const handleOpenManualDraw = (camp: AdminLottery) => {
    setManualDrawLottery(camp);
    setDrawWinningNumber('');
    setDrawWinnerName('');
    setDrawExtraWinners([]);
    setDrawPrizeLabel(camp.prizeDescription || '');
    setDrawLiveUrl(camp.drawLiveUrl || '');
    setDrawVideoFile(null);
    setDrawSubmitError(null);
    setDrawUploadProgress(null);
  };

  const handleOpenEditWinners = (camp: AdminLottery) => {
    const primaryWinNum = camp.winningNumber ?? camp.latestDraw?.winningNumber;
    const allWinners = camp.latestDraw?.winners || [];
    const extra = allWinners
      .filter((w, idx) => idx > 0 || (primaryWinNum !== undefined && w.ticketNumber !== primaryWinNum))
      .map((w) => ({
        ticketNumber: String(w.ticketNumber),
        winnerName: w.winnerName,
        prizeLabel: w.prizeLabel || '',
      }));

    setEditWinnersLottery(camp);
    setEditWinnerNumber(primaryWinNum !== undefined && primaryWinNum !== null ? String(primaryWinNum) : '');
    setEditWinnerName(camp.latestDraw?.winnerName || allWinners[0]?.winnerName || '');
    setEditWinnerPrize(camp.latestDraw?.prizeLabel || camp.prizeDescription || '');
    setEditExtraWinners(extra);
    setEditWinnersError(null);
  };

  const handleEditWinnersSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editWinnersLottery) return;
    setEditWinnersError(null);

    const winningNum = parseInt(editWinnerNumber.trim(), 10);
    if (isNaN(winningNum)) {
      setEditWinnersError('Please enter a valid primary winning ticket number.');
      return;
    }
    if (winningNum < editWinnersLottery.numberStart || winningNum > editWinnersLottery.numberEnd) {
      setEditWinnersError(
        `Winning number #${winningNum} is outside the campaign range (#${editWinnersLottery.numberStart} – #${editWinnersLottery.numberEnd}).`,
      );
      return;
    }

    const parsedExtras: Array<{ ticketNumber: number; winnerName: string; prizeLabel?: string }> = [];
    for (const row of editExtraWinners) {
      const tStr = row.ticketNumber.trim();
      const nStr = row.winnerName.trim();
      if (!tStr && !nStr) continue;
      const tNum = parseInt(tStr, 10);
      if (isNaN(tNum) || tNum < editWinnersLottery.numberStart || tNum > editWinnersLottery.numberEnd) {
        setEditWinnersError(
          `Extra winner ticket #${tStr || '?'} must be within #${editWinnersLottery.numberStart} – #${editWinnersLottery.numberEnd}.`,
        );
        return;
      }
      if (!nStr) {
        setEditWinnersError(`Please enter the winner name for ticket #${tNum}.`);
        return;
      }
      parsedExtras.push({
        ticketNumber: tNum,
        winnerName: nStr,
        prizeLabel: row.prizeLabel.trim() || undefined,
      });
    }

    setIsSavingWinners(true);
    try {
      await api.updateLotteryWinners(editWinnersLottery.id, {
        winningNumber: winningNum,
        prizeLabel: editWinnerPrize.trim() || undefined,
        winnerName: editWinnerName.trim() || undefined,
        winners: parsedExtras.length > 0 ? parsedExtras : undefined,
      });
      setActionSuccess(`🏆 Draw winners updated for "${editWinnersLottery.title}".`);
      setEditWinnersLottery(null);
      await fetchCampaigns();
    } catch (err: unknown) {
      setEditWinnersError(err instanceof Error ? err.message : 'Failed to save winners');
    } finally {
      setIsSavingWinners(false);
    }
  };

  const handleExportExcel = async (camp: AdminLottery) => {
    setExportingLotteryId(camp.id);
    setError(null);
    try {
      const result = await exportCampaignApprovedExcel(camp.id);
      setActionSuccess(result.statusMessage);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export approved members to Excel');
    } finally {
      setExportingLotteryId(null);
    }
  };

  const handleSaveLiveUrlOnly = async () => {
    if (!manualDrawLottery) return;
    setIsSavingLiveUrl(true);
    setDrawSubmitError(null);
    try {
      await api.setLotteryLiveStream(manualDrawLottery.id, drawLiveUrl.trim());
      setActionSuccess(`🔴 Live stream link updated for "${manualDrawLottery.title}"! Mini app customers can now watch the draw live.`);
      await fetchCampaigns();
    } catch (err: unknown) {
      setDrawSubmitError(err instanceof Error ? err.message : 'Failed to save live stream URL');
    } finally {
      setIsSavingLiveUrl(false);
    }
  };

  const handleManualDrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualDrawLottery) return;
    setDrawSubmitError(null);

    const winningNum = parseInt(drawWinningNumber.trim(), 10);
    if (isNaN(winningNum)) {
      setDrawSubmitError('Please enter a valid winning ticket number.');
      return;
    }
    if (winningNum < manualDrawLottery.numberStart || winningNum > manualDrawLottery.numberEnd) {
      setDrawSubmitError(
        `Winning number #${winningNum} is outside the campaign range (#${manualDrawLottery.numberStart} – #${manualDrawLottery.numberEnd}).`,
      );
      return;
    }

    const parsedExtras: Array<{ ticketNumber: number; winnerName: string; prizeLabel?: string }> = [];
    for (const row of drawExtraWinners) {
      const tStr = row.ticketNumber.trim();
      const nStr = row.winnerName.trim();
      if (!tStr && !nStr) continue;
      const tNum = parseInt(tStr, 10);
      if (isNaN(tNum) || tNum < manualDrawLottery.numberStart || tNum > manualDrawLottery.numberEnd) {
        setDrawSubmitError(
          `Additional winner ticket #${tStr || '?'} is outside #${manualDrawLottery.numberStart} – #${manualDrawLottery.numberEnd}.`,
        );
        return;
      }
      if (!nStr) {
        setDrawSubmitError(`Please enter a winner name for ticket #${tNum}.`);
        return;
      }
      parsedExtras.push({
        ticketNumber: tNum,
        winnerName: nStr,
        prizeLabel: row.prizeLabel.trim() || undefined,
      });
    }

    if (drawVideoFile && drawVideoFile.size > 50 * 1024 * 1024) {
      setDrawSubmitError('Video file exceeds the 50MB limit allowed for Telegram Bot CDN storage.');
      return;
    }

    setIsSubmittingDraw(true);
    let uploadedKey: string | undefined = undefined;

    try {
      if (drawVideoFile) {
        setDrawUploadProgress('Uploading draw video to Telegram Bot CDN (free storage)...');
        const uploadRes = await api.uploadDrawVideo(manualDrawLottery.id, drawVideoFile);
        uploadedKey = uploadRes.drawVideoUrl;
      }

      setDrawUploadProgress('Finalizing manual draw and recording winner...');
      await api.completeManualDraw(manualDrawLottery.id, {
        winningNumber: winningNum,
        prizeLabel: drawPrizeLabel.trim() || undefined,
        winnerName: drawWinnerName.trim() || undefined,
        winners: parsedExtras.length > 0 ? parsedExtras : undefined,
        drawVideoUrl: uploadedKey,
        drawLiveUrl: drawLiveUrl.trim() || undefined,
      });

      const nameSuffix = drawWinnerName.trim() ? ` (${drawWinnerName.trim()})` : '';
      setActionSuccess(`🎉 Manual draw completed for "${manualDrawLottery.title}"! Winner ticket #${winningNum}${nameSuffix} announced.`);
      setManualDrawLottery(null);
      await fetchCampaigns();
    } catch (err: unknown) {
      setDrawSubmitError(err instanceof Error ? err.message : 'Failed to complete manual draw');
    } finally {
      setIsSubmittingDraw(false);
      setDrawUploadProgress(null);
    }
  };

  const handleOpenUploadVideo = (camp: AdminLottery) => {
    setUploadVideoLottery(camp);
    setVideoFileToUpload(null);
    setUploadVideoStandaloneError(null);
  };

  const handleUploadVideoStandaloneSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadVideoLottery || !videoFileToUpload) return;
    setUploadVideoStandaloneError(null);

    if (videoFileToUpload.size > 50 * 1024 * 1024) {
      setUploadVideoStandaloneError('Video file exceeds the 50MB limit allowed for Telegram Bot CDN storage.');
      return;
    }

    setIsUploadingVideoStandalone(true);
    try {
      await api.uploadDrawVideo(uploadVideoLottery.id, videoFileToUpload);
      setActionSuccess(`🎬 Draw video uploaded to Telegram Bot CDN for "${uploadVideoLottery.title}"! Users can now verify the draw.`);
      setUploadVideoLottery(null);
      await fetchCampaigns();
    } catch (err: unknown) {
      setUploadVideoStandaloneError(err instanceof Error ? err.message : 'Failed to upload draw video');
    } finally {
      setIsUploadingVideoStandalone(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setIsCreating(true);

    const priceMinor = Math.round(parseFloat(newPriceEtb) * 100);
    const start = parseInt(newStart, 10);
    const end = parseInt(newEnd, 10);
    const holdMins = parseInt(newHoldMinutes, 10);

    if (isNaN(priceMinor) || priceMinor <= 0) {
      setCreateError('Invalid ticket price');
      setIsCreating(false);
      return;
    }

    if (isNaN(start) || start < 0) {
      setCreateError('Start # must be 0 or greater');
      setIsCreating(false);
      return;
    }

    if (isNaN(end) || end < start) {
      setCreateError('End # must be greater than or equal to start');
      setIsCreating(false);
      return;
    }

    if (end - start >= 10000) {
      setCreateError('Maximum numbers allowed per campaign is 10,000');
      setIsCreating(false);
      return;
    }

    if (isNaN(holdMins) || holdMins < 1 || holdMins > 60) {
      setCreateError('Hold time must be between 1 and 60 minutes');
      setIsCreating(false);
      return;
    }

    const paymentPayload: StructuredPaymentInstructions = {
      accounts: paymentAccounts.map((acc) => ({
        id: acc.id,
        type: acc.type,
        title: acc.title.trim(),
        accountNumber: acc.accountNumber.trim(),
        accountName: acc.accountName.trim(),
      })),
      note: paymentNote.trim() || undefined,
    };

    // Generate clean alphanumeric slug with hyphen support, falling back to clean timestamp
    const rawSlug = (newSlug.trim() || newTitle.trim())
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const finalSlug = rawSlug.length >= 3 ? rawSlug : `camp-${Date.now().toString(36)}`;

    try {
      const created = await api.createAdminLottery({
        title: newTitle.trim(),
        slug: finalSlug,
        prizeDescription: newPrize.trim(),
        description: newDesc.trim() || undefined,
        imageUrl: newImageUrl.trim() || undefined,
        ticketPriceMinor: priceMinor,
        numberStart: start,
        numberEnd: end,
        holdMinutes: holdMins,
        paymentInstructions: JSON.stringify(paymentPayload),
      });

      if (publishImmediately && created?.id) {
        try {
          await api.publishLottery(created.id);
          setActionSuccess(`Campaign "${created.title}" created & published! Live sales are now OPEN.`);
        } catch (pubErr) {
          setActionSuccess(
            `Campaign "${created.title}" created as draft, but auto-publish encountered an issue: ${
              pubErr instanceof Error ? pubErr.message : 'Please click Publish manually.'
            }`,
          );
        }
      } else {
        setActionSuccess(
          `Draft campaign "${created?.title || newTitle}" created! Review and click "Publish" to open sales.`,
        );
      }

      setIsCreateModalOpen(false);
      setStatusFilter('ALL');
      // Reset form
      setNewTitle('');
      setNewSlug('');
      setNewPrize('');
      setNewDesc('');
      setNewImageUrl('');
      setLocalPreviewUrl(null);
      setPaymentAccounts([
        {
          id: 'acc-1',
          type: 'bank',
          title: 'Commercial Bank of Ethiopia (CBE)',
          accountNumber: '',
          accountName: 'Abera Hailu House Equb Official CBE Account',
        },
      ]);
      setPaymentNote('Please upload your payment screenshot after completing transfer.');
      await fetchCampaigns();
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setCreateError(err.message || 'Creation failed');
      } else {
        setCreateError('Failed to create campaign');
      }
    } finally {
      setIsCreating(false);
    }
  };

  const filteredCampaigns = (Array.isArray(campaigns) ? campaigns : []).filter((c) => {
    if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        c.title.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.prizeDescription.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'OPEN':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">OPEN</span>;
      case 'DRAFT':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-500/15 text-amber-300 border border-amber-500/30 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            <span>DRAFT • COMING SOON</span>
          </span>
        );
      case 'PAUSED':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-500/15 text-amber-400 border border-amber-500/30">PAUSED</span>;
      case 'CLOSED':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-blue-500/15 text-blue-400 border border-blue-500/30">CLOSED</span>;
      case 'COMPLETED':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-purple-500/15 text-purple-400 border border-purple-500/30">COMPLETED</span>;
      case 'CANCELLED':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-rose-500/15 text-rose-400 border border-rose-500/30">CANCELLED</span>;
      case 'ARCHIVED':
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-slate-900 text-slate-500 border border-slate-800">ARCHIVED</span>;
      default:
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-800 text-slate-400">{status}</span>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-black text-white tracking-tight">Campaign Manager</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure lottery rules, prizes, pricing, and lifecycle states
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            onClick={() => void fetchCampaigns(false)}
            disabled={isLoading || isRefreshing}
            className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading || isRefreshing ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-lg shadow-emerald-600/25 transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>Create Campaign</span>
          </button>
        </div>
      </div>

      {actionSuccess && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-emerald-400" />
            <span>{actionSuccess}</span>
          </div>
          <button onClick={() => setActionSuccess(null)} className="text-emerald-400 font-bold">✕</button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-900/60 p-3 rounded-2xl border border-slate-800">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 text-xs">
          {['ALL', 'OPEN', 'DRAFT', 'PAUSED', 'CLOSED', 'COMPLETED', 'CANCELLED', 'ARCHIVED'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-xl font-bold transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search campaigns..."
            className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Campaigns List */}
      {isLoading && campaigns.length === 0 ? (
        <CustomLoader
          fullScreen={false}
          message="Loading campaigns"
          subtitle="Fetching active and historical lottery campaigns"
        />
      ) : filteredCampaigns.length === 0 ? (
        <div className="text-center py-16 bg-slate-900/40 rounded-3xl border border-slate-800/80 text-slate-400 text-xs">
          No campaigns found matching filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5">
          {filteredCampaigns.map((camp) => {
            const ticketPriceFormatted = (Number(camp.ticketPriceMinor || 0) / 100).toFixed(2);
            const totalNumbers = camp.numberEnd - camp.numberStart + 1;
            const isBusy = actionLoadingId === camp.id;
            const statusAccentBar =
              camp.status === 'OPEN'
                ? 'from-emerald-400 via-[#00d26a] to-emerald-600'
                : camp.status === 'PAUSED'
                  ? 'from-amber-400 via-orange-400 to-amber-500'
                  : camp.status === 'CLOSED'
                    ? 'from-sky-400 via-blue-500 to-indigo-500'
                    : camp.status === 'COMPLETED'
                      ? 'from-amber-300 via-yellow-400 to-emerald-400'
                      : camp.status === 'CANCELLED'
                        ? 'from-rose-500 via-red-500 to-rose-700'
                        : 'from-slate-500 via-slate-600 to-slate-700';

            const gridActionClass =
              'h-10 w-full inline-flex items-center justify-center gap-1.5 px-2 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 disabled:opacity-50 whitespace-nowrap';
            const featuredActionClass =
              'col-span-2 h-11 w-full inline-flex items-center justify-center gap-2 px-4 rounded-xl text-xs sm:text-sm font-extrabold transition-all shadow-md active:scale-[0.99] disabled:opacity-50 whitespace-nowrap';
            const lifecycleActionClass =
              'h-9 w-full inline-flex items-center justify-center gap-1.5 px-2 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 disabled:opacity-50 whitespace-nowrap';

            return (
              <div
                key={camp.id}
                className="relative overflow-hidden p-4 sm:p-5 rounded-3xl bg-[#070b10] border-2 border-[#020408] ring-2 ring-slate-700/80 hover:ring-emerald-500/50 transition-all space-y-3.5 shadow-[0_18px_40px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.07)]"
              >
                <div className={`absolute top-0 inset-x-0 h-1 bg-gradient-to-r ${statusAccentBar} opacity-90`} />
                {/* Header: Thumbnail + Title/Status/Prize on left, Compact Price Chip on right */}
                <div className="flex items-start justify-between gap-3 pt-0.5">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {camp.imageUrl ? (
                      <img
                        src={camp.imageUrl}
                        alt={camp.prizeDescription || camp.title}
                        className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl object-cover border border-[#123c2a] shadow-sm shadow-[#00d26a]/20 shrink-0 bg-[#0c251b]"
                      />
                    ) : (
                      <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center shrink-0 shadow-sm shadow-[#00d26a]/20">
                        <Trophy className="w-5 h-5 sm:w-6 sm:h-6 text-[#00d26a]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm sm:text-base font-extrabold text-white leading-tight">{camp.title}</h3>
                        {getStatusBadge(camp.status)}
                        {camp.status === 'COMPLETED' && (
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
                            <Trophy className="w-3 h-3 text-amber-400" />
                            <span>
                              Winner: #{camp.winningNumber ?? camp.latestDraw?.winningNumber ?? '—'}
                              {camp.latestDraw?.winnerName ? ` — ${camp.latestDraw.winnerName}` : ''}
                              {camp.latestDraw?.winners && camp.latestDraw.winners.length > 1
                                ? ` (+${camp.latestDraw.winners.length - 1} more)`
                                : ''}
                            </span>
                          </span>
                        )}
                        {camp.status === 'COMPLETED' && camp.drawVideoUrl && (
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                            <Video className="w-3 h-3 text-emerald-400" />
                            <span>Video Attached</span>
                          </span>
                        )}
                        {camp.status === 'COMPLETED' && !camp.drawVideoUrl && (
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 flex items-center gap-1">
                            <AlertCircle className="w-3 h-3 text-rose-400" />
                            <span>Video Missing</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-emerald-400 font-semibold mt-1 truncate">
                        Prize: {camp.prizeDescription}
                      </p>
                      {camp.status === 'COMPLETED' &&
                        camp.latestDraw?.winners &&
                        camp.latestDraw.winners.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {camp.latestDraw.winners.map((w, idx) => (
                              <span
                                key={`${camp.id}-admin-w-${idx}-${w.ticketNumber}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[10.5px] text-amber-200 font-semibold"
                              >
                                <span className="font-mono text-amber-400 font-black">#{w.ticketNumber}</span>
                                <span>{w.winnerName}</span>
                                {w.prizeLabel && <span className="text-emerald-300/90">({w.prizeLabel})</span>}
                              </span>
                            ))}
                          </div>
                        )}
                      {camp.description && (
                        <p className="text-[11px] text-slate-400 mt-0.5 max-w-2xl line-clamp-2">{camp.description}</p>
                      )}
                    </div>
                  </div>

                  <div className="px-2.5 py-1.5 rounded-xl bg-[#030508] border border-black ring-1 ring-slate-700/75 text-right shrink-0 shadow-inner">
                    <div className="text-xs sm:text-sm font-black text-white font-mono whitespace-nowrap">
                      {ticketPriceFormatted} ETB
                    </div>
                    <div className="text-[10px] text-slate-400 leading-tight">per ticket</div>
                  </div>
                </div>

                {/* Compact 2-Column Info Strip (Ticket Range + Hold Timeout) */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="bg-[#030508] border border-black ring-1 ring-slate-800/90 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[10px] text-slate-400 font-medium flex items-center gap-1">
                        <Ticket className="w-3 h-3 text-[#00d26a] shrink-0" />
                        <span>Ticket Range</span>
                      </span>
                      <span className="font-bold text-white font-mono mt-0.5 text-xs block truncate">
                        #{camp.numberStart} – #{camp.numberEnd}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 font-mono shrink-0 hidden sm:inline">
                      {totalNumbers.toLocaleString()} total
                    </span>
                  </div>

                  <div className="bg-[#030508] border border-black ring-1 ring-slate-800/90 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[10px] text-slate-400 font-medium flex items-center gap-1">
                        <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                        <span>Hold Timeout</span>
                      </span>
                      <span className="font-bold text-white font-mono mt-0.5 text-xs block">
                        {camp.holdMinutes} min
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 shrink-0 hidden sm:inline">
                      auto-release
                    </span>
                  </div>
                </div>

                {/* Structured Action Section: 2x2 Uniform Grid (2 left, 2 right) + 1 Bigger Primary CTA Below */}
                <div className="pt-3 border-t border-slate-800/90 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    {/* Top Row: Inspect Inventory (Left) + Export Excel (Right) */}
                    <button
                      onClick={() => onInspectInventory(camp.id, camp.title)}
                      className={`${gridActionClass} bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-300 border border-indigo-500/35`}
                    >
                      <Grid className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
                      <span>Inspect Inventory</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleExportExcel(camp)}
                      disabled={exportingLotteryId === camp.id}
                      className={`${gridActionClass} bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-300 border border-emerald-500/35`}
                      title="Download approved members as Excel (.xlsx)"
                    >
                      {exportingLotteryId === camp.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
                      ) : (
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      <span>Export Excel</span>
                    </button>

                    {/* Second Row for OPEN / PAUSED / CLOSED: Edit Prize & Details (Left) + Sync Channel (Right), then Manual Draw & Finish big below */}
                    {['OPEN', 'PAUSED', 'CLOSED'].includes(camp.status) && (
                      <>
                        <button
                          onClick={() => handleOpenEdit(camp)}
                          className={`${gridActionClass} bg-amber-600/15 hover:bg-amber-600/25 text-amber-300 border border-amber-500/35`}
                        >
                          <Edit3 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Edit Prize &amp; Details</span>
                        </button>

                        <button
                          onClick={() => void handleSyncChannel(camp.id)}
                          disabled={isBusy}
                          title="Broadcast / sync remaining numbers and status to Telegram Channel"
                          className={`${gridActionClass} bg-sky-600/15 hover:bg-sky-600/25 text-sky-300 border border-sky-500/35`}
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                          ) : (
                            <Send className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                          )}
                          <span>Sync Channel</span>
                        </button>

                        <button
                          onClick={() => handleOpenManualDraw(camp)}
                          disabled={isBusy}
                          className={`${featuredActionClass} bg-gradient-to-r from-amber-500/25 via-amber-500/20 to-emerald-500/25 hover:from-amber-500/35 hover:to-emerald-500/35 text-amber-200 border border-amber-400/50`}
                          title="Enter offline manual draw winning number and attach draw video"
                        >
                          <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>Manual Draw &amp; Finish</span>
                        </button>
                      </>
                    )}

                    {/* Second Row for DRAFT: Edit Prize & Details (Left) + Archive (Right), then Publish big below */}
                    {camp.status === 'DRAFT' && (
                      <>
                        <button
                          onClick={() => handleOpenEdit(camp)}
                          className={`${gridActionClass} bg-amber-600/15 hover:bg-amber-600/25 text-amber-300 border border-amber-500/35`}
                        >
                          <Edit3 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Edit Prize &amp; Details</span>
                        </button>

                        <button
                          onClick={() => handleArchive(camp.id, camp.title)}
                          disabled={isBusy}
                          className={`${gridActionClass} bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700`}
                        >
                          <Archive className="w-3.5 h-3.5 shrink-0" />
                          <span>Archive</span>
                        </button>

                        <button
                          onClick={() => handlePublish(camp.id, camp.title)}
                          disabled={isBusy}
                          className={`${featuredActionClass} bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/40`}
                        >
                          {isBusy ? (
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          ) : (
                            <Play className="w-4 h-4 shrink-0" />
                          )}
                          <span>Publish</span>
                        </button>
                      </>
                    )}

                    {/* Second Row for COMPLETED: Edit Winners (Left) + Upload/Replace Video (Right), then Watch Draw Video / Archive big below */}
                    {camp.status === 'COMPLETED' && (
                      <>
                        <button
                          onClick={() => handleOpenEditWinners(camp)}
                          disabled={isBusy}
                          className={`${gridActionClass} bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40`}
                          title="Add or edit draw winners displayed on this card"
                        >
                          <User className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{camp.latestDraw?.winnerName ? 'Edit Winners' : 'Add Winner(s)'}</span>
                        </button>

                        <button
                          onClick={() => handleOpenUploadVideo(camp)}
                          disabled={isBusy}
                          className={`${gridActionClass} bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 border border-purple-500/40`}
                          title="Upload or replace manual draw video (stored on Telegram Bot CDN)"
                        >
                          <Video className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                          <span>{camp.drawVideoUrl ? 'Replace Draw Video' : 'Upload Draw Video'}</span>
                        </button>

                        {camp.drawVideoUrl ? (
                          <button
                            onClick={() =>
                              setPreviewVideoModal({
                                url: api.getDrawVideoPlaybackUrl(camp.id),
                                title: camp.title,
                              })
                            }
                            className={`${featuredActionClass} bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/45`}
                            title="Preview draw video streaming from Telegram Bot CDN"
                          >
                            <Eye className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>Watch Draw Video</span>
                          </button>
                        ) : (
                          <button
                            onClick={() => handleArchive(camp.id, camp.title)}
                            disabled={isBusy}
                            className={`${featuredActionClass} bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700`}
                          >
                            <Archive className="w-4 h-4 shrink-0" />
                            <span>Archive</span>
                          </button>
                        )}
                      </>
                    )}

                    {/* Second Row for CANCELLED: Edit Prize & Details (Left) + Archive (Right) */}
                    {camp.status === 'CANCELLED' && (
                      <>
                        <button
                          onClick={() => handleOpenEdit(camp)}
                          className={`${gridActionClass} bg-amber-600/15 hover:bg-amber-600/25 text-amber-300 border border-amber-500/35`}
                        >
                          <Edit3 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Edit Prize &amp; Details</span>
                        </button>

                        <button
                          onClick={() => handleArchive(camp.id, camp.title)}
                          disabled={isBusy}
                          className={`${gridActionClass} bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700`}
                        >
                          <Archive className="w-3.5 h-3.5 shrink-0" />
                          <span>Archive</span>
                        </button>
                      </>
                    )}

                    {/* Below for ARCHIVED: Permanent Delete full-width CTA */}
                    {camp.status === 'ARCHIVED' && (
                      <button
                        onClick={() => handleDeleteCampaign(camp.id, camp.title)}
                        disabled={isBusy}
                        className={`${featuredActionClass} bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/45`}
                        title="Permanently erase this archived campaign and all its database records"
                      >
                        <Trash2 className="w-4 h-4 text-rose-400 shrink-0" />
                        <span>Delete Campaign</span>
                      </button>
                    )}
                  </div>

                  {/* Uniform Lifecycle Controls Bar */}
                  {(camp.status === 'OPEN' ||
                    camp.status === 'PAUSED' ||
                    camp.status === 'CLOSED' ||
                    (camp.status === 'COMPLETED' && Boolean(camp.drawVideoUrl))) && (
                    <div
                      className={`grid gap-2 pt-2 border-t border-slate-800/70 ${
                        camp.status === 'OPEN' || camp.status === 'PAUSED' ? 'grid-cols-3' : 'grid-cols-1'
                      }`}
                    >
                      {camp.status === 'OPEN' && (
                        <>
                          <button
                            onClick={() => handlePause(camp.id, camp.title)}
                            disabled={isBusy}
                            className={`${lifecycleActionClass} bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/35`}
                          >
                            <Pause className="w-3.5 h-3.5 shrink-0" />
                            <span>Pause</span>
                          </button>
                          <button
                            onClick={() => handleClose(camp.id, camp.title)}
                            disabled={isBusy}
                            className={`${lifecycleActionClass} bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/35`}
                          >
                            <StopCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>Close Sales</span>
                          </button>
                        </>
                      )}

                      {camp.status === 'PAUSED' && (
                        <>
                          <button
                            onClick={() => handleResume(camp.id, camp.title)}
                            disabled={isBusy}
                            className={`${lifecycleActionClass} bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500/40`}
                          >
                            <Play className="w-3.5 h-3.5 shrink-0" />
                            <span>Resume</span>
                          </button>
                          <button
                            onClick={() => handleClose(camp.id, camp.title)}
                            disabled={isBusy}
                            className={`${lifecycleActionClass} bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/35`}
                          >
                            <StopCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>Close Sales</span>
                          </button>
                        </>
                      )}

                      {['OPEN', 'PAUSED', 'CLOSED'].includes(camp.status) && (
                        <button
                          onClick={() => handleCancel(camp.id, camp.title)}
                          disabled={isBusy}
                          className={`${lifecycleActionClass} bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/35`}
                        >
                          <Ban className="w-3.5 h-3.5 shrink-0" />
                          <span>Cancel</span>
                        </button>
                      )}

                      {camp.status === 'COMPLETED' && camp.drawVideoUrl && (
                        <button
                          onClick={() => handleArchive(camp.id, camp.title)}
                          disabled={isBusy}
                          className={`${lifecycleActionClass} bg-slate-800/90 hover:bg-slate-700 text-slate-300 border border-slate-700`}
                        >
                          <Archive className="w-3.5 h-3.5 shrink-0" />
                          <span>Archive</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Campaign Modal */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
          <div className="w-full max-w-[560px] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl flex flex-col max-h-[90vh] max-h-[90dvh] overflow-hidden">
            <div className="bg-slate-900 px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-white font-extrabold text-sm">
                <Layers className="w-4 h-4 text-emerald-400" />
                <span>Create New Lottery Campaign</span>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-4 space-y-3">
              {createError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {createError}
                </div>
              )}
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Campaign Title *
                </label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="e.g. Ethiopian Meskel Grand Draw 2026"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                    Slug / URL Path
                  </label>
                  <input
                    type="text"
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    onFocus={handleInputFocus}
                    placeholder="e.g. meskel-draw-2026"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                    Set Price of Each Ticket (ETB) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={newPriceEtb}
                    onChange={(e) => setNewPriceEtb(e.target.value)}
                    onFocus={handleInputFocus}
                    placeholder="100.00"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors font-mono"
                  />
                  <span className="text-[10px] text-slate-500">Wired to card badge (e.g. +{parseFloat(newPriceEtb || '0').toFixed(2)} ETB)</span>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Prize of the Chance (Grand Prize) *
                </label>
                <input
                  type="text"
                  required
                  value={newPrize}
                  onChange={(e) => setNewPrize(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="e.g. Abbaan carraa 1000 nyaata or 1,000,000 ETB + Car"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                />
                <span className="text-[10px] text-slate-500">Prominently shown as main prize title on the campaign card</span>
              </div>

              {/* Live Preview of Campaign Card (Matching Customer View) */}
              <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-900/50 space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400 uppercase font-bold tracking-wider">
                  <span>Customer Card Preview</span>
                  <span className="text-emerald-400 font-mono text-[9px] bg-emerald-950 px-1.5 py-0.5 rounded border border-emerald-800">Live Preview</span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#080b10] border border-[#123c2a] flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {(localPreviewUrl || newImageUrl) ? (
                      <img src={localPreviewUrl || newImageUrl} alt="Prize" className="w-10 h-10 rounded-xl object-cover border border-[#123c2a] bg-[#0c251b] shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a] shrink-0">
                        <Trophy className="w-5 h-5 text-[#00d26a]" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <h4 className="text-xs font-extrabold text-white truncate">
                        {newPrize || 'Prize of the Chance'}
                      </h4>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {newTitle || 'Campaign Title'}
                      </p>
                    </div>
                  </div>
                  <div className="px-2.5 py-1 rounded-xl bg-[#0c251b] border border-[#123c2a] shrink-0">
                    <span className="text-xs font-black text-emerald-400 font-mono">
                      +{parseFloat(newPriceEtb || '0').toFixed(2)} ETB
                    </span>
                  </div>
                </div>
              </div>

              {/* Campaign / Prize Image Upload & Live Preview in Trophy Footprint */}
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] font-bold text-slate-300">
                    Campaign Prize Image <span className="text-slate-500 font-normal">(Optional)</span>
                  </label>
                  <span className="text-[10px] text-slate-500">Rendered in trophy icon place</span>
                </div>

                <div className="flex items-center gap-2.5">
                  {/* Live Thumbnail Preview */}
                  <div className="shrink-0">
                    {(localPreviewUrl || newImageUrl) ? (
                      <div className="relative group">
                        <img
                          src={localPreviewUrl || newImageUrl}
                          alt="Prize Preview"
                          className="w-10 h-10 rounded-xl object-cover border border-[#123c2a] shadow-sm shadow-[#00d26a]/20 bg-[#0c251b]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setNewImageUrl('');
                            setLocalPreviewUrl(null);
                          }}
                          className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center text-[10px] shadow"
                          title="Remove image"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="fulus-icon-box-green w-10 h-10 shadow-sm shadow-[#00d26a]/20 flex items-center justify-center rounded-xl bg-[#0c251b] border border-[#123c2a]">
                        <Trophy className="w-5 h-5 text-[#00d26a]" />
                      </div>
                    )}
                  </div>

                  {/* Upload button or URL input */}
                  <div className="flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer transition-colors active:scale-95 ${
                          isUploadingImage ? 'pointer-events-none opacity-60' : ''
                        }`}
                      >
                        <Upload className="w-3 h-3 text-emerald-400" />
                        <span>{isUploadingImage ? 'Processing...' : 'Upload Image'}</span>
                        {/* Include application/pdf alongside image/* so Android Chromium uses ACTION_GET_CONTENT instead of the broken Telegram Photo Picker; non-image selections are rejected cleanly by isValidImageSelection. */}
                        <input
                          type="file"
                          accept="image/*,application/pdf"
                          data-testid="campaign-image-upload-input"
                          onChange={handleImageFileChange}
                          className="hidden"
                        />
                      </label>
                      <label
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700/80 text-[11px] font-semibold cursor-pointer transition-colors active:scale-95 ${
                          isUploadingImage ? 'pointer-events-none opacity-60' : ''
                        }`}
                        title="Browse Downloads / Files picker on mobile devices"
                      >
                        <span>From Files</span>
                        <input
                          type="file"
                          accept="*/*"
                          onChange={handleImageFileChange}
                          className="hidden"
                        />
                      </label>
                      {(newImageUrl || localPreviewUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            setNewImageUrl('');
                            setLocalPreviewUrl(null);
                          }}
                          className="text-[11px] text-rose-400 hover:text-rose-300 font-semibold px-2 py-0.5 rounded hover:bg-rose-500/10 transition-colors"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      type="url"
                      value={newImageUrl.startsWith('data:') ? '' : newImageUrl}
                      onChange={(e) => {
                        setNewImageUrl(e.target.value);
                        setLocalPreviewUrl(null);
                      }}
                      onFocus={handleInputFocus}
                      placeholder="Or paste image URL (https://...)"
                      className="w-full px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
                <p className="text-[10px] text-slate-500">
                  {newImageUrl || localPreviewUrl
                    ? '✓ Custom image will appear on the campaign card in place of trophy.'
                    : 'ℹ If unassigned, the green trophy icon shown above will be used.'}
                </p>
              </div>

              {/* Numbers Grid: Start #, End #, Hold (min) */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-0.5 text-center sm:text-left">Start #</label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newStart}
                    onChange={(e) => setNewStart(e.target.value)}
                    onFocus={handleInputFocus}
                    className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-center text-white focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-0.5 text-center sm:text-left">End #</label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newEnd}
                    onChange={(e) => setNewEnd(e.target.value)}
                    onFocus={handleInputFocus}
                    className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-center text-white focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-0.5 text-center sm:text-left">Hold (min)</label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    required
                    value={newHoldMinutes}
                    onChange={(e) => setNewHoldMinutes(e.target.value)}
                    onFocus={handleInputFocus}
                    className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-center text-white focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
              </div>

              {/* Payment Accounts Configurator (Streamlined 3-field rows, up to 4 accounts) */}
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    <label className="text-[11px] font-bold text-slate-200">
                      Payment Accounts <span className="text-slate-500 font-normal">({paymentAccounts.length}/4)</span>
                    </label>
                  </div>
                  {paymentAccounts.length < 4 ? (
                    <button
                      type="button"
                      onClick={handleAddAccount}
                      className="text-[10px] text-emerald-400 hover:text-emerald-300 font-bold flex items-center gap-0.5 hover:underline"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Another ({paymentAccounts.length}/4)</span>
                    </button>
                  ) : (
                    <span className="text-[10px] text-slate-500 font-medium">(Max 4 accounts)</span>
                  )}
                </div>

                {/* Column Headers for sm screens */}
                <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-1 text-[10px] font-bold text-slate-400">
                  <span className="sm:col-span-4">Bank / Institution Name *</span>
                  <span className="sm:col-span-4">Account / Phone Number *</span>
                  <span className={paymentAccounts.length > 1 ? "sm:col-span-3" : "sm:col-span-4"}>Name Associated</span>
                  {paymentAccounts.length > 1 && <span className="sm:col-span-1"></span>}
                </div>

                {/* Account Rows */}
                <div className="space-y-1.5">
                  {paymentAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex flex-col sm:grid sm:grid-cols-12 gap-1.5 sm:gap-2 items-stretch sm:items-center p-1.5 sm:p-2 rounded-xl bg-[#131923] border border-slate-800/90"
                    >
                      {/* Bank / Institution Name */}
                      <div className="sm:col-span-4">
                        <input
                          type="text"
                          required
                          value={acc.title}
                          onChange={(e) => handleUpdateAccount(acc.id, 'title', e.target.value)}
                          onFocus={handleInputFocus}
                          placeholder="Institution (e.g. CBE, Telebirr)"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                        />
                      </div>

                      {/* Account Number */}
                      <div className="sm:col-span-4">
                        <input
                          type="text"
                          required
                          value={acc.accountNumber}
                          onChange={(e) => handleUpdateAccount(acc.id, 'accountNumber', e.target.value)}
                          onFocus={handleInputFocus}
                          placeholder="Account / Phone #"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                        />
                      </div>

                      {/* Name Associated */}
                      <div className={paymentAccounts.length > 1 ? "sm:col-span-3" : "sm:col-span-4"}>
                        <input
                          type="text"
                          value={acc.accountName}
                          onChange={(e) => handleUpdateAccount(acc.id, 'accountName', e.target.value)}
                          onFocus={handleInputFocus}
                          placeholder="Name Associated (Beneficiary)"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                        />
                      </div>

                      {/* Delete button (if > 1 accounts) */}
                      {paymentAccounts.length > 1 && (
                        <div className="sm:col-span-1 flex justify-end sm:justify-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveAccount(acc.id)}
                            className="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                            title="Remove account"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div>
                  <input
                    type="text"
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                    onFocus={handleInputFocus}
                    placeholder="Payment note / deposit instructions (optional)"
                    className="w-full px-2.5 py-1 rounded-lg bg-slate-900/60 border border-slate-800/80 text-[10px] text-slate-300 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Campaign Status / Mode Selector (Draft vs Publish Live) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 rounded-xl bg-slate-950/70 border border-slate-800">
                <button
                  type="button"
                  onClick={() => setPublishImmediately(false)}
                  className={`p-2.5 rounded-lg border text-left transition-all ${
                    !publishImmediately
                      ? 'bg-amber-500/15 border-amber-500/50 text-white shadow-sm shadow-amber-500/10'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 mb-1">
                    <Clock className={`w-3.5 h-3.5 ${!publishImmediately ? 'text-amber-400' : 'text-slate-400'}`} />
                    <span className="text-xs font-bold">Save as Draft</span>
                    <span className="ml-auto text-[9px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-black uppercase">
                      Coming Soon
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400 leading-tight">
                    Saves campaign. Shown as &quot;Coming Soon&quot; on Mini App without opening ticket reservations.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPublishImmediately(true)}
                  className={`p-2.5 rounded-lg border text-left transition-all ${
                    publishImmediately
                      ? 'bg-emerald-500/15 border-emerald-500/50 text-white shadow-sm shadow-emerald-500/10'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 mb-1">
                    <Play className={`w-3.5 h-3.5 ${publishImmediately ? 'text-emerald-400' : 'text-slate-400'}`} />
                    <span className="text-xs font-bold">Publish Live Now</span>
                    <span className="ml-auto text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-black uppercase">
                      Live Sales
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400 leading-tight">
                    Generates inventory ({parseInt(newEnd, 10) - parseInt(newStart, 10) + 1 || 0} tickets) and immediately makes lottery live.
                  </p>
                </button>
              </div>
            </div>

            {/* Action Buttons Footer - Cleanly docked at the bottom of the card */}
            <div className="px-4 py-3 bg-slate-900 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isCreating || isUploadingImage}
                className={`px-4 py-1.5 rounded-lg text-white font-bold text-xs shadow-md flex items-center gap-1.5 disabled:opacity-50 transition-colors ${
                  publishImmediately
                    ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/20'
                    : 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20'
                }`}
              >
                {isCreating || isUploadingImage ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : publishImmediately ? (
                  <Play className="w-3.5 h-3.5" />
                ) : (
                  <Clock className="w-3.5 h-3.5" />
                )}
                <span>
                  {isUploadingImage
                    ? 'Uploading Image...'
                    : isCreating
                    ? 'Creating...'
                    : publishImmediately
                    ? 'Create & Publish Live'
                    : 'Save Draft Campaign (Coming Soon)'}
                </span>
              </button>
            </div>
          </form>
        </div>
      </div>
    )}

      {/* Edit Campaign Modal */}
      {editingLottery && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
          <div className="w-full max-w-[560px] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl flex flex-col max-h-[90vh] max-h-[90dvh] overflow-hidden">
            <div className="bg-slate-900 px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-white font-extrabold text-sm">
                <Edit3 className="w-4 h-4 text-amber-400" />
                <span>Edit Prize & Campaign Details</span>
                <span className="text-[10px] text-slate-400 font-mono">/{editingLottery.slug}</span>
              </div>
              <button
                type="button"
                onClick={() => setEditingLottery(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-4 space-y-3">
              {updateError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                  {updateError}
                </div>
              )}
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Campaign Title *
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="e.g. Ethiopian Meskel Grand Draw 2026"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Prize of the Chance (Grand Prize) *
                </label>
                <input
                  type="text"
                  required
                  value={editPrize}
                  onChange={(e) => setEditPrize(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="e.g. Abbaan carraa 1000 nyaata or 1,000,000 ETB + Car"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                />
                <span className="text-[10px] text-slate-500">Prominently shown as main prize title on the campaign card</span>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Set Price of Each Ticket (ETB) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  value={editPriceEtb}
                  onChange={(e) => setEditPriceEtb(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="100.00"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors font-mono"
                />
                <span className="text-[10px] text-slate-500">Wired to card badge (e.g. +{parseFloat(editPriceEtb || '0').toFixed(2)} ETB)</span>
              </div>

              {/* Live Preview of Campaign Card (Matching Customer View) */}
              <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-900/50 space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400 uppercase font-bold tracking-wider">
                  <span>Customer Card Preview</span>
                  <span className="text-emerald-400 font-mono text-[9px] bg-emerald-950 px-1.5 py-0.5 rounded border border-emerald-800">Live Preview</span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#080b10] border border-[#123c2a] flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {(localEditPreviewUrl || editImageUrl) ? (
                      <img src={localEditPreviewUrl || editImageUrl} alt="Prize" className="w-10 h-10 rounded-xl object-cover border border-[#123c2a] bg-[#0c251b] shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center text-[#00d26a] shrink-0">
                        <Trophy className="w-5 h-5 text-[#00d26a]" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <h4 className="text-xs font-extrabold text-white truncate">
                        {editPrize || 'Prize of the Chance'}
                      </h4>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {editTitle || 'Campaign Title'}
                      </p>
                    </div>
                  </div>
                  <div className="px-2.5 py-1 rounded-xl bg-[#0c251b] border border-[#123c2a] shrink-0">
                    <span className="text-xs font-black text-emerald-400 font-mono">
                      +{parseFloat(editPriceEtb || '0').toFixed(2)} ETB
                    </span>
                  </div>
                </div>
              </div>

              {/* Campaign / Prize Image Upload */}
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] font-bold text-slate-300">
                    Campaign Prize Image <span className="text-slate-500 font-normal">(Optional)</span>
                  </label>
                  <span className="text-[10px] text-slate-500">Rendered in trophy icon place</span>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="shrink-0">
                    {(localEditPreviewUrl || editImageUrl) ? (
                      <div className="relative group">
                        <img
                          src={localEditPreviewUrl || editImageUrl}
                          alt="Prize Preview"
                          className="w-10 h-10 rounded-xl object-cover border border-[#123c2a] shadow-sm shadow-[#00d26a]/20 bg-[#0c251b]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setEditImageUrl('');
                            setLocalEditPreviewUrl(null);
                          }}
                          className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center text-[10px] shadow"
                          title="Remove image"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="fulus-icon-box-green w-10 h-10 shadow-sm shadow-[#00d26a]/20 flex items-center justify-center rounded-xl bg-[#0c251b] border border-[#123c2a]">
                        <Trophy className="w-5 h-5 text-[#00d26a]" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer transition-colors active:scale-95 ${
                          isUploadingEditImage ? 'pointer-events-none opacity-60' : ''
                        }`}
                      >
                        <Upload className="w-3 h-3 text-emerald-400" />
                        <span>{isUploadingEditImage ? 'Processing...' : 'Upload Image'}</span>
                        <input
                          type="file"
                          accept="image/*,application/pdf"
                          data-testid="campaign-edit-image-upload-input"
                          onChange={handleEditImageFileChange}
                          className="hidden"
                        />
                      </label>
                      <label
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700/80 text-[11px] font-semibold cursor-pointer transition-colors active:scale-95 ${
                          isUploadingEditImage ? 'pointer-events-none opacity-60' : ''
                        }`}
                        title="Browse Downloads / Files picker on mobile devices"
                      >
                        <span>From Files</span>
                        <input
                          type="file"
                          accept="*/*"
                          onChange={handleEditImageFileChange}
                          className="hidden"
                        />
                      </label>
                      {(editImageUrl || localEditPreviewUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditImageUrl('');
                            setLocalEditPreviewUrl(null);
                          }}
                          className="text-[11px] text-rose-400 hover:text-rose-300 font-semibold px-2 py-0.5 rounded hover:bg-rose-500/10 transition-colors"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      type="url"
                      value={editImageUrl.startsWith('data:') ? '' : editImageUrl}
                      onChange={(e) => {
                        setEditImageUrl(e.target.value);
                        setLocalEditPreviewUrl(null);
                      }}
                      onFocus={handleInputFocus}
                      placeholder="Or paste image URL (https://...)"
                      className="w-full px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-0.5">
                  Detailed Description <span className="text-slate-500 font-normal">(Optional)</span>
                </label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  onFocus={handleInputFocus}
                  placeholder="Official lottery rules, terms, drawing details..."
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
                />
              </div>

              {/* Hold Minutes */}
              <div>
                <label className="block text-[10px] font-bold text-slate-400 mb-0.5">Hold Time (minutes)</label>
                <input
                  type="number"
                  min="1"
                  max="60"
                  required
                  value={editHoldMinutes}
                  onChange={(e) => setEditHoldMinutes(e.target.value)}
                  onFocus={handleInputFocus}
                  className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-center text-white focus:outline-none focus:border-emerald-500 transition-colors"
                />
              </div>

              </div>

              {/* Action Buttons Footer - Cleanly docked at the bottom of the card */}
              <div className="px-4 py-3 bg-slate-900 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setEditingLottery(null)}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdating || isUploadingEditImage}
                  className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 flex items-center gap-1.5 disabled:opacity-50 transition-colors active:scale-95"
                >
                  {isUpdating || isUploadingEditImage ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle className="w-3.5 h-3.5" />
                  )}
                  <span>{isUploadingEditImage ? 'Uploading Image...' : isUpdating ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Manual Draw Modal */}
      {manualDrawLottery && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[92vh] max-h-[92dvh] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between shrink-0 bg-slate-900/90">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                  <Trophy className="w-5 h-5 text-amber-400" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white">Manual Draw & Finish</h3>
                  <p className="text-[11px] text-slate-400 truncate max-w-[280px]">{manualDrawLottery.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !isSubmittingDraw && setManualDrawLottery(null)}
                disabled={isSubmittingDraw}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleManualDrawSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {drawSubmitError && (
                  <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{drawSubmitError}</span>
                  </div>
                )}

                {drawUploadProgress && (
                  <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2 animate-pulse">
                    <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
                    <span>{drawUploadProgress}</span>
                  </div>
                )}

                <div className="p-3 rounded-2xl bg-slate-950/80 border border-slate-800/80 text-[11px] text-slate-300 space-y-1">
                  <div className="font-bold text-white flex items-center justify-between">
                    <span>Campaign Number Range:</span>
                    <span className="font-mono text-emerald-400">
                      #{manualDrawLottery.numberStart} – #{manualDrawLottery.numberEnd}
                    </span>
                  </div>
                  <p className="text-slate-400 text-[10px]">
                    The draw will mark this campaign as COMPLETED and announce the manual winner to customers.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Winning Ticket Number *
                  </label>
                  <input
                    type="number"
                    min={manualDrawLottery.numberStart}
                    max={manualDrawLottery.numberEnd}
                    required
                    value={drawWinningNumber}
                    onChange={(e) => setDrawWinningNumber(e.target.value)}
                    placeholder={`e.g. ${Math.floor((manualDrawLottery.numberStart + manualDrawLottery.numberEnd) / 2)}`}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-500 transition-colors"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Enter the ticket number drawn during your offline physical lottery event.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Winner Name <span className="text-slate-500 font-normal">(Displayed on completed card)</span>
                  </label>
                  <input
                    type="text"
                    value={drawWinnerName}
                    onChange={(e) => setDrawWinnerName(e.target.value)}
                    placeholder="e.g. Abebe Kebede"
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Prize Label <span className="text-slate-500 font-normal">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    value={drawPrizeLabel}
                    onChange={(e) => setDrawPrizeLabel(e.target.value)}
                    placeholder="e.g. 1st Grand Prize (Car)"
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500 transition-colors"
                  />
                </div>

                {/* Additional Winners (Optional) */}
                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-200">
                      Additional Winners <span className="text-slate-500 font-normal">(Optional)</span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDrawExtraWinners((prev) => [
                          ...prev,
                          { ticketNumber: '', winnerName: '', prizeLabel: '' },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-bold transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Winner</span>
                    </button>
                  </div>

                  {drawExtraWinners.map((row, idx) => (
                    <div
                      key={`draw-extra-winner-${idx}`}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800"
                    >
                      <input
                        type="number"
                        min={manualDrawLottery.numberStart}
                        max={manualDrawLottery.numberEnd}
                        placeholder="Ticket #"
                        value={row.ticketNumber}
                        onChange={(e) =>
                          setDrawExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, ticketNumber: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                      />
                      <input
                        type="text"
                        placeholder="Winner Name"
                        value={row.winnerName}
                        onChange={(e) =>
                          setDrawExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, winnerName: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                      />
                      <input
                        type="text"
                        placeholder="Prize (opt.)"
                        value={row.prizeLabel}
                        onChange={(e) =>
                          setDrawExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, prizeLabel: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        type="button"
                        onClick={() => setDrawExtraWinners((prev) => prev.filter((_, i) => i !== idx))}
                        className="sm:col-span-1 flex items-center justify-center p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                        title="Remove winner row"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
                      <span>Live Draw Stream Link (TikTok, YouTube, Facebook Live)</span>
                      <span className="text-slate-500 font-normal text-[10px]">(Optional)</span>
                    </label>
                    {drawLiveUrl.trim() && (
                      <button
                        type="button"
                        onClick={() => void handleSaveLiveUrlOnly()}
                        disabled={isSavingLiveUrl || isSubmittingDraw}
                        className="text-[10px] px-2.5 py-0.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 font-bold transition-all active:scale-95 disabled:opacity-50"
                      >
                        {isSavingLiveUrl ? 'Saving...' : 'Broadcast Live Link Now'}
                      </button>
                    )}
                  </div>
                  <input
                    type="url"
                    value={drawLiveUrl}
                    onChange={(e) => setDrawLiveUrl(e.target.value)}
                    placeholder="e.g. https://www.tiktok.com/@orojackpot/live or https://youtube.com/live/..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-rose-500 transition-colors"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    If this chance is being drawn on TikTok or social live, paste the link here. Mini app users can click &quot;View the Draw Process / Watch Live&quot; to tune in.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Draw Video Recording <span className="text-slate-500 font-normal">(Optional, max 50MB)</span>
                  </label>
                  <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
                    <input
                      type="file"
                      accept="video/*,video/mp4,video/quicktime,video/webm"
                      id="manual-draw-video-input"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) setDrawVideoFile(file);
                      }}
                    />
                    <label
                      htmlFor="manual-draw-video-input"
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold cursor-pointer transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5 text-amber-400" />
                      <span>{drawVideoFile ? 'Change Video File' : 'Select Draw Video'}</span>
                    </label>

                    {drawVideoFile && (
                      <div className="flex items-center justify-between text-xs text-slate-300 bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
                        <div className="flex items-center gap-2 min-w-0">
                          <Video className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="truncate">{drawVideoFile.name}</span>
                          <span className="text-[10px] text-slate-500 shrink-0">
                            ({(drawVideoFile.size / (1024 * 1024)).toFixed(1)} MB)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDrawVideoFile(null)}
                          className="text-rose-400 hover:text-rose-300 text-xs ml-2 font-bold"
                        >
                          ✕
                        </button>
                      </div>
                    )}

                    <p className="text-[10px] text-slate-400 leading-relaxed">
                      💡 Video is hosted directly on Telegram Bot CDN ($0 storage cost). Customers can click &quot;Verify the Draw&quot; on the card to watch it. You can also upload or replace it anytime later.
                    </p>
                  </div>
                </div>
              </div>

              <div className="px-5 py-4 bg-slate-900/90 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isSubmittingDraw}
                  onClick={() => setManualDrawLottery(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingDraw}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-emerald-600 hover:from-amber-500 hover:to-emerald-500 text-white font-extrabold text-xs shadow-lg shadow-amber-600/20 flex items-center gap-2 disabled:opacity-50 transition-all active:scale-95"
                >
                  {isSubmittingDraw ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Completing Draw...</span>
                    </>
                  ) : (
                    <>
                      <Trophy className="w-3.5 h-3.5" />
                      <span>Announce Winner & Finish</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Winners Modal (COMPLETED campaigns) */}
      {editWinnersLottery && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[90vh] max-h-[90dvh] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between shrink-0 bg-slate-900/90">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                  <Trophy className="w-5 h-5 text-amber-400" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white">Manage Draw Winners</h3>
                  <p className="text-[11px] text-slate-400 truncate max-w-[280px]">{editWinnersLottery.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !isSavingWinners && setEditWinnersLottery(null)}
                disabled={isSavingWinners}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditWinnersSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {editWinnersError && (
                  <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{editWinnersError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Winning Ticket Number *
                  </label>
                  <input
                    type="number"
                    min={editWinnersLottery.numberStart}
                    max={editWinnersLottery.numberEnd}
                    required
                    value={editWinnerNumber}
                    onChange={(e) => setEditWinnerNumber(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Winner Name
                  </label>
                  <input
                    type="text"
                    value={editWinnerName}
                    onChange={(e) => setEditWinnerName(e.target.value)}
                    placeholder="e.g. Abebe Kebede"
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Prize Label
                  </label>
                  <input
                    type="text"
                    value={editWinnerPrize}
                    onChange={(e) => setEditWinnerPrize(e.target.value)}
                    placeholder="e.g. Grand Prize"
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-200">Additional Winners</span>
                    <button
                      type="button"
                      onClick={() =>
                        setEditExtraWinners((prev) => [
                          ...prev,
                          { ticketNumber: '', winnerName: '', prizeLabel: '' },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-bold"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Winner</span>
                    </button>
                  </div>

                  {editExtraWinners.map((row, idx) => (
                    <div
                      key={`edit-extra-winner-${idx}`}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800"
                    >
                      <input
                        type="number"
                        min={editWinnersLottery.numberStart}
                        max={editWinnersLottery.numberEnd}
                        placeholder="Ticket #"
                        value={row.ticketNumber}
                        onChange={(e) =>
                          setEditExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, ticketNumber: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                      />
                      <input
                        type="text"
                        placeholder="Winner Name"
                        value={row.winnerName}
                        onChange={(e) =>
                          setEditExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, winnerName: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
                      />
                      <input
                        type="text"
                        placeholder="Prize (opt.)"
                        value={row.prizeLabel}
                        onChange={(e) =>
                          setEditExtraWinners((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, prizeLabel: e.target.value } : item)),
                          )
                        }
                        className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setEditExtraWinners((prev) => prev.filter((_, i) => i !== idx))}
                        className="sm:col-span-1 flex items-center justify-center p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                        title="Remove winner row"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="px-5 py-4 bg-slate-900/90 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isSavingWinners}
                  onClick={() => setEditWinnersLottery(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingWinners}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-emerald-600 hover:from-amber-500 hover:to-emerald-500 text-white font-extrabold text-xs flex items-center gap-2 disabled:opacity-50"
                >
                  {isSavingWinners ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-3.5 h-3.5" />
                      <span>Save Winners</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Upload / Replace Draw Video Modal */}
      {uploadVideoLottery && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[90vh] max-h-[90dvh] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between shrink-0 bg-slate-900/90">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
                  <Video className="w-5 h-5 text-purple-400" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white">
                    {uploadVideoLottery.drawVideoUrl ? 'Replace Draw Video' : 'Upload Draw Video'}
                  </h3>
                  <p className="text-[11px] text-slate-400 truncate max-w-[280px]">{uploadVideoLottery.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !isUploadingVideoStandalone && setUploadVideoLottery(null)}
                disabled={isUploadingVideoStandalone}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUploadVideoStandaloneSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {uploadVideoStandaloneError && (
                  <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{uploadVideoStandaloneError}</span>
                  </div>
                )}

                <div className="p-3 rounded-2xl bg-slate-950/80 border border-slate-800 text-xs text-slate-300 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">Winner Ticket:</span>
                    <span className="font-mono text-amber-400 font-extrabold">
                      #{uploadVideoLottery.winningNumber ?? uploadVideoLottery.latestDraw?.winningNumber ?? '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Current Video Status:</span>
                    <span className={uploadVideoLottery.drawVideoUrl ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                      {uploadVideoLottery.drawVideoUrl ? 'Attached on Telegram CDN' : 'Pending Upload'}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-200 mb-1">
                    Select Video File (MP4, MOV, WebM - Max 50MB) *
                  </label>
                  <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
                    <input
                      type="file"
                      accept="video/*,video/mp4,video/quicktime,video/webm"
                      id="standalone-draw-video-input"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) setVideoFileToUpload(file);
                      }}
                    />
                    <label
                      htmlFor="standalone-draw-video-input"
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer shadow-md shadow-purple-600/20 transition-all active:scale-95"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{videoFileToUpload ? 'Choose Different Video' : 'Browse Video File'}</span>
                    </label>

                    {videoFileToUpload && (
                      <div className="flex items-center justify-between text-xs text-slate-200 bg-slate-900 p-3 rounded-xl border border-purple-500/30">
                        <div className="flex items-center gap-2 min-w-0">
                          <Video className="w-4 h-4 text-purple-400 shrink-0" />
                          <span className="truncate font-medium">{videoFileToUpload.name}</span>
                          <span className="text-[10px] text-slate-400 shrink-0">
                            ({(videoFileToUpload.size / (1024 * 1024)).toFixed(1)} MB)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setVideoFileToUpload(null)}
                          className="text-rose-400 hover:text-rose-300 text-xs ml-2 font-bold"
                        >
                          ✕
                        </button>
                      </div>
                    )}

                    <div className="p-3 rounded-xl bg-purple-950/20 border border-purple-900/30 text-[10px] text-purple-300 leading-relaxed">
                      💡 <strong>Telegram Bot Storage:</strong> Video files are sent to your Telegram bot channel/chat and hosted on Telegram&apos;s high-speed CDN with zero database storage costs, supporting full HTTP range video seeking for customers.
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 py-4 bg-slate-900/90 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isUploadingVideoStandalone}
                  onClick={() => setUploadVideoLottery(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!videoFileToUpload || isUploadingVideoStandalone}
                  className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-extrabold text-xs shadow-lg shadow-purple-600/20 flex items-center gap-2 disabled:opacity-50 transition-all active:scale-95"
                >
                  {isUploadingVideoStandalone ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Uploading to Telegram...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload to Telegram CDN</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Video Playback Modal */}
      {previewVideoModal && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between bg-slate-900">
              <div className="flex items-center gap-2">
                <Video className="w-4 h-4 text-emerald-400" />
                <span className="text-xs font-bold text-white truncate max-w-md">
                  Draw Verification Video: {previewVideoModal.title}
                </span>
              </div>
              <button
                onClick={() => setPreviewVideoModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-black p-2 flex items-center justify-center">
              <video
                controls
                autoPlay
                playsInline
                className="w-full max-h-[70vh] rounded-2xl bg-black"
                src={previewVideoModal.url}
              >
                Your browser does not support the video tag.
              </video>
            </div>
            <div className="px-4 py-2.5 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400 flex items-center justify-between">
              <span>Streaming from Telegram Bot CDN</span>
              <button
                onClick={() => setPreviewVideoModal(null)}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold"
              >
                Close
              </button>
            </div>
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
          showCancel={confirmModal.showCancel}
          inputLabel={confirmModal.inputLabel}
          inputPlaceholder={confirmModal.inputPlaceholder}
          inputRequired={confirmModal.inputRequired}
          isProcessing={isModalProcessing}
          error={confirmModal.error}
          onConfirm={confirmModal.onConfirm}
          onCancel={() => {
            if (!isModalProcessing) setConfirmModal(null);
          }}
        />
      )}
    </div>
  );
};
