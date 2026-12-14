import {
  CostConfigState,
  P3CSlotMapState,
  P3CToolId,
  RestoreExecutionStatus,
  RestoreJournal,
  SpoolCounterSettings,
  SpoolRecord,
  SpoolVaultBackupV1,
  SPOOLVAULT_APP_VERSION,
  SPOOLVAULT_BACKUP_FORMAT_V1,
  StorageLocationConfig,
  UsageLogEntry,
  WorkstationProfile,
} from '../types';
import {
  getHighestSpoolNumber,
  P3C_TOOL_IDS,
  resolvePreservedWorkstationAttribution,
  sanitizeSpoolInput,
} from './filamentLogic';
import {
  computeBackupChecksum,
  indexedDbSafetyBackupStore,
  SafetyBackupStore,
} from './indexedDbBackup';
import {
  mergeUsageLogs,
  RESTORE_JOURNAL_STORAGE_KEY,
} from './backupRestore';

/**
 * Safety lock flag: Cloud restoration engine is fully implemented and tested against
 * rules-enforcing in-memory integration tests, but cannot be tested against the live
 * Firebase Emulator Suite in this container (JVM unavailable). Keep locked in UI until
 * Firebase Emulator Suite verification is completed.
 */
export const CLOUD_RESTORE_EMULATOR_VERIFIED = false;

export const CLOUD_SAFETY_LOCK_MESSAGE =
  'Cloud restoration, reversion, cleanup, and recovery mutations are locked pending Firebase Emulator Suite verification against production Firestore security rules. Pending recovery journals and existing cloud data have been left untouched.';

export const SYSTEM_DATASET_REGISTRY_NAME = '__SPOOLVAULT_DATASET_REGISTRY__';
export const DATASET_REGISTRY_COLLECTION = 'datasetRegistries' as const;
export const SPOOL_CODE_LOCKS_COLLECTION = 'spoolCodeLocks' as const;
export const MAX_FIRESTORE_BATCH_OPS = 400; // Strictly below Firestore's 500-op hard limit

export const LOCAL_RESTORE_KEYS = {
  spools: 'spoolvault_local_spools_v3',
  locations: 'spoolvault_locations_v1',
  usageLog: 'spoolvault_usage_log_v1',
  spoolCounter: 'spoolvault_spool_counter_v1',
  p3cSlotMap: 'spoolvault_p3c_slot_map_v1',
  costConfig: 'spoolvault_cost_config_v1',
} as const;

export const ALL_LOCAL_RESTORE_KEY_LIST: readonly string[] = [
  LOCAL_RESTORE_KEYS.spools,
  LOCAL_RESTORE_KEYS.locations,
  LOCAL_RESTORE_KEYS.usageLog,
  LOCAL_RESTORE_KEYS.spoolCounter,
  LOCAL_RESTORE_KEYS.p3cSlotMap,
  LOCAL_RESTORE_KEYS.costConfig,
];

export type PreviousDatasetRetentionState = 'retained' | 'cleaning' | 'cleaned' | 'none';

export interface DatasetRegistryState {
  activeSessionId: string;
  previousSessionId: string;
  previousState?: PreviousDatasetRetentionState;
  previousSpoolCount?: number;
  previousLocationCount?: number;
  /** Currently authorized staging session ID (`''` when no staging is active). */
  stagingSessionId?: string;
  activatedAt: string;
  status: 'active' | 'reverted';
  /** Monotonically increasing revision bumped transactionally on every cloud inventory mutation. */
  revision?: number;
}

export interface SpoolCodeLockState {
  userId: string;
  sessionId: string;
  spoolCodeNormalized: string;
  spoolId: string;
  active: boolean;
}

export interface FirestoreWriteOp {
  type: 'set' | 'delete';
  collection:
    | 'spools'
    | 'locations'
    | 'p3cSlotMaps'
    | 'spoolCounters'
    | 'datasetRegistries'
    | 'spoolCodeLocks';
  id: string;
  data?: Record<string, unknown>;
}

export interface DatasetRegistryTransactionParams {
  userId: string;
  expectedActiveSessionId?: string;
  expectedRevision?: number;
  buildNextState: (liveReg: DatasetRegistryState | null) => DatasetRegistryState;
  extraOps?: FirestoreWriteOp[];
  label?: string;
}

export interface DatasetActivationTransactionParams {
  userId: string;
  expectedRevision: number;
  expectedActiveSessionId: string;
  expectedStateFingerprint: string;
  baselineSnapshot?: CloudDatasetStateSnapshot;
  activationOps: FirestoreWriteOp[];
  label?: string;
}

export type DatasetActivationTransactionResult =
  | { committed: true; newRevision: number }
  | {
      committed: false;
      reason: 'concurrent_modification';
      details: string;
      conflictCodes: string[];
      liveRevision: number;
    };

export interface FirestoreRestorationBackend {
  /**
   * Explicitly distinguishes live production Firebase Firestore backends (`'production'`)
   * from isolated test/emulator backends (`'isolated_test'`). When CLOUD_RESTORE_EMULATOR_VERIFIED
   * is false, ALL production cloud restoration, reversion, cleanup, and recovery mutations are
   * hard-blocked at the engine boundary.
   */
  readonly backendKind?: 'production' | 'isolated_test';
  listUserSpools(userId: string): Promise<SpoolRecord[]>;
  listUserLocations(userId: string): Promise<StorageLocationConfig[]>;
  getDatasetRegistry(userId: string): Promise<DatasetRegistryState | null>;
  getP3CSlotMap(userId: string): Promise<P3CSlotMapState | null>;
  getSpoolCounter(userId: string): Promise<SpoolCounterSettings | null>;
  commitBatch(ops: FirestoreWriteOp[], label?: string): Promise<void>;
  /**
   * Atomically verifies live dataset revision, activeSessionId, and dataset state inside a
   * Firestore transaction before committing activationOps. Aborts with zero writes if any
   * concurrent workstation mutation occurred between preview/staging and activation.
   */
  runDatasetActivationTransaction?(
    params: DatasetActivationTransactionParams
  ): Promise<DatasetActivationTransactionResult>;
  /**
   * Atomically applies normal inventory mutations (spools, locations, slot map, counter)
   * together with a monotonic bump to datasetRegistry.revision in a single transaction,
   * verifying expectedActiveSessionId and spool-code uniqueness on every attempt including retries.
   */
  commitRevisionedMutation?(params: {
    userId: string;
    ops: FirestoreWriteOp[];
    expectedActiveSessionId?: string;
    label?: string;
  }): Promise<{ newRevision: number }>;
  /**
   * Atomically reads the live datasetRegistries/{userId} document inside a Firestore transaction,
   * validates active session & revision expectations, preserves createdAt, advances revision monotonically,
   * and commits any accompanying extraOps (such as counter/slot-map updates during reversion).
   */
  updateDatasetRegistryTransaction?(
    params: DatasetRegistryTransactionParams
  ): Promise<{ newRevision: number; registry: DatasetRegistryState }>;
  serverTimestamp(): unknown;
}

export function isCloudBackendBlockedBySafetyLock(
  backend: Pick<FirestoreRestorationBackend, 'backendKind'> | null | undefined
): boolean {
  if (CLOUD_RESTORE_EMULATOR_VERIFIED) return false;
  return backend?.backendKind === 'production';
}

export interface CloudDatasetStateSnapshot {
  activeSessionId: string;
  revision: number;
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState | null;
  spoolCounter: SpoolCounterSettings | null;
}

export type AuthoritativeRegistryReadResult =
  | { ok: true; exists: true; registry: DatasetRegistryState }
  | { ok: true; exists: false; registry: null }
  | { ok: false; error: string };

export interface RestorationResult {
  success: boolean;
  status: RestoreExecutionStatus;
  target: 'local' | 'cloud';
  sessionId: string;
  spoolCount: number;
  locationCount: number;
  highestSpoolNumber: number;
  preservedNewerLiveSpools: number;
  safetyCheckpointId: string;
  safetyHash: string;
  rollbackVerified?: boolean;
  unrestoredKeys?: string[];
  concurrentConflictCodes?: string[];
  requiresFreshPreviewAndCheckpoint?: boolean;
  activationStatusUnknown?: boolean;
  blockedBySafetyLock?: boolean;
  datasetRevision?: number;
  journalPersisted?: boolean;
  journalUpdateFailed?: boolean;
  error?: string;
}

export interface RevertCloudDatasetOptions {
  safetyCheckpointId?: string;
  safetyHash?: string;
  safetyStore?: SafetyBackupStore;
  previousP3CMap?: P3CSlotMapState;
  expectedPreviousSpoolIds?: string[];
  expectedPreviousLocationIds?: string[];
  currentDevice?: WorkstationProfile;
}

export interface RevertCloudDatasetResult {
  reverted: boolean;
  activeSessionId: string;
  restoredSpoolCount: number;
  restoredLocationCount: number;
  highestSpoolNumber: number;
  restoredFromCheckpoint: boolean;
  activationStatusUnknown?: boolean;
  blockedBySafetyLock?: boolean;
  error?: string;
}

export interface CrashRecoveryResult {
  hadPendingJournal: boolean;
  recovered: boolean;
  journalCleared: boolean;
  action:
    | 'none'
    | 'verified_clean_rollback'
    | 'restored_from_safety_checkpoint'
    | 'verified_completed_local'
    | 'cleaned_orphaned_staging'
    | 'completed_interrupted_finalization'
    | 'reverted_incomplete_activation'
    | 'activation_status_unknown'
    | 'blocked_cloud_safety_lock'
    | 'waiting_for_auth'
    | 'manual_intervention_required';
  message: string;
  safetyCheckpointId?: string;
  cleanedDocsCount?: number;
  preservedConcurrentAdditionsCount?: number;
  missingExpectedIds?: string[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Dataset Registry & Isolated Staging Helpers
// ---------------------------------------------------------------------------

export function sanitizeUidPrefix(uid: string): string {
  return (uid || 'user').slice(0, 12).replace(/[^a-zA-Z0-9_-]/g, '') || 'user';
}

export function getDatasetRegistryDocId(uid: string): string {
  return `sys_dataset_reg_${sanitizeUidPrefix(uid)}`;
}

export function makeCloudSessionId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `s${ts}${rand}`.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
}

export function makeStagedSpoolId(sessionId: string, index1Based: number): string {
  return `rs_${sessionId}_${String(index1Based).padStart(4, '0')}`;
}

export function makeStagedLocationId(sessionId: string, index1Based: number): string {
  return `rl_${sessionId}_${String(index1Based).padStart(4, '0')}`;
}

export function makeActiveSpoolDocId(
  activeSessionId: string | null | undefined,
  fallbackSuffix: string
): string {
  const safeSuffix = fallbackSuffix.replace(/[^a-zA-Z0-9_-]/g, '');
  if (activeSessionId && activeSessionId.trim().length > 0) {
    return `rs_${activeSessionId.trim()}_n_${safeSuffix}`.slice(0, 128);
  }
  return `spool_${safeSuffix}`.slice(0, 128);
}

export function makeActiveLocationDocId(
  activeSessionId: string | null | undefined,
  uidPrefix: string,
  suffix: string
): string {
  const safeSuffix = suffix.replace(/[^a-zA-Z0-9_-]/g, '');
  if (activeSessionId && activeSessionId.trim().length > 0) {
    return `rl_${activeSessionId.trim()}_n_${safeSuffix}`.slice(0, 128);
  }
  return `loc_${uidPrefix}_${safeSuffix}`.slice(0, 128);
}

function decodeRetentionState(val: unknown): PreviousDatasetRetentionState | undefined {
  if (val === 'r' || val === 'retained') return 'retained';
  if (val === 'g' || val === 'cleaning') return 'cleaning';
  if (val === 'c' || val === 'cleaned') return 'cleaned';
  if (val === 'n' || val === 'none') return 'none';
  return undefined;
}

function encodeRetentionState(val: PreviousDatasetRetentionState | undefined): 'r' | 'g' | 'c' | 'n' {
  if (val === 'retained') return 'r';
  if (val === 'cleaning') return 'g';
  if (val === 'cleaned') return 'c';
  return 'n';
}

// ---------------------------------------------------------------------------
// Spool-Code Uniqueness Lock & Active-Session Ownership Helpers (Audit v8)
// ---------------------------------------------------------------------------

export function normalizeSpoolCodeKey(spoolCode: string): string {
  return String(spoolCode || '').trim().toUpperCase();
}

function encodeSpoolCodeLockSegment(normalizedCode: string): string {
  let out = '';
  for (let i = 0; i < normalizedCode.length; i++) {
    const ch = normalizedCode[i];
    if (/^[A-Z0-9-]$/.test(ch)) {
      out += ch;
    } else {
      out += `_${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}_`;
    }
  }
  return out || 'EMPTY';
}

export function makeSpoolCodeLockId(
  userId: string,
  sessionId: string | null | undefined,
  spoolCode: string
): string {
  const normalized = normalizeSpoolCodeKey(spoolCode);
  if (!normalized || normalized.length > 32) {
    throw new Error(`Invalid spoolCode for lock generation: "${spoolCode}".`);
  }
  const cleanUid = String(userId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    throw new Error(`Invalid userId for spool-code lock: "${userId}".`);
  }
  const sessionSegment = (sessionId || '').trim() || 'legacy';
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(sessionSegment)) {
    throw new Error(`Invalid sessionId for spool-code lock: "${String(sessionId)}".`);
  }
  const codeSegment = encodeSpoolCodeLockSegment(normalized);
  const lockId = `${cleanUid}__${sessionSegment}__${codeSegment}`;
  if (lockId.length > 128 || !/^[a-zA-Z0-9_-]{1,128}$/.test(lockId)) {
    throw new Error(`Spool-code lock ID invalid or exceeds 128 characters: "${lockId}".`);
  }
  return lockId;
}

export function doesDocIdBelongToActiveSession(
  collection: FirestoreWriteOp['collection'],
  docId: string,
  activeSessionId: string | null | undefined
): boolean {
  const active = (activeSessionId || '').trim();
  if (collection === 'spools') {
    return active === '' ? !docId.startsWith('rs_') : docId.startsWith(`rs_${active}_`);
  }
  if (collection === 'locations') {
    if (docId.startsWith('sys_dataset_reg_')) return false;
    return active === '' ? !docId.startsWith('rl_') : docId.startsWith(`rl_${active}_`);
  }
  if (collection === 'spoolCodeLocks') {
    const expectedMid = active === '' ? '__legacy__' : `__${active}__`;
    return docId.includes(expectedMid);
  }
  return true;
}

export function findDuplicateSpoolCodesInList(
  spools: Array<{ id?: string; spoolCode: string }>
): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const s of spools) {
    const norm = normalizeSpoolCodeKey(s.spoolCode);
    if (!norm) continue;
    if (seen.has(norm)) {
      duplicates.add(norm);
    } else {
      seen.add(norm);
    }
  }
  return Array.from(duplicates);
}

export const SPOOL_CODE_LOCK_REQUIRED_KEYS = [
  'userId',
  'sessionId',
  'spoolCodeNormalized',
  'spoolId',
  'active',
  'createdAt',
  'updatedAt',
] as const;

export function buildSpoolCodeLockFirestorePayload(
  params: SpoolCodeLockState,
  timestamps: { createdAt: unknown; updatedAt: unknown }
): Record<string, unknown> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(params.userId)) {
    throw new Error(`Invalid userId in spoolCodeLock: "${params.userId}".`);
  }
  if (!/^$|^[a-zA-Z0-9_-]{1,32}$/.test(params.sessionId)) {
    throw new Error(`Invalid sessionId in spoolCodeLock: "${params.sessionId}".`);
  }
  const normalizedCode = normalizeSpoolCodeKey(params.spoolCodeNormalized);
  if (!normalizedCode || normalizedCode.length > 32) {
    throw new Error(`Invalid spoolCodeNormalized in spoolCodeLock: "${params.spoolCodeNormalized}".`);
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(params.spoolId)) {
    throw new Error(`Invalid spoolId in spoolCodeLock: "${params.spoolId}".`);
  }
  return {
    userId: params.userId,
    sessionId: params.sessionId,
    spoolCodeNormalized: normalizedCode,
    spoolId: params.spoolId,
    active: Boolean(params.active),
    createdAt: timestamps.createdAt,
    updatedAt: timestamps.updatedAt,
  };
}

export function parseAndValidateSpoolCodeLockDoc(
  data: unknown,
  expectedUserId: string
): SpoolCodeLockState & { createdAt: unknown; updatedAt: unknown } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Malformed spoolCodeLock document: payload is not an object.');
  }
  const record = data as Record<string, unknown>;
  const requiredSet = new Set<string>(SPOOL_CODE_LOCK_REQUIRED_KEYS);
  for (const k of SPOOL_CODE_LOCK_REQUIRED_KEYS) {
    if (!(k in record)) {
      throw new Error(`Malformed spoolCodeLock document: missing field "${k}".`);
    }
  }
  for (const k of Object.keys(record)) {
    if (!requiredSet.has(k)) {
      throw new Error(`Malformed spoolCodeLock document: unexpected field "${k}".`);
    }
  }
  if (typeof record.userId !== 'string' || record.userId !== expectedUserId) {
    throw new Error(`spoolCodeLock userId mismatch: expected "${expectedUserId}".`);
  }
  if (typeof record.sessionId !== 'string' || !/^$|^[a-zA-Z0-9_-]{1,32}$/.test(record.sessionId)) {
    throw new Error(`Invalid spoolCodeLock sessionId: "${String(record.sessionId)}".`);
  }
  if (
    typeof record.spoolCodeNormalized !== 'string' ||
    record.spoolCodeNormalized.length < 1 ||
    record.spoolCodeNormalized.length > 32
  ) {
    throw new Error(`Invalid spoolCodeLock spoolCodeNormalized: "${String(record.spoolCodeNormalized)}".`);
  }
  if (typeof record.spoolId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(record.spoolId)) {
    throw new Error(`Invalid spoolCodeLock spoolId: "${String(record.spoolId)}".`);
  }
  if (typeof record.active !== 'boolean') {
    throw new Error(`Invalid spoolCodeLock active flag: "${String(record.active)}".`);
  }
  return {
    userId: record.userId,
    sessionId: record.sessionId,
    spoolCodeNormalized: record.spoolCodeNormalized,
    spoolId: record.spoolId,
    active: record.active,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function parseDatasetRegistrySubtitle(subtitle: string): DatasetRegistryState | null {
  try {
    const parsed = JSON.parse(subtitle);
    if (!parsed || typeof parsed !== 'object') return null;

    // Compact format (v2/v3)
    if (typeof parsed.a === 'string') {
      const revRaw = typeof parsed.r === 'number' ? parsed.r : typeof parsed.revision === 'number' ? parsed.revision : 0;
      return {
        activeSessionId: parsed.a,
        previousSessionId: typeof parsed.p === 'string' ? parsed.p : '',
        previousState: decodeRetentionState(parsed.ps),
        previousSpoolCount: typeof parsed.pc === 'number' ? parsed.pc : undefined,
        previousLocationCount: typeof parsed.pl === 'number' ? parsed.pl : undefined,
        activatedAt: typeof parsed.t === 'string' ? parsed.t : '',
        status: parsed.s === 'reverted' ? 'reverted' : 'active',
        revision: Number.isFinite(revRaw) && revRaw >= 0 ? Math.floor(revRaw) : 0,
      };
    }

    // Legacy verbose format (v1)
    if (typeof parsed.activeSessionId === 'string') {
      const revRaw = typeof parsed.revision === 'number' ? parsed.revision : 0;
      return {
        activeSessionId: parsed.activeSessionId,
        previousSessionId: typeof parsed.previousSessionId === 'string' ? parsed.previousSessionId : '',
        previousState: decodeRetentionState(parsed.previousState),
        previousSpoolCount: typeof parsed.previousSpoolCount === 'number' ? parsed.previousSpoolCount : undefined,
        previousLocationCount: typeof parsed.previousLocationCount === 'number' ? parsed.previousLocationCount : undefined,
        activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : '',
        status: parsed.status === 'reverted' ? 'reverted' : 'active',
        revision: Number.isFinite(revRaw) && revRaw >= 0 ? Math.floor(revRaw) : 0,
      };
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

export function formatDatasetRegistrySubtitle(state: DatasetRegistryState): string {
  const payload: Record<string, unknown> = {
    a: state.activeSessionId.slice(0, 20),
    p: state.previousSessionId.slice(0, 20),
    ps: encodeRetentionState(state.previousState),
    t: state.activatedAt.slice(0, 19),
    s: state.status,
  };
  if (typeof state.previousSpoolCount === 'number' && Number.isFinite(state.previousSpoolCount)) {
    payload.pc = Math.max(0, Math.floor(state.previousSpoolCount));
  }
  if (typeof state.previousLocationCount === 'number' && Number.isFinite(state.previousLocationCount)) {
    payload.pl = Math.max(0, Math.floor(state.previousLocationCount));
  }
  if (typeof state.revision === 'number' && Number.isFinite(state.revision) && state.revision >= 0) {
    payload.r = Math.floor(state.revision);
  }
  const serialized = JSON.stringify(payload);
  if (serialized.length > 160) {
    throw new Error(`Dataset registry subtitle exceeded 160 chars (${serialized.length}).`);
  }
  return serialized;
}

export function isDatasetRegistryLocationDoc(
  loc: Pick<StorageLocationConfig, 'id' | 'name'>,
  registryDocId?: string
): boolean {
  if (registryDocId && loc.id === registryDocId) return true;
  return loc.name === SYSTEM_DATASET_REGISTRY_NAME || loc.id.startsWith('sys_dataset_reg_');
}

export function extractDatasetRegistryFromLocations(
  rawLocations: StorageLocationConfig[],
  registryDocId?: string
): DatasetRegistryState | null {
  const regDoc = rawLocations.find((l) => isDatasetRegistryLocationDoc(l, registryDocId));
  if (!regDoc) return null;
  return parseDatasetRegistrySubtitle(regDoc.subtitle);
}

const REGISTRY_SESSION_ID_REGEX = /^$|^[a-zA-Z0-9_-]{1,32}$/;
const REGISTRY_USER_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const DATASET_REGISTRY_REQUIRED_KEYS = [
  'userId',
  'activeSessionId',
  'previousSessionId',
  'previousState',
  'previousSpoolCount',
  'previousLocationCount',
  'stagingSessionId',
  'activatedAt',
  'status',
  'revision',
  'createdAt',
  'updatedAt',
] as const;

/**
 * Validates logical consistency of a DatasetRegistryState against the exact invariants
 * enforced by Firestore security rules on `/datasetRegistries/{registryId}`.
 */
export function validateDatasetRegistryState(
  state: DatasetRegistryState,
  options?: { allowZeroRevision?: boolean }
): { valid: true } | { valid: false; reason: string } {
  if (!state || typeof state !== 'object') {
    return { valid: false, reason: 'Dataset registry state is missing or not an object.' };
  }
  if (
    typeof state.activeSessionId !== 'string' ||
    !REGISTRY_SESSION_ID_REGEX.test(state.activeSessionId)
  ) {
    return { valid: false, reason: `Invalid activeSessionId "${String(state.activeSessionId)}".` };
  }
  if (
    typeof state.previousSessionId !== 'string' ||
    !REGISTRY_SESSION_ID_REGEX.test(state.previousSessionId)
  ) {
    return { valid: false, reason: `Invalid previousSessionId "${String(state.previousSessionId)}".` };
  }
  const stagingSessionId = state.stagingSessionId ?? '';
  if (
    typeof stagingSessionId !== 'string' ||
    !REGISTRY_SESSION_ID_REGEX.test(stagingSessionId)
  ) {
    return { valid: false, reason: `Invalid stagingSessionId "${String(state.stagingSessionId)}".` };
  }
  if (state.activeSessionId !== '' && state.activeSessionId === state.previousSessionId) {
    return {
      valid: false,
      reason: `Contradictory dataset registry: activeSessionId equals previousSessionId ("${state.activeSessionId}").`,
    };
  }
  if (stagingSessionId !== '' && stagingSessionId === state.activeSessionId) {
    return {
      valid: false,
      reason: `Contradictory dataset registry: stagingSessionId equals activeSessionId ("${stagingSessionId}").`,
    };
  }
  if (stagingSessionId !== '' && stagingSessionId === state.previousSessionId) {
    return {
      valid: false,
      reason: `Contradictory dataset registry: stagingSessionId equals previousSessionId ("${stagingSessionId}").`,
    };
  }

  const prevState = state.previousState;
  if (
    prevState !== 'none' &&
    prevState !== 'retained' &&
    prevState !== 'cleaning' &&
    prevState !== 'cleaned'
  ) {
    return { valid: false, reason: `Invalid previousState "${String(prevState)}".` };
  }

  const spoolCount = state.previousSpoolCount;
  const locCount = state.previousLocationCount;
  if (
    typeof spoolCount !== 'number' ||
    !Number.isInteger(spoolCount) ||
    spoolCount < 0 ||
    spoolCount > 100000
  ) {
    return { valid: false, reason: `Invalid previousSpoolCount (${String(spoolCount)}).` };
  }
  if (
    typeof locCount !== 'number' ||
    !Number.isInteger(locCount) ||
    locCount < 0 ||
    locCount > 1000
  ) {
    return { valid: false, reason: `Invalid previousLocationCount (${String(locCount)}).` };
  }

  if (prevState === 'none') {
    if (state.previousSessionId !== '' || spoolCount !== 0 || locCount !== 0) {
      return {
        valid: false,
        reason: `Contradictory previousState "none": requires empty previousSessionId and zero counts (got prev="${state.previousSessionId}", spools=${spoolCount}, locs=${locCount}).`,
      };
    }
  } else if (prevState === 'cleaning' || prevState === 'cleaned') {
    if (spoolCount !== 0 || locCount !== 0) {
      return {
        valid: false,
        reason: `Contradictory previousState "${prevState}": requires zero previous counts (got spools=${spoolCount}, locs=${locCount}).`,
      };
    }
    if (state.activeSessionId === '' && state.previousSessionId === '') {
      return {
        valid: false,
        reason: `Contradictory previousState "${prevState}": both activeSessionId and previousSessionId are empty.`,
      };
    }
  } else if (prevState === 'retained') {
    if (spoolCount <= 0 && locCount <= 0) {
      return {
        valid: false,
        reason: 'Contradictory previousState "retained": requires at least one retained spool or location.',
      };
    }
    if (state.activeSessionId === '' && state.previousSessionId === '') {
      return {
        valid: false,
        reason: 'Contradictory previousState "retained": both activeSessionId and previousSessionId are empty.',
      };
    }
  }

  if (
    typeof state.activatedAt !== 'string' ||
    state.activatedAt.trim().length === 0 ||
    state.activatedAt.length > 64
  ) {
    return { valid: false, reason: `Invalid activatedAt "${String(state.activatedAt)}".` };
  }
  if (state.status !== 'active' && state.status !== 'reverted') {
    return { valid: false, reason: `Invalid status "${String(state.status)}".` };
  }

  const minRevision = options?.allowZeroRevision ? 0 : 1;
  if (
    typeof state.revision !== 'number' ||
    !Number.isInteger(state.revision) ||
    state.revision < minRevision ||
    state.revision > 1000000000
  ) {
    return { valid: false, reason: `Invalid revision (${String(state.revision)}; min ${minRevision}).` };
  }

  return { valid: true };
}

/**
 * Strictly parses and validates a dedicated `/datasetRegistries/{userId}` document.
 * Throws an Error on missing/unexpected keys, cross-user mismatches, invalid types,
 * or logically contradictory registry fields so callers NEVER silently coerce a
 * corrupted registry into null/missing.
 */
export function parseAndValidateDatasetRegistryDoc(
  data: unknown,
  expectedUserId: string
): DatasetRegistryState {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Malformed dataset registry document: payload is not an object.');
  }
  const record = data as Record<string, unknown>;
  const keys = Object.keys(record);
  const requiredSet = new Set<string>(DATASET_REGISTRY_REQUIRED_KEYS);

  for (const reqKey of DATASET_REGISTRY_REQUIRED_KEYS) {
    if (!(reqKey in record)) {
      throw new Error(`Malformed dataset registry document: missing required field "${reqKey}".`);
    }
  }
  for (const key of keys) {
    if (!requiredSet.has(key)) {
      throw new Error(`Malformed dataset registry document: unexpected field "${key}".`);
    }
  }

  if (
    typeof record.userId !== 'string' ||
    !REGISTRY_USER_ID_REGEX.test(record.userId) ||
    record.userId !== expectedUserId
  ) {
    throw new Error(
      `Dataset registry userId mismatch: expected "${expectedUserId}", got "${String(record.userId)}".`
    );
  }
  if (record.createdAt === null || record.createdAt === undefined) {
    throw new Error('Malformed dataset registry document: missing createdAt timestamp.');
  }
  if (record.updatedAt === null || record.updatedAt === undefined) {
    throw new Error('Malformed dataset registry document: missing updatedAt timestamp.');
  }

  const state: DatasetRegistryState = {
    activeSessionId: record.activeSessionId as string,
    previousSessionId: record.previousSessionId as string,
    previousState: record.previousState as PreviousDatasetRetentionState,
    previousSpoolCount: record.previousSpoolCount as number,
    previousLocationCount: record.previousLocationCount as number,
    stagingSessionId: record.stagingSessionId as string,
    activatedAt: record.activatedAt as string,
    status: record.status as 'active' | 'reverted',
    revision: record.revision as number,
  };

  const check = validateDatasetRegistryState(state);
  if (!check.valid) {
    throw new Error(`Invalid dataset registry document: ${check.reason}`);
  }

  return state;
}

/**
 * Strictly validates and normalises a legacy location-based registry document
 * (`locations/sys_dataset_reg_<uidPrefix>`) for non-destructive read or migration
 * into `/datasetRegistries/{userId}`.
 *
 * Preserves activeSessionId, previousSessionId, status, activatedAt, and existing
 * revision without resetting revision to 0. Throws on malformed JSON, userId mismatch,
 * or logically contradictory legacy state so existing inventory is never overwritten.
 */
export function normalizeLegacyDatasetRegistryForMigration(
  legacyDoc: Record<string, unknown>,
  expectedUserId: string
): DatasetRegistryState {
  if (!legacyDoc || typeof legacyDoc !== 'object') {
    throw new Error('Malformed legacy dataset registry document.');
  }
  if (typeof legacyDoc.userId !== 'string' || legacyDoc.userId !== expectedUserId) {
    throw new Error(
      `Legacy dataset registry userId mismatch: expected "${expectedUserId}", got "${String(legacyDoc.userId)}".`
    );
  }
  if (typeof legacyDoc.subtitle !== 'string' || legacyDoc.subtitle.trim().length === 0) {
    throw new Error('Malformed legacy dataset registry document: empty subtitle payload.');
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(legacyDoc.subtitle);
  } catch {
    throw new Error('Malformed legacy dataset registry subtitle: invalid JSON.');
  }
  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error('Malformed legacy dataset registry subtitle: root is not an object.');
  }
  const obj = parsedRaw as Record<string, unknown>;
  const hasCompact = typeof obj.a === 'string';
  const hasVerbose = typeof obj.activeSessionId === 'string';
  if (!hasCompact && !hasVerbose) {
    throw new Error('Malformed legacy dataset registry subtitle: missing activeSessionId.');
  }

  const activeSessionId = hasCompact ? String(obj.a) : String(obj.activeSessionId);
  const previousSessionId = hasCompact
    ? typeof obj.p === 'string'
      ? obj.p
      : ''
    : typeof obj.previousSessionId === 'string'
      ? obj.previousSessionId
      : '';

  const rawRetention = hasCompact ? obj.ps : obj.previousState;
  const decodedRetention = decodeRetentionState(rawRetention);
  if (rawRetention !== undefined && decodedRetention === undefined) {
    throw new Error(`Malformed legacy dataset registry previousState "${String(rawRetention)}".`);
  }

  const rawSpoolCount = hasCompact ? obj.pc : obj.previousSpoolCount;
  const rawLocCount = hasCompact ? obj.pl : obj.previousLocationCount;
  if (
    rawSpoolCount !== undefined &&
    (typeof rawSpoolCount !== 'number' || !Number.isInteger(rawSpoolCount) || rawSpoolCount < 0)
  ) {
    throw new Error(`Malformed legacy dataset registry previousSpoolCount "${String(rawSpoolCount)}".`);
  }
  if (
    rawLocCount !== undefined &&
    (typeof rawLocCount !== 'number' || !Number.isInteger(rawLocCount) || rawLocCount < 0)
  ) {
    throw new Error(`Malformed legacy dataset registry previousLocationCount "${String(rawLocCount)}".`);
  }

  const rawStatus = hasCompact ? obj.s : obj.status;
  if (rawStatus !== undefined && rawStatus !== 'active' && rawStatus !== 'reverted') {
    throw new Error(`Malformed legacy dataset registry status "${String(rawStatus)}".`);
  }
  const status: 'active' | 'reverted' = rawStatus === 'reverted' ? 'reverted' : 'active';

  const rawActivatedAt = hasCompact ? obj.t : obj.activatedAt;
  const activatedAt =
    typeof rawActivatedAt === 'string' && rawActivatedAt.trim().length > 0
      ? rawActivatedAt.trim().slice(0, 64)
      : new Date().toISOString();

  const rawRevision = hasCompact
    ? obj.r !== undefined
      ? obj.r
      : obj.revision
    : obj.revision;
  if (
    rawRevision !== undefined &&
    (typeof rawRevision !== 'number' || !Number.isInteger(rawRevision) || rawRevision < 0)
  ) {
    throw new Error(`Malformed legacy dataset registry revision "${String(rawRevision)}".`);
  }
  const revision = typeof rawRevision === 'number' ? rawRevision : 0;

  let previousState: PreviousDatasetRetentionState = decodedRetention ?? 'none';
  let previousSpoolCount = typeof rawSpoolCount === 'number' ? rawSpoolCount : 0;
  let previousLocationCount = typeof rawLocCount === 'number' ? rawLocCount : 0;

  // Historical v4/v5 legacy registries recorded historical counts alongside `ps: 'c'` (cleaned).
  // Normalise cleaned counts to 0 when migrating to the strict dedicated schema without losing
  // activeSessionId, previousSessionId, status, or revision.
  if (previousState === 'cleaned') {
    previousSpoolCount = 0;
    previousLocationCount = 0;
  }

  const normalized: DatasetRegistryState = {
    activeSessionId,
    previousSessionId,
    previousState,
    previousSpoolCount,
    previousLocationCount,
    stagingSessionId: '',
    activatedAt,
    status,
    revision,
  };

  const check = validateDatasetRegistryState(normalized, { allowZeroRevision: true });
  if (!check.valid) {
    throw new Error(`Contradictory legacy dataset registry: ${check.reason}`);
  }

  return normalized;
}

/**
 * Builds a schema-strict 12-field Firestore payload for `/datasetRegistries/{userId}`
 * and validates all logical invariants before returning.
 */
export function buildDatasetRegistryFirestorePayload(
  userId: string,
  state: DatasetRegistryState,
  timestamps: { createdAt: unknown; updatedAt: unknown }
): Record<string, unknown> {
  if (!REGISTRY_USER_ID_REGEX.test(userId)) {
    throw new Error(`Invalid userId for dataset registry payload: "${userId}".`);
  }
  const normalized: DatasetRegistryState = {
    activeSessionId: state.activeSessionId,
    previousSessionId: state.previousSessionId,
    previousState: state.previousState ?? 'none',
    previousSpoolCount: state.previousSpoolCount ?? 0,
    previousLocationCount: state.previousLocationCount ?? 0,
    stagingSessionId: state.stagingSessionId ?? '',
    activatedAt: state.activatedAt || new Date().toISOString(),
    status: state.status,
    revision: state.revision ?? 1,
  };
  const check = validateDatasetRegistryState(normalized);
  if (!check.valid) {
    throw new Error(`Cannot build invalid dataset registry payload: ${check.reason}`);
  }
  return {
    userId,
    activeSessionId: normalized.activeSessionId,
    previousSessionId: normalized.previousSessionId,
    previousState: normalized.previousState,
    previousSpoolCount: normalized.previousSpoolCount,
    previousLocationCount: normalized.previousLocationCount,
    stagingSessionId: normalized.stagingSessionId,
    activatedAt: normalized.activatedAt,
    status: normalized.status,
    revision: normalized.revision,
    createdAt: timestamps.createdAt,
    updatedAt: timestamps.updatedAt,
  };
}

/**
 * Live query filter for cloud spools.
 * Guarantees staged documents (`rs_<otherSession>_*`) are 100% invisible to normal
 * inventory queries, statistics, search, and UI until atomically activated via registry.
 */
export function filterActiveCloudSpools(
  rawSpools: SpoolRecord[],
  activeSessionId: string | null | undefined
): SpoolRecord[] {
  const active = (activeSessionId || '').trim();
  if (active.length > 0) {
    const prefix = `rs_${active}_`;
    return rawSpools.filter((s) => s.id.startsWith(prefix));
  }
  // Legacy / never-restored mode: exclude any staged restoration documents
  return rawSpools.filter((s) => !s.id.startsWith('rs_'));
}

/**
 * Live query filter for cloud locations.
 * Always excludes the internal dataset registry document and any non-active staged locations.
 */
export function filterActiveCloudLocations(
  rawLocations: StorageLocationConfig[],
  activeSessionId: string | null | undefined,
  registryDocId?: string
): StorageLocationConfig[] {
  const nonSystem = rawLocations.filter((l) => !isDatasetRegistryLocationDoc(l, registryDocId));
  const active = (activeSessionId || '').trim();
  if (active.length > 0) {
    const prefix = `rl_${active}_`;
    return nonSystem.filter((l) => l.id.startsWith(prefix));
  }
  return nonSystem.filter((l) => !l.id.startsWith('rl_'));
}

// ---------------------------------------------------------------------------
// Authoritative Server Reads & Transactional Concurrency Fingerprinting (Audit v5)
// ---------------------------------------------------------------------------

/**
 * Authoritatively reads the dataset registry from Firestore.
 * NEVER coerces a read/network error into `null`; callers MUST treat `{ ok: false }`
 * as unknown server state and suspend all destructive operations until verified.
 */
export async function readAuthoritativeDatasetRegistry(
  backend: Pick<FirestoreRestorationBackend, 'getDatasetRegistry'>,
  userId: string
): Promise<AuthoritativeRegistryReadResult> {
  try {
    const registry = await backend.getDatasetRegistry(userId);
    if (registry === null) {
      return { ok: true, exists: false, registry: null };
    }
    return { ok: true, exists: true, registry };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function canonicalSpoolTuple(s: SpoolRecord): unknown[] {
  return [
    s.id,
    s.spoolCode,
    s.brand,
    s.material,
    s.colorName,
    s.colorHex,
    s.location,
    s.status,
    s.remainingWeightG,
    s.initialWeightG,
    s.emptySpoolWeightG,
    s.diameterMm,
    s.nozzleTempC,
    s.bedTempC,
    s.notes,
    s.lastModifiedByDevice,
    s.lastDriedDate ?? null,
    s.enteredDate ?? null,
    s.finishedDate ?? null,
    toTimestampMillis(s.updatedAt),
  ];
}

function canonicalLocationTuple(l: StorageLocationConfig): unknown[] {
  return [l.id, l.name, l.category, l.subtitle, l.slotCount];
}

/**
 * Computes a deterministic fingerprint covering ALL live cloud inventory state:
 * active spools (additions, deletions, weight/location/field edits), active locations,
 * 9-tool P3C slot map, monotonic spool counter, and active dataset revision.
 */
export function computeCloudDatasetFingerprint(snapshot: CloudDatasetStateSnapshot): string {
  const sortedSpools = [...snapshot.spools]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(canonicalSpoolTuple);
  const sortedLocations = [...snapshot.locations]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(canonicalLocationTuple);
  const slotMapPayload = snapshot.p3cSlotMap
    ? {
        slots: P3C_TOOL_IDS.map((t) => snapshot.p3cSlotMap!.slots[t] ?? null),
        nozzles: P3C_TOOL_IDS.map((t) => snapshot.p3cSlotMap!.nozzles?.[t] ?? null),
        unitStatus: snapshot.p3cSlotMap.unitStatus,
      }
    : null;
  const counterPayload = snapshot.spoolCounter
    ? {
        highestSpoolNumber: snapshot.spoolCounter.highestSpoolNumber,
        archiveSheetId: snapshot.spoolCounter.archiveSheetId || '',
        archiveSheetName: snapshot.spoolCounter.archiveSheetName || '',
        archiveSheetTab: snapshot.spoolCounter.archiveSheetTab || '',
      }
    : null;

  return computeBackupChecksum(
    JSON.stringify({
      activeSessionId: snapshot.activeSessionId,
      revision: snapshot.revision,
      spools: sortedSpools,
      locations: sortedLocations,
      p3cSlotMap: slotMapPayload,
      spoolCounter: counterPayload,
    })
  );
}

/**
 * Compares two CloudDatasetStateSnapshots and returns human-readable conflict codes
 * covering every mutation category (additions, deletions, weight adjustments,
 * location changes, slot assignments, counter updates, and dataset revision bumps).
 */
export function describeCloudDatasetChanges(
  baseline: CloudDatasetStateSnapshot,
  current: CloudDatasetStateSnapshot
): string[] {
  const changes: string[] = [];

  if (baseline.activeSessionId !== current.activeSessionId) {
    changes.push(`activeSession:${baseline.activeSessionId || 'legacy'}->${current.activeSessionId || 'legacy'}`);
  }
  if (baseline.revision !== current.revision) {
    changes.push(`datasetRevision:${baseline.revision}->${current.revision}`);
  }

  const baseSpoolsById = new Map(baseline.spools.map((s) => [s.id, s]));
  const currSpoolsById = new Map(current.spools.map((s) => [s.id, s]));

  for (const [id, curr] of currSpoolsById.entries()) {
    const prev = baseSpoolsById.get(id);
    if (!prev) {
      changes.push(`${curr.spoolCode} (added)`);
      continue;
    }
    if (prev.remainingWeightG !== curr.remainingWeightG) {
      changes.push(`${curr.spoolCode} (weight ${prev.remainingWeightG}g->${curr.remainingWeightG}g)`);
    } else if (prev.location !== curr.location) {
      changes.push(`${curr.spoolCode} (location ${prev.location}->${curr.location})`);
    } else if (JSON.stringify(canonicalSpoolTuple(prev)) !== JSON.stringify(canonicalSpoolTuple(curr))) {
      changes.push(`${curr.spoolCode} (modified)`);
    }
  }

  for (const [id, prev] of baseSpoolsById.entries()) {
    if (!currSpoolsById.has(id)) {
      changes.push(`${prev.spoolCode} (deleted)`);
    }
  }

  const baseLocsById = new Map(baseline.locations.map((l) => [l.id, l]));
  const currLocsById = new Map(current.locations.map((l) => [l.id, l]));
  for (const [id, curr] of currLocsById.entries()) {
    const prev = baseLocsById.get(id);
    if (!prev) {
      changes.push(`location:${curr.name} (added)`);
    } else if (JSON.stringify(canonicalLocationTuple(prev)) !== JSON.stringify(canonicalLocationTuple(curr))) {
      changes.push(`location:${curr.name} (modified)`);
    }
  }
  for (const [id, prev] of baseLocsById.entries()) {
    if (!currLocsById.has(id)) {
      changes.push(`location:${prev.name} (deleted)`);
    }
  }

  const baseSlotJson = JSON.stringify(baseline.p3cSlotMap ?? null);
  const currSlotJson = JSON.stringify(current.p3cSlotMap ?? null);
  if (baseSlotJson !== currSlotJson) {
    changes.push('p3cSlotMap (modified)');
  }

  const baseCounterJson = JSON.stringify(baseline.spoolCounter ?? null);
  const currCounterJson = JSON.stringify(current.spoolCounter ?? null);
  if (baseCounterJson !== currCounterJson) {
    const bNum = baseline.spoolCounter?.highestSpoolNumber ?? 0;
    const cNum = current.spoolCounter?.highestSpoolNumber ?? 0;
    changes.push(bNum !== cNum ? `spoolCounter (${bNum}->${cNum})` : 'spoolCounter (modified)');
  }

  return changes;
}

/**
 * Atomically executes normal cloud inventory mutations (spool additions/edits/weight/location/deletions,
 * location edits, slot map assignments, counter updates) while incrementing datasetRegistry.revision
 * in the same atomic transaction/batch so any in-flight restoration detects the mutation immediately.
 */
export async function applyCloudInventoryMutationWithRevision(
  backend: FirestoreRestorationBackend,
  userId: string,
  ops: FirestoreWriteOp[],
  label: string = 'revisioned_inventory_mutation',
  expectedActiveSessionId?: string
): Promise<{ newRevision: number }> {
  if (backend.commitRevisionedMutation) {
    return backend.commitRevisionedMutation({
      userId,
      ops,
      expectedActiveSessionId,
      label,
    });
  }

  const liveReg = await backend.getDatasetRegistry(userId);
  const liveActive = liveReg?.activeSessionId || '';
  if (expectedActiveSessionId !== undefined && liveActive !== expectedActiveSessionId) {
    throw new Error(
      `Stale dataset session: expected activeSessionId "${expectedActiveSessionId || 'legacy'}", found "${liveActive || 'legacy'}". Refresh required.`
    );
  }
  const nextRevision = (liveReg?.revision ?? 0) + 1;
  const ts = backend.serverTimestamp();
  const nextState: DatasetRegistryState = {
    activeSessionId: liveActive,
    previousSessionId: liveReg?.previousSessionId || '',
    previousState: liveReg?.previousState || 'none',
    previousSpoolCount: liveReg?.previousState === 'retained' ? (liveReg.previousSpoolCount ?? 0) : 0,
    previousLocationCount: liveReg?.previousState === 'retained' ? (liveReg.previousLocationCount ?? 0) : 0,
    stagingSessionId: liveReg?.stagingSessionId || '',
    activatedAt: liveReg?.activatedAt || new Date().toISOString(),
    status: liveReg?.status || 'active',
    revision: nextRevision,
  };

  const combinedOps: FirestoreWriteOp[] = [
    ...ops,
    {
      type: 'set',
      collection: DATASET_REGISTRY_COLLECTION,
      id: userId,
      data: buildDatasetRegistryFirestorePayload(userId, nextState, {
        createdAt: ts,
        updatedAt: ts,
      }),
    },
  ];
  await backend.commitBatch(combinedOps, label);
  return { newRevision: nextRevision };
}

// ---------------------------------------------------------------------------
// Verified Recovery Journal Persistence (Fixes Audit Failure #2)
// ---------------------------------------------------------------------------

/**
 * Writes the restoration journal to storage AND immediately reads it back to
 * independently verify checksum, sessionId, and status equality.
 */
export function persistAndVerifyJournal(
  storage: Storage,
  journal: RestoreJournal
): { ok: boolean; error?: string } {
  try {
    const serialized = JSON.stringify(journal);
    const expectedHash = computeBackupChecksum(serialized);
    storage.setItem(RESTORE_JOURNAL_STORAGE_KEY, serialized);

    const readBack = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    if (!readBack) {
      return { ok: false, error: 'Recovery journal read-back returned null.' };
    }
    if (computeBackupChecksum(readBack) !== expectedHash) {
      return { ok: false, error: 'Recovery journal read-back checksum mismatch.' };
    }
    const parsed = JSON.parse(readBack) as Partial<RestoreJournal>;
    if (parsed.sessionId !== journal.sessionId || parsed.status !== journal.status) {
      return { ok: false, error: 'Recovery journal read-back field mismatch.' };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function clearAndVerifyJournal(storage: Storage): { ok: boolean; error?: string } {
  try {
    storage.removeItem(RESTORE_JOURNAL_STORAGE_KEY);
    const readBack = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    if (readBack !== null) {
      return { ok: false, error: 'Recovery journal still present after clear.' };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function hasReadableJournalForSession(storage: Storage, sessionId: string): boolean {
  try {
    const raw = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<RestoreJournal>;
    return parsed.sessionId === sessionId;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Internal Utilities
// ---------------------------------------------------------------------------

function toTimestampMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    return Number((ts as { seconds: number }).seconds) * 1000;
  }
  const d = new Date(ts as string | number | Date);
  const m = d.getTime();
  return Number.isNaN(m) ? 0 : m;
}

function buildSafetySnapshot(params: {
  description: string;
  currentDevice: WorkstationProfile;
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  spoolCounter: SpoolCounterSettings;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
}): SpoolVaultBackupV1 {
  const {
    description,
    currentDevice,
    spools,
    locations,
    p3cSlotMap,
    spoolCounter,
    usageLog,
    costConfig,
  } = params;

  const currentHighest = Math.max(
    spoolCounter.highestSpoolNumber || 0,
    getHighestSpoolNumber(spools, 0)
  );

  return {
    backupFormat: SPOOLVAULT_BACKUP_FORMAT_V1,
    appVersion: SPOOLVAULT_APP_VERSION,
    timestamp: new Date().toISOString(),
    sourceWorkstation: currentDevice,
    summary: {
      totalSpools: spools.length,
      activeSpools: spools.filter(
        (s) => s.status === 1 && s.remainingWeightG > 0 && s.location !== 'Finished'
      ).length,
      finishedSpools: spools.filter(
        (s) => s.status === 2 || s.remainingWeightG <= 0 || s.location === 'Finished'
      ).length,
      totalLocations: locations.length,
      totalUsageLogEntries: usageLog.length,
      highestSpoolNumber: currentHighest,
    },
    sharedScope: {
      description,
      recordCounts: {
        spools: spools.length,
        locations: locations.length,
        hasSlotMap: Boolean(p3cSlotMap),
        hasCounter: true,
      },
      data: {
        spools: JSON.parse(JSON.stringify(spools)),
        locations: JSON.parse(JSON.stringify(locations)),
        p3cSlotMap: JSON.parse(JSON.stringify(p3cSlotMap)),
        spoolCounter: {
          highestSpoolNumber: currentHighest,
          archiveSheetId: spoolCounter.archiveSheetId || '',
          archiveSheetName: spoolCounter.archiveSheetName || '',
          archiveSheetTab: spoolCounter.archiveSheetTab || '',
        },
      },
    },
    workstationScope: {
      description: `Local safety backup for ${currentDevice}`,
      workstation: currentDevice,
      recordCounts: {
        usageLogEntries: usageLog.length,
        brandMaterialPricingRules: Object.keys(costConfig.brandMaterialDefaults || {}).length,
        spoolOverridesCount: Object.keys(costConfig.spoolPriceOverrides || {}).length,
      },
      data: {
        usageLog: JSON.parse(JSON.stringify(usageLog)),
        costConfig: JSON.parse(JSON.stringify(costConfig)),
      },
    },
  };
}

function detectConcurrentEditsSincePreview(
  liveSpools: SpoolRecord[],
  previewTimestamp?: string,
  previewSpoolIds?: string[]
): string[] {
  if (!previewTimestamp) return [];
  const previewMillis = toTimestampMillis(previewTimestamp);
  if (previewMillis <= 0) return [];

  const conflicts: string[] = [];
  for (const s of liveSpools) {
    const liveMillis = toTimestampMillis(s.updatedAt);
    if (liveMillis > previewMillis) {
      conflicts.push(s.spoolCode);
    }
  }

  if (previewSpoolIds) {
    const prevSet = new Set(previewSpoolIds);
    const liveSet = new Set(liveSpools.map((s) => s.id));
    for (const s of liveSpools) {
      if (!prevSet.has(s.id) && !conflicts.includes(s.spoolCode)) {
        conflicts.push(`${s.spoolCode} (added)`);
      }
    }
    for (const id of previewSpoolIds) {
      if (!liveSet.has(id)) {
        conflicts.push(`removed:${id}`);
      }
    }
  }

  return conflicts;
}

function buildP3CSlotMapFirestorePayload(
  userId: string,
  map: P3CSlotMapState,
  serverTs: unknown
): Record<string, unknown> {
  const validNozzles = new Set([
    '0.4mm Hardened',
    '0.2mm Hardened',
    '0.6mm Hardened',
    '0.8mm Hardened',
    '0.4mm (2.85mm)',
  ]);
  const safeNozzle = (n: string | undefined, fallback: string) =>
    n && validNozzles.has(n) ? n : fallback;

  return {
    userId,
    slotT1: (map.slots.T1 ?? '').slice(0, 128),
    slotT2: (map.slots.T2 ?? '').slice(0, 128),
    slotT3: (map.slots.T3 ?? '').slice(0, 128),
    slotT4: (map.slots.T4 ?? '').slice(0, 128),
    slotT5: (map.slots.T5 ?? '').slice(0, 128),
    slotT6: (map.slots.T6 ?? '').slice(0, 128),
    slotT7: (map.slots.T7 ?? '').slice(0, 128),
    slotT8: (map.slots.T8 ?? '').slice(0, 128),
    slotT9: (map.slots.T9 ?? '').slice(0, 128),
    nozzleT1: safeNozzle(map.nozzles?.T1, '0.4mm Hardened'),
    nozzleT2: safeNozzle(map.nozzles?.T2, '0.4mm Hardened'),
    nozzleT3: safeNozzle(map.nozzles?.T3, '0.4mm Hardened'),
    nozzleT4: safeNozzle(map.nozzles?.T4, '0.4mm Hardened'),
    nozzleT5: safeNozzle(map.nozzles?.T5, '0.4mm Hardened'),
    nozzleT6: safeNozzle(map.nozzles?.T6, '0.4mm Hardened'),
    nozzleT7: safeNozzle(map.nozzles?.T7, '0.4mm Hardened'),
    nozzleT8: safeNozzle(map.nozzles?.T8, '0.4mm (2.85mm)'),
    nozzleT9: safeNozzle(map.nozzles?.T9, '0.4mm Hardened'),
    unitStatus: map.unitStatus === 'Drying' ? 'Drying' : 'Ready',
    updatedAt: serverTs,
  };
}

function remapP3CSlotMapIds(
  baseMap: P3CSlotMapState,
  oldIdToNewId: Map<string, string>,
  validNewIds: Set<string>,
  oldIdToCode?: Map<string, string>,
  codeToNewId?: Map<string, string>
): P3CSlotMapState {
  const slots = { ...baseMap.slots } as Record<P3CToolId, string | null>;
  for (const toolId of P3C_TOOL_IDS) {
    const oldRef = slots[toolId];
    if (!oldRef) {
      slots[toolId] = null;
      continue;
    }
    const mapped = oldIdToNewId.get(oldRef);
    if (mapped) {
      slots[toolId] = mapped;
    } else if (validNewIds.has(oldRef)) {
      slots[toolId] = oldRef;
    } else if (oldIdToCode && codeToNewId) {
      const code = oldIdToCode.get(oldRef);
      const byCode = code ? codeToNewId.get(code.toUpperCase()) : undefined;
      slots[toolId] = byCode && validNewIds.has(byCode) ? byCode : null;
    } else {
      slots[toolId] = null;
    }
  }
  return {
    slots,
    nozzles: { ...baseMap.nozzles },
    unitStatus: baseMap.unitStatus === 'Drying' ? 'Drying' : 'Ready',
  };
}

function captureLocalRawSnapshot(storage: Storage): {
  rawValues: Record<string, string | null>;
  checksums: Record<string, string | null>;
} {
  const rawValues: Record<string, string | null> = {};
  const checksums: Record<string, string | null> = {};
  for (const key of ALL_LOCAL_RESTORE_KEY_LIST) {
    const val = storage.getItem(key);
    rawValues[key] = val;
    checksums[key] = val === null ? null : computeBackupChecksum(val);
  }
  return { rawValues, checksums };
}

function applyAndVerifyLocalWrites(
  storage: Storage,
  plannedWrites: Array<{ key: string; value: string; checksum: string }>,
  preRestoreRaw: Record<string, string | null>
): {
  ok: boolean;
  rollbackVerified?: boolean;
  unrestoredKeys?: string[];
  error?: string;
} {
  try {
    for (const entry of plannedWrites) {
      storage.setItem(entry.key, entry.value);
    }

    // Independent read-back verification of every affected storage key
    for (const entry of plannedWrites) {
      const readBack = storage.getItem(entry.key);
      if (readBack === null || computeBackupChecksum(readBack) !== entry.checksum) {
        throw new Error(`Post-write verification failed for storage key "${entry.key}".`);
      }
    }

    return { ok: true };
  } catch (writeErr) {
    const writeErrMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);

    // Genuine key-by-key rollback of ALL 6 affected keys
    const rollbackErrors: string[] = [];
    for (const key of ALL_LOCAL_RESTORE_KEY_LIST) {
      const originalValue = preRestoreRaw[key];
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

    // Independently verify EVERY single key matches its exact pre-restore raw bytes
    const unrestoredKeys: string[] = [];
    for (const key of ALL_LOCAL_RESTORE_KEY_LIST) {
      const expected = preRestoreRaw[key];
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
    return {
      ok: false,
      rollbackVerified,
      unrestoredKeys: unrestoredKeys.length > 0 ? unrestoredKeys : undefined,
      error: rollbackVerified
        ? writeErrMsg
        : `${writeErrMsg} | ROLLBACK INCOMPLETE on keys [${unrestoredKeys.join(', ')}]${
            rollbackErrors.length ? ` (${rollbackErrors.join('; ')})` : ''
          }`,
    };
  }
}

// ---------------------------------------------------------------------------
// Local Transactional Restoration Engine (Fixes Review Finding #2 & Audit #2)
// ---------------------------------------------------------------------------

export async function executeLocalRestoration(params: {
  backup: SpoolVaultBackupV1;
  mode: 'replace' | 'merge';
  currentDevice: WorkstationProfile;
  currentSpools: SpoolRecord[];
  currentLocations: StorageLocationConfig[];
  currentP3CMap: P3CSlotMapState;
  currentCounter: SpoolCounterSettings;
  currentUsageLog: UsageLogEntry[];
  currentCostConfig: CostConfigState;
  onProgress?: (status: RestoreExecutionStatus, progressPercent: number, message: string) => void;
  previewTimestamp?: string;
  previewSpoolIds?: string[];
  allowConcurrentOverwrite?: boolean;
  existingSafetyCheckpoint?: { checkpointId: string; hash: string } | null;
  safetyStore?: SafetyBackupStore;
  storage?: Storage;
  /** Test hook: simulate browser crash immediately after writing target keys, before clearing journal */
  simulateCrashBeforeJournalClear?: boolean;
}): Promise<RestorationResult> {
  const {
    backup,
    mode,
    currentDevice,
    currentSpools,
    currentLocations,
    currentP3CMap,
    currentCounter,
    currentUsageLog,
    currentCostConfig,
    onProgress,
    previewTimestamp,
    previewSpoolIds,
    allowConcurrentOverwrite = false,
    existingSafetyCheckpoint = null,
    safetyStore = indexedDbSafetyBackupStore,
    storage = typeof localStorage !== 'undefined' ? localStorage : undefined,
    simulateCrashBeforeJournalClear = false,
  } = params;

  const sessionId = `rst_loc_${Date.now().toString(36)}`;
  const currentHighest = Math.max(
    currentCounter.highestSpoolNumber || 0,
    getHighestSpoolNumber(currentSpools, 0)
  );

  if (!storage) {
    return {
      success: false,
      status: 'aborted_journal_persistence_failed',
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      journalPersisted: false,
      error: 'Local storage is unavailable; cannot persist recovery journal.',
    };
  }

  // Step 0: Engine-level concurrency detection (Condition 2)
  let liveSpoolsForConcurrency = currentSpools;
  try {
    const rawLiveSpools = storage.getItem(LOCAL_RESTORE_KEYS.spools);
    if (rawLiveSpools) {
      const parsedLive = JSON.parse(rawLiveSpools);
      if (Array.isArray(parsedLive)) {
        liveSpoolsForConcurrency = parsedLive;
      }
    }
  } catch {
    // Fall back to passed currentSpools
  }

  if (!allowConcurrentOverwrite) {
    const conflicts = detectConcurrentEditsSincePreview(
      liveSpoolsForConcurrency,
      previewTimestamp,
      previewSpoolIds
    );
    if (conflicts.length > 0) {
      const msg = `Concurrent modification detected since preview on ${conflicts.length} spool(s): ${conflicts.slice(0, 5).join(', ')}. Renewed confirmation required.`;
      onProgress?.('aborted_concurrent_edit', 0, msg);
      return {
        success: false,
        status: 'aborted_concurrent_edit',
        target: 'local',
        sessionId,
        spoolCount: 0,
        locationCount: 0,
        highestSpoolNumber: currentHighest,
        preservedNewerLiveSpools: 0,
        safetyCheckpointId: '',
        safetyHash: '',
        rollbackVerified: true,
        concurrentConflictCodes: conflicts,
        error: msg,
      };
    }
  }

  // Step 1: Secure & independently verify safety backup (Condition 5)
  onProgress?.('securing_safety_backup', 10, 'Securing and verifying independent safety backup...');
  const safetySnapshot = buildSafetySnapshot({
    description: 'Pre-restoration safety backup (local)',
    currentDevice,
    spools: currentSpools,
    locations: currentLocations,
    p3cSlotMap: currentP3CMap,
    spoolCounter: currentCounter,
    usageLog: currentUsageLog,
    costConfig: currentCostConfig,
  });

  let checkpointId = '';
  let hash = '';
  try {
    if (existingSafetyCheckpoint) {
      const verified = await safetyStore.getVerifiedSafetyBackupById(
        existingSafetyCheckpoint.checkpointId,
        existingSafetyCheckpoint.hash
      );
      if (!verified) {
        throw new Error(
          `Pre-secured safety checkpoint "${existingSafetyCheckpoint.checkpointId}" could not be found or verified.`
        );
      }
      checkpointId = existingSafetyCheckpoint.checkpointId;
      hash = verified.hash;
    } else {
      const secured = await safetyStore.secureAndVerifySafetyBackup(safetySnapshot);
      checkpointId = secured.checkpointId;
      hash = secured.hash;
    }
  } catch (safetyErr) {
    const errMsg = safetyErr instanceof Error ? safetyErr.message : String(safetyErr);
    onProgress?.('failed_rolled_back', 0, `Safety backup could not be secured: ${errMsg}`);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      error: `Restoration aborted: unable to secure verified safety backup (${errMsg}).`,
    };
  }

  onProgress?.('safety_verified', 25, `Safety backup verified (${checkpointId}).`);

  // Step 2: Capture exact byte-for-byte pre-restore raw snapshot of ALL 6 storage keys
  const preRestoreSnapshot = captureLocalRawSnapshot(storage);

  // Step 3: Build target dataset in memory BEFORE touching any storage key
  onProgress?.('staging_records', 40, 'Preparing target dataset and checking timestamps...');

  const incomingHighest = backup.sharedScope.data.spoolCounter?.highestSpoolNumber || 0;
  const incomingSpoolMax = getHighestSpoolNumber(backup.sharedScope.data.spools || [], 0);
  const existingSpoolMax = getHighestSpoolNumber(currentSpools, 0);
  const targetHighestSpoolNumber = Math.max(
    currentHighest,
    incomingHighest,
    incomingSpoolMax,
    existingSpoolMax
  );

  const incomingSpools = backup.sharedScope.data.spools || [];
  const incomingLocations = backup.sharedScope.data.locations || [];
  let preservedNewerLiveSpools = 0;
  let finalSpools: SpoolRecord[] = [];
  const oldIdToNewId = new Map<string, string>();

  if (mode === 'replace') {
    finalSpools = incomingSpools.map((s, idx) => {
      const newId = s.id || `spool-rst-${sessionId}-${idx + 1}`;
      if (s.id) oldIdToNewId.set(s.id, newId);
      return {
        ...sanitizeSpoolInput(
          {
            ...s,
            lastModifiedByDevice: resolvePreservedWorkstationAttribution(
              s.lastModifiedByDevice,
              currentDevice
            ),
          },
          idx + 1
        ),
        id: newId,
        userId: 'local-workstation',
        createdAt: s.createdAt || new Date().toISOString(),
        updatedAt: s.updatedAt || new Date().toISOString(),
      };
    });
  } else {
    const byCode = new Map<string, SpoolRecord>();
    currentSpools.forEach((s) => {
      byCode.set(s.spoolCode.toUpperCase(), s);
      oldIdToNewId.set(s.id, s.id);
    });

    incomingSpools.forEach((inSpool, idx) => {
      const codeKey = inSpool.spoolCode.toUpperCase();
      const existing = byCode.get(codeKey);
      if (!existing) {
        const newId = inSpool.id || `spool-rst-${sessionId}-${idx + 1}`;
        if (inSpool.id) oldIdToNewId.set(inSpool.id, newId);
        byCode.set(codeKey, {
          ...sanitizeSpoolInput(
            {
              ...inSpool,
              lastModifiedByDevice: resolvePreservedWorkstationAttribution(
                inSpool.lastModifiedByDevice,
                currentDevice
              ),
            },
            idx + 1
          ),
          id: newId,
          userId: 'local-workstation',
          createdAt: inSpool.createdAt || new Date().toISOString(),
          updatedAt: inSpool.updatedAt || new Date().toISOString(),
        });
      } else {
        const liveMillis = toTimestampMillis(existing.updatedAt);
        const incomingMillis = toTimestampMillis(inSpool.updatedAt);
        if (liveMillis > incomingMillis) {
          preservedNewerLiveSpools++;
          if (inSpool.id) oldIdToNewId.set(inSpool.id, existing.id);
          const resolvedExistingDevice = resolvePreservedWorkstationAttribution(
            existing.lastModifiedByDevice,
            currentDevice
          );
          if (resolvedExistingDevice !== existing.lastModifiedByDevice) {
            byCode.set(codeKey, {
              ...existing,
              lastModifiedByDevice: resolvedExistingDevice,
            });
          }
        } else {
          if (inSpool.id) oldIdToNewId.set(inSpool.id, existing.id);
          byCode.set(codeKey, {
            ...sanitizeSpoolInput(
              {
                ...inSpool,
                lastModifiedByDevice: resolvePreservedWorkstationAttribution(
                  inSpool.lastModifiedByDevice,
                  currentDevice
                ),
              },
              idx + 1
            ),
            id: existing.id,
            userId: 'local-workstation',
            createdAt: existing.createdAt || inSpool.createdAt || new Date().toISOString(),
            updatedAt: inSpool.updatedAt || new Date().toISOString(),
          });
        }
      }
    });
    finalSpools = Array.from(byCode.values());
  }

  onProgress?.('verifying_staged', 60, 'Validating prepared dataset...');
  if (finalSpools.length === 0 && incomingSpools.length > 0) {
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: true,
      error: 'Restoration validation failure: Processed spool list is empty.',
    };
  }

  const duplicateLocalCodes = findDuplicateSpoolCodesInList(finalSpools);
  if (duplicateLocalCodes.length > 0) {
    const dupMsg = `Restoration aborted before modifying data: duplicate spool code(s) detected in target dataset (${duplicateLocalCodes.slice(0, 5).join(', ')}).`;
    onProgress?.('failed_rolled_back', 0, dupMsg);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: true,
      error: dupMsg,
    };
  }

  let finalLocations = incomingLocations;
  if (mode === 'merge') {
    const locMap = new Map<string, StorageLocationConfig>();
    currentLocations.forEach((l) => locMap.set(l.name.toUpperCase(), l));
    incomingLocations.forEach((l) => locMap.set(l.name.toUpperCase(), l));
    finalLocations = Array.from(locMap.values());
  }

  const finalUsageLog = mergeUsageLogs(currentUsageLog, backup.workstationScope?.data?.usageLog || []);
  const finalCounter: SpoolCounterSettings = {
    highestSpoolNumber: targetHighestSpoolNumber,
    archiveSheetId:
      backup.sharedScope.data.spoolCounter?.archiveSheetId || currentCounter.archiveSheetId || '',
    archiveSheetName:
      backup.sharedScope.data.spoolCounter?.archiveSheetName || currentCounter.archiveSheetName || '',
    archiveSheetTab:
      backup.sharedScope.data.spoolCounter?.archiveSheetTab || currentCounter.archiveSheetTab || '',
  };

  const validFinalIds = new Set(finalSpools.map((s) => s.id));
  const finalP3CMap = backup.sharedScope.data.p3cSlotMap
    ? remapP3CSlotMapIds(backup.sharedScope.data.p3cSlotMap, oldIdToNewId, validFinalIds)
    : currentP3CMap;

  const finalCostConfig = backup.workstationScope?.data?.costConfig || currentCostConfig;

  const plannedWrites: Array<{ key: string; value: string; checksum: string }> = [
    { key: LOCAL_RESTORE_KEYS.spools, value: JSON.stringify(finalSpools), checksum: '' },
    { key: LOCAL_RESTORE_KEYS.locations, value: JSON.stringify(finalLocations), checksum: '' },
    { key: LOCAL_RESTORE_KEYS.usageLog, value: JSON.stringify(finalUsageLog), checksum: '' },
    { key: LOCAL_RESTORE_KEYS.spoolCounter, value: JSON.stringify(finalCounter), checksum: '' },
    { key: LOCAL_RESTORE_KEYS.p3cSlotMap, value: JSON.stringify(finalP3CMap), checksum: '' },
    { key: LOCAL_RESTORE_KEYS.costConfig, value: JSON.stringify(finalCostConfig), checksum: '' },
  ].map((item) => ({ ...item, checksum: computeBackupChecksum(item.value) }));

  const targetKeyChecksums: Record<string, string | null> = {};
  plannedWrites.forEach((p) => {
    targetKeyChecksums[p.key] = p.checksum;
  });

  // Step 4: MANDATORY pre-mutation recovery journal persistence & independent read-back verification (Audit #2)
  const journal: RestoreJournal = {
    sessionId,
    target: 'local',
    mode,
    timestamp: new Date().toISOString(),
    status: 'atomic_activating',
    activeSessionId: sessionId,
    previousSessionId: '',
    stagedDocIds: finalSpools.map((s) => s.id),
    preExistingDocIds: currentSpools.map((s) => s.id),
    preRestoreCounter: currentHighest,
    safetyCheckpointId: checkpointId,
    safetyBackupHash: hash,
    preRestoreKeyChecksums: preRestoreSnapshot.checksums,
    targetKeyChecksums,
  };

  const initialJournalWrite = persistAndVerifyJournal(storage, journal);
  if (!initialJournalWrite.ok) {
    const msg = `Restoration aborted before modifying live data: unable to persist and verify recovery journal (${initialJournalWrite.error}).`;
    onProgress?.('aborted_journal_persistence_failed', 0, msg);
    return {
      success: false,
      status: 'aborted_journal_persistence_failed',
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: true,
      journalPersisted: false,
      error: msg,
    };
  }

  // Step 5: Execute transactional write + read-back verification + verified rollback
  onProgress?.('atomic_activating', 80, 'Committing restored dataset and verifying every storage key...');
  const writeOutcome = applyAndVerifyLocalWrites(storage, plannedWrites, preRestoreSnapshot.rawValues);

  if (!writeOutcome.ok) {
    const finalStatus: RestoreExecutionStatus = writeOutcome.rollbackVerified
      ? 'failed_rolled_back'
      : 'failed_rollback_incomplete';

    journal.status = finalStatus;
    journal.rollbackVerified = Boolean(writeOutcome.rollbackVerified);
    journal.unrestoredKeys = writeOutcome.unrestoredKeys;
    journal.errorMessage = writeOutcome.error;

    const failJournalUpdate = persistAndVerifyJournal(storage, journal);
    const journalStillReadable = hasReadableJournalForSession(storage, sessionId);
    const fullError = failJournalUpdate.ok
      ? writeOutcome.error
      : `${writeOutcome.error} | Subsequent journal status update failed (${failJournalUpdate.error}); prior verified journal ${
          journalStillReadable ? 'remains intact for recovery' : 'could not be read'
        }.`;

    onProgress?.(
      finalStatus,
      0,
      writeOutcome.rollbackVerified
        ? `Restoration failed and original state was verified restored: ${fullError}`
        : `CRITICAL: Restoration failed and automatic rollback could not verify all keys. Recover from Safety Checkpoint ${checkpointId}.`
    );

    return {
      success: false,
      status: finalStatus,
      target: 'local',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentHighest,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: Boolean(writeOutcome.rollbackVerified),
      unrestoredKeys: writeOutcome.unrestoredKeys,
      journalPersisted: journalStillReadable,
      journalUpdateFailed: !failJournalUpdate.ok,
      error: fullError,
    };
  }

  onProgress?.('finalizing_cleanup', 95, 'Verified all storage keys; finalizing restoration...');
  journal.status = 'finalizing_cleanup';
  const finalizeJournalWrite = persistAndVerifyJournal(storage, journal);

  if (simulateCrashBeforeJournalClear) {
    throw new Error('SIMULATED_CRASH_BEFORE_JOURNAL_CLEAR');
  }

  const clearOutcome = clearAndVerifyJournal(storage);
  if (!clearOutcome.ok) {
    const warnMsg = `Dataset restored and verified, but clearing recovery journal failed (${clearOutcome.error}).`;
    onProgress?.('completed_cleanup_pending', 95, warnMsg);
    return {
      success: true,
      status: 'completed_cleanup_pending',
      target: 'local',
      sessionId,
      spoolCount: finalSpools.length,
      locationCount: finalLocations.length,
      highestSpoolNumber: targetHighestSpoolNumber,
      preservedNewerLiveSpools,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      journalPersisted: hasReadableJournalForSession(storage, sessionId),
      journalUpdateFailed: !finalizeJournalWrite.ok || true,
      error: warnMsg,
    };
  }

  onProgress?.('completed', 100, `Successfully restored ${finalSpools.length} spools.`);
  return {
    success: true,
    status: 'completed',
    target: 'local',
    sessionId,
    spoolCount: finalSpools.length,
    locationCount: finalLocations.length,
    highestSpoolNumber: targetHighestSpoolNumber,
    preservedNewerLiveSpools,
    safetyCheckpointId: checkpointId,
    safetyHash: hash,
    journalPersisted: false,
    journalUpdateFailed: !finalizeJournalWrite.ok,
  };
}

// ---------------------------------------------------------------------------
// Cloud Firestore Restoration Engine (Fixes Review Finding #1 & Audits #1, #2, #3)
// ---------------------------------------------------------------------------

async function commitChunkedOps(
  backend: FirestoreRestorationBackend,
  ops: FirestoreWriteOp[],
  labelPrefix: string,
  onBatchComplete?: (completedCount: number, totalCount: number) => void
): Promise<void> {
  let completed = 0;
  for (let i = 0; i < ops.length; i += MAX_FIRESTORE_BATCH_OPS) {
    const chunk = ops.slice(i, i + MAX_FIRESTORE_BATCH_OPS);
    const batchNum = Math.floor(i / MAX_FIRESTORE_BATCH_OPS) + 1;
    await backend.commitBatch(chunk, `${labelPrefix}_batch_${batchNum}`);
    completed += chunk.length;
    onBatchComplete?.(completed, ops.length);
  }
}

export async function executeCloudRestoration(params: {
  backend: FirestoreRestorationBackend;
  userId: string;
  emailVerified: boolean;
  backup: SpoolVaultBackupV1;
  mode: 'replace' | 'merge';
  currentDevice: WorkstationProfile;
  currentUsageLog: UsageLogEntry[];
  currentCostConfig: CostConfigState;
  currentLocalCounter: SpoolCounterSettings;
  onProgress?: (status: RestoreExecutionStatus, progressPercent: number, message: string) => void;
  previewTimestamp?: string;
  previewSpoolIds?: string[];
  previewRevision?: number;
  previewStateFingerprint?: string;
  allowConcurrentOverwrite?: boolean;
  existingSafetyCheckpoint?: { checkpointId: string; hash: string } | null;
  safetyStore?: SafetyBackupStore;
  storage?: Storage;
  /** Test hooks for deterministic interruption testing at exact lifecycle boundaries */
  simulateCrashAtStage?:
    | 'before_activation'
    | 'after_activation_before_cleanup'
    | 'during_cleanup';
}): Promise<RestorationResult> {
  const {
    backend,
    userId,
    emailVerified,
    backup,
    mode,
    currentDevice,
    currentUsageLog,
    currentCostConfig,
    currentLocalCounter,
    onProgress,
    previewTimestamp,
    previewSpoolIds,
    previewRevision,
    previewStateFingerprint,
    allowConcurrentOverwrite = false,
    existingSafetyCheckpoint = null,
    safetyStore = indexedDbSafetyBackupStore,
    storage = typeof localStorage !== 'undefined' ? localStorage : undefined,
    simulateCrashAtStage,
  } = params;

  const sessionId = makeCloudSessionId();
  const registryDocId = getDatasetRegistryDocId(userId);

  // Gate 0: Production Cloud Safety Lock (Audit v5 #3)
  if (isCloudBackendBlockedBySafetyLock(backend)) {
    onProgress?.('blocked_cloud_safety_lock', 0, CLOUD_SAFETY_LOCK_MESSAGE);
    return {
      success: false,
      status: 'blocked_cloud_safety_lock',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentLocalCounter.highestSpoolNumber || 0,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      blockedBySafetyLock: true,
      journalPersisted: Boolean(storage && storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)),
      error: CLOUD_SAFETY_LOCK_MESSAGE,
    };
  }

  if (!userId || !emailVerified) {
    const msg = 'Cloud restoration requires an authenticated user with a verified email address.';
    onProgress?.('failed_rolled_back', 0, msg);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentLocalCounter.highestSpoolNumber || 0,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      error: msg,
    };
  }

  if (!storage) {
    const msg = 'Cloud restoration aborted before modifying data: local storage unavailable for recovery journal persistence.';
    onProgress?.('aborted_journal_persistence_failed', 0, msg);
    return {
      success: false,
      status: 'aborted_journal_persistence_failed',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentLocalCounter.highestSpoolNumber || 0,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      journalPersisted: false,
      error: msg,
    };
  }

  // Step 1: Authoritatively read current live cloud state directly from Firestore
  onProgress?.(
    'securing_safety_backup',
    5,
    'Reading live cloud inventory for concurrency and safety verification...'
  );

  const liveRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
  if (!liveRegRead.ok) {
    const msg = `Cloud restoration aborted before modifying data: unable to read dataset registry (${liveRegRead.error}).`;
    onProgress?.('failed_rolled_back', 0, msg);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: currentLocalCounter.highestSpoolNumber || 0,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      error: msg,
    };
  }

  const [rawLiveSpools, rawLiveLocations, liveP3CMap, liveCounter] = await Promise.all([
    backend.listUserSpools(userId),
    backend.listUserLocations(userId),
    backend.getP3CSlotMap(userId),
    backend.getSpoolCounter(userId),
  ]);

  const liveRegistry = liveRegRead.registry;
  const previousSessionId = liveRegistry?.activeSessionId || '';
  let baselineRevision = liveRegistry?.revision ?? 0;
  const activeLiveSpools = filterActiveCloudSpools(rawLiveSpools, previousSessionId);
  const activeLiveLocations = filterActiveCloudLocations(
    rawLiveLocations,
    previousSessionId,
    registryDocId
  );

  let baselineSnapshot: CloudDatasetStateSnapshot = {
    activeSessionId: previousSessionId,
    revision: baselineRevision,
    spools: activeLiveSpools,
    locations: activeLiveLocations,
    p3cSlotMap: liveP3CMap,
    spoolCounter: liveCounter,
  };
  let baselineFingerprint = computeCloudDatasetFingerprint(baselineSnapshot);

  const effectiveLiveCounter: SpoolCounterSettings = {
    highestSpoolNumber: Math.max(
      liveCounter?.highestSpoolNumber || 0,
      currentLocalCounter.highestSpoolNumber || 0,
      getHighestSpoolNumber(activeLiveSpools, 0)
    ),
    archiveSheetId: liveCounter?.archiveSheetId || currentLocalCounter.archiveSheetId || '',
    archiveSheetName: liveCounter?.archiveSheetName || currentLocalCounter.archiveSheetName || '',
    archiveSheetTab: liveCounter?.archiveSheetTab || currentLocalCounter.archiveSheetTab || '',
  };

  const effectiveLiveP3CMap: P3CSlotMapState = liveP3CMap || backup.sharedScope.data.p3cSlotMap;

  // Step 2: Engine-level concurrency detection against approved preview revision/fingerprint/timestamp
  const previewConflicts: string[] = [];
  if (typeof previewRevision === 'number' && baselineRevision !== previewRevision) {
    previewConflicts.push(`datasetRevision:${previewRevision}->${baselineRevision}`);
  }
  if (previewStateFingerprint && baselineFingerprint !== previewStateFingerprint) {
    previewConflicts.push('liveDatasetStateChangedSincePreview');
  }
  if (previewConflicts.length > 0) {
    const msg = `Live cloud dataset revision changed since the approved preview (${previewConflicts.join(', ')}). A fresh preview and fresh safety checkpoint are required.`;
    onProgress?.('aborted_concurrent_edit', 0, msg);
    return {
      success: false,
      status: 'aborted_concurrent_edit',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      concurrentConflictCodes: previewConflicts,
      requiresFreshPreviewAndCheckpoint: true,
      datasetRevision: baselineRevision,
      error: msg,
    };
  }

  if (!allowConcurrentOverwrite) {
    const conflicts = detectConcurrentEditsSincePreview(
      activeLiveSpools,
      previewTimestamp,
      previewSpoolIds
    );
    if (conflicts.length > 0) {
      const msg = `Concurrent cloud edits detected since preview on ${conflicts.length} spool(s): ${conflicts.slice(0, 5).join(', ')}. Renewed confirmation required.`;
      onProgress?.('aborted_concurrent_edit', 0, msg);
      return {
        success: false,
        status: 'aborted_concurrent_edit',
        target: 'cloud',
        sessionId,
        spoolCount: 0,
        locationCount: 0,
        highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
        preservedNewerLiveSpools: 0,
        safetyCheckpointId: '',
        safetyHash: '',
        rollbackVerified: true,
        concurrentConflictCodes: conflicts,
        requiresFreshPreviewAndCheckpoint: true,
        datasetRevision: baselineRevision,
        error: msg,
      };
    }
  }

  // Step 3: Secure & independently verify safety backup (Condition 5)
  onProgress?.(
    'securing_safety_backup',
    15,
    'Securing and verifying independent cloud safety checkpoint...'
  );
  const safetySnapshot = buildSafetySnapshot({
    description: 'Pre-restoration safety backup (cloud Firestore)',
    currentDevice,
    spools: activeLiveSpools,
    locations: activeLiveLocations,
    p3cSlotMap: effectiveLiveP3CMap,
    spoolCounter: effectiveLiveCounter,
    usageLog: currentUsageLog,
    costConfig: currentCostConfig,
  });

  let checkpointId = '';
  let hash = '';
  try {
    if (existingSafetyCheckpoint) {
      const verified = await safetyStore.getVerifiedSafetyBackupById(
        existingSafetyCheckpoint.checkpointId,
        existingSafetyCheckpoint.hash
      );
      if (!verified) {
        throw new Error(
          `Pre-secured safety checkpoint "${existingSafetyCheckpoint.checkpointId}" could not be verified.`
        );
      }
      checkpointId = existingSafetyCheckpoint.checkpointId;
      hash = verified.hash;
    } else {
      const secured = await safetyStore.secureAndVerifySafetyBackup(safetySnapshot);
      checkpointId = secured.checkpointId;
      hash = secured.hash;
    }
  } catch (safetyErr) {
    const errMsg = safetyErr instanceof Error ? safetyErr.message : String(safetyErr);
    onProgress?.('failed_rolled_back', 0, `Safety backup verification failed: ${errMsg}`);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: '',
      safetyHash: '',
      rollbackVerified: true,
      error: `Cloud restoration aborted: unable to secure verified safety backup (${errMsg}).`,
    };
  }

  onProgress?.('safety_verified', 22, `Safety backup verified (${checkpointId}).`);

  // Step 4: Prepare staged dataset, monotonic counter, and slot ID remapping
  const incomingSpools = backup.sharedScope.data.spools || [];
  const incomingLocations = (backup.sharedScope.data.locations || []).filter(
    (l) => !isDatasetRegistryLocationDoc(l, registryDocId)
  );

  const targetHighestSpoolNumber = Math.min(
    999999,
    Math.max(
      effectiveLiveCounter.highestSpoolNumber,
      backup.sharedScope.data.spoolCounter?.highestSpoolNumber || 0,
      getHighestSpoolNumber(incomingSpools, 0),
      getHighestSpoolNumber(activeLiveSpools, 0)
    )
  );

  let preservedNewerLiveSpools = 0;
  let mergedSpoolsSource: Array<{ record: SpoolRecord; oldIds: string[] }> = [];

  if (mode === 'replace') {
    mergedSpoolsSource = incomingSpools.map((s) => ({
      record: s,
      oldIds: s.id ? [s.id] : [],
    }));
  } else {
    const byCode = new Map<string, { record: SpoolRecord; oldIds: string[] }>();
    for (const s of activeLiveSpools) {
      byCode.set(s.spoolCode.toUpperCase(), { record: s, oldIds: [s.id] });
    }
    for (const inSpool of incomingSpools) {
      const codeKey = inSpool.spoolCode.toUpperCase();
      const existing = byCode.get(codeKey);
      if (!existing) {
        byCode.set(codeKey, { record: inSpool, oldIds: inSpool.id ? [inSpool.id] : [] });
      } else {
        const liveMillis = toTimestampMillis(existing.record.updatedAt);
        const incomingMillis = toTimestampMillis(inSpool.updatedAt);
        if (liveMillis > incomingMillis) {
          preservedNewerLiveSpools++;
          if (inSpool.id) existing.oldIds.push(inSpool.id);
        } else {
          const oldIds = [...existing.oldIds];
          if (inSpool.id) oldIds.push(inSpool.id);
          byCode.set(codeKey, { record: inSpool, oldIds });
        }
      }
    }
    mergedSpoolsSource = Array.from(byCode.values());
  }

  const duplicateCloudCodes = findDuplicateSpoolCodesInList(
    mergedSpoolsSource.map((entry) => entry.record)
  );
  if (duplicateCloudCodes.length > 0) {
    const dupMsg = `Cloud restoration aborted before modifying data: duplicate spool code(s) detected in target dataset (${duplicateCloudCodes.slice(0, 5).join(', ')}).`;
    onProgress?.('failed_rolled_back', 0, dupMsg);
    return {
      success: false,
      status: 'failed_rolled_back',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: true,
      error: dupMsg,
    };
  }

  let mergedLocationsSource = incomingLocations;
  if (mode === 'merge') {
    const locMap = new Map<string, StorageLocationConfig>();
    activeLiveLocations.forEach((l) => locMap.set(l.name.toUpperCase(), l));
    incomingLocations.forEach((l) => locMap.set(l.name.toUpperCase(), l));
    mergedLocationsSource = Array.from(locMap.values());
  }

  const oldIdToNewId = new Map<string, string>();
  const stagedSpoolOps: FirestoreWriteOp[] = [];
  const stagedLockOps: FirestoreWriteOp[] = [];
  const stagedSpoolIds: string[] = [];

  mergedSpoolsSource.forEach((entry, idx) => {
    const stagedId = makeStagedSpoolId(sessionId, idx + 1);
    stagedSpoolIds.push(stagedId);
    entry.oldIds.forEach((oldId) => oldIdToNewId.set(oldId, stagedId));
    const clean = sanitizeSpoolInput(
      {
        ...entry.record,
        lastModifiedByDevice: resolvePreservedWorkstationAttribution(
          entry.record.lastModifiedByDevice,
          currentDevice
        ),
      },
      idx + 1
    );
    const ts = backend.serverTimestamp();
    stagedSpoolOps.push({
      type: 'set',
      collection: 'spools',
      id: stagedId,
      data: {
        ...clean,
        userId,
        createdAt: ts,
        updatedAt: ts,
      },
    });
    const lockId = makeSpoolCodeLockId(userId, sessionId, clean.spoolCode);
    stagedLockOps.push({
      type: 'set',
      collection: SPOOL_CODE_LOCKS_COLLECTION,
      id: lockId,
      data: buildSpoolCodeLockFirestorePayload(
        {
          userId,
          sessionId,
          spoolCodeNormalized: normalizeSpoolCodeKey(clean.spoolCode),
          spoolId: stagedId,
          active: true,
        },
        { createdAt: ts, updatedAt: ts }
      ),
    });
  });

  const stagedLocationOps: FirestoreWriteOp[] = [];
  const stagedLocationIds: string[] = [];
  mergedLocationsSource.forEach((loc, idx) => {
    const stagedLocId = makeStagedLocationId(sessionId, idx + 1);
    stagedLocationIds.push(stagedLocId);
    const ts = backend.serverTimestamp();
    stagedLocationOps.push({
      type: 'set',
      collection: 'locations',
      id: stagedLocId,
      data: {
        userId,
        name: String(loc.name || `Location ${idx + 1}`).trim().slice(0, 80),
        category: loc.category === 'hardware' ? 'hardware' : 'shelf',
        subtitle: String(loc.subtitle || '').slice(0, 160),
        slotCount: Math.max(0, Math.min(16, Math.floor(Number(loc.slotCount ?? 0) || 0))),
        createdAt: ts,
        updatedAt: ts,
      },
    });
  });

  const validStagedSpoolIdSet = new Set(stagedSpoolIds);
  const remappedP3CMap = remapP3CSlotMapIds(
    backup.sharedScope.data.p3cSlotMap || effectiveLiveP3CMap,
    oldIdToNewId,
    validStagedSpoolIdSet
  );

  const preExistingSpoolIds = activeLiveSpools.map((s) => s.id);
  const preExistingLocationIds = activeLiveLocations.map((l) => l.id);

  // Step 5: MANDATORY pre-mutation recovery journal persistence & read-back verification (Audit #2)
  const journal: RestoreJournal = {
    sessionId,
    target: 'cloud',
    userId,
    mode,
    timestamp: new Date().toISOString(),
    status: 'staging_records',
    activeSessionId: previousSessionId,
    previousSessionId,
    stagedDocIds: stagedSpoolIds,
    stagedLocationIds,
    preExistingDocIds: preExistingSpoolIds,
    preExistingLocationIds,
    preRestoreCounter: effectiveLiveCounter.highestSpoolNumber,
    safetyCheckpointId: checkpointId,
    safetyBackupHash: hash,
    expectedDatasetRevision: baselineRevision,
    expectedDatasetFingerprint: baselineFingerprint,
  };

  const initialJournalWrite = persistAndVerifyJournal(storage, journal);
  if (!initialJournalWrite.ok) {
    const msg = `Cloud restoration aborted before modifying live data: unable to persist and verify recovery journal (${initialJournalWrite.error}).`;
    onProgress?.('aborted_journal_persistence_failed', 0, msg);
    return {
      success: false,
      status: 'aborted_journal_persistence_failed',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: true,
      journalPersisted: false,
      error: msg,
    };
  }

  let activationAttempted = false;
  let stagingAuthorized = false;

  // Helper: Clear stagingSessionId on datasetRegistries/{userId} ONLY when sessionId is NOT active
  const clearStagingSessionAuthorization = async (): Promise<void> => {
    if (!stagingAuthorized) return;
    if (backend.updateDatasetRegistryTransaction) {
      await backend.updateDatasetRegistryTransaction({
        userId,
        label: 'clear_staging_session',
        buildNextState: (liveReg) => {
          if (!liveReg || liveReg.activeSessionId === sessionId) {
            throw new Error(
              `Cannot clear stagingSessionId: session "${sessionId}" is active or registry missing.`
            );
          }
          return {
            activeSessionId: liveReg.activeSessionId,
            previousSessionId: liveReg.previousSessionId,
            previousState: liveReg.previousState ?? 'none',
            previousSpoolCount: liveReg.previousSpoolCount ?? 0,
            previousLocationCount: liveReg.previousLocationCount ?? 0,
            stagingSessionId: liveReg.stagingSessionId === sessionId ? '' : (liveReg.stagingSessionId ?? ''),
            activatedAt: liveReg.activatedAt,
            status: liveReg.status,
            revision: (liveReg.revision ?? 0) + 1,
          };
        },
      });
    } else {
      const regRead = await readAuthoritativeDatasetRegistry(backend, userId);
      if (regRead.ok && regRead.registry && regRead.registry.activeSessionId !== sessionId && regRead.registry.stagingSessionId === sessionId) {
        const ts = backend.serverTimestamp();
        const clearedState: DatasetRegistryState = {
          ...regRead.registry,
          stagingSessionId: '',
          revision: (regRead.registry.revision ?? 0) + 1,
        };
        await backend.commitBatch(
          [
            {
              type: 'set',
              collection: DATASET_REGISTRY_COLLECTION,
              id: userId,
              data: buildDatasetRegistryFirestorePayload(userId, clearedState, {
                createdAt: ts,
                updatedAt: ts,
              }),
            },
          ],
          'clear_staging_session'
        );
      }
    }
    stagingAuthorized = false;
  };

  // Helper: Enter explicit activation_status_unknown state — NEVER deletes ANY records! (Audit v5 #1)
  const enterActivationStatusUnknown = (causeError: string): RestorationResult => {
    const unknownMsg =
      `Activation status unknown: unable to authoritatively verify server dataset registry (${causeError}). ` +
      'All destructive operations have been suspended; recovery journal, staged documents, and previous dataset are preserved until server verification succeeds.';
    journal.status = 'activation_status_unknown';
    journal.rollbackVerified = false;
    journal.errorMessage = unknownMsg;
    const jUpdate = persistAndVerifyJournal(storage, journal);
    const journalStillReadable = hasReadableJournalForSession(storage, sessionId);
    onProgress?.('activation_status_unknown', 80, unknownMsg);
    return {
      success: false,
      status: 'activation_status_unknown',
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified: false,
      activationStatusUnknown: true,
      datasetRevision: baselineRevision,
      journalPersisted: journalStillReadable,
      journalUpdateFailed: !jUpdate.ok,
      error: unknownMsg,
    };
  };

  // Helper to roll back ONLY staged docs AFTER authoritative proof that sessionId is NOT active!
  const rollbackStagedCloudDocs = async (
    causeError: string,
    opts?: {
      isConcurrentAbort?: boolean;
      conflictCodes?: string[];
      isActivationAttempted?: boolean;
    }
  ): Promise<RestorationResult> => {
    // CRITICAL (Audit v5 #1): Authoritatively verify server registry BEFORE issuing ANY delete!
    const preDeleteRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
    if (!preDeleteRegRead.ok) {
      if (opts?.isActivationAttempted || activationAttempted) {
        return enterActivationStatusUnknown(
          `Pre-rollback registry read failed (${preDeleteRegRead.error}) after: ${causeError}`
        );
      }
      const errMsg = `${causeError} | Destructive rollback suspended: unable to read dataset registry (${preDeleteRegRead.error}).`;
      journal.status = 'failed_rollback_incomplete';
      journal.rollbackVerified = false;
      journal.errorMessage = errMsg;
      const jUpdate = persistAndVerifyJournal(storage, journal);
      onProgress?.('failed_rollback_incomplete', 0, errMsg);
      return {
        success: false,
        status: 'failed_rollback_incomplete',
        target: 'cloud',
        sessionId,
        spoolCount: 0,
        locationCount: 0,
        highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
        preservedNewerLiveSpools: 0,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        rollbackVerified: false,
        activationStatusUnknown: true,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !jUpdate.ok,
        error: errMsg,
      };
    }

    // NEVER delete records belonging to the active session!
    if (preDeleteRegRead.registry?.activeSessionId === sessionId) {
      journal.status = 'finalizing_cleanup';
      journal.activeSessionId = sessionId;
      journal.errorMessage = causeError;
      const jUpdate = persistAndVerifyJournal(storage, journal);
      onProgress?.(
        'completed_cleanup_pending',
        90,
        `Authoritative server check confirmed session ${sessionId} is active; skipped destructive rollback and preserved journal for cleanup.`
      );
      return {
        success: true,
        status: 'completed_cleanup_pending',
        target: 'cloud',
        sessionId,
        spoolCount: stagedSpoolIds.length,
        locationCount: stagedLocationIds.length,
        highestSpoolNumber: targetHighestSpoolNumber,
        preservedNewerLiveSpools,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !jUpdate.ok,
        error: causeError,
      };
    }

    let rollbackVerified = false;
    let rollbackErrMsg = '';
    try {
      if (stagingAuthorized) {
        const [existingPreRollbackSpools, existingPreRollbackLocs] = await Promise.all([
          backend.listUserSpools(userId),
          backend.listUserLocations(userId),
        ]);
        const existingStagedSpoolIds = existingPreRollbackSpools
          .filter((s) => s.id.startsWith(`rs_${sessionId}_`))
          .map((s) => s.id);
        const existingStagedLocIds = existingPreRollbackLocs
          .filter((l) => l.id.startsWith(`rl_${sessionId}_`))
          .map((l) => l.id);

        const deleteOps: FirestoreWriteOp[] = [
          ...existingStagedSpoolIds.map((id) => ({
            type: 'delete' as const,
            collection: 'spools' as const,
            id,
          })),
          ...existingStagedLocIds.map((id) => ({
            type: 'delete' as const,
            collection: 'locations' as const,
            id,
          })),
        ];

        if (deleteOps.length > 0) {
          await commitChunkedOps(backend, deleteOps, 'rollback_staged');
        }
        await clearStagingSessionAuthorization();
      }

      const [postSpools, postLocs, postRegRead] = await Promise.all([
        backend.listUserSpools(userId),
        backend.listUserLocations(userId),
        readAuthoritativeDatasetRegistry(backend, userId),
      ]);
      const leftoverSpools = postSpools.filter((s) => s.id.startsWith(`rs_${sessionId}_`));
      const leftoverLocs = postLocs.filter((l) => l.id.startsWith(`rl_${sessionId}_`));
      const registrySafe =
        postRegRead.ok &&
        (postRegRead.registry?.activeSessionId || '') !== sessionId &&
        (postRegRead.registry?.stagingSessionId || '') !== sessionId;

      let liveIntactOk = true;
      if (!opts?.isConcurrentAbort) {
        const liveIds = new Set(filterActiveCloudSpools(postSpools, previousSessionId).map((s) => s.id));
        liveIntactOk = preExistingSpoolIds.every((id) => liveIds.has(id));
      }

      rollbackVerified =
        leftoverSpools.length === 0 &&
        leftoverLocs.length === 0 &&
        registrySafe &&
        liveIntactOk;

      if (!rollbackVerified) {
        rollbackErrMsg = `leftoverSpools=${leftoverSpools.length}, leftoverLocs=${leftoverLocs.length}, registrySafe=${registrySafe}, liveIntactOk=${liveIntactOk}`;
      }
    } catch (rbErr) {
      rollbackVerified = false;
      rollbackErrMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
    }

    // If aborted due to concurrent workstation edit and staged docs are verified removed:
    if (opts?.isConcurrentAbort && rollbackVerified) {
      const clearRes = clearAndVerifyJournal(storage);
      onProgress?.('aborted_concurrent_edit', 0, causeError);
      return {
        success: false,
        status: 'aborted_concurrent_edit',
        target: 'cloud',
        sessionId,
        spoolCount: 0,
        locationCount: 0,
        highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
        preservedNewerLiveSpools: 0,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        rollbackVerified: true,
        concurrentConflictCodes: opts.conflictCodes,
        requiresFreshPreviewAndCheckpoint: true,
        journalPersisted: !clearRes.ok && hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !clearRes.ok,
        error: causeError,
      };
    }

    const finalStatus: RestoreExecutionStatus = rollbackVerified
      ? 'failed_rolled_back'
      : 'failed_rollback_incomplete';

    journal.status = finalStatus;
    journal.rollbackVerified = rollbackVerified;
    journal.errorMessage = rollbackVerified
      ? causeError
      : `${causeError} | Staging rollback incomplete: ${rollbackErrMsg}`;

    const journalUpdate = persistAndVerifyJournal(storage, journal);
    const journalStillReadable = hasReadableJournalForSession(storage, sessionId);
    const fullError = journalUpdate.ok
      ? journal.errorMessage
      : `${journal.errorMessage} | Subsequent journal update failed (${journalUpdate.error}); prior verified journal ${
          journalStillReadable ? 'remains intact' : 'unavailable'
        }.`;

    onProgress?.(
      finalStatus,
      0,
      rollbackVerified
        ? `Cloud restoration failed during staging; all staged records rolled back and live inventory verified untouched: ${fullError}`
        : `Cloud restoration failed and staging cleanup could not finish (${rollbackErrMsg}). Live inventory remains isolated and untouched; recovery will retry automatically.`
    );

    return {
      success: false,
      status: finalStatus,
      target: 'cloud',
      sessionId,
      spoolCount: 0,
      locationCount: 0,
      highestSpoolNumber: effectiveLiveCounter.highestSpoolNumber,
      preservedNewerLiveSpools: 0,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      rollbackVerified,
      concurrentConflictCodes: opts?.conflictCodes,
      requiresFreshPreviewAndCheckpoint: opts?.isConcurrentAbort ? true : undefined,
      journalPersisted: journalStillReadable,
      journalUpdateFailed: !journalUpdate.ok,
      error: fullError,
    };
  };

  // Step 6: Transactionally authorize stagingSessionId on datasetRegistries/{userId}, then
  // stage all spools, spoolCodeLocks, and locations in isolated chunked batches (<= 400 ops)
  // with mid-staging revision checks for fast abort on concurrent workstation edits
  try {
    onProgress?.(
      'staging_records',
      26,
      `Authorising isolated staging session ${sessionId} in dataset registry...`
    );

    let authorizedRev = baselineRevision + 1;
    if (backend.updateDatasetRegistryTransaction) {
      try {
        const stageAuth = await backend.updateDatasetRegistryTransaction({
          userId,
          expectedActiveSessionId: previousSessionId,
          expectedRevision: baselineRevision,
          label: 'begin_staging',
          buildNextState: (liveReg) => ({
            activeSessionId: liveReg?.activeSessionId || previousSessionId,
            previousSessionId: liveReg?.previousSessionId || '',
            previousState: liveReg?.previousState ?? 'none',
            previousSpoolCount: liveReg?.previousState === 'retained' ? (liveReg.previousSpoolCount ?? 0) : 0,
            previousLocationCount: liveReg?.previousState === 'retained' ? (liveReg.previousLocationCount ?? 0) : 0,
            stagingSessionId: sessionId,
            activatedAt: liveReg?.activatedAt || new Date().toISOString(),
            status: liveReg?.status || 'active',
            revision: (liveReg?.revision ?? baselineRevision) + 1,
          }),
        });
        authorizedRev = stageAuth.newRevision;
      } catch (beginErr) {
        const msg = beginErr instanceof Error ? beginErr.message : String(beginErr);
        if (msg.includes('revision mismatch') || msg.includes('activeSessionId mismatch')) {
          return rollbackStagedCloudDocs(
            `Concurrent workstation edit detected while authorising staging (${msg}). Preserved live changes; a fresh preview and fresh safety checkpoint are required.`,
            {
              isConcurrentAbort: true,
              conflictCodes: [msg],
              isActivationAttempted: false,
            }
          );
        }
        throw beginErr;
      }
    } else {
      const ts = backend.serverTimestamp();
      const stageRegState: DatasetRegistryState = {
        activeSessionId: liveRegistry?.activeSessionId || previousSessionId,
        previousSessionId: liveRegistry?.previousSessionId || '',
        previousState: liveRegistry?.previousState ?? 'none',
        previousSpoolCount: liveRegistry?.previousState === 'retained' ? (liveRegistry.previousSpoolCount ?? 0) : 0,
        previousLocationCount: liveRegistry?.previousState === 'retained' ? (liveRegistry.previousLocationCount ?? 0) : 0,
        stagingSessionId: sessionId,
        activatedAt: liveRegistry?.activatedAt || new Date().toISOString(),
        status: liveRegistry?.status || 'active',
        revision: authorizedRev,
      };
      await backend.commitBatch(
        [
          {
            type: 'set',
            collection: DATASET_REGISTRY_COLLECTION,
            id: userId,
            data: buildDatasetRegistryFirestorePayload(userId, stageRegState, {
              createdAt: ts,
              updatedAt: ts,
            }),
          },
        ],
        'begin_staging'
      );
    }

    stagingAuthorized = true;
    baselineRevision = authorizedRev;
    baselineSnapshot = {
      ...baselineSnapshot,
      revision: baselineRevision,
    };
    baselineFingerprint = computeCloudDatasetFingerprint(baselineSnapshot);
    journal.expectedDatasetRevision = baselineRevision;
    journal.expectedDatasetFingerprint = baselineFingerprint;
    const postAuthJournalWrite = persistAndVerifyJournal(storage, journal);
    if (!postAuthJournalWrite.ok) {
      throw new Error(`Failed to persist post-staging-authorization journal: ${postAuthJournalWrite.error}`);
    }

    const allStageOps = [...stagedSpoolOps, ...stagedLockOps, ...stagedLocationOps];
    onProgress?.(
      'staging_records',
      30,
      `Staging ${stagedSpoolIds.length} spools and ${stagedLocationIds.length} locations in isolated namespace...`
    );

    let stagedCompleted = 0;
    for (let i = 0; i < allStageOps.length; i += MAX_FIRESTORE_BATCH_OPS) {
      const batchNum = Math.floor(i / MAX_FIRESTORE_BATCH_OPS) + 1;
      if (batchNum > 1) {
        const midRegCheck = await readAuthoritativeDatasetRegistry(backend, userId);
        if (!midRegCheck.ok) {
          throw new Error(`Mid-staging dataset registry check failed: ${midRegCheck.error}`);
        }
        const midRev = midRegCheck.registry?.revision ?? 0;
        const midActive = midRegCheck.registry?.activeSessionId || '';
        if (midRev !== baselineRevision || midActive !== previousSessionId) {
          const conflictCodes = [
            ...(midRev !== baselineRevision ? [`datasetRevision:${baselineRevision}->${midRev}`] : []),
            ...(midActive !== previousSessionId ? [`activeSession:${previousSessionId || 'legacy'}->${midActive || 'legacy'}`] : []),
          ];
          return rollbackStagedCloudDocs(
            `Concurrent workstation edit detected during staging (${conflictCodes.join(', ')}). Preserved live changes and rolled back staged records; a fresh preview and fresh safety checkpoint are required.`,
            { isConcurrentAbort: true, conflictCodes, isActivationAttempted: false }
          );
        }
      }

      const chunk = allStageOps.slice(i, i + MAX_FIRESTORE_BATCH_OPS);
      await backend.commitBatch(chunk, `stage_batch_${batchNum}`);
      stagedCompleted += chunk.length;
      const pct = 30 + Math.round((stagedCompleted / Math.max(1, allStageOps.length)) * 30);
      onProgress?.('staging_records', pct, `Staged ${stagedCompleted}/${allStageOps.length} isolated records...`);
    }

    if (simulateCrashAtStage === 'before_activation') {
      throw new Error('SIMULATED_CRASH_BEFORE_ACTIVATION');
    }

    // Step 7: Independent pre-activation verification (staged identities + full live concurrency guard)
    journal.status = 'verifying_staged';
    const verifyStageJournal = persistAndVerifyJournal(storage, journal);
    if (!verifyStageJournal.ok) {
      throw new Error(`Failed to persist verifying_staged journal transition: ${verifyStageJournal.error}`);
    }
    onProgress?.('verifying_staged', 65, 'Independently verifying staged records and checking for concurrent edits...');

    const [verifyRegRead, verifySpools, verifyLocs, verifySlotMap, verifyCounter] = await Promise.all([
      readAuthoritativeDatasetRegistry(backend, userId),
      backend.listUserSpools(userId),
      backend.listUserLocations(userId),
      backend.getP3CSlotMap(userId),
      backend.getSpoolCounter(userId),
    ]);

    if (!verifyRegRead.ok) {
      throw new Error(`Pre-activation registry check failed: ${verifyRegRead.error}`);
    }

    const verifiedSpoolIdSet = new Set(
      verifySpools.filter((s) => s.id.startsWith(`rs_${sessionId}_`)).map((s) => s.id)
    );
    const verifiedLocIdSet = new Set(
      verifyLocs.filter((l) => l.id.startsWith(`rl_${sessionId}_`)).map((l) => l.id)
    );
    const missingStagedSpools = stagedSpoolIds.filter((id) => !verifiedSpoolIdSet.has(id));
    const missingStagedLocs = stagedLocationIds.filter((id) => !verifiedLocIdSet.has(id));

    if (missingStagedSpools.length > 0 || missingStagedLocs.length > 0) {
      throw new Error(
        `Staged verification mismatch: missing ${missingStagedSpools.length} spools and ${missingStagedLocs.length} locations.`
      );
    }

    // Verify ZERO concurrent edits occurred across spools, locations, slot map, counter, or revision during staging
    const preActLiveActive = verifyRegRead.registry?.activeSessionId || '';
    const preActLiveRevision = verifyRegRead.registry?.revision ?? 0;
    const preActLiveSnapshot: CloudDatasetStateSnapshot = {
      activeSessionId: preActLiveActive,
      revision: preActLiveRevision,
      spools: filterActiveCloudSpools(verifySpools, preActLiveActive),
      locations: filterActiveCloudLocations(verifyLocs, preActLiveActive, registryDocId),
      p3cSlotMap: verifySlotMap,
      spoolCounter: verifyCounter,
    };
    const preActFingerprint = computeCloudDatasetFingerprint(preActLiveSnapshot);

    if (
      preActLiveRevision !== baselineRevision ||
      preActLiveActive !== previousSessionId ||
      preActFingerprint !== baselineFingerprint
    ) {
      const changes = describeCloudDatasetChanges(baselineSnapshot, preActLiveSnapshot);
      const conflictList = changes.length > 0 ? changes : ['liveDatasetModifiedDuringStaging'];
      return rollbackStagedCloudDocs(
        `Concurrent workstation edit detected before activation (${conflictList.slice(0, 5).join(', ')}). Activation prevented, staged records cleaned up, and live concurrent changes preserved; a fresh preview and fresh safety checkpoint are required.`,
        { isConcurrentAbort: true, conflictCodes: conflictList, isActivationAttempted: false }
      );
    }

    // Step 8: Transactionally enforced atomic activation (registry + revision bump + p3cSlotMap + monotonic counter)
    journal.status = 'atomic_activating';
    const actJournal = persistAndVerifyJournal(storage, journal);
    if (!actJournal.ok) {
      throw new Error(`Failed to persist atomic_activating journal transition: ${actJournal.error}`);
    }
    onProgress?.('atomic_activating', 75, 'Atomically activating staged dataset across workstations...');

    const nextRevision = baselineRevision + 1;
    const activationTs = backend.serverTimestamp();
    const activationIso = new Date().toISOString();
    const hasRetainedPrevious =
      preExistingSpoolIds.length > 0 || preExistingLocationIds.length > 0;
    const nextRegistryState: DatasetRegistryState = {
      activeSessionId: sessionId,
      previousSessionId: hasRetainedPrevious ? previousSessionId : '',
      previousState: hasRetainedPrevious ? 'retained' : 'none',
      previousSpoolCount: hasRetainedPrevious ? preExistingSpoolIds.length : 0,
      previousLocationCount: hasRetainedPrevious ? preExistingLocationIds.length : 0,
      stagingSessionId: '',
      activatedAt: activationIso,
      status: 'active',
      revision: nextRevision,
    };

    const activationOps: FirestoreWriteOp[] = [
      {
        type: 'set',
        collection: DATASET_REGISTRY_COLLECTION,
        id: userId,
        data: buildDatasetRegistryFirestorePayload(userId, nextRegistryState, {
          createdAt: activationTs,
          updatedAt: activationTs,
        }),
      },
      {
        type: 'set',
        collection: 'p3cSlotMaps',
        id: userId,
        data: buildP3CSlotMapFirestorePayload(userId, remappedP3CMap, activationTs),
      },
      {
        type: 'set',
        collection: 'spoolCounters',
        id: userId,
        data: {
          userId,
          highestSpoolNumber: targetHighestSpoolNumber,
          archiveSheetId: (
            backup.sharedScope.data.spoolCounter?.archiveSheetId ||
            effectiveLiveCounter.archiveSheetId ||
            ''
          ).slice(0, 128),
          archiveSheetName: (
            backup.sharedScope.data.spoolCounter?.archiveSheetName ||
            effectiveLiveCounter.archiveSheetName ||
            ''
          ).slice(0, 120),
          archiveSheetTab: (
            backup.sharedScope.data.spoolCounter?.archiveSheetTab ||
            effectiveLiveCounter.archiveSheetTab ||
            ''
          ).slice(0, 80),
          updatedAt: activationTs,
        },
      },
    ];

    // Mark activation attempted BEFORE dispatching commit so lost acknowledgements or read errors
    // NEVER mistakenly trigger destructive rollback of active records! (Audit v5 #1)
    activationAttempted = true;

    if (backend.runDatasetActivationTransaction) {
      const txRes = await backend.runDatasetActivationTransaction({
        userId,
        expectedRevision: baselineRevision,
        expectedActiveSessionId: previousSessionId,
        expectedStateFingerprint: baselineFingerprint,
        baselineSnapshot,
        activationOps,
        label: 'atomic_activation',
      });

      if (!txRes.committed) {
        const conflictList =
          txRes.conflictCodes.length > 0
            ? txRes.conflictCodes
            : [`datasetRevision:${baselineRevision}->${txRes.liveRevision}`];
        return rollbackStagedCloudDocs(
          `Transactional activation rejected due to concurrent workstation edit (${conflictList.slice(0, 5).join(', ')}). Preserved concurrent live changes and rolled back staged records; a fresh preview and fresh safety checkpoint are required.`,
          { isConcurrentAbort: true, conflictCodes: conflictList, isActivationAttempted: true }
        );
      }
    } else {
      await backend.commitBatch(activationOps, 'atomic_activation');
    }

    if (simulateCrashAtStage === 'after_activation_before_cleanup') {
      throw new Error('SIMULATED_CRASH_AFTER_ACTIVATION_BEFORE_CLEANUP');
    }

    // Step 9: Independent authoritative post-activation verification BEFORE cleaning up previous dataset
    journal.status = 'verifying_activation';
    journal.activeSessionId = sessionId;
    const postActJournalWrite = persistAndVerifyJournal(storage, journal);
    onProgress?.('verifying_activation', 82, 'Independently verifying activated dataset pointer...');

    const postActRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
    if (!postActRegRead.ok) {
      // CRITICAL (Audit v5 #1): NEVER interpret failed registry read as non-activation!
      return enterActivationStatusUnknown(
        `Post-activation dataset registry verification failed (${postActRegRead.error}).`
      );
    }

    const postActReg = postActRegRead.registry;
    if (!postActReg || postActReg.activeSessionId !== sessionId) {
      throw new Error(
        `Post-activation authoritative verification mismatch: server activeSessionId="${postActReg?.activeSessionId ?? ''}", expected="${sessionId}".`
      );
    }

    // Registry is authoritatively confirmed active on server; verify active spools are readable
    let postActSpools: SpoolRecord[];
    try {
      postActSpools = await backend.listUserSpools(userId);
    } catch (readSpoolsErr) {
      const errMsg = readSpoolsErr instanceof Error ? readSpoolsErr.message : String(readSpoolsErr);
      journal.status = 'verifying_activation';
      journal.activeSessionId = sessionId;
      journal.errorMessage = `Activation confirmed on server, but spool verification read failed (${errMsg}). Cleanup suspended and journal preserved.`;
      const jWrite = persistAndVerifyJournal(storage, journal);
      onProgress?.('completed_cleanup_pending', 85, journal.errorMessage);
      return {
        success: true,
        status: 'completed_cleanup_pending',
        target: 'cloud',
        sessionId,
        spoolCount: stagedSpoolIds.length,
        locationCount: stagedLocationIds.length,
        highestSpoolNumber: targetHighestSpoolNumber,
        preservedNewerLiveSpools,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        datasetRevision: nextRevision,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !jWrite.ok || !postActJournalWrite.ok,
        error: journal.errorMessage,
      };
    }

    const activeAfterSwitchIds = new Set(
      filterActiveCloudSpools(postActSpools, postActReg.activeSessionId).map((s) => s.id)
    );
    const missingActivatedIds = stagedSpoolIds.filter((id) => !activeAfterSwitchIds.has(id));
    if (missingActivatedIds.length > 0) {
      // Server registry IS active on sessionId, so NEVER delete active staged records; preserve journal!
      journal.status = 'verifying_activation';
      journal.activeSessionId = sessionId;
      journal.errorMessage = `Post-activation verification found ${missingActivatedIds.length} missing active spool(s) while registry points to ${sessionId}. Preserved previous dataset and journal for safe recovery.`;
      const jWrite = persistAndVerifyJournal(storage, journal);
      onProgress?.('completed_cleanup_pending', 85, journal.errorMessage);
      return {
        success: false,
        status: 'completed_cleanup_pending',
        target: 'cloud',
        sessionId,
        spoolCount: stagedSpoolIds.length - missingActivatedIds.length,
        locationCount: stagedLocationIds.length,
        highestSpoolNumber: targetHighestSpoolNumber,
        preservedNewerLiveSpools,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        datasetRevision: nextRevision,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !jWrite.ok || !postActJournalWrite.ok,
        error: journal.errorMessage,
      };
    }

    // Sync workstation-local scope (merge usage logs without loss, update local counter floor)
    const mergedUsage = mergeUsageLogs(currentUsageLog, backup.workstationScope?.data?.usageLog || []);
    try {
      storage.setItem(LOCAL_RESTORE_KEYS.usageLog, JSON.stringify(mergedUsage));
      storage.setItem(
        LOCAL_RESTORE_KEYS.spoolCounter,
        JSON.stringify({
          highestSpoolNumber: targetHighestSpoolNumber,
          archiveSheetId:
            backup.sharedScope.data.spoolCounter?.archiveSheetId ||
            effectiveLiveCounter.archiveSheetId ||
            '',
          archiveSheetName:
            backup.sharedScope.data.spoolCounter?.archiveSheetName ||
            effectiveLiveCounter.archiveSheetName ||
            '',
          archiveSheetTab:
            backup.sharedScope.data.spoolCounter?.archiveSheetTab ||
            effectiveLiveCounter.archiveSheetTab ||
            '',
        })
      );
      if (backup.workstationScope?.data?.costConfig) {
        storage.setItem(
          LOCAL_RESTORE_KEYS.costConfig,
          JSON.stringify(backup.workstationScope.data.costConfig)
        );
      }
    } catch (localErr) {
      console.warn('Non-fatal local workstation scope cache update warning:', localErr);
    }

    // Step 10: Finalization & Cleanup of superseded previous dataset (ONLY after independent verification!)
    journal.status = 'finalizing_cleanup';
    const finJournalWrite = persistAndVerifyJournal(storage, journal);
    onProgress?.(
      'finalizing_cleanup',
      90,
      'Activation verified; cleaning up superseded previous dataset...'
    );

    const cleanupOps: FirestoreWriteOp[] = [
      ...preExistingSpoolIds
        .filter((id) => !id.startsWith(`rs_${sessionId}_`))
        .map((id) => ({ type: 'delete' as const, collection: 'spools' as const, id })),
      ...preExistingLocationIds
        .filter((id) => id !== registryDocId && !id.startsWith(`rl_${sessionId}_`))
        .map((id) => ({ type: 'delete' as const, collection: 'locations' as const, id })),
    ];

    const transitionCleanupState = async (
      targetState: 'cleaning' | 'cleaned',
      txLabel: string
    ): Promise<void> => {
      if (backend.updateDatasetRegistryTransaction) {
        await backend.updateDatasetRegistryTransaction({
          userId,
          expectedActiveSessionId: sessionId,
          label: txLabel,
          buildNextState: (liveReg) => ({
            activeSessionId: sessionId,
            previousSessionId: hasRetainedPrevious ? previousSessionId : '',
            previousState: hasRetainedPrevious ? targetState : 'none',
            previousSpoolCount: 0,
            previousLocationCount: 0,
            stagingSessionId: liveReg?.stagingSessionId ?? '',
            activatedAt: liveReg?.activatedAt || activationIso,
            status: 'active',
            revision: (liveReg?.revision ?? nextRevision) + 1,
          }),
        });
      } else {
        const cleanRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
        if (!cleanRegRead.ok || cleanRegRead.registry?.activeSessionId !== sessionId) {
          throw new Error(
            `Cannot transition previous dataset to "${targetState}": authoritative registry activeSessionId mismatch.`
          );
        }
        const updatedRev = (cleanRegRead.registry.revision ?? nextRevision) + 1;
        const cleanTs = backend.serverTimestamp();
        const updatedState: DatasetRegistryState = {
          activeSessionId: sessionId,
          previousSessionId: hasRetainedPrevious ? previousSessionId : '',
          previousState: hasRetainedPrevious ? targetState : 'none',
          previousSpoolCount: 0,
          previousLocationCount: 0,
          stagingSessionId: cleanRegRead.registry.stagingSessionId ?? '',
          activatedAt: cleanRegRead.registry.activatedAt || activationIso,
          status: 'active',
          revision: updatedRev,
        };
        await backend.commitBatch(
          [
            {
              type: 'set',
              collection: DATASET_REGISTRY_COLLECTION,
              id: userId,
              data: buildDatasetRegistryFirestorePayload(userId, updatedState, {
                createdAt: cleanTs,
                updatedAt: cleanTs,
              }),
            },
          ],
          txLabel
        );
      }
    };

    try {
      // Transition retained -> cleaning BEFORE deleting any superseded records so Firestore rules
      // keep retained recovery datasets 100% immutable until independent post-activation verification passes!
      if (hasRetainedPrevious) {
        await transitionCleanupState('cleaning', 'begin_cleanup_superseded');
      }

      if (simulateCrashAtStage === 'during_cleanup') {
        if (cleanupOps.length > 0) {
          const partial = cleanupOps.slice(0, Math.max(1, Math.floor(cleanupOps.length / 2)));
          await backend.commitBatch(partial, 'cleanup_partial_before_crash');
        }
        throw new Error('SIMULATED_CRASH_DURING_CLEANUP');
      }

      await commitChunkedOps(backend, cleanupOps, 'cleanup_superseded');

      // Mark registry explicitly as previousState: 'cleaned' (counts = 0) with monotonic revision bump!
      if (hasRetainedPrevious) {
        await transitionCleanupState('cleaned', 'mark_previous_cleaned');
      }

      // Independently verify zero superseded docs remain
      const [afterCleanupSpools, afterCleanupLocs] = await Promise.all([
        backend.listUserSpools(userId),
        backend.listUserLocations(userId),
      ]);
      const preSpoolSet = new Set(preExistingSpoolIds);
      const preLocSet = new Set(preExistingLocationIds);
      const remainingOldSpools = afterCleanupSpools.filter((s) => preSpoolSet.has(s.id));
      const remainingOldLocs = afterCleanupLocs.filter(
        (l) => preLocSet.has(l.id) && l.id !== registryDocId
      );
      if (remainingOldSpools.length > 0 || remainingOldLocs.length > 0) {
        throw new Error(
          `Cleanup verification found ${remainingOldSpools.length} old spools and ${remainingOldLocs.length} old locations still present.`
        );
      }
    } catch (cleanupErr) {
      if (cleanupErr instanceof Error && cleanupErr.message.startsWith('SIMULATED_CRASH_')) {
        throw cleanupErr;
      }
      const errMsg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
      journal.status = 'finalizing_cleanup';
      journal.errorMessage = errMsg;
      const cleanupJournalWrite = persistAndVerifyJournal(storage, journal);
      onProgress?.(
        'completed_cleanup_pending',
        95,
        `Dataset activated and verified, but superseded cleanup interrupted (${errMsg}). Journal retained for automatic completion.`
      );
      return {
        success: true,
        status: 'completed_cleanup_pending',
        target: 'cloud',
        sessionId,
        spoolCount: stagedSpoolIds.length,
        locationCount: stagedLocationIds.length,
        highestSpoolNumber: targetHighestSpoolNumber,
        preservedNewerLiveSpools,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        datasetRevision: nextRevision,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !cleanupJournalWrite.ok || !postActJournalWrite.ok || !finJournalWrite.ok,
        error: errMsg,
      };
    }

    // Verified complete: clear journal
    const clearRes = clearAndVerifyJournal(storage);
    onProgress?.('completed', 100, `Successfully restored ${stagedSpoolIds.length} spools to Cloud Firestore.`);

    return {
      success: true,
      status: clearRes.ok ? 'completed' : 'completed_cleanup_pending',
      target: 'cloud',
      sessionId,
      spoolCount: stagedSpoolIds.length,
      locationCount: stagedLocationIds.length,
      highestSpoolNumber: targetHighestSpoolNumber,
      preservedNewerLiveSpools,
      safetyCheckpointId: checkpointId,
      safetyHash: hash,
      datasetRevision: nextRevision,
      journalPersisted: !clearRes.ok && hasReadableJournalForSession(storage, sessionId),
      journalUpdateFailed: !clearRes.ok || !postActJournalWrite.ok || !finJournalWrite.ok,
      error: clearRes.ok ? undefined : `Completed, but clearing journal failed: ${clearRes.error}`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);

    // Re-throw deliberate simulated crash errors directly WITHOUT clearing journal
    if (errMsg.startsWith('SIMULATED_CRASH_')) {
      throw err;
    }

    // CRITICAL (Audit v5 #1): Authoritatively read server registry — NEVER coerce read failure to null!
    const regRead = await readAuthoritativeDatasetRegistry(backend, userId);

    if (!regRead.ok) {
      if (activationAttempted) {
        return enterActivationStatusUnknown(
          `Commit/verification error (${errMsg}); authoritative registry read also failed (${regRead.error}).`
        );
      }
      // Even before activationAttempted, rollbackStagedCloudDocs will verify registry before deleting
      return rollbackStagedCloudDocs(errMsg, { isActivationAttempted: false });
    }

    if (regRead.registry?.activeSessionId === sessionId) {
      // Server authoritatively confirms activation DID commit (e.g., lost commit acknowledgement)!
      journal.status = 'finalizing_cleanup';
      journal.activeSessionId = sessionId;
      journal.errorMessage = errMsg;
      const updateRes = persistAndVerifyJournal(storage, journal);
      onProgress?.(
        'completed_cleanup_pending',
        88,
        `Authoritative server check confirmed session ${sessionId} activated despite transport error (${errMsg}). Journal preserved for safe verification and cleanup.`
      );
      return {
        success: true,
        status: 'completed_cleanup_pending',
        target: 'cloud',
        sessionId,
        spoolCount: stagedSpoolIds.length,
        locationCount: stagedLocationIds.length,
        highestSpoolNumber: targetHighestSpoolNumber,
        preservedNewerLiveSpools,
        safetyCheckpointId: checkpointId,
        safetyHash: hash,
        datasetRevision: regRead.registry.revision ?? baselineRevision + 1,
        journalPersisted: hasReadableJournalForSession(storage, sessionId),
        journalUpdateFailed: !updateRes.ok,
        error: errMsg,
      };
    }

    // Authoritative server proof that sessionId is NOT active -> safe to roll back staged docs
    return rollbackStagedCloudDocs(errMsg, { isActivationAttempted: activationAttempted });
  }
}

// ---------------------------------------------------------------------------
// Verified Cloud Reversion (Fixes Audit Failure #1)
// ---------------------------------------------------------------------------

/**
 * Safely reverts the active cloud dataset to the previous dataset.
 *
 * Guarantees:
 * 1. NEVER switches the registry pointer to a deleted or incomplete dataset.
 * 2. If the previous dataset is still retained and verified complete in Firestore, switches
 *    atomically (updating registry, slot map if provided, and preserving monotonic counter)
 *    and verifies actual recovered records before returning `reverted: true`.
 * 3. If the previous dataset was cleaned up or is incomplete in Firestore:
 *    - Without a verified safety checkpoint: REFUSES to switch (`reverted: false`), leaving
 *      current active inventory completely untouched.
 *    - With a verified safety checkpoint (`safetyCheckpointId` + `safetyStore`): reconstructs
 *      all spools, locations, and 9-tool slot assignments into a new isolated session,
 *      preserves the monotonic spool counter, switches atomically, and verifies recovered content.
 */
export async function revertCloudDatasetToPrevious(
  backend: FirestoreRestorationBackend,
  userId: string,
  options?: RevertCloudDatasetOptions
): Promise<RevertCloudDatasetResult> {
  // Gate 0: Production Cloud Safety Lock (Audit v5 #3)
  if (isCloudBackendBlockedBySafetyLock(backend)) {
    return {
      reverted: false,
      activeSessionId: '',
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: 0,
      restoredFromCheckpoint: false,
      blockedBySafetyLock: true,
      error: CLOUD_SAFETY_LOCK_MESSAGE,
    };
  }

  const registryDocId = getDatasetRegistryDocId(userId);
  const regRead = await readAuthoritativeDatasetRegistry(backend, userId);
  if (!regRead.ok) {
    return {
      reverted: false,
      activeSessionId: '',
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: 0,
      restoredFromCheckpoint: false,
      activationStatusUnknown: true,
      error: `Cannot revert: unable to authoritatively read dataset registry (${regRead.error}). No records were modified.`,
    };
  }

  const currentReg = regRead.registry;
  const [rawSpools, rawLocs, liveCounter, liveP3CMap] = await Promise.all([
    backend.listUserSpools(userId),
    backend.listUserLocations(userId),
    backend.getSpoolCounter(userId),
    backend.getP3CSlotMap(userId),
  ]);

  const currentCounterFloor = liveCounter?.highestSpoolNumber || 0;

  if (!currentReg) {
    return {
      reverted: false,
      activeSessionId: '',
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: 'No dataset registry found; nothing to revert.',
    };
  }

  const currentActiveSpools = filterActiveCloudSpools(rawSpools, currentReg.activeSessionId);
  const currentActiveLocs = filterActiveCloudLocations(rawLocs, currentReg.activeSessionId, registryDocId);

  const targetPrev = currentReg.previousSessionId || '';
  const candidatePrevSpools = filterActiveCloudSpools(rawSpools, targetPrev);
  const candidatePrevLocs = filterActiveCloudLocations(rawLocs, targetPrev, registryDocId);

  // Check whether the in-Firestore previous dataset is genuinely retained AND complete
  const prevIdsSet = new Set(candidatePrevSpools.map((s) => s.id));
  const prevLocIdsSet = new Set(candidatePrevLocs.map((l) => l.id));

  const expectedSpoolCountOk =
    typeof currentReg.previousSpoolCount === 'number'
      ? candidatePrevSpools.length === currentReg.previousSpoolCount
      : candidatePrevSpools.length > 0;
  const expectedLocCountOk =
    typeof currentReg.previousLocationCount === 'number'
      ? candidatePrevLocs.length === currentReg.previousLocationCount
      : true;
  const expectedSpoolIdsOk = options?.expectedPreviousSpoolIds
    ? options.expectedPreviousSpoolIds.every((id) => prevIdsSet.has(id))
    : true;
  const expectedLocIdsOk = options?.expectedPreviousLocationIds
    ? options.expectedPreviousLocationIds.every((id) => prevLocIdsSet.has(id))
    : true;

  const isRetainedAndCompleteInFirestore =
    currentReg.previousState === 'retained' &&
    candidatePrevSpools.length > 0 &&
    expectedSpoolCountOk &&
    expectedLocCountOk &&
    expectedSpoolIdsOk &&
    expectedLocIdsOk;

  // Path A: Retained and verified complete in Firestore -> atomic switch + post-switch verification
  if (isRetainedAndCompleteInFirestore) {
    const targetHighest = Math.min(
      999999,
      Math.max(
        currentCounterFloor,
        getHighestSpoolNumber(candidatePrevSpools, 0),
        getHighestSpoolNumber(currentActiveSpools, 0)
      )
    );

    let restoredSlotMap: P3CSlotMapState | null = options?.previousP3CMap || null;
    if (!restoredSlotMap && options?.safetyCheckpointId && options?.safetyStore) {
      try {
        const verifiedCp = await options.safetyStore.getVerifiedSafetyBackupById(
          options.safetyCheckpointId,
          options.safetyHash
        );
        if (verifiedCp?.backup.sharedScope.data.p3cSlotMap) {
          const oldIdToCode = new Map<string, string>();
          verifiedCp.backup.sharedScope.data.spools.forEach((s) => {
            if (s.id) oldIdToCode.set(s.id, s.spoolCode);
          });
          const codeToPrevId = new Map<string, string>();
          candidatePrevSpools.forEach((s) => codeToPrevId.set(s.spoolCode.toUpperCase(), s.id));
          restoredSlotMap = remapP3CSlotMapIds(
            verifiedCp.backup.sharedScope.data.p3cSlotMap,
            new Map<string, string>(),
            prevIdsSet,
            oldIdToCode,
            codeToPrevId
          );
        }
      } catch {
        // Ignore optional checkpoint slot map lookup error when retained dataset is already present
      }
    }

    const ts = backend.serverTimestamp();
    const hasCurrentActiveToRetain =
      currentActiveSpools.length > 0 || currentActiveLocs.length > 0;
    const nextRevision = (currentReg.revision ?? 0) + 1;
    const revertExtraOps: FirestoreWriteOp[] = [
      {
        type: 'set',
        collection: 'spoolCounters',
        id: userId,
        data: {
          userId,
          highestSpoolNumber: targetHighest,
          archiveSheetId: (liveCounter?.archiveSheetId || '').slice(0, 128),
          archiveSheetName: (liveCounter?.archiveSheetName || '').slice(0, 120),
          archiveSheetTab: (liveCounter?.archiveSheetTab || '').slice(0, 80),
          updatedAt: ts,
        },
      },
    ];

    if (restoredSlotMap) {
      revertExtraOps.push({
        type: 'set',
        collection: 'p3cSlotMaps',
        id: userId,
        data: buildP3CSlotMapFirestorePayload(userId, restoredSlotMap, ts),
      });
    }

    if (backend.updateDatasetRegistryTransaction) {
      await backend.updateDatasetRegistryTransaction({
        userId,
        expectedActiveSessionId: currentReg.activeSessionId,
        label: 'revert_registry',
        extraOps: revertExtraOps,
        buildNextState: (liveReg) => ({
          activeSessionId: targetPrev,
          previousSessionId: hasCurrentActiveToRetain ? currentReg.activeSessionId : '',
          previousState: hasCurrentActiveToRetain ? 'retained' : 'none',
          previousSpoolCount: hasCurrentActiveToRetain ? currentActiveSpools.length : 0,
          previousLocationCount: hasCurrentActiveToRetain ? currentActiveLocs.length : 0,
          stagingSessionId: '',
          activatedAt: new Date().toISOString(),
          status: 'reverted',
          revision: (liveReg?.revision ?? currentReg.revision ?? 0) + 1,
        }),
      });
    } else {
      const revertState: DatasetRegistryState = {
        activeSessionId: targetPrev,
        previousSessionId: hasCurrentActiveToRetain ? currentReg.activeSessionId : '',
        previousState: hasCurrentActiveToRetain ? 'retained' : 'none',
        previousSpoolCount: hasCurrentActiveToRetain ? currentActiveSpools.length : 0,
        previousLocationCount: hasCurrentActiveToRetain ? currentActiveLocs.length : 0,
        stagingSessionId: '',
        activatedAt: new Date().toISOString(),
        status: 'reverted',
        revision: nextRevision,
      };
      await backend.commitBatch(
        [
          {
            type: 'set',
            collection: DATASET_REGISTRY_COLLECTION,
            id: userId,
            data: buildDatasetRegistryFirestorePayload(userId, revertState, {
              createdAt: ts,
              updatedAt: ts,
            }),
          },
          ...revertExtraOps,
        ],
        'revert_registry'
      );
    }

    // Independently verify actual recovered content in Firestore (Audit v5 #1: never swallow read failures)
    const verifiedRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
    if (!verifiedRegRead.ok) {
      return {
        reverted: false,
        activeSessionId: currentReg.activeSessionId,
        restoredSpoolCount: 0,
        restoredLocationCount: 0,
        highestSpoolNumber: currentCounterFloor,
        restoredFromCheckpoint: false,
        activationStatusUnknown: true,
        error: `Activation status unknown after revert commit: unable to verify dataset registry (${verifiedRegRead.error}). No destructive cleanup was performed.`,
      };
    }

    const verifiedReg = verifiedRegRead.registry;
    const [verifiedSpoolsRaw, verifiedLocsRaw, verifiedCounter] = await Promise.all([
      backend.listUserSpools(userId),
      backend.listUserLocations(userId),
      backend.getSpoolCounter(userId),
    ]);

    const verifiedActiveSpools = filterActiveCloudSpools(verifiedSpoolsRaw, verifiedReg?.activeSessionId);
    const verifiedActiveLocs = filterActiveCloudLocations(
      verifiedLocsRaw,
      verifiedReg?.activeSessionId,
      registryDocId
    );
    const verifiedHighest = verifiedCounter?.highestSpoolNumber ?? 0;

    const ok =
      verifiedReg !== null &&
      verifiedReg.activeSessionId === targetPrev &&
      verifiedActiveSpools.length === candidatePrevSpools.length &&
      verifiedActiveSpools.length > 0 &&
      verifiedActiveLocs.length === candidatePrevLocs.length &&
      verifiedHighest >= currentCounterFloor;

    return {
      reverted: ok,
      activeSessionId: verifiedReg?.activeSessionId ?? currentReg.activeSessionId,
      restoredSpoolCount: verifiedActiveSpools.length,
      restoredLocationCount: verifiedActiveLocs.length,
      highestSpoolNumber: verifiedHighest,
      restoredFromCheckpoint: false,
      error: ok ? undefined : 'Post-revert content verification failed.',
    };
  }

  // Path B: Previous dataset in Firestore was cleaned up or is incomplete!
  // NEVER switch the registry pointer to a deleted/empty dataset!
  if (!options?.safetyCheckpointId || !options?.safetyStore) {
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error:
        'Cannot revert: previous dataset in Firestore was cleaned up or is incomplete, and no verified safety checkpoint was provided for reconstruction.',
    };
  }

  // Reconstruct complete previous dataset from verified safety checkpoint into a fresh isolated session
  let verifiedCheckpoint: { backup: SpoolVaultBackupV1; hash: string } | null = null;
  try {
    verifiedCheckpoint = await options.safetyStore.getVerifiedSafetyBackupById(
      options.safetyCheckpointId,
      options.safetyHash
    );
  } catch (err) {
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: `Cannot revert: safety checkpoint verification failed (${
        err instanceof Error ? err.message : String(err)
      }).`,
    };
  }

  if (!verifiedCheckpoint) {
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: `Cannot revert: safety checkpoint "${options.safetyCheckpointId}" not found.`,
    };
  }

  const cpBackup = verifiedCheckpoint.backup;
  const cpSpools = cpBackup.sharedScope.data.spools || [];
  const cpLocations = (cpBackup.sharedScope.data.locations || []).filter(
    (l) => !isDatasetRegistryLocationDoc(l, registryDocId)
  );
  const cpCounter = cpBackup.sharedScope.data.spoolCounter;
  const cpSlotMap = cpBackup.sharedScope.data.p3cSlotMap || liveP3CMap;

  if (cpSpools.length === 0) {
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: 'Cannot revert: safety checkpoint contains zero spools.',
    };
  }

  const cpDuplicateCodes = findDuplicateSpoolCodesInList(cpSpools);
  if (cpDuplicateCodes.length > 0) {
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: `Cannot revert: safety checkpoint contains duplicate spool code(s) (${cpDuplicateCodes.slice(0, 5).join(', ')}).`,
    };
  }

  const revertSessionId = makeCloudSessionId();
  const fallbackDeviceLabel =
    options.currentDevice || cpBackup.sourceWorkstation || 'Mac Mini M4 (Desktop)';
  const oldIdToNewId = new Map<string, string>();
  const oldIdToCode = new Map<string, string>();
  const codeToNewId = new Map<string, string>();
  const stagedSpoolIds: string[] = [];
  const stagedLocIds: string[] = [];
  const stageOps: FirestoreWriteOp[] = [];

  cpSpools.forEach((s, idx) => {
    const newId = makeStagedSpoolId(revertSessionId, idx + 1);
    stagedSpoolIds.push(newId);
    if (s.id) {
      oldIdToNewId.set(s.id, newId);
      oldIdToCode.set(s.id, s.spoolCode);
    }
    codeToNewId.set(s.spoolCode.toUpperCase(), newId);
    const clean = sanitizeSpoolInput(
      {
        ...s,
        lastModifiedByDevice: resolvePreservedWorkstationAttribution(
          s.lastModifiedByDevice,
          fallbackDeviceLabel
        ),
      },
      idx + 1
    );
    const ts = backend.serverTimestamp();
    stageOps.push({
      type: 'set',
      collection: 'spools',
      id: newId,
      data: {
        ...clean,
        userId,
        createdAt: ts,
        updatedAt: ts,
      },
    });
    stageOps.push({
      type: 'set',
      collection: SPOOL_CODE_LOCKS_COLLECTION,
      id: makeSpoolCodeLockId(userId, revertSessionId, clean.spoolCode),
      data: buildSpoolCodeLockFirestorePayload(
        {
          userId,
          sessionId: revertSessionId,
          spoolCodeNormalized: normalizeSpoolCodeKey(clean.spoolCode),
          spoolId: newId,
          active: true,
        },
        { createdAt: ts, updatedAt: ts }
      ),
    });
  });

  cpLocations.forEach((loc, idx) => {
    const newLocId = makeStagedLocationId(revertSessionId, idx + 1);
    stagedLocIds.push(newLocId);
    const ts = backend.serverTimestamp();
    stageOps.push({
      type: 'set',
      collection: 'locations',
      id: newLocId,
      data: {
        userId,
        name: String(loc.name || `Location ${idx + 1}`).trim().slice(0, 80),
        category: loc.category === 'hardware' ? 'hardware' : 'shelf',
        subtitle: String(loc.subtitle || '').slice(0, 160),
        slotCount: Math.max(0, Math.min(16, Math.floor(Number(loc.slotCount ?? 0) || 0))),
        createdAt: ts,
        updatedAt: ts,
      },
    });
  });

  const targetHighest = Math.min(
    999999,
    Math.max(
      currentCounterFloor,
      cpCounter?.highestSpoolNumber || 0,
      getHighestSpoolNumber(cpSpools, 0),
      getHighestSpoolNumber(currentActiveSpools, 0)
    )
  );

  const remappedSlotMap = cpSlotMap
    ? remapP3CSlotMapIds(cpSlotMap, oldIdToNewId, new Set(stagedSpoolIds), oldIdToCode, codeToNewId)
    : null;

  let revertActivationAttempted = false;
  let revertStagingAuthorized = false;

  try {
    // Authorise revert stagingSessionId transactionally before writing staged docs
    if (backend.updateDatasetRegistryTransaction) {
      await backend.updateDatasetRegistryTransaction({
        userId,
        expectedActiveSessionId: currentReg.activeSessionId,
        label: 'revert_begin_staging',
        buildNextState: (liveReg) => ({
          activeSessionId: liveReg?.activeSessionId ?? currentReg.activeSessionId,
          previousSessionId: liveReg?.previousSessionId ?? currentReg.previousSessionId,
          previousState: liveReg?.previousState ?? currentReg.previousState ?? 'none',
          previousSpoolCount: liveReg?.previousState === 'retained' ? (liveReg.previousSpoolCount ?? 0) : 0,
          previousLocationCount: liveReg?.previousState === 'retained' ? (liveReg.previousLocationCount ?? 0) : 0,
          stagingSessionId: revertSessionId,
          activatedAt: liveReg?.activatedAt || currentReg.activatedAt,
          status: liveReg?.status || currentReg.status,
          revision: (liveReg?.revision ?? currentReg.revision ?? 0) + 1,
        }),
      });
    } else {
      const authTs = backend.serverTimestamp();
      const stageState: DatasetRegistryState = {
        ...currentReg,
        stagingSessionId: revertSessionId,
        revision: (currentReg.revision ?? 0) + 1,
      };
      await backend.commitBatch(
        [
          {
            type: 'set',
            collection: DATASET_REGISTRY_COLLECTION,
            id: userId,
            data: buildDatasetRegistryFirestorePayload(userId, stageState, {
              createdAt: authTs,
              updatedAt: authTs,
            }),
          },
        ],
        'revert_begin_staging'
      );
    }
    revertStagingAuthorized = true;

    // Stage reconstructed dataset in isolated namespace
    await commitChunkedOps(backend, stageOps, 'revert_stage');

    // Independently verify every reconstructed spool & location exists before switching
    const [checkSpools, checkLocs] = await Promise.all([
      backend.listUserSpools(userId),
      backend.listUserLocations(userId),
    ]);
    const checkSpoolIds = new Set(checkSpools.map((s) => s.id));
    const checkLocIds = new Set(checkLocs.map((l) => l.id));
    if (
      stagedSpoolIds.some((id) => !checkSpoolIds.has(id)) ||
      stagedLocIds.some((id) => !checkLocIds.has(id))
    ) {
      throw new Error('Reconstructed checkpoint dataset failed pre-activation verification.');
    }

    // Atomically activate reconstructed dataset (retaining currentActiveSpools as previous dataset!)
    const ts = backend.serverTimestamp();
    const hasCurrentActiveToRetain =
      currentActiveSpools.length > 0 || currentActiveLocs.length > 0;
    const activateExtraOps: FirestoreWriteOp[] = [
      {
        type: 'set',
        collection: 'spoolCounters',
        id: userId,
        data: {
          userId,
          highestSpoolNumber: targetHighest,
          archiveSheetId: (cpCounter?.archiveSheetId || liveCounter?.archiveSheetId || '').slice(0, 128),
          archiveSheetName: (cpCounter?.archiveSheetName || liveCounter?.archiveSheetName || '').slice(0, 120),
          archiveSheetTab: (cpCounter?.archiveSheetTab || liveCounter?.archiveSheetTab || '').slice(0, 80),
          updatedAt: ts,
        },
      },
    ];
    if (remappedSlotMap) {
      activateExtraOps.push({
        type: 'set',
        collection: 'p3cSlotMaps',
        id: userId,
        data: buildP3CSlotMapFirestorePayload(userId, remappedSlotMap, ts),
      });
    }

    revertActivationAttempted = true;
    if (backend.updateDatasetRegistryTransaction) {
      await backend.updateDatasetRegistryTransaction({
        userId,
        expectedActiveSessionId: currentReg.activeSessionId,
        label: 'revert_activate_checkpoint',
        extraOps: activateExtraOps,
        buildNextState: (liveReg) => ({
          activeSessionId: revertSessionId,
          previousSessionId: hasCurrentActiveToRetain ? currentReg.activeSessionId : '',
          previousState: hasCurrentActiveToRetain ? 'retained' : 'none',
          previousSpoolCount: hasCurrentActiveToRetain ? currentActiveSpools.length : 0,
          previousLocationCount: hasCurrentActiveToRetain ? currentActiveLocs.length : 0,
          stagingSessionId: '',
          activatedAt: new Date().toISOString(),
          status: 'reverted',
          revision: (liveReg?.revision ?? currentReg.revision ?? 0) + 1,
        }),
      });
    } else {
      const preActReg = await readAuthoritativeDatasetRegistry(backend, userId);
      const nextRevision = ((preActReg.ok ? preActReg.registry?.revision : currentReg.revision) ?? 0) + 1;
      const activateState: DatasetRegistryState = {
        activeSessionId: revertSessionId,
        previousSessionId: hasCurrentActiveToRetain ? currentReg.activeSessionId : '',
        previousState: hasCurrentActiveToRetain ? 'retained' : 'none',
        previousSpoolCount: hasCurrentActiveToRetain ? currentActiveSpools.length : 0,
        previousLocationCount: hasCurrentActiveToRetain ? currentActiveLocs.length : 0,
        stagingSessionId: '',
        activatedAt: new Date().toISOString(),
        status: 'reverted',
        revision: nextRevision,
      };
      await backend.commitBatch(
        [
          {
            type: 'set',
            collection: DATASET_REGISTRY_COLLECTION,
            id: userId,
            data: buildDatasetRegistryFirestorePayload(userId, activateState, {
              createdAt: ts,
              updatedAt: ts,
            }),
          },
          ...activateExtraOps,
        ],
        'revert_activate_checkpoint'
      );
    }

    // Independently verify actual recovered content in Firestore (Audit v5 #1)
    const verRegRead = await readAuthoritativeDatasetRegistry(backend, userId);
    if (!verRegRead.ok) {
      return {
        reverted: false,
        activeSessionId: currentReg.activeSessionId,
        restoredSpoolCount: 0,
        restoredLocationCount: 0,
        highestSpoolNumber: currentCounterFloor,
        restoredFromCheckpoint: false,
        activationStatusUnknown: true,
        error: `Activation status unknown after checkpoint revert commit: unable to verify dataset registry (${verRegRead.error}). Reconstructed records and previous dataset preserved.`,
      };
    }

    const verReg = verRegRead.registry;
    const [verSpoolsRaw, verLocsRaw, verCounter] = await Promise.all([
      backend.listUserSpools(userId),
      backend.listUserLocations(userId),
      backend.getSpoolCounter(userId),
    ]);
    const verActiveSpools = filterActiveCloudSpools(verSpoolsRaw, verReg?.activeSessionId);
    const verActiveLocs = filterActiveCloudLocations(verLocsRaw, verReg?.activeSessionId, registryDocId);
    const verCodes = new Set(verActiveSpools.map((s) => s.spoolCode.toUpperCase()));
    const allCpCodesRecovered = cpSpools.every((s) => verCodes.has(s.spoolCode.toUpperCase()));
    const verHighest = verCounter?.highestSpoolNumber ?? 0;

    const verifiedOk =
      verReg !== null &&
      verReg.activeSessionId === revertSessionId &&
      verActiveSpools.length === cpSpools.length &&
      verActiveLocs.length === cpLocations.length &&
      allCpCodesRecovered &&
      verHighest >= currentCounterFloor;

    return {
      reverted: verifiedOk,
      activeSessionId: verReg?.activeSessionId ?? currentReg.activeSessionId,
      restoredSpoolCount: verActiveSpools.length,
      restoredLocationCount: verActiveLocs.length,
      highestSpoolNumber: verHighest,
      restoredFromCheckpoint: true,
      error: verifiedOk ? undefined : 'Post-reconstruction content verification failed.',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);

    // CRITICAL (Audit v5 #1): NEVER delete staged revert docs unless server authoritatively confirms
    // revertSessionId is NOT active!
    const regCheck = await readAuthoritativeDatasetRegistry(backend, userId);
    if (!regCheck.ok || regCheck.registry?.activeSessionId === revertSessionId) {
      return {
        reverted: false,
        activeSessionId: regCheck.ok ? (regCheck.registry?.activeSessionId ?? currentReg.activeSessionId) : currentReg.activeSessionId,
        restoredSpoolCount: 0,
        restoredLocationCount: 0,
        highestSpoolNumber: currentCounterFloor,
        restoredFromCheckpoint: false,
        activationStatusUnknown: !regCheck.ok || revertActivationAttempted,
        error: !regCheck.ok
          ? `Activation status unknown during checkpoint revert (${errMsg}); registry check failed (${regCheck.error}). All destructive cleanup suspended.`
          : `Checkpoint revert activated session ${revertSessionId} on server before post-activation error (${errMsg}). Active records preserved.`,
      };
    }

    // Server authoritatively confirmed revertSessionId is NOT active -> safe to clean staged revert docs
    if (revertStagingAuthorized) {
      const cleanupRevertOps: FirestoreWriteOp[] = [
        ...stagedSpoolIds.map((id) => ({ type: 'delete' as const, collection: 'spools' as const, id })),
        ...stagedLocIds.map((id) => ({ type: 'delete' as const, collection: 'locations' as const, id })),
      ];
      try {
        await commitChunkedOps(backend, cleanupRevertOps, 'revert_stage_rollback');
        if (backend.updateDatasetRegistryTransaction) {
          await backend.updateDatasetRegistryTransaction({
            userId,
            label: 'revert_clear_staging',
            buildNextState: (liveReg) => {
              if (!liveReg || liveReg.activeSessionId === revertSessionId) {
                throw new Error('Cannot clear revert stagingSessionId: session active or registry missing.');
              }
              return {
                ...liveReg,
                stagingSessionId: liveReg.stagingSessionId === revertSessionId ? '' : (liveReg.stagingSessionId ?? ''),
                revision: (liveReg.revision ?? 0) + 1,
              };
            },
          });
        }
      } catch {
        // Best-effort cleanup of isolated unactivated staged docs
      }
    }
    return {
      reverted: false,
      activeSessionId: currentReg.activeSessionId,
      restoredSpoolCount: 0,
      restoredLocationCount: 0,
      highestSpoolNumber: currentCounterFloor,
      restoredFromCheckpoint: false,
      error: `Checkpoint reconstruction failed: ${errMsg}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Genuine Crash Recovery Engines (Fixes Review Finding #3 & Audit Failure #3)
// ---------------------------------------------------------------------------

/**
 * Recovers an interrupted local restoration on app startup or manual retry.
 * NEVER clears the journal unless the resulting storage state is independently verified!
 */
export async function recoverInterruptedLocalRestoration(
  journal: RestoreJournal,
  options?: {
    storage?: Storage;
    safetyStore?: SafetyBackupStore;
    currentDevice?: WorkstationProfile;
  }
): Promise<CrashRecoveryResult> {
  const storage = options?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const safetyStore = options?.safetyStore ?? indexedDbSafetyBackupStore;

  if (!storage) {
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'manual_intervention_required',
      message: 'Local storage is unavailable; restoration journal preserved.',
      safetyCheckpointId: journal.safetyCheckpointId,
    };
  }

  // Case 1: Journal was already verified rolled back — re-verify every key checksum before clearing
  if (journal.status === 'failed_rolled_back' && journal.rollbackVerified && journal.preRestoreKeyChecksums) {
    const allMatch = ALL_LOCAL_RESTORE_KEY_LIST.every((key) => {
      const val = storage.getItem(key);
      const actualHash = val === null ? null : computeBackupChecksum(val);
      return actualHash === journal.preRestoreKeyChecksums![key];
    });
    if (allMatch) {
      const clearRes = clearAndVerifyJournal(storage);
      return {
        hadPendingJournal: true,
        recovered: true,
        journalCleared: clearRes.ok,
        action: 'verified_clean_rollback',
        message: 'Previous local restoration failed and original data was independently verified intact.',
        safetyCheckpointId: journal.safetyCheckpointId,
      };
    }
  }

  // Case 2: Interrupted during finalizing_cleanup AFTER all target writes succeeded — verify target checksums!
  if (journal.status === 'finalizing_cleanup' && journal.targetKeyChecksums) {
    const allTargetMatch = ALL_LOCAL_RESTORE_KEY_LIST.every((key) => {
      const val = storage.getItem(key);
      const actualHash = val === null ? null : computeBackupChecksum(val);
      return actualHash === journal.targetKeyChecksums![key];
    });
    if (allTargetMatch) {
      const clearRes = clearAndVerifyJournal(storage);
      return {
        hadPendingJournal: true,
        recovered: true,
        journalCleared: clearRes.ok,
        action: 'verified_completed_local',
        message: 'Previous local restoration completed before interruption; all storage keys verified intact.',
        safetyCheckpointId: journal.safetyCheckpointId,
      };
    }
  }

  // Case 3: Interrupted mid-write OR rollback was incomplete -> restore from verified IndexedDB safety checkpoint!
  if (!journal.safetyCheckpointId) {
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'manual_intervention_required',
      message: 'Interrupted restoration journal has no safety checkpoint ID. Journal preserved for manual inspection.',
    };
  }

  try {
    const verified = await safetyStore.getVerifiedSafetyBackupById(
      journal.safetyCheckpointId,
      journal.safetyBackupHash || undefined
    );
    if (!verified) {
      return {
        hadPendingJournal: true,
        recovered: false,
        journalCleared: false,
        action: 'manual_intervention_required',
        message: `Safety checkpoint "${journal.safetyCheckpointId}" could not be found in IndexedDB. Journal preserved.`,
        safetyCheckpointId: journal.safetyCheckpointId,
      };
    }

    const snap = verified.backup;
    const checkpointFallbackDevice =
      options?.currentDevice || snap.sourceWorkstation || 'Mac Mini M4 (Desktop)';
    const recoveredSpools = (snap.sharedScope.data.spools || []).map((s) => ({
      ...s,
      lastModifiedByDevice: resolvePreservedWorkstationAttribution(
        s.lastModifiedByDevice,
        checkpointFallbackDevice
      ),
    }));
    const restoreWrites: Array<{ key: string; value: string; checksum: string }> = [
      { key: LOCAL_RESTORE_KEYS.spools, value: JSON.stringify(recoveredSpools), checksum: '' },
      { key: LOCAL_RESTORE_KEYS.locations, value: JSON.stringify(snap.sharedScope.data.locations || []), checksum: '' },
      { key: LOCAL_RESTORE_KEYS.usageLog, value: JSON.stringify(snap.workstationScope?.data?.usageLog || []), checksum: '' },
      { key: LOCAL_RESTORE_KEYS.spoolCounter, value: JSON.stringify(snap.sharedScope.data.spoolCounter), checksum: '' },
      { key: LOCAL_RESTORE_KEYS.p3cSlotMap, value: JSON.stringify(snap.sharedScope.data.p3cSlotMap), checksum: '' },
      {
        key: LOCAL_RESTORE_KEYS.costConfig,
        value: JSON.stringify(
          snap.workstationScope?.data?.costConfig || { brandMaterialDefaults: {}, spoolPriceOverrides: {} }
        ),
        checksum: '',
      },
    ].map((item) => ({ ...item, checksum: computeBackupChecksum(item.value) }));

    for (const entry of restoreWrites) {
      storage.setItem(entry.key, entry.value);
    }
    for (const entry of restoreWrites) {
      const readBack = storage.getItem(entry.key);
      if (readBack === null || computeBackupChecksum(readBack) !== entry.checksum) {
        throw new Error(`Verification failed after restoring key "${entry.key}" from safety checkpoint.`);
      }
    }

    const clearRes = clearAndVerifyJournal(storage);
    return {
      hadPendingJournal: true,
      recovered: true,
      journalCleared: clearRes.ok,
      action: 'restored_from_safety_checkpoint',
      message: `Recovered interrupted restoration from verified safety checkpoint ${journal.safetyCheckpointId} (${snap.sharedScope.data.spools.length} spools restored and verified).`,
      safetyCheckpointId: journal.safetyCheckpointId,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'manual_intervention_required',
      message: `Automatic recovery from safety checkpoint ${journal.safetyCheckpointId} failed (${errMsg}). Journal preserved.`,
      safetyCheckpointId: journal.safetyCheckpointId,
      error: errMsg,
    };
  }
}

/**
 * Recovers an interrupted cloud Firestore restoration on app startup or manual retry.
 *
 * Strict Safety Guarantees (Fixes Audit Failure #3):
 * 1. NEVER uses record-count inequality alone to justify destructive recovery.
 * 2. Verifies exact expected record identities (`stagedDocIds` and `stagedLocationIds`)
 *    and explicitly distinguishes concurrent post-activation additions from missing records.
 * 3. Preserves all concurrent edits/additions to the active session.
 * 4. Requires explicit manual intervention when recovery is ambiguous (e.g., missing expected
 *    records alongside concurrent additions, or missing records after finalization started).
 * 5. Verifies the previous dataset is 100% complete in Firestore BEFORE ever attempting reversion.
 */
export async function recoverInterruptedCloudRestoration(
  journal: RestoreJournal,
  backend: FirestoreRestorationBackend,
  currentUserId: string | null,
  options?: {
    storage?: Storage;
    safetyStore?: SafetyBackupStore;
    currentDevice?: WorkstationProfile;
  }
): Promise<CrashRecoveryResult> {
  const storage = options?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);

  // Gate 0: Production Cloud Safety Lock (Audit v5 #3)
  if (isCloudBackendBlockedBySafetyLock(backend)) {
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'blocked_cloud_safety_lock',
      message: CLOUD_SAFETY_LOCK_MESSAGE,
      safetyCheckpointId: journal.safetyCheckpointId,
    };
  }

  if (!currentUserId || (journal.userId && journal.userId !== currentUserId)) {
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'waiting_for_auth',
      message: 'Pending cloud restoration recovery is waiting for the matching signed-in account. Journal preserved.',
      safetyCheckpointId: journal.safetyCheckpointId,
    };
  }

  const registryDocId = getDatasetRegistryDocId(currentUserId);

  // CRITICAL (Audit v5 #1): Authoritatively verify server dataset registry FIRST!
  // NEVER interpret an unsuccessful registry read as `!wasActivated`!
  const regRead = await readAuthoritativeDatasetRegistry(backend, currentUserId);
  if (!regRead.ok) {
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'activation_status_unknown',
      message: `Activation status unknown during cloud recovery: unable to authoritatively read dataset registry (${regRead.error}). All destructive operations suspended and recovery journal preserved.`,
      safetyCheckpointId: journal.safetyCheckpointId,
      error: regRead.error,
    };
  }

  const liveReg = regRead.registry;

  try {
    const [rawSpools, rawLocs] = await Promise.all([
      backend.listUserSpools(currentUserId),
      backend.listUserLocations(currentUserId),
    ]);

    const wasActivated = liveReg?.activeSessionId === journal.sessionId;

    if (!wasActivated) {
      // Branch A: Authoritatively proven crash occurred BEFORE atomic activation -> clean ONLY orphaned staged docs!
      const orphanedSpools = rawSpools.filter((s) => s.id.startsWith(`rs_${journal.sessionId}_`));
      const orphanedLocs = rawLocs.filter((l) => l.id.startsWith(`rl_${journal.sessionId}_`));

      const deleteOps: FirestoreWriteOp[] = [
        ...orphanedSpools.map((s) => ({ type: 'delete' as const, collection: 'spools' as const, id: s.id })),
        ...orphanedLocs.map((l) => ({ type: 'delete' as const, collection: 'locations' as const, id: l.id })),
      ];

      // Ensure stagingSessionId authorizes cleanup of these orphaned docs if needed
      let needClearStaging = liveReg?.stagingSessionId === journal.sessionId;
      if (deleteOps.length > 0 && !needClearStaging && liveReg?.previousSessionId !== journal.sessionId) {
        if (backend.updateDatasetRegistryTransaction) {
          await backend.updateDatasetRegistryTransaction({
            userId: currentUserId,
            label: 'recovery_authorize_orphan_cleanup',
            buildNextState: (curReg) => ({
              activeSessionId: curReg?.activeSessionId || '',
              previousSessionId: curReg?.previousSessionId || '',
              previousState: curReg?.previousState ?? 'none',
              previousSpoolCount: curReg?.previousState === 'retained' ? (curReg.previousSpoolCount ?? 0) : 0,
              previousLocationCount: curReg?.previousState === 'retained' ? (curReg.previousLocationCount ?? 0) : 0,
              stagingSessionId: journal.sessionId,
              activatedAt: curReg?.activatedAt || new Date().toISOString(),
              status: curReg?.status || 'active',
              revision: (curReg?.revision ?? 0) + 1,
            }),
          });
          needClearStaging = true;
        }
      }

      await commitChunkedOps(backend, deleteOps, 'recovery_clean_orphaned_staging');

      if (needClearStaging) {
        if (backend.updateDatasetRegistryTransaction) {
          await backend.updateDatasetRegistryTransaction({
            userId: currentUserId,
            label: 'recovery_clear_staging_session',
            buildNextState: (curReg) => {
              if (!curReg || curReg.activeSessionId === journal.sessionId) {
                throw new Error('Cannot clear stagingSessionId during recovery: session active or registry missing.');
              }
              return {
                activeSessionId: curReg.activeSessionId,
                previousSessionId: curReg.previousSessionId,
                previousState: curReg.previousState ?? 'none',
                previousSpoolCount: curReg.previousSpoolCount ?? 0,
                previousLocationCount: curReg.previousLocationCount ?? 0,
                stagingSessionId: curReg.stagingSessionId === journal.sessionId ? '' : (curReg.stagingSessionId ?? ''),
                activatedAt: curReg.activatedAt,
                status: curReg.status,
                revision: (curReg.revision ?? 0) + 1,
              };
            },
          });
        } else if (liveReg) {
          const clearTs = backend.serverTimestamp();
          await backend.commitBatch(
            [
              {
                type: 'set',
                collection: DATASET_REGISTRY_COLLECTION,
                id: currentUserId,
                data: buildDatasetRegistryFirestorePayload(
                  currentUserId,
                  {
                    ...liveReg,
                    stagingSessionId: '',
                    revision: (liveReg.revision ?? 0) + 1,
                  },
                  { createdAt: clearTs, updatedAt: clearTs }
                ),
              },
            ],
            'recovery_clear_staging_session'
          );
        }
      }

      const [verifySpools, verifyLocs] = await Promise.all([
        backend.listUserSpools(currentUserId),
        backend.listUserLocations(currentUserId),
      ]);
      const leftoverSpools = verifySpools.filter((s) => s.id.startsWith(`rs_${journal.sessionId}_`));
      const leftoverLocs = verifyLocs.filter((l) => l.id.startsWith(`rl_${journal.sessionId}_`));
      if (leftoverSpools.length > 0 || leftoverLocs.length > 0) {
        throw new Error(
          `Orphaned staging cleanup incomplete (${leftoverSpools.length} spools, ${leftoverLocs.length} locations remaining).`
        );
      }

      const cleared = storage ? clearAndVerifyJournal(storage).ok : true;
      return {
        hadPendingJournal: true,
        recovered: true,
        journalCleared: cleared,
        action: 'cleaned_orphaned_staging',
        message: `Cleaned up ${deleteOps.length} orphaned staged cloud record(s) from interrupted session ${journal.sessionId}. Live cloud inventory remained untouched.`,
        safetyCheckpointId: journal.safetyCheckpointId,
        cleanedDocsCount: deleteOps.length,
      };
    }

    // Branch B: Atomic activation DID commit before crash!
    // Identity-based verification (NEVER raw count inequality!)
    const activeSpools = filterActiveCloudSpools(rawSpools, journal.sessionId);
    const activeLocs = filterActiveCloudLocations(rawLocs, journal.sessionId, registryDocId);

    const activeSpoolIdSet = new Set(activeSpools.map((s) => s.id));
    const activeLocIdSet = new Set(activeLocs.map((l) => l.id));

    const expectedSpoolIds = journal.stagedDocIds || [];
    const expectedLocIds = journal.stagedLocationIds || [];
    const expectedSpoolIdSet = new Set(expectedSpoolIds);
    const expectedLocIdSet = new Set(expectedLocIds);

    const missingExpectedSpoolIds = expectedSpoolIds.filter((id) => !activeSpoolIdSet.has(id));
    const missingExpectedLocIds = expectedLocIds.filter((id) => !activeLocIdSet.has(id));
    const concurrentlyAddedSpoolIds = activeSpools
      .map((s) => s.id)
      .filter((id) => !expectedSpoolIdSet.has(id));
    const concurrentlyAddedLocIds = activeLocs
      .map((l) => l.id)
      .filter((id) => !expectedLocIdSet.has(id));

    // Case B1: ALL expected staged identities are present! (Even if concurrent additions occurred!)
    if (missingExpectedSpoolIds.length === 0 && missingExpectedLocIds.length === 0) {
      const preSpoolSet = new Set(journal.preExistingDocIds || []);
      const preLocSet = new Set(journal.preExistingLocationIds || []);
      const remainingOldSpools = rawSpools.filter(
        (s) => preSpoolSet.has(s.id) && !s.id.startsWith(`rs_${journal.sessionId}_`)
      );
      const remainingOldLocs = rawLocs.filter(
        (l) => preLocSet.has(l.id) && l.id !== registryDocId && !l.id.startsWith(`rl_${journal.sessionId}_`)
      );

      const cleanupOps: FirestoreWriteOp[] = [
        ...remainingOldSpools.map((s) => ({ type: 'delete' as const, collection: 'spools' as const, id: s.id })),
        ...remainingOldLocs.map((l) => ({ type: 'delete' as const, collection: 'locations' as const, id: l.id })),
      ];

      const hadPreviousDataset =
        (journal.preExistingDocIds || []).length > 0 ||
        (journal.preExistingLocationIds || []).length > 0;

      const setRecoveryPreviousState = async (
        targetState: 'cleaning' | 'cleaned',
        txLabel: string
      ): Promise<void> => {
        if (backend.updateDatasetRegistryTransaction) {
          await backend.updateDatasetRegistryTransaction({
            userId: currentUserId,
            expectedActiveSessionId: journal.sessionId,
            label: txLabel,
            buildNextState: (curReg) => ({
              activeSessionId: journal.sessionId,
              previousSessionId: hadPreviousDataset ? journal.previousSessionId || '' : '',
              previousState: hadPreviousDataset ? targetState : 'none',
              previousSpoolCount: 0,
              previousLocationCount: 0,
              stagingSessionId: curReg?.stagingSessionId ?? '',
              activatedAt: curReg?.activatedAt || liveReg?.activatedAt || new Date().toISOString(),
              status: 'active',
              revision: (curReg?.revision ?? liveReg?.revision ?? 0) + 1,
            }),
          });
        } else {
          const curRegRead = await readAuthoritativeDatasetRegistry(backend, currentUserId);
          const baseRev = (curRegRead.ok ? curRegRead.registry?.revision : liveReg?.revision) ?? 0;
          const nextState: DatasetRegistryState = {
            activeSessionId: journal.sessionId,
            previousSessionId: hadPreviousDataset ? journal.previousSessionId || '' : '',
            previousState: hadPreviousDataset ? targetState : 'none',
            previousSpoolCount: 0,
            previousLocationCount: 0,
            stagingSessionId: (curRegRead.ok ? curRegRead.registry?.stagingSessionId : liveReg?.stagingSessionId) ?? '',
            activatedAt: liveReg?.activatedAt || new Date().toISOString(),
            status: 'active',
            revision: baseRev + 1,
          };
          const ts = backend.serverTimestamp();
          await backend.commitBatch(
            [
              {
                type: 'set',
                collection: DATASET_REGISTRY_COLLECTION,
                id: currentUserId,
                data: buildDatasetRegistryFirestorePayload(currentUserId, nextState, {
                  createdAt: ts,
                  updatedAt: ts,
                }),
              },
            ],
            txLabel
          );
        }
      };

      // Authorise cleanup transition (retained -> cleaning) BEFORE deleting superseded docs
      if (hadPreviousDataset && cleanupOps.length > 0 && liveReg?.previousState === 'retained') {
        await setRecoveryPreviousState('cleaning', 'recovery_begin_cleanup');
      }

      await commitChunkedOps(backend, cleanupOps, 'recovery_resume_cleanup');

      // Update registry to explicitly mark previousState: 'cleaned' (counts = 0) with monotonic revision bump!
      if (hadPreviousDataset && liveReg?.previousState !== 'cleaned') {
        await setRecoveryPreviousState('cleaned', 'recovery_mark_previous_cleaned');
      }

      // Independently verify superseded cleanup AND verify all active + concurrently added records remain intact!
      const [postSpools, postLocs] = await Promise.all([
        backend.listUserSpools(currentUserId),
        backend.listUserLocations(currentUserId),
      ]);
      const stillOldSpools = postSpools.filter(
        (s) => preSpoolSet.has(s.id) && !s.id.startsWith(`rs_${journal.sessionId}_`)
      );
      const stillOldLocs = postLocs.filter(
        (l) => preLocSet.has(l.id) && l.id !== registryDocId && !l.id.startsWith(`rl_${journal.sessionId}_`)
      );
      const postActiveIdSet = new Set(
        filterActiveCloudSpools(postSpools, journal.sessionId).map((s) => s.id)
      );
      const allExpectedStillIntact = expectedSpoolIds.every((id) => postActiveIdSet.has(id));
      const allConcurrentStillIntact = concurrentlyAddedSpoolIds.every((id) => postActiveIdSet.has(id));

      if (stillOldSpools.length > 0 || stillOldLocs.length > 0 || !allExpectedStillIntact || !allConcurrentStillIntact) {
        throw new Error(
          `Post-recovery verification failed (stillOld=${stillOldSpools.length + stillOldLocs.length}, expectedIntact=${allExpectedStillIntact}, concurrentIntact=${allConcurrentStillIntact}).`
        );
      }

      const cleared = storage ? clearAndVerifyJournal(storage).ok : true;
      return {
        hadPendingJournal: true,
        recovered: true,
        journalCleared: cleared,
        action: 'completed_interrupted_finalization',
        message: `Completed interrupted cloud finalisation for session ${journal.sessionId} (verified ${expectedSpoolIds.length} restored spool(s), preserved ${concurrentlyAddedSpoolIds.length} concurrent addition(s), cleaned ${cleanupOps.length} superseded record(s)).`,
        safetyCheckpointId: journal.safetyCheckpointId,
        cleanedDocsCount: cleanupOps.length,
        preservedConcurrentAdditionsCount: concurrentlyAddedSpoolIds.length,
      };
    }

    // Case B2: Some expected staged identities are MISSING!
    const allMissingIds = [...missingExpectedSpoolIds, ...missingExpectedLocIds];
    const hasConcurrentAdditions =
      concurrentlyAddedSpoolIds.length > 0 || concurrentlyAddedLocIds.length > 0;

    // Rule 1: If concurrent additions exist OR finalization cleanup had already begun,
    // recovery is AMBIGUOUS (e.g., user deleted/archived spools or edited live data after activation).
    // NEVER perform destructive reversion or delete active records! Preserve journal and require manual intervention.
    if (hasConcurrentAdditions || journal.status === 'finalizing_cleanup') {
      return {
        hadPendingJournal: true,
        recovered: false,
        journalCleared: false,
        action: 'manual_intervention_required',
        message: `Ambiguous recovery state for active session ${journal.sessionId}: ${allMissingIds.length} expected record(s) missing, ${concurrentlyAddedSpoolIds.length} concurrent addition(s) detected, journal status "${journal.status}". No active records were modified; manual inspection required.`,
        safetyCheckpointId: journal.safetyCheckpointId,
        preservedConcurrentAdditionsCount: concurrentlyAddedSpoolIds.length,
        missingExpectedIds: allMissingIds,
      };
    }

    // Rule 2: Even before finalizing_cleanup, verify that the previous dataset in Firestore is 100% COMPLETE
    // before ever considering reversion!
    const prevSpoolsInDb = filterActiveCloudSpools(rawSpools, journal.previousSessionId || '');
    const prevLocsInDb = filterActiveCloudLocations(rawLocs, journal.previousSessionId || '', registryDocId);
    const prevSpoolDbIds = new Set(prevSpoolsInDb.map((s) => s.id));
    const prevLocDbIds = new Set(prevLocsInDb.map((l) => l.id));

    const prevSpoolsComplete =
      (journal.preExistingDocIds || []).length > 0 &&
      (journal.preExistingDocIds || []).every((id) => prevSpoolDbIds.has(id));
    const prevLocsComplete = (journal.preExistingLocationIds || []).every((id) => prevLocDbIds.has(id));

    if (!prevSpoolsComplete || !prevLocsComplete || liveReg?.previousState !== 'retained') {
      return {
        hadPendingJournal: true,
        recovered: false,
        journalCleared: false,
        action: 'manual_intervention_required',
        message: `Active session ${journal.sessionId} is missing ${allMissingIds.length} expected record(s), and the previous dataset in Firestore is incomplete or already cleaned. Refused destructive reversion; journal preserved for manual recovery from safety checkpoint ${journal.safetyCheckpointId}.`,
        safetyCheckpointId: journal.safetyCheckpointId,
        missingExpectedIds: allMissingIds,
      };
    }

    // Previous dataset IS 100% complete in Firestore and no concurrent additions exist -> safe verified reversion
    const rev = await revertCloudDatasetToPrevious(backend, currentUserId, {
      expectedPreviousSpoolIds: journal.preExistingDocIds,
      expectedPreviousLocationIds: journal.preExistingLocationIds,
      safetyCheckpointId: journal.safetyCheckpointId,
      safetyHash: journal.safetyBackupHash,
      safetyStore: options?.safetyStore,
      currentDevice: options?.currentDevice,
    });
    if (!rev.reverted) {
      return {
        hadPendingJournal: true,
        recovered: false,
        journalCleared: false,
        action: 'manual_intervention_required',
        message: `Failed to verify reversion of incomplete session ${journal.sessionId}: ${rev.error}. Active records preserved and journal retained.`,
        safetyCheckpointId: journal.safetyCheckpointId,
        missingExpectedIds: allMissingIds,
        error: rev.error,
      };
    }

    // Only after reversion to complete previous dataset is independently verified AND server confirms
    // journal.sessionId is no longer active, clean the incomplete staged session
    const postRevRegCheck = await readAuthoritativeDatasetRegistry(backend, currentUserId);
    if (!postRevRegCheck.ok || postRevRegCheck.registry?.activeSessionId === journal.sessionId) {
      return {
        hadPendingJournal: true,
        recovered: false,
        journalCleared: false,
        action: 'activation_status_unknown',
        message: `Post-reversion authoritative registry check could not confirm session ${journal.sessionId} is inactive. Suspended staged deletion and preserved journal.`,
        safetyCheckpointId: journal.safetyCheckpointId,
        missingExpectedIds: allMissingIds,
      };
    }

    const stagedDeleteOps: FirestoreWriteOp[] = [
      ...rawSpools
        .filter((s) => s.id.startsWith(`rs_${journal.sessionId}_`))
        .map((s) => ({ type: 'delete' as const, collection: 'spools' as const, id: s.id })),
      ...rawLocs
        .filter((l) => l.id.startsWith(`rl_${journal.sessionId}_`))
        .map((l) => ({ type: 'delete' as const, collection: 'locations' as const, id: l.id })),
    ];

    const setRevertedCleanupState = async (
      targetState: 'cleaning' | 'cleaned',
      txLabel: string
    ): Promise<void> => {
      const activeAfterRev = postRevRegCheck.registry?.activeSessionId ?? (journal.previousSessionId || '');
      if (backend.updateDatasetRegistryTransaction) {
        await backend.updateDatasetRegistryTransaction({
          userId: currentUserId,
          expectedActiveSessionId: activeAfterRev,
          label: txLabel,
          buildNextState: (curReg) => ({
            activeSessionId: activeAfterRev,
            previousSessionId: journal.sessionId,
            previousState: targetState,
            previousSpoolCount: 0,
            previousLocationCount: 0,
            stagingSessionId: curReg?.stagingSessionId ?? '',
            activatedAt: curReg?.activatedAt || new Date().toISOString(),
            status: 'reverted',
            revision: (curReg?.revision ?? 0) + 1,
          }),
        });
      } else {
        const curRegRead = await readAuthoritativeDatasetRegistry(backend, currentUserId);
        const curRev = (curRegRead.ok ? curRegRead.registry?.revision : postRevRegCheck.registry?.revision) ?? 0;
        const ts = backend.serverTimestamp();
        await backend.commitBatch(
          [
            {
              type: 'set',
              collection: DATASET_REGISTRY_COLLECTION,
              id: currentUserId,
              data: buildDatasetRegistryFirestorePayload(
                currentUserId,
                {
                  activeSessionId: activeAfterRev,
                  previousSessionId: journal.sessionId,
                  previousState: targetState,
                  previousSpoolCount: 0,
                  previousLocationCount: 0,
                  stagingSessionId: '',
                  activatedAt: postRevRegCheck.registry?.activatedAt || new Date().toISOString(),
                  status: 'reverted',
                  revision: curRev + 1,
                },
                { createdAt: ts, updatedAt: ts }
              ),
            },
          ],
          txLabel
        );
      }
    };

    if (stagedDeleteOps.length > 0) {
      await setRevertedCleanupState('cleaning', 'recovery_begin_clean_reverted');
      await commitChunkedOps(backend, stagedDeleteOps, 'recovery_clean_reverted');
      await setRevertedCleanupState('cleaned', 'recovery_mark_reverted_cleaned');
    }

    const cleared = storage ? clearAndVerifyJournal(storage).ok : true;
    return {
      hadPendingJournal: true,
      recovered: true,
      journalCleared: cleared,
      action: 'reverted_incomplete_activation',
      message: `Activated session ${journal.sessionId} was missing ${allMissingIds.length} expected record(s). Verified complete previous dataset (${rev.restoredSpoolCount} spools), reverted registry atomically, and cleaned ${stagedDeleteOps.length} incomplete staged record(s).`,
      safetyCheckpointId: journal.safetyCheckpointId,
      cleanedDocsCount: stagedDeleteOps.length,
      missingExpectedIds: allMissingIds,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      hadPendingJournal: true,
      recovered: false,
      journalCleared: false,
      action: 'manual_intervention_required',
      message: `Cloud restoration recovery failed (${errMsg}). Journal preserved for retry.`,
      safetyCheckpointId: journal.safetyCheckpointId,
      error: errMsg,
    };
  }
}
