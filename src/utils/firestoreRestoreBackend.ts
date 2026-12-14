import {stageArchive,type ArchiveChange} from './spoolArchive';
import {writeActivity,adjustLiveWeight,type ActivityChange,type Adjustment} from './workshopSync';
import {
  collection,
  doc,
  Firestore,
  getDocFromServer,
  getDocsFromServer,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  CostConfigState,
  P3CNozzleSize,
  P3CSlotMapState,
  SpoolCounterSettings,
  SpoolInput,
  SpoolRecord,
  StorageLocationConfig,
  UsageLogEntry,
  WorkstationProfile,
} from '../types';
import {
  buildDefaultP3CSlotMap,
  buildLocationPresetsFromConfig,
  CsvSpoolField,
  CsvValidationError,
  DEFAULT_STORAGE_LOCATIONS,
  getCsvProvidedFields,
  getHighestSpoolNumber,
  mergeSpoolInputWithExisting,
  normalizeLocationName,
  resolvePreservedWorkstationAttribution,
  sanitizeSpoolInput,
  validateSpoolImportRow,
} from './filamentLogic';
import { exportCompleteBackup } from './backupRestore';
import { indexedDbSafetyBackupStore, SafetyBackupStore } from './indexedDbBackup';
import {
  buildDatasetRegistryFirestorePayload,
  buildSpoolCodeLockFirestorePayload,
  CLOUD_RESTORE_EMULATOR_VERIFIED,
  CLOUD_SAFETY_LOCK_MESSAGE,
  CloudDatasetStateSnapshot,
  computeCloudDatasetFingerprint,
  DATASET_REGISTRY_COLLECTION,
  DatasetActivationTransactionParams,
  DatasetActivationTransactionResult,
  DatasetRegistryState,
  DatasetRegistryTransactionParams,
  describeCloudDatasetChanges,
  doesDocIdBelongToActiveSession,
  executeCloudRestoration,
  filterActiveCloudLocations,
  filterActiveCloudSpools,
  FirestoreRestorationBackend,
  FirestoreWriteOp,
  getDatasetRegistryDocId,
  makeActiveSpoolDocId,
  makeSpoolCodeLockId,
  normalizeLegacyDatasetRegistryForMigration,
  normalizeSpoolCodeKey,
  parseAndValidateDatasetRegistryDoc,
  parseAndValidateSpoolCodeLockDoc,
  RestorationResult,
  SPOOL_CODE_LOCKS_COLLECTION,
} from './backupRestoreEngine';

export interface RevisionedCloudWriteOp {
  type: 'set' | 'update' | 'delete';
  collection: 'spools' | 'locations' | 'p3cSlotMaps' | 'spoolCounters';
  id: string;
  data?: Record<string, unknown>;
}

/**
 * Error thrown whenever a safety-critical Firestore read returns cached data,
 * unconfirmed local pending writes, or an unavailable server response.
 * Callers MUST treat this as unknown server state and suspend destructive actions.
 */
export class AuthoritativeServerReadError extends Error {
  readonly code: 'from_cache' | 'pending_writes' | 'invalid_snapshot';

  constructor(code: 'from_cache' | 'pending_writes' | 'invalid_snapshot', message: string) {
    super(message);
    this.name = 'AuthoritativeServerReadError';
    this.code = code;
  }
}

/**
 * Error thrown whenever an inventory mutation, seed, or import attempts to assign
 * a physical spoolCode already owned (active or retired) by a different spool document
 * in the active dataset session.
 */
export class DuplicateSpoolCodeError extends Error {
  readonly code = 'duplicate_spool_code' as const;
  readonly spoolCode: string;
  readonly conflictingSpoolId: string;
  readonly sessionId: string;

  constructor(params: {
    spoolCode: string;
    conflictingSpoolId: string;
    sessionId: string;
    message?: string;
  }) {
    super(
      params.message ||
        `Duplicate spool code "${params.spoolCode}" is already bound to spool "${params.conflictingSpoolId}" in active session "${params.sessionId || 'legacy'}".`
    );
    this.name = 'DuplicateSpoolCodeError';
    this.spoolCode = params.spoolCode;
    this.conflictingSpoolId = params.conflictingSpoolId;
    this.sessionId = params.sessionId;
  }
}

/**
 * Error thrown whenever an ordinary creation, update, seeding, or import operation attempts
 * to reuse or reactivate a retired physical spool code (even under its original document ID)
 * without explicit, authorised recovery intent.
 */
export class RetiredSpoolCodeError extends DuplicateSpoolCodeError {
  readonly isRetiredCode = true as const;
  readonly retiredSpoolId: string;

  constructor(params: {
    spoolCode: string;
    retiredSpoolId: string;
    sessionId: string;
    message?: string;
  }) {
    super({
      spoolCode: params.spoolCode,
      conflictingSpoolId: params.retiredSpoolId,
      sessionId: params.sessionId,
      message:
        params.message ||
        `Physical spool code "${params.spoolCode}" was retired for spool "${params.retiredSpoolId}" in active session "${params.sessionId || 'legacy'}" and cannot be reactivated through normal creation, update, seeding, or import. Use explicit authorised recovery instead.`,
    });
    this.name = 'RetiredSpoolCodeError';
    this.retiredSpoolId = params.retiredSpoolId;
  }
}

/**
 * Error thrown when a single-transaction cloud mutation exceeds Firestore's safe atomic
 * transaction write budget (450 writes including datasetRegistries/{userId}).
 * Prevents partial multi-transaction commits; callers must use staged atomic replacement.
 */
export class AtomicTransactionBudgetExceededError extends Error {
  readonly code = 'atomic_transaction_budget_exceeded' as const;
  readonly estimatedWrites: number;
  readonly maxWrites: number;

  constructor(params: { estimatedWrites: number; maxWrites: number; message?: string }) {
    super(
      params.message ||
        `Atomic cloud mutation rejected before any write: requires ${params.estimatedWrites} Firestore writes (max ${params.maxWrites} per single atomic transaction). Use staged atomic import/restoration for large bulk operations.`
    );
    this.name = 'AtomicTransactionBudgetExceededError';
    this.estimatedWrites = params.estimatedWrites;
    this.maxWrites = params.maxWrites;
  }
}

/**
 * Error thrown when cloud account initialisation fails cross-collection referential integrity
 * checks (e.g. spools referencing undefined locations, P3C slots referencing missing spools,
 * duplicate identifiers, or mixed-workstation initialisation attempts).
 */
export class InitialisationIntegrityError extends Error {
  readonly code = 'initialisation_integrity_error' as const;
  readonly violations: string[];

  constructor(violations: string[], message?: string) {
    super(
      message ||
        `Cloud initialisation aborted due to referential integrity violations: ${violations.join('; ')}`
    );
    this.name = 'InitialisationIntegrityError';
    this.violations = violations;
  }
}

/**
 * Explicit, authorised recovery declaration required to reactivate a retired physical spool-code
 * lock under its exact original document ID when the original spool document is confirmed absent.
 */
export interface AuthorizedRetiredSpoolRecovery {
  spoolId: string;
  spoolCode: string;
  reason: string;
}

/**
 * Error thrown whenever an inventory mutation targets a superseded dataset session
 * (either detected initially or after another dataset activated during a transaction retry).
 * Aborts cleanly with zero writes and zero revision bump; caller must refresh before retrying.
 */
export class StaleDatasetSessionError extends Error {
  readonly code = 'stale_dataset_session' as const;
  readonly expectedActiveSessionId: string;
  readonly liveActiveSessionId: string;
  readonly liveRevision: number;
  readonly requiresRefresh = true as const;

  constructor(params: {
    expectedActiveSessionId: string;
    liveActiveSessionId: string;
    liveRevision: number;
    message?: string;
  }) {
    super(
      params.message ||
        `Stale dataset session: mutation targeted session "${params.expectedActiveSessionId || 'legacy'}", but active dataset is now "${params.liveActiveSessionId || 'legacy'}" (revision ${params.liveRevision}). Refresh inventory before retrying.`
    );
    this.name = 'StaleDatasetSessionError';
    this.expectedActiveSessionId = params.expectedActiveSessionId;
    this.liveActiveSessionId = params.liveActiveSessionId;
    this.liveRevision = params.liveRevision;
  }
}

export interface SnapshotMetadataLike {
  fromCache?: boolean;
  hasPendingWrites?: boolean;
}

export interface DocSnapshotLike {
  id: string;
  exists(): boolean;
  data(): Record<string, unknown> | undefined;
  metadata?: SnapshotMetadataLike;
}

export interface QueryDocSnapshotLike {
  id: string;
  data(): Record<string, unknown>;
}

export interface QuerySnapshotLike {
  docs: QueryDocSnapshotLike[];
  metadata?: SnapshotMetadataLike;
}

export interface TransactionLike {
  get(ref: unknown): Promise<DocSnapshotLike>;
  set(ref: unknown, data: Record<string, unknown>): unknown;
  update(ref: unknown, data: Record<string, unknown>): unknown;
  delete(ref: unknown): unknown;
}

export interface WriteBatchLike {
  set(ref: unknown, data: Record<string, unknown>): unknown;
  update(ref: unknown, data: Record<string, unknown>): unknown;
  delete(ref: unknown): unknown;
  commit(): Promise<void>;
}

/**
 * Minimal Firestore Modular SDK operations surface used by the production adapter.
 * Defaults to the real `firebase/firestore` exports in production, and can be injected
 * in isolated unit/integration tests to exercise the exact production adapter code
 * against a rules-enforcing, serializable-transaction simulated Firestore SDK.
 */
export interface FirestoreSdkOps {
  collection(db: Firestore, path: string): unknown;
  doc(db: Firestore, path: string, ...pathSegments: string[]): unknown;
  query(q: unknown, ...constraints: unknown[]): unknown;
  where(fieldPath: string, opStr: string, value: unknown): unknown;
  getDocFromServer(ref: unknown): Promise<DocSnapshotLike>;
  getDocsFromServer(q: unknown): Promise<QuerySnapshotLike>;
  runTransaction<T>(
    db: Firestore,
    updateFunction: (tx: TransactionLike) => Promise<T>
  ): Promise<T>;
  writeBatch(db: Firestore): WriteBatchLike;
  serverTimestamp(): unknown;
}

export const defaultFirestoreSdkOps: FirestoreSdkOps = {
  collection: (db, path) => collection(db, path),
  doc: (db, path, ...pathSegments) => doc(db, path, ...pathSegments),
  query: (q, ...constraints) =>
    query(
      q as Parameters<typeof query>[0],
      ...(constraints as Parameters<typeof query>[1][])
    ),
  where: (fieldPath, opStr, value) =>
    where(fieldPath, opStr as Parameters<typeof where>[1], value),
  getDocFromServer: (ref) =>
    getDocFromServer(ref as Parameters<typeof getDocFromServer>[0]) as Promise<DocSnapshotLike>,
  getDocsFromServer: (q) =>
    getDocsFromServer(q as Parameters<typeof getDocsFromServer>[0]) as Promise<QuerySnapshotLike>,
  runTransaction: (db, updateFunction) =>
    runTransaction(db, (tx) => updateFunction(tx as unknown as TransactionLike)),
  writeBatch: (db) => writeBatch(db) as unknown as WriteBatchLike,
  serverTimestamp: () => serverTimestamp(),
};

export function assertAuthoritativeDocSnapshot(
  snap: DocSnapshotLike | null | undefined,
  context: string
): DocSnapshotLike {
  if (!snap || typeof snap.exists !== 'function') {
    throw new AuthoritativeServerReadError(
      'invalid_snapshot',
      `Authoritative server read failed for ${context}: invalid document snapshot.`
    );
  }
  if (snap.metadata?.fromCache === true) {
    throw new AuthoritativeServerReadError(
      'from_cache',
      `Authoritative server read rejected for ${context}: response was served from local cache.`
    );
  }
  if (snap.metadata?.hasPendingWrites === true) {
    throw new AuthoritativeServerReadError(
      'pending_writes',
      `Authoritative server read rejected for ${context}: snapshot contains unconfirmed local pending writes.`
    );
  }
  return snap;
}

export function assertAuthoritativeQuerySnapshot(
  snap: QuerySnapshotLike | null | undefined,
  context: string
): QuerySnapshotLike {
  if (!snap || !Array.isArray(snap.docs)) {
    throw new AuthoritativeServerReadError(
      'invalid_snapshot',
      `Authoritative server query failed for ${context}: invalid query snapshot.`
    );
  }
  if (snap.metadata?.fromCache === true) {
    throw new AuthoritativeServerReadError(
      'from_cache',
      `Authoritative server query rejected for ${context}: response was served from local cache.`
    );
  }
  if (snap.metadata?.hasPendingWrites === true) {
    throw new AuthoritativeServerReadError(
      'pending_writes',
      `Authoritative server query rejected for ${context}: snapshot contains unconfirmed local pending writes.`
    );
  }
  return snap;
}

const VALID_NOZZLE_SIZES: ReadonlySet<string> = new Set<P3CNozzleSize>([
  '0.2mm Hardened',
  '0.4mm Hardened',
  '0.6mm Hardened',
  '0.8mm Hardened',
  '0.4mm (2.85mm)',
]);

function parseNozzleSize(value: unknown, fallback: P3CNozzleSize): P3CNozzleSize {
  if (typeof value === 'string' && VALID_NOZZLE_SIZES.has(value)) {
    return value as P3CNozzleSize;
  }
  return fallback;
}

function parseP3CSlotMapDoc(d: Record<string, unknown>): P3CSlotMapState {
  return {
    slots: {
      T1: typeof d.slotT1 === 'string' && d.slotT1 ? d.slotT1 : null,
      T2: typeof d.slotT2 === 'string' && d.slotT2 ? d.slotT2 : null,
      T3: typeof d.slotT3 === 'string' && d.slotT3 ? d.slotT3 : null,
      T4: typeof d.slotT4 === 'string' && d.slotT4 ? d.slotT4 : null,
      T5: typeof d.slotT5 === 'string' && d.slotT5 ? d.slotT5 : null,
      T6: typeof d.slotT6 === 'string' && d.slotT6 ? d.slotT6 : null,
      T7: typeof d.slotT7 === 'string' && d.slotT7 ? d.slotT7 : null,
      T8: typeof d.slotT8 === 'string' && d.slotT8 ? d.slotT8 : null,
      T9: typeof d.slotT9 === 'string' && d.slotT9 ? d.slotT9 : null,
    },
    nozzles: {
      T1: parseNozzleSize(d.nozzleT1, '0.4mm Hardened'),
      T2: parseNozzleSize(d.nozzleT2, '0.4mm Hardened'),
      T3: parseNozzleSize(d.nozzleT3, '0.4mm Hardened'),
      T4: parseNozzleSize(d.nozzleT4, '0.4mm Hardened'),
      T5: parseNozzleSize(d.nozzleT5, '0.4mm Hardened'),
      T6: parseNozzleSize(d.nozzleT6, '0.4mm Hardened'),
      T7: parseNozzleSize(d.nozzleT7, '0.4mm Hardened'),
      T8: parseNozzleSize(d.nozzleT8, '0.4mm (2.85mm)'),
      T9: parseNozzleSize(d.nozzleT9, '0.4mm Hardened'),
    },
    unitStatus: d.unitStatus === 'Drying' ? 'Drying' : 'Ready',
  };
}

function parseSpoolCounterDoc(d: Record<string, unknown>): SpoolCounterSettings {
  return {
    highestSpoolNumber: Math.max(0, Math.floor(Number(d.highestSpoolNumber ?? 0) || 0)),
    archiveSheetId: typeof d.archiveSheetId === 'string' ? d.archiveSheetId : '',
    archiveSheetName: typeof d.archiveSheetName === 'string' ? d.archiveSheetName : '',
    archiveSheetTab: typeof d.archiveSheetTab === 'string' ? d.archiveSheetTab : '',
  };
}

/**
 * Authoritatively checks for an existing legacy location-based dataset registry
 * (`locations/sys_dataset_reg_<uidPrefix>`) via server-only query.
 * Returns null if none exists; throws if cached, pending, unavailable, or malformed/contradictory.
 * NEVER deletes or mutates the legacy document.
 */
async function readLegacyLocationRegistryFromServer(
  db: Firestore,
  userId: string,
  sdk: FirestoreSdkOps
): Promise<DatasetRegistryState | null> {
  const regDocId = getDatasetRegistryDocId(userId);
  const q = sdk.query(sdk.collection(db, 'locations'), sdk.where('userId', '==', userId));
  const snap = assertAuthoritativeQuerySnapshot(
    await sdk.getDocsFromServer(q),
    `locations(legacy registry for ${userId})`
  );
  const legacyDoc = snap.docs.find((d) => d.id === regDocId);
  if (!legacyDoc) return null;
  return normalizeLegacyDatasetRegistryForMigration(legacyDoc.data(), userId);
}

/**
 * Authoritatively reads the dedicated `/datasetRegistries/{userId}` document from server,
 * falling back (read-only) to the legacy location-based registry only when the dedicated
 * document is authoritatively confirmed absent on the server.
 */
async function readServerDatasetRegistryWithSource(
  db: Firestore,
  userId: string,
  sdk: FirestoreSdkOps
): Promise<{
  registry: DatasetRegistryState | null;
  source: 'dedicated' | 'legacy' | 'none';
}> {
  const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);
  const snap = assertAuthoritativeDocSnapshot(
    await sdk.getDocFromServer(regRef),
    `${DATASET_REGISTRY_COLLECTION}/${userId}`
  );
  if (snap.exists()) {
    const validated = parseAndValidateDatasetRegistryDoc(snap.data(), userId);
    return { registry: validated, source: 'dedicated' };
  }

  const legacyReg = await readLegacyLocationRegistryFromServer(db, userId, sdk);
  if (legacyReg) {
    return { registry: legacyReg, source: 'legacy' };
  }
  return { registry: null, source: 'none' };
}

const P3C_SLOT_FIELD_KEYS = [
  'slotT1',
  'slotT2',
  'slotT3',
  'slotT4',
  'slotT5',
  'slotT6',
  'slotT7',
  'slotT8',
  'slotT9',
] as const;

function assertP3CSlotMapTargetsActiveSession(
  data: Record<string, unknown>,
  expectedActiveSessionId: string,
  liveActiveSessionId: string,
  liveRevision: number
): void {
  for (const key of P3C_SLOT_FIELD_KEYS) {
    const val = data[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      if (!doesDocIdBelongToActiveSession('spools', val.trim(), liveActiveSessionId)) {
        throw new StaleDatasetSessionError({
          expectedActiveSessionId,
          liveActiveSessionId,
          liveRevision,
          message: `Stale P3C slot assignment: ${key} references spool "${val.trim()}" outside active session "${liveActiveSessionId || 'legacy'}". Refresh inventory before retrying.`,
        });
      }
    }
  }
}

export const MAX_ATOMIC_TX_WRITES = 450;

function isAuthorizedRecoveryMatch(
  recovery: AuthorizedRetiredSpoolRecovery | undefined,
  op: RevisionedCloudWriteOp,
  normCode: string,
  spoolCurrentlyExists: boolean
): boolean {
  if (!recovery) return false;
  if (op.type !== 'set') return false;
  if (spoolCurrentlyExists) return false;
  if (recovery.spoolId !== op.id) return false;
  if (normalizeSpoolCodeKey(recovery.spoolCode) !== normCode) return false;
  return typeof recovery.reason === 'string' && recovery.reason.trim().length > 0;
}

/**
 * Atomically executes normal cloud inventory mutations (spool additions/edits/weights/locations/deletions,
 * location edits, P3C slot map updates, counter updates, and small in-place merges) in a SINGLE atomic
 * Firestore transaction while:
 * 1. Performing COMPLETE pre-flight validation BEFORE opening any transaction:
 *    - Rejecting duplicate normalised spool codes within `ops` or against active spools/locks
 *    - Rejecting reuse OR same-ID reactivation of retired physical spool codes unless explicitly
 *      authorised via `authorizedRetiredSpoolRecovery` on a genuinely deleted spool document
 *    - Enforcing the strict single-transaction atomic write ceiling (450 writes including registry)
 *      so large bulk mutations NEVER partially commit earlier chunks before a later record fails.
 * 2. Verifying `liveActiveSessionId === expectedActiveSessionId` (and optional `expectedRevision`)
 *    and target document membership on EVERY transaction attempt including retries.
 * 3. Advancing `/datasetRegistries/{userId}.revision` monotonically inside the SAME atomic transaction,
 *    preserving `activeSessionId`, `previousSessionId`, `previousState`, counts, `stagingSessionId`,
 *    `activatedAt`, `status`, and `createdAt` verbatim across retries.
 *
 * Known Operational Concurrency Limitation (Verified in Firebase Emulator Suite — Audit v12):
 * Simultaneous writes from two workstations to the same account can trigger Firestore `permission-denied`
 * errors when evaluated concurrently against `getAfter()` revision-coupled security rules. Sequential
 * workstation operations and subsequent independent retries succeed cleanly. SpoolVault is a private,
 * single-user application operated on two computers in different rooms and is never intentionally used
 * simultaneously.
 */
export async function commitCloudMutationWithRevision(params: {
  db: Firestore;
  userId: string;
  ops: RevisionedCloudWriteOp[];
  expectedActiveSessionId?: string;
  expectedRevision?: number;
  activity?: ActivityChange;
  adjustment?: Adjustment;
  expectedSpools?: SpoolRecord[];
  archive?: ArchiveChange;
  authorizedRetiredSpoolRecovery?: AuthorizedRetiredSpoolRecovery;
  sdk?: FirestoreSdkOps;
}): Promise<{ newRevision: number }> {
  const {
    db,
    userId,
    ops,
    expectedActiveSessionId,
    expectedRevision,
    authorizedRetiredSpoolRecovery,
    sdk = defaultFirestoreSdkOps,
  } = params;
  const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);

  if (ops.length === 0 && !params.archive) {
    const existing = await readServerDatasetRegistryWithSource(db, userId, sdk);
    return { newRevision: existing.registry?.revision ?? 0 };
  }

  // Pre-flight Step 1: Reject duplicate normalised spool codes within `ops` under distinct doc IDs
  const batchSeenCodes = new Map<string, string>();
  let opsHaveSpoolCodeWrites = false;
  let opsHaveSpoolDeletes = false;
  for (const op of ops) {
    if (op.collection === 'spools' && op.type === 'delete') {
      opsHaveSpoolDeletes = true;
    }
    if (
      op.collection === 'spools' &&
      (op.type === 'set' || op.type === 'update') &&
      typeof op.data?.spoolCode === 'string' &&
      op.data.spoolCode.trim().length > 0
    ) {
      opsHaveSpoolCodeWrites = true;
      const norm = normalizeSpoolCodeKey(op.data.spoolCode);
      const prevDocId = batchSeenCodes.get(norm);
      if (prevDocId && prevDocId !== op.id) {
        throw new DuplicateSpoolCodeError({
          spoolCode: norm,
          conflictingSpoolId: prevDocId,
          sessionId: expectedActiveSessionId ?? '',
          message: `Mutation batch rejected: duplicate spool code "${norm}" assigned to both "${prevDocId}" and "${op.id}".`,
        });
      }
      batchSeenCodes.set(norm, op.id);
    }
  }

  // Pre-flight Step 2: Authoritatively read dedicated registry (or read-only legacy registry fallback)
  let legacyBaseline: DatasetRegistryState | null = null;
  let preServerReg: DatasetRegistryState | null = null;
  const preDedicatedSnap = assertAuthoritativeDocSnapshot(
    await sdk.getDocFromServer(regRef),
    `${DATASET_REGISTRY_COLLECTION}/${userId}`
  );
  if (preDedicatedSnap.exists()) {
    preServerReg = parseAndValidateDatasetRegistryDoc(preDedicatedSnap.data(), userId);
  } else {
    legacyBaseline = await readLegacyLocationRegistryFromServer(db, userId, sdk);
    preServerReg = legacyBaseline;
  }

  const preLiveActiveSessionId = preServerReg?.activeSessionId || '';
  const preLiveRevision = preServerReg?.revision ?? 0;

  // Capture intended activeSessionId once before opening any transaction so retries NEVER silently
  // write into a superseded dataset after concurrent activation!
  const targetActiveSessionId =
    expectedActiveSessionId !== undefined ? expectedActiveSessionId : preLiveActiveSessionId;

  if (preLiveActiveSessionId !== targetActiveSessionId) {
    throw new StaleDatasetSessionError({
      expectedActiveSessionId: targetActiveSessionId,
      liveActiveSessionId: preLiveActiveSessionId,
      liveRevision: preLiveRevision,
    });
  }

  if (expectedRevision !== undefined && preLiveRevision !== expectedRevision) {
    throw new StaleDatasetSessionError({
      expectedActiveSessionId: targetActiveSessionId,
      liveActiveSessionId: preLiveActiveSessionId,
      liveRevision: preLiveRevision,
      message: `Concurrent modification detected: expected revision ${expectedRevision}, but server is at revision ${preLiveRevision}. Refresh inventory before retrying.`,
    });
  }

  // Pre-flight Step 3: Verify every target document & P3C slot reference belongs to targetActiveSessionId
  for (const op of ops) {
    if (!doesDocIdBelongToActiveSession(op.collection, op.id, targetActiveSessionId)) {
      throw new StaleDatasetSessionError({
        expectedActiveSessionId: targetActiveSessionId,
        liveActiveSessionId: preLiveActiveSessionId,
        liveRevision: preLiveRevision,
        message: `Stale mutation target: ${op.collection}/${op.id} does not belong to active dataset session "${targetActiveSessionId || 'legacy'}". Refresh inventory before retrying.`,
      });
    }
    if (
      op.collection === 'p3cSlotMaps' &&
      (op.type === 'set' || op.type === 'update') &&
      op.data
    ) {
      assertP3CSlotMapTargetsActiveSession(
        op.data,
        targetActiveSessionId,
        preLiveActiveSessionId,
        preLiveRevision
      );
    }
  }

  // Pre-flight Step 4: Authoritative check against ALL active spools AND spoolCodeLocks BEFORE any transaction!
  const preExistingSpoolIds = new Set<string>();
  const preExistingSpoolCodeById = new Map<string, string>();
  const preExistingConflictsByCode = new Map<string, string[]>();
  const preLockActiveByCode = new Map<string, { exists: boolean; spoolId?: string; active?: boolean }>();

  if (opsHaveSpoolCodeWrites || opsHaveSpoolDeletes) {
    const spoolsQ = sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId));
    const spoolsSnap = assertAuthoritativeQuerySnapshot(
      await sdk.getDocsFromServer(spoolsQ),
      `spools(uniqueness pre-check for ${userId})`
    );
    for (const d of spoolsSnap.docs) {
      preExistingSpoolIds.add(d.id);
      if (!doesDocIdBelongToActiveSession('spools', d.id, targetActiveSessionId)) continue;
      const codeRaw = d.data()?.spoolCode;
      if (typeof codeRaw !== 'string' || !codeRaw.trim()) continue;
      const norm = normalizeSpoolCodeKey(codeRaw);
      preExistingSpoolCodeById.set(d.id, norm);
      if (batchSeenCodes.has(norm)) {
        const list = preExistingConflictsByCode.get(norm) || [];
        list.push(d.id);
        preExistingConflictsByCode.set(norm, list);
      }
    }

    // Immediate pre-flight rejection of any active-spool code collision (ZERO writes!)
    for (const op of ops) {
      if (
        op.collection !== 'spools' ||
        (op.type !== 'set' && op.type !== 'update') ||
        typeof op.data?.spoolCode !== 'string' ||
        !op.data.spoolCode.trim()
      ) {
        continue;
      }
      const norm = normalizeSpoolCodeKey(op.data.spoolCode);
      const conflicts = preExistingConflictsByCode.get(norm) || [];
      for (const conflictId of conflicts) {
        if (conflictId !== op.id) {
          throw new DuplicateSpoolCodeError({
            spoolCode: norm,
            conflictingSpoolId: conflictId,
            sessionId: targetActiveSessionId,
          });
        }
      }
    }

    // Pre-flight inspect every target spoolCodeLock on server in bounded parallel chunks (ZERO writes!)
    const opsNeedingLockCheck = ops.filter(
      (op) =>
        op.collection === 'spools' &&
        (op.type === 'set' || op.type === 'update') &&
        typeof op.data?.spoolCode === 'string' &&
        op.data.spoolCode.trim().length > 0
    );

    const uniqueLockCheckEntries: Array<{ normCode: string; lockId: string; op: RevisionedCloudWriteOp }> = [];
    const seenLockCheckIds = new Set<string>();
    for (const op of opsNeedingLockCheck) {
      const normCode = normalizeSpoolCodeKey(String(op.data!.spoolCode));
      const lockId = makeSpoolCodeLockId(userId, targetActiveSessionId, normCode);
      if (!seenLockCheckIds.has(lockId)) {
        seenLockCheckIds.add(lockId);
        uniqueLockCheckEntries.push({ normCode, lockId, op });
      }
    }

    const LOCK_PRECHECK_CHUNK = 50;
    for (let i = 0; i < uniqueLockCheckEntries.length; i += LOCK_PRECHECK_CHUNK) {
      const slice = uniqueLockCheckEntries.slice(i, i + LOCK_PRECHECK_CHUNK);
      const snaps = await Promise.all(
        slice.map((entry) =>
          sdk
            .getDocFromServer(sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, entry.lockId))
            .then((snap) =>
              assertAuthoritativeDocSnapshot(
                snap,
                `${SPOOL_CODE_LOCKS_COLLECTION}/${entry.lockId}`
              )
            )
        )
      );
      for (let j = 0; j < slice.length; j++) {
        const { normCode, op } = slice[j];
        const snap = snaps[j];
        if (!snap.exists()) {
          preLockActiveByCode.set(normCode, { exists: false });
          continue;
        }
        const parsedLock = parseAndValidateSpoolCodeLockDoc(snap.data(), userId);
        preLockActiveByCode.set(normCode, {
          exists: true,
          spoolId: parsedLock.spoolId,
          active: parsedLock.active,
        });
        if (parsedLock.spoolId !== op.id) {
          if (!parsedLock.active) {
            throw new RetiredSpoolCodeError({
              spoolCode: normCode,
              retiredSpoolId: parsedLock.spoolId,
              sessionId: targetActiveSessionId,
              message: `Spool code "${normCode}" was previously used by retired spool "${parsedLock.spoolId}" in this dataset and cannot be reused.`,
            });
          }
          throw new DuplicateSpoolCodeError({
            spoolCode: normCode,
            conflictingSpoolId: parsedLock.spoolId,
            sessionId: targetActiveSessionId,
            message: `Duplicate spool code "${normCode}" is already in use by spool "${parsedLock.spoolId}".`,
          });
        }
        if (!parsedLock.active) {
          const allowedRecovery = isAuthorizedRecoveryMatch(
            authorizedRetiredSpoolRecovery,
            op,
            normCode,
            preExistingSpoolIds.has(op.id)
          );
          if (!allowedRecovery) {
            throw new RetiredSpoolCodeError({
              spoolCode: normCode,
              retiredSpoolId: parsedLock.spoolId,
              sessionId: targetActiveSessionId,
            });
          }
        }
      }
    }
  }

  // Pre-flight Step 5: Exact single-transaction atomic write budget check (ZERO partial multi-tx commits!)
  const activityWrites = (params.activity || params.adjustment ? 1 : 0) + (params.archive ? 1 : 0);
  let estimatedWrites = 1 + activityWrites; // +1 for datasetRegistries/{userId}
  for (const op of ops) {
    if (op.collection !== 'spools') {
      estimatedWrites += 1;
      continue;
    }
    if (op.type === 'delete') {
      estimatedWrites += 2; // spool delete + lock retirement
      continue;
    }
    const hasSpoolCodeWrite =
      typeof op.data?.spoolCode === 'string' && op.data.spoolCode.trim().length > 0;
    if (!hasSpoolCodeWrite) {
      estimatedWrites += 1;
      continue;
    }
    const normCode = normalizeSpoolCodeKey(String(op.data!.spoolCode));
    const existingCode = preExistingSpoolCodeById.get(op.id);
    const lockInfo = preLockActiveByCode.get(normCode);
    if (preExistingSpoolIds.has(op.id) && existingCode === normCode) {
      // In-place update with unchanged code: 1 write if active lock already exists, 2 if legacy backfill needed
      estimatedWrites += lockInfo?.exists && lockInfo.active ? 1 : 2;
    } else if (preExistingSpoolIds.has(op.id) && existingCode && existingCode !== normCode) {
      // Rename: spool write + new lock + retire old lock
      estimatedWrites += 3;
    } else {
      // Brand-new spool creation or authorised recovery: spool write + lock write
      estimatedWrites += 2;
    }
  }

  if (estimatedWrites > MAX_ATOMIC_TX_WRITES) {
    throw new AtomicTransactionBudgetExceededError({
      estimatedWrites,
      maxWrites: MAX_ATOMIC_TX_WRITES,
    });
  }

  // Execute the ENTIRE mutation in ONE SINGLE ATOMIC TRANSACTION!
  const committedRevision = await sdk.runTransaction(db, async (tx) => {
    const regSnap = await tx.get(regRef);
    const ts = sdk.serverTimestamp();

    let liveReg: DatasetRegistryState | null = null;
    let createdAtValue: unknown = ts;

    if (regSnap.exists()) {
      const raw = regSnap.data();
      liveReg = parseAndValidateDatasetRegistryDoc(raw, userId);
      createdAtValue = raw?.createdAt ?? ts;
    } else if (legacyBaseline) {
      const legacyRef = sdk.doc(db, 'locations', getDatasetRegistryDocId(userId));
      const legacyTxSnap = await tx.get(legacyRef);
      liveReg = legacyTxSnap.exists()
        ? normalizeLegacyDatasetRegistryForMigration(legacyTxSnap.data() || {}, userId)
        : legacyBaseline;
    }

    const liveActiveSessionId = liveReg?.activeSessionId || '';
    const liveRevision = liveReg?.revision ?? 0;

    // AUDIT v8 #2 & v9 #2: Verify active dataset session & optional expectedRevision on EVERY attempt!
    if (liveActiveSessionId !== targetActiveSessionId) {
      throw new StaleDatasetSessionError({
        expectedActiveSessionId: targetActiveSessionId,
        liveActiveSessionId,
        liveRevision,
      });
    }

    if (expectedRevision !== undefined && liveRevision !== expectedRevision) {
      throw new StaleDatasetSessionError({
        expectedActiveSessionId: targetActiveSessionId,
        liveActiveSessionId,
        liveRevision,
        message: `Concurrent modification detected inside transaction: expected revision ${expectedRevision}, got ${liveRevision}. Refresh inventory before retrying.`,
      });
    }

    // Verify EVERY target document (and P3C slot-map spool reference) belongs to liveActiveSessionId
    for (const op of ops) {
      if (!doesDocIdBelongToActiveSession(op.collection, op.id, liveActiveSessionId)) {
        throw new StaleDatasetSessionError({
          expectedActiveSessionId: targetActiveSessionId,
          liveActiveSessionId,
          liveRevision,
          message: `Stale mutation target: ${op.collection}/${op.id} does not belong to active dataset session "${liveActiveSessionId || 'legacy'}". Refresh inventory before retrying.`,
        });
      }
      if (
        op.collection === 'p3cSlotMaps' &&
        (op.type === 'set' || op.type === 'update') &&
        op.data
      ) {
        assertP3CSlotMapTargetsActiveSession(
          op.data,
          targetActiveSessionId,
          liveActiveSessionId,
          liveRevision
        );
      }
    }

    // Transactional read phase for spool-code locks & existing spools (ALL reads before writes!)
    const existingSpoolSnaps = new Map<string, DocSnapshotLike>();
    const newLockSnaps = new Map<string, { ref: unknown; snap: DocSnapshotLike }>();
    const conflictSpoolSnaps = new Map<string, DocSnapshotLike>();
    const spoolOps = ops.filter((op) => op.collection === 'spools');

    // Phase 1 reads: existing spool docs (ONLY when known to exist so strict allow get rules stay intact),
    // target spoolCodeLocks, and pre-existing conflict candidates
    const readPromises: Promise<void>[] = [];
    const queuedSpoolIds = new Set<string>();
    const queuedLockIds = new Set<string>();
    const queuedConflictIds = new Set<string>();

    for (const op of spoolOps) {
      const hasSpoolCodeWrite =
        typeof op.data?.spoolCode === 'string' && op.data.spoolCode.trim().length > 0;
      const needsExistingSpoolRead =
        op.type === 'delete' ||
        (op.type === 'update' && (hasSpoolCodeWrite || !!params.expectedSpools)) ||
        (op.type === 'set' && hasSpoolCodeWrite && preExistingSpoolIds.has(op.id));
      if (needsExistingSpoolRead && !queuedSpoolIds.has(op.id)) {
        queuedSpoolIds.add(op.id);
        const sRef = sdk.doc(db, 'spools', op.id);
        readPromises.push(
          tx.get(sRef).then((snap) => {
            existingSpoolSnaps.set(op.id, snap);
          })
        );
      }

      if (
        (op.type === 'set' || op.type === 'update') &&
        typeof op.data?.spoolCode === 'string' &&
        op.data.spoolCode.trim().length > 0
      ) {
        const normCode = normalizeSpoolCodeKey(op.data.spoolCode);
        const lockId = makeSpoolCodeLockId(userId, liveActiveSessionId, normCode);
        if (!queuedLockIds.has(lockId)) {
          queuedLockIds.add(lockId);
          const lRef = sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, lockId);
          readPromises.push(
            tx.get(lRef).then((snap) => {
              newLockSnaps.set(lockId, { ref: lRef, snap });
            })
          );
        }

        const preConflicts = preExistingConflictsByCode.get(normCode) || [];
        for (const conflictId of preConflicts) {
          if (conflictId !== op.id && !queuedConflictIds.has(conflictId)) {
            queuedConflictIds.add(conflictId);
            const cRef = sdk.doc(db, 'spools', conflictId);
            readPromises.push(
              tx.get(cRef).then((snap) => {
                conflictSpoolSnaps.set(conflictId, snap);
              })
            );
          }
        }
      }
    }

    if (readPromises.length > 0) {
      await Promise.all(readPromises);
    }

    // Phase 2 reads: old spoolCodeLocks for renames or deletions
    const oldLockReadPromises: Promise<void>[] = [];
    for (const op of spoolOps) {
      const prevSnap = existingSpoolSnaps.get(op.id);
      if (!prevSnap || !prevSnap.exists()) continue;
      const prevCodeRaw = prevSnap.data()?.spoolCode;
      if (typeof prevCodeRaw !== 'string' || !prevCodeRaw.trim()) continue;
      const oldNormCode = normalizeSpoolCodeKey(prevCodeRaw);
      const newNormCode =
        op.type !== 'delete' && typeof op.data?.spoolCode === 'string' && op.data.spoolCode.trim()
          ? normalizeSpoolCodeKey(op.data.spoolCode)
          : null;
      if (op.type === 'delete' || (newNormCode !== null && newNormCode !== oldNormCode)) {
        const oldLockId = makeSpoolCodeLockId(userId, liveActiveSessionId, oldNormCode);
        if (!queuedLockIds.has(oldLockId)) {
          queuedLockIds.add(oldLockId);
          const oldLRef = sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, oldLockId);
          oldLockReadPromises.push(
            tx.get(oldLRef).then((snap) => {
              newLockSnaps.set(oldLockId, { ref: oldLRef, snap });
            })
          );
        }
      }
    }
    if (oldLockReadPromises.length > 0) {
      await Promise.all(oldLockReadPromises);
    }

    // Validate uniqueness & plan atomic lock writes (ZERO writes if any duplicate or retired bypass is found!)
    const plannedLockWrites = new Map<
      string,
      { type: 'set' | 'update'; ref: unknown; data: Record<string, unknown> }
    >();
    const claimedCodesInTx = new Map<string, string>();

    for (const op of spoolOps) {
      const prevSnap = existingSpoolSnaps.get(op.id);
      const spoolCurrentlyExists = Boolean(prevSnap?.exists());
      const prevCodeRaw = spoolCurrentlyExists ? prevSnap?.data()?.spoolCode : undefined;
      const oldNormCode =
        typeof prevCodeRaw === 'string' && prevCodeRaw.trim()
          ? normalizeSpoolCodeKey(prevCodeRaw)
          : null;

      if (
        (op.type === 'set' || op.type === 'update') &&
        typeof op.data?.spoolCode === 'string' &&
        op.data.spoolCode.trim().length > 0
      ) {
        const newNormCode = normalizeSpoolCodeKey(op.data.spoolCode);
        const alreadyClaimedBy = claimedCodesInTx.get(newNormCode);
        if (alreadyClaimedBy && alreadyClaimedBy !== op.id) {
          throw new DuplicateSpoolCodeError({
            spoolCode: newNormCode,
            conflictingSpoolId: alreadyClaimedBy,
            sessionId: liveActiveSessionId,
          });
        }

        const newLockId = makeSpoolCodeLockId(userId, liveActiveSessionId, newNormCode);
        const lockEntry = newLockSnaps.get(newLockId);
        if (lockEntry?.snap.exists()) {
          const parsedLock = parseAndValidateSpoolCodeLockDoc(lockEntry.snap.data(), userId);
          if (parsedLock.spoolId !== op.id) {
            if (!parsedLock.active) {
              throw new RetiredSpoolCodeError({
                spoolCode: newNormCode,
                retiredSpoolId: parsedLock.spoolId,
                sessionId: liveActiveSessionId,
                message: `Spool code "${newNormCode}" was previously used by retired spool "${parsedLock.spoolId}" in this dataset and cannot be reused.`,
              });
            }
            throw new DuplicateSpoolCodeError({
              spoolCode: newNormCode,
              conflictingSpoolId: parsedLock.spoolId,
              sessionId: liveActiveSessionId,
              message: `Duplicate spool code "${newNormCode}" is already in use by spool "${parsedLock.spoolId}".`,
            });
          }
          if (!parsedLock.active) {
            // AUDIT v9 #4: NEVER silently reactivate a retired physical spool-code lock, even under same doc ID!
            const allowedRecovery = isAuthorizedRecoveryMatch(
              authorizedRetiredSpoolRecovery,
              op,
              newNormCode,
              spoolCurrentlyExists || preExistingSpoolIds.has(op.id)
            );
            if (!allowedRecovery) {
              throw new RetiredSpoolCodeError({
                spoolCode: newNormCode,
                retiredSpoolId: parsedLock.spoolId,
                sessionId: liveActiveSessionId,
              });
            }
            plannedLockWrites.set(newLockId, {
              type: 'update',
              ref: lockEntry.ref,
              data: { active: true, updatedAt: ts },
            });
          }
        } else {
          // Also verify no pre-existing legacy spool (without a lock doc yet) already owns this code
          const preConflicts = preExistingConflictsByCode.get(newNormCode) || [];
          for (const conflictId of preConflicts) {
            if (conflictId === op.id) continue;
            const cSnap = conflictSpoolSnaps.get(conflictId);
            if (cSnap?.exists()) {
              const cCode = cSnap.data()?.spoolCode;
              if (typeof cCode === 'string' && normalizeSpoolCodeKey(cCode) === newNormCode) {
                throw new DuplicateSpoolCodeError({
                  spoolCode: newNormCode,
                  conflictingSpoolId: conflictId,
                  sessionId: liveActiveSessionId,
                });
              }
            }
          }

          if (lockEntry) {
            plannedLockWrites.set(newLockId, {
              type: 'set',
              ref: lockEntry.ref,
              data: buildSpoolCodeLockFirestorePayload(
                {
                  userId,
                  sessionId: liveActiveSessionId,
                  spoolCodeNormalized: newNormCode,
                  spoolId: op.id,
                  active: true,
                },
                { createdAt: ts, updatedAt: ts }
              ),
            });
          }
        }

        claimedCodesInTx.set(newNormCode, op.id);

        // If spool was renamed, retire the previous physical spool code lock (keep spoolId immutable!)
        if (oldNormCode && oldNormCode !== newNormCode) {
          const oldLockId = makeSpoolCodeLockId(userId, liveActiveSessionId, oldNormCode);
          const oldEntry = newLockSnaps.get(oldLockId);
          if (oldEntry) {
            if (oldEntry.snap.exists()) {
              const parsedOld = parseAndValidateSpoolCodeLockDoc(oldEntry.snap.data(), userId);
              if (parsedOld.spoolId === op.id && parsedOld.active) {
                plannedLockWrites.set(oldLockId, {
                  type: 'update',
                  ref: oldEntry.ref,
                  data: { active: false, updatedAt: ts },
                });
              }
            } else {
              plannedLockWrites.set(oldLockId, {
                type: 'set',
                ref: oldEntry.ref,
                data: buildSpoolCodeLockFirestorePayload(
                  {
                    userId,
                    sessionId: liveActiveSessionId,
                    spoolCodeNormalized: oldNormCode,
                    spoolId: op.id,
                    active: false,
                  },
                  { createdAt: ts, updatedAt: ts }
                ),
              });
            }
          }
        }
      } else if (op.type === 'delete' && oldNormCode) {
        // Retire physical spool code lock on deletion so the code cannot be accidentally reused
        const oldLockId = makeSpoolCodeLockId(userId, liveActiveSessionId, oldNormCode);
        const oldEntry = newLockSnaps.get(oldLockId);
        if (oldEntry) {
          if (oldEntry.snap.exists()) {
            const parsedOld = parseAndValidateSpoolCodeLockDoc(oldEntry.snap.data(), userId);
            if (parsedOld.spoolId === op.id && parsedOld.active) {
              plannedLockWrites.set(oldLockId, {
                type: 'update',
                ref: oldEntry.ref,
                data: { active: false, updatedAt: ts },
              });
            }
          } else {
            plannedLockWrites.set(oldLockId, {
              type: 'set',
              ref: oldEntry.ref,
              data: buildSpoolCodeLockFirestorePayload(
                {
                  userId,
                  sessionId: liveActiveSessionId,
                  spoolCodeNormalized: oldNormCode,
                  spoolId: op.id,
                  active: false,
                },
                { createdAt: ts, updatedAt: ts }
              ),
            });
          }
        }
      }
    }

    // Final transactional write count safety check
    const actualTxWrites = ops.length + plannedLockWrites.size + 1 + activityWrites;
    if (actualTxWrites > MAX_ATOMIC_TX_WRITES) {
      throw new AtomicTransactionBudgetExceededError({
        estimatedWrites: actualTxWrites,
        maxWrites: MAX_ATOMIC_TX_WRITES,
      });
    }

    // Build monotonically advanced dataset registry payload preserving ALL lifecycle pointers verbatim
    const nextState: DatasetRegistryState = liveReg
      ? {
          activeSessionId: liveReg.activeSessionId,
          previousSessionId: liveReg.previousSessionId,
          previousState: liveReg.previousState ?? 'none',
          previousSpoolCount:
            liveReg.previousState === 'retained' ? (liveReg.previousSpoolCount ?? 0) : 0,
          previousLocationCount:
            liveReg.previousState === 'retained' ? (liveReg.previousLocationCount ?? 0) : 0,
          stagingSessionId: liveReg.stagingSessionId ?? '',
          activatedAt: liveReg.activatedAt || new Date().toISOString(),
          status: liveReg.status,
          revision: liveRevision + 1,
        }
      : {
          activeSessionId: '',
          previousSessionId: '',
          previousState: 'none',
          previousSpoolCount: 0,
          previousLocationCount: 0,
          stagingSessionId: '',
          activatedAt: new Date().toISOString(),
          status: 'active',
          revision: 1,
        };

    const regPayload = buildDatasetRegistryFirestorePayload(userId, nextState, {
      createdAt: createdAtValue,
      updatedAt: ts,
    });

    // Registry and spool listeners may deliver the same change in different frames.
    // Check the version actually seen by the editor, even if the registry is already current.
    if (params.expectedSpools) {
      const seen = new Map(params.expectedSpools.map(s => [s.id,s]));
      for (const op of spoolOps) {
        if (op.type === 'set') continue;
        const expected = seen.get(op.id);
        const data = existingSpoolSnaps.get(op.id)?.data();
        const stamp = (value:unknown) => {
          if (value && typeof value === 'object' && 'seconds' in value && 'nanoseconds' in value)
            return String(value.seconds) + '/' + String(value.nanoseconds);
          return value instanceof Date ? value.toISOString() : value;
        };
        if (!expected || !data || data.userId !== userId || expected.userId !== userId ||
            expected.spoolCode !== data.spoolCode || expected.remainingWeightG !== data.remainingWeightG ||
            !expected.updatedAt || stamp(expected.updatedAt) !== stamp(data.updatedAt)) {
          throw Error('Spool changed. Refresh the inventory and review the edit.');
        }
      }
    }
    let writes = ops;
    let activity = params.activity;
    if (params.adjustment) {
      const a = params.adjustment;
      const target = ops[0];
      if (ops.length !== 1 || target.collection !== 'spools' || target.type !== 'update' ||
          target.id !== a.spool.id || activity || expectedActiveSessionId === undefined)
        throw Error('Invalid quick adjustment');
      const snap = await tx.get(sdk.doc(db,'spools',target.id));
      const data = snap.data();
      if (!snap.exists() || data?.userId !== userId) throw Error('Spool no longer available');
      const result = adjustLiveWeight({...data,id:target.id} as SpoolRecord,a);
      writes = [{...target,data:{remainingWeightG:result.remainingWeightG,updatedAt:ts,lastModifiedByDevice:a.device}}];
      if (result.entry) activity = {entry:result.entry};
    }
    if (params.archive) {
      const change=params.archive;
      if (activity || params.adjustment || expectedRevision===undefined || !params.expectedSpools)
        throw Error('Archive requires a dedicated revision-checked operation.');
      if ('add' in change) {
        if (change.add.length!==spoolOps.length || !change.add.every(s =>
          spoolOps.some(op=>op.type==='delete' && op.id===s.id) &&
          params.expectedSpools?.some(before=>before.id===s.id && JSON.stringify(before)===JSON.stringify(s))))
          throw Error('Selected spool changed before archival.');
      } else if (change.action==='purge') {
        if (ops.length) throw Error('Permanent deletion cannot modify inventory.');
      } else {
        const op=spoolOps[0];
        if (change.action!=='restore' || spoolOps.length!==1 || op.type!=='set' ||
            op.id!==change.remove.spool.id || op.data?.spoolCode!==change.remove.spool.spoolCode ||
            preExistingSpoolIds.has(op.id)) throw Error('Restoration would overwrite inventory.');
      }
      await stageArchive(tx,db,sdk,userId,liveActiveSessionId,change);
    }
    if (activity) await writeActivity({db,sdk,userId},tx,activity);
    // Atomic write phase
    for (const op of writes) {
      const ref = sdk.doc(db, op.collection, op.id);
      if (op.type === 'set') {
        tx.set(ref, op.data || {});
      } else if (op.type === 'update') {
        tx.update(ref, op.data || {});
      } else {
        tx.delete(ref);
      }
    }

    for (const lockWrite of plannedLockWrites.values()) {
      if (lockWrite.type === 'set') {
        tx.set(lockWrite.ref, lockWrite.data);
      } else {
        tx.update(lockWrite.ref, lockWrite.data);
      }
    }

    tx.set(regRef, regPayload);
    return nextState.revision!;
  });

  return { newRevision: committedRevision };
}

/**
 * Validates that every spool's storage location is satisfied by the configured storage locations
 * (or built-in Bambu H3C/P3C Tool 1–9 bays / Finished status).
 * Rejects orphaned shelf or hardware references such as mixed-workstation Shelf A vs Shelf B.
 */
export function validateSpoolLocationIntegrity(
  spools: Array<{ spoolCode?: string; location: string; status?: number }>,
  locations: Array<Pick<StorageLocationConfig, 'name' | 'category' | 'slotCount'>>
): { valid: boolean; violations: string[] } {
  const violations: string[] = [];
  if (spools.length === 0) {
    return { valid: true, violations };
  }
  if (locations.length === 0) {
    const activeNonBuiltIn = spools.filter((s) => {
      const norm = normalizeLocationName(s.location).toLowerCase();
      return norm !== 'finished' && !/^tool\s+[1-9]$/.test(norm);
    });
    if (activeNonBuiltIn.length > 0) {
      violations.push(
        `No storage locations defined for ${activeNonBuiltIn.length} spool(s) (e.g. "${activeNonBuiltIn[0].location}").`
      );
    }
    return { valid: violations.length === 0, violations };
  }

  const normalizedLocationConfigs: StorageLocationConfig[] = locations.map((l, idx) => ({
    id: `loc-check-${idx}`,
    name: String(l.name || '').trim(),
    category: l.category === 'hardware' ? 'hardware' : 'shelf',
    slotCount: Math.max(0, Number(l.slotCount ?? 0)),
    subtitle: '',
  }));

  const validLowerSet = new Set<string>(['finished']);
  const presets = buildLocationPresetsFromConfig(normalizedLocationConfigs);
  for (const preset of presets) {
    validLowerSet.add(preset.trim().toLowerCase());
    validLowerSet.add(normalizeLocationName(preset).trim().toLowerCase());
  }

  const hardwareBaseNamesLower = new Set<string>();
  for (const loc of normalizedLocationConfigs) {
    const trimmed = loc.name.trim();
    if (!trimmed) continue;
    validLowerSet.add(trimmed.toLowerCase());
    validLowerSet.add(normalizeLocationName(trimmed).toLowerCase());
    if (loc.category === 'hardware') {
      hardwareBaseNamesLower.add(trimmed.toLowerCase());
      hardwareBaseNamesLower.add(normalizeLocationName(trimmed).toLowerCase());
    }
  }

  for (const spool of spools) {
    const locNorm = normalizeLocationName(spool.location).trim();
    const locLower = locNorm.toLowerCase();
    if (validLowerSet.has(locLower)) continue;

    // Allow `<defined hardware name> - <slot label>` ONLY if the base hardware unit itself is defined
    const dashIdx = locLower.indexOf(' - ');
    if (dashIdx > 0) {
      const baseUnit = locLower.slice(0, dashIdx).trim();
      if (hardwareBaseNamesLower.has(baseUnit)) {
        continue;
      }
    }

    violations.push(
      `Spool "${spool.spoolCode || 'UNKNOWN'}" references undefined location "${locNorm}".`
    );
  }

  return { valid: violations.length === 0, violations };
}

function buildP3CSlotMapPayloadForBackend(
  userId: string,
  map: P3CSlotMapState,
  updatedAt: unknown
): Record<string, unknown> {
  return {
    userId,
    slotT1: map.slots.T1 ?? '',
    slotT2: map.slots.T2 ?? '',
    slotT3: map.slots.T3 ?? '',
    slotT4: map.slots.T4 ?? '',
    slotT5: map.slots.T5 ?? '',
    slotT6: map.slots.T6 ?? '',
    slotT7: map.slots.T7 ?? '',
    slotT8: map.slots.T8 ?? '',
    slotT9: map.slots.T9 ?? '',
    nozzleT1: map.nozzles.T1,
    nozzleT2: map.nozzles.T2,
    nozzleT3: map.nozzles.T3,
    nozzleT4: map.nozzles.T4,
    nozzleT5: map.nozzles.T5,
    nozzleT6: map.nozzles.T6,
    nozzleT7: map.nozzles.T7,
    nozzleT8: map.nozzles.T8,
    nozzleT9: map.nozzles.T9,
    unitStatus: map.unitStatus === 'Drying' ? 'Drying' : 'Ready',
    updatedAt,
  };
}

export type AtomicCloudInitialisationResult =
  | {
      initialized: true;
      newRevision: number;
      ownerWorkstation: string;
      spoolCount: number;
      locationCount: number;
      verifiedIntegrity: true;
    }
  | {
      initialized: false;
      reason: 'already_initialized' | 'already_initialized_concurrently';
      revision: number;
    };

/**
 * Coordinated, single-owner atomic cloud account initialisation (Audit v9 #3).
 *
 * Initialises `spools`, `spoolCodeLocks`, `locations`, `p3cSlotMaps/{userId}`,
 * `spoolCounters/{userId}`, and `datasetRegistries/{userId}` together in ONE atomic
 * Firestore transaction with strict pre-flight and post-commit referential integrity
 * verification.
 *
 * If two workstations attempt to initialise the same empty account simultaneously,
 * ONLY ONE workstation becomes the initialisation owner and commits revision 1; the
 * competing workstation exits cleanly with `already_initialized_concurrently` and ZERO
 * partial or mixed records can ever be persisted.
 */
export async function initializeCloudAccountAtomically(params: {
  db: Firestore;
  userId: string;
  workstationId: string;
  spools: Array<SpoolInput & { id?: string }>;
  locations: StorageLocationConfig[];
  p3cSlotMap?: P3CSlotMapState | null;
  spoolCounter?: SpoolCounterSettings | null;
  sdk?: FirestoreSdkOps;
}): Promise<AtomicCloudInitialisationResult> {
  const {
    db,
    userId,
    workstationId,
    spools,
    locations,
    p3cSlotMap,
    spoolCounter,
    sdk = defaultFirestoreSdkOps,
  } = params;

  const trimmedWorkstation = String(workstationId || '').trim();
  if (!trimmedWorkstation) {
    throw new InitialisationIntegrityError(['workstationId must be a non-empty string.']);
  }

  // Step 1: Pre-flight validation of incoming bundle (ZERO Firestore writes on failure!)
  const violations: string[] = [];
  const uidPrefix = userId.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '');

  const seenCodes = new Map<string, string>();
  const preparedSpools: Array<{
    id: string;
    originalId?: string;
    clean: SpoolInput;
    normCode: string;
  }> = [];

  for (let i = 0; i < spools.length; i++) {
    const raw = spools[i];
    const clean = sanitizeSpoolInput(
      { ...raw, lastModifiedByDevice: trimmedWorkstation },
      i + 1
    );
    const normCode = normalizeSpoolCodeKey(clean.spoolCode);
    const codeSlug = normCode.replace(/[^A-Z0-9_-]/g, '_').slice(0, 48);
    const docId =
      raw.id &&
      raw.id.trim().length > 0 &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(raw.id.trim()) &&
      !raw.id.trim().startsWith('rs_')
        ? raw.id.trim()
        : `spool_seed_${uidPrefix}_${codeSlug || String(i + 1)}`;

    const prevOwner = seenCodes.get(normCode);
    if (prevOwner && prevOwner !== docId) {
      throw new DuplicateSpoolCodeError({
        spoolCode: normCode,
        conflictingSpoolId: prevOwner,
        sessionId: '',
        message: `Atomic initialisation rejected: duplicate spool code "${normCode}" in starter bundle.`,
      });
    }
    seenCodes.set(normCode, docId);
    preparedSpools.push({ id: docId, originalId: raw.id, clean, normCode });
  }

  const seenLocNames = new Set<string>();
  const preparedLocations: Array<{ id: string; config: StorageLocationConfig }> = [];
  for (let i = 0; i < locations.length; i++) {
    const loc = locations[i];
    const cleanName = String(loc.name || '').trim();
    if (!cleanName) {
      violations.push(`Location at index ${i} has an empty name.`);
      continue;
    }
    const lowerName = cleanName.toLowerCase();
    if (seenLocNames.has(lowerName)) {
      violations.push(`Duplicate location name "${cleanName}" in initialisation bundle.`);
      continue;
    }
    seenLocNames.add(lowerName);
    const slug = String(loc.id || `loc_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const docId =
      slug && !slug.startsWith('rl_') && !slug.startsWith('sys_dataset_reg_')
        ? `loc_${uidPrefix}_${slug}`
        : `loc_${uidPrefix}_${i + 1}`;
    preparedLocations.push({
      id: docId,
      config: {
        id: docId,
        userId,
        name: cleanName.slice(0, 80),
        category: loc.category === 'hardware' ? 'hardware' : 'shelf',
        slotCount: Math.max(0, Math.min(16, Math.floor(Number(loc.slotCount ?? 0) || 0))),
        subtitle: String(loc.subtitle || '').slice(0, 160),
      },
    });
  }

  // Validate spool -> location referential integrity
  const locIntegrity = validateSpoolLocationIntegrity(
    preparedSpools.map((s) => ({
      spoolCode: s.clean.spoolCode,
      location: s.clean.location,
      status: s.clean.status,
    })),
    preparedLocations.map((l) => l.config)
  );
  if (!locIntegrity.valid) {
    violations.push(...locIntegrity.violations);
  }

  // Build & validate P3C slot map -> spool referential integrity
  const spoolIdSet = new Set(preparedSpools.map((s) => s.id));
  const origToDocId = new Map<string, string>();
  for (const ps of preparedSpools) {
    if (ps.originalId) origToDocId.set(ps.originalId, ps.id);
    origToDocId.set(ps.id, ps.id);
  }

  let resolvedP3C: P3CSlotMapState;
  if (p3cSlotMap) {
    const remappedSlots = { ...p3cSlotMap.slots };
    for (const toolId of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'] as const) {
      const assigned = p3cSlotMap.slots[toolId];
      if (!assigned) continue;
      const mapped = origToDocId.get(assigned);
      if (!mapped || !spoolIdSet.has(mapped)) {
        violations.push(
          `P3C slot ${toolId} references unknown spool "${assigned}" not present in initialisation spools.`
        );
      } else {
        remappedSlots[toolId] = mapped;
      }
    }
    resolvedP3C = {
      slots: remappedSlots,
      nozzles: { ...p3cSlotMap.nozzles },
      unitStatus: p3cSlotMap.unitStatus === 'Drying' ? 'Drying' : 'Ready',
    };
  } else {
    const nowIso = new Date().toISOString();
    const tempSpoolRecords: SpoolRecord[] = preparedSpools.map((ps) => ({
      ...ps.clean,
      id: ps.id,
      userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    }));
    resolvedP3C = buildDefaultP3CSlotMap(tempSpoolRecords);
  }

  if (violations.length > 0) {
    throw new InitialisationIntegrityError(violations);
  }

  // Verify total atomic writes stay strictly within Firestore's single-transaction budget
  const totalTxWrites =
    preparedSpools.length * 2 + // spools + spoolCodeLocks
    preparedLocations.length + // locations
    1 + // p3cSlotMaps/{userId}
    1 + // spoolCounters/{userId}
    1; // datasetRegistries/{userId}
  if (totalTxWrites > MAX_ATOMIC_TX_WRITES) {
    throw new AtomicTransactionBudgetExceededError({
      estimatedWrites: totalTxWrites,
      maxWrites: MAX_ATOMIC_TX_WRITES,
      message: `Atomic account initialisation requires ${totalTxWrites} writes (max ${MAX_ATOMIC_TX_WRITES}).`,
    });
  }

  // Step 2: Authoritatively check server that account has ZERO existing cloud records across all collections
  const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);
  const p3cRef = sdk.doc(db, 'p3cSlotMaps', userId);
  const counterRef = sdk.doc(db, 'spoolCounters', userId);
  const legacyRegDocId = getDatasetRegistryDocId(userId);

  const [regInfo, existingSpoolsSnap, existingLocsSnap, existingP3CSnap, existingCounterSnap] =
    await Promise.all([
      readServerDatasetRegistryWithSource(db, userId, sdk),
      sdk
        .getDocsFromServer(sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId)))
        .then((s) => assertAuthoritativeQuerySnapshot(s, `spools(init check ${userId})`)),
      sdk
        .getDocsFromServer(
          sdk.query(sdk.collection(db, 'locations'), sdk.where('userId', '==', userId))
        )
        .then((s) => assertAuthoritativeQuerySnapshot(s, `locations(init check ${userId})`)),
      sdk
        .getDocFromServer(p3cRef)
        .then((s) => assertAuthoritativeDocSnapshot(s, `p3cSlotMaps/${userId}`)),
      sdk
        .getDocFromServer(counterRef)
        .then((s) => assertAuthoritativeDocSnapshot(s, `spoolCounters/${userId}`)),
    ]);

  const activeExistingLocs = existingLocsSnap.docs.filter(
    (d) => d.id !== legacyRegDocId && !d.id.startsWith('sys_dataset_reg_')
  );

  if (
    regInfo.registry !== null ||
    existingSpoolsSnap.docs.length > 0 ||
    activeExistingLocs.length > 0 ||
    existingP3CSnap.exists() ||
    existingCounterSnap.exists()
  ) {
    return {
      initialized: false,
      reason: 'already_initialized',
      revision: regInfo.registry?.revision ?? 0,
    };
  }

  const highestSpoolNumber = Math.max(
    spoolCounter?.highestSpoolNumber ?? 0,
    getHighestSpoolNumber(
      preparedSpools.map((ps) => ({ spoolCode: ps.clean.spoolCode })),
      0
    )
  );

  // Step 3: Single-owner atomic initialisation transaction
  const txOutcome = await sdk.runTransaction(db, async (tx) => {
    const [regSnap, p3cSnap, counterSnap, ...lockSnaps] = await Promise.all([
      tx.get(regRef),
      tx.get(p3cRef),
      tx.get(counterRef),
      ...preparedSpools.map((ps) =>
        tx.get(
          sdk.doc(
            db,
            SPOOL_CODE_LOCKS_COLLECTION,
            makeSpoolCodeLockId(userId, '', ps.normCode)
          )
        )
      ),
    ]);

    // If another workstation won the initialisation race, abort cleanly with ZERO writes!
    if (
      regSnap.exists() ||
      p3cSnap.exists() ||
      counterSnap.exists() ||
      lockSnaps.some((ls) => ls.exists())
    ) {
      const winnerRev = regSnap.exists()
        ? parseAndValidateDatasetRegistryDoc(regSnap.data(), userId).revision ?? 1
        : 1;
      return { committed: false as const, revision: winnerRev };
    }

    const ts = sdk.serverTimestamp();

    for (const ps of preparedSpools) {
      const spoolRef = sdk.doc(db, 'spools', ps.id);
      tx.set(spoolRef, {
        ...ps.clean,
        userId,
        createdAt: ts,
        updatedAt: ts,
      });

      const lockId = makeSpoolCodeLockId(userId, '', ps.normCode);
      const lockRef = sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, lockId);
      tx.set(
        lockRef,
        buildSpoolCodeLockFirestorePayload(
          {
            userId,
            sessionId: '',
            spoolCodeNormalized: ps.normCode,
            spoolId: ps.id,
            active: true,
          },
          { createdAt: ts, updatedAt: ts }
        )
      );
    }

    for (const loc of preparedLocations) {
      const locRef = sdk.doc(db, 'locations', loc.id);
      tx.set(locRef, {
        userId,
        name: loc.config.name,
        category: loc.config.category,
        slotCount: loc.config.slotCount,
        subtitle: loc.config.subtitle,
        createdAt: ts,
        updatedAt: ts,
      });
    }

    tx.set(p3cRef, buildP3CSlotMapPayloadForBackend(userId, resolvedP3C, ts));

    tx.set(counterRef, {
      userId,
      highestSpoolNumber,
      archiveSheetId: spoolCounter?.archiveSheetId || '',
      archiveSheetName: spoolCounter?.archiveSheetName || '',
      archiveSheetTab: spoolCounter?.archiveSheetTab || '',
      updatedAt: ts,
    });

    const initialRegState: DatasetRegistryState = {
      activeSessionId: '',
      previousSessionId: '',
      previousState: 'none',
      previousSpoolCount: 0,
      previousLocationCount: 0,
      stagingSessionId: '',
      activatedAt: new Date().toISOString(),
      status: 'active',
      revision: 1,
    };
    tx.set(
      regRef,
      buildDatasetRegistryFirestorePayload(userId, initialRegState, {
        createdAt: ts,
        updatedAt: ts,
      })
    );

    return { committed: true as const, revision: 1 };
  });

  if (!txOutcome.committed) {
    return {
      initialized: false,
      reason: 'already_initialized_concurrently',
      revision: txOutcome.revision,
    };
  }

  // Step 4: Authoritative post-commit verification of complete cross-collection referential integrity
  const [verifySpoolsSnap, verifyLocsSnap, verifyP3CSnap] = await Promise.all([
    sdk
      .getDocsFromServer(sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId)))
      .then((s) => assertAuthoritativeQuerySnapshot(s, `spools(init verify ${userId})`)),
    sdk
      .getDocsFromServer(
        sdk.query(sdk.collection(db, 'locations'), sdk.where('userId', '==', userId))
      )
      .then((s) => assertAuthoritativeQuerySnapshot(s, `locations(init verify ${userId})`)),
    sdk
      .getDocFromServer(p3cRef)
      .then((s) => assertAuthoritativeDocSnapshot(s, `p3cSlotMaps(init verify ${userId})`)),
  ]);

  const persistedSpools = verifySpoolsSnap.docs.map((d) => ({
    id: d.id,
    spoolCode: String(d.data().spoolCode ?? ''),
    location: String(d.data().location ?? ''),
    status: Number(d.data().status ?? 1),
  }));
  const persistedLocs = verifyLocsSnap.docs
    .filter((d) => d.id !== legacyRegDocId && !d.id.startsWith('sys_dataset_reg_'))
    .map((d) => ({
      name: String(d.data().name ?? ''),
      category: (d.data().category === 'hardware' ? 'hardware' : 'shelf') as 'hardware' | 'shelf',
      slotCount: Number(d.data().slotCount ?? 0),
    }));

  const postCheck = validateSpoolLocationIntegrity(persistedSpools, persistedLocs);
  const postViolations = [...postCheck.violations];
  if (persistedSpools.length !== preparedSpools.length) {
    postViolations.push(
      `Post-init spool count mismatch: expected ${preparedSpools.length}, found ${persistedSpools.length}.`
    );
  }
  if (persistedLocs.length !== preparedLocations.length) {
    postViolations.push(
      `Post-init location count mismatch: expected ${preparedLocations.length}, found ${persistedLocs.length}.`
    );
  }
  if (!verifyP3CSnap.exists()) {
    postViolations.push('Post-init verification failed: p3cSlotMaps document missing.');
  } else {
    const persistedSpoolIds = new Set(persistedSpools.map((s) => s.id));
    const p3cData = verifyP3CSnap.data() || {};
    for (const slotKey of P3C_SLOT_FIELD_KEYS) {
      const assigned = p3cData[slotKey];
      if (typeof assigned === 'string' && assigned.trim() && !persistedSpoolIds.has(assigned.trim())) {
        postViolations.push(
          `Post-init P3C ${slotKey} references non-existent spool "${assigned.trim()}".`
        );
      }
    }
  }

  if (postViolations.length > 0) {
    throw new InitialisationIntegrityError(postViolations);
  }

  return {
    initialized: true,
    newRevision: txOutcome.revision,
    ownerWorkstation: trimmedWorkstation,
    spoolCount: persistedSpools.length,
    locationCount: persistedLocs.length,
    verifiedIntegrity: true,
  };
}

export type InitialCloudSeedResult =
  | { seeded: true; newRevision: number }
  | {
      seeded: false;
      reason: 'already_populated' | 'already_seeded_concurrently' | 'empty_ops';
      revision: number;
    };

/**
 * Idempotent initial cloud inventory seeder (Audit v8 #1 + Audit v9 #3 referential integrity hardening).
 *
 * NOTE: New accounts should use `initializeCloudAccountAtomically` so all collections initialise
 * atomically under a single owner. This scoped helper remains hardened with cross-collection
 * referential integrity checks (rejecting mixed-workstation Shelf A / Shelf B mismatches with
 * InitialisationIntegrityError and ZERO writes).
 */
export async function seedInitialCloudInventoryIfEmpty(params: {
  db: Firestore;
  userId: string;
  scope: 'spools' | 'locations' | 'p3cSlotMap';
  ops: RevisionedCloudWriteOp[];
  workstationId?: string;
  sdk?: FirestoreSdkOps;
}): Promise<InitialCloudSeedResult> {
  const { db, userId, scope, ops, workstationId, sdk = defaultFirestoreSdkOps } = params;
  if (ops.length === 0) {
    return { seeded: false, reason: 'empty_ops', revision: 0 };
  }

  // Validate no duplicate spool codes within seed ops themselves
  if (scope === 'spools') {
    const seen = new Map<string, string>();
    for (const op of ops) {
      if (op.collection !== 'spools' || op.type !== 'set') continue;
      const codeRaw = op.data?.spoolCode;
      if (typeof codeRaw === 'string' && codeRaw.trim()) {
        const norm = normalizeSpoolCodeKey(codeRaw);
        const prev = seen.get(norm);
        if (prev && prev !== op.id) {
          throw new DuplicateSpoolCodeError({
            spoolCode: norm,
            conflictingSpoolId: prev,
            sessionId: '',
            message: `Initial seed rejected: duplicate spool code "${norm}" in seed set.`,
          });
        }
        seen.set(norm, op.id);
      }
    }
  }

  const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);
  const legacyRegDocId = getDatasetRegistryDocId(userId);
  const MAX_OUTER_ATTEMPTS = 4;

  for (let attempt = 1; attempt <= MAX_OUTER_ATTEMPTS; attempt++) {
    const regInfo = await readServerDatasetRegistryWithSource(db, userId, sdk);
    const baselineReg = regInfo.registry;
    const baselineRevision = baselineReg?.revision ?? 0;
    const baselineActiveSessionId = baselineReg?.activeSessionId || '';

    // Authoritatively verify target scope is empty on server AND check cross-collection referential integrity
    let alreadyPopulated = false;
    if (scope === 'spools') {
      const [spoolsSnap, locsSnap] = await Promise.all([
        sdk
          .getDocsFromServer(
            sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId))
          )
          .then((s) => assertAuthoritativeQuerySnapshot(s, `spools(seed check ${userId})`)),
        sdk
          .getDocsFromServer(
            sdk.query(sdk.collection(db, 'locations'), sdk.where('userId', '==', userId))
          )
          .then((s) => assertAuthoritativeQuerySnapshot(s, `locations(seed integrity ${userId})`)),
      ]);
      const activeSpoolDocs = spoolsSnap.docs.filter((d) =>
        doesDocIdBelongToActiveSession('spools', d.id, baselineActiveSessionId)
      );
      alreadyPopulated = activeSpoolDocs.length > 0;

      if (!alreadyPopulated) {
        const activeLocDocs = locsSnap.docs.filter(
          (d) =>
            d.id !== legacyRegDocId &&
            !d.id.startsWith('sys_dataset_reg_') &&
            doesDocIdBelongToActiveSession('locations', d.id, baselineActiveSessionId)
        );
        if (activeLocDocs.length > 0) {
          const incomingSpools = ops
            .filter((o) => o.collection === 'spools' && o.type === 'set')
            .map((o) => ({
              spoolCode: String(o.data?.spoolCode ?? ''),
              location: String(o.data?.location ?? ''),
              status: Number(o.data?.status ?? 1),
            }));
          const existingLocs = activeLocDocs.map((d) => ({
            name: String(d.data().name ?? ''),
            category: (d.data().category === 'hardware' ? 'hardware' : 'shelf') as 'hardware' | 'shelf',
            slotCount: Number(d.data().slotCount ?? 0),
          }));
          const integrity = validateSpoolLocationIntegrity(incomingSpools, existingLocs);
          if (!integrity.valid) {
            throw new InitialisationIntegrityError(integrity.violations);
          }
        }
      }
    } else if (scope === 'locations') {
      const [locsSnap, spoolsSnap] = await Promise.all([
        sdk
          .getDocsFromServer(
            sdk.query(sdk.collection(db, 'locations'), sdk.where('userId', '==', userId))
          )
          .then((s) => assertAuthoritativeQuerySnapshot(s, `locations(seed check ${userId})`)),
        sdk
          .getDocsFromServer(
            sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId))
          )
          .then((s) => assertAuthoritativeQuerySnapshot(s, `spools(seed integrity ${userId})`)),
      ]);
      const activeLocDocs = locsSnap.docs.filter(
        (d) =>
          d.id !== legacyRegDocId &&
          !d.id.startsWith('sys_dataset_reg_') &&
          doesDocIdBelongToActiveSession('locations', d.id, baselineActiveSessionId)
      );
      alreadyPopulated = activeLocDocs.length > 0;

      if (!alreadyPopulated) {
        const activeSpoolDocs = spoolsSnap.docs.filter((d) =>
          doesDocIdBelongToActiveSession('spools', d.id, baselineActiveSessionId)
        );
        if (activeSpoolDocs.length > 0) {
          if (workstationId && workstationId.trim()) {
            const foreignSpool = activeSpoolDocs.find((d) => {
              const ownerDev = String(d.data().lastModifiedByDevice ?? '').trim();
              return ownerDev.length > 0 && ownerDev !== workstationId.trim();
            });
            if (foreignSpool) {
              throw new InitialisationIntegrityError([
                `Mixed workstation initialisation rejected: existing spools were initialised by "${String(foreignSpool.data().lastModifiedByDevice)}", not "${workstationId.trim()}".`,
              ]);
            }
          }

          const existingSpools = activeSpoolDocs.map((d) => ({
            spoolCode: String(d.data().spoolCode ?? ''),
            location: String(d.data().location ?? ''),
            status: Number(d.data().status ?? 1),
          }));
          const incomingLocs = ops
            .filter((o) => o.collection === 'locations' && o.type === 'set')
            .map((o) => ({
              name: String(o.data?.name ?? ''),
              category: (o.data?.category === 'hardware' ? 'hardware' : 'shelf') as 'hardware' | 'shelf',
              slotCount: Number(o.data?.slotCount ?? 0),
            }));
          const integrity = validateSpoolLocationIntegrity(existingSpools, incomingLocs);
          if (!integrity.valid) {
            throw new InitialisationIntegrityError(integrity.violations);
          }
        }
      }
    } else {
      const p3cRef = sdk.doc(db, 'p3cSlotMaps', userId);
      const [p3cSnap, spoolsSnap] = await Promise.all([
        sdk
          .getDocFromServer(p3cRef)
          .then((s) => assertAuthoritativeDocSnapshot(s, `p3cSlotMaps(seed check ${userId})`)),
        sdk
          .getDocsFromServer(
            sdk.query(sdk.collection(db, 'spools'), sdk.where('userId', '==', userId))
          )
          .then((s) => assertAuthoritativeQuerySnapshot(s, `spools(p3c seed integrity ${userId})`)),
      ]);
      alreadyPopulated = p3cSnap.exists();

      if (!alreadyPopulated) {
        const activeSpoolIdSet = new Set(
          spoolsSnap.docs
            .filter((d) => doesDocIdBelongToActiveSession('spools', d.id, baselineActiveSessionId))
            .map((d) => d.id)
        );
        const p3cViolations: string[] = [];
        for (const op of ops) {
          if (op.collection !== 'p3cSlotMaps' || !op.data) continue;
          for (const slotKey of P3C_SLOT_FIELD_KEYS) {
            const val = op.data[slotKey];
            if (typeof val === 'string' && val.trim() && !activeSpoolIdSet.has(val.trim())) {
              p3cViolations.push(
                `P3C ${slotKey} references non-existent spool "${val.trim()}".`
              );
            }
          }
        }
        if (p3cViolations.length > 0) {
          throw new InitialisationIntegrityError(p3cViolations);
        }
      }
    }

    if (alreadyPopulated) {
      return {
        seeded: false,
        reason: attempt === 1 ? 'already_populated' : 'already_seeded_concurrently',
        revision: baselineRevision,
      };
    }

    // Never seed into a restored non-empty session (initial seeding is only for empty legacy/initial accounts)
    for (const op of ops) {
      if (!doesDocIdBelongToActiveSession(op.collection, op.id, baselineActiveSessionId)) {
        throw new StaleDatasetSessionError({
          expectedActiveSessionId: '',
          liveActiveSessionId: baselineActiveSessionId,
          liveRevision: baselineRevision,
          message: `Initial seed aborted: active dataset is already session "${baselineActiveSessionId}".`,
        });
      }
    }

    const txOutcome = await sdk.runTransaction(db, async (tx) => {
      const regSnap = await tx.get(regRef);
      const ts = sdk.serverTimestamp();

      let liveReg: DatasetRegistryState | null = null;
      let createdAtValue: unknown = ts;
      if (regSnap.exists()) {
        const raw = regSnap.data();
        liveReg = parseAndValidateDatasetRegistryDoc(raw, userId);
        createdAtValue = raw?.createdAt ?? ts;
      } else if (regInfo.source === 'legacy' && baselineReg) {
        const legacyRef = sdk.doc(db, 'locations', legacyRegDocId);
        const legacyTxSnap = await tx.get(legacyRef);
        liveReg = legacyTxSnap.exists()
          ? normalizeLegacyDatasetRegistryForMigration(legacyTxSnap.data() || {}, userId)
          : baselineReg;
      }

      const liveRevision = liveReg?.revision ?? 0;
      const liveActiveSessionId = liveReg?.activeSessionId || '';

      // If ANY other workstation modified the inventory since our empty-scope read, abort cleanly!
      if (liveRevision !== baselineRevision || liveActiveSessionId !== baselineActiveSessionId) {
        return { committed: false as const, reason: 'revision_changed' as const };
      }

      const targetReads: Promise<DocSnapshotLike>[] = [];
      const lockRefsToCreate: Array<{
        ref: unknown;
        spoolCodeNormalized: string;
        spoolId: string;
      }> = [];

      for (const op of ops) {
        if (op.collection === 'p3cSlotMaps' || op.collection === 'spoolCounters') {
          const docRef = sdk.doc(db, op.collection, op.id);
          targetReads.push(tx.get(docRef));
        }

        if (
          scope === 'spools' &&
          op.collection === 'spools' &&
          op.type === 'set' &&
          typeof op.data?.spoolCode === 'string' &&
          op.data.spoolCode.trim()
        ) {
          const normCode = normalizeSpoolCodeKey(op.data.spoolCode);
          const lockId = makeSpoolCodeLockId(userId, liveActiveSessionId, normCode);
          const lockRef = sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, lockId);
          targetReads.push(tx.get(lockRef));
          lockRefsToCreate.push({
            ref: lockRef,
            spoolCodeNormalized: normCode,
            spoolId: op.id,
          });
        }
      }

      if (targetReads.length > 0) {
        const snaps = await Promise.all(targetReads);
        if (snaps.some((s) => s.exists())) {
          return { committed: false as const, reason: 'already_seeded' as const };
        }
      }

      const nextState: DatasetRegistryState = liveReg
        ? {
            activeSessionId: liveReg.activeSessionId,
            previousSessionId: liveReg.previousSessionId,
            previousState: liveReg.previousState ?? 'none',
            previousSpoolCount:
              liveReg.previousState === 'retained' ? (liveReg.previousSpoolCount ?? 0) : 0,
            previousLocationCount:
              liveReg.previousState === 'retained' ? (liveReg.previousLocationCount ?? 0) : 0,
            stagingSessionId: liveReg.stagingSessionId ?? '',
            activatedAt: liveReg.activatedAt || new Date().toISOString(),
            status: liveReg.status,
            revision: liveRevision + 1,
          }
        : {
            activeSessionId: '',
            previousSessionId: '',
            previousState: 'none',
            previousSpoolCount: 0,
            previousLocationCount: 0,
            stagingSessionId: '',
            activatedAt: new Date().toISOString(),
            status: 'active',
            revision: 1,
          };

      const regPayload = buildDatasetRegistryFirestorePayload(userId, nextState, {
        createdAt: createdAtValue,
        updatedAt: ts,
      });

      for (const op of ops) {
        const ref = sdk.doc(db, op.collection, op.id);
        if (op.type === 'set') {
          tx.set(ref, op.data || {});
        } else if (op.type === 'update') {
          tx.update(ref, op.data || {});
        } else {
          tx.delete(ref);
        }
      }

      for (const lockInfo of lockRefsToCreate) {
        tx.set(
          lockInfo.ref,
          buildSpoolCodeLockFirestorePayload(
            {
              userId,
              sessionId: liveActiveSessionId,
              spoolCodeNormalized: lockInfo.spoolCodeNormalized,
              spoolId: lockInfo.spoolId,
              active: true,
            },
            { createdAt: ts, updatedAt: ts }
          )
        );
      }

      tx.set(regRef, regPayload);
      return { committed: true as const, newRevision: nextState.revision! };
    });

    if (txOutcome.committed) {
      return { seeded: true, newRevision: txOutcome.newRevision };
    }
    // Loop once more to re-verify whether the competing workstation populated this scope
  }

  const finalReg = await readServerDatasetRegistryWithSource(db, userId, sdk);
  return {
    seeded: false,
    reason: 'already_seeded_concurrently',
    revision: finalReg.registry?.revision ?? 0,
  };
}

export interface CloudCsvImportResult {
  success: boolean;
  strategy: 'in_place_atomic_merge' | 'staged_atomic_replace' | 'staged_atomic_merge' | 'blocked';
  status:
    | 'completed'
    | 'blocked_cloud_safety_lock'
    | 'aborted_concurrent_modification'
    | 'failed_rolled_back'
    | 'failed';
  updatedCount: number;
  createdCount: number;
  totalActiveSpools: number;
  highestSpoolNumber: number;
  newRevision?: number;
  blockedBySafetyLock?: boolean;
  safetyCheckpointId?: string;
  restorationResult?: RestorationResult;
  error?: string;
}

/**
 * Production cloud CSV import pathway (Audit v9 #1 & #2) wired directly into `App.tsx`.
 *
 * Guarantees:
 * - NEVER performs destructive delete-then-recreate on existing spools or locks.
 * - Pre-validates ALL incoming CSV rows (duplicates, retired physical codes, active session)
 *   BEFORE any Firestore write occurs.
 * - Replace mode (`replaceExisting: true`):
 *   - Hard-blocked in production while `CLOUD_RESTORE_EMULATOR_VERIFIED === false` (ZERO writes).
 *   - Otherwise executes via `executeCloudRestoration` (verified safety checkpoint -> isolated
 *     staging of replacement spools & fresh session-scoped locks -> atomic transaction activation
 *     with revision/fingerprint concurrency protection -> preserved locations, remapped P3C slots,
 *     monotonic spool counter, preserved usage history).
 * - Merge mode (`replaceExisting: false`):
 *   - Matches incoming rows by normalised `spoolCode` and updates existing spools IN-PLACE
 *     preserving exact document IDs, `createdAt`, active `spoolCodeLocks`, P3C slot references,
 *     and `usageLog` references (ZERO deletes, ZERO lock retirement).
 *   - Pre-validates every brand-new spool code against `/spoolCodeLocks/{lockId}` (aborting with
 *     `RetiredSpoolCodeError` or `DuplicateSpoolCodeError` and ZERO writes if any code is retired
 *     or conflicting).
 *   - Commits small/medium merges (`<= 450` writes) in ONE single atomic transaction via
 *     `commitCloudMutationWithRevision(..., expectedRevision)` — ZERO partial commits.
 *   - Routes large merges (`> 450` writes) through staged atomic activation (`executeCloudRestoration`)
 *     — or blocks cleanly with ZERO writes while `CLOUD_RESTORE_EMULATOR_VERIFIED === false` —
 *     so a 500+ record import NEVER commits partial batches before failing!
 */
export async function executeCloudCsvImport(params: {
  db: Firestore;
  userId: string;
  emailVerified: boolean;
  newSpools: SpoolInput[];
  replaceExisting: boolean;
  currentDevice: WorkstationProfile;
  currentUsageLog: UsageLogEntry[];
  currentCostConfig: CostConfigState;
  currentLocalCounter: SpoolCounterSettings;
  expectedActiveSessionId?: string;
  providedFields?: readonly CsvSpoolField[] | ReadonlySet<CsvSpoolField>;
  csvParseErrors?: readonly string[];
  backendKind?: 'production' | 'isolated_test';
  sdk?: FirestoreSdkOps;
  safetyStore?: SafetyBackupStore;
  storage?: Storage;
}): Promise<CloudCsvImportResult> {
  const {
    db,
    userId,
    emailVerified,
    newSpools,
    replaceExisting,
    currentDevice,
    currentUsageLog,
    currentCostConfig,
    currentLocalCounter,
    expectedActiveSessionId,
    providedFields,
    csvParseErrors,
    backendKind = 'production',
    sdk = defaultFirestoreSdkOps,
    safetyStore = indexedDbSafetyBackupStore,
    storage = typeof localStorage !== 'undefined' ? localStorage : undefined,
  } = params;

  if (!userId || !emailVerified) {
    throw new Error('Verified cloud account sign-in is required before importing into Cloud Firestore.');
  }

  if (Array.isArray(csvParseErrors) && csvParseErrors.length > 0) {
    throw new CsvValidationError(
      [...csvParseErrors],
      `CSV import rejected before any write due to malformed CSV: ${csvParseErrors[0]}`
    );
  }

  if (!Array.isArray(newSpools) || newSpools.length === 0) {
    throw new CsvValidationError(
      ['No spool rows provided.'],
      'CSV import rejected: no spool rows provided.'
    );
  }

  // Step 1: Complete pre-flight validation of incoming CSV rows BEFORE any sanitisation,
  // clamping, or Firestore reads/writes!
  // Capture non-enumerable CSV column-presence metadata BEFORE any object spread.
  const explicitProvidedSet: ReadonlySet<CsvSpoolField> | null =
    providedFields instanceof Set
      ? providedFields
      : Array.isArray(providedFields) && providedFields.length > 0
      ? new Set(providedFields)
      : null;

  const rowValidationErrors: string[] = [];
  for (let i = 0; i < newSpools.length; i++) {
    const raw = newSpools[i];
    const rowFields = explicitProvidedSet ?? getCsvProvidedFields(raw);
    const errs = validateSpoolImportRow(raw, i + 1, rowFields);
    if (errs.length > 0) {
      rowValidationErrors.push(...errs);
    }
  }
  if (rowValidationErrors.length > 0) {
    throw new CsvValidationError(rowValidationErrors);
  }

  const incomingEntries: Array<{
    raw: SpoolInput;
    rowFields: ReadonlySet<CsvSpoolField> | null;
    normCode: string;
    index: number;
  }> = [];
  const seenIncomingCodes = new Map<string, number>();
  for (let i = 0; i < newSpools.length; i++) {
    const raw = newSpools[i];
    const rowFields = explicitProvidedSet ?? getCsvProvidedFields(raw);
    const rawCodeStr = String(raw.spoolCode ?? '').trim();
    const normCode = normalizeSpoolCodeKey(rawCodeStr);
    if (seenIncomingCodes.has(normCode)) {
      throw new DuplicateSpoolCodeError({
        spoolCode: normCode,
        conflictingSpoolId: `csv_row_${seenIncomingCodes.get(normCode)! + 1}`,
        sessionId: expectedActiveSessionId ?? '',
        message: `CSV import rejected before any write: duplicate spool code "${normCode}" appears on multiple rows.`,
      });
    }
    seenIncomingCodes.set(normCode, i);
    incomingEntries.push({ raw, rowFields, normCode, index: i });
  }

  // Step 2: Gate destructive cloud replacement immediately when production safety lock is active
  if (replaceExisting && backendKind === 'production' && !CLOUD_RESTORE_EMULATOR_VERIFIED) {
    return {
      success: false,
      strategy: 'blocked',
      status: 'blocked_cloud_safety_lock',
      updatedCount: 0,
      createdCount: 0,
      totalActiveSpools: 0,
      highestSpoolNumber: currentLocalCounter.highestSpoolNumber || 0,
      blockedBySafetyLock: true,
      error: `Destructive cloud CSV replacement is disabled until Firebase Emulator Suite verification is completed. ${CLOUD_SAFETY_LOCK_MESSAGE}`,
    };
  }

  // Step 3: Authoritatively read live server dataset state before planning any mutation
  const backend = createFirebaseFirestoreBackend(db, { sdk, backendKind });
  const legacyRegistryDocId = getDatasetRegistryDocId(userId);
  const [liveReg, rawSpools, rawLocations, liveP3C, liveCounter] = await Promise.all([
    backend.getDatasetRegistry(userId),
    backend.listUserSpools(userId),
    backend.listUserLocations(userId),
    backend.getP3CSlotMap(userId),
    backend.getSpoolCounter(userId),
  ]);

  const liveActiveSessionId = liveReg?.activeSessionId || '';
  const liveRevision = liveReg?.revision ?? 0;

  if (expectedActiveSessionId !== undefined && liveActiveSessionId !== expectedActiveSessionId) {
    throw new StaleDatasetSessionError({
      expectedActiveSessionId,
      liveActiveSessionId,
      liveRevision,
    });
  }

  const activeLiveSpools = filterActiveCloudSpools(rawSpools, liveActiveSessionId);
  const activeLiveLocations = filterActiveCloudLocations(
    rawLocations,
    liveActiveSessionId,
    legacyRegistryDocId
  );

  const liveByCode = new Map<string, SpoolRecord>();
  for (const s of activeLiveSpools) {
    liveByCode.set(normalizeSpoolCodeKey(s.spoolCode), s);
  }

  // Resolve each incoming CSV row against any matching live record so omitted CSV columns
  // NEVER overwrite existing historical dates or attributes with defaults.
  const resolvedEntries = incomingEntries.map((entry) => {
    const existing = liveByCode.get(entry.normCode);
    const clean = existing
      ? mergeSpoolInputWithExisting(existing, entry.raw, entry.rowFields, currentDevice)
      : sanitizeSpoolInput(
          {
            ...entry.raw,
            lastModifiedByDevice:
              entry.rowFields === null || entry.rowFields.has('lastModifiedByDevice')
                ? resolvePreservedWorkstationAttribution(
                    entry.raw.lastModifiedByDevice,
                    currentDevice
                  )
                : currentDevice,
          },
          entry.index + 1
        );
    return { existing, clean, normCode: entry.normCode };
  });

  const effectiveLocations =
    activeLiveLocations.length > 0 ? activeLiveLocations : DEFAULT_STORAGE_LOCATIONS;
  const effectiveP3CMap = liveP3C ?? buildDefaultP3CSlotMap(activeLiveSpools);
  const effectiveCounter: SpoolCounterSettings = {
    highestSpoolNumber: Math.max(
      liveCounter?.highestSpoolNumber ?? 0,
      currentLocalCounter.highestSpoolNumber ?? 0,
      getHighestSpoolNumber(activeLiveSpools, 0),
      getHighestSpoolNumber(
        resolvedEntries.map((entry) => ({ spoolCode: entry.clean.spoolCode })),
        0
      )
    ),
    archiveSheetId: liveCounter?.archiveSheetId || currentLocalCounter.archiveSheetId || '',
    archiveSheetName: liveCounter?.archiveSheetName || currentLocalCounter.archiveSheetName || '',
    archiveSheetTab: liveCounter?.archiveSheetTab || currentLocalCounter.archiveSheetTab || '',
  };

  const baselineSnapshot: CloudDatasetStateSnapshot = {
    activeSessionId: liveActiveSessionId,
    revision: liveRevision,
    spools: activeLiveSpools,
    locations: activeLiveLocations,
    p3cSlotMap: liveP3C,
    spoolCounter: liveCounter,
  };
  const baselineFingerprint = computeCloudDatasetFingerprint(baselineSnapshot);

  // Step 4: Replace Mode — NEVER delete-then-recreate! Always use staged atomic replacement!
  if (replaceExisting) {
    const nowIso = new Date().toISOString();
    const replacementSpools: SpoolRecord[] = resolvedEntries.map((entry, idx) => {
      const existingMatch = entry.existing;
      return {
        ...entry.clean,
        // Preserve matching existing spool ID so executeCloudRestoration remaps P3C slots seamlessly
        id: existingMatch ? existingMatch.id : `csv_replace_${idx + 1}`,
        userId,
        createdAt: existingMatch?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
    });

    const backupPayload = exportCompleteBackup({
      spools: replacementSpools,
      locations: effectiveLocations,
      p3cSlotMap: effectiveP3CMap,
      spoolCounter: effectiveCounter,
      usageLog: currentUsageLog,
      costConfig: currentCostConfig,
      currentDevice,
    });

    const res = await executeCloudRestoration({
      backend,
      userId,
      emailVerified,
      backup: backupPayload,
      mode: 'replace',
      currentDevice,
      currentUsageLog,
      currentCostConfig,
      currentLocalCounter: effectiveCounter,
      previewRevision: liveRevision,
      previewStateFingerprint: baselineFingerprint,
      safetyStore,
      storage,
    });

    const matchedCount = resolvedEntries.filter((e) => Boolean(e.existing)).length;
    const createdCount = resolvedEntries.length - matchedCount;

    if (!res.success) {
      return {
        success: false,
        strategy: 'staged_atomic_replace',
        status:
          res.status === 'blocked_cloud_safety_lock'
            ? 'blocked_cloud_safety_lock'
            : res.status === 'aborted_concurrent_edit'
            ? 'aborted_concurrent_modification'
            : res.status === 'failed_rolled_back'
            ? 'failed_rolled_back'
            : 'failed',
        updatedCount: 0,
        createdCount: 0,
        totalActiveSpools: activeLiveSpools.length,
        highestSpoolNumber: liveCounter?.highestSpoolNumber ?? currentLocalCounter.highestSpoolNumber ?? 0,
        blockedBySafetyLock: res.blockedBySafetyLock,
        safetyCheckpointId: res.safetyCheckpointId || undefined,
        restorationResult: res,
        error: res.error || `Staged cloud CSV replacement failed (${res.status}).`,
      };
    }

    return {
      success: true,
      strategy: 'staged_atomic_replace',
      status: 'completed',
      updatedCount: matchedCount,
      createdCount,
      totalActiveSpools: res.spoolCount,
      highestSpoolNumber: res.highestSpoolNumber,
      safetyCheckpointId: res.safetyCheckpointId || undefined,
      restorationResult: res,
    };
  }

  // Step 5: Merge Mode — Pre-validate EVERY brand-new spool code against /spoolCodeLocks BEFORE any write!
  const matchedUpdates: Array<{ existing: SpoolRecord; clean: SpoolInput; normCode: string }> = [];
  const brandNewCreates: Array<{ clean: SpoolInput; normCode: string }> = [];

  for (const entry of resolvedEntries) {
    if (entry.existing) {
      matchedUpdates.push({ existing: entry.existing, clean: entry.clean, normCode: entry.normCode });
    } else {
      brandNewCreates.push({ clean: entry.clean, normCode: entry.normCode });
    }
  }

  // Check retired/conflicting physical spool-code locks for ALL brand-new codes BEFORE writing anything
  const LOCK_CHECK_CHUNK = 50;
  for (let i = 0; i < brandNewCreates.length; i += LOCK_CHECK_CHUNK) {
    const slice = brandNewCreates.slice(i, i + LOCK_CHECK_CHUNK);
    const lockSnaps = await Promise.all(
      slice.map((entry) => {
        const lockId = makeSpoolCodeLockId(userId, liveActiveSessionId, entry.normCode);
        return sdk
          .getDocFromServer(sdk.doc(db, SPOOL_CODE_LOCKS_COLLECTION, lockId))
          .then((snap) =>
            assertAuthoritativeDocSnapshot(snap, `${SPOOL_CODE_LOCKS_COLLECTION}/${lockId}`)
          );
      })
    );
    for (let j = 0; j < slice.length; j++) {
      const entry = slice[j];
      const snap = lockSnaps[j];
      if (!snap.exists()) continue;
      const parsedLock = parseAndValidateSpoolCodeLockDoc(snap.data(), userId);
      if (!parsedLock.active) {
        throw new RetiredSpoolCodeError({
          spoolCode: entry.normCode,
          retiredSpoolId: parsedLock.spoolId,
          sessionId: liveActiveSessionId,
          message: `CSV merge rejected before any write: physical spool code "${entry.normCode}" was previously retired for spool "${parsedLock.spoolId}" and cannot be reused.`,
        });
      }
      throw new DuplicateSpoolCodeError({
        spoolCode: entry.normCode,
        conflictingSpoolId: parsedLock.spoolId,
        sessionId: liveActiveSessionId,
        message: `CSV merge rejected before any write: spool code "${entry.normCode}" is already locked by spool "${parsedLock.spoolId}".`,
      });
    }
  }

  const needsCounterWrite =
    !liveCounter || effectiveCounter.highestSpoolNumber > liveCounter.highestSpoolNumber;

  // Estimate worst-case single-transaction writes (matched updates may need +1 lock backfill on legacy accounts)
  const worstCaseSingleTxWrites =
    matchedUpdates.length * 2 + brandNewCreates.length * 2 + (needsCounterWrite ? 1 : 0) + 1;

  // Step 5A: Small/medium merge -> ONE single atomic in-place transaction preserving ALL doc IDs & locks!
  if (worstCaseSingleTxWrites <= MAX_ATOMIC_TX_WRITES) {
    const ts = sdk.serverTimestamp();
    const ops: RevisionedCloudWriteOp[] = [];

    for (const item of matchedUpdates) {
      ops.push({
        type: 'update',
        collection: 'spools',
        id: item.existing.id,
        data: {
          ...item.clean,
          updatedAt: ts,
        },
      });
    }

    brandNewCreates.forEach((item, idx) => {
      const uniqueHint = `${Date.now().toString(36)}_${idx}_${item.normCode.replace(/[^A-Z0-9_-]/g, '')}`;
      const newDocId = makeActiveSpoolDocId(liveActiveSessionId, uniqueHint);
      ops.push({
        type: 'set',
        collection: 'spools',
        id: newDocId,
        data: {
          ...item.clean,
          userId,
          createdAt: ts,
          updatedAt: ts,
        },
      });
    });

    if (needsCounterWrite) {
      ops.push({
        type: 'set',
        collection: 'spoolCounters',
        id: userId,
        data: {
          userId,
          highestSpoolNumber: effectiveCounter.highestSpoolNumber,
          archiveSheetId: effectiveCounter.archiveSheetId,
          archiveSheetName: effectiveCounter.archiveSheetName,
          archiveSheetTab: effectiveCounter.archiveSheetTab,
          updatedAt: ts,
        },
      });
    }

    const { newRevision } = await commitCloudMutationWithRevision({
      db,
      userId,
      ops,
      expectedActiveSessionId: liveActiveSessionId,
      expectedRevision: liveRevision,
      sdk,
    });

    return {
      success: true,
      strategy: 'in_place_atomic_merge',
      status: 'completed',
      updatedCount: matchedUpdates.length,
      createdCount: brandNewCreates.length,
      totalActiveSpools: activeLiveSpools.length + brandNewCreates.length,
      highestSpoolNumber: effectiveCounter.highestSpoolNumber,
      newRevision,
    };
  }

  // Step 5B: Large merge exceeding single-transaction budget -> staged atomic activation (NEVER partial chunks!)
  if (backendKind === 'production' && !CLOUD_RESTORE_EMULATOR_VERIFIED) {
    return {
      success: false,
      strategy: 'blocked',
      status: 'blocked_cloud_safety_lock',
      updatedCount: 0,
      createdCount: 0,
      totalActiveSpools: activeLiveSpools.length,
      highestSpoolNumber: liveCounter?.highestSpoolNumber ?? currentLocalCounter.highestSpoolNumber ?? 0,
      blockedBySafetyLock: true,
      error: `Large cloud CSV merge (${resolvedEntries.length} rows, requiring ${worstCaseSingleTxWrites} writes > ${MAX_ATOMIC_TX_WRITES} single-transaction limit) requires staged atomic activation, which is disabled pending Firebase Emulator Suite verification.`,
    };
  }

  const nowIso = new Date().toISOString();
  const mergedMap = new Map<string, SpoolRecord>();
  for (const existing of activeLiveSpools) {
    mergedMap.set(normalizeSpoolCodeKey(existing.spoolCode), existing);
  }
  for (const item of matchedUpdates) {
    mergedMap.set(item.normCode, {
      ...item.existing,
      ...item.clean,
      id: item.existing.id,
      userId,
      createdAt: item.existing.createdAt,
      updatedAt: nowIso,
    });
  }
  brandNewCreates.forEach((item, idx) => {
    mergedMap.set(item.normCode, {
      ...item.clean,
      id: `csv_merge_new_${idx + 1}`,
      userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  });

  const mergedBackup = exportCompleteBackup({
    spools: Array.from(mergedMap.values()),
    locations: effectiveLocations,
    p3cSlotMap: effectiveP3CMap,
    spoolCounter: effectiveCounter,
    usageLog: currentUsageLog,
    costConfig: currentCostConfig,
    currentDevice,
  });

  const res = await executeCloudRestoration({
    backend,
    userId,
    emailVerified,
    backup: mergedBackup,
    mode: 'replace',
    currentDevice,
    currentUsageLog,
    currentCostConfig,
    currentLocalCounter: effectiveCounter,
    previewRevision: liveRevision,
    previewStateFingerprint: baselineFingerprint,
    safetyStore,
    storage,
  });

  if (!res.success) {
    return {
      success: false,
      strategy: 'staged_atomic_merge',
      status:
        res.status === 'blocked_cloud_safety_lock'
          ? 'blocked_cloud_safety_lock'
          : res.status === 'aborted_concurrent_edit'
          ? 'aborted_concurrent_modification'
          : res.status === 'failed_rolled_back'
          ? 'failed_rolled_back'
          : 'failed',
      updatedCount: 0,
      createdCount: 0,
      totalActiveSpools: activeLiveSpools.length,
      highestSpoolNumber: liveCounter?.highestSpoolNumber ?? currentLocalCounter.highestSpoolNumber ?? 0,
      blockedBySafetyLock: res.blockedBySafetyLock,
      safetyCheckpointId: res.safetyCheckpointId || undefined,
      restorationResult: res,
      error: res.error || `Staged large cloud CSV merge failed (${res.status}).`,
    };
  }

  return {
    success: true,
    strategy: 'staged_atomic_merge',
    status: 'completed',
    updatedCount: matchedUpdates.length,
    createdCount: brandNewCreates.length,
    totalActiveSpools: res.spoolCount,
    highestSpoolNumber: res.highestSpoolNumber,
    safetyCheckpointId: res.safetyCheckpointId || undefined,
    restorationResult: res,
  };
}

/**
 * Real Firebase Firestore implementation of FirestoreRestorationBackend.
 * Marked explicitly as `backendKind: 'production'` so the engine-level cloud safety lock
 * enforces CLOUD_RESTORE_EMULATOR_VERIFIED across every restoration, reversion, cleanup,
 * and recovery entry point (unless an explicit test override is passed).
 *
 * Every safety-critical read uses `getDocFromServer` / `getDocsFromServer`, rejects cached
 * or pending-write snapshots, validates logical registry consistency, and executes mutations
 * transactionally against `/datasetRegistries/{userId}`.
 */
export function createFirebaseFirestoreBackend(
  db: Firestore,
  options?: {
    sdk?: FirestoreSdkOps;
    backendKind?: 'production' | 'isolated_test';
  }
): FirestoreRestorationBackend {
  const sdk = options?.sdk ?? defaultFirestoreSdkOps;
  const backendKind = options?.backendKind ?? 'production';

  const listUserSpools = async (userId: string): Promise<SpoolRecord[]> => {
    const spoolsRef = sdk.collection(db, 'spools');
    const q = sdk.query(spoolsRef, sdk.where('userId', '==', userId));
    const snap = assertAuthoritativeQuerySnapshot(
      await sdk.getDocsFromServer(q),
      `spools(${userId})`
    );
    return snap.docs.map((d) => {
      const data = d.data();
      const remG = Number(data.remainingWeightG ?? 0);
      const loc = normalizeLocationName(String(data.location ?? 'Long Shelf'));
      return {
        id: d.id,
        userId: String(data.userId ?? userId),
        spoolCode: String(data.spoolCode ?? ''),
        brand: String(data.brand ?? ''),
        material: String(data.material ?? ''),
        colorName: String(data.colorName ?? ''),
        colorHex: String(data.colorHex ?? '#64748B'),
        location: loc,
        status: remG <= 0 || data.status === 2 || loc.toLowerCase() === 'finished' ? 2 : 1,
        remainingWeightG: remG,
        initialWeightG: Number(data.initialWeightG ?? 1000),
        emptySpoolWeightG: Number(data.emptySpoolWeightG ?? 200),
        diameterMm: Number(data.diameterMm ?? 1.75),
        nozzleTempC: String(data.nozzleTempC ?? ''),
        bedTempC: String(data.bedTempC ?? ''),
        notes: String(data.notes ?? ''),
        lastModifiedByDevice: String(data.lastModifiedByDevice ?? ''),
        lastDriedDate: (data.lastDriedDate as string | null) ?? null,
        enteredDate: (data.enteredDate as string | null) ?? null,
        finishedDate: (data.finishedDate as string | null) ?? null,
        createdAt: data.createdAt as SpoolRecord['createdAt'],
        updatedAt: data.updatedAt as SpoolRecord['updatedAt'],
      };
    });
  };

  const listUserLocations = async (userId: string): Promise<StorageLocationConfig[]> => {
    const locsRef = sdk.collection(db, 'locations');
    const q = sdk.query(locsRef, sdk.where('userId', '==', userId));
    const snap = assertAuthoritativeQuerySnapshot(
      await sdk.getDocsFromServer(q),
      `locations(${userId})`
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: String(data.userId ?? userId),
        name: String(data.name ?? ''),
        category: data.category === 'hardware' ? 'hardware' : 'shelf',
        slotCount: Math.max(0, Number(data.slotCount ?? 0)),
        subtitle: String(data.subtitle ?? ''),
        createdAt: data.createdAt as StorageLocationConfig['createdAt'],
        updatedAt: data.updatedAt as StorageLocationConfig['updatedAt'],
      };
    });
  };

  const getDatasetRegistry = async (userId: string): Promise<DatasetRegistryState | null> => {
    const res = await readServerDatasetRegistryWithSource(db, userId, sdk);
    return res.registry;
  };

  const getP3CSlotMap = async (userId: string): Promise<P3CSlotMapState | null> => {
    const ref = sdk.doc(db, 'p3cSlotMaps', userId);
    const snap = assertAuthoritativeDocSnapshot(
      await sdk.getDocFromServer(ref),
      `p3cSlotMaps/${userId}`
    );
    if (!snap.exists()) return null;
    return parseP3CSlotMapDoc((snap.data() || {}) as Record<string, unknown>);
  };

  const getSpoolCounter = async (userId: string): Promise<SpoolCounterSettings | null> => {
    const ref = sdk.doc(db, 'spoolCounters', userId);
    const snap = assertAuthoritativeDocSnapshot(
      await sdk.getDocFromServer(ref),
      `spoolCounters/${userId}`
    );
    if (!snap.exists()) return null;
    return parseSpoolCounterDoc((snap.data() || {}) as Record<string, unknown>);
  };

  const backend: FirestoreRestorationBackend = {
    backendKind,
    listUserSpools,
    listUserLocations,
    getDatasetRegistry,
    getP3CSlotMap,
    getSpoolCounter,

    async commitBatch(ops: FirestoreWriteOp[]): Promise<void> {
      if (ops.length === 0) return;
      if (ops.length > 500) {
        throw new Error(`Firestore writeBatch limit exceeded: ${ops.length} operations (max 500).`);
      }
      const batch = sdk.writeBatch(db);
      for (const op of ops) {
        const ref = sdk.doc(db, op.collection, op.id);
        if (op.type === 'set') {
          batch.set(ref, op.data || {});
        } else {
          batch.delete(ref);
        }
      }
      await batch.commit();
    },

    async runDatasetActivationTransaction(
      params: DatasetActivationTransactionParams
    ): Promise<DatasetActivationTransactionResult> {
      const {
        userId,
        expectedRevision,
        expectedActiveSessionId,
        expectedStateFingerprint,
        baselineSnapshot,
        activationOps,
      } = params;
      const legacyRegistryDocId = getDatasetRegistryDocId(userId);

      // Phase 1: Full-collection server-authoritative state verification prior to transaction
      const [regInfo, rawSpools, rawLocations, liveP3C, liveCounter] = await Promise.all([
        readServerDatasetRegistryWithSource(db, userId, sdk),
        listUserSpools(userId),
        listUserLocations(userId),
        getP3CSlotMap(userId),
        getSpoolCounter(userId),
      ]);

      const liveReg = regInfo.registry;
      const liveActiveSessionId = liveReg?.activeSessionId || '';
      const liveRevision = liveReg?.revision ?? 0;
      const liveSnapshot: CloudDatasetStateSnapshot = {
        activeSessionId: liveActiveSessionId,
        revision: liveRevision,
        spools: filterActiveCloudSpools(rawSpools, liveActiveSessionId),
        locations: filterActiveCloudLocations(rawLocations, liveActiveSessionId, legacyRegistryDocId),
        p3cSlotMap: liveP3C,
        spoolCounter: liveCounter,
      };
      const liveFingerprint = computeCloudDatasetFingerprint(liveSnapshot);

      if (
        liveRevision !== expectedRevision ||
        liveActiveSessionId !== expectedActiveSessionId ||
        liveFingerprint !== expectedStateFingerprint
      ) {
        const conflictCodes = baselineSnapshot
          ? describeCloudDatasetChanges(baselineSnapshot, liveSnapshot)
          : [`datasetRevision:${expectedRevision}->${liveRevision}`];
        return {
          committed: false,
          reason: 'concurrent_modification',
          details: `Concurrent cloud inventory modification detected before activation (${conflictCodes.join(', ') || 'state changed'}).`,
          conflictCodes: conflictCodes.length > 0 ? conflictCodes : ['liveDatasetStateChanged'],
          liveRevision,
        };
      }

      // Phase 2: Unconditional authoritative Firestore transaction.
      // ALWAYS reads `datasetRegistries/{userId}` via `tx.get(regRef)` even if it did not exist
      // in Phase 1 — catching any concurrent initialisation or edit (e.g. 750g -> 317g) atomically!
      const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);
      const legacyRegRef = sdk.doc(db, 'locations', legacyRegistryDocId);
      const p3cRef = sdk.doc(db, 'p3cSlotMaps', userId);
      const counterRef = sdk.doc(db, 'spoolCounters', userId);
      const hadLegacyInPhase1 = regInfo.source === 'legacy';

      return sdk.runTransaction(db, async (tx) => {
        const [regSnap, p3cSnap, counterSnap] = await Promise.all([
          tx.get(regRef),
          tx.get(p3cRef),
          tx.get(counterRef),
        ]);

        let txReg: DatasetRegistryState | null = null;
        let existingCreatedAt: unknown = undefined;

        if (regSnap.exists()) {
          const rawReg = regSnap.data();
          txReg = parseAndValidateDatasetRegistryDoc(rawReg, userId);
          existingCreatedAt = rawReg?.createdAt;
        } else if (hadLegacyInPhase1) {
          const legacyTxSnap = await tx.get(legacyRegRef);
          txReg = legacyTxSnap.exists()
            ? normalizeLegacyDatasetRegistryForMigration(legacyTxSnap.data() || {}, userId)
            : null;
        }

        const txRevision = txReg?.revision ?? 0;
        const txActiveSession = txReg?.activeSessionId || '';
        const txConflicts: string[] = [];

        if (txRevision !== expectedRevision) {
          txConflicts.push(`datasetRevision:${expectedRevision}->${txRevision}`);
        }
        if (txActiveSession !== expectedActiveSessionId) {
          txConflicts.push(
            `activeSession:${expectedActiveSessionId || 'legacy'}->${txActiveSession || 'legacy'}`
          );
        }

        if (baselineSnapshot) {
          const txP3C = p3cSnap.exists()
            ? parseP3CSlotMapDoc((p3cSnap.data() || {}) as Record<string, unknown>)
            : null;
          const txCounter = counterSnap.exists()
            ? parseSpoolCounterDoc((counterSnap.data() || {}) as Record<string, unknown>)
            : null;

          if (JSON.stringify(txP3C) !== JSON.stringify(baselineSnapshot.p3cSlotMap)) {
            txConflicts.push('p3cSlotMap (modified)');
          }
          if (JSON.stringify(txCounter) !== JSON.stringify(baselineSnapshot.spoolCounter)) {
            txConflicts.push('spoolCounter (modified)');
          }
        }

        if (txConflicts.length > 0) {
          return {
            committed: false as const,
            reason: 'concurrent_modification' as const,
            details: `Transactional activation rejected due to concurrent workstation change (${txConflicts.join(', ')}).`,
            conflictCodes: txConflicts,
            liveRevision: txRevision,
          };
        }

        const ts = sdk.serverTimestamp();
        for (const op of activationOps) {
          const ref = sdk.doc(db, op.collection, op.id);
          if (op.type === 'set') {
            if (op.collection === DATASET_REGISTRY_COLLECTION && op.id === userId) {
              const payload = {
                ...(op.data || {}),
                createdAt: existingCreatedAt !== undefined ? existingCreatedAt : ts,
                updatedAt: ts,
              };
              // Re-validate strict registry invariants right before commit
              parseAndValidateDatasetRegistryDoc(payload, userId);
              tx.set(ref, payload);
            } else {
              tx.set(ref, op.data || {});
            }
          } else {
            tx.delete(ref);
          }
        }

        return {
          committed: true as const,
          newRevision: expectedRevision + 1,
        };
      });
    },

    async commitRevisionedMutation({ userId, ops, expectedActiveSessionId }) {
      const revisionedOps: RevisionedCloudWriteOp[] = [];
      for (const op of ops) {
        if (
          op.collection === DATASET_REGISTRY_COLLECTION ||
          op.collection === SPOOL_CODE_LOCKS_COLLECTION
        ) {
          throw new Error(
            'commitRevisionedMutation manages datasetRegistries and spoolCodeLocks automatically; do not pass them in ops.'
          );
        }
        revisionedOps.push({
          type: op.type,
          collection: op.collection,
          id: op.id,
          data: op.data,
        });
      }
      return commitCloudMutationWithRevision({
        db,
        userId,
        ops: revisionedOps,
        expectedActiveSessionId,
        sdk,
      });
    },

    async updateDatasetRegistryTransaction(
      params: DatasetRegistryTransactionParams
    ): Promise<{ newRevision: number; registry: DatasetRegistryState }> {
      const {
        userId,
        expectedActiveSessionId,
        expectedRevision,
        buildNextState,
        extraOps = [],
      } = params;
      const regRef = sdk.doc(db, DATASET_REGISTRY_COLLECTION, userId);

      // If dedicated registry doesn't exist yet, inspect legacy registry non-destructively
      let legacyFallback: DatasetRegistryState | null = null;
      const preSnap = assertAuthoritativeDocSnapshot(
        await sdk.getDocFromServer(regRef),
        `${DATASET_REGISTRY_COLLECTION}/${userId}`
      );
      if (preSnap.exists()) {
        parseAndValidateDatasetRegistryDoc(preSnap.data(), userId);
      } else {
        legacyFallback = await readLegacyLocationRegistryFromServer(db, userId, sdk);
      }

      return sdk.runTransaction(db, async (tx) => {
        const regSnap = await tx.get(regRef);
        const ts = sdk.serverTimestamp();

        let liveReg: DatasetRegistryState | null = null;
        let createdAtValue: unknown = ts;

        if (regSnap.exists()) {
          const raw = regSnap.data();
          liveReg = parseAndValidateDatasetRegistryDoc(raw, userId);
          createdAtValue = raw?.createdAt ?? ts;
        } else if (legacyFallback) {
          const legacyRef = sdk.doc(db, 'locations', getDatasetRegistryDocId(userId));
          const legacyTxSnap = await tx.get(legacyRef);
          liveReg = legacyTxSnap.exists()
            ? normalizeLegacyDatasetRegistryForMigration(legacyTxSnap.data() || {}, userId)
            : legacyFallback;
        }

        const liveActive = liveReg?.activeSessionId || '';
        const liveRev = liveReg?.revision ?? 0;

        if (expectedActiveSessionId !== undefined && liveActive !== expectedActiveSessionId) {
          throw new Error(
            `Dataset registry transaction rejected: activeSessionId mismatch (expected "${expectedActiveSessionId}", got "${liveActive}").`
          );
        }

        if (expectedRevision !== undefined && liveRev !== expectedRevision) {
          throw new Error(
            `Dataset registry transaction rejected: revision mismatch (expected ${expectedRevision}, got ${liveRev}).`
          );
        }

        const candidateNext = buildNextState(liveReg);
        const expectedNextRevision = liveRev + 1;
        const nextState: DatasetRegistryState = {
          ...candidateNext,
          stagingSessionId: candidateNext.stagingSessionId ?? '',
          revision: expectedNextRevision,
        };

        const payload = buildDatasetRegistryFirestorePayload(userId, nextState, {
          createdAt: createdAtValue,
          updatedAt: ts,
        });

        tx.set(regRef, payload);

        for (const op of extraOps) {
          const ref = sdk.doc(db, op.collection, op.id);
          if (op.type === 'set') {
            tx.set(ref, op.data || {});
          } else {
            tx.delete(ref);
          }
        }

        return { newRevision: expectedNextRevision, registry: nextState };
      });
    },

    serverTimestamp(): unknown {
      return sdk.serverTimestamp();
    },
  };

  return Object.freeze(backend);
}
