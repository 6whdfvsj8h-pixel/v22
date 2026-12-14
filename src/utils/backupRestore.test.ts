import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CostConfigState,
  P3CSlotMapState,
  RestoreJournal,
  SpoolCounterSettings,
  SpoolRecord,
  SpoolVaultBackupV1,
  StorageLocationConfig,
  UsageLogEntry,
} from '../types';
import {
  exportCompleteBackup,
  validateBackupPayload,
  applyApprovedCorrections,
  computeRestoreDiff,
  mergeUsageLogs,
  readRestoreJournal,
  RESTORE_JOURNAL_STORAGE_KEY,
} from './backupRestore';
import {
  computeBackupChecksum,
  SafetyBackupStore,
  SafetyCheckpointSummary,
} from './indexedDbBackup';
import {
  ALL_LOCAL_RESTORE_KEY_LIST,
  applyCloudInventoryMutationWithRevision,
  buildDatasetRegistryFirestorePayload,
  CLOUD_RESTORE_EMULATOR_VERIFIED,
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
  executeLocalRestoration,
  extractDatasetRegistryFromLocations,
  filterActiveCloudLocations,
  filterActiveCloudSpools,
  FirestoreRestorationBackend,
  FirestoreWriteOp,
  formatDatasetRegistrySubtitle,
  getDatasetRegistryDocId,
  LOCAL_RESTORE_KEYS,
  makeSpoolCodeLockId,
  normalizeLegacyDatasetRegistryForMigration,
  normalizeSpoolCodeKey,
  parseAndValidateDatasetRegistryDoc,
  parseAndValidateSpoolCodeLockDoc,
  parseDatasetRegistrySubtitle,
  readAuthoritativeDatasetRegistry,
  recoverInterruptedCloudRestoration,
  recoverInterruptedLocalRestoration,
  revertCloudDatasetToPrevious,
  SPOOL_CODE_LOCKS_COLLECTION,
  SYSTEM_DATASET_REGISTRY_NAME,
} from './backupRestoreEngine';
import {
  AtomicTransactionBudgetExceededError,
  AuthoritativeServerReadError,
  commitCloudMutationWithRevision,
  createFirebaseFirestoreBackend,
  DocSnapshotLike,
  DuplicateSpoolCodeError,
  executeCloudCsvImport,
  FirestoreSdkOps,
  InitialisationIntegrityError,
  initializeCloudAccountAtomically,
  QuerySnapshotLike,
  RetiredSpoolCodeError,
  seedInitialCloudInventoryIfEmpty,
  StaleDatasetSessionError,
  TransactionLike,
  WriteBatchLike,
} from './firestoreRestoreBackend';
import {
  CsvValidationError,
  exportSpoolsToCsv,
  parseSpoolsFromCsv,
} from './filamentLogic';
import type { Firestore } from 'firebase/firestore';
import type { SpoolInput } from '../types';

// ---------------------------------------------------------------------------
// Test Infrastructure: Fault-Injectable Storage, SafetyStore & Rules-Enforcing Firestore Backend
// ---------------------------------------------------------------------------

class FaultInjectableStorage implements Storage {
  private map = new Map<string, string>();
  private writeCounts = new Map<string, number>();
  private failOnKeyRules = new Map<string, { onWriteNumbers?: Set<number>; always?: boolean; message: string }>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
    this.writeCounts.clear();
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    const nextCount = (this.writeCounts.get(key) || 0) + 1;
    this.writeCounts.set(key, nextCount);
    const rule = this.failOnKeyRules.get(key);
    if (rule && (rule.always || rule.onWriteNumbers?.has(nextCount))) {
      const err = new Error(rule.message);
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, String(value));
  }

  injectFailureOnKey(key: string, opts: { onWriteNumbers?: number[]; always?: boolean; message?: string }): void {
    this.failOnKeyRules.set(key, {
      onWriteNumbers: opts.onWriteNumbers ? new Set(opts.onWriteNumbers) : undefined,
      always: opts.always,
      message: opts.message || `QuotaExceededError writing ${key}`,
    });
  }

  clearFailures(): void {
    this.failOnKeyRules.clear();
    this.writeCounts.clear();
  }

  snapshotAllRestoreKeys(): Record<string, string | null> {
    const snap: Record<string, string | null> = {};
    for (const k of ALL_LOCAL_RESTORE_KEY_LIST) {
      snap[k] = this.getItem(k);
    }
    return snap;
  }
}

class InMemorySafetyBackupStore implements SafetyBackupStore {
  private checkpoints = new Map<string, { json: string; hash: string; summary: SafetyCheckpointSummary }>();
  public failNextSecure = false;
  public corruptNextRead = false;

  async secureAndVerifySafetyBackup(backup: SpoolVaultBackupV1) {
    if (this.failNextSecure) {
      this.failNextSecure = false;
      throw new Error('Simulated IndexedDB write failure');
    }
    const json = JSON.stringify(backup);
    const hash = computeBackupChecksum(json);
    const checkpointId = `safety_test_${Date.now()}_${this.checkpoints.size + 1}_${hash.slice(0, 6)}`;
    this.checkpoints.set(checkpointId, {
      json,
      hash,
      summary: {
        id: checkpointId,
        timestamp: backup.timestamp,
        sourceWorkstation: backup.sourceWorkstation,
        spoolCount: backup.sharedScope.data.spools.length,
        locationCount: backup.sharedScope.data.locations.length,
        hash,
      },
    });
    // Independent read-back check
    const readBack = this.checkpoints.get(checkpointId);
    if (!readBack || computeBackupChecksum(readBack.json) !== hash) {
      throw new Error('Safety checkpoint read-back verification failed');
    }
    return {
      checkpointId,
      hash,
      verifiedSpoolCount: backup.sharedScope.data.spools.length,
    };
  }

  async getVerifiedSafetyBackupById(checkpointId: string, expectedHash?: string) {
    const entry = this.checkpoints.get(checkpointId);
    if (!entry) return null;
    const raw = this.corruptNextRead ? entry.json + 'CORRUPT' : entry.json;
    const actualHash = computeBackupChecksum(raw);
    if (actualHash !== entry.hash || (expectedHash && actualHash !== expectedHash)) {
      throw new Error(`Checksum mismatch on checkpoint ${checkpointId}`);
    }
    return { backup: JSON.parse(raw) as SpoolVaultBackupV1, hash: actualHash };
  }

  async listSafetyBackupCheckpoints(): Promise<SafetyCheckpointSummary[]> {
    return Array.from(this.checkpoints.values()).map((e) => e.summary);
  }
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const VALID_HEX_REGEX = /^#[0-9A-Fa-f]{6}$/;
const VALID_NOZZLES = new Set([
  '0.4mm Hardened',
  '0.2mm Hardened',
  '0.6mm Hardened',
  '0.8mm Hardened',
  '0.4mm (2.85mm)',
]);

/**
 * In-memory Firestore backend that strictly enforces firestore.rules schema constraints,
 * 500-op batch limits, atomic batch commits, monotonic spool counter floor, and injectable faults.
 */
class RulesEnforcingMockFirestoreBackend implements FirestoreRestorationBackend {
  public readonly backendKind: 'production' | 'isolated_test';
  public spools = new Map<string, Record<string, unknown>>();
  public locations = new Map<string, Record<string, unknown>>();
  public p3cSlotMaps = new Map<string, Record<string, unknown>>();
  public spoolCounters = new Map<string, Record<string, unknown>>();
  public datasetRegistries = new Map<string, Record<string, unknown>>();
  public spoolCodeLocks = new Map<string, Record<string, unknown>>();

  public batchLog: Array<{ label: string; opCount: number }> = [];
  public readLog: string[] = [];
  public failOnBatchLabel = new Map<string, string>();
  public simulateLostCommitAckOnBatchLabel = new Map<string, string>();
  public failNextGetDatasetRegistryCount = 0;
  public failGetDatasetRegistryAlways = false;
  public getDatasetRegistryFailureMessage =
    'Simulated Firestore network outage while reading dataset registry';
  public onBeforeBatchCommit?: (label: string, ops: FirestoreWriteOp[]) => void;

  private uid: string;

  constructor(uid: string, backendKind: 'production' | 'isolated_test' = 'isolated_test') {
    this.uid = uid;
    this.backendKind = backendKind;
  }

  private validateDocId(id: string) {
    if (!id || id.length < 1 || id.length > 128 || !VALID_ID_REGEX.test(id)) {
      throw new Error(`firestore.rules violation: invalid doc ID "${id}"`);
    }
  }

  private validateSpoolRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    if (data.userId !== this.uid) throw new Error('firestore.rules violation: spool userId mismatch');
    const allowed = new Set([
      'userId', 'spoolCode', 'brand', 'material', 'colorName', 'colorHex', 'location',
      'status', 'remainingWeightG', 'initialWeightG', 'emptySpoolWeightG', 'diameterMm',
      'nozzleTempC', 'bedTempC', 'notes', 'lastModifiedByDevice', 'lastDriedDate',
      'enteredDate', 'finishedDate', 'createdAt', 'updatedAt',
    ]);
    for (const k of Object.keys(data)) {
      if (!allowed.has(k)) throw new Error(`firestore.rules violation: disallowed spool field "${k}"`);
    }
    if (typeof data.colorHex !== 'string' || !VALID_HEX_REGEX.test(data.colorHex)) {
      throw new Error(`firestore.rules violation: invalid colorHex "${data.colorHex}"`);
    }
    if (typeof data.remainingWeightG !== 'number' || data.remainingWeightG < 0 || data.remainingWeightG > 10000) {
      throw new Error('firestore.rules violation: remainingWeightG out of bounds');
    }
    if (typeof data.initialWeightG !== 'number' || data.initialWeightG < 100 || data.initialWeightG > 10000) {
      throw new Error('firestore.rules violation: initialWeightG out of bounds');
    }
    if (data.status !== 1 && data.status !== 2) {
      throw new Error('firestore.rules violation: invalid spool status');
    }
  }

  private validateLocationRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    if (data.userId !== this.uid) throw new Error('firestore.rules violation: location userId mismatch');
    const allowed = new Set(['userId', 'name', 'category', 'subtitle', 'slotCount', 'createdAt', 'updatedAt']);
    for (const k of Object.keys(data)) {
      if (!allowed.has(k)) throw new Error(`firestore.rules violation: disallowed location field "${k}"`);
    }
    if (typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 80) {
      throw new Error('firestore.rules violation: location name out of bounds');
    }
    if (data.category !== 'hardware' && data.category !== 'shelf') {
      throw new Error('firestore.rules violation: invalid location category');
    }
    if (typeof data.subtitle !== 'string' || data.subtitle.length > 160) {
      throw new Error(`firestore.rules violation: location subtitle > 160 chars (${String(data.subtitle).length})`);
    }
    if (typeof data.slotCount !== 'number' || data.slotCount < 0 || data.slotCount > 16) {
      throw new Error('firestore.rules violation: location slotCount out of bounds');
    }
  }

  private validateP3CRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    if (id !== this.uid || data.userId !== this.uid) {
      throw new Error('firestore.rules violation: p3cSlotMap uid mismatch');
    }
    for (let i = 1; i <= 9; i++) {
      if (typeof data[`slotT${i}`] !== 'string') throw new Error(`firestore.rules violation: slotT${i}`);
      if (!VALID_NOZZLES.has(String(data[`nozzleT${i}`]))) throw new Error(`firestore.rules violation: nozzleT${i}`);
    }
    if (data.unitStatus !== 'Ready' && data.unitStatus !== 'Drying') {
      throw new Error('firestore.rules violation: p3cSlotMap unitStatus');
    }
  }

  private validateCounterRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    if (id !== this.uid || data.userId !== this.uid) {
      throw new Error('firestore.rules violation: spoolCounter uid mismatch');
    }
    const incomingNum = Number(data.highestSpoolNumber);
    if (!Number.isFinite(incomingNum) || incomingNum < 0 || incomingNum > 999999) {
      throw new Error('firestore.rules violation: highestSpoolNumber out of bounds');
    }
    const existing = this.spoolCounters.get(id);
    if (existing && incomingNum < Number(existing.highestSpoolNumber ?? 0)) {
      throw new Error(
        `firestore.rules violation: monotonic counter regression (${incomingNum} < ${existing.highestSpoolNumber})`
      );
    }
  }

  private validateDatasetRegistryRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    if (id !== this.uid || data.userId !== this.uid) {
      throw new Error('firestore.rules violation: datasetRegistry uid mismatch');
    }
    const parsed = parseAndValidateDatasetRegistryDoc(data, this.uid);
    const existing = this.datasetRegistries.get(id);
    if (existing) {
      const existingRev = Number(existing.revision ?? 0);
      if (parsed.revision !== existingRev + 1) {
        throw new Error(
          `firestore.rules violation: datasetRegistry revision must increment by 1 (expected ${existingRev + 1}, got ${parsed.revision})`
        );
      }
      if (existing.createdAt !== undefined && data.createdAt !== existing.createdAt) {
        throw new Error('firestore.rules violation: datasetRegistry createdAt is immutable on update');
      }
    }
  }

  private validateSpoolCodeLockRule(id: string, data: Record<string, unknown>) {
    this.validateDocId(id);
    const parsed = parseAndValidateSpoolCodeLockDoc(data, this.uid);
    const expectedPrefix =
      parsed.sessionId === '' ? `${this.uid}__legacy__` : `${this.uid}__${parsed.sessionId}__`;
    if (!id.startsWith(expectedPrefix)) {
      throw new Error(`firestore.rules violation: spoolCodeLock id "${id}" does not match session "${parsed.sessionId}"`);
    }
    const existing = this.spoolCodeLocks.get(id);
    if (existing) {
      if (
        existing.spoolId !== parsed.spoolId ||
        existing.spoolCodeNormalized !== parsed.spoolCodeNormalized ||
        existing.sessionId !== parsed.sessionId ||
        existing.createdAt !== data.createdAt
      ) {
        throw new Error('firestore.rules violation: spoolCodeLock identity fields are immutable');
      }
    }
  }

  async listUserSpools(userId: string): Promise<SpoolRecord[]> {
    this.readLog.push(`listUserSpools:${userId}`);
    const out: SpoolRecord[] = [];
    for (const [id, data] of this.spools.entries()) {
      if (data.userId === userId) {
        out.push({ ...(data as unknown as SpoolRecord), id });
      }
    }
    return out;
  }

  async listUserLocations(userId: string): Promise<StorageLocationConfig[]> {
    this.readLog.push(`listUserLocations:${userId}`);
    const out: StorageLocationConfig[] = [];
    for (const [id, data] of this.locations.entries()) {
      if (data.userId === userId) {
        out.push({ ...(data as unknown as StorageLocationConfig), id });
      }
    }
    return out;
  }

  private readDatasetRegistryRawSync(userId: string): DatasetRegistryState | null {
    const dedicated = this.datasetRegistries.get(userId);
    if (dedicated) {
      return parseAndValidateDatasetRegistryDoc(dedicated, userId);
    }
    const legacy = this.locations.get(getDatasetRegistryDocId(userId));
    if (!legacy) return null;
    return normalizeLegacyDatasetRegistryForMigration(legacy, userId);
  }

  async getDatasetRegistry(userId: string): Promise<DatasetRegistryState | null> {
    this.readLog.push(`getDatasetRegistry:${userId}`);
    if (this.failGetDatasetRegistryAlways) {
      throw new Error(this.getDatasetRegistryFailureMessage);
    }
    if (this.failNextGetDatasetRegistryCount > 0) {
      this.failNextGetDatasetRegistryCount -= 1;
      throw new Error(this.getDatasetRegistryFailureMessage);
    }
    return this.readDatasetRegistryRawSync(userId);
  }

  async getP3CSlotMap(userId: string): Promise<P3CSlotMapState | null> {
    this.readLog.push(`getP3CSlotMap:${userId}`);
    const d = this.p3cSlotMaps.get(userId);
    if (!d) return null;
    return {
      slots: {
        T1: (d.slotT1 as string) || null,
        T2: (d.slotT2 as string) || null,
        T3: (d.slotT3 as string) || null,
        T4: (d.slotT4 as string) || null,
        T5: (d.slotT5 as string) || null,
        T6: (d.slotT6 as string) || null,
        T7: (d.slotT7 as string) || null,
        T8: (d.slotT8 as string) || null,
        T9: (d.slotT9 as string) || null,
      },
      nozzles: {
        T1: d.nozzleT1 as P3CSlotMapState['nozzles']['T1'],
        T2: d.nozzleT2 as P3CSlotMapState['nozzles']['T2'],
        T3: d.nozzleT3 as P3CSlotMapState['nozzles']['T3'],
        T4: d.nozzleT4 as P3CSlotMapState['nozzles']['T4'],
        T5: d.nozzleT5 as P3CSlotMapState['nozzles']['T5'],
        T6: d.nozzleT6 as P3CSlotMapState['nozzles']['T6'],
        T7: d.nozzleT7 as P3CSlotMapState['nozzles']['T7'],
        T8: d.nozzleT8 as P3CSlotMapState['nozzles']['T8'],
        T9: d.nozzleT9 as P3CSlotMapState['nozzles']['T9'],
      },
      unitStatus: d.unitStatus === 'Drying' ? 'Drying' : 'Ready',
    };
  }

  async getSpoolCounter(userId: string): Promise<SpoolCounterSettings | null> {
    this.readLog.push(`getSpoolCounter:${userId}`);
    const d = this.spoolCounters.get(userId);
    if (!d) return null;
    return {
      highestSpoolNumber: Number(d.highestSpoolNumber ?? 0),
      archiveSheetId: String(d.archiveSheetId ?? ''),
      archiveSheetName: String(d.archiveSheetName ?? ''),
      archiveSheetTab: String(d.archiveSheetTab ?? ''),
    };
  }

  private validateAndApplyOpsAtomic(ops: FirestoreWriteOp[], label: string): void {
    if (ops.length > 500) {
      throw new Error(`Firestore batch limit exceeded (${ops.length} > 500)`);
    }

    // Validate ALL ops before applying ANY op (genuine atomic batch/transaction semantics!)
    for (const op of ops) {
      if (op.type === 'set') {
        const data = op.data || {};
        if (op.collection === 'spools') this.validateSpoolRule(op.id, data);
        else if (op.collection === 'locations') this.validateLocationRule(op.id, data);
        else if (op.collection === 'p3cSlotMaps') this.validateP3CRule(op.id, data);
        else if (op.collection === 'spoolCounters') this.validateCounterRule(op.id, data);
        else if (op.collection === DATASET_REGISTRY_COLLECTION) {
          this.validateDatasetRegistryRule(op.id, data);
        } else if (op.collection === SPOOL_CODE_LOCKS_COLLECTION) {
          this.validateSpoolCodeLockRule(op.id, data);
        }
      } else {
        this.validateDocId(op.id);
        if (op.collection === 'spoolCounters') {
          throw new Error('firestore.rules violation: delete not allowed on spoolCounters');
        }
        if (op.collection === DATASET_REGISTRY_COLLECTION) {
          throw new Error('firestore.rules violation: delete not allowed on datasetRegistries');
        }
        if (op.collection === SPOOL_CODE_LOCKS_COLLECTION) {
          throw new Error('firestore.rules violation: delete not allowed on spoolCodeLocks');
        }
      }
    }

    // Apply all ops atomically
    for (const op of ops) {
      const targetMap =
        op.collection === 'spools'
          ? this.spools
          : op.collection === 'locations'
          ? this.locations
          : op.collection === 'p3cSlotMaps'
          ? this.p3cSlotMaps
          : op.collection === DATASET_REGISTRY_COLLECTION
          ? this.datasetRegistries
          : op.collection === SPOOL_CODE_LOCKS_COLLECTION
          ? this.spoolCodeLocks
          : this.spoolCounters;

      if (op.type === 'set') {
        targetMap.set(op.id, JSON.parse(JSON.stringify(op.data || {})));
      } else {
        targetMap.delete(op.id);
      }
    }

    this.batchLog.push({ label, opCount: ops.length });
  }

  async commitBatch(ops: FirestoreWriteOp[], label: string = 'batch'): Promise<void> {
    if (ops.length > 500) {
      throw new Error(`Firestore batch limit exceeded (${ops.length} > 500)`);
    }
    this.onBeforeBatchCommit?.(label, ops);

    if (this.failOnBatchLabel.has(label)) {
      const msg = this.failOnBatchLabel.get(label)!;
      throw new Error(msg);
    }

    this.validateAndApplyOpsAtomic(ops, label);

    if (this.simulateLostCommitAckOnBatchLabel.has(label)) {
      const msg = this.simulateLostCommitAckOnBatchLabel.get(label)!;
      this.simulateLostCommitAckOnBatchLabel.delete(label);
      throw new Error(msg);
    }
  }

  async runDatasetActivationTransaction(
    params: DatasetActivationTransactionParams
  ): Promise<DatasetActivationTransactionResult> {
    const label = params.label || 'atomic_activation';
    this.onBeforeBatchCommit?.(label, params.activationOps);

    if (this.failOnBatchLabel.has(label)) {
      const msg = this.failOnBatchLabel.get(label)!;
      throw new Error(msg);
    }

    const registryDocId = getDatasetRegistryDocId(params.userId);
    const liveReg = this.readDatasetRegistryRawSync(params.userId);
    const liveActiveSessionId = liveReg?.activeSessionId || '';
    const liveRevision = liveReg?.revision ?? 0;

    const rawSpools: SpoolRecord[] = [];
    for (const [id, data] of this.spools.entries()) {
      if (data.userId === params.userId) rawSpools.push({ ...(data as unknown as SpoolRecord), id });
    }
    const rawLocations: StorageLocationConfig[] = [];
    for (const [id, data] of this.locations.entries()) {
      if (data.userId === params.userId) {
        rawLocations.push({ ...(data as unknown as StorageLocationConfig), id });
      }
    }
    const liveP3C = await this.getP3CSlotMap(params.userId);
    const liveCounter = await this.getSpoolCounter(params.userId);

    const liveSnapshot: CloudDatasetStateSnapshot = {
      activeSessionId: liveActiveSessionId,
      revision: liveRevision,
      spools: filterActiveCloudSpools(rawSpools, liveActiveSessionId),
      locations: filterActiveCloudLocations(rawLocations, liveActiveSessionId, registryDocId),
      p3cSlotMap: liveP3C,
      spoolCounter: liveCounter,
    };
    const liveFingerprint = computeCloudDatasetFingerprint(liveSnapshot);

    if (
      liveRevision !== params.expectedRevision ||
      liveActiveSessionId !== params.expectedActiveSessionId ||
      liveFingerprint !== params.expectedStateFingerprint
    ) {
      const conflictCodes = params.baselineSnapshot
        ? describeCloudDatasetChanges(params.baselineSnapshot, liveSnapshot)
        : [`datasetRevision:${params.expectedRevision}->${liveRevision}`];
      return {
        committed: false,
        reason: 'concurrent_modification',
        details: `Transactional activation rejected due to concurrent workstation change (${conflictCodes.join(', ') || 'state changed'}).`,
        conflictCodes: conflictCodes.length > 0 ? conflictCodes : ['liveDatasetStateChanged'],
        liveRevision,
      };
    }

    const existingDedicatedReg = this.datasetRegistries.get(params.userId);
    const preparedActivationOps = params.activationOps.map((op) => {
      if (
        op.type === 'set' &&
        op.collection === DATASET_REGISTRY_COLLECTION &&
        op.id === params.userId &&
        existingDedicatedReg?.createdAt !== undefined
      ) {
        return {
          ...op,
          data: {
            ...(op.data || {}),
            createdAt: existingDedicatedReg.createdAt,
          },
        };
      }
      return op;
    });

    this.validateAndApplyOpsAtomic(preparedActivationOps, label);

    if (this.simulateLostCommitAckOnBatchLabel.has(label)) {
      const msg = this.simulateLostCommitAckOnBatchLabel.get(label)!;
      this.simulateLostCommitAckOnBatchLabel.delete(label);
      throw new Error(msg);
    }

    return { committed: true, newRevision: params.expectedRevision + 1 };
  }

  async commitRevisionedMutation(params: {
    userId: string;
    ops: FirestoreWriteOp[];
    expectedActiveSessionId?: string;
    label?: string;
  }): Promise<{ newRevision: number }> {
    const existingDedicated = this.datasetRegistries.get(params.userId);
    const liveReg = this.readDatasetRegistryRawSync(params.userId);
    const liveActiveSessionId = liveReg?.activeSessionId || '';
    if (
      params.expectedActiveSessionId !== undefined &&
      liveActiveSessionId !== params.expectedActiveSessionId
    ) {
      throw new StaleDatasetSessionError({
        expectedActiveSessionId: params.expectedActiveSessionId,
        liveActiveSessionId,
        liveRevision: liveReg?.revision ?? 0,
      });
    }
    const nextRevision = (liveReg?.revision ?? 0) + 1;
    const ts = this.serverTimestamp();
    const nextState: DatasetRegistryState = {
      activeSessionId: liveActiveSessionId,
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
      ...params.ops,
      {
        type: 'set',
        collection: DATASET_REGISTRY_COLLECTION,
        id: params.userId,
        data: buildDatasetRegistryFirestorePayload(params.userId, nextState, {
          createdAt: existingDedicated?.createdAt ?? ts,
          updatedAt: ts,
        }),
      },
    ];

    this.validateAndApplyOpsAtomic(combinedOps, params.label || 'revisioned_mutation');
    return { newRevision: nextRevision };
  }

  async updateDatasetRegistryTransaction(
    params: DatasetRegistryTransactionParams
  ): Promise<{ newRevision: number; registry: DatasetRegistryState }> {
    const label = params.label || 'update_dataset_registry';
    this.onBeforeBatchCommit?.(label, params.extraOps || []);

    if (this.failOnBatchLabel.has(label)) {
      const msg = this.failOnBatchLabel.get(label)!;
      throw new Error(msg);
    }

    const existingDedicated = this.datasetRegistries.get(params.userId);
    const liveReg = this.readDatasetRegistryRawSync(params.userId);
    if (
      params.expectedActiveSessionId !== undefined &&
      (liveReg?.activeSessionId || '') !== params.expectedActiveSessionId
    ) {
      throw new Error(
        `Dataset registry transaction rejected: activeSessionId mismatch (expected "${params.expectedActiveSessionId}", got "${liveReg?.activeSessionId || ''}").`
      );
    }
    if (
      params.expectedRevision !== undefined &&
      (liveReg?.revision ?? 0) !== params.expectedRevision
    ) {
      throw new Error(
        `Dataset registry transaction rejected: revision mismatch (expected ${params.expectedRevision}, got ${liveReg?.revision ?? 0}).`
      );
    }

    const nextRevision = (liveReg?.revision ?? 0) + 1;
    const built = params.buildNextState(liveReg);
    const nextState: DatasetRegistryState = {
      ...built,
      stagingSessionId: built.stagingSessionId ?? liveReg?.stagingSessionId ?? '',
      revision: nextRevision,
    };
    const ts = this.serverTimestamp();
    const ops: FirestoreWriteOp[] = [
      {
        type: 'set',
        collection: DATASET_REGISTRY_COLLECTION,
        id: params.userId,
        data: buildDatasetRegistryFirestorePayload(params.userId, nextState, {
          createdAt: existingDedicated?.createdAt ?? ts,
          updatedAt: ts,
        }),
      },
      ...(params.extraOps || []),
    ];

    this.validateAndApplyOpsAtomic(ops, label);

    if (this.simulateLostCommitAckOnBatchLabel.has(label)) {
      const msg = this.simulateLostCommitAckOnBatchLabel.get(label)!;
      this.simulateLostCommitAckOnBatchLabel.delete(label);
      throw new Error(msg);
    }

    return { newRevision: nextRevision, registry: nextState };
  }

  serverTimestamp(): unknown {
    return new Date().toISOString();
  }

  seedLiveDataset(params: {
    spools: SpoolRecord[];
    locations: StorageLocationConfig[];
    slotMap: P3CSlotMapState;
    counter: SpoolCounterSettings;
  }) {
    params.spools.forEach((s) => {
      const { id, ...rest } = s;
      this.spools.set(id, { ...rest, userId: this.uid });
    });
    params.locations.forEach((l) => {
      const { id, ...rest } = l;
      this.locations.set(id, { ...rest, userId: this.uid });
    });
    this.p3cSlotMaps.set(this.uid, {
      userId: this.uid,
      slotT1: params.slotMap.slots.T1 ?? '',
      slotT2: params.slotMap.slots.T2 ?? '',
      slotT3: params.slotMap.slots.T3 ?? '',
      slotT4: params.slotMap.slots.T4 ?? '',
      slotT5: params.slotMap.slots.T5 ?? '',
      slotT6: params.slotMap.slots.T6 ?? '',
      slotT7: params.slotMap.slots.T7 ?? '',
      slotT8: params.slotMap.slots.T8 ?? '',
      slotT9: params.slotMap.slots.T9 ?? '',
      nozzleT1: params.slotMap.nozzles.T1,
      nozzleT2: params.slotMap.nozzles.T2,
      nozzleT3: params.slotMap.nozzles.T3,
      nozzleT4: params.slotMap.nozzles.T4,
      nozzleT5: params.slotMap.nozzles.T5,
      nozzleT6: params.slotMap.nozzles.T6,
      nozzleT7: params.slotMap.nozzles.T7,
      nozzleT8: params.slotMap.nozzles.T8,
      nozzleT9: params.slotMap.nozzles.T9,
      unitStatus: params.slotMap.unitStatus,
      updatedAt: new Date().toISOString(),
    });
    this.spoolCounters.set(this.uid, {
      userId: this.uid,
      ...params.counter,
      updatedAt: new Date().toISOString(),
    });
  }

  snapshotInventoryState(): string {
    const sortEntries = (m: Map<string, Record<string, unknown>>) =>
      Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify({
      spools: sortEntries(this.spools),
      locations: sortEntries(this.locations),
      p3cSlotMaps: sortEntries(this.p3cSlotMaps),
      spoolCounters: sortEntries(this.spoolCounters),
    });
  }

  snapshotAll(): string {
    const sortEntries = (m: Map<string, Record<string, unknown>>) =>
      Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify({
      spools: sortEntries(this.spools),
      locations: sortEntries(this.locations),
      p3cSlotMaps: sortEntries(this.p3cSlotMaps),
      spoolCounters: sortEntries(this.spoolCounters),
      datasetRegistries: sortEntries(this.datasetRegistries),
      spoolCodeLocks: sortEntries(this.spoolCodeLocks),
    });
  }
}

// ---------------------------------------------------------------------------
// Sample Fixture Builders (Synthetic Data Only)
// ---------------------------------------------------------------------------

function createSampleSpool(idx: number, overrides: Partial<SpoolRecord> = {}): SpoolRecord {
  const code = `SPL-${String(idx).padStart(4, '0')}`;
  return {
    id: `spool_${String(idx).padStart(4, '0')}`,
    userId: 'mock-user-123',
    spoolCode: code,
    brand: 'Bambu Lab',
    material: idx % 2 === 0 ? 'PLA Basic' : 'PETG-CF',
    colorName: idx % 2 === 0 ? 'Jade White' : 'Carbon Black',
    colorHex: idx % 2 === 0 ? '#FFFFFF' : '#111827',
    location: 'AMS 3H - Slot 1',
    status: 1,
    remainingWeightG: 750,
    initialWeightG: 1000,
    emptySpoolWeightG: 250,
    diameterMm: 1.75,
    nozzleTempC: '210-230',
    bedTempC: '55-65',
    notes: 'Synthetic test spool',
    lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    lastDriedDate: '2026-12-10T14:00:00Z',
    enteredDate: '2026-12-01',
    finishedDate: null,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-10T14:30:00Z',
    ...overrides,
  };
}

function createSampleLocations(prefix = 'loc'): StorageLocationConfig[] {
  return [
    {
      id: `${prefix}_1`,
      name: 'AMS 3H - Slot 1',
      category: 'hardware',
      subtitle: 'Primary feeder unit',
      slotCount: 9,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: `${prefix}_2`,
      name: 'Printer Shelf',
      category: 'shelf',
      subtitle: 'Open room rack',
      slotCount: 0,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];
}

function createSampleSlotMap(t1Id: string | null = 'spool_0001', t2Id: string | null = 'spool_0002'): P3CSlotMapState {
  return {
    slots: {
      T1: t1Id,
      T2: t2Id,
      T3: null,
      T4: null,
      T5: null,
      T6: null,
      T7: null,
      T8: null,
      T9: null,
    },
    nozzles: {
      T1: '0.4mm Hardened',
      T2: '0.4mm Hardened',
      T3: '0.4mm Hardened',
      T4: '0.4mm Hardened',
      T5: '0.4mm Hardened',
      T6: '0.4mm Hardened',
      T7: '0.4mm Hardened',
      T8: '0.4mm (2.85mm)',
      T9: '0.4mm Hardened',
    },
    unitStatus: 'Ready',
  };
}

function createSampleUsageLog(idSuffix: string, device: string, timestamp: string): UsageLogEntry {
  return {
    id: `log-${idSuffix}`,
    timestamp,
    spoolId: 'spool_0001',
    spoolCode: 'SPL-0001',
    brand: 'Bambu Lab',
    material: 'PLA Basic',
    colorName: 'Jade White',
    colorHex: '#FFFFFF',
    gramsUsed: 45,
    remainingAfterG: 705,
    source: 'Scale Tare',
    device,
  };
}

function seedLocalStorage(
  storage: FaultInjectableStorage,
  params: {
    spools: SpoolRecord[];
    locations: StorageLocationConfig[];
    usageLog: UsageLogEntry[];
    counter: SpoolCounterSettings;
    p3cSlotMap: P3CSlotMapState;
    costConfig: CostConfigState;
  }
) {
  storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify(params.spools));
  storage.setItem(LOCAL_RESTORE_KEYS.locations, JSON.stringify(params.locations));
  storage.setItem(LOCAL_RESTORE_KEYS.usageLog, JSON.stringify(params.usageLog));
  storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, JSON.stringify(params.counter));
  storage.setItem(LOCAL_RESTORE_KEYS.p3cSlotMap, JSON.stringify(params.p3cSlotMap));
  storage.setItem(LOCAL_RESTORE_KEYS.costConfig, JSON.stringify(params.costConfig));
}

// ---------------------------------------------------------------------------
// PART A: Unit & Schema Validation Tests
// ---------------------------------------------------------------------------

test('exportCompleteBackup segregates Shared Cloud Data from Workstation-Local Data', () => {
  const spools = [createSampleSpool(1), createSampleSpool(2)];
  const locations = createSampleLocations();
  const slotMap = createSampleSlotMap();
  const counter: SpoolCounterSettings = {
    highestSpoolNumber: 50,
    archiveSheetId: 'sheet-123',
    archiveSheetName: 'My Spools',
    archiveSheetTab: 'Finished Spools',
  };
  const usageLog = [createSampleUsageLog('1', 'Mac Mini M4 (Desktop)', '2026-12-10T12:00:00Z')];
  const costConfig: CostConfigState = {
    brandMaterialDefaults: { 'bambu lab::pla basic': 18.99 },
    spoolPriceOverrides: { 'SPL-0001': 16.5 },
  };

  const backup = exportCompleteBackup({
    spools,
    locations,
    p3cSlotMap: slotMap,
    spoolCounter: counter,
    usageLog,
    costConfig,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  assert.equal(backup.backupFormat, 'spoolvault_backup_v1');
  assert.equal(backup.appVersion, '1.5.0');
  assert.equal(backup.sourceWorkstation, 'Mac Mini M4 (Desktop)');
  assert.equal(backup.summary.totalSpools, 2);
  assert.equal(backup.summary.highestSpoolNumber, 50);
  assert.equal(backup.sharedScope.recordCounts.spools, 2);
  assert.equal(backup.sharedScope.data.p3cSlotMap.nozzles.T8, '0.4mm (2.85mm)');
  assert.equal(backup.workstationScope.workstation, 'Mac Mini M4 (Desktop)');
  assert.equal(backup.workstationScope.data.usageLog.length, 1);
  assert.equal(backup.workstationScope.data.costConfig.spoolPriceOverrides['SPL-0001'], 16.5);
});

test('validateBackupPayload detects malformed JSON, truncated files, and produces individual ProposedCorrections', () => {
  assert.equal(validateBackupPayload('{ broken json').isValid, false);
  assert.equal(validateBackupPayload({ backupFormat: 'spoolvault_backup_v1' }).isValid, false);

  const spools = [
    createSampleSpool(1, { spoolCode: 'SPL-0001' }),
    createSampleSpool(2, { spoolCode: 'SPL-0001' }), // duplicate_code
    createSampleSpool(3, { id: 'spool_0001', spoolCode: 'SPL-0003' }), // duplicate_id
    createSampleSpool(4, { remainingWeightG: -50 }), // negative_weight
    createSampleSpool(5, { colorHex: 'NOTHEX' }), // invalid_color_hex
    createSampleSpool(6, { location: 'Unregistered Loft Rack' }), // missing_location
  ];
  const slotMap = createSampleSlotMap('spool_0001', 'spool_0001'); // conflicting_slot
  slotMap.slots.T3 = 'spool_missing_999'; // orphaned_slot_ref

  const backup = exportCompleteBackup({
    spools,
    locations: createSampleLocations(),
    p3cSlotMap: slotMap,
    spoolCounter: { highestSpoolNumber: 6, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Truncated record count check
  const tampered = JSON.parse(JSON.stringify(backup)) as SpoolVaultBackupV1;
  tampered.sharedScope.recordCounts.spools = 99;
  const tamperedRes = validateBackupPayload(tampered);
  assert.equal(tamperedRes.isValid, false);
  assert.match(tamperedRes.fatalErrors[0], /Record count mismatch/);

  // Proposed corrections check
  const valRes = validateBackupPayload(backup);
  assert.equal(valRes.isValid, true);
  const types = new Set(valRes.proposedCorrections.map((c) => c.type));
  assert.ok(types.has('duplicate_code'));
  assert.ok(types.has('duplicate_id'));
  assert.ok(types.has('negative_weight'));
  assert.ok(types.has('invalid_color_hex'));
  assert.ok(types.has('missing_location'));
  assert.ok(types.has('conflicting_slot'));
  assert.ok(types.has('orphaned_slot_ref'));

  // Only explicitly approved correction is applied; unapproved issues remain untouched
  const approvedOnly = new Set(['corr_dup_code_1']);
  const corrected = applyApprovedCorrections(backup, approvedOnly);
  assert.equal(corrected.sharedScope.data.spools[1].spoolCode, 'SPL-0001-B');
  assert.equal(corrected.sharedScope.data.spools[3].remainingWeightG, -50);
  assert.equal(corrected.sharedScope.data.spools[4].colorHex, 'NOTHEX');
});

test('computeRestoreDiff detects concurrent edits, guarantees monotonic counter, and mergeUsageLogs preserves both devices', () => {
  const liveSpools = [
    createSampleSpool(1, { updatedAt: '2026-12-12T10:00:00Z' }),
    createSampleSpool(2, { updatedAt: '2026-12-12T11:30:00Z' }),
  ];
  const backup = exportCompleteBackup({
    spools: [
      createSampleSpool(1, { updatedAt: '2026-12-10T10:00:00Z' }),
      createSampleSpool(2, { updatedAt: '2026-12-10T10:00:00Z' }),
      createSampleSpool(3, { updatedAt: '2026-12-10T10:00:00Z' }),
    ],
    locations: createSampleLocations(),
    p3cSlotMap: createSampleSlotMap(),
    spoolCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const diff = computeRestoreDiff({
    existingSpools: liveSpools,
    existingLocations: createSampleLocations(),
    existingUsageLog: [],
    existingCounter: { highestSpoolNumber: 250, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    backup,
    mode: 'merge',
    previewTimestamp: '2026-12-12T11:00:00Z',
  });

  assert.equal(diff.concurrentConflicts.length, 1);
  assert.equal(diff.concurrentConflicts[0].spoolCode, 'SPL-0002');
  assert.equal(diff.projectedHighestSpoolNumber, 250);

  const mergedLogs = mergeUsageLogs(
    [createSampleUsageLog('mac', 'Mac Mini M4 (Desktop)', '2026-12-10T10:00:00Z')],
    [createSampleUsageLog('win', 'Windows Laptop (Printer Room)', '2026-12-10T12:00:00Z')]
  );
  assert.equal(mergedLogs.length, 2);
  assert.equal(mergedLogs[0].device, 'Windows Laptop (Printer Room)');
});

test('DatasetRegistry subtitle and live query filters isolate staged docs completely', () => {
  const regDocId = getDatasetRegistryDocId('user_abc123');
  const subtitle = formatDatasetRegistrySubtitle({
    activeSessionId: 's_active_001',
    previousSessionId: 's_prev_000',
    activatedAt: '2026-12-12T13:00:00Z',
    status: 'active',
  });
  assert.ok(subtitle.length <= 160);
  const parsed = parseDatasetRegistrySubtitle(subtitle);
  assert.equal(parsed?.activeSessionId, 's_active_001');

  const rawSpools = [
    createSampleSpool(1, { id: 'spool_legacy_1' }),
    createSampleSpool(2, { id: 'rs_s_active_001_0001' }),
    createSampleSpool(3, { id: 'rs_s_staging_002_0001' }),
  ];

  // Legacy mode (no activeSessionId): hides ALL rs_* staged docs
  const legacyVisible = filterActiveCloudSpools(rawSpools, null);
  assert.deepEqual(legacyVisible.map((s) => s.id), ['spool_legacy_1']);

  // Activated session mode: shows ONLY active session docs, hides legacy AND new staging docs
  const activeVisible = filterActiveCloudSpools(rawSpools, 's_active_001');
  assert.deepEqual(activeVisible.map((s) => s.id), ['rs_s_active_001_0001']);

  // Location filter always excludes internal registry doc and non-active staged locations
  const rawLocs: StorageLocationConfig[] = [
    { id: regDocId, name: '__SPOOLVAULT_DATASET_REGISTRY__', category: 'hardware', subtitle, slotCount: 0 },
    { id: 'loc_legacy_1', name: 'Old Shelf', category: 'shelf', subtitle: '', slotCount: 0 },
    { id: 'rl_s_active_001_0001', name: 'Active Shelf', category: 'shelf', subtitle: '', slotCount: 0 },
    { id: 'rl_s_staging_002_0001', name: 'Staged Shelf', category: 'shelf', subtitle: '', slotCount: 0 },
  ];
  const regExtracted = extractDatasetRegistryFromLocations(rawLocs, regDocId);
  assert.equal(regExtracted?.activeSessionId, 's_active_001');
  assert.deepEqual(
    filterActiveCloudLocations(rawLocs, 's_active_001', regDocId).map((l) => l.id),
    ['rl_s_active_001_0001']
  );
  assert.deepEqual(
    filterActiveCloudLocations(rawLocs, null, regDocId).map((l) => l.id),
    ['loc_legacy_1']
  );
});

// ---------------------------------------------------------------------------
// PART B: Real executeLocalRestoration Fault-Injection Integration Tests
// ---------------------------------------------------------------------------

test('executeLocalRestoration rolls back EVERY affected key byte-for-byte when failure is injected at ANY write boundary', async () => {
  const originalSpools = [
    createSampleSpool(1, { brand: 'OriginalBrand', remainingWeightG: 888 }),
    createSampleSpool(2, { brand: 'OriginalBrand', remainingWeightG: 444 }),
  ];
  const originalLocations = createSampleLocations('orig_loc');
  const originalUsageLog = [createSampleUsageLog('orig', 'Mac Mini M4 (Desktop)', '2026-12-09T09:00:00Z')];
  const originalCounter: SpoolCounterSettings = {
    highestSpoolNumber: 95,
    archiveSheetId: 'orig-sheet',
    archiveSheetName: 'Orig Archive',
    archiveSheetTab: 'Finished',
  };
  const originalP3CMap = createSampleSlotMap('spool_0001', 'spool_0002');
  const originalCostConfig: CostConfigState = {
    brandMaterialDefaults: { 'originalbrand::pla basic': 22.5 },
    spoolPriceOverrides: { 'SPL-0001': 19.99 },
  };

  const replacementBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(10, { brand: 'ReplacementBrand', remainingWeightG: 999 }),
      createSampleSpool(11, { brand: 'ReplacementBrand', remainingWeightG: 777 }),
      createSampleSpool(12, { brand: 'ReplacementBrand', remainingWeightG: 555 }),
    ],
    locations: [
      { id: 'rep_loc_1', name: 'Replacement Rack', category: 'shelf', subtitle: 'New', slotCount: 0 },
    ],
    p3cSlotMap: createSampleSlotMap('spool_0010', null),
    spoolCounter: { highestSpoolNumber: 12, archiveSheetId: 'rep-sheet', archiveSheetName: 'Rep', archiveSheetTab: 'Tab' },
    usageLog: [createSampleUsageLog('rep', 'Windows Laptop (Printer Room)', '2026-12-11T15:00:00Z')],
    costConfig: { brandMaterialDefaults: { 'replacementbrand::pla basic': 15.0 }, spoolPriceOverrides: {} },
    currentDevice: 'Windows Laptop (Printer Room)',
  });

  // Test injecting QuotaExceededError at EVERY ONE of the 6 storage keys
  // (explicitly including spoolvault_locations_v1 right after spoolvault_local_spools_v3 is written!)
  for (const failingKey of ALL_LOCAL_RESTORE_KEY_LIST) {
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    seedLocalStorage(storage, {
      spools: originalSpools,
      locations: originalLocations,
      usageLog: originalUsageLog,
      counter: originalCounter,
      p3cSlotMap: originalP3CMap,
      costConfig: originalCostConfig,
    });
    const beforeSnapshot = storage.snapshotAllRestoreKeys();

    // Inject quota error on the FIRST write to `failingKey` during restoration (count starts after seed)
    storage.clearFailures();
    storage.injectFailureOnKey(failingKey, {
      onWriteNumbers: [1],
      message: `Simulated QuotaExceededError on ${failingKey}`,
    });

    const res = await executeLocalRestoration({
      backup: replacementBackup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentSpools: originalSpools,
      currentLocations: originalLocations,
      currentP3CMap: originalP3CMap,
      currentCounter: originalCounter,
      currentUsageLog: originalUsageLog,
      currentCostConfig: originalCostConfig,
      safetyStore,
      storage,
    });

    assert.equal(res.success, false, `Should fail when ${failingKey} throws QuotaExceededError`);
    assert.equal(res.status, 'failed_rolled_back', `Should report verified rollback for ${failingKey}`);
    assert.equal(res.rollbackVerified, true, `Rollback must be verified for ${failingKey}`);

    // Byte-for-byte comparison across ALL 6 storage keys
    const afterSnapshot = storage.snapshotAllRestoreKeys();
    assert.deepEqual(
      afterSnapshot,
      beforeSnapshot,
      `Every storage key must match original pre-restore bytes after failure on ${failingKey}`
    );
  }
});

test('executeLocalRestoration NEVER reports failed_rolled_back when rollback itself fails; browser restart recovers from verified safety checkpoint', async () => {
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const originalSpools = [createSampleSpool(1, { brand: 'OriginalSafe' })];
  const originalLocations = createSampleLocations('orig');
  const originalUsageLog = [createSampleUsageLog('orig', 'Mac Mini M4 (Desktop)', '2026-12-08T10:00:00Z')];
  const originalCounter: SpoolCounterSettings = {
    highestSpoolNumber: 42,
    archiveSheetId: '',
    archiveSheetName: '',
    archiveSheetTab: '',
  };
  const originalP3CMap = createSampleSlotMap('spool_0001', null);
  const originalCostConfig: CostConfigState = { brandMaterialDefaults: { 'originalsafe::pla basic': 20 }, spoolPriceOverrides: {} };

  seedLocalStorage(storage, {
    spools: originalSpools,
    locations: originalLocations,
    usageLog: originalUsageLog,
    counter: originalCounter,
    p3cSlotMap: originalP3CMap,
    costConfig: originalCostConfig,
  });
  const beforeSnapshot = storage.snapshotAllRestoreKeys();

  const incomingBackup = exportCompleteBackup({
    spools: [createSampleSpool(99, { brand: 'IncomingCorrupting' })],
    locations: createSampleLocations('inc'),
    p3cSlotMap: createSampleSlotMap('spool_0099', null),
    spoolCounter: { highestSpoolNumber: 99, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Reset counters, then:
  // 1) Let spools write #1 succeed (overwriting spools!)
  // 2) Fail locations write #1 (triggering rollback!)
  // 3) ALSO fail spools write #2 (making rollback of spools FAIL!)
  storage.clearFailures();
  storage.injectFailureOnKey(LOCAL_RESTORE_KEYS.locations, { onWriteNumbers: [1] });
  storage.injectFailureOnKey(LOCAL_RESTORE_KEYS.spools, { onWriteNumbers: [2] });

  const res = await executeLocalRestoration({
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: originalSpools,
    currentLocations: originalLocations,
    currentP3CMap: originalP3CMap,
    currentCounter: originalCounter,
    currentUsageLog: originalUsageLog,
    currentCostConfig: originalCostConfig,
    safetyStore,
    storage,
  });

  assert.equal(res.success, false);
  assert.equal(res.status, 'failed_rollback_incomplete', 'Must report failed_rollback_incomplete when rollback fails');
  assert.equal(res.rollbackVerified, false);
  assert.ok(res.unrestoredKeys?.includes(LOCAL_RESTORE_KEYS.spools));

  // Journal MUST be preserved in storage!
  const persistedJournalRaw = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
  assert.ok(persistedJournalRaw, 'Journal must be preserved when rollback is incomplete');
  const persistedJournal = JSON.parse(persistedJournalRaw);
  assert.equal(persistedJournal.status, 'failed_rollback_incomplete');
  assert.equal(persistedJournal.safetyCheckpointId, res.safetyCheckpointId);

  // Now simulate browser restart after quota pressure is relieved:
  storage.clearFailures();
  const recovery = await recoverInterruptedLocalRestoration(persistedJournal, {
    storage,
    safetyStore,
  });

  assert.equal(recovery.recovered, true);
  assert.equal(recovery.journalCleared, true);
  assert.equal(recovery.action, 'restored_from_safety_checkpoint');
  assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null, 'Journal cleared ONLY after verified recovery');

  // Verify ALL 6 keys match original pre-restore values!
  const recoveredSpools = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools) || '[]');
  const recoveredCounter = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter) || '{}');
  assert.deepEqual(recoveredSpools, originalSpools);
  assert.deepEqual(recoveredCounter, originalCounter);
  assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.locations) || '[]'), originalLocations);
  assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.costConfig) || '{}'), originalCostConfig);
  assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.p3cSlotMap) || '{}'), originalP3CMap);
  assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.usageLog) || '[]'), originalUsageLog);
  assert.notEqual(beforeSnapshot[LOCAL_RESTORE_KEYS.spools], null);
});

test('executeLocalRestoration aborts on concurrent edit and on safety backup failure without modifying any storage key', async () => {
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const liveSpools = [createSampleSpool(1, { updatedAt: '2026-12-12T12:30:00Z' })];
  const originalLocations = createSampleLocations();
  const originalCounter: SpoolCounterSettings = { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' };
  const originalP3CMap = createSampleSlotMap('spool_0001', null);
  const originalCostConfig: CostConfigState = { brandMaterialDefaults: {}, spoolPriceOverrides: {} };

  seedLocalStorage(storage, {
    spools: liveSpools,
    locations: originalLocations,
    usageLog: [],
    counter: originalCounter,
    p3cSlotMap: originalP3CMap,
    costConfig: originalCostConfig,
  });
  const beforeSnap = storage.snapshotAllRestoreKeys();

  const incomingBackup = exportCompleteBackup({
    spools: [createSampleSpool(1, { remainingWeightG: 500, updatedAt: '2026-12-10T10:00:00Z' })],
    locations: originalLocations,
    p3cSlotMap: originalP3CMap,
    spoolCounter: { highestSpoolNumber: 5, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: originalCostConfig,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // 1) Concurrent edit after previewTimestamp (12:00) -> aborts!
  const concRes = await executeLocalRestoration({
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: liveSpools,
    currentLocations: originalLocations,
    currentP3CMap: originalP3CMap,
    currentCounter: originalCounter,
    currentUsageLog: [],
    currentCostConfig: originalCostConfig,
    previewTimestamp: '2026-12-12T12:00:00Z',
    allowConcurrentOverwrite: false,
    safetyStore,
    storage,
  });
  assert.equal(concRes.success, false);
  assert.equal(concRes.status, 'aborted_concurrent_edit');
  assert.deepEqual(concRes.concurrentConflictCodes, ['SPL-0001']);
  assert.deepEqual(storage.snapshotAllRestoreKeys(), beforeSnap);

  // 2) Safety backup failure -> aborts without touching storage!
  safetyStore.failNextSecure = true;
  const safetyFailRes = await executeLocalRestoration({
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: liveSpools,
    currentLocations: originalLocations,
    currentP3CMap: originalP3CMap,
    currentCounter: originalCounter,
    currentUsageLog: [],
    currentCostConfig: originalCostConfig,
    safetyStore,
    storage,
  });
  assert.equal(safetyFailRes.success, false);
  assert.match(safetyFailRes.error || '', /unable to secure verified safety backup/);
  assert.deepEqual(storage.snapshotAllRestoreKeys(), beforeSnap);
});

test('executeLocalRestoration crash before journal clear recovers cleanly on restart', async () => {
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const originalSpools = [createSampleSpool(1)];
  const incomingSpools = [createSampleSpool(10), createSampleSpool(11)];
  const locations = createSampleLocations();
  const counter: SpoolCounterSettings = { highestSpoolNumber: 15, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' };
  const slotMap = createSampleSlotMap('spool_0001', null);
  const costConfig: CostConfigState = { brandMaterialDefaults: {}, spoolPriceOverrides: {} };

  seedLocalStorage(storage, {
    spools: originalSpools,
    locations,
    usageLog: [],
    counter,
    p3cSlotMap: slotMap,
    costConfig,
  });

  const backup = exportCompleteBackup({
    spools: incomingSpools,
    locations,
    p3cSlotMap: createSampleSlotMap('spool_0010', null),
    spoolCounter: { highestSpoolNumber: 11, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  await assert.rejects(
    executeLocalRestoration({
      backup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentSpools: originalSpools,
      currentLocations: locations,
      currentP3CMap: slotMap,
      currentCounter: counter,
      currentUsageLog: [],
      currentCostConfig: costConfig,
      safetyStore,
      storage,
      simulateCrashBeforeJournalClear: true,
    }),
    /SIMULATED_CRASH_BEFORE_JOURNAL_CLEAR/
  );

  // Journal is preserved at finalizing_cleanup
  const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
  assert.equal(journal.status, 'finalizing_cleanup');

  // Simulated browser restart runs recovery -> verifies target checksums & clears journal
  const rec = await recoverInterruptedLocalRestoration(journal, { storage, safetyStore });
  assert.equal(rec.recovered, true);
  assert.equal(rec.action, 'verified_completed_local');
  assert.equal(rec.journalCleared, true);
  assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);
  assert.equal(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools)!).length, 2);
  // Monotonic floor preserved (15 > 11)
  assert.equal(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter)!).highestSpoolNumber, 15);
});

// ---------------------------------------------------------------------------
// PART C: Real executeCloudRestoration & Crash Recovery Integration Tests
// ---------------------------------------------------------------------------

test('executeCloudRestoration handles 1,200 mock spools across chunked batches with full live isolation, slot remapping, and monotonic counter', async () => {
  const uid = 'mock_cloud_user_001';
  const backend = new RulesEnforcingMockFirestoreBackend(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const initialSpools = [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })];
  const initialLocations = createSampleLocations('init_loc');
  backend.seedLiveDataset({
    spools: initialSpools,
    locations: initialLocations,
    slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
    counter: { highestSpoolNumber: 1500, archiveSheetId: 'orig-sheet', archiveSheetName: 'Orig', archiveSheetTab: 'Tab' },
  });

  // Build 1,200 incoming mock spools
  const incoming1200: SpoolRecord[] = [];
  for (let i = 1; i <= 1200; i++) {
    incoming1200.push(
      createSampleSpool(i, {
        id: `incoming_spool_${i}`,
        userId: uid,
        remainingWeightG: 500 + (i % 400),
      })
    );
  }
  const incomingSlotMap = createSampleSlotMap('incoming_spool_1', 'incoming_spool_2');
  const backup1200 = exportCompleteBackup({
    spools: incoming1200,
    locations: createSampleLocations('new_loc'),
    p3cSlotMap: incomingSlotMap,
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [createSampleUsageLog('cloud1200', 'Windows Laptop (Printer Room)', '2026-12-11T10:00:00Z')],
    costConfig: { brandMaterialDefaults: { 'bambu lab::pla basic': 18.5 }, spoolPriceOverrides: {} },
    currentDevice: 'Windows Laptop (Printer Room)',
  });

  // Assert live isolation DURING staging (after stage_batch_1 commits, before atomic_activation!)
  let verifiedIsolationDuringStaging = false;
  backend.onBeforeBatchCommit = (label) => {
    if (label === 'stage_batch_2') {
      const dedicatedReg = backend.datasetRegistries.get(uid);
      const legacyReg = backend.locations.get(getDatasetRegistryDocId(uid));
      const activeSess = dedicatedReg
        ? String(dedicatedReg.activeSessionId || '')
        : legacyReg
        ? parseDatasetRegistrySubtitle(String(legacyReg.subtitle))?.activeSessionId
        : null;
      const rawAll = Array.from(backend.spools.entries()).map(([id, d]) => ({ ...(d as unknown as SpoolRecord), id }));
      const liveVisible = filterActiveCloudSpools(rawAll, activeSess);
      // Staged batch 1 (400 docs) is in Firestore, yet live queries MUST see ONLY the 2 original spools!
      assert.equal(rawAll.length, 402);
      assert.equal(liveVisible.length, 2);
      assert.deepEqual(
        liveVisible.map((s) => s.id).sort(),
        ['spool_0001', 'spool_0002']
      );
      verifiedIsolationDuringStaging = true;
    }
  };

  const res = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: backup1200,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [createSampleUsageLog('mac_live', 'Mac Mini M4 (Desktop)', '2026-12-12T08:00:00Z')],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  assert.equal(verifiedIsolationDuringStaging, true, 'Must have verified live query isolation mid-staging');
  assert.equal(res.success, true);
  assert.equal(res.status, 'completed');
  assert.equal(res.spoolCount, 1200);
  assert.equal(res.highestSpoolNumber, 1500, 'Monotonic counter must never regress from 1500 to 1200');
  assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null, 'Journal cleared after verified completion');

  // Verify every batch stayed <= 400 ops
  for (const b of backend.batchLog) {
    assert.ok(b.opCount <= 400, `Batch ${b.label} exceeded 400 ops (${b.opCount})`);
  }

  // Verify active cloud state & cleanup of superseded old docs
  const finalReg = await backend.getDatasetRegistry(uid);
  assert.equal(finalReg?.activeSessionId, res.sessionId);
  const rawAfter = await backend.listUserSpools(uid);
  assert.equal(rawAfter.length, 1200, 'Superseded 2 original spools must be cleaned up');
  assert.equal(filterActiveCloudSpools(rawAfter, finalReg?.activeSessionId).length, 1200);

  // Verify slot map IDs were remapped to the new staged spool IDs AND T8 2.85mm hardware config preserved
  const finalSlotMap = await backend.getP3CSlotMap(uid);
  assert.equal(finalSlotMap?.slots.T1, `rs_${res.sessionId}_0001`);
  assert.equal(finalSlotMap?.slots.T2, `rs_${res.sessionId}_0002`);
  assert.equal(finalSlotMap?.nozzles.T8, '0.4mm (2.85mm)');
});

test('executeCloudRestoration rolls back staged docs and leaves original Firestore dataset 100% identical on failure at EVERY batch boundary', async () => {
  const uid = 'mock_cloud_user_002';
  const failureBoundaries = ['stage_batch_1', 'stage_batch_2', 'atomic_activation'];

  // 450 incoming spools guarantees at least 2 staging batches (400 + 50 + locations)
  const incoming450 = Array.from({ length: 450 }, (_, i) =>
    createSampleSpool(i + 100, { id: `inc_${i + 1}`, userId: uid })
  );
  const backup450 = exportCompleteBackup({
    spools: incoming450,
    locations: createSampleLocations('inc_loc'),
    p3cSlotMap: createSampleSlotMap('inc_1', null),
    spoolCounter: { highestSpoolNumber: 600, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  for (const failLabel of failureBoundaries) {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });
    const beforeInventorySnap = backend.snapshotInventoryState();

    backend.failOnBatchLabel.set(failLabel, `Simulated network failure on ${failLabel}`);

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup450,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(res.success, false, `Must fail at ${failLabel}`);
    assert.equal(res.status, 'failed_rolled_back', `Must report verified rollback at ${failLabel}`);
    assert.equal(res.rollbackVerified, true, `Rollback must be verified at ${failLabel}`);
    assert.equal(
      backend.snapshotInventoryState(),
      beforeInventorySnap,
      `Firestore inventory (spools, locations, slot map, counter) must be 100% identical to original after failure at ${failLabel}`
    );
    const regAfterFail = await backend.getDatasetRegistry(uid);
    assert.equal(regAfterFail?.activeSessionId || '', '', `Active session must stay unchanged at ${failLabel}`);
    assert.equal(regAfterFail?.stagingSessionId || '', '', `Staging authorisation must be revoked at ${failLabel}`);
  }
});

test('executeCloudRestoration handles failed staging rollback honestly and recovers completely on restart', async () => {
  const uid = 'mock_cloud_user_003';
  const backend = new RulesEnforcingMockFirestoreBackend(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  backend.seedLiveDataset({
    spools: [createSampleSpool(1, { userId: uid })],
    locations: createSampleLocations('orig'),
    slotMap: createSampleSlotMap('spool_0001', null),
    counter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
  });
  const beforeInventorySnap = backend.snapshotInventoryState();

  const incoming450 = Array.from({ length: 450 }, (_, i) => createSampleSpool(i + 10, { userId: uid }));
  const backup = exportCompleteBackup({
    spools: incoming450,
    locations: createSampleLocations('inc'),
    p3cSlotMap: createSampleSlotMap(),
    spoolCounter: { highestSpoolNumber: 500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Fail staging batch 2 AND fail rollback batch 1 (simulating sustained network outage)
  backend.failOnBatchLabel.set('stage_batch_2', 'Network dropped during batch 2');
  backend.failOnBatchLabel.set('rollback_staged_batch_1', 'Network still offline during rollback');

  const res = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  assert.equal(res.success, false);
  assert.equal(res.status, 'failed_rollback_incomplete');
  assert.equal(res.rollbackVerified, false);

  // Even while orphaned staged docs exist, live filtered inventory is 100% untouched!
  const rawDuringOutage = await backend.listUserSpools(uid);
  assert.equal(rawDuringOutage.length, 401); // 1 original + 400 orphaned staged
  assert.deepEqual(
    filterActiveCloudSpools(rawDuringOutage, null).map((s) => s.id),
    ['spool_0001']
  );

  // Journal is preserved
  const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
  assert.equal(journal.status, 'failed_rollback_incomplete');

  // Network recovers & browser restarts -> recoverInterruptedCloudRestoration cleans all 400 orphaned staged docs!
  backend.failOnBatchLabel.clear();
  const recovery = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
  assert.equal(recovery.recovered, true);
  assert.equal(recovery.journalCleared, true);
  assert.equal(recovery.action, 'cleaned_orphaned_staging');
  assert.equal(recovery.cleanedDocsCount, 400);
  assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);
  assert.equal(backend.snapshotInventoryState(), beforeInventorySnap);
  const regAfterRec = await backend.getDatasetRegistry(uid);
  assert.equal(regAfterRec?.activeSessionId || '', '');
  assert.equal(regAfterRec?.stagingSessionId || '', '');
});

test('Cloud interruption BEFORE activation, AFTER activation (before cleanup), and DURING cleanup all recover cleanly on restart', async () => {
  const uid = 'mock_cloud_user_004';
  const incomingSpools = [
    createSampleSpool(20, { id: 'inc_20', userId: uid }),
    createSampleSpool(21, { id: 'inc_21', userId: uid }),
  ];
  const backup = exportCompleteBackup({
    spools: incomingSpools,
    locations: createSampleLocations('new_loc'),
    p3cSlotMap: createSampleSlotMap('inc_20', 'inc_21'),
    spoolCounter: { highestSpoolNumber: 25, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // --- Scenario A: Crash BEFORE activation ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });
    const beforeInventorySnap = backend.snapshotInventoryState();

    await assert.rejects(
      executeCloudRestoration({
        backend,
        userId: uid,
        emailVerified: true,
        backup,
        mode: 'replace',
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        safetyStore,
        storage,
        simulateCrashAtStage: 'before_activation',
      }),
      /SIMULATED_CRASH_BEFORE_ACTIVATION/
    );

    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    // Live inventory unaffected before recovery runs
    assert.equal(filterActiveCloudSpools(await backend.listUserSpools(uid), null).length, 2);

    const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
    assert.equal(rec.recovered, true);
    assert.equal(rec.action, 'cleaned_orphaned_staging');
    assert.equal(rec.journalCleared, true);
    assert.equal(backend.snapshotInventoryState(), beforeInventorySnap);
    const regAfterCrashA = await backend.getDatasetRegistry(uid);
    assert.equal(regAfterCrashA?.activeSessionId || '', '');
    assert.equal(regAfterCrashA?.stagingSessionId || '', '');
  }

  // --- Scenario B: Crash AFTER activation, BEFORE cleanup (plus atomic revert verification) ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    await assert.rejects(
      executeCloudRestoration({
        backend,
        userId: uid,
        emailVerified: true,
        backup,
        mode: 'replace',
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        safetyStore,
        storage,
        simulateCrashAtStage: 'after_activation_before_cleanup',
      }),
      /SIMULATED_CRASH_AFTER_ACTIVATION_BEFORE_CLEANUP/
    );

    // At this moment, BOTH old dataset and new dataset exist, and registry points to the NEW session!
    const reg = await backend.getDatasetRegistry(uid);
    assert.ok(reg?.activeSessionId);
    assert.equal(filterActiveCloudSpools(await backend.listUserSpools(uid), reg?.activeSessionId).length, 2);
    assert.equal((await backend.listUserSpools(uid)).length, 4); // 2 old + 2 new retained!

    // Verify atomic reversion works while previous dataset is retained:
    const revertRes = await revertCloudDatasetToPrevious(backend, uid);
    assert.equal(revertRes.reverted, true);
    assert.equal(revertRes.activeSessionId, '');
    assert.deepEqual(
      filterActiveCloudSpools(await backend.listUserSpools(uid), '').map((s) => s.id).sort(),
      ['spool_0001', 'spool_0002']
    );
  }

  // --- Scenario C: Crash DURING cleanup (partial superseded deletion) -> resumes & completes cleanly ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid }),
        createSampleSpool(2, { userId: uid }),
        createSampleSpool(3, { userId: uid }),
        createSampleSpool(4, { userId: uid }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    await assert.rejects(
      executeCloudRestoration({
        backend,
        userId: uid,
        emailVerified: true,
        backup,
        mode: 'replace',
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        safetyStore,
        storage,
        simulateCrashAtStage: 'during_cleanup',
      }),
      /SIMULATED_CRASH_DURING_CLEANUP/
    );

    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    assert.equal(journal.status, 'finalizing_cleanup');

    // Restart recovery resumes deleting remaining superseded old docs and clears journal
    const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
    assert.equal(rec.recovered, true);
    assert.equal(rec.action, 'completed_interrupted_finalization');
    assert.equal(rec.journalCleared, true);
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);

    // Only the 2 restored spools remain in Firestore!
    const finalSpools = await backend.listUserSpools(uid);
    assert.equal(finalSpools.length, 2);
    assert.equal(finalSpools.every((s) => s.id.startsWith(`rs_${journal.sessionId}_`)), true);
  }
});

test('executeCloudRestoration rejects unverified email and aborts on concurrent cloud edits with ZERO writes', async () => {
  const uid = 'mock_cloud_user_005';
  const backend = new RulesEnforcingMockFirestoreBackend(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  backend.seedLiveDataset({
    spools: [createSampleSpool(1, { userId: uid, updatedAt: '2026-12-12T12:45:00Z' })],
    locations: createSampleLocations('orig'),
    slotMap: createSampleSlotMap('spool_0001', null),
    counter: { highestSpoolNumber: 5, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
  });
  const beforeSnap = backend.snapshotAll();

  const backup = exportCompleteBackup({
    spools: [createSampleSpool(1, { userId: uid, updatedAt: '2026-12-10T10:00:00Z' })],
    locations: createSampleLocations('orig'),
    p3cSlotMap: createSampleSlotMap('spool_0001', null),
    spoolCounter: { highestSpoolNumber: 5, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Unverified email rejected
  const unverifiedRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: false,
    backup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 5, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });
  assert.equal(unverifiedRes.success, false);
  assert.equal(backend.batchLog.length, 0);
  assert.equal(backend.snapshotAll(), beforeSnap);

  // Concurrent edit detected against live Firestore
  const concRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 5, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    previewTimestamp: '2026-12-12T12:00:00Z',
    allowConcurrentOverwrite: false,
    safetyStore,
    storage,
  });
  assert.equal(concRes.success, false);
  assert.equal(concRes.status, 'aborted_concurrent_edit');
  assert.deepEqual(concRes.concurrentConflictCodes, ['SPL-0001']);
  assert.equal(backend.batchLog.length, 0);
  assert.equal(backend.snapshotAll(), beforeSnap);
});

// ---------------------------------------------------------------------------
// 14. Audit v4 Regression #1: Reversion after successful 1,200-spool cleanup
// ---------------------------------------------------------------------------

test('Audit v4 Regression #1: revertCloudDatasetToPrevious refuses switching to cleaned dataset and reconstructs full verified state from safety checkpoint while preserving monotonic counter', async () => {
  const uid = 'mock_audit4_user_001';
  const backend = new RulesEnforcingMockFirestoreBackend(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const origSpool1 = createSampleSpool(1, {
    userId: uid,
    brand: 'OriginalBrandA',
    remainingWeightG: 910,
    location: 'AMS-1',
  });
  const origSpool2 = createSampleSpool(2, {
    userId: uid,
    brand: 'OriginalBrandB',
    remainingWeightG: 740,
    location: 'Shelf A',
  });
  const origLocations = createSampleLocations('orig');
  const origSlotMap = createSampleSlotMap('spool_0001', 'spool_0002');
  const origCounter: SpoolCounterSettings = {
    highestSpoolNumber: 1500,
    archiveSheetId: 'sheet_orig',
    archiveSheetName: 'Original Sheet',
    archiveSheetTab: 'Archive',
  };

  backend.seedLiveDataset({
    spools: [origSpool1, origSpool2],
    locations: origLocations,
    slotMap: origSlotMap,
    counter: origCounter,
  });

  // Build 1,200-spool incoming backup (with lower counter 1200 to verify monotonic invariant >= 1500)
  const incoming1200: SpoolRecord[] = [];
  for (let i = 1; i <= 1200; i++) {
    incoming1200.push(
      createSampleSpool(i, {
        id: `inc_1200_${i}`,
        userId: uid,
        brand: `BulkBrand${i % 5}`,
        location: i % 2 === 0 ? 'Shelf B' : 'AMS-2',
      })
    );
  }
  const bulkLocations = createSampleLocations('restored');
  const bulkBackup = exportCompleteBackup({
    spools: incoming1200,
    locations: bulkLocations,
    p3cSlotMap: createSampleSlotMap('inc_1200_1', 'inc_1200_2'),
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Execute full 1,200-spool restoration including cleanup of the 2 original spools
  const restoreRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: bulkBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: origCounter,
    safetyStore,
    storage,
  });

  assert.equal(restoreRes.success, true);
  assert.equal(restoreRes.status, 'completed');
  assert.equal(restoreRes.spoolCount, 1200);
  assert.equal(restoreRes.highestSpoolNumber, 1500);

  const postRestoreReg = await backend.getDatasetRegistry(uid);
  assert.ok(postRestoreReg?.activeSessionId);
  assert.equal(postRestoreReg?.previousState, 'cleaned');
  assert.equal((await backend.listUserSpools(uid)).length, 1200);

  // Part A: Calling revertCloudDatasetToPrevious WITHOUT safety checkpoint after cleanup MUST REFUSE
  // and leave all 1,200 active spools completely intact (never switch to 0 spools!).
  const refuseRes = await revertCloudDatasetToPrevious(backend, uid);
  assert.equal(refuseRes.reverted, false);
  assert.equal(refuseRes.activeSessionId, postRestoreReg!.activeSessionId);
  assert.match(refuseRes.error || '', /cleaned up|safety checkpoint/i);

  const regAfterRefusal = await backend.getDatasetRegistry(uid);
  assert.equal(regAfterRefusal?.activeSessionId, postRestoreReg!.activeSessionId);
  const activeAfterRefusal = filterActiveCloudSpools(
    await backend.listUserSpools(uid),
    regAfterRefusal?.activeSessionId
  );
  assert.equal(activeAfterRefusal.length, 1200);

  // Part B: Calling revertCloudDatasetToPrevious WITH verified safety checkpoint reconstructs full previous dataset
  const revertRes = await revertCloudDatasetToPrevious(backend, uid, {
    safetyCheckpointId: restoreRes.safetyCheckpointId,
    safetyHash: restoreRes.safetyHash,
    safetyStore,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  assert.equal(revertRes.reverted, true);
  assert.equal(revertRes.restoredFromCheckpoint, true);
  assert.equal(revertRes.restoredSpoolCount, 2);
  assert.equal(revertRes.restoredLocationCount, 2);
  assert.equal(revertRes.highestSpoolNumber, 1500);
  assert.notEqual(revertRes.activeSessionId, postRestoreReg!.activeSessionId);

  // Independently inspect actual persisted Firestore contents after reversion
  const regAfterRevert = await backend.getDatasetRegistry(uid);
  assert.equal(regAfterRevert?.activeSessionId, revertRes.activeSessionId);
  assert.equal(regAfterRevert?.previousSessionId, postRestoreReg!.activeSessionId);
  assert.equal(regAfterRevert?.previousState, 'retained');
  assert.equal(regAfterRevert?.previousSpoolCount, 1200);

  const activeSpools = filterActiveCloudSpools(
    await backend.listUserSpools(uid),
    regAfterRevert?.activeSessionId
  );
  assert.equal(activeSpools.length, 2);
  const byCode = new Map(activeSpools.map((s) => [s.spoolCode, s]));
  assert.equal(byCode.get('SPL-0001')?.brand, 'OriginalBrandA');
  assert.equal(byCode.get('SPL-0001')?.remainingWeightG, 910);
  assert.equal(byCode.get('SPL-0002')?.brand, 'OriginalBrandB');
  assert.equal(byCode.get('SPL-0002')?.remainingWeightG, 740);

  const activeLocs = filterActiveCloudLocations(
    await backend.listUserLocations(uid),
    regAfterRevert?.activeSessionId,
    getDatasetRegistryDocId(uid)
  );
  assert.equal(activeLocs.length, 2);
  assert.deepEqual(
    activeLocs.map((l) => l.name).sort(),
    origLocations.map((l) => l.name).sort()
  );

  const recoveredSlotMap = await backend.getP3CSlotMap(uid);
  assert.ok(recoveredSlotMap);
  assert.equal(recoveredSlotMap!.slots.T1, byCode.get('SPL-0001')!.id);
  assert.equal(recoveredSlotMap!.slots.T2, byCode.get('SPL-0002')!.id);
  assert.equal(recoveredSlotMap!.slots.T3, null);
  assert.equal(recoveredSlotMap!.nozzles.T8, '0.4mm (2.85mm)');

  const recoveredCounter = await backend.getSpoolCounter(uid);
  assert.equal(recoveredCounter?.highestSpoolNumber, 1500);
  assert.equal(recoveredCounter?.archiveSheetId, 'sheet_orig');
});

// ---------------------------------------------------------------------------
// 15. Audit v4 Regression #2: Recovery journal persistence gate & combined failures
// ---------------------------------------------------------------------------

test('Audit v4 Regression #2: pre-mutation journal persistence failure aborts safely and combined restore+rollback+journal failure preserves prior verified journal for recovery', async () => {
  const backup = exportCompleteBackup({
    spools: [createSampleSpool(10, { id: 'inc_10', brand: 'IncomingBrand' })],
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_10', null),
    spoolCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: { 'IncomingBrand|PLA': 18 }, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // --- Sub-case A: Local pre-mutation journal write failure -> aborts with ZERO live mutations ---
  {
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    const origSpools = [createSampleSpool(1, { brand: 'SafeOrigLocal' })];
    const origLocs = createSampleLocations('orig');
    const origSlotMap = createSampleSlotMap('spool_0001', null);
    const origCounter: SpoolCounterSettings = {
      highestSpoolNumber: 7,
      archiveSheetId: 'orig_id',
      archiveSheetName: 'Orig',
      archiveSheetTab: 'Tab1',
    };
    const origUsage: UsageLogEntry[] = [
      createSampleUsageLog('u1', 'Mac Mini M4 (Desktop)', '2026-12-10T10:00:00Z'),
    ];
    const origCost: CostConfigState = { brandMaterialDefaults: { 'SafeOrigLocal|PLA': 21 }, spoolPriceOverrides: {} };

    storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify(origSpools));
    storage.setItem(LOCAL_RESTORE_KEYS.locations, JSON.stringify(origLocs));
    storage.setItem(LOCAL_RESTORE_KEYS.usageLog, JSON.stringify(origUsage));
    storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, JSON.stringify(origCounter));
    storage.setItem(LOCAL_RESTORE_KEYS.p3cSlotMap, JSON.stringify(origSlotMap));
    storage.setItem(LOCAL_RESTORE_KEYS.costConfig, JSON.stringify(origCost));
    const beforeSnap = storage.snapshotAllRestoreKeys();

    storage.injectFailureOnKey(RESTORE_JOURNAL_STORAGE_KEY, {
      always: true,
      message: 'QuotaExceededError: cannot persist recovery journal',
    });

    const res = await executeLocalRestoration({
      backup,
      mode: 'replace',
      currentSpools: origSpools,
      currentLocations: origLocs,
      currentP3CMap: origSlotMap,
      currentCounter: origCounter,
      currentUsageLog: origUsage,
      currentCostConfig: origCost,
      currentDevice: 'Mac Mini M4 (Desktop)',
      safetyStore,
      storage,
    });

    assert.equal(res.success, false);
    assert.equal(res.status, 'aborted_journal_persistence_failed');
    assert.equal(res.journalPersisted, false);
    assert.deepEqual(storage.snapshotAllRestoreKeys(), beforeSnap);
  }

  // --- Sub-case B: Cloud pre-mutation journal write failure -> aborts with ZERO Firestore batches ---
  {
    const uid = 'mock_audit4_user_002';
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid, brand: 'SafeOrigCloud' })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', null),
      counter: { highestSpoolNumber: 7, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });
    const beforeSnap = backend.snapshotAll();

    storage.injectFailureOnKey(RESTORE_JOURNAL_STORAGE_KEY, {
      always: true,
      message: 'QuotaExceededError: cannot persist cloud recovery journal',
    });

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 7, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(res.success, false);
    assert.equal(res.status, 'aborted_journal_persistence_failed');
    assert.equal(res.journalPersisted, false);
    assert.equal(backend.batchLog.length, 0);
    assert.equal(backend.snapshotAll(), beforeSnap);
  }

  // --- Sub-case C: Combined local failure (locations fails + spools rollback fails + subsequent journal update fails) ---
  // Must NEVER leave modified inventory without a recovery journal, and startup recovery must fully restore all 6 keys!
  {
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    const origSpools = [createSampleSpool(1, { brand: 'PreFailOrigBrand', remainingWeightG: 865 })];
    const origLocs = createSampleLocations('orig');
    const origSlotMap = createSampleSlotMap('spool_0001', null);
    const origCounter: SpoolCounterSettings = {
      highestSpoolNumber: 12,
      archiveSheetId: 'orig_sheet',
      archiveSheetName: 'Orig Sheet',
      archiveSheetTab: 'Main',
    };
    const origUsage: UsageLogEntry[] = [
      createSampleUsageLog('u_orig', 'Mac Mini M4 (Desktop)', '2026-12-10T11:00:00Z'),
    ];
    const origCost: CostConfigState = { brandMaterialDefaults: { 'PreFailOrigBrand|PLA': 23 }, spoolPriceOverrides: {} };

    storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify(origSpools));
    storage.setItem(LOCAL_RESTORE_KEYS.locations, JSON.stringify(origLocs));
    storage.setItem(LOCAL_RESTORE_KEYS.usageLog, JSON.stringify(origUsage));
    storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, JSON.stringify(origCounter));
    storage.setItem(LOCAL_RESTORE_KEYS.p3cSlotMap, JSON.stringify(origSlotMap));
    storage.setItem(LOCAL_RESTORE_KEYS.costConfig, JSON.stringify(origCost));
    const beforeSnap = storage.snapshotAllRestoreKeys();
    storage.clearFailures(); // Reset write counters after seeding

    // Allow initial journal write #1 to succeed; fail write #2+ (subsequent journal updates),
    // fail locations write #1 (after spools write #1 mutates inventory),
    // and fail spools write #2 (rollback of modified spools key).
    storage.injectFailureOnKey(LOCAL_RESTORE_KEYS.locations, {
      onWriteNumbers: [1],
      message: 'QuotaExceededError writing locations',
    });
    storage.injectFailureOnKey(LOCAL_RESTORE_KEYS.spools, {
      onWriteNumbers: [2],
      message: 'QuotaExceededError rolling back spools',
    });
    storage.injectFailureOnKey(RESTORE_JOURNAL_STORAGE_KEY, {
      onWriteNumbers: [2, 3, 4],
      message: 'QuotaExceededError updating journal after rollback failure',
    });

    const res = await executeLocalRestoration({
      backup,
      mode: 'replace',
      currentSpools: origSpools,
      currentLocations: origLocs,
      currentP3CMap: origSlotMap,
      currentCounter: origCounter,
      currentUsageLog: origUsage,
      currentCostConfig: origCost,
      currentDevice: 'Mac Mini M4 (Desktop)',
      safetyStore,
      storage,
    });

    assert.equal(res.success, false);
    assert.equal(res.status, 'failed_rollback_incomplete');
    assert.equal(res.rollbackVerified, false);
    assert.equal(res.journalUpdateFailed, true);
    assert.equal(res.journalPersisted, true);
    assert.ok(res.unrestoredKeys?.includes(LOCAL_RESTORE_KEYS.spools));

    // Confirm inventory WAS actually mutated by write #1 and could not be rolled back by write #2
    const mutatedSpools = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools)!);
    assert.equal(mutatedSpools[0]?.brand, 'IncomingBrand');

    // Verify modified spools key did NOT get left orphaned without a readable recovery journal!
    const rawJournal = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    assert.ok(rawJournal, 'Pre-mutation verified recovery journal must remain readable in storage');
    const parsedJournal = JSON.parse(rawJournal!);
    assert.equal(parsedJournal.sessionId, res.sessionId);
    assert.equal(parsedJournal.safetyCheckpointId, res.safetyCheckpointId);

    // Clear storage quota pressure (simulated restart) and run real startup crash recovery
    storage.clearFailures();
    const rec = await recoverInterruptedLocalRestoration(parsedJournal, { storage, safetyStore });
    assert.equal(rec.hadPendingJournal, true);
    assert.equal(rec.recovered, true);
    assert.equal(rec.action, 'restored_from_safety_checkpoint');
    assert.equal(rec.journalCleared, true);
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);

    // Verify ALL 6 local keys are restored to exact original pre-restore values!
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools)!), origSpools);
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.locations)!), origLocs);
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.p3cSlotMap)!), origSlotMap);
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter)!), origCounter);
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.usageLog)!), origUsage);
    assert.deepEqual(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.costConfig)!), origCost);
    assert.deepEqual(storage.snapshotAllRestoreKeys(), beforeSnap);
  }

  // --- Sub-case D: Cloud subsequent journal update failure at verifying_staged aborts & rolls back staging ---
  {
    const uid = 'mock_audit4_user_003';
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid, brand: 'SafeCloudStageFail' })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', null),
      counter: { highestSpoolNumber: 7, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });
    const beforeInventorySnap = backend.snapshotInventoryState();

    // Allow initial journal write #1 (`staging_records`); fail write #2+ (post-staging-auth / verifying_staged / rollback update)
    storage.injectFailureOnKey(RESTORE_JOURNAL_STORAGE_KEY, {
      onWriteNumbers: [2, 3, 4],
      message: 'QuotaExceededError on verifying_staged journal transition',
    });

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 7, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(res.success, false);
    assert.equal(res.status, 'failed_rolled_back');
    assert.equal(res.rollbackVerified, true);
    assert.equal(res.journalUpdateFailed, true);
    assert.equal(res.journalPersisted, true);
    assert.equal(backend.snapshotInventoryState(), beforeInventorySnap);
    const regAfterSubD = await backend.getDatasetRegistry(uid);
    assert.equal(regAfterSubD?.activeSessionId || '', '');
    assert.equal(regAfterSubD?.stagingSessionId || '', '');
    assert.ok(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY));
  }
});

// ---------------------------------------------------------------------------
// 16. Audit v4 Regression #3: Non-destructive cloud recovery under concurrent additions
// ---------------------------------------------------------------------------

test('Audit v4 Regression #3: recoverInterruptedCloudRestoration preserves concurrent additions during interrupted cleanup and refuses destructive reversion when recovery is ambiguous', async () => {
  const uid = 'mock_audit4_user_004';
  const incomingBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(20, { id: 'inc_20', userId: uid, brand: 'RestoredBrandA' }),
      createSampleSpool(21, { id: 'inc_21', userId: uid, brand: 'RestoredBrandB' }),
    ],
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_20', 'inc_21'),
    spoolCounter: { highestSpoolNumber: 25, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // --- Sub-case A: Crash during cleanup + concurrent spool added to active session ---
  // Recovery MUST recognise all expected staged identities exist, preserve the concurrent spool,
  // clean ONLY superseded pre-existing docs, and NEVER revert to the partially deleted previous dataset!
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid, brand: 'OldSpool1' }),
        createSampleSpool(2, { userId: uid, brand: 'OldSpool2' }),
        createSampleSpool(3, { userId: uid, brand: 'OldSpool3' }),
        createSampleSpool(4, { userId: uid, brand: 'OldSpool4' }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    await assert.rejects(
      executeCloudRestoration({
        backend,
        userId: uid,
        emailVerified: true,
        backup: incomingBackup,
        mode: 'replace',
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        safetyStore,
        storage,
        simulateCrashAtStage: 'during_cleanup',
      }),
      /SIMULATED_CRASH_DURING_CLEANUP/
    );

    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    assert.equal(journal.status, 'finalizing_cleanup');

    // Simulate another workstation adding a brand-new spool to the active session before recovery runs
    // (active session count becomes 3 while stagedDocIds.length is 2!)
    const concurrentDocId = `rs_${journal.sessionId}_n_concurrent99`;
    const concurrentSpool = createSampleSpool(99, {
      id: concurrentDocId,
      userId: uid,
      brand: 'ConcurrentWorkstationBrand',
      remainingWeightG: 888,
      location: 'AMS-2',
    });
    const { id: _ignoreId, ...concurrentFields } = concurrentSpool;
    backend.spools.set(concurrentDocId, { ...concurrentFields, userId: uid });

    const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
    assert.equal(rec.recovered, true);
    assert.equal(rec.action, 'completed_interrupted_finalization');
    assert.equal(rec.preservedConcurrentAdditionsCount, 1);
    assert.equal(rec.journalCleared, true);
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);

    // Verify registry stayed on the active session and marked previous dataset cleaned
    const finalReg = await backend.getDatasetRegistry(uid);
    assert.equal(finalReg?.activeSessionId, journal.sessionId);
    assert.equal(finalReg?.previousState, 'cleaned');

    // Verify ALL 3 active spools (2 restored + 1 concurrent addition) exist and ZERO old spools remain
    const allFinalSpools = await backend.listUserSpools(uid);
    assert.equal(allFinalSpools.length, 3);
    const activeFinalSpools = filterActiveCloudSpools(allFinalSpools, finalReg?.activeSessionId);
    assert.equal(activeFinalSpools.length, 3);
    assert.deepEqual(
      activeFinalSpools.map((s) => s.spoolCode).sort(),
      ['SPL-0020', 'SPL-0021', 'SPL-0099']
    );
    const preservedConcurrent = activeFinalSpools.find((s) => s.id === concurrentDocId);
    assert.ok(preservedConcurrent, 'Concurrently added spool must be preserved');
    assert.equal(preservedConcurrent!.brand, 'ConcurrentWorkstationBrand');
    assert.equal(preservedConcurrent!.remainingWeightG, 888);
    assert.equal(
      allFinalSpools.some((s) => s.id.startsWith('spool_000')),
      false,
      'All superseded old spools should be cleaned up'
    );
  }

  // --- Sub-case B: Ambiguous recovery (missing expected active spool + concurrent addition + partially deleted old dataset) ---
  // Recovery MUST refuse destructive reversion, keep registry and all active/concurrent records untouched, and retain journal!
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid, brand: 'OldSpool1' }),
        createSampleSpool(2, { userId: uid, brand: 'OldSpool2' }),
        createSampleSpool(3, { userId: uid, brand: 'OldSpool3' }),
        createSampleSpool(4, { userId: uid, brand: 'OldSpool4' }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    await assert.rejects(
      executeCloudRestoration({
        backend,
        userId: uid,
        emailVerified: true,
        backup: incomingBackup,
        mode: 'replace',
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        safetyStore,
        storage,
        simulateCrashAtStage: 'during_cleanup',
      }),
      /SIMULATED_CRASH_DURING_CLEANUP/
    );

    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    // Delete 1 expected restored spool AND add a concurrent spool -> truly ambiguous state during cleanup!
    const missingId: string = journal.stagedDocIds[0];
    backend.spools.delete(missingId);

    const concurrentDocId = `rs_${journal.sessionId}_n_concurrent99`;
    const concurrentSpool = createSampleSpool(99, {
      id: concurrentDocId,
      userId: uid,
      brand: 'ConcurrentWorkstationBrand',
      remainingWeightG: 888,
    });
    const { id: _ignoreId, ...concurrentFields } = concurrentSpool;
    backend.spools.set(concurrentDocId, { ...concurrentFields, userId: uid });

    const snapBeforeRecovery = backend.snapshotAll();

    const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
    assert.equal(rec.recovered, false);
    assert.equal(rec.action, 'manual_intervention_required');
    assert.equal(rec.journalCleared, false);
    assert.ok(rec.missingExpectedIds?.includes(missingId));

    // Firestore must be 100% untouched (no destructive deletion or switch to partial previous dataset!)
    assert.equal(backend.snapshotAll(), snapBeforeRecovery);
    const regAfter = await backend.getDatasetRegistry(uid);
    assert.equal(regAfter?.activeSessionId, journal.sessionId);
    assert.ok(backend.spools.has(concurrentDocId), 'Concurrent spool must remain untouched');
    assert.ok(backend.spools.has(journal.stagedDocIds[1]), 'Remaining active spool must remain untouched');

    // Journal MUST remain preserved for operator resolution
    assert.ok(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY));
  }
});

// ---------------------------------------------------------------------------
// PART D: Independent Audit v5 Permanent Regression Tests
// ---------------------------------------------------------------------------

test('Audit v5 Regression #1A: failed getDatasetRegistry reads after atomic_activation enter activation_status_unknown and NEVER delete newly active 1,200 spools', async () => {
  const uid = 'mock_audit5_user_001';
  const backend = new RulesEnforcingMockFirestoreBackend(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  backend.seedLiveDataset({
    spools: [
      createSampleSpool(1, { userId: uid, brand: 'OriginalA', remainingWeightG: 750 }),
      createSampleSpool(2, { userId: uid, brand: 'OriginalB', remainingWeightG: 620 }),
    ],
    locations: createSampleLocations('orig'),
    slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
    counter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
  });

  const incoming1200 = Array.from({ length: 1200 }, (_, i) =>
    createSampleSpool(i + 1, {
      id: `inc_v5_1a_${i + 1}`,
      userId: uid,
      brand: `RestoredBrand_${(i + 1) % 7}`,
      remainingWeightG: 500 + ((i + 1) % 400),
    })
  );
  const backup1200 = exportCompleteBackup({
    spools: incoming1200,
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_v5_1a_1', 'inc_v5_1a_2'),
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Exact Audit v5 Finding #1 reproduction:
  // Allow atomic_activation to commit, then inject failures into the next TWO getDatasetRegistry calls!
  backend.onBeforeBatchCommit = (label) => {
    if (label === 'atomic_activation') {
      backend.failNextGetDatasetRegistryCount = 2;
    }
  };

  const res = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: backup1200,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  // Must enter explicit activation_status_unknown — NEVER treat failed read as null or roll back!
  assert.equal(res.success, false);
  assert.equal(res.status, 'activation_status_unknown');
  assert.equal(res.activationStatusUnknown, true);
  assert.equal(res.rollbackVerified, false);

  // Confirm ZERO rollback batches ran after atomic_activation!
  assert.equal(
    backend.batchLog.some((b) => b.label.startsWith('rollback_')),
    false,
    'Must NOT execute rollback_staged deletions when activation status is unknown'
  );

  // Authoritatively inspect Firestore once network reads resume:
  // ALL 1,200 newly active spools AND the 2 previous spools MUST still be intact!
  backend.failNextGetDatasetRegistryCount = 0;
  const regAfter = await backend.getDatasetRegistry(uid);
  assert.equal(regAfter?.activeSessionId, res.sessionId, 'Registry must point to newly activated session');
  assert.equal(regAfter?.previousState, 'retained', 'Previous dataset must still be retained');

  const rawSpoolsAfter = await backend.listUserSpools(uid);
  assert.equal(rawSpoolsAfter.length, 1202, 'All 1,200 active + 2 previous spools must remain untouched');
  const visibleActive = filterActiveCloudSpools(rawSpoolsAfter, regAfter?.activeSessionId);
  assert.equal(visibleActive.length, 1200, 'All 1,200 newly active spools must be visible');
  const firstActive = visibleActive.find((s) => s.spoolCode === 'SPL-0001');
  assert.equal(firstActive?.remainingWeightG, 501);
  assert.equal(firstActive?.brand, 'RestoredBrand_1');

  // Recovery journal MUST be preserved with status activation_status_unknown
  const journalRaw = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
  assert.ok(journalRaw, 'Recovery journal must be preserved');
  const journal = JSON.parse(journalRaw!);
  assert.equal(journal.status, 'activation_status_unknown');
  assert.equal(journal.sessionId, res.sessionId);

  // Once connectivity returns, recovery verifies all 1,200 active spools, cleans up superseded docs, and clears journal
  const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
  assert.equal(rec.recovered, true);
  assert.equal(rec.action, 'completed_interrupted_finalization');
  assert.equal(rec.journalCleared, true);
  assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);

  const finalSpools = await backend.listUserSpools(uid);
  assert.equal(finalSpools.length, 1200);
  assert.equal(filterActiveCloudSpools(finalSpools, res.sessionId).length, 1200);
  const finalReg = await backend.getDatasetRegistry(uid);
  assert.equal(finalReg?.activeSessionId, res.sessionId);
  assert.equal(finalReg?.previousState, 'cleaned');
});

test('Audit v5 Regression #1B: lost commit acknowledgement, prolonged network interruption, and unknown revert verification never delete active inventory', async () => {
  const uid = 'mock_audit5_user_002';

  const incoming1200 = Array.from({ length: 1200 }, (_, i) =>
    createSampleSpool(i + 1, {
      id: `inc_v5_1b_${i + 1}`,
      userId: uid,
      remainingWeightG: 600 + ((i + 1) % 250),
    })
  );
  const backup1200 = exportCompleteBackup({
    spools: incoming1200,
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_v5_1b_1', 'inc_v5_1b_2'),
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // --- Sub-case 1: Lost commit acknowledgement on atomic_activation (server committed, client got timeout, server reachable on check) ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    backend.simulateLostCommitAckOnBatchLabel.set(
      'atomic_activation',
      'DEADLINE_EXCEEDED: Commit acknowledgement lost after server commit'
    );

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup1200,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    // Authoritative check sees server DID activate -> refuses rollback, keeps all 1,200 spools!
    assert.equal(res.status, 'completed_cleanup_pending');
    assert.equal(res.success, true);
    assert.equal(
      backend.batchLog.some((b) => b.label.startsWith('rollback_')),
      false,
      'Must NEVER roll back when authoritative read proves activation succeeded despite lost ack'
    );
    const active = filterActiveCloudSpools(await backend.listUserSpools(uid), res.sessionId);
    assert.equal(active.length, 1200);
    assert.equal(active.find((s) => s.spoolCode === 'SPL-0001')?.remainingWeightG, 601);

    // Journal preserved at finalizing_cleanup -> recovery cleans up superseded 2 spools cleanly
    const journal = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    assert.equal(journal.status, 'finalizing_cleanup');
    const rec = await recoverInterruptedCloudRestoration(journal, backend, uid, { storage });
    assert.equal(rec.recovered, true);
    assert.equal(rec.action, 'completed_interrupted_finalization');
    assert.equal(rec.journalCleared, true);
    assert.equal((await backend.listUserSpools(uid)).length, 1200);
  }

  // --- Sub-case 2: Lost commit acknowledgement + prolonged network outage across restore AND recovery retry ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [createSampleSpool(1, { userId: uid }), createSampleSpool(2, { userId: uid })],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    backend.simulateLostCommitAckOnBatchLabel.set(
      'atomic_activation',
      'NETWORK_INTERRUPTED: Connection dropped right after server commit'
    );
    backend.onBeforeBatchCommit = (label) => {
      if (label === 'atomic_activation') {
        // Prolonged network outage begins immediately after activation commits
        backend.failGetDatasetRegistryAlways = true;
      }
    };

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup1200,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(res.success, false);
    assert.equal(res.status, 'activation_status_unknown');
    assert.equal(res.activationStatusUnknown, true);
    assert.equal(backend.batchLog.some((b) => b.label.startsWith('rollback_')), false);

    // Attempt recovery WHILE network is still offline -> MUST suspend destructive ops & keep journal!
    const journalDuringOutage = JSON.parse(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY)!);
    assert.equal(journalDuringOutage.status, 'activation_status_unknown');
    const batchCountBeforeOfflineRec = backend.batchLog.length;

    const offlineRec = await recoverInterruptedCloudRestoration(journalDuringOutage, backend, uid, { storage });
    assert.equal(offlineRec.recovered, false);
    assert.equal(offlineRec.action, 'activation_status_unknown');
    assert.equal(offlineRec.journalCleared, false);
    assert.equal(backend.batchLog.length, batchCountBeforeOfflineRec, 'Zero writes permitted during unknown status');
    assert.ok(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), 'Journal must stay preserved while offline');
    assert.equal(backend.spools.size, 1202, 'All 1,200 newly active + 2 previous spools intact during outage');

    // Network finally recovers -> recovery authoritatively verifies and completes cleanly!
    backend.failGetDatasetRegistryAlways = false;
    const onlineRec = await recoverInterruptedCloudRestoration(journalDuringOutage, backend, uid, { storage });
    assert.equal(onlineRec.recovered, true);
    assert.equal(onlineRec.action, 'completed_interrupted_finalization');
    assert.equal(onlineRec.journalCleared, true);
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null);
    assert.equal(filterActiveCloudSpools(await backend.listUserSpools(uid), res.sessionId).length, 1200);
  }

  // --- Sub-case 3: Unknown status during checkpoint-based revertCloudDatasetToPrevious ---
  {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();
    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid, remainingWeightG: 888, brand: 'OrigRevertBrand' }),
        createSampleSpool(2, { userId: uid, remainingWeightG: 777 }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    const restoreRes = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup1200,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });
    assert.equal(restoreRes.success, true);

    // Inject registry read failure right after revert_activate_checkpoint commits
    backend.onBeforeBatchCommit = (label) => {
      if (label === 'revert_activate_checkpoint') {
        backend.failNextGetDatasetRegistryCount = 2;
      }
    };

    const revertRes = await revertCloudDatasetToPrevious(backend, uid, {
      safetyCheckpointId: restoreRes.safetyCheckpointId,
      safetyHash: restoreRes.safetyHash,
      safetyStore,
      currentDevice: 'Mac Mini M4 (Desktop)',
    });

    assert.equal(revertRes.reverted, false);
    assert.equal(revertRes.activationStatusUnknown, true);
    assert.equal(
      backend.batchLog.some((b) => b.label.startsWith('revert_rollback_')),
      false,
      'Must NOT delete newly activated reconstructed dataset when post-activation verification fails'
    );

    // Confirm reconstructed active dataset is STILL intact in Firestore!
    backend.failNextGetDatasetRegistryCount = 0;
    const regAfterRevert = await backend.getDatasetRegistry(uid);
    assert.equal(regAfterRevert?.status, 'reverted');
    const activeAfterRevert = filterActiveCloudSpools(
      await backend.listUserSpools(uid),
      regAfterRevert?.activeSessionId
    );
    assert.equal(activeAfterRevert.length, 2);
    assert.equal(activeAfterRevert.find((s) => s.spoolCode === 'SPL-0001')?.remainingWeightG, 888);
  }
});

test('Audit v5 Regression #2A: concurrent weight edit (750g -> 317g) right before stage_batch_2 aborts 1,200-spool restoration, preserves 317g live, and requires fresh preview & checkpoint', async () => {
  const uid = 'mock_audit5_user_003';

  const incoming1200 = Array.from({ length: 1200 }, (_, i) =>
    createSampleSpool(i + 1, {
      id: `inc_v5_2a_${i + 1}`,
      userId: uid,
      remainingWeightG: 500 + ((i + 1) % 400), // SPL-0001 incoming weight is 501g
    })
  );
  const backup1200 = exportCompleteBackup({
    spools: incoming1200,
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_v5_2a_1', 'inc_v5_2a_2'),
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Test BOTH mutation paths: (1) raw concurrent spool write (exact Audit v5 repro) AND (2) revisioned workstation mutation
  for (const mutationPath of ['raw_direct_write', 'revisioned_workstation_mutation'] as const) {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid, remainingWeightG: 750, brand: 'LiveBeforeEdit' }),
        createSampleSpool(2, { userId: uid, remainingWeightG: 800 }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
      counter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    // Inject concurrent edit of SPL-0001 from 750g to 317g immediately before stage_batch_2!
    let injected = false;
    backend.onBeforeBatchCommit = (label) => {
      if (label === 'stage_batch_2' && !injected) {
        injected = true;
        const existingSpool1 = backend.spools.get('spool_0001')!;
        if (mutationPath === 'raw_direct_write') {
          backend.spools.set('spool_0001', {
            ...existingSpool1,
            remainingWeightG: 317,
            lastModifiedByDevice: 'Windows Laptop (Printer Room)',
            updatedAt: new Date().toISOString(),
          });
        } else {
          // Synchronous revisioned mutation inside the mock backend
          void backend.commitRevisionedMutation({
            userId: uid,
            ops: [
              {
                type: 'set',
                collection: 'spools',
                id: 'spool_0001',
                data: {
                  ...existingSpool1,
                  remainingWeightG: 317,
                  lastModifiedByDevice: 'Windows Laptop (Printer Room)',
                  updatedAt: new Date().toISOString(),
                },
              },
            ],
            label: 'concurrent_workstation_weigh_in',
          });
        }
      }
    };

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup1200,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(injected, true, `Concurrent edit must have fired for ${mutationPath}`);
    assert.equal(res.success, false, `Activation MUST be prevented (${mutationPath})`);
    assert.equal(res.status, 'aborted_concurrent_edit');
    assert.equal(res.requiresFreshPreviewAndCheckpoint, true);
    assert.equal(res.rollbackVerified, true);
    assert.ok(
      (res.concurrentConflictCodes?.length ?? 0) > 0,
      'Must report specific concurrent conflict details'
    );
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null, 'Journal cleared after verified staging rollback');

    // Assert active dataset identity unchanged, ZERO staged docs left, and SPL-0001 STILL has exact 317g (NOT 501g)!
    const regAfterAbort = await backend.getDatasetRegistry(uid);
    assert.equal(regAfterAbort?.activeSessionId || '', '', 'Original active dataset identity must remain active');
    const spoolsAfterAbort = await backend.listUserSpools(uid);
    assert.equal(spoolsAfterAbort.length, 2, 'Zero orphaned staged docs may remain after concurrent-edit rollback');
    const liveSpool1 = spoolsAfterAbort.find((s) => s.id === 'spool_0001');
    assert.equal(liveSpool1?.remainingWeightG, 317, 'Concurrent 317g weigh-in MUST be preserved live');
    assert.equal(liveSpool1?.brand, 'LiveBeforeEdit');

    // Confirm the stale safety checkpoint captured before staging still held 750g
    const staleCheckpoint = await safetyStore.getVerifiedSafetyBackupById(res.safetyCheckpointId, res.safetyHash);
    assert.equal(
      staleCheckpoint?.backup.sharedScope.data.spools.find((s) => s.spoolCode === 'SPL-0001')?.remainingWeightG,
      750
    );

    // Now perform a fresh restoration with a fresh preview revision & fresh safety checkpoint -> captures 317g!
    backend.onBeforeBatchCommit = undefined;
    const freshPreviewRev = (await backend.getDatasetRegistry(uid))?.revision ?? 0;
    const freshRes = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: backup1200,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      previewRevision: freshPreviewRev,
      safetyStore,
      storage,
    });

    assert.equal(freshRes.success, true);
    assert.equal(freshRes.status, 'completed');
    assert.equal(freshRes.spoolCount, 1200);
    const freshCheckpoint = await safetyStore.getVerifiedSafetyBackupById(
      freshRes.safetyCheckpointId,
      freshRes.safetyHash
    );
    assert.equal(
      freshCheckpoint?.backup.sharedScope.data.spools.find((s) => s.spoolCode === 'SPL-0001')?.remainingWeightG,
      317,
      'Fresh safety checkpoint MUST capture the preserved 317g measurement'
    );
  }
});

test('Audit v5 Regression #2B: transactional activation blocks concurrent edits at atomic_activation across ALL 6 mutation categories and preserves every concurrent change', async () => {
  const uid = 'mock_audit5_user_004';
  const incomingBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(1, { id: 'inc_1', userId: uid, remainingWeightG: 501, location: 'AMS 3H - Slot 1' }),
      createSampleSpool(2, { id: 'inc_2', userId: uid, remainingWeightG: 502, location: 'Long Shelf' }),
    ],
    locations: createSampleLocations('restored'),
    p3cSlotMap: createSampleSlotMap('inc_1', 'inc_2'),
    spoolCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  type MutationScenario = {
    name: string;
    inject: (backend: RulesEnforcingMockFirestoreBackend) => Promise<void>;
    assertPreserved: (backend: RulesEnforcingMockFirestoreBackend) => Promise<void>;
  };

  const scenarios: MutationScenario[] = [
    {
      name: 'spool_addition',
      inject: async (backend) => {
        const added = createSampleSpool(999, { id: 'spool_0999', userId: uid, remainingWeightG: 945 });
        const { id, ...fields } = added;
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          { type: 'set', collection: 'spools', id, data: { ...fields, userId: uid } },
        ]);
      },
      assertPreserved: async (backend) => {
        const spools = await backend.listUserSpools(uid);
        assert.equal(spools.length, 3);
        assert.equal(spools.find((s) => s.id === 'spool_0999')?.remainingWeightG, 945);
      },
    },
    {
      name: 'spool_deletion',
      inject: async (backend) => {
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          { type: 'delete', collection: 'spools', id: 'spool_0002' },
        ]);
      },
      assertPreserved: async (backend) => {
        const spools = await backend.listUserSpools(uid);
        assert.equal(spools.length, 1);
        assert.equal(spools[0].id, 'spool_0001');
      },
    },
    {
      name: 'weight_adjustment',
      inject: async (backend) => {
        const s1 = backend.spools.get('spool_0001')!;
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          { type: 'set', collection: 'spools', id: 'spool_0001', data: { ...s1, remainingWeightG: 317 } },
        ]);
      },
      assertPreserved: async (backend) => {
        const spools = await backend.listUserSpools(uid);
        assert.equal(spools.find((s) => s.id === 'spool_0001')?.remainingWeightG, 317);
      },
    },
    {
      name: 'location_change',
      inject: async (backend) => {
        const loc1 = backend.locations.get('orig_1')!;
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          {
            type: 'set',
            collection: 'locations',
            id: 'orig_1',
            data: { ...loc1, name: 'Dry Box Gamma', subtitle: 'Updated concurrently' },
          },
        ]);
      },
      assertPreserved: async (backend) => {
        const locs = filterActiveCloudLocations(
          await backend.listUserLocations(uid),
          '',
          getDatasetRegistryDocId(uid)
        );
        assert.equal(locs.find((l) => l.id === 'orig_1')?.name, 'Dry Box Gamma');
      },
    },
    {
      name: 'slot_assignment',
      inject: async (backend) => {
        const p3c = backend.p3cSlotMaps.get(uid)!;
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          {
            type: 'set',
            collection: 'p3cSlotMaps',
            id: uid,
            data: { ...p3c, slotT3: 'spool_0002' },
          },
        ]);
      },
      assertPreserved: async (backend) => {
        const p3c = await backend.getP3CSlotMap(uid);
        assert.equal(p3c?.slots.T3, 'spool_0002');
      },
    },
    {
      name: 'counter_update',
      inject: async (backend) => {
        const counter = backend.spoolCounters.get(uid)!;
        await applyCloudInventoryMutationWithRevision(backend, uid, [
          {
            type: 'set',
            collection: 'spoolCounters',
            id: uid,
            data: { ...counter, highestSpoolNumber: 77 },
          },
        ]);
      },
      assertPreserved: async (backend) => {
        const counter = await backend.getSpoolCounter(uid);
        assert.equal(counter?.highestSpoolNumber, 77);
      },
    },
  ];

  for (const scenario of scenarios) {
    const backend = new RulesEnforcingMockFirestoreBackend(uid);
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    backend.seedLiveDataset({
      spools: [
        createSampleSpool(1, { userId: uid, remainingWeightG: 750 }),
        createSampleSpool(2, { userId: uid, remainingWeightG: 640 }),
      ],
      locations: createSampleLocations('orig'),
      slotMap: createSampleSlotMap('spool_0001', null),
      counter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    });

    // Inject right at the atomic_activation boundary (after staging & Step 7 pre-check have already passed!)
    let fired = false;
    backend.onBeforeBatchCommit = (label) => {
      if (label === 'atomic_activation' && !fired) {
        fired = true;
        void scenario.inject(backend);
      }
    };

    const res = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: incomingBackup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 50, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });

    assert.equal(fired, true, `Scenario ${scenario.name} must fire at atomic_activation`);
    assert.equal(res.success, false, `Scenario ${scenario.name} MUST block activation`);
    assert.equal(res.status, 'aborted_concurrent_edit', `Scenario ${scenario.name} must report aborted_concurrent_edit`);
    assert.equal(res.requiresFreshPreviewAndCheckpoint, true);
    assert.equal(res.rollbackVerified, true);

    // Zero staged docs left in Firestore, active dataset identity unchanged, concurrent mutation preserved!
    const rawSpools = await backend.listUserSpools(uid);
    assert.equal(
      rawSpools.some((s) => s.id.startsWith(`rs_${res.sessionId}_`)),
      false,
      `Scenario ${scenario.name}: zero staged docs may remain`
    );
    const reg = await backend.getDatasetRegistry(uid);
    assert.equal(reg?.activeSessionId || '', '', `Scenario ${scenario.name}: active dataset identity must not switch`);
    assert.ok((reg?.revision ?? 0) >= 1, `Scenario ${scenario.name}: revision must reflect concurrent bump`);
    await scenario.assertPreserved(backend);
  }
});

test('Audit v5 Regression #3: cloud safety lock blocks ALL production restoration, reversion, cleanup, and recovery entry points with zero Firestore access while preserving pending journals', async () => {
  // Verify the safety lock remains engaged
  assert.equal(CLOUD_RESTORE_EMULATOR_VERIFIED, false);

  // Verify real createFirebaseFirestoreBackend tags itself explicitly as 'production'
  const prodWrapper = createFirebaseFirestoreBackend({} as never);
  assert.equal(prodWrapper.backendKind, 'production');

  const uid = 'mock_audit5_prod_locked';
  const prodBackend = new RulesEnforcingMockFirestoreBackend(uid, 'production');
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  prodBackend.seedLiveDataset({
    spools: [
      createSampleSpool(1, { userId: uid, remainingWeightG: 750, brand: 'ProtectedLiveA' }),
      createSampleSpool(2, { userId: uid, remainingWeightG: 680, brand: 'ProtectedLiveB' }),
    ],
    locations: createSampleLocations('orig'),
    slotMap: createSampleSlotMap('spool_0001', 'spool_0002'),
    counter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
  });
  const liveSnapBefore = prodBackend.snapshotAll();

  // Persist a pending cloud recovery journal in storage before invoking locked entry points
  const pendingCloudJournal: RestoreJournal = {
    sessionId: 'slocked123',
    target: 'cloud',
    userId: uid,
    mode: 'replace',
    timestamp: '2026-12-12T10:00:00Z',
    status: 'finalizing_cleanup',
    activeSessionId: 'slocked123',
    previousSessionId: '',
    stagedDocIds: ['rs_slocked123_0001'],
    stagedLocationIds: ['rl_slocked123_0001'],
    preExistingDocIds: ['spool_0001'],
    preExistingLocationIds: ['orig_1'],
    preRestoreCounter: 120,
    safetyCheckpointId: 'safety_pending_001',
    safetyBackupHash: 'deadbeef',
  };
  const serializedJournalBefore = JSON.stringify(pendingCloudJournal);
  storage.setItem(RESTORE_JOURNAL_STORAGE_KEY, serializedJournalBefore);

  const incomingBackup = exportCompleteBackup({
    spools: [createSampleSpool(99, { id: 'inc_99', userId: uid })],
    locations: createSampleLocations('inc'),
    p3cSlotMap: createSampleSlotMap('inc_99', null),
    spoolCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // 1. executeCloudRestoration MUST be hard-blocked on production backend
  const restoreRes = await executeCloudRestoration({
    backend: prodBackend,
    userId: uid,
    emailVerified: true,
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });
  assert.equal(restoreRes.success, false);
  assert.equal(restoreRes.status, 'blocked_cloud_safety_lock');
  assert.equal(restoreRes.blockedBySafetyLock, true);
  assert.match(restoreRes.error || '', /Firebase Emulator Suite/i);

  // 2. revertCloudDatasetToPrevious MUST be hard-blocked on production backend
  const revertRes = await revertCloudDatasetToPrevious(prodBackend, uid, {
    safetyCheckpointId: 'safety_pending_001',
    safetyHash: 'deadbeef',
    safetyStore,
  });
  assert.equal(revertRes.reverted, false);
  assert.equal(revertRes.blockedBySafetyLock, true);
  assert.match(revertRes.error || '', /Firebase Emulator Suite/i);

  // 3. recoverInterruptedCloudRestoration MUST be hard-blocked on production backend AND preserve pending journal
  const recoveryRes = await recoverInterruptedCloudRestoration(pendingCloudJournal, prodBackend, uid, {
    storage,
  });
  assert.equal(recoveryRes.recovered, false);
  assert.equal(recoveryRes.action, 'blocked_cloud_safety_lock');
  assert.equal(recoveryRes.journalCleared, false);
  assert.match(recoveryRes.message, /Firebase Emulator Suite/i);

  // Assert ZERO Firestore reads, ZERO Firestore writes, live dataset 100% untouched, journal preserved byte-for-byte!
  assert.equal(prodBackend.readLog.length, 0, 'Production safety lock must prevent all Firestore reads');
  assert.equal(prodBackend.batchLog.length, 0, 'Production safety lock must prevent all Firestore writes');
  assert.equal(prodBackend.snapshotAll(), liveSnapBefore, 'Live cloud dataset must remain 100% untouched');
  assert.equal(
    storage.getItem(RESTORE_JOURNAL_STORAGE_KEY),
    serializedJournalBefore,
    'Pending cloud recovery journal must be preserved byte-for-byte while locked'
  );

  // Confirm isolated test backend (`backendKind: 'isolated_test'`) continues to allow isolated testing
  const isolatedBackend = new RulesEnforcingMockFirestoreBackend(uid, 'isolated_test');
  assert.equal(isolatedBackend.backendKind, 'isolated_test');
  isolatedBackend.seedLiveDataset({
    spools: [createSampleSpool(1, { userId: uid })],
    locations: createSampleLocations('orig'),
    slotMap: createSampleSlotMap('spool_0001', null),
    counter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
  });
  const isolatedStorage = new FaultInjectableStorage();
  const isolatedRes = await executeCloudRestoration({
    backend: isolatedBackend,
    userId: uid,
    emailVerified: true,
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage: isolatedStorage,
  });
  assert.equal(isolatedRes.success, true);
  assert.equal(isolatedRes.status, 'completed');
});

// ---------------------------------------------------------------------------
// Audit v6: Isolated Rules-Enforcing Serializable Firestore SDK Test Harness
// Exercises the ACTUAL production `createFirebaseFirestoreBackend` and
// `commitCloudMutationWithRevision` against real transaction retry semantics,
// metadata flags (`fromCache`, `hasPendingWrites`), and firestore.rules checks.
// ---------------------------------------------------------------------------

interface SimDocRef {
  kind: 'doc';
  collection: string;
  id: string;
}

interface SimCollectionRef {
  kind: 'collection';
  collection: string;
}

interface SimWhereClause {
  kind: 'where';
  field: string;
  op: string;
  value: unknown;
}

interface SimQueryRef {
  kind: 'query';
  collection: string;
  wheres: SimWhereClause[];
}

class SimulatedFirestoreSdkHarness {
  public collections = new Map<string, Map<string, Record<string, unknown>>>([
    ['spools', new Map()],
    ['locations', new Map()],
    ['p3cSlotMaps', new Map()],
    ['spoolCounters', new Map()],
    [DATASET_REGISTRY_COLLECTION, new Map()],
    [SPOOL_CODE_LOCKS_COLLECTION, new Map()],
  ]);

  private docVersions = new Map<string, number>();
  private timestampSeq = 0;

  public transactionAttempts = 0;
  public transactionRetries = 0;
  public batchCommitCount = 0;
  public getDocFromServerCalls: string[] = [];
  public getDocsFromServerCalls: string[] = [];

  // Injectable fault / metadata / concurrency hooks
  public nextDocMetadata = new Map<string, { fromCache?: boolean; hasPendingWrites?: boolean }>();
  public nextQueryMetadata = new Map<string, { fromCache?: boolean; hasPendingWrites?: boolean }>();
  public failNextGetDocPath = new Map<string, string>();
  public failGetDocAlwaysPaths = new Set<string>();
  public failNextTransactionCommitMessage: string | null = null;
  public failOnBatchCommitNumber: { batchNumber: number; message: string } | null = null;
  public onAfterTxRead?: (info: {
    attempt: number;
    path: string;
    exists: boolean;
    authUid: string;
  }) => Promise<void> | void;
  public onBeforeRunTransaction?: (info: { authUid: string }) => Promise<void> | void;

  private docKey(col: string, id: string): string {
    return `${col}/${id}`;
  }

  public getVersion(col: string, id: string): number {
    return this.docVersions.get(this.docKey(col, id)) ?? 0;
  }

  private bumpVersion(col: string, id: string): void {
    const key = this.docKey(col, id);
    this.docVersions.set(key, (this.docVersions.get(key) ?? 0) + 1);
  }

  public seedRawDoc(col: string, id: string, data: Record<string, unknown>): void {
    const map = this.collections.get(col);
    if (!map) throw new Error(`Unknown collection ${col}`);
    map.set(id, JSON.parse(JSON.stringify(data)));
    this.bumpVersion(col, id);
  }

  public getCollectionSnapshot(col: string): Map<string, Record<string, unknown>> {
    const map = this.collections.get(col);
    if (!map) throw new Error(`Unknown collection ${col}`);
    return new Map(map);
  }

  public getRawDoc(col: string, id: string): Record<string, unknown> | undefined {
    const d = this.collections.get(col)?.get(id);
    return d ? JSON.parse(JSON.stringify(d)) : undefined;
  }

  public snapshotAll(): string {
    const out: Record<string, unknown> = {};
    for (const [col, map] of this.collections.entries()) {
      out[col] = Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
    }
    return JSON.stringify(out);
  }

  private isSpoolInSession(spoolId: string, sessionId: string): boolean {
    return sessionId === '' ? !spoolId.startsWith('rs_') : spoolId.startsWith(`rs_${sessionId}_`);
  }

  private isLocationInSession(locationId: string, sessionId: string): boolean {
    if (locationId.startsWith('sys_dataset_reg_')) return false;
    return sessionId === '' ? !locationId.startsWith('rl_') : locationId.startsWith(`rl_${sessionId}_`);
  }

  private isSessionScopedLockId(authUid: string, lockId: string, sessionId: string): boolean {
    const prefix = sessionId === '' ? `${authUid}__legacy__` : `${authUid}__${sessionId}__`;
    return lockId.startsWith(prefix) && lockId.length > prefix.length;
  }

  private advancesDatasetRegistry(
    authUid: string,
    preReg: Record<string, unknown> | undefined,
    postReg: Record<string, unknown> | undefined
  ): boolean {
    if (!postReg || postReg.userId !== authUid) return false;
    try {
      const parsedPost = parseAndValidateDatasetRegistryDoc(postReg, authUid);
      if (!preReg) {
        return (parsedPost.revision ?? 0) >= 1;
      }
      const preRev = Number(preReg.revision ?? 0);
      return parsedPost.revision === preRev + 1;
    } catch {
      return false;
    }
  }

  private isAuthorizedStagingSpool(
    authUid: string,
    spoolId: string,
    preReg: Record<string, unknown> | undefined
  ): boolean {
    if (!preReg || preReg.userId !== authUid) return false;
    const staging = typeof preReg.stagingSessionId === 'string' ? preReg.stagingSessionId : '';
    const active = typeof preReg.activeSessionId === 'string' ? preReg.activeSessionId : '';
    const prev = typeof preReg.previousSessionId === 'string' ? preReg.previousSessionId : '';
    const prevState = typeof preReg.previousState === 'string' ? preReg.previousState : 'none';
    if (!staging) return false;
    const stagedRegex = new RegExp(`^rs_${staging}_[0-9]{4,6}$`);
    if (!stagedRegex.test(spoolId)) return false;
    if (this.isSpoolInSession(spoolId, active)) return false;
    if (prevState === 'retained' && this.isSpoolInSession(spoolId, prev)) return false;
    return true;
  }

  private isAuthorizedCleanupSpool(
    authUid: string,
    spoolId: string,
    preReg: Record<string, unknown> | undefined
  ): boolean {
    if (!preReg || preReg.userId !== authUid) return false;
    if (preReg.previousState !== 'cleaning') return false;
    const active = typeof preReg.activeSessionId === 'string' ? preReg.activeSessionId : '';
    const prev = typeof preReg.previousSessionId === 'string' ? preReg.previousSessionId : '';
    return this.isSpoolInSession(spoolId, prev) && !this.isSpoolInSession(spoolId, active);
  }

  private isAuthorizedStagingLocation(
    authUid: string,
    locationId: string,
    preReg: Record<string, unknown> | undefined
  ): boolean {
    if (locationId.startsWith('sys_dataset_reg_')) return false;
    if (!preReg || preReg.userId !== authUid) return false;
    const staging = typeof preReg.stagingSessionId === 'string' ? preReg.stagingSessionId : '';
    const active = typeof preReg.activeSessionId === 'string' ? preReg.activeSessionId : '';
    const prev = typeof preReg.previousSessionId === 'string' ? preReg.previousSessionId : '';
    const prevState = typeof preReg.previousState === 'string' ? preReg.previousState : 'none';
    if (!staging) return false;
    const stagedRegex = new RegExp(`^rl_${staging}_[0-9]{4,6}$`);
    if (!stagedRegex.test(locationId)) return false;
    if (this.isLocationInSession(locationId, active)) return false;
    if (prevState === 'retained' && this.isLocationInSession(locationId, prev)) return false;
    return true;
  }

  private isAuthorizedCleanupLocation(
    authUid: string,
    locationId: string,
    preReg: Record<string, unknown> | undefined
  ): boolean {
    if (locationId.startsWith('sys_dataset_reg_')) return false;
    if (!preReg || preReg.userId !== authUid) return false;
    if (preReg.previousState !== 'cleaning') return false;
    const active = typeof preReg.activeSessionId === 'string' ? preReg.activeSessionId : '';
    const prev = typeof preReg.previousSessionId === 'string' ? preReg.previousSessionId : '';
    return this.isLocationInSession(locationId, prev) && !this.isLocationInSession(locationId, active);
  }

  private isAuthorizedStagingSpoolLock(
    authUid: string,
    lockId: string,
    data: Record<string, unknown>,
    preReg: Record<string, unknown> | undefined
  ): boolean {
    if (!preReg || preReg.userId !== authUid) return false;
    const staging = typeof preReg.stagingSessionId === 'string' ? preReg.stagingSessionId : '';
    if (!staging) return false;
    if (data.sessionId !== staging) return false;
    if (data.active !== true) return false;
    if (!this.isSessionScopedLockId(authUid, lockId, staging)) return false;
    return typeof data.spoolId === 'string' && this.isAuthorizedStagingSpool(authUid, data.spoolId, preReg);
  }

  private enforceGetRule(authUid: string, col: string, id: string, existing: Record<string, unknown> | undefined) {
    if (!authUid) throw new Error('PERMISSION_DENIED: unauthenticated');
    if (!id || id.length > 128 || !VALID_ID_REGEX.test(id)) {
      throw new Error(`PERMISSION_DENIED: invalid doc id "${id}"`);
    }
    if (col === DATASET_REGISTRY_COLLECTION || col === 'p3cSlotMaps' || col === 'spoolCounters') {
      if (id !== authUid) {
        throw new Error(`PERMISSION_DENIED: cross-user get on ${col}/${id} by ${authUid}`);
      }
      if (existing && existing.userId !== authUid) {
        throw new Error(`PERMISSION_DENIED: existing().userId mismatch on ${col}/${id}`);
      }
      return;
    }
    if (col === SPOOL_CODE_LOCKS_COLLECTION) {
      if (!id.startsWith(`${authUid}__`)) {
        throw new Error(`PERMISSION_DENIED: cross-user get on spoolCodeLocks/${id} by ${authUid}`);
      }
      if (existing && existing.userId !== authUid) {
        throw new Error(`PERMISSION_DENIED: existing().userId mismatch on spoolCodeLocks/${id}`);
      }
      return;
    }
    // spools & locations `allow get` require existing().userId == request.auth.uid
    if (!existing || existing.userId !== authUid) {
      throw new Error(`PERMISSION_DENIED: ${col}/${id} missing or userId mismatch for ${authUid}`);
    }
  }

  private enforceListRule(authUid: string, col: string, wheres: SimWhereClause[]) {
    if (!authUid) throw new Error('PERMISSION_DENIED: unauthenticated');
    if (col === DATASET_REGISTRY_COLLECTION) {
      throw new Error('PERMISSION_DENIED: list is forbidden on datasetRegistries');
    }
    if (col === SPOOL_CODE_LOCKS_COLLECTION) {
      throw new Error('PERMISSION_DENIED: list is forbidden on spoolCodeLocks');
    }
    const userFilter = wheres.find((w) => w.field === 'userId' && w.op === '==');
    if (!userFilter || userFilter.value !== authUid) {
      throw new Error(`PERMISSION_DENIED: list on ${col} requires where('userId', '==', auth.uid)`);
    }
  }

  private buildPostRegistryPreview(
    authUid: string,
    ops: Array<{ type: 'set' | 'update' | 'delete'; col: string; id: string; data?: Record<string, unknown> }>
  ): Record<string, unknown> | undefined {
    let reg = this.collections.get(DATASET_REGISTRY_COLLECTION)?.get(authUid);
    if (reg) reg = JSON.parse(JSON.stringify(reg));
    for (const op of ops) {
      if (op.col === DATASET_REGISTRY_COLLECTION && op.id === authUid) {
        if (op.type === 'delete') reg = undefined;
        else if (op.type === 'update') reg = { ...(reg || {}), ...(op.data || {}) };
        else reg = { ...(op.data || {}) };
      }
    }
    return reg;
  }

  private enforceWriteRule(
    authUid: string,
    op: { type: 'set' | 'update' | 'delete'; col: string; id: string; data?: Record<string, unknown> },
    existing: Record<string, unknown> | undefined,
    preReg: Record<string, unknown> | undefined,
    postReg: Record<string, unknown> | undefined,
    allOpsInCommit: Array<{
      type: 'set' | 'update' | 'delete';
      col: string;
      id: string;
      data?: Record<string, unknown>;
    }> = []
  ) {
    if (!authUid) throw new Error('PERMISSION_DENIED: unauthenticated');
    if (!op.id || op.id.length > 128 || !VALID_ID_REGEX.test(op.id)) {
      throw new Error(`PERMISSION_DENIED: invalid doc id "${op.id}"`);
    }

    const regAdvances = this.advancesDatasetRegistry(authUid, preReg, postReg);
    const postActiveSession = typeof postReg?.activeSessionId === 'string' ? postReg.activeSessionId : '';

    if (op.type === 'delete') {
      if (
        op.col === DATASET_REGISTRY_COLLECTION ||
        op.col === 'spoolCounters' ||
        op.col === SPOOL_CODE_LOCKS_COLLECTION
      ) {
        throw new Error(`PERMISSION_DENIED: delete forbidden on ${op.col}`);
      }
      if (!existing || existing.userId !== authUid) {
        throw new Error(`PERMISSION_DENIED: delete on ${op.col}/${op.id} denied for ${authUid}`);
      }
      if (op.col === 'locations' && op.id.startsWith('sys_dataset_reg_')) {
        throw new Error('PERMISSION_DENIED: legacy sys_dataset_reg_* location documents are write-protected');
      }
      if (op.col === 'spools') {
        const ok =
          (regAdvances && this.isSpoolInSession(op.id, postActiveSession)) ||
          this.isAuthorizedStagingSpool(authUid, op.id, preReg) ||
          this.isAuthorizedCleanupSpool(authUid, op.id, preReg);
        if (!ok) {
          throw new Error(
            `PERMISSION_DENIED: spool delete ${op.id} requires advancing datasetRegistry (active session) or authorised staging/cleaning state`
          );
        }
        return;
      }
      if (op.col === 'locations') {
        const ok =
          (regAdvances && this.isLocationInSession(op.id, postActiveSession)) ||
          this.isAuthorizedStagingLocation(authUid, op.id, preReg) ||
          this.isAuthorizedCleanupLocation(authUid, op.id, preReg);
        if (!ok) {
          throw new Error(
            `PERMISSION_DENIED: location delete ${op.id} requires advancing datasetRegistry (active session) or authorised staging/cleaning state`
          );
        }
        return;
      }
      if (op.col === 'p3cSlotMaps') {
        if (!regAdvances) {
          throw new Error('PERMISSION_DENIED: p3cSlotMaps delete requires advancing datasetRegistry');
        }
      }
      return;
    }

    const incoming =
      op.type === 'update'
        ? { ...(existing || {}), ...(op.data || {}) }
        : { ...(op.data || {}) };

    if (op.type === 'update' && !existing) {
      throw new Error(`NOT_FOUND: cannot update missing doc ${op.col}/${op.id}`);
    }

    if (op.col === DATASET_REGISTRY_COLLECTION) {
      if (op.id !== authUid || incoming.userId !== authUid) {
        throw new Error(`PERMISSION_DENIED: datasetRegistries write cross-user (${op.id} vs ${authUid})`);
      }
      const parsed = parseAndValidateDatasetRegistryDoc(incoming, authUid);
      if (existing) {
        if (existing.userId !== authUid) {
          throw new Error('PERMISSION_DENIED: existing datasetRegistry userId mismatch');
        }
        const existingRev = Number(existing.revision ?? 0);
        if (parsed.revision !== existingRev + 1) {
          throw new Error(
            `PERMISSION_DENIED: datasetRegistry revision must equal existing + 1 (expected ${existingRev + 1}, got ${parsed.revision})`
          );
        }
        if (incoming.createdAt !== existing.createdAt) {
          throw new Error('PERMISSION_DENIED: datasetRegistry createdAt must remain immutable');
        }
      } else if ((parsed.revision ?? 0) < 1) {
        throw new Error('PERMISSION_DENIED: datasetRegistry initial revision must be >= 1');
      }
      return;
    }

    if (op.col === SPOOL_CODE_LOCKS_COLLECTION) {
      const parsedLock = parseAndValidateSpoolCodeLockDoc(incoming, authUid);
      if (!this.isSessionScopedLockId(authUid, op.id, parsedLock.sessionId)) {
        throw new Error(`PERMISSION_DENIED: spoolCodeLocks/${op.id} does not match session "${parsedLock.sessionId}"`);
      }
      if (!existing) {
        const ok =
          (regAdvances &&
            parsedLock.sessionId === postActiveSession &&
            this.isSpoolInSession(parsedLock.spoolId, parsedLock.sessionId)) ||
          this.isAuthorizedStagingSpoolLock(authUid, op.id, incoming, preReg);
        if (!ok) {
          throw new Error(
            `PERMISSION_DENIED: spoolCodeLocks create ${op.id} requires advancing datasetRegistry or authorised staging`
          );
        }
      } else {
        if (existing.userId !== authUid) {
          throw new Error('PERMISSION_DENIED: existing spoolCodeLock userId mismatch');
        }
        if (
          incoming.sessionId !== existing.sessionId ||
          incoming.spoolCodeNormalized !== existing.spoolCodeNormalized ||
          incoming.spoolId !== existing.spoolId ||
          incoming.createdAt !== existing.createdAt
        ) {
          throw new Error('PERMISSION_DENIED: spoolCodeLock identity fields (spoolId/code/session/createdAt) are immutable');
        }
        if (!regAdvances || parsedLock.sessionId !== postActiveSession) {
          throw new Error('PERMISSION_DENIED: spoolCodeLocks update requires advancing datasetRegistry on active session');
        }
        const wasActive = existing.active === true;
        const willBeActive = incoming.active === true;
        const isNormalRetirement = wasActive && !willBeActive;
        const targetSpoolId = String(existing.spoolId || '');
        const spoolAbsentBefore = !this.collections.get('spools')?.has(targetSpoolId);
        const spoolRecreatedAfter = allOpsInCommit.some(
          (w) =>
            w.col === 'spools' &&
            w.id === targetSpoolId &&
            w.type === 'set' &&
            w.data?.userId === authUid
        );
        const isAuthorizedAtomicRecovery =
          !wasActive && willBeActive && spoolAbsentBefore && spoolRecreatedAfter;
        if (!isNormalRetirement && !isAuthorizedAtomicRecovery) {
          throw new Error(
            'PERMISSION_DENIED: spoolCodeLocks update requires active: true -> false retirement or atomic same-ID recovery of an absent spool'
          );
        }
      }
      return;
    }

    if (op.col === 'spools') {
      if (incoming.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: spool userId mismatch');
      }
      if (existing && existing.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: existing spool userId mismatch');
      }
      if (!existing) {
        const ok =
          (regAdvances && this.isSpoolInSession(op.id, postActiveSession)) ||
          this.isAuthorizedStagingSpool(authUid, op.id, preReg);
        if (!ok) {
          throw new Error(
            `PERMISSION_DENIED: spool create ${op.id} requires advancing datasetRegistry (active session) or authorised staging`
          );
        }
      } else {
        if (!regAdvances || !this.isSpoolInSession(op.id, postActiveSession)) {
          throw new Error(
            `PERMISSION_DENIED: spool update ${op.id} requires advancing datasetRegistry on active session`
          );
        }
      }
      return;
    }

    if (op.col === 'locations') {
      if (op.id.startsWith('sys_dataset_reg_')) {
        throw new Error('PERMISSION_DENIED: legacy sys_dataset_reg_* location documents are write-protected');
      }
      if (incoming.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: location userId mismatch');
      }
      if (existing && existing.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: existing location userId mismatch');
      }
      if (!existing) {
        const ok =
          (regAdvances && this.isLocationInSession(op.id, postActiveSession)) ||
          this.isAuthorizedStagingLocation(authUid, op.id, preReg);
        if (!ok) {
          throw new Error(
            `PERMISSION_DENIED: location create ${op.id} requires advancing datasetRegistry (active session) or authorised staging`
          );
        }
      } else {
        if (!regAdvances || !this.isLocationInSession(op.id, postActiveSession)) {
          throw new Error(
            `PERMISSION_DENIED: location update ${op.id} requires advancing datasetRegistry on active session`
          );
        }
      }
      return;
    }

    if (op.col === 'p3cSlotMaps') {
      if (op.id !== authUid || incoming.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: p3cSlotMaps uid mismatch');
      }
      if (!regAdvances) {
        throw new Error('PERMISSION_DENIED: p3cSlotMaps write requires advancing datasetRegistry');
      }
      return;
    }

    if (op.col === 'spoolCounters') {
      if (op.id !== authUid || incoming.userId !== authUid) {
        throw new Error('PERMISSION_DENIED: spoolCounters uid mismatch');
      }
      const nextNum = Number(incoming.highestSpoolNumber ?? 0);
      if (existing && nextNum < Number(existing.highestSpoolNumber ?? 0)) {
        throw new Error('PERMISSION_DENIED: spoolCounters highestSpoolNumber cannot decrease');
      }
      if (!regAdvances) {
        throw new Error('PERMISSION_DENIED: spoolCounters write requires advancing datasetRegistry');
      }
    }
  }

  public createSdkForUser(authUid: string): FirestoreSdkOps {
    const harness = this;

    const makeDocSnapshot = (
      col: string,
      id: string,
      data: Record<string, unknown> | undefined,
      meta?: { fromCache?: boolean; hasPendingWrites?: boolean }
    ): DocSnapshotLike => ({
      id,
      exists: () => data !== undefined,
      data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined),
      metadata: {
        fromCache: meta?.fromCache ?? false,
        hasPendingWrites: meta?.hasPendingWrites ?? false,
      },
    });

    return {
      collection(_db: Firestore, path: string): SimCollectionRef {
        return { kind: 'collection', collection: path };
      },
      doc(_db: Firestore, path: string, ...segments: string[]): SimDocRef {
        const parts = [path, ...segments].join('/').split('/').filter(Boolean);
        return { kind: 'doc', collection: parts[0], id: parts[1] };
      },
      where(fieldPath: string, opStr: string, value: unknown): SimWhereClause {
        return { kind: 'where', field: fieldPath, op: opStr, value };
      },
      query(q: unknown, ...constraints: unknown[]): SimQueryRef {
        const base = q as SimCollectionRef;
        return {
          kind: 'query',
          collection: base.collection,
          wheres: constraints as SimWhereClause[],
        };
      },
      serverTimestamp(): unknown {
        harness.timestampSeq += 1;
        return `ts_${harness.timestampSeq}`;
      },
      async getDocFromServer(refObj: unknown): Promise<DocSnapshotLike> {
        const ref = refObj as SimDocRef;
        const path = harness.docKey(ref.collection, ref.id);
        harness.getDocFromServerCalls.push(path);

        if (harness.failGetDocAlwaysPaths.has(path)) {
          throw new Error(`Simulated Firestore server unavailable for ${path}`);
        }
        if (harness.failNextGetDocPath.has(path)) {
          const msg = harness.failNextGetDocPath.get(path)!;
          harness.failNextGetDocPath.delete(path);
          throw new Error(msg);
        }

        const existing = harness.collections.get(ref.collection)?.get(ref.id);
        harness.enforceGetRule(authUid, ref.collection, ref.id, existing);

        const meta = harness.nextDocMetadata.get(path);
        if (meta) harness.nextDocMetadata.delete(path);

        return makeDocSnapshot(ref.collection, ref.id, existing, meta);
      },
      async getDocsFromServer(qObj: unknown): Promise<QuerySnapshotLike> {
        const q = qObj as SimQueryRef;
        harness.getDocsFromServerCalls.push(q.collection);
        harness.enforceListRule(authUid, q.collection, q.wheres);

        const meta = harness.nextQueryMetadata.get(q.collection);
        if (meta) harness.nextQueryMetadata.delete(q.collection);

        const map = harness.collections.get(q.collection) || new Map();
        const docs: Array<{ id: string; data: () => Record<string, unknown> }> = [];
        for (const [id, data] of map.entries()) {
          const matches = q.wheres.every((w) => w.op === '==' && data[w.field] === w.value);
          if (matches) {
            const cloned = JSON.parse(JSON.stringify(data));
            docs.push({ id, data: () => cloned });
          }
        }
        return {
          docs,
          metadata: {
            fromCache: meta?.fromCache ?? false,
            hasPendingWrites: meta?.hasPendingWrites ?? false,
          },
        };
      },
      writeBatch(_db: Firestore): WriteBatchLike {
        const queued: Array<{
          type: 'set' | 'update' | 'delete';
          col: string;
          id: string;
          data?: Record<string, unknown>;
        }> = [];
        return {
          set(refObj: unknown, data: Record<string, unknown>) {
            const ref = refObj as SimDocRef;
            queued.push({ type: 'set', col: ref.collection, id: ref.id, data });
          },
          update(refObj: unknown, data: Record<string, unknown>) {
            const ref = refObj as SimDocRef;
            queued.push({ type: 'update', col: ref.collection, id: ref.id, data });
          },
          delete(refObj: unknown) {
            const ref = refObj as SimDocRef;
            queued.push({ type: 'delete', col: ref.collection, id: ref.id });
          },
          async commit(): Promise<void> {
            if (queued.length > 500) {
              throw new Error(`Firestore batch limit exceeded (${queued.length} > 500)`);
            }
            harness.batchCommitCount += 1;
            if (
              harness.failOnBatchCommitNumber &&
              harness.batchCommitCount === harness.failOnBatchCommitNumber.batchNumber
            ) {
              const msg = harness.failOnBatchCommitNumber.message;
              harness.failOnBatchCommitNumber = null;
              throw new Error(msg);
            }
            const preReg = harness.collections.get(DATASET_REGISTRY_COLLECTION)?.get(authUid);
            const postReg = harness.buildPostRegistryPreview(authUid, queued);
            for (const op of queued) {
              const existing = harness.collections.get(op.col)?.get(op.id);
              harness.enforceWriteRule(authUid, op, existing, preReg, postReg, queued);
            }
            for (const op of queued) {
              const map = harness.collections.get(op.col)!;
              if (op.type === 'delete') {
                map.delete(op.id);
              } else if (op.type === 'update') {
                map.set(op.id, JSON.parse(JSON.stringify({ ...(map.get(op.id) || {}), ...(op.data || {}) })));
              } else {
                map.set(op.id, JSON.parse(JSON.stringify(op.data || {})));
              }
              harness.bumpVersion(op.col, op.id);
            }
          },
        };
      },
      async runTransaction<T>(
        _db: Firestore,
        updateFunction: (tx: TransactionLike) => Promise<T>
      ): Promise<T> {
        await harness.onBeforeRunTransaction?.({ authUid });

        const MAX_ATTEMPTS = 5;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          harness.transactionAttempts += 1;
          if (attempt > 1) harness.transactionRetries += 1;

          const readSet = new Map<string, number>();
          const writes: Array<{
            type: 'set' | 'update' | 'delete';
            col: string;
            id: string;
            data?: Record<string, unknown>;
          }> = [];

          const tx: TransactionLike = {
            async get(refObj: unknown): Promise<DocSnapshotLike> {
              const ref = refObj as SimDocRef;
              const key = harness.docKey(ref.collection, ref.id);
              const existing = harness.collections.get(ref.collection)?.get(ref.id);
              harness.enforceGetRule(authUid, ref.collection, ref.id, existing);
              if (!readSet.has(key)) {
                readSet.set(key, harness.getVersion(ref.collection, ref.id));
              }
              const snap = makeDocSnapshot(ref.collection, ref.id, existing);
              await harness.onAfterTxRead?.({
                attempt,
                path: key,
                exists: snap.exists(),
                authUid,
              });
              return snap;
            },
            set(refObj: unknown, data: Record<string, unknown>) {
              const ref = refObj as SimDocRef;
              writes.push({ type: 'set', col: ref.collection, id: ref.id, data });
            },
            update(refObj: unknown, data: Record<string, unknown>) {
              const ref = refObj as SimDocRef;
              writes.push({ type: 'update', col: ref.collection, id: ref.id, data });
            },
            delete(refObj: unknown) {
              const ref = refObj as SimDocRef;
              writes.push({ type: 'delete', col: ref.collection, id: ref.id });
            },
          };

          const result = await updateFunction(tx);

          // Serializable optimistic concurrency check across EVERY read doc (including missing docs!)
          let conflicted = false;
          for (const [key, versionAtRead] of readSet.entries()) {
            const [col, id] = key.split('/');
            if (harness.getVersion(col, id) !== versionAtRead) {
              conflicted = true;
              break;
            }
          }
          if (conflicted) {
            continue;
          }

          if (writes.length > 0) {
            if (harness.failNextTransactionCommitMessage) {
              const msg = harness.failNextTransactionCommitMessage;
              harness.failNextTransactionCommitMessage = null;
              throw new Error(msg);
            }
            const preReg = harness.collections.get(DATASET_REGISTRY_COLLECTION)?.get(authUid);
            const postReg = harness.buildPostRegistryPreview(authUid, writes);
            for (const op of writes) {
              const existing = harness.collections.get(op.col)?.get(op.id);
              harness.enforceWriteRule(authUid, op, existing, preReg, postReg, writes);
            }
            for (const op of writes) {
              const map = harness.collections.get(op.col)!;
              if (op.type === 'delete') {
                map.delete(op.id);
              } else if (op.type === 'update') {
                map.set(op.id, JSON.parse(JSON.stringify({ ...(map.get(op.id) || {}), ...(op.data || {}) })));
              } else {
                map.set(op.id, JSON.parse(JSON.stringify(op.data || {})));
              }
              harness.bumpVersion(op.col, op.id);
            }
          }

          return result;
        }

        throw new Error('ABORTED: Firestore transaction exceeded maximum retry attempts due to contention.');
      },
    };
  }
}

test('Audit v6 #1 (Production Adapter): simultaneous first writes on uninitialised registry serialize cleanly (rev 1 -> 2) with zero overwrites', async () => {
  const uid = 'audit6_race_user';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;

  // Interleave two concurrent clients right after both execute tx.get(datasetRegistries/{uid})
  // and both observe `!exists()`.
  let releaseBarrier!: () => void;
  let arrivedCount = 0;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });

  harness.onAfterTxRead = async ({ attempt, path }) => {
    if (attempt === 1 && path === `${DATASET_REGISTRY_COLLECTION}/${uid}`) {
      arrivedCount += 1;
      if (arrivedCount === 2) {
        releaseBarrier();
      }
      await barrier;
    }
  };

  const ts = sdk.serverTimestamp();
  const [resA, resB] = await Promise.all([
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'spool_race_a',
          data: { ...createSampleSpool(1, { userId: uid }), createdAt: ts, updatedAt: ts },
        },
      ],
    }),
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'spool_race_b',
          data: { ...createSampleSpool(2, { userId: uid }), createdAt: ts, updatedAt: ts },
        },
      ],
    }),
  ]);

  const revisions = [resA.newRevision, resB.newRevision].sort((a, b) => a - b);
  assert.deepEqual(revisions, [1, 2], 'Simultaneous first writes must serialize cleanly to revisions 1 and 2');
  assert.ok(harness.transactionRetries >= 1, 'Second racing client must retry via serializable transaction');

  // Verify BOTH spool mutations and dedicated registry state
  assert.ok(harness.getRawDoc('spools', 'spool_race_a'), 'First client spool must persist');
  assert.ok(harness.getRawDoc('spools', 'spool_race_b'), 'Second client spool must persist');
  const regDoc = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid);
  assert.ok(regDoc, 'Dedicated datasetRegistry doc must exist');
  assert.equal(regDoc.revision, 2);
  assert.equal(regDoc.activeSessionId, '');
  assert.equal(regDoc.previousState, 'none');
});

test('Audit v6 #2 (Production Adapter): concurrent 750g -> 317g edit between Phase 1 and Phase 2 activation is caught transactionally even when registry did not initially exist', async () => {
  const uid = 'audit6_750_317_user';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;
  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  // Seed existing live account with NO dataset registry document yet (expectedRevision === 0)
  const origSpool = createSampleSpool(1, { id: 'spool_0001', userId: uid, remainingWeightG: 750 });
  harness.seedRawDoc('spools', 'spool_0001', { ...origSpool, userId: uid });
  createSampleLocations('orig').forEach((l) => harness.seedRawDoc('locations', l.id, { ...l, userId: uid }));
  harness.seedRawDoc('p3cSlotMaps', uid, {
    userId: uid,
    slotT1: 'spool_0001', slotT2: '', slotT3: '', slotT4: '', slotT5: '',
    slotT6: '', slotT7: '', slotT8: '', slotT9: '',
    nozzleT1: '0.4mm Hardened', nozzleT2: '0.4mm Hardened', nozzleT3: '0.4mm Hardened',
    nozzleT4: '0.4mm Hardened', nozzleT5: '0.4mm Hardened', nozzleT6: '0.4mm Hardened',
    nozzleT7: '0.4mm Hardened', nozzleT8: '0.4mm (2.85mm)', nozzleT9: '0.4mm Hardened',
    unitStatus: 'Ready',
    updatedAt: 'ts_init',
  });
  harness.seedRawDoc('spoolCounters', uid, {
    userId: uid,
    highestSpoolNumber: 40,
    archiveSheetId: '',
    archiveSheetName: '',
    archiveSheetTab: '',
    updatedAt: 'ts_init',
  });

  const incomingBackup = exportCompleteBackup({
    spools: [createSampleSpool(9, { id: 'incoming_9', userId: uid, remainingWeightG: 900 })],
    locations: createSampleLocations('inc'),
    p3cSlotMap: createSampleSlotMap('incoming_9', null),
    spoolCounter: { highestSpoolNumber: 40, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Inject the exact Audit v6 race: Phase 1 verifies 750g & no registry, then RIGHT before
  // Phase 2 `runTransaction` opens, Workstation B changes 750g -> 317g via commitCloudMutationWithRevision!
  let injectedConcurrentEdit = false;
  harness.onBeforeRunTransaction = async () => {
    if (!injectedConcurrentEdit) {
      injectedConcurrentEdit = true;
      await commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        ops: [
          {
            type: 'update',
            collection: 'spools',
            id: 'spool_0001',
            data: { remainingWeightG: 317, updatedAt: sdk.serverTimestamp() },
          },
        ],
      });
    }
  };

  const res = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: incomingBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 40, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  assert.equal(injectedConcurrentEdit, true, 'Concurrent 750g -> 317g edit must have fired right before Phase 2 transaction');
  assert.equal(res.success, false, 'Activation MUST be rejected when concurrent edit creates initial registry');
  assert.equal(res.status, 'aborted_concurrent_edit');
  assert.equal(res.requiresFreshPreviewAndCheckpoint, true);
  assert.equal(res.rollbackVerified, true);

  // Verify live 317g weight preserved, registry stays on original activeSessionId ('') at revision 1,
  // and ZERO staged spools remain!
  const spoolsAfter = await backend.listUserSpools(uid);
  assert.equal(spoolsAfter.length, 1);
  assert.equal(spoolsAfter[0].remainingWeightG, 317);
  const regAfter = await backend.getDatasetRegistry(uid);
  assert.equal(regAfter?.activeSessionId, '');
  assert.equal(regAfter?.revision, 1);
});

test('Audit v6 #3 (Production Adapter): ordinary mutations preserve activeSessionId, previous dataset pointers, status, and createdAt across transaction retries', async () => {
  const uid = 'audit6_retry_preserve';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;

  harness.seedRawDoc(DATASET_REGISTRY_COLLECTION, uid, {
    userId: uid,
    activeSessionId: 's_prod_active',
    previousSessionId: 's_prev_3',
    previousState: 'retained',
    previousSpoolCount: 12,
    previousLocationCount: 4,
    stagingSessionId: '',
    activatedAt: '2026-12-01T12:00:00Z',
    status: 'active',
    revision: 4,
    createdAt: 'ts_original_created',
    updatedAt: 'ts_rev_4',
  });
  harness.seedRawDoc('spools', 'rs_s_prod_active_0001', {
    ...createSampleSpool(1, { id: 'rs_s_prod_active_0001', userId: uid, remainingWeightG: 800 }),
    userId: uid,
  });

  // Force two concurrent ordinary edits to collide on revision 4 and retry cleanly
  let release!: () => void;
  let count = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  harness.onAfterTxRead = async ({ attempt, path }) => {
    if (attempt === 1 && path === `${DATASET_REGISTRY_COLLECTION}/${uid}`) {
      count += 1;
      if (count === 2) release();
      await gate;
    }
  };

  const [r1, r2] = await Promise.all([
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'update',
          collection: 'spools',
          id: 'rs_s_prod_active_0001',
          data: { remainingWeightG: 620, updatedAt: sdk.serverTimestamp() },
        },
      ],
    }),
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'rs_s_prod_active_n_0002',
          data: {
            ...createSampleSpool(2, { id: 'rs_s_prod_active_n_0002', userId: uid, remainingWeightG: 950 }),
            userId: uid,
            createdAt: sdk.serverTimestamp(),
            updatedAt: sdk.serverTimestamp(),
          },
        },
      ],
    }),
  ]);

  assert.deepEqual([r1.newRevision, r2.newRevision].sort((a, b) => a - b), [5, 6]);
  assert.ok(harness.transactionRetries >= 1);

  const finalReg = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)!;
  assert.equal(finalReg.revision, 6);
  assert.equal(finalReg.activeSessionId, 's_prod_active');
  assert.equal(finalReg.previousSessionId, 's_prev_3');
  assert.equal(finalReg.previousState, 'retained');
  assert.equal(finalReg.previousSpoolCount, 12);
  assert.equal(finalReg.previousLocationCount, 4);
  assert.equal(finalReg.activatedAt, '2026-12-01T12:00:00Z');
  assert.equal(finalReg.status, 'active');
  assert.equal(finalReg.createdAt, 'ts_original_created', 'createdAt must remain immutable across updates and retries');
});

test('Audit v6 #4 (Production Adapter): non-destructive legacy location-registry migration preserves active session and revision without deleting legacy doc, and leaves inventory intact on migration failure', async () => {
  const uid = 'audit6_legacy_mig';
  const legacyDocId = getDatasetRegistryDocId(uid);

  // Part A: Valid legacy location-based registry at revision 7 with activeSessionId 's_legacy_7'
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;
  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });

  const legacySubtitle = formatDatasetRegistrySubtitle({
    activeSessionId: 's_legacy_7',
    previousSessionId: 's_older_6',
    previousState: 'cleaned',
    previousSpoolCount: 5, // Historical v4/v5 non-zero cleaned count should normalise to 0 safely
    previousLocationCount: 2,
    activatedAt: '2026-11-20T09:30:00',
    status: 'active',
    revision: 7,
  });
  harness.seedRawDoc('locations', legacyDocId, {
    userId: uid,
    name: SYSTEM_DATASET_REGISTRY_NAME,
    category: 'hardware',
    subtitle: legacySubtitle,
    slotCount: 0,
    createdAt: 'ts_legacy',
    updatedAt: 'ts_legacy',
  });
  harness.seedRawDoc('spools', 'rs_s_legacy_7_0001', {
    ...createSampleSpool(1, { id: 'rs_s_legacy_7_0001', userId: uid, remainingWeightG: 500 }),
    userId: uid,
  });

  // Read before migration -> reads validated legacy state without creating or deleting anything
  const readBefore = await backend.getDatasetRegistry(uid);
  assert.ok(readBefore);
  assert.equal(readBefore.activeSessionId, 's_legacy_7');
  assert.equal(readBefore.previousSessionId, 's_older_6');
  assert.equal(readBefore.previousState, 'cleaned');
  assert.equal(readBefore.previousSpoolCount, 0);
  assert.equal(readBefore.previousLocationCount, 0);
  assert.equal(readBefore.revision, 7);
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid), undefined);

  // First mutation migrates non-destructively to dedicated datasetRegistries/{uid} at revision 8!
  const migRes = await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    ops: [
      {
        type: 'update',
        collection: 'spools',
        id: 'rs_s_legacy_7_0001',
        data: { remainingWeightG: 455, updatedAt: sdk.serverTimestamp() },
      },
    ],
  });
  assert.equal(migRes.newRevision, 8, 'Migration must advance existing revision 7 -> 8 (never reset to 0 or 1)');

  const dedicatedDoc = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)!;
  assert.ok(dedicatedDoc);
  assert.equal(dedicatedDoc.activeSessionId, 's_legacy_7');
  assert.equal(dedicatedDoc.previousSessionId, 's_older_6');
  assert.equal(dedicatedDoc.previousState, 'cleaned');
  assert.equal(dedicatedDoc.previousSpoolCount, 0);
  assert.equal(dedicatedDoc.previousLocationCount, 0);
  assert.equal(dedicatedDoc.revision, 8);

  // Legacy location doc MUST NOT be deleted during development/migration!
  assert.ok(
    harness.getRawDoc('locations', legacyDocId),
    'Legacy location-based registry document must NOT be deleted'
  );

  // Subsequent mutation advances 8 -> 9 cleanly
  const nextRes = await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    ops: [
      {
        type: 'update',
        collection: 'spools',
        id: 'rs_s_legacy_7_0001',
        data: { remainingWeightG: 420, updatedAt: sdk.serverTimestamp() },
      },
    ],
  });
  assert.equal(nextRes.newRevision, 9);
  assert.equal(harness.getRawDoc('spools', 'rs_s_legacy_7_0001')?.remainingWeightG, 420);

  // Part B: Corrupted legacy registry OR failed migration commit MUST leave existing inventory 100% untouched
  const corruptHarness = new SimulatedFirestoreSdkHarness();
  const corruptSdk = corruptHarness.createSdkForUser(uid);
  corruptHarness.seedRawDoc('locations', legacyDocId, {
    userId: uid,
    name: SYSTEM_DATASET_REGISTRY_NAME,
    category: 'hardware',
    subtitle: JSON.stringify({ a: 's_same', p: 's_same', ps: 'r', pc: 2, pl: 1, r: 5, t: '2026-12-01', s: 'active' }),
    slotCount: 0,
    createdAt: 'ts_c',
    updatedAt: 'ts_c',
  });
  corruptHarness.seedRawDoc('spools', 'rs_s_same_0001', {
    ...createSampleSpool(1, { id: 'rs_s_same_0001', userId: uid, remainingWeightG: 777 }),
    userId: uid,
  });
  const snapBeforeCorrupt = corruptHarness.snapshotAll();
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk: corruptSdk,
        ops: [
          {
            type: 'update',
            collection: 'spools',
            id: 'rs_s_same_0001',
            data: { remainingWeightG: 111, updatedAt: corruptSdk.serverTimestamp() },
          },
        ],
      }),
    /Contradictory legacy dataset registry/i
  );
  assert.equal(
    corruptHarness.snapshotAll(),
    snapBeforeCorrupt,
    'Existing inventory must remain 100% intact when legacy migration validation fails'
  );

  // Part C: Transient commit failure during valid legacy migration leaves inventory untouched
  const failHarness = new SimulatedFirestoreSdkHarness();
  const failSdk = failHarness.createSdkForUser(uid);
  failHarness.seedRawDoc('locations', legacyDocId, {
    userId: uid,
    name: SYSTEM_DATASET_REGISTRY_NAME,
    category: 'hardware',
    subtitle: legacySubtitle,
    slotCount: 0,
    createdAt: 'ts_legacy',
    updatedAt: 'ts_legacy',
  });
  failHarness.seedRawDoc('spools', 'rs_s_legacy_7_0001', {
    ...createSampleSpool(1, { id: 'rs_s_legacy_7_0001', userId: uid, remainingWeightG: 650 }),
    userId: uid,
  });
  const snapBeforeFail = failHarness.snapshotAll();
  failHarness.failNextTransactionCommitMessage = 'Simulated network drop during registry migration';
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk: failSdk,
        ops: [
          {
            type: 'update',
            collection: 'spools',
            id: 'rs_s_legacy_7_0001',
            data: { remainingWeightG: 300, updatedAt: failSdk.serverTimestamp() },
          },
        ],
      }),
    /Simulated network drop during registry migration/i
  );
  assert.equal(
    failHarness.snapshotAll(),
    snapBeforeFail,
    'Failed registry migration commit must leave existing inventory 100% intact'
  );
});

test('Audit v6 #5 (Production Adapter): authoritative server reads reject cached empty reads, pending writes, malformed/contradictory registries, and server unavailability without deleting active data', async () => {
  const uid = 'audit6_server_reads';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;
  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });

  // 1. Cached empty response (`fromCache: true`) MUST throw AuthoritativeServerReadError & return ok: false
  harness.nextDocMetadata.set(`${DATASET_REGISTRY_COLLECTION}/${uid}`, { fromCache: true });
  await assert.rejects(
    () => backend.getDatasetRegistry(uid),
    (err: unknown) => err instanceof AuthoritativeServerReadError && err.code === 'from_cache'
  );
  harness.nextDocMetadata.set(`${DATASET_REGISTRY_COLLECTION}/${uid}`, { fromCache: true });
  const cachedAuthRead = await readAuthoritativeDatasetRegistry(backend, uid);
  assert.equal(cachedAuthRead.ok, false, 'Cached empty read must NEVER be coerced to { ok: true, exists: false }');

  // 2. Pending writes (`hasPendingWrites: true`) MUST be rejected
  harness.nextDocMetadata.set(`${DATASET_REGISTRY_COLLECTION}/${uid}`, { hasPendingWrites: true });
  const pendingAuthRead = await readAuthoritativeDatasetRegistry(backend, uid);
  assert.equal(pendingAuthRead.ok, false);
  if (!pendingAuthRead.ok) {
    assert.match(pendingAuthRead.error, /pending writes/i);
  }

  // 3. Cached query response on spools MUST be rejected
  harness.nextQueryMetadata.set('spools', { fromCache: true });
  await assert.rejects(
    () => backend.listUserSpools(uid),
    (err: unknown) => err instanceof AuthoritativeServerReadError && err.code === 'from_cache'
  );

  // 4. Malformed / contradictory registry documents MUST be rejected (never coerced to null)
  const invalidPayloads: Array<{ name: string; doc: Record<string, unknown> }> = [
    {
      name: 'none_with_nonzero_counts',
      doc: {
        userId: uid, activeSessionId: 's1', previousSessionId: '', previousState: 'none',
        previousSpoolCount: 3, previousLocationCount: 0, stagingSessionId: '', activatedAt: '2026-12-01',
        status: 'active', revision: 2, createdAt: 't1', updatedAt: 't2',
      },
    },
    {
      name: 'retained_with_zero_counts',
      doc: {
        userId: uid, activeSessionId: 's1', previousSessionId: '', previousState: 'retained',
        previousSpoolCount: 0, previousLocationCount: 0, stagingSessionId: '', activatedAt: '2026-12-01',
        status: 'active', revision: 2, createdAt: 't1', updatedAt: 't2',
      },
    },
    {
      name: 'active_equals_previous',
      doc: {
        userId: uid, activeSessionId: 's_dup', previousSessionId: 's_dup', previousState: 'retained',
        previousSpoolCount: 4, previousLocationCount: 1, stagingSessionId: '', activatedAt: '2026-12-01',
        status: 'active', revision: 2, createdAt: 't1', updatedAt: 't2',
      },
    },
    {
      name: 'zero_revision',
      doc: {
        userId: uid, activeSessionId: '', previousSessionId: '', previousState: 'none',
        previousSpoolCount: 0, previousLocationCount: 0, stagingSessionId: '', activatedAt: '2026-12-01',
        status: 'active', revision: 0, createdAt: 't1', updatedAt: 't2',
      },
    },
    {
      name: 'unexpected_extra_field',
      doc: {
        userId: uid, activeSessionId: '', previousSessionId: '', previousState: 'none',
        previousSpoolCount: 0, previousLocationCount: 0, stagingSessionId: '', activatedAt: '2026-12-01',
        status: 'active', revision: 1, createdAt: 't1', updatedAt: 't2', extraBogus: true,
      },
    },
    {
      name: 'staging_equals_active',
      doc: {
        userId: uid, activeSessionId: 's_same', previousSessionId: '', previousState: 'none',
        previousSpoolCount: 0, previousLocationCount: 0, stagingSessionId: 's_same', activatedAt: '2026-12-01',
        status: 'active', revision: 2, createdAt: 't1', updatedAt: 't2',
      },
    },
  ];

  for (const tc of invalidPayloads) {
    harness.seedRawDoc(DATASET_REGISTRY_COLLECTION, uid, tc.doc);
    const r = await readAuthoritativeDatasetRegistry(backend, uid);
    assert.equal(r.ok, false, `Invalid registry (${tc.name}) must be rejected as { ok: false }`);
  }

  // 5. Server unavailable right after activation commits -> enters activation_status_unknown with ZERO deletes!
  const outageHarness = new SimulatedFirestoreSdkHarness();
  const outageSdk = outageHarness.createSdkForUser(uid);
  const outageBackend = createFirebaseFirestoreBackend(dummyDb, { sdk: outageSdk, backendKind: 'isolated_test' });
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  outageHarness.seedRawDoc('spools', 'spool_orig_1', {
    ...createSampleSpool(1, { id: 'spool_orig_1', userId: uid, remainingWeightG: 500 }),
    userId: uid,
  });
  createSampleLocations('orig').forEach((l) =>
    outageHarness.seedRawDoc('locations', l.id, { ...l, userId: uid })
  );
  outageHarness.seedRawDoc('spoolCounters', uid, {
    userId: uid, highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '', updatedAt: 't0',
  });

  const backup = exportCompleteBackup({
    spools: [createSampleSpool(2, { id: 'inc_2', userId: uid, remainingWeightG: 900 })],
    locations: createSampleLocations('inc'),
    p3cSlotMap: createSampleSlotMap('inc_2', null),
    spoolCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Tx #1 is `begin_staging`; Tx #2 is `atomic_activation` -> inject prolonged outage right as activation runs!
  let outageTxCount = 0;
  outageHarness.onBeforeRunTransaction = () => {
    outageTxCount += 1;
    if (outageTxCount === 2) {
      outageHarness.failGetDocAlwaysPaths.add(`${DATASET_REGISTRY_COLLECTION}/${uid}`);
    }
  };

  const outageRes = await executeCloudRestoration({
    backend: outageBackend,
    userId: uid,
    emailVerified: true,
    backup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  assert.equal(outageRes.status, 'activation_status_unknown');
  assert.equal(outageRes.activationStatusUnknown, true);
  assert.ok(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), 'Recovery journal must be preserved');

  // Clear outage and confirm BOTH the newly activated spool AND previous dataset were preserved!
  outageHarness.failGetDocAlwaysPaths.clear();
  const regAfterOutage = await outageBackend.getDatasetRegistry(uid);
  assert.equal(regAfterOutage?.activeSessionId, outageRes.sessionId);
  const spoolsAfterOutage = await outageBackend.listUserSpools(uid);
  const activeAfterOutage = filterActiveCloudSpools(spoolsAfterOutage, regAfterOutage?.activeSessionId);
  assert.equal(activeAfterOutage.length, 1, 'Newly activated spool must NOT have been deleted');
  assert.ok(spoolsAfterOutage.some((s) => s.id === 'spool_orig_1'), 'Previous dataset must remain preserved');
});

test('Audit v6 #6 (Production Adapter): strict user-account isolation and full 1,200-spool end-to-end restoration + cleanup + checkpoint revert via actual production adapter', async () => {
  const userA = 'audit6_user_alpha';
  const userB = 'audit6_user_beta';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdkA = harness.createSdkForUser(userA);
  const sdkB = harness.createSdkForUser(userB);
  const dummyDb = {} as Firestore;

  const backendA = createFirebaseFirestoreBackend(dummyDb, { sdk: sdkA, backendKind: 'isolated_test' });
  const backendB = createFirebaseFirestoreBackend(dummyDb, { sdk: sdkB, backendKind: 'isolated_test' });

  // User A writes initial spool + registry
  await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: userA,
    sdk: sdkA,
    ops: [
      {
        type: 'set',
        collection: 'spools',
        id: 'spool_a_0001',
        data: {
          ...createSampleSpool(1, { id: 'spool_a_0001', userId: userA, remainingWeightG: 700 }),
          userId: userA,
          createdAt: sdkA.serverTimestamp(),
          updatedAt: sdkA.serverTimestamp(),
        },
      },
    ],
  });

  // User B CANNOT read or mutate User A's datasetRegistry
  await assert.rejects(() => backendB.getDatasetRegistry(userA), /PERMISSION_DENIED/i);
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: userA,
        sdk: sdkB,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_evil',
            data: {
              ...createSampleSpool(2, { userId: userA }),
              userId: userA,
              createdAt: sdkB.serverTimestamp(),
              updatedAt: sdkB.serverTimestamp(),
            },
          },
        ],
      }),
    /PERMISSION_DENIED/i
  );

  // Delete on datasetRegistries is forbidden by firestore.rules
  await assert.rejects(
    () =>
      backendA.commitBatch([{ type: 'delete', collection: DATASET_REGISTRY_COLLECTION, id: userA }]),
    /PERMISSION_DENIED/i
  );

  // List on datasetRegistries is forbidden by firestore.rules
  await assert.rejects(
    () =>
      sdkA.getDocsFromServer(
        sdkA.query(sdkA.collection(dummyDb, DATASET_REGISTRY_COLLECTION), sdkA.where('userId', '==', userA))
      ),
    /PERMISSION_DENIED/i
  );

  // Full 1,200-spool restoration + post-cleanup checkpoint revert via REAL production adapter!
  createSampleLocations('orig_a').forEach((l) =>
    harness.seedRawDoc('locations', l.id, { ...l, userId: userA })
  );
  harness.seedRawDoc('spoolCounters', userA, {
    userId: userA, highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '', updatedAt: 't0',
  });

  const spools1200: SpoolRecord[] = [];
  for (let i = 1; i <= 1200; i++) {
    spools1200.push(createSampleSpool(i, { id: `inc1200_${i}`, userId: userA, remainingWeightG: 600 }));
  }
  const backup1200 = exportCompleteBackup({
    spools: spools1200,
    locations: createSampleLocations('new_a'),
    p3cSlotMap: createSampleSlotMap('inc1200_1', 'inc1200_2'),
    spoolCounter: { highestSpoolNumber: 1200, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();
  const restoreRes = await executeCloudRestoration({
    backend: backendA,
    userId: userA,
    emailVerified: true,
    backup: backup1200,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 1500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });

  assert.equal(restoreRes.success, true);
  assert.equal(restoreRes.status, 'completed');
  assert.equal(restoreRes.spoolCount, 1200);
  assert.equal(restoreRes.highestSpoolNumber, 1500);

  // Monotonic audit trail:
  // rev 1 (initial write) -> rev 2 (begin_staging) -> rev 3 (atomic_activation)
  // -> rev 4 (begin_cleanup_superseded) -> rev 5 (mark_previous_cleaned)
  const regAfterRestore = await backendA.getDatasetRegistry(userA);
  assert.ok(regAfterRestore);
  assert.equal(regAfterRestore.activeSessionId, restoreRes.sessionId);
  assert.equal(regAfterRestore.stagingSessionId, '');
  assert.equal(regAfterRestore.previousState, 'cleaned');
  assert.equal(regAfterRestore.previousSpoolCount, 0);
  assert.equal(regAfterRestore.previousLocationCount, 0);
  assert.equal(regAfterRestore.revision, 5);

  // Revert after cleanup using verified safety checkpoint -> rev 6 (revert_begin_staging) -> rev 7 (revert_activate_checkpoint)
  const revRes = await revertCloudDatasetToPrevious(backendA, userA, {
    safetyCheckpointId: restoreRes.safetyCheckpointId,
    safetyHash: restoreRes.safetyHash,
    safetyStore,
  });
  assert.equal(revRes.reverted, true);
  assert.equal(revRes.restoredFromCheckpoint, true);
  assert.equal(revRes.restoredSpoolCount, 1);
  assert.equal(revRes.highestSpoolNumber, 1500);

  const regAfterRevert = await backendA.getDatasetRegistry(userA);
  assert.equal(regAfterRevert?.revision, 7);
  assert.equal(regAfterRevert?.stagingSessionId, '');
  assert.equal(regAfterRevert?.status, 'reverted');
  assert.equal(regAfterRevert?.previousState, 'retained');
  assert.equal(regAfterRevert?.previousSpoolCount, 1200);
});

// ---------------------------------------------------------------------------
// PART E: Independent Audit v8 Permanent Regression Tests
// Covers:
// 1A. Transactional spool-code uniqueness & physical code non-reuse across
//     concurrent creation, deletion/rename, batch imports, local & cloud restores
// 1B. Idempotent initial seeding across concurrent workstations (identical & differing starters)
// 2.  Stale mutation target rejection after concurrent dataset activation (retry safety)
// 3.  Server-enforced getAfter() revision coupling & strict staging/cleanup/lock/legacy rules
// ---------------------------------------------------------------------------

test('Audit v8 #1A (Exact Repro): simultaneous creation of identical SPL-0001 under different doc IDs admits ONLY ONE, enforces retired-code non-reuse, and blocks duplicates in imports and restorations', async () => {
  const uid = 'audit8_dup_code_user';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;

  // Synchronise BOTH clients right after tx.get(datasetRegistries/{uid}) on attempt 1
  // so both observe an empty uninitialised inventory and race to create SPL-0001 under distinct doc IDs!
  let releaseBarrier!: () => void;
  let arrivedCount = 0;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });

  harness.onAfterTxRead = async ({ attempt, path }) => {
    if (attempt === 1 && path === `${DATASET_REGISTRY_COLLECTION}/${uid}`) {
      arrivedCount += 1;
      if (arrivedCount === 2) releaseBarrier();
      await barrier;
    }
  };

  const tsA = sdk.serverTimestamp();
  const tsB = sdk.serverTimestamp();
  const outcomes = await Promise.allSettled([
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'spool_race_a',
          data: {
            ...createSampleSpool(1, { id: 'spool_race_a', userId: uid, spoolCode: 'SPL-0001', brand: 'WorkstationA' }),
            userId: uid,
            createdAt: tsA,
            updatedAt: tsA,
          },
        },
      ],
    }),
    commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'spool_race_b',
          data: {
            ...createSampleSpool(1, { id: 'spool_race_b', userId: uid, spoolCode: '  spl-0001 ', brand: 'WorkstationB' }),
            userId: uid,
            createdAt: tsB,
            updatedAt: tsB,
          },
        },
      ],
    }),
  ]);

  const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
  const rejected = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];

  assert.equal(fulfilled.length, 1, 'Exactly ONE concurrent client may claim SPL-0001');
  assert.equal(rejected.length, 1, 'Second racing client MUST fail with DuplicateSpoolCodeError');
  assert.ok(rejected[0].reason instanceof DuplicateSpoolCodeError);
  assert.equal((rejected[0].reason as DuplicateSpoolCodeError).spoolCode, 'SPL-0001');

  // Verify ONLY ONE SPL-0001 exists in Firestore, revision === 1, and spoolCodeLock is bound to the winner
  const allSpools = Array.from(harness.collections.get('spools')!.entries());
  assert.equal(allSpools.length, 1);
  const [winnerDocId] = allSpools[0];
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);

  const lockId = makeSpoolCodeLockId(uid, '', normalizeSpoolCodeKey('SPL-0001'));
  const lockDoc = harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId);
  assert.ok(lockDoc, 'Active spoolCodeLock must exist for SPL-0001');
  assert.equal(lockDoc.spoolId, winnerDocId);
  assert.equal(lockDoc.active, true);

  // Stop interleaving hook for subsequent checks
  harness.onAfterTxRead = undefined;

  // Deleting the winning spool MUST retire its physical spool-code lock (`active: false`)
  // so a new spool document CANNOT accidentally reuse physical identifier SPL-0001!
  const delRes = await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    ops: [{ type: 'delete', collection: 'spools', id: winnerDocId }],
  });
  assert.equal(delRes.newRevision, 2);
  const retiredLock = harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId);
  assert.equal(retiredLock?.active, false, 'Deleted spool lock must be retired (active: false), never deleted');
  assert.equal(retiredLock?.spoolId, winnerDocId);

  const snapBeforeReuse = harness.snapshotAll();
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_reuse_attempt',
            data: {
              ...createSampleSpool(1, { id: 'spool_reuse_attempt', userId: uid, spoolCode: 'SPL-0001' }),
              userId: uid,
              createdAt: sdk.serverTimestamp(),
              updatedAt: sdk.serverTimestamp(),
            },
          },
        ],
      }),
    (err: unknown) => err instanceof DuplicateSpoolCodeError && /retired spool/i.test(err.message)
  );
  assert.equal(harness.snapshotAll(), snapBeforeReuse, 'Rejected retired-code reuse must perform ZERO writes');

  // Batch import containing duplicate spool codes under distinct doc IDs is rejected with ZERO writes
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_batch_1',
            data: { ...createSampleSpool(10, { userId: uid, spoolCode: 'SPL-0010' }), userId: uid, createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp() },
          },
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_batch_2',
            data: { ...createSampleSpool(11, { userId: uid, spoolCode: 'spl-0010' }), userId: uid, createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp() },
          },
        ],
      }),
    (err: unknown) => err instanceof DuplicateSpoolCodeError
  );
  assert.equal(harness.snapshotAll(), snapBeforeReuse, 'Duplicate batch import must leave state untouched');

  // Duplicate spool codes in backup are hard-rejected by BOTH executeLocalRestoration and executeCloudRestoration
  const dupBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(1, { id: 'dup_a', userId: uid, spoolCode: 'SPL-0077' }),
      createSampleSpool(2, { id: 'dup_b', userId: uid, spoolCode: 'spl-0077' }),
    ],
    locations: createSampleLocations('dup_loc'),
    p3cSlotMap: createSampleSlotMap('dup_a', null),
    spoolCounter: { highestSpoolNumber: 77, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const localStorageMock = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();
  const localDupRes = await executeLocalRestoration({
    backup: dupBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: [],
    currentLocations: [],
    currentP3CMap: createSampleSlotMap(null, null),
    currentCounter: { highestSpoolNumber: 1, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    safetyStore,
    storage: localStorageMock,
  });
  assert.equal(localDupRes.success, false);
  assert.match(localDupRes.error || '', /Duplicate spool code/i);

  const cloudBackend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const cloudDupRes = await executeCloudRestoration({
    backend: cloudBackend,
    userId: uid,
    emailVerified: true,
    backup: dupBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 1, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage: localStorageMock,
  });
  assert.equal(cloudDupRes.success, false);
  assert.match(cloudDupRes.error || '', /Duplicate spool code/i);
  assert.equal(harness.snapshotAll(), snapBeforeReuse, 'Rejected duplicate cloud restore must perform ZERO writes');
});

test('Audit v8 #1B: initial cloud seeding is strictly idempotent across concurrent workstations (both identical AND differing starter spools, locations, and slot maps)', async () => {
  const uid = 'audit8_idempotent_seed';
  const dummyDb = {} as Firestore;

  // Sub-case 1: Two workstations discover empty inventory simultaneously and propose DIFFERENT starter spools!
  // ONLY ONE may populate the account; the loser MUST exit cleanly with zero duplicate records!
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const sdk = harness.createSdkForUser(uid);

    let release!: () => void;
    let arrived = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.onAfterTxRead = async ({ attempt, path }) => {
      if (attempt === 1 && path === `${DATASET_REGISTRY_COLLECTION}/${uid}`) {
        arrived += 1;
        if (arrived === 2) release();
        await gate;
      }
    };

    const ts1 = sdk.serverTimestamp();
    const ts2 = sdk.serverTimestamp();
    const [seedA, seedB] = await Promise.all([
      seedInitialCloudInventoryIfEmpty({
        db: dummyDb,
        userId: uid,
        scope: 'spools',
        sdk,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_seed_a_0001',
            data: { ...createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', brand: 'StarterA' }), userId: uid, createdAt: ts1, updatedAt: ts1 },
          },
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_seed_a_0002',
            data: { ...createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', brand: 'StarterA' }), userId: uid, createdAt: ts1, updatedAt: ts1 },
          },
        ],
      }),
      seedInitialCloudInventoryIfEmpty({
        db: dummyDb,
        userId: uid,
        scope: 'spools',
        sdk,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_seed_b_0091',
            data: { ...createSampleSpool(91, { userId: uid, spoolCode: 'SPL-0091', brand: 'StarterB' }), userId: uid, createdAt: ts2, updatedAt: ts2 },
          },
        ],
      }),
    ]);

    const winners = [seedA, seedB].filter((r) => r.seeded);
    const losers = [seedA, seedB].filter((r) => !r.seeded);
    assert.equal(winners.length, 1, 'Exactly ONE workstation may seed empty spools');
    assert.equal(losers.length, 1, 'Second workstation must skip seeding cleanly');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);

    // Must contain ONLY the winner's starter spools — NEVER a merged mix of StarterA + StarterB!
    const storedSpools = Array.from(harness.collections.get('spools')!.values());
    const distinctBrands = new Set(storedSpools.map((s) => s.brand));
    assert.equal(distinctBrands.size, 1, 'Zero cross-workstation mixed/duplicate starter records permitted');
  }

  // Sub-case 2: Identical starter spools + concurrent locations + concurrent P3C slot map
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const sdk = harness.createSdkForUser(uid);

    const ts = sdk.serverTimestamp();
    const makeSameSpoolOps = () => [
      {
        type: 'set' as const,
        collection: 'spools' as const,
        id: 'spool_seed_det_0001',
        data: { ...createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001' }), userId: uid, createdAt: ts, updatedAt: ts },
      },
    ];
    const [r1, r2] = await Promise.all([
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'spools', sdk, ops: makeSameSpoolOps() }),
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'spools', sdk, ops: makeSameSpoolOps() }),
    ]);
    assert.equal([r1, r2].filter((r) => r.seeded).length, 1);
    assert.equal(harness.collections.get('spools')!.size, 1);

    // Concurrent locations seed
    const locOps = createSampleLocations('seed_loc').map((l) => ({
      type: 'set' as const,
      collection: 'locations' as const,
      id: l.id,
      data: { userId: uid, name: l.name, category: l.category, subtitle: l.subtitle || '', slotCount: l.slotCount || 0, createdAt: ts, updatedAt: ts },
    }));
    const [l1, l2] = await Promise.all([
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'locations', sdk, ops: locOps }),
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'locations', sdk, ops: locOps }),
    ]);
    assert.equal([l1, l2].filter((r) => r.seeded).length, 1);
    assert.equal(harness.collections.get('locations')!.size, 2);

    // Concurrent P3C slot map seed
    const p3cOps = [
      {
        type: 'set' as const,
        collection: 'p3cSlotMaps' as const,
        id: uid,
        data: {
          userId: uid,
          slotT1: '', slotT2: '', slotT3: '', slotT4: '', slotT5: '',
          slotT6: '', slotT7: '', slotT8: '', slotT9: '',
          nozzleT1: '0.4mm Hardened', nozzleT2: '0.4mm Hardened', nozzleT3: '0.4mm Hardened',
          nozzleT4: '0.4mm Hardened', nozzleT5: '0.4mm Hardened', nozzleT6: '0.4mm Hardened',
          nozzleT7: '0.4mm Hardened', nozzleT8: '0.4mm (2.85mm)', nozzleT9: '0.4mm Hardened',
          unitStatus: 'Ready',
          updatedAt: ts,
        },
      },
    ];
    const [p1, p2] = await Promise.all([
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'p3cSlotMap', sdk, ops: p3cOps }),
      seedInitialCloudInventoryIfEmpty({ db: dummyDb, userId: uid, scope: 'p3cSlotMap', sdk, ops: p3cOps }),
    ]);
    assert.equal([p1, p2].filter((r) => r.seeded).length, 1);
    assert.equal(harness.collections.get('p3cSlotMaps')!.size, 1);
  }
});

test('Audit v8 #2 (Exact Repro): concurrent dataset activation during weight edit, location edit, slot assignment, or deletion aborts cleanly with StaleDatasetSessionError (ZERO writes, NO revision bump)', async () => {
  const uid = 'audit8_stale_session_user';
  const dummyDb = {} as Firestore;

  const setupHarness = () => {
    const harness = new SimulatedFirestoreSdkHarness();
    const sdk = harness.createSdkForUser(uid);

    // Seed active session `s_old` at revision 5
    harness.seedRawDoc(DATASET_REGISTRY_COLLECTION, uid, {
      userId: uid,
      activeSessionId: 's_old',
      previousSessionId: '',
      previousState: 'none',
      previousSpoolCount: 0,
      previousLocationCount: 0,
      stagingSessionId: '',
      activatedAt: '2026-12-10T10:00:00Z',
      status: 'active',
      revision: 5,
      createdAt: 'ts_init',
      updatedAt: 'ts_rev5',
    });
    harness.seedRawDoc('spools', 'rs_s_old_0001', {
      ...createSampleSpool(1, { id: 'rs_s_old_0001', userId: uid, remainingWeightG: 750 }),
      userId: uid,
    });
    harness.seedRawDoc('locations', 'rl_s_old_0001', {
      userId: uid,
      name: 'Old Shelf',
      category: 'shelf',
      subtitle: 'Old',
      slotCount: 0,
      createdAt: 'ts_init',
      updatedAt: 'ts_init',
    });
    // Also seed staged replacement dataset `s_new` ready to be activated concurrently
    harness.seedRawDoc('spools', 'rs_s_new_0001', {
      ...createSampleSpool(1, { id: 'rs_s_new_0001', userId: uid, remainingWeightG: 750 }),
      userId: uid,
    });
    harness.seedRawDoc('locations', 'rl_s_new_0001', {
      userId: uid,
      name: 'New Shelf',
      category: 'shelf',
      subtitle: 'New',
      slotCount: 0,
      createdAt: 'ts_init',
      updatedAt: 'ts_init',
    });

    // Inject concurrent activation switching `s_old` -> `s_new` (revision 5 -> 6)
    // right after attempt 1 reads `datasetRegistries/{uid}`, forcing a serialisable transaction retry!
    let activatedConcurrently = false;
    harness.onAfterTxRead = ({ attempt, path }) => {
      if (attempt === 1 && path === `${DATASET_REGISTRY_COLLECTION}/${uid}` && !activatedConcurrently) {
        activatedConcurrently = true;
        harness.seedRawDoc(DATASET_REGISTRY_COLLECTION, uid, {
          userId: uid,
          activeSessionId: 's_new',
          previousSessionId: 's_old',
          previousState: 'retained',
          previousSpoolCount: 1,
          previousLocationCount: 1,
          stagingSessionId: '',
          activatedAt: '2026-12-12T12:00:00Z',
          status: 'active',
          revision: 6,
          createdAt: 'ts_init',
          updatedAt: 'ts_rev6_activated',
        });
      }
    };

    return { harness, sdk };
  };

  // Case 1 (Exact Audit v8 Repro): weight edit 750g -> 317g targeting rs_s_old_0001
  {
    const { harness, sdk } = setupHarness();
    await assert.rejects(
      () =>
        commitCloudMutationWithRevision({
          db: dummyDb,
          userId: uid,
          sdk,
          expectedActiveSessionId: 's_old',
          ops: [
            {
              type: 'update',
              collection: 'spools',
              id: 'rs_s_old_0001',
              data: { remainingWeightG: 317, updatedAt: sdk.serverTimestamp() },
            },
          ],
        }),
      (err: unknown) =>
        err instanceof StaleDatasetSessionError &&
        err.requiresRefresh === true &&
        err.expectedActiveSessionId === 's_old' &&
        err.liveActiveSessionId === 's_new' &&
        err.liveRevision === 6
    );
    assert.ok(harness.transactionRetries >= 1, 'Retry must have detected concurrent activation');
    assert.equal(harness.getRawDoc('spools', 'rs_s_old_0001')?.remainingWeightG, 750, 'Superseded spool MUST remain 750g');
    assert.equal(harness.getRawDoc('spools', 'rs_s_new_0001')?.remainingWeightG, 750, 'Active spool MUST remain 750g');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 6, 'Registry revision MUST NOT increment');
  }

  // Case 2: stale location update targeting rl_s_old_0001
  {
    const { harness, sdk } = setupHarness();
    await assert.rejects(
      () =>
        commitCloudMutationWithRevision({
          db: dummyDb,
          userId: uid,
          sdk,
          expectedActiveSessionId: 's_old',
          ops: [
            {
              type: 'update',
              collection: 'locations',
              id: 'rl_s_old_0001',
              data: { name: 'Stale Rename', updatedAt: sdk.serverTimestamp() },
            },
          ],
        }),
      (err: unknown) => err instanceof StaleDatasetSessionError && err.requiresRefresh === true
    );
    assert.equal(harness.getRawDoc('locations', 'rl_s_old_0001')?.name, 'Old Shelf');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 6);
  }

  // Case 3: stale P3C hardware slot assignment referencing superseded spool rs_s_old_0001
  {
    const { harness, sdk } = setupHarness();
    await assert.rejects(
      () =>
        commitCloudMutationWithRevision({
          db: dummyDb,
          userId: uid,
          sdk,
          expectedActiveSessionId: 's_old',
          ops: [
            {
              type: 'set',
              collection: 'p3cSlotMaps',
              id: uid,
              data: {
                userId: uid,
                slotT1: 'rs_s_old_0001',
                slotT2: '', slotT3: '', slotT4: '', slotT5: '',
                slotT6: '', slotT7: '', slotT8: '', slotT9: '',
                nozzleT1: '0.4mm Hardened', nozzleT2: '0.4mm Hardened', nozzleT3: '0.4mm Hardened',
                nozzleT4: '0.4mm Hardened', nozzleT5: '0.4mm Hardened', nozzleT6: '0.4mm Hardened',
                nozzleT7: '0.4mm Hardened', nozzleT8: '0.4mm (2.85mm)', nozzleT9: '0.4mm Hardened',
                unitStatus: 'Ready',
                updatedAt: sdk.serverTimestamp(),
              },
            },
          ],
        }),
      (err: unknown) => err instanceof StaleDatasetSessionError && err.requiresRefresh === true
    );
    assert.equal(harness.getRawDoc('p3cSlotMaps', uid), undefined, 'Stale slot assignment must NOT be written');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 6);
  }

  // Case 4: stale spool deletion targeting rs_s_old_0001
  {
    const { harness, sdk } = setupHarness();
    await assert.rejects(
      () =>
        commitCloudMutationWithRevision({
          db: dummyDb,
          userId: uid,
          sdk,
          expectedActiveSessionId: 's_old',
          ops: [{ type: 'delete', collection: 'spools', id: 'rs_s_old_0001' }],
        }),
      (err: unknown) => err instanceof StaleDatasetSessionError && err.requiresRefresh === true
    );
    assert.ok(harness.getRawDoc('spools', 'rs_s_old_0001'), 'Retained superseded spool MUST NOT be deleted');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 6);
  }
});

test('Audit v8 #3: server-enforced getAfter() revision coupling blocks uncoupled older-client writes, rogue inactive-session writes, premature retained cleanup, legacy registry writes, and lock tampering', async () => {
  const uid = 'audit8_rules_coupling_user';
  const harness = new SimulatedFirestoreSdkHarness();
  const sdk = harness.createSdkForUser(uid);
  const dummyDb = {} as Firestore;
  const legacyRegId = getDatasetRegistryDocId(uid);

  // Seed legacy inventory WITHOUT a dedicated datasetRegistry yet
  harness.seedRawDoc('spools', 'spool_0001', {
    ...createSampleSpool(1, { id: 'spool_0001', userId: uid, remainingWeightG: 750 }),
    userId: uid,
  });
  harness.seedRawDoc('locations', 'loc_1', {
    userId: uid, name: 'Shelf 1', category: 'shelf', subtitle: '', slotCount: 0, createdAt: 't0', updatedAt: 't0',
  });
  harness.seedRawDoc('locations', legacyRegId, {
    userId: uid,
    name: SYSTEM_DATASET_REGISTRY_NAME,
    category: 'hardware',
    subtitle: formatDatasetRegistrySubtitle({
      activeSessionId: '',
      previousSessionId: '',
      previousState: 'none',
      previousSpoolCount: 0,
      previousLocationCount: 0,
      activatedAt: '2026-11-01T00:00:00',
      status: 'active',
      revision: 3,
    }),
    slotCount: 0,
    createdAt: 't0',
    updatedAt: 't0',
  });

  // 1. Uncoupled direct write (simulating an older client writing /spools WITHOUT advancing /datasetRegistries/{uid})
  // MUST be rejected with PERMISSION_DENIED even when dedicated registry does not exist yet!
  const uncoupledBatch1 = sdk.writeBatch(dummyDb);
  uncoupledBatch1.update(sdk.doc(dummyDb, 'spools', 'spool_0001'), {
    remainingWeightG: 317,
    updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => uncoupledBatch1.commit(), /PERMISSION_DENIED/i);
  assert.equal(harness.getRawDoc('spools', 'spool_0001')?.remainingWeightG, 750);

  // 2. Uncoupled writes to /locations, /p3cSlotMaps, and /spoolCounters are ALL rejected!
  const uncoupledLoc = sdk.writeBatch(dummyDb);
  uncoupledLoc.update(sdk.doc(dummyDb, 'locations', 'loc_1'), { name: 'Bypassed', updatedAt: sdk.serverTimestamp() });
  await assert.rejects(() => uncoupledLoc.commit(), /PERMISSION_DENIED/i);

  const uncoupledP3C = sdk.writeBatch(dummyDb);
  uncoupledP3C.set(sdk.doc(dummyDb, 'p3cSlotMaps', uid), {
    userId: uid,
    slotT1: 'spool_0001', slotT2: '', slotT3: '', slotT4: '', slotT5: '',
    slotT6: '', slotT7: '', slotT8: '', slotT9: '',
    nozzleT1: '0.4mm Hardened', nozzleT2: '0.4mm Hardened', nozzleT3: '0.4mm Hardened',
    nozzleT4: '0.4mm Hardened', nozzleT5: '0.4mm Hardened', nozzleT6: '0.4mm Hardened',
    nozzleT7: '0.4mm Hardened', nozzleT8: '0.4mm (2.85mm)', nozzleT9: '0.4mm Hardened',
    unitStatus: 'Ready',
    updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => uncoupledP3C.commit(), /PERMISSION_DENIED/i);

  const uncoupledCounter = sdk.writeBatch(dummyDb);
  uncoupledCounter.set(sdk.doc(dummyDb, 'spoolCounters', uid), {
    userId: uid, highestSpoolNumber: 99, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '', updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => uncoupledCounter.commit(), /PERMISSION_DENIED/i);

  // 3. Legacy `locations/sys_dataset_reg_*` is write-protected against create/update/delete!
  const deleteLegacyReg = sdk.writeBatch(dummyDb);
  deleteLegacyReg.delete(sdk.doc(dummyDb, 'locations', legacyRegId));
  await assert.rejects(() => deleteLegacyReg.commit(), /PERMISSION_DENIED/i);
  assert.ok(harness.getRawDoc('locations', legacyRegId), 'Legacy registry doc must remain protected');

  // 4. Proper revision-coupled mutation migrates legacy rev 3 -> 4 cleanly under getAfter() rules!
  const coupledRes = await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    ops: [
      {
        type: 'set',
        collection: 'spools',
        id: 'spool_0002',
        data: {
          ...createSampleSpool(2, { id: 'spool_0002', userId: uid, spoolCode: 'SPL-0002' }),
          userId: uid,
          createdAt: sdk.serverTimestamp(),
          updatedAt: sdk.serverTimestamp(),
        },
      },
    ],
  });
  assert.equal(coupledRes.newRevision, 4);

  // 5. Arbitrary inactive-session write (`rs_rogue_0001`, `rl_rogue_0001`) when `stagingSessionId == ''` is REJECTED!
  const rogueStagedSpool = sdk.writeBatch(dummyDb);
  rogueStagedSpool.set(sdk.doc(dummyDb, 'spools', 'rs_rogue_0001'), {
    ...createSampleSpool(99, { id: 'rs_rogue_0001', userId: uid }),
    userId: uid,
    createdAt: sdk.serverTimestamp(),
    updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => rogueStagedSpool.commit(), /PERMISSION_DENIED/i);

  const rogueStagedLoc = sdk.writeBatch(dummyDb);
  rogueStagedLoc.set(sdk.doc(dummyDb, 'locations', 'rl_rogue_0001'), {
    userId: uid, name: 'Rogue', category: 'shelf', subtitle: '', slotCount: 0, createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => rogueStagedLoc.commit(), /PERMISSION_DENIED/i);

  // 6. Seed an active restored dataset `s_live` with a RETAINED previous dataset (`previousState: 'retained'`)
  // Attempting to delete a retained recovery-dataset doc BEFORE transitioning `previousState -> 'cleaning'` MUST fail!
  harness.seedRawDoc(DATASET_REGISTRY_COLLECTION, uid, {
    userId: uid,
    activeSessionId: 's_live',
    previousSessionId: '',
    previousState: 'retained',
    previousSpoolCount: 2,
    previousLocationCount: 1,
    stagingSessionId: '',
    activatedAt: '2026-12-12T10:00:00Z',
    status: 'active',
    revision: 10,
    createdAt: 't0',
    updatedAt: 't10',
  });
  const prematureCleanup = sdk.writeBatch(dummyDb);
  prematureCleanup.delete(sdk.doc(dummyDb, 'spools', 'spool_0001'));
  await assert.rejects(() => prematureCleanup.commit(), /PERMISSION_DENIED/i);
  assert.ok(harness.getRawDoc('spools', 'spool_0001'), 'Retained previous dataset doc must NOT be deletable before cleaning state');

  // 7. SpoolCodeLock tampering (delete or reassigning spoolId) MUST be rejected!
  const lockId = makeSpoolCodeLockId(uid, '', normalizeSpoolCodeKey('SPL-0002'));
  const deleteLock = sdk.writeBatch(dummyDb);
  deleteLock.delete(sdk.doc(dummyDb, SPOOL_CODE_LOCKS_COLLECTION, lockId));
  await assert.rejects(() => deleteLock.commit(), /PERMISSION_DENIED/i);

  const hijackLock = sdk.writeBatch(dummyDb);
  hijackLock.update(sdk.doc(dummyDb, SPOOL_CODE_LOCKS_COLLECTION, lockId), {
    spoolId: 'spool_hijacked',
    updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(() => hijackLock.commit(), /PERMISSION_DENIED/i);

  // 8. Restored dataset creates its `/spoolCodeLocks/{lockId}` during authorised staging and
  // enforces spool-code uniqueness immediately after activation!
  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();
  const restoreBackup = exportCompleteBackup({
    spools: [createSampleSpool(55, { id: 'rest_55', userId: uid, spoolCode: 'SPL-0055' })],
    locations: createSampleLocations('rest_loc'),
    p3cSlotMap: createSampleSlotMap('rest_55', null),
    spoolCounter: { highestSpoolNumber: 55, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });
  const restoreRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: restoreBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 55, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });
  assert.equal(restoreRes.success, true);

  // Verify restored session's spoolCodeLock exists and immediately blocks duplicate SPL-0055!
  const restoredLockId = makeSpoolCodeLockId(uid, restoreRes.sessionId, normalizeSpoolCodeKey('SPL-0055'));
  const restoredLock = harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, restoredLockId);
  assert.ok(restoredLock, 'Restored dataset must have spoolCodeLock staged & active immediately');
  assert.equal(restoredLock.active, true);
  assert.equal(restoredLock.spoolId, `rs_${restoreRes.sessionId}_0001`);

  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        expectedActiveSessionId: restoreRes.sessionId,
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: `rs_${restoreRes.sessionId}_n_dup55`,
            data: {
              ...createSampleSpool(55, { id: `rs_${restoreRes.sessionId}_n_dup55`, userId: uid, spoolCode: 'SPL-0055' }),
              userId: uid,
              createdAt: sdk.serverTimestamp(),
              updatedAt: sdk.serverTimestamp(),
            },
          },
        ],
      }),
    (err: unknown) => err instanceof DuplicateSpoolCodeError && err.spoolCode === 'SPL-0055'
  );
});

// ===========================================================================
// AUDIT v9 REGRESSION TESTS — CSV Replacement/Merge Data-Loss Prevention,
// Multi-Batch Bulk Atomicity, Coordinated Atomic Initialisation, and
// Retired Physical Spool-Code Same-ID Reactivation Protection
// ===========================================================================

function toSpoolInputFromRecord(s: SpoolRecord): SpoolInput {
  const { id: _id, userId: _userId, createdAt: _c, updatedAt: _u, ...rest } = s;
  return rest;
}

test('Audit v9 #1A (Exact 118-Spool Repro via actual executeCloudCsvImport): production safety lock blocks destructive replace; in-place merge preserves doc IDs/locks/slots/history; staged replace atomically replaces 118 spools (NEVER 0)', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v9_csv_118';
  const sdk = harness.createSdkForUser(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  // Seed 118 synthetic existing spools SPL-0001..SPL-0118, locations, P3C slots T1/T2, counter 118, and usage history
  const initialSpools: Array<SpoolInput & { id: string }> = Array.from({ length: 118 }, (_, i) => {
    const n = i + 1;
    const rec = createSampleSpool(n, {
      id: `orig_spool_${String(n).padStart(4, '0')}`,
      userId: uid,
      spoolCode: `SPL-${String(n).padStart(4, '0')}`,
      location: 'Printer Shelf',
      remainingWeightG: 800,
    });
    return { ...toSpoolInputFromRecord(rec), id: rec.id };
  });
  const initialLocations: StorageLocationConfig[] = [
    { id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: 'Main shelf' },
    { id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: 'Backup shelf' },
  ];
  const initialP3C = createSampleSlotMap('orig_spool_0001', 'orig_spool_0002');
  const usageHistory = [
    {
      id: 'usage-1',
      timestamp: '2026-12-10T10:00:00.000Z',
      spoolId: 'orig_spool_0001',
      spoolCode: 'SPL-0001',
      brand: 'Bambu Labs',
      material: 'PLA',
      colorName: 'Black',
      colorHex: '#18181B',
      gramsUsed: 120,
      remainingAfterG: 800,
      source: 'Spool Edit' as const,
      device: 'Mac Mini M4 (Desktop)',
    },
  ];
  const costConfig = { brandMaterialDefaults: { 'Bambu Labs::PLA': 19.99 }, spoolPriceOverrides: {} };

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: initialSpools,
    locations: initialLocations,
    p3cSlotMap: initialP3C,
    spoolCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    sdk,
  });
  assert.equal(initRes.initialized, true);
  assert.equal(harness.getCollectionSnapshot('spools').size, 118);
  assert.equal(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).size, 118);

  const originalSpool1CreatedAt = harness.getRawDoc('spools', 'orig_spool_0001')?.createdAt;
  const originalSpool2CreatedAt = harness.getRawDoc('spools', 'orig_spool_0002')?.createdAt;

  // 1. Production cloud CSV Replace MUST be hard-blocked by CLOUD_RESTORE_EMULATOR_VERIFIED === false with ZERO writes!
  const replacement118Inputs: SpoolInput[] = Array.from({ length: 118 }, (_, i) => {
    const n = i + 1;
    return toSpoolInputFromRecord(
      createSampleSpool(n, {
        userId: uid,
        spoolCode: `SPL-${String(n).padStart(4, '0')}`,
        location: 'Long Shelf',
        remainingWeightG: 650,
      })
    );
  });

  const prodBlockedRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: replacement118Inputs,
    replaceExisting: true,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: usageHistory,
    currentCostConfig: costConfig,
    currentLocalCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
    safetyStore,
    storage,
  });
  assert.equal(prodBlockedRes.success, false);
  assert.equal(prodBlockedRes.status, 'blocked_cloud_safety_lock');
  assert.equal(prodBlockedRes.blockedBySafetyLock, true);
  assert.equal(harness.getCollectionSnapshot('spools').size, 118, 'Blocked replace must leave all 118 spools intact');
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1, 'Blocked replace must not bump revision');
  const allLocksAfterBlock = Array.from(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).values());
  assert.equal(allLocksAfterBlock.filter((l) => l.active === false).length, 0, 'ZERO locks may be retired');

  // 2. Cloud CSV Merge (replaceExisting: false) updates SPL-0001 & SPL-0002 IN-PLACE and creates SPL-0119 atomically!
  const mergeInputs: SpoolInput[] = [
    toSpoolInputFromRecord(
      createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Long Shelf', remainingWeightG: 515 })
    ),
    toSpoolInputFromRecord(
      createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', location: 'Long Shelf', remainingWeightG: 425 })
    ),
    toSpoolInputFromRecord(
      createSampleSpool(119, { userId: uid, spoolCode: 'SPL-0119', location: 'Printer Shelf', remainingWeightG: 990 })
    ),
  ];

  const mergeRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: mergeInputs,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: usageHistory,
    currentCostConfig: costConfig,
    currentLocalCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
    safetyStore,
    storage,
  });
  assert.equal(mergeRes.success, true);
  assert.equal(mergeRes.strategy, 'in_place_atomic_merge');
  assert.equal(mergeRes.updatedCount, 2);
  assert.equal(mergeRes.createdCount, 1);
  assert.equal(mergeRes.totalActiveSpools, 119);
  assert.equal(harness.getCollectionSnapshot('spools').size, 119);
  // Confirm EXACT document identities & createdAt preserved for matching codes (ZERO delete-then-recreate!)
  const mergedSpool1 = harness.getRawDoc('spools', 'orig_spool_0001');
  const mergedSpool2 = harness.getRawDoc('spools', 'orig_spool_0002');
  assert.equal(mergedSpool1?.remainingWeightG, 515);
  assert.equal(mergedSpool1?.createdAt, originalSpool1CreatedAt, 'In-place merge must preserve createdAt');
  assert.equal(mergedSpool2?.remainingWeightG, 425);
  assert.equal(mergedSpool2?.createdAt, originalSpool2CreatedAt);
  // Confirm P3C slot map references remain valid and untouched
  const p3cAfterMerge = harness.getRawDoc('p3cSlotMaps', uid);
  assert.equal(p3cAfterMerge?.slotT1, 'orig_spool_0001');
  assert.equal(p3cAfterMerge?.slotT2, 'orig_spool_0002');
  // Confirm ZERO locks were retired and all 119 locks are active
  const locksAfterMerge = Array.from(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).values());
  assert.equal(locksAfterMerge.length, 119);
  assert.equal(locksAfterMerge.filter((l) => l.active === false).length, 0);
  assert.equal(harness.getRawDoc('spoolCounters', uid)?.highestSpoolNumber, 119);

  // 3. Staged Atomic Cloud CSV Replace (isolated_test) on all 118 spools — NEVER deletes to 0, NEVER fails on retired SPL-0001!
  const replaceRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: replacement118Inputs,
    replaceExisting: true,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: usageHistory,
    currentCostConfig: costConfig,
    currentLocalCounter: { highestSpoolNumber: 119, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'isolated_test',
    sdk,
    safetyStore,
    storage,
  });
  assert.equal(replaceRes.success, true, `Expected staged CSV replace to succeed, got: ${replaceRes.error}`);
  assert.equal(replaceRes.strategy, 'staged_atomic_replace');
  assert.equal(replaceRes.totalActiveSpools, 118);
  assert.ok(replaceRes.safetyCheckpointId, 'Staged CSV replace must secure a verified safety checkpoint');

  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const activeReg = await backend.getDatasetRegistry(uid);
  assert.ok(activeReg?.activeSessionId, 'New active session must be activated atomically');
  const activeSpools = filterActiveCloudSpools(await backend.listUserSpools(uid), activeReg!.activeSessionId);
  const activeLocs = filterActiveCloudLocations(
    await backend.listUserLocations(uid),
    activeReg!.activeSessionId,
    getDatasetRegistryDocId(uid)
  );
  assert.equal(activeSpools.length, 118, 'Final active inventory MUST contain all 118 replacement spools (NEVER 0!)');
  assert.equal(activeLocs.length, 2, 'Storage locations must be preserved across CSV replacement');
  assert.ok(activeSpools.every((s) => s.remainingWeightG === 650 && s.location === 'Long Shelf'));

  // Confirm all 118 locks in the new active session exist and are active
  const newSessionLocks = Array.from(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).values()).filter(
    (l) => l.sessionId === activeReg!.activeSessionId
  );
  assert.equal(newSessionLocks.length, 118);
  assert.equal(newSessionLocks.filter((l) => l.active === true).length, 118);

  // Confirm P3C slot map T1/T2 cleanly remapped to the newly activated SPL-0001 and SPL-0002 doc IDs!
  const newSpool1 = activeSpools.find((s) => s.spoolCode === 'SPL-0001');
  const newSpool2 = activeSpools.find((s) => s.spoolCode === 'SPL-0002');
  assert.ok(newSpool1 && newSpool2);
  const p3cAfterReplace = await backend.getP3CSlotMap(uid);
  assert.equal(p3cAfterReplace?.slots.T1, newSpool1!.id);
  assert.equal(p3cAfterReplace?.slots.T2, newSpool2!.id);
  // Confirm monotonic counter preserved at >= 119 (never regressed to 118)
  const counterAfterReplace = await backend.getSpoolCounter(uid);
  assert.equal(counterAfterReplace?.highestSpoolNumber, 119);
  // Confirm safety checkpoint captured the pre-replacement 119-spool dataset and usage history
  const verifiedCheckpoint = await safetyStore.getVerifiedSafetyBackupById(replaceRes.safetyCheckpointId!);
  assert.ok(verifiedCheckpoint);
  assert.equal(verifiedCheckpoint.backup.sharedScope.data.spools.length, 119);
  assert.equal(verifiedCheckpoint.backup.workstationScope.data.usageLog.length, 1);
  assert.equal(verifiedCheckpoint.backup.workstationScope.data.usageLog[0].spoolCode, 'SPL-0001');
});

test('Audit v9 #1B: CSV merge rejects duplicate codes inside CSV and retired physical codes pre-flight with ZERO writes', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v9_csv_preflight';
  const sdk = harness.createSdkForUser(uid);

  await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: [
      { ...toSpoolInputFromRecord(createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf' })), id: 'sp_1' },
      { ...toSpoolInputFromRecord(createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', location: 'Printer Shelf' })), id: 'sp_2' },
    ],
    locations: [{ id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });

  // Delete SPL-0002 -> retires its physical spool code lock
  await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    expectedActiveSessionId: '',
    ops: [{ type: 'delete', collection: 'spools', id: 'sp_2' }],
  });
  const revBefore = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision;
  assert.equal(revBefore, 2);

  // 1. Duplicate code inside CSV input rejected before any write
  await assert.rejects(
    () =>
      executeCloudCsvImport({
        db: dummyDb,
        userId: uid,
        emailVerified: true,
        newSpools: [
          toSpoolInputFromRecord(createSampleSpool(10, { userId: uid, spoolCode: 'SPL-0010', location: 'Printer Shelf' })),
          toSpoolInputFromRecord(createSampleSpool(11, { userId: uid, spoolCode: 'spl-0010', location: 'Printer Shelf' })),
        ],
        replaceExisting: false,
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        backendKind: 'production',
        sdk,
      }),
    (err: unknown) => err instanceof DuplicateSpoolCodeError && err.spoolCode === 'SPL-0010'
  );
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);
  assert.equal(harness.getCollectionSnapshot('spools').size, 1);

  // 2. CSV merge containing retired SPL-0002 alongside valid SPL-0003 rejected pre-flight with ZERO writes
  await assert.rejects(
    () =>
      executeCloudCsvImport({
        db: dummyDb,
        userId: uid,
        emailVerified: true,
        newSpools: [
          toSpoolInputFromRecord(createSampleSpool(3, { userId: uid, spoolCode: 'SPL-0003', location: 'Printer Shelf' })),
          toSpoolInputFromRecord(createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', location: 'Printer Shelf' })),
        ],
        replaceExisting: false,
        currentDevice: 'Mac Mini M4 (Desktop)',
        currentUsageLog: [],
        currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
        currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
        backendKind: 'production',
        sdk,
      }),
    (err: unknown) => err instanceof RetiredSpoolCodeError && err.spoolCode === 'SPL-0002'
  );
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);
  assert.equal(harness.getCollectionSnapshot('spools').size, 1, 'Neither SPL-0003 nor SPL-0002 may be written');
});

test('Audit v9 #2 (Exact 500-Record Partial-Bulk Repro): SPL-0500 conflict and mid-batch staging failure leave original 1-spool dataset 100% intact (NEVER 448); valid 500-record staged merge commits atomically', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v9_bulk_500';
  const sdk = harness.createSdkForUser(uid);
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  // Seed 1 existing spool: SPL-0500
  await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: [
      {
        ...toSpoolInputFromRecord(
          createSampleSpool(500, { userId: uid, spoolCode: 'SPL-0500', location: 'Printer Shelf', remainingWeightG: 777 })
        ),
        id: 'existing_500',
      },
    ],
    locations: [{ id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(harness.getCollectionSnapshot('spools').size, 1);

  // 1. Exact repro: commitCloudMutationWithRevision with 500 records where record #500 conflicts on SPL-0500
  const conflicting500Ops = Array.from({ length: 500 }, (_, i) => {
    const n = i + 1;
    const code = `SPL-${String(n).padStart(4, '0')}`;
    return {
      type: 'set' as const,
      collection: 'spools' as const,
      id: `bulk_new_${n}`,
      data: {
        ...toSpoolInputFromRecord(createSampleSpool(n, { userId: uid, spoolCode: code, location: 'Printer Shelf' })),
        userId: uid,
        createdAt: sdk.serverTimestamp(),
        updatedAt: sdk.serverTimestamp(),
      },
    };
  });

  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        expectedActiveSessionId: '',
        ops: conflicting500Ops,
      }),
    (err: unknown) => err instanceof DuplicateSpoolCodeError && err.spoolCode === 'SPL-0500'
  );
  assert.equal(harness.getCollectionSnapshot('spools').size, 1, 'ZERO partial records may be committed (must stay 1, NEVER 448!)');
  assert.equal(harness.getRawDoc('spools', 'existing_500')?.remainingWeightG, 777);
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);

  // 2. Non-conflicting 500-record call directly to commitCloudMutationWithRevision MUST reject with AtomicTransactionBudgetExceededError (ZERO writes)
  const valid500DirectOps = Array.from({ length: 500 }, (_, i) => {
    const n = i + 1;
    const code = `SPL-${String(n + 1000).padStart(4, '0')}`;
    return {
      type: 'set' as const,
      collection: 'spools' as const,
      id: `bulk_over_${n}`,
      data: {
        ...toSpoolInputFromRecord(createSampleSpool(n + 1000, { userId: uid, spoolCode: code, location: 'Printer Shelf' })),
        userId: uid,
        createdAt: sdk.serverTimestamp(),
        updatedAt: sdk.serverTimestamp(),
      },
    };
  });
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        expectedActiveSessionId: '',
        ops: valid500DirectOps,
      }),
    (err: unknown) => err instanceof AtomicTransactionBudgetExceededError && err.maxWrites === 450
  );
  assert.equal(harness.getCollectionSnapshot('spools').size, 1, 'Oversized single-tx call must commit ZERO writes');
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);

  // 3. Mid-staging batch failure during 500-record staged CSV merge -> rolls back completely, original dataset 100% intact!
  const valid499NewPlusExistingInputs: SpoolInput[] = Array.from({ length: 500 }, (_, i) => {
    const n = i + 1;
    return toSpoolInputFromRecord(
      createSampleSpool(n, { userId: uid, spoolCode: `SPL-${String(n).padStart(4, '0')}`, location: 'Printer Shelf', remainingWeightG: 900 })
    );
  });

  harness.batchCommitCount = 0;
  harness.failOnBatchCommitNumber = { batchNumber: 2, message: 'Simulated network drop on staging batch 2' };
  const midFailRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: valid499NewPlusExistingInputs,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    backendKind: 'isolated_test',
    sdk,
    safetyStore,
    storage,
  });
  assert.equal(midFailRes.success, false);
  assert.equal(midFailRes.status, 'failed_rolled_back');

  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const regAfterFail = await backend.getDatasetRegistry(uid);
  const activeAfterFail = filterActiveCloudSpools(await backend.listUserSpools(uid), regAfterFail?.activeSessionId || '');
  assert.equal(activeAfterFail.length, 1, 'Mid-batch failure must leave original 1-spool inventory 100% intact');
  assert.equal(activeAfterFail[0].spoolCode, 'SPL-0500');
  assert.equal(activeAfterFail[0].remainingWeightG, 777);
  assert.equal(harness.getCollectionSnapshot('spools').size, 1, 'All staged docs from batch 1 must be rolled back');

  // 4. Valid 500-record staged CSV merge without injected failure commits atomically with all 500 active spools & 500 active locks!
  const ok500Res = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: valid499NewPlusExistingInputs,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 500, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    backendKind: 'isolated_test',
    sdk,
    safetyStore,
    storage,
  });
  assert.equal(ok500Res.success, true, `Expected 500-record staged merge to succeed, got: ${ok500Res.error}`);
  assert.equal(ok500Res.strategy, 'staged_atomic_merge');
  assert.equal(ok500Res.totalActiveSpools, 500);
  const regAfterOk = await backend.getDatasetRegistry(uid);
  const activeAfterOk = filterActiveCloudSpools(await backend.listUserSpools(uid), regAfterOk!.activeSessionId);
  assert.equal(activeAfterOk.length, 500);
  const locksAfterOk = Array.from(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).values()).filter(
    (l) => l.sessionId === regAfterOk!.activeSessionId && l.active === true
  );
  assert.equal(locksAfterOk.length, 500);
});

test('Audit v9 #3 (Mixed Workstation Initialisation): blocks Shelf A / Shelf B mismatch and coordinates atomic single-owner account initialisation with verified cross-collection integrity', async () => {
  // Sub-case 1: Exact repro via seedInitialCloudInventoryIfEmpty — Workstation A seeds spools on Shelf A,
  // Workstation B attempts to seed locations containing ONLY Shelf B -> REJECTED with InitialisationIntegrityError!
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v9_init_mixed';
    const sdk = harness.createSdkForUser(uid);

    const seedA = await seedInitialCloudInventoryIfEmpty({
      db: dummyDb,
      userId: uid,
      scope: 'spools',
      workstationId: 'Mac Mini M4 (Desktop)',
      sdk,
      ops: [
        {
          type: 'set',
          collection: 'spools',
          id: 'ws_a_spool_1',
          data: {
            ...toSpoolInputFromRecord(
              createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Shelf A' })
            ),
            lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
            userId: uid,
            createdAt: sdk.serverTimestamp(),
            updatedAt: sdk.serverTimestamp(),
          },
        },
      ],
    });
    assert.equal(seedA.seeded, true);

    await assert.rejects(
      () =>
        seedInitialCloudInventoryIfEmpty({
          db: dummyDb,
          userId: uid,
          scope: 'locations',
          workstationId: 'Windows Workshop PC',
          sdk,
          ops: [
            {
              type: 'set',
              collection: 'locations',
              id: 'loc_shelf_b',
              data: {
                userId: uid,
                name: 'Shelf B',
                category: 'shelf',
                slotCount: 0,
                subtitle: 'Workstation B shelf',
                createdAt: sdk.serverTimestamp(),
                updatedAt: sdk.serverTimestamp(),
              },
            },
          ],
        }),
      (err: unknown) => err instanceof InitialisationIntegrityError
    );
    assert.equal(harness.getCollectionSnapshot('locations').size, 0, 'Shelf B must NEVER be written');
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);
  }

  // Sub-case 2: initializeCloudAccountAtomically rejects inconsistent bundle BEFORE writing anything
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v9_init_invalid';
    const sdk = harness.createSdkForUser(uid);

    await assert.rejects(
      () =>
        initializeCloudAccountAtomically({
          db: dummyDb,
          userId: uid,
          workstationId: 'Mac Mini M4 (Desktop)',
          spools: [
            {
              ...toSpoolInputFromRecord(
                createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Shelf A' })
              ),
              id: 'sp_invalid_1',
            },
          ],
          locations: [{ id: 'shelf_b', name: 'Shelf B', category: 'shelf', slotCount: 0, subtitle: '' }],
          sdk,
        }),
      (err: unknown) => err instanceof InitialisationIntegrityError && /Shelf A/.test(err.message)
    );
    assert.equal(harness.getCollectionSnapshot('spools').size, 0);
    assert.equal(harness.getCollectionSnapshot('locations').size, 0);
    assert.equal(harness.getCollectionSnapshot(DATASET_REGISTRY_COLLECTION).size, 0);
  }

  // Sub-case 3: Concurrent race between Workstation A (Shelf A) and Workstation B (Shelf B) via
  // initializeCloudAccountAtomically -> ONLY ONE wins atomically, loser exits cleanly, 100% consistent cross-collection state!
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v9_init_race';
    const sdk = harness.createSdkForUser(uid);

    const [resA, resB] = await Promise.all([
      initializeCloudAccountAtomically({
        db: dummyDb,
        userId: uid,
        workstationId: 'Mac Mini M4 (Desktop)',
        spools: [
          {
            ...toSpoolInputFromRecord(
              createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Shelf A' })
            ),
            id: 'ws_a_spool_1',
          },
        ],
        locations: [{ id: 'shelf_a', name: 'Shelf A', category: 'shelf', slotCount: 0, subtitle: 'WS A' }],
        p3cSlotMap: createSampleSlotMap('ws_a_spool_1', null),
        sdk,
      }),
      initializeCloudAccountAtomically({
        db: dummyDb,
        userId: uid,
        workstationId: 'Windows Workshop PC',
        spools: [
          {
            ...toSpoolInputFromRecord(
              createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', location: 'Shelf B' })
            ),
            id: 'ws_b_spool_2',
          },
        ],
        locations: [{ id: 'shelf_b', name: 'Shelf B', category: 'shelf', slotCount: 0, subtitle: 'WS B' }],
        p3cSlotMap: createSampleSlotMap('ws_b_spool_2', null),
        sdk,
      }),
    ]);

    const winners = [resA, resB].filter((r) => r.initialized);
    const losers = [resA, resB].filter((r) => !r.initialized);
    assert.equal(winners.length, 1, 'Exactly ONE workstation must win atomic initialisation');
    assert.equal(losers.length, 1, 'Competing workstation must exit cleanly without writing');
    assert.equal(harness.getCollectionSnapshot('spools').size, 1);
    assert.equal(harness.getCollectionSnapshot('locations').size, 1);
    assert.equal(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).size, 1);
    assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);

    // Verify persisted spool, location, and P3C slot ALL belong to the single winning workstation!
    const persistedSpool = Array.from(harness.getCollectionSnapshot('spools').values())[0];
    const persistedLoc = Array.from(harness.getCollectionSnapshot('locations').values())[0];
    const persistedP3C = harness.getRawDoc('p3cSlotMaps', uid);
    const persistedSpoolId = Array.from(harness.getCollectionSnapshot('spools').keys())[0];
    assert.equal(persistedSpool.location, persistedLoc.name, 'Spool location MUST match persisted location from same owner');
    assert.equal(persistedP3C?.slotT1, persistedSpoolId, 'P3C slot MUST reference persisted spool from same owner');
  }
});

test('Audit v9 #4 (Retired Physical Spool-Code Same-ID Reactivation): blocks ordinary creation/update/import under both different AND same doc ID, enforces rules guard, and allows only explicit authorised recovery', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v9_retired_same_id';
  const sdk = harness.createSdkForUser(uid);

  // 1. Create SPL-0001 under spool_0001, then delete it -> lock is retired (active: false, spoolId: spool_0001)
  await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    expectedActiveSessionId: '',
    ops: [
      {
        type: 'set',
        collection: 'spools',
        id: 'spool_0001',
        data: {
          ...toSpoolInputFromRecord(
            createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf', remainingWeightG: 600 })
          ),
          userId: uid,
          createdAt: sdk.serverTimestamp(),
          updatedAt: sdk.serverTimestamp(),
        },
      },
    ],
  });
  await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    expectedActiveSessionId: '',
    ops: [{ type: 'delete', collection: 'spools', id: 'spool_0001' }],
  });

  const lockId = makeSpoolCodeLockId(uid, '', normalizeSpoolCodeKey('SPL-0001'));
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.active, false);
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.spoolId, 'spool_0001');
  assert.equal(harness.getCollectionSnapshot('spools').size, 0);
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);

  // 2. Ordinary recreation under DIFFERENT doc ID -> rejected with RetiredSpoolCodeError (ZERO writes)
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        expectedActiveSessionId: '',
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_other_id',
            data: {
              ...toSpoolInputFromRecord(
                createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf' })
              ),
              userId: uid,
              createdAt: sdk.serverTimestamp(),
              updatedAt: sdk.serverTimestamp(),
            },
          },
        ],
      }),
    (err: unknown) => err instanceof RetiredSpoolCodeError && err.retiredSpoolId === 'spool_0001'
  );
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.active, false);

  // 3. Exact Audit v9 #4 Repro: ordinary recreation under SAME original doc ID (spool_0001) -> REJECTED!
  await assert.rejects(
    () =>
      commitCloudMutationWithRevision({
        db: dummyDb,
        userId: uid,
        sdk,
        expectedActiveSessionId: '',
        ops: [
          {
            type: 'set',
            collection: 'spools',
            id: 'spool_0001',
            data: {
              ...toSpoolInputFromRecord(
                createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf' })
              ),
              userId: uid,
              createdAt: sdk.serverTimestamp(),
              updatedAt: sdk.serverTimestamp(),
            },
          },
        ],
      }),
    (err: unknown) => err instanceof RetiredSpoolCodeError && err.retiredSpoolId === 'spool_0001'
  );
  assert.equal(harness.getCollectionSnapshot('spools').size, 0, 'Retired spool MUST NOT be recreated by ordinary set');
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.active, false, 'Lock MUST remain retired');
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);

  // 4. Direct rules-harness bypass attempting to flip lock active: false -> true WITHOUT recreating spool_0001 -> PERMISSION_DENIED!
  const rawBypassBatch = sdk.writeBatch(dummyDb);
  const existingReg = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)!;
  rawBypassBatch.update(sdk.doc(dummyDb, SPOOL_CODE_LOCKS_COLLECTION, lockId), {
    active: true,
    updatedAt: sdk.serverTimestamp(),
  });
  rawBypassBatch.set(sdk.doc(dummyDb, DATASET_REGISTRY_COLLECTION, uid), {
    ...existingReg,
    revision: 3,
    updatedAt: sdk.serverTimestamp(),
  });
  await assert.rejects(
    () => rawBypassBatch.commit(),
    (err: unknown) => err instanceof Error && /PERMISSION_DENIED/.test(err.message)
  );
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.active, false);
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);

  // 5. Explicit authorised recovery succeeds atomically, recreates spool_0001, reactivates lock, and advances revision!
  const recoveryRes = await commitCloudMutationWithRevision({
    db: dummyDb,
    userId: uid,
    sdk,
    expectedActiveSessionId: '',
    authorizedRetiredSpoolRecovery: {
      spoolId: 'spool_0001',
      spoolCode: 'SPL-0001',
      reason: 'Operator verified accidental deletion and approved physical spool recovery',
    },
    ops: [
      {
        type: 'set',
        collection: 'spools',
        id: 'spool_0001',
        data: {
          ...toSpoolInputFromRecord(
            createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf', remainingWeightG: 600 })
          ),
          userId: uid,
          createdAt: sdk.serverTimestamp(),
          updatedAt: sdk.serverTimestamp(),
        },
      },
    ],
  });
  assert.equal(recoveryRes.newRevision, 3);
  assert.equal(harness.getCollectionSnapshot('spools').size, 1);
  assert.equal(harness.getRawDoc('spools', 'spool_0001')?.spoolCode, 'SPL-0001');
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.active, true);
  assert.equal(harness.getRawDoc(SPOOL_CODE_LOCKS_COLLECTION, lockId)?.spoolId, 'spool_0001');
});

// ===========================================================================
// Audit v10 Permanent Regression Tests — CSV Data Fidelity & Initialisation
// ===========================================================================

test('Audit v10 #1A (Unchanged 118-Spool CSV Round-Trip): exportSpoolsToCsv -> parseSpoolsFromCsv -> executeCloudCsvImport preserves all 118 lastDriedDate, enteredDate, and finishedDate values verbatim', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v10_roundtrip_118';
  const sdk = harness.createSdkForUser(uid);

  const initialSpools: Array<SpoolInput & { id: string }> = Array.from({ length: 118 }, (_, i) => {
    const n = i + 1;
    const isFinishedWithDate = n === 118;
    const isFinishedWithNullDate = n === 117;
    const base = createSampleSpool(n, {
      userId: uid,
      spoolCode: `SPL-${String(n).padStart(4, '0')}`,
      brand: n % 2 === 0 ? 'Prusament' : 'Bambu Labs',
      material: n % 3 === 0 ? 'PETG' : 'PLA Matte',
      colorName: n === 5 ? 'Charcoal, "Matte"' : `Color ${n}`,
      colorHex: n % 2 === 0 ? '#EA580C' : '#18181B',
      location: isFinishedWithDate || isFinishedWithNullDate ? 'Finished' : 'Printer Shelf',
      status: isFinishedWithDate || isFinishedWithNullDate ? 2 : 1,
      remainingWeightG: isFinishedWithDate || isFinishedWithNullDate ? 0 : 400 + (n % 500),
      initialWeightG: 1000,
      emptySpoolWeightG: 250,
      nozzleTempC: n % 3 === 0 ? '240-250' : '205-220',
      bedTempC: n % 3 === 0 ? '80' : '55',
      notes: n === 10 ? 'Line 1 note\nLine 2 detail, "quoted"' : `Spool note #${n}`,
      lastModifiedByDevice: n % 2 === 0 ? 'Windows Workshop PC' : 'Mac Mini M4 (Desktop)',
      lastDriedDate: n % 2 === 0 ? '2026-12-01T14:30:00.000Z' : '2026-11-20',
      enteredDate: `2026-10-${String((n % 28) + 1).padStart(2, '0')}`,
      finishedDate: isFinishedWithDate ? '2026-12-12' : null,
    });
    return {
      ...toSpoolInputFromRecord(base),
      id: `orig_118_${String(n).padStart(4, '0')}`,
    };
  });

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: initialSpools,
    locations: [{ id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(initRes.initialized, true);
  if (initRes.initialized) {
    assert.equal(initRes.spoolCount, 118, 'All 118 spools must initialise without truncation');
  }

  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const liveBefore = await backend.listUserSpools(uid);
  assert.equal(liveBefore.length, 118);

  const beforeByCode = new Map(liveBefore.map((s) => [s.spoolCode, s]));
  assert.equal(beforeByCode.get('SPL-0118')?.finishedDate, '2026-12-12');
  assert.equal(beforeByCode.get('SPL-0117')?.finishedDate, null);

  // Export -> Parse -> Merge via actual production exporter, parser, and cloud import adapter
  const exportedCsv = exportSpoolsToCsv(liveBefore);
  const parsed = parseSpoolsFromCsv(exportedCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsed.errors, [], 'Unchanged exported CSV must parse with zero errors');
  assert.equal(parsed.spools.length, 118, 'Parsed CSV must contain exactly 118 spools (no multiline splitting)');
  assert.ok(parsed.presentFields.includes('lastDriedDate'));
  assert.ok(parsed.presentFields.includes('enteredDate'));
  assert.ok(parsed.presentFields.includes('finishedDate'));

  // Intentionally omit explicit `providedFields` to prove automatic Symbol tracking works
  const mergeRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsed.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });

  assert.equal(mergeRes.success, true, `Round-trip CSV merge must succeed: ${mergeRes.error}`);
  assert.equal(mergeRes.strategy, 'in_place_atomic_merge');
  assert.equal(mergeRes.updatedCount, 118);
  assert.equal(mergeRes.createdCount, 0);
  assert.equal(mergeRes.totalActiveSpools, 118);

  const liveAfter = await backend.listUserSpools(uid);
  assert.equal(liveAfter.length, 118);

  for (const after of liveAfter) {
    const before = beforeByCode.get(after.spoolCode)!;
    assert.ok(before, `Expected original spool for ${after.spoolCode}`);
    assert.equal(after.id, before.id, `Doc ID for ${after.spoolCode} must be preserved`);
    assert.equal(after.lastDriedDate, before.lastDriedDate, `lastDriedDate for ${after.spoolCode} must NOT be reset`);
    assert.equal(after.enteredDate, before.enteredDate, `enteredDate for ${after.spoolCode} must NOT be reset`);
    assert.equal(after.finishedDate, before.finishedDate, `finishedDate for ${after.spoolCode} must NOT change`);
    assert.equal(after.remainingWeightG, before.remainingWeightG);
    assert.equal(after.location, before.location);
    assert.equal(after.notes, before.notes);
    assert.equal(after.colorName, before.colorName);
    assert.equal(after.colorHex, before.colorHex);
    assert.equal(after.nozzleTempC, before.nozzleTempC);
    assert.equal(after.bedTempC, before.bedTempC);
  }

  assert.equal(
    liveAfter.find((s) => s.spoolCode === 'SPL-0118')?.finishedDate,
    '2026-12-12',
    'Existing finishedDate 2026-12-12 MUST remain 2026-12-12 (never replaced with today)'
  );
  assert.equal(
    liveAfter.find((s) => s.spoolCode === 'SPL-0117')?.finishedDate,
    null,
    'Existing null finishedDate MUST remain null (never stamped with today)'
  );

  // Confirm zero locks were retired
  const locks = Array.from(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).values());
  assert.equal(locks.length, 118);
  assert.equal(locks.filter((l) => l.active === false).length, 0);
});

test('Audit v10 #1B (Legacy & Partial CSV Preservation): legacy CSV without date columns and partial-column CSV updates preserve all omitted historical dates and attributes', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v10_partial_legacy';
  const sdk = harness.createSdkForUser(uid);

  const seedSpools: Array<SpoolInput & { id: string }> = [
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(1, {
          userId: uid,
          spoolCode: 'SPL-0001',
          brand: 'Prusament',
          material: 'PETG',
          colorName: 'Prusa Orange',
          colorHex: '#EA580C',
          location: 'Long Shelf',
          status: 1,
          remainingWeightG: 750,
          initialWeightG: 1000,
          emptySpoolWeightG: 205,
          nozzleTempC: '240-250',
          bedTempC: '80-85',
          notes: 'Original custom calibration note',
          lastDriedDate: '2026-11-18T09:00:00.000Z',
          enteredDate: '2026-08-14',
          finishedDate: null,
        })
      ),
      id: 'sp_keep_1',
    },
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(2, {
          userId: uid,
          spoolCode: 'SPL-0002',
          brand: 'Polymaker',
          material: 'ASA',
          colorName: 'Signal Red',
          colorHex: '#DC2626',
          location: 'Finished',
          status: 2,
          remainingWeightG: 0,
          initialWeightG: 750,
          emptySpoolWeightG: 145,
          nozzleTempC: '250-260',
          bedTempC: '100',
          notes: 'Finished enclosure roll',
          lastDriedDate: '2026-12-02',
          enteredDate: '2026-09-01',
          finishedDate: '2026-12-12',
        })
      ),
      id: 'sp_keep_2',
    },
  ];

  await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: seedSpools,
    locations: [
      { id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' },
      { id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' },
    ],
    sdk,
  });

  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });

  // 1. Legacy 15-column CSV export (NO Last Dried Date / Entered Date / Finished Date columns)
  const legacyCsv = [
    'Spool Code,Brand,Material,Color,Color Hex,Location,Status,Remaining Weight (g),Initial Weight (g),Empty Spool Tare (g),Diameter (mm),Nozzle Temp (C),Bed Temp (C),Notes,Last Modified By',
    'SPL-0001,Prusament,PETG,Prusa Orange,#EA580C,Long Shelf,1,750,1000,205,1.75,240-250,80-85,Original custom calibration note,Mac Mini M4 (Desktop)',
    'SPL-0002,Polymaker,ASA,Signal Red,#DC2626,Finished,2,0,750,145,1.75,250-260,100,Finished enclosure roll,Mac Mini M4 (Desktop)',
  ].join('\n');

  const parsedLegacy = parseSpoolsFromCsv(legacyCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsedLegacy.errors, []);
  assert.equal(parsedLegacy.presentFields.includes('lastDriedDate'), false);
  assert.equal(parsedLegacy.presentFields.includes('enteredDate'), false);
  assert.equal(parsedLegacy.presentFields.includes('finishedDate'), false);

  const legacyRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedLegacy.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });
  assert.equal(legacyRes.success, true);

  let live = await backend.listUserSpools(uid);
  let sp1 = live.find((s) => s.spoolCode === 'SPL-0001')!;
  let sp2 = live.find((s) => s.spoolCode === 'SPL-0002')!;
  assert.equal(sp1.lastDriedDate, '2026-11-18T09:00:00.000Z');
  assert.equal(sp1.enteredDate, '2026-08-14');
  assert.equal(sp2.lastDriedDate, '2026-12-02');
  assert.equal(sp2.enteredDate, '2026-09-01');
  assert.equal(sp2.finishedDate, '2026-12-12', 'Legacy CSV without Finished Date must preserve 2026-12-12');

  // 2. Partial-column CSV updating ONLY Remaining Weight (g) on SPL-0001
  const weightOnlyCsv = [
    'Spool Code,Remaining Weight (g)',
    'SPL-0001,425',
  ].join('\n');
  const parsedWeightOnly = parseSpoolsFromCsv(weightOnlyCsv, 'Windows Laptop (Printer Room)');
  assert.deepEqual(parsedWeightOnly.errors, []);
  assert.deepEqual(parsedWeightOnly.presentFields, ['spoolCode', 'remainingWeightG']);

  const weightRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedWeightOnly.spools,
    replaceExisting: false,
    currentDevice: 'Windows Laptop (Printer Room)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });
  assert.equal(weightRes.success, true);

  live = await backend.listUserSpools(uid);
  sp1 = live.find((s) => s.spoolCode === 'SPL-0001')!;
  assert.equal(sp1.id, 'sp_keep_1');
  assert.equal(sp1.remainingWeightG, 425, 'Explicit Remaining Weight (g) must update');
  assert.equal(sp1.brand, 'Prusament', 'Omitted Brand must be preserved');
  assert.equal(sp1.material, 'PETG', 'Omitted Material must be preserved');
  assert.equal(sp1.colorName, 'Prusa Orange', 'Omitted Color must be preserved');
  assert.equal(sp1.colorHex, '#EA580C', 'Omitted Color Hex must be preserved');
  assert.equal(sp1.location, 'Long Shelf', 'Omitted Location must be preserved');
  assert.equal(sp1.initialWeightG, 1000, 'Omitted Initial Weight must be preserved');
  assert.equal(sp1.emptySpoolWeightG, 205, 'Omitted Empty Spool Tare must be preserved');
  assert.equal(sp1.nozzleTempC, '240-250', 'Omitted Nozzle Temp must be preserved');
  assert.equal(sp1.bedTempC, '80-85', 'Omitted Bed Temp must be preserved');
  assert.equal(sp1.notes, 'Original custom calibration note', 'Omitted Notes must be preserved');
  assert.equal(sp1.lastDriedDate, '2026-11-18T09:00:00.000Z', 'Omitted Last Dried Date must be preserved');
  assert.equal(sp1.enteredDate, '2026-08-14', 'Omitted Entered Date must be preserved');

  // 3. Partial-column CSV explicitly replacing Last Dried Date vs explicitly clearing it (while Entered Date stays omitted)
  const updateDriedCsv = 'Spool Code,Last Dried Date\nSPL-0001,2026-12-10';
  const parsedDried = parseSpoolsFromCsv(updateDriedCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsedDried.errors, []);
  await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedDried.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });
  sp1 = (await backend.listUserSpools(uid)).find((s) => s.spoolCode === 'SPL-0001')!;
  assert.equal(sp1.lastDriedDate, '2026-12-10', 'Explicit Last Dried Date replacement must apply');
  assert.equal(sp1.enteredDate, '2026-08-14', 'Omitted Entered Date must remain intact');

  // Explicit blank cell in supplied Last Dried Date column clears lastDriedDate while leaving omitted columns intact
  const clearDriedCsv = 'Spool Code,Last Dried Date\nSPL-0001,';
  const parsedClearDried = parseSpoolsFromCsv(clearDriedCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsedClearDried.errors, []);
  await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedClearDried.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });
  sp1 = (await backend.listUserSpools(uid)).find((s) => s.spoolCode === 'SPL-0001')!;
  assert.equal(sp1.lastDriedDate, null, 'Explicit blank cell in supplied column clears lastDriedDate');
  assert.equal(sp1.enteredDate, '2026-08-14', 'Omitted Entered Date still preserved');
  assert.equal(sp1.notes, 'Original custom calibration note', 'Omitted Notes still preserved');
});

test('Audit v10 #2A (RFC-4180 Multiline Notes, Embedded Commas, Escaped Quotes, CRLF & UTF-8 BOM): exporting and parsing a single multiline spool produces exactly 1 spool with exact text preserved', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v10_multiline';
  const sdk = harness.createSdkForUser(uid);

  const multilineNote = 'Line 1: Dry at 65C, store sealed\nLine 2: Use "High Flow" profile\r\nLine 3: Final check';
  const trickyColor = 'Galaxy Black, "Sparkle"';

  const singleSpool = createSampleSpool(1, {
    id: 'sp_multiline_1',
    userId: uid,
    spoolCode: 'SPL-0001',
    brand: 'Prusament',
    material: 'PETG',
    colorName: trickyColor,
    colorHex: '#18181B',
    location: 'Printer Shelf',
    status: 1,
    remainingWeightG: 640,
    notes: multilineNote,
    lastDriedDate: '2026-12-05',
    enteredDate: '2026-10-20',
    finishedDate: null,
  });

  await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: [{ ...toSpoolInputFromRecord(singleSpool), id: 'sp_multiline_1' }],
    locations: [{ id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });

  // Export single spool -> prepend UTF-8 BOM -> parse -> verify EXACTLY 1 spool (NEVER 2!)
  const exported = exportSpoolsToCsv([singleSpool]);
  const withBom = `\uFEFF${exported}`;
  const parsed = parseSpoolsFromCsv(withBom, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.spools.length, 1, 'Multiline quoted note MUST produce exactly 1 spool (never fictitious rows)');
  assert.equal(parsed.spools[0].spoolCode, 'SPL-0001');
  assert.equal(parsed.spools[0].notes, multilineNote);
  assert.equal(parsed.spools[0].colorName, trickyColor);
  assert.equal(parsed.spools[0].lastDriedDate, '2026-12-05');
  assert.equal(parsed.spools[0].enteredDate, '2026-10-20');

  // Also test CRLF record separators between header and data row
  const crlfCsv = `\uFEFF${exported.replace(/\n(?=SPL-0001,)/, '\r\n')}`;
  const parsedCrlf = parseSpoolsFromCsv(crlfCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsedCrlf.errors, []);
  assert.equal(parsedCrlf.spools.length, 1);
  assert.equal(parsedCrlf.spools[0].notes, multilineNote);

  // Merge round-trip into Firestore and verify exact 1-spool inventory
  const mergeRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedCrlf.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 1, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: '',
    backendKind: 'production',
    sdk,
  });
  assert.equal(mergeRes.success, true);
  assert.equal(mergeRes.totalActiveSpools, 1);

  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const liveAfter = await backend.listUserSpools(uid);
  assert.equal(liveAfter.length, 1);
  assert.equal(liveAfter[0].id, 'sp_multiline_1');
  assert.equal(liveAfter[0].notes, multilineNote);
  assert.equal(liveAfter[0].colorName, trickyColor);
  assert.equal(liveAfter[0].lastDriedDate, '2026-12-05');
  assert.equal(liveAfter[0].enteredDate, '2026-10-20');
});

test('Audit v10 #2B (Malformed CSV Rejection): unclosed quotes, invalid quote placement, column-count mismatch, and invalid dates/weights produce actionable errors and ZERO Firestore writes', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v10_malformed';
  const sdk = harness.createSdkForUser(uid);

  await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: [
      { ...toSpoolInputFromRecord(createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', location: 'Printer Shelf' })), id: 'sp_1' },
      { ...toSpoolInputFromRecord(createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', location: 'Printer Shelf' })), id: 'sp_2' },
    ],
    locations: [{ id: 'printer_shelf', name: 'Printer Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });

  const malformedCases: Array<{ label: string; csv: string; errorPattern: RegExp }> = [
    {
      label: 'unclosed quotation mark',
      csv: 'Spool Code,Brand,Notes\nSPL-0001,Bambu Labs,"Forgot to close quote\nSPL-0002,Prusament,Next line',
      errorPattern: /unclosed quotation mark/i,
    },
    {
      label: 'unexpected character after closing quote',
      csv: 'Spool Code,Brand,Notes\nSPL-0001,Bambu Labs,"Hello"world',
      errorPattern: /unexpected character/i,
    },
    {
      label: 'unescaped quote inside unquoted field',
      csv: 'Spool Code,Brand,Notes\nSPL-0001,Bambu Labs,Bad"Quote',
      errorPattern: /unescaped quotation mark/i,
    },
    {
      label: 'extra unquoted comma causing column overflow',
      csv: 'Spool Code,Brand,Material,Notes\nSPL-0001,Bambu Labs,PLA,Comma,without,quotes',
      errorPattern: /found 6 columns, expected 4/i,
    },
    {
      label: 'truncated row with too few columns',
      csv: 'Spool Code,Brand,Material,Notes\nSPL-0001,Bambu Labs',
      errorPattern: /found 2 columns, expected 4/i,
    },
    {
      label: 'invalid date format in Last Dried Date',
      csv: 'Spool Code,Last Dried Date\nSPL-0001,not-a-valid-date',
      errorPattern: /Invalid date/i,
    },
    {
      label: 'invalid non-numeric remaining weight',
      csv: 'Spool Code,Remaining Weight (g)\nSPL-0001,not-a-weight',
      errorPattern: /Invalid numeric value/i,
    },
  ];

  for (const tc of malformedCases) {
    const parsed = parseSpoolsFromCsv(tc.csv, 'Mac Mini M4 (Desktop)');
    assert.ok(parsed.errors.length > 0, `Expected validation error for: ${tc.label}`);
    assert.match(parsed.errors[0], tc.errorPattern, `Expected actionable error for: ${tc.label}`);
    assert.equal(parsed.spools.length, 0, `Malformed CSV (${tc.label}) must return 0 spools`);

    await assert.rejects(
      () =>
        executeCloudCsvImport({
          db: dummyDb,
          userId: uid,
          emailVerified: true,
          newSpools: parsed.spools,
          csvParseErrors: parsed.errors,
          replaceExisting: false,
          currentDevice: 'Mac Mini M4 (Desktop)',
          currentUsageLog: [],
          currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
          currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
          expectedActiveSessionId: '',
          backendKind: 'production',
          sdk,
        }),
      /CSV import rejected/i
    );
  }

  // Confirm ZERO Firestore mutations occurred across all 7 malformed attempts
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 1);
  assert.equal(harness.getCollectionSnapshot('spools').size, 2);
});

test('Audit v10 #3 (Initialisation Above 100 Spools): initialises 118 spools atomically without truncation and cleanly aborts with ZERO writes when >450-write single-transaction budget is exceeded', async () => {
  // Sub-case 1: 118 spools (above the old silent 100-spool slice) commits ALL 118 spools atomically
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v10_init_118';
    const sdk = harness.createSdkForUser(uid);

    const spools118: Array<SpoolInput & { id: string }> = Array.from({ length: 118 }, (_, i) => ({
      ...toSpoolInputFromRecord(
        createSampleSpool(i + 1, {
          userId: uid,
          spoolCode: `SPL-${String(i + 1).padStart(4, '0')}`,
          location: 'Long Shelf',
        })
      ),
      id: `init_118_${i + 1}`,
    }));

    const res = await initializeCloudAccountAtomically({
      db: dummyDb,
      userId: uid,
      workstationId: 'Mac Mini M4 (Desktop)',
      spools: spools118,
      locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
      sdk,
    });

    assert.equal(res.initialized, true);
    if (res.initialized) {
      assert.equal(res.spoolCount, 118);
      assert.equal(res.newRevision, 1);
      assert.equal(res.verifiedIntegrity, true);
    }
    assert.equal(harness.getCollectionSnapshot('spools').size, 118, 'Must persist ALL 118 spools (never truncated to 100)');
    assert.equal(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).size, 118);
    assert.equal(harness.getRawDoc('spoolCounters', uid)?.highestSpoolNumber, 118);
  }

  // Sub-case 2: 230 spools (230*2 + 1 + 3 = 464 writes > 450 budget) aborts cleanly with ZERO writes — NEVER truncates!
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v10_init_230_budget';
    const sdk = harness.createSdkForUser(uid);

    const spools230: Array<SpoolInput & { id: string }> = Array.from({ length: 230 }, (_, i) => ({
      ...toSpoolInputFromRecord(
        createSampleSpool(i + 1, {
          userId: uid,
          spoolCode: `SPL-${String(i + 1).padStart(4, '0')}`,
          location: 'Long Shelf',
        })
      ),
      id: `init_230_${i + 1}`,
    }));

    await assert.rejects(
      () =>
        initializeCloudAccountAtomically({
          db: dummyDb,
          userId: uid,
          workstationId: 'Mac Mini M4 (Desktop)',
          spools: spools230,
          locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
          sdk,
        }),
      (err: unknown) => err instanceof AtomicTransactionBudgetExceededError && err.maxWrites === 450
    );

    assert.equal(harness.getCollectionSnapshot('spools').size, 0, 'Budget overflow must commit ZERO spools (never truncate)');
    assert.equal(harness.getCollectionSnapshot('locations').size, 0);
    assert.equal(harness.getCollectionSnapshot(SPOOL_CODE_LOCKS_COLLECTION).size, 0);
    assert.equal(harness.getCollectionSnapshot(DATASET_REGISTRY_COLLECTION).size, 0);
  }
});

// ---------------------------------------------------------------------------
// Audit v11 — Permanent Regression Tests (Strict CSV Validation)
// ---------------------------------------------------------------------------

test('Audit v11 #1 (Out-of-Range Numerical Validation & Legitimate Zero-Weight Preservation): rejects -17g, 10001g, and out-of-range numeric fields before clamping/mutation while preserving legitimate 0g', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v11_numeric_validation';
  const sdk = harness.createSdkForUser(uid);

  const initialSpools: Array<SpoolInput & { id: string }> = [
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(1, {
          userId: uid,
          spoolCode: 'SPL-0001',
          remainingWeightG: 800,
          initialWeightG: 1000,
          emptySpoolWeightG: 200,
          diameterMm: 1.75,
          status: 1,
          finishedDate: null,
          enteredDate: '2026-01-10',
          lastDriedDate: '2026-03-01',
          location: 'Long Shelf',
        })
      ),
      id: 'spool_v11_1',
    },
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(2, {
          userId: uid,
          spoolCode: 'SPL-0002',
          remainingWeightG: 500,
          initialWeightG: 1000,
          emptySpoolWeightG: 200,
          diameterMm: 1.75,
          status: 1,
          finishedDate: null,
          location: 'Long Shelf',
        })
      ),
      id: 'spool_v11_2',
    },
  ];

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: initialSpools,
    locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(initRes.initialized, true);

  const runMerge = (
    newSpools: SpoolInput[],
    opts?: { providedFields?: readonly import('./filamentLogic').CsvSpoolField[]; csvParseErrors?: readonly string[] }
  ) =>
    executeCloudCsvImport({
      db: dummyDb,
      userId: uid,
      emailVerified: true,
      newSpools,
      replaceExisting: false,
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      expectedActiveSessionId: '',
      providedFields: opts?.providedFields,
      csvParseErrors: opts?.csvParseErrors,
      backendKind: 'production',
      sdk,
    });

  const assertUnchangedInFirestore = (context: string) => {
    const reg = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid);
    assert.equal(reg?.revision, 1, `${context}: Firestore revision must remain 1 (zero writes)`);
    const s1 = harness.getRawDoc('spools', 'spool_v11_1');
    const s2 = harness.getRawDoc('spools', 'spool_v11_2');
    assert.equal(s1?.remainingWeightG, 800, `${context}: SPL-0001 must remain 800g`);
    assert.equal(s1?.status, 1, `${context}: SPL-0001 must remain active (status 1)`);
    assert.equal(s1?.finishedDate ?? null, null, `${context}: SPL-0001 finishedDate must remain null`);
    assert.equal(s2?.remainingWeightG, 500, `${context}: SPL-0002 must remain 500g`);
  };

  // Exact Audit v11 repro 1: negative remaining weight (-17g) must NOT clamp to 0 or mark finished
  const negativeWeightCsv = 'Spool Code,Remaining Weight (g)\nSPL-0001,-17g';
  const parsedNeg = parseSpoolsFromCsv(negativeWeightCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedNeg.spools.length, 0, 'Negative weight CSV must yield zero parsed spools');
  assert.ok(parsedNeg.errors.length >= 1, 'Negative weight CSV must report validation errors');
  assert.match(parsedNeg.errors[0], /row 1/i);
  assert.match(parsedNeg.errors[0], /-17g/i);
  assert.match(parsedNeg.errors[0], /0g.*10000g/i);

  await assert.rejects(
    () => runMerge(parsedNeg.spools, { providedFields: parsedNeg.presentFields, csvParseErrors: parsedNeg.errors }),
    (err: unknown) => err instanceof CsvValidationError && err.errors.length >= 1
  );
  assertUnchangedInFirestore('Negative -17g CSV');

  // Exact Audit v11 repro 2: over-maximum remaining weight (10001g) must NOT silently reduce to 10000g
  const overMaxWeightCsv = 'Spool Code,Remaining Weight (g)\nSPL-0001,10001g';
  const parsedOverMax = parseSpoolsFromCsv(overMaxWeightCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedOverMax.spools.length, 0);
  assert.ok(parsedOverMax.errors.length >= 1);
  assert.match(parsedOverMax.errors[0], /row 1/i);
  assert.match(parsedOverMax.errors[0], /10001g/i);

  await assert.rejects(
    () =>
      runMerge(parsedOverMax.spools, {
        providedFields: parsedOverMax.presentFields,
        csvParseErrors: parsedOverMax.errors,
      }),
    (err: unknown) => err instanceof CsvValidationError
  );
  assertUnchangedInFirestore('Over-max 10001g CSV');

  // Additional constrained CSV numeric inputs: fractional negative (-0.1g), 25 kg (25000g), initial weight, empty spool weight, diameter, temperatures
  const invalidCsvCases: Array<{ label: string; csv: string; pattern: RegExp }> = [
    { label: 'Fractional negative (-0.1g)', csv: 'Spool Code,Remaining Weight (g)\nSPL-0001,-0.1g', pattern: /row 1/i },
    { label: 'Excessive kg weight (25 kg)', csv: 'Spool Code,Remaining Weight (g)\nSPL-0001,25 kg', pattern: /row 1/i },
    { label: 'Initial weight below minimum (50g)', csv: 'Spool Code,Initial Weight (g)\nSPL-0001,50', pattern: /Initial Weight/i },
    { label: 'Initial weight above maximum (10001g)', csv: 'Spool Code,Initial Weight (g)\nSPL-0001,10001', pattern: /Initial Weight/i },
    { label: 'Negative empty spool tare (-5g)', csv: 'Spool Code,Empty Spool Weight (g)\nSPL-0001,-5', pattern: /Empty Spool Weight/i },
    { label: 'Over-max empty spool tare (2001g)', csv: 'Spool Code,Empty Spool Weight (g)\nSPL-0001,2001', pattern: /Empty Spool Weight/i },
    { label: 'Diameter below minimum (0.5mm)', csv: 'Spool Code,Diameter (mm)\nSPL-0001,0.5', pattern: /Diameter/i },
    { label: 'Diameter above maximum (6mm)', csv: 'Spool Code,Diameter (mm)\nSPL-0001,6', pattern: /Diameter/i },
    { label: 'Negative nozzle temp (-10)', csv: 'Spool Code,Nozzle Temp (C)\nSPL-0001,-10', pattern: /Nozzle Temp/i },
    { label: 'Over-max nozzle temp (600)', csv: 'Spool Code,Nozzle Temp (C)\nSPL-0001,600', pattern: /Nozzle Temp/i },
    { label: 'Over-max bed temp (250)', csv: 'Spool Code,Bed Temp (C)\nSPL-0001,250', pattern: /Bed Temp/i },
    { label: 'Inverted temp range (220-190)', csv: 'Spool Code,Nozzle Temp (C)\nSPL-0001,220-190', pattern: /Nozzle Temp/i },
  ];

  for (const tc of invalidCsvCases) {
    const parsed = parseSpoolsFromCsv(tc.csv, 'Mac Mini M4 (Desktop)');
    assert.equal(parsed.spools.length, 0, `${tc.label}: must produce zero spools`);
    assert.ok(parsed.errors.length >= 1, `${tc.label}: must produce validation error`);
    assert.match(parsed.errors[0], tc.pattern, `${tc.label}: error must identify offending field/row`);
  }

  // Multi-row all-or-nothing check: row 1 valid (600g), row 2 invalid (-17g) -> ENTIRE import blocked!
  const mixedCsv = 'Spool Code,Remaining Weight (g)\nSPL-0001,600\nSPL-0002,-17g';
  const parsedMixed = parseSpoolsFromCsv(mixedCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedMixed.spools.length, 0, 'Any invalid row must block the entire CSV import');
  assert.ok(parsedMixed.errors.some((e) => /row 2/i.test(e) && /-17g/i.test(e)));
  await assert.rejects(
    () => runMerge(parsedMixed.spools, { providedFields: parsedMixed.presentFields, csvParseErrors: parsedMixed.errors }),
    (err: unknown) => err instanceof CsvValidationError
  );
  assertUnchangedInFirestore('Mixed valid+invalid multi-row CSV');

  // Direct programmatic executeCloudCsvImport guard (bypassing parseSpoolsFromCsv) must ALSO reject out-of-range values before sanitisation!
  const directInvalidPayloads: Array<{ label: string; override: Partial<SpoolInput> }> = [
    { label: 'direct remainingWeightG=-17', override: { remainingWeightG: -17 } },
    { label: 'direct remainingWeightG=10001', override: { remainingWeightG: 10001 } },
    { label: 'direct initialWeightG=50', override: { initialWeightG: 50 } },
    { label: 'direct initialWeightG=10001', override: { initialWeightG: 10001 } },
    { label: 'direct emptySpoolWeightG=-5', override: { emptySpoolWeightG: -5 } },
    { label: 'direct emptySpoolWeightG=2001', override: { emptySpoolWeightG: 2001 } },
    { label: 'direct diameterMm=0.5', override: { diameterMm: 0.5 } },
    { label: 'direct diameterMm=6', override: { diameterMm: 6 } },
    { label: 'direct nozzleTempC=600', override: { nozzleTempC: '600' } },
    { label: 'direct bedTempC=250', override: { bedTempC: '250' } },
  ];

  for (const tc of directInvalidPayloads) {
    const baseInput = toSpoolInputFromRecord(
      createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', remainingWeightG: 600 })
    );
    await assert.rejects(
      () => runMerge([{ ...baseInput, ...tc.override }]),
      (err: unknown) => err instanceof CsvValidationError && err.errors.some((e) => /row 1/i.test(e)),
      `${tc.label}: executeCloudCsvImport must throw CsvValidationError`
    );
    assertUnchangedInFirestore(tc.label);
  }

  // Legitimate zero-weight handling MUST remain preserved: 0g transitions active spool to finished (status 2) with finishedDate
  const legitimateZeroCsv = 'Spool Code,Remaining Weight (g)\nSPL-0001,0g';
  const parsedZero = parseSpoolsFromCsv(legitimateZeroCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedZero.errors.length, 0, 'Legitimate 0g weight must parse without errors');
  assert.equal(parsedZero.spools.length, 1);
  assert.equal(parsedZero.spools[0].remainingWeightG, 0);

  const zeroMergeRes = await runMerge(parsedZero.spools, {
    providedFields: parsedZero.presentFields,
    csvParseErrors: parsedZero.errors,
  });
  assert.equal(zeroMergeRes.success, true);
  assert.equal(zeroMergeRes.updatedCount, 1);
  assert.equal(harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid)?.revision, 2);

  const finishedS1 = harness.getRawDoc('spools', 'spool_v11_1');
  assert.equal(finishedS1?.remainingWeightG, 0, 'Legitimate 0g import must set remainingWeightG to 0');
  assert.equal(finishedS1?.status, 2, 'Legitimate 0g import must mark spool finished (status 2)');
  assert.ok(typeof finishedS1?.finishedDate === 'string' && finishedS1.finishedDate.length > 0, 'Legitimate 0g import must stamp finishedDate');
  assert.equal(finishedS1?.enteredDate, '2026-01-10', 'Omitted enteredDate must still be preserved');
  assert.equal(finishedS1?.lastDriedDate, '2026-03-01', 'Omitted lastDriedDate must still be preserved');
  assert.equal(harness.getRawDoc('spools', 'spool_v11_2')?.remainingWeightG, 500, 'Untouched SPL-0002 must remain 500g');
});

test('Audit v11 #2 (Missing or Blank Spool Codes Rejected — Never Manufactured): blocks imports with missing Spool Code header or blank spool code rows with zero writes', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v11_missing_spool_code';
  const sdk = harness.createSdkForUser(uid);

  const initialSpools: Array<SpoolInput & { id: string }> = [
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', remainingWeightG: 800, location: 'Long Shelf' })
      ),
      id: 'spool_code_v11_1',
    },
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', remainingWeightG: 500, location: 'Long Shelf' })
      ),
      id: 'spool_code_v11_2',
    },
  ];

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: initialSpools,
    locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(initRes.initialized, true);

  const runMerge = (
    newSpools: SpoolInput[],
    opts?: { providedFields?: readonly import('./filamentLogic').CsvSpoolField[]; csvParseErrors?: readonly string[] }
  ) =>
    executeCloudCsvImport({
      db: dummyDb,
      userId: uid,
      emailVerified: true,
      newSpools,
      replaceExisting: false,
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      expectedActiveSessionId: '',
      providedFields: opts?.providedFields,
      csvParseErrors: opts?.csvParseErrors,
      backendKind: 'production',
      sdk,
    });

  const assertZeroMutations = (context: string) => {
    const reg = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid);
    assert.equal(reg?.revision, 1, `${context}: revision must stay 1`);
    assert.equal(harness.getCollectionSnapshot('spools').size, 2, `${context}: must NOT create manufactured spool records`);
    assert.equal(harness.getRawDoc('spools', 'spool_code_v11_1')?.remainingWeightG, 800, `${context}: SPL-0001 must remain 800g`);
    assert.equal(harness.getRawDoc('spools', 'spool_code_v11_2')?.remainingWeightG, 500, `${context}: SPL-0002 must remain 500g`);
  };

  // Case 1: Header row omits the required Spool Code column completely
  const missingHeaderCsv = 'Brand,Material,Remaining Weight (g)\nBambu Labs,PLA,500';
  const parsedMissingHeader = parseSpoolsFromCsv(missingHeaderCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedMissingHeader.spools.length, 0);
  assert.ok(parsedMissingHeader.errors.length >= 1);
  assert.match(parsedMissingHeader.errors[0], /Spool Code/i);

  await assert.rejects(
    () =>
      runMerge(parsedMissingHeader.spools, {
        providedFields: parsedMissingHeader.presentFields,
        csvParseErrors: parsedMissingHeader.errors,
      }),
    (err: unknown) => err instanceof CsvValidationError
  );
  assertZeroMutations('Missing Spool Code column header');

  // Case 2: Row 1 valid, Row 2 has blank Spool Code -> must block ENTIRE import (never manufacture "2")
  const blankRowCsv = 'Spool Code,Remaining Weight (g)\nSPL-0001,600\n   ,400';
  const parsedBlankRow = parseSpoolsFromCsv(blankRowCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedBlankRow.spools.length, 0);
  assert.ok(parsedBlankRow.errors.some((e) => /row 2/i.test(e) && /Spool Code/i.test(e)));

  await assert.rejects(
    () =>
      runMerge(parsedBlankRow.spools, {
        providedFields: parsedBlankRow.presentFields,
        csvParseErrors: parsedBlankRow.errors,
      }),
    (err: unknown) => err instanceof CsvValidationError
  );
  assertZeroMutations('Blank spool code on row 2');

  // Case 3: Headerless positional CSV with blank column 0 -> must reject with row 1 error (never manufacture "1")
  const positionalBlankCsv = ',Bambu Labs,PLA,Black,Long Shelf,500';
  const parsedPositionalBlank = parseSpoolsFromCsv(positionalBlankCsv, 'Mac Mini M4 (Desktop)');
  assert.equal(parsedPositionalBlank.spools.length, 0);
  assert.ok(parsedPositionalBlank.errors.some((e) => /row 1/i.test(e) && /Spool Code/i.test(e)));

  // Case 4: Direct programmatic executeCloudCsvImport with blank spoolCode -> must throw CsvValidationError with zero writes
  const blankDirectInput = toSpoolInputFromRecord(
    createSampleSpool(1, { userId: uid, spoolCode: '   ', remainingWeightG: 600 })
  );
  await assert.rejects(
    () => runMerge([blankDirectInput]),
    (err: unknown) => err instanceof CsvValidationError && err.errors.some((e) => /row 1/i.test(e) && /Spool Code/i.test(e))
  );
  assertZeroMutations('Direct programmatic blank spoolCode');
});

test('Audit v11 #3 (Duplicate & Ambiguous Column Headings Rejected): blocks exact duplicates, alias collisions, 2-column duplicate headers, and multi-field ambiguous headings with zero writes', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v11_duplicate_ambiguous_headers';
  const sdk = harness.createSdkForUser(uid);

  const initialSpools: Array<SpoolInput & { id: string }> = [
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(1, { userId: uid, spoolCode: 'SPL-0001', remainingWeightG: 800, location: 'Long Shelf' })
      ),
      id: 'spool_hdr_v11_1',
    },
    {
      ...toSpoolInputFromRecord(
        createSampleSpool(2, { userId: uid, spoolCode: 'SPL-0002', remainingWeightG: 500, location: 'Long Shelf' })
      ),
      id: 'spool_hdr_v11_2',
    },
  ];

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: initialSpools,
    locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(initRes.initialized, true);

  const invalidHeaderCases: Array<{ label: string; csv: string; errorPattern: RegExp }> = [
    {
      label: 'Exact duplicate mapped heading',
      csv: 'Spool Code,Remaining Weight (g),Remaining Weight (g)\nSPL-0001,600,400',
      errorPattern: /duplicate/i,
    },
    {
      label: 'Case-insensitive duplicate mapped heading',
      csv: 'Spool Code,Brand,brand\nSPL-0001,Bambu Labs,Prusa',
      errorPattern: /duplicate/i,
    },
    {
      label: 'Exact duplicate unmapped heading',
      csv: 'Spool Code,Custom Tag,custom tag\nSPL-0001,A,B',
      errorPattern: /duplicate/i,
    },
    {
      label: 'Alternative headings mapping to Remaining Weight (Weight + Remaining Weight (g))',
      csv: 'Spool Code,Remaining Weight (g),Weight\nSPL-0001,600,400',
      errorPattern: /Remaining Weight/i,
    },
    {
      label: 'Alternative headings mapping to Color (Color + Colour)',
      csv: 'Spool Code,Color,Colour\nSPL-0001,Black,White',
      errorPattern: /Color/i,
    },
    {
      label: 'Alternative headings mapping to Spool Code (Spool Code + Spool ID)',
      csv: 'Spool Code,Spool ID,Remaining Weight (g)\nSPL-0001,SPL-0001,600',
      errorPattern: /Spool Code/i,
    },
    {
      label: '2-column duplicate alias header (Spool Code + Spool ID) must NOT fall back to positional mode',
      csv: 'Spool Code,Spool ID\nSPL-0001,SPL-0001',
      errorPattern: /Spool Code/i,
    },
    {
      label: 'Alternative headings mapping to Location (Location + Shelf)',
      csv: 'Spool Code,Location,Shelf\nSPL-0001,Long Shelf,Desk',
      errorPattern: /Location/i,
    },
    {
      label: 'Alternative headings mapping to Notes (Notes + Comments)',
      csv: 'Spool Code,Notes,Comments\nSPL-0001,Dry,Fresh',
      errorPattern: /Notes/i,
    },
    {
      label: 'Single ambiguous heading matching Initial Weight and Remaining Weight',
      csv: 'Spool Code,Initial Remaining Weight\nSPL-0001,600',
      errorPattern: /ambiguous/i,
    },
    {
      label: 'Single ambiguous heading matching Nozzle Temp and Bed Temp',
      csv: 'Spool Code,Nozzle Bed Temp\nSPL-0001,210',
      errorPattern: /ambiguous/i,
    },
    {
      label: 'Single ambiguous heading matching Brand and Material',
      csv: 'Spool Code,Brand Material\nSPL-0001,Bambu PLA',
      errorPattern: /ambiguous/i,
    },
  ];

  for (const tc of invalidHeaderCases) {
    const parsed = parseSpoolsFromCsv(tc.csv, 'Mac Mini M4 (Desktop)');
    assert.equal(parsed.spools.length, 0, `${tc.label}: must yield zero spools`);
    assert.ok(parsed.errors.length >= 1, `${tc.label}: must produce actionable header error`);
    assert.ok(
      parsed.errors.some((e) => tc.errorPattern.test(e)),
      `${tc.label}: expected error matching ${tc.errorPattern}, got: ${parsed.errors.join(' | ')}`
    );

    await assert.rejects(
      () =>
        executeCloudCsvImport({
          db: dummyDb,
          userId: uid,
          emailVerified: true,
          newSpools: parsed.spools,
          replaceExisting: false,
          currentDevice: 'Mac Mini M4 (Desktop)',
          currentUsageLog: [],
          currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
          currentLocalCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
          expectedActiveSessionId: '',
          providedFields: parsed.presentFields,
          csvParseErrors: parsed.errors,
          backendKind: 'production',
          sdk,
        }),
      (err: unknown) => err instanceof CsvValidationError,
      `${tc.label}: executeCloudCsvImport must reject with CsvValidationError`
    );

    const reg = harness.getRawDoc(DATASET_REGISTRY_COLLECTION, uid);
    assert.equal(reg?.revision, 1, `${tc.label}: Firestore revision must remain 1 (zero writes)`);
    assert.equal(harness.getRawDoc('spools', 'spool_hdr_v11_1')?.remainingWeightG, 800, `${tc.label}: SPL-0001 must remain untouched`);
    assert.equal(harness.getRawDoc('spools', 'spool_hdr_v11_2')?.remainingWeightG, 500, `${tc.label}: SPL-0002 must remain untouched`);
  }
});

// ---------------------------------------------------------------------------
// Audit v12 — Permanent Regression Tests (Workstation Attribution Preservation)
// ---------------------------------------------------------------------------

test('Audit v12 #1 (Local Restoration & Merging — Workstation Attribution Preservation): preserves original lastModifiedByDevice on replace and merge, falling back to restoring workstation only when missing or invalid', async () => {
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  const initialSpools: SpoolRecord[] = [
    createSampleSpool(1, {
      id: 'local_orig_1',
      userId: 'local-workstation',
      spoolCode: 'SPL-0001',
      remainingWeightG: 900,
      lastModifiedByDevice: 'Windows Laptop (Printer Room)',
      updatedAt: '2026-12-12T12:00:00.000Z',
    }),
    createSampleSpool(2, {
      id: 'local_orig_2',
      userId: 'local-workstation',
      spoolCode: 'SPL-0002',
      remainingWeightG: 700,
      lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
      updatedAt: '2026-12-10T10:00:00.000Z',
    }),
  ];
  const initialLocations = createSampleLocations('local_loc');
  const initialP3CMap = createSampleSlotMap('local_orig_1', 'local_orig_2');
  const initialCounter: SpoolCounterSettings = {
    highestSpoolNumber: 10,
    archiveSheetId: '',
    archiveSheetName: '',
    archiveSheetTab: '',
  };
  const initialUsageLog = [
    createSampleUsageLog('local_1', 'Windows Laptop (Printer Room)', '2026-12-12T12:00:00.000Z'),
  ];
  const initialCostConfig: CostConfigState = { brandMaterialDefaults: {}, spoolPriceOverrides: {} };

  storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify(initialSpools));
  storage.setItem(LOCAL_RESTORE_KEYS.locations, JSON.stringify(initialLocations));
  storage.setItem(LOCAL_RESTORE_KEYS.p3cSlotMap, JSON.stringify(initialP3CMap));
  storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, JSON.stringify(initialCounter));
  storage.setItem(LOCAL_RESTORE_KEYS.usageLog, JSON.stringify(initialUsageLog));
  storage.setItem(LOCAL_RESTORE_KEYS.costConfig, JSON.stringify(initialCostConfig));

  // Sub-case A: Replace mode — 3 Windows Laptop records, 1 Mac Mini record, and 3 missing/invalid attributions
  const replaceSpools: SpoolRecord[] = [
    createSampleSpool(1, {
      id: 'rep_1',
      spoolCode: 'SPL-0001',
      lastModifiedByDevice: 'Windows Laptop (Printer Room)',
    }),
    createSampleSpool(2, {
      id: 'rep_2',
      spoolCode: 'SPL-0002',
      lastModifiedByDevice: 'Windows Laptop (Printer Room)',
    }),
    createSampleSpool(3, {
      id: 'rep_3',
      spoolCode: 'SPL-0003',
      lastModifiedByDevice: 'Windows Laptop (Printer Room)',
    }),
    createSampleSpool(4, {
      id: 'rep_4',
      spoolCode: 'SPL-0004',
      lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
    }),
    createSampleSpool(5, {
      id: 'rep_5',
      spoolCode: 'SPL-0005',
      lastModifiedByDevice: '   ', // blank -> must fall back to restoring workstation
    }),
    createSampleSpool(6, {
      id: 'rep_6',
      spoolCode: 'SPL-0006',
      lastModifiedByDevice: 'Invalid\u0000ControlChar', // control char -> must fall back
    }),
    createSampleSpool(7, {
      id: 'rep_7',
      spoolCode: 'SPL-0007',
      lastModifiedByDevice: 'X'.repeat(70), // >64 chars -> must fall back
    }),
  ];

  const replaceBackup = exportCompleteBackup({
    spools: replaceSpools,
    locations: initialLocations,
    p3cSlotMap: createSampleSlotMap('rep_1', 'rep_2'),
    spoolCounter: { highestSpoolNumber: 7, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: initialUsageLog,
    costConfig: initialCostConfig,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const repRes = await executeLocalRestoration({
    backup: replaceBackup,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: initialSpools,
    currentLocations: initialLocations,
    currentP3CMap: initialP3CMap,
    currentCounter: initialCounter,
    currentUsageLog: initialUsageLog,
    currentCostConfig: initialCostConfig,
    safetyStore,
    storage,
  });
  assert.equal(repRes.success, true);

  const restoredReplaceSpools = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools) || '[]') as SpoolRecord[];
  const byCodeReplace = new Map(restoredReplaceSpools.map((s) => [s.spoolCode, s]));
  assert.equal(byCodeReplace.get('SPL-0001')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)');
  assert.equal(byCodeReplace.get('SPL-0002')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)');
  assert.equal(byCodeReplace.get('SPL-0003')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)');
  assert.equal(byCodeReplace.get('SPL-0004')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)');
  assert.equal(byCodeReplace.get('SPL-0005')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Blank attribution must fall back to restoring workstation');
  assert.equal(byCodeReplace.get('SPL-0006')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Control-char attribution must fall back to restoring workstation');
  assert.equal(byCodeReplace.get('SPL-0007')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Overlong (>64) attribution must fall back to restoring workstation');

  // Sub-case B: Merge mode — restores on Mac Mini while preserving Windows attribution on:
  // (1) newer live spool, (2) newer incoming spool replacing older live spool, (3) brand-new incoming spool,
  // and falling back to Mac Mini only when incoming attribution is missing.
  const mergeLiveSpools: SpoolRecord[] = [
    createSampleSpool(1, {
      id: 'live_m1',
      spoolCode: 'SPL-0001',
      remainingWeightG: 650,
      lastModifiedByDevice: 'Windows Laptop (Printer Room)',
      updatedAt: '2026-12-13T10:00:00.000Z', // newer than backup
    }),
    createSampleSpool(2, {
      id: 'live_m2',
      spoolCode: 'SPL-0002',
      remainingWeightG: 500,
      lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
      updatedAt: '2026-12-10T08:00:00.000Z', // older than backup
    }),
  ];
  storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify(mergeLiveSpools));

  const mergeIncomingBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(1, {
        id: 'inc_m1',
        spoolCode: 'SPL-0001',
        remainingWeightG: 900,
        lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
        updatedAt: '2026-12-11T08:00:00.000Z', // older -> live Windows spool must win and keep Windows attribution
      }),
      createSampleSpool(2, {
        id: 'inc_m2',
        spoolCode: 'SPL-0002',
        remainingWeightG: 420,
        lastModifiedByDevice: 'Windows Laptop (Printer Room)',
        updatedAt: '2026-12-12T18:00:00.000Z', // newer -> incoming Windows spool must win and keep Windows attribution
      }),
      createSampleSpool(3, {
        id: 'inc_m3',
        spoolCode: 'SPL-0003',
        remainingWeightG: 800,
        lastModifiedByDevice: 'Windows Laptop (Printer Room)',
        updatedAt: '2026-12-12T18:00:00.000Z', // brand-new incoming -> must keep Windows attribution
      }),
      createSampleSpool(4, {
        id: 'inc_m4',
        spoolCode: 'SPL-0004',
        remainingWeightG: 750,
        lastModifiedByDevice: '', // missing -> must fall back to restoring Mac Mini
        updatedAt: '2026-12-12T18:00:00.000Z',
      }),
    ],
    locations: initialLocations,
    p3cSlotMap: createSampleSlotMap('inc_m1', 'inc_m2'),
    spoolCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: initialUsageLog,
    costConfig: initialCostConfig,
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const mergeRes = await executeLocalRestoration({
    backup: mergeIncomingBackup,
    mode: 'merge',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentSpools: mergeLiveSpools,
    currentLocations: initialLocations,
    currentP3CMap: createSampleSlotMap('live_m1', 'live_m2'),
    currentCounter: initialCounter,
    currentUsageLog: initialUsageLog,
    currentCostConfig: initialCostConfig,
    safetyStore,
    storage,
  });
  assert.equal(mergeRes.success, true);
  assert.equal(mergeRes.preservedNewerLiveSpools, 1);

  const mergedSpools = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools) || '[]') as SpoolRecord[];
  const byCodeMerge = new Map(mergedSpools.map((s) => [s.spoolCode, s]));
  assert.equal(byCodeMerge.get('SPL-0001')?.remainingWeightG, 650);
  assert.equal(byCodeMerge.get('SPL-0001')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'Preserved newer live spool must retain Windows attribution');
  assert.equal(byCodeMerge.get('SPL-0002')?.remainingWeightG, 420);
  assert.equal(byCodeMerge.get('SPL-0002')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'Newer incoming spool must retain Windows attribution');
  assert.equal(byCodeMerge.get('SPL-0003')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'New incoming spool must retain Windows attribution');
  assert.equal(byCodeMerge.get('SPL-0004')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Blank incoming attribution must fall back to restoring Mac Mini');
});

test('Audit v12 #2 (Cloud Restoration, Cloud Merge & CSV Merge — 118-Spool Workstation Attribution Preservation): preserves original Windows Laptop attribution when restored on Mac Mini and falls back only when missing or invalid', async () => {
  const harness = new SimulatedFirestoreSdkHarness();
  const dummyDb = {} as Firestore;
  const uid = 'user_audit_v12_cloud_attribution';
  const sdk = harness.createSdkForUser(uid);
  const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
  const storage = new FaultInjectableStorage();
  const safetyStore = new InMemorySafetyBackupStore();

  // Build the exact Audit v12 118-spool inventory:
  // 115 spools modified by Mac Mini M4 (Desktop), 3 spools modified by Windows Laptop (Printer Room).
  const windowsCodes = new Set(['SPL-0010', 'SPL-0042', 'SPL-0118']);
  const full118Spools: SpoolRecord[] = Array.from({ length: 118 }, (_, i) => {
    const code = `SPL-${String(i + 1).padStart(4, '0')}`;
    return createSampleSpool(i + 1, {
      id: `init_v12_${i + 1}`,
      userId: uid,
      spoolCode: code,
      location: 'Long Shelf',
      remainingWeightG: 500 + (i % 400),
      lastModifiedByDevice: windowsCodes.has(code)
        ? 'Windows Laptop (Printer Room)'
        : 'Mac Mini M4 (Desktop)',
      updatedAt: '2026-12-12T09:00:00.000Z',
    });
  });

  const backup118 = exportCompleteBackup({
    spools: full118Spools,
    locations: [{ id: 'long_shelf', userId: uid, name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    p3cSlotMap: createSampleSlotMap('init_v12_1', 'init_v12_2'),
    spoolCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [createSampleUsageLog('u1', 'Windows Laptop (Printer Room)', '2026-12-12T09:00:00.000Z')],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  // Seed live Firestore with 115 spools (simulating deliberate deletion of 3 spools before restore)
  const live115Inputs: Array<SpoolInput & { id: string }> = full118Spools
    .filter((s) => !windowsCodes.has(s.spoolCode))
    .map((s) => ({ ...toSpoolInputFromRecord(s), id: s.id }));

  const initRes = await initializeCloudAccountAtomically({
    db: dummyDb,
    userId: uid,
    workstationId: 'Mac Mini M4 (Desktop)',
    spools: live115Inputs,
    locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    sdk,
  });
  assert.equal(initRes.initialized, true);

  // Restore all 118 spools from Mac Mini M4 (Desktop)
  const restoreRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: backup118,
    mode: 'replace',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 118, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });
  assert.equal(restoreRes.success, true);
  assert.equal(restoreRes.spoolCount, 118);

  const regAfterReplace = await backend.getDatasetRegistry(uid);
  const activeAfterReplace = filterActiveCloudSpools(
    await backend.listUserSpools(uid),
    regAfterReplace?.activeSessionId
  );
  assert.equal(activeAfterReplace.length, 118);

  const replaceByCode = new Map(activeAfterReplace.map((s) => [s.spoolCode, s]));
  for (const code of windowsCodes) {
    assert.equal(
      replaceByCode.get(code)?.lastModifiedByDevice,
      'Windows Laptop (Printer Room)',
      `${code} must preserve original Windows Laptop attribution after restoration on Mac Mini`
    );
  }
  assert.equal(replaceByCode.get('SPL-0001')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)');

  // Stamp realistic server timestamp on live SPL-0010 so liveMillis > backup incomingMillis during merge
  const liveSp10Id = replaceByCode.get('SPL-0010')!.id;
  const rawSp10 = harness.getRawDoc('spools', liveSp10Id);
  if (rawSp10) {
    harness.seedRawDoc('spools', liveSp10Id, {
      ...rawSp10,
      updatedAt: { seconds: Math.floor(new Date('2026-12-13T05:00:00.000Z').getTime() / 1000) },
    });
  }

  // Sub-case B: Cloud merge mode from Mac Mini — must preserve Windows attribution on BOTH
  // untouched live spools AND incoming Windows spools, falling back to Mac Mini only for blank/invalid attribution.
  const mergeBackup = exportCompleteBackup({
    spools: [
      createSampleSpool(10, {
        id: 'bk_10',
        userId: uid,
        spoolCode: 'SPL-0010',
        remainingWeightG: 200,
        lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
        updatedAt: '2026-12-01T00:00:00.000Z', // older than live -> live Windows SPL-0010 preserved
      }),
      createSampleSpool(119, {
        id: 'bk_119',
        userId: uid,
        spoolCode: 'SPL-0119',
        remainingWeightG: 777,
        lastModifiedByDevice: 'Windows Laptop (Printer Room)',
        updatedAt: '2026-12-13T01:00:00.000Z',
      }),
      createSampleSpool(120, {
        id: 'bk_120',
        userId: uid,
        spoolCode: 'SPL-0120',
        remainingWeightG: 666,
        lastModifiedByDevice: '', // missing -> must fall back to restoring Mac Mini
        updatedAt: '2026-12-13T01:00:00.000Z',
      }),
    ],
    locations: [{ id: 'long_shelf', userId: uid, name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
    p3cSlotMap: createSampleSlotMap('bk_10', 'bk_119'),
    spoolCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    usageLog: [],
    costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentDevice: 'Mac Mini M4 (Desktop)',
  });

  const cloudMergeRes = await executeCloudRestoration({
    backend,
    userId: uid,
    emailVerified: true,
    backup: mergeBackup,
    mode: 'merge',
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    safetyStore,
    storage,
  });
  assert.equal(cloudMergeRes.success, true);

  const regAfterMerge = await backend.getDatasetRegistry(uid);
  const activeAfterMerge = filterActiveCloudSpools(
    await backend.listUserSpools(uid),
    regAfterMerge?.activeSessionId
  );
  const mergeByCode = new Map(activeAfterMerge.map((s) => [s.spoolCode, s]));
  assert.equal(mergeByCode.get('SPL-0010')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'Preserved live SPL-0010 must keep Windows Laptop attribution');
  assert.equal(mergeByCode.get('SPL-0042')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'Untouched live SPL-0042 must keep Windows Laptop attribution');
  assert.equal(mergeByCode.get('SPL-0118')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'Untouched live SPL-0118 must keep Windows Laptop attribution');
  assert.equal(mergeByCode.get('SPL-0119')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)', 'New incoming SPL-0119 must keep Windows Laptop attribution');
  assert.equal(mergeByCode.get('SPL-0120')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Missing attribution on SPL-0120 must fall back to restoring Mac Mini');

  // Sub-case C: Partial CSV merge omitting Last Modified By on Mac Mini preserves Windows Laptop attribution on SPL-0042
  const partialCsv = 'Spool Code,Remaining Weight (g)\nSPL-0042,415';
  const parsedPartial = parseSpoolsFromCsv(partialCsv, 'Mac Mini M4 (Desktop)');
  assert.deepEqual(parsedPartial.errors, []);

  const csvRes = await executeCloudCsvImport({
    db: dummyDb,
    userId: uid,
    emailVerified: true,
    newSpools: parsedPartial.spools,
    replaceExisting: false,
    currentDevice: 'Mac Mini M4 (Desktop)',
    currentUsageLog: [],
    currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
    currentLocalCounter: { highestSpoolNumber: 120, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
    expectedActiveSessionId: regAfterMerge?.activeSessionId ?? '',
    providedFields: parsedPartial.presentFields,
    csvParseErrors: parsedPartial.errors,
    backendKind: 'isolated_test',
    sdk,
  });
  assert.equal(csvRes.success, true);

  const afterCsvActive = filterActiveCloudSpools(
    await backend.listUserSpools(uid),
    regAfterMerge?.activeSessionId
  );
  const sp42 = afterCsvActive.find((s) => s.spoolCode === 'SPL-0042');
  assert.equal(sp42?.remainingWeightG, 415);
  assert.equal(
    sp42?.lastModifiedByDevice,
    'Windows Laptop (Printer Room)',
    'Partial CSV merge omitting Last Modified By must preserve existing Windows Laptop attribution'
  );
});

test('Audit v12 #3 (Checkpoint Recovery & Cloud Reversion — Workstation Attribution Preservation): preserves original lastModifiedByDevice during cloud checkpoint reconstruction and interrupted local checkpoint recovery', async () => {
  // Part A: Cloud checkpoint reconstruction via revertCloudDatasetToPrevious (after previous docs cleaned up)
  {
    const harness = new SimulatedFirestoreSdkHarness();
    const dummyDb = {} as Firestore;
    const uid = 'user_audit_v12_cloud_checkpoint_revert';
    const sdk = harness.createSdkForUser(uid);
    const backend = createFirebaseFirestoreBackend(dummyDb, { sdk, backendKind: 'isolated_test' });
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    // Seed live cloud inventory with mixed Mac + Windows spools
    const preRestoreSpools: Array<SpoolInput & { id: string }> = [
      {
        ...toSpoolInputFromRecord(
          createSampleSpool(1, {
            userId: uid,
            spoolCode: 'SPL-0001',
            location: 'Long Shelf',
            lastModifiedByDevice: 'Windows Laptop (Printer Room)',
          })
        ),
        id: 'cp_orig_1',
      },
      {
        ...toSpoolInputFromRecord(
          createSampleSpool(2, {
            userId: uid,
            spoolCode: 'SPL-0002',
            location: 'Long Shelf',
            lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
          })
        ),
        id: 'cp_orig_2',
      },
    ];
    await initializeCloudAccountAtomically({
      db: dummyDb,
      userId: uid,
      workstationId: 'Mac Mini M4 (Desktop)',
      spools: preRestoreSpools,
      locations: [{ id: 'long_shelf', name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
      sdk,
    });
    // Explicitly stamp SPL-0001 as modified by Windows Laptop in Firestore (simulating sequential Windows update)
    const regBefore = await backend.getDatasetRegistry(uid);
    const winUpdate = await commitCloudMutationWithRevision({
      db: dummyDb,
      userId: uid,
      expectedActiveSessionId: regBefore?.activeSessionId ?? '',
      ops: [
        {
          type: 'update',
          collection: 'spools',
          id: 'cp_orig_1',
          data: {
            remainingWeightG: 612,
            lastModifiedByDevice: 'Windows Laptop (Printer Room)',
            updatedAt: sdk.serverTimestamp(),
          },
        },
      ],
      sdk,
    });
    assert.ok(winUpdate.newRevision >= 2);

    // Perform a cloud restoration from Mac Mini (creates verified safety checkpoint of pre-restore state & cleans old docs)
    const replacementBackup = exportCompleteBackup({
      spools: [
        createSampleSpool(99, {
          id: 'rep_99',
          userId: uid,
          spoolCode: 'SPL-0099',
          location: 'Long Shelf',
          lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
        }),
      ],
      locations: [{ id: 'long_shelf', userId: uid, name: 'Long Shelf', category: 'shelf', slotCount: 0, subtitle: '' }],
      p3cSlotMap: createSampleSlotMap('rep_99', null),
      spoolCounter: { highestSpoolNumber: 99, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      usageLog: [],
      costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentDevice: 'Mac Mini M4 (Desktop)',
    });

    const restoreRes = await executeCloudRestoration({
      backend,
      userId: uid,
      emailVerified: true,
      backup: replacementBackup,
      mode: 'replace',
      currentDevice: 'Mac Mini M4 (Desktop)',
      currentUsageLog: [],
      currentCostConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentLocalCounter: { highestSpoolNumber: 99, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      safetyStore,
      storage,
    });
    assert.equal(restoreRes.success, true);
    assert.ok(restoreRes.safetyCheckpointId);

    // Revert via checkpoint reconstruction on Mac Mini M4 (Desktop)
    const revRes = await revertCloudDatasetToPrevious(backend, uid, {
      safetyCheckpointId: restoreRes.safetyCheckpointId,
      safetyHash: restoreRes.safetyHash,
      safetyStore,
      currentDevice: 'Mac Mini M4 (Desktop)',
    });
    assert.equal(revRes.reverted, true);
    assert.equal(revRes.restoredFromCheckpoint, true);
    assert.equal(revRes.restoredSpoolCount, 2);

    const revReg = await backend.getDatasetRegistry(uid);
    const revSpools = filterActiveCloudSpools(await backend.listUserSpools(uid), revReg?.activeSessionId);
    const revByCode = new Map(revSpools.map((s) => [s.spoolCode, s]));
    assert.equal(
      revByCode.get('SPL-0001')?.lastModifiedByDevice,
      'Windows Laptop (Printer Room)',
      'Cloud checkpoint reversion must preserve original Windows Laptop attribution'
    );
    assert.equal(
      revByCode.get('SPL-0002')?.lastModifiedByDevice,
      'Mac Mini M4 (Desktop)',
      'Cloud checkpoint reversion must preserve original Mac Mini attribution'
    );
  }

  // Part B: Interrupted local restoration recovery from IndexedDB safety checkpoint
  {
    const storage = new FaultInjectableStorage();
    const safetyStore = new InMemorySafetyBackupStore();

    const checkpointSpools: SpoolRecord[] = [
      createSampleSpool(1, {
        id: 'loc_cp_1',
        spoolCode: 'SPL-0001',
        lastModifiedByDevice: 'Windows Laptop (Printer Room)',
      }),
      createSampleSpool(2, {
        id: 'loc_cp_2',
        spoolCode: 'SPL-0002',
        lastModifiedByDevice: 'Mac Mini M4 (Desktop)',
      }),
      createSampleSpool(3, {
        id: 'loc_cp_3',
        spoolCode: 'SPL-0003',
        lastModifiedByDevice: '', // missing -> must fall back to recovering workstation
      }),
    ];
    const cpBackup = exportCompleteBackup({
      spools: checkpointSpools,
      locations: createSampleLocations('cp_loc'),
      p3cSlotMap: createSampleSlotMap('loc_cp_1', 'loc_cp_2'),
      spoolCounter: { highestSpoolNumber: 10, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      usageLog: [],
      costConfig: { brandMaterialDefaults: {}, spoolPriceOverrides: {} },
      currentDevice: 'Mac Mini M4 (Desktop)',
    });

    const saved = await safetyStore.secureAndVerifySafetyBackup(cpBackup);

    const interruptedJournal: RestoreJournal = {
      sessionId: 'local_interrupted_v12',
      target: 'local',
      mode: 'replace',
      timestamp: new Date().toISOString(),
      status: 'staging_records',
      activeSessionId: '',
      previousSessionId: '',
      preRestoreCounter: 10,
      safetyCheckpointId: saved.checkpointId,
      safetyBackupHash: saved.hash,
      preExistingDocIds: ['loc_cp_1', 'loc_cp_2', 'loc_cp_3'],
      preExistingLocationIds: [],
      stagedDocIds: [],
      stagedLocationIds: [],
    };
    storage.setItem(RESTORE_JOURNAL_STORAGE_KEY, JSON.stringify(interruptedJournal));
    // Simulate corrupted mid-write localStorage
    storage.setItem(LOCAL_RESTORE_KEYS.spools, '[]');

    const recRes = await recoverInterruptedLocalRestoration(interruptedJournal, {
      storage,
      safetyStore,
      currentDevice: 'Mac Mini M4 (Desktop)',
    });
    assert.equal(recRes.recovered, true);
    assert.equal(recRes.action, 'restored_from_safety_checkpoint');

    const recovered = JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools) || '[]') as SpoolRecord[];
    const recByCode = new Map(recovered.map((s) => [s.spoolCode, s]));
    assert.equal(recByCode.get('SPL-0001')?.lastModifiedByDevice, 'Windows Laptop (Printer Room)');
    assert.equal(recByCode.get('SPL-0002')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)');
    assert.equal(recByCode.get('SPL-0003')?.lastModifiedByDevice, 'Mac Mini M4 (Desktop)', 'Missing checkpoint attribution must fall back to recovering workstation');
  }
});









