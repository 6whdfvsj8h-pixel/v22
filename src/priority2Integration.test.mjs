// Run with node --import tsx --test src/priority2Integration.test.mjs.
// Mount the real App with all Firebase entry points replaced before module evaluation.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

const dom = new JSDOM('<div id="root"></div>', {url:'https://spoolvault.invalid/', pretendToBeVisual:true});
const {window} = dom;
for (const key of ['window','document','localStorage','HTMLElement','HTMLButtonElement','HTMLInputElement',
  'HTMLSelectElement','Node','Event','KeyboardEvent','MouseEvent','navigator','SVGElement','getComputedStyle',
  'requestAnimationFrame','cancelAnimationFrame']) {
  Object.defineProperty(globalThis, key, {value:window[key], configurable:true});
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.fetch = () => { throw Error('Unexpected network access'); };
const {createRoot} = await import('react-dom/client');
const {outputFiles} = await build({
  stdin: {contents: `
    export {default as App} from './App';
    export {indexedDbSafetyBackupStore as store} from './utils/indexedDbBackup';
    export * from './utils/destructiveGuards';
  `, resolveDir:import.meta.dirname},
  write:false, bundle:true, platform:'node', format:'cjs', jsx:'automatic', packages:'external',
  plugins:[{name:'offline', setup(ctx){
    ctx.onResolve({filter:/^(firebase\/|\.\.?\/firebase$)/}, () => ({path:'offline', namespace:'stub'}));
    ctx.onLoad({filter:/.*/, namespace:'stub'}, () => ({contents:`
      export const auth={}, db={}, OperationType={}, getCachedGoogleAccessToken=()=>null,
        clearCachedGoogleAccessToken=()=>{}, onAuthStateChanged=(_,f)=>{f(null);return ()=>{}};
      const fail = () => { throw Error('Unexpected Firebase call'); };
      export {fail as signOut,fail as handleFirestoreError,fail as purgeExpiredFirebaseAuthTokens,
        fail as signInWithGoogleSheets,fail as collection,fail as query,fail as where,fail as onSnapshot,
        fail as doc,fail as serverTimestamp,fail as getDocFromServer,fail as getDocsFromServer,
        fail as runTransaction,fail as writeBatch};
    `}));
  }}],
});
const mod = {exports:{}};
assert.doesNotMatch(outputFiles[0].text,/require\(["']firebase\//);
new Function('module','exports','require',outputFiles[0].text)(mod,mod.exports,createRequire(import.meta.url));
const {App,store,PRIORITY2_STORAGE_KEYS:k,loadLocalStorageStateWithIntegrity:load,validateCrossTabStoragePayload:cross} = mod.exports;
const stamp='2026-12-10T00:00:00Z';
const a={id:'a',userId:'local-workstation',spoolCode:'SPL-0001',brand:'B',material:'PLA',colorName:'Blue',
  colorHex:'#0000ff',initialWeightG:1000,emptySpoolWeightG:250,diameterMm:1.75,remainingWeightG:20,
  notes:'',nozzleTempC:'205',bedTempC:'55',location:'Long Shelf',status:1,createdAt:stamp,updatedAt:stamp,
  lastModifiedByDevice:'Mac Mini M4 (Desktop)'};
const b={...a,id:'b',spoolCode:'SPL-0002',remainingWeightG:800};
const weights=()=>JSON.parse(localStorage.getItem(k.spools)).map(s=>s.remainingWeightG);
let root;
async function click(label, scope=document) {
  const button=[...scope.querySelectorAll('button')].find(el=>el.textContent.trim()===label || el.getAttribute('aria-label')===label);
  assert.ok(button && !button.disabled, 'Missing or disabled: '+label);
  await act(async()=>button.click());
}
async function mount(first=a){
  localStorage.setItem(k.spools,JSON.stringify([first,b]));
  root=createRoot(document.querySelector('#root'));
  await act(async()=>root.render(React.createElement(App)));
  await click('Inventory');
}
const deduct=()=>click('Deduct 25g from SPL-0001 Blue');
const confirmFinish=()=>click('Mark as Finished (0g)');
afterEach(async()=>{
  if(root) await act(async()=>root.unmount());
  root=null;
  localStorage.clear();
});

test('startup and storage events reject duplicate ids/codes and corrupt numbers without rewriting',()=>{
  for(const patch of [{id:'a'},{spoolCode:' spl-0001 '},{initialWeightG:99},{emptySpoolWeightG:2001},
    {diameterMm:0},{status:'1'},...[null,false,'', '20',-17,10001].map(remainingWeightG=>({remainingWeightG}))]){
    const raw=JSON.stringify([a,{...b,...patch}]);
    localStorage.setItem(k.spools,raw);
    assert.ok(load(localStorage).corruptedKeys[k.spools],JSON.stringify(patch));
    assert.equal(cross({storageKey:k.spools,newValue:raw,currentSpools:[]}).status,'corrupted');
    assert.equal(localStorage.getItem(k.spools),raw);
  }
  localStorage.setItem(k.spools,JSON.stringify([{...a,remainingWeightG:0}]));
  assert.equal(load(localStorage).spools[0].status,2);
});

test('stale finish cancels and a new deduction uses fresh weights',async()=>{
  await mount(); await deduct();
  const newValue=JSON.stringify([{...a,remainingWeightG:200},{...b,remainingWeightG:317}]);
  localStorage.setItem(k.spools,newValue);
  await act(async()=>window.dispatchEvent(new window.StorageEvent('storage',{key:k.spools,newValue})));
  await confirmFinish();
  assert.equal(document.querySelectorAll('[role=alertdialog]').length,0);
  assert.deepEqual(weights(),[200,317]);
  assert.equal(localStorage.getItem(k.usageLog),null);
  await deduct();
  assert.deepEqual(weights(),[175,317]);
  assert.equal(JSON.parse(localStorage.getItem(k.usageLog))[0].gramsUsed,25);
});

test('a protected log blocks local finishing without touching either key',async()=>{
  localStorage.setItem(k.usageLog,'{');
  await mount(); await deduct(); await confirmFinish();
  assert.deepEqual(weights(),[20,800]);
  assert.equal(localStorage.getItem(k.usageLog),'{');
});

test('failure writing history rolls back a weight change, retry records consumption once',async t=>{
  const slotMap=JSON.stringify({slots:{T1:'a'},nozzles:{},unitStatus:'Ready'});
  localStorage.setItem(k.p3cSlotMap,slotMap);
  await mount({...a,location:'T1'});
  const before=localStorage.getItem(k.spools);
  const original=window.Storage.prototype.setItem;
  const spy=t.mock.method(window.Storage.prototype,'setItem',function(key,value){
    if(key===k.usageLog)throw Error('Simulated quota failure');
    return original.call(this,key,value);
  });
  await deduct(); await confirmFinish();
  assert.equal(localStorage.getItem(k.spools),before);
  assert.equal(localStorage.getItem(k.usageLog),null);
  assert.equal(localStorage.getItem(k.p3cSlotMap),slotMap);
  spy.mock.restore();
  await confirmFinish();
  assert.deepEqual(weights(),[0,800]);
  assert.equal(JSON.parse(localStorage.getItem(k.p3cSlotMap)).slots.T1,null);
  assert.deepEqual(JSON.parse(localStorage.getItem(k.usageLog)).map(e=>e.gramsUsed),[20]);
});

test('history changed during checkpoint verification survives even before a storage event',async t=>{
  await mount(); await deduct(); await confirmFinish(); await click('Usage');
  const entries=JSON.parse(localStorage.getItem(k.usageLog));
  const changed=JSON.stringify([{...entries[0],id:'later'},...entries]);
  let saved;
  t.mock.method(store,'secureAndVerifySafetyBackup',async backup=>{
    saved=backup;return {checkpointId:'test',hash:'test',verifiedSpoolCount:2};
  });
  t.mock.method(store,'getVerifiedSafetyBackupById',async()=>{
    localStorage.setItem(k.usageLog,changed);
    return {backup:saved,hash:'test'};
  });
  await click('Clear Activity Log');
  await click('Clear Activity Log',document.querySelector('[role=alertdialog]'));
  assert.equal(localStorage.getItem(k.usageLog),changed);
});

async function weighEmpty(){
  await mount();
  await click('Weigh spool SPL-0001 on digital scale');
  const gross=document.querySelector('#gross-scale-input');
  await act(async()=>{
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(gross,'250');
    gross.dispatchEvent(new window.Event('input',{bubbles:true}));
  });
  await click('Save Net Weight');
}
test('scale tare of zero net grams finishes directly and logs the measured amount once',async()=>{
  await weighEmpty();
  assert.deepEqual(weights(),[0,800]);
  assert.equal(document.querySelectorAll('[role=alertdialog],#gross-scale-input').length,0);
  const log=JSON.parse(localStorage.getItem(k.usageLog));
  assert.deepEqual(log.map(e=>[e.gramsUsed,e.source]),[[20,'Scale Tare']]);
});
test('failed tare keeps the measurement visible and protects the inventory',async()=>{
  localStorage.setItem(k.usageLog,'{');
  await weighEmpty();
  assert.deepEqual(weights(),[20,800]);
  assert.equal(document.querySelector('#gross-scale-input')?.value,'250');
  assert.equal(localStorage.getItem(k.usageLog),'{');
});

async function pasteCsv(text){
  const field=document.querySelector('#csv-raw-textarea');
  await act(async()=>{
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(field,text);
    field.dispatchEvent(new window.Event('input',{bubbles:true}));
  });
}
test('CSV screen previews existing data, imports 118 rows and preserves identities',async()=>{
  await mount();await click('Import CSV');
  assert.equal(document.querySelector('#csv-raw-textarea').value,'');
  const rows=Array.from({length:118},(_,i)=>'SPL-'+String(i+1).padStart(4,'0')+',0.317');
  await pasteCsv(['Spool Code,Weight (kg)',...rows].join('\n'));
  assert.match(document.body.textContent,/116 new · 2 matching/);
  assert.match(document.body.textContent,/Showing 25 of 118/);
  assert.equal(document.querySelector('tbody tr td:nth-child(3)').textContent.trim(),'Blue');
  await click('Merge 118 Spools In-Place');
  const data=JSON.parse(localStorage.getItem(k.spools));
  assert.equal(data.length,118);
  assert.deepEqual(data.slice(0,2).map(x=>x.id),['a','b']);
  assert.ok(data.every(x=>x.remainingWeightG===317&&x.status===1));
  assert.match(document.body.textContent,/118 filament rolls into local inventory/);
  assert.equal(JSON.parse(localStorage.getItem(k.spoolCounter)).highestSpoolNumber,118);
});
test('CSV screen prevents duplicate or invalid rows altering local inventory',async()=>{
  await mount();await click('Import CSV');
  const original=localStorage.getItem(k.spools);
  for(const line of ['SPL-0002,20','spl-0001,0.35']){
    await pasteCsv('Spool Code,Weight (kg)\nSPL-0001,0.317\n'+line);
    const merge=[...document.querySelectorAll('button')].find(el=>el.textContent.includes('Spools In-Place'));
    assert.ok(merge.disabled);
    assert.equal(localStorage.getItem(k.spools),original);
  }
});

test('Delete then recover the original weight and code without changing the other roll',async()=>{
  await mount();
  await click('Delete spool SPL-0001');
  await click('Delete Spool');
  assert.deepEqual(weights(),[800]);
  await click('Open archive (1)');
  await click('Recover SPL-0001');
  await click('Return to inventory');
  assert.deepEqual(weights(),[20,800]);
  assert.equal(JSON.parse(localStorage.getItem(k.spools))[0].id,'a');
  assert.equal(JSON.parse(localStorage.getItem('spoolvault_archive_v1')).rows.length,0);
});
test('Corrupt archive cannot be overwritten by deletion',async()=>{
  localStorage.setItem('spoolvault_archive_v1','{bad');
  await mount();
  await click('Delete spool SPL-0001');
  await click('Delete Spool');
  assert.deepEqual(weights(),[20,800]);
  assert.equal(localStorage.getItem('spoolvault_archive_v1'),'{bad');
});

test('A failed second write rolls back the new archive and keeps both original spools',async t=>{
  await mount();
  const original=window.Storage.prototype.setItem;
  let fail=true;
  t.mock.method(window.Storage.prototype,'setItem',function(key,value){
    if (fail && key===k.spools) {fail=false;throw Error('Simulated quota failure');}
    return original.call(this,key,value);
  });
  await click('Delete spool SPL-0001');
  await click('Delete Spool');
  assert.equal(fail,false);
  assert.deepEqual(weights(),[20,800]);
  assert.equal(localStorage.getItem('spoolvault_archive_v1'),null);
  await click('Delete Spool');
  assert.deepEqual(weights(),[800]);
  assert.equal(JSON.parse(localStorage.getItem('spoolvault_archive_v1')).rows.length,1);
});
test('Permanent deletion requires exact typed spool code and never changes live inventory',async()=>{
  await mount();
  await click('Delete spool SPL-0001');
  await click('Delete Spool');
  await click('Open archive (1)');
  await click('Permanently delete SPL-0001');
  const dialog=document.querySelector('[role=alertdialog]');
  const field=dialog.querySelector('input');
  const confirm=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='Delete permanently');
  assert.equal(confirm.disabled,true);
  for(const text of ['DELETE SPL-0002','DELETE SPL-0001']){
    await act(async()=>{
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(field,text);
      field.dispatchEvent(new window.Event('input',{bubbles:true}));
    });
    assert.equal(confirm.disabled,text!=='DELETE SPL-0001');
  }
  await click('Delete permanently',dialog);
  assert.deepEqual(weights(),[800]);
  assert.equal(JSON.parse(localStorage.getItem('spoolvault_archive_v1')).rows.length,0);
});
test('A changed archive blocks stale recovery even before a storage notification',async()=>{
  await mount();
  await click('Delete spool SPL-0001');
  await click('Delete Spool');
  await click('Open archive (1)');
  await click('Recover SPL-0001');
  const key='spoolvault_archive_v1';
  const next=JSON.stringify({...JSON.parse(localStorage.getItem(key)),revision:2});
  localStorage.setItem(key,next);
  await click('Return to inventory');
  assert.equal(localStorage.getItem(key),next);
  assert.deepEqual(weights(),[800]);
});

test('Colour planner flags a short roll, keeps near hex distinct and leaves inventory untouched',async()=>{
  await mount({...a,colorHex:'#00ae41'});
  const before=localStorage.getItem(k.spools);
  await click('Color Blending');
  assert.doesNotMatch(document.body.textContent,/Exact hex in inventory/);
  assert.match(document.body.textContent,/80g short/);
  assert.match(document.body.textContent,/Printed swatches/);
  assert.equal(localStorage.getItem(k.spools),before);
});

test('Real swatch form saves two rolls, survives navigation and rechecks stock without deductions',async()=>{
  await mount();
  const before=localStorage.getItem(k.spools);
  await click('Color Blending');
  const form=document.querySelector('details form');
  assert.ok(form);
  const change=async(el,v)=>act(async()=>{
    const select=el.tagName==='SELECT';
    Object.getOwnPropertyDescriptor(select?window.HTMLSelectElement.prototype:window.HTMLInputElement.prototype,'value').set.call(el,v);
    el.dispatchEvent(new window.Event(select?'change':'input',{bubbles:true}));
  });
  const selects=form.querySelectorAll('select');
  await change(selects[0],'a');await change(selects[1],'b');
  const nums=form.querySelectorAll('input[type=number]');
  await change(nums[1],'25');await change(nums[3],'10');
  await change(form.querySelector('[placeholder="#RRGGBB"]'),'#00aa44');
  await click('Save printed swatch',form);
  assert.match(document.body.textContent,/Printed swatches \(1\)/);
  await click('Inventory');await click('Color Blending');
  assert.match(document.body.textContent,/Observed #00AA44/);
  assert.match(document.body.textContent,/5g short/);
  assert.equal(localStorage.getItem(k.spools),before);
});

async function enterValue(input,value){
  await act(async()=>{
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new window.Event('input',{bubbles:true}));
  });
}
async function keyPress(el,key,shiftKey=false){
  await act(async()=>el.dispatchEvent(new window.KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true})));
}
test('Find spool clears old filters, focuses multi-term search and announces current section and sort',async()=>{
  await mount();
  await click('Dashboard');
  await click('Find spool');
  const input=document.querySelector('#inventory-search');
  assert.ok(document.activeElement===input,'Expected focus on input, got '+document.activeElement?.outerHTML.slice(0,100));
  assert.equal(document.querySelector('nav [aria-current=page]').textContent.trim(),'Inventory');
  await enterValue(input,'blue PLA #SPL0002');
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,1);
  assert.match(document.querySelector('#inventory-table tbody').textContent,/SPL-0002/);
  await click('Find spool');
  assert.equal(input.value,'');
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,2);
  const sort=document.querySelector('#inventory-table th[aria-sort]');
  const original=sort.getAttribute('aria-sort');
  await act(async()=>sort.querySelector('button').click());
  assert.notEqual(sort.getAttribute('aria-sort'),original);
});
test('Planned print and reserve include the exact boundary, reject invalid values and never deduct',async()=>{
  await mount();
  const [mass,reserve]=document.querySelectorAll('#inventory-filters fieldset input');
  await enterValue(mass,'780.5');
  await enterValue(reserve,'19.5');
  assert.match(document.querySelector('#inventory-table tbody').textContent,/0g spare/);
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,1);
  await enterValue(reserve,'19.51');
  assert.equal(document.querySelector('#inventory-table'),null);
  await enterValue(mass,'-20');
  assert.equal(mass.getAttribute('aria-invalid'),'true');
  await click('Clear weight');
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,2);
  assert.deepEqual(weights(),[20,800]);
});
test('Scale opens on gross weight, traps focus, rejects negative net, then Escape returns focus',async()=>{
  await mount();
  const trigger=document.querySelector('[aria-label="Weigh spool SPL-0001 on digital scale"]');
  trigger.focus();
  await act(async()=>trigger.click());
  const gross=document.getElementById('gross-scale-input');
  assert.ok(document.activeElement===gross,'Expected focus on gross, got '+document.activeElement?.outerHTML.slice(0,100));
  const first=document.querySelector('[aria-label="Close scale calculator"]');
  const submit=document.querySelector('[role=dialog] button[type=submit]');
  first.focus();
  await keyPress(first,'Tab',true);
  assert.ok(document.activeElement===submit,'Expected focus on submit, got '+document.activeElement?.outerHTML.slice(0,100));
  await keyPress(submit,'Tab');
  assert.ok(document.activeElement===first,'Expected focus on first, got '+document.activeElement?.outerHTML.slice(0,100));
  await enterValue(gross,'249');
  assert.ok(submit.disabled);
  assert.match(document.querySelector('[role=dialog] [role=alert]').textContent,/less than/);
  await keyPress(first,'Escape');
  assert.ok(document.activeElement===trigger,'Expected focus on trigger, got '+document.activeElement?.outerHTML.slice(0,100));
  assert.deepEqual(weights(),[20,800]);
});
test('Edit form supports keyboard cancellation and returns to the selected spool',async()=>{
  await mount();
  const trigger=document.querySelector('[aria-label="Edit spool SPL-0001"]');
  trigger.focus();
  await act(async()=>trigger.click());
  const brand=document.querySelector('#spool-brand');
  assert.ok(document.activeElement===brand,'Expected focus on brand, got '+document.activeElement?.outerHTML.slice(0,100));
  await enterValue(brand,'unsaved');
  await keyPress(brand,'Escape');
  assert.ok(document.activeElement===trigger,'Expected focus on trigger, got '+document.activeElement?.outerHTML.slice(0,100));
  assert.equal(JSON.parse(localStorage.getItem(k.spools))[0].brand,'B');
});

test('Changing sections preserves search, while dashboard shortcuts replace all old restrictions',async()=>{
  await mount();
  await enterValue(document.querySelector('#inventory-search'),'SPL-0002');
  await enterValue(document.querySelector('#inventory-filters fieldset input'),'799');
  await click('Dashboard');
  await click('Inventory');
  assert.equal(document.querySelector('#inventory-search').value,'SPL-0002');
  assert.equal(document.querySelector('#inventory-filters fieldset input').value,'799');
  await click('Dashboard');
  await click('Inspect low rolls');
  assert.equal(document.querySelector('#inventory-search').value,'');
  assert.equal(document.querySelector('#inventory-filters fieldset input').value,'');
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,1);
  assert.match(document.querySelector('#inventory-table tbody').textContent,/SPL-0001/);
  await click('Reset filters');
  assert.equal(document.querySelectorAll('#inventory-table tbody tr').length,2);
  assert.deepEqual(weights(),[20,800]);
});

test('Each main tab has exactly one current navigation control and leaves local stock unchanged',async()=>{
  await mount();
  const before=localStorage.getItem(k.spools);
  for(const section of ['Dashboard','Inventory','Usage','Costs','Locations','Color Blending','Sync Stations']){
    await click(section);
    const selected=document.querySelectorAll('nav [aria-current="page"]');
    assert.equal(selected.length,1);
    assert.equal(selected[0].textContent.trim(),section);
    assert.equal(localStorage.getItem(k.spools),before);
  }
});
