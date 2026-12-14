import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FINISHED_ARCHIVE_HEADERS,
  isFinishedSpool,
  getFinishedSpools,
  formatFinishedSpoolsAsSheetRows,
  formatFinishedSpoolsForGoogleSheetsCsv,
  extractSpreadsheetIdFromInput,
} from './finishedArchive';
import {
  calculateNetRemainingWeight,
  estimateRemainingLengthMeters,
  getStockStatus,
  inferColorHexFromName,
  parseSpoolsFromCsv,
  exportSpoolsToCsv,
  computeInventoryMetrics,
  sanitizeSpoolInput,
  getNextSpoolNumber,
  getHighestSpoolNumber,
  extractSpoolNumber,
  toIsoDateOnly,
  resolveSpoolEnteredDate,
  resolveSpoolFinishedDate,
  calculateSpoolDaysLasted,
  normalizeLocationName,
  createEmptyH2SSlots,
  assignSpoolToH2SSlot,
  getLoadedSlotForSpool,
  buildDefaultH2SSlotMap,
  prepareUnloadedSpoolUpdate,
  applyHardwareSlotSwapOrUnload,
  syncH2SSlotMapWithSpools,
  getUnitLocationForH2SSlot,
  getContrastTextForHex,
  getFilamentFinishType,
  calculateSpoolConsumedGrams,
  computeUsageAnalytics,
  createUsageLogEntry,
  appendUsageLogEntry,
  createDefaultCostConfig,
  getBuiltInBrandMaterialDefaultGbp,
  getBrandMaterialDefaultPriceGbp,
  getEffectiveSpoolPriceGbp,
  setBrandMaterialDefaultPrice,
  setSpoolPriceOverride,
  calculateSpoolValuation,
  computeCostAnalytics,
  formatGbp,
  DEFAULT_STORAGE_LOCATIONS,
  buildLocationPresetsFromConfig,
  createEmptyP3CSlots,
  createDefaultP3CNozzles,
  assignSpoolToP3CTool,
  applyP3CToolSwapOrUnload,
  applyNonToolHardwareSlotSwapOrUnload,
  stampT6T8DryingCompletion,
  getLoadedP3CToolForSpool,
  syncP3CSlotMapWithSpools,
  buildDefaultP3CSlotMap,
  sanitizeP3CSlotMap,
  isSpoolInStaging,
  computeLifespanAnalytics,
  computeReorderList,
  formatReorderListAsText,
  formatReorderListAsCsv,
} from './filamentLogic';
import { generate100PrinterRoomSpools } from './sampleSpools';
import { SpoolRecord, P3CSlotMapState } from '../types';

test('calculateNetRemainingWeight subtracts empty spool tare weight accurately and clamps at 0', () => {
  assert.equal(calculateNetRemainingWeight(945, 250), 695);
  assert.equal(calculateNetRemainingWeight(180, 250), 0);
  assert.equal(calculateNetRemainingWeight(1250, 200), 1050);
});

test('getStockStatus classifies healthy, low, critical, and empty spools accurately (including status 2)', () => {
  assert.equal(getStockStatus(750, 1000, 'Long Shelf', 1), 'healthy');
  assert.equal(getStockStatus(220, 1000, 'Long Shelf', 1), 'low');
  assert.equal(getStockStatus(85, 1000, 'Long Shelf', 1), 'critical');
  assert.equal(getStockStatus(0, 1000, 'Long Shelf', 2), 'empty');
  assert.equal(getStockStatus(300, 1000, 'Long Shelf', 2), 'empty');
});

test('status automatically becomes 2 when remainingWeightG = 0, and remainingWeightG becomes 0 when status = 2', () => {
  const zeroWeightSpool = sanitizeSpoolInput({
    brand: 'Bambu Labs',
    material: 'PLA',
    colorName: 'Jade White',
    location: 'AMS1 - Slot 1',
    remainingWeightG: 0,
  }, 101);
  assert.equal(zeroWeightSpool.status, 2);
  assert.equal(zeroWeightSpool.remainingWeightG, 0);
  assert.equal(zeroWeightSpool.spoolCode, '101');

  const statusTwoSpool = sanitizeSpoolInput({
    brand: 'Polymaker',
    material: 'ASA',
    colorName: 'Black',
    location: 'Dresser',
    status: 2,
    remainingWeightG: 400,
  }, 102);
  assert.equal(statusTwoSpool.status, 2);
  assert.equal(statusTwoSpool.remainingWeightG, 0);
  assert.equal(statusTwoSpool.spoolCode, '102');
});

test('normalizeLocationName normalizes AMSHT variations to "AMS HT" to match imported CSV files', () => {
  assert.equal(normalizeLocationName('AMSHT'), 'AMS HT');
  assert.equal(normalizeLocationName('AMS HT'), 'AMS HT');
  assert.equal(normalizeLocationName('AMSHT - Slot 1'), 'AMS HT');
  assert.equal(normalizeLocationName('AMS HT - Slot 1'), 'AMS HT');
});

test('getNextSpoolNumber automatically generates the next sequential spool number', () => {
  assert.equal(getNextSpoolNumber([]), 1);
  assert.equal(getNextSpoolNumber([{ spoolCode: '1' }, { spoolCode: '42' }, { spoolCode: '100' }]), 101);
  assert.equal(getNextSpoolNumber([{ spoolCode: 'SP-005' }, { spoolCode: '12' }]), 13);
});

test('inferColorHexFromName maps common filament color names and preserves valid hex strings', () => {
  assert.equal(inferColorHexFromName('Galaxy Black'), '#18181B');
  assert.equal(inferColorHexFromName('Signal Orange'), '#EA580C');
  assert.equal(inferColorHexFromName('Custom Shade', '#ff5500'), '#FF5500');
});

test('estimateRemainingLengthMeters computes realistic 1.75mm PLA filament length', () => {
  const meters1kg = estimateRemainingLengthMeters(1000, 1.75, 'PLA');
  assert.ok(meters1kg >= 330 && meters1kg <= 340, `Expected ~335m, got ${meters1kg}m`);
  assert.equal(estimateRemainingLengthMeters(0, 1.75, 'PLA'), 0);
});

test('parseSpoolsFromCsv parses user spreadsheet headers including AMS HT, Status=2, and "remaing weight"', () => {
  const sampleCsv = [
    'Spool ID,Brand,Material,Color,Location,Status,Remaing Weight,Notes',
    '1,Bambu Labs,PLA Matte,Charcoal Black,AMS HT,1,640g,Calibrated X1C',
    '2,Prusament,PETG,Signal Orange,AMS1 - Slot 1,1,0.85 kg,Voron parts',
    '3,Polymaker,ASA,"Polylite, Jet Black",Long Shelf,2,0,Finished roll',
  ].join('\n');

  const result = parseSpoolsFromCsv(sampleCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(result.spools.length, 3);
  assert.equal(result.spools[0].spoolCode, '1');
  assert.equal(result.spools[0].location, 'AMS HT');
  assert.equal(result.spools[0].status, 1);
  assert.equal(result.spools[0].remainingWeightG, 640);
  assert.equal(result.spools[1].remainingWeightG, 850);
  assert.equal(result.spools[2].colorName, 'Polylite, Jet Black');
  assert.equal(result.spools[2].status, 2);
  assert.equal(result.spools[2].remainingWeightG, 0);
});

test('exportSpoolsToCsv and parseSpoolsFromCsv round-trip cleanly with Status and AMS HT', () => {
  const input = sanitizeSpoolInput({
    spoolCode: '42',
    brand: 'Prusament',
    material: 'PETG',
    colorName: 'Prusa Orange',
    colorHex: '#EA580C',
    location: 'AMS HT',
    status: 1,
    remainingWeightG: 512,
    initialWeightG: 1000,
    emptySpoolWeightG: 200,
    diameterMm: 1.75,
    nozzleTempC: '235-250',
    bedTempC: '70-80',
    notes: 'Round trip test, with comma',
    lastModifiedByDevice: 'Windows Laptop (Printer Room)',
  });

  const record: SpoolRecord = {
    ...input,
    id: 'doc-42',
    userId: 'user-1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const csv = exportSpoolsToCsv([record]);
  const parsed = parseSpoolsFromCsv(csv, 'Windows Laptop (Printer Room)');
  assert.equal(parsed.spools.length, 1);
  assert.equal(parsed.spools[0].spoolCode, '42');
  assert.equal(parsed.spools[0].location, 'AMS HT');
  assert.equal(parsed.spools[0].status, 1);
  assert.equal(parsed.spools[0].remainingWeightG, 512);
  assert.equal(parsed.spools[0].notes, 'Round trip test, with comma');
});

test('generate100PrinterRoomSpools generates 100 auto-numbered rolls with AMS HT and Status 2 for finished rolls', () => {
  const rolls = generate100PrinterRoomSpools('Mac Mini M4 (Desktop)');
  assert.equal(rolls.length, 100);
  assert.equal(rolls[0].spoolCode, '1');
  assert.equal(rolls[99].spoolCode, '100');
  assert.equal(getNextSpoolNumber(rolls), 101);

  const records: SpoolRecord[] = rolls.map((r, i) => ({
    ...r,
    id: `id-${i}`,
    userId: 'u1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));

  const metrics = computeInventoryMetrics(records);
  assert.equal(metrics.totalSpools, 100);
  assert.equal(metrics.activeSpools, 95);
  assert.equal(metrics.emptyCount, 5);

  const locNames = new Set(metrics.locationBreakdown.map((l) => l.location));
  assert.ok(locNames.has('AMS1 - Slot 1'));
  assert.ok(locNames.has('AMS2 - Slot 1'));
  assert.ok(locNames.has('AMS HT'));
  assert.ok(!locNames.has('AMSHT'));
  assert.ok(!locNames.has('AMSHT - Slot 1'));
  assert.ok(locNames.has('SUNLU S4 Drier - Slot 1'));
  assert.ok(locNames.has('Printer Shelf'));
  assert.ok(locNames.has('Long Shelf'));
  assert.ok(locNames.has('Dresser'));
  assert.ok(locNames.has('Floor'));
  assert.ok(locNames.has('Finished'));
});

test('assignSpoolToH2SSlot prevents assigning the same spool ID to two slots simultaneously and supports Clear / Unload', () => {
  let slots = createEmptyH2SSlots();
  slots = assignSpoolToH2SSlot(slots, 'A1', 'spool-001');
  slots = assignSpoolToH2SSlot(slots, 'B2', 'spool-002');
  assert.equal(slots.A1, 'spool-001');
  assert.equal(slots.B2, 'spool-002');
  assert.equal(getLoadedSlotForSpool(slots, 'spool-001'), 'A1');

  // Reassigning spool-001 to HT-1 must automatically clear A1
  slots = assignSpoolToH2SSlot(slots, 'HT-1', 'spool-001');
  assert.equal(slots.A1, null);
  assert.equal(slots['HT-1'], 'spool-001');
  assert.equal(getLoadedSlotForSpool(slots, 'spool-001'), 'HT-1');

  // Clearing HT-1 unloads the spool
  slots = assignSpoolToH2SSlot(slots, 'HT-1', null);
  assert.equal(slots['HT-1'], null);
  assert.equal(getLoadedSlotForSpool(slots, 'spool-001'), null);

  // buildDefaultH2SSlotMap populates unique active spools across all 9 slots
  const rolls = generate100PrinterRoomSpools('Mac Mini M4 (Desktop)');
  const records: SpoolRecord[] = rolls.map((r, i) => ({
    ...r,
    id: `spool-${String(i + 1).padStart(3, '0')}`,
    userId: 'u1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));
  const defaultMap = buildDefaultH2SSlotMap(records);
  const assignedIds = Object.values(defaultMap.slots).filter(Boolean) as string[];
  assert.equal(assignedIds.length, 9);
  assert.equal(new Set(assignedIds).size, 9);
});

test('prepareUnloadedSpoolUpdate updates location and remaining weight and sets status 2 when weight is 0 or Finished', () => {
  const sampleSpool: SpoolRecord = {
    id: 'spool-001',
    userId: 'u1',
    spoolCode: '1',
    brand: 'Bambu Labs',
    material: 'PLA Basic',
    colorName: 'Jade White',
    colorHex: '#FFFFFF',
    location: 'AMS1 - Slot 1',
    status: 1,
    remainingWeightG: 720,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '190-230',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  // Unloading to Long Shelf with 480g remaining keeps status 1
  const shelfUnload = prepareUnloadedSpoolUpdate(
    sampleSpool,
    'Long Shelf',
    480,
    'Windows Laptop (Printer Room)'
  );
  assert.equal(shelfUnload.location, 'Long Shelf');
  assert.equal(shelfUnload.remainingWeightG, 480);
  assert.equal(shelfUnload.status, 1);
  assert.equal(shelfUnload.lastModifiedByDevice, 'Windows Laptop (Printer Room)');

  // Unloading with 0g remaining automatically marks status 2 (Finished)
  const zeroWeightUnload = prepareUnloadedSpoolUpdate(
    sampleSpool,
    'Long Shelf',
    0,
    'Windows Laptop (Printer Room)'
  );
  assert.equal(zeroWeightUnload.remainingWeightG, 0);
  assert.equal(zeroWeightUnload.status, 2);

  // Unloading to Finished location automatically sets weight 0 and status 2
  const finishedLocUnload = prepareUnloadedSpoolUpdate(
    sampleSpool,
    'Finished',
    120,
    'Mac Mini M4 (Desktop)'
  );
  assert.equal(finishedLocUnload.location, 'Finished');
  assert.equal(finishedLocUnload.remainingWeightG, 0);
  assert.equal(finishedLocUnload.status, 2);
});

test('syncH2SSlotMapWithSpools syncs AMS 2 Pro Unit A with AMS1, Unit B with AMS2, and AMS HT with AMS HT', () => {
  assert.equal(getUnitLocationForH2SSlot('A1'), 'AMS1');
  assert.equal(getUnitLocationForH2SSlot('A4'), 'AMS1');
  assert.equal(getUnitLocationForH2SSlot('B1'), 'AMS2');
  assert.equal(getUnitLocationForH2SSlot('B4'), 'AMS2');
  assert.equal(getUnitLocationForH2SSlot('HT-1'), 'AMS HT');

  const makeSpool = (id: string, code: string, location: string): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand: 'Bambu Labs',
    material: 'PLA',
    colorName: 'White',
    colorHex: '#FFFFFF',
    location,
    status: 1,
    remainingWeightG: 800,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    makeSpool('s-a1', '10', 'AMS1'),
    makeSpool('s-a2', '11', 'AMS1'),
    makeSpool('s-a3', '12', 'AMS1'),
    makeSpool('s-a4', '13', 'AMS1'),
    makeSpool('s-b1', '20', 'AMS2'),
    makeSpool('s-b2', '21', 'AMS2'),
    makeSpool('s-b3', '22', 'AMS2'),
    makeSpool('s-b4', '23', 'AMS2'),
    makeSpool('s-ht', '30', 'AMS HT'),
    makeSpool('s-shelf', '40', 'Long Shelf'),
  ];

  // Even if raw map had stale or shelf spools in slots, syncH2SSlotMapWithSpools populates A1-A4 from AMS1, B1-B4 from AMS2, and HT-1 from AMS HT
  const synced = syncH2SSlotMapWithSpools(
    {
      slots: {
        A1: 's-shelf',
        A2: null,
        A3: null,
        A4: null,
        B1: null,
        B2: null,
        B3: null,
        B4: null,
        'HT-1': null,
      },
    },
    spools
  );

  assert.deepEqual(
    [synced.slots.A1, synced.slots.A2, synced.slots.A3, synced.slots.A4],
    ['s-a1', 's-a2', 's-a3', 's-a4']
  );
  assert.deepEqual(
    [synced.slots.B1, synced.slots.B2, synced.slots.B3, synced.slots.B4],
    ['s-b1', 's-b2', 's-b3', 's-b4']
  );
  assert.equal(synced.slots['HT-1'], 's-ht');

  // If s-a2 is unloaded to Long Shelf and A2 is cleared, A2 remains null while A1, A3, A4 keep s-a1, s-a3, s-a4
  const afterUnloadSpools = spools.map((s) =>
    s.id === 's-a2' ? { ...s, location: 'Long Shelf' } : s
  );
  const afterUnloadMap = syncH2SSlotMapWithSpools(
    {
      ...synced,
      slots: {
        ...synced.slots,
        A2: null,
      },
    },
    afterUnloadSpools
  );
  assert.equal(afterUnloadMap.slots.A1, 's-a1');
  assert.equal(afterUnloadMap.slots.A2, null);
  assert.equal(afterUnloadMap.slots.A3, 's-a3');
  assert.equal(afterUnloadMap.slots.A4, 's-a4');
});

test('applyHardwareSlotSwapOrUnload preserves outgoing spool location & weight when swapping in AMS1, AMS2, AMS HT, or SUNLU S4 Drier', () => {
  const makeSpool = (id: string, code: string, location: string, weight: number): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand: 'Bambu Labs',
    material: 'PLA',
    colorName: 'Black',
    colorHex: '#18181B',
    location,
    status: 1,
    remainingWeightG: weight,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const initialSpools: SpoolRecord[] = [
    makeSpool('s-a1', '1', 'AMS1', 740),
    makeSpool('s-drier1', '9', 'SUNLU S4 Drier - Slot 1', 820),
    makeSpool('s-shelf', '15', 'Printer Shelf', 910),
  ];

  const initialMap = syncH2SSlotMapWithSpools(
    {
      slots: {
        A1: 's-a1',
        A2: null,
        A3: null,
        A4: null,
        B1: null,
        B2: null,
        B3: null,
        B4: null,
        'HT-1': null,
      },
    },
    initialSpools
  );

  // 1. Swap s-a1 out of A1 to 'Dresser' with updated weight 450g, and swap in s-shelf (#15)
  const amsSwap = applyHardwareSlotSwapOrUnload({
    spools: initialSpools,
    slotMap: initialMap,
    h2sSlotId: 'A1',
    outgoingSpool: initialSpools[0],
    outgoingNewLocation: 'Dresser',
    outgoingNewRemainingWeightG: 450,
    replacementSpoolId: 's-shelf',
    deviceName: 'Windows Laptop (Printer Room)',
  });

  const updatedOutgoingAms = amsSwap.nextSpools.find((s) => s.id === 's-a1')!;
  const updatedIncomingAms = amsSwap.nextSpools.find((s) => s.id === 's-shelf')!;
  assert.equal(updatedOutgoingAms.location, 'Dresser');
  assert.equal(updatedOutgoingAms.remainingWeightG, 450);
  assert.equal(updatedIncomingAms.location, 'AMS1');
  assert.equal(amsSwap.nextSlotMap.slots.A1, 's-shelf');

  // 2. Swap s-drier1 out of 'SUNLU S4 Drier - Slot 1' to 'Printer Shelf' with updated weight 610g, and swap in s-a1 (#1)
  const drierSwap = applyHardwareSlotSwapOrUnload({
    spools: amsSwap.nextSpools,
    slotMap: amsSwap.nextSlotMap,
    h2sSlotId: null,
    slotTargetLocation: 'SUNLU S4 Drier - Slot 1',
    outgoingSpool: initialSpools[1],
    outgoingNewLocation: 'Printer Shelf',
    outgoingNewRemainingWeightG: 610,
    replacementSpoolId: 's-a1',
    deviceName: 'Windows Laptop (Printer Room)',
  });

  const updatedOutgoingDrier = drierSwap.nextSpools.find((s) => s.id === 's-drier1')!;
  const updatedIncomingDrier = drierSwap.nextSpools.find((s) => s.id === 's-a1')!;
  assert.equal(updatedOutgoingDrier.location, 'Printer Shelf');
  assert.equal(updatedOutgoingDrier.remainingWeightG, 610);
  assert.equal(updatedIncomingDrier.location, 'SUNLU S4 Drier - Slot 1');
});

test('getContrastTextForHex and getFilamentFinishType classify filament visuals accurately', () => {
  assert.equal(getContrastTextForHex('#FFFFFF'), 'dark');
  assert.equal(getContrastTextForHex('#FACC15'), 'dark');
  assert.equal(getContrastTextForHex('#18181B'), 'light');
  assert.equal(getContrastTextForHex('#1E40AF'), 'light');

  assert.equal(getFilamentFinishType('PA-CF', 'Carbon Black'), 'cf');
  assert.equal(getFilamentFinishType('PLA Silk', 'Dual Gold Silver'), 'silk');
  assert.equal(getFilamentFinishType('PETG', 'Translucent Teal'), 'translucent');
  assert.equal(getFilamentFinishType('PLA Matte', 'Charcoal'), 'matte');
  assert.equal(getFilamentFinishType('PLA Basic', 'Jade White'), 'standard');
});

test('computeUsageAnalytics aggregates brand consumption, finished roll counts, most used colours, and backup-aware low-stock watch list across ALL, ACTIVE, and FINISHED scopes', () => {
  const makeSpool = (
    id: string,
    code: string,
    brand: string,
    material: string,
    colorName: string,
    colorHex: string,
    location: string,
    remainingWeightG: number,
    status: number = 1,
    initialWeightG: number = 1000
  ): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand,
    material,
    colorName,
    colorHex,
    location,
    status,
    remainingWeightG,
    initialWeightG,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    // Bambu Labs: 1 finished roll (1000g used) + 1 low roll (880g used, 120g left) + 1 fresh backup roll (100g used, 900g left) = 1980g consumed
    makeSpool('s1', '1', 'Bambu Labs', 'PLA Matte', 'Charcoal Black', '#18181B', 'Finished', 0, 2, 1000),
    makeSpool('s2', '2', 'Bambu Labs', 'PLA Matte', 'Charcoal Black', '#18181B', 'AMS1', 120, 1, 1000),
    makeSpool('s3', '3', 'Bambu Labs', 'PLA Matte', 'Charcoal Black', '#18181B', 'Long Shelf', 900, 1, 1000),
    // Polymaker: 1 finished roll (1000g used) + 1 low roll with NO backup (810g used, 190g left) = 1810g consumed
    makeSpool('s4', '4', 'Polymaker', 'ASA', 'Signal Orange', '#EA580C', 'Finished', 0, 2, 1000),
    makeSpool('s5', '5', 'Polymaker', 'PETG', 'Teal Blue', '#0D9488', 'AMS2', 190, 1, 1000),
  ];

  assert.equal(calculateSpoolConsumedGrams(spools[0]), 1000);
  assert.equal(calculateSpoolConsumedGrams(spools[1]), 880);
  assert.equal(calculateSpoolConsumedGrams(spools[2]), 100);

  // 1. ALL scope
  const allUsage = computeUsageAnalytics(spools, 'ALL', 'ALL');
  assert.equal(allUsage.totalSpoolsInScope, 5);
  assert.equal(allUsage.activeRollsInScope, 3);
  assert.equal(allUsage.finishedRollsInScope, 2);
  assert.equal(allUsage.totalConsumedGrams, 1000 + 880 + 100 + 1000 + 810); // 3790g
  assert.equal(allUsage.mostUsedBrand?.brand, 'Bambu Labs');
  assert.equal(allUsage.mostUsedBrand?.consumedGrams, 1980);
  assert.equal(allUsage.mostUsedBrand?.finishedRolls, 1);
  assert.equal(allUsage.mostUsedBrand?.activeRolls, 2);

  assert.equal(allUsage.mostUsedColor?.colorName, 'Charcoal Black');
  assert.equal(allUsage.mostUsedColor?.consumedGrams, 1980);
  assert.equal(allUsage.mostUsedColor?.totalRolls, 3);

  // Low-stock watch list: s5 (Teal Blue, 190g, 0 backups) should sort ahead of s2 (Charcoal Black, 120g, 1 backup on Long Shelf)
  assert.equal(allUsage.lowStockWatchList.length, 2);
  assert.equal(allUsage.reorderNeededCount, 1);
  assert.equal(allUsage.lowStockWatchList[0].spool.id, 's5');
  assert.equal(allUsage.lowStockWatchList[0].backupCount, 0);
  assert.equal(allUsage.lowStockWatchList[1].spool.id, 's2');
  assert.equal(allUsage.lowStockWatchList[1].backupCount, 1);
  assert.deepEqual(allUsage.lowStockWatchList[1].backupLocations, ['Long Shelf']);

  // 2. ACTIVE scope only
  const activeUsage = computeUsageAnalytics(spools, 'ACTIVE', 'ALL');
  assert.equal(activeUsage.totalSpoolsInScope, 3);
  assert.equal(activeUsage.finishedRollsInScope, 0);
  assert.equal(activeUsage.totalConsumedGrams, 880 + 100 + 810); // 1790g

  // 3. FINISHED scope only
  const finishedUsage = computeUsageAnalytics(spools, 'FINISHED', 'ALL');
  assert.equal(finishedUsage.totalSpoolsInScope, 2);
  assert.equal(finishedUsage.activeRollsInScope, 0);
  assert.equal(finishedUsage.totalConsumedGrams, 2000);

  // 4. Usage log entry helper
  const entry = createUsageLogEntry({
    spool: spools[1],
    previousWeightG: 120,
    newWeightG: 95,
    source: 'Quick Deduct',
    timestamp: '2026-11-15T12:00:00.000Z',
  });
  assert.ok(entry);
  assert.equal(entry.gramsUsed, 25);
  assert.equal(entry.remainingAfterG, 95);
  const logList = appendUsageLogEntry([], entry);
  assert.equal(logList.length, 1);
  assert.equal(logList[0].spoolCode, '2');

  // Increasing weight (e.g. restocking/editing up) does not create a consumption log entry
  const ignoredEntry = createUsageLogEntry({
    spool: spools[1],
    previousWeightG: 120,
    newWeightG: 500,
    source: 'Spool Edit',
  });
  assert.equal(ignoredEntry, null);
});

test('cost valuation engine resolves Brand + Material GBP defaults, individual spool sale overrides, and proportional current vs consumed value across ALL, ACTIVE, and FINISHED scopes', () => {
  const makeSpool = (
    id: string,
    code: string,
    brand: string,
    material: string,
    colorName: string,
    location: string,
    remainingWeightG: number,
    status: number = 1,
    initialWeightG: number = 1000
  ): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand,
    material,
    colorName,
    colorHex: '#18181B',
    location,
    status,
    remainingWeightG,
    initialWeightG,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    // Spool #1: Bambu Labs PLA Matte, 500g remaining of 1000g (50% left) -> default £16.99
    makeSpool('s1', '1', 'Bambu Labs', 'PLA Matte', 'Charcoal Black', 'AMS1', 500, 1, 1000),
    // Spool #2: Bambu Labs PLA Matte, 800g remaining of 1000g (80% left) -> will get sale override £12.00
    makeSpool('s2', '2', 'Bambu Labs', 'PLA Matte', 'Jade White', 'Long Shelf', 800, 1, 1000),
    // Spool #3: Prusament PETG, Finished (0g remaining) -> default £26.99
    makeSpool('s3', '3', 'Prusament', 'PETG', 'Signal Orange', 'Finished', 0, 2, 1000),
  ];

  assert.equal(formatGbp(16.99), '£16.99');
  assert.equal(getBuiltInBrandMaterialDefaultGbp('Bambu Labs', 'PLA Matte'), 16.99);
  assert.equal(getBuiltInBrandMaterialDefaultGbp('Prusament', 'PETG'), 26.99);

  let config = createDefaultCostConfig(spools);
  assert.equal(getBrandMaterialDefaultPriceGbp('Bambu Labs', 'PLA Matte', config), 16.99);

  // Set a sale price override of £12.00 on Spool #2
  config = setSpoolPriceOverride(config, '2', 12.0, 'Bambu Labs', 'PLA Matte');
  assert.equal(getEffectiveSpoolPriceGbp(spools[0], config), 16.99);
  assert.equal(getEffectiveSpoolPriceGbp(spools[1], config), 12.0);

  // Check proportional valuation of Spool #1 (50% remaining of £16.99 = £8.50 current, £8.49 consumed)
  const val1 = calculateSpoolValuation(spools[0], config);
  assert.equal(val1.initialValueGbp, 16.99);
  assert.equal(val1.currentValueGbp, 8.5);
  assert.equal(val1.consumedValueGbp, 8.49);
  assert.equal(val1.hasCustomOverride, false);

  // Check proportional valuation of Spool #2 (80% remaining of £12.00 sale price = £9.60 current, £2.40 consumed)
  const val2 = calculateSpoolValuation(spools[1], config);
  assert.equal(val2.initialValueGbp, 12.0);
  assert.equal(val2.currentValueGbp, 9.6);
  assert.equal(val2.consumedValueGbp, 2.4);
  assert.equal(val2.hasCustomOverride, true);
  assert.equal(val2.discountDeltaGbp, 4.99);

  // Check valuation of Finished Spool #3 (0% remaining of £26.99 = £0.00 current, £26.99 consumed)
  const val3 = calculateSpoolValuation(spools[2], config);
  assert.equal(val3.initialValueGbp, 26.99);
  assert.equal(val3.currentValueGbp, 0);
  assert.equal(val3.consumedValueGbp, 26.99);

  // Updating Brand+Material default for Bambu Labs PLA Matte to £18.00 updates Spool #1 while keeping Spool #2 pinned at £12.00
  config = setBrandMaterialDefaultPrice(config, 'Bambu Labs', 'PLA Matte', 18.0);
  assert.equal(getEffectiveSpoolPriceGbp(spools[0], config), 18.0);
  assert.equal(getEffectiveSpoolPriceGbp(spools[1], config), 12.0);

  // Aggregate across ALL, ACTIVE, and FINISHED scopes
  const allCost = computeCostAnalytics(spools, config, 'ALL', 'ALL');
  assert.equal(allCost.totalSpoolsInScope, 3);
  assert.equal(allCost.totalInitialSpendGbp, 56.99);
  assert.equal(allCost.totalCurrentValueGbp, 18.6);
  assert.equal(allCost.totalConsumedValueGbp, 38.39);
  assert.equal(allCost.customOverrideCount, 1);
  assert.equal(allCost.totalDiscountSavingsGbp, 6.0); // £18.00 default - £12.00 sale override

  const activeCost = computeCostAnalytics(spools, config, 'ACTIVE', 'ALL');
  assert.equal(activeCost.totalSpoolsInScope, 2);
  assert.equal(activeCost.totalInitialSpendGbp, 30.0);
  assert.equal(activeCost.totalCurrentValueGbp, 18.6);
  assert.equal(activeCost.totalConsumedValueGbp, 11.4);

  const finishedCost = computeCostAnalytics(spools, config, 'FINISHED', 'ALL');
  assert.equal(finishedCost.totalSpoolsInScope, 1);
  assert.equal(finishedCost.totalInitialSpendGbp, 26.99);
  assert.equal(finishedCost.totalCurrentValueGbp, 0);
  assert.equal(finishedCost.totalConsumedValueGbp, 26.99);

  // Resetting Spool #2 override snaps it back to the £18.00 Brand+Material default
  config = setSpoolPriceOverride(config, '2', null);
  assert.equal(getEffectiveSpoolPriceGbp(spools[1], config), 18.0);

  // Pre-setting a default price for a Brand + Material with 0 spools in catalog still surfaces in brandMaterialTable
  config = setBrandMaterialDefaultPrice(config, 'Elegoo', 'ASA', 14.49);
  const withPreset = computeCostAnalytics(spools, config, 'ALL', 'ALL');
  const elegooRow = withPreset.brandMaterialTable.find((r) => r.key === 'elegoo::asa');
  assert.ok(elegooRow);
  assert.equal(elegooRow.defaultPriceGbp, 14.49);
  assert.equal(elegooRow.totalRolls, 0);
});

test('H3C 9-tool slot map initializes with Tools T1-T9, default 0.4mm Hardened nozzles, and T8 2.85mm TPU nozzle', () => {
  const emptySlots = createEmptyP3CSlots();
  assert.deepEqual(Object.keys(emptySlots), ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
  assert.equal(emptySlots.T1, null);
  assert.equal(emptySlots.T9, null);

  const defaultNozzles = createDefaultP3CNozzles();
  assert.deepEqual(Object.keys(defaultNozzles), ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
  assert.equal(defaultNozzles.T1, '0.4mm Hardened');
  assert.equal(defaultNozzles.T8, '0.4mm (2.85mm)');
  assert.equal(defaultNozzles.T9, '0.4mm Hardened');

  const defaultMap = buildDefaultP3CSlotMap([]);
  assert.equal(defaultMap.unitStatus, 'Ready');
  assert.equal(Object.keys(defaultMap.slots).length, 9);
  assert.equal(Object.keys(defaultMap.nozzles).length, 9);
});

test('assignSpoolToP3CTool loads, swaps, and clears tools without deleting or corrupting records', () => {
  let map = buildDefaultP3CSlotMap([]);

  // Load spool-001 into T1
  map = assignSpoolToP3CTool(map, 'T1', 'spool-001');
  assert.equal(map.slots.T1, 'spool-001');
  assert.equal(getLoadedP3CToolForSpool(map.slots, 'spool-001'), 'T1');

  // Load spool-002 into T2
  map = assignSpoolToP3CTool(map, 'T2', 'spool-002');
  assert.equal(map.slots.T2, 'spool-002');

  // Moving spool-001 to T3 clears it from T1 (no duplicate assignments)
  map = assignSpoolToP3CTool(map, 'T3', 'spool-001');
  assert.equal(map.slots.T1, null);
  assert.equal(map.slots.T3, 'spool-001');
  assert.equal(getLoadedP3CToolForSpool(map.slots, 'spool-001'), 'T3');

  // Clearing T3 leaves T3 empty
  map = assignSpoolToP3CTool(map, 'T3', null);
  assert.equal(map.slots.T3, null);
  assert.equal(getLoadedP3CToolForSpool(map.slots, 'spool-001'), null);
});

test('isSpoolInStaging identifies spools not loaded into active P3C tools', () => {
  const dummySpool1: SpoolRecord = {
    id: 'spool-001',
    userId: 'user1',
    spoolCode: '001',
    brand: 'Bambu Labs',
    material: 'PLA Basic',
    colorName: 'Jade White',
    colorHex: '#FFFFFF',
    location: 'Staging',
    status: 1,
    remainingWeightG: 850,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '220',
    bedTempC: '55',
    notes: '',
    lastModifiedByDevice: 'Mac',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const dummySpool2: SpoolRecord = {
    ...dummySpool1,
    id: 'spool-002',
    spoolCode: '002',
    location: 'Tool 1',
  };

  const dummyFinishedSpool: SpoolRecord = {
    ...dummySpool1,
    id: 'spool-003',
    spoolCode: '003',
    status: 2, // Finished / inactive
  };

  const map: P3CSlotMapState = {
    slots: {
      T1: 'spool-002',
      T2: null,
      T3: null,
      T4: null,
      T5: null,
      T6: null,
      T7: null,
      T8: null,
      T9: null,
    },
    nozzles: createDefaultP3CNozzles(),
    unitStatus: 'Ready',
  };

  // spool-001 is active and not in T1-T9 -> In Staging
  assert.equal(isSpoolInStaging(dummySpool1, map), true);

  // spool-002 is active and loaded in T1 -> Not in Staging
  assert.equal(isSpoolInStaging(dummySpool2, map), false);

  // dummyFinishedSpool has status 0 -> Not in Staging
  assert.equal(isSpoolInStaging(dummyFinishedSpool, map), false);
});

test('sanitizeP3CSlotMap drops missing or deleted spools while keeping valid loaded tools intact', () => {
  const activeSpool: SpoolRecord = {
    id: 'spool-001',
    userId: 'user1',
    spoolCode: '001',
    brand: 'Bambu Labs',
    material: 'PETG-HF',
    colorName: 'Black',
    colorHex: '#000000',
    location: 'Tool 1',
    status: 1,
    remainingWeightG: 700,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '250',
    bedTempC: '70',
    notes: '',
    lastModifiedByDevice: 'Mac',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const rawMap: Partial<P3CSlotMapState> = {
    slots: {
      T1: 'spool-001',
      T2: 'nonexistent-id', // deleted from catalog
      T3: null,
      T4: null,
      T5: null,
      T6: null,
      T7: null,
      T8: null,
      T9: null,
    },
    nozzles: {
      ...createDefaultP3CNozzles(),
      T1: '0.6mm Hardened',
    },
    unitStatus: 'Drying',
  };

  const sanitized = sanitizeP3CSlotMap(rawMap, [activeSpool]);
  assert.equal(sanitized.slots.T1, 'spool-001');
  assert.equal(sanitized.slots.T2, null);
  assert.equal(sanitized.nozzles.T1, '0.6mm Hardened');
  assert.equal(sanitized.nozzles.T2, '0.4mm Hardened');
  assert.equal(sanitized.unitStatus, 'Drying');
});

test('Never-reuse spool numbering preserves high-water mark after archived/deleted spools leave inventory', () => {
  const remainingSpools = [
    { spoolCode: 'SPL-0001' },
    { spoolCode: 'SPL-0042' },
  ];
  assert.equal(extractSpoolNumber('SPL-0105'), 105);
  assert.equal(extractSpoolNumber('42'), 42);
  assert.equal(getHighestSpoolNumber(remainingSpools, 105), 105);
  // Even though SPL-0105 was archived and deleted, the next spool number must be 106
  assert.equal(getNextSpoolNumber(remainingSpools, 105), 106);
  // If a higher spool exists in current inventory than the persisted floor, inventory wins
  assert.equal(getNextSpoolNumber([{ spoolCode: 'SPL-0120' }], 105), 121);
});

test('Finished archive utilities export only Finished spools in Google Sheets row & CSV formats', () => {
  const activeSpool: SpoolRecord = {
    id: 'sp-active',
    userId: 'u1',
    spoolCode: 'SPL-0010',
    brand: 'Bambu Labs',
    material: 'PLA',
    colorName: 'Jade White',
    colorHex: '#FFFFFF',
    location: 'Long Shelf',
    status: 1,
    remainingWeightG: 650,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: 'Active roll',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const finishedSpool: SpoolRecord = {
    ...activeSpool,
    id: 'sp-fin',
    spoolCode: 'SPL-0011',
    colorName: 'Matte Charcoal, "Special"',
    colorHex: '#27272A',
    location: 'Finished',
    status: 2,
    remainingWeightG: 0,
    notes: '=SUM(A1:A2) printed great, zero tangles',
    lastDriedDate: '2026-11-20T10:00:00.000Z',
  };

  assert.equal(isFinishedSpool(activeSpool), false);
  assert.equal(isFinishedSpool(finishedSpool), true);

  const finishedList = getFinishedSpools([activeSpool, finishedSpool]);
  assert.equal(finishedList.length, 1);
  assert.equal(finishedList[0].spoolCode, 'SPL-0011');

  const rows = formatFinishedSpoolsAsSheetRows(
    [activeSpool, finishedSpool],
    null,
    '2026-12-08T12:00:00.000Z'
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].length, FINISHED_ARCHIVE_HEADERS.length);
  assert.equal(FINISHED_ARCHIVE_HEADERS.length, 18);
  assert.equal(FINISHED_ARCHIVE_HEADERS[15], 'Date Entered');
  assert.equal(FINISHED_ARCHIVE_HEADERS[16], 'Date Finished');
  assert.equal(FINISHED_ARCHIVE_HEADERS[17], 'Days Lasted');
  assert.equal(rows[0][0], 'SPL-0011');
  assert.equal(rows[0][11], '2026-11-20');
  // Formula-leading note should be neutralized with a leading apostrophe
  assert.equal(String(rows[0][12]).startsWith("'="), true);
  assert.equal(rows[0][14], '2026-12-08');
  // Columns P-R fall back cleanly to createdAt / updatedAt when explicit dates are absent
  assert.equal(rows[0][15], '2026-01-01');
  assert.equal(rows[0][16], '2026-01-01');
  assert.equal(rows[0][17], 0);

  const csv = formatFinishedSpoolsForGoogleSheetsCsv(
    [activeSpool, finishedSpool],
    null,
    '2026-12-08T12:00:00.000Z',
    true
  );
  assert.equal(csv.startsWith('\uFEFFSpool Code,Brand,Material'), true);
  assert.equal(csv.includes('Archived At,Date Entered,Date Finished,Days Lasted'), true);
  assert.equal(csv.includes('"Matte Charcoal, ""Special"""'), true);
  assert.equal(csv.includes('SPL-0010'), false);
});

test('Spool lifespan date resolution, UTC calendar-day duration, and unload auto-stamping work accurately', () => {
  assert.equal(toIsoDateOnly({ seconds: Date.UTC(2026, 9, 15) / 1000 }), '2026-10-15');
  assert.equal(calculateSpoolDaysLasted('2026-10-01', '2026-10-31'), 30);
  assert.equal(calculateSpoolDaysLasted('2026-10-31', '2026-10-31'), 0);
  assert.equal(calculateSpoolDaysLasted('2026-10-31', '2026-10-01'), null);

  const spoolWithExplicitDates: SpoolRecord = {
    id: 'sp-life',
    userId: 'u1',
    spoolCode: 'SPL-0055',
    brand: 'Bambu Labs',
    material: 'PLA Matte',
    colorName: 'Charcoal',
    colorHex: '#27272A',
    location: 'AMS1',
    status: 1,
    remainingWeightG: 400,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    enteredDate: '2026-11-01',
    finishedDate: null,
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z',
  };

  assert.equal(resolveSpoolEnteredDate(spoolWithExplicitDates), '2026-11-01');
  assert.equal(resolveSpoolFinishedDate(spoolWithExplicitDates), '');

  const unloadedToFinished = prepareUnloadedSpoolUpdate(
    spoolWithExplicitDates,
    'Finished',
    0,
    'Windows Laptop (Printer Room)',
    '2026-12-08T08:00:00.000Z'
  );
  assert.equal(unloadedToFinished.status, 2);
  assert.equal(unloadedToFinished.finishedDate, '2026-12-08');

  const archivedRows = formatFinishedSpoolsAsSheetRows(
    [{ ...spoolWithExplicitDates, ...unloadedToFinished }],
    null,
    '2026-12-08T12:00:00.000Z'
  );
  assert.equal(archivedRows[0][15], '2026-11-01');
  assert.equal(archivedRows[0][16], '2026-12-08');
  assert.equal(archivedRows[0][17], 37);

  // Reactivating a finished spool clears finishedDate back to null
  const reactivated = prepareUnloadedSpoolUpdate(
    { ...spoolWithExplicitDates, ...unloadedToFinished },
    'Long Shelf',
    250,
    'Mac Mini M4 (Desktop)',
    '2026-12-09T08:00:00.000Z'
  );
  assert.equal(reactivated.status, 1);
  assert.equal(reactivated.finishedDate, null);
});

test('extractSpreadsheetIdFromInput parses full Google Sheets URLs and raw IDs', () => {
  assert.equal(
    extractSpreadsheetIdFromInput('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'),
    '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
  );
  assert.equal(
    extractSpreadsheetIdFromInput('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'),
    '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
  );
  assert.equal(extractSpreadsheetIdFromInput('not a valid id'), null);
});

test('applyP3CToolSwapOrUnload empties tool cleanly without bounce-back, swaps atomically, stamps T6/T8 drying dates, and enforces T8 2.85mm TPU 75A guard', () => {
  const makeSpool = (
    id: string,
    code: string,
    location: string,
    remainingWeightG: number,
    overrides: Partial<SpoolRecord> = {}
  ): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand: 'Bambu Labs',
    material: 'PLA Matte',
    colorName: 'Charcoal',
    colorHex: '#27272A',
    location,
    status: 1,
    remainingWeightG,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '205-225',
    bedTempC: '55-65',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    lastDriedDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const spools: SpoolRecord[] = [
    makeSpool('sp-t1', '10', 'Tool 1', 720),
    makeSpool('sp-t6', '11', 'Tool 6', 650),
    makeSpool('sp-shelf', '12', 'Long Shelf', 950),
    makeSpool('sp-tpu285', '13', 'Printer Shelf', 880, {
      material: 'TPU 75A',
      colorName: 'Black',
      diameterMm: 2.85,
    }),
  ];

  const baseMap: P3CSlotMapState = syncP3CSlotMapWithSpools(
    {
      slots: { ...createEmptyP3CSlots(), T1: 'sp-t1', T6: 'sp-t6' },
      nozzles: createDefaultP3CNozzles(),
      unitStatus: 'Drying',
    },
    spools
  );

  // 1. Alter location to 'Dresser' and click "Leave Tool Empty" on T1
  const leaveEmpty = applyP3CToolSwapOrUnload({
    spools,
    slotMap: baseMap,
    toolId: 'T1',
    outgoingSpool: spools[0],
    outgoingNewLocation: 'Dresser',
    outgoingNewRemainingWeightG: 680,
    replacementSpoolId: null,
    deviceName: 'Mac Mini M4 (Desktop)',
    nowIso: '2026-12-08T10:00:00.000Z',
  });

  assert.equal(leaveEmpty.nextSlotMap.slots.T1, null);
  const movedT1 = leaveEmpty.nextSpools.find((s) => s.id === 'sp-t1')!;
  assert.equal(movedT1.location, 'Dresser');
  assert.equal(movedT1.remainingWeightG, 680);
  // Re-running sanitizeP3CSlotMap (as App.tsx does on render) must NOT bounce sp-t1 back into T1
  const resyncedAfterEmpty = sanitizeP3CSlotMap(leaveEmpty.nextSlotMap, leaveEmpty.nextSpools);
  assert.equal(resyncedAfterEmpty.slots.T1, null);

  // 2. Unload from T6 while AMS 3H Drying is active stamps lastDriedDate and swaps in sp-shelf
  const swapT6 = applyP3CToolSwapOrUnload({
    spools: leaveEmpty.nextSpools,
    slotMap: leaveEmpty.nextSlotMap,
    toolId: 'T6',
    outgoingSpool: leaveEmpty.nextSpools.find((s) => s.id === 'sp-t6')!,
    outgoingNewLocation: 'Printer Shelf',
    outgoingNewRemainingWeightG: 500,
    replacementSpoolId: 'sp-shelf',
    deviceName: 'Mac Mini M4 (Desktop)',
    nowIso: '2026-12-08T11:00:00.000Z',
  });

  assert.equal(swapT6.stampedDriedFromBay, true);
  assert.equal(swapT6.nextSlotMap.slots.T6, 'sp-shelf');
  const unloadedT6 = swapT6.nextSpools.find((s) => s.id === 'sp-t6')!;
  const loadedT6 = swapT6.nextSpools.find((s) => s.id === 'sp-shelf')!;
  assert.equal(unloadedT6.location, 'Printer Shelf');
  assert.equal(unloadedT6.remainingWeightG, 500);
  assert.equal(unloadedT6.lastDriedDate, '2026-12-08T11:00:00.000Z');
  assert.equal(loadedT6.location, 'Tool 6');

  // 3. T8 with default 0.4mm (2.85mm) nozzle blocks 1.75mm PLA and accepts 2.85mm TPU 75A
  assert.throws(
    () =>
      applyP3CToolSwapOrUnload({
        spools: swapT6.nextSpools,
        slotMap: swapT6.nextSlotMap,
        toolId: 'T8',
        outgoingSpool: null,
        outgoingNewLocation: 'Long Shelf',
        outgoingNewRemainingWeightG: 0,
        replacementSpoolId: 'sp-t1',
        deviceName: 'Mac Mini M4 (Desktop)',
      }),
    /TPU 75A/
  );

  const loadT8Valid = applyP3CToolSwapOrUnload({
    spools: swapT6.nextSpools,
    slotMap: swapT6.nextSlotMap,
    toolId: 'T8',
    outgoingSpool: null,
    outgoingNewLocation: 'Long Shelf',
    outgoingNewRemainingWeightG: 0,
    replacementSpoolId: 'sp-tpu285',
    deviceName: 'Mac Mini M4 (Desktop)',
  });
  assert.equal(loadT8Valid.nextSlotMap.slots.T8, 'sp-tpu285');
  assert.equal(loadT8Valid.nextSpools.find((s) => s.id === 'sp-tpu285')!.location, 'Tool 8');
});

test('buildLocationPresetsFromConfig exposes H3C Tool 1-9 and applyNonToolHardwareSlotSwapOrUnload syncs drier moves with P3C tools', () => {
  const presets = buildLocationPresetsFromConfig([
    ...DEFAULT_STORAGE_LOCATIONS,
    { id: 'legacy-ams1', name: 'AMS1', category: 'hardware', subtitle: 'Legacy', slotCount: 4 },
    { id: 'legacy-ams-ht', name: 'AMS HT', category: 'hardware', subtitle: 'Legacy', slotCount: 1 },
    { id: 'legacy-s2', name: 'Sunlu S2', category: 'hardware', subtitle: 'Legacy', slotCount: 1 },
    { id: 'legacy-staging', name: 'STAGING', category: 'hardware', subtitle: 'Legacy', slotCount: 9 },
  ]);
  for (let i = 1; i <= 9; i++) {
    assert.ok(presets.includes(`Tool ${i}`), `Expected Tool ${i} in location presets`);
  }
  assert.ok(presets.includes('SUNLU S4 Drier - Slot 1'));
  assert.ok(presets.includes('Long Shelf'));
  assert.ok(presets.includes('Finished'));
  assert.ok(!presets.some((p) => /^AMS1|^AMS2|^AMS HT|^AMS 3P|^Sunlu S2|^STAGING/i.test(p)));

  const makeSpool = (id: string, code: string, location: string, weight: number): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand: 'Bambu Labs',
    material: 'PETG',
    colorName: 'Blue',
    colorHex: '#2563EB',
    location,
    status: 1,
    remainingWeightG: weight,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '235-250',
    bedTempC: '70-80',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    makeSpool('sp-drier', '10', 'SUNLU S4 Drier - Slot 1', 720),
    makeSpool('sp-t2', '11', 'Tool 2', 850),
  ];
  const initialMap = syncP3CSlotMapWithSpools(null, spools);
  assert.equal(initialMap.slots.T2, 'sp-t2');

  const swap = applyNonToolHardwareSlotSwapOrUnload({
    spools,
    p3cSlotMap: initialMap,
    slotTargetLocation: 'SUNLU S4 Drier - Slot 1',
    outgoingSpool: spools[0],
    outgoingNewLocation: 'Long Shelf',
    outgoingNewRemainingWeightG: 690,
    replacementSpoolId: 'sp-t2',
    deviceName: 'Mac Mini M4 (Desktop)',
    nowIso: '2026-12-08T12:00:00.000Z',
  });

  assert.equal(swap.p3cSlotMapChanged, true);
  assert.equal(swap.nextP3CSlotMap.slots.T2, null);
  const movedOut = swap.nextSpools.find((s) => s.id === 'sp-drier')!;
  const movedIn = swap.nextSpools.find((s) => s.id === 'sp-t2')!;
  assert.equal(movedOut.location, 'Long Shelf');
  assert.equal(movedOut.remainingWeightG, 690);
  assert.equal(movedOut.lastDriedDate, '2026-12-08T12:00:00.000Z');
  assert.equal(movedIn.location, 'SUNLU S4 Drier - Slot 1');
});

test('drier-to-tool moves and T6/T8 Drying-to-Standby toggle always stamp lastDriedDate', () => {
  const makeSpool = (id: string, code: string, location: string): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand: 'Bambu Labs',
    material: 'PETG',
    colorName: 'White',
    colorHex: '#FFFFFF',
    location,
    status: 1,
    remainingWeightG: 800,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '235-250',
    bedTempC: '70-80',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    lastDriedDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    makeSpool('sp-s4', '20', 'SUNLU S4 Drier - Slot 1'),
    makeSpool('sp-ht', '21', 'AMS HT'),
    makeSpool('sp-t6', '22', 'Tool 6'),
    {
      ...makeSpool('sp-t8', '23', 'Tool 8'),
      material: 'TPU 75A',
      diameterMm: 2.85,
    },
    makeSpool('sp-t3', '24', 'Tool 3'),
  ];

  const baseMap: P3CSlotMapState = {
    slots: {
      T1: null,
      T2: null,
      T3: 'sp-t3',
      T4: null,
      T5: null,
      T6: 'sp-t6',
      T7: null,
      T8: 'sp-t8',
      T9: null,
    },
    nozzles: createDefaultP3CNozzles(),
    unitStatus: 'Drying',
  };

  // 1. Direct load from SUNLU S4 Drier - Slot 1 -> Tool 1 stamps lastDriedDate
  const fromS4 = applyP3CToolSwapOrUnload({
    spools,
    slotMap: baseMap,
    toolId: 'T1',
    outgoingSpool: null,
    outgoingNewLocation: 'Long Shelf',
    outgoingNewRemainingWeightG: 0,
    replacementSpoolId: 'sp-s4',
    deviceName: 'Mac Mini M4 (Desktop)',
    nowIso: '2026-12-10T12:00:00.000Z',
  });
  assert.equal(fromS4.stampedDriedIncoming, true);
  assert.equal(fromS4.nextSpools.find((s) => s.id === 'sp-s4')!.lastDriedDate, '2026-12-10T12:00:00.000Z');
  assert.equal(fromS4.nextSpools.find((s) => s.id === 'sp-s4')!.location, 'Tool 1');

  // 2. Direct load from AMS HT -> Tool 2 stamps lastDriedDate
  const fromHt = applyP3CToolSwapOrUnload({
    spools: fromS4.nextSpools,
    slotMap: fromS4.nextSlotMap,
    toolId: 'T2',
    outgoingSpool: null,
    outgoingNewLocation: 'Long Shelf',
    outgoingNewRemainingWeightG: 0,
    replacementSpoolId: 'sp-ht',
    deviceName: 'Mac Mini M4 (Desktop)',
    nowIso: '2026-12-10T12:05:00.000Z',
  });
  assert.equal(fromHt.stampedDriedIncoming, true);
  assert.equal(fromHt.nextSpools.find((s) => s.id === 'sp-ht')!.lastDriedDate, '2026-12-10T12:05:00.000Z');

  // 3. Toggling T6 & T8 Drying -> Standby stamps lastDriedDate on T6 and T8 without touching T3
  const standby = stampT6T8DryingCompletion(
    fromHt.nextSpools,
    fromHt.nextSlotMap,
    'Mac Mini M4 (Desktop)',
    '2026-12-10T18:00:00.000Z'
  );
  assert.equal(standby.nextSlotMap.unitStatus, 'Ready');
  assert.equal(standby.stampedSpools.length, 2);
  assert.equal(standby.nextSpools.find((s) => s.id === 'sp-t6')!.lastDriedDate, '2026-12-10T18:00:00.000Z');
  assert.equal(standby.nextSpools.find((s) => s.id === 'sp-t8')!.lastDriedDate, '2026-12-10T18:00:00.000Z');
  assert.equal(standby.nextSpools.find((s) => s.id === 'sp-t3')!.lastDriedDate, null);
});

test('computeLifespanAnalytics calculates days lasted, burn rate (g/day), handles same-day finishes, and ranks materials and colours', () => {
  const makeFinishedSpool = (
    id: string,
    code: string,
    brand: string,
    material: string,
    colorName: string,
    colorHex: string,
    enteredDate: string | null,
    finishedDate: string | null,
    initialWeightG: number = 1000
  ): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand,
    material,
    colorName,
    colorHex,
    location: 'Finished',
    status: 2,
    remainingWeightG: 0,
    initialWeightG,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '210',
    bedTempC: '60',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    enteredDate,
    finishedDate,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-15T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    // Spool 1: PLA, Black, lasted 10 days, 1000g consumed -> 100g/day
    makeFinishedSpool('f1', '101', 'Bambu Labs', 'PLA', 'Basic Black', '#000000', '2026-01-01', '2026-01-11', 1000),
    // Spool 2: PLA, White, lasted 20 days, 1000g consumed -> 50g/day
    makeFinishedSpool('f2', '102', 'Bambu Labs', 'PLA', 'Jade White', '#FFFFFF', '2026-01-01', '2026-01-21', 1000),
    // Spool 3: PETG, Red, same-day finish (0 days), 1000g consumed -> guard Math.max(1, 0) -> 1000g/day
    makeFinishedSpool('f3', '103', 'Sunlu', 'PETG', 'Fire Red', '#DC2626', '2026-02-01', '2026-02-01', 1000),
    // Spool 4: Finished spool missing all dates (should count towards totalFinishedRolls but excluded from duration averages)
    {
      ...makeFinishedSpool('f4', '104', 'Sunlu', 'PETG', 'Signal Orange', '#EA580C', null, null, 1000),
      createdAt: '',
      updatedAt: '',
    },
  ];

  const metrics = computeLifespanAnalytics(spools, 'ALL');

  assert.equal(metrics.totalFinishedRolls, 4);
  assert.equal(metrics.rollsWithLifespanData, 3);
  // Total days = 10 + 20 + 0 = 30 days across 3 rolls -> avg 10 days/roll
  assert.equal(metrics.averageDaysPerRoll, 10);
  // Total consumed = 3000g across 30 days -> 100g/day overall burn rate
  assert.equal(metrics.averageBurnRateGPerDay, 100);

  // PETG lasted 0 days on avg; PLA lasted (10+20)/2 = 15 days on avg -> PETG is fastest material
  assert.ok(metrics.fastestMaterial);
  assert.equal(metrics.fastestMaterial.material, 'PETG');
  assert.equal(metrics.fastestMaterial.averageDaysLasted, 0);

  // Rankings check
  assert.equal(metrics.materialRankings.length, 2);
  assert.equal(metrics.materialRankings[0].material, 'PETG');
  assert.equal(metrics.materialRankings[1].material, 'PLA');
  assert.equal(metrics.materialRankings[1].averageDaysLasted, 15);

  // Fastest colour is Fire Red (0 days)
  assert.ok(metrics.fastestColor);
  assert.equal(metrics.fastestColor.colorName, 'Fire Red');

  // Completed rolls ledger order: 2026-02-01 first, then 2026-01-21, then 2026-01-11
  assert.equal(metrics.completedRollsLedger.length, 3);
  assert.equal(metrics.completedRollsLedger[0].spoolCode, '103');
  assert.equal(metrics.completedRollsLedger[1].spoolCode, '102');
  assert.equal(metrics.completedRollsLedger[2].spoolCode, '101');
});

test('computeReorderList flags zero-backup finished and low rolls, groups duplicates, and formats text and CSV exports', () => {
  const makeSpool = (
    id: string,
    code: string,
    brand: string,
    material: string,
    colorName: string,
    location: string,
    remainingWeightG: number,
    status: number = 1
  ): SpoolRecord => ({
    id,
    userId: 'u1',
    spoolCode: code,
    brand,
    material,
    colorName,
    colorHex: '#000000',
    location,
    status,
    remainingWeightG,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '210',
    bedTempC: '60',
    notes: '',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const spools: SpoolRecord[] = [
    // 1. Finished roll with NO healthy backup (0 backups) -> OUT OF STOCK reorder candidate
    makeSpool('s1', '1', 'Bambu Labs', 'PETG', 'Black', 'Finished', 0, 2),
    // 2. Another finished roll of the same Brand + Material + Color -> should group into single item
    makeSpool('s2', '2', 'Bambu Labs', 'PETG', 'Black', 'Finished', 0, 2),

    // 3. Active low roll (110g <= 250g) with NO healthy backup -> LOW STOCK reorder candidate
    makeSpool('s3', '3', 'Sunlu', 'PLA+', 'Grey', 'Tool 1', 110, 1),

    // 4. Active low roll (180g <= 250g) that HAS 2 healthy backup rolls (850g + 900g) on shelf -> NOT in reorder list even with 1 backup
    makeSpool('s4', '4', 'Polymaker', 'PLA', 'Teal', 'Tool 2', 180, 1),
    makeSpool('s5', '5', 'Polymaker', 'PLA', 'Teal', 'Long Shelf', 850, 1),
    makeSpool('s5b', '5b', 'Polymaker', 'PLA', 'Teal', 'Printer Shelf', 900, 1),

    // 5. Active low roll (95g <= 250g) that has exactly 1 backup roll (600g) -> included only when includeSingleBackupLow is true
    makeSpool('s6', '6', 'eSUN', 'ABS', 'White', 'Tool 3', 95, 1),
    makeSpool('s7', '7', 'eSUN', 'ABS', 'White', 'Long Shelf', 600, 1),
  ];

  // Default reorder list (0 backups only)
  const defaultList = computeReorderList(spools, null, 'ALL', false);
  assert.equal(defaultList.totalItems, 2);
  assert.equal(defaultList.outOfStockCount, 1);
  assert.equal(defaultList.lowStockCount, 1);

  // Out of stock item is Bambu Labs PETG Black (deduplicated 2 finished rolls, default qty 2)
  const outItem = defaultList.items.find((i) => i.material === 'PETG');
  assert.ok(outItem);
  assert.equal(outItem.urgency, 'out_of_stock');
  assert.equal(outItem.defaultQuantity, 2);
  assert.equal(outItem.healthyBackupCount, 0);
  assert.deepEqual(outItem.matchingSpoolCodes, ['1', '2']);

  // Low stock item is Sunlu PLA+ Grey (110g, default qty 1)
  const lowItem = defaultList.items.find((i) => i.material === 'PLA+');
  assert.ok(lowItem);
  assert.equal(lowItem.urgency, 'low_stock');
  assert.equal(lowItem.lowestRemainingGrams, 110);
  assert.equal(lowItem.healthyBackupCount, 0);

  // With includeSingleBackupLow = true, eSUN ABS White is also included (total 3 items)
  const withSingleBackup = computeReorderList(spools, null, 'ALL', true);
  assert.equal(withSingleBackup.totalItems, 3);
  const esunItem = withSingleBackup.items.find((i) => i.brand === 'eSUN');
  assert.ok(esunItem);
  assert.equal(esunItem.healthyBackupCount, 1);

  // Text formatting
  const textExport = formatReorderListAsText(defaultList.items, { [outItem.itemKey]: 3 });
  assert.ok(textExport.includes('SpoolVault Filament Reorder List'));
  assert.ok(textExport.includes('[ ] Bambu Labs PETG - Black (3 rolls @'));
  assert.ok(textExport.includes('[ ] Sunlu PLA+ - Grey (1 roll @'));

  // CSV formatting
  const csvExport = formatReorderListAsCsv(defaultList.items);
  assert.ok(csvExport.startsWith('Brand,Material,Colour,Urgency,Quantity,Unit Price (GBP),Subtotal (GBP)'));
  assert.ok(csvExport.includes('Bambu Labs,PETG,Black,Out of Stock,2'));
  assert.ok(csvExport.includes('Sunlu,PLA+,Grey,Low Stock,1'));
});



