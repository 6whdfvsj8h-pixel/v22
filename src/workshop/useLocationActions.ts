import { commitAtomicLocalMutation, evaluateLocationDeletion } from '../utils/destructiveGuards';
import { RevisionedCloudWriteOp } from '../utils/firestoreRestoreBackend';
import { serverTimestamp } from 'firebase/firestore';
import { handleFirestoreError, OperationType } from '../firebase';
import { StorageLocationConfig, P3CSlotMapState } from '../types';
import { P3C_TOOL_IDS, getLoadedP3CToolForSpool } from '../utils/filamentLogic';
import { makeActiveLocationDocId } from '../utils/backupRestoreEngine';
import { LOCAL_STORAGE_KEY, LOCATIONS_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY } from './storageKeys';
import { buildP3CSlotMapDoc } from './slotMapDocument';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';

export function useLocationActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel
) {
  const {
    currentDevice, currentUser, localSpools, setLocalSpools, localLocations, setLocalLocations,
    protectedCorruptedKeySet, activeCloudSessionId, commitRevisionedCloudOps, cloudSpools,
    setLocalP3CMap, setCloudP3CMap, showBanner, activeSpools, activeLocations, activeP3CMap,
    currentDatasetRevision
  } = workspace;
  const { commitLocalWritesOrNotify, saveLocalLocations } = persistence;
  const { openPendingConfirm } = review;
  // Location Management Handlers (Add / Amend / Delete)
  const handleAddLocation = async (input: Omit<StorageLocationConfig, 'id'>) => {
    if (currentUser) {
      const uidPrefix = currentUser.uid.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '');
      const docId = makeActiveLocationDocId(activeCloudSessionId, uidPrefix, Date.now().toString(36));
      try {
        await commitRevisionedCloudOps([
          {
            type: 'set',
            collection: 'locations',
            id: docId,
            data: {
              userId: currentUser.uid,
              name: input.name,
              category: input.category,
              slotCount: input.slotCount,
              subtitle: input.subtitle,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
          },
        ]);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `locations/${docId}`);
      }
    } else {
      const newLoc: StorageLocationConfig = {
        id: `loc-${Date.now()}`,
        name: input.name,
        category: input.category,
        slotCount: input.slotCount,
        subtitle: input.subtitle,
      };
      saveLocalLocations([...localLocations, newLoc]);
    }
    showBanner(`Added printer room location "${input.name}".`);
  };

  const handleAmendLocation = async (
    existing: StorageLocationConfig,
    updated: Omit<StorageLocationConfig, 'id'>
  ) => {
    const oldName = existing.name;
    const newName = updated.name;
    const oldPrefix = `${oldName} - Slot `;

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        const isTemporaryImported = existing.id.startsWith('imported-');
        const uidPrefix = currentUser.uid.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '');
        const locDocId = isTemporaryImported
          ? makeActiveLocationDocId(activeCloudSessionId, uidPrefix, Date.now().toString(36))
          : existing.id;

        if (isTemporaryImported) {
          ops.push({
            type: 'set',
            collection: 'locations',
            id: locDocId,
            data: {
              userId: currentUser.uid,
              name: updated.name,
              category: updated.category,
              slotCount: updated.slotCount,
              subtitle: updated.subtitle,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
          });
        } else {
          ops.push({
            type: 'update',
            collection: 'locations',
            id: locDocId,
            data: {
              name: updated.name,
              category: updated.category,
              slotCount: updated.slotCount,
              subtitle: updated.subtitle,
              updatedAt: serverTimestamp(),
            },
          });
        }

        // Update any spools currently assigned to the old location name
        if (oldName !== newName) {
          cloudSpools.forEach((s) => {
            if (s.location === oldName) {
              ops.push({
                type: 'update',
                collection: 'spools',
                id: s.id,
                data: {
                  location: newName,
                  lastModifiedByDevice: currentDevice,
                  updatedAt: serverTimestamp(),
                },
              });
            } else if (s.location.startsWith(oldPrefix)) {
              const slotSuffix = s.location.slice(oldName.length);
              ops.push({
                type: 'update',
                collection: 'spools',
                id: s.id,
                data: {
                  location: `${newName}${slotSuffix}`,
                  lastModifiedByDevice: currentDevice,
                  updatedAt: serverTimestamp(),
                },
              });
            }
          });
        }

        await commitRevisionedCloudOps(ops);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `locations/${existing.id}`);
      }
    } else {
      const isTemporaryImported = existing.id.startsWith('imported-');
      const nextLocs = isTemporaryImported
        ? [...localLocations, { ...updated, id: `loc-${Date.now()}` }]
        : localLocations.map((l) => (l.id === existing.id ? { ...l, ...updated } : l));

      if (oldName !== newName) {
        const nowIso = new Date().toISOString();
        const nextSpools = localSpools.map((s) => {
          if (s.location === oldName) {
            return { ...s, location: newName, lastModifiedByDevice: currentDevice, updatedAt: nowIso };
          }
          if (s.location.startsWith(oldPrefix)) {
            const slotSuffix = s.location.slice(oldName.length);
            return {
              ...s,
              location: `${newName}${slotSuffix}`,
              lastModifiedByDevice: currentDevice,
              updatedAt: nowIso,
            };
          }
          return s;
        });
        const res = commitLocalWritesOrNotify({
          writes: [
            { key: LOCATIONS_STORAGE_KEY, value: JSON.stringify(nextLocs) },
            { key: LOCAL_STORAGE_KEY, value: JSON.stringify(nextSpools) },
          ],
          relatedDependencyKeys: [LOCATIONS_STORAGE_KEY, LOCAL_STORAGE_KEY],
          operationLabel: `Rename location "${oldName}"`,
        });
        if (!res.ok) return;
        setLocalLocations(nextLocs);
        setLocalSpools(nextSpools);
      } else {
        if (!saveLocalLocations(nextLocs, `Amend location "${oldName}"`)) return;
      }
    }
    showBanner(`Amended location "${oldName}" to "${newName}".`);
  };

  // Choice 3: Safe deletion workflow for BOTH empty and occupied storage locations
  const requestDeleteLocation = (locationToDelete: StorageLocationConfig) => {
    const evalResult = evaluateLocationDeletion({
      targetLocation: locationToDelete,
      locations: activeLocations,
      spools: activeSpools,
      p3cSlotMap: activeP3CMap,
    });
    const defaultDest = evalResult.validDestinations[0]?.name ?? '';
    openPendingConfirm({
      kind: 'delete_location',
      location: locationToDelete,
      selectedDestination: defaultDest,
      snapshot: {
        kind: 'delete_location',
        capturedRevision: currentDatasetRevision,
        locationId: locationToDelete.id,
        locationName: locationToDelete.name,
        fallbackLocationName: defaultDest,
        affectedSpools: evalResult.affectedSpools.map((s) => ({
          id: s.id,
          spoolCode: s.spoolCode,
          location: s.location,
          loadedP3CTool: getLoadedP3CToolForSpool(activeP3CMap.slots, s.id),
        })),
      },
    });
  };

  const commitDeleteLocation = async (
    locationToDelete: StorageLocationConfig,
    fallbackLocationName: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const evalResult = evaluateLocationDeletion({
      targetLocation: locationToDelete,
      locations: activeLocations,
      spools: activeSpools,
      p3cSlotMap: activeP3CMap,
      proposedFallbackLocationName: fallbackLocationName,
    });
    if (!evalResult.canDelete) {
      return {
        ok: false,
        error: evalResult.blockingReason || 'Safe relocation destination cannot be guaranteed.',
      };
    }

    const oldName = locationToDelete.name;
    const oldPrefix = `${oldName} - Slot `;
    const affectedSpoolIds = new Set(evalResult.affectedSpools.map((s) => s.id));

    let p3cChanged = false;
    const nextP3CSlots = { ...activeP3CMap.slots };
    P3C_TOOL_IDS.forEach((toolId) => {
      if (nextP3CSlots[toolId] && affectedSpoolIds.has(nextP3CSlots[toolId] as string)) {
        nextP3CSlots[toolId] = null;
        p3cChanged = true;
      }
    });
    const nextP3CMap: P3CSlotMapState = { ...activeP3CMap, slots: nextP3CSlots };

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        if (!locationToDelete.id.startsWith('imported-')) {
          ops.push({
            type: 'delete',
            collection: 'locations',
            id: locationToDelete.id,
          });
        }

        evalResult.affectedSpools.forEach((s) => {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: s.id,
            data: {
              location: fallbackLocationName,
              lastModifiedByDevice: currentDevice,
              updatedAt: serverTimestamp(),
            },
          });
        });

        if (p3cChanged) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, nextP3CMap),
          });
        }

        if (ops.length > 0) {
          await commitRevisionedCloudOps(ops, currentDatasetRevision);
        }
        if (p3cChanged) {
          setCloudP3CMap(nextP3CMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map after location deletion',
            });
            if (cacheRes.ok) setLocalP3CMap(nextP3CMap);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to delete location in cloud.';
        handleFirestoreError(err, OperationType.DELETE, `locations/${locationToDelete.id}`);
        return { ok: false, error: msg };
      }
    } else {
      const nextLocs = localLocations.filter((l) => l.id !== locationToDelete.id);
      const nowIso = new Date().toISOString();
      const nextSpools = localSpools.map((s) =>
        s.location === oldName || s.location.startsWith(oldPrefix)
          ? {
              ...s,
              location: fallbackLocationName,
              lastModifiedByDevice: currentDevice,
              updatedAt: nowIso,
            }
          : s
      );
      const writes: Array<{ key: string; value: string | null }> = [
        { key: LOCATIONS_STORAGE_KEY, value: JSON.stringify(nextLocs) },
      ];
      if (evalResult.affectedSpools.length > 0) {
        writes.push({ key: LOCAL_STORAGE_KEY, value: JSON.stringify(nextSpools) });
      }
      if (p3cChanged) {
        writes.push({ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) });
      }
      const res = commitLocalWritesOrNotify({
        writes,
        relatedDependencyKeys: [LOCATIONS_STORAGE_KEY, LOCAL_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY],
        operationLabel: `Delete location "${oldName}"`,
      });
      if (!res.ok) {
        return { ok: false, error: res.error || 'Failed to persist location deletion.' };
      }
      setLocalLocations(nextLocs);
      if (evalResult.affectedSpools.length > 0) {
        setLocalSpools(nextSpools);
      }
      if (p3cChanged) {
        setLocalP3CMap(nextP3CMap);
      }
    }

    const movedSuffix =
      evalResult.affectedSpools.length > 0
        ? ` Reassigned ${evalResult.affectedSpools.length} spool${evalResult.affectedSpools.length === 1 ? '' : 's'} to "${fallbackLocationName}".`
        : '';
    showBanner(`Deleted location "${oldName}".${movedSuffix}`, { durationMs: 4500 });
    return { ok: true };
  };

  return {
    handleAddLocation, handleAmendLocation, requestDeleteLocation, commitDeleteLocation
  };
}

export type LocationActionsModel = ReturnType<typeof useLocationActions>;
