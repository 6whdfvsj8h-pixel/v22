import { commitAtomicLocalMutation } from '../utils/destructiveGuards';
import { RevisionedCloudWriteOp } from '../utils/firestoreRestoreBackend';
import { serverTimestamp } from 'firebase/firestore';
import { handleFirestoreError, OperationType } from '../firebase';
import { SpoolRecord, P3CToolId, P3CNozzleSize, P3CSlotMapState } from '../types';
import {
  normalizeLocationName, applyP3CToolSwapOrUnload, applyNonToolHardwareSlotSwapOrUnload,
  stampT6T8DryingCompletion, isAms3PLocation,
} from '../utils/filamentLogic';
import { HardwareSlotActionPayload } from '../components/StorageLocationsView';
import { LOCAL_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY } from './storageKeys';
import { buildP3CSlotMapDoc } from './slotMapDocument';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';

export function useHardwareActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel
) {
  const {
    currentDevice, currentUser, setLocalSpools, protectedCorruptedKeySet,
    commitRevisionedCloudOps, setLocalP3CMap, setCloudP3CMap, showBanner, activeSpools,
    activeP3CMap, currentDatasetRevision
  } = workspace;
  const { commitLocalWritesOrNotify, saveLocalSpools, activityChange } = persistence;
  const { requestConfirmFinishSpool } = review;
  const commitHardwareSlotSwapOrUnload = async (
    payload: HardwareSlotActionPayload
  ): Promise<boolean> => {
    if (payload.p3cToolId) {
      const ok = await commitP3CToolSwapOrUnload({
        toolId: payload.p3cToolId,
        outgoingSpool: payload.outgoingSpool,
        newLocation: payload.newLocation,
        newRemainingWeightG: payload.newRemainingWeightG,
        replacementSpoolId: payload.replacementSpoolId ?? null,
      });
      if (!ok) {
        throw new Error(
          'Slot T8 with 2.85mm toolhead can only be used with Bambu TPU 75A (2.85mm).'
        );
      }
      return true;
    }

    const result = applyNonToolHardwareSlotSwapOrUnload({
      spools: activeSpools,
      p3cSlotMap: activeP3CMap,
      slotTargetLocation: payload.slotTargetLocation,
      outgoingSpool: payload.outgoingSpool,
      outgoingNewLocation: payload.newLocation,
      outgoingNewRemainingWeightG: payload.newRemainingWeightG,
      replacementSpoolId: payload.replacementSpoolId ?? null,
      deviceName: currentDevice,
    });

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        if (result.outgoingPatch) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: result.outgoingPatch.id,
            data: {
              location: result.outgoingPatch.location,
              remainingWeightG: result.outgoingPatch.remainingWeightG,
              status: result.outgoingPatch.status,
              lastModifiedByDevice: result.outgoingPatch.lastModifiedByDevice,
              lastDriedDate: result.outgoingPatch.lastDriedDate ?? null,
              finishedDate: result.outgoingPatch.finishedDate ?? null,
              updatedAt: serverTimestamp(),
            },
          });
        }
        if (result.replacementPatch) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: result.replacementPatch.id,
            data: {
              location: result.replacementPatch.location,
              lastModifiedByDevice: result.replacementPatch.lastModifiedByDevice,
              lastDriedDate: result.replacementPatch.lastDriedDate ?? null,
              updatedAt: serverTimestamp(),
            },
          });
        }
        if (result.p3cSlotMapChanged) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, result.nextP3CSlotMap),
          });
        }
        await commitRevisionedCloudOps(ops, currentDatasetRevision,
          activityChange(payload.outgoingSpool,result.outgoingPatch?.remainingWeightG,'Slot Unload'));
        if (result.p3cSlotMapChanged) {
          setCloudP3CMap(result.nextP3CSlotMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(result.nextP3CSlotMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map after hardware swap',
            });
            if (cacheRes.ok) setLocalP3CMap(result.nextP3CSlotMap);
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, 'spools');
        return false;
      }
    } else {
      const extraWrites = result.p3cSlotMapChanged
        ? [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(result.nextP3CSlotMap) }]
        : [];
      const saved = saveLocalSpools(result.nextSpools, extraWrites, 'Update hardware slot',
        payload.outgoingSpool && result.outgoingPatch
          ? { spool: payload.outgoingSpool, newWeightG: result.outgoingPatch.remainingWeightG, source: 'Slot Unload' }
          : undefined);
      if (!saved) return false;
      if (result.p3cSlotMapChanged) {
        setLocalP3CMap(result.nextP3CSlotMap);
      }
    }

    const incomingSpool = payload.replacementSpoolId
      ? activeSpools.find((s) => s.id === payload.replacementSpoolId) ?? null
      : null;

    if (payload.outgoingSpool && result.outgoingPatch) {
      const statusSuffix =
        result.outgoingPatch.status === 2 ? ' (marked Status 2 — Finished)' : '';
      const swapSuffix = incomingSpool
        ? ` and loaded Spool #${incomingSpool.spoolCode} (${incomingSpool.brand} ${incomingSpool.material})`
        : '';
      showBanner(
        `Unloaded Spool #${payload.outgoingSpool.spoolCode} from ${payload.slotLabel} → ${result.outgoingPatch.location} (${result.outgoingPatch.remainingWeightG}g remaining)${statusSuffix}${swapSuffix}.`,
        { durationMs: 4500 }
      );
    } else if (incomingSpool) {
      showBanner(
        `Loaded Spool #${incomingSpool.spoolCode} (${incomingSpool.brand} ${incomingSpool.material}) into ${payload.slotLabel}.`,
        { durationMs: 4000 }
      );
    }
    return true;
  };

  const handleSwapOrUnloadHardwareSlot = async (payload: HardwareSlotActionPayload) => {
    const outgoingWillFinish =
      Boolean(payload.outgoingSpool) &&
      payload.outgoingSpool!.remainingWeightG > 0 &&
      (payload.newRemainingWeightG <= 0 ||
        normalizeLocationName(payload.newLocation).toLowerCase() === 'finished');

    if (outgoingWillFinish && payload.outgoingSpool) {
      requestConfirmFinishSpool({
        spool: payload.outgoingSpool,
        sourceLabel: `Unload ${payload.slotLabel} as Finished`,
        commitFinish: () => commitHardwareSlotSwapOrUnload(payload),
      });
      return;
    }

    await commitHardwareSlotSwapOrUnload(payload);
  };

  const persistP3CSlotMap = async (nextMap: P3CSlotMapState): Promise<boolean> => {
    if (!currentUser) {
      const res = commitLocalWritesOrNotify({
        writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextMap) }],
        relatedDependencyKeys: [P3C_SLOT_MAP_STORAGE_KEY, LOCAL_STORAGE_KEY],
        operationLabel: 'Update Bambu H3C slot map',
      });
      if (!res.ok) return false;
      setLocalP3CMap(nextMap);
      return true;
    }

    try {
      await commitRevisionedCloudOps([
        {
          type: 'set',
          collection: 'p3cSlotMaps',
          id: currentUser.uid,
          data: buildP3CSlotMapDoc(currentUser.uid, nextMap),
        },
      ]);
      setCloudP3CMap(nextMap);
      if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
        const cacheRes = commitAtomicLocalMutation({
          storage: typeof localStorage !== 'undefined' ? localStorage : null,
          writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextMap) }],
          protectedCorruptedKeys: protectedCorruptedKeySet,
          operationLabel: 'Cache H3C slot map',
        });
        if (cacheRes.ok) setLocalP3CMap(nextMap);
      }
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `p3cSlotMaps/${currentUser.uid}`);
      return false;
    }
  };

  const commitP3CToolSwapOrUnload = async (params: {
    toolId: P3CToolId;
    outgoingSpool: SpoolRecord | null;
    newLocation: string;
    newRemainingWeightG: number;
    replacementSpoolId?: string | null;
  }): Promise<boolean> => {
    let result: ReturnType<typeof applyP3CToolSwapOrUnload>;
    try {
      result = applyP3CToolSwapOrUnload({
        spools: activeSpools,
        slotMap: activeP3CMap,
        toolId: params.toolId,
        outgoingSpool: params.outgoingSpool,
        outgoingNewLocation: params.newLocation,
        outgoingNewRemainingWeightG: params.newRemainingWeightG,
        replacementSpoolId: params.replacementSpoolId,
        deviceName: currentDevice,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to assign spool to this tool slot.';
      showBanner(
        `${msg} You can change T8's nozzle size if you want to load standard 1.75mm filament.`,
        { durationMs: 5500 }
      );
      return false;
    }

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        if (result.outgoingPatch) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: result.outgoingPatch.id,
            data: {
              location: result.outgoingPatch.location,
              remainingWeightG: result.outgoingPatch.remainingWeightG,
              status: result.outgoingPatch.status,
              lastModifiedByDevice: result.outgoingPatch.lastModifiedByDevice,
              lastDriedDate: result.outgoingPatch.lastDriedDate ?? null,
              finishedDate: result.outgoingPatch.finishedDate ?? null,
              updatedAt: serverTimestamp(),
            },
          });
        }
        if (result.replacementPatch) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: result.replacementPatch.id,
            data: {
              location: result.replacementPatch.location,
              lastModifiedByDevice: result.replacementPatch.lastModifiedByDevice,
              lastDriedDate: result.replacementPatch.lastDriedDate ?? null,
              updatedAt: serverTimestamp(),
            },
          });
        }
        ops.push({
          type: 'set',
          collection: 'p3cSlotMaps',
          id: currentUser.uid,
          data: buildP3CSlotMapDoc(currentUser.uid, result.nextSlotMap),
        });
        await commitRevisionedCloudOps(ops, currentDatasetRevision,
          activityChange(params.outgoingSpool,result.outgoingPatch?.remainingWeightG,'Slot Unload'));
        setCloudP3CMap(result.nextSlotMap);
        if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
          const cacheRes = commitAtomicLocalMutation({
            storage: typeof localStorage !== 'undefined' ? localStorage : null,
            writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(result.nextSlotMap) }],
            protectedCorruptedKeys: protectedCorruptedKeySet,
            operationLabel: 'Cache H3C slot map',
          });
          if (cacheRes.ok) setLocalP3CMap(result.nextSlotMap);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `p3cSlotMaps/${currentUser.uid}`);
        return false;
      }
    } else {
      const saved = saveLocalSpools(
        result.nextSpools,
        [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(result.nextSlotMap) }],
        `Update Tool ${params.toolId}`,
        params.outgoingSpool && result.outgoingPatch
          ? { spool: params.outgoingSpool, newWeightG: result.outgoingPatch.remainingWeightG, source: 'Slot Unload' }
          : undefined
      );
      if (!saved) return false;
      setLocalP3CMap(result.nextSlotMap);
    }

    const incomingSpool = params.replacementSpoolId
      ? activeSpools.find((s) => s.id === params.replacementSpoolId) ?? null
      : null;

    if (params.outgoingSpool && result.outgoingPatch) {
      const statusSuffix =
        result.outgoingPatch.status === 2 ? ' (marked Status 2 — Finished)' : '';
      const driedSuffix =
        result.stampedDriedFromBay || result.stampedDriedIncoming ? ' · Dried date stamped' : '';
      const swapSuffix = incomingSpool
        ? ` and loaded Spool #${incomingSpool.spoolCode} (${incomingSpool.brand} ${incomingSpool.material})`
        : ` — Tool ${params.toolId} is now empty`;
      showBanner(
        `Unloaded Spool #${params.outgoingSpool.spoolCode} from ${params.toolId} → ${result.outgoingPatch.location} (${result.outgoingPatch.remainingWeightG}g remaining)${statusSuffix}${driedSuffix}${swapSuffix}.`,
        { durationMs: 4500 }
      );
    } else if (incomingSpool) {
      const driedSuffix = result.stampedDriedIncoming ? ' · Dried date stamped' : '';
      showBanner(
        `Loaded Spool #${incomingSpool.spoolCode} (${incomingSpool.brand} ${incomingSpool.material}) into ${params.toolId}${driedSuffix}.`
      );
    }

    return true;
  };

  const handleAssignP3CSlot = async (toolId: P3CToolId, spoolId: string | null) => {
    const previousSpoolId = activeP3CMap.slots[toolId];
    const outgoingSpool = previousSpoolId
      ? activeSpools.find((s) => s.id === previousSpoolId) ?? null
      : null;
    await commitP3CToolSwapOrUnload({
      toolId,
      outgoingSpool,
      newLocation:
        outgoingSpool && !isAms3PLocation(outgoingSpool.location)
          ? outgoingSpool.location
          : 'Long Shelf',
      newRemainingWeightG: outgoingSpool ? outgoingSpool.remainingWeightG : 0,
      replacementSpoolId: spoolId,
    });
  };

  const handleUnloadP3CSlotWithUpdate = async (
    toolId: P3CToolId,
    spool: SpoolRecord,
    newLocation: string,
    newRemainingWeightG: number,
    replacementSpoolId?: string | null
  ) => {
    const willFinishPositiveSpool =
      spool.remainingWeightG > 0 &&
      (newRemainingWeightG <= 0 || normalizeLocationName(newLocation).toLowerCase() === 'finished');

    if (willFinishPositiveSpool) {
      requestConfirmFinishSpool({
        spool,
        sourceLabel: `Unload Tool ${toolId} as Finished`,
        commitFinish: () =>
          commitP3CToolSwapOrUnload({
            toolId,
            outgoingSpool: spool,
            newLocation,
            newRemainingWeightG,
            replacementSpoolId: replacementSpoolId ?? null,
          }),
      });
      return;
    }

    await commitP3CToolSwapOrUnload({
      toolId,
      outgoingSpool: spool,
      newLocation,
      newRemainingWeightG,
      replacementSpoolId: replacementSpoolId ?? null,
    });
  };

  const handleUpdateP3CNozzle = async (toolId: P3CToolId, nozzle: P3CNozzleSize) => {
    const nextNozzles = { ...activeP3CMap.nozzles, [toolId]: nozzle };
    const ok = await persistP3CSlotMap({ ...activeP3CMap, nozzles: nextNozzles });
    if (ok) {
      showBanner(`Set Tool ${toolId} nozzle to ${nozzle}.`, { durationMs: 2500 });
    }
  };

  const handleToggleP3CUnitStatus = async () => {
    if (activeP3CMap.unitStatus === 'Ready') {
      const ok = await persistP3CSlotMap({ ...activeP3CMap, unitStatus: 'Drying' });
      if (ok) {
        showBanner(
          'AMS 3H Drying Mode active on T6 & T8 — switching back to Standby (or unloading T6/T8) will stamp their Last Dried date.',
          { durationMs: 4500 }
        );
      }
      return;
    }

    const completion = stampT6T8DryingCompletion(activeSpools, activeP3CMap, currentDevice);

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [
          {
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, completion.nextSlotMap),
          },
          ...completion.stampedSpools.map(({ spool }) => ({
            type: 'update' as const,
            collection: 'spools' as const,
            id: spool.id,
            data: {
              lastDriedDate: spool.lastDriedDate ?? null,
              lastModifiedByDevice: spool.lastModifiedByDevice,
              updatedAt: serverTimestamp(),
            },
          })),
        ];
        await commitRevisionedCloudOps(ops);
        setCloudP3CMap(completion.nextSlotMap);
        if (completion.stampedSpools.length > 0) {
        }
        if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
          const cacheRes = commitAtomicLocalMutation({
            storage: typeof localStorage !== 'undefined' ? localStorage : null,
            writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(completion.nextSlotMap) }],
            protectedCorruptedKeys: protectedCorruptedKeySet,
            operationLabel: 'Cache H3C drying status',
          });
          if (cacheRes.ok) setLocalP3CMap(completion.nextSlotMap);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `p3cSlotMaps/${currentUser.uid}`);
        return;
      }
    } else {
      const writes: Array<{ key: string; value: string | null }> = [
        { key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(completion.nextSlotMap) },
      ];
      if (completion.stampedSpools.length > 0) {
        writes.push({ key: LOCAL_STORAGE_KEY, value: JSON.stringify(completion.nextSpools) });
      }
      const res = commitLocalWritesOrNotify({
        writes,
        relatedDependencyKeys: [P3C_SLOT_MAP_STORAGE_KEY, LOCAL_STORAGE_KEY],
        operationLabel: 'Complete AMS 3H drying cycle',
      });
      if (!res.ok) return;
      setLocalP3CMap(completion.nextSlotMap);
      if (completion.stampedSpools.length > 0) {
        setLocalSpools(completion.nextSpools);
      }
    }

    if (completion.stampedSpools.length > 0) {
      const summary = completion.stampedSpools
        .map(({ toolId, spool }) => `${toolId} (#${spool.spoolCode})`)
        .join(' & ');
      showBanner(`AMS 3H Drying set to Standby — stamped Last Dried date on ${summary}.`, {
        durationMs: 4500,
      });
    } else {
      showBanner('AMS 3H Drying Mode set to Standby.');
    }
  };

  return {
    handleSwapOrUnloadHardwareSlot, commitP3CToolSwapOrUnload, handleAssignP3CSlot,
    handleUnloadP3CSlotWithUpdate, handleUpdateP3CNozzle, handleToggleP3CUnitStatus
  };
}

export type HardwareActionsModel = ReturnType<typeof useHardwareActions>;
