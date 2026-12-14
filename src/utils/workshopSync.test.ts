import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeActivity, emptyActivity, readActivity, adjustLiveWeight } from './workshopSync';
import type { UsageLogEntry, SpoolRecord } from '../types';

const entry = (id:string):UsageLogEntry => ({
  id,spoolCode:'SPL-0001',spoolId:'1',brand:'B',material:'PLA',colorName:'Blue',colorHex:'#0000FF',
  timestamp:'2026-12-13T10:30:00Z',source:'Scale Tare',gramsUsed:25,remainingAfterG:100
});
const prices = {brandMaterialDefaults:{'b::pla':13},spoolPriceOverrides:{'SPL-0001':15}};
test('Local import retains shared prices, adds missing rules and preserves originals',()=>{
  const shared = changeActivity(emptyActivity(),{expected:0,prices,entry:entry('a')});
  const bringLocal={prices:{...prices,spoolPriceOverrides:{'SPL-0001':99,'SPL-0002':12}},entries:[entry('a'),entry('b')]};
  const merged=changeActivity(shared,{expected:1,bringLocal});
  assert.deepEqual(merged.prices.spoolPriceOverrides,{'SPL-0001':15,'SPL-0002':12});
  assert.equal(merged.entries.length,2);
  assert.equal(shared.entries.length,1);
  assert.equal(bringLocal.prices.spoolPriceOverrides['SPL-0001'],99);
  assert.deepEqual(changeActivity(merged,{expected:2,bringLocal}).entries,merged.entries);
});
test('Conflicting history IDs and oversized imports abort without silently discarding data',()=>{
  const base={...emptyActivity(),entries:Array.from({length:250},(_,i)=>entry(String(i)))};
  assert.throws(()=>changeActivity(base,{expected:0,bringLocal:{prices,entries:[{...entry('1'),gramsUsed:40}]}}),/Conflicting/);
  assert.throws(()=>changeActivity(base,{expected:0,bringLocal:{prices,entries:[entry('more')]}}),/250/);
  assert.equal(base.entries.length,250);
  const next=changeActivity(base,{entry:entry('new')});
  assert.equal(next.entries.length,250);
  assert.equal(next.entries[0].id,'new');
});
test('Clears and price changes require the reviewed revision, consumption appends to the latest log',()=>{
  const a=changeActivity(emptyActivity(),{entry:entry('a')});
  assert.throws(()=>changeActivity(a,{expected:0,clear:true}));
  assert.throws(()=>changeActivity(a,{prices}));
  assert.deepEqual(changeActivity(a,{entry:entry('b')}).entries.map(e=>e.id),['b','a']);
  assert.equal(changeActivity(a,{expected:1,clear:true}).entries.length,0);
});
test('Reject invalid shared data and wrong owner instead of silently resetting',()=>{
  const raw={revision:1,userId:'mac',pricesJson:JSON.stringify(prices),usageJson:'[]'};
  assert.throws(()=>readActivity(raw,'other'));
  assert.throws(()=>readActivity({...raw,usageJson:'['},'mac'));
  assert.throws(()=>readActivity({...raw,usageJson:'[{}]'},'mac'));
  assert.throws(()=>readActivity({...raw,pricesJson:raw.pricesJson.replace('15','-15')},'mac'));
  assert.deepEqual(readActivity(undefined,'mac'),emptyActivity());
});
test('Only positive remaining quantities may bypass finish confirmation',()=>{
  const spool={id:'1',spoolCode:'SPL-0001',status:1,remainingWeightG:150} as SpoolRecord;
  const adjust={spool,delta:-100,device:'Laptop'};
  assert.equal(adjustLiveWeight({...spool,remainingWeightG:125},adjust).remainingWeightG,25);
  assert.throws(()=>adjustLiveWeight({...spool,remainingWeightG:100},adjust));
  assert.throws(()=>adjustLiveWeight({...spool,status:2},adjust));
  assert.throws(()=>adjustLiveWeight({...spool,spoolCode:'SPL-0002'},adjust));
  assert.equal(adjustLiveWeight(spool,{...adjust,delta:25}).entry,null);
});
