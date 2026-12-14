import {
  commitAtomicLocalMutation, INSTALL_STATE_STORAGE_KEY, InstallStateMetadata,
} from '../utils/destructiveGuards';
import { saveActivity, type ActivityChange } from '../utils/workshopSync';
import { defaultFirestoreSdkOps } from '../utils/firestoreRestoreBackend';
import { useEffect, useCallback } from 'react';
import { serverTimestamp } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SpoolRecord, StorageLocationConfig, UsageLogEntry, CostConfigState, SpoolCounterSettings,
} from '../types';
import {
  getHighestSpoolNumber, createUsageLogEntry, appendUsageLogEntry, sanitizeCostConfig,
  setBrandMaterialDefaultPrice, setSpoolPriceOverride, formatGbp,
} from '../utils/filamentLogic';
import { readRestoreJournal } from '../utils/backupRestore';
import {
  LOCAL_STORAGE_KEY, LOCATIONS_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY, USAGE_LOG_STORAGE_KEY,
  COST_CONFIG_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY,
} from './storageKeys';
import type { WorkspaceModel } from './useWorkspace';

export function usePersistence(workspace: WorkspaceModel) {
  const {
    currentDevice, currentUser, authReady, setLocalSpools, setLocalLocations, isNewInstallation,
    setIsNewInstallation, setIsDemonstrationInventory, setLocalMutationRevision,
    protectedCorruptedKeySet, commitRevisionedCloudOps, setUsageLog, setCostConfig, profile,
    usageLog, costConfig, localCounterSettings, setLocalCounterSettings, cloudCounterSettings,
    setCloudCounterSettings, setLastSyncTime, setHasUnresolvedRecoveryJournal, setBannerNotice,
    showBanner, activeSpools, activeCounterSettings
  } = workspace;
  const commitLocalWritesOrNotify = useCallback(
    (params: {
      writes: Array<{ key: string; value: string | null }>;
      relatedDependencyKeys?: readonly string[];
      allowOverwriteCorruptedKeys?: ReadonlySet<string>;
      operationLabel: string;
      safetyCheckpointId?: string;
      safetyBackupHash?: string;
    }) => {
      const result = commitAtomicLocalMutation({
        storage: typeof localStorage !== 'undefined' ? localStorage : null,
        writes: params.writes,
        protectedCorruptedKeys: protectedCorruptedKeySet,
        relatedDependencyKeys: params.relatedDependencyKeys,
        allowOverwriteCorruptedKeys: params.allowOverwriteCorruptedKeys,
        operationLabel: params.operationLabel,
        safetyCheckpointId: params.safetyCheckpointId,
        safetyBackupHash: params.safetyBackupHash,
      });
      if (!result.ok) {
        if (!result.rollbackVerified) {
          setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
        }
        showBanner(result.error || `Failed to save ${params.operationLabel}.`, {
          durationMs: null,
        });
      } else {
        setLocalMutationRevision((r) => r + 1);
      }
      return result;
    },
    [protectedCorruptedKeySet, showBanner]
  );

  const persistCounterSettings = async (updates: Partial<SpoolCounterSettings>) => {
    const nextHighest = Math.min(
      999999,
      Math.max(
        activeCounterSettings.highestSpoolNumber,
        Number.isFinite(updates.highestSpoolNumber)
          ? Math.floor(updates.highestSpoolNumber as number)
          : 0,
        getHighestSpoolNumber(activeSpools, 0)
      )
    );

    const nextSettings: SpoolCounterSettings = {
      highestSpoolNumber: nextHighest,
      archiveSheetId: (updates.archiveSheetId !== undefined
        ? updates.archiveSheetId
        : activeCounterSettings.archiveSheetId
      )
        .trim()
        .slice(0, 128),
      archiveSheetName: (updates.archiveSheetName !== undefined
        ? updates.archiveSheetName
        : activeCounterSettings.archiveSheetName
      )
        .trim()
        .slice(0, 120),
      archiveSheetTab: (updates.archiveSheetTab !== undefined
        ? updates.archiveSheetTab
        : activeCounterSettings.archiveSheetTab
      )
        .trim()
        .slice(0, 80),
    };

    if (!currentUser) {
      const res = commitLocalWritesOrNotify({
        writes: [{ key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextSettings) }],
        relatedDependencyKeys: [LOCAL_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY],
        operationLabel: 'Update spool counter settings',
      });
      if (!res.ok) return;
      setLocalCounterSettings(nextSettings);
      return;
    }

    try {
      await commitRevisionedCloudOps([
        {
          type: 'set',
          collection: 'spoolCounters',
          id: currentUser.uid,
          data: {
            userId: currentUser.uid,
            highestSpoolNumber: nextSettings.highestSpoolNumber,
            archiveSheetId: nextSettings.archiveSheetId,
            archiveSheetName: nextSettings.archiveSheetName,
            archiveSheetTab: nextSettings.archiveSheetTab,
            updatedAt: serverTimestamp(),
          },
        },
      ]);
      setCloudCounterSettings(nextSettings);
      if (!protectedCorruptedKeySet.has(SPOOL_COUNTER_STORAGE_KEY)) {
        const localRes = commitAtomicLocalMutation({
          storage: typeof localStorage !== 'undefined' ? localStorage : null,
          writes: [{ key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextSettings) }],
          protectedCorruptedKeys: protectedCorruptedKeySet,
          operationLabel: 'Cache spool counter settings',
        });
        if (localRes.ok) setLocalCounterSettings(nextSettings);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `spoolCounters/${currentUser.uid}`);
    }
  };

  // Keep the persisted high-water mark in sync whenever a higher spool code appears in inventory
  useEffect(() => {
    const observedHighest = getHighestSpoolNumber(activeSpools, 0);
    if (observedHighest <= 0) return;

    if (
      observedHighest > localCounterSettings.highestSpoolNumber &&
      !protectedCorruptedKeySet.has(SPOOL_COUNTER_STORAGE_KEY)
    ) {
      const nextLocal: SpoolCounterSettings = {
        ...localCounterSettings,
        highestSpoolNumber: observedHighest,
      };
      const res = commitAtomicLocalMutation({
        storage: typeof localStorage !== 'undefined' ? localStorage : null,
        writes: [{ key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextLocal) }],
        protectedCorruptedKeys: protectedCorruptedKeySet,
        operationLabel: 'Advance spool counter high-water mark',
      });
      if (res.ok) {
        setLocalCounterSettings(nextLocal);
      }
    }

    if (
      authReady &&
      currentUser &&
      observedHighest > (cloudCounterSettings?.highestSpoolNumber ?? 0)
    ) {
      const targetHighest = Math.min(
        999999,
        Math.max(observedHighest, localCounterSettings.highestSpoolNumber)
      );
      commitRevisionedCloudOps([
        {
          type: 'set',
          collection: 'spoolCounters',
          id: currentUser.uid,
          data: {
            userId: currentUser.uid,
            highestSpoolNumber: targetHighest,
            archiveSheetId: cloudCounterSettings?.archiveSheetId || localCounterSettings.archiveSheetId || '',
            archiveSheetName: cloudCounterSettings?.archiveSheetName || localCounterSettings.archiveSheetName || '',
            archiveSheetTab: cloudCounterSettings?.archiveSheetTab || localCounterSettings.archiveSheetTab || '',
            updatedAt: serverTimestamp(),
          },
        },
      ]).catch((err) => {
        console.warn('Could not advance cloud spool counter high-water mark:', err);
      });
    }
  }, [
    authReady,
    currentUser,
    activeSpools,
    localCounterSettings,
    cloudCounterSettings,
    commitRevisionedCloudOps,
    protectedCorruptedKeySet,
  ]);

  const saveLocalSpools = (
    updated: SpoolRecord[],
    extraWrites: Array<{ key: string; value: string | null }> = [],
    operationLabel = 'Update local inventory',
    usage?: { spool: SpoolRecord; newWeightG: number; source: UsageLogEntry['source'] },
    nextCost?: CostConfigState
  ): boolean => {
    const writes: Array<{ key: string; value: string | null }> = [
      { key: LOCAL_STORAGE_KEY, value: JSON.stringify(updated) },
      ...extraWrites,
    ];
    // Persist the consumption and any related changes in the same rollback group.
    const entry = usage && createUsageLogEntry({
      ...usage, previousWeightG: usage.spool.remainingWeightG,
    });
    const nextLog = entry ? appendUsageLogEntry(usageLog, {...entry,device:currentDevice}) : undefined;
    if (nextLog) writes.push({ key: USAGE_LOG_STORAGE_KEY, value: JSON.stringify(nextLog) });
    if (nextCost) writes.push({ key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(nextCost) });
    if (isNewInstallation) {
      const meta: InstallStateMetadata = {
        mode: 'user',
        initializedAt: new Date().toISOString(),
        isDemonstrationInventory: false,
      };
      writes.push({ key: INSTALL_STATE_STORAGE_KEY, value: JSON.stringify(meta) });
    }
    const res = commitLocalWritesOrNotify({
      writes,
      relatedDependencyKeys: [LOCAL_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY],
      operationLabel,
    });
    if (!res.ok) return false;
    setLocalSpools(updated);
    if (nextLog) setUsageLog(nextLog);
    if (nextCost) setCostConfig(nextCost);
    if (isNewInstallation) {
      setIsNewInstallation(false);
      setIsDemonstrationInventory(false);
    }
    setLastSyncTime(
      new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    );
    return true;
  };

  const saveLocalLocations = (
    updated: StorageLocationConfig[],
    operationLabel = 'Update storage locations'
  ): boolean => {
    const res = commitLocalWritesOrNotify({
      writes: [{ key: LOCATIONS_STORAGE_KEY, value: JSON.stringify(updated) }],
      relatedDependencyKeys: [LOCATIONS_STORAGE_KEY, LOCAL_STORAGE_KEY],
      operationLabel,
    });
    if (!res.ok) return false;
    setLocalLocations(updated);
    return true;
  };

  const activityChange = (spool:SpoolRecord | null | undefined, weight:number | undefined,
    source:UsageLogEntry['source'], prices?:CostConfigState): ActivityChange | undefined => {
    const entry = spool && weight !== undefined ? createUsageLogEntry({
      spool,previousWeightG:spool.remainingWeightG,newWeightG:weight,source
    }) : null;
    if (!entry && !prices) return;
    if (!profile) throw Error('Shared activity unavailable. Please reconnect.');
    return {entry:entry && {...entry,device:currentDevice},prices,expected:prices ? profile.revision : undefined};
  };
  const saveShared = async (change:ActivityChange) => {
    if (!currentUser || !profile) throw Error('Wait for shared prices and history to reconnect.');
    await saveActivity({db,userId:currentUser.uid,sdk:defaultFirestoreSdkOps},{...change,expected:profile.revision});
  };

  const persistCostConfig = async (
    nextOrUpdater: CostConfigState | ((base: CostConfigState) => CostConfigState),
    operationLabel = 'Update cost configuration'
  ): Promise<boolean> => {
    const sanitizedBase = sanitizeCostConfig(costConfig, activeSpools);
    const nextConfig =
      typeof nextOrUpdater === 'function' ? nextOrUpdater(sanitizedBase) : nextOrUpdater;
    if (currentUser) {
      try { await saveShared({prices:nextConfig}); return true; }
      catch (error) { setBannerNotice(String(error)); return false; }
    }
    const res = commitLocalWritesOrNotify({
      writes: [{ key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(nextConfig) }],
      relatedDependencyKeys: [COST_CONFIG_STORAGE_KEY],
      operationLabel,
    });
    if (!res.ok) return false;
    setCostConfig(nextConfig);
    return true;
  };

  const handleUpdateBrandMaterialDefault = async (
    brand: string,
    material: string,
    newPriceGbp: number
  ) => {
    const ok = await persistCostConfig((base) =>
      setBrandMaterialDefaultPrice(base, brand, material, newPriceGbp)
    );
    if (ok) {
      showBanner(
        `Updated default price for ${brand} · ${material} to ${formatGbp(newPriceGbp)} per roll.`
      );
    }
  };

  const handleUpdateSpoolPriceOverride = async (
    spoolCode: string,
    customPriceGbp: number | null,
    brand?: string,
    material?: string
  ) => {
    const ok = await persistCostConfig((base) =>
      setSpoolPriceOverride(base, spoolCode, customPriceGbp, brand, material)
    );
    if (ok) {
      showBanner(
        customPriceGbp === null
          ? `Reset Spool #${spoolCode} to its Brand + Material default price.`
          : `Set custom purchase price for Spool #${spoolCode} to ${formatGbp(customPriceGbp)}.`
      );
    }
  };

  return {
    commitLocalWritesOrNotify, persistCounterSettings, saveLocalSpools, saveLocalLocations,
    activityChange, saveShared, persistCostConfig, handleUpdateBrandMaterialDefault,
    handleUpdateSpoolPriceOverride
  };
}

export type PersistenceModel = ReturnType<typeof usePersistence>;
