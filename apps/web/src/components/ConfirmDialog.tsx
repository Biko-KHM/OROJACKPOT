import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export type ConfirmDialogTone = 'amber' | 'rose' | 'emerald' | 'blue';

export interface ConfirmDialogProps {
  open: boolean;
  tone?: ConfirmDialogTone;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  showCancel?: boolean;
  inputLabel?: string;
  inputPlaceholder?: string;
  inputRequired?: boolean;
  isProcessing?: boolean;
  error?: string | null;
  onConfirm: (inputValue?: string) => void | Promise<void>;
  onCancel: () => void;
}

const toneStyles: Record<
  ConfirmDialogTone,
  { iconBox: string; button: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  amber: {
    iconBox: 'bg-amber-500/15 border-amber-500/35 text-amber-400',
    button: 'bg-amber-500 hover:bg-amber-400 text-black shadow-amber-500/20',
    Icon: AlertTriangle,
  },
  rose: {
    iconBox: 'bg-rose-500/15 border-rose-500/35 text-rose-400',
    button: 'bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/20',
    Icon: AlertTriangle,
  },
  emerald: {
    iconBox: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400',
    button: 'bg-[#00d26a] hover:bg-[#00bf60] text-black shadow-[#00d26a]/20',
    Icon: CheckCircle2,
  },
  blue: {
    iconBox: 'bg-sky-500/15 border-sky-500/35 text-sky-400',
    button: 'bg-sky-500 hover:bg-sky-400 text-black shadow-sky-500/20',
    Icon: Info,
  },
};

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  tone = 'amber',
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  showCancel = true,
  inputLabel,
  inputPlaceholder,
  inputRequired = false,
  isProcessing = false,
  error = null,
  onConfirm,
  onCancel,
}) => {
  const [inputValue, setInputValue] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setInputValue('');
      setValidationError(null);
    }
  }, [open, title]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isProcessing) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isProcessing, onCancel]);

  if (!open) return null;

  const { iconBox, button, Icon } = toneStyles[tone];

  const handleConfirmClick = () => {
    const trimmed = inputValue.trim();
    if (inputLabel && inputRequired && !trimmed) {
      setValidationError('Please enter a reason to continue.');
      return;
    }
    setValidationError(null);
    void onConfirm(inputLabel ? trimmed : undefined);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-confirm-dialog-title"
      onClick={() => {
        if (!isProcessing) onCancel();
      }}
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-[#0e131b] border border-[#1e293b] p-5 shadow-2xl space-y-4 text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${iconBox}`}>
            <Icon className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3
              id="custom-confirm-dialog-title"
              className="text-sm font-extrabold text-white leading-snug"
            >
              {title}
            </h3>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed whitespace-pre-line">
              {description}
            </p>
          </div>
          {!isProcessing && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close dialog"
              className="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {inputLabel && (
          <div className="space-y-1.5">
            <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider">
              {inputLabel}
            </label>
            <input
              type="text"
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={inputPlaceholder}
              disabled={isProcessing}
              autoFocus
              className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>
        )}

        {(validationError || error) && (
          <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs">
            {validationError || error}
          </div>
        )}

        <div className={`grid gap-2.5 pt-1 ${showCancel ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {showCancel && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={onCancel}
              className="py-2.5 px-3 rounded-xl bg-[#131923] hover:bg-[#1a2230] border border-[#1a2230] text-slate-300 font-bold text-xs transition-colors active:scale-95 disabled:opacity-50"
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="button"
            disabled={isProcessing}
            onClick={handleConfirmClick}
            className={`py-2.5 px-3 rounded-xl font-extrabold text-xs flex items-center justify-center gap-1.5 shadow-lg transition-all active:scale-95 disabled:opacity-50 ${button}`}
          >
            {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
