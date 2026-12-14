import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpoolsFromCsv as parse, exportSpoolsToCsv, mergeSpoolInputWithExisting } from './filamentLogic';

test('CSV headings apply kg to remaining, initial and tare and accept explicit units', () => {
  const result = parse('Spool Code,Weight (kg),Initial Weight [kg],Tare (kg)\nA,0.317,0.5,0.125\nB,800g,1,250g\nC,0,1,0.2');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.spools.map(x=>[x.remainingWeightG,x.initialWeightG,x.emptySpoolWeightG,x.status]),
    [[317,500,125,1],[800,1000,250,1],[0,1000,200,2]]);
  assert.equal(parse('Spool Code,Initial Weight (g)\nA,500').spools[0].initialWeightG,500);
  assert.equal(parse('Spool Code,Weight (g)\nA,0.85 kg').spools[0].remainingWeightG,850);
});

test('CSV validation stops entire file and identifies invalid rows before import', () => {
  for (const [head, good, bad] of [
    ['Weight (kg)','0.317','10.001'], ['Weight (g)','800',''],
    ['Weight (g),Initial Weight (g)','300,500','800,500'],
    ['Entered Date','2024-02-29','2026-02-29'], ['Finished Date','2026-12-02','2026-02-31'],
    ['Last Dried Date','2026-03-31T00:00:00.123Z','2026-03-31junk'],
    ['Last Dried Date','2026-03-31','2026-03-31T25:15:00Z'],
    ['Color Hex','#abcdef','ZZZZZZ']
  ]) {
    const p=parse(`Spool Code,${head}\nA,${good}\nB,${bad}`);
    assert.equal(p.spools.length,0,head);
    assert.equal(p.errors.length,1,head);
    assert.match(p.errors[0], /row 2 .*line 3/i);
  }
  for(const unit of ['g/kg','oz','lb','mg']) {
    const invalid=parse(`Spool Code,Weight (${unit})\nA,0.8`);
    assert.equal(invalid.spools.length,0);
    assert.match(invalid.errors[0],/weight unit/);
  }
  const dup=parse('Spool Code,Notes\nA,"two\nlines"\n a ,duplicate');
  assert.equal(dup.spools.length,0);
  assert.match(dup.errors[0], /Duplicate.*line 4.*line 2/i);
});

test('1,200 rows preserve notes, dates, codes and weight across CSV export and re-import',()=>{
  const records=Array.from({length:1200},(_,index)=>{
    const spoolCode='SPL-'+String(index+1).padStart(4,'0');
    const row=parse(`Spool Code,Weight (kg),Notes,Last Dried Date\n${spoolCode},0.317,"£10, ""blue""\nspare",2026-03-31T14:00:00.000Z`).spools[0];
    return {...row,id:String(index),userId:'test',createdAt:'2026-01-01',updatedAt:'2026-03-31'};
  });
  const result=parse(exportSpoolsToCsv(records));
  assert.deepEqual(result.errors,[]);
  assert.equal(result.spools.length,1200);
  for(const [i,row] of result.spools.entries()){
    const {id,userId,createdAt,updatedAt,...expected}=records[i];
    assert.deepEqual(row,expected);
    assert.deepEqual(mergeSpoolInputWithExisting(records[i],row),expected);
  }
});
