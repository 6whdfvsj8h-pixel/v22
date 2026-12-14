import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {SpoolRecord} from '../types';
import {printRequirement,matchesInventory} from './inventorySearch';
const roll={spoolCode:'SPL-0100',material:'PLA',colorName:'Blue',location:'Long Shelf',remainingWeightG:100,status:1} as SpoolRecord;
test('Tool numbers refer to real assigned bays and terms combine across fields',()=>{
  assert.equal(matchesInventory(roll,'Blue t8 pla',0,'T8'),true);
  assert.equal(matchesInventory({...roll,notes:'T8'},'T8',0,'T1'),false);
  assert.equal(matchesInventory(roll,'shelf SPL0100',100),true);
});
test('Print planning ignores finished and insufficient rolls and adds reserve exactly',()=>{
  assert.equal(matchesInventory({...roll,status:2},'',1),false);
  assert.equal(matchesInventory({...roll,location:'Finished'},'',1),false);
  assert.equal(matchesInventory(roll,'',100.01),false);
  assert.equal(printRequirement('0.1','0.2'),0.3);
  assert.equal(printRequirement('',''),0);
  for(const val of ['-1','0','NaN','1kg','1.223','1e5','10001'])assert.equal(printRequirement(val,''),null);
});
