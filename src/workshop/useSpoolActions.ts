import { commitAtomicLocalMutation } from '../utils/destructiveGuards';
import { RevisionedCloudWriteOp } from '../utils/firestoreRestoreBackend';
import { serverTimestamp } from 'firebase/firestore';
import { handleFirestoreError, OperationType } from '../firebase';
import { SpoolRecord, SpoolInput, UsageLogEntry, P3CSlotMapState } from '../types';
import {
  sanitizeSpoolInput, normalizeLocationName, setSpoolPriceOverride, assignSpoolToP3CTool,
  isAms3PLocation, getExplicitP3CToolFromLocation, getLoadedP3CToolForSpool, isDrierLocation,
  toIsoDateOnly,
} from '../utils/filamentLogic';
import { makeActiveSpoolDocId } from '../utils/backupRestoreEngine';
import { P3C_SLOT_MAP_STORAGE_KEY } from './storageKeys';
import { buildP3CSlotMapDoc } from './slotMapDocument';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';
import type { HardwareActionsModel } from './useHardwareActions';

export function useSpoolActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel,
  hardware: HardwareActionsModel
) {
  const {
    currentDevice, currentUser, localSpools, protectedCorruptedKeySet, activeCloudSessionId,
    commitRevisionedCloudOps, setLocalP3CMap, setCloudP3CMap, setBannerNotice, showBanner,
    activeSpools, activeP3CMap, activeCostConfig, currentDatasetRevision, ensureFreshForm
  } = workspace;
  const { saveLocalSpools, activityChange } = persistence;
  const { requestConfirmFinishSpool } = review;
  const { commitP3CToolSwapOrUnload } = hardware;
  // CRUD Mutations for Spools
  const commitSaveSpool = async (
    input: SpoolInput,
    existingId?: string,
    usageSource: UsageLogEntry['source'] = 'Spool Edit',
    customPriceGbp?: number | null
  ): Promise<boolean> => {
    const existingSpool = existingId ? activeSpools.find((s) => s.id === existingId) : undefined;
    const rawClean = sanitizeSpoolInput(
      { ...input, lastModifiedByDevice: currentDevice },
      activeSpools.length + 1
    );
    const canonicalLocation = rawClean.location;
    const nowIso = new Date().toISOString();
    const wasInDrier = existingSpool ? isDrierLocation(existingSpool.location) : false;
    const isNowInDrier = isDrierLocation(canonicalLocation);
    const existingDriedDay = toIsoDateOnly(existingSpool?.lastDriedDate);
    const inputDriedDay = toIsoDateOnly(input.lastDriedDate);
    const userManuallyEditedDriedDate =
      input.lastDriedDate !== undefined && inputDriedDay !== existingDriedDay;
    const finalLastDriedDate = userManuallyEditedDriedDate
      ? input.lastDriedDate
      : wasInDrier && !isNowInDrier
      ? nowIso
      : (input.lastDriedDate !== undefined ? input.lastDriedDate : (existingSpool?.lastDriedDate ?? null));
    const todayDate = nowIso.slice(0, 10);
    const finalEnteredDate =
      toIsoDateOnly(input.enteredDate) ||
      toIsoDateOnly(existingSpool?.enteredDate) ||
      toIsoDateOnly(existingSpool?.createdAt) ||
      todayDate;
    const isFinishedNow =
      rawClean.status === 2 ||
      rawClean.remainingWeightG <= 0 ||
      canonicalLocation.toLowerCase() === 'finished';
    const finalFinishedDate = isFinishedNow
      ? toIsoDateOnly(input.finishedDate) || toIsoDateOnly(existingSpool?.finishedDate) || todayDate
      : null;

    const clean = {
      ...rawClean,
      location: canonicalLocation,
      lastDriedDate: finalLastDriedDate,
      enteredDate: finalEnteredDate,
      finishedDate: finalFinishedDate,
    };

    const docId =
      existingId ||
      (currentUser
        ? makeActiveSpoolDocId(
            activeCloudSessionId,
            `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
          )
        : `spool-${Date.now()}`);

    const targetP3CTool =
      clean.status !== 2 && clean.remainingWeightG > 0
        ? getExplicitP3CToolFromLocation(canonicalLocation)
        : null;

    let displacedP3CId: string | null = null;
    let nextP3CMap: P3CSlotMapState | null = null;

    if (targetP3CTool) {
      const prevId = activeP3CMap.slots[targetP3CTool];
      if (prevId && prevId !== docId) {
        const displacedSpool = activeSpools.find((s) => s.id === prevId);
        if (displacedSpool && isAms3PLocation(displacedSpool.location)) {
          displacedP3CId = prevId;
        }
      }
      try {
        nextP3CMap = assignSpoolToP3CTool(activeP3CMap, targetP3CTool, docId);
      } catch {
        nextP3CMap = null;
      }
    } else if (existingId) {
      const loadedP3CTool = getLoadedP3CToolForSpool(activeP3CMap.slots, existingId);
      if (
        loadedP3CTool &&
        (!isAms3PLocation(canonicalLocation) || clean.status === 2 || clean.remainingWeightG <= 0)
      ) {
        nextP3CMap = assignSpoolToP3CTool(activeP3CMap, loadedP3CTool, null);
      }
    }

    const applySpoolUpdateToList = (list: SpoolRecord[]): SpoolRecord[] => {
      const updatedList = existingId
        ? list.map((s) => (s.id === existingId ? { ...s, ...clean, updatedAt: nowIso } : s))
        : [
            {
              ...clean,
              id: docId,
              userId: currentUser ? currentUser.uid : 'local-workstation',
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            ...list,
          ];
      if (!displacedP3CId) return updatedList;
      return updatedList.map((s) =>
        s.id === displacedP3CId
          ? { ...s, location: 'Long Shelf', lastModifiedByDevice: currentDevice, updatedAt: nowIso }
          : s
      );
    };

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        if (existingId) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: docId,
            data: {
              ...clean,
              updatedAt: serverTimestamp(),
            },
          });
        } else {
          ops.push({
            type: 'set',
            collection: 'spools',
            id: docId,
            data: {
              ...clean,
              userId: currentUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
          });
        }
        if (displacedP3CId) {
          ops.push({
            type: 'update',
            collection: 'spools',
            id: displacedP3CId,
            data: {
              location: 'Long Shelf',
              lastModifiedByDevice: currentDevice,
              updatedAt: serverTimestamp(),
            },
          });
        }
        if (nextP3CMap) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, nextP3CMap),
          });
        }
        await commitRevisionedCloudOps(ops, currentDatasetRevision,
          activityChange(existingSpool,rawClean.remainingWeightG,usageSource,
            customPriceGbp === undefined ? undefined : setSpoolPriceOverride(
              activeCostConfig,rawClean.spoolCode,customPriceGbp,rawClean.brand,rawClean.material)));
        if (nextP3CMap) {
          setCloudP3CMap(nextP3CMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map',
            });
            if (cacheRes.ok) setLocalP3CMap(nextP3CMap);
          }
        }
      } catch (err) {
        if (err instanceof Error && /changed|activity|prices/i.test(err.message)) throw err;
        handleFirestoreError(
          err,
          existingId ? OperationType.UPDATE : OperationType.CREATE,
          `spools/${docId}`
        );
        return false;
      }
    } else {
      const nextSpools = applySpoolUpdateToList(localSpools);
      const extraWrites: Array<{ key: string; value: string | null }> = [];
      if (nextP3CMap) {
        extraWrites.push({ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) });
      }
      const saved = saveLocalSpools(
        nextSpools,
        extraWrites,
        existingId ? `Update Spool #${clean.spoolCode}` : `Add Spool #${clean.spoolCode}`,
        existingSpool ? { spool: existingSpool, newWeightG: rawClean.remainingWeightG, source: usageSource } : undefined,
        customPriceGbp === undefined ? undefined : setSpoolPriceOverride(
          activeCostConfig, rawClean.spoolCode, customPriceGbp, rawClean.brand, rawClean.material
        )
      );
      if (!saved) return false;
      if (nextP3CMap) {
        setLocalP3CMap(nextP3CMap);
      }
    }

    return true;
  };

  const handleSaveSpool = async (
    input: SpoolInput,
    existingId?: string,
    usageSource: UsageLogEntry['source'] = 'Spool Edit',
    customPriceGbp?: number | null
  ) => {
    const existingSpool = existingId ? activeSpools.find((s) => s.id === existingId) : undefined;
    const rawClean = sanitizeSpoolInput(
      { ...input, lastModifiedByDevice: currentDevice },
      activeSpools.length + 1
    );
    const isManualFinishingPositiveSpool =
      usageSource !== 'Scale Tare' &&
      Boolean(existingSpool) &&
      existingSpool!.remainingWeightG > 0 &&
      (rawClean.status === 2 ||
        rawClean.remainingWeightG <= 0 ||
        rawClean.location.trim().toLowerCase() === 'finished');

    if (isManualFinishingPositiveSpool && existingSpool) {
      requestConfirmFinishSpool({
        spool: existingSpool,
        sourceLabel: 'Edit Spool — Mark as Finished',
        commitFinish: async () => {
          const ok = await commitSaveSpool(input, existingId, usageSource, customPriceGbp);
          if (ok) {
            showBanner(
              `Marked Spool #${existingSpool.spoolCode} (${existingSpool.brand} ${existingSpool.material} — ${existingSpool.colorName}) as Status 2 (Finished, 0g).`
            );
          }
          return ok;
        },
      });
      return;
    }

    if (!await commitSaveSpool(input, existingId, usageSource, customPriceGbp)) {
      throw new Error('Spool could not be saved. Review the save warning before retrying.');
    }
  };

  const commitQuickAdjustWeight = async (
    spool: SpoolRecord,
    deltaGrams: number
  ): Promise<boolean> => {
    const newWeight = Math.max(0, Math.min(10000, Math.round(spool.remainingWeightG + deltaGrams)));
    // Rule: A status of 2 is the indicator that a spool is finished; status becomes 2 when remaining weight = 0
    const newStatus = newWeight === 0 ? 2 : 1;
    const nowIso = new Date().toISOString();
    const nextFinishedDate =
      newStatus === 2 ? toIsoDateOnly(spool.finishedDate) || nowIso.slice(0, 10) : null;
    const loadedP3CTool =
      newStatus === 2 ? getLoadedP3CToolForSpool(activeP3CMap.slots, spool.id) : null;
    const nextP3CMap = loadedP3CTool ? assignSpoolToP3CTool(activeP3CMap, loadedP3CTool, null) : null;

    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [
          {
            type: 'update',
            collection: 'spools',
            id: spool.id,
            data: {
              remainingWeightG: newWeight,
              status: newStatus,
              finishedDate: nextFinishedDate,
              lastModifiedByDevice: currentDevice,
              updatedAt: serverTimestamp(),
            },
          },
        ];
        if (nextP3CMap) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, nextP3CMap),
          });
        }
        if (spool.status === 1 && spool.remainingWeightG > 0 && newWeight > 0) {
          await commitRevisionedCloudOps(ops,undefined,undefined,{spool,delta:deltaGrams,device:currentDevice});
          return true;
        }
        await commitRevisionedCloudOps(ops, currentDatasetRevision,activityChange(spool,newWeight,'Quick Deduct'));
        if (nextP3CMap) {
          setCloudP3CMap(nextP3CMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map',
            });
            if (cacheRes.ok) setLocalP3CMap(nextP3CMap);
          }
        }
      } catch (err) {
        setBannerNotice('Quick adjustment could not be confirmed. Check the latest weight before retrying. '+String(err));
        return false;
      }
    } else {
      const next = localSpools.map((s) =>
        s.id === spool.id
          ? {
              ...s,
              remainingWeightG: newWeight,
              status: newStatus,
              finishedDate: nextFinishedDate,
              lastModifiedByDevice: currentDevice,
              updatedAt: nowIso,
            }
          : s
      );
      const extraWrites = nextP3CMap
        ? [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }]
        : [];
      const saved = saveLocalSpools(next, extraWrites, `Adjust weight for Spool #${spool.spoolCode}`,
        { spool, newWeightG: newWeight, source: 'Quick Deduct' });
      if (!saved) return false;
      if (nextP3CMap) setLocalP3CMap(nextP3CMap);
    }

    return true;
  };

  // Choice 1: Require confirmation when quick deductions transition remainingWeightG > 0 to 0g (Finished)
  const handleQuickAdjustWeight = async (spool: SpoolRecord, deltaGrams: number) => {
    const newWeight = Math.max(0, Math.min(10000, Math.round(spool.remainingWeightG + deltaGrams)));
    if (spool.remainingWeightG > 0 && newWeight === 0) {
      requestConfirmFinishSpool({
        spool,
        sourceLabel: `Quick Deduction (${deltaGrams}g reaches 0g)`,
        commitFinish: async () => {
          const ok = await commitQuickAdjustWeight(spool, deltaGrams);
          if (ok) {
            showBanner(
              `Deducted remaining ${spool.remainingWeightG}g from Spool #${spool.spoolCode} — marked Status 2 (Finished, 0g).`
            );
          }
          return ok;
        },
      });
      return;
    }

    await commitQuickAdjustWeight(spool, deltaGrams);
  };

  const handleQuickChangeLocation = async (spool: SpoolRecord, newLocation: string) => {
    const normalizedLoc = normalizeLocationName(newLocation);
    const isFinished = normalizedLoc.toLowerCase() === 'finished';
    if (isFinished) {
      await handleArchiveFinished(spool);
      return;
    }

    const targetP3CTool =
      spool.remainingWeightG > 0 && spool.status !== 2
        ? getExplicitP3CToolFromLocation(normalizedLoc)
        : null;
    if (targetP3CTool) {
      const previousSpoolId = activeP3CMap.slots[targetP3CTool];
      const outgoingSpool =
        previousSpoolId && previousSpoolId !== spool.id
          ? activeSpools.find((s) => s.id === previousSpoolId) ?? null
          : null;
      await commitP3CToolSwapOrUnload({
        toolId: targetP3CTool,
        outgoingSpool,
        newLocation: 'Long Shelf',
        newRemainingWeightG: outgoingSpool ? outgoingSpool.remainingWeightG : 0,
        replacementSpoolId: spool.id,
      });
      return;
    }

    const previousP3CTool = getLoadedP3CToolForSpool(activeP3CMap.slots, spool.id);
    if (previousP3CTool && !isAms3PLocation(normalizedLoc)) {
      await commitP3CToolSwapOrUnload({
        toolId: previousP3CTool,
        outgoingSpool: spool,
        newLocation: normalizedLoc,
        newRemainingWeightG: spool.remainingWeightG,
        replacementSpoolId: null,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const shouldStampDried = isDrierLocation(spool.location) && !isDrierLocation(normalizedLoc);
    const nextLastDriedDate = shouldStampDried ? nowIso : (spool.lastDriedDate ?? null);

    const applyLocUpdate = (list: SpoolRecord[]): SpoolRecord[] =>
      list.map((s) =>
        s.id === spool.id
          ? {
              ...s,
              location: normalizedLoc,
              lastDriedDate: nextLastDriedDate,
              lastModifiedByDevice: currentDevice,
              updatedAt: nowIso,
            }
          : s
      );

    if (currentUser) {
      try {
        await commitRevisionedCloudOps([
          {
            type: 'update',
            collection: 'spools',
            id: spool.id,
            data: {
              location: normalizedLoc,
              status: spool.remainingWeightG <= 0 || spool.status === 2 ? 2 : 1,
              lastDriedDate: nextLastDriedDate,
              lastModifiedByDevice: currentDevice,
              updatedAt: serverTimestamp(),
            },
          },
        ],currentDatasetRevision);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `spools/${spool.id}`);
      }
    } else {
      saveLocalSpools(applyLocUpdate(localSpools), [], `Move Spool #${spool.spoolCode}`);
    }
  };

  const handleArchiveFinished = async (spool: SpoolRecord) => {
    const clean = sanitizeSpoolInput({
      ...spool,
      location: 'Finished',
      status: 2,
      remainingWeightG: 0,
      lastModifiedByDevice: currentDevice,
    });

    if (spool.remainingWeightG > 0) {
      requestConfirmFinishSpool({
        spool,
        sourceLabel: 'Mark Spool as Finished',
        commitFinish: async () => {
          const ok = await commitSaveSpool(clean, spool.id, 'Spool Edit');
          if (ok) {
            showBanner(
              `Marked Spool #${spool.spoolCode} (${spool.brand} ${spool.material} — ${spool.colorName}) as Status 2 (Finished, 0g).`
            );
          }
          return ok;
        },
      });
      return;
    }

    const ok = await commitSaveSpool(clean, spool.id, 'Spool Edit');
    if (ok) {
      showBanner(
        `Marked Spool #${spool.spoolCode} (${spool.brand} ${spool.material} — ${spool.colorName}) as Status 2 (Finished, 0g).`
      );
    }
  };

  // Legitimate Digital Scale Tare measurements (including 0g) remain uninterrupted
  const handleApplyScaleTareWeight = async (
    spool: SpoolRecord,
    newRemainingWeightG: number,
    newEmptyTareG: number
  ) => {
    ensureFreshForm();
    const clean = sanitizeSpoolInput({
      ...spool,
      status: newRemainingWeightG <= 0 ? 2 : 1,
      remainingWeightG: newRemainingWeightG,
      emptySpoolWeightG: newEmptyTareG,
      lastModifiedByDevice: currentDevice,
    });
    return commitSaveSpool(clean, spool.id, 'Scale Tare');
  };

  // Requirement #1: Individual Spool Deletion Confirmation + Atomic Hardware & Counter Reconciliation

  return {
    handleSaveSpool, handleQuickAdjustWeight, handleQuickChangeLocation, handleArchiveFinished,
    handleApplyScaleTareWeight
  };
}

export type SpoolActionsModel = ReturnType<typeof useSpoolActions>;
