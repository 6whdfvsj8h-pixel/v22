import {
  downloadCorruptedDataForensicFile, getAllLocalStorageDependencyKeys, INSTALL_STATE_STORAGE_KEY,
  InstallStateMetadata,
} from '../utils/destructiveGuards';
import { SpoolRecord, SpoolCounterSettings } from '../types';
import {
  getHighestSpoolNumber, DEFAULT_STORAGE_LOCATIONS, createDefaultCostConfig,
  buildDefaultP3CSlotMap,
} from '../utils/filamentLogic';
import { generate100PrinterRoomSpools } from '../utils/sampleSpools';
import {
  LOCAL_STORAGE_KEY, LOCATIONS_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY, COST_CONFIG_STORAGE_KEY,
  SPOOL_COUNTER_STORAGE_KEY,
} from './storageKeys';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';

export function useInstallation(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel
) {
  const {
    currentDevice, setLocalSpools, setLocalLocations, corruptedKeys, setIsNewInstallation,
    setIsDemonstrationInventory, setRawCorruptedExported, setLocalP3CMap, setCostConfig,
    setLocalCounterSettings, showBanner
  } = workspace;
  const { commitLocalWritesOrNotify } = persistence;
  const { openPendingConfirm } = review;
  // First-Run Onboarding Choice Handlers (Requirement #6 & Amendment #3)
  const handleChooseStartEmpty = () => {
    const emptySpools: SpoolRecord[] = [];
    const defaultLocs = DEFAULT_STORAGE_LOCATIONS;
    const defaultP3C = buildDefaultP3CSlotMap(emptySpools);
    const defaultCost = createDefaultCostConfig(emptySpools);
    const defaultCounter: SpoolCounterSettings = {
      highestSpoolNumber: 0,
      archiveSheetId: '',
      archiveSheetName: '',
      archiveSheetTab: '',
    };
    const installMeta: InstallStateMetadata = {
      mode: 'empty',
      initializedAt: new Date().toISOString(),
      isDemonstrationInventory: false,
    };

    const res = commitLocalWritesOrNotify({
      writes: [
        { key: LOCAL_STORAGE_KEY, value: JSON.stringify(emptySpools) },
        { key: LOCATIONS_STORAGE_KEY, value: JSON.stringify(defaultLocs) },
        { key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(defaultP3C) },
        { key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(defaultCost) },
        { key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(defaultCounter) },
        { key: INSTALL_STATE_STORAGE_KEY, value: JSON.stringify(installMeta) },
      ],
      relatedDependencyKeys: getAllLocalStorageDependencyKeys(),
      operationLabel: 'Initialise empty SpoolVault inventory',
    });
    if (!res.ok) return;

    setLocalSpools(emptySpools);
    setLocalLocations(defaultLocs);
    setLocalP3CMap(defaultP3C);
    setCostConfig(defaultCost);
    setLocalCounterSettings(defaultCounter);
    setIsNewInstallation(false);
    setIsDemonstrationInventory(false);
    showBanner('Started with an empty SpoolVault inventory. Add your first spool or import a CSV whenever ready.');
  };

  const handleChooseLoadDemoInventory = () => {
    const preset100 = generate100PrinterRoomSpools(currentDevice);
    const nowIso = new Date().toISOString();
    const demoRecords: SpoolRecord[] = preset100.map((s, idx) => ({
      ...s,
      id: `spool-${String(idx + 1).padStart(3, '0')}`,
      userId: 'local-workstation',
      createdAt: nowIso,
      updatedAt: nowIso,
    }));
    const defaultLocs = DEFAULT_STORAGE_LOCATIONS;
    const defaultP3C = buildDefaultP3CSlotMap(demoRecords);
    const defaultCost = createDefaultCostConfig(demoRecords);
    const defaultCounter: SpoolCounterSettings = {
      highestSpoolNumber: getHighestSpoolNumber(demoRecords, 0),
      archiveSheetId: '',
      archiveSheetName: '',
      archiveSheetTab: '',
    };
    const installMeta: InstallStateMetadata = {
      mode: 'demo',
      initializedAt: nowIso,
      isDemonstrationInventory: true,
    };

    const res = commitLocalWritesOrNotify({
      writes: [
        { key: LOCAL_STORAGE_KEY, value: JSON.stringify(demoRecords) },
        { key: LOCATIONS_STORAGE_KEY, value: JSON.stringify(defaultLocs) },
        { key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(defaultP3C) },
        { key: COST_CONFIG_STORAGE_KEY, value: JSON.stringify(defaultCost) },
        { key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(defaultCounter) },
        { key: INSTALL_STATE_STORAGE_KEY, value: JSON.stringify(installMeta) },
      ],
      relatedDependencyKeys: getAllLocalStorageDependencyKeys(),
      operationLabel: 'Load 100-roll demonstration inventory',
    });
    if (!res.ok) return;

    setLocalSpools(demoRecords);
    setLocalLocations(defaultLocs);
    setLocalP3CMap(defaultP3C);
    setCostConfig(defaultCost);
    setLocalCounterSettings(defaultCounter);
    setIsNewInstallation(false);
    setIsDemonstrationInventory(true);
    showBanner(
      'Loaded 100-roll demonstration inventory locally. This demo set is isolated and will never auto-seed cloud storage.',
      { durationMs: 6000 }
    );
  };

  // Corrupted Local Storage Forensic Export & Guided Reset (Amendment #5)
  const handleDownloadCorruptedRawData = () => {
    const filename = downloadCorruptedDataForensicFile(corruptedKeys);
    setRawCorruptedExported(true);
    showBanner(`Downloaded unmodified corrupted raw storage payloads to ${filename}.`, {
      durationMs: 6000,
    });
  };

  const requestResetCorruptedStorage = () => {
    const keyList = Object.keys(corruptedKeys);
    if (keyList.length === 0) return;
    openPendingConfirm({
      kind: 'reset_corrupted_storage',
      corruptedKeyList: keyList,
    });
  };

  return {
    handleChooseStartEmpty, handleChooseLoadDemoInventory, handleDownloadCorruptedRawData,
    requestResetCorruptedStorage
  };
}

export type InstallationModel = ReturnType<typeof useInstallation>;
