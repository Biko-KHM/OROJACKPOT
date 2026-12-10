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
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  initialLotteryId,
  initialLotteryTitle: _initialLotteryTitle,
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
  const [customerIdentifier, setCustomerIdentifier] = useState('');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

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
    if (selectedLotteryId) {
      void fetchInventory(false);
    }
  }, [selectedLotteryId, fetchInventory]);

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
    const delta = 2;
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
    setCustomerIdentifier('');
    setNotes('');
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
    const rawId = customerIdentifier.trim();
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
        customerIdentifier: rawId || undefined,
        notes: notes.trim() || undefined,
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
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-black text-white tracking-tight">Number Inventory Inspector</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Inspect live claims, allocate numbers manually, and audit owner reservations
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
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
          <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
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
          <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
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
          <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
            Search Number
          </label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="number"
              placeholder="e.g. 42"
              value={searchNumber}
              onChange={(e) => setSearchNumber(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>
      </div>

      {/* Quick Summary & Page Size Controls */}
      {!isLoading && inventory.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">
              Showing <span className="font-bold text-white">{totalItems === 0 ? 0 : startIndex + 1}</span>–
              <span className="font-bold text-white">{endIndex}</span> of{' '}
              <span className="font-bold text-emerald-400">{totalItems}</span> numbers
            </span>
            <div className="hidden sm:flex items-center gap-1.5 ml-2 pl-3 border-l border-slate-800 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                {inventory.filter((i) => i.status === 'AVAILABLE').length} Available
              </span>
              <span className="inline-flex items-center gap-1 text-amber-400 ml-2">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                {inventory.filter((i) => i.status === 'HELD' || i.status === 'PENDING_REVIEW').length} Held
              </span>
              <span className="inline-flex items-center gap-1 text-slate-400 ml-2">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                {inventory.filter((i) => i.status === 'RESERVED').length} Reserved
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Per Page:</span>
            <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-950 border border-slate-800">
              {[20, 40, 100].map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPageSize(size)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${pageSize === size
                    ? 'bg-emerald-500 text-black shadow-sm font-extrabold'
                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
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
        <div className="text-center py-16 bg-slate-900/40 rounded-3xl border border-slate-800 text-slate-400 text-xs">
          No inventory numbers found for this campaign or filter.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-2xl border border-[#1a2230] bg-[#0e131b] shadow-xl shadow-black/20 custom-scrollbar">
            <table className="w-full min-w-[760px] table-fixed text-left text-xs border-collapse">
              <colgroup>
                <col className="w-[12%]" />
                <col className="w-[23%]" />
                <col className="w-[32%]" />
                <col className="w-[17%]" />
                <col className="w-[16%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-[#1a2230] bg-[#080b10]/95 text-slate-400 font-bold uppercase tracking-wider text-[10px] divide-x divide-[#1a2230]/50">
                  <th className="py-3 px-3.5 whitespace-nowrap">Number</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">Status</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">Customer</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">Hold / Expiry Time</th>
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
                      #{typeof item.numberValue === 'number' ? item.numberValue.toString().padStart(4, '0') : (item.numberValue ? String(item.numberValue) : '—')}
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
                          <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
                            <div className="pt-0.5">
                              <ReviewerBadge
                                reviewer={item.activeClaim.approvedBy}
                                prefix="Approved by"
                                compact
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-600 font-mono">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 align-middle text-slate-400 text-[11px] whitespace-nowrap">
                      {item.activeClaim?.heldUntil ? (
                        <span className="text-amber-400 font-mono tabular-nums">
                          {new Date(item.activeClaim.heldUntil).toLocaleTimeString()}
                        </span>
                      ) : (
                        <span className="text-slate-600 font-mono">—</span>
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
                        <span className="inline-flex items-center justify-center min-w-[92px] px-2.5 py-1 rounded-lg bg-slate-800/50 border border-slate-700/50 text-[11px] text-slate-400 font-mono">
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
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl border border-[#1a2230] bg-[#0e131b] shadow-lg">
              <div className="text-xs text-slate-400">
                Page <span className="font-bold text-white">{currentPage}</span> of{' '}
                <span className="font-bold text-white">{totalPages}</span>{' '}
                <span className="text-slate-600">({totalItems} numbers total)</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {/* First Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage === 1}
                  title="First Page"
                  className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors"
                >
                  <ChevronsLeft className="w-4 h-4" />
                </button>

                {/* Previous Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-bold disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                {/* Page numbers */}
                <div className="flex items-center gap-1">
                  {getVisiblePages().map((pageNum, idx) => {
                    if (pageNum === '...') {
                      return (
                        <span key={`ellipsis-${idx}`} className="px-1.5 text-xs text-slate-600 font-bold">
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
                        className={`min-w-[28px] h-7 px-2 rounded-lg text-xs font-bold transition-all ${isActive
                          ? 'bg-emerald-500 text-black font-extrabold shadow-md shadow-emerald-500/20'
                          : 'text-slate-400 hover:text-white hover:bg-slate-800'
                          }`}
                      >
                        {num}
                      </button>
                    );
                  })}
                </div>

                {/* Next Page with dynamic page size label */}
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold text-xs shadow-md shadow-emerald-500/20 transition-all disabled:opacity-30 disabled:bg-slate-950 disabled:text-slate-600 disabled:shadow-none disabled:cursor-not-allowed border border-emerald-500/30 disabled:border-slate-800"
                >
                  <span>Next {pageSize}</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>

                {/* Last Page */}
                <button
                  type="button"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage === totalPages}
                  title="Last Page"
                  className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed border border-slate-800 transition-colors"
                >
                  <ChevronsRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Manual Ticket Reservation Modal */}
      {selectedItemForReserve && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-lg rounded-3xl bg-slate-900 border border-slate-800 p-6 shadow-2xl shadow-black/60 space-y-5">
            {/* Close button */}
            <button
              type="button"
              onClick={handleCloseReserveModal}
              disabled={isSubmitting}
              className="absolute top-5 right-5 p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Header */}
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Ticket className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-black text-white">Manual Ticket Reservation</h3>
                <p className="text-xs text-slate-400">
                  Book ticket directly for offline buyers, cash, or bank transfers
                </p>
              </div>
            </div>

            {/* Ticket Summary Card */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800/80 flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  Campaign & Ticket
                </span>
                <span className="text-sm font-bold text-white">
                  {selectedCampaign?.title || 'Lottery'}
                </span>
                <span className="ml-2 font-mono text-sm font-black text-emerald-400">
                  #{selectedItemForReserve.numberValue.toString().padStart(4, '0')}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  Ticket Price
                </span>
                <span className="text-sm font-black text-white font-mono">
                  {selectedCampaign?.ticketPriceMinor
                    ? `${(Number(selectedCampaign.ticketPriceMinor) / 100).toFixed(2)} ETB`
                    : '—'}
                </span>
              </div>
            </div>

            {modalError && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Form Fields */}
            <div className="space-y-3.5 text-xs">
              <div className="p-3 rounded-2xl bg-slate-950/70 border border-slate-800/80 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                    Buyer Contact Details
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${customerPhone.trim()
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                      : 'bg-amber-500/10 text-amber-300 border border-amber-500/25'
                      }`}
                  >
                    Phone Number required *
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                    Customer Phone Number <span className="text-amber-400">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      required
                      placeholder="e.g. 0912 345 678"
                      value={customerPhone}
                      onChange={(e) => {
                        setCustomerPhone(e.target.value);
                        if (modalError) setModalError(null);
                      }}
                      className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-600 font-mono focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                    Customer Full Name <span className="text-slate-500">(Optional)</span>
                  </label>
                  <div className="relative">
                    <User className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="e.g. Abebe Kebede"
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        if (modalError) setModalError(null);
                      }}
                      className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Telegram Username or ID <span className="text-slate-500">(Optional)</span>
                </label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="e.g. @username or 98234812"
                    value={customerIdentifier}
                    onChange={(e) => setCustomerIdentifier(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <p className="text-[10px] text-slate-500 mt-1">
                  Optional. Links to their Telegram profile if provided; otherwise an offline buyer record is saved.
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Admin Notes / Remarks <span className="text-slate-500">(Optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. Paid cash / offline bank transfer"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Notice banner */}
            <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-300 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <span>
                Marks this number as <strong>RESERVED / SOLD</strong> immediately on the user ticket board with no payment approval needed.
              </span>
            </div>

            {/* Modal Footer Buttons */}
            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={handleCloseReserveModal}
                disabled={isSubmitting}
                className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitReserve}
                disabled={isSubmitting || !customerPhone.trim()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 text-black shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Reserving...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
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
              className="absolute top-5 right-5 p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-black text-white">Release Ticket</h3>
                <p className="text-xs text-slate-400">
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
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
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
