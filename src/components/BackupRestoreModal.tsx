import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import {
  CostConfigState,
  P3CSlotMapState,
  RestoreDiffSummary,
  RestoreExecutionStatus,
  RestoreJournal,
  SpoolCounterSettings,
  SpoolRecord,
  StorageLocationConfig,
  UsageLogEntry,
  WorkstationProfile,
  BackupValidationResult,
} from '../types';
import {
  downloadBackupJsonFile,
  exportCompleteBackup,
  validateBackupPayload,
  applyApprovedCorrections,
  computeRestoreDiff,
  readRestoreJournal,
} from '../utils/backupRestore';
import {
  secureAndVerifySafetyBackup,
  listSafetyBackupCheckpoints,
  getVerifiedSafetyBackupById,
  SafetyCheckpointSummary,
} from '../utils/indexedDbBackup';
import {
  CLOUD_RESTORE_EMULATOR_VERIFIED,
  CLOUD_SAFETY_LOCK_MESSAGE,
  executeCloudRestoration,
  executeLocalRestoration,
  recoverInterruptedCloudRestoration,
  recoverInterruptedLocalRestoration,
  RestorationResult,
} from '../utils/backupRestoreEngine';
import { createFirebaseFirestoreBackend } from '../utils/firestoreRestoreBackend';
import { db } from '../firebase';
import {
  X,
  Download,
  Upload,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  FileJson,
  Layers,
  RefreshCw,
  Database,
  Lock,
  Loader2,
  History,
  CloudOff,
} from 'lucide-react';

interface BackupRestoreModalProps {
  isOpen: boolean;
  initialTab?: 'export' | 'restore' | 'checkpoints';
  onClose: () => void;
  currentDevice: WorkstationProfile;
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  spoolCounter: SpoolCounterSettings;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
  isCloudSynced: boolean;
  cloudDatasetRevision?: number;
  userId: string | null;
  userEmail: string | null;
  emailVerified: boolean;
  onRestorationComplete: (summaryText: string) => void;
  onRecoveryCompleted?: (message: string) => void;
}

export const BackupRestoreModal: React.FC<BackupRestoreModalProps> = ({
  isOpen,
  initialTab = 'export',
  onClose,
  currentDevice,
  spools,
  locations,
  p3cSlotMap,
  spoolCounter,
  usageLog,
  costConfig,
  isCloudSynced,
  cloudDatasetRevision = 0,
  userId,
  userEmail,
  emailVerified,
  onRestorationComplete,
  onRecoveryCompleted,
}) => {
  const [activeTab, setActiveTab] = useState<'export' | 'restore' | 'checkpoints'>(initialTab);
  const [selectedFileLabel, setSelectedFileLabel] = useState<string | null>(null);
  const [selectedFileSizeKb, setSelectedFileSizeKb] = useState<number | null>(null);
  const [validationResult, setValidationResult] = useState<BackupValidationResult | null>(null);
  const [validationLoading, setValidationLoading] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'replace' | 'merge'>('replace');
  const [approvedCorrectionIds, setApprovedCorrectionIds] = useState<Set<string>>(new Set());

  // Concurrency & Safety Gate state
  const [previewTimestamp, setPreviewTimestamp] = useState<string>('');
  const [previewSpoolIds, setPreviewSpoolIds] = useState<string[]>([]);
  const [previewRevision, setPreviewRevision] = useState<number>(0);
  const [safetyVerified, setSafetyVerified] = useState(false);
  const [safetyCheckpointId, setSafetyCheckpointId] = useState<string | null>(null);
  const [safetyHash, setSafetyHash] = useState<string | null>(null);
  const [userConfirmedSafety, setUserConfirmedSafety] = useState(false);
  const [userRenewedConcurrency, setUserRenewedConcurrency] = useState(false);
  const [replacePhrase, setReplacePhrase] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const executeInFlightRef = useRef(false);

  // Execution state
  const [executionStatus, setExecutionStatus] = useState<RestoreExecutionStatus>('idle');
  const [executionPercent, setExecutionPercent] = useState(0);
  const [executionMessage, setExecutionMessage] = useState('');
  const [executionResult, setExecutionResult] = useState<RestorationResult | null>(null);

  // Safety Checkpoints & Recovery Journal state
  const [checkpoints, setCheckpoints] = useState<SafetyCheckpointSummary[]>([]);
  const [checkpointsLoading, setCheckpointsLoading] = useState(false);
  const [pendingJournal, setPendingJournal] = useState<RestoreJournal | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryFeedback, setRecoveryFeedback] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshCheckpointsAndJournal = useCallback(async () => {
    setCheckpointsLoading(true);
    try {
      const list = await listSafetyBackupCheckpoints();
      setCheckpoints(list);
    } finally {
      setCheckpointsLoading(false);
    }
    setPendingJournal(readRestoreJournal());
  }, []);

  // Reset state on open
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setExecutionStatus('idle');
      setExecutionPercent(0);
      setExecutionMessage('');
      setExecutionResult(null);
      setSafetyVerified(false);
      setSafetyCheckpointId(null);
      setSafetyHash(null);
      setUserConfirmedSafety(false);
      setUserRenewedConcurrency(false);
      setReplacePhrase('');
      setActionError(null);
      setRecoveryFeedback(null);
      executeInFlightRef.current = false;
      refreshCheckpointsAndJournal();
    }
  }, [isOpen, initialTab, refreshCheckpointsAndJournal]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executeInFlightRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  // Compute live backup object for the export view
  const currentBackupObject = useMemo(() => {
    return exportCompleteBackup({
      spools,
      locations,
      p3cSlotMap,
      spoolCounter,
      usageLog,
      costConfig,
      currentDevice,
    });
  }, [spools, locations, p3cSlotMap, spoolCounter, usageLog, costConfig, currentDevice]);

  // Compute active restored backup with approved corrections applied
  const effectiveBackup = useMemo(() => {
    if (!validationResult?.parsedBackup) return null;
    return applyApprovedCorrections(validationResult.parsedBackup, approvedCorrectionIds);
  }, [validationResult, approvedCorrectionIds]);

  // Compute diff summary
  const diffSummary: RestoreDiffSummary | null = useMemo(() => {
    if (!effectiveBackup) return null;
    return computeRestoreDiff({
      existingSpools: spools,
      existingLocations: locations,
      existingUsageLog: usageLog,
      existingCounter: spoolCounter,
      backup: effectiveBackup,
      mode: restoreMode,
      previewTimestamp,
    });
  }, [effectiveBackup, spools, locations, usageLog, spoolCounter, restoreMode, previewTimestamp]);

  const isCloudRestoreDisabled = isCloudSynced && !CLOUD_RESTORE_EMULATOR_VERIFIED;

  const handleExportBackup = () => {
    const filename = downloadBackupJsonFile(currentBackupObject);
    onRestorationComplete(
      `Complete backup saved: ${filename} (${spools.length} spools, ${locations.length} locations).`
    );
  };

  const loadBackupPayloadIntoRestore = (content: string | object, label: string, sizeKb: number | null) => {
    setSelectedFileLabel(label);
    setSelectedFileSizeKb(sizeKb);
    setValidationLoading(true);
    setValidationResult(null);
    setSafetyVerified(false);
    setSafetyCheckpointId(null);
    setSafetyHash(null);
    setUserConfirmedSafety(false);
    setApprovedCorrectionIds(new Set());
    setExecutionResult(null);
    setExecutionStatus('idle');
    setActionError(null);

    const res = validateBackupPayload(content);
    setValidationResult(res);
    setPreviewTimestamp(new Date().toISOString());
    setPreviewSpoolIds(spools.map((s) => s.id));
    setPreviewRevision(cloudDatasetRevision);
    setUserRenewedConcurrency(false);
    setValidationLoading(false);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setValidationLoading(true);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        loadBackupPayloadIntoRestore(content, file.name, Math.round(file.size / 1024));
      } else {
        setValidationLoading(false);
      }
    };
    reader.onerror = () => {
      setValidationResult({
        isValid: false,
        fatalErrors: ['Unable to read the selected file.'],
        warnings: [],
        proposedCorrections: [],
        parsedBackup: null,
      });
      setValidationLoading(false);
    };
    reader.readAsText(file);
  };

  const toggleCorrection = (id: string) => {
    setApprovedCorrectionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Secure and verify safety backup before allowing restore (Condition 5)
  const handleSecureSafetyBackup = async () => {
    setActionError(null);
    try {
      setExecutionStatus('securing_safety_backup');
      setExecutionMessage('Capturing snapshot and verifying in IndexedDB...');

      // 1. Download file to user computer as offline copy
      const filename = downloadBackupJsonFile(currentBackupObject);

      // 2. Write to IndexedDB and independently read back to verify checksum and count
      const { checkpointId, hash } = await secureAndVerifySafetyBackup(currentBackupObject);

      setSafetyCheckpointId(checkpointId);
      setSafetyHash(hash);
      setSafetyVerified(true);
      setExecutionStatus('idle');
      setExecutionMessage(`Safety checkpoint verified (${checkpointId}). File prompted: ${filename}`);
      await refreshCheckpointsAndJournal();
    } catch (err) {
      setExecutionStatus('failed_rolled_back');
      const msg = err instanceof Error ? err.message : 'Failed to secure safety backup.';
      setExecutionMessage(msg);
      setActionError(msg);
    }
  };

  // Execute restore — routes explicitly by isCloudSynced (NEVER calls local restore in cloud mode!)
  const handleExecuteRestore = async () => {
    if (!effectiveBackup || !diffSummary || executeInFlightRef.current) return;
    setActionError(null);

    if (isCloudRestoreDisabled) {
      setActionError(
        'Restoration in Cloud Sync mode is currently disabled pending Firebase Emulator Suite verification against production Firestore security rules.'
      );
      return;
    }

    // Check concurrency conflicts (Condition 2)
    if (diffSummary.concurrentConflicts.length > 0 && !userRenewedConcurrency) {
      setActionError(
        'Concurrent workstation edits were detected. Please review the highlighted conflicts and check renewed confirmation.'
      );
      return;
    }

    if (!safetyVerified || !safetyCheckpointId || !safetyHash || !userConfirmedSafety) {
      setActionError('A verified IndexedDB safety backup must be secured and confirmed before proceeding.');
      return;
    }

    if (restoreMode === 'replace' && replacePhrase.trim() !== 'REPLACE') {
      setActionError('Type REPLACE to confirm complete inventory replacement.');
      return;
    }

    executeInFlightRef.current = true;
    try {
      let result: RestorationResult;

      if (isCloudSynced) {
        if (!userId) {
          setActionError('Cloud sync is active, but no authenticated user ID is available.');
          return;
        }
        const backend = createFirebaseFirestoreBackend(db);
        result = await executeCloudRestoration({
          backend,
          userId,
          emailVerified,
          backup: effectiveBackup,
          mode: restoreMode,
          currentDevice,
          currentUsageLog: usageLog,
          currentCostConfig: costConfig,
          currentLocalCounter: spoolCounter,
          onProgress: (status, percent, message) => {
            setExecutionStatus(status);
            setExecutionPercent(percent);
            setExecutionMessage(message);
          },
          previewTimestamp,
          previewSpoolIds,
          previewRevision,
          allowConcurrentOverwrite: userRenewedConcurrency,
          existingSafetyCheckpoint: { checkpointId: safetyCheckpointId, hash: safetyHash },
        });
      } else {
        result = await executeLocalRestoration({
          backup: effectiveBackup,
          mode: restoreMode,
          currentDevice,
          currentSpools: spools,
          currentLocations: locations,
          currentP3CMap: p3cSlotMap,
          currentCounter: spoolCounter,
          currentUsageLog: usageLog,
          currentCostConfig: costConfig,
          onProgress: (status, percent, message) => {
            setExecutionStatus(status);
            setExecutionPercent(percent);
            setExecutionMessage(message);
          },
          previewTimestamp,
          previewSpoolIds,
          allowConcurrentOverwrite: userRenewedConcurrency,
          existingSafetyCheckpoint: { checkpointId: safetyCheckpointId, hash: safetyHash },
        });
      }

      setExecutionResult(result);
      await refreshCheckpointsAndJournal();

      if (result.requiresFreshPreviewAndCheckpoint) {
        // Audit v5 #2: Force a fresh preview and fresh verified safety checkpoint capturing concurrent changes
        setSafetyVerified(false);
        setSafetyCheckpointId(null);
        setSafetyHash(null);
        setUserConfirmedSafety(false);
        setUserRenewedConcurrency(false);
        setPreviewTimestamp(new Date().toISOString());
        setPreviewSpoolIds(spools.map((s) => s.id));
        setPreviewRevision(result.datasetRevision ?? cloudDatasetRevision);
      }

      if (result.success) {
        onRestorationComplete(
          `Successfully restored ${result.spoolCount} spools (${restoreMode === 'replace' ? 'Full Replace' : 'Merge'}, ${result.target === 'cloud' ? 'Cloud Firestore' : 'Local Workstation'}). Highest spool code: ${result.highestSpoolNumber}.`
        );
      } else if (result.error) {
        setActionError(result.error);
      }
    } catch (err) {
      setExecutionStatus('failed_rollback_incomplete');
      const msg = err instanceof Error ? err.message : 'Restoration failed unexpectedly.';
      setExecutionMessage(msg);
      setActionError(msg);
      await refreshCheckpointsAndJournal();
    } finally {
      executeInFlightRef.current = false;
    }
  };

  const handleDownloadCheckpoint = async (checkpointId: string) => {
    setRecoveryFeedback(null);
    try {
      const verified = await getVerifiedSafetyBackupById(checkpointId);
      if (!verified) {
        setRecoveryFeedback(`Checkpoint ${checkpointId} was not found in IndexedDB.`);
        return;
      }
      const filename = downloadBackupJsonFile(verified.backup);
      setRecoveryFeedback(
        `Verified checkpoint ${checkpointId} (hash ${verified.hash}) downloaded as ${filename}.`
      );
    } catch (err) {
      setRecoveryFeedback(
        err instanceof Error ? err.message : 'Failed to verify and download checkpoint.'
      );
    }
  };

  const handleLoadCheckpointIntoRestore = async (checkpointId: string) => {
    setRecoveryFeedback(null);
    try {
      const verified = await getVerifiedSafetyBackupById(checkpointId);
      if (!verified) {
        setRecoveryFeedback(`Checkpoint ${checkpointId} was not found in IndexedDB.`);
        return;
      }
      loadBackupPayloadIntoRestore(
        verified.backup,
        `IndexedDB Checkpoint: ${checkpointId}`,
        Math.round(JSON.stringify(verified.backup).length / 1024)
      );
      setActiveTab('restore');
    } catch (err) {
      setRecoveryFeedback(
        err instanceof Error ? err.message : 'Failed to load checkpoint into restore preview.'
      );
    }
  };

  const isPendingCloudRecoveryLocked =
    pendingJournal?.target === 'cloud' && !CLOUD_RESTORE_EMULATOR_VERIFIED;

  const handleRetryRecovery = async () => {
    if (!pendingJournal) return;
    if (pendingJournal.target === 'cloud' && !CLOUD_RESTORE_EMULATOR_VERIFIED) {
      // Audit v5 #3: Enforce cloud safety lock on manual recovery retry too.
      // Preserve pending recovery journal untouched and perform zero Firestore mutations.
      setRecoveryFeedback(CLOUD_SAFETY_LOCK_MESSAGE);
      return;
    }
    setRecoveryBusy(true);
    setRecoveryFeedback(null);
    try {
      if (pendingJournal.target === 'local') {
        const res = await recoverInterruptedLocalRestoration(pendingJournal, { currentDevice });
        setRecoveryFeedback(res.message);
        await refreshCheckpointsAndJournal();
        if (res.recovered) {
          onRecoveryCompleted?.(res.message);
        }
      } else {
        const backend = createFirebaseFirestoreBackend(db);
        const res = await recoverInterruptedCloudRestoration(pendingJournal, backend, userId, {
          currentDevice,
        });
        setRecoveryFeedback(res.message);
        await refreshCheckpointsAndJournal();
        if (res.recovered) {
          onRecoveryCompleted?.(res.message);
        }
      }
    } finally {
      setRecoveryBusy(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="backup-restore-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden my-auto">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/80 shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-slate-900 text-white">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 id="backup-restore-title" className="text-lg font-bold text-slate-900">
                SpoolVault Backup &amp; Disaster Recovery
              </h2>
              <p className="text-xs text-slate-500">
                Complete JSON export, pre-flight validation, verified IndexedDB safety checkpoints, and transactional recovery.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center px-6 border-b border-slate-200 bg-white shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('export')}
            className={`py-3 px-4 text-xs font-semibold border-b-2 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'export'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Download className="w-4 h-4" />
            <span>Export Complete Backup (.json)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('restore')}
            className={`py-3 px-4 text-xs font-semibold border-b-2 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'restore'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Upload className="w-4 h-4" />
            <span>Restore from Backup (.json)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('checkpoints');
              refreshCheckpointsAndJournal();
            }}
            className={`py-3 px-4 text-xs font-semibold border-b-2 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'checkpoints'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <History className="w-4 h-4" />
            <span>Safety Checkpoints &amp; Recovery</span>
            {(checkpoints.length > 0 || pendingJournal) && (
              <span
                className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                  pendingJournal ? 'bg-amber-100 text-amber-900' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {pendingJournal ? 'Action' : checkpoints.length}
              </span>
            )}
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1 text-xs text-slate-700">
          {activeTab === 'export' && (
            <div className="space-y-6">
              {/* Scope Breakdown Notice (Condition 4) */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
                    <Layers className="w-4 h-4 text-slate-700" />
                    <span>Backup Scope &amp; Architecture</span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    Mode: {isCloudSynced ? `Cloud Sync (${userEmail || 'Signed In'})` : 'Local Workstation'}
                  </span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  Inventory backups exclude archived spools. Download the archive separately from Inventory. {userId ? 'Prices and recent usage come from the shared account. Local history that has not been imported is excluded.' : 'Local history reflects this device only.'}
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                  <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1.5">
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                      <span>1. Shared Workshop Data (Firestore Synced)</span>
                    </div>
                    <ul className="text-slate-600 space-y-1 list-disc list-inside text-[11px]">
                      <li>Spool Inventory Catalog ({spools.length} rolls: weights, drying dates, lifespan)</li>
                      <li>Storage Locations &amp; Hardware Shelves ({locations.length} units)</li>
                      <li>Bambu Labs H3C 9-Tool Slot Map (T1–T9 &amp; dehydrators)</li>
                      <li>Monotonic Spool Counter (floor: {currentBackupObject.summary.highestSpoolNumber})</li>
                    </ul>
                  </div>

                  <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1.5">
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                      <span>2. Prices, history and device ({currentDevice})</span>
                    </div>
                    <ul className="text-slate-600 space-y-1 list-disc list-inside text-[11px]">
                      <li>Exporting Workstation Profile ({currentDevice})</li>
                      <li>Weigh-In &amp; Usage Audit Log ({usageLog.length} entries)</li>
                      <li>Filament Pricing Rules ({Object.keys(costConfig.brandMaterialDefaults || {}).length} rules)</li>
                      <li className="italic text-slate-500">Does not include unexported local logs from other devices</li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* Inventory Summary Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-white border border-slate-200 rounded-xl">
                  <div className="text-[11px] font-medium text-slate-500">Total Spools</div>
                  <div className="text-lg font-bold text-slate-900 font-mono mt-0.5">{spools.length}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {currentBackupObject.summary.activeSpools} Active · {currentBackupObject.summary.finishedSpools} Finished
                  </div>
                </div>
                <div className="p-3.5 bg-white border border-slate-200 rounded-xl">
                  <div className="text-[11px] font-medium text-slate-500">Storage Locations</div>
                  <div className="text-lg font-bold text-slate-900 font-mono mt-0.5">{locations.length}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Racks &amp; Driers</div>
                </div>
                <div className="p-3.5 bg-white border border-slate-200 rounded-xl">
                  <div className="text-[11px] font-medium text-slate-500">H3C Toolchanger</div>
                  <div className="text-lg font-bold text-blue-700 font-mono mt-0.5">9 Tools</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">T1–T9 (SwapTek™)</div>
                </div>
                <div className="p-3.5 bg-white border border-slate-200 rounded-xl">
                  <div className="text-[11px] font-medium text-slate-500">Next Spool Code</div>
                  <div className="text-lg font-bold text-emerald-700 font-mono mt-0.5">
                    SPL-{String(currentBackupObject.summary.highestSpoolNumber + 1).padStart(4, '0')}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Monotonic Counter</div>
                </div>
              </div>

              {/* Action Banner */}
              <div className="p-4 bg-slate-900 text-white rounded-xl flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <div className="font-bold text-sm">Download Verified Complete Backup (.json)</div>
                  <p className="text-slate-300 text-[11px] mt-0.5">
                    File contains timestamp, application version (v1.5.0), and record counts for pre-import verification.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-slate-900 font-bold rounded-lg flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Backup File</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'restore' && (
            <div className="space-y-6">
              {/* Cloud Mode Safety Lock Banner (Review Finding #1) */}
              {isCloudRestoreDisabled && (
                <div
                  role="alert"
                  className="p-4 bg-amber-50 border border-amber-300 rounded-xl text-amber-950 space-y-1.5"
                >
                  <div className="font-bold flex items-center gap-2 text-sm">
                    <CloudOff className="w-4 h-4 text-amber-700" />
                    <span>Cloud Mode Restoration Temporarily Locked</span>
                  </div>
                  <p className="text-xs text-amber-900 leading-relaxed">
                    You are currently signed in to Cloud Sync ({userEmail}). The Firestore isolated-staging restoration engine is implemented, but execution against live cloud inventory is disabled until integration testing is completed against the Firebase Emulator Suite with production Firestore security rules enabled. You may still inspect and validate backup files below.
                  </p>
                </div>
              )}

              {/* Step 1: File Upload */}
              <div className="p-5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                    <FileJson className="w-4 h-4 text-slate-700" />
                    <span>1. Select SpoolVault Backup (.json)</span>
                  </div>
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleFileChange}
                      className="hidden"
                      id="backup-file-input"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{selectedFileLabel ? 'Change File' : 'Browse .JSON File'}</span>
                    </button>
                  </div>
                </div>

                {selectedFileLabel && (
                  <div className="p-3 bg-white border border-slate-200 rounded-lg flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2 font-mono text-slate-900">
                      <span className="font-semibold">{selectedFileLabel}</span>
                      {selectedFileSizeKb !== null && (
                        <span className="text-slate-400">({selectedFileSizeKb} KB)</span>
                      )}
                    </div>
                    {validationLoading && (
                      <span className="text-slate-500 flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Validating file integrity...
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Validation Errors */}
              {validationResult && !validationResult.isValid && (
                <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-900 space-y-2">
                  <div className="font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600" />
                    <span>Backup Validation Failed</span>
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-xs">
                    {validationResult.fatalErrors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-red-700 pt-1">
                    This file cannot be restored because it is corrupted or does not conform to the SpoolVault schema.
                  </p>
                </div>
              )}

              {/* Step 2: Inspection & Diff Matrix */}
              {validationResult?.isValid && effectiveBackup && diffSummary && (
                <div className="space-y-5">
                  <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2 flex-wrap gap-2">
                      <div className="font-bold text-slate-900 text-sm">
                        2. Backup Metadata &amp; Diff Inspection ({isCloudSynced ? 'Target: Cloud Firestore' : 'Target: Local Storage'})
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">
                        Exported from {effectiveBackup.sourceWorkstation} on {new Date(effectiveBackup.timestamp).toLocaleString()}
                      </span>
                    </div>

                    {/* Diff Matrix */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">Spool Catalog</div>
                        <div className="text-base font-bold text-slate-900 font-mono mt-0.5">
                          {diffSummary.incomingSpoolCount} Spools
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          +{diffSummary.spoolsToAdd} new · {diffSummary.spoolsToUpdate} update · -{diffSummary.spoolsToDelete} prune
                        </div>
                      </div>

                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">Storage Locations</div>
                        <div className="text-base font-bold text-slate-900 font-mono mt-0.5">
                          {diffSummary.incomingLocationCount} Locations
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          +{diffSummary.locationsToAdd} new · {diffSummary.locationsToUpdate} existing
                        </div>
                      </div>

                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">H3C Toolchanger</div>
                        <div className="text-base font-bold text-blue-700 font-mono mt-0.5">
                          9 Tools (T1–T9)
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Preserved exactly
                        </div>
                      </div>

                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">Monotonic Spool Counter</div>
                        <div className="text-base font-bold text-emerald-700 font-mono mt-0.5">
                          Floor: {diffSummary.projectedHighestSpoolNumber}
                        </div>
                        <div className="text-[10px] text-emerald-600 mt-0.5">
                          Guaranteed non-decreasing
                        </div>
                      </div>
                    </div>

                    {/* Restoration Mode Selector */}
                    <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="font-semibold text-slate-900">Restoration Mode:</div>
                        <div className="flex items-center gap-4 text-xs">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="radio"
                              name="restoreMode"
                              checked={restoreMode === 'replace'}
                              onChange={() => setRestoreMode('replace')}
                              className="text-slate-900 focus:ring-slate-900"
                            />
                            <span className="font-medium text-slate-800">
                              Full Replace (Clean Restore)
                            </span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="radio"
                              name="restoreMode"
                              checked={restoreMode === 'merge'}
                              onChange={() => setRestoreMode('merge')}
                              className="text-slate-900 focus:ring-slate-900"
                            />
                            <span className="font-medium text-slate-800">
                              Merge / Update (Preserve unmentioned)
                            </span>
                          </label>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-500 max-w-xs">
                        {restoreMode === 'replace'
                          ? 'Replaces all spools and locations to match this backup exactly.'
                          : 'Updates matching spool codes (preserving newer live edits) and appends new ones.'}
                      </div>
                    </div>
                  </div>

                  {/* Concurrency Conflict Warning (Condition 2) */}
                  {diffSummary.concurrentConflicts.length > 0 && (
                    <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2 text-amber-900">
                      <div className="font-bold flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>Concurrent Workstation Activity Detected</span>
                      </div>
                      <p className="text-xs text-amber-800 leading-relaxed">
                        {diffSummary.concurrentConflicts.length} spool(s) were modified after this preview was loaded:
                      </p>
                      <div className="max-h-24 overflow-y-auto font-mono text-[11px] bg-white/70 p-2 rounded border border-amber-200">
                        {diffSummary.concurrentConflicts.map((c, i) => (
                          <div key={i}>
                            <strong>{c.spoolCode}</strong>: Live updated {new Date(c.liveUpdatedAt).toLocaleTimeString()} vs Backup {new Date(c.backupUpdatedAt).toLocaleTimeString()}
                          </div>
                        ))}
                      </div>
                      <label className="flex items-center gap-2 text-xs font-semibold text-amber-950 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={userRenewedConcurrency}
                          onChange={(e) => setUserRenewedConcurrency(e.target.checked)}
                          className="rounded border-amber-400 text-amber-800 focus:ring-amber-800"
                        />
                        <span>I have reviewed these recent changes and explicitly approve continuing restoration.</span>
                      </label>
                    </div>
                  )}

                  {/* Individual Proposed Corrections (Condition 3) */}
                  {validationResult.proposedCorrections.length > 0 && (
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-600" />
                          <span>Proposed Integrity Corrections ({validationResult.proposedCorrections.length} issues)</span>
                        </div>
                        <span className="text-[11px] text-slate-500">
                          Requires individual approval before applying
                        </span>
                      </div>

                      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                        {validationResult.proposedCorrections.map((corr) => {
                          const isApproved = approvedCorrectionIds.has(corr.id);
                          return (
                            <div
                              key={corr.id}
                              className={`p-3 rounded-lg border transition-all ${
                                isApproved
                                  ? 'bg-emerald-50 border-emerald-200'
                                  : 'bg-white border-slate-200'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <div className="font-bold text-slate-900">{corr.title}</div>
                                  <div className="text-slate-600 text-[11px] mt-0.5">{corr.description}</div>
                                  <div className="text-slate-800 text-[11px] font-medium mt-1">
                                    Proposed Action: <strong className="text-slate-900">{corr.proposedAction}</strong>
                                  </div>
                                </div>
                                <label className="flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0 mt-0.5">
                                  <input
                                    type="checkbox"
                                    checked={isApproved}
                                    onChange={() => toggleCorrection(corr.id)}
                                    className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                                  />
                                  <span className={isApproved ? 'text-emerald-800' : 'text-slate-700'}>
                                    {isApproved ? 'Approved' : 'Approve'}
                                  </span>
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Step 3: Verified Safety Backup Checkpoint Gate (Condition 5) */}
                  <div className="p-4 bg-slate-100 border border-slate-200 rounded-xl space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                        <Lock className="w-4 h-4 text-slate-700" />
                        <span>3. Independent Safety Backup Verification Gate</span>
                      </div>
                      {safetyVerified && (
                        <span className="px-2 py-0.5 rounded text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Safety Snapshot Verified</span>
                        </span>
                      )}
                    </div>

                    <p className="text-slate-600 text-xs leading-relaxed">
                      Before restoration executes, SpoolVault writes a recovery copy to browser IndexedDB, reads it back to verify its checksum and spool count, and offers a downloadable copy.
                    </p>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                      <button
                        type="button"
                        onClick={handleSecureSafetyBackup}
                        disabled={safetyVerified || isCloudRestoreDisabled}
                        className={`px-4 py-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition-colors whitespace-nowrap ${
                          safetyVerified || isCloudRestoreDisabled
                            ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                            : 'bg-slate-900 hover:bg-slate-800 text-white'
                        }`}
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>{safetyVerified ? 'Safety Snapshot Verified' : 'Secure & Verify Safety Snapshot'}</span>
                      </button>

                      {safetyVerified && safetyCheckpointId && (
                        <div className="text-[11px] font-mono text-slate-600 bg-white px-3 py-1.5 rounded border border-slate-200">
                          Checkpoint: <strong className="text-slate-900">{safetyCheckpointId}</strong> (FNV-1a: {safetyHash})
                        </div>
                      )}
                    </div>

                    {safetyVerified && (
                      <div className="space-y-3 pt-2 border-t border-slate-200">
                        <label className="flex items-center gap-2 text-xs font-semibold text-slate-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={userConfirmedSafety}
                            onChange={(e) => setUserConfirmedSafety(e.target.checked)}
                            className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                          />
                          <span>I confirm that my safety backup has been verified in IndexedDB before proceeding.</span>
                        </label>

                        {restoreMode === 'replace' && (
                          <div className="space-y-1">
                            <label
                              htmlFor="backup-restore-replace-phrase"
                              className="block text-xs font-bold text-red-900"
                            >
                              Complete inventory replacement — type{' '}
                              <span className="font-mono px-1.5 py-0.5 bg-red-100 rounded">REPLACE</span> to enable restore:
                            </label>
                            <input
                              id="backup-restore-replace-phrase"
                              type="text"
                              autoComplete="off"
                              spellCheck={false}
                              value={replacePhrase}
                              onChange={(e) => setReplacePhrase(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                }
                              }}
                              placeholder="Type REPLACE here"
                              className="w-full max-w-xs px-3 py-2 text-xs font-mono bg-white border border-red-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inline Action Error */}
                  {actionError && (
                    <div
                      role="alert"
                      className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-900 flex items-start gap-2.5"
                    >
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-bold">Restoration Halted</div>
                        <div className="text-xs leading-relaxed">{actionError}</div>
                        {(executionResult?.status === 'failed_rollback_incomplete' ||
                          executionResult?.status === 'activation_status_unknown') && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('checkpoints')}
                            className="mt-1 px-3 py-1 bg-red-700 text-white font-semibold rounded text-[11px] cursor-pointer hover:bg-red-800"
                          >
                            Open Safety Checkpoints to Recover
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Step 4: Execution & Progress */}
                  {executionStatus !== 'idle' && (
                    <div className="p-4 bg-slate-900 text-white rounded-xl space-y-3">
                      <div className="flex items-center justify-between text-xs font-medium">
                        <div className="flex items-center gap-2">
                          {executionStatus === 'completed' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                          ) : executionStatus === 'activation_status_unknown' ||
                            executionStatus === 'blocked_cloud_safety_lock' ? (
                            <AlertTriangle className="w-4 h-4 text-amber-400" />
                          ) : executionStatus === 'failed_rolled_back' ||
                            executionStatus === 'failed_rollback_incomplete' ||
                            executionStatus === 'aborted_concurrent_edit' ||
                            executionStatus === 'aborted_journal_persistence_failed' ? (
                            <AlertTriangle className="w-4 h-4 text-red-400" />
                          ) : (
                            <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                          )}
                          <span>{executionMessage}</span>
                        </div>
                        <span className="font-mono">{executionPercent}%</span>
                      </div>

                      <div className="w-full bg-slate-700 h-2 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            executionStatus === 'completed'
                              ? 'bg-emerald-500'
                              : executionStatus === 'activation_status_unknown' ||
                                executionStatus === 'blocked_cloud_safety_lock'
                              ? 'bg-amber-500'
                              : executionStatus === 'failed_rolled_back' ||
                                executionStatus === 'failed_rollback_incomplete' ||
                                executionStatus === 'aborted_concurrent_edit' ||
                                executionStatus === 'aborted_journal_persistence_failed'
                              ? 'bg-red-500'
                              : 'bg-blue-500'
                          }`}
                          style={{ width: `${executionPercent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Final Action Button */}
                  <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>

                    <button
                      type="button"
                      onClick={handleExecuteRestore}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      }}
                      disabled={
                        isCloudRestoreDisabled ||
                        !safetyVerified ||
                        !userConfirmedSafety ||
                        (restoreMode === 'replace' && replacePhrase.trim() !== 'REPLACE') ||
                        (diffSummary.concurrentConflicts.length > 0 && !userRenewedConcurrency) ||
                        executionStatus === 'completed' ||
                        executionStatus === 'staging_records' ||
                        executionStatus === 'atomic_activating'
                      }
                      className="px-5 py-2.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Database className="w-4 h-4" />
                      <span>
                        {isCloudRestoreDisabled
                          ? 'Cloud Restore Locked (Awaiting Emulator Verification)'
                          : executionStatus === 'staging_records' || executionStatus === 'atomic_activating'
                          ? 'Restoring Dataset...'
                          : restoreMode === 'replace'
                          ? `Replace Inventory (${diffSummary.incomingSpoolCount} Spools)`
                          : `Merge & Restore ${diffSummary.incomingSpoolCount} Spools`}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'checkpoints' && (
            <div className="space-y-6">
              {/* Unresolved Recovery Journal Section */}
              {pendingJournal ? (
                <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-3 text-amber-950">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="font-bold text-sm flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700" />
                      <span>Pending Restoration Recovery Journal</span>
                    </div>
                    <span className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-amber-200">
                      Session: {pendingJournal.sessionId} ({pendingJournal.target})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] bg-white/80 p-3 rounded-lg border border-amber-200">
                    <div>
                      <span className="text-slate-500">Status:</span>{' '}
                      <strong className="font-mono text-amber-950">{pendingJournal.status}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Mode:</span>{' '}
                      <strong className="font-mono text-amber-950">{pendingJournal.mode}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Safety Checkpoint:</span>{' '}
                      <strong className="font-mono text-amber-950">
                        {pendingJournal.safetyCheckpointId || 'None'}
                      </strong>
                    </div>
                  </div>
                  {pendingJournal.errorMessage && (
                    <div className="text-xs text-red-900 bg-red-50 border border-red-200 rounded p-2.5 font-mono">
                      {pendingJournal.errorMessage}
                    </div>
                  )}
                  {isPendingCloudRecoveryLocked && (
                    <div
                      role="alert"
                      className="text-xs text-amber-950 bg-white/90 border border-amber-300 rounded-lg p-3 flex items-start gap-2"
                    >
                      <CloudOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>{CLOUD_SAFETY_LOCK_MESSAGE}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleRetryRecovery}
                      disabled={recoveryBusy || isPendingCloudRecoveryLocked}
                      className="px-4 py-2 bg-amber-900 hover:bg-amber-950 text-white font-bold rounded-lg flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {recoveryBusy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : isPendingCloudRecoveryLocked ? (
                        <Lock className="w-4 h-4" />
                      ) : (
                        <RefreshCw className="w-4 h-4" />
                      )}
                      <span>
                        {isPendingCloudRecoveryLocked
                          ? 'Cloud Recovery Locked (Awaiting Emulator Verification)'
                          : 'Retry Verified Recovery Now'}
                      </span>
                    </button>
                    {pendingJournal.safetyCheckpointId && (
                      <button
                        type="button"
                        onClick={() => handleDownloadCheckpoint(pendingJournal.safetyCheckpointId)}
                        className="px-3 py-2 bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Associated Safety Checkpoint</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    No unresolved restoration journal present. All previous restoration sessions completed or were verified recovered.
                  </span>
                </div>
              )}

              {recoveryFeedback && (
                <div className="p-3 bg-slate-100 border border-slate-300 rounded-lg text-slate-900 text-xs">
                  {recoveryFeedback}
                </div>
              )}

              {/* IndexedDB Safety Checkpoints List */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-slate-900 text-sm">
                      Stored IndexedDB Safety Checkpoints ({checkpoints.length})
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Every pre-restoration snapshot is stored independently in browser IndexedDB with FNV-1a checksum verification.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={refreshCheckpointsAndJournal}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkpointsLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {checkpointsLoading ? (
                  <div className="p-6 text-center text-slate-500 flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Loading stored safety checkpoints...</span>
                  </div>
                ) : checkpoints.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 bg-slate-50 border border-slate-200 rounded-xl">
                    No safety checkpoints stored in IndexedDB yet. A verified checkpoint is created automatically before any restoration.
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {checkpoints.map((cp) => (
                      <div
                        key={cp.id}
                        className="p-3.5 bg-white border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="font-mono font-bold text-slate-900 text-xs">{cp.id}</div>
                          <div className="text-[11px] text-slate-600">
                            {new Date(cp.timestamp).toLocaleString()} · {cp.sourceWorkstation} ·{' '}
                            <strong>{cp.spoolCount} spools</strong> · {cp.locationCount} locations
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">
                            Verified Checksum (FNV-1a): {cp.hash}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDownloadCheckpoint(cp.id)}
                            className="px-3 py-1.5 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download .json</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleLoadCheckpointIntoRestore(cp.id)}
                            className="px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            <span>Load to Restore</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
