import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findColorBlendRecipes,computeColorDistance} from './filamentLogic';
import {identity,validSwatch,readBook,label,available,addSample} from './swatch';
import type {SpoolRecord} from '../types';
const a={id:'a',spoolCode:'SPL-0001',brand:'B',material:'PLA',colorName:'Black',colorHex:'#000000',status:1,diameterMm:1.75,remainingWeightG:10} as SpoolRecord;
const b={...a,id:'b',spoolCode:'SPL-0002',colorHex:'#FFFFFF',colorName:'White',remainingWeightG:100};
const c={...b,id:'c',spoolCode:'SPL-0003',colorHex:'#FF0000',colorName:'Red'};
const sample={id:'SV-12345',date:'2026-12-13',target:'#808080',observed:'#827f80',notes:'White backing',height:0.2,
  stack:[a,b,c].map((r,i)=>({roll:identity(r),layers:i+1,grams:5}))};
test('Planned weight and stock filter run before limiting results',()=>{
  const first=findColorBlendRecipes('#808080',[a,b],1,100)[0];
  assert.equal(first.rgbScore,0);
  assert.deepEqual(first.components.map(c=>c.weightGrams),[50,50]);
  assert.equal(findColorBlendRecipes('#808080',[a,b],1,100,true)[0].components[0].spool.id,'b');
  assert.equal(findColorBlendRecipes('#808080',[a,b],1,200,true).length,0);
  assert.equal(findColorBlendRecipes('#808080',[a,b],1,20,true)[0].rgbScore,0);
});
test('Do not pair different diameters, material names or unusable rolls',()=>{
  for(const patch of [{material:'PETG'},{diameterMm:2.85},{status:2},{remainingWeightG:0},{colorHex:'invalid'}])
    assert.ok(findColorBlendRecipes('#808080',[a,{...b,...patch}]).every(r=>r.components.length===1));
  for(const g of [0,-1,NaN,Infinity,30001]) assert.equal(findColorBlendRecipes('#ffffff',[a],6,g).length,0);
});
test('RGB ranking and fractional grams remain consistent across the 118-roll case',()=>{
  const inventory=Array.from({length:118},(_,i)=>({...a,id:String(i),colorHex:'#'+(i*130001).toString(16).padStart(6,'0')}));
  const rows=findColorBlendRecipes('#00AE42',inventory,6,12.3);
  assert.equal(rows.length,6);
  for(const r of rows){
    assert.equal(r.rgbScore,computeColorDistance(r.achievedHex,r.targetHex));
    assert.ok(Math.abs(r.components.reduce((n,c)=>n+c.weightGrams,0)-12.3)<1e-6);
  }
});
test('A three-roll sample preserves order and checks current identity and stock',()=>{
  assert.deepEqual(readBook(JSON.stringify([sample])),[sample]);
  const text=label(sample);
  assert.ok(text.indexOf(a.spoolCode)<text.indexOf(c.spoolCode));
  assert.match(text,/White backing/);
  assert.equal(available(a,[{...a,remainingWeightG:2}]),2);
  for(const rows of [[],[{...a,status:2}],[{...a,colorName:'Other'}],[{...a,id:'new'}]])assert.equal(available(a,rows),0);
});
test('Duplicate rolls and malformed samples rejected, damaged library preserved',()=>{
  assert.equal(validSwatch({...sample,stack:[sample.stack[0],sample.stack[0]]}),false);
  assert.equal(validSwatch({...sample,height:0}),false);
  assert.equal(validSwatch({...sample,observed:'unknown'}),false);
  let raw='{bad';
  const store={getItem:()=>raw,setItem:(_:string,v:string)=>{raw=v;}};
  assert.throws(()=>addSample(store,'key',sample));
  assert.equal(raw,'{bad');
});
