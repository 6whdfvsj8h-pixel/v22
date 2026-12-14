import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canAutoSeedCloudFromLocal,
  captureSpoolSnapshot,
  commitAtomicLocalMutation,
  computeInventorySnapshotFingerprint,
  createVerifiedRecoveryCheckpoint,
  evaluateLocationDeletion,
  INSTALL_STATE_STORAGE_KEY,
  loadLocalStorageStateWithIntegrity,
  PRIORITY2_STORAGE_KEYS,
  revalidateConfirmedOperation,
  validateCrossTabStoragePayload,
  buildCorruptedDataForensicPayload,
} from './destructiveGuards';
import { RESTORE_JOURNAL_STORAGE_KEY } from './backupRestore';
import { LOCAL_RESTORE_KEYS } from './backupRestoreEngine';
import {
  DEFAULT_STORAGE_LOCATIONS,
  buildDefaultP3CSlotMap,
  createDefaultCostConfig,
  makeBrandMaterialKey,
} from './filamentLogic';
import {
  computeBackupChecksum,
  SafetyBackupStore,
  SafetyCheckpointSummary,
} from './indexedDbBackup';
import {
  CostConfigState,
  P3CSlotMapState,
  SpoolRecord,
  SpoolVaultBackupV1,
  StorageLocationConfig,
  UsageLogEntry,
} from '../types';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public writeCount = 0;
  public removeCount = 0;
  public failSetOnKey: string | null = null;
  public failSetOnAttempt: number | null = null;
  public failRollbackOnKey: string | null = null;
  private setAttempts = 0;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    if (this.failRollbackOnKey === key) {
      throw new Error(`Simulated remove failure on ${key}`);
    }
    this.removeCount++;
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.setAttempts++;
    if (this.failSetOnAttempt !== null && this.setAttempts === this.failSetOnAttempt) {
      throw new Error(`Simulated QuotaExceededError on attempt ${this.setAttempts} (${key})`);
    }
    if (this.failSetOnKey === key) {
      throw new Error(`Simulated QuotaExceededError on ${key}`);
    }
    this.writeCount++;
    this.map.set(key, String(value));
  }
}

function makeSpool(overrides: Partial<SpoolRecord> = {}): SpoolRecord {
  return {
    id: overrides.id ?? 'spool-001',
    userId: overrides.userId ?? 'local-workstation',
    spoolCode: overrides.spoolCode ?? 'SPL-0001',
    brand: overrides.brand ?? 'Bambu Labs',
    material: overrides.material ?? 'PLA',
    colorName: overrides.colorName ?? 'Matte Charcoal',
    colorHex: overrides.colorHex ?? '#1E293B',
    location: overrides.location ?? 'Long Shelf',
    status: overrides.status ?? 1,
    remainingWeightG: overrides.remainingWeightG ?? 750,
    initialWeightG: overrides.initialWeightG ?? 1000,
    emptySpoolWeightG: overrides.emptySpoolWeightG ?? 250,
    diameterMm: overrides.diameterMm ?? 1.75,
    nozzleTempC: overrides.nozzleTempC ?? '205-225',
    bedTempC: overrides.bedTempC ?? '55-65',
    notes: overrides.notes ?? '',
    lastModifiedByDevice: overrides.lastModifiedByDevice ?? 'Mac Mini M4 (Desktop)',
    lastDriedDate: overrides.lastDriedDate ?? null,
    enteredDate: overrides.enteredDate ?? '2026-10-01',
    finishedDate: overrides.finishedDate ?? null,
    createdAt: overrides.createdAt ?? '2026-10-01T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-01T10:00:00.000Z',
  };
}

class MockSafetyStore implements SafetyBackupStore {
  private backups = new Map<string, { summary: SafetyCheckpointSummary; backup: SpoolVaultBackupV1 }>();
  public failWrite = false;
  public failReadBack = false;
  public corruptReadBackCount = false;

  async secureAndVerifySafetyBackup(
    backup: SpoolVaultBackupV1
  ): Promise<{ checkpointId: string; hash: string; verifiedSpoolCount: number }> {
    if (this.failWrite) {
      throw new Error('IndexedDB write failed (simulated disk full)');
    }
    const id = `chk_${Date.now()}_${this.backups.size + 1}`;
    const hash = computeBackupChecksum(JSON.stringify(backup));
    const summary: SafetyCheckpointSummary = {
      id,
      timestamp: backup.timestamp,
      sourceWorkstation: backup.sourceWorkstation,
      spoolCount: backup.sharedScope.data.spools.length,
      locationCount: backup.sharedScope.data.locations.length,
      hash,
      verifiedAt: new Date().toISOString(),
    };
    this.backups.set(id, { summary, backup: JSON.parse(JSON.stringify(backup)) });
    return {
      checkpointId: id,
      hash,
      verifiedSpoolCount: backup.sharedScope.data.spools.length,
    };
  }

  async getVerifiedSafetyBackupById(
    checkpointId: string,
    expectedHash?: string
  ): Promise<{ backup: SpoolVaultBackupV1; hash: string } | null> {
    if (this.failReadBack) return null;
    const found = this.backups.get(checkpointId);
    if (!found) return null;
    if (expectedHash && found.summary.hash !== expectedHash) return null;
    if (this.corruptReadBackCount) {
      const cloned: SpoolVaultBackupV1 = JSON.parse(JSON.stringify(found.backup));
      cloned.sharedScope.data.spools = cloned.sharedScope.data.spools.slice(0, -1);
      return { backup: cloned, hash: found.summary.hash };
    }
    return { backup: found.backup, hash: found.summary.hash };
  }

  async listSafetyBackupCheckpoints(): Promise<SafetyCheckpointSummary[]> {
    return Array.from(this.backups.values()).map((v) => v.summary);
  }
}

describe('Priority 2 — Startup Loading, Empty Inventory & Corruption Protection', () => {
  it('detects a brand-new installation without generating sample spools or writing to localStorage', () => {
    const storage = new MemoryStorage();
    const report = loadLocalStorageStateWithIntegrity(storage);

    assert.equal(report.isNewInstallation, true);
    assert.equal(report.hasCorruption, false);
    assert.equal(report.isDemonstrationInventory, false);
    assert.deepEqual(report.spools, []);
    assert.equal(storage.writeCount, 0, 'Startup loader must never write to localStorage');
  });

  it('preserves an intentionally empty [] inventory without regenerating demonstration spools', () => {
    const storage = new MemoryStorage();
    storage.setItem(LOCAL_RESTORE_KEYS.spools, '[]');
    storage.writeCount = 0;

    const report = loadLocalStorageStateWithIntegrity(storage);

    assert.equal(report.isNewInstallation, false);
    assert.equal(report.hasCorruption, false);
    assert.deepEqual(report.spools, []);
    assert.equal(storage.writeCount, 0);
    assert.equal(storage.getItem(LOCAL_RESTORE_KEYS.spools), '[]');
  });

  it('detects malformed JSON and invalid shapes across all 7 keys and leaves raw localStorage untouched', () => {
    const storage = new MemoryStorage();
    const corruptedPayloads: Record<string, string> = {
      [PRIORITY2_STORAGE_KEYS.spools]: '{"broken_json": [1, 2',
      [PRIORITY2_STORAGE_KEYS.locations]: '{"not":"an array"}',
      [PRIORITY2_STORAGE_KEYS.p3cSlotMap]: '[{"bad":"shape"}]',
      [PRIORITY2_STORAGE_KEYS.usageLog]: 'not-json-at-all',
      [PRIORITY2_STORAGE_KEYS.costConfig]: '"scalar string"',
      [PRIORITY2_STORAGE_KEYS.spoolCounter]: '{"highestSpoolNumber": -5}',
      [PRIORITY2_STORAGE_KEYS.installState]: '{"version": 99}',
    };

    for (const [k, v] of Object.entries(corruptedPayloads)) {
      storage.setItem(k, v);
    }
    storage.writeCount = 0;

    const report = loadLocalStorageStateWithIntegrity(storage);

    assert.equal(report.hasCorruption, true);
    assert.equal(report.isNewInstallation, false);
    assert.equal(Object.keys(report.corruptedKeys).length, 7);
    assert.equal(storage.writeCount, 0, 'Loader must NEVER overwrite or clear corrupted keys');

    for (const [k, rawOriginal] of Object.entries(corruptedPayloads)) {
      assert.equal(storage.getItem(k), rawOriginal, `Raw payload for ${k} must remain intact`);
      assert.equal(report.corruptedKeys[k].rawValue, rawOriginal);
    }

    const forensic = buildCorruptedDataForensicPayload(report.corruptedKeys);
    assert.equal(forensic.exportFormat, 'spoolvault_corrupted_storage_forensic_v1');
    assert.equal(forensic.corruptedEntries.length, 7);
  });

  it('validates cross-tab storage events and flags corrupted writes without throwing', () => {
    const validSpool = makeSpool();
    const corruptEvent = validateCrossTabStoragePayload({
      storageKey: LOCAL_RESTORE_KEYS.spools,
      newValue: '{corrupted',
      currentSpools: [validSpool],
    });
    assert.equal(corruptEvent.status, 'corrupted');
    if (corruptEvent.status === 'corrupted') {
      assert.equal(corruptEvent.corruption.rawValue, '{corrupted');
    }

    const validEvent = validateCrossTabStoragePayload({
      storageKey: LOCAL_RESTORE_KEYS.spools,
      newValue: JSON.stringify([validSpool]),
      currentSpools: [],
    });
    assert.equal(validEvent.status, 'valid');
  });
});

describe('Priority 2 — Demonstration Inventory Isolation & Cloud Seeding Guards', () => {
  it('blocks automatic cloud seeding for demonstration inventory, corrupted storage, new install, or existing cloud accounts', () => {
    const base = {
      hasCorruptedLocalStorage: false,
      isNewInstallation: false,
      isDemonstrationInventory: false,
      localSpoolsCount: 5,
      localLocationsCount: 6,
      cloudSpoolsEmpty: true,
      cloudLocationsEmpty: true,
      cloudP3CEmpty: true,
      cloudCounterExists: false,
      cloudRegistryExists: false,
    };

    assert.equal(canAutoSeedCloudFromLocal(base).allowed, true);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, isDemonstrationInventory: true }).allowed, false);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, hasCorruptedLocalStorage: true }).allowed, false);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, isNewInstallation: true }).allowed, false);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, cloudCounterExists: true }).allowed, false);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, cloudRegistryExists: true }).allowed, false);
    assert.equal(canAutoSeedCloudFromLocal({ ...base, localSpoolsCount: 0 }).allowed, false);
  });
});

describe('Priority 2 — Atomic Multi-Key Local Commits, Corruption Lock & Verified Rollback', () => {
  it('blocks mutations targeting or depending on a corrupted storage key', () => {
    const storage = new MemoryStorage();
    storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify([makeSpool()]));
    storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, '{corrupted_counter');

    const res = commitAtomicLocalMutation({
      storage,
      writes: [{ key: LOCAL_RESTORE_KEYS.spools, value: '[]' }],
      protectedCorruptedKeys: new Set([LOCAL_RESTORE_KEYS.spoolCounter]),
      relatedDependencyKeys: [LOCAL_RESTORE_KEYS.spools, LOCAL_RESTORE_KEYS.spoolCounter],
      operationLabel: 'Delete Spool #SPL-0001',
    });

    assert.equal(res.ok, false);
    assert.equal(res.blockedByCorruption, true);
    assert.deepEqual(res.protectedKeyConflicts, [LOCAL_RESTORE_KEYS.spoolCounter]);
    assert.equal(storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter), '{corrupted_counter');
    assert.equal(JSON.parse(storage.getItem(LOCAL_RESTORE_KEYS.spools)!).length, 1);
  });

  it('rolls back all earlier keys to exact original bytes and verifies read-back when a multi-key write fails mid-flight', () => {
    const storage = new MemoryStorage();
    const originalSpools = JSON.stringify([makeSpool()]);
    const originalCounter = JSON.stringify({ highestSpoolNumber: 1, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' });
    storage.setItem(LOCAL_RESTORE_KEYS.spools, originalSpools);
    storage.setItem(LOCAL_RESTORE_KEYS.spoolCounter, originalCounter);
    // Fail on the 2nd key (p3cSlotMap) after 1st key (spools) has already been written
    storage.failSetOnKey = LOCAL_RESTORE_KEYS.p3cSlotMap;

    const res = commitAtomicLocalMutation({
      storage,
      writes: [
        { key: LOCAL_RESTORE_KEYS.spools, value: '[]' },
        { key: LOCAL_RESTORE_KEYS.p3cSlotMap, value: JSON.stringify(buildDefaultP3CSlotMap([])) },
        { key: LOCAL_RESTORE_KEYS.spoolCounter, value: JSON.stringify({ highestSpoolNumber: 2 }) },
      ],
      protectedCorruptedKeys: new Set(),
      operationLabel: 'Archive finished spools',
    });

    assert.equal(res.ok, false);
    assert.equal(res.rollbackVerified, true);
    assert.equal(storage.getItem(LOCAL_RESTORE_KEYS.spools), originalSpools);
    assert.equal(storage.getItem(LOCAL_RESTORE_KEYS.spoolCounter), originalCounter);
    assert.equal(storage.getItem(LOCAL_RESTORE_KEYS.p3cSlotMap), null);
    assert.equal(storage.getItem(RESTORE_JOURNAL_STORAGE_KEY), null, 'No failure journal needed when rollback verified');
  });

  it('persists a Priority 1 failed_rollback_incomplete journal when rollback itself cannot restore a key', () => {
    const storage = new MemoryStorage();
    storage.setItem(LOCAL_RESTORE_KEYS.spools, JSON.stringify([makeSpool()]));
    // First write succeeds (attempt 1: spools), second write fails (attempt 2: counter),
    // and rollback of spools (attempt 3) also fails!
    let attempts = 0;
    const origSetItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      attempts++;
      if (key === LOCAL_RESTORE_KEYS.spoolCounter) {
        throw new Error('QuotaExceededError on counter');
      }
      if (key === LOCAL_RESTORE_KEYS.spools && attempts >= 2) {
        throw new Error('Storage locked during rollback');
      }
      origSetItem(key, value);
    };

    const res = commitAtomicLocalMutation({
      storage,
      writes: [
        { key: LOCAL_RESTORE_KEYS.spools, value: '[]' },
        { key: LOCAL_RESTORE_KEYS.spoolCounter, value: '{"highestSpoolNumber":5}' },
      ],
      protectedCorruptedKeys: new Set(),
      operationLabel: 'Replace inventory',
      safetyCheckpointId: 'chk_999',
      safetyBackupHash: 'hash_abc',
    });

    assert.equal(res.ok, false);
    assert.equal(res.rollbackVerified, false);
    assert.ok(res.unrestoredKeys?.includes(LOCAL_RESTORE_KEYS.spools));
    assert.equal(res.journalPersisted, true);

    const rawJournal = storage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    assert.ok(rawJournal);
    const parsedJournal = JSON.parse(rawJournal);
    assert.equal(parsedJournal.status, 'failed_rollback_incomplete');
    assert.equal(parsedJournal.safetyCheckpointId, 'chk_999');
    assert.deepEqual(parsedJournal.unrestoredKeys, [LOCAL_RESTORE_KEYS.spools]);
  });
});

describe('Priority 2 — Verified Recovery Checkpoints', () => {
  it('succeeds only when checkpoint write and independent read-back verification match', async () => {
    const store = new MockSafetyStore();
    const spools = [makeSpool({ id: 's1', spoolCode: 'SPL-0001' }), makeSpool({ id: 's2', spoolCode: 'SPL-0002' })];
    const params = {
      currentDevice: 'Mac Mini M4 (Desktop)' as const,
      spools,
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: buildDefaultP3CSlotMap(spools),
      spoolCounter: { highestSpoolNumber: 2, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
      usageLog: [] as UsageLogEntry[],
      costConfig: createDefaultCostConfig(spools),
      safetyStore: store,
    };

    const okRes = await createVerifiedRecoveryCheckpoint(params);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.verifiedSpoolCount, 2);

    store.failWrite = true;
    const writeFail = await createVerifiedRecoveryCheckpoint(params);
    assert.equal(writeFail.ok, false);
    store.failWrite = false;

    store.failReadBack = true;
    const readFail = await createVerifiedRecoveryCheckpoint(params);
    assert.equal(readFail.ok, false);
    store.failReadBack = false;

    store.corruptReadBackCount = true;
    const countMismatch = await createVerifiedRecoveryCheckpoint(params);
    assert.equal(countMismatch.ok, false);
  });
});

describe('Priority 2 — Choice 3: Storage Location Safe Deletion Evaluator', () => {
  it('allows deleting occupied shelves only with a valid remaining room shelf and blocks when none exist', () => {
    const shelfA: StorageLocationConfig = { id: 'loc-a', name: 'Shelf A', category: 'shelf', slotCount: 0, subtitle: '' };
    const shelfB: StorageLocationConfig = { id: 'loc-b', name: 'Shelf B', category: 'shelf', slotCount: 0, subtitle: '' };
    const hwAms: StorageLocationConfig = { id: 'loc-ams', name: 'AMS1', category: 'hardware', slotCount: 4, subtitle: '' };

    const spools = [
      makeSpool({ id: 's1', spoolCode: 'SPL-0001', location: 'Shelf A', remainingWeightG: 600, status: 1 }),
      makeSpool({ id: 's2', spoolCode: 'SPL-0002', location: 'Shelf A', remainingWeightG: 0, status: 2 }),
    ];
    const p3c: P3CSlotMapState = buildDefaultP3CSlotMap(spools);

    const evalWithDest = evaluateLocationDeletion({
      targetLocation: shelfA,
      locations: [shelfA, shelfB, hwAms],
      spools,
      p3cSlotMap: p3c,
      proposedFallbackLocationName: 'Shelf B',
    });
    assert.equal(evalWithDest.canDelete, true);
    assert.equal(evalWithDest.affectedSpools.length, 2);
    assert.equal(evalWithDest.activeAffectedCount, 1);
    assert.equal(evalWithDest.finishedAffectedCount, 1);
    assert.deepEqual(evalWithDest.validDestinations.map((d) => d.name), ['Shelf B']);

    // Cannot dump into hardware unit base name
    const evalInvalidDest = evaluateLocationDeletion({
      targetLocation: shelfA,
      locations: [shelfA, shelfB, hwAms],
      spools,
      p3cSlotMap: p3c,
      proposedFallbackLocationName: 'AMS1',
    });
    assert.equal(evalInvalidDest.canDelete, false);

    // Blocked when NO remaining room shelf exists
    const evalBlocked = evaluateLocationDeletion({
      targetLocation: shelfA,
      locations: [shelfA, hwAms],
      spools,
      p3cSlotMap: p3c,
    });
    assert.equal(evalBlocked.canDelete, false);
    assert.ok(evalBlocked.blockingReason?.includes('no other room storage shelf remains'));
  });
});

describe('Priority 2 — Amendment #4: Pre-Commit Revalidation Engine', () => {
  it('detects weight, location, hardware assignment, revision, destination, and archive drift', () => {
    const sp1 = makeSpool({ id: 's1', spoolCode: 'SPL-0001', remainingWeightG: 700, location: 'Long Shelf' });
    const sp2 = makeSpool({ id: 's2', spoolCode: 'SPL-0002', remainingWeightG: 0, status: 2, location: 'Finished' });
    const sp3 = makeSpool({ id: 's3', spoolCode: 'SPL-0003', remainingWeightG: 0, status: 2, location: 'Finished' });
    const p3c = buildDefaultP3CSlotMap([sp1, sp2, sp3]);
    const costCfg: CostConfigState = createDefaultCostConfig([sp1, sp2, sp3]);

    // 1. Delete spool drift when weight changes while dialogue is open
    const delSnap = {
      kind: 'delete_spool' as const,
      capturedRevision: 4,
      spool: captureSpoolSnapshot(sp1, p3c),
    };
    const delValid = revalidateConfirmedOperation(delSnap, {
      currentRevision: 4,
      spools: [sp1, sp2, sp3],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: p3c,
      usageLog: [],
      costConfig: costCfg,
    });
    assert.equal(delValid.valid, true);

    const delDrifted = revalidateConfirmedOperation(delSnap, {
      currentRevision: 5,
      spools: [{ ...sp1, remainingWeightG: 420 }, sp2, sp3],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: p3c,
      usageLog: [],
      costConfig: costCfg,
    });
    assert.equal(delDrifted.valid, false);
    assert.ok(delDrifted.changes.some((c) => c.includes('revision changed')));
    assert.ok(delDrifted.changes.some((c) => c.includes('700g to 420g')));

    // 2. Archive clear drift: sp2 reactivated to 350g while sp3 remained untouched & finished
    const archSnap = {
      kind: 'archive_clear' as const,
      capturedRevision: 4,
      exportedSpools: [captureSpoolSnapshot(sp2, p3c), captureSpoolSnapshot(sp3, p3c)],
    };
    const archDrifted = revalidateConfirmedOperation(archSnap, {
      currentRevision: 5,
      spools: [
        sp1,
        { ...sp2, remainingWeightG: 350, status: 1, location: 'Long Shelf' },
        sp3,
      ],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: p3c,
      usageLog: [],
      costConfig: costCfg,
    });
    assert.equal(archDrifted.valid, false);
    assert.deepEqual(archDrifted.eligibleUnchangedSpools?.map((s) => s.id), ['s3']);
    assert.ok(archDrifted.changes.some((c) => c.includes('no longer finished')));

    // 3. Bulk pricing overwrite & inventory replacement drift
    const key1 = makeBrandMaterialKey('Bambu Labs', 'PLA');
    const bulkSnap = {
      kind: 'bulk_pricing_overwrite' as const,
      capturedRevision: 4,
      affectedRuleKeys: [key1],
      existingRulesFingerprint: computeBackupChecksum(JSON.stringify([[key1, costCfg.brandMaterialDefaults[key1] ?? null]])),
    };
    const bulkDrifted = revalidateConfirmedOperation(bulkSnap, {
      currentRevision: 4,
      spools: [sp1, sp2, sp3],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: p3c,
      usageLog: [],
      costConfig: {
        ...costCfg,
        brandMaterialDefaults: { ...costCfg.brandMaterialDefaults, [key1]: 99.99 },
      },
    });
    assert.equal(bulkDrifted.valid, false);

    const replaceSnap = {
      kind: 'replace_inventory' as const,
      capturedRevision: 4,
      existingSpoolCount: 3,
      inventoryFingerprint: computeInventorySnapshotFingerprint([sp1, sp2, sp3]),
    };
    const replaceDrifted = revalidateConfirmedOperation(replaceSnap, {
      currentRevision: 4,
      spools: [sp1, sp2],
      locations: DEFAULT_STORAGE_LOCATIONS,
      p3cSlotMap: p3c,
      usageLog: [],
      costConfig: costCfg,
    });
    assert.equal(replaceDrifted.valid, false);
  });
});
