import type { SpoolRecord } from '../types';
import type { Firestore } from 'firebase/firestore';
import type { FirestoreSdkOps, TransactionLike } from './firestoreRestoreBackend';
import { validateSpoolsStorageValue } from './destructiveGuards';

export const ARCHIVES = 'spoolArchives';
export type Reason = 'Deleted' | 'CSV' | 'Google Sheets';
export type SavedRoll = { spool: SpoolRecord; reason: Reason; saved: string; session: string };
export type Archive = { revision: number; rows: SavedRoll[] };
export type ArchiveChange =
  | { add: SpoolRecord[]; reason: Reason }
  | { remove: SavedRoll; revision: number; action: 'restore' | 'purge' };

const code = (s:SpoolRecord) => s.spoolCode.trim().toUpperCase();
export function checkArchive(a:Archive, uid?:string):Archive {
  if (!a || !Number.isSafeInteger(a.revision) || a.revision < 0 || !Array.isArray(a.rows))
    throw Error('Invalid archive. No changes made.');
  const ids = new Set<string>();
  for (const row of a.rows) {
    if (!row || typeof row.session !== 'string' || typeof row.saved !== 'string' ||
        !Number.isFinite(Date.parse(row.saved)) || !['Deleted','CSV','Google Sheets'].includes(row.reason) ||
        !row.spool || (uid && row.spool.userId !== uid) ||
        !validateSpoolsStorageValue(JSON.stringify([row.spool])).valid ||
        !['brand','material','colorName','location','colorHex'].every(k=>typeof row.spool[k as keyof SpoolRecord]==='string'))
      throw Error('Invalid archived record. No changes made.');
    const key=JSON.stringify([row.session,row.spool.id]);
    if (ids.has(key)) throw Error('Duplicate archived ID. Existing archive preserved.');
    ids.add(key);
  }
  if (new TextEncoder().encode(JSON.stringify(a.rows)).length > 750000)
    throw Error('Archive full. Download and review older entries before removing more spools.');
  return a;
}
export function readLocalArchive(key:string):Archive {
  const raw=localStorage.getItem(key);
  return raw===null ? {revision:0,rows:[]} : checkArchive(JSON.parse(raw));
}
export function decodeArchive(raw:Record<string,unknown>|undefined,uid:string):Archive {
  if (raw===undefined) return {revision:0,rows:[]};
  if (raw.userId!==uid || typeof raw.rowsJson!=='string' || typeof raw.revision!=='number' || raw.revision<1)
    throw Error('Cannot verify archive owner or revision.');
  return checkArchive({revision:raw.revision,rows:JSON.parse(raw.rowsJson)},uid);
}
export function changeArchive(base:Archive,change:ArchiveChange,session:string,uid?:string):Archive {
  checkArchive(base,uid);
  const revision=base.revision+1;
  if ('add' in change) {
    if (!change.add.length) throw Error('No spools selected.');
    const saved=new Date().toISOString();
    const rows=change.add.map(spool=>({spool,saved,session,reason:change.reason}));
    return checkArchive({revision,rows:[...rows,...base.rows]},uid);
  }
  const index=base.rows.findIndex(r=>JSON.stringify(r)===JSON.stringify(change.remove));
  if (index<0 || change.revision!==base.revision) throw Error('Archive changed. Reopen it and review the record.');
  if (change.action==='restore' && change.remove.session!==session)
    throw Error('This spool belongs to a different dataset.');
  return {revision,rows:base.rows.filter((_,i)=>i!==index)};
}
export function recoverRoll(row:SavedRoll,inventory:SpoolRecord[],shelf:string):SpoolRecord {
  if (inventory.some(s=>s.id===row.spool.id || code(s)===code(row.spool)))
    throw Error('That spool ID or code is already in inventory. Nothing was overwritten.');
  if (!shelf.trim()) throw Error('Choose an available shelf first.');
  return {...row.spool,location:shelf,updatedAt:new Date().toISOString()};
}
export function stageArchive(tx:TransactionLike,db:Firestore,sdk:FirestoreSdkOps,userId:string,
    session:string,change:ArchiveChange) {
  const ref=sdk.doc(db,ARCHIVES,userId);
  return tx.get(ref).then(snap=>{
    const base=decodeArchive(snap.exists()?snap.data():undefined,userId);
    const next=changeArchive(base,change,session,userId);
    tx.set(ref,{userId,revision:next.revision,rowsJson:JSON.stringify(next.rows),updatedAt:sdk.serverTimestamp()});
  });
}
