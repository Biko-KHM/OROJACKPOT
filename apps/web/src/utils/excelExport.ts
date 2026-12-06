import {
  buildApprovedMembersXlsx,
  buildApprovedMembersExportFilename,
} from '@tg-lottery/shared';
import { api } from '../api/client.js';
import { ApprovedMembersExportPayload } from '../types/index.js';

export { buildApprovedMembersXlsx, buildApprovedMembersExportFilename };

export type ExcelDeliveryMethod =
  | 'blob'
  | 'telegram_download_file'
  | 'telegram_open_link'
  | 'telegram_chat_only'
  | 'window_open';

export interface ExcelDownloadResult {
  filename: string;
  totalApproved: number;
  lotteryTitle: string;
  method: ExcelDeliveryMethod;
  sentToTelegram: boolean;
  statusMessage: string;
}

interface TelegramWebAppDownloadBridge {
  initData?: string;
  platform?: string;
  initDataUnsafe?: {
    user?: {
      id?: number | string;
    };
  };
  downloadFile?: (
    params: { url: string; file_name: string },
    callback?: (accepted: boolean) => void,
  ) => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
}

function getTelegramBridge(): TelegramWebAppDownloadBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Telegram?: { WebApp?: TelegramWebAppDownloadBridge } }).Telegram?.WebApp;
}

export function isTelegramMiniAppEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const tg = getTelegramBridge();
  const hasRealInitData = Boolean(tg?.initData && tg.initData.trim().length > 0);
  const hasTelegramPlatform = Boolean(tg?.platform && tg.platform !== 'unknown');
  const hasTelegramUserAgent =
    typeof navigator !== 'undefined' && /Telegram/i.test(navigator.userAgent || '');
  return hasRealInitData || hasTelegramPlatform || hasTelegramUserAgent;
}

function toAbsoluteUrl(pathOrUrl: string): string {
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    return pathOrUrl;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      return new URL(pathOrUrl, window.location.origin).toString();
    } catch {
      return pathOrUrl;
    }
  }
  return pathOrUrl;
}

function triggerBrowserBlobDownload(payload: ApprovedMembersExportPayload, filename: string): void {
  const xlsxBytes = buildApprovedMembersXlsx(payload.lotteryTitle || 'Approved Members', payload.rows);
  const blob = new Blob([xlsxBytes.slice().buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Delay URL revocation slightly so slower browsers finish reading the blob
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Triggers Excel (.xlsx) download cleanly across standard desktop/mobile browsers
 * and Telegram Mini App WebViews (where HTML blob: <a download> links are blocked).
 */
export async function downloadApprovedMembersExcel(
  payload: ApprovedMembersExportPayload,
  options?: {
    onSendToTelegram?: (telegramChatId?: string | number) => Promise<{ sent: boolean }>;
  },
): Promise<ExcelDownloadResult> {
  const filename =
    payload.filename ||
    buildApprovedMembersExportFilename(payload.lotterySlug, payload.lotteryTitle);
  const inTelegramMiniApp = isTelegramMiniAppEnvironment();

  const untakenSummary =
    payload.totalUntaken !== undefined ? ` (${payload.totalUntaken} untaken included)` : '';

  if (!inTelegramMiniApp) {
    triggerBrowserBlobDownload(payload, filename);
    return {
      filename,
      totalApproved: payload.totalApproved,
      lotteryTitle: payload.lotteryTitle,
      method: 'blob',
      sentToTelegram: false,
      statusMessage: `Exported ${payload.totalApproved} approved ticket(s) for "${payload.lotteryTitle}" to Excel (${filename}).${untakenSummary}`,
    };
  }

  const tg = getTelegramBridge();
  const tgChatId = tg?.initDataUnsafe?.user?.id;
  const absoluteDownloadUrl = payload.downloadPath ? toAbsoluteUrl(payload.downloadPath) : '';

  // Also deliver straight to the admin's Telegram Bot chat so the file is guaranteed accessible
  let sentToTelegram = false;
  if (options?.onSendToTelegram) {
    try {
      const botRes = await options.onSendToTelegram(tgChatId);
      sentToTelegram = Boolean(botRes?.sent);
    } catch {
      sentToTelegram = false;
    }
  }

  let method: ExcelDeliveryMethod = sentToTelegram ? 'telegram_chat_only' : 'blob';

  if (absoluteDownloadUrl) {
    if (typeof tg?.downloadFile === 'function') {
      method = 'telegram_download_file';
      try {
        tg.downloadFile({ url: absoluteDownloadUrl, file_name: filename }, (accepted) => {
          if (!accepted && typeof tg.openLink === 'function') {
            tg.openLink(absoluteDownloadUrl, { try_instant_view: false });
          }
        });
      } catch {
        if (typeof tg?.openLink === 'function') {
          method = 'telegram_open_link';
          tg.openLink(absoluteDownloadUrl, { try_instant_view: false });
        }
      }
    } else if (typeof tg?.openLink === 'function') {
      method = 'telegram_open_link';
      tg.openLink(absoluteDownloadUrl, { try_instant_view: false });
    } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
      method = 'window_open';
      window.open(absoluteDownloadUrl, '_blank', 'noopener,noreferrer');
    } else if (!sentToTelegram) {
      triggerBrowserBlobDownload(payload, filename);
    }
  } else if (!sentToTelegram) {
    triggerBrowserBlobDownload(payload, filename);
  }

  const deliveryNote = sentToTelegram
    ? 'Sent directly to your Telegram Bot chat and triggered file download.'
    : method === 'telegram_download_file'
    ? 'Confirm the Telegram download prompt to save the file.'
    : 'Opened download link in your browser to save to Downloads.';

  return {
    filename,
    totalApproved: payload.totalApproved,
    lotteryTitle: payload.lotteryTitle,
    method,
    sentToTelegram,
    statusMessage: `Exported ${payload.totalApproved} approved ticket(s) for "${payload.lotteryTitle}" (${filename}). ${deliveryNote}`,
  };
}

/**
 * Fetches approved members for a campaign and delivers the Excel (.xlsx) workbook
 * using the optimal browser or Telegram Mini App delivery channel.
 */
export async function exportCampaignApprovedExcel(lotteryId: string): Promise<ExcelDownloadResult> {
  const payload = await api.exportApprovedMembers(lotteryId);
  return downloadApprovedMembersExcel(payload, {
    onSendToTelegram: (telegramChatId) =>
      api.sendApprovedExportToTelegram(lotteryId, telegramChatId),
  });
}
