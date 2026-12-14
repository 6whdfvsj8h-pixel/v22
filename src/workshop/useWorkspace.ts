import { type ArchiveChange } from '../utils/spoolArchive';
import {
  loadLocalStorageStateWithIntegrity, LocalStorageLoadReport, StorageKeyCorruption,
} from '../utils/destructiveGuards';
import {
  ACTIVITY, emptyActivity, readActivity, type Activity, type ActivityChange, type Adjustment,
} from '../utils/workshopSync';
import {
  commitCloudMutationWithRevision, createFirebaseFirestoreBackend, DuplicateSpoolCodeError,
  RevisionedCloudWriteOp, StaleDatasetSessionError,
} from '../utils/firestoreRestoreBackend';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { User } from 'firebase/auth';
import { onSnapshot, doc } from 'firebase/firestore';
import { db, getCachedGoogleAccessToken } from '../firebase';
import {
  SpoolRecord, WorkstationProfile, StorageLocationConfig, UsageLogEntry, CostConfigState,
  P3CSlotMapState, SpoolCounterSettings,
} from '../types';
import {
  getNextSpoolNumber, getHighestSpoolNumber, buildLocationPresetsFromConfig, sanitizeCostConfig,
  sanitizeP3CSlotMap, deduplicateSpoolsByCode,
} from '../utils/filamentLogic';
import { getFinishedSpools } from '../utils/finishedArchive';
import { readRestoreJournal } from '../utils/backupRestore';
import {
  CLOUD_RESTORE_EMULATOR_VERIFIED, CLOUD_SAFETY_LOCK_MESSAGE, DatasetRegistryState,
  extractDatasetRegistryFromLocations, filterActiveCloudLocations, filterActiveCloudSpools,
  getDatasetRegistryDocId, recoverInterruptedCloudRestoration, recoverInterruptedLocalRestoration,
} from '../utils/backupRestoreEngine';
import { DEVICE_STORAGE_KEY } from './storageKeys';

const blankActivity = emptyActivity();
type ActiveTab = 'dashboard' | 'catalog' | 'usage' | 'costs' | 'locations' | 'csv' | 'sync' | 'blending';
function detectDefaultWorkstation(): WorkstationProfile {
  try {
    const saved = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (saved === 'Mac Mini M4 (Desktop)' || saved === 'Windows Laptop (Printer Room)') {
      return saved;
    }
  } catch {
    // Ignore storage read error
  }
  if (typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent)) {
    return 'Windows Laptop (Printer Room)';
  }
  return 'Mac Mini M4 (Desktop)';
}

export function useWorkspace() {

  const initialBootRef = useRef<{
    device: WorkstationProfile;
    report: LocalStorageLoadReport;
  } | null>(null);
  if (!initialBootRef.current) {
    const device = detectDefaultWorkstation();
    initialBootRef.current = {
      device,
      report: loadLocalStorageStateWithIntegrity(
        typeof localStorage !== 'undefined' ? localStorage : null
      ),
    };
  }

  const [currentDevice, setCurrentDevice] = useState<WorkstationProfile>(
    () => initialBootRef.current!.device
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');

  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);

  const [localSpools, setLocalSpools] = useState<SpoolRecord[]>(
    () => initialBootRef.current!.report.spools
  );
  const [rawCloudSpools, setRawCloudSpools] = useState<SpoolRecord[]>([]);
  const [localLocations, setLocalLocations] = useState<StorageLocationConfig[]>(
    () => initialBootRef.current!.report.locations
  );
  const [rawCloudLocations, setRawCloudLocations] = useState<StorageLocationConfig[]>([]);

  // Priority 2: Storage Integrity, First-Run Onboarding, Demonstration Isolation & Local Revision
  const [corruptedKeys, setCorruptedKeys] = useState<Record<string, StorageKeyCorruption>>(
    () => initialBootRef.current!.report.corruptedKeys
  );
  const [isNewInstallation, setIsNewInstallation] = useState<boolean>(
    () => initialBootRef.current!.report.isNewInstallation
  );
  const [isDemonstrationInventory, setIsDemonstrationInventory] = useState<boolean>(
    () => initialBootRef.current!.report.isDemonstrationInventory
  );
  const [localMutationRevision, setLocalMutationRevision] = useState<number>(1);
  const [rawCorruptedExported, setRawCorruptedExported] = useState<boolean>(false);

  const protectedCorruptedKeySet = useMemo(
    () => new Set<string>(Object.keys(corruptedKeys)),
    [corruptedKeys]
  );
  const hasCorruptedLocalStorage = protectedCorruptedKeySet.size > 0;

  const [dedicatedCloudRegistry, setDedicatedCloudRegistry] = useState<DatasetRegistryState | null>(
    null
  );
  const initializedCloudAccountUserRef = useRef<string | null>(null);
  const [cloudInitSnapshotStatus, setCloudInitSnapshotStatus] = useState<{
    uid: string | null;
    spools: 'pending' | 'empty' | 'populated';
    locations: 'pending' | 'empty' | 'populated';
    p3c: 'pending' | 'empty' | 'populated';
    counter: 'pending' | 'empty' | 'populated';
    registry: 'pending' | 'empty' | 'populated';
  }>({
    uid: null,
    spools: 'pending',
    locations: 'pending',
    p3c: 'pending',
    counter: 'pending',
    registry: 'pending',
  });

  const cloudDatasetRegistry = useMemo<DatasetRegistryState | null>(() => {
    if (!currentUser) return null;
    if (dedicatedCloudRegistry) return dedicatedCloudRegistry;
    return extractDatasetRegistryFromLocations(
      rawCloudLocations,
      getDatasetRegistryDocId(currentUser.uid)
    );
  }, [dedicatedCloudRegistry, rawCloudLocations, currentUser]);

  const activeCloudSessionId = cloudDatasetRegistry?.activeSessionId || null;

  const commitRevisionedCloudOps = useCallback(
    async (ops: RevisionedCloudWriteOp[], expectedRevision?: number, activity?: ActivityChange, adjustment?: Adjustment, archive?:ArchiveChange) => {
      if (!currentUser || (!ops.length && !archive)) return;
      try {
        await commitCloudMutationWithRevision({
          db,
          userId: currentUser.uid,
          ops,
          expectedRevision, activity, adjustment, archive,
          authorizedRetiredSpoolRecovery: archive && 'remove' in archive && archive.action==='restore'
            ? {spoolId:archive.remove.spool.id,spoolCode:archive.remove.spool.spoolCode,reason:'Confirmed recovery from archive'}
            : undefined,
          expectedSpools: adjustment ? undefined : rawCloudSpools,
          expectedActiveSessionId: activeCloudSessionId ?? '',
        });
      } catch (err) {
        if (err instanceof StaleDatasetSessionError) {
          setBannerNotice(
            'Dataset changed on another workstation while saving. Your edit was safely aborted without overwriting superseded data — please verify the refreshed inventory and retry.'
          );
        } else if (err instanceof DuplicateSpoolCodeError) {
          setBannerNotice(
            `Duplicate spool code blocked: ${err.message}`
          );
        }
        throw err;
      }
    },
    [currentUser, activeCloudSessionId, rawCloudSpools]
  );

  const cloudSpools = useMemo(
    () => deduplicateSpoolsByCode(filterActiveCloudSpools(rawCloudSpools, activeCloudSessionId)),
    [rawCloudSpools, activeCloudSessionId]
  );

  const cloudLocations = useMemo(
    () =>
      filterActiveCloudLocations(
        rawCloudLocations,
        activeCloudSessionId,
        currentUser ? getDatasetRegistryDocId(currentUser.uid) : undefined
      ),
    [rawCloudLocations, activeCloudSessionId, currentUser]
  );

  const [localP3CMap, setLocalP3CMap] = useState<P3CSlotMapState>(
    () => initialBootRef.current!.report.p3cSlotMap
  );
  const [cloudP3CMap, setCloudP3CMap] = useState<P3CSlotMapState | null>(null);
  const [localUsageLog, setUsageLog] = useState<UsageLogEntry[]>(
    () => initialBootRef.current!.report.usageLog
  );
  const [localCostConfig, setCostConfig] = useState<CostConfigState>(
    () => initialBootRef.current!.report.costConfig
  );
  const [shared,setShared] = useState<{uid:string; value:Activity} | null>(null);
  const [activityError,setActivityError] = useState(false);
  const profile = currentUser && shared?.uid === currentUser.uid ? shared.value : null;
  const usageLog = currentUser ? (profile ?? blankActivity).entries : localUsageLog;
  const costConfig = currentUser ? (profile ?? blankActivity).prices : localCostConfig;
  useEffect(()=>{
    setShared(null);
    setActivityError(false);
    if (!currentUser) return;
    const uid = currentUser.uid;
    let disposed = false;
    const failed = () => {
      if (!disposed) { setShared(null); setActivityError(true); }
    };
    const stop = onSnapshot(doc(db,ACTIVITY,uid),{includeMetadataChanges:true},snapshot=>{
      if (disposed || snapshot.metadata.hasPendingWrites) return;
      if (snapshot.metadata.fromCache) { failed(); return; }
      try {
        const value = readActivity(snapshot.exists()?snapshot.data():undefined,uid);
        setShared({uid,value});
        setActivityError(false);
      } catch { failed(); }
    },failed);
    return ()=>{disposed=true;stop();};
  },[currentUser]);

  const [localCounterSettings, setLocalCounterSettings] = useState<SpoolCounterSettings>(
    () => initialBootRef.current!.report.spoolCounter
  );
  const [cloudCounterSettings, setCloudCounterSettings] = useState<SpoolCounterSettings | null>(null);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(() =>
    getCachedGoogleAccessToken()
  );
  const [cloudLoading, setCloudLoading] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  // Modals & Banner Notifications
  const [isSpoolModalOpen, setIsSpoolModalOpen] = useState<boolean>(false);
  const [editingSpool, setEditingSpool] = useState<SpoolRecord | null>(null);
  const [scaleModalSpool, setScaleModalSpool] = useState<SpoolRecord | null>(null);
  const [archiveModalSpools, setArchiveModalSpools] = useState<SpoolRecord[] | null>(null);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState<boolean>(false);
  const [backupModalInitialTab, setBackupModalInitialTab] = useState<'export' | 'restore' | 'checkpoints'>('export');
  const [hasUnresolvedRecoveryJournal, setHasUnresolvedRecoveryJournal] = useState<boolean>(
    () => Boolean(readRestoreJournal())
  );
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [bannerLink, setBannerLink] = useState<{ label: string; url: string } | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  const showBanner = useCallback(
    (
      message: string,
      options?: {
        durationMs?: number | null;
        link?: { label: string; url: string } | null;
      }
    ) => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
      setBannerNotice(message);
      setBannerLink(options?.link ?? null);
      const durationMs = options?.durationMs === undefined ? 3500 : options.durationMs;
      if (durationMs !== null && durationMs > 0) {
        bannerTimerRef.current = window.setTimeout(() => {
          setBannerNotice(null);
          setBannerLink(null);
          bannerTimerRef.current = null;
        }, durationMs);
      }
    },
    []
  );

  const reloadAllLocalState = useCallback(() => {
    const fresh = loadLocalStorageStateWithIntegrity(
      typeof localStorage !== 'undefined' ? localStorage : null
    );
    setLocalSpools(fresh.spools);
    setLocalLocations(fresh.locations);
    setLocalP3CMap(fresh.p3cSlotMap);
    setUsageLog(fresh.usageLog);
    setCostConfig(fresh.costConfig);
    setLocalCounterSettings(fresh.spoolCounter);
    setCorruptedKeys(fresh.corruptedKeys);
    setIsNewInstallation(fresh.isNewInstallation);
    setIsDemonstrationInventory(fresh.isDemonstrationInventory);
    setLocalMutationRevision((r) => r + 1);
  }, []);

  // Genuine crash recovery on startup & auth readiness (preserves journal until verified completion)
  useEffect(() => {
    let cancelled = false;

    const runPendingRecovery = async () => {
      const journal = readRestoreJournal();
      if (!journal || journal.status === 'completed') {
        if (!cancelled) setHasUnresolvedRecoveryJournal(false);
        return;
      }

      if (!cancelled) setHasUnresolvedRecoveryJournal(true);

      if (journal.target === 'local') {
        const res = await recoverInterruptedLocalRestoration(journal, { currentDevice });
        if (cancelled) return;
        if (res.recovered) {
          reloadAllLocalState();
          setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
          showBanner(res.message, { durationMs: 8000 });
        } else {
          // Journal intentionally preserved; surface persistent notice for manual checkpoint recovery
          setHasUnresolvedRecoveryJournal(true);
          showBanner(res.message, { durationMs: null });
        }
        return;
      }

      if (journal.target === 'cloud') {
        if (!CLOUD_RESTORE_EMULATOR_VERIFIED) {
          // Audit v5 #3: Enforce cloud safety lock on startup recovery too.
          // Preserve pending recovery journal untouched and perform zero Firestore mutations.
          setHasUnresolvedRecoveryJournal(true);
          showBanner(
            `Pending cloud recovery journal preserved. ${CLOUD_SAFETY_LOCK_MESSAGE}`,
            { durationMs: null }
          );
          return;
        }
        if (!authReady) return;
        if (!currentUser) {
          showBanner(
            'An interrupted cloud restoration journal is pending recovery. Sign in with the matching account to complete recovery.',
            { durationMs: null }
          );
          return;
        }
        const backend = createFirebaseFirestoreBackend(db);
        const res = await recoverInterruptedCloudRestoration(journal, backend, currentUser.uid, {
          currentDevice,
        });
        if (cancelled) return;
        setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
        if (res.recovered) {
          showBanner(res.message, { durationMs: 8000 });
        } else {
          showBanner(res.message, { durationMs: null });
        }
      }
    };

    runPendingRecovery();

    return () => {
      cancelled = true;
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, [authReady, currentUser, reloadAllLocalState, showBanner]);

  const activeSpools = currentUser ? cloudSpools : localSpools;
  const activeLocations =
    currentUser && cloudLocations.length > 0 ? cloudLocations : localLocations;
  const activeP3CMap = useMemo(
    () => sanitizeP3CSlotMap(currentUser && cloudP3CMap ? cloudP3CMap : localP3CMap, activeSpools),
    [currentUser, cloudP3CMap, localP3CMap, activeSpools]
  );

  const activeCostConfig = useMemo(
    () => sanitizeCostConfig(costConfig, activeSpools),
    [costConfig, activeSpools]
  );

  const activeCounterSettings = useMemo<SpoolCounterSettings>(() => {
    const base = currentUser && cloudCounterSettings ? cloudCounterSettings : localCounterSettings;
    const mergedHighest = Math.max(
      localCounterSettings.highestSpoolNumber,
      cloudCounterSettings?.highestSpoolNumber ?? 0,
      getHighestSpoolNumber(activeSpools, 0)
    );
    return {
      highestSpoolNumber: mergedHighest,
      archiveSheetId: base.archiveSheetId || localCounterSettings.archiveSheetId || '',
      archiveSheetName: base.archiveSheetName || localCounterSettings.archiveSheetName || '',
      archiveSheetTab: base.archiveSheetTab || localCounterSettings.archiveSheetTab || '',
    };
  }, [currentUser, cloudCounterSettings, localCounterSettings, activeSpools]);

  const finishedSpools = useMemo(() => getFinishedSpools(activeSpools), [activeSpools]);

  const nextAvailableSpoolNumber = useMemo(
    () => getNextSpoolNumber(activeSpools, activeCounterSettings.highestSpoolNumber),
    [activeSpools, activeCounterSettings.highestSpoolNumber]
  );

  const dynamicLocationPresets = useMemo(
    () => buildLocationPresetsFromConfig(activeLocations),
    [activeLocations]
  );

  const currentDatasetRevision = currentUser
    ? cloudDatasetRegistry?.revision ?? 0
    : localMutationRevision;

  const formVersion = JSON.stringify([currentUser?.uid,activeCloudSessionId,currentDatasetRevision,profile?.revision]);
  const openedAt = useRef('');
  const openSpoolForm = () => { openedAt.current=formVersion; setIsSpoolModalOpen(true); };
  const openScale = (s:SpoolRecord) => { openedAt.current=formVersion; setScaleModalSpool(s); };
  const ensureFreshForm = () => {
    if (openedAt.current !== formVersion)
      throw Error('Inventory or prices changed. Close and reopen this form before saving.');
  };
  // Persist workstation profile
  const handleSwitchDevice = (device: WorkstationProfile) => {
    setCurrentDevice(device);
    try {
      localStorage.setItem(DEVICE_STORAGE_KEY, device);
    } catch {
      // Ignore storage error for workstation preference
    }
    showBanner(`Switched active workstation profile to ${device}`);
  };

  return {
    currentDevice, activeTab, setActiveTab, currentUser, setCurrentUser, authReady, setAuthReady,
    localSpools, setLocalSpools, setRawCloudSpools, localLocations, setLocalLocations,
    setRawCloudLocations, corruptedKeys, setCorruptedKeys, isNewInstallation, setIsNewInstallation,
    isDemonstrationInventory, setIsDemonstrationInventory, localMutationRevision,
    setLocalMutationRevision, rawCorruptedExported, setRawCorruptedExported,
    protectedCorruptedKeySet, hasCorruptedLocalStorage, setDedicatedCloudRegistry,
    initializedCloudAccountUserRef, cloudInitSnapshotStatus, setCloudInitSnapshotStatus,
    cloudDatasetRegistry, activeCloudSessionId, commitRevisionedCloudOps, cloudSpools,
    cloudLocations, setLocalP3CMap, setCloudP3CMap, localUsageLog, setUsageLog, localCostConfig,
    setCostConfig, activityError, profile, usageLog, costConfig, localCounterSettings,
    setLocalCounterSettings, cloudCounterSettings, setCloudCounterSettings, googleAccessToken,
    setGoogleAccessToken, cloudLoading, setCloudLoading, lastSyncTime, setLastSyncTime,
    isSpoolModalOpen, setIsSpoolModalOpen, editingSpool, setEditingSpool, scaleModalSpool,
    setScaleModalSpool, archiveModalSpools, setArchiveModalSpools, isBackupModalOpen,
    setIsBackupModalOpen, backupModalInitialTab, setBackupModalInitialTab,
    hasUnresolvedRecoveryJournal, setHasUnresolvedRecoveryJournal, bannerNotice, setBannerNotice,
    bannerLink, setBannerLink, showBanner, reloadAllLocalState, activeSpools, activeLocations,
    activeP3CMap, activeCostConfig, activeCounterSettings, finishedSpools, nextAvailableSpoolNumber,
    dynamicLocationPresets, currentDatasetRevision, openSpoolForm, openScale, ensureFreshForm,
    handleSwitchDevice
  };
}

export type WorkspaceModel = ReturnType<typeof useWorkspace>;
