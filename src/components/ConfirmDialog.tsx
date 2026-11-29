import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldCheck, X } from 'lucide-react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  variant?: 'emerald' | 'danger' | 'amber';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'emerald',
  busy = false,
  onConfirm,
  onCancel,
  children,
}) => {
  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const iconBg =
    variant === 'danger'
      ? 'bg-rose-50 border-rose-200 text-rose-600'
      : variant === 'amber'
      ? 'bg-amber-50 border-amber-200 text-amber-600'
      : 'bg-emerald-50 border-emerald-200 text-emerald-600';

  const confirmBtn =
    variant === 'danger'
      ? 'bg-rose-600 hover:bg-rose-700 text-white'
      : variant === 'amber'
      ? 'bg-amber-600 hover:bg-amber-700 text-white'
      : 'bg-emerald-600 hover:bg-emerald-700 text-white';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/30 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl shadow-[0_24px_50px_rgba(0,0,0,0.12)] overflow-hidden">
        <div className="p-5 flex items-start justify-between gap-3 border-b border-black/[0.04]">
          <div className="flex items-start gap-3">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${iconBg}`}>
              {variant === 'danger' ? (
                <AlertTriangle className="w-4.5 h-4.5" />
              ) : variant === 'amber' ? (
                <ShieldCheck className="w-4.5 h-4.5" />
              ) : (
                <CheckCircle2 className="w-4.5 h-4.5" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#1D1D1F]">{title}</h3>
              <p className="text-xs text-[#86868B] mt-1 leading-relaxed">{description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="w-7 h-7 rounded-full bg-black/[0.04] hover:bg-black/[0.08] text-[#86868B] hover:text-[#1D1D1F] flex items-center justify-center transition-all cursor-pointer"
            aria-label="Close confirmation"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {children && <div className="px-5 py-3.5 bg-[#F5F5F7]/40 border-b border-black/[0.04]">{children}</div>}

        <div className="px-5 py-3.5 flex items-center justify-end gap-2 bg-white">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-4 py-2 text-xs font-semibold text-[#1D1D1F] bg-[#F5F5F7] hover:bg-black/[0.06] rounded-xl transition-all cursor-pointer disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`px-4 py-2 text-xs font-semibold rounded-xl transition-all shadow-xs cursor-pointer disabled:opacity-50 ${confirmBtn}`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
