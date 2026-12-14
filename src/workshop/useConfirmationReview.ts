import {
  captureSpoolSnapshot, ConfirmationRevalidationSnapshot, getAllLocalStorageDependencyKeys,
} from '../utils/destructiveGuards';
import { useLayoutEffect, useState, useMemo, useRef } from 'react';
import { SpoolRecord, SpoolInput, StorageLocationConfig } from '../types';
import {
  makeBrandMaterialKey, setBrandMaterialDefaultPrice, formatGbp, CsvSpoolField,
} from '../utils/filamentLogic';
import { computeBackupChecksum } from '../utils/indexedDbBackup';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';

export function useConfirmationReview(workspace: WorkspaceModel, persistence: PersistenceModel) {
  const {
    currentDevice, currentUser, corruptedKeys, localMutationRevision, activeCloudSessionId,
    usageLog, costConfig, showBanner, activeSpools, activeLocations, activeP3CMap,
    activeCostConfig, activeCounterSettings, currentDatasetRevision
  } = workspace;
  const { persistCostConfig } = persistence;
  // ---------------------------------------------------------------------------
  // Priority 2: Unified Confirmation State Machine & Revalidation
  // ---------------------------------------------------------------------------
  type PendingDestructiveAction =
    | {
        kind: 'delete_spool';
        spool: SpoolRecord;
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'delete_spool' }>;
      }
    | {
        kind: 'finish_spool';
        spool: SpoolRecord;
        sourceLabel: string;
        discardedWeightG: number;
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'finish_spool' }>;
        commitFinish: () => Promise<boolean>;
      }
    | {
        kind: 'delete_location';
        location: StorageLocationConfig;
        selectedDestination: string;
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'delete_location' }>;
      }
    | {
        kind: 'clear_usage_log';
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'clear_usage_log' }>;
      }
    | {
        kind: 'reset_cost_overrides';
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'reset_cost_overrides' }>;
      }
    | {
        kind: 'bulk_pricing_overwrite';
        rules: Array<{ brand: string; material: string; newPriceGbp: number }>;
        summaryLabel: string;
        onCompleted?: () => void;
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'bulk_pricing_overwrite' }>;
      }
    | {
        kind: 'replace_inventory';
        newSpools: SpoolInput[];
        providedFields?: readonly CsvSpoolField[];
        isDemonstrationPreset: boolean;
        onCompleted?: (summaryText: string) => void;
        snapshot: Extract<ConfirmationRevalidationSnapshot, { kind: 'replace_inventory' }>;
      }
    | {
        kind: 'reset_corrupted_storage';
        corruptedKeyList: string[];
      };

  const [pendingConfirm, setPendingConfirm] = useState<PendingDestructiveAction | null>(null);
  const [confirmProgressMessage, setConfirmProgressMessage] = useState<string | null>(null);
  const [confirmStaleChanges, setConfirmStaleChanges] = useState<string[] | null>(null);

  const buildLiveRevalidationContext = () => ({
    currentRevision: currentDatasetRevision,
    spools: activeSpools,
    locations: activeLocations,
    p3cSlotMap: activeP3CMap,
    usageLog,
    costConfig: activeCostConfig,
  });

  // React can render while IndexedDB is busy. Also compare the actual stored bytes
  // in case a second tab has written but its storage event has not yet arrived.
  const inventoryVersion = useMemo(() => ({}), [
    currentUser, activeCloudSessionId, currentDatasetRevision, localMutationRevision,
    activeSpools, activeLocations, activeP3CMap, activeCounterSettings, costConfig,
    usageLog, corruptedKeys, currentDevice,
  ]);
  const latestVersion = useRef(inventoryVersion);
  useLayoutEffect(() => { latestVersion.current = inventoryVersion; }, [inventoryVersion]);
  const captureWriteGuard = () => {
    try {
      const originals = getAllLocalStorageDependencyKeys().map(
        key => [key, localStorage.getItem(key)] as const
      );
      return () => {
        try {
          return latestVersion.current === inventoryVersion &&
            originals.every(([key, value]) => localStorage.getItem(key) === value);
        } catch { return false; }
      };
    } catch { return () => false; }
  };
  const confirmationGuard = useRef<() => boolean>(() => false);
  const changedMessage = 'Data changed or could not be verified. Nothing was saved. Reload and start the action again.';
  const cancelStaleAction = () => {
    setPendingConfirm(null);
    setConfirmStaleChanges(null);
    showBanner(changedMessage);
    return { ok: false, error: changedMessage };
  };

  const openPendingConfirm = (action: PendingDestructiveAction) => {
    setConfirmStaleChanges(null);
    setConfirmProgressMessage(null);
    confirmationGuard.current = captureWriteGuard();
    setPendingConfirm(action);
  };

  const requestClearUsageLog = () => {
    if (usageLog.length === 0) return;
    openPendingConfirm({
      kind: 'clear_usage_log',
      snapshot: {
        kind: 'clear_usage_log',
        capturedRevision: currentDatasetRevision,
        entryCount: usageLog.length,
        latestEntryId: usageLog[0]?.id ?? null,
      },
    });
  };

  const requestResetAllCostOverrides = () => {
    const entries = Object.entries(activeCostConfig.spoolPriceOverrides).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    if (entries.length === 0) return;
    openPendingConfirm({
      kind: 'reset_cost_overrides',
      snapshot: {
        kind: 'reset_cost_overrides',
        capturedRevision: currentDatasetRevision,
        overrideCount: entries.length,
        overrideFingerprint: computeBackupChecksum(JSON.stringify(entries)),
      },
    });
  };

  const requestBulkUpdateBrandMaterialDefaults = async (
    rules: Array<{ brand: string; material: string; newPriceGbp: number }>,
    summaryLabel: string,
    onCompleted?: () => void
  ) => {
    if (rules.length === 0) return;
    if (rules.length === 1) {
      const r = rules[0];
      const ok = await persistCostConfig((base) =>
        setBrandMaterialDefaultPrice(base, r.brand, r.material, r.newPriceGbp)
      );
      if (ok) {
        onCompleted?.();
        showBanner(
          `Updated default price for ${r.brand} · ${r.material} to ${formatGbp(r.newPriceGbp)} per roll.`
        );
      }
      return;
    }

    const affectedRuleKeys = Array.from(
      new Set(rules.map((r) => makeBrandMaterialKey(r.brand, r.material)))
    ).sort();
    const existingSubset = affectedRuleKeys.map((k) => [
      k,
      activeCostConfig.brandMaterialDefaults[k] ?? null,
    ]);
    openPendingConfirm({
      kind: 'bulk_pricing_overwrite',
      rules,
      summaryLabel,
      onCompleted,
      snapshot: {
        kind: 'bulk_pricing_overwrite',
        capturedRevision: currentDatasetRevision,
        affectedRuleKeys,
        existingRulesFingerprint: computeBackupChecksum(JSON.stringify(existingSubset)),
      },
    });
  };

  const requestConfirmFinishSpool = (params: {
    spool: SpoolRecord;
    sourceLabel: string;
    commitFinish: () => Promise<boolean>;
  }) => {
    openPendingConfirm({
      kind: 'finish_spool',
      spool: params.spool,
      sourceLabel: params.sourceLabel,
      discardedWeightG: params.spool.remainingWeightG,
      snapshot: {
        kind: 'finish_spool',
        capturedRevision: currentDatasetRevision,
        spool: captureSpoolSnapshot(params.spool, activeP3CMap),
      },
      commitFinish: params.commitFinish,
    });
  };

  return {
    pendingConfirm, setPendingConfirm, confirmProgressMessage, setConfirmProgressMessage,
    confirmStaleChanges, setConfirmStaleChanges, buildLiveRevalidationContext, captureWriteGuard,
    confirmationGuard, changedMessage, cancelStaleAction, openPendingConfirm, requestClearUsageLog,
    requestResetAllCostOverrides, requestBulkUpdateBrandMaterialDefaults, requestConfirmFinishSpool
  };
}

export type ConfirmationReviewModel = ReturnType<typeof useConfirmationReview>;
