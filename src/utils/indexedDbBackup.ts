import { SpoolVaultBackupV1 } from '../types';

const DB_NAME = 'SpoolVaultSafetyDB';
const DB_VERSION = 1;
const STORE_NAME = 'checkpoints';

export interface StoredCheckpoint {
  id: string;
  timestamp: string;
  backupFormat: string;
  appVersion: string;
  sourceWorkstation: string;
  spoolCount: number;
  locationCount: number;
  hash: string;
  backupJson: string;
  verifiedAt: string;
}

export interface SafetyCheckpointSummary {
  id: string;
  timestamp: string;
  sourceWorkstation: string;
  spoolCount: number;
  locationCount: number;
  hash: string;
  verifiedAt?: string;
}

export interface SafetyBackupStore {
  secureAndVerifySafetyBackup(
    backup: SpoolVaultBackupV1
  ): Promise<{ checkpointId: string; hash: string; verifiedSpoolCount: number }>;
  getVerifiedSafetyBackupById(
    checkpointId: string,
    expectedHash?: string
  ): Promise<{ backup: SpoolVaultBackupV1; hash: string } | null>;
  listSafetyBackupCheckpoints(): Promise<SafetyCheckpointSummary[]>;
}

/**
 * Computes a fast, deterministic 32-bit FNV-1a hash formatted as a hex string
 * for integrity and read-back validation.
 */
export function computeBackupChecksum(content: string): string {
  let hval = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    hval ^= content.charCodeAt(i);
    hval += (hval << 1) + (hval << 4) + (hval << 7) + (hval << 8) + (hval << 24);
  }
  return (hval >>> 0).toString(16).padStart(8, '0');
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is not supported in this environment.'));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open safety backup database.'));
  });
}

/**
 * Saves a safety backup into browser IndexedDB and immediately reads it back
 * to independently verify that all records are securely persisted with matching hash.
 *
 * Fulfills Condition 5: Triggering download alone is not treated as proof.
 */
export async function secureAndVerifySafetyBackup(
  backup: SpoolVaultBackupV1
): Promise<{ checkpointId: string; hash: string; verifiedSpoolCount: number }> {
  const jsonString = JSON.stringify(backup);
  const hash = computeBackupChecksum(jsonString);
  const checkpointId = `safety_${Date.now()}_${hash.slice(0, 6)}`;

  const record: StoredCheckpoint = {
    id: checkpointId,
    timestamp: backup.timestamp,
    backupFormat: backup.backupFormat,
    appVersion: backup.appVersion,
    sourceWorkstation: backup.sourceWorkstation,
    spoolCount: backup.sharedScope.data.spools.length,
    locationCount: backup.sharedScope.data.locations.length,
    hash,
    backupJson: jsonString,
    verifiedAt: new Date().toISOString(),
  };

  const db = await openDatabase();

  // Step 1: Write checkpoint
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const putReq = store.put(record);
    putReq.onsuccess = () => resolve();
    putReq.onerror = () => reject(putReq.error || new Error('Failed to write safety backup to IndexedDB'));
  });

  // Step 2: Read back and independently verify integrity
  const readBack = await new Promise<StoredCheckpoint | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(checkpointId);
    getReq.onsuccess = () => resolve(getReq.result || null);
    getReq.onerror = () => reject(getReq.error || new Error('Failed to read back safety backup from IndexedDB'));
  });

  if (!readBack) {
    throw new Error('Safety backup verification failed: Checkpoint could not be retrieved from IndexedDB.');
  }

  const readBackHash = computeBackupChecksum(readBack.backupJson);
  if (readBackHash !== hash) {
    throw new Error(`Safety backup checksum mismatch: expected ${hash}, read back ${readBackHash}.`);
  }

  const parsed = JSON.parse(readBack.backupJson) as SpoolVaultBackupV1;
  if (!parsed || !Array.isArray(parsed.sharedScope?.data?.spools)) {
    throw new Error('Safety backup read-back parsing failed: Spool array corrupted.');
  }

  if (parsed.sharedScope.data.spools.length !== backup.sharedScope.data.spools.length) {
    throw new Error(
      `Safety backup verification count mismatch: expected ${backup.sharedScope.data.spools.length} spools, read back ${parsed.sharedScope.data.spools.length}.`
    );
  }

  return {
    checkpointId,
    hash,
    verifiedSpoolCount: parsed.sharedScope.data.spools.length,
  };
}

/**
 * Retrieves a saved safety backup by its checkpoint ID and verifies its checksum.
 */
export async function getVerifiedSafetyBackupById(
  checkpointId: string,
  expectedHash?: string
): Promise<{ backup: SpoolVaultBackupV1; hash: string } | null> {
  const db = await openDatabase();
  const result = await new Promise<StoredCheckpoint | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(checkpointId);
    getReq.onsuccess = () => resolve((getReq.result as StoredCheckpoint | undefined) || null);
    getReq.onerror = () => reject(getReq.error || new Error('Failed to load safety backup.'));
  });

  if (!result) return null;

  const actualHash = computeBackupChecksum(result.backupJson);
  if (actualHash !== result.hash) {
    throw new Error(
      `Stored safety checkpoint "${checkpointId}" failed integrity check (stored hash ${result.hash}, actual ${actualHash}).`
    );
  }
  if (expectedHash && actualHash !== expectedHash) {
    throw new Error(
      `Stored safety checkpoint "${checkpointId}" hash mismatch (expected ${expectedHash}, actual ${actualHash}).`
    );
  }

  const parsed = JSON.parse(result.backupJson) as SpoolVaultBackupV1;
  if (!parsed || !Array.isArray(parsed.sharedScope?.data?.spools)) {
    throw new Error(`Stored safety checkpoint "${checkpointId}" payload is malformed.`);
  }

  return { backup: parsed, hash: actualHash };
}

/**
 * Retrieves a saved safety backup by its checkpoint ID.
 */
export async function getSafetyBackupById(checkpointId: string): Promise<SpoolVaultBackupV1 | null> {
  try {
    const verified = await getVerifiedSafetyBackupById(checkpointId);
    return verified ? verified.backup : null;
  } catch (err) {
    console.error('Failed to retrieve verified safety backup:', err);
    return null;
  }
}

/**
 * Lists all existing safety backup checkpoints stored in IndexedDB.
 */
export async function listSafetyBackupCheckpoints(): Promise<SafetyCheckpointSummary[]> {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows: StoredCheckpoint[] = req.result || [];
        const sorted = rows
          .map((r) => ({
            id: r.id,
            timestamp: r.timestamp,
            sourceWorkstation: r.sourceWorkstation,
            spoolCount: r.spoolCount,
            locationCount: r.locationCount,
            hash: r.hash,
            verifiedAt: r.verifiedAt,
          }))
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        resolve(sorted);
      };
      req.onerror = () => reject(req.error || new Error('Failed to query safety checkpoints.'));
    });
  } catch (err) {
    console.warn('IndexedDB safety checkpoints unavailable:', err);
    return [];
  }
}

export const indexedDbSafetyBackupStore: SafetyBackupStore = {
  secureAndVerifySafetyBackup,
  getVerifiedSafetyBackupById,
  listSafetyBackupCheckpoints,
};
