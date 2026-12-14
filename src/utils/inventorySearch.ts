import type {SpoolRecord} from '../types';

export function printRequirement(estimate:string,reserve:string):number|null {
  if (!estimate && !reserve) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(estimate) || Number(estimate)<=0 ||
      (reserve && !/^\d+(\.\d{1,2})?$/.test(reserve))) return null;
  const sum=Math.round(Number(estimate)*100)+Math.round(Number(reserve)*100);
  return sum<=1000000 ? sum/100 : null;
}

export function matchesInventory(s:SpoolRecord,query:string,required:number|null,slot?:string|null){
  if (required===null || (required>0 && (s.status!==1 || s.location.trim().toLowerCase()==='finished' ||
      !Number.isFinite(s.remainingWeightG) || s.remainingWeightG<required))) return false;
  const words=query.toLowerCase().trim().split(/\s+/);
  const fields=[s.spoolCode,s.brand,s.material,s.colorName,s.location,s.notes,slot].join(' ').toLowerCase();
  return words.every(word=>/^t[1-9]$/.test(word)?slot?.toLowerCase()===word:
    fields.includes(word)||(/^#?spl-?\d+$/.test(word) &&
      s.spoolCode.toLowerCase().replace('-','')===word.replace(/[\-#]/g,'')));
}
