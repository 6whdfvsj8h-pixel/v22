import {
  canAutoSeedCloudFromLocal, commitAtomicLocalMutation, InstallStateMetadata,
  validateCrossTabStoragePayload,
} from '../utils/destructiveGuards';
import {
  AtomicTransactionBudgetExceededError, DuplicateSpoolCodeError, InitialisationIntegrityError,
  initializeCloudAccountAtomically,
} from '../utils/firestoreRestoreBackend';
import { useEffect } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { collection, query, where, onSnapshot, doc } from 'firebase/firestore';
import {
  auth, db, handleFirestoreError, OperationType, purgeExpiredFirebaseAuthTokens,
  clearCachedGoogleAccessToken,
} from '../firebase';
import {
  SpoolRecord, StorageLocationConfig, UsageLogEntry, CostConfigState, P3CSlotMapState,
  SpoolCounterSettings,
} from '../types';
import { normalizeLocationName, deduplicateSpoolsByCode } from '../utils/filamentLogic';
import { DATASET_REGISTRY_COLLECTION, parseAndValidateDatasetRegistryDoc } from '../utils/backupRestoreEngine';
import { P3C_SLOT_MAP_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY } from './storageKeys';
import type { WorkspaceModel } from './useWorkspace';

export function useInventorySync(workspace: WorkspaceModel) {
  const {
    currentDevice, currentUser, setCurrentUser, authReady, setAuthReady, localSpools,
    setLocalSpools, setRawCloudSpools, localLocations, setLocalLocations, setRawCloudLocations,
    setCorruptedKeys, isNewInstallation, setIsNewInstallation, isDemonstrationInventory,
    setIsDemonstrationInventory, setLocalMutationRevision, protectedCorruptedKeySet,
    hasCorruptedLocalStorage, setDedicatedCloudRegistry, initializedCloudAccountUserRef,
    cloudInitSnapshotStatus, setCloudInitSnapshotStatus, cloudDatasetRegistry, setLocalP3CMap,
    setCloudP3CMap, setUsageLog, setCostConfig, localCounterSettings, setLocalCounterSettings,
    setCloudCounterSettings, setGoogleAccessToken, setCloudLoading, setLastSyncTime,
    setBannerNotice, showBanner
  } = workspace;
  // Cross-tab storage listener with strict integrity validation (Amendment #5)
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (!e.key) return;
      const validation = validateCrossTabStoragePayload({
        storageKey: e.key,
        newValue: e.newValue,
        currentSpools: localSpools,
      });

      if (validation.status === 'ignored') return;

      if (validation.status === 'corrupted') {
        setCorruptedKeys((prev) => ({
          ...prev,
          [validation.corruption.storageKey]: validation.corruption,
        }));
        showBanner(
          `Corrupted local storage detected from another browser tab (${validation.corruption.label}). Writes to affected datasets are locked to preserve raw data for recovery.`,
          { durationMs: null }
        );
        return;
      }

      // Valid or cleared key: lift any prior corruption lock on this specific key
      setCorruptedKeys((prev) => {
        if (!(e.key! in prev)) return prev;
        const next = { ...prev };
        delete next[e.key!];
        return next;
      });

      if (validation.status === 'cleared') {
        if (validation.keyName === 'usageLog') {
          setUsageLog([]);
        } else if (validation.keyName === 'spools') {
          setLocalSpools([]);
        }
        setLocalMutationRevision((r) => r + 1);
        return;
      }

      switch (validation.keyName) {
        case 'spools':
          setLocalSpools(validation.parsed as SpoolRecord[]);
          setIsNewInstallation(false);
          setLastSyncTime(
            new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          );
          break;
        case 'locations':
          setLocalLocations(validation.parsed as StorageLocationConfig[]);
          break;
        case 'p3cSlotMap':
          setLocalP3CMap(validation.parsed as P3CSlotMapState);
          break;
        case 'usageLog':
          setUsageLog(validation.parsed as UsageLogEntry[]);
          break;
        case 'costConfig':
          setCostConfig(validation.parsed as CostConfigState);
          break;
        case 'spoolCounter':
          setLocalCounterSettings(validation.parsed as SpoolCounterSettings);
          break;
        case 'installState': {
          const meta = validation.parsed as InstallStateMetadata;
          setIsNewInstallation(false);
          setIsDemonstrationInventory(Boolean(meta.isDemonstrationInventory));
          break;
        }
      }
      setLocalMutationRevision((r) => r + 1);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [localSpools, showBanner]);

  // Auth listener with token validity guard
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        clearCachedGoogleAccessToken();
        setGoogleAccessToken(null);
        setCurrentUser(null);
        setAuthReady(true);
        return;
      }
      try {
        await user.getIdToken(false);
        setCurrentUser(user);
      } catch {
        clearCachedGoogleAccessToken();
        setGoogleAccessToken(null);
        purgeExpiredFirebaseAuthTokens();
        await signOut(auth).catch(() => {});
        setCurrentUser(null);
        setBannerNotice(
          'Your previous Google session expired. Click "Sign In to Sync Across Mac & Windows" to reconnect.'
        );
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  // Real-time Firestore listener for dedicated user-scoped dataset registry when signed in
  useEffect(() => {
    if (!authReady || !currentUser) {
      setDedicatedCloudRegistry(null);
      return;
    }

    const uid = currentUser.uid;
    const regRef = doc(db, DATASET_REGISTRY_COLLECTION, uid);
    const unsub = onSnapshot(
      regRef,
      (snap) => {
        if (!snap.exists()) {
          setDedicatedCloudRegistry(null);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, registry: 'empty' } : prev
          );
          return;
        }
        try {
          const parsed = parseAndValidateDatasetRegistryDoc(snap.data(), uid);
          setDedicatedCloudRegistry(parsed);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, registry: 'populated' } : prev
          );
        } catch (err) {
          console.warn('Dataset registry snapshot validation notice:', err);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, registry: 'populated' } : prev
          );
        }
      },
      (err) => {
        console.warn('Dataset registry sync notice:', err);
      }
    );

    return () => unsub();
  }, [authReady, currentUser]);

  // Real-time Firestore listener for spools when signed in (read-only; initialisation is coordinated atomically below)
  useEffect(() => {
    if (!authReady || !currentUser) {
      setRawCloudSpools([]);
      setCloudInitSnapshotStatus({
        uid: null,
        spools: 'pending',
        locations: 'pending',
        p3c: 'pending',
        counter: 'pending',
        registry: 'pending',
      });
      return;
    }

    const uid = currentUser.uid;
    setCloudLoading(true);
    setCloudInitSnapshotStatus((prev) =>
      prev.uid === uid
        ? { ...prev, spools: 'pending' }
        : {
            uid,
            spools: 'pending',
            locations: 'pending',
            p3c: 'pending',
            counter: 'pending',
            registry: 'pending',
          }
    );
    const spoolsRef = collection(db, 'spools');
    const q = query(spoolsRef, where('userId', '==', uid));

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.empty) {
          setRawCloudSpools([]);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, spools: 'empty' } : prev
          );
        } else {
          const docs: SpoolRecord[] = snapshot.docs.map((d) => {
            const data = d.data();
            const remG = Number(data.remainingWeightG ?? 0);
            const loc = normalizeLocationName(String(data.location ?? 'Long Shelf'));
            return {
              id: d.id,
              userId: data.userId,
              spoolCode: data.spoolCode,
              brand: data.brand,
              material: data.material,
              colorName: data.colorName,
              colorHex: data.colorHex,
              location: loc,
              status: remG <= 0 || data.status === 2 || loc.toLowerCase() === 'finished' ? 2 : 1,
              remainingWeightG: remG,
              initialWeightG: data.initialWeightG,
              emptySpoolWeightG: data.emptySpoolWeightG,
              diameterMm: data.diameterMm,
              nozzleTempC: data.nozzleTempC,
              bedTempC: data.bedTempC,
              notes: data.notes,
              lastModifiedByDevice: data.lastModifiedByDevice,
              lastDriedDate: data.lastDriedDate ?? null,
              enteredDate: data.enteredDate ?? null,
              finishedDate: data.finishedDate ?? null,
              createdAt: data.createdAt,
              updatedAt: data.updatedAt,
            };
          });
          setRawCloudSpools(docs);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, spools: 'populated' } : prev
          );
          setLastSyncTime(
            new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          );
        }
        setCloudLoading(false);
      },
      (error) => {
        setCloudLoading(false);
        const msg = error instanceof Error ? error.message : String(error);
        if (
          msg.includes('token-service-api') ||
          msg.includes('Fetching auth token failed') ||
          msg.includes('the client is offline')
        ) {
          purgeExpiredFirebaseAuthTokens();
          signOut(auth).catch(() => {});
          setCurrentUser(null);
          setBannerNotice(
            'Cloud session token expired. Click "Sign In to Sync Across Mac & Windows" to reconnect.'
          );
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'spools');
      }
    );

    return () => unsub();
  }, [authReady, currentUser]);

  // Real-time Firestore listener for locations when signed in (read-only; initialisation is coordinated atomically below)
  useEffect(() => {
    if (!authReady || !currentUser) {
      setRawCloudLocations([]);
      return;
    }

    const uid = currentUser.uid;
    const locsRef = collection(db, 'locations');
    const q = query(locsRef, where('userId', '==', uid));

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const docs: StorageLocationConfig[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            userId: data.userId,
            name: String(data.name ?? ''),
            category: data.category === 'hardware' ? 'hardware' : 'shelf',
            slotCount: Math.max(0, Number(data.slotCount ?? 0)),
            subtitle: String(data.subtitle ?? ''),
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          };
        });
        setRawCloudLocations(docs);
        const hasRealLocations = docs.some((d) => !d.id.startsWith('sys_dataset_reg_'));
        setCloudInitSnapshotStatus((prev) =>
          prev.uid === uid
            ? { ...prev, locations: hasRealLocations ? 'populated' : 'empty' }
            : prev
        );
      },
      (err) => {
        console.warn('Locations sync notice:', err);
      }
    );

    return () => unsub();
  }, [authReady, currentUser]);

  // Real-time Firestore listener for Bambu H3C & AMS 3H Active Slot Map when signed in (read-only)
  useEffect(() => {
    if (!authReady || !currentUser) {
      setCloudP3CMap(null);
      return;
    }

    const uid = currentUser.uid;
    const p3cDocRef = doc(db, 'p3cSlotMaps', uid);
    const unsub = onSnapshot(
      p3cDocRef,
      (snap) => {
        if (!snap.exists()) {
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, p3c: 'empty' } : prev
          );
        } else {
          const d = snap.data();
          const loaded: P3CSlotMapState = {
            slots: {
              T1: d.slotT1 || null,
              T2: d.slotT2 || null,
              T3: d.slotT3 || null,
              T4: d.slotT4 || null,
              T5: d.slotT5 || null,
              T6: d.slotT6 || null,
              T7: d.slotT7 || null,
              T8: d.slotT8 || null,
              T9: d.slotT9 || null,
            },
            nozzles: {
              T1: d.nozzleT1 || '0.4mm Hardened',
              T2: d.nozzleT2 || '0.4mm Hardened',
              T3: d.nozzleT3 || '0.4mm Hardened',
              T4: d.nozzleT4 || '0.4mm Hardened',
              T5: d.nozzleT5 || '0.4mm Hardened',
              T6: d.nozzleT6 || '0.4mm Hardened',
              T7: d.nozzleT7 || '0.4mm Hardened',
              T8: d.nozzleT8 || '0.4mm (2.85mm)',
              T9: d.nozzleT9 || '0.4mm Hardened',
            },
            unitStatus: d.unitStatus === 'Drying' ? 'Drying' : 'Ready',
          };
          setCloudP3CMap(loaded);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, p3c: 'populated' } : prev
          );
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(loaded) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache cloud H3C slot map',
            });
          }
        }
      },
      (err) => {
        console.warn('P3C slot map sync notice:', err);
      }
    );

    return () => unsub();
  }, [authReady, currentUser, protectedCorruptedKeySet]);

  // Coordinated, single-owner atomic cloud account initialisation (Audit v9 #3 + Priority 2 Amendment #3):
  // Only triggers once spools, locations, p3cSlotMaps, spoolCounters, and datasetRegistries are ALL confirmed empty,
  // AND local storage is non-corrupted, non-demo, non-first-run user data.
  useEffect(() => {
    if (!authReady || !currentUser || !currentUser.emailVerified) return;
    const uid = currentUser.uid;
    if (
      cloudInitSnapshotStatus.uid !== uid ||
      cloudInitSnapshotStatus.spools === 'pending' ||
      cloudInitSnapshotStatus.locations === 'pending' ||
      cloudInitSnapshotStatus.p3c === 'pending' ||
      cloudInitSnapshotStatus.counter === 'pending' ||
      cloudInitSnapshotStatus.registry === 'pending'
    ) {
      return;
    }
    if (initializedCloudAccountUserRef.current === uid) return;

    const seedCheck = canAutoSeedCloudFromLocal({
      hasCorruptedLocalStorage,
      isNewInstallation,
      isDemonstrationInventory,
      localSpoolsCount: localSpools.length,
      localLocationsCount: localLocations.length,
      cloudSpoolsEmpty: cloudInitSnapshotStatus.spools === 'empty',
      cloudLocationsEmpty: cloudInitSnapshotStatus.locations === 'empty',
      cloudP3CEmpty: cloudInitSnapshotStatus.p3c === 'empty',
      cloudCounterExists: cloudInitSnapshotStatus.counter === 'populated',
      cloudRegistryExists:
        cloudInitSnapshotStatus.registry === 'populated' || Boolean(cloudDatasetRegistry),
    });
    if (!seedCheck.allowed) {
      return;
    }

    initializedCloudAccountUserRef.current = uid;
    let cancelled = false;

    const runAtomicInitialisation = async () => {
      const uniqueStarterSpools = deduplicateSpoolsByCode(localSpools);
      try {
        // Ensure starter locations cover every referenced shelf/hardware unit in this workstation's starter set
        const starterLocations: StorageLocationConfig[] = [...localLocations];
        const definedNames = new Set(starterLocations.map((l) => l.name.trim().toLowerCase()));
        for (const sp of uniqueStarterSpools) {
          const normLoc = normalizeLocationName(sp.location).trim();
          const lowerLoc = normLoc.toLowerCase();
          if (!normLoc || lowerLoc === 'finished' || /^tool\s+[1-9]$/.test(lowerLoc)) continue;
          const dashIdx = normLoc.indexOf(' - ');
          const baseName = dashIdx > 0 ? normLoc.slice(0, dashIdx).trim() : normLoc;
          if (!definedNames.has(baseName.toLowerCase())) {
            definedNames.add(baseName.toLowerCase());
            const isSlotHardware = dashIdx > 0 || /^ams/i.test(baseName);
            starterLocations.push({
              id: `loc_init_${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
              name: baseName,
              category: isSlotHardware ? 'hardware' : 'shelf',
              slotCount: isSlotHardware ? (/ht$/i.test(baseName) ? 1 : 4) : 0,
              subtitle: isSlotHardware ? 'Active filament hardware unit' : 'Storage shelf',
            });
          }
        }

        await initializeCloudAccountAtomically({
          db,
          userId: uid,
          workstationId: currentDevice,
          spools: uniqueStarterSpools,
          locations: starterLocations,
          spoolCounter: localCounterSettings,
        });
      } catch (err) {
        if (!cancelled) {
          if (err instanceof AtomicTransactionBudgetExceededError) {
            setBannerNotice(
              `Initial cloud sync aborted without truncating or writing partial inventory: ${uniqueStarterSpools.length} local spools exceed the single-transaction limit (${err.maxWrites} writes). Cloud inventory was left unchanged.`
            );
          } else if (
            err instanceof InitialisationIntegrityError ||
            err instanceof DuplicateSpoolCodeError
          ) {
            setBannerNotice(err.message);
          } else {
            initializedCloudAccountUserRef.current = null;
          }
          console.error('Atomic cloud account initialisation skipped:', err);
        }
      }
    };

    runAtomicInitialisation();
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    currentUser,
    cloudInitSnapshotStatus,
    cloudDatasetRegistry,
    hasCorruptedLocalStorage,
    isNewInstallation,
    isDemonstrationInventory,
    currentDevice,
    localSpools,
    localLocations,
    localCounterSettings,
  ]);

  // Real-time Firestore listener for monotonic spool counter & linked Google Sheet archive settings
  useEffect(() => {
    if (!authReady || !currentUser) {
      setCloudCounterSettings(null);
      return;
    }

    const uid = currentUser.uid;
    const counterDocRef = doc(db, 'spoolCounters', uid);
    const unsub = onSnapshot(
      counterDocRef,
      (snap) => {
        if (!snap.exists()) {
          setCloudCounterSettings(null);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, counter: 'empty' } : prev
          );
        } else {
          const d = snap.data();
          const loaded: SpoolCounterSettings = {
            highestSpoolNumber: Math.max(0, Math.floor(Number(d.highestSpoolNumber ?? 0) || 0)),
            archiveSheetId: typeof d.archiveSheetId === 'string' ? d.archiveSheetId : '',
            archiveSheetName: typeof d.archiveSheetName === 'string' ? d.archiveSheetName : '',
            archiveSheetTab: typeof d.archiveSheetTab === 'string' ? d.archiveSheetTab : '',
          };
          setCloudCounterSettings(loaded);
          setCloudInitSnapshotStatus((prev) =>
            prev.uid === uid ? { ...prev, counter: 'populated' } : prev
          );
          setLocalCounterSettings((prev) => {
            const merged: SpoolCounterSettings = {
              highestSpoolNumber: Math.max(prev.highestSpoolNumber, loaded.highestSpoolNumber),
              archiveSheetId: loaded.archiveSheetId || prev.archiveSheetId,
              archiveSheetName: loaded.archiveSheetName || prev.archiveSheetName,
              archiveSheetTab: loaded.archiveSheetTab || prev.archiveSheetTab,
            };
            if (!protectedCorruptedKeySet.has(SPOOL_COUNTER_STORAGE_KEY)) {
              commitAtomicLocalMutation({
                storage: typeof localStorage !== 'undefined' ? localStorage : null,
                writes: [{ key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(merged) }],
                protectedCorruptedKeys: protectedCorruptedKeySet,
                operationLabel: 'Cache cloud spool counter',
              });
            }
            return merged;
          });
        }
      },
      (err) => {
        console.warn('Spool counter sync notice:', err);
      }
    );

    return () => unsub();
  }, [authReady, currentUser, protectedCorruptedKeySet]);
}
