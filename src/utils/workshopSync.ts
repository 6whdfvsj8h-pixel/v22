import type { Firestore } from 'firebase/firestore';
import type { CostConfigState, UsageLogEntry, SpoolRecord } from '../types';
import type { FirestoreSdkOps, TransactionLike } from './firestoreRestoreBackend';
import { appendUsageLogEntry, createUsageLogEntry } from './filamentLogic';

export const ACTIVITY = 'workshopActivity';
export interface Activity {
  revision: number;
  prices: CostConfigState;
  entries: UsageLogEntry[];
}
export interface ActivityChange {
  expected?: number;
  prices?: CostConfigState;
  clear?: boolean;
  entry?: UsageLogEntry | null;
  bringLocal?: Pick<Activity, 'prices' | 'entries'>;
}
export interface Adjustment { spool: SpoolRecord; delta: number; device: string }
type Context = { db: Firestore; sdk: FirestoreSdkOps; userId: string };
export const emptyActivity = (): Activity => ({
  revision: 0, entries: [], prices: {brandMaterialDefaults:{}, spoolPriceOverrides:{}}
});

function validate({entries, prices}: Pick<Activity,'entries'|'prices'>) {
  const ids = new Set<string>();
  if (!Array.isArray(entries) || entries.length > 250 || entries.some(e => {
    if (!e || ids.has(e.id)) return true;
    ids.add(e.id);
    return ![e.id,e.spoolId,e.spoolCode,e.brand,e.material,e.colorName,e.colorHex,e.timestamp]
      .every(v => typeof v === 'string' && v.trim().length > 0) ||
      !Number.isFinite(Date.parse(e.timestamp)) || (e.device !== undefined && typeof e.device !== 'string') ||
      !['Quick Deduct','Scale Tare','Slot Unload','Spool Edit'].includes(e.source) ||
      !Number.isInteger(e.gramsUsed) || e.gramsUsed <= 0 || e.gramsUsed > 10000 ||
      !Number.isFinite(e.remainingAfterG) || e.remainingAfterG < 0 || e.remainingAfterG > 10000;
  })) throw Error('Invalid activity history or more than 250 entries. No changes saved.');
  for (const map of [prices?.brandMaterialDefaults,prices?.spoolPriceOverrides]) {
    if (!map || typeof map !== 'object' || Array.isArray(map) ||
      Object.entries(map).some(([k,v]) => !k.trim() || ['__proto__','constructor','prototype'].includes(k) ||
        !Number.isFinite(v) || v < 0 || v > 1000)) throw Error('Invalid workshop prices.');
  }
}
export function readActivity(raw: Record<string,unknown> | undefined, uid: string): Activity {
  if (raw === undefined) return emptyActivity();
  if (!raw || raw.userId !== uid || !Number.isSafeInteger(raw.revision) || Number(raw.revision)<1 ||
    typeof raw.pricesJson !== 'string' || typeof raw.usageJson !== 'string') throw Error('Invalid workshop activity.');
  const result = {revision:Number(raw.revision), entries:JSON.parse(raw.usageJson), prices:JSON.parse(raw.pricesJson)};
  validate(result);
  return result;
}

export function changeActivity(base:Activity, change:ActivityChange):Activity {
  if ((change.prices || change.clear || change.bringLocal || change.expected !== undefined) &&
     base.revision !== change.expected) throw Error('Workshop activity has changed. Refresh and review before retrying.');
  let entries = change.clear ? [] : base.entries;
  let prices = change.prices ?? base.prices;
  if (change.bringLocal) {
    const local = change.bringLocal;
    validate(local);
    const byId = new Map(entries.map(e=>[e.id,e]));
    for (const e of local.entries) {
      const old = byId.get(e.id);
      if (old && JSON.stringify(old)!==JSON.stringify(e)) throw Error('Conflicting history IDs. No changes saved.');
      byId.set(e.id,e);
    }
    entries = [...byId.values()].sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
    prices = {
      brandMaterialDefaults:{...local.prices.brandMaterialDefaults,...prices.brandMaterialDefaults},
      spoolPriceOverrides:{...local.prices.spoolPriceOverrides,...prices.spoolPriceOverrides}
    };
  }
  validate({entries,prices});
  if (change.entry) {
    validate({entries:[change.entry],prices});
    entries = appendUsageLogEntry(entries,change.entry);
  }
  const result = {revision:base.revision+1,entries,prices};
  validate(result);
  return result;
}

export async function writeActivity({db,sdk,userId}:Context,tx:TransactionLike, change:ActivityChange) {
  const ref = sdk.doc(db,ACTIVITY,userId);
  const snap = await tx.get(ref);
  const next = changeActivity(readActivity(snap.exists()?snap.data():undefined,userId),change);
  const pricesJson = JSON.stringify(next.prices), usageJson = JSON.stringify(next.entries);
  if ([pricesJson,usageJson].some(s=>new TextEncoder().encode(s).length>400000))
    throw Error('Shared history or prices exceed the storage budget. No changes saved.');
  tx.set(ref,{userId,revision:next.revision,pricesJson,usageJson,updatedAt:sdk.serverTimestamp()});
}
export function saveActivity(ctx:Context,change:ActivityChange) {
  return ctx.sdk.runTransaction(ctx.db,tx=>writeActivity(ctx,tx,change));
}
export function adjustLiveWeight(live:SpoolRecord, change:Adjustment) {
  const remainingWeightG = live.remainingWeightG + change.delta;
  if (live.spoolCode !== change.spool.spoolCode || live.id !== change.spool.id || live.status !== 1 ||
      !Number.isSafeInteger(change.delta) || !Number.isSafeInteger(remainingWeightG) ||
      remainingWeightG <= 0 || remainingWeightG > 10000)
    throw Error('Weight or spool changed. Review the latest weight and confirm any finish separately.');
  const entry = createUsageLogEntry({spool:live,previousWeightG:live.remainingWeightG,newWeightG:remainingWeightG,source:'Quick Deduct'});
  return {remainingWeightG,entry:entry && {...entry,device:change.device}};
}
