import {
  captureSpoolSnapshot, computeInventorySnapshotFingerprint, createVerifiedRecoveryCheckpoint,
  evaluateLocationDeletion, INSTALL_STATE_STORAGE_KEY, InstallStateMetadata,
  revalidateConfirmedOperation,
} from '../utils/destructiveGuards';
import { CostConfigState } from '../types';
import {
  getHighestSpoolNumber, DEFAULT_STORAGE_LOCATIONS, createDefaultCostConfig, sanitizeCostConfig,
  setBrandMaterialDefaultPrice, buildDefaultP3CSlotMap, getLoadedP3CToolForSpool,
} from '../utils/filamentLogic';
import { ConfirmActionOutcome } from '../components/DestructiveConfirmDialog';
import { computeBackupChecksum } from '../utils/indexedDbBackup';
import {
  LOCAL_STORAGE_KEY, LOCATIONS_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY, USAGE_LOG_STORAGE_KEY,
  COST_CONFIG_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY,
} from './storageKeys';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';
import type { LocationActionsModel } from './useLocationActions';
import type { ArchiveActionsModel } from './useArchiveActions';
import type { CsvActionsModel } from './useCsvActions';

export function useConfirmedActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel,
  locations: LocationActionsModel,
  history: ArchiveActionsModel,
  csv: CsvActionsModel
) {
  const {
    currentDevice, currentUser, localSpools, corruptedKeys, setUsageLog, setCostConfig, usageLog,
    showBanner, reloadAllLocalState, activeSpools, activeLocations, activeP3CMap,
    activeCostConfig, activeCounterSettings, currentDatasetRevision
  } = workspace;
  const { commitLocalWritesOrNotify, saveShared } = persistence;
  const {
    pendingConfirm, setPendingConfirm, setConfirmProgressMessage, setConfirmStaleChanges,
    buildLiveRevalidationContext, captureWriteGuard, confirmationGuard, changedMessage,
    cancelStaleAction
  } = review;
  const { commitDeleteLocation } = locations;
  const { commitDeleteSpool } = history;
  const { commitBulkReplaceInventory } = csv;
  const refreshPendingDestructiveSnapshot = () => {
    if (!pendingConfirm) return;
    setConfirmStaleChanges(null);
    confirmationGuard.current = captureWriteGuard();
    switch (pendingConfirm.kind) {
      case 'delete_spool': {
        const live = activeSpools.find((s) => s.id === pendingConfirm.spool.id);
        if (!live) {
          setPendingConfirm(null);
          showBanner(`Spool #${pendingConfirm.spool.spoolCode} was already removed.`);
          return;
        }
        setPendingConfirm({
          kind: 'delete_spool',
          spool: live,
          snapshot: {
            kind: 'delete_spool',
            capturedRevision: currentDatasetRevision,
            spool: captureSpoolSnapshot(live, activeP3CMap),
          },
        });
        return;
      }
      case 'finish_spool':
        // Never renew an old callback with a fresh snapshot.
        setPendingConfirm(null);
        showBanner('Inventory changed. Start the action again using the current spool weight.');
        return;
      case 'delete_location': {
        const liveLoc = pendingConfirm.location.id.startsWith('imported-')
          ? pendingConfirm.location
          : activeLocations.find((l) => l.id === pendingConfirm.location.id);
        if (!liveLoc) {
          setPendingConfirm(null);
          showBanner(`Location "${pendingConfirm.location.name}" no longer exists.`);
          return;
        }
        const evalRes = evaluateLocationDeletion({
          targetLocation: liveLoc,
          locations: activeLocations,
          spools: activeSpools,
          p3cSlotMap: activeP3CMap,
        });
        const nextDest = evalRes.validDestinations.some(
          (d) => d.name === pendingConfirm.selectedDestination
        )
          ? pendingConfirm.selectedDestination
          : evalRes.validDestinations[0]?.name ?? '';
        setPendingConfirm({
          kind: 'delete_location',
          location: liveLoc,
          selectedDestination: nextDest,
          snapshot: {
            kind: 'delete_location',
            capturedRevision: currentDatasetRevision,
            locationId: liveLoc.id,
            locationName: liveLoc.name,
            fallbackLocationName: nextDest,
            affectedSpools: evalRes.affectedSpools.map((s) => ({
              id: s.id,
              spoolCode: s.spoolCode,
              location: s.location,
              loadedP3CTool: getLoadedP3CToolForSpool(activeP3CMap.slots, s.id),
            })),
          },
        });
        return;
      }
      case 'clear_usage_log':
        setPendingConfirm({
          kind: 'clear_usage_log',
          snapshot: {
            kind: 'clear_usage_log',
            capturedRevision: currentDatasetRevision,
            entryCount: usageLog.length,
            latestEntryId: usageLog[0]?.id ?? null,
          },
        });
        return;
      case 'reset_cost_overrides': {
        const entries = Object.entries(activeCostConfig.spoolPriceOverrides).sort(([a], [b]) =>
          a.localeCompare(b)
        );
        setPendingConfirm({
          kind: 'reset_cost_overrides',
          snapshot: {
            kind: 'reset_cost_overrides',
            capturedRevision: currentDatasetRevision,
            overrideCount: entries.length,
            overrideFingerprint: computeBackupChecksum(JSON.stringify(entries)),
          },
        });
        return;
      }
      case 'bulk_pricing_overwrite': {
        const keys = pendingConfirm.snapshot.affectedRuleKeys;
        const subset = keys.map((k) => [k, activeCostConfig.brandMaterialDefaults[k] ?? null]);
        setPendingConfirm({
          ...pendingConfirm,
          snapshot: {
            kind: 'bulk_pricing_overwrite',
            capturedRevision: currentDatasetRevision,
            affectedRuleKeys: keys,
            existingRulesFingerprint: computeBackupChecksum(JSON.stringify(subset)),
          },
        });
        return;
      }
      case 'replace_inventory':
        setPendingConfirm({
          ...pendingConfirm,
          snapshot: {
            kind: 'replace_inventory',
            capturedRevision: currentDatasetRevision,
            existingSpoolCount: activeSpools.length,
            inventoryFingerprint: computeInventorySnapshotFingerprint(activeSpools),
          },
        });
        return;
      case 'reset_corrupted_storage':
        setPendingConfirm({
          kind: 'reset_corrupted_storage',
          corruptedKeyList: Object.keys(corruptedKeys),
        });
        return;
    }
  };

  const executePendingDestructiveAction = async (): Promise<ConfirmActionOutcome> => {
    if (!pendingConfirm) return { ok: false, error: 'No pending action.' };

    // A finishing callback must only run against the render that created it.
    if (!confirmationGuard.current() &&
        (pendingConfirm.kind === 'finish_spool' || pendingConfirm.kind === 'reset_corrupted_storage')) {
      return cancelStaleAction();
    }
    // Pre-commit revalidation (Amendment #4)
    if (pendingConfirm.kind !== 'reset_corrupted_storage') {
      const reval = revalidateConfirmedOperation(
        pendingConfirm.snapshot,
        buildLiveRevalidationContext()
      );
      if (!reval.valid) {
        setConfirmStaleChanges(reval.changes);
        return { ok: false, staleChanges: reval.changes };
      }
    }

    if (!confirmationGuard.current()) return cancelStaleAction();
    switch (pendingConfirm.kind) {
      case 'delete_spool': {
        const res = await commitDeleteSpool(pendingConfirm.spool);
        if (!res.ok) return { ok: false, error: res.error };
        setPendingConfirm(null);
        return { ok: true };
      }

      case 'finish_spool': {
        const ok = await pendingConfirm.commitFinish();
        if (!ok) {
          return {
            ok: false,
            error: 'Could not save finished spool state. No inventory changes were committed.',
          };
        }
        setPendingConfirm(null);
        return { ok: true };
      }

      case 'delete_location': {
        const res = await commitDeleteLocation(
          pendingConfirm.location,
          pendingConfirm.selectedDestination
        );
        if (!res.ok) return { ok: false, error: res.error };
        setPendingConfirm(null);
        return { ok: true };
      }

      case 'clear_usage_log': {
        setConfirmProgressMessage('Creating & verifying IndexedDB recovery checkpoint...');
        const unchanged = captureWriteGuard();
        const checkpoint = await createVerifiedRecoveryCheckpoint({
          currentDevice,
          spools: activeSpools,
          locations: activeLocations,
          p3cSlotMap: activeP3CMap,
          spoolCounter: activeCounterSettings,
          usageLog,
          costConfig: activeCostConfig,
        });
        if (!unchanged()) {
          setConfirmProgressMessage(null);
          return { ok: false, error: changedMessage };
        }
        setConfirmProgressMessage(null);
        if (!checkpoint.ok) {
          return {
            ok: false,
            error: `Activity log clear aborted because recovery checkpoint verification failed: ${checkpoint.error}`,
          };
        }
        if (currentUser) {
          try { await saveShared({clear:true}); }
          catch (e) { return {ok:false,error:String(e)}; }
        } else {
          const res = commitLocalWritesOrNotify({
            writes: [{ key: USAGE_LOG_STORAGE_KEY, value: null }],
            relatedDependencyKeys: [USAGE_LOG_STORAGE_KEY],
            operationLabel: 'Clear weight-change activity log',
            safetyCheckpointId: checkpoint.checkpointId,
            safetyBackupHash: checkpoint.hash,
          });
          if (!res.ok) return { ok: false, error: res.error };
          setUsageLog([]);
        }
        setPendingConfirm(null);
        showBanner(
          `Cleared ${pendingConfirm.snapshot.entryCount} weight-change activity entries (checkpoint ${checkpoint.checkpointId} verified).`,
          { durationMs: 5000 }
        );
        return { ok: true };
      }

      case 'reset_cost_overrides': {
        setConfirmProgressMessage('Creating & verifying IndexedDB recovery checkpoint...');
        const unchanged = captureWriteGuard();
        const checkpoint = await createVerifiedRecoveryCheckpoint({
          currentDevice,
          spools: activeSpools,
          locations: activeLocations,
          p3cSlotMap: activeP3CMap,
          spoolCounter: activeCounterSettings,
          usageLog,
          costConfig: activeCostConfig,
        });
        if (!unchanged()) {
          setConfirmProgressMessage(null);
          return { ok: false, error: changedMessage };
        }
        setConfirmProgressMessage(null);
        if (!checkpoint.ok) {
          return {
            ok: false,
            error: `Cost override reset aborted because recovery checkpoint verification failed: ${checkpoint.error}`,
          };
        }
        const nextConfig: CostConfigState = {
          ...activeCostConfig,
          spoolPriceOverrides: {},
        };
        if (currentUser) {
          try { await saveShared({prices:nextConfig}); }
          catch (e) { return {ok:false,error:String(e)}; }
        } else {
          const res = commitLocalWritesOrNotify({
            writes: [{ key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(nextConfig) }],
            relatedDependencyKeys: [COST_CONFIG_STORAGE_KEY],
            operationLabel: 'Reset all custom spool price overrides',
            safetyCheckpointId: checkpoint.checkpointId,
            safetyBackupHash: checkpoint.hash,
          });
          if (!res.ok) return { ok: false, error: res.error };
          setCostConfig(nextConfig);
        }
        setPendingConfirm(null);
        showBanner(
          `Reset ${pendingConfirm.snapshot.overrideCount} custom spool price overrides to Brand + Material defaults (checkpoint ${checkpoint.checkpointId} verified).`,
          { durationMs: 5000 }
        );
        return { ok: true };
      }

      case 'bulk_pricing_overwrite': {
        setConfirmProgressMessage('Creating & verifying IndexedDB recovery checkpoint...');
        const unchanged = captureWriteGuard();
        const checkpoint = await createVerifiedRecoveryCheckpoint({
          currentDevice,
          spools: activeSpools,
          locations: activeLocations,
          p3cSlotMap: activeP3CMap,
          spoolCounter: activeCounterSettings,
          usageLog,
          costConfig: activeCostConfig,
        });
        if (!unchanged()) {
          setConfirmProgressMessage(null);
          return { ok: false, error: changedMessage };
        }
        setConfirmProgressMessage(null);
        if (!checkpoint.ok) {
          return {
            ok: false,
            error: `Bulk pricing update aborted because recovery checkpoint verification failed: ${checkpoint.error}`,
          };
        }
        let nextConfig = sanitizeCostConfig(activeCostConfig, activeSpools);
        for (const r of pendingConfirm.rules) {
          nextConfig = setBrandMaterialDefaultPrice(nextConfig, r.brand, r.material, r.newPriceGbp);
        }
        if (currentUser) {
          try { await saveShared({prices:nextConfig}); }
          catch (e) { return {ok:false,error:String(e)}; }
        } else {
          const res = commitLocalWritesOrNotify({
            writes: [{ key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(nextConfig) }],
            relatedDependencyKeys: [COST_CONFIG_STORAGE_KEY],
            operationLabel: 'Bulk update Brand + Material pricing defaults',
            safetyCheckpointId: checkpoint.checkpointId,
            safetyBackupHash: checkpoint.hash,
          });
          if (!res.ok) return { ok: false, error: res.error };
          setCostConfig(nextConfig);
        }
        pendingConfirm.onCompleted?.();
        setPendingConfirm(null);
        showBanner(
          `Updated ${pendingConfirm.rules.length} Brand + Material default prices (${pendingConfirm.summaryLabel}; checkpoint ${checkpoint.checkpointId} verified).`,
          { durationMs: 5000 }
        );
        return { ok: true };
      }

      case 'replace_inventory': {
        const res = await commitBulkReplaceInventory({
          newSpools: pendingConfirm.newSpools,
          providedFields: pendingConfirm.providedFields,
          isDemonstrationPreset: pendingConfirm.isDemonstrationPreset,
          onCompleted: pendingConfirm.onCompleted,
        });
        if (!res.ok) return { ok: false, error: res.error };
        setPendingConfirm(null);
        return { ok: true };
      }

      case 'reset_corrupted_storage': {
        const allowSet = new Set(pendingConfirm.corruptedKeyList);
        const writes: Array<{ key: string; value: string | null }> = pendingConfirm.corruptedKeyList.map(
          (key) => {
            if (key === LOCAL_STORAGE_KEY) return { key, value: JSON.stringify([]) };
            if (key === LOCATIONS_STORAGE_KEY)
              return { key, value: JSON.stringify(DEFAULT_STORAGE_LOCATIONS) };
            if (key === P3C_SLOT_MAP_STORAGE_KEY)
              return { key, value: JSON.stringify(buildDefaultP3CSlotMap(localSpools)) };
            if (key === USAGE_LOG_STORAGE_KEY) return { key, value: JSON.stringify([]) };
            if (key === COST_CONFIG_STORAGE_KEY)
              return { key, value: JSON.stringify(createDefaultCostConfig(localSpools)) };
            if (key === SPOOL_COUNTER_STORAGE_KEY)
              return {
                key,
                value: JSON.stringify({
                  highestSpoolNumber: getHighestSpoolNumber(localSpools, 0),
                  archiveSheetId: '',
                  archiveSheetName: '',
                  archiveSheetTab: '',
                }),
              };
            if (key === INSTALL_STATE_STORAGE_KEY)
              return {
                key,
                value: JSON.stringify({
                  mode: 'empty',
                  initializedAt: new Date().toISOString(),
                  isDemonstrationInventory: false,
                } satisfies InstallStateMetadata),
              };
            return { key, value: null };
          }
        );

        const res = commitLocalWritesOrNotify({
          writes,
          allowOverwriteCorruptedKeys: allowSet,
          operationLabel: 'Reset corrupted local storage keys',
        });
        if (!res.ok) return { ok: false, error: res.error };
        reloadAllLocalState();
        setPendingConfirm(null);
        showBanner(
          `Reset ${pendingConfirm.corruptedKeyList.length} corrupted local storage key${pendingConfirm.corruptedKeyList.length === 1 ? '' : 's'} and restored normal operation. You can also restore your full inventory from Backup & Restore.`,
          { durationMs: 7000 }
        );
        return { ok: true };
      }
    }
  };

  return {
    refreshPendingDestructiveSnapshot, executePendingDestructiveAction
  };
}

export type ConfirmedActionsModel = ReturnType<typeof useConfirmedActions>;
