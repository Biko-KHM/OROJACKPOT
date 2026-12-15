import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Search,
  Loader2,
  Clock,
  CheckCircle2,
  Lock,
  Eye,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  UserPlus,
  Ticket,
  X,
  RotateCcw,
  User,
  Phone,
  FileSpreadsheet,
} from 'lucide-react';
import { api, peekCached } from '../../api/client.js';
import { AdminLottery, NumberInventoryItem, NumberStatus } from '../../types/index.js';
import { CustomLoader } from '../CustomLoader.js';
import { exportCampaignApprovedExcel } from '../../utils/excelExport.js';
import { useRealtimeAdminSync } from '../../lib/realtimeSync.js';
import { ReviewerBadge } from './ReviewerBadge.js';

interface InventoryViewProps {
  initialLotteryId?: string;
  initialLotteryTitle?: string;
  isActive?: boolean;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  initialLotteryId,
  initialLotteryTitle: _initialLotteryTitle,
  isActive = true,
}) => {
  const cachedCampaigns = peekCached<AdminLottery[]>('admin_lotteries_ALL') ?? [];
  const defaultLotteryId = initialLotteryId || cachedCampaigns[0]?.id || '';
  const initialCachedInventory = defaultLotteryId
    ? peekCached<NumberInventoryItem[]>(`admin_inventory_${defaultLotteryId}_ALL_`) ?? []
    : [];

  const [campaigns, setCampaigns] = useState<AdminLottery[]>(cachedCampaigns);
  const [selectedLotteryId, setSelectedLotteryId] = useState<string>(defaultLotteryId);
  const [rawInventory, setRawInventory] = useState<NumberInventoryItem[]>(initialCachedInventory);
  const [isLoading, setIsLoading] = useState(
    Boolean(defaultLotteryId && initialCachedInventory.length === 0),
  );
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchNumber, setSearchNumber] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  // Manual Reserve Modal States
  const [selectedItemForReserve, setSelectedItemForReserve] = useState<NumberInventoryItem | null>(null);
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [isCompactPagination, setIsCompactPagination] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 639px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = (e: MediaQueryListEvent) => setIsCompactPagination(e.matches);
    setIsCompactPagination(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Release Number States
  const [selectedItemForRelease, setSelectedItemForRelease] = useState<NumberInventoryItem | null>(null);
  const [isReleasing, setIsReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  // Sync with prop when navigating from Campaigns inspect
  useEffect(() => {
    if (initialLotteryId) {
      setSelectedLotteryId(initialLotteryId);
    }
  }, [initialLotteryId]);

  // Load campaigns list for selector once (cached via SWR, never loops on selection change)
  const loadCampaigns = useCallback(async (forceRefresh = false) => {
    try {
      const data = await api.getAdminLotteries(undefined, { forceRefresh });
      const list = Array.isArray(data) ? data : [];
      setCampaigns(list);
      if (list.length > 0) {
        setSelectedLotteryId((prev) => prev || initialLotteryId || list[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load campaigns');
    }
  }, [initialLotteryId]);

  useEffect(() => {
    void loadCampaigns(false);
  }, [loadCampaigns]);

  const fetchInventory = useCallback(async (forceRefresh = false) => {
    if (!selectedLotteryId) return;
    const cached = !forceRefresh
      ? peekCached<NumberInventoryItem[]>(`admin_inventory_${selectedLotteryId}_ALL_`)
      : null;

    if (cached) {
      setRawInventory(cached);
      setIsLoading(false);
    } else if (forceRefresh || rawInventory.length === 0) {
      setIsLoading(true);
    }

    setError(null);
    try {
      const data = await api.getLotteryInventory(selectedLotteryId, undefined, undefined, {
        forceRefresh,
      });
      setRawInventory(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      if (!cached) {
        setError(err instanceof Error ? err.message : 'Failed to load number inventory');
      }
    } finally {
      setIsLoading(false);
    }
  }, [selectedLotteryId]);

  useEffect(() => {
    if (isActive && selectedLotteryId) {
      void fetchInventory(false);
    }
  }, [isActive, selectedLotteryId, fetchInventory]);

  useRealtimeAdminSync(['inventory'], () => {
    if (selectedLotteryId) {
      void fetchInventory(true);
    }
  });

  // Client-side instant filtering (0ms status/search filtering without extra network round-trips)
  const inventory = useMemo(() => {
    const trimmed = searchNumber.trim();
    const searchVal = trimmed ? parseInt(trimmed, 10) : undefined;
    return rawInventory.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== (statusFilter as NumberStatus)) {
        return false;
      }
      if (searchVal !== undefined && !isNaN(searchVal) && item.numberValue !== searchVal) {
        return false;
      }
      return true;
    });
  }, [rawInventory, statusFilter, searchNumber]);

  // Reset to first page when campaign, filters, or page size change
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedLotteryId, statusFilter, searchNumber, pageSize]);

  const selectedCampaign = campaigns.find((c) => c.id === selectedLotteryId);

  const totalItems = inventory.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalItems);
  const paginatedInventory = inventory.slice(startIndex, endIndex);

  const getVisiblePages = () => {
    const delta = isCompactPagination ? 0 : 2;
    const range: (number | string)[] = [];
    const left = Math.max(2, currentPage - delta);
    const right = Math.min(totalPages - 1, currentPage + delta);

    range.push(1);
    if (left > 2) {
      range.push('...');
    }
    for (let i = left; i <= right; i++) {
      range.push(i);
    }
    if (right < totalPages - 1) {
      range.push('...');
    }
    if (totalPages > 1) {
      range.push(totalPages);
    }
    return range;
  };

  // Open Reserve Modal
  const handleOpenReserveModal = (item: NumberInventoryItem) => {
    setSelectedItemForReserve(item);
    setCustomerPhone('');
    setCustomerName('');
    setModalError(null);
  };

  const handleCloseReserveModal = () => {
    if (isSubmitting) return;
    setSelectedItemForReserve(null);
    setModalError(null);
  };

  // Submit Manual Reservation
  const handleSubmitReserve = async () => {
    if (!selectedLotteryId || !selectedItemForReserve) return;
    const cleanPhone = customerPhone.trim();
    const cleanName = customerName.trim();
    const normalizedPhoneDigits = cleanPhone.replace(/[\s\-()]/g, '');

    if (!cleanPhone) {
      setModalError('Customer Phone Number is required to reserve a ticket.');
      return;
    }

    if (!/^\+?\d{7,15}$/.test(normalizedPhoneDigits)) {
      setModalError('Please enter a valid Customer Phone Number (7–15 digits).');
      return;
    }

    setIsSubmitting(true);
    setModalError(null);

    try {
      const res = await api.manualReserveNumber(selectedLotteryId, {
        numberValue: selectedItemForReserve.numberValue,
        customerPhone: cleanPhone || undefined,
        customerName: cleanName || undefined,
      });

      // Show success toast
      const customerDisplay =
        res.customer.firstName ||
        (res.customer.username ? `@${res.customer.username}` : null) ||
        res.customer.phone ||
        `TG ID: ${res.customer.telegramUserId}`;
      setSuccessToast(
        `Ticket #${res.numberValue} marked as SOLD for ${customerDisplay}! User board & progress updated.`,
      );

      // Close modal
      setSelectedItemForReserve(null);

      // Refresh both inventory & campaigns so progress bar and stats update
      await Promise.all([fetchInventory(true), loadCampaigns(true)]);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to reserve number');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Release Number
  const handleOpenReleaseConfirm = (item: NumberInventoryItem) => {
    setSelectedItemForRelease(item);
    setReleaseError(null);
  };

  const handleConfirmRelease = async () => {
    if (!selectedLotteryId || !selectedItemForRelease) return;
    setIsReleasing(true);
    setReleaseError(null);
    try {
      await api.manualReleaseNumber(selectedLotteryId, selectedItemForRelease.numberValue);
      setSuccessToast(`Ticket #${selectedItemForRelease.numberValue} has been released back to AVAILABLE.`);
      setSelectedItemForRelease(null);
      await Promise.all([fetchInventory(true), loadCampaigns(true)]);
    } catch (err) {
      setReleaseError(err instanceof Error ? err.message : 'Failed to release number');
    } finally {
      setIsReleasing(false);
    }
  };

  const handleExportApprovedExcel = async () => {
    if (!selectedLotteryId) return;
    setIsExporting(true);
    setError(null);
    try {
      const result = await exportCampaignApprovedExcel(selectedLotteryId);
      setSuccessToast(result.statusMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export approved members');
    } finally {
      setIsExporting(false);
    }
  };

  const getStatusBadge = (item: NumberInventoryItem) => {
    switch (item.status) {
      case 'AVAILABLE':
        return (
          <button
            type="button"
            onClick={() => handleOpenReserveModal(item)}
            className="group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-emerald-500/10 hover:bg-emerald-500 text-emerald-400 hover:text-black border border-emerald-500/25 hover:border-emerald-400 transition-all cursor-pointer shadow-sm active:scale-95 whitespace-nowrap"
            title={`Click to manually reserve ticket #${item.numberValue} for a customer`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 group-hover:text-black transition-colors shrink-0" />
            <span>AVAILABLE</span>
            <span className="ml-0.5 text-[9px] px-1 py-0.2 rounded bg-emerald-500/20 group-hover:bg-black/20 text-emerald-300 group-hover:text-black font-black uppercase">
              + Reserve
            </span>
          </button>
        );
      case 'HELD':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-amber-500/10 text-amber-400 border border-amber-500/20 whitespace-nowrap">
            <Clock className="w-3 h-3 shrink-0" />
            HELD
          </span>
        );
      case 'PENDING_REVIEW':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-purple-500/10 text-purple-400 border border-purple-500/20 whitespace-nowrap">
            <Eye className="w-3 h-3 shrink-0" />
            PENDING REVIEW
          </span>
        );
      case 'RESERVED':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-slate-800 text-slate-300 border border-slate-700 whitespace-nowrap">
            <Lock className="w-3 h-3 shrink-0" />
            RESERVED / SOLD
          </span>
        );
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Compact Top Action Bar */}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void handleExportApprovedExcel()}
          disabled={isExporting || !selectedLotteryId}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-300 border border-emerald-500/30 font-bold text-xs transition-colors disabled:opacity-40 active:scale-95"
          title="Export approved members for this campaign to Excel (.xlsx)"
        >
          <FileSpreadsheet className={`w-3.5 h-3.5 text-emerald-400 ${isExporting ? 'animate-pulse' : ''}`} />
          <span>{isExporting ? 'Exporting...' : 'Export Excel'}</span>
        </button>
      </div>

      {/* Success Notification Banner */}
      {successToast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between gap-3 animate-in fade-in duration-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span className="font-medium">{successToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessToast(null)}
            className="p-1 rounded-lg text-emerald-400 hover:text-white hover:bg-emerald-500/20 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Campaign Selector & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-900/60 p-4 rounded-3xl border border-slate-800">
        {/* Campaign Dropdown */}
        <div>
          <label className="block text-[11px] font-bold text-white uppercase tracking-wider mb-1">
            Selected Campaign
          </label>
          <select
            value={selectedLotteryId}
            onChange={(e) => setSelectedLotteryId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white font-medium focus:outline-none focus:border-emerald-500"
          >
            {(Array.isArray(campaigns) ? campaigns : []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title} ({c.status})
              </option>
            ))}
          </select>
        </div>

        {/* Status Filter */}
        <div>
          <label className="block text-[11px] font-bold text-white uppercase tracking-wider mb-1">
            Status Filter
          </label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white font-medium focus:outline-none focus:border-emerald-500"
          >
            <option value="ALL">All Statuses</option>
            <option value="AVAILABLE">AVAILABLE</option>
            <option value="HELD">HELD</option>
            <option value="PENDING_REVIEW">PENDING REVIEW</option>
            <option value="RESERVED">RESERVED (Confirmed)</option>
          </select>
        </div>

        {/* Search Number */}
        <div>
          <label className="block text-[11px] font-bold text-white uppercase tracking-wider mb-1">
            Search Number
          </label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-300 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="number"
              placeholder="e.g. 42"
              value={searchNumber}
              onChange={(e) => setSearchNumber(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-white focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>
      </div>

      {/* Quick Summary & Page Size Controls */}
      {!isLoading && inventory.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-white/90">
              Showing <span className="font-bold text-white">{totalItems === 0 ? 0 : startIndex + 1}</span>–
              <span className="font-bold text-white">{endIndex}</span> of{' '}
              <span className="font-bold text-emerald-400">{totalItems}</span> numbers
            </span>
            <div className="hidden sm:flex items-center gap-1.5 ml-2 pl-3 border-l border-slate-800 text-[11px] text-white/90">
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                {inventory.filter((i) => i.status === 'AVAILABLE').length} Available
              </span>
              <span className="inline-flex items-center gap-1 text-amber-400 ml-2">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                {inventory.filter((i) => i.status === 'HELD' || i.status === 'PENDING_REVIEW').length} Held
              </span>
              <span className="inline-flex items-center gap-1 text-white/90 ml-2">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                {inventory.filter((i) => i.status === 'RESERVED').length} Reserved
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            <span className="text-[11px] font-bold text-white/90 uppercase tracking-wider">Per Page:</span>
            <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-950 border border-slate-800">
              {[20, 40, 100].map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPageSize(size)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${pageSize === size
                    ? 'bg-emerald-500 text-black shadow-sm font-extrabold'
                    : 'text-white/90 hover:text-white hover:bg-slate-900'
                    }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {isLoading && inventory.length === 0 ? (
        <CustomLoader
          fullScreen={false}
          message="Loading number inventory"
          subtitle="Scanning ticket allocations, reservations, and claimed numbers"
        />
      ) : inventory.length === 0 ? (
        <div className="text-center py-16 bg-slate-900/40 rounded-3xl border border-slate-800 text-white/90 text-xs">
          No inventory numbers found for this campaign or filter.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-2xl border border-[#1a2230] bg-[#0e131b] shadow-xl shadow-black/20 custom-scrollbar">
            <table className="w-full min-w-[640px] table-fixed text-left text-xs border-collapse">
              <colgroup>
                <col className="w-[14%]" />
                <col className="w-[28%]" />
                <col className="w-[40%]" />
                <col className="w-[18%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-[#1a2230] bg-[#080b10]/95 text-white/90 font-bold uppercase tracking-wider text-[10px] divide-x divide-[#1a2230]/50">
                  <th className="py-3 px-3.5 whitespace-nowrap">Number</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">Status</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">Customer</th>
                  <th className="py-3 px-3.5 whitespace-nowrap text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2230]/80">
                {paginatedInventory.map((item) => (
                  <tr
                    key={item.id}
                    className="divide-x divide-[#1a2230]/40 even:bg-[#0b1017]/50 hover:bg-[#131923]/75 transition-colors"
                  >
                    <td className="py-2.5 px-3.5 align-middle font-mono font-bold text-white text-sm tabular-nums whitespace-nowrap">
                      {typeof item.numberValue === 'number' ? String(item.numberValue) : (item.numberValue ? String(item.numberValue) : '—')}
                    </td>
                    <td className="py-2.5 px-3.5 align-middle whitespace-nowrap">{getStatusBadge(item)}</td>
                    <td className="py-2.5 px-3.5 align-middle text-slate-300">
                      {item.activeClaim ? (
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-white truncate">
                            {item.activeClaim.customerFirstName ||
                              (item.activeClaim.customerUsername ? `@${item.activeClaim.customerUsername}` : null) ||
                              item.activeClaim.customerPhone ||
                              'Customer'}
                          </div>
                          <div className="text-[10px] text-white/90 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {item.activeClaim.customerPhone && (
                              <span className="font-mono text-emerald-400 tabular-nums">{item.activeClaim.customerPhone}</span>
                            )}
                            {item.activeClaim.customerUsername && (
                              <span className="truncate max-w-[140px]">@{item.activeClaim.customerUsername}</span>
                            )}
                            {!item.activeClaim.customerPhone && !item.activeClaim.customerUsername && (
                              <span className="font-mono">TG ID: {item.activeClaim.customerTelegramId}</span>
                            )}
                          </div>
                          {item.status === 'RESERVED' && item.activeClaim.approvedBy && (
                            <div className="pt-1">
                              <ReviewerBadge
                                reviewer={item.activeClaim.approvedBy}
                                prefix="Approved by"
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-white/90 font-mono">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 align-middle text-right whitespace-nowrap">
                      {item.status === 'AVAILABLE' ? (
                        <button
                          type="button"
                          onClick={() => handleOpenReserveModal(item)}
                          className="inline-flex items-center justify-center gap-1.5 min-w-[92px] px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-black shadow-md shadow-emerald-500/20 transition-all active:scale-95"
                          title="Manually reserve for customer"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Reserve</span>
                        </button>
                      ) : item.status === 'RESERVED' ? (
                        <button
                          type="button"
                          onClick={() => handleOpenReleaseConfirm(item)}
                          className="inline-flex items-center justify-center gap-1.5 min-w-[92px] px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white border border-rose-500/20 transition-all active:scale-95"
                          title="Release number back to AVAILABLE"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Release</span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center justify-center min-w-[92px] px-2.5 py-1 rounded-lg bg-slate-800/50 border border-slate-700/50 text-[11px] text-white/90 font-mono">
                          Locked
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination Navigation Footer */}
          {totalPages > 1 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 sm:p-4 rounded-2xl border border-[#1a2230] bg-[#0e131b] shadow-lg">
              <div className="text-xs text-white/90">
                Page <span className="font-bold text-white">{currentPage}</span> of{' '}
                <span className="font-bold text-white">{totalPages}</span>{' '}
                <span className="text-white/90">({totalItems} numbers total)</span>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-1 sm:gap-1.5 flex-nowrap w-full sm:w-auto">
                {/* First Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage === 1}
                  title="First Page"
                  aria-label="First Page"
                  className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-white/90 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors shrink-0"
                >
                  <ChevronsLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>

                {/* Previous Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  aria-label="Previous page"
                  className="inline-flex items-center gap-1 px-2 sm:px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-200 hover:text-white text-[11px] sm:text-xs font-bold disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors shrink-0 whitespace-nowrap"
                >
                  <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">Prev</span>
                  <span className="hidden sm:inline">Previous</span>
                </button>

                {/* Page numbers */}
                <div className="flex items-center justify-center gap-0.5 sm:gap-1 min-w-0">
                  {getVisiblePages().map((pageNum, idx) => {
                    if (pageNum === '...') {
                      return (
                        <span key={`ellipsis-${idx}`} className="px-1 text-xs text-white/90 font-bold">
                          ...
                        </span>
                      );
                    }
                    const num = pageNum as number;
                    const isActive = currentPage === num;
                    return (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setCurrentPage(num)}
                        className={`min-w-[24px] sm:min-w-[28px] h-7 px-1.5 sm:px-2 rounded-lg text-xs font-bold transition-all ${isActive
                          ? 'bg-emerald-500 text-black font-extrabold shadow-md shadow-emerald-500/20'
                          : 'text-white/90 hover:text-white hover:bg-slate-800'
                          }`}
                      >
                        {num}
                      </button>
                    );
                  })}
                </div>

                {/* Next Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  aria-label="Next page"
                  className="inline-flex items-center gap-1 px-2.5 sm:px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold text-[11px] sm:text-xs shadow-md shadow-emerald-500/20 transition-all disabled:opacity-30 disabled:bg-slate-950 disabled:text-white/50 disabled:shadow-none disabled:cursor-not-allowed border border-emerald-500/30 disabled:border-slate-800 shrink-0 whitespace-nowrap"
                >
                  <span>Next</span>
                  <span className="hidden sm:inline">{pageSize}</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                </button>

                {/* Last Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage === totalPages}
                  title="Last Page"
                  aria-label="Last Page"
                  className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-white/90 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors shrink-0"
                >
                  <ChevronsRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Manual Ticket Reservation Modal */}
      {selectedItemForReserve && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-md sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-3xl bg-slate-900 border border-slate-800 p-5 sm:p-7 shadow-2xl shadow-black/60 space-y-5">
            {/* Close button */}
            <button
              type="button"
              onClick={handleCloseReserveModal}
              disabled={isSubmitting}
              className="absolute top-4 right-4 sm:top-5 sm:right-5 p-2 rounded-xl text-slate-300 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Header */}
            <div className="flex items-center gap-3 pr-10 pt-0.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Ticket className="w-5 h-5" />
              </div>
              <h3 className="text-base sm:text-lg font-black text-white">Manual Ticket Reservation</h3>
            </div>

            {/* Ticket Summary Card */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800/80 flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <span className="text-[11px] font-bold text-white/85 uppercase tracking-wider block">
                  Campaign &amp; Ticket
                </span>
                <div className="flex items-baseline flex-wrap gap-x-2">
                  <span className="text-sm sm:text-base font-bold text-white">
                    {selectedCampaign?.title || 'Online House'}
                  </span>
                  <span className="font-mono text-base sm:text-lg font-black text-emerald-400">
                    #{selectedItemForReserve.numberValue}
                  </span>
                </div>
              </div>
              <div className="text-right shrink-0 space-y-1">
                <span className="text-[11px] font-bold text-white/85 uppercase tracking-wider block">
                  Ticket Price
                </span>
                <span className="text-sm sm:text-base font-black text-white font-mono">
                  {selectedCampaign?.ticketPriceMinor
                    ? `${(Number(selectedCampaign.ticketPriceMinor) / 100).toFixed(2)} ETB`
                    : '—'}
                </span>
              </div>
            </div>

            {modalError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs sm:text-sm flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Form Fields - Phone Number & Customer Full Name Only */}
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-950/70 border border-slate-800/80 space-y-5">
              <div className="flex items-center justify-between gap-2 pb-1">
                <span className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                  Buyer Contact Details
                </span>
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${customerPhone.trim()
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-300 border border-amber-500/25'
                    }`}
                >
                  Phone Number required *
                </span>
              </div>

              <div className="space-y-2">
                <label className="block text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                  Customer Phone Number <span className="text-amber-400">*</span>
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-300 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    required
                    placeholder="e.g. 0912 345 678"
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value);
                      if (modalError) setModalError(null);
                    }}
                    className="w-full pl-10 pr-3.5 py-3 rounded-xl bg-slate-900 border border-slate-800 text-sm text-white placeholder-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                  Customer Full Name <span className="text-white/90">(Optional)</span>
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-300 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="e.g. Abebe Kebede"
                    value={customerName}
                    onChange={(e) => {
                      setCustomerName(e.target.value);
                      if (modalError) setModalError(null);
                    }}
                    className="w-full pl-10 pr-3.5 py-3 rounded-xl bg-slate-900 border border-slate-800 text-sm text-white placeholder-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>

            {/* Modal Footer Buttons */}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={handleCloseReserveModal}
                disabled={isSubmitting}
                className="px-4 py-2.5 rounded-xl text-sm font-bold text-white/85 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitReserve}
                disabled={isSubmitting || !customerPhone.trim()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-extrabold bg-emerald-500 hover:bg-emerald-400 text-black shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Reserving...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Confirm & Reserve Ticket</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Release Confirmation Dialog */}
      {selectedItemForRelease && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-6 shadow-2xl shadow-black/60 space-y-4">
            <button
              type="button"
              onClick={() => setSelectedItemForRelease(null)}
              disabled={isReleasing}
              className="absolute top-5 right-5 p-2 rounded-xl text-white/90 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-black text-white">Release Ticket</h3>
                <p className="text-xs text-white/90">
                  Return ticket #{selectedItemForRelease.numberValue} back to AVAILABLE
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-300">
              Are you sure you want to release ticket <strong>#{selectedItemForRelease.numberValue}</strong>?
              The active reservation claim will be cancelled and the ticket will become available for customer purchase again.
            </p>

            {releaseError && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span>{releaseError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setSelectedItemForRelease(null)}
                disabled={isReleasing}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white/90 hover:text-white hover:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRelease}
                disabled={isReleasing}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold bg-rose-500 hover:bg-rose-400 text-white shadow-lg shadow-rose-500/20 transition-all disabled:opacity-50"
              >
                {isReleasing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Releasing...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Yes, Release Ticket</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
