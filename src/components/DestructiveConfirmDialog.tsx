import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, ShieldAlert, ShieldCheck, X, Loader2, RefreshCw } from 'lucide-react';

export interface ConfirmDetailRow {
  label: string;
  value: React.ReactNode;
  highlight?: 'none' | 'amber' | 'red';
}

export interface ConfirmActionOutcome {
  ok: boolean;
  /** If true, the dialogue stays open and displays updated state-drift notices for fresh confirmation. */
  staleChanges?: string[];
  error?: string;
}

export interface DestructiveConfirmDialogProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  variant?: 'danger' | 'warning';
  details: ConfirmDetailRow[];
  consequences: string[];
  confirmLabel: string;
  cancelLabel?: string;
  /** When set (e.g. 'REPLACE'), the user must type this exact phrase before confirming. */
  requiredPhrase?: string;
  /** When true, displays a notice that a verified IndexedDB recovery checkpoint will be created first. */
  requiresVerifiedCheckpoint?: boolean;
  /** Optional external disabled condition (e.g., when no safe relocation destination exists). */
  confirmDisabled?: boolean;
  confirmDisabledReason?: string | null;
  /** Optional extra interactive content (e.g., destination shelf selector for location deletion). */
  extraContent?: React.ReactNode;
  /** Optional status message while async work is running (e.g. checkpoint creation). */
  progressMessage?: string | null;
  /** Optional revalidation drift messages captured externally or after a stale check. */
  staleChanges?: string[] | null;
  /** Optional callback to refresh the dialogue snapshot when stale changes were detected. */
  onRefreshSnapshot?: () => void;
  /** Optional element to restore focus to on close; defaults to document.activeElement at mount. */
  returnFocusTo?: HTMLElement | null;
  onCancel: () => void;
  onConfirm: () => Promise<ConfirmActionOutcome | void> | ConfirmActionOutcome | void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled')
  );
}

export const DestructiveConfirmDialog: React.FC<DestructiveConfirmDialogProps> = ({
  isOpen,
  title,
  subtitle,
  variant = 'danger',
  details,
  consequences,
  confirmLabel,
  cancelLabel = 'Cancel',
  requiredPhrase,
  requiresVerifiedCheckpoint = false,
  confirmDisabled = false,
  confirmDisabledReason = null,
  extraContent,
  progressMessage = null,
  staleChanges: externalStaleChanges = null,
  onRefreshSnapshot,
  returnFocusTo = null,
  onCancel,
  onConfirm,
}) => {
  const titleId = useId();
  const descId = useId();
  const phraseInputId = useId();

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const originatingElementRef = useRef<HTMLElement | null>(null);
  const inFlightRef = useRef<boolean>(false);

  const [phraseInput, setPhraseInput] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [internalStaleChanges, setInternalStaleChanges] = useState<string[] | null>(null);

  const activeStaleChanges = externalStaleChanges ?? internalStaleChanges;
  const hasStaleDrift = Boolean(activeStaleChanges && activeStaleChanges.length > 0);

  // Capture originating focus element on open, focus Cancel initially, and restore focus on close.
  useEffect(() => {
    if (!isOpen) return;

    const captured =
      returnFocusTo ??
      (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    originatingElementRef.current = captured;

    setPhraseInput('');
    setErrorMessage(null);
    setInternalStaleChanges(null);
    setIsSubmitting(false);
    inFlightRef.current = false;

    const focusCancel = () => {
      cancelButtonRef.current?.focus();
    };
    focusCancel();

    return () => {
      const target = originatingElementRef.current;
      if (target && typeof document !== 'undefined' && document.contains(target)) {
        try {
          target.focus();
        } catch {
          // Ignore if originating element is no longer focusable
        }
      }
    };
  }, [isOpen, returnFocusTo]);

  // Whenever stale drift appears, reset typed phrase and move focus safely back to Cancel.
  useEffect(() => {
    if (isOpen && hasStaleDrift) {
      setPhraseInput('');
      cancelButtonRef.current?.focus();
    }
  }, [isOpen, hasStaleDrift]);

  // Keyboard handling: Escape cancels, Tab traps focus inside dialog, Enter NEVER triggers destructive confirm.
  useEffect(() => {
    if (!isOpen) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!inFlightRef.current) {
          onCancel();
        }
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = getFocusableElements(dialogRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown, true);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const phraseSatisfied = !requiredPhrase || phraseInput.trim() === requiredPhrase;
  const isConfirmActionDisabled =
    isSubmitting || confirmDisabled || hasStaleDrift || !phraseSatisfied;

  const executeConfirm = async () => {
    if (inFlightRef.current || isConfirmActionDisabled) return;
    inFlightRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const outcome = await onConfirm();
      if (outcome && outcome.ok === false) {
        if (outcome.staleChanges && outcome.staleChanges.length > 0) {
          setInternalStaleChanges(outcome.staleChanges);
          setPhraseInput('');
          cancelButtonRef.current?.focus();
        } else {
          setErrorMessage(outcome.error || 'The operation could not be completed.');
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'An unexpected error occurred. No changes were confirmed.'
      );
    } finally {
      inFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  // Suppress accidental Enter anywhere inside the dialogue except on Cancel or Refresh button.
  // Deliberate Space activation on a focused button works naturally (and is also handled cleanly).
  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      const target = e.target as HTMLElement | null;
      const isSafeCancel = target === cancelButtonRef.current;
      const isRefreshBtn = target?.getAttribute('data-safe-action') === 'refresh';
      if (!isSafeCancel && !isRefreshBtn) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  };

  const handleConfirmButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter') {
      // Never allow Enter to trigger destructive confirmation, even if button is focused
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === ' ' || e.code === 'Space') {
      // Deliberate Space activation when explicitly focused on the confirm button
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        void executeConfirm();
      }
    }
  };

  const isDanger = variant === 'danger';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !inFlightRef.current) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onKeyDown={handleDialogKeyDown}
        className="bg-white border border-slate-200 rounded-xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div
          className={`px-6 py-4 border-b flex items-start justify-between gap-3 ${
            isDanger
              ? 'bg-red-50/70 border-red-200'
              : 'bg-amber-50/70 border-amber-200'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`p-2 rounded-lg shrink-0 mt-0.5 ${
                isDanger ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'
              }`}
            >
              {isDanger ? (
                <ShieldAlert className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold text-slate-900 leading-snug">
                {title}
              </h2>
              {subtitle && (
                <p className="text-sm text-slate-600 mt-0.5 leading-snug">{subtitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!inFlightRef.current) onCancel();
            }}
            disabled={isSubmitting}
            aria-label="Close confirmation dialogue"
            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-white/80 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div id={descId} className="px-6 py-5 space-y-4 overflow-y-auto text-sm text-slate-700">
          {/* Structured Record / Impact Summary */}
          {details.length > 0 && (
            <dl className="bg-slate-50 border border-slate-200 rounded-lg divide-y divide-slate-200/80">
              {details.map((row, idx) => (
                <div
                  key={idx}
                  className={`px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 ${
                    row.highlight === 'red'
                      ? 'bg-red-50/70'
                      : row.highlight === 'amber'
                      ? 'bg-amber-50/70'
                      : ''
                  }`}
                >
                  <dt className="text-xs font-semibold text-slate-500 shrink-0">{row.label}</dt>
                  <dd
                    className={`text-sm font-semibold text-right break-words ${
                      row.highlight === 'red'
                        ? 'text-red-800'
                        : row.highlight === 'amber'
                        ? 'text-amber-900'
                        : 'text-slate-900'
                    }`}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {/* Extra interactive slot (e.g. destination selector) */}
          {extraContent}

          {/* Consequences */}
          {consequences.length > 0 && (
            <div
              className={`p-3.5 rounded-lg border text-sm space-y-1.5 ${
                isDanger
                  ? 'bg-red-50/50 border-red-200 text-red-950'
                  : 'bg-amber-50/50 border-amber-200 text-amber-950'
              }`}
            >
              <div className="text-xs font-bold uppercase tracking-wide opacity-80">
                What will happen
              </div>
              <ul className="list-disc pl-5 space-y-1 text-sm leading-relaxed">
                {consequences.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Verified Checkpoint Notice */}
          {requiresVerifiedCheckpoint && (
            <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                A verified recovery checkpoint will be written to browser IndexedDB and read back before any change is applied. If checkpoint verification fails, this operation will abort with zero changes.
              </span>
            </div>
          )}

          {/* Blocking Reason */}
          {confirmDisabled && confirmDisabledReason && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-50 border border-red-300 text-sm font-medium text-red-900"
            >
              {confirmDisabledReason}
            </div>
          )}

          {/* Revalidation Drift Panel */}
          {hasStaleDrift && activeStaleChanges && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-950 space-y-2"
            >
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                <span>Inventory changed while this dialogue was open</span>
              </div>
              <p className="text-xs text-amber-900">
                The operation was safely aborted before making any changes. Review what changed:
              </p>
              <ul className="list-disc pl-5 text-xs space-y-1 text-amber-950">
                {activeStaleChanges.map((change, idx) => (
                  <li key={idx}>{change}</li>
                ))}
              </ul>
              {onRefreshSnapshot && (
                <button
                  type="button"
                  data-safe-action="refresh"
                  onClick={() => {
                    setInternalStaleChanges(null);
                    setErrorMessage(null);
                    setPhraseInput('');
                    onRefreshSnapshot();
                    cancelButtonRef.current?.focus();
                  }}
                  className="mt-1 px-3 py-2 text-xs font-semibold text-amber-950 bg-white hover:bg-amber-100 border border-amber-400 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reload Updated Details</span>
                </button>
              )}
            </div>
          )}

          {/* Phrase Gate (e.g. REPLACE) */}
          {requiredPhrase && !confirmDisabled && !hasStaleDrift && (
            <div className="space-y-1.5 pt-1">
              <label
                htmlFor={phraseInputId}
                className="block text-xs font-bold text-slate-800"
              >
                Type <span className="font-mono px-1.5 py-0.5 bg-red-100 text-red-900 rounded">{requiredPhrase}</span> to enable confirmation:
              </label>
              <input
                id={phraseInputId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                disabled={isSubmitting}
                value={phraseInput}
                onChange={(e) => setPhraseInput(e.target.value)}
                placeholder={`Type ${requiredPhrase} here`}
                className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 focus:border-red-600 disabled:bg-slate-100"
              />
              <p className="text-xs text-slate-500">
                Pressing Enter will not submit. Click the confirmation button or move focus to it and press Space.
              </p>
            </div>
          )}

          {/* In-Flight Progress */}
          {isSubmitting && (
            <div
              role="status"
              aria-live="polite"
              className="p-3 rounded-lg bg-slate-100 border border-slate-200 text-xs font-medium text-slate-800 flex items-center gap-2"
            >
              <Loader2 className="w-4 h-4 animate-spin text-slate-700 shrink-0" />
              <span>{progressMessage || 'Verifying and applying change…'}</span>
            </div>
          )}

          {/* Error Notice */}
          {errorMessage && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-50 border border-red-300 text-sm font-medium text-red-900"
            >
              {errorMessage}
            </div>
          )}
        </div>

        {/* Footer — Cancel ALWAYS first and receives initial focus */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!inFlightRef.current) onCancel();
            }}
            className="min-h-[42px] px-5 py-2.5 text-sm font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmButtonRef}
            type="button"
            disabled={isConfirmActionDisabled}
            onClick={executeConfirm}
            onKeyDown={handleConfirmButtonKeyDown}
            className={`min-h-[42px] px-5 py-2.5 text-sm font-semibold text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-offset-2 inline-flex items-center justify-center gap-2 transition-colors ${
              isConfirmActionDisabled
                ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                : isDanger
                ? 'bg-red-600 hover:bg-red-700 focus:ring-red-600 cursor-pointer'
                : 'bg-amber-600 hover:bg-amber-700 focus:ring-amber-600 cursor-pointer'
            }`}
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
            <span>{isSubmitting ? 'Processing…' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
