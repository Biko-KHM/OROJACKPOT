import React from 'react';
import { Crown, ShieldCheck } from 'lucide-react';
import type { ReviewerSummary } from '../../types/index.js';

export function getReviewerInitials(name: string): string {
  const cleaned = name.replace(/^@/, '').trim();
  if (!cleaned) return 'AD';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export function resolveReviewerLabel(reviewer: ReviewerSummary): string {
  return reviewer.displayName || (reviewer.username ? `@${reviewer.username}` : reviewer.email || 'Admin');
}

interface ReviewerBadgeProps {
  reviewer: ReviewerSummary;
  prefix?: string;
  active?: boolean;
  compact?: boolean;
  onClick?: (e: React.MouseEvent) => void;
}

/**
 * Role-styled Superadmin/Admin approval stamp chip used across Admin views only.
 */
export const ReviewerBadge: React.FC<ReviewerBadgeProps> = React.memo(
  ({ reviewer, prefix = 'Approved by', active = false, compact = false, onClick }) => {
    const isSuperadmin = reviewer.role === 'SUPERADMIN';
    const label = resolveReviewerLabel(reviewer);
    const initials = getReviewerInitials(label);
    const tooltipParts = [
      `${prefix} ${label}`,
      reviewer.username && !label.includes(reviewer.username) ? `@${reviewer.username}` : null,
      reviewer.email ? reviewer.email : null,
      `Role: ${reviewer.role}`,
      reviewer.reviewedAt ? new Date(reviewer.reviewedAt).toLocaleString() : null,
    ].filter(Boolean);

    const toneClass = active
      ? isSuperadmin
        ? 'bg-amber-500/25 border-amber-400 text-amber-200 ring-1 ring-amber-400/50'
        : 'bg-emerald-500/25 border-emerald-400 text-emerald-200 ring-1 ring-emerald-400/50'
      : isSuperadmin
        ? 'bg-[#1c1404]/90 border-amber-500/35 text-amber-300 hover:border-amber-400/70'
        : 'bg-[#0c251b]/90 border-emerald-500/30 text-emerald-300 hover:border-emerald-400/60';

    const avatarClass = isSuperadmin
      ? 'bg-amber-500/20 text-amber-300 border-amber-400/40'
      : 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40';

    const body = (
      <>
        <span
          className={`inline-flex items-center justify-center rounded-full border font-black font-mono shrink-0 ${avatarClass} ${
            compact ? 'w-3.5 h-3.5 text-[7.5px]' : 'w-4 h-4 text-[8.5px]'
          }`}
        >
          {initials}
        </span>
        {isSuperadmin ? (
          <Crown className={`${compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} text-amber-400 shrink-0`} />
        ) : (
          <ShieldCheck className={`${compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} text-emerald-400 shrink-0`} />
        )}
        <span className="truncate max-w-[140px]">
          {prefix ? `${prefix} ` : ''}
          <strong className="font-bold text-white">{label}</strong>
        </span>
      </>
    );

    if (onClick) {
      return (
        <button
          type="button"
          onClick={onClick}
          title={`${tooltipParts.join(' • ')} (Click to filter)`}
          className={`inline-flex items-center gap-1 rounded-lg border font-medium transition-all active:scale-95 ${
            compact ? 'px-1.5 py-0.5 text-[8.5px]' : 'px-2 py-0.5 text-[9.5px]'
          } ${toneClass}`}
        >
          {body}
        </button>
      );
    }

    return (
      <span
        title={tooltipParts.join(' • ')}
        className={`inline-flex items-center gap-1 rounded-lg border font-medium ${
          compact ? 'px-1.5 py-0.5 text-[8.5px]' : 'px-2 py-0.5 text-[9.5px]'
        } ${toneClass}`}
      >
        {body}
      </span>
    );
  },
);
