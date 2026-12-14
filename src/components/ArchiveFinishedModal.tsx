import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CostConfigState,
  P3CSlotMapState,
  SpoolCounterSettings,
  SpoolRecord,
  StorageLocationConfig,
  UsageLogEntry,
} from '../types';
import {
  createFinishedArchiveSpreadsheet,
  downloadFinishedSpoolsCsv,
  exportFinishedSpoolsToGoogleSheet,
  extractSpreadsheetIdFromInput,
  DEFAULT_ARCHIVE_SHEET_TITLE,
} from '../utils/finishedArchive';
import {
  calculateSpoolDaysLasted,
  getEffectiveSpoolPriceGbp,
  getHighestSpoolNumber,
  formatGbp,
  resolveSpoolEnteredDate,
  resolveSpoolFinishedDate,
} from '../utils/filamentLogic';
import {
  captureSpoolSnapshot,
  ConfirmationRevalidationSnapshot,
  revalidateConfirmedOperation,
  SpoolSnapshotRecord,
} from '../utils/destructiveGuards';
import { DestructiveConfirmDialog, ConfirmActionOutcome } from './DestructiveConfirmDialog';
import {
  X,
  FileSpreadsheet,
  Download,
  AlertTriangle,
  ExternalLink,
  Plus,
  Loader2,
  ShieldCheck,
  CheckCircle2,
  Archive,
  Trash2,
} from 'lucide-react';

export interface ArchiveExportSummary {
  mode: 'sheets' | 'csv';
  spreadsheetUrl?: string;
  spreadsheetTitle?: string;
  filename?: string;
  exportedCount: number;
  exportedAt: string;
}

export interface ArchiveFinishedModalProps {
  targetSpools: SpoolRecord[];
  allSpools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
  counterSettings: SpoolCounterSettings;
  currentRevision: number;
  googleAccessToken: string | null;
  onConnectGoogleSheets: () => Promise<string | null>;
  onClearGoogleToken: () => void;
  onSaveArchiveSheetConfig: (updates: Partial<SpoolCounterSettings>) => Promise<void>;
  /**
   * Stage 2 removal handler: creates & verifies IndexedDB recovery checkpoint,
   * retires spool numbers, deletes ONLY the validated eligible spools, and clears stale hardware slots.
   */
  onRemoveExportedSpools: (
    eligibleSpools: SpoolRecord[],
    summary: ArchiveExportSummary
  ) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
  /** Optional test injection hooks for export operations (preserves production defaults). */
  exportCsvFn?: typeof downloadFinishedSpoolsCsv;
  exportSheetsFn?: typeof exportFinishedSpoolsToGoogleSheet;
}

export const ArchiveFinishedModal: React.FC<ArchiveFinishedModalProps> = ({
  targetSpools,
  allSpools,
  locations,
  p3cSlotMap,
  usageLog,
  costConfig,
  counterSettings,
  currentRevision,
  googleAccessToken,
  onConnectGoogleSheets,
  onClearGoogleToken,
  onSaveArchiveSheetConfig,
  onRemoveExportedSpools,
  onClose,
  exportCsvFn = downloadFinishedSpoolsCsv,
  exportSheetsFn = exportFinishedSpoolsToGoogleSheet,
}) => {
  const [exportMode, setExportMode] = useState<'sheets' | 'csv'>('sheets');
  const [stage, setStage] = useState<'export' | 'exported_ready_to_clear'>('export');
  const [sheetInput, setSheetInput] = useState<string>(counterSettings.archiveSheetId || '');
  const [tabNameInput, setTabNameInput] = useState<string>(counterSettings.archiveSheetTab || '');
  const [connectingSheets, setConnectingSheets] = useState(false);
  const [creatingSheet, setCreatingSheet] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Stage 1 Export Receipt & Captured Revalidation Snapshot (prevents duplicate exports on Stage 2 retry)
  const [exportReceipt, setExportReceipt] = useState<ArchiveExportSummary | null>(null);
  const [exportedSnapshots, setExportedSnapshots] = useState<SpoolSnapshotRecord[]>([]);
  const [exportedRevision, setExportedRevision] = useState<number>(currentRevision);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
  const [clearProgressMsg, setClearProgressMsg] = useState<string | null>(null);
  const [pendingEligibleSubset, setPendingEligibleSubset] = useState<SpoolRecord[] | null>(null);

  const exportInFlightRef = useRef(false);
  const keepAndCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const clearTriggerBtnRef = useRef<HTMLButtonElement | null>(null);

  // Move focus safely to "Keep in SpoolVault & Close" when transitioning to Stage 2
  useEffect(() => {
    if (stage === 'exported_ready_to_clear') {
      keepAndCloseBtnRef.current?.focus();
    }
  }, [stage]);

  // Escape closes archive modal when no export or sub-dialogue is active
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isClearConfirmOpen && !exportInFlightRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isClearConfirmOpen, onClose]);

  const parsedSheetId = useMemo(() => extractSpreadsheetIdFromInput(sheetInput), [sheetInput]);

  // Spools queued for Stage 2 removal (initially the exact exported batch; narrowed on drift refresh)
  const spoolsPendingRemoval = useMemo(() => {
    if (stage === 'export') return targetSpools;
    const ids = new Set(exportedSnapshots.map((s) => s.id));
    return allSpools.filter((s) => ids.has(s.id));
  }, [stage, targetSpools, exportedSnapshots, allSpools]);

  const projectedHighestNumber = useMemo(
    () =>
      getHighestSpoolNumber(
        [...allSpools, ...targetSpools],
        counterSettings.highestSpoolNumber
      ),
    [allSpools, targetSpools, counterSettings.highestSpoolNumber]
  );
  const nextReservedCode = `SPL-${String(projectedHighestNumber + 1).padStart(4, '0')}`;

  const totalInitialGrams = useMemo(
    () => targetSpools.reduce((sum, s) => sum + Math.max(0, Number(s.initialWeightG) || 0), 0),
    [targetSpools]
  );

  const totalEstimatedCostGbp = useMemo(
    () => targetSpools.reduce((sum, s) => sum + getEffectiveSpoolPriceGbp(s, costConfig), 0),
    [targetSpools, costConfig]
  );

  const handleConnect = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setConnectingSheets(true);
    try {
      const token = await onConnectGoogleSheets();
      if (!token) {
        setErrorMsg('Google Sheets access was not granted. You can retry or use CSV Download mode.');
      } else {
        setStatusMsg('Connected to Google Sheets for this session.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to connect to Google Sheets.');
    } finally {
      setConnectingSheets(false);
    }
  };

  const handleCreateNewSheet = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setCreatingSheet(true);
    try {
      let token = googleAccessToken;
      if (!token) {
        token = await onConnectGoogleSheets();
      }
      if (!token) {
        setErrorMsg('Please connect Google Sheets before creating a new archive spreadsheet.');
        return;
      }

      const created = await createFinishedArchiveSpreadsheet(token, DEFAULT_ARCHIVE_SHEET_TITLE);
      setSheetInput(created.spreadsheetId);
      setTabNameInput(created.sheetTitle);
      await onSaveArchiveSheetConfig({
        archiveSheetId: created.spreadsheetId,
        archiveSheetName: created.spreadsheetTitle,
        archiveSheetTab: created.sheetTitle,
      });
      setStatusMsg(`Created "${created.spreadsheetTitle}" and linked it to SpoolVault.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create Google Sheet.';
      if (msg.toLowerCase().includes('expired') || msg.toLowerCase().includes('permission')) {
        onClearGoogleToken();
      }
      setErrorMsg(msg);
    } finally {
      setCreatingSheet(false);
    }
  };

  /**
   * Stage 1 ONLY: Export to Google Sheets or CSV WITHOUT removing any inventory records.
   * Synchronous in-flight ref prevents accidental duplicate exports on rapid clicks.
   */
  const handleStage1ExportOnly = async () => {
    if (targetSpools.length === 0 || stage !== 'export' || exportInFlightRef.current) return;
    exportInFlightRef.current = true;
    setErrorMsg(null);
    setStatusMsg(null);
    setExporting(true);

    try {
      const archivedAtIso = new Date().toISOString();
      const capturedSnapshots = targetSpools.map((s) => captureSpoolSnapshot(s, p3cSlotMap));
      const revAtExport = currentRevision;

      if (exportMode === 'sheets') {
        if (!googleAccessToken) {
          setErrorMsg('Please click "Connect Google Sheets" first, or switch to CSV Download mode.');
          return;
        }
        if (!parsedSheetId) {
          setErrorMsg('Enter an existing Google Sheet URL/ID or click "Create New Archive Sheet".');
          return;
        }

        const result = await exportSheetsFn({
          accessToken: googleAccessToken,
          spreadsheetId: parsedSheetId,
          preferredTabName: tabNameInput.trim() || undefined,
          spools: targetSpools,
          costConfig,
          archivedAtIso,
        });

        await onSaveArchiveSheetConfig({
          archiveSheetId: result.spreadsheetId,
          archiveSheetName: result.spreadsheetTitle,
          archiveSheetTab: result.sheetTitle,
        });

        const receipt: ArchiveExportSummary = {
          mode: 'sheets',
          spreadsheetUrl: result.spreadsheetUrl,
          spreadsheetTitle: result.spreadsheetTitle,
          exportedCount: targetSpools.length,
          exportedAt: archivedAtIso,
        };
        setExportReceipt(receipt);
        setExportedSnapshots(capturedSnapshots);
        setExportedRevision(revAtExport);
        setStage('exported_ready_to_clear');
        setStatusMsg(
          `Stage 1 complete: ${targetSpools.length} finished spool(s) appended to "${result.spreadsheetTitle}". Zero spools have been removed from SpoolVault yet.`
        );
      } else {
        const { filename } = exportCsvFn(targetSpools, costConfig, archivedAtIso);
        const receipt: ArchiveExportSummary = {
          mode: 'csv',
          filename,
          exportedCount: targetSpools.length,
          exportedAt: archivedAtIso,
        };
        setExportReceipt(receipt);
        setExportedSnapshots(capturedSnapshots);
        setExportedRevision(revAtExport);
        setStage('exported_ready_to_clear');
        setStatusMsg(
          `Stage 1 complete: browser download triggered for ${filename}. Zero spools have been removed from SpoolVault yet.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Archive export failed. Your spools were NOT removed.';
      if (
        msg.toLowerCase().includes('expired') ||
        msg.toLowerCase().includes('permission') ||
        msg.toLowerCase().includes('denied')
      ) {
        onClearGoogleToken();
      }
      setErrorMsg(msg);
    } finally {
      exportInFlightRef.current = false;
      setExporting(false);
    }
  };

  /**
   * Stage 2 ONLY: Revalidate exact exported records, create verified checkpoint,
   * and remove ONLY unchanged eligible records without ever repeating Stage 1 export.
   */
  const handleConfirmStage2Removal = async (): Promise<ConfirmActionOutcome> => {
    if (!exportReceipt) {
      return { ok: false, error: 'No verified Stage 1 export receipt is present.' };
    }

    setClearProgressMsg('Revalidating exported spools against live inventory…');
    const snapshot: ConfirmationRevalidationSnapshot = {
      kind: 'archive_clear',
      capturedRevision: exportedRevision,
      exportedSpools: exportedSnapshots,
    };

    const reval = revalidateConfirmedOperation(snapshot, {
      currentRevision,
      spools: allSpools,
      locations,
      p3cSlotMap,
      usageLog,
      costConfig,
    });

    if (!reval.valid) {
      setClearProgressMsg(null);
      setPendingEligibleSubset(reval.eligibleUnchangedSpools ?? []);
      return {
        ok: false,
        staleChanges: reval.changes,
      };
    }

    const eligibleToRemove = reval.eligibleUnchangedSpools ?? [];
    if (eligibleToRemove.length === 0) {
      setClearProgressMsg(null);
      return {
        ok: false,
        error: 'No unchanged eligible finished spools remain to remove.',
      };
    }

    setClearProgressMsg('Creating & verifying IndexedDB recovery checkpoint, then removing exported spools…');
    const result = await onRemoveExportedSpools(eligibleToRemove, exportReceipt);
    setClearProgressMsg(null);

    if (!result.ok) {
      return {
        ok: false,
        error: result.error || 'Unable to remove exported spools. Your inventory was preserved unchanged.',
      };
    }

    setIsClearConfirmOpen(false);
    return { ok: true };
  };

  const handleRefreshStaleArchiveSnapshot = () => {
    const eligible = pendingEligibleSubset ?? [];
    setExportedSnapshots(eligible.map((s) => captureSpoolSnapshot(s, p3cSlotMap)));
    setExportedRevision(currentRevision);
    setPendingEligibleSubset(null);
  };

  const eligibleRemovalCount = exportedSnapshots.length;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="archive-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
              <Archive className="w-4 h-4" />
            </div>
            <div>
              <h2 id="archive-modal-title" className="text-base font-bold text-slate-900">
                Archive Finished {targetSpools.length === 1 ? 'Spool' : `${targetSpools.length} Spools`}
              </h2>
              <p className="text-xs text-slate-500">
                Two-stage archive: Stage 1 exports without deleting · Stage 2 separately confirms removal after verification.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={exporting}
            aria-label="Close archive dialogue"
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two-Stage Stepper Indicator */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-3 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              stage === 'export' ? 'text-slate-900' : 'text-emerald-700'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] font-bold ${
                stage === 'export'
                  ? 'bg-slate-900 text-white'
                  : 'bg-emerald-600 text-white'
              }`}
            >
              {stage === 'exported_ready_to_clear' ? '✓' : '1'}
            </span>
            <span>Stage 1: Export Archive</span>
          </span>
          <span className="text-slate-300">→</span>
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              stage === 'exported_ready_to_clear' ? 'text-slate-900' : 'text-slate-400'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] font-bold ${
                stage === 'exported_ready_to_clear'
                  ? 'bg-red-600 text-white'
                  : 'bg-slate-200 text-slate-500'
              }`}
            >
              2
            </span>
            <span>Stage 2: Separate Confirmed Removal</span>
          </span>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {stage === 'export' ? (
            <>
              {/* Mode Toggle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setExportMode('sheets');
                    setErrorMsg(null);
                  }}
                  className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                    exportMode === 'sheets'
                      ? 'border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet
                      className={`w-4 h-4 ${exportMode === 'sheets' ? 'text-emerald-700' : 'text-slate-500'}`}
                    />
                    <span className="text-sm font-semibold text-slate-900">Sync to Google Sheets</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Append rows to your Google Sheet archive first, then separately confirm removal.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setExportMode('csv');
                    setErrorMsg(null);
                  }}
                  className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                    exportMode === 'csv'
                      ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Download
                      className={`w-4 h-4 ${exportMode === 'csv' ? 'text-slate-900' : 'text-slate-500'}`}
                    />
                    <span className="text-sm font-semibold text-slate-900">Download Sheets CSV</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Download a CSV file first, verify it on your computer, then separately confirm removal.
                  </p>
                </button>
              </div>

              {/* Google Sheets Configuration Panel */}
              {exportMode === 'sheets' && (
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/60 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-800">
                      Google Sheets Destination
                    </div>
                    {googleAccessToken ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Google Sheets connected</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleConnect}
                        disabled={connectingSheets || exporting}
                        className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {connectingSheets ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-600" />
                        ) : (
                          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                        )}
                        <span>Connect Google Sheets</span>
                      </button>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label htmlFor="archive-sheet-url" className="block text-xs font-medium text-slate-700">
                      Google Sheet URL or Spreadsheet ID
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id="archive-sheet-url"
                        type="text"
                        value={sheetInput}
                        onChange={(e) => setSheetInput(e.target.value)}
                        placeholder="Paste Google Sheet URL or click Create New Archive Sheet..."
                        className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <button
                        type="button"
                        onClick={handleCreateNewSheet}
                        disabled={creatingSheet || exporting}
                        className="px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {creatingSheet ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Plus className="w-3.5 h-3.5" />
                        )}
                        <span>Create New Archive Sheet</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2">
                        <label htmlFor="archive-tab-name" className="text-[11px] font-medium text-slate-600">
                          Tab name (optional):
                        </label>
                        <input
                          id="archive-tab-name"
                          type="text"
                          value={tabNameInput}
                          onChange={(e) => setTabNameInput(e.target.value)}
                          placeholder="First tab by default"
                          className="px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-emerald-600 w-44"
                        />
                      </div>
                      {parsedSheetId && (
                        <a
                          href={`https://docs.google.com/spreadsheets/d/${parsedSheetId}/edit`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-900 underline"
                        >
                          <span>
                            {counterSettings.archiveSheetId === parsedSheetId && counterSettings.archiveSheetName
                              ? counterSettings.archiveSheetName
                              : 'Open Linked Sheet'}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Spools Preview Table */}
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">
                    Finished Spools Queued for Export ({targetSpools.length})
                  </span>
                  <span className="font-mono text-slate-600">
                    {(totalInitialGrams / 1000).toFixed(2)} kg used · {formatGbp(totalEstimatedCostGbp)}
                  </span>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                  {targetSpools.map((s) => {
                    const entered = resolveSpoolEnteredDate(s);
                    const finished = resolveSpoolFinishedDate(s) || new Date().toISOString().slice(0, 10);
                    const daysLasted = calculateSpoolDaysLasted(entered, finished);
                    return (
                      <div key={s.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                            style={{ backgroundColor: s.colorHex }}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-semibold text-slate-900 shrink-0">{s.spoolCode}</span>
                              <span className="text-slate-700 truncate">
                                {s.brand} {s.material} — {s.colorName}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                              {entered ? `Entered ${entered}` : 'Entered —'} · Finished {finished}
                              {daysLasted !== null ? (
                                <span className="text-emerald-700 font-semibold">
                                  {' '}· {daysLasted} {daysLasted === 1 ? 'day' : 'days'}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                        <div className="font-mono text-slate-500 shrink-0">
                          {s.initialWeightG}g · {formatGbp(getEffectiveSpoolPriceGbp(s, costConfig))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Safe Separation Notice */}
              <div className="p-3 rounded-lg bg-sky-50 border border-sky-200 flex items-start gap-2.5 text-xs text-sky-900">
                <ShieldCheck className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Export will not delete any records automatically.</span> After Stage 1 finishes, you can verify your{' '}
                  {exportMode === 'sheets' ? 'Google Sheet rows' : 'downloaded CSV file'} and either keep these spools in SpoolVault or proceed to Stage 2 removal (backed by a verified IndexedDB recovery checkpoint). Permanent spool counter floor will remain at{' '}
                  <span className="font-mono font-semibold">#{projectedHighestNumber}</span> (next code{' '}
                  <span className="font-mono font-semibold">{nextReservedCode}</span>).
                </div>
              </div>
            </>
          ) : (
            /* Stage 2: Export Complete — Separate Explicit Removal */
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                  <span>
                    Stage 1 Export Complete — {exportReceipt?.exportedCount ?? 0}{' '}
                    {(exportReceipt?.exportedCount ?? 0) === 1 ? 'Spool' : 'Spools'} Exported
                  </span>
                </div>
                <p className="text-xs text-emerald-900 leading-relaxed">
                  <strong>Zero spools have been removed from SpoolVault yet.</strong>{' '}
                  {exportReceipt?.mode === 'sheets' ? (
                    <>
                      Rows were appended to <strong>{exportReceipt.spreadsheetTitle || 'Google Sheets'}</strong>. You can open the sheet to confirm your records before removing them, or close this dialogue to keep them in SpoolVault.
                    </>
                  ) : (
                    <>
                      Browser download was triggered for{' '}
                      <span className="font-mono font-semibold">{exportReceipt?.filename}</span>. Triggering a download does not prove the file saved cleanly—please verify the CSV opens on your computer before removing records.
                    </>
                  )}
                </p>
                {exportReceipt?.mode === 'sheets' && exportReceipt.spreadsheetUrl && (
                  <a
                    href={exportReceipt.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline pt-0.5"
                  >
                    <span>Open "{exportReceipt.spreadsheetTitle || 'Archive Sheet'}" in Google Sheets</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    Stage 2 Removal is Separate &amp; Never Repeats Export
                  </div>
                  <p className="leading-relaxed">
                    Retrying Stage 2 removal will never append duplicate rows to Google Sheets or re-trigger export. Only the exact{' '}
                    <strong>{eligibleRemovalCount}</strong> exported spool(s) that remain unchanged and finished will be eligible for removal after a verified IndexedDB recovery checkpoint is created.
                  </p>
                </div>
              </div>

              {/* Exact Exported Batch List */}
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">
                    Exported Batch Eligible for Removal ({eligibleRemovalCount})
                  </span>
                  <span className="font-mono text-slate-600">
                    Next code reserved: {nextReservedCode}
                  </span>
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100">
                  {spoolsPendingRemoval.length === 0 ? (
                    <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                      No exported spools remain in active inventory.
                    </div>
                  ) : (
                    spoolsPendingRemoval.map((s) => (
                      <div key={s.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                            style={{ backgroundColor: s.colorHex }}
                          />
                          <span className="font-mono font-semibold text-slate-900">#{s.spoolCode}</span>
                          <span className="text-slate-700 truncate">
                            {s.brand} {s.material} — {s.colorName}
                          </span>
                        </div>
                        <span className="font-mono text-slate-500 shrink-0">{s.remainingWeightG}g</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {statusMsg && (
            <div role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium">
              {statusMsg}
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-end gap-2.5">
          {stage === 'export' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={exporting}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleStage1ExportOnly}
                disabled={
                  exporting ||
                  targetSpools.length === 0 ||
                  (exportMode === 'sheets' && (!googleAccessToken || !parsedSheetId))
                }
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exporting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{exportMode === 'sheets' ? 'Exporting to Google Sheets…' : 'Exporting CSV…'}</span>
                  </>
                ) : exportMode === 'sheets' ? (
                  <>
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Stage 1: Export to Google Sheets ({targetSpools.length})</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>Stage 1: Download Archive CSV ({targetSpools.length})</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                ref={keepAndCloseBtnRef}
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2 transition-colors cursor-pointer"
              >
                Keep in SpoolVault &amp; Close
              </button>
              <button
                ref={clearTriggerBtnRef}
                type="button"
                disabled={eligibleRemovalCount === 0}
                onClick={() => setIsClearConfirmOpen(true)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Stage 2: Remove {eligibleRemovalCount} Exported Spool{eligibleRemovalCount === 1 ? '' : 's'}…</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Stage 2 Accessible Destructive Confirmation Dialogue */}
      <DestructiveConfirmDialog
        isOpen={isClearConfirmOpen}
        title={`Remove ${eligibleRemovalCount} Exported Finished ${eligibleRemovalCount === 1 ? 'Spool' : 'Spools'}?`}
        subtitle={
          exportReceipt?.mode === 'sheets'
            ? `Exported to Google Sheets ("${exportReceipt.spreadsheetTitle || 'Archive Sheet'}")`
            : `Exported to CSV (${exportReceipt?.filename || 'archive.csv'})`
        }
        variant="danger"
        requiresVerifiedCheckpoint={true}
        confirmLabel={`Remove ${eligibleRemovalCount} Exported ${eligibleRemovalCount === 1 ? 'Spool' : 'Spools'}`}
        confirmDisabled={eligibleRemovalCount === 0}
        confirmDisabledReason={
          eligibleRemovalCount === 0
            ? 'No unchanged eligible finished spools remain to remove.'
            : null
        }
        progressMessage={clearProgressMsg}
        returnFocusTo={clearTriggerBtnRef.current}
        details={[
          {
            label: 'Exported Records to Remove',
            value: (
              <span className="font-mono">
                {eligibleRemovalCount} finished {eligibleRemovalCount === 1 ? 'spool' : 'spools'}
              </span>
            ),
            highlight: 'red',
          },
          {
            label: 'Export Destination',
            value:
              exportReceipt?.mode === 'sheets'
                ? `Google Sheets (${exportReceipt.spreadsheetTitle || 'Linked Sheet'})`
                : `CSV (${exportReceipt?.filename || 'Downloaded file'})`,
          },
          {
            label: 'Permanent Spool Counter Floor',
            value: (
              <span className="font-mono">
                #{projectedHighestNumber} (next: {nextReservedCode})
              </span>
            ),
          },
        ]}
        consequences={[
          `Moves only the ${eligibleRemovalCount} unchanged, eligible exported spool record(s) into the recoverable archive.`,
          'Reserves archived spool numbers for recovery of the original rolls.',
          'Clears any stale Bambu H3C / AMS 3H tool slot references without leaving orphaned pointers.',
          'Will NOT re-export or append duplicate rows if retried.',
        ]}
        onRefreshSnapshot={handleRefreshStaleArchiveSnapshot}
        onCancel={() => setIsClearConfirmOpen(false)}
        onConfirm={handleConfirmStage2Removal}
      />
    </div>
  );
};
