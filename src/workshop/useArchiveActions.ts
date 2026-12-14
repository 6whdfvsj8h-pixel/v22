import {
  ARCHIVES, changeArchive, decodeArchive, readLocalArchive, recoverRoll, type Archive, type
  ArchiveChange,
} from '../utils/spoolArchive';
import {
  validateSpoolsStorageValue, captureSpoolSnapshot, commitAtomicLocalMutation,
  createVerifiedRecoveryCheckpoint,
} from '../utils/destructiveGuards';
import { RevisionedCloudWriteOp } from '../utils/firestoreRestoreBackend';
import { useState, useEffect } from 'react';
import { onSnapshot, doc, serverTimestamp } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SpoolRecord, P3CSlotMapState, SpoolCounterSettings } from '../types';
import {
  getHighestSpoolNumber, P3C_TOOL_IDS, assignSpoolToP3CTool, getLoadedP3CToolForSpool,
} from '../utils/filamentLogic';
import { ArchiveExportSummary } from '../components/ArchiveFinishedModal';
import { LOCAL_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY } from './storageKeys';
import { buildP3CSlotMapDoc } from './slotMapDocument';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';

export function useArchiveActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel
) {
  const {
    currentDevice, currentUser, localSpools, setLocalSpools, localLocations,
    isDemonstrationInventory, protectedCorruptedKeySet, hasCorruptedLocalStorage,
    commitRevisionedCloudOps, cloudLocations, setLocalP3CMap, setCloudP3CMap, usageLog,
    setLocalCounterSettings, setCloudCounterSettings, setArchiveModalSpools,
    hasUnresolvedRecoveryJournal, showBanner, activeSpools, activeLocations, activeP3CMap,
    activeCostConfig, activeCounterSettings, currentDatasetRevision
  } = workspace;
  const { commitLocalWritesOrNotify } = persistence;
  const {
    setConfirmProgressMessage, captureWriteGuard, changedMessage, openPendingConfirm
  } = review;
  const requestDeleteSpool = (spool: SpoolRecord) => {
    openPendingConfirm({
      kind: 'delete_spool',
      spool,
      snapshot: {
        kind: 'delete_spool',
        capturedRevision: currentDatasetRevision,
        spool: captureSpoolSnapshot(spool, activeP3CMap),
      },
    });
  };

  const archiveKey=isDemonstrationInventory?'spoolvault_demo_archive_v1':'spoolvault_archive_v1';
  const archiveScope=currentUser?'account/'+currentUser.uid:archiveKey;
  const [archiveState,setArchiveState]=useState<{scope:string;data:Archive}|null>(null);
  const archive=archiveState?.scope===archiveScope?archiveState.data:null;
  useEffect(()=>{
    setArchiveState(null);
    if (currentUser) {
      const uid=currentUser.uid;
      return onSnapshot(doc(db,ARCHIVES,uid),{includeMetadataChanges:true},snap=>{
        if (snap.metadata.hasPendingWrites) return;
        if (snap.metadata.fromCache) {setArchiveState(null);return;}
        try {setArchiveState({scope:archiveScope,data:decodeArchive(snap.exists()?snap.data():undefined,uid)});}
        catch {setArchiveState(null);}
      },()=>setArchiveState(null));
    }
    const load=()=>{
      try {setArchiveState({scope:archiveScope,data:readLocalArchive(archiveKey)});}
      catch {setArchiveState(null);}
    };
    const refresh=(e:StorageEvent)=>{if(!e.key || e.key===archiveKey) load();};
    load();
    window.addEventListener('storage',refresh);
    return ()=>window.removeEventListener('storage',refresh);
  },[archiveScope,archiveKey,currentUser]);

  const localArchiveWrite=(change:ArchiveChange)=>{
    if (!archive || currentUser || hasCorruptedLocalStorage || hasUnresolvedRecoveryJournal)
      throw Error('Archive unavailable or recovery pending. No changes made.');
    const stored=readLocalArchive(archiveKey);
    if (JSON.stringify(stored)!==JSON.stringify(archive)) throw Error(changedMessage);
    const snapshot=validateSpoolsStorageValue(localStorage.getItem(LOCAL_STORAGE_KEY)??'[]');
    if (!snapshot.valid || JSON.stringify(snapshot.value)!==JSON.stringify(validateLocal(localSpools))) throw Error(changedMessage);
    const data=changeArchive(stored,change,'');
    return {data,write:{key:archiveKey,value:JSON.stringify(data)}};
  };
  function validateLocal(spools:SpoolRecord[]) {
    const checked=validateSpoolsStorageValue(JSON.stringify(spools));
    if (!checked.valid) throw Error(checked.reason);
    return checked.value;
  }
  const shelves=(currentUser?cloudLocations:localLocations).filter(l=>l.category==='shelf').map(l=>l.name);
  const commitArchiveAction=async(change:ArchiveChange,shelf:string)=>{
    if (!archive || 'add' in change || hasUnresolvedRecoveryJournal) throw Error(changedMessage);
    const restore=change.action==='restore';
    if (restore && !shelves.includes(shelf)) throw Error('Choose an available shelf.');
    const recovered=restore?recoverRoll(change.remove,activeSpools,shelf):null;
    if (currentUser) {
      const ops:RevisionedCloudWriteOp[]=[];
      if (recovered) {
        const {id,...fields}=recovered;
        ops.push({type:'set',collection:'spools',id,data:{...fields,userId:currentUser.uid,
          lastDriedDate:fields.lastDriedDate??null,createdAt:serverTimestamp(),updatedAt:serverTimestamp()}});
      }
      await commitRevisionedCloudOps(ops,currentDatasetRevision,undefined,undefined,change);
    } else {
      const next=localArchiveWrite(change);
      const rolls=recovered?validateLocal([recovered,...localSpools]):localSpools;
      const writes=recovered?[{key:LOCAL_STORAGE_KEY,value:JSON.stringify(rolls)},next.write]:[next.write];
      const result=commitLocalWritesOrNotify({writes,operationLabel:'Update spool archive'});
      if (!result.ok) throw Error(result.error);
      setArchiveState({scope:archiveScope,data:next.data});
      if (recovered) setLocalSpools(rolls);
    }
    showBanner(recovered?'Recovered '+recovered.spoolCode+' to '+shelf+'.':'Removed '+change.remove.spool.spoolCode+' permanently from the archive.');
  };

  const commitDeleteSpool = async (spool: SpoolRecord): Promise<{ ok: boolean; error?: string }> => {
    const retiredFloor = getHighestSpoolNumber([spool], activeCounterSettings.highestSpoolNumber);
    const counterNeedsAdvance = retiredFloor > activeCounterSettings.highestSpoolNumber;
    const nextCounterSettings: SpoolCounterSettings = {
      ...activeCounterSettings,
      highestSpoolNumber: Math.max(activeCounterSettings.highestSpoolNumber, retiredFloor),
    };

    const loadedP3CTool = getLoadedP3CToolForSpool(activeP3CMap.slots, spool.id);
    const nextP3CMap = loadedP3CTool ? assignSpoolToP3CTool(activeP3CMap, loadedP3CTool, null) : null;

    if (!archive || hasUnresolvedRecoveryJournal) return {ok:false,error:'Archive unavailable. Removal paused.'};
    const archiveChange:ArchiveChange={add:[spool],reason:'Deleted'};
    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [];
        if (counterNeedsAdvance) {
          ops.push({
            type: 'set',
            collection: 'spoolCounters',
            id: currentUser.uid,
            data: {
              userId: currentUser.uid,
              highestSpoolNumber: nextCounterSettings.highestSpoolNumber,
              archiveSheetId: nextCounterSettings.archiveSheetId,
              archiveSheetName: nextCounterSettings.archiveSheetName,
              archiveSheetTab: nextCounterSettings.archiveSheetTab,
              updatedAt: serverTimestamp(),
            },
          });
        }
        ops.push({
          type: 'delete',
          collection: 'spools',
          id: spool.id,
        });
        if (nextP3CMap) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, nextP3CMap),
          });
        }
        await commitRevisionedCloudOps(ops,currentDatasetRevision,undefined,undefined,archiveChange);
        if (counterNeedsAdvance) {
          setCloudCounterSettings(nextCounterSettings);
        }
        if (nextP3CMap) {
          setCloudP3CMap(nextP3CMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map after spool deletion',
            });
            if (cacheRes.ok) setLocalP3CMap(nextP3CMap);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to delete spool from cloud.';
        handleFirestoreError(err, OperationType.DELETE, `spools/${spool.id}`);
        return { ok: false, error: msg };
      }
    } else {
      const nextSpools = localSpools.filter((s) => s.id !== spool.id);
      const writes: Array<{ key: string; value: string | null }> = [
        { key: LOCAL_STORAGE_KEY, value: JSON.stringify(nextSpools) },
      ];
      if (counterNeedsAdvance) {
        writes.push({
          key: SPOOL_COUNTER_STORAGE_KEY,
          value: JSON.stringify(nextCounterSettings),
        });
      }
      if (nextP3CMap) {
        writes.push({
          key: P3C_SLOT_MAP_STORAGE_KEY,
          value: JSON.stringify(nextP3CMap),
        });
      }
      let saved;
      try {saved=localArchiveWrite(archiveChange);}
      catch(e){return {ok:false,error:String(e)};}
      writes.unshift(saved.write);
      const res = commitLocalWritesOrNotify({
        writes,
        relatedDependencyKeys: [LOCAL_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY],
        operationLabel: `Delete Spool #${spool.spoolCode}`,
      });
      if (!res.ok) {
        return { ok: false, error: res.error || 'Failed to persist spool deletion.' };
      }
      setArchiveState({scope:archiveScope,data:saved.data});
      setLocalSpools(nextSpools);
      if (counterNeedsAdvance) setLocalCounterSettings(nextCounterSettings);
      if (nextP3CMap) setLocalP3CMap(nextP3CMap);
    }

    const slotClearedMsg = loadedP3CTool ? ` Cleared hardware assignment on Tool ${loadedP3CTool}.` : '';
    showBanner(
      `Deleted Spool #${spool.spoolCode} (${spool.brand} ${spool.material} — ${spool.colorName}). Recover it from the archive.${slotClearedMsg}`,
      { durationMs: 5000 }
    );
    return { ok: true };
  };

  // Requirement #4 & Amendment #1: Two-stage Archive Removal (Stage 2 ONLY, after explicit export + confirmation + verified checkpoint)
  const handleRemoveExportedSpools = async (
    eligibleSpools: SpoolRecord[],
    summary: ArchiveExportSummary
  ): Promise<{ ok: boolean; error?: string }> => {
    if (eligibleSpools.length === 0) {
      return { ok: false, error: 'No eligible finished spools remain to remove.' };
    }

    // 1. Create and independently verify IndexedDB recovery checkpoint BEFORE any deletion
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
    if (!checkpoint.ok) {
      return {
        ok: false,
        error: `Removal aborted before deleting any spools because the recovery checkpoint could not be verified: ${checkpoint.error}`,
      };
    }

    // 2. Permanently retire all archived spool numbers & clear stale hardware references atomically
    const retiredHighest = getHighestSpoolNumber(
      [...activeSpools, ...eligibleSpools],
      activeCounterSettings.highestSpoolNumber
    );
    const nextCounterSettings: SpoolCounterSettings = {
      ...activeCounterSettings,
      highestSpoolNumber: retiredHighest,
    };
    const archivedIds = new Set(eligibleSpools.map((s) => s.id));

    let p3cChanged = false;
    const nextP3CSlots = { ...activeP3CMap.slots };
    P3C_TOOL_IDS.forEach((toolId) => {
      if (nextP3CSlots[toolId] && archivedIds.has(nextP3CSlots[toolId] as string)) {
        nextP3CSlots[toolId] = null;
        p3cChanged = true;
      }
    });
    const nextP3CMap: P3CSlotMapState = { ...activeP3CMap, slots: nextP3CSlots };

    if (!archive || hasUnresolvedRecoveryJournal) return {ok:false,error:'Archive unavailable. Removal paused.'};
    const archiveChange:ArchiveChange={add:eligibleSpools,reason:summary.mode==='sheets'?'Google Sheets':'CSV'};
    if (currentUser) {
      try {
        const ops: RevisionedCloudWriteOp[] = [
          {
            type: 'set',
            collection: 'spoolCounters',
            id: currentUser.uid,
            data: {
              userId: currentUser.uid,
              highestSpoolNumber: nextCounterSettings.highestSpoolNumber,
              archiveSheetId: nextCounterSettings.archiveSheetId,
              archiveSheetName: nextCounterSettings.archiveSheetName,
              archiveSheetTab: nextCounterSettings.archiveSheetTab,
              updatedAt: serverTimestamp(),
            },
          },
          ...eligibleSpools.map((s) => ({
            type: 'delete' as const,
            collection: 'spools' as const,
            id: s.id,
          })),
        ];
        if (p3cChanged) {
          ops.push({
            type: 'set',
            collection: 'p3cSlotMaps',
            id: currentUser.uid,
            data: buildP3CSlotMapDoc(currentUser.uid, nextP3CMap),
          });
        }
        await commitRevisionedCloudOps(ops,currentDatasetRevision,undefined,undefined,archiveChange);
        setCloudCounterSettings(nextCounterSettings);
        if (p3cChanged) {
          setCloudP3CMap(nextP3CMap);
          if (!protectedCorruptedKeySet.has(P3C_SLOT_MAP_STORAGE_KEY)) {
            const cacheRes = commitAtomicLocalMutation({
              storage: typeof localStorage !== 'undefined' ? localStorage : null,
              writes: [{ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) }],
              protectedCorruptedKeys: protectedCorruptedKeySet,
              operationLabel: 'Cache H3C slot map after archive removal',
            });
            if (cacheRes.ok) setLocalP3CMap(nextP3CMap);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cloud archive removal failed.';
        handleFirestoreError(err, OperationType.DELETE, 'spools');
        return { ok: false, error: msg };
      }
    } else {
      const nextSpools = localSpools.filter((s) => !archivedIds.has(s.id));
      const writes: Array<{ key: string; value: string | null }> = [
        { key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextCounterSettings) },
        { key: LOCAL_STORAGE_KEY, value: JSON.stringify(nextSpools) },
      ];
      if (p3cChanged) {
        writes.push({ key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) });
      }
      let saved;
      try {saved=localArchiveWrite(archiveChange);}
      catch(e){return {ok:false,error:String(e)};}
      writes.unshift(saved.write);
      const res = commitLocalWritesOrNotify({
        writes,
        relatedDependencyKeys: [LOCAL_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY],
        operationLabel: 'Remove archived finished spools',
        safetyCheckpointId: checkpoint.checkpointId,
        safetyBackupHash: checkpoint.hash,
      });
      if (!res.ok) {
        return { ok: false, error: res.error || 'Local archive removal failed.' };
      }
      setArchiveState({scope:archiveScope,data:saved.data});
      setLocalSpools(nextSpools);
      setLocalCounterSettings(nextCounterSettings);
      if (p3cChanged) setLocalP3CMap(nextP3CMap);
    }

    setArchiveModalSpools(null);

    const nextCode = `SPL-${String(retiredHighest + 1).padStart(4, '0')}`;
    const countLabel = `${eligibleSpools.length} finished ${eligibleSpools.length === 1 ? 'spool' : 'spools'}`;
    if (summary.mode === 'sheets') {
      showBanner(
        `Removed ${countLabel} exported to "${summary.spreadsheetTitle || 'Google Sheets'}" (checkpoint ${checkpoint.checkpointId} verified). Next spool code: ${nextCode}.`,
        {
          durationMs: null,
          link: summary.spreadsheetUrl
            ? { label: 'Open Archive Sheet', url: summary.spreadsheetUrl }
            : null,
        }
      );
    } else {
      showBanner(
        `Removed ${countLabel} exported to ${summary.filename || 'CSV'} (checkpoint ${checkpoint.checkpointId} verified). Next spool code: ${nextCode}.`,
        { durationMs: null }
      );
    }
    return { ok: true };
  };

  return {
    requestDeleteSpool, archiveScope, archive, shelves, commitArchiveAction, commitDeleteSpool,
    handleRemoveExportedSpools
  };
}

export type ArchiveActionsModel = ReturnType<typeof useArchiveActions>;
