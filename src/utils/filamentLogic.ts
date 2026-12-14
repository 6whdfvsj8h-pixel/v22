import {compatible,validHex} from './swatch';
import {
  SpoolInput,
  SpoolRecord,
  StockStatus,
  InventoryMetrics,
  StorageLocationConfig,
  H2SSlotId,
  H2SSlotMapState,
  P3CToolId,
  P3CNozzleSize,
  P3CSlotMapState,
  UsageScopeFilter,
  UsageLogEntry,
  BrandUsageStatItem,
  ColorUsageStatItem,
  LowStockWatchItem,
  UsageAnalyticsMetrics,
  CostConfigState,
  BrandMaterialCostRow,
  SpoolValuationItem,
  LocationValuationItem,
  CostAnalyticsMetrics,
  SpoolLifespanItem,
  MaterialLifespanStat,
  ColorLifespanStat,
  LifespanAnalyticsMetrics,
  ReorderListItem,
  ReorderListMetrics,
} from '../types';

export const MATERIAL_PRESETS = [
  'PLA',
  'PLA+',
  'PLA Matte',
  'PLA Silk',
  'PLA-CF',
  'PETG',
  'PETG-CF',
  'ASA',
  'ABS',
  'TPU 95A',
  'PA-CF (Nylon)',
  'PC (Polycarbonate)',
  'PVA (Support)',
];

export const DEFAULT_STORAGE_LOCATIONS: StorageLocationConfig[] = [
  {
    id: 'loc-sunlu-s4',
    name: 'SUNLU S4 Drier',
    category: 'hardware',
    subtitle: '4-Slot Active Filament Dehydrator',
    slotCount: 4,
  },
  {
    id: 'loc-printer-shelf',
    name: 'Printer Shelf',
    category: 'shelf',
    subtitle: 'Immediate staging shelf beside the printers',
    slotCount: 0,
  },
  {
    id: 'loc-long-shelf',
    name: 'Long Shelf',
    category: 'shelf',
    subtitle: 'Main wall shelf for primary filament inventory',
    slotCount: 0,
  },
  {
    id: 'loc-dresser',
    name: 'Dresser',
    category: 'shelf',
    subtitle: 'Drawer & cabinet storage for engineering and specialty rolls',
    slotCount: 0,
  },
  {
    id: 'loc-floor',
    name: 'Floor',
    category: 'shelf',
    subtitle: 'Stacked bulk boxes and sealed backup rolls',
    slotCount: 0,
  },
];

export function isLegacyH2SHardwareName(name: string): boolean {
  const trimmed = (name || '').trim();
  return /^(ams\s*1|ams\s*2|ams\s*ht|ams\s*3p|sunlu\s*s2|staging)$/i.test(trimmed);
}

export function buildLocationPresetsFromConfig(
  locations: StorageLocationConfig[] = DEFAULT_STORAGE_LOCATIONS
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const addLoc = (val: string) => {
    const trimmed = val.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  };

  // Always expose Bambu Labs H3C & AMS 3H active tool bays (Tool 1–Tool 9) first
  for (let t = 1; t <= 9; t++) {
    addLoc(`Tool ${t}`);
  }

  for (const loc of locations) {
    if (loc.category === 'hardware' && isLegacyH2SHardwareName(loc.name)) {
      continue;
    }
    if (loc.category === 'hardware' && loc.slotCount > 1) {
      for (let i = 1; i <= loc.slotCount; i++) {
        addLoc(`${loc.name} - Slot ${i}`);
      }
    } else {
      addLoc(loc.name);
    }
  }

  addLoc('Finished');
  return result;
}

export const LOCATION_PRESETS = buildLocationPresetsFromConfig(DEFAULT_STORAGE_LOCATIONS);

export const BRAND_EMPTY_SPOOL_WEIGHTS: Record<string, number> = {
  'Bambu Labs (_Reusable)': 250,
  'Bambu Labs (_Cardboard)': 190,
  'Prusament': 200,
  'Polymaker (Cardboard)': 140,
  'eSUN (Plastic)': 225,
  'eSUN (Cardboard)': 165,
  'Overture (Cardboard)': 155,
  'Sunlu': 195,
  'Hatchbox': 220,
  'Elegoo (Cardboard)': 160,
  'Bambu Refill (Spoolless)': 0,
};

const COLOR_NAME_MAP: Record<string, string> = {
  black: '#18181B',
  charcoal: '#27272A',
  galaxy: '#1E1B4B',
  gray: '#71717A',
  grey: '#71717A',
  silver: '#A1A1AA',
  white: '#F8FAFC',
  ivory: '#FEFCE8',
  bone: '#F5F5DC',
  red: '#DC2626',
  crimson: '#991B1B',
  scarlet: '#EF4444',
  maroon: '#7F1D1D',
  orange: '#EA580C',
  amber: '#D97706',
  gold: '#CA8A04',
  yellow: '#EAB308',
  lime: '#65A30D',
  green: '#16A34A',
  emerald: '#059669',
  olive: '#4D7C0F',
  forest: '#14532D',
  mint: '#34D399',
  teal: '#0D9488',
  cyan: '#06B6D4',
  blue: '#2563EB',
  navy: '#1E3A8A',
  cobalt: '#1D4ED8',
  sky: '#38BDF8',
  indigo: '#4F46E5',
  purple: '#7C3AED',
  violet: '#8B5CF6',
  magenta: '#DB2777',
  pink: '#EC4899',
  rose: '#F43F5E',
  brown: '#78350F',
  wood: '#A16207',
  copper: '#B45309',
  bronze: '#92400E',
  transparent: '#CBD5E1',
  clear: '#E2E8F0',
  natural: '#E5E7EB',
};

export function normalizeLocationName(rawLocation: string): string {
  const trimmed = (rawLocation || '').trim();
  if (!trimmed) return 'Long Shelf';
  // Normalize AMSHT variations to "AMS HT" to agree with imported CSV files
  if (/^ams\s*ht(\s*-\s*slot\s*1)?$/i.test(trimmed)) {
    return 'AMS HT';
  }
  // Normalize AMS 1 / Unit A variations to "AMS1"
  if (/^ams\s*1$/i.test(trimmed) || /^ams\s*2\s*pro\s*[-—]?\s*unit\s*a$/i.test(trimmed)) {
    return 'AMS1';
  }
  // Normalize AMS 2 / Unit B variations to "AMS2"
  if (/^ams\s*2$/i.test(trimmed) || /^ams\s*2\s*pro\s*[-—]?\s*unit\s*b$/i.test(trimmed)) {
    return 'AMS2';
  }
  return trimmed.slice(0, 80);
}

export function extractSpoolNumber(spoolCode: string): number {
  const code = String(spoolCode || '').trim();
  const match = code.match(/(\d+)/);
  if (!match) return 0;
  const parsed = parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function getHighestSpoolNumber(
  spools: { spoolCode: string }[],
  persistedHighest: number = 0
): number {
  let maxNum =
    Number.isFinite(persistedHighest) && persistedHighest > 0 ? Math.floor(persistedHighest) : 0;
  for (const s of spools) {
    const parsed = extractSpoolNumber(s.spoolCode);
    if (parsed > maxNum) {
      maxNum = parsed;
    }
  }
  return maxNum;
}

export function getNextSpoolNumber(
  spools: { spoolCode: string }[],
  persistedHighest: number = 0
): number {
  return getHighestSpoolNumber(spools, persistedHighest) + 1;
}

export function inferColorHexFromName(colorName: string, providedHex?: string): string {
  if (providedHex && /^#[0-9A-Fa-f]{6}$/.test(providedHex.trim())) {
    return providedHex.trim().toUpperCase();
  }
  const lower = (colorName || '').toLowerCase();
  for (const [key, hex] of Object.entries(COLOR_NAME_MAP)) {
    if (lower.includes(key)) {
      return hex;
    }
  }
  return '#64748B';
}

export function getDefaultTempsForMaterial(material: string): { nozzleTempC: string; bedTempC: string } {
  const upper = material.toUpperCase();
  if (upper.includes('PETG')) return { nozzleTempC: '235-250', bedTempC: '70-80' };
  if (upper.includes('ASA')) return { nozzleTempC: '250-270', bedTempC: '95-105' };
  if (upper.includes('ABS')) return { nozzleTempC: '245-265', bedTempC: '95-105' };
  if (upper.includes('TPU')) return { nozzleTempC: '220-235', bedTempC: '35-50' };
  if (upper.includes('PA') || upper.includes('NYLON')) return { nozzleTempC: '270-290', bedTempC: '80-100' };
  if (upper.includes('PC')) return { nozzleTempC: '265-285', bedTempC: '100-110' };
  return { nozzleTempC: '205-225', bedTempC: '55-65' };
}

export function calculateNetRemainingWeight(grossScaleGrams: number, emptySpoolTareGrams: number): number {
  const net = Math.round(grossScaleGrams - emptySpoolTareGrams);
  return Math.max(0, Math.min(10000, net));
}

export function getStockStatus(
  remainingWeightG: number,
  initialWeightG: number,
  location?: string,
  status?: number
): StockStatus {
  if (
    status === 2 ||
    remainingWeightG <= 0 ||
    (location && location.trim().toLowerCase() === 'finished')
  ) {
    return 'empty';
  }
  if (remainingWeightG < 100 || remainingWeightG / Math.max(100, initialWeightG) < 0.1) return 'critical';
  if (remainingWeightG <= 250 || remainingWeightG / Math.max(100, initialWeightG) <= 0.25) return 'low';
  return 'healthy';
}

export function estimateRemainingLengthMeters(
  remainingWeightG: number,
  diameterMm: number = 1.75,
  material: string = 'PLA'
): number {
  if (remainingWeightG <= 0) return 0;
  const upper = material.toUpperCase();
  let densityGPerCm3 = 1.24; // PLA default
  if (upper.includes('PETG')) densityGPerCm3 = 1.27;
  else if (upper.includes('ABS')) densityGPerCm3 = 1.04;
  else if (upper.includes('ASA')) densityGPerCm3 = 1.07;
  else if (upper.includes('TPU')) densityGPerCm3 = 1.21;
  else if (upper.includes('PA') || upper.includes('NYLON')) densityGPerCm3 = 1.14;
  else if (upper.includes('PC')) densityGPerCm3 = 1.20;

  const radiusCm = (diameterMm / 2) / 10;
  const areaCm2 = Math.PI * radiusCm * radiusCm;
  const volumeCm3 = remainingWeightG / densityGPerCm3;
  const lengthCm = volumeCm3 / areaCm2;
  return Math.round(lengthCm / 100);
}

export function toIsoDateOnly(
  val: string | Date | { seconds: number; nanoseconds?: number } | null | undefined
): string {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 10);
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object' && typeof val.seconds === 'number' && Number.isFinite(val.seconds)) {
    const d = new Date(val.seconds * 1000);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  return '';
}

export function resolveSpoolEnteredDate(
  spool: Pick<SpoolRecord, 'enteredDate' | 'createdAt'>
): string {
  return toIsoDateOnly(spool.enteredDate) || toIsoDateOnly(spool.createdAt);
}

export function resolveSpoolFinishedDate(
  spool: Pick<SpoolRecord, 'finishedDate' | 'updatedAt' | 'status' | 'remainingWeightG' | 'location'>
): string {
  const explicit = toIsoDateOnly(spool.finishedDate);
  if (explicit) return explicit;
  const isFinished =
    spool.status === 2 ||
    spool.remainingWeightG <= 0 ||
    String(spool.location || '').trim().toLowerCase() === 'finished';
  if (!isFinished) return '';
  return toIsoDateOnly(spool.updatedAt);
}

export function calculateSpoolDaysLasted(
  enteredDateRaw: string | null | undefined,
  finishedDateRaw: string | null | undefined
): number | null {
  const startStr = toIsoDateOnly(enteredDateRaw);
  const endStr = toIsoDateOnly(finishedDateRaw);
  if (!startStr || !endStr) return null;
  const startParts = startStr.split('-').map(Number);
  const endParts = endStr.split('-').map(Number);
  if (startParts.length !== 3 || endParts.length !== 3) return null;
  const startUtc = Date.UTC(startParts[0], startParts[1] - 1, startParts[2]);
  const endUtc = Date.UTC(endParts[0], endParts[1] - 1, endParts[2]);
  if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc) || endUtc < startUtc) {
    return null;
  }
  return Math.round((endUtc - startUtc) / 86_400_000);
}

export type CsvSpoolField =
  | 'spoolCode'
  | 'brand'
  | 'material'
  | 'colorName'
  | 'colorHex'
  | 'location'
  | 'status'
  | 'remainingWeightG'
  | 'initialWeightG'
  | 'emptySpoolWeightG'
  | 'diameterMm'
  | 'nozzleTempC'
  | 'bedTempC'
  | 'notes'
  | 'lastModifiedByDevice'
  | 'lastDriedDate'
  | 'enteredDate'
  | 'finishedDate';

/**
 * Non-enumerable Symbol attached to parsed CSV rows so downstream merge engines
 * (cloud & local) can distinguish omitted CSV columns from explicitly supplied
 * replacement values without polluting serialised Firestore payloads.
 */
export const CSV_PROVIDED_FIELDS_SYMBOL = Symbol.for('spoolvault.csvProvidedFields');

export function attachCsvProvidedFields(
  spool: SpoolInput,
  fields: Iterable<CsvSpoolField>
): SpoolInput {
  const fieldSet: ReadonlySet<CsvSpoolField> = new Set(fields);
  Object.defineProperty(spool, CSV_PROVIDED_FIELDS_SYMBOL, {
    value: fieldSet,
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return spool;
}

export function getCsvProvidedFields(
  spool: Partial<SpoolInput> | null | undefined
): ReadonlySet<CsvSpoolField> | null {
  if (!spool || typeof spool !== 'object') return null;
  const val = (spool as Record<symbol, unknown>)[CSV_PROVIDED_FIELDS_SYMBOL];
  return val instanceof Set ? (val as ReadonlySet<CsvSpoolField>) : null;
}

export function sanitizeSpoolInput(raw: Partial<SpoolInput>, fallbackIndex: number = 1): SpoolInput {
  const trimStr = (val: unknown, fallback: string, maxLen: number): string => {
    const str = typeof val === 'string' || typeof val === 'number' ? String(val).trim() : '';
    const res = str.length > 0 ? str : fallback;
    return res.slice(0, maxLen);
  };

  const clampNum = (val: unknown, fallback: number, min: number, max: number): number => {
    if (val === undefined || val === null || String(val).trim() === '') return fallback;
    const num = typeof val === 'number' ? val : Number(String(val).replace(/[^0-9.-]/g, ''));
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.round(num * 100) / 100));
  };

  const material = trimStr(raw.material, 'PLA', 32);
  const colorName = trimStr(raw.colorName, 'Matte Charcoal', 64);
  const colorHex = inferColorHexFromName(colorName, raw.colorHex);
  const defaultTemps = getDefaultTempsForMaterial(material);

  const location = normalizeLocationName(trimStr(raw.location, 'Long Shelf', 80));
  const initialWeightG = Math.round(clampNum(raw.initialWeightG, 1000, 100, 10000));
  const rawRemainingG = Math.round(clampNum(raw.remainingWeightG, initialWeightG, 0, 10000));
  const rawStatus = raw.status !== undefined ? Number(raw.status) : undefined;

  // Rule: Status 2 is the indicator that a spool is finished; status becomes 2 when remaining weight = 0
  const isFinished =
    rawStatus === 2 ||
    rawRemainingG <= 0 ||
    location.toLowerCase() === 'finished';

  const remainingWeightG = isFinished ? 0 : rawRemainingG;
  const status = isFinished ? 2 : 1;

  const emptySpoolWeightG = Math.round(clampNum(raw.emptySpoolWeightG, 200, 0, 2000));
  const diameterRaw = clampNum(raw.diameterMm, 1.75, 1, 5);
  const todayDate = new Date().toISOString().slice(0, 10);
  const normalizedEntered = toIsoDateOnly(raw.enteredDate) || null;
  const normalizedFinished = toIsoDateOnly(raw.finishedDate) || null;

  return {
    spoolCode: trimStr(raw.spoolCode, String(fallbackIndex), 32),
    brand: trimStr(raw.brand, 'Generic', 64),
    material,
    colorName,
    colorHex,
    location,
    status,
    remainingWeightG,
    initialWeightG: Math.max(100, Math.max(initialWeightG, remainingWeightG)),
    emptySpoolWeightG,
    diameterMm: diameterRaw,
    nozzleTempC: (typeof raw.nozzleTempC === 'string' ? raw.nozzleTempC.trim() : defaultTemps.nozzleTempC).slice(0, 32),
    bedTempC: (typeof raw.bedTempC === 'string' ? raw.bedTempC.trim() : defaultTemps.bedTempC).slice(0, 32),
    notes: (typeof raw.notes === 'string' ? raw.notes.trim() : '').slice(0, 500),
    lastModifiedByDevice: trimStr(raw.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 64),
    lastDriedDate: typeof raw.lastDriedDate === 'string' && raw.lastDriedDate.trim() ? raw.lastDriedDate.trim().slice(0, 64) : null,
    enteredDate: normalizedEntered,
    finishedDate: isFinished
      ? (normalizedFinished || (raw.finishedDate === null ? null : todayDate))
      : null,
  };
}

const WORKSTATION_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Validates a persisted workstation attribution string (`lastModifiedByDevice`).
 * Must be a non-empty string within the 64-character Firestore schema limit and free of
 * ASCII control characters.
 */
export function isValidWorkstationAttribution(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  if (WORKSTATION_CONTROL_CHAR_RE.test(trimmed)) return false;
  return true;
}

/**
 * Preserves the original `lastModifiedByDevice` workstation attribution whenever valid,
 * falling back to the restoring/operating workstation identity only when the original
 * attribution is missing or invalid.
 */
export function resolvePreservedWorkstationAttribution(
  originalDevice: unknown,
  fallbackDevice?: unknown
): string {
  if (isValidWorkstationAttribution(originalDevice)) {
    return originalDevice.trim();
  }
  if (isValidWorkstationAttribution(fallbackDevice)) {
    return fallbackDevice.trim();
  }
  return 'Mac Mini M4 (Desktop)';
}

/**
 * Merges an incoming CSV/import spool row into an existing SpoolRecord while strictly
 * distinguishing omitted columns from explicitly supplied replacement values.
 * Omitted columns NEVER overwrite existing historical dates or attributes with defaults.
 */
export function mergeSpoolInputWithExisting(
  existing: SpoolRecord,
  incoming: SpoolInput,
  providedFields?: readonly CsvSpoolField[] | ReadonlySet<CsvSpoolField> | null,
  fallbackDevice?: string
): SpoolInput {
  const fieldSet: ReadonlySet<CsvSpoolField> | null =
    providedFields instanceof Set
      ? providedFields
      : Array.isArray(providedFields)
      ? new Set(providedFields)
      : getCsvProvidedFields(incoming);

  const existingIsFinished =
    existing.status === 2 ||
    existing.remainingWeightG <= 0 ||
    String(existing.location || '').trim().toLowerCase() === 'finished';
  const todayDate = new Date().toISOString().slice(0, 10);

  if (!fieldSet) {
    // Programmatic SpoolInput without CSV column metadata: apply supplied fields,
    // but still preserve existing historical dates when omitted (undefined) rather
    // than silently stamping today's date or wiping dates to null.
    const nextLocation = normalizeLocationName(incoming.location || existing.location);
    const nextIsFinished =
      incoming.status === 2 ||
      incoming.remainingWeightG <= 0 ||
      nextLocation.toLowerCase() === 'finished';

    let resolvedFinishedDate: string | null = null;
    if (nextIsFinished) {
      if (incoming.finishedDate !== undefined) {
        resolvedFinishedDate = toIsoDateOnly(incoming.finishedDate) || null;
      } else if (existingIsFinished) {
        resolvedFinishedDate = toIsoDateOnly(existing.finishedDate) || null;
      } else {
        resolvedFinishedDate = todayDate;
      }
    }

    return sanitizeSpoolInput({
      ...incoming,
      lastModifiedByDevice: resolvePreservedWorkstationAttribution(
        incoming.lastModifiedByDevice,
        resolvePreservedWorkstationAttribution(existing.lastModifiedByDevice, fallbackDevice)
      ),
      lastDriedDate:
        incoming.lastDriedDate !== undefined
          ? incoming.lastDriedDate
          : (existing.lastDriedDate ?? null),
      enteredDate:
        incoming.enteredDate !== undefined
          ? incoming.enteredDate
          : (existing.enteredDate ?? null),
      finishedDate: resolvedFinishedDate,
    });
  }

  const has = (field: CsvSpoolField): boolean => fieldSet.has(field);

  const nextBrand = has('brand') ? incoming.brand : existing.brand;
  const nextMaterial = has('material') ? incoming.material : existing.material;
  const nextColorName = has('colorName') ? incoming.colorName : existing.colorName;
  const nextColorHex = has('colorHex')
    ? incoming.colorHex
    : has('colorName') &&
      incoming.colorName.trim().toLowerCase() !== existing.colorName.trim().toLowerCase()
    ? inferColorHexFromName(incoming.colorName)
    : existing.colorHex;
  const nextLocation = normalizeLocationName(
    has('location') ? incoming.location : existing.location
  );
  const nextInitialWeightG = has('initialWeightG')
    ? incoming.initialWeightG
    : existing.initialWeightG;
  const nextRemainingWeightG = has('remainingWeightG')
    ? incoming.remainingWeightG
    : existing.remainingWeightG;
  const nextEmptySpoolWeightG = has('emptySpoolWeightG')
    ? incoming.emptySpoolWeightG
    : existing.emptySpoolWeightG;
  const nextDiameterMm = has('diameterMm') ? incoming.diameterMm : existing.diameterMm;
  const nextNozzleTempC = has('nozzleTempC') ? incoming.nozzleTempC : existing.nozzleTempC;
  const nextBedTempC = has('bedTempC') ? incoming.bedTempC : existing.bedTempC;
  const nextNotes = has('notes') ? incoming.notes : existing.notes;
  const preservedExistingDevice = resolvePreservedWorkstationAttribution(
    existing.lastModifiedByDevice,
    fallbackDevice
  );
  const nextDevice = has('lastModifiedByDevice')
    ? resolvePreservedWorkstationAttribution(
        incoming.lastModifiedByDevice,
        preservedExistingDevice
      )
    : preservedExistingDevice;

  let nextStatus: number;
  if (has('status')) {
    nextStatus = incoming.status;
  } else if (has('remainingWeightG')) {
    nextStatus = nextRemainingWeightG <= 0 ? 2 : 1;
  } else if (has('location') && nextLocation.toLowerCase() === 'finished') {
    nextStatus = 2;
  } else {
    nextStatus = existing.status;
  }

  const nextIsFinished =
    nextStatus === 2 || nextRemainingWeightG <= 0 || nextLocation.toLowerCase() === 'finished';

  let resolvedFinishedDate: string | null = null;
  if (nextIsFinished) {
    if (has('finishedDate')) {
      resolvedFinishedDate = toIsoDateOnly(incoming.finishedDate) || null;
    } else if (existingIsFinished) {
      resolvedFinishedDate = toIsoDateOnly(existing.finishedDate) || null;
    } else {
      resolvedFinishedDate = todayDate;
    }
  }

  const resolvedLastDriedDate = has('lastDriedDate')
    ? (incoming.lastDriedDate ?? null)
    : (existing.lastDriedDate ?? null);
  const resolvedEnteredDate = has('enteredDate')
    ? (incoming.enteredDate ?? null)
    : (existing.enteredDate ?? null);

  return sanitizeSpoolInput({
    spoolCode: has('spoolCode') && incoming.spoolCode.trim() ? incoming.spoolCode : existing.spoolCode,
    brand: nextBrand,
    material: nextMaterial,
    colorName: nextColorName,
    colorHex: nextColorHex,
    location: nextLocation,
    status: nextStatus,
    remainingWeightG: nextRemainingWeightG,
    initialWeightG: nextInitialWeightG,
    emptySpoolWeightG: nextEmptySpoolWeightG,
    diameterMm: nextDiameterMm,
    nozzleTempC: nextNozzleTempC,
    bedTempC: nextBedTempC,
    notes: nextNotes,
    lastModifiedByDevice: nextDevice,
    lastDriedDate: resolvedLastDriedDate,
    enteredDate: resolvedEnteredDate,
    finishedDate: resolvedFinishedDate,
  });
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

interface ParsedCsvRecord {
  cells: string[];
  startLine: number;
}

/**
 * Standards-compliant RFC 4180 CSV parser supporting quoted multiline fields,
 * embedded commas, escaped quotation marks (`""`), CRLF/LF/CR line endings,
 * and UTF-8 BOM stripping. Malformed quoting produces actionable errors.
 */
function parseCsvRecords(csvText: string): { records: ParsedCsvRecord[]; errors: string[] } {
  const text = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
  const records: ParsedCsvRecord[] = [];
  const errors: string[] = [];

  type ParserState = 'startOfField' | 'inQuotedField' | 'afterClosingQuote' | 'inUnquotedField';
  let state: ParserState = 'startOfField';
  let currentRow: string[] = [];
  let currentCell = '';
  let currentLine = 1;
  let rowStartLine = 1;
  let quoteStartLine = 1;

  const pushCurrentRowIfNonEmpty = () => {
    if (currentRow.some((cell) => cell.trim() !== '')) {
      records.push({ cells: currentRow, startLine: rowStartLine });
    }
    currentRow = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (state === 'startOfField') {
      if (currentRow.length === 0) {
        rowStartLine = currentLine;
      }
      if (ch === '"') {
        state = 'inQuotedField';
        quoteStartLine = currentLine;
      } else if (ch === ',') {
        currentRow.push('');
        state = 'startOfField';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        if (currentRow.length > 0) {
          currentRow.push('');
          pushCurrentRowIfNonEmpty();
        }
        currentLine++;
        state = 'startOfField';
      } else {
        currentCell = ch;
        state = 'inUnquotedField';
      }
    } else if (state === 'inQuotedField') {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          state = 'afterClosingQuote';
        }
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') {
          currentCell += '\r\n';
          i++;
        } else {
          currentCell += '\r';
        }
        currentLine++;
      } else if (ch === '\n') {
        currentCell += '\n';
        currentLine++;
      } else {
        currentCell += ch;
      }
    } else if (state === 'afterClosingQuote') {
      if (ch === ',') {
        currentRow.push(currentCell);
        currentCell = '';
        state = 'startOfField';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        currentRow.push(currentCell);
        currentCell = '';
        pushCurrentRowIfNonEmpty();
        currentLine++;
        state = 'startOfField';
      } else {
        errors.push(
          `Malformed CSV at line ${currentLine}: unexpected character "${ch}" after closing quotation mark. Escape embedded quotes as "" inside quoted fields.`
        );
        return { records: [], errors };
      }
    } else {
      // inUnquotedField
      if (ch === '"') {
        errors.push(
          `Malformed CSV at line ${currentLine}: unescaped quotation mark inside an unquoted field. Wrap fields containing quotes in "..." and double internal quotes as "".`
        );
        return { records: [], errors };
      } else if (ch === ',') {
        currentRow.push(currentCell.trim());
        currentCell = '';
        state = 'startOfField';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        currentRow.push(currentCell.trim());
        currentCell = '';
        pushCurrentRowIfNonEmpty();
        currentLine++;
        state = 'startOfField';
      } else {
        currentCell += ch;
      }
    }
  }

  if (state === 'inQuotedField') {
    errors.push(
      `Malformed CSV: unclosed quotation mark starting on line ${quoteStartLine}. Close every quoted field with a matching ".`
    );
    return { records: [], errors };
  }

  if (state === 'inUnquotedField') {
    currentRow.push(currentCell.trim());
    pushCurrentRowIfNonEmpty();
  } else if (state === 'afterClosingQuote') {
    currentRow.push(currentCell);
    pushCurrentRowIfNonEmpty();
  } else if (state === 'startOfField' && currentRow.length > 0) {
    currentRow.push('');
    pushCurrentRowIfNonEmpty();
  }

  return { records, errors };
}

export const SPOOL_NUMERIC_BOUNDS = {
  remainingWeightG: { min: 0, max: 10000 },
  initialWeightG: { min: 100, max: 10000 },
  emptySpoolWeightG: { min: 0, max: 2000 },
  diameterMm: { min: 1, max: 5 },
  nozzleTempC: { min: 0, max: 500 },
  bedTempC: { min: 0, max: 200 },
} as const;

export class CsvValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[], message?: string) {
    super(
      message ||
        `CSV import rejected before any write: ${errors[0] || 'invalid CSV input.'}`
    );
    this.name = 'CsvValidationError';
    this.errors = errors;
  }
}

const STRICT_WEIGHT_RE =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(kg|kgs|kilogram|kilograms|g|gm|gms|gram|grams)?$/i;
const STRICT_DIAMETER_RE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(mm)?$/i;
const STRICT_TEMP_RANGE_RE =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*[-–]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)))?\s*(?:°?\s*c)?$/i;

function validateTemperatureRangeText(
  rawText: string,
  bounds: { min: number; max: number },
  colLabel: string,
  rowContext: string
): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const match = STRICT_TEMP_RANGE_RE.exec(trimmed);
  if (!match) {
    return `Invalid temperature "${trimmed}" in column "${colLabel}" at ${rowContext}. Expected a number or range in °C (e.g. "205-225" or "60").`;
  }
  const low = Number(match[1]);
  const high = match[2] !== undefined ? Number(match[2]) : low;
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    return `Invalid temperature "${trimmed}" in column "${colLabel}" at ${rowContext}.`;
  }
  if (low < bounds.min || low > bounds.max || high < bounds.min || high > bounds.max) {
    return `Out-of-range temperature "${trimmed}" in column "${colLabel}" at ${rowContext}: must be between ${bounds.min}°C and ${bounds.max}°C.`;
  }
  if (high < low) {
    return `Invalid temperature range "${trimmed}" in column "${colLabel}" at ${rowContext}: maximum temperature (${high}°C) cannot be less than minimum (${low}°C).`;
  }
  return null;
}

/**
 * Validates an incoming spool import row BEFORE any sanitisation or clamping.
 * Enforces explicit non-empty Spool Code and strict numerical bounds on every
 * supplied constrained numerical field.
 */
export function validateSpoolImportRow(
  raw: Partial<SpoolInput>,
  rowNumber: number,
  providedFields?: ReadonlySet<CsvSpoolField> | null
): string[] {
  const errors: string[] = [];
  const ctx = `row ${rowNumber}`;
  const isFieldSupplied = (field: CsvSpoolField): boolean =>
    providedFields ? providedFields.has(field) : raw[field] !== undefined;

  // 1. Spool Code must always be explicitly supplied and non-blank
  const rawCode = typeof raw.spoolCode === 'string' ? raw.spoolCode.trim() : '';
  if (!rawCode) {
    errors.push(
      `Missing or blank Spool Code at ${ctx}. Every CSV row must specify a non-empty Spool Code.`
    );
  } else if (rawCode.length > 32) {
    errors.push(
      `Spool Code "${rawCode}" at ${ctx} exceeds maximum length of 32 characters.`
    );
  }

  // 2. Remaining Weight (g): [0, 10000] (0 is valid for finished spools; negative & >10000 rejected)
  if (isFieldSupplied('remainingWeightG')) {
    const val = raw.remainingWeightG;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`Invalid Remaining Weight (g) "${String(val)}" at ${ctx}.`);
    } else if (
      val < SPOOL_NUMERIC_BOUNDS.remainingWeightG.min ||
      val > SPOOL_NUMERIC_BOUNDS.remainingWeightG.max
    ) {
      errors.push(
        `Out-of-range Remaining Weight (g) "${val}g" at ${ctx}: must be between ${SPOOL_NUMERIC_BOUNDS.remainingWeightG.min}g and ${SPOOL_NUMERIC_BOUNDS.remainingWeightG.max}g.`
      );
    }
  }

  // 3. Initial Weight (g): [100, 10000]
  if (isFieldSupplied('initialWeightG')) {
    const val = raw.initialWeightG;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`Invalid Initial Weight (g) "${String(val)}" at ${ctx}.`);
    } else if (
      val < SPOOL_NUMERIC_BOUNDS.initialWeightG.min ||
      val > SPOOL_NUMERIC_BOUNDS.initialWeightG.max
    ) {
      errors.push(
        `Out-of-range Initial Weight (g) "${val}g" at ${ctx}: must be between ${SPOOL_NUMERIC_BOUNDS.initialWeightG.min}g and ${SPOOL_NUMERIC_BOUNDS.initialWeightG.max}g.`
      );
    }
  }

  // 4. Empty Spool Tare (g): [0, 2000]
  if (isFieldSupplied('emptySpoolWeightG')) {
    const val = raw.emptySpoolWeightG;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`Invalid Empty Spool Tare (g) "${String(val)}" at ${ctx}.`);
    } else if (
      val < SPOOL_NUMERIC_BOUNDS.emptySpoolWeightG.min ||
      val > SPOOL_NUMERIC_BOUNDS.emptySpoolWeightG.max
    ) {
      errors.push(
        `Out-of-range Empty Spool Tare (g) "${val}g" at ${ctx}: must be between ${SPOOL_NUMERIC_BOUNDS.emptySpoolWeightG.min}g and ${SPOOL_NUMERIC_BOUNDS.emptySpoolWeightG.max}g.`
      );
    }
  }

  // 5. Diameter (mm): [1, 5]
  if (isFieldSupplied('diameterMm')) {
    const val = raw.diameterMm;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`Invalid Diameter (mm) "${String(val)}" at ${ctx}.`);
    } else if (
      val < SPOOL_NUMERIC_BOUNDS.diameterMm.min ||
      val > SPOOL_NUMERIC_BOUNDS.diameterMm.max
    ) {
      errors.push(
        `Out-of-range Diameter (mm) "${val}mm" at ${ctx}: must be between ${SPOOL_NUMERIC_BOUNDS.diameterMm.min}mm and ${SPOOL_NUMERIC_BOUNDS.diameterMm.max}mm.`
      );
    }
  }

  // 6. Status: strictly 1 (Active) or 2 (Finished) when supplied
  if (isFieldSupplied('status') && raw.status !== undefined) {
    if (raw.status !== 1 && raw.status !== 2) {
      errors.push(
        `Invalid Status "${String(raw.status)}" at ${ctx}: expected 1 (Active) or 2 (Finished).`
      );
    }
  }

  // 7. Nozzle & Bed Temperatures when supplied and non-empty
  if (isFieldSupplied('nozzleTempC') && typeof raw.nozzleTempC === 'string' && raw.nozzleTempC.trim()) {
    const err = validateTemperatureRangeText(
      raw.nozzleTempC,
      SPOOL_NUMERIC_BOUNDS.nozzleTempC,
      'Nozzle Temp (C)',
      ctx
    );
    if (err) errors.push(err);
  }
  if (isFieldSupplied('bedTempC') && typeof raw.bedTempC === 'string' && raw.bedTempC.trim()) {
    const err = validateTemperatureRangeText(
      raw.bedTempC,
      SPOOL_NUMERIC_BOUNDS.bedTempC,
      'Bed Temp (C)',
      ctx
    );
    if (err) errors.push(err);
  }

  return errors;
}

function classifyCsvHeader(rawHeader: string): CsvSpoolField[] {
  const trimmedHeader = rawHeader.trim();
  const h = trimmedHeader.toLowerCase().replace(/[^a-z0-9]/g, '');
  const matches: CsvSpoolField[] = [];

  if (
    trimmedHeader === '#' ||
    h === 'id' ||
    h === 'spoolid' ||
    h === 'code' ||
    h === 'spoolcode' ||
    h === 'roll' ||
    h === 'spool' ||
    h === 'number' ||
    h === 'num' ||
    h === 'spoolnumber' ||
    h === 'spoolno' ||
    h === 'no'
  ) {
    matches.push('spoolCode');
  }
  if (
    h.includes('lastdried') ||
    h.includes('drieddate') ||
    h.includes('datedried') ||
    h === 'dried'
  ) {
    matches.push('lastDriedDate');
  }
  if (
    h.includes('entereddate') ||
    h.includes('dateentered') ||
    h === 'entered' ||
    h.includes('addeddate') ||
    h.includes('dateadded')
  ) {
    matches.push('enteredDate');
  }
  if (
    h.includes('finisheddate') ||
    h.includes('datefinished') ||
    h.includes('completeddate') ||
    h === 'finishedon'
  ) {
    matches.push('finishedDate');
  }
  if (
    h.includes('lastmodifiedby') ||
    h.includes('modifiedby') ||
    h === 'device' ||
    h === 'workstation'
  ) {
    matches.push('lastModifiedByDevice');
  }
  if (h === 'status' || h === 'state' || h === 'spoolstatus') {
    matches.push('status');
  }
  if (
    h.includes('brand') ||
    h.includes('mfg') ||
    h.includes('manufacturer') ||
    h.includes('vendor') ||
    h.includes('make')
  ) {
    matches.push('brand');
  }
  if (
    h.includes('material') ||
    h.includes('type') ||
    h.includes('polymer') ||
    h.includes('filament')
  ) {
    matches.push('material');
  }

  const isColorHex =
    h.includes('hex') || h === 'colorcode' || h === 'colourcode' || h === 'rgb';
  if (isColorHex) {
    matches.push('colorHex');
  }
  const isStandardHexLabel =
    h === 'colorhex' ||
    h === 'colourhex' ||
    h === 'hex' ||
    h === 'hexcolor' ||
    h === 'hexcolour' ||
    h === 'colorcode' ||
    h === 'colourcode' ||
    h === 'rgb';
  if (
    !isStandardHexLabel &&
    (h.includes('color') ||
      h.includes('colour') ||
      h.includes('shade') ||
      (h.includes('finish') && !h.includes('finished') && !h.includes('date')))
  ) {
    matches.push('colorName');
  }

  if (
    h.includes('location') ||
    h.includes('shelf') ||
    h.includes('rack') ||
    h.includes('bin') ||
    h.includes('box') ||
    h.includes('storage') ||
    h.includes('where') ||
    h.includes('place') ||
    h.includes('slot')
  ) {
    matches.push('location');
  }

  const isEmptyWeight =
    h.includes('empty') || h.includes('tare') || h.includes('spoolweight');
  const isInitialWeight =
    h.includes('initial') ||
    h.includes('capacity') ||
    h.includes('totalweight') ||
    h.includes('startweight') ||
    h.includes('fullweight');
  const isExplicitRemaining =
    h.includes('remain') ||
    h.includes('remaing') ||
    h.includes('left') ||
    h.includes('net');
  const isGenericWeight =
    h.includes('weight') || h.includes('grams') || h === 'g' || h === 'wt' || h === 'kg' || h === 'kgs';

  if (isEmptyWeight) {
    matches.push('emptySpoolWeightG');
  }
  if (isInitialWeight) {
    matches.push('initialWeightG');
  }
  if (isExplicitRemaining || (isGenericWeight && !isEmptyWeight && !isInitialWeight)) {
    matches.push('remainingWeightG');
  }

  if (h.includes('diameter') || h.includes('dia') || h.includes('size')) {
    matches.push('diameterMm');
  }
  if (
    h.includes('nozzle') ||
    h.includes('extruder') ||
    h.includes('hotend') ||
    h.includes('printtemp')
  ) {
    matches.push('nozzleTempC');
  }
  if (h.includes('bed')) {
    matches.push('bedTempC');
  }
  if (h.includes('note') || h.includes('comment') || h.includes('remark')) {
    matches.push('notes');
  }

  return matches;
}

export interface CsvParseResult {
  spools: SpoolInput[];
  warnings: string[];
  errors: string[];
  detectedColumns: Record<string, string>;
  presentFields: CsvSpoolField[];
}

const CSV_KG_HEADER = /(?:\b(?:kgs?|kilograms?)\b|(?:kgs?|kilograms?)[\s)\]]*$)/i;

// Validate a full calendar date before toIsoDateOnly can discard the time suffix.
function isCsvDate(text: string): boolean {
  if (text.length > 64 || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i.test(text)) return false;
  const day = text.slice(0, 10);
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

export function parseSpoolsFromCsv(
  csvText: string,
  deviceName: string = 'Mac Mini M4 (Desktop)',
  startingIndex: number = 1
): CsvParseResult {
  const { records, errors: syntaxErrors } = parseCsvRecords(csvText);

  if (syntaxErrors.length > 0) {
    return {
      spools: [],
      warnings: [],
      errors: syntaxErrors,
      detectedColumns: {},
      presentFields: [],
    };
  }

  if (records.length === 0) {
    return {
      spools: [],
      warnings: ['CSV file is empty.'],
      errors: [],
      detectedColumns: {},
      presentFields: [],
    };
  }

  const headerCells = records[0].cells;
  const colIndexMap: Partial<Record<CsvSpoolField, number>> = {};
  const detectedColumns: Record<string, string> = {};
  const headerErrors: string[] = [];

  const headerClassifications = headerCells.map((rawHeader, idx) => ({
    rawHeader,
    trimmedHeader: rawHeader.trim(),
    idx,
    matches: classifyCsvHeader(rawHeader),
  }));

  const seenFirstRowHeadings = new Set<string>();
  let hasExactDuplicateHeading = false;
  for (const item of headerClassifications) {
    const key = item.trimmedHeader.toLowerCase();
    if (key.length > 0) {
      if (seenFirstRowHeadings.has(key)) {
        hasExactDuplicateHeading = true;
        break;
      }
      seenFirstRowHeadings.add(key);
    }
  }

  const recognizedColumnCount = headerClassifications.filter((c) => c.matches.length > 0).length;
  const hasAmbiguousSingleHeading = headerClassifications.some((c) => c.matches.length > 1);
  const hasKnownHeader =
    recognizedColumnCount >= 2 ||
    (recognizedColumnCount >= 1 && (hasExactDuplicateHeading || hasAmbiguousSingleHeading));

  if (hasKnownHeader) {
    const seenExactHeadings = new Map<string, { idx: number; label: string }>();

    for (const item of headerClassifications) {
      const { trimmedHeader, idx, matches } = item;
      const headingKey = trimmedHeader.toLowerCase();

      // 1. Reject exact duplicate non-empty column headings (including unmapped headings)
      if (headingKey.length > 0) {
        const prevHeading = seenExactHeadings.get(headingKey);
        if (prevHeading) {
          headerErrors.push(
            `Duplicate CSV column heading "${trimmedHeader}" in header (columns ${prevHeading.idx + 1} and ${idx + 1}). Remove or rename duplicate headings.`
          );
          continue;
        }
        seenExactHeadings.set(headingKey, { idx, label: trimmedHeader });
      }

      // 2. Reject single headings that ambiguously match multiple internal fields
      if (matches.length > 1) {
        headerErrors.push(
          `Ambiguous CSV column heading "${trimmedHeader}" at column ${idx + 1}: matches multiple fields (${matches.join(', ')}). Use one unambiguous heading per column.`
        );
        continue;
      }

      // 3. Reject alternative headings mapping to the same internal field
      if (matches.length === 1) {
        const field = matches[0];
        if (field === 'remainingWeightG' || field === 'initialWeightG' || field === 'emptySpoolWeightG') {
          const mixedUnits = CSV_KG_HEADER.test(trimmedHeader) && /\b(?:g|gms?|grams?)\b/i.test(trimmedHeader);
          if (mixedUnits || /\b(?:lbs?|pounds?|oz|ounces?|mg|milligrams?)\b/i.test(trimmedHeader)) {
            headerErrors.push(`Invalid weight unit in "${trimmedHeader}". Use either grams (g) or kilograms (kg) for each column.`);
            continue;
          }
        }
        const prevColIdx = colIndexMap[field];
        if (prevColIdx !== undefined) {
          const prevLabel = detectedColumns[field] || headerCells[prevColIdx].trim();
          headerErrors.push(
            `Ambiguous CSV header: columns ${prevColIdx + 1} ("${prevLabel}") and ${idx + 1} ("${trimmedHeader || '#'}") both map to field "${field}". Keep only one column per field.`
          );
          continue;
        }
        colIndexMap[field] = idx;
        detectedColumns[field] = trimmedHeader || '#';
      }
    }

    if (colIndexMap.spoolCode === undefined) {
      headerErrors.push(
        'Missing required "Spool Code" column in CSV header. Every CSV import must include an explicit Spool Code column.'
      );
    }

    if (headerErrors.length > 0) {
      return {
        spools: [],
        warnings: [],
        errors: headerErrors,
        detectedColumns,
        presentFields: [],
      };
    }
  }

  const detectedFieldList = Object.keys(colIndexMap) as CsvSpoolField[];
  const dataRecords = hasKnownHeader ? records.slice(1) : records;
  const warnings: string[] = [];
  const validationErrors: string[] = [];

  if (!hasKnownHeader) {
    warnings.push('No explicit header row recognized; using positional columns (Code, Brand, Material, Color, Location, Remaining Grams).');
  }

  const spools: SpoolInput[] = [];
  const codeLines = new Map<string, number>();
  const POSITIONAL_FIELDS: Array<{ index: number; field: CsvSpoolField }> = [
    { index: 0, field: 'spoolCode' },
    { index: 1, field: 'brand' },
    { index: 2, field: 'material' },
    { index: 3, field: 'colorName' },
    { index: 4, field: 'location' },
    { index: 5, field: 'remainingWeightG' },
    { index: 6, field: 'initialWeightG' },
    { index: 7, field: 'notes' },
  ];

  dataRecords.forEach((record, idx) => {
    const { cells, startLine } = record;
    if (cells.every((c) => c.trim() === '')) return;

    const rowNum = idx + 1;
    const rowContext = `row ${rowNum} (line ${startLine})`;

    if (hasKnownHeader && cells.length !== headerCells.length) {
      validationErrors.push(
        `Malformed CSV at ${rowContext}: found ${cells.length} column${cells.length === 1 ? '' : 's'}, expected ${headerCells.length} matching the header. Wrap fields containing commas or line breaks in double quotes.`
      );
      return;
    }

    const getCell = (field: CsvSpoolField, fallbackPos?: number): string | undefined => {
      if (hasKnownHeader) {
        const colIdx = colIndexMap[field];
        return colIdx !== undefined ? cells[colIdx] : undefined;
      }
      return fallbackPos !== undefined ? cells[fallbackPos] : undefined;
    };

    // 1. Require explicit non-blank Spool Code (NEVER manufacture identifiers during CSV import!)
    const rawSpoolCode = getCell('spoolCode', 0);
    const trimmedSpoolCode = rawSpoolCode !== undefined ? rawSpoolCode.trim() : '';
    if (!trimmedSpoolCode) {
      validationErrors.push(
        `Missing or blank Spool Code at ${rowContext}. Every CSV row must specify a non-empty Spool Code.`
      );
    } else if (trimmedSpoolCode.length > 32) {
      validationErrors.push(
        `Spool Code "${trimmedSpoolCode}" at ${rowContext} exceeds maximum length of 32 characters.`
      );
    }

    const key = trimmedSpoolCode.toUpperCase();
    const firstLine = codeLines.get(key);
    if (key && firstLine !== undefined) {
      validationErrors.push(`Duplicate Spool Code "${trimmedSpoolCode}" at ${rowContext}, first seen on line ${firstLine}.`);
    } else if (key) {
      codeLines.set(key, startLine);
    }
    const hex = getCell('colorHex')?.trim();
    if (hex && !/^#[0-9a-f]{6}$/i.test(hex)) {
      validationErrors.push(`Invalid colour hex "${hex}" at ${rowContext}. Use #RRGGBB.`);
    }

    // 2. Strict weight parser with pre-sanitisation range validation
    const parseWeightVal = (
      valStr: string | undefined,
      defaultVal: number,
      colLabel: string,
      bounds: { min: number; max: number }
    ): number => {
      if (valStr === undefined || valStr.trim() === '') return defaultVal;
      const trimmed = valStr.trim();
      const match = STRICT_WEIGHT_RE.exec(trimmed);
      if (!match) {
        validationErrors.push(
          `Invalid numeric value "${trimmed}" in column "${colLabel}" at ${rowContext}.`
        );
        return defaultVal;
      }
      const num = Number(match[1]);
      // Explicit units in cells take precedence over the heading.
      const kgHeader = CSV_KG_HEADER.test(colLabel);
      const unit = (match[2] || (kgHeader ? 'kg' : 'g')).toLowerCase();
      if (!Number.isFinite(num)) {
        validationErrors.push(
          `Invalid numeric value "${trimmed}" in column "${colLabel}" at ${rowContext}.`
        );
        return defaultVal;
      }
      const rawGrams = unit.startsWith('k') ? num * 1000 : num;
      if (rawGrams < bounds.min || rawGrams > bounds.max) {
        validationErrors.push(
          `Out-of-range value "${trimmed}" (${Math.round(rawGrams * 100) / 100}g) in column "${colLabel}" at ${rowContext}: must be between ${bounds.min}g and ${bounds.max}g.`
        );
        return defaultVal;
      }
      return Math.round(rawGrams);
    };

    const rawStatusCell = getCell('status');
    let parsedStatus: number | undefined = undefined;
    if (rawStatusCell !== undefined && rawStatusCell.trim() !== '') {
      const stLower = rawStatusCell.trim().toLowerCase();
      if (stLower === '2' || stLower === 'finished' || stLower === 'empty') {
        parsedStatus = 2;
      } else if (stLower === '1' || stLower === 'active') {
        parsedStatus = 1;
      } else {
        validationErrors.push(
          `Invalid Status value "${rawStatusCell.trim()}" at ${rowContext}. Expected 1 (Active) or 2 (Finished).`
        );
      }
    }

    const rawRemaining = getCell('remainingWeightG', 5);
    const rawInitial = getCell('initialWeightG', 6);
    const declaredInitial = rawInitial?.trim() ? parseWeightVal(
      rawInitial, 1000, detectedColumns.initialWeightG || 'Initial Weight (g)',
      SPOOL_NUMERIC_BOUNDS.initialWeightG
    ) : undefined;
    if (rawRemaining !== undefined && !rawRemaining.trim() && parsedStatus !== 2) {
      validationErrors.push(`Blank remaining weight at ${rowContext}. Enter a weight, or omit the column to keep existing weights.`);
    }
    const defaultRemaining = parsedStatus === 2 ? 0 : (declaredInitial ?? 1000);
    const remainingWeightG = parseWeightVal(
      rawRemaining,
      defaultRemaining,
      detectedColumns.remainingWeightG || 'Remaining Weight (g)',
      SPOOL_NUMERIC_BOUNDS.remainingWeightG
    );
    const initialWeightG = declaredInitial ?? Math.max(remainingWeightG, 1000);
    if (remainingWeightG > initialWeightG) {
      validationErrors.push(`Remaining weight exceeds initial weight at ${rowContext}. Check both weights and their units.`);
    }
    const emptySpoolWeightG = parseWeightVal(
      getCell('emptySpoolWeightG'),
      200,
      detectedColumns.emptySpoolWeightG || 'Empty Spool Tare (g)',
      SPOOL_NUMERIC_BOUNDS.emptySpoolWeightG
    );

    // 3. Strict Diameter (mm) validation: [1, 5]
    const rawDiameterCell = getCell('diameterMm');
    let diameterMm = 1.75;
    if (rawDiameterCell !== undefined && rawDiameterCell.trim() !== '') {
      const trimmedDia = rawDiameterCell.trim();
      const diaMatch = STRICT_DIAMETER_RE.exec(trimmedDia);
      const parsedDia = diaMatch ? Number(diaMatch[1]) : Number.NaN;
      if (!Number.isFinite(parsedDia)) {
        validationErrors.push(
          `Invalid Diameter value "${trimmedDia}" at ${rowContext}.`
        );
      } else if (
        parsedDia < SPOOL_NUMERIC_BOUNDS.diameterMm.min ||
        parsedDia > SPOOL_NUMERIC_BOUNDS.diameterMm.max
      ) {
        validationErrors.push(
          `Out-of-range Diameter value "${trimmedDia}" (${parsedDia}mm) at ${rowContext}: must be between ${SPOOL_NUMERIC_BOUNDS.diameterMm.min}mm and ${SPOOL_NUMERIC_BOUNDS.diameterMm.max}mm.`
        );
      } else {
        diameterMm = parsedDia;
      }
    }

    // 4. Validate optional nozzle/bed temperatures when supplied
    const rawNozzleCell = getCell('nozzleTempC');
    if (rawNozzleCell !== undefined && rawNozzleCell.trim() !== '') {
      const tempErr = validateTemperatureRangeText(
        rawNozzleCell,
        SPOOL_NUMERIC_BOUNDS.nozzleTempC,
        detectedColumns.nozzleTempC || 'Nozzle Temp (C)',
        rowContext
      );
      if (tempErr) validationErrors.push(tempErr);
    }
    const rawBedCell = getCell('bedTempC');
    if (rawBedCell !== undefined && rawBedCell.trim() !== '') {
      const tempErr = validateTemperatureRangeText(
        rawBedCell,
        SPOOL_NUMERIC_BOUNDS.bedTempC,
        detectedColumns.bedTempC || 'Bed Temp (C)',
        rowContext
      );
      if (tempErr) validationErrors.push(tempErr);
    }

    const parseOptionalDateCell = (
      field: 'lastDriedDate' | 'enteredDate' | 'finishedDate',
      preserveFullIso: boolean
    ): string | null | undefined => {
      const cell = getCell(field);
      if (cell === undefined) return undefined;
      const trimmed = cell.trim();
      if (!trimmed) return null;
      const isoOnly = isCsvDate(trimmed) ? trimmed.slice(0, 10) : '';
      if (!isoOnly) {
        validationErrors.push(
          `Invalid date "${trimmed}" in column "${detectedColumns[field] || field}" at ${rowContext}. Expected YYYY-MM-DD or ISO-8601 date.`
        );
        return null;
      }
      return preserveFullIso ? trimmed.slice(0, 64) : isoOnly;
    };

    const parsedLastDriedDate = parseOptionalDateCell('lastDriedDate', true);
    const parsedEnteredDate = parseOptionalDateCell('enteredDate', false);
    const parsedFinishedDate = parseOptionalDateCell('finishedDate', false);

    const rawDeviceCell = getCell('lastModifiedByDevice');
    const resolvedDevice =
      rawDeviceCell !== undefined && rawDeviceCell.trim().length > 0
        ? rawDeviceCell.trim()
        : deviceName;

    const spool = sanitizeSpoolInput(
      {
        spoolCode: trimmedSpoolCode,
        brand: getCell('brand', 1) || 'Bambu Labs',
        material: getCell('material', 2) || 'PLA',
        colorName: getCell('colorName', 3) || 'Black',
        colorHex: getCell('colorHex'),
        location: getCell('location', 4) || 'Long Shelf',
        status: parsedStatus,
        remainingWeightG,
        initialWeightG,
        emptySpoolWeightG,
        diameterMm,
        nozzleTempC: rawNozzleCell,
        bedTempC: rawBedCell,
        notes: getCell('notes', 7) || '',
        lastModifiedByDevice: resolvedDevice,
        lastDriedDate: parsedLastDriedDate ?? null,
        enteredDate: parsedEnteredDate ?? null,
        finishedDate: hasKnownHeader && colIndexMap.finishedDate !== undefined
          ? (parsedFinishedDate ?? null)
          : parsedFinishedDate,
      },
      startingIndex + idx
    );

    const rowProvidedFields: CsvSpoolField[] = hasKnownHeader
      ? detectedFieldList
      : POSITIONAL_FIELDS.filter((p) => p.index < cells.length).map((p) => p.field);

    attachCsvProvidedFields(spool, rowProvidedFields);
    spools.push(spool);
  });

  if (validationErrors.length > 0) {
    return {
      spools: [],
      warnings,
      errors: validationErrors,
      detectedColumns,
      presentFields: hasKnownHeader ? detectedFieldList : [],
    };
  }

  return {
    spools,
    warnings,
    errors: [],
    detectedColumns,
    presentFields: hasKnownHeader ? detectedFieldList : [],
  };
}

export function exportSpoolsToCsv(spools: SpoolRecord[]): string {
  const headers = [
    'Spool Code',
    'Brand',
    'Material',
    'Color',
    'Color Hex',
    'Location',
    'Status',
    'Remaining Weight (g)',
    'Initial Weight (g)',
    'Empty Spool Tare (g)',
    'Diameter (mm)',
    'Nozzle Temp (C)',
    'Bed Temp (C)',
    'Notes',
    'Last Modified By',
    'Last Dried Date',
    'Entered Date',
    'Finished Date',
  ];

  const escapeCsvCell = (val: string | number | null | undefined): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = spools.map((s) =>
    [
      s.spoolCode,
      s.brand,
      s.material,
      s.colorName,
      s.colorHex,
      s.location,
      s.remainingWeightG <= 0 || s.status === 2 ? 2 : 1,
      s.remainingWeightG,
      s.initialWeightG,
      s.emptySpoolWeightG,
      s.diameterMm,
      s.nozzleTempC,
      s.bedTempC,
      s.notes,
      s.lastModifiedByDevice,
      s.lastDriedDate ? String(s.lastDriedDate).trim() : '',
      s.enteredDate ? toIsoDateOnly(s.enteredDate) : '',
      s.finishedDate ? toIsoDateOnly(s.finishedDate) : '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}

export function classifyColorGroup(colorName: string, colorHex: string): { group: string; hex: string } {
  const lower = (colorName || '').toLowerCase();
  if (lower.includes('black') || lower.includes('charcoal') || lower.includes('carbon') || lower.includes('-cf') || lower.includes('fiberon')) {
    return { group: 'Black & Charcoal', hex: '#18181B' };
  }
  if (lower.includes('white') || lower.includes('ivory') || lower.includes('bone') || lower.includes('marble')) {
    return { group: 'White & Ivory', hex: '#F8FAFC' };
  }
  if (lower.includes('gray') || lower.includes('grey') || lower.includes('silver') || lower.includes('slate') || lower.includes('titan')) {
    return { group: 'Gray & Silver', hex: '#64748B' };
  }
  if (lower.includes('red') || lower.includes('crimson') || lower.includes('scarlet') || lower.includes('burgundy') || lower.includes('cherry') || lower.includes('lipstick') || lower.includes('carmine')) {
    return { group: 'Red & Crimson', hex: '#DC2626' };
  }
  if (lower.includes('orange') || lower.includes('terracotta') || lower.includes('tangerine') || lower.includes('mandarin')) {
    return { group: 'Orange & Terracotta', hex: '#EA580C' };
  }
  if (lower.includes('yellow') || lower.includes('gold') || lower.includes('lemon') || lower.includes('pineapple')) {
    return { group: 'Yellow & Gold', hex: '#EAB308' };
  }
  if (lower.includes('green') || lower.includes('olive') || lower.includes('forest') || lower.includes('mint') || lower.includes('matcha') || lower.includes('emerald')) {
    return { group: 'Green & Olive', hex: '#16A34A' };
  }
  if (lower.includes('blue') || lower.includes('navy') || lower.includes('cobalt') || lower.includes('azure') || lower.includes('cyan') || lower.includes('teal') || lower.includes('marine') || lower.includes('sky')) {
    return { group: 'Blue & Teal', hex: '#2563EB' };
  }
  if (lower.includes('purple') || lower.includes('violet') || lower.includes('lilac') || lower.includes('pink') || lower.includes('sakura') || lower.includes('magenta')) {
    return { group: 'Purple & Pink', hex: '#9333EA' };
  }
  if (lower.includes('brown') || lower.includes('wood') || lower.includes('chocolate') || lower.includes('latte') || lower.includes('copper') || lower.includes('bronze')) {
    return { group: 'Brown, Wood & Bronze', hex: '#92400E' };
  }
  if (lower.includes('clear') || lower.includes('transparent') || lower.includes('translucent') || lower.includes('natural')) {
    return { group: 'Clear & Natural', hex: '#CBD5E1' };
  }
  return { group: colorName || 'Other Shade', hex: colorHex || '#64748B' };
}

export function computeInventoryMetrics(spools: SpoolRecord[]): InventoryMetrics {
  let totalRemainingGrams = 0;
  let totalCapacityGrams = 0;
  let activeSpools = 0;
  let lowStockCount = 0;
  let emptyCount = 0;

  const matMap = new Map<string, { spoolCount: number; remainingGrams: number; initialGrams: number }>();
  const colorMap = new Map<string, { colorHex: string; spoolCount: number; remainingGrams: number }>();
  const locMap = new Map<string, { spoolCount: number; remainingGrams: number }>();

  for (const s of spools) {
    const status = getStockStatus(s.remainingWeightG, s.initialWeightG, s.location, s.status);
    if (status === 'empty') {
      emptyCount++;
    } else {
      activeSpools++;
      totalRemainingGrams += s.remainingWeightG;
      totalCapacityGrams += s.initialWeightG;
      if (status === 'low' || status === 'critical') {
        lowStockCount++;
      }
    }

    const matEntry = matMap.get(s.material) || { spoolCount: 0, remainingGrams: 0, initialGrams: 0 };
    if (status !== 'empty') {
      matEntry.spoolCount += 1;
      matEntry.remainingGrams += s.remainingWeightG;
      matEntry.initialGrams += s.initialWeightG;
      matMap.set(s.material, matEntry);
    }

    const { group, hex } = classifyColorGroup(s.colorName, s.colorHex);
    const colEntry = colorMap.get(group) || { colorHex: hex, spoolCount: 0, remainingGrams: 0 };
    if (status !== 'empty') {
      colEntry.spoolCount += 1;
      colEntry.remainingGrams += s.remainingWeightG;
      colorMap.set(group, colEntry);
    }

    const locEntry = locMap.get(s.location) || { spoolCount: 0, remainingGrams: 0 };
    locEntry.spoolCount += 1;
    locEntry.remainingGrams += s.remainingWeightG;
    locMap.set(s.location, locEntry);
  }

  const activeDenominator = Math.max(1, activeSpools);

  const materialBreakdown = Array.from(matMap.entries())
    .map(([material, stats]) => ({
      material,
      spoolCount: stats.spoolCount,
      remainingGrams: stats.remainingGrams,
      initialGrams: stats.initialGrams,
      averageRemainingGrams: Math.round(stats.remainingGrams / Math.max(1, stats.spoolCount)),
      percentageOfRolls: Math.round((stats.spoolCount / activeDenominator) * 1000) / 10,
    }))
    .sort((a, b) => b.spoolCount - a.spoolCount || b.remainingGrams - a.remainingGrams);

  const colorBreakdown = Array.from(colorMap.entries())
    .map(([colorGroup, stats]) => ({
      colorGroup,
      colorHex: stats.colorHex,
      spoolCount: stats.spoolCount,
      remainingGrams: stats.remainingGrams,
      percentageOfRolls: Math.round((stats.spoolCount / activeDenominator) * 1000) / 10,
    }))
    .sort((a, b) => b.spoolCount - a.spoolCount || b.remainingGrams - a.remainingGrams);

  const locationBreakdown = Array.from(locMap.entries())
    .map(([location, stats]) => ({ location, ...stats }))
    .sort((a, b) => a.location.localeCompare(b.location));

  return {
    totalSpools: spools.length,
    activeSpools,
    totalRemainingKg: Math.round((totalRemainingGrams / 1000) * 100) / 100,
    totalCapacityKg: Math.round((totalCapacityGrams / 1000) * 100) / 100,
    averageRemainingWeightG: activeSpools > 0 ? Math.round(totalRemainingGrams / activeSpools) : 0,
    lowStockCount,
    emptyCount,
    uniqueMaterials: matMap.size,
    uniqueLocations: locMap.size,
    materialBreakdown,
    colorBreakdown,
    locationBreakdown,
  };
}

export const H2S_SLOT_IDS: readonly H2SSlotId[] = [
  'A1',
  'A2',
  'A3',
  'A4',
  'B1',
  'B2',
  'B3',
  'B4',
  'HT-1',
];

export function isActiveSpool(spool: SpoolRecord): boolean {
  return (
    spool.status !== 2 &&
    spool.remainingWeightG > 0 &&
    spool.location.trim().toLowerCase() !== 'finished'
  );
}

export function createEmptyH2SSlots(): Record<H2SSlotId, string | null> {
  return {
    A1: null,
    A2: null,
    A3: null,
    A4: null,
    B1: null,
    B2: null,
    B3: null,
    B4: null,
    'HT-1': null,
  };
}

/**
 * Assigns a spool to a target H2S slot (or unloads when spoolId is null).
 * Automatically prevents assigning the exact same physical spool ID to two different
 * slots at the same time by clearing it from its previous slot first.
 */
export function assignSpoolToH2SSlot(
  currentSlots: Record<H2SSlotId, string | null>,
  targetSlot: H2SSlotId,
  spoolId: string | null
): Record<H2SSlotId, string | null> {
  const next: Record<H2SSlotId, string | null> = { ...currentSlots };
  const cleanId = spoolId && spoolId.trim().length > 0 ? spoolId.trim() : null;

  if (cleanId) {
    for (const slotId of H2S_SLOT_IDS) {
      if (next[slotId] === cleanId) {
        next[slotId] = null;
      }
    }
  }

  next[targetSlot] = cleanId;
  return next;
}

export function getLoadedSlotForSpool(
  slots: Record<H2SSlotId, string | null>,
  spoolId: string
): H2SSlotId | null {
  if (!spoolId) return null;
  for (const slotId of H2S_SLOT_IDS) {
    if (slots[slotId] === spoolId) {
      return slotId;
    }
  }
  return null;
}

export function isAms1Location(location: string): boolean {
  const trimmed = (location || '').trim();
  return (
    /^ams\s*1(\s*-\s*slot\s*[1-4])?$/i.test(trimmed) ||
    /^ams\s*2\s*pro\s*[-—]?\s*unit\s*a/i.test(trimmed)
  );
}

export function isAms2Location(location: string): boolean {
  const trimmed = (location || '').trim();
  return (
    /^ams\s*2(\s*-\s*slot\s*[1-4])?$/i.test(trimmed) ||
    /^ams\s*2\s*pro\s*[-—]?\s*unit\s*b/i.test(trimmed)
  );
}

export function isAmsHtLocation(location: string): boolean {
  const trimmed = (location || '').trim();
  return /^ams\s*ht(\s*-\s*slot\s*1)?$/i.test(trimmed);
}

export function isAnyAmsLocation(location: string): boolean {
  return isAms1Location(location) || isAms2Location(location) || isAmsHtLocation(location);
}

export function getUnitLocationForH2SSlot(slotId: H2SSlotId): 'AMS1' | 'AMS2' | 'AMS HT' {
  if (slotId === 'A1' || slotId === 'A2' || slotId === 'A3' || slotId === 'A4') {
    return 'AMS1';
  }
  if (slotId === 'B1' || slotId === 'B2' || slotId === 'B3' || slotId === 'B4') {
    return 'AMS2';
  }
  return 'AMS HT';
}

export function getExplicitH2SSlotFromLocation(location: string): H2SSlotId | null {
  const trimmed = (location || '').trim();
  const m1 = trimmed.match(/^ams\s*1\s*-\s*slot\s*([1-4])$/i);
  if (m1) {
    return `A${m1[1]}` as H2SSlotId;
  }
  const m2 = trimmed.match(/^ams\s*2\s*-\s*slot\s*([1-4])$/i);
  if (m2) {
    return `B${m2[1]}` as H2SSlotId;
  }
  if (isAmsHtLocation(trimmed)) {
    return 'HT-1';
  }
  return null;
}

/**
 * Reconciles and syncs the 9-slot Bambu H2S Active Slot Map with the active spools in inventory:
 * - AMS 2 Pro — Unit A (A1–A4) <-> Spools with location AMS1 (or AMS1 - Slot 1..4)
 * - AMS 2 Pro — Unit B (B1–B4) <-> Spools with location AMS2 (or AMS2 - Slot 1..4)
 * - AMS HT — High-Temp Bay (HT-1) <-> Spools with location AMS HT
 */
export function syncH2SSlotMapWithSpools(
  raw: Partial<H2SSlotMapState> | null | undefined,
  spools: SpoolRecord[]
): H2SSlotMapState {
  const slots = createEmptyH2SSlots();
  const unitStatus = {
    unitA: (raw?.unitStatus?.unitA === 'Drying' ? 'Drying' : 'Ready') as 'Ready' | 'Drying',
    unitB: (raw?.unitStatus?.unitB === 'Drying' ? 'Drying' : 'Ready') as 'Ready' | 'Drying',
    unitHT: (raw?.unitStatus?.unitHT === 'Drying' ? 'Drying' : 'Ready') as 'Ready' | 'Drying',
  };

  if (spools.length === 0) {
    const seen = new Set<string>();
    if (raw && raw.slots && typeof raw.slots === 'object') {
      for (const slotId of H2S_SLOT_IDS) {
        const candidate = raw.slots[slotId];
        if (typeof candidate === 'string' && candidate.trim().length > 0 && !seen.has(candidate)) {
          slots[slotId] = candidate;
          seen.add(candidate);
        }
      }
    }
    return { slots, unitStatus };
  }

  const active = spools
    .filter(isActiveSpool)
    .sort((a, b) =>
      String(a.spoolCode).localeCompare(String(b.spoolCode), undefined, { numeric: true })
    );
  const activeById = new Map<string, SpoolRecord>(active.map((s) => [s.id, s]));
  const placedIds = new Set<string>();

  const syncUnitGroup = (
    unitSlots: H2SSlotId[],
    unitPredicate: (loc: string) => boolean
  ) => {
    const unitSpools = active.filter((s) => unitPredicate(s.location));

    // Step 1: Preserve existing slot assignments in raw.slots if the spool is active and belongs to this AMS unit
    if (raw && raw.slots && typeof raw.slots === 'object') {
      for (const slotId of unitSlots) {
        const existingId = raw.slots[slotId];
        if (existingId && !placedIds.has(existingId)) {
          const sp = activeById.get(existingId);
          if (sp && unitPredicate(sp.location)) {
            slots[slotId] = existingId;
            placedIds.add(existingId);
          }
        }
      }
    }

    // Step 2: Place any remaining active spools for this unit that have an explicit slot number (e.g. "AMS1 - Slot 2")
    for (const sp of unitSpools) {
      if (placedIds.has(sp.id)) continue;
      const explicitSlot = getExplicitH2SSlotFromLocation(sp.location);
      if (explicitSlot && unitSlots.includes(explicitSlot) && !slots[explicitSlot]) {
        slots[explicitSlot] = sp.id;
        placedIds.add(sp.id);
      }
    }

    // Step 3: Place any remaining active spools for this unit (e.g. location === "AMS1" or "AMS2") into open slots in order
    for (const sp of unitSpools) {
      if (placedIds.has(sp.id)) continue;
      const openSlot = unitSlots.find((slotId) => !slots[slotId]);
      if (openSlot) {
        slots[openSlot] = sp.id;
        placedIds.add(sp.id);
      }
    }
  };

  // Sync Unit A (A1..A4) <-> AMS1
  syncUnitGroup(['A1', 'A2', 'A3', 'A4'], isAms1Location);
  // Sync Unit B (B1..B4) <-> AMS2
  syncUnitGroup(['B1', 'B2', 'B3', 'B4'], isAms2Location);
  // Sync Unit HT (HT-1) <-> AMS HT
  syncUnitGroup(['HT-1'], isAmsHtLocation);

  return {
    slots,
    unitStatus,
  };
}

export function buildDefaultH2SSlotMap(spools: SpoolRecord[]): H2SSlotMapState {
  return syncH2SSlotMapWithSpools(null, spools);
}

export function sanitizeH2SSlotMap(
  raw: Partial<H2SSlotMapState> | null | undefined,
  spools: SpoolRecord[]
): H2SSlotMapState {
  return syncH2SSlotMapWithSpools(raw, spools);
}

export function isDrierLocation(location: string): boolean {
  const lower = (location || '').toLowerCase();
  return lower.includes('drier') || lower.includes('dryer') || lower.includes('sunlu') || lower.includes('ams ht');
}

export function prepareUnloadedSpoolUpdate(
  spool: SpoolRecord,
  newLocationRaw: string,
  newRemainingWeightRaw: number,
  deviceName: string,
  nowIso: string = new Date().toISOString()
): Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> {
  const rawLoc = newLocationRaw || spool.location || 'Long Shelf';
  const isFinishedLoc = rawLoc.trim().toLowerCase() === 'finished';
  const clampedWeight = Number.isFinite(newRemainingWeightRaw)
    ? Math.max(0, Math.min(10000, Math.round(newRemainingWeightRaw)))
    : spool.remainingWeightG;

  const isFinished = clampedWeight <= 0 || isFinishedLoc;
  const finalLoc = isFinished ? 'Finished' : normalizeLocationName(rawLoc);
  const finalWeight = isFinished ? 0 : clampedWeight;

  const wasInDrier = isDrierLocation(spool.location);
  const isInDrierNow = isDrierLocation(finalLoc);
  const shouldUpdateDriedDate = wasInDrier && !isInDrierNow;
  const existingFinished = toIsoDateOnly(spool.finishedDate);

  return {
    location: finalLoc,
    remainingWeightG: finalWeight,
    status: isFinished ? 2 : 1,
    lastModifiedByDevice: (deviceName || spool.lastModifiedByDevice || 'Mac Mini M4 (Desktop)').slice(0, 64),
    lastDriedDate: shouldUpdateDriedDate ? nowIso : (spool.lastDriedDate ?? null),
    finishedDate: isFinished ? (existingFinished || nowIso.slice(0, 10)) : null,
  };
}

export interface HardwareSlotSwapOrUnloadParams {
  spools: SpoolRecord[];
  slotMap: H2SSlotMapState;
  h2sSlotId?: H2SSlotId | null;
  slotTargetLocation?: string;
  outgoingSpool: SpoolRecord | null;
  outgoingNewLocation: string;
  outgoingNewRemainingWeightG: number;
  replacementSpoolId?: string | null;
  deviceName: string;
  nowIso?: string;
}

export interface HardwareSlotSwapOrUnloadResult {
  nextSpools: SpoolRecord[];
  nextSlotMap: H2SSlotMapState;
  outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null;
  replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice'> & { id: string }) | null;
}

/**
 * Pure helper that atomically computes the updated spool list and H2S slot map when unloading
 * or swapping a spool in any hardware slot (AMS1 A1-A4, AMS2 B1-B4, AMS HT HT-1, or SUNLU S4 Drier slots).
 * Preserves the outgoing spool's chosen destination location and updated remaining weight.
 */
export function applyHardwareSlotSwapOrUnload(
  params: HardwareSlotSwapOrUnloadParams
): HardwareSlotSwapOrUnloadResult {
  const {
    spools,
    slotMap,
    h2sSlotId = null,
    slotTargetLocation,
    outgoingSpool,
    outgoingNewLocation,
    outgoingNewRemainingWeightG,
    replacementSpoolId = null,
    deviceName,
    nowIso = new Date().toISOString(),
  } = params;

  const cleanReplacementId =
    replacementSpoolId && replacementSpoolId.trim().length > 0 ? replacementSpoolId.trim() : null;

  const targetLocationForReplacement = h2sSlotId
    ? getUnitLocationForH2SSlot(h2sSlotId)
    : normalizeLocationName(slotTargetLocation || 'Long Shelf');

  let outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null = null;
  if (outgoingSpool && outgoingSpool.id !== cleanReplacementId) {
    const prepared = prepareUnloadedSpoolUpdate(
      outgoingSpool,
      outgoingNewLocation,
      outgoingNewRemainingWeightG,
      deviceName,
      nowIso
    );
    outgoingPatch = {
      id: outgoingSpool.id,
      ...prepared,
    };
  }

  let replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice'> & { id: string }) | null = null;
  if (cleanReplacementId) {
    const incomingSpool = spools.find((s) => s.id === cleanReplacementId);
    if (incomingSpool) {
      replacementPatch = {
        id: incomingSpool.id,
        location: targetLocationForReplacement,
        lastModifiedByDevice: (deviceName || incomingSpool.lastModifiedByDevice || 'Mac Mini M4 (Desktop)').slice(0, 64),
      };
    }
  }

  const nextSpools = spools.map((s) => {
    if (outgoingPatch && s.id === outgoingPatch.id) {
      return {
        ...s,
        location: outgoingPatch.location,
        remainingWeightG: outgoingPatch.remainingWeightG,
        status: outgoingPatch.status,
        lastModifiedByDevice: outgoingPatch.lastModifiedByDevice,
        lastDriedDate: outgoingPatch.lastDriedDate,
        finishedDate: outgoingPatch.finishedDate,
        updatedAt: nowIso,
      };
    }
    if (replacementPatch && s.id === replacementPatch.id) {
      return {
        ...s,
        location: replacementPatch.location,
        lastModifiedByDevice: replacementPatch.lastModifiedByDevice,
        updatedAt: nowIso,
      };
    }
    return s;
  });

  let nextSlots = { ...slotMap.slots };
  if (h2sSlotId) {
    nextSlots = assignSpoolToH2SSlot(nextSlots, h2sSlotId, cleanReplacementId);
  } else {
    // Non-AMS hardware slot (e.g. SUNLU S4 Drier - Slot 1..4):
    // If the replacement spool was previously loaded in an H2S slot, clear that H2S slot
    if (cleanReplacementId) {
      const prevH2SSlot = getLoadedSlotForSpool(nextSlots, cleanReplacementId);
      if (prevH2SSlot) {
        nextSlots = assignSpoolToH2SSlot(nextSlots, prevH2SSlot, null);
      }
    }
    if (outgoingPatch) {
      const prevOutgoingSlot = getLoadedSlotForSpool(nextSlots, outgoingPatch.id);
      if (prevOutgoingSlot) {
        nextSlots = assignSpoolToH2SSlot(nextSlots, prevOutgoingSlot, null);
      }
    }
  }

  const nextSlotMap = syncH2SSlotMapWithSpools(
    {
      ...slotMap,
      slots: nextSlots,
    },
    nextSpools
  );

  return {
    nextSpools,
    nextSlotMap,
    outgoingPatch,
    replacementPatch,
  };
}

export type FilamentFinishType = 'cf' | 'silk' | 'translucent' | 'matte' | 'standard';

/**
 * Determines whether text placed directly on top of a filament hex color should be
 * 'dark' (slate-900 for light filaments like white/yellow) or 'light' (white for dark filaments).
 */
export function getContrastTextForHex(hex: string): 'light' | 'dark' {
  const clean = (hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return 'light';
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  // Perceived luminance formula
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance > 0.62 ? 'dark' : 'light';
}

/**
 * Infers the visual surface finish of a spool from its material and color name
 * to render Carbon Fiber weave, Silk/Metallic sheen, Translucent, or Matte styling.
 */
export function getFilamentFinishType(material: string, colorName: string): FilamentFinishType {
  const combined = `${material || ''} ${colorName || ''}`.toLowerCase();
  if (/\bcf\b|-cf|carbon/i.test(combined)) {
    return 'cf';
  }
  if (/silk|metal|gold|silver|copper|bronze|brass|galaxy|mystic|chameleon|sparkle|glitter/i.test(combined)) {
    return 'silk';
  }
  if (/trans|clear|glass|ice|natural|glow/i.test(combined)) {
    return 'translucent';
  }
  if (/matte/i.test(combined)) {
    return 'matte';
  }
  return 'standard';
}

/**
 * Calculates how many grams of filament have been consumed from a single spool.
 * For finished spools (status === 2 or remainingWeightG <= 0), the entire initial capacity
 * (defaulting to 1000g if initialWeightG was not set) counts as consumed.
 */
export function calculateSpoolConsumedGrams(spool: SpoolRecord): number {
  const isFinished = !isActiveSpool(spool);
  const rawInitial =
    Number.isFinite(spool.initialWeightG) && spool.initialWeightG > 0
      ? spool.initialWeightG
      : 1000;
  const effectiveInitial = Math.max(rawInitial, spool.remainingWeightG);
  if (isFinished) {
    return Math.round(effectiveInitial);
  }
  return Math.max(0, Math.round(effectiveInitial - spool.remainingWeightG));
}

export function createUsageLogEntry(params: {
  spool: SpoolRecord;
  previousWeightG: number;
  newWeightG: number;
  source: UsageLogEntry['source'];
  timestamp?: string;
}): UsageLogEntry | null {
  const {
    spool,
    previousWeightG,
    newWeightG,
    source,
    timestamp = new Date().toISOString(),
  } = params;
  const gramsUsed = Math.round(previousWeightG - newWeightG);
  if (!Number.isFinite(gramsUsed) || gramsUsed <= 0) {
    return null;
  }
  return {
    id: `usage-${spool.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    spoolId: spool.id,
    spoolCode: spool.spoolCode,
    brand: spool.brand || 'Generic',
    material: spool.material || 'PLA',
    colorName: spool.colorName || 'Unknown',
    colorHex: spool.colorHex || '#64748B',
    gramsUsed,
    remainingAfterG: Math.max(0, Math.round(newWeightG)),
    source,
    timestamp,
  };
}

export function appendUsageLogEntry(
  existingLog: UsageLogEntry[],
  newEntry: UsageLogEntry | null,
  maxEntries: number = 250
): UsageLogEntry[] {
  if (!newEntry || newEntry.gramsUsed <= 0) {
    return existingLog;
  }
  return [newEntry, ...existingLog].slice(0, maxEntries);
}

/**
 * Computes comprehensive filament consumption, finished roll counts, most-used colour rankings,
 * and backup-aware low-stock watch list across active and finished spools.
 */
export function computeUsageAnalytics(
  allSpools: SpoolRecord[],
  scope: UsageScopeFilter = 'ALL',
  materialFilter: string = 'ALL'
): UsageAnalyticsMetrics {
  const normalizedMaterialFilter = (materialFilter || 'ALL').trim();

  const scopedSpools = allSpools.filter((s) => {
    if (normalizedMaterialFilter !== 'ALL' && s.material !== normalizedMaterialFilter) {
      return false;
    }
    const active = isActiveSpool(s);
    if (scope === 'ACTIVE') return active;
    if (scope === 'FINISHED') return !active;
    return true;
  });

  let activeRollsInScope = 0;
  let finishedRollsInScope = 0;
  let totalConsumedGrams = 0;
  let totalRemainingGrams = 0;
  let totalInitialGrams = 0;

  const brandMap = new Map<
    string,
    {
      brand: string;
      totalRolls: number;
      activeRolls: number;
      finishedRolls: number;
      consumedGrams: number;
      remainingGrams: number;
      initialGrams: number;
    }
  >();

  const colorShadeMap = new Map<
    string,
    {
      colorName: string;
      colorGroup: string;
      colorHex: string;
      materialsSet: Set<string>;
      totalRolls: number;
      activeRolls: number;
      finishedRolls: number;
      consumedGrams: number;
      remainingGrams: number;
    }
  >();

  const colorFamilyMap = new Map<
    string,
    {
      colorName: string;
      colorGroup: string;
      colorHex: string;
      materialsSet: Set<string>;
      totalRolls: number;
      activeRolls: number;
      finishedRolls: number;
      consumedGrams: number;
      remainingGrams: number;
    }
  >();

  for (const s of scopedSpools) {
    const active = isActiveSpool(s);
    const consumed = calculateSpoolConsumedGrams(s);
    const remaining = active ? Math.max(0, s.remainingWeightG) : 0;
    const initial = Math.max(s.initialWeightG || 1000, remaining + consumed);

    if (active) {
      activeRollsInScope += 1;
    } else {
      finishedRollsInScope += 1;
    }

    totalConsumedGrams += consumed;
    totalRemainingGrams += remaining;
    totalInitialGrams += initial;

    // 1. Brand aggregation
    const brandLabel = (s.brand || 'Generic').trim() || 'Generic';
    const brandKey = brandLabel.toLowerCase();
    const bEntry = brandMap.get(brandKey) || {
      brand: brandLabel,
      totalRolls: 0,
      activeRolls: 0,
      finishedRolls: 0,
      consumedGrams: 0,
      remainingGrams: 0,
      initialGrams: 0,
    };
    bEntry.totalRolls += 1;
    if (active) bEntry.activeRolls += 1;
    else bEntry.finishedRolls += 1;
    bEntry.consumedGrams += consumed;
    bEntry.remainingGrams += remaining;
    bEntry.initialGrams += initial;
    brandMap.set(brandKey, bEntry);

    // 2. Specific Colour Shade aggregation
    const shadeLabel = (s.colorName || 'Unspecified Shade').trim() || 'Unspecified Shade';
    const shadeKey = shadeLabel.toLowerCase();
    const { group: familyGroup, hex: familyHex } = classifyColorGroup(s.colorName, s.colorHex);
    const sEntry = colorShadeMap.get(shadeKey) || {
      colorName: shadeLabel,
      colorGroup: familyGroup,
      colorHex: s.colorHex || familyHex,
      materialsSet: new Set<string>(),
      totalRolls: 0,
      activeRolls: 0,
      finishedRolls: 0,
      consumedGrams: 0,
      remainingGrams: 0,
    };
    sEntry.materialsSet.add(s.material);
    sEntry.totalRolls += 1;
    if (active) sEntry.activeRolls += 1;
    else sEntry.finishedRolls += 1;
    sEntry.consumedGrams += consumed;
    sEntry.remainingGrams += remaining;
    colorShadeMap.set(shadeKey, sEntry);

    // 3. Colour Family aggregation
    const fEntry = colorFamilyMap.get(familyGroup) || {
      colorName: familyGroup,
      colorGroup: familyGroup,
      colorHex: familyHex,
      materialsSet: new Set<string>(),
      totalRolls: 0,
      activeRolls: 0,
      finishedRolls: 0,
      consumedGrams: 0,
      remainingGrams: 0,
    };
    fEntry.materialsSet.add(s.material);
    fEntry.totalRolls += 1;
    if (active) fEntry.activeRolls += 1;
    else fEntry.finishedRolls += 1;
    fEntry.consumedGrams += consumed;
    fEntry.remainingGrams += remaining;
    colorFamilyMap.set(familyGroup, fEntry);
  }

  const brandUsageBreakdown: BrandUsageStatItem[] = Array.from(brandMap.values())
    .map((b) => ({
      ...b,
      consumptionRatePct: Math.round((b.consumedGrams / Math.max(1, b.initialGrams)) * 100),
    }))
    .sort(
      (a, b) =>
        b.consumedGrams - a.consumedGrams ||
        b.finishedRolls - a.finishedRolls ||
        b.totalRolls - a.totalRolls
    );

  const colorShadeUsageBreakdown: ColorUsageStatItem[] = Array.from(colorShadeMap.entries())
    .map(([colorKey, c]) => ({
      colorKey,
      colorName: c.colorName,
      colorGroup: c.colorGroup,
      colorHex: c.colorHex,
      materials: Array.from(c.materialsSet).sort(),
      totalRolls: c.totalRolls,
      activeRolls: c.activeRolls,
      finishedRolls: c.finishedRolls,
      consumedGrams: c.consumedGrams,
      remainingGrams: c.remainingGrams,
    }))
    .sort(
      (a, b) =>
        b.consumedGrams - a.consumedGrams ||
        b.totalRolls - a.totalRolls ||
        b.finishedRolls - a.finishedRolls
    );

  const colorFamilyUsageBreakdown: ColorUsageStatItem[] = Array.from(colorFamilyMap.entries())
    .map(([colorKey, c]) => ({
      colorKey,
      colorName: c.colorName,
      colorGroup: c.colorGroup,
      colorHex: c.colorHex,
      materials: Array.from(c.materialsSet).sort(),
      totalRolls: c.totalRolls,
      activeRolls: c.activeRolls,
      finishedRolls: c.finishedRolls,
      consumedGrams: c.consumedGrams,
      remainingGrams: c.remainingGrams,
    }))
    .sort(
      (a, b) =>
        b.consumedGrams - a.consumedGrams ||
        b.totalRolls - a.totalRolls ||
        b.finishedRolls - a.finishedRolls
    );

  // 4. Backup-aware Low-Stock Watch List (evaluates active rolls <= 250g)
  const allActiveSpools = allSpools.filter(isActiveSpool);
  const lowCandidateSpools = allActiveSpools.filter((s) => {
    if (normalizedMaterialFilter !== 'ALL' && s.material !== normalizedMaterialFilter) {
      return false;
    }
    const st = getStockStatus(s.remainingWeightG, s.initialWeightG, s.location, s.status);
    return st === 'low' || st === 'critical';
  });

  const lowStockWatchList: LowStockWatchItem[] = lowCandidateSpools
    .map((lowSpool) => {
      const lowStatus = getStockStatus(
        lowSpool.remainingWeightG,
        lowSpool.initialWeightG,
        lowSpool.location,
        lowSpool.status
      ) as 'low' | 'critical';
      const lowGroup = classifyColorGroup(lowSpool.colorName, lowSpool.colorHex).group;
      const lowShade = (lowSpool.colorName || '').trim().toLowerCase();

      // A healthy backup roll is another active roll (>250g) of the same material and same colour shade or colour family
      const backups = allActiveSpools.filter((other) => {
        if (other.id === lowSpool.id) return false;
        if (other.remainingWeightG <= 250) return false;
        if (other.material.trim().toLowerCase() !== lowSpool.material.trim().toLowerCase()) {
          return false;
        }
        const otherShade = (other.colorName || '').trim().toLowerCase();
        const otherGroup = classifyColorGroup(other.colorName, other.colorHex).group;
        return otherShade === lowShade || otherGroup === lowGroup;
      });

      const backupLocations = Array.from(new Set(backups.map((b) => b.location)));
      const totalBackupGrams = backups.reduce((sum, b) => sum + b.remainingWeightG, 0);

      return {
        spool: lowSpool,
        status: lowStatus,
        backupCount: backups.length,
        backupLocations,
        totalBackupGrams,
      };
    })
    .sort((a, b) => {
      // Prioritize rolls with NO backup first, then lowest remaining weight
      const aNoBackup = a.backupCount === 0 ? 0 : 1;
      const bNoBackup = b.backupCount === 0 ? 0 : 1;
      if (aNoBackup !== bNoBackup) return aNoBackup - bNoBackup;
      return a.spool.remainingWeightG - b.spool.remainingWeightG;
    });

  const reorderNeededCount = lowStockWatchList.filter((item) => item.backupCount === 0).length;

  return {
    totalSpoolsInScope: scopedSpools.length,
    activeRollsInScope,
    finishedRollsInScope,
    totalConsumedGrams,
    totalConsumedKg: Math.round((totalConsumedGrams / 1000) * 100) / 100,
    totalRemainingGrams,
    totalRemainingKg: Math.round((totalRemainingGrams / 1000) * 100) / 100,
    overallConsumptionPct:
      totalInitialGrams > 0 ? Math.round((totalConsumedGrams / totalInitialGrams) * 100) : 0,
    mostUsedBrand: brandUsageBreakdown[0] ?? null,
    mostUsedColor: colorShadeUsageBreakdown[0] ?? null,
    brandUsageBreakdown,
    colorShadeUsageBreakdown,
    colorFamilyUsageBreakdown,
    lowStockWatchList,
    reorderNeededCount,
  };
}

export function roundGbp(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.round((num + 1e-9) * 100) / 100);
}

export function formatGbp(value: number): string {
  return `£${roundGbp(value).toFixed(2)}`;
}

export function makeBrandMaterialKey(brand: string, material: string): string {
  const b = (brand || 'Generic').trim().toLowerCase() || 'generic';
  const m = (material || 'PLA').trim().toLowerCase() || 'pla';
  return `${b}::${m}`;
}

export function normalizeSpoolPriceKey(spoolCode: string): string {
  return String(spoolCode || '').trim().toUpperCase();
}

/**
 * Returns realistic UK retail default prices in GBP (£) for common 3D filament brands and materials.
 */
export function getBuiltInBrandMaterialDefaultGbp(brand: string, material: string): number {
  const b = (brand || '').trim().toLowerCase();
  const m = (material || '').trim().toLowerCase();

  // Engineering & specialty polymers first
  if (m.includes('pa') || m.includes('nylon')) {
    if (b.includes('prusament')) return 49.99;
    if (b.includes('polymaker') || b.includes('fiberon')) return 42.99;
    if (b.includes('bambu')) return 39.99;
    if (b.includes('esun')) return 34.99;
    return 36.99;
  }
  if (m.includes('pc') || m.includes('polycarbonate')) {
    if (b.includes('prusament')) return 38.99;
    if (b.includes('bambu')) return 31.99;
    if (b.includes('polymaker')) return 29.99;
    return 28.99;
  }
  if (m.includes('pva') || m.includes('support')) {
    if (b.includes('bambu')) return 34.99;
    return 31.99;
  }
  if (m.includes('petg-cf') || (m.includes('petg') && m.includes('cf'))) {
    if (b.includes('bambu')) return 27.99;
    return 25.99;
  }
  if (m.includes('pla-cf') || (m.includes('pla') && m.includes('cf'))) {
    if (b.includes('bambu')) return 26.99;
    return 24.99;
  }
  if (m.includes('tpu')) {
    if (b.includes('bambu')) return 29.99;
    if (b.includes('polymaker')) return 26.99;
    if (b.includes('esun')) return 21.99;
    if (b.includes('overture')) return 19.99;
    if (b.includes('sunlu')) return 18.99;
    return 21.99;
  }
  if (m.includes('asa')) {
    if (b.includes('prusament')) return 27.99;
    if (b.includes('bambu')) return 24.99;
    if (b.includes('polymaker')) return 23.99;
    if (b.includes('overture')) return 19.99;
    if (b.includes('esun')) return 18.99;
    if (b.includes('sunlu')) return 16.49;
    if (b.includes('elegoo')) return 15.99;
    return 21.99;
  }
  if (m.includes('abs')) {
    if (b.includes('bambu')) return 19.99;
    if (b.includes('polymaker')) return 20.99;
    if (b.includes('hatchbox')) return 20.99;
    if (b.includes('esun')) return 17.99;
    if (b.includes('sunlu')) return 15.99;
    return 18.99;
  }
  if (m.includes('petg')) {
    if (b.includes('prusament')) return 26.99;
    if (b.includes('hatchbox')) return 20.99;
    if (b.includes('polymaker')) return 19.99;
    if (b.includes('bambu')) return 17.99;
    if (b.includes('overture')) return 15.99;
    if (b.includes('esun')) return 15.49;
    if (b.includes('sunlu')) return 13.49;
    if (b.includes('elegoo')) return 12.99;
    return 16.49;
  }
  if (m.includes('silk')) {
    if (b.includes('bambu')) return 20.99;
    if (b.includes('polymaker')) return 21.99;
    if (b.includes('esun')) return 16.99;
    if (b.includes('sunlu')) return 15.99;
    if (b.includes('elegoo')) return 14.99;
    return 18.99;
  }

  // Standard PLA / PLA+ / PLA Matte
  if (b.includes('prusament')) return 25.99;
  if (b.includes('hatchbox')) return 19.99;
  if (b.includes('polymaker')) return 18.99;
  if (b.includes('bambu')) return 16.99;
  if (b.includes('overture')) return 14.99;
  if (b.includes('esun')) return 14.99;
  if (b.includes('sunlu')) return 12.99;
  if (b.includes('elegoo')) return 11.99;

  return 14.99;
}

export function createDefaultCostConfig(spools: SpoolRecord[] = []): CostConfigState {
  const brandMaterialDefaults: Record<string, number> = {};
  for (const s of spools) {
    const key = makeBrandMaterialKey(s.brand, s.material);
    if (brandMaterialDefaults[key] === undefined) {
      brandMaterialDefaults[key] = getBuiltInBrandMaterialDefaultGbp(s.brand, s.material);
    }
  }
  return {
    brandMaterialDefaults,
    spoolPriceOverrides: {},
  };
}

export function sanitizeCostConfig(
  raw: Partial<CostConfigState> | null | undefined,
  spools: SpoolRecord[] = []
): CostConfigState {
  const brandMaterialDefaults: Record<string, number> = {};
  const spoolPriceOverrides: Record<string, number> = {};

  if (raw?.brandMaterialDefaults && typeof raw.brandMaterialDefaults === 'object') {
    for (const [k, v] of Object.entries(raw.brandMaterialDefaults)) {
      const num = Number(v);
      if (k && Number.isFinite(num) && num >= 0 && num <= 1000) {
        brandMaterialDefaults[k.trim().toLowerCase()] = roundGbp(num);
      }
    }
  }

  for (const s of spools) {
    const key = makeBrandMaterialKey(s.brand, s.material);
    if (brandMaterialDefaults[key] === undefined) {
      brandMaterialDefaults[key] = getBuiltInBrandMaterialDefaultGbp(s.brand, s.material);
    }
  }

  if (raw?.spoolPriceOverrides && typeof raw.spoolPriceOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.spoolPriceOverrides)) {
      const normKey = normalizeSpoolPriceKey(k);
      const num = Number(v);
      if (normKey && Number.isFinite(num) && num >= 0 && num <= 1000) {
        spoolPriceOverrides[normKey] = roundGbp(num);
      }
    }
  }

  return {
    brandMaterialDefaults,
    spoolPriceOverrides,
  };
}

export function getBrandMaterialDefaultPriceGbp(
  brand: string,
  material: string,
  config?: CostConfigState | null
): number {
  const key = makeBrandMaterialKey(brand, material);
  const configured = config?.brandMaterialDefaults?.[key];
  if (configured !== undefined && Number.isFinite(configured) && configured >= 0) {
    return roundGbp(configured);
  }
  return getBuiltInBrandMaterialDefaultGbp(brand, material);
}

export function getSpoolCustomPriceOverrideGbp(
  spoolCode: string,
  config?: CostConfigState | null
): number | null {
  const normKey = normalizeSpoolPriceKey(spoolCode);
  if (!normKey) return null;
  const override = config?.spoolPriceOverrides?.[normKey];
  if (override !== undefined && Number.isFinite(override) && override >= 0) {
    return roundGbp(override);
  }
  return null;
}

export function getEffectiveSpoolPriceGbp(
  spool: Pick<SpoolRecord, 'spoolCode' | 'brand' | 'material'>,
  config?: CostConfigState | null
): number {
  const override = getSpoolCustomPriceOverrideGbp(spool.spoolCode, config);
  if (override !== null) {
    return override;
  }
  return getBrandMaterialDefaultPriceGbp(spool.brand, spool.material, config);
}

export function setBrandMaterialDefaultPrice(
  config: CostConfigState,
  brand: string,
  material: string,
  newPriceGbp: number
): CostConfigState {
  const key = makeBrandMaterialKey(brand, material);
  const clamped = Math.max(0, Math.min(1000, roundGbp(newPriceGbp)));
  return {
    ...config,
    brandMaterialDefaults: {
      ...config.brandMaterialDefaults,
      [key]: clamped,
    },
  };
}

export function setSpoolPriceOverride(
  config: CostConfigState,
  spoolCode: string,
  customPriceGbp: number | null,
  brand?: string,
  material?: string
): CostConfigState {
  const normKey = normalizeSpoolPriceKey(spoolCode);
  if (!normKey) return config;

  const nextOverrides = { ...config.spoolPriceOverrides };
  if (customPriceGbp === null || !Number.isFinite(customPriceGbp)) {
    delete nextOverrides[normKey];
    return {
      ...config,
      spoolPriceOverrides: nextOverrides,
    };
  }

  const clamped = Math.max(0, Math.min(1000, roundGbp(customPriceGbp)));
  if (brand !== undefined && material !== undefined) {
    const defaultPrice = getBrandMaterialDefaultPriceGbp(brand, material, config);
    if (Math.abs(clamped - defaultPrice) < 0.005) {
      delete nextOverrides[normKey];
      return {
        ...config,
        spoolPriceOverrides: nextOverrides,
      };
    }
  }

  nextOverrides[normKey] = clamped;
  return {
    ...config,
    spoolPriceOverrides: nextOverrides,
  };
}

/**
 * Computes Initial Value (£), Current Remaining Value (£, original cost minus proportion used),
 * Consumed Value (£), and £/kg rates for a single spool.
 */
export function calculateSpoolValuation(
  spool: SpoolRecord,
  config?: CostConfigState | null
): SpoolValuationItem {
  const active = isActiveSpool(spool);
  const brandMaterialKey = makeBrandMaterialKey(spool.brand, spool.material);
  const defaultPriceGbp = getBrandMaterialDefaultPriceGbp(spool.brand, spool.material, config);
  const customOverride = getSpoolCustomPriceOverrideGbp(spool.spoolCode, config);
  const hasCustomOverride =
    customOverride !== null && Math.abs(customOverride - defaultPriceGbp) >= 0.005;
  const effectivePriceGbp = hasCustomOverride && customOverride !== null ? customOverride : defaultPriceGbp;
  const rawDelta = Math.round((defaultPriceGbp - effectivePriceGbp) * 100) / 100;

  const rawInitialG =
    Number.isFinite(spool.initialWeightG) && spool.initialWeightG > 0
      ? spool.initialWeightG
      : 1000;
  const effectiveInitialG = Math.max(100, Math.max(rawInitialG, spool.remainingWeightG));
  const remainingG = active ? Math.max(0, spool.remainingWeightG) : 0;
  const proportionRemaining = active
    ? Math.max(0, Math.min(1, remainingG / effectiveInitialG))
    : 0;

  const initialValueGbp = effectivePriceGbp;
  const currentValueGbp = active ? roundGbp(initialValueGbp * proportionRemaining) : 0;
  const consumedValueGbp = roundGbp(Math.max(0, initialValueGbp - currentValueGbp));

  const costPerKgGbp = roundGbp((effectivePriceGbp / effectiveInitialG) * 1000);
  const costPer100gGbp = roundGbp((effectivePriceGbp / effectiveInitialG) * 100);

  return {
    spool,
    isActive: active,
    brandMaterialKey,
    defaultPriceGbp,
    effectivePriceGbp,
    hasCustomOverride,
    discountDeltaGbp: hasCustomOverride ? rawDelta : 0,
    proportionRemaining,
    initialValueGbp,
    currentValueGbp,
    consumedValueGbp,
    costPerKgGbp,
    costPer100gGbp,
  };
}

/**
 * Computes full workshop cost & valuation metrics across All Spools, Active Only, or Finished Only.
 */
export function computeCostAnalytics(
  allSpools: SpoolRecord[],
  config?: CostConfigState | null,
  scope: UsageScopeFilter = 'ALL',
  materialFilter: string = 'ALL'
): CostAnalyticsMetrics {
  const normalizedMaterialFilter = (materialFilter || 'ALL').trim();

  const scopedSpools = allSpools.filter((s) => {
    if (normalizedMaterialFilter !== 'ALL' && s.material !== normalizedMaterialFilter) {
      return false;
    }
    const active = isActiveSpool(s);
    if (scope === 'ACTIVE') return active;
    if (scope === 'FINISHED') return !active;
    return true;
  });

  let activeRollsInScope = 0;
  let finishedRollsInScope = 0;
  let totalInitialSpendGbp = 0;
  let totalCurrentValueGbp = 0;
  let totalConsumedValueGbp = 0;
  let totalInitialGrams = 0;
  let customOverrideCount = 0;
  let totalDiscountSavingsGbp = 0;

  const brandMaterialMap = new Map<
    string,
    {
      key: string;
      brand: string;
      material: string;
      defaultPriceGbp: number;
      builtInDefaultGbp: number;
      totalRolls: number;
      activeRolls: number;
      finishedRolls: number;
      customOverrideRolls: number;
      totalInitialGrams: number;
      totalInitialValueGbp: number;
      totalCurrentValueGbp: number;
      totalConsumedValueGbp: number;
    }
  >();

  const locationMap = new Map<
    string,
    {
      locationGroup: string;
      spoolCount: number;
      activeSpools: number;
      initialValueGbp: number;
      currentValueGbp: number;
      consumedValueGbp: number;
    }
  >();

  const spoolValuations: SpoolValuationItem[] = [];

  for (const s of scopedSpools) {
    const val = calculateSpoolValuation(s, config);
    spoolValuations.push(val);

    if (val.isActive) {
      activeRollsInScope += 1;
    } else {
      finishedRollsInScope += 1;
    }

    const effectiveInitialG = Math.max(
      100,
      Number.isFinite(s.initialWeightG) && s.initialWeightG > 0 ? s.initialWeightG : 1000,
      s.remainingWeightG
    );

    totalInitialSpendGbp += val.initialValueGbp;
    totalCurrentValueGbp += val.currentValueGbp;
    totalConsumedValueGbp += val.consumedValueGbp;
    totalInitialGrams += effectiveInitialG;

    if (val.hasCustomOverride) {
      customOverrideCount += 1;
      totalDiscountSavingsGbp += val.discountDeltaGbp;
    }

    // Group by Brand + Material
    const brandLabel = (s.brand || 'Generic').trim() || 'Generic';
    const matLabel = (s.material || 'PLA').trim() || 'PLA';
    const bmKey = val.brandMaterialKey;
    const builtInDefault = getBuiltInBrandMaterialDefaultGbp(brandLabel, matLabel);
    const bmEntry = brandMaterialMap.get(bmKey) || {
      key: bmKey,
      brand: brandLabel,
      material: matLabel,
      defaultPriceGbp: val.defaultPriceGbp,
      builtInDefaultGbp: builtInDefault,
      totalRolls: 0,
      activeRolls: 0,
      finishedRolls: 0,
      customOverrideRolls: 0,
      totalInitialGrams: 0,
      totalInitialValueGbp: 0,
      totalCurrentValueGbp: 0,
      totalConsumedValueGbp: 0,
    };

    bmEntry.totalRolls += 1;
    if (val.isActive) bmEntry.activeRolls += 1;
    else bmEntry.finishedRolls += 1;
    if (val.hasCustomOverride) bmEntry.customOverrideRolls += 1;
    bmEntry.totalInitialGrams += effectiveInitialG;
    bmEntry.totalInitialValueGbp += val.initialValueGbp;
    bmEntry.totalCurrentValueGbp += val.currentValueGbp;
    bmEntry.totalConsumedValueGbp += val.consumedValueGbp;
    brandMaterialMap.set(bmKey, bmEntry);

    // Group by Storage Location
    let locGroup = normalizeLocationName(s.location);
    if (!val.isActive) {
      locGroup = 'Finished Rolls';
    } else if (isAms1Location(s.location) || isAms2Location(s.location) || isAmsHtLocation(s.location)) {
      locGroup = 'Bambu H2S AMS (Unit A, B & HT)';
    } else if (/sunlu|drier/i.test(s.location)) {
      locGroup = 'SUNLU S4 Drier';
    }

    const locEntry = locationMap.get(locGroup) || {
      locationGroup: locGroup,
      spoolCount: 0,
      activeSpools: 0,
      initialValueGbp: 0,
      currentValueGbp: 0,
      consumedValueGbp: 0,
    };
    locEntry.spoolCount += 1;
    if (val.isActive) locEntry.activeSpools += 1;
    locEntry.initialValueGbp += val.initialValueGbp;
    locEntry.currentValueGbp += val.currentValueGbp;
    locEntry.consumedValueGbp += val.consumedValueGbp;
    locationMap.set(locGroup, locEntry);
  }

  // Also include any explicit Brand + Material default price rules saved in config that have 0 spools in the current scope
  if (config?.brandMaterialDefaults && typeof config.brandMaterialDefaults === 'object') {
    const knownBrands = new Map<string, string>();
    const knownMaterials = new Map<string, string>();
    for (const preset of MATERIAL_PRESETS) {
      knownMaterials.set(preset.toLowerCase(), preset);
    }
    for (const s of allSpools) {
      if (s.brand) knownBrands.set(s.brand.trim().toLowerCase(), s.brand.trim());
      if (s.material) knownMaterials.set(s.material.trim().toLowerCase(), s.material.trim());
    }

    for (const [rawKey, rawPrice] of Object.entries(config.brandMaterialDefaults)) {
      const bmKey = rawKey.trim().toLowerCase();
      if (brandMaterialMap.has(bmKey)) continue;
      const parts = bmKey.split('::');
      if (parts.length !== 2) continue;
      const [rawBrand, rawMat] = parts;
      if (!rawBrand || !rawMat) continue;

      const matLabel =
        knownMaterials.get(rawMat) ||
        rawMat.replace(/\b\w/g, (c) => c.toUpperCase());
      if (
        normalizedMaterialFilter !== 'ALL' &&
        matLabel.toLowerCase() !== normalizedMaterialFilter.toLowerCase()
      ) {
        continue;
      }

      const brandLabel =
        knownBrands.get(rawBrand) ||
        rawBrand
          .split(/\s+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
      const defaultPrice = roundGbp(Number(rawPrice));
      const builtInDefault = getBuiltInBrandMaterialDefaultGbp(brandLabel, matLabel);

      brandMaterialMap.set(bmKey, {
        key: bmKey,
        brand: brandLabel,
        material: matLabel,
        defaultPriceGbp: defaultPrice,
        builtInDefaultGbp: builtInDefault,
        totalRolls: 0,
        activeRolls: 0,
        finishedRolls: 0,
        customOverrideRolls: 0,
        totalInitialGrams: 0,
        totalInitialValueGbp: 0,
        totalCurrentValueGbp: 0,
        totalConsumedValueGbp: 0,
      });
    }
  }

  const brandMaterialTable: BrandMaterialCostRow[] = Array.from(brandMaterialMap.values())
    .map((row) => ({
      key: row.key,
      brand: row.brand,
      material: row.material,
      defaultPriceGbp: roundGbp(row.defaultPriceGbp),
      builtInDefaultGbp: roundGbp(row.builtInDefaultGbp),
      isModifiedDefault: Math.abs(row.defaultPriceGbp - row.builtInDefaultGbp) >= 0.005,
      totalRolls: row.totalRolls,
      activeRolls: row.activeRolls,
      finishedRolls: row.finishedRolls,
      customOverrideRolls: row.customOverrideRolls,
      costPerKgGbp:
        row.totalInitialGrams > 0
          ? roundGbp((row.totalInitialValueGbp / row.totalInitialGrams) * 1000)
          : roundGbp(row.defaultPriceGbp),
      totalInitialValueGbp: roundGbp(row.totalInitialValueGbp),
      totalCurrentValueGbp: roundGbp(row.totalCurrentValueGbp),
      totalConsumedValueGbp: roundGbp(row.totalConsumedValueGbp),
    }))
    .sort(
      (a, b) =>
        b.totalInitialValueGbp - a.totalInitialValueGbp ||
        b.totalRolls - a.totalRolls ||
        a.brand.localeCompare(b.brand)
    );

  const locationValuations: LocationValuationItem[] = Array.from(locationMap.values())
    .map((loc) => ({
      locationGroup: loc.locationGroup,
      spoolCount: loc.spoolCount,
      activeSpools: loc.activeSpools,
      initialValueGbp: roundGbp(loc.initialValueGbp),
      currentValueGbp: roundGbp(loc.currentValueGbp),
      consumedValueGbp: roundGbp(loc.consumedValueGbp),
    }))
    .sort((a, b) => b.currentValueGbp - a.currentValueGbp || b.initialValueGbp - a.initialValueGbp);

  const roundedInitialSpend = roundGbp(totalInitialSpendGbp);
  const roundedCurrentValue = roundGbp(totalCurrentValueGbp);
  const roundedConsumedValue = roundGbp(totalConsumedValueGbp);
  const remainingValuePct =
    roundedInitialSpend > 0 ? Math.round((roundedCurrentValue / roundedInitialSpend) * 100) : 0;
  const averageRollPriceGbp =
    scopedSpools.length > 0 ? roundGbp(roundedInitialSpend / scopedSpools.length) : 0;
  const averageCostPerKgGbp =
    totalInitialGrams > 0 ? roundGbp((roundedInitialSpend / totalInitialGrams) * 1000) : 0;
  const averageCostPer100gGbp =
    totalInitialGrams > 0 ? roundGbp((roundedInitialSpend / totalInitialGrams) * 100) : 0;

  return {
    totalSpoolsInScope: scopedSpools.length,
    activeRollsInScope,
    finishedRollsInScope,
    totalInitialSpendGbp: roundedInitialSpend,
    totalCurrentValueGbp: roundedCurrentValue,
    totalConsumedValueGbp: roundedConsumedValue,
    remainingValuePct,
    averageRollPriceGbp,
    averageCostPerKgGbp,
    averageCostPer100gGbp,
    customOverrideCount,
    totalDiscountSavingsGbp: Math.round(totalDiscountSavingsGbp * 100) / 100,
    brandMaterialTable,
    spoolValuations,
    locationValuations,
  };
}

export const P3C_TOOL_IDS: P3CToolId[] = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'];

export const P3C_NOZZLE_SIZES: P3CNozzleSize[] = [
  '0.4mm Hardened',
  '0.2mm Hardened',
  '0.6mm Hardened',
  '0.8mm Hardened',
  '0.4mm (2.85mm)',
];

export const STAGING_LOCATION_TAGS = ['Staging', 'Dryer', 'Rack', 'Shelf'];

export function createEmptyP3CSlots(): Record<P3CToolId, string | null> {
  return {
    T1: null,
    T2: null,
    T3: null,
    T4: null,
    T5: null,
    T6: null,
    T7: null,
    T8: null,
    T9: null,
  };
}

export function createDefaultP3CNozzles(): Record<P3CToolId, P3CNozzleSize> {
  return {
    T1: '0.4mm Hardened',
    T2: '0.4mm Hardened',
    T3: '0.4mm Hardened',
    T4: '0.4mm Hardened',
    T5: '0.4mm Hardened',
    T6: '0.4mm Hardened',
    T7: '0.4mm Hardened',
    T8: '0.4mm (2.85mm)',
    T9: '0.4mm Hardened',
  };
}

export function assignSpoolToP3CTool(
  currentMap: P3CSlotMapState,
  targetTool: P3CToolId,
  spoolId: string | null,
  spool?: SpoolRecord | null
): P3CSlotMapState {
  const nextSlots = { ...currentMap.slots };
  const cleanId = spoolId && spoolId.trim().length > 0 ? spoolId.trim() : null;

  if (targetTool === 'T8' && cleanId && spool) {
    const isTpu75A285 =
      spool.diameterMm === 2.85 &&
      /tpu.*75a/i.test(`${spool.material} ${spool.colorName} ${spool.notes || ''}`);
    const currentNozzle = currentMap.nozzles['T8'] || '0.4mm (2.85mm)';
    if (currentNozzle === '0.4mm (2.85mm)' && !isTpu75A285) {
      throw new Error('Slot T8 with 2.85mm toolhead can only be used with Bambu TPU 75A (2.85mm).');
    }
  }

  if (cleanId) {
    for (const toolId of P3C_TOOL_IDS) {
      if (nextSlots[toolId] === cleanId) {
        nextSlots[toolId] = null;
      }
    }
  }

  nextSlots[targetTool] = cleanId;
  return { ...currentMap, slots: nextSlots };
}

export function getLoadedP3CToolForSpool(
  slots: Record<P3CToolId, string | null>,
  spoolId: string
): P3CToolId | null {
  if (!spoolId) return null;
  for (const toolId of P3C_TOOL_IDS) {
    if (slots[toolId] === spoolId) {
      return toolId;
    }
  }
  return null;
}

export function isSpoolInStaging(spool: SpoolRecord, slotMap: P3CSlotMapState): boolean {
  if (!isActiveSpool(spool)) return false;
  const loadedTool = getLoadedP3CToolForSpool(slotMap.slots, spool.id);
  return loadedTool === null;
}

export function isAms3PLocation(location: string): boolean {
  const trimmed = (location || '').trim();
  return (
    /^ams\s*(?:3p|3h)(\s*-\s*slot\s*[1-9])?$/i.test(trimmed) ||
    /^t[1-9]$/i.test(trimmed) ||
    /^tool\s*[1-9]$/i.test(trimmed)
  );
}

export function getExplicitP3CToolFromLocation(location: string): P3CToolId | null {
  const trimmed = (location || '').trim();
  const m = trimmed.match(/^(?:ams\s*(?:3p|3h)\s*-\s*slot\s*([1-9])|t([1-9])|tool\s*([1-9]))$/i);
  if (m) {
    const idx = m[1] || m[2] || m[3];
    return `T${idx}` as P3CToolId;
  }
  return null;
}

export function syncP3CSlotMapWithSpools(
  raw: Partial<P3CSlotMapState> | null | undefined,
  spools: SpoolRecord[]
): P3CSlotMapState {
  const slots = createEmptyP3CSlots();
  const nozzles = createDefaultP3CNozzles();
  if (raw && raw.nozzles && typeof raw.nozzles === 'object') {
    for (const toolId of P3C_TOOL_IDS) {
      if (raw.nozzles[toolId]) {
        nozzles[toolId] = raw.nozzles[toolId];
      }
    }
  }
  const unitStatus = raw?.unitStatus === 'Drying' ? 'Drying' : 'Ready';

  if (spools.length === 0) {
    const seen = new Set<string>();
    if (raw && raw.slots && typeof raw.slots === 'object') {
      for (const toolId of P3C_TOOL_IDS) {
        const candidate = raw.slots[toolId];
        if (typeof candidate === 'string' && candidate.trim().length > 0 && !seen.has(candidate)) {
          slots[toolId] = candidate;
          seen.add(candidate);
        }
      }
    }
    return { slots, nozzles, unitStatus };
  }

  const active = spools
    .filter(isActiveSpool)
    .sort((a, b) =>
      String(a.spoolCode).localeCompare(String(b.spoolCode), undefined, { numeric: true })
    );
  const activeById = new Map<string, SpoolRecord>(active.map((s) => [s.id, s]));
  const placedIds = new Set<string>();

  if (raw && raw.slots && typeof raw.slots === 'object') {
    for (const toolId of P3C_TOOL_IDS) {
      const existingId = raw.slots[toolId];
      if (existingId && !placedIds.has(existingId)) {
        const sp = activeById.get(existingId);
        if (sp && isAms3PLocation(sp.location)) {
          const explicitTool = getExplicitP3CToolFromLocation(sp.location);
          if (!explicitTool || explicitTool === toolId) {
            slots[toolId] = existingId;
            placedIds.add(existingId);
          }
        }
      }
    }
  }

  const unitSpools = active.filter((s) => isAms3PLocation(s.location));

  for (const sp of unitSpools) {
    if (placedIds.has(sp.id)) continue;
    const explicitTool = getExplicitP3CToolFromLocation(sp.location);
    if (explicitTool && !slots[explicitTool]) {
      slots[explicitTool] = sp.id;
      placedIds.add(sp.id);
    }
  }

  for (const sp of unitSpools) {
    if (placedIds.has(sp.id)) continue;
    const openTool = P3C_TOOL_IDS.find((toolId) => !slots[toolId]);
    if (openTool) {
      slots[openTool] = sp.id;
      placedIds.add(sp.id);
    }
  }

  return { slots, nozzles, unitStatus };
}

export function getToolLocationForP3CTool(toolId: P3CToolId): string {
  return `Tool ${toolId.replace('T', '')}`;
}

export interface P3CToolSwapOrUnloadParams {
  spools: SpoolRecord[];
  slotMap: P3CSlotMapState;
  toolId: P3CToolId;
  outgoingSpool: SpoolRecord | null;
  outgoingNewLocation: string;
  outgoingNewRemainingWeightG: number;
  replacementSpoolId?: string | null;
  deviceName: string;
  nowIso?: string;
}

export interface P3CToolSwapOrUnloadResult {
  nextSpools: SpoolRecord[];
  nextSlotMap: P3CSlotMapState;
  outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null;
  replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice' | 'lastDriedDate'> & { id: string }) | null;
  stampedDriedFromBay: boolean;
  stampedDriedIncoming: boolean;
}

/**
 * Pure helper that atomically computes the updated spool list and H3C/P3C 9-tool slot map
 * when unloading, leaving empty, loading, or swapping a spool in T1–T9.
 * Guarantees the unloaded spool's location moves off the tool so sync never bounces it back,
 * enforces the T8 2.85mm TPU 75A nozzle guard, stamps lastDriedDate when unloading from
 * T6 or T8 while AMS 3H drying mode is active, and stamps lastDriedDate whenever an incoming
 * spool is moved directly out of a drier (e.g. SUNLU S4 Drier or AMS HT) into a tool bay.
 */
export function applyP3CToolSwapOrUnload(
  params: P3CToolSwapOrUnloadParams
): P3CToolSwapOrUnloadResult {
  const {
    spools,
    slotMap,
    toolId,
    outgoingSpool,
    outgoingNewLocation,
    outgoingNewRemainingWeightG,
    replacementSpoolId = null,
    deviceName,
    nowIso = new Date().toISOString(),
  } = params;

  const cleanReplacementId =
    replacementSpoolId && replacementSpoolId.trim().length > 0 ? replacementSpoolId.trim() : null;

  const incomingSpool = cleanReplacementId
    ? spools.find((s) => s.id === cleanReplacementId) ?? null
    : null;

  // Validate tool assignment (including T8 2.85mm TPU 75A rule) before mutating spools
  const assignedMap = assignSpoolToP3CTool(slotMap, toolId, cleanReplacementId, incomingSpool);

  let outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null = null;
  let stampedDriedFromBay = false;

  if (outgoingSpool && outgoingSpool.id !== cleanReplacementId) {
    const trimmedLoc = (outgoingNewLocation || '').trim();
    const safeOutgoingLocation =
      trimmedLoc.length === 0 || isAms3PLocation(trimmedLoc) ? 'Long Shelf' : trimmedLoc;

    const prepared = prepareUnloadedSpoolUpdate(
      outgoingSpool,
      safeOutgoingLocation,
      outgoingNewRemainingWeightG,
      deviceName,
      nowIso
    );

    const unloadedFromActiveDryingBay =
      (toolId === 'T6' || toolId === 'T8') &&
      slotMap.unitStatus === 'Drying' &&
      !isDrierLocation(prepared.location);

    if (unloadedFromActiveDryingBay) {
      stampedDriedFromBay = true;
    }

    outgoingPatch = {
      id: outgoingSpool.id,
      ...prepared,
      lastDriedDate: unloadedFromActiveDryingBay ? nowIso : prepared.lastDriedDate,
    };
  }

  let replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice' | 'lastDriedDate'> & { id: string }) | null = null;
  let stampedDriedIncoming = false;
  if (incomingSpool) {
    const incomingWasInDrier = isDrierLocation(incomingSpool.location);
    if (incomingWasInDrier) {
      stampedDriedIncoming = true;
    }
    replacementPatch = {
      id: incomingSpool.id,
      location: getToolLocationForP3CTool(toolId),
      lastModifiedByDevice: (deviceName || incomingSpool.lastModifiedByDevice || 'Mac Mini M4 (Desktop)').slice(0, 64),
      lastDriedDate: incomingWasInDrier ? nowIso : (incomingSpool.lastDriedDate ?? null),
    };
  }

  const nextSpools = spools.map((s) => {
    if (outgoingPatch && s.id === outgoingPatch.id) {
      return {
        ...s,
        location: outgoingPatch.location,
        remainingWeightG: outgoingPatch.remainingWeightG,
        status: outgoingPatch.status,
        lastModifiedByDevice: outgoingPatch.lastModifiedByDevice,
        lastDriedDate: outgoingPatch.lastDriedDate,
        finishedDate: outgoingPatch.finishedDate,
        updatedAt: nowIso,
      };
    }
    if (replacementPatch && s.id === replacementPatch.id) {
      return {
        ...s,
        location: replacementPatch.location,
        lastModifiedByDevice: replacementPatch.lastModifiedByDevice,
        lastDriedDate: replacementPatch.lastDriedDate,
        updatedAt: nowIso,
      };
    }
    return s;
  });

  const nextSlotMap = syncP3CSlotMapWithSpools(assignedMap, nextSpools);

  return {
    nextSpools,
    nextSlotMap,
    outgoingPatch,
    replacementPatch,
    stampedDriedFromBay,
    stampedDriedIncoming,
  };
}

export interface T6T8DryingCompletionResult {
  nextSpools: SpoolRecord[];
  nextSlotMap: P3CSlotMapState;
  stampedSpools: { toolId: 'T6' | 'T8'; spool: SpoolRecord }[];
}

/**
 * Pure helper called when toggling AMS 3H drying mode on T6 & T8 from Drying back to Standby.
 * Stamps lastDriedDate on any active spools currently loaded in T6 and/or T8.
 */
export function stampT6T8DryingCompletion(
  spools: SpoolRecord[],
  slotMap: P3CSlotMapState,
  deviceName: string,
  nowIso: string = new Date().toISOString()
): T6T8DryingCompletionResult {
  const safeDevice = (deviceName || 'Mac Mini M4 (Desktop)').slice(0, 64);
  const dryingBayTools: ('T6' | 'T8')[] = ['T6', 'T8'];
  const stampedById = new Map<string, 'T6' | 'T8'>();

  for (const toolId of dryingBayTools) {
    const spoolId = slotMap.slots[toolId];
    if (spoolId && !stampedById.has(spoolId)) {
      stampedById.set(spoolId, toolId);
    }
  }

  const stampedSpools: { toolId: 'T6' | 'T8'; spool: SpoolRecord }[] = [];
  const nextSpools = spools.map((s) => {
    const matchedTool = stampedById.get(s.id);
    if (matchedTool && isActiveSpool(s)) {
      const updated: SpoolRecord = {
        ...s,
        lastDriedDate: nowIso,
        lastModifiedByDevice: safeDevice,
        updatedAt: nowIso,
      };
      stampedSpools.push({ toolId: matchedTool, spool: updated });
      return updated;
    }
    return s;
  });

  return {
    nextSpools,
    nextSlotMap: { ...slotMap, unitStatus: 'Ready' },
    stampedSpools,
  };
}

export interface NonToolHardwareSlotSwapParams {
  spools: SpoolRecord[];
  p3cSlotMap: P3CSlotMapState;
  slotTargetLocation: string;
  outgoingSpool: SpoolRecord | null;
  outgoingNewLocation: string;
  outgoingNewRemainingWeightG: number;
  replacementSpoolId?: string | null;
  deviceName: string;
  nowIso?: string;
}

export interface NonToolHardwareSlotSwapResult {
  nextSpools: SpoolRecord[];
  nextP3CSlotMap: P3CSlotMapState;
  p3cSlotMapChanged: boolean;
  outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null;
  replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice' | 'lastDriedDate'> & { id: string }) | null;
  stampedDriedIncoming: boolean;
}

/**
 * Pure helper for swapping or unloading spools in non-tool hardware units (such as
 * SUNLU S4 Drier or custom multi-slot dehydrators/dry-boxes) while
 * keeping the Bambu H3C/AMS 3H (T1–T9) slot map cleanly synchronized if a moved spool
 * came from or went into an H3C tool bay.
 */
export function applyNonToolHardwareSlotSwapOrUnload(
  params: NonToolHardwareSlotSwapParams
): NonToolHardwareSlotSwapResult {
  const {
    spools,
    p3cSlotMap,
    slotTargetLocation,
    outgoingSpool,
    outgoingNewLocation,
    outgoingNewRemainingWeightG,
    replacementSpoolId = null,
    deviceName,
    nowIso = new Date().toISOString(),
  } = params;

  const cleanReplacementId =
    replacementSpoolId && replacementSpoolId.trim().length > 0 ? replacementSpoolId.trim() : null;

  let outgoingPatch: (Pick<SpoolRecord, 'location' | 'remainingWeightG' | 'status' | 'lastModifiedByDevice' | 'lastDriedDate' | 'finishedDate'> & { id: string }) | null = null;
  if (outgoingSpool && outgoingSpool.id !== cleanReplacementId) {
    const trimmedLoc = (outgoingNewLocation || '').trim();
    const safeOutgoingLocation =
      trimmedLoc.length === 0 || trimmedLoc.toLowerCase() === slotTargetLocation.trim().toLowerCase()
        ? 'Long Shelf'
        : trimmedLoc;

    const prepared = prepareUnloadedSpoolUpdate(
      outgoingSpool,
      safeOutgoingLocation,
      outgoingNewRemainingWeightG,
      deviceName,
      nowIso
    );
    outgoingPatch = {
      id: outgoingSpool.id,
      ...prepared,
    };
  }

  let replacementPatch: (Pick<SpoolRecord, 'location' | 'lastModifiedByDevice' | 'lastDriedDate'> & { id: string }) | null = null;
  let stampedDriedIncoming = false;
  if (cleanReplacementId) {
    const incomingSpool = spools.find((s) => s.id === cleanReplacementId) ?? null;
    if (incomingSpool) {
      const targetLoc = normalizeLocationName(slotTargetLocation);
      const incomingLeftDrier = isDrierLocation(incomingSpool.location) && !isDrierLocation(targetLoc);
      if (incomingLeftDrier) {
        stampedDriedIncoming = true;
      }
      replacementPatch = {
        id: incomingSpool.id,
        location: targetLoc,
        lastModifiedByDevice: (deviceName || incomingSpool.lastModifiedByDevice || 'Mac Mini M4 (Desktop)').slice(0, 64),
        lastDriedDate: incomingLeftDrier ? nowIso : (incomingSpool.lastDriedDate ?? null),
      };
    }
  }

  const nextSpools = spools.map((s) => {
    if (outgoingPatch && s.id === outgoingPatch.id) {
      return {
        ...s,
        location: outgoingPatch.location,
        remainingWeightG: outgoingPatch.remainingWeightG,
        status: outgoingPatch.status,
        lastModifiedByDevice: outgoingPatch.lastModifiedByDevice,
        lastDriedDate: outgoingPatch.lastDriedDate,
        finishedDate: outgoingPatch.finishedDate,
        updatedAt: nowIso,
      };
    }
    if (replacementPatch && s.id === replacementPatch.id) {
      return {
        ...s,
        location: replacementPatch.location,
        lastModifiedByDevice: replacementPatch.lastModifiedByDevice,
        lastDriedDate: replacementPatch.lastDriedDate,
        updatedAt: nowIso,
      };
    }
    return s;
  });

  const nextP3CSlotMap = syncP3CSlotMapWithSpools(p3cSlotMap, nextSpools);
  const p3cSlotMapChanged = P3C_TOOL_IDS.some(
    (toolId) => p3cSlotMap.slots[toolId] !== nextP3CSlotMap.slots[toolId]
  );

  return {
    nextSpools,
    nextP3CSlotMap,
    p3cSlotMapChanged,
    outgoingPatch,
    replacementPatch,
    stampedDriedIncoming,
  };
}

export function buildDefaultP3CSlotMap(spools: SpoolRecord[]): P3CSlotMapState {
  return syncP3CSlotMapWithSpools(null, spools);
}

export function sanitizeP3CSlotMap(
  raw: Partial<P3CSlotMapState> | null | undefined,
  spools: SpoolRecord[]
): P3CSlotMapState {
  return syncP3CSlotMapWithSpools(raw, spools);
}

export function deduplicateSpoolsByCode(spools: SpoolRecord[]): SpoolRecord[] {
  const map = new Map<string, SpoolRecord>();
  const getTime = (ts: SpoolRecord['updatedAt'], fallback: SpoolRecord['createdAt']): number => {
    const val = ts || fallback;
    if (!val) return 0;
    if (typeof val === 'object' && val !== null) {
      if ('seconds' in val && typeof (val as { seconds: number }).seconds === 'number') {
        return (val as { seconds: number }).seconds * 1000;
      }
      if (val instanceof Date) {
        return val.getTime();
      }
      return 0;
    }
    const d = new Date(val as string | number);
    const t = d.getTime();
    return isNaN(t) ? 0 : t;
  };

  const sorted = [...spools].sort((a, b) => {
    const tA = getTime(a.updatedAt, a.createdAt);
    const tB = getTime(b.updatedAt, b.createdAt);
    return tB - tA;
  });
  for (const s of sorted) {
    const codeKey = String(s.spoolCode || '').trim().toUpperCase();
    if (codeKey && !map.has(codeKey)) {
      map.set(codeKey, s);
    } else if (!codeKey) {
      map.set(s.id, s);
    }
  }
  return Array.from(map.values());
}

export interface ColorBlendRecipe {
  targetHex: string;
  achievedHex: string;
  rgbScore: number;
  components: {
    spool: SpoolRecord;
    weightGrams: number;
    percentage: number;
  }[];
}

export function parseHexToRgb(hex: string): [number, number, number] {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  const num = parseInt(clean, 16);
  if (isNaN(num)) return [128, 128, 128];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[r, g, b].map((x) => clamp(x).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

export function computeColorDistance(hex1: string, hex2: string): number {
  const [r1, g1, b1] = parseHexToRgb(hex1);
  const [r2, g2, b2] = parseHexToRgb(hex2);
  return rgbDistance(r1,g1,b1,r2,g2,b2);
}
function rgbDistance(r1:number,g1:number,b1:number,r2:number,g2:number,b2:number) {
  const rMean = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(
    ((2 + rMean / 256) * dr * dr) +
    (4 * dg * dg) +
    ((2 + (255 - rMean) / 256) * db * db)
  );
}

export function findColorBlendRecipes(
  targetHex:string, spools:SpoolRecord[], maxResults=5, totalGrams=100, stockOnly=false
):ColorBlendRecipe[] {
  if (!validHex(targetHex) || !Number.isFinite(totalGrams) || totalGrams<=0 ||
      totalGrams>30000 || !Number.isInteger(totalGrams*10) || !Number.isInteger(maxResults) || maxResults<1) return [];
  const active=spools.filter(s=>s.status===1 && s.remainingWeightG>0 && validHex(s.colorHex) && typeof s.material==="string" && s.material.trim() && Number.isFinite(s.diameterMm) && s.diameterMm>0);
  const results:ColorBlendRecipe[]=[];
  const target=parseHexToRgb(targetHex);
  const colors=active.map(s=>parseHexToRgb(s.colorHex));
  // Retain only the requested best candidates, even for very large inventories.
  function offer(i:number,j:number,p:number) {
    const a=active[i], b=active[j];
    const ga=Math.round(totalGrams*10)*p/1000, gb=Math.round(totalGrams*10)*(100-p)/1000;
    if (stockOnly && (a.remainingWeightG<ga || b.remainingWeightG<gb)) return;
    const x=colors[i],y=colors[j];
    const r=Math.round((x[0]*p+y[0]*(100-p))/100);
    const g=Math.round((x[1]*p+y[1]*(100-p))/100);
    const blue=Math.round((x[2]*p+y[2]*(100-p))/100);
    const score=rgbDistance(r,g,blue,...target);
    if(results.length===maxResults && score>=results[results.length-1].rgbScore)return;
    const components=[{spool:a,percentage:p,weightGrams:ga}];
    if(i!==j)components.push({spool:b,percentage:100-p,weightGrams:gb});
    results.push({targetHex:targetHex.toUpperCase(),achievedHex:rgbToHex(r,g,blue),rgbScore:score,components});
    results.sort((a,b)=>a.rgbScore-b.rgbScore);
    if(results.length>maxResults)results.pop();
  }
  active.forEach((_,i)=>offer(i,i,100));
  for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++){
    if(active[i].colorHex.toUpperCase()===active[j].colorHex.toUpperCase() || !compatible(active[i],active[j]))continue;
    for(const p of [80,60,50,40,20])offer(i,j,p);
  }
  return results;
}

/**
 * Computes Spool Lifespan, Average Days Lasted, Burn Rate (g/day), and rankings by Material & Colour.
 */
export function computeLifespanAnalytics(
  spools: SpoolRecord[],
  materialFilter: string = 'ALL'
): LifespanAnalyticsMetrics {
  const normMatFilter = (materialFilter || 'ALL').trim();

  // Find all finished rolls in scope
  const finishedSpools = spools.filter((s) => {
    if (normMatFilter !== 'ALL' && s.material !== normMatFilter) {
      return false;
    }
    return !isActiveSpool(s);
  });

  const completedRollsLedger: SpoolLifespanItem[] = [];

  const matMap = new Map<
    string,
    {
      material: string;
      finishedRollsCount: number;
      totalDaysLasted: number;
      totalConsumedGrams: number;
    }
  >();

  const colorMap = new Map<
    string,
    {
      colorKey: string;
      colorName: string;
      colorHex: string;
      colorGroup: string;
      finishedRollsCount: number;
      totalDaysLasted: number;
      totalConsumedGrams: number;
    }
  >();

  let totalDaysAll = 0;
  let totalConsumedAll = 0;

  for (const s of finishedSpools) {
    const entered = resolveSpoolEnteredDate(s);
    const finished = resolveSpoolFinishedDate(s);
    if (!entered || !finished) continue;

    const days = calculateSpoolDaysLasted(entered, finished);
    if (days === null) continue;

    const consumed = calculateSpoolConsumedGrams(s) || (s.initialWeightG > 0 ? s.initialWeightG : 1000);
    const burnRate = Math.round((consumed / Math.max(1, days)) * 10) / 10;

    const item: SpoolLifespanItem = {
      spoolId: s.id,
      spoolCode: s.spoolCode,
      brand: s.brand || 'Generic',
      material: s.material || 'PLA',
      colorName: s.colorName || 'Unknown',
      colorHex: s.colorHex || '#64748B',
      enteredDate: entered,
      finishedDate: finished,
      daysLasted: days,
      consumedGrams: consumed,
      burnRateGPerDay: burnRate,
      status: s.status,
      spool: s,
    };

    completedRollsLedger.push(item);

    totalDaysAll += days;
    totalConsumedAll += consumed;

    // Material aggregation
    const mKey = s.material || 'PLA';
    const mEntry = matMap.get(mKey) || {
      material: mKey,
      finishedRollsCount: 0,
      totalDaysLasted: 0,
      totalConsumedGrams: 0,
    };
    mEntry.finishedRollsCount += 1;
    mEntry.totalDaysLasted += days;
    mEntry.totalConsumedGrams += consumed;
    matMap.set(mKey, mEntry);

    // Color shade aggregation
    const cName = (s.colorName || 'Unknown').trim();
    const cKey = cName.toLowerCase();
    const { group: cGroup, hex: cHex } = classifyColorGroup(s.colorName, s.colorHex);
    const cEntry = colorMap.get(cKey) || {
      colorKey: cKey,
      colorName: cName,
      colorHex: s.colorHex || cHex,
      colorGroup: cGroup,
      finishedRollsCount: 0,
      totalDaysLasted: 0,
      totalConsumedGrams: 0,
    };
    cEntry.finishedRollsCount += 1;
    cEntry.totalDaysLasted += days;
    cEntry.totalConsumedGrams += consumed;
    colorMap.set(cKey, cEntry);
  }

  // Sort ledger by finishedDate descending, then spoolCode
  completedRollsLedger.sort((a, b) => {
    const dateComp = b.finishedDate.localeCompare(a.finishedDate);
    if (dateComp !== 0) return dateComp;
    return String(b.spoolCode).localeCompare(String(a.spoolCode), undefined, { numeric: true });
  });

  const materialRankings: MaterialLifespanStat[] = Array.from(matMap.values())
    .map((m) => {
      const avgDays = Math.round(m.totalDaysLasted / Math.max(1, m.finishedRollsCount));
      const effectiveDays = Math.max(m.finishedRollsCount, m.totalDaysLasted);
      const burnRate = Math.round((m.totalConsumedGrams / effectiveDays) * 10) / 10;
      return {
        material: m.material,
        finishedRollsCount: m.finishedRollsCount,
        totalDaysLasted: m.totalDaysLasted,
        averageDaysLasted: avgDays,
        totalConsumedGrams: m.totalConsumedGrams,
        burnRateGPerDay: burnRate,
      };
    })
    .sort((a, b) => a.averageDaysLasted - b.averageDaysLasted || b.burnRateGPerDay - a.burnRateGPerDay);

  const colorRankings: ColorLifespanStat[] = Array.from(colorMap.values())
    .map((c) => {
      const avgDays = Math.round(c.totalDaysLasted / Math.max(1, c.finishedRollsCount));
      const effectiveDays = Math.max(c.finishedRollsCount, c.totalDaysLasted);
      const burnRate = Math.round((c.totalConsumedGrams / effectiveDays) * 10) / 10;
      return {
        colorKey: c.colorKey,
        colorName: c.colorName,
        colorHex: c.colorHex,
        colorGroup: c.colorGroup,
        finishedRollsCount: c.finishedRollsCount,
        averageDaysLasted: avgDays,
        burnRateGPerDay: burnRate,
      };
    })
    .sort((a, b) => a.averageDaysLasted - b.averageDaysLasted || b.burnRateGPerDay - a.burnRateGPerDay);

  const rollsWithLifespanData = completedRollsLedger.length;
  const averageDaysPerRoll = rollsWithLifespanData > 0
    ? Math.round(totalDaysAll / rollsWithLifespanData)
    : 0;
  const averageBurnRateGPerDay = totalDaysAll > 0
    ? Math.round((totalConsumedAll / totalDaysAll) * 10) / 10
    : (rollsWithLifespanData > 0 ? Math.round(totalConsumedAll / rollsWithLifespanData) : 0);

  return {
    totalFinishedRolls: finishedSpools.length,
    rollsWithLifespanData,
    averageDaysPerRoll,
    averageBurnRateGPerDay,
    fastestMaterial: materialRankings[0] ?? null,
    fastestColor: colorRankings[0] ?? null,
    materialRankings,
    colorRankings,
    completedRollsLedger,
  };
}

/**
 * Generates an automated, priced UK restock list combining zero-backup finished rolls
 * and low-stock active rolls (<= 250g), grouped by Brand + Material + Colour.
 */
export function computeReorderList(
  spools: SpoolRecord[],
  costConfig?: CostConfigState | null,
  materialFilter: string = 'ALL',
  includeSingleBackupLow: boolean = false,
  lifespanMetrics?: LifespanAnalyticsMetrics | null
): ReorderListMetrics {
  const normMatFilter = (materialFilter || 'ALL').trim();
  const allActiveSpools = spools.filter(isActiveSpool);

  interface CandidateGroup {
    itemKey: string;
    brand: string;
    material: string;
    colorName: string;
    colorHex: string;
    activeRolls: SpoolRecord[];
    finishedRolls: SpoolRecord[];
    healthyBackups: SpoolRecord[];
  }

  const groupsMap = new Map<string, CandidateGroup>();

  const getGroup = (spool: SpoolRecord): CandidateGroup => {
    const b = (spool.brand || 'Generic').trim();
    const m = (spool.material || 'PLA').trim();
    const c = (spool.colorName || 'Unknown').trim();
    const key = `${b.toLowerCase()}::${m.toLowerCase()}::${c.toLowerCase()}`;

    let grp = groupsMap.get(key);
    if (!grp) {
      const lowShade = c.toLowerCase();
      const lowGroup = classifyColorGroup(spool.colorName, spool.colorHex).group;
      const healthyBackups = allActiveSpools.filter((other) => {
        if (other.remainingWeightG <= 250) return false;
        if (other.material.trim().toLowerCase() !== m.toLowerCase()) return false;
        const otherShade = (other.colorName || '').trim().toLowerCase();
        const otherGroup = classifyColorGroup(other.colorName, other.colorHex).group;
        return otherShade === lowShade || otherGroup === lowGroup;
      });

      grp = {
        itemKey: key,
        brand: b,
        material: m,
        colorName: c,
        colorHex: spool.colorHex || '#64748B',
        activeRolls: [],
        finishedRolls: [],
        healthyBackups,
      };
      groupsMap.set(key, grp);
    }
    return grp;
  };

  for (const s of spools) {
    if (normMatFilter !== 'ALL' && s.material !== normMatFilter) {
      continue;
    }
    const active = isActiveSpool(s);
    if (!active) {
      const grp = getGroup(s);
      grp.finishedRolls.push(s);
    } else if (s.remainingWeightG <= 250) {
      const grp = getGroup(s);
      grp.activeRolls.push(s);
    }
  }

  const items: ReorderListItem[] = [];

  for (const grp of groupsMap.values()) {
    const backupCount = grp.healthyBackups.length;
    const hasFinished = grp.finishedRolls.length > 0;
    const hasLow = grp.activeRolls.length > 0;

    let qualifies = false;
    let urgency: 'out_of_stock' | 'low_stock' = 'low_stock';
    let triggerReason = '';

    const allMatchingSpools = [...grp.activeRolls, ...grp.finishedRolls];
    const matchingCodes = allMatchingSpools.map((s) => s.spoolCode);

    if (hasFinished && backupCount === 0 && grp.activeRolls.length === 0) {
      qualifies = true;
      urgency = 'out_of_stock';
      triggerReason = `Finished (${grp.finishedRolls.length} roll${grp.finishedRolls.length > 1 ? 's' : ''}) · 0 backups`;
    } else if (backupCount === 0 && (hasLow || hasFinished)) {
      qualifies = true;
      if (grp.activeRolls.length === 0 && hasFinished) {
        urgency = 'out_of_stock';
        triggerReason = `Finished · 0 backups`;
      } else {
        urgency = 'low_stock';
        const minWeight = Math.min(...grp.activeRolls.map((s) => s.remainingWeightG));
        triggerReason = `${minWeight}g remaining · 0 backups`;
      }
    } else if (includeSingleBackupLow && backupCount === 1 && hasLow) {
      qualifies = true;
      urgency = 'low_stock';
      const minWeight = Math.min(...grp.activeRolls.map((s) => s.remainingWeightG));
      triggerReason = `${minWeight}g remaining · 1 backup remaining`;
    }

    if (!qualifies) continue;

    const unitPriceGbp = getBrandMaterialDefaultPriceGbp(grp.brand, grp.material, costConfig);
    const minWeight = grp.activeRolls.length > 0
      ? Math.min(...grp.activeRolls.map((s) => s.remainingWeightG))
      : 0;

    let typicalDays: number | null = null;
    if (lifespanMetrics) {
      const colStat = lifespanMetrics.colorRankings.find(
        (c) => c.colorName.toLowerCase() === grp.colorName.toLowerCase()
      );
      if (colStat) {
        typicalDays = colStat.averageDaysLasted;
      } else {
        const matStat = lifespanMetrics.materialRankings.find(
          (m) => m.material.toLowerCase() === grp.material.toLowerCase()
        );
        if (matStat) {
          typicalDays = matStat.averageDaysLasted;
        }
      }
    }

    const defaultQuantity = Math.max(1, grp.finishedRolls.length || 1);

    items.push({
      itemKey: grp.itemKey,
      brand: grp.brand,
      material: grp.material,
      colorName: grp.colorName,
      colorHex: grp.colorHex,
      urgency,
      activeRollsCount: grp.activeRolls.length,
      finishedRollsCount: grp.finishedRolls.length,
      lowestRemainingGrams: minWeight,
      healthyBackupCount: backupCount,
      matchingSpoolCodes: matchingCodes,
      triggerReason,
      defaultQuantity,
      unitPriceGbp,
      typicalDaysPerRoll: typicalDays,
    });
  }

  items.sort((a, b) => {
    if (a.urgency !== b.urgency) {
      return a.urgency === 'out_of_stock' ? -1 : 1;
    }
    if (a.lowestRemainingGrams !== b.lowestRemainingGrams) {
      return a.lowestRemainingGrams - b.lowestRemainingGrams;
    }
    const brandComp = a.brand.localeCompare(b.brand);
    if (brandComp !== 0) return brandComp;
    return a.material.localeCompare(b.material);
  });

  const outOfStockCount = items.filter((i) => i.urgency === 'out_of_stock').length;
  const lowStockCount = items.filter((i) => i.urgency === 'low_stock').length;
  const totalEstimatedCostGbp = roundGbp(
    items.reduce((sum, i) => sum + i.unitPriceGbp * i.defaultQuantity, 0)
  );

  return {
    totalItems: items.length,
    outOfStockCount,
    lowStockCount,
    totalEstimatedCostGbp,
    items,
  };
}

export function formatReorderListAsText(
  items: ReorderListItem[],
  quantitiesByKey: Record<string, number> = {}
): string {
  if (items.length === 0) {
    return 'SpoolVault Filament Reorder List — No items currently require reordering.';
  }

  const today = new Date().toISOString().slice(0, 10);
  let totalCost = 0;
  let totalRolls = 0;

  const lines = items.map((item) => {
    const qty = Math.max(1, Math.min(20, quantitiesByKey[item.itemKey] ?? item.defaultQuantity));
    const subtotal = roundGbp(item.unitPriceGbp * qty);
    totalCost += subtotal;
    totalRolls += qty;
    const urgencyLabel = item.urgency === 'out_of_stock' ? 'OUT OF STOCK' : 'LOW STOCK';
    return `[ ] ${item.brand} ${item.material} - ${item.colorName} (${qty} roll${qty > 1 ? 's' : ''} @ ${formatGbp(item.unitPriceGbp)} = ${formatGbp(subtotal)}) — ${urgencyLabel}: ${item.triggerReason}`;
  });

  return [
    `SpoolVault Filament Reorder List — ${today}`,
    `Total Selected: ${totalRolls} roll${totalRolls !== 1 ? 's' : ''} (${items.length} line items) · Estimated: ${formatGbp(totalCost)}`,
    '',
    ...lines,
  ].join('\n');
}

export function formatReorderListAsCsv(
  items: ReorderListItem[],
  quantitiesByKey: Record<string, number> = {}
): string {
  const escapeCsv = (val: string | number): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = [
    'Brand',
    'Material',
    'Colour',
    'Urgency',
    'Quantity',
    'Unit Price (GBP)',
    'Subtotal (GBP)',
    'Matching Spools',
    'Trigger Reason',
  ];

  const rows = items.map((item) => {
    const qty = Math.max(1, Math.min(20, quantitiesByKey[item.itemKey] ?? item.defaultQuantity));
    const subtotal = roundGbp(item.unitPriceGbp * qty);
    const urgencyLabel = item.urgency === 'out_of_stock' ? 'Out of Stock' : 'Low Stock';
    return [
      escapeCsv(item.brand),
      escapeCsv(item.material),
      escapeCsv(item.colorName),
      escapeCsv(urgencyLabel),
      escapeCsv(qty),
      escapeCsv(item.unitPriceGbp.toFixed(2)),
      escapeCsv(subtotal.toFixed(2)),
      escapeCsv(item.matchingSpoolCodes.join(', ')),
      escapeCsv(item.triggerReason),
    ].join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}
