import type { SpoolRecord } from '../types';

export type Roll = Pick<SpoolRecord,'id'|'spoolCode'|'brand'|'material'|'diameterMm'|'colorName'|'colorHex'>;
export type Layer = { roll: Roll; layers: number; grams: number };
export type Swatch = { id:string; date:string; target:string; observed:string; height:number; notes:string; stack:Layer[] };
export const validHex=(v:string)=>typeof v==='string' && /^#[\da-f]{6}$/i.test(v);
export const compatible=(a:Roll,b:Roll)=>a.material.trim().toUpperCase()===b.material.trim().toUpperCase() && a.diameterMm===b.diameterMm;
export const identity=({id,spoolCode,brand,material,diameterMm,colorName,colorHex}:Roll):Roll=>({id,spoolCode,brand,material,diameterMm,colorName,colorHex});
export function available(roll:Roll,spools:SpoolRecord[]){
  const found=spools.find(s=>s.id===roll.id);
  return found && found.status===1 && JSON.stringify(identity(found))===JSON.stringify(identity(roll)) ? found.remainingWeightG : 0;
}
export function validSwatch(s:Swatch) {
  return !!s && typeof s.id==='string' && !!s.id && typeof s.date==='string' && Number.isFinite(Date.parse(s.date)) &&
    validHex(s.target) && validHex(s.observed) && typeof s.notes==='string' && s.notes.length<=600 &&
    Number.isFinite(s.height) && s.height>0 && s.height<=2 && Array.isArray(s.stack) &&
    s.stack.length>=1 && s.stack.length<=3 && s.stack.every(l=>l && l.roll &&
      [l.roll.id,l.roll.spoolCode,l.roll.brand,l.roll.material,l.roll.colorName].every(v=>typeof v==='string' && !!v.trim()) &&
      validHex(l.roll.colorHex) && Number.isFinite(l.roll.diameterMm) && l.roll.diameterMm>0 &&
      compatible(s.stack[0].roll,l.roll) && Number.isInteger(l.layers) && l.layers>=1 && l.layers<=10000 &&
      Number.isFinite(l.grams) && l.grams>0 && l.grams<=10000) &&
    new Set(s.stack.map(l=>l.roll.id)).size===s.stack.length;
}
export function readBook(raw:string|null):Swatch[]{
  if(raw===null)return [];
  const rows=JSON.parse(raw);
  if(!Array.isArray(rows)||!rows.every(validSwatch)||new Set(rows.map(s=>s.id)).size!==rows.length)
    throw Error('Invalid swatch data');
  return rows;
}
export function addSample(store:Pick<Storage,"getItem"|"setItem">,key:string,s:Swatch){
  const rows=readBook(store.getItem(key));
  const raw=JSON.stringify([s,...rows]);
  const next=readBook(raw);
  store.setItem(key,raw);
  if(store.getItem(key)!==raw)throw Error('Save could not be verified');
  return next;
}
export function label(s:Swatch){
  return ['SpoolVault · '+s.id+' · '+s.date.slice(0,10),
    'Target '+s.target+' / observed '+s.observed+' / '+s.height+' mm per layer',
    ...s.stack.map(({roll:r,layers,grams},i)=>
      (i+1)+'. '+r.spoolCode+' · '+r.brand+' '+r.material+' '+r.diameterMm+' mm · '+r.colorName+' '+r.colorHex+' · '+layers+' layers · '+grams+' g'),
    s.notes].join('\n');
}
