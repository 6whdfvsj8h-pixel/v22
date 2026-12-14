import {
  CostConfigState,
  P3CSlotMapState,
  P3CToolId,
  RestoreJournal,
  SpoolCounterSettings,
  SpoolRecord,
  StorageLocationConfig,
  UsageLogEntry,
  WorkstationProfile,
} from '../types';
import {
  buildDefaultP3CSlotMap,
  createDefaultCostConfig,
  DEFAULT_STORAGE_LOCATIONS,
  getHighestSpoolNumber,
  getLoadedP3CToolForSpool,
  normalizeLocationName,
  P3C_TOOL_IDS,
  sanitizeCostConfig,
  sanitizeP3CSlotMap,
} from './filamentLogic';
import { exportCompleteBackup } from './backupRestore';
import {
  ALL_LOCAL_RESTORE_KEY_LIST,
  LOCAL_RESTORE_KEYS,
  normalizeSpoolCodeKey,
  persistAndVerifyJournal,
} from './backupRestoreEngine';
import {
  computeBackupChecksum,
  indexedDbSafetyBackupStore,
  SafetyBackupStore,
} from './indexedDbBackup';

// ---------------------------------------------------------------------------
// Storage Keys & Installation State (Demonstration Inventory Isolation)
// ---------------------------------------------------------------------------

export const INSTALL_STATE_STORAGE_KEY = 'spoolvault_install_state_v1';

export type StorageKeyLogicalName =
  | 'spools'
  | 'locations'
  | 'p3cSlotMap'
  | 'usageLog'
  | 'costConfig'
  | 'spoolCounter'
  | 'installState';

export const PRIORITY2_STORAGE_KEYS: Record<StorageKeyLogicalName, string> = {
  spools: LOCAL_RESTORE_KEYS.spools,
  locations: LOCAL_RESTORE_KEYS.locations,
  p3cSlotMap: LOCAL_RESTORE_KEYS.p3cSlotMap,
  usageLog: LOCAL_RESTORE_KEYS.usageLog,
  costConfig: LOCAL_RESTORE_KEYS.costConfig,
  spoolCounter: LOCAL_RESTORE_KEYS.spoolCounter,
  installState: INSTALL_STATE_STORAGE_KEY,
};

export const STORAGE_KEY_LABELS: Record<string, string> = {
  [LOCAL_RESTORE_KEYS.spools]: 'Filament Spools Inventory',
  [LOCAL_RESTORE_KEYS.locations]: 'Storage Locations Configuration',
  [LOCAL_RESTORE_KEYS.p3cSlotMap]: 'Bambu H3C / AMS 3H Active Slot Map',
  [LOCAL_RESTORE_KEYS.usageLog]: 'Weight-Change Activity Log',
  [LOCAL_RESTORE_KEYS.costConfig]: 'Pricing Defaults & Overrides',
  [LOCAL_RESTORE_KEYS.spoolCounter]: 'Permanent Spool Number Counter & Archive Link',
  [INSTALL_STATE_STORAGE_KEY]: 'Installation Mode Metadata',
};

export interface InstallStateMetadata {
  mode: 'empty' | 'demo' | 'user';
  isDemonstrationInventory: boolean;
  initializedAt: string;
}

export interface StorageKeyCorruption {
  keyName: StorageKeyLogicalName;
  storageKey: string;
  label: string;
  reason: string;
  rawValue: string;
  rawPreview: string;
  rawLength: number;
  checksum: string;
  detectedAt: string;
}

export interface LocalStorageLoadReport {
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
  spoolCounter: SpoolCounterSettings;
  installState: InstallStateMetadata | null;
  isNewInstallation: boolean;
  isDemonstrationInventory: boolean;
  corruptedKeys: Record<string, StorageKeyCorruption>;
  hasCorruption: boolean;
}

// ---------------------------------------------------------------------------
// Strict Non-Destructive Validators for All Local Storage Keys
// ---------------------------------------------------------------------------

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function makeCorruption(
  keyName: StorageKeyLogicalName,
  storageKey: string,
  rawValue: string,
  reason: string
): StorageKeyCorruption {
  return {
    keyName,
    storageKey,
    label: STORAGE_KEY_LABELS[storageKey] || storageKey,
    reason,
    rawValue,
    rawPreview: rawValue.length > 240 ? `${rawValue.slice(0, 240)}…` : rawValue,
    rawLength: rawValue.length,
    checksum: computeBackupChecksum(rawValue),
    detectedAt: new Date().toISOString(),
  };
}

export function validateSpoolsStorageValue(
  raw: string
): { valid: true; value: SpoolRecord[] } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return { valid: false, reason: 'Expected an array of spool records.' };
  }
  const normalized: SpoolRecord[] = [];
  const ids = new Set<string>();
  const codes = new Set<string>();
  const bounds = [
    ['remainingWeightG', 0, 10000],
    ['initialWeightG', 100, 10000],
    ['emptySpoolWeightG', 0, 2000],
    ['diameterMm', 1, 5],
  ] as const;
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!isPlainObject(item)) {
      return { valid: false, reason: `Spool entry at index ${i} is not an object.` };
    }
    if (typeof item.id !== 'string' || !item.id.trim()) {
      return { valid: false, reason: `Spool entry at index ${i} is missing a valid id.` };
    }
    if (typeof item.spoolCode !== 'string' || !item.spoolCode.trim()) {
      return { valid: false, reason: `Spool entry at index ${i} is missing a valid spoolCode.` };
    }
    const id = item.id.trim();
    const code = normalizeSpoolCodeKey(item.spoolCode);
    if (ids.has(id) || codes.has(code)) {
      return { valid: false, reason: `Spool entry at index ${i} duplicates ${ids.has(id) ? 'id ' + id : 'code ' + code}.` };
    }
    ids.add(id);
    codes.add(code);
    for (const [field, min, max] of bounds) {
      const n = item[field];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
        return { valid: false, reason: `Spool "${code}" requires numeric ${field} between ${min} and ${max}.` };
      }
    }
    if (item.status !== 1 && item.status !== 2) {
      return { valid: false, reason: `Spool "${code}" has an invalid status.` };
    }
    const remNum = item.remainingWeightG as number;
    const loc = normalizeLocationName(String(item.location ?? 'Long Shelf'));
    normalized.push({
      ...(item as unknown as SpoolRecord),
      location: loc,
      remainingWeightG: remNum,
      status: remNum <= 0 || item.status === 2 || loc.toLowerCase() === 'finished' ? 2 : 1,
      lastDriedDate: (item.lastDriedDate as string | null | undefined) ?? null,
      enteredDate: (item.enteredDate as string | null | undefined) ?? null,
      finishedDate: (item.finishedDate as string | null | undefined) ?? null,
    });
  }
  return { valid: true, value: normalized };
}

export function validateLocationsStorageValue(
  raw: string
): { valid: true; value: StorageLocationConfig[] } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return { valid: false, reason: 'Expected an array of storage location definitions.' };
  }
  const result: StorageLocationConfig[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!isPlainObject(item)) {
      return { valid: false, reason: `Location entry at index ${i} is not an object.` };
    }
    if (typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim()) {
      return { valid: false, reason: `Location entry at index ${i} is missing id or name.` };
    }
    result.push({
      id: item.id,
      userId: typeof item.userId === 'string' ? item.userId : undefined,
      name: item.name,
      category: item.category === 'hardware' ? 'hardware' : 'shelf',
      subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
      slotCount: Math.max(0, Number(item.slotCount ?? 0) || 0),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
    });
  }
  return { valid: true, value: result };
}

export function validateP3CSlotMapStorageValue(
  raw: string,
  spools: SpoolRecord[]
): { valid: true; value: P3CSlotMapState } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.slots) || !isPlainObject(parsed.nozzles)) {
    return {
      valid: false,
      reason: 'Expected an object containing valid "slots" and "nozzles" maps.',
    };
  }
  return {
    valid: true,
    value: sanitizeP3CSlotMap(parsed as unknown as P3CSlotMapState, spools),
  };
}

export function validateUsageLogStorageValue(
  raw: string
): { valid: true; value: UsageLogEntry[] } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return { valid: false, reason: 'Expected an array of usage log entries.' };
  }
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!isPlainObject(item) || typeof item.id !== 'string' || !Number.isFinite(Number(item.gramsUsed))) {
      return { valid: false, reason: `Usage log entry at index ${i} is malformed.` };
    }
  }
  return { valid: true, value: parsed as UsageLogEntry[] };
}

export function validateCostConfigStorageValue(
  raw: string,
  spools: SpoolRecord[]
): { valid: true; value: CostConfigState } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (
    !isPlainObject(parsed) ||
    !isPlainObject(parsed.brandMaterialDefaults) ||
    !isPlainObject(parsed.spoolPriceOverrides)
  ) {
    return {
      valid: false,
      reason: 'Expected an object with "brandMaterialDefaults" and "spoolPriceOverrides" maps.',
    };
  }
  return {
    valid: true,
    value: sanitizeCostConfig(parsed as unknown as CostConfigState, spools),
  };
}

export function validateSpoolCounterStorageValue(
  raw: string,
  spools: SpoolRecord[]
): { valid: true; value: SpoolCounterSettings } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (!isPlainObject(parsed)) {
    return { valid: false, reason: 'Expected a spool counter settings object.' };
  }
  const highestNum = Number(parsed.highestSpoolNumber);
  if (!Number.isFinite(highestNum) || highestNum < 0) {
    return {
      valid: false,
      reason: 'Spool counter "highestSpoolNumber" must be a non-negative finite number.',
    };
  }
  const observedHighest = getHighestSpoolNumber(spools, 0);
  return {
    valid: true,
    value: {
      highestSpoolNumber: Math.max(Math.floor(highestNum), observedHighest),
      archiveSheetId: typeof parsed.archiveSheetId === 'string' ? parsed.archiveSheetId : '',
      archiveSheetName: typeof parsed.archiveSheetName === 'string' ? parsed.archiveSheetName : '',
      archiveSheetTab: typeof parsed.archiveSheetTab === 'string' ? parsed.archiveSheetTab : '',
    },
  };
}

export function validateInstallStateStorageValue(
  raw: string
): { valid: true; value: InstallStateMetadata } | { valid: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      reason: `Malformed JSON: ${err instanceof Error ? err.message : 'Unable to parse'}`,
    };
  }
  if (
    !isPlainObject(parsed) ||
    (parsed.mode !== 'empty' && parsed.mode !== 'demo' && parsed.mode !== 'user') ||
    typeof parsed.isDemonstrationInventory !== 'boolean'
  ) {
    return { valid: false, reason: 'Installation state metadata has an invalid structure.' };
  }
  return {
    valid: true,
    value: {
      mode: parsed.mode,
      isDemonstrationInventory: parsed.isDemonstrationInventory,
      initializedAt:
        typeof parsed.initializedAt === 'string' ? parsed.initializedAt : new Date().toISOString(),
    },
  };
}

/**
 * Pure, strictly NON-DESTRUCTIVE startup loader for all SpoolVault localStorage keys.
 *
 * Critical guarantees:
 * 1. NEVER writes to or modifies any key in `storage` during load.
 * 2. Preserves deliberately empty inventory (`[]`) as empty — NEVER regenerates 100 sample spools.
 * 3. Preserves corrupted raw strings unmodified and records per-key corruption diagnostics.
 * 4. Identifies genuinely brand-new installations (`isNewInstallation: true`) so the UI can
 *    ask the user whether to start empty or load demonstration inventory.
 */
export function loadLocalStorageStateWithIntegrity(
  storage: Storage | null | undefined
): LocalStorageLoadReport {
  const corruptedKeys: Record<string, StorageKeyCorruption> = {};

  if (!storage) {
    return {
      spools: [],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: buildDefaultP3CSlotMap([]),
      usageLog: [],
      costConfig: createDefaultCostConfig([]),
      spoolCounter: {
        highestSpoolNumber: 0,
        archiveSheetId: '',
        archiveSheetName: '',
        archiveSheetTab: '',
      },
      installState: null,
      isNewInstallation: true,
      isDemonstrationInventory: false,
      corruptedKeys,
      hasCorruption: false,
    };
  }

  const rawSpools = storage.getItem(LOCAL_RESTORE_KEYS.spools);
  const rawLocations = storage.getItem(LOCAL_RESTORE_KEYS.locations);
  const rawP3C = storage.getItem(LOCAL_RESTORE_KEYS.p3cSlotMap);
  const rawUsage = storage.getItem(LOCAL_RESTORE_KEYS.usageLog);
  const rawCost = storage.getItem(LOCAL_RESTORE_KEYS.costConfig);
  const rawCounter = storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter);
  const rawInstall = storage.getItem(INSTALL_STATE_STORAGE_KEY);

  const allAbsent =
    rawSpools === null &&
    rawLocations === null &&
    rawP3C === null &&
    rawUsage === null &&
    rawCost === null &&
    rawCounter === null &&
    rawInstall === null;

  // 1. Spools
  let spools: SpoolRecord[] = [];
  if (rawSpools !== null) {
    const res = validateSpoolsStorageValue(rawSpools);
    if (res.valid) {
      spools = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.spools] = makeCorruption(
        'spools',
        LOCAL_RESTORE_KEYS.spools,
        rawSpools,
        res.reason
      );
    }
  }

  // 2. Locations (empty array `[]` is valid if stored, though default in-memory list is used only when absent)
  let locations: StorageLocationConfig[] = DEFAULT_STORAGE_LOCATIONS;
  if (rawLocations !== null) {
    const res = validateLocationsStorageValue(rawLocations);
    if (res.valid) {
      locations = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.locations] = makeCorruption(
        'locations',
        LOCAL_RESTORE_KEYS.locations,
        rawLocations,
        res.reason
      );
    }
  }

  // 3. P3C Slot Map
  let p3cSlotMap: P3CSlotMapState = buildDefaultP3CSlotMap(spools);
  if (rawP3C !== null) {
    const res = validateP3CSlotMapStorageValue(rawP3C, spools);
    if (res.valid) {
      p3cSlotMap = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.p3cSlotMap] = makeCorruption(
        'p3cSlotMap',
        LOCAL_RESTORE_KEYS.p3cSlotMap,
        rawP3C,
        res.reason
      );
    }
  }

  // 4. Usage Log
  let usageLog: UsageLogEntry[] = [];
  if (rawUsage !== null) {
    const res = validateUsageLogStorageValue(rawUsage);
    if (res.valid) {
      usageLog = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.usageLog] = makeCorruption(
        'usageLog',
        LOCAL_RESTORE_KEYS.usageLog,
        rawUsage,
        res.reason
      );
    }
  }

  // 5. Cost Config
  let costConfig: CostConfigState = createDefaultCostConfig(spools);
  if (rawCost !== null) {
    const res = validateCostConfigStorageValue(rawCost, spools);
    if (res.valid) {
      costConfig = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.costConfig] = makeCorruption(
        'costConfig',
        LOCAL_RESTORE_KEYS.costConfig,
        rawCost,
        res.reason
      );
    }
  }

  // 6. Spool Counter
  const observedHighest = getHighestSpoolNumber(spools, 0);
  let spoolCounter: SpoolCounterSettings = {
    highestSpoolNumber: observedHighest,
    archiveSheetId: '',
    archiveSheetName: '',
    archiveSheetTab: '',
  };
  if (rawCounter !== null) {
    const res = validateSpoolCounterStorageValue(rawCounter, spools);
    if (res.valid) {
      spoolCounter = res.value;
    } else {
      corruptedKeys[LOCAL_RESTORE_KEYS.spoolCounter] = makeCorruption(
        'spoolCounter',
        LOCAL_RESTORE_KEYS.spoolCounter,
        rawCounter,
        res.reason
      );
    }
  }

  // 7. Installation State Metadata
  let installState: InstallStateMetadata | null = null;
  if (rawInstall !== null) {
    const res = validateInstallStateStorageValue(rawInstall);
    if (res.valid) {
      installState = res.value;
    } else {
      corruptedKeys[INSTALL_STATE_STORAGE_KEY] = makeCorruption(
        'installState',
        INSTALL_STATE_STORAGE_KEY,
        rawInstall,
        res.reason
      );
    }
  }

  const hasCorruption = Object.keys(corruptedKeys).length > 0;
  const isNewInstallation = allAbsent && !hasCorruption;
  const isDemonstrationInventory = Boolean(installState?.isDemonstrationInventory);

  return {
    spools,
    locations,
    p3cSlotMap,
    usageLog,
    costConfig,
    spoolCounter,
    installState,
    isNewInstallation,
    isDemonstrationInventory,
    corruptedKeys,
    hasCorruption,
  };
}

/**
 * Validates a cross-tab `StorageEvent` payload before applying it to live state.
 * Prevents corrupted data from another tab from silently crashing or clobbering state.
 */
export function validateCrossTabStoragePayload(params: {
  storageKey: string;
  newValue: string | null;
  currentSpools: SpoolRecord[];
}):
  | { status: 'ignored' }
  | { status: 'cleared'; keyName: StorageKeyLogicalName }
  | { status: 'valid'; keyName: StorageKeyLogicalName; parsed: unknown }
  | { status: 'corrupted'; corruption: StorageKeyCorruption } {
  const { storageKey, newValue, currentSpools } = params;

  const entry = (Object.entries(PRIORITY2_STORAGE_KEYS) as Array<[StorageKeyLogicalName, string]>).find(
    ([, k]) => k === storageKey
  );
  if (!entry) return { status: 'ignored' };
  const [keyName] = entry;

  if (newValue === null) {
    return { status: 'cleared', keyName };
  }

  switch (keyName) {
    case 'spools': {
      const r = validateSpoolsStorageValue(newValue);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'locations': {
      const r = validateLocationsStorageValue(newValue);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'p3cSlotMap': {
      const r = validateP3CSlotMapStorageValue(newValue, currentSpools);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'usageLog': {
      const r = validateUsageLogStorageValue(newValue);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'costConfig': {
      const r = validateCostConfigStorageValue(newValue, currentSpools);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'spoolCounter': {
      const r = validateSpoolCounterStorageValue(newValue, currentSpools);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
    case 'installState': {
      const r = validateInstallStateStorageValue(newValue);
      return r.valid
        ? { status: 'valid', keyName, parsed: r.value }
        : { status: 'corrupted', corruption: makeCorruption(keyName, storageKey, newValue, r.reason) };
    }
  }
}

// ---------------------------------------------------------------------------
// Demonstration Inventory & Cloud Auto-Seeding Isolation (Amendment #3)
// ---------------------------------------------------------------------------

export function canAutoSeedCloudFromLocal(params: {
  hasCorruptedLocalStorage: boolean;
  isNewInstallation: boolean;
  isDemonstrationInventory: boolean;
  localSpoolsCount: number;
  localLocationsCount: number;
  cloudSpoolsEmpty: boolean;
  cloudLocationsEmpty: boolean;
  cloudP3CEmpty: boolean;
  cloudCounterExists: boolean;
  cloudRegistryExists: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.hasCorruptedLocalStorage) {
    return {
      allowed: false,
      reason: 'Automatic cloud seeding is blocked because local storage contains corrupted data.',
    };
  }
  if (params.isNewInstallation) {
    return {
      allowed: false,
      reason: 'Automatic cloud seeding is blocked until initial installation setup is chosen.',
    };
  }
  if (params.isDemonstrationInventory) {
    return {
      allowed: false,
      reason: 'Demonstration inventory is isolated and never automatically seeds cloud storage.',
    };
  }
  if (params.cloudCounterExists || params.cloudRegistryExists) {
    return {
      allowed: false,
      reason: 'Cloud account already has an existing dataset registry or spool counter and will not be auto-seeded.',
    };
  }
  if (!params.cloudSpoolsEmpty || !params.cloudLocationsEmpty || !params.cloudP3CEmpty) {
    return {
      allowed: false,
      reason: 'Cloud account is not empty.',
    };
  }
  if (params.localSpoolsCount === 0) {
    return {
      allowed: false,
      reason: 'Local inventory is empty; nothing to seed to cloud.',
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Verified Multi-Key Local Commit with Independent Rollback (Amendment #2)
// ---------------------------------------------------------------------------

export interface LocalKeyWrite {
  key: string;
  /** String value to store via setItem, or `null` to remove via removeItem. */
  value: string | null;
}

export interface AtomicLocalCommitResult {
  ok: boolean;
  blockedByCorruption?: boolean;
  protectedKeyConflicts?: string[];
  rollbackVerified: boolean;
  unrestoredKeys?: string[];
  journalPersisted?: boolean;
  error?: string;
}

/**
 * Atomically writes one or more localStorage keys with:
 * 1. Strict corruption protection (blocks if ANY target or related dependency key is corrupted).
 * 2. Exact byte-for-byte pre-write capture of all target keys.
 * 3. Independent read-back verification after writing.
 * 4. Independent verified rollback to exact original values on ANY write or verification error.
 * 5. Priority 1 recovery journal preservation if rollback cannot be completed.
 */
export function commitAtomicLocalMutation(params: {
  storage: Storage | null | undefined;
  writes: readonly LocalKeyWrite[];
  protectedCorruptedKeys: ReadonlySet<string>;
  /** Additional related keys that must NOT be corrupted for dataset consistency. */
  relatedDependencyKeys?: readonly string[];
  /** Optional override to explicitly allow recovering a specific corrupted key. */
  allowOverwriteCorruptedKeys?: ReadonlySet<string>;
  operationLabel: string;
  safetyCheckpointId?: string;
  safetyBackupHash?: string;
}): AtomicLocalCommitResult {
  const {
    storage,
    writes,
    protectedCorruptedKeys,
    relatedDependencyKeys = [],
    allowOverwriteCorruptedKeys,
    operationLabel,
    safetyCheckpointId = '',
    safetyBackupHash = '',
  } = params;

  if (!storage) {
    return {
      ok: false,
      rollbackVerified: true,
      error: `Cannot perform "${operationLabel}": local storage is unavailable.`,
    };
  }

  // 1. Protect corrupted keys AND prevent inconsistent mutations across related datasets
  const allCheckedKeys = new Set<string>([
    ...writes.map((w) => w.key),
    ...relatedDependencyKeys,
  ]);
  const conflicts: string[] = [];
  allCheckedKeys.forEach((k) => {
    if (protectedCorruptedKeys.has(k) && !allowOverwriteCorruptedKeys?.has(k)) {
      conflicts.push(k);
    }
  });
  if (conflicts.length > 0) {
    const labels = conflicts.map((k) => STORAGE_KEY_LABELS[k] || k).join(', ');
    return {
      ok: false,
      blockedByCorruption: true,
      protectedKeyConflicts: conflicts,
      rollbackVerified: true,
      error: `Operation "${operationLabel}" blocked to protect corrupted local storage (${labels}) and prevent inconsistent datasets. Use the Recovery Panel to inspect or restore first.`,
    };
  }

  if (writes.length === 0) {
    return { ok: true, rollbackVerified: true };
  }

  // 2. Capture exact original raw values and checksums for every target key
  const preWriteRaw: Record<string, string | null> = {};
  const preWriteChecksums: Record<string, string | null> = {};
  const targetChecksums: Record<string, string | null> = {};

  for (const w of writes) {
    if (!(w.key in preWriteRaw)) {
      const existing = storage.getItem(w.key);
      preWriteRaw[w.key] = existing;
      preWriteChecksums[w.key] = existing === null ? null : computeBackupChecksum(existing);
    }
    targetChecksums[w.key] = w.value === null ? null : computeBackupChecksum(w.value);
  }

  // 3. Apply writes and independently verify read-back
  try {
    for (const w of writes) {
      if (w.value === null) {
        storage.removeItem(w.key);
      } else {
        storage.setItem(w.key, w.value);
      }
    }

    for (const w of writes) {
      const readBack = storage.getItem(w.key);
      if (w.value === null) {
        if (readBack !== null) {
          throw new Error(`Post-write verification failed: key "${w.key}" was not removed.`);
        }
      } else {
        if (readBack === null || readBack !== w.value || computeBackupChecksum(readBack) !== targetChecksums[w.key]) {
          throw new Error(`Post-write verification failed for storage key "${w.key}".`);
        }
      }
    }

    return { ok: true, rollbackVerified: true };
  } catch (writeErr) {
    const writeErrMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);

    // 4. Verified rollback of ALL keys touched by this operation
    const rollbackErrors: string[] = [];
    const targetKeys = Object.keys(preWriteRaw);
    for (const key of targetKeys) {
      const originalValue = preWriteRaw[key];
      try {
        if (originalValue === null) {
          storage.removeItem(key);
        } else {
          storage.setItem(key, originalValue);
        }
      } catch (rbErr) {
        rollbackErrors.push(
          `${key}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`
        );
      }
    }

    // Independently verify every rolled-back key matches exact original raw bytes
    const unrestoredKeys: string[] = [];
    for (const key of targetKeys) {
      const expected = preWriteRaw[key];
      let actual: string | null = null;
      try {
        actual = storage.getItem(key);
      } catch {
        unrestoredKeys.push(key);
        continue;
      }
      if (actual !== expected) {
        unrestoredKeys.push(key);
      }
    }

    const rollbackVerified = rollbackErrors.length === 0 && unrestoredKeys.length === 0;

    // 5. If rollback could not be completed, preserve a Priority 1 recovery journal
    let journalPersisted: boolean | undefined;
    if (!rollbackVerified) {
      const journal: RestoreJournal = {
        sessionId: `p2_rb_${Date.now().toString(36)}`,
        target: 'local',
        mode: 'replace',
        timestamp: new Date().toISOString(),
        status: 'failed_rollback_incomplete',
        activeSessionId: '',
        previousSessionId: '',
        stagedDocIds: [],
        preExistingDocIds: [],
        preRestoreCounter: 0,
        safetyCheckpointId,
        safetyBackupHash,
        preRestoreKeyChecksums: preWriteChecksums,
        targetKeyChecksums: targetChecksums,
        rollbackVerified: false,
        unrestoredKeys,
        errorMessage: `${operationLabel} failed (${writeErrMsg}) and rollback was incomplete on [${unrestoredKeys.join(', ')}].`,
      };
      const persisted = persistAndVerifyJournal(storage, journal);
      journalPersisted = persisted.ok;
    }

    return {
      ok: false,
      rollbackVerified,
      unrestoredKeys: unrestoredKeys.length > 0 ? unrestoredKeys : undefined,
      journalPersisted,
      error: rollbackVerified
        ? `${operationLabel} failed (${writeErrMsg}). All local storage keys were rolled back and independently verified.`
        : `${operationLabel} failed (${writeErrMsg}) and rollback was incomplete on [${unrestoredKeys.join(', ')}]. Recovery information has been preserved.`,
    };
  }
}

// ---------------------------------------------------------------------------
// Verified Recovery Checkpoint Creation (Pre-Step for Bulk Operations)
// ---------------------------------------------------------------------------

export interface VerifiedCheckpointResult {
  ok: boolean;
  checkpointId?: string;
  hash?: string;
  verifiedSpoolCount?: number;
  error?: string;
}

export async function createVerifiedRecoveryCheckpoint(params: {
  currentDevice: WorkstationProfile;
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  spoolCounter: SpoolCounterSettings;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
  safetyStore?: SafetyBackupStore;
}): Promise<VerifiedCheckpointResult> {
  const {
    currentDevice,
    spools,
    locations,
    p3cSlotMap,
    spoolCounter,
    usageLog,
    costConfig,
    safetyStore = indexedDbSafetyBackupStore,
  } = params;

  try {
    const backup = exportCompleteBackup({
      spools,
      locations,
      p3cSlotMap,
      spoolCounter,
      usageLog,
      costConfig,
      currentDevice,
    });
    const secured = await safetyStore.secureAndVerifySafetyBackup(backup);
    const readBack = await safetyStore.getVerifiedSafetyBackupById(
      secured.checkpointId,
      secured.hash
    );
    if (!readBack) {
      return {
        ok: false,
        error: `Recovery checkpoint "${secured.checkpointId}" could not be independently read back after writing.`,
      };
    }
    if (readBack.backup.sharedScope.data.spools.length !== spools.length) {
      return {
        ok: false,
        error: `Recovery checkpoint spool count mismatch (expected ${spools.length}, verified ${readBack.backup.sharedScope.data.spools.length}).`,
      };
    }
    return {
      ok: true,
      checkpointId: secured.checkpointId,
      hash: secured.hash,
      verifiedSpoolCount: secured.verifiedSpoolCount,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to create and verify IndexedDB recovery checkpoint.',
    };
  }
}

// ---------------------------------------------------------------------------
// Corrupted Data Forensic Export & Guided Recovery Helpers (Amendment #5)
// ---------------------------------------------------------------------------

export interface CorruptedStorageForensicExport {
  exportFormat: 'spoolvault_corrupted_storage_forensic_v1';
  exportedAt: string;
  note: string;
  corruptedEntries: StorageKeyCorruption[];
}

export function buildCorruptedDataForensicPayload(
  corruptedKeys: Record<string, StorageKeyCorruption>
): CorruptedStorageForensicExport {
  return {
    exportFormat: 'spoolvault_corrupted_storage_forensic_v1',
    exportedAt: new Date().toISOString(),
    note: 'Exact unmodified raw localStorage payloads captured before any recovery action.',
    corruptedEntries: Object.values(corruptedKeys),
  };
}

export function downloadCorruptedDataForensicFile(
  corruptedKeys: Record<string, StorageKeyCorruption>
): string {
  const payload = buildCorruptedDataForensicPayload(corruptedKeys);
  const filename = `spoolvault-corrupted-raw-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return filename;
}

// ---------------------------------------------------------------------------
// Storage Location Deletion Safety Evaluator (Requirement #3 & Choice 3)
// ---------------------------------------------------------------------------

export interface LocationDeletionEvaluation {
  canDelete: boolean;
  affectedSpools: SpoolRecord[];
  activeAffectedCount: number;
  finishedAffectedCount: number;
  validDestinations: StorageLocationConfig[];
  affectedP3CTools: P3CToolId[];
  blockingReason: string | null;
}

export function getSpoolsReferencingLocation(
  spools: readonly SpoolRecord[],
  locationName: string
): SpoolRecord[] {
  const trimmed = locationName.trim();
  const prefix = `${trimmed} - Slot `;
  return spools.filter(
    (s) => s.location === trimmed || s.location.startsWith(prefix)
  );
}

export function evaluateLocationDeletion(params: {
  targetLocation: StorageLocationConfig;
  locations: readonly StorageLocationConfig[];
  spools: readonly SpoolRecord[];
  p3cSlotMap: P3CSlotMapState;
  proposedFallbackLocationName?: string;
}): LocationDeletionEvaluation {
  const { targetLocation, locations, spools, p3cSlotMap, proposedFallbackLocationName } = params;

  const affectedSpools = getSpoolsReferencingLocation(spools, targetLocation.name);
  const activeAffectedCount = affectedSpools.filter(
    (s) => s.status !== 2 && s.remainingWeightG > 0 && s.location.trim().toLowerCase() !== 'finished'
  ).length;
  const finishedAffectedCount = affectedSpools.length - activeAffectedCount;

  // Remaining locations excluding the target location (by ID and by name)
  const targetLower = targetLocation.name.trim().toLowerCase();
  const remainingLocations = locations.filter(
    (l) => l.id !== targetLocation.id && l.name.trim().toLowerCase() !== targetLower
  );

  // Only room storage shelves are safe bulk relocation destinations (never dump spools onto a multi-slot hardware base name)
  const validDestinations = remainingLocations.filter((l) => l.category === 'shelf');

  // Identify any Bambu H3C tool slots whose loaded spool belongs to this deleted location
  const affectedSpoolIds = new Set(affectedSpools.map((s) => s.id));
  const affectedP3CTools: P3CToolId[] = [];
  for (const toolId of P3C_TOOL_IDS) {
    const loadedId = p3cSlotMap.slots[toolId];
    if (loadedId && affectedSpoolIds.has(loadedId)) {
      affectedP3CTools.push(toolId);
    }
  }

  let blockingReason: string | null = null;
  if (affectedSpools.length > 0 && validDestinations.length === 0) {
    blockingReason = `Cannot delete "${targetLocation.name}" because ${affectedSpools.length} spool(s) are assigned here and no other room storage shelf remains to safely relocate them. Add another shelf first.`;
  } else if (
    affectedSpools.length > 0 &&
    proposedFallbackLocationName !== undefined &&
    !validDestinations.some((d) => d.name === proposedFallbackLocationName)
  ) {
    blockingReason = `Selected destination "${proposedFallbackLocationName || '(none)'}" is not a valid remaining storage shelf.`;
  }

  return {
    canDelete: blockingReason === null,
    affectedSpools,
    activeAffectedCount,
    finishedAffectedCount,
    validDestinations,
    affectedP3CTools,
    blockingReason,
  };
}

// ---------------------------------------------------------------------------
// Pre-Commit Revalidation Engine (Amendment #4)
// ---------------------------------------------------------------------------

export interface SpoolSnapshotRecord {
  id: string;
  spoolCode: string;
  remainingWeightG: number;
  location: string;
  status: number;
  updatedAt: string;
  loadedP3CTool: P3CToolId | null;
}

export type ConfirmationRevalidationSnapshot =
  | {
      kind: 'delete_spool';
      capturedRevision: number;
      spool: SpoolSnapshotRecord;
    }
  | {
      kind: 'finish_spool';
      capturedRevision: number;
      spool: SpoolSnapshotRecord;
    }
  | {
      kind: 'delete_location';
      capturedRevision: number;
      locationId: string;
      locationName: string;
      fallbackLocationName: string;
      affectedSpools: Array<{ id: string; spoolCode: string; location: string; loadedP3CTool: P3CToolId | null }>;
    }
  | {
      kind: 'clear_usage_log';
      capturedRevision: number;
      entryCount: number;
      latestEntryId: string | null;
    }
  | {
      kind: 'reset_cost_overrides';
      capturedRevision: number;
      overrideCount: number;
      overrideFingerprint: string;
    }
  | {
      kind: 'bulk_pricing_overwrite';
      capturedRevision: number;
      affectedRuleKeys: string[];
      existingRulesFingerprint: string;
    }
  | {
      kind: 'replace_inventory';
      capturedRevision: number;
      existingSpoolCount: number;
      inventoryFingerprint: string;
    }
  | {
      kind: 'archive_clear';
      capturedRevision: number;
      exportedSpools: SpoolSnapshotRecord[];
    };

export interface LiveRevalidationContext {
  currentRevision: number;
  spools: readonly SpoolRecord[];
  locations: readonly StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  usageLog: readonly UsageLogEntry[];
  costConfig: CostConfigState;
}

export interface RevalidationResult {
  valid: boolean;
  changes: string[];
  /** For archive_clear: exact subset of exported spools still unchanged & eligible for removal. */
  eligibleUnchangedSpools?: SpoolRecord[];
}

export function normalizeTimestampString(val: SpoolRecord['updatedAt']): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && 'seconds' in val) {
    return `${val.seconds}.${val.nanoseconds}`;
  }
  return String(val);
}

export function captureSpoolSnapshot(
  spool: SpoolRecord,
  p3cSlotMap: P3CSlotMapState
): SpoolSnapshotRecord {
  return {
    id: spool.id,
    spoolCode: spool.spoolCode,
    remainingWeightG: spool.remainingWeightG,
    location: spool.location,
    status: spool.status,
    updatedAt: normalizeTimestampString(spool.updatedAt),
    loadedP3CTool: getLoadedP3CToolForSpool(p3cSlotMap.slots, spool.id),
  };
}

export function computeInventorySnapshotFingerprint(spools: readonly SpoolRecord[]): string {
  const canonical = [...spools]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (s) =>
        `${s.id}|${s.spoolCode}|${s.remainingWeightG}|${s.status}|${s.location}|${normalizeTimestampString(s.updatedAt)}`
    )
    .join('\n');
  return computeBackupChecksum(canonical);
}

export function isSpoolEligibleForArchiveRemoval(spool: SpoolRecord): boolean {
  return (
    spool.status === 2 ||
    spool.remainingWeightG <= 0 ||
    spool.location.trim().toLowerCase() === 'finished'
  );
}

export function revalidateConfirmedOperation(
  snapshot: ConfirmationRevalidationSnapshot,
  live: LiveRevalidationContext
): RevalidationResult {
  const changes: string[] = [];

  if (snapshot.capturedRevision !== live.currentRevision) {
    changes.push(
      `Dataset revision changed since confirmation opened (was rev ${snapshot.capturedRevision}, now rev ${live.currentRevision}).`
    );
  }

  switch (snapshot.kind) {
    case 'delete_spool':
    case 'finish_spool': {
      const liveSpool = live.spools.find((s) => s.id === snapshot.spool.id);
      if (!liveSpool) {
        changes.push(`Spool #${snapshot.spool.spoolCode} no longer exists in inventory.`);
      } else {
        if (liveSpool.spoolCode !== snapshot.spool.spoolCode) {
          changes.push(
            `Spool code changed from #${snapshot.spool.spoolCode} to #${liveSpool.spoolCode}.`
          );
        }
        if (liveSpool.remainingWeightG !== snapshot.spool.remainingWeightG) {
          changes.push(
            `Remaining weight changed from ${snapshot.spool.remainingWeightG}g to ${liveSpool.remainingWeightG}g.`
          );
        }
        if (liveSpool.location !== snapshot.spool.location) {
          changes.push(
            `Storage location changed from "${snapshot.spool.location}" to "${liveSpool.location}".`
          );
        }
        if (liveSpool.status !== snapshot.spool.status) {
          changes.push(
            `Status changed from ${snapshot.spool.status} to ${liveSpool.status}.`
          );
        }
        const liveTool = getLoadedP3CToolForSpool(live.p3cSlotMap.slots, liveSpool.id);
        if (liveTool !== snapshot.spool.loadedP3CTool) {
          changes.push(
            `Active hardware tool assignment changed from ${snapshot.spool.loadedP3CTool || 'None'} to ${liveTool || 'None'}.`
          );
        }
      }
      return { valid: changes.length === 0, changes };
    }

    case 'delete_location': {
      const isImported = snapshot.locationId.startsWith('imported-');
      if (!isImported) {
        const liveLoc = live.locations.find((l) => l.id === snapshot.locationId);
        if (!liveLoc) {
          changes.push(`Location "${snapshot.locationName}" no longer exists.`);
        } else if (liveLoc.name !== snapshot.locationName) {
          changes.push(
            `Location was renamed from "${snapshot.locationName}" to "${liveLoc.name}".`
          );
        }
      }

      const liveAffected = getSpoolsReferencingLocation(live.spools, snapshot.locationName);
      if (liveAffected.length !== snapshot.affectedSpools.length) {
        changes.push(
          `Affected spool count changed from ${snapshot.affectedSpools.length} to ${liveAffected.length}.`
        );
      } else {
        const expectedMap = new Map(snapshot.affectedSpools.map((s) => [s.id, s]));
        for (const s of liveAffected) {
          const prev = expectedMap.get(s.id);
          const liveTool = getLoadedP3CToolForSpool(live.p3cSlotMap.slots, s.id);
          if (!prev || prev.location !== s.location || prev.loadedP3CTool !== liveTool) {
            changes.push(`Spool #${s.spoolCode} assignment changed since confirmation opened.`);
          }
        }
      }

      if (liveAffected.length > 0) {
        const destExists = live.locations.some(
          (l) =>
            l.id !== snapshot.locationId &&
            l.category === 'shelf' &&
            l.name === snapshot.fallbackLocationName
        );
        if (!destExists) {
          changes.push(
            `Selected destination shelf "${snapshot.fallbackLocationName}" is no longer available.`
          );
        }
      }

      return { valid: changes.length === 0, changes };
    }

    case 'clear_usage_log': {
      const liveLatestId = live.usageLog[0]?.id ?? null;
      if (live.usageLog.length !== snapshot.entryCount || liveLatestId !== snapshot.latestEntryId) {
        changes.push(
          `Activity log changed since confirmation opened (was ${snapshot.entryCount} entries, now ${live.usageLog.length}).`
        );
      }
      return { valid: changes.length === 0, changes };
    }

    case 'reset_cost_overrides': {
      const entries = Object.entries(live.costConfig.spoolPriceOverrides).sort(([a], [b]) =>
        a.localeCompare(b)
      );
      const liveFp = computeBackupChecksum(JSON.stringify(entries));
      if (entries.length !== snapshot.overrideCount || liveFp !== snapshot.overrideFingerprint) {
        changes.push(
          `Custom spool price overrides changed since confirmation opened (was ${snapshot.overrideCount}, now ${entries.length}).`
        );
      }
      return { valid: changes.length === 0, changes };
    }

    case 'bulk_pricing_overwrite': {
      const liveSubset = snapshot.affectedRuleKeys
        .slice()
        .sort()
        .map((k) => [k, live.costConfig.brandMaterialDefaults[k] ?? null]);
      const liveFp = computeBackupChecksum(JSON.stringify(liveSubset));
      if (liveFp !== snapshot.existingRulesFingerprint) {
        changes.push('One or more Brand + Material default prices changed since confirmation opened.');
      }
      return { valid: changes.length === 0, changes };
    }

    case 'replace_inventory': {
      const liveFp = computeInventorySnapshotFingerprint(live.spools);
      if (
        live.spools.length !== snapshot.existingSpoolCount ||
        liveFp !== snapshot.inventoryFingerprint
      ) {
        changes.push(
          `Inventory changed since confirmation opened (was ${snapshot.existingSpoolCount} spools, now ${live.spools.length}).`
        );
      }
      return { valid: changes.length === 0, changes };
    }

    case 'archive_clear': {
      const eligibleUnchangedSpools: SpoolRecord[] = [];
      for (const expected of snapshot.exportedSpools) {
        const liveSpool = live.spools.find((s) => s.id === expected.id);
        if (!liveSpool) {
          changes.push(`Exported spool #${expected.spoolCode} was already removed.`);
          continue;
        }
        if (!isSpoolEligibleForArchiveRemoval(liveSpool)) {
          changes.push(
            `Exported spool #${expected.spoolCode} is no longer finished (${liveSpool.remainingWeightG}g, ${liveSpool.location}) and is ineligible for archive removal.`
          );
          continue;
        }
        const liveUpdated = normalizeTimestampString(liveSpool.updatedAt);
        const liveTool = getLoadedP3CToolForSpool(live.p3cSlotMap.slots, liveSpool.id);
        if (
          liveSpool.spoolCode !== expected.spoolCode ||
          liveSpool.remainingWeightG !== expected.remainingWeightG ||
          liveSpool.status !== expected.status ||
          liveSpool.location !== expected.location ||
          liveUpdated !== expected.updatedAt ||
          liveTool !== expected.loadedP3CTool
        ) {
          changes.push(
            `Exported spool #${expected.spoolCode} was modified after export.`
          );
          continue;
        }
        eligibleUnchangedSpools.push(liveSpool);
      }

      return {
        valid: changes.length === 0 && eligibleUnchangedSpools.length === snapshot.exportedSpools.length,
        changes,
        eligibleUnchangedSpools,
      };
    }
  }
}

export function getAllLocalStorageDependencyKeys(): readonly string[] {
  return [...ALL_LOCAL_RESTORE_KEY_LIST, INSTALL_STATE_STORAGE_KEY];
}
