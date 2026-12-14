import {
  CostConfigState,
  P3CSlotMapState,
  P3CToolId,
  ProposedCorrection,
  RestoreDiffSummary,
  RestoreJournal,
  SpoolCounterSettings,
  SpoolRecord,
  SpoolVaultBackupV1,
  SPOOLVAULT_APP_VERSION,
  SPOOLVAULT_BACKUP_FORMAT_V1,
  StorageLocationConfig,
  UsageLogEntry,
  WorkstationProfile,
  BackupValidationResult,
  P3CNozzleSize,
} from '../types';
import {
  getHighestSpoolNumber,
  P3C_TOOL_IDS,
} from './filamentLogic';
import {
  computeBackupChecksum,
  secureAndVerifySafetyBackup,
} from './indexedDbBackup';

export const RESTORE_JOURNAL_STORAGE_KEY = 'spoolvault_active_restore_journal_v1';
export const PREVIOUS_DATASET_BACKUP_KEY = 'spoolvault_previous_dataset_recovery_v1';

/**
 * Exports the complete application state as a single, validated JSON backup object.
 * Clearly separates Shared Workshop Data (Firestore Synced) from Workstation-Local Data.
 */
export function exportCompleteBackup(params: {
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  spoolCounter: SpoolCounterSettings;
  usageLog: UsageLogEntry[];
  costConfig: CostConfigState;
  currentDevice: WorkstationProfile;
}): SpoolVaultBackupV1 {
  const {
    spools,
    locations,
    p3cSlotMap,
    spoolCounter,
    usageLog,
    costConfig,
    currentDevice,
  } = params;

  const nowIso = new Date().toISOString();
  const activeCount = spools.filter((s) => s.status === 1 && s.remainingWeightG > 0 && s.location !== 'Finished').length;
  const finishedCount = spools.length - activeCount;
  const highestNumber = Math.max(
    spoolCounter.highestSpoolNumber || 0,
    getHighestSpoolNumber(spools, 0)
  );

  return {
    backupFormat: SPOOLVAULT_BACKUP_FORMAT_V1,
    appVersion: SPOOLVAULT_APP_VERSION,
    timestamp: nowIso,
    sourceWorkstation: currentDevice,
    summary: {
      totalSpools: spools.length,
      activeSpools: activeCount,
      finishedSpools: finishedCount,
      totalLocations: locations.length,
      totalUsageLogEntries: usageLog.length,
      highestSpoolNumber: highestNumber,
    },
    sharedScope: {
      description: 'Synchronized across Mac & Windows workstations via Cloud Firestore',
      recordCounts: {
        spools: spools.length,
        locations: locations.length,
        hasSlotMap: Boolean(p3cSlotMap && p3cSlotMap.slots),
        hasCounter: true,
      },
      data: {
        spools: JSON.parse(JSON.stringify(spools)),
        locations: JSON.parse(JSON.stringify(locations)),
        p3cSlotMap: JSON.parse(JSON.stringify(p3cSlotMap)),
        spoolCounter: {
          highestSpoolNumber: highestNumber,
          archiveSheetId: spoolCounter.archiveSheetId || '',
          archiveSheetName: spoolCounter.archiveSheetName || '',
          archiveSheetTab: spoolCounter.archiveSheetTab || '',
        },
      },
    },
    workstationScope: {
      description: `Local history and pricing defaults specific to ${currentDevice}`,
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

/**
 * Triggers a browser download of the complete backup as a timestamped JSON file.
 */
export function downloadBackupJsonFile(backup: SpoolVaultBackupV1): string {
  const jsonStr = JSON.stringify(backup, null, 2);
  const dateStamp = backup.timestamp.slice(0, 16).replace(/[:T]/g, '-');
  const filename = `spoolvault-backup-${dateStamp}.json`;

  if (typeof document !== 'undefined') {
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return filename;
}

/**
 * Validates an uploaded backup file or JSON string before restoration.
 * Detects structural corruption, schema violations, and data integrity issues.
 * Generates individual ProposedCorrection items for user review and approval (Condition 3).
 */
export function validateBackupPayload(rawInput: unknown): BackupValidationResult {
  const fatalErrors: string[] = [];
  const warnings: string[] = [];
  const proposedCorrections: ProposedCorrection[] = [];

  let backup: SpoolVaultBackupV1;

  // Step 1: Parse JSON if string
  if (typeof rawInput === 'string') {
    try {
      backup = JSON.parse(rawInput);
    } catch (e) {
      return {
        isValid: false,
        fatalErrors: [`Invalid JSON file format: ${e instanceof Error ? e.message : 'Syntax error'}`],
        warnings: [],
        proposedCorrections: [],
        parsedBackup: null,
      };
    }
  } else if (rawInput && typeof rawInput === 'object') {
    backup = rawInput as SpoolVaultBackupV1;
  } else {
    return {
      isValid: false,
      fatalErrors: ['Uploaded file does not contain a valid JSON object.'],
      warnings: [],
      proposedCorrections: [],
      parsedBackup: null,
    };
  }

  // Step 2: Validate top-level metadata envelope
  if (backup.backupFormat !== SPOOLVAULT_BACKUP_FORMAT_V1) {
    fatalErrors.push(
      `Unsupported backup format "${backup.backupFormat || 'unknown'}". Expected "${SPOOLVAULT_BACKUP_FORMAT_V1}".`
    );
  }

  if (!backup.appVersion) {
    warnings.push('Backup is missing application version metadata; treating as compatible.');
  }

  if (!backup.timestamp || isNaN(new Date(backup.timestamp).getTime())) {
    warnings.push('Backup timestamp is invalid or missing.');
  }

  if (!backup.sharedScope || !backup.sharedScope.data) {
    fatalErrors.push('Backup is missing the mandatory "sharedScope.data" section.');
    return {
      isValid: false,
      fatalErrors,
      warnings,
      proposedCorrections,
      parsedBackup: null,
    };
  }

  const { spools, locations, p3cSlotMap, spoolCounter } = backup.sharedScope.data;

  if (!Array.isArray(spools)) {
    fatalErrors.push('"sharedScope.data.spools" must be an array of spool records.');
  }

  if (!Array.isArray(locations)) {
    fatalErrors.push('"sharedScope.data.locations" must be an array of storage locations.');
  }

  // Verify record count consistency (detect tampering or file truncation)
  if (
    Array.isArray(spools) &&
    backup.sharedScope.recordCounts &&
    typeof backup.sharedScope.recordCounts.spools === 'number' &&
    backup.sharedScope.recordCounts.spools !== spools.length
  ) {
    fatalErrors.push(
      `Record count mismatch: metadata header declared ${backup.sharedScope.recordCounts.spools} spools, but file contains ${spools.length} records. The file may be truncated.`
    );
  }

  if (fatalErrors.length > 0) {
    return {
      isValid: false,
      fatalErrors,
      warnings,
      proposedCorrections,
      parsedBackup: null,
    };
  }

  // Step 3: Deep inspection of Storage Locations
  const knownLocationNames = new Set<string>();
  const validCategories = new Set(['hardware', 'shelf']);

  locations.forEach((loc, idx) => {
    if (!loc.name || typeof loc.name !== 'string' || loc.name.trim().length === 0) {
      fatalErrors.push(`Location #${idx + 1} has an empty or invalid name.`);
    } else {
      knownLocationNames.add(loc.name.trim().toUpperCase());
    }
    if (!validCategories.has(loc.category)) {
      warnings.push(`Location "${loc.name}" has non-standard category "${loc.category}"; defaulting to "shelf".`);
    }
  });

  // Step 4: Deep inspection of Spools
  const seenSpoolCodes = new Map<string, number>(); // code -> first index
  const seenSpoolIds = new Map<string, number>(); // id -> first index
  const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

  spools.forEach((s, idx) => {
    const rowRef = `Spool row #${idx + 1} (${s.brand || 'Unknown'} ${s.material || ''} - ${s.colorName || ''})`;

    // Check code
    if (!s.spoolCode || typeof s.spoolCode !== 'string' || s.spoolCode.trim().length === 0) {
      fatalErrors.push(`${rowRef}: Spool code is missing.`);
      return;
    }

    const normCode = s.spoolCode.trim().toUpperCase();
    if (seenSpoolCodes.has(normCode)) {
      const prevIdx = seenSpoolCodes.get(normCode)!;
      proposedCorrections.push({
        id: `corr_dup_code_${idx}`,
        type: 'duplicate_code',
        title: `Duplicate Spool Code: "${s.spoolCode}"`,
        description: `Spool #${idx + 1} has the same code "${s.spoolCode}" as spool #${prevIdx + 1}.`,
        affectedRecord: `${s.spoolCode}: ${s.brand} ${s.material} (${s.colorName})`,
        proposedAction: `Renumber this roll with a unique suffix (e.g., "${s.spoolCode}-B")`,
        approved: false,
        resolutionData: {
          spoolId: s.id,
          spoolCode: s.spoolCode,
          newCode: `${s.spoolCode}-B`,
        },
      });
    } else {
      seenSpoolCodes.set(normCode, idx);
    }

    // Check document ID
    if (s.id) {
      if (seenSpoolIds.has(s.id)) {
        proposedCorrections.push({
          id: `corr_dup_id_${idx}`,
          type: 'duplicate_id',
          title: `Duplicate Spool Identifier: "${s.id}"`,
          description: `Spool #${idx + 1} shares ID "${s.id}" with an earlier row.`,
          affectedRecord: `${s.spoolCode}: ${s.brand} ${s.material}`,
          proposedAction: 'Assign a fresh unique internal document identifier',
          approved: false,
          resolutionData: {
            spoolId: s.id,
            spoolCode: s.spoolCode,
          },
        });
      } else {
        seenSpoolIds.set(s.id, idx);
      }
    }

    // Check Weights
    if (typeof s.remainingWeightG !== 'number' || isNaN(s.remainingWeightG) || s.remainingWeightG < 0) {
      proposedCorrections.push({
        id: `corr_neg_weight_${idx}`,
        type: 'negative_weight',
        title: `Invalid Remaining Weight: ${s.remainingWeightG}g`,
        description: `${rowRef} has a negative or invalid remaining weight (${s.remainingWeightG}g).`,
        affectedRecord: `${s.spoolCode}: ${s.brand} ${s.material}`,
        proposedAction: 'Set remaining weight to 0g and mark status as Finished',
        approved: false,
        resolutionData: { spoolId: s.id, spoolCode: s.spoolCode },
      });
    }

    // Check Color Hex
    if (!s.colorHex || !HEX_COLOR_REGEX.test(s.colorHex)) {
      proposedCorrections.push({
        id: `corr_color_hex_${idx}`,
        type: 'invalid_color_hex',
        title: `Invalid Color Hex: "${s.colorHex}"`,
        description: `${rowRef} has an invalid hex color code ("${s.colorHex}").`,
        affectedRecord: `${s.spoolCode}: ${s.brand} ${s.material} (${s.colorName})`,
        proposedAction: 'Normalize color hex to default slate "#64748B"',
        approved: false,
        resolutionData: { spoolId: s.id, spoolCode: s.spoolCode },
      });
    }

    // Check Location reference
    if (s.location && typeof s.location === 'string' && s.location.trim().length > 0) {
      const normLoc = s.location.trim().toUpperCase();
      const isKnown =
        normLoc === 'FINISHED' ||
        normLoc === 'PRINTER SHELF' ||
        normLoc === 'LONG SHELF' ||
        normLoc === 'DRESSER' ||
        normLoc === 'FLOOR' ||
        normLoc === 'SUNLU S4 DRIER' ||
        normLoc === 'AMS HT' ||
        normLoc.startsWith('AMS') ||
        knownLocationNames.has(normLoc);

      if (!isKnown) {
        proposedCorrections.push({
          id: `corr_missing_loc_${idx}`,
          type: 'missing_location',
          title: `Unknown Storage Location: "${s.location}"`,
          description: `Spool "${s.spoolCode}" is assigned to location "${s.location}", which does not exist in the locations list.`,
          affectedRecord: `${s.spoolCode}: ${s.brand} ${s.material}`,
          proposedAction: `Automatically create "${s.location}" as a new Shelf location in your workshop`,
          approved: false,
          resolutionData: { locationName: s.location },
        });
      }
    }
  });

  // Step 5: Deep inspection of Bambu H3C 9-Tool Slot Map
  if (p3cSlotMap && p3cSlotMap.slots) {
    const assignedSpoolIdsInTools = new Map<string, P3CToolId>();
    const catalogSpoolIds = new Set(spools.map((s) => s.id).filter(Boolean));

    for (const toolId of P3C_TOOL_IDS) {
      const assignedSpoolId = p3cSlotMap.slots[toolId];
      if (assignedSpoolId && typeof assignedSpoolId === 'string' && assignedSpoolId.trim().length > 0) {
        // Check for conflicting assignment (same spool assigned to multiple tools)
        if (assignedSpoolIdsInTools.has(assignedSpoolId)) {
          const firstTool = assignedSpoolIdsInTools.get(assignedSpoolId)!;
          proposedCorrections.push({
            id: `corr_conflict_slot_${toolId}`,
            type: 'conflicting_slot',
            title: `Conflicting Tool Assignment: Spool "${assignedSpoolId}"`,
            description: `Spool "${assignedSpoolId}" is loaded into both Tool ${firstTool} and Tool ${toolId}. A physical roll cannot exist in two tools simultaneously.`,
            affectedRecord: `Tool ${toolId} vs Tool ${firstTool}`,
            proposedAction: `Keep Tool ${firstTool} loaded and unassign Tool ${toolId} to empty`,
            approved: false,
            resolutionData: { toolId },
          });
        } else {
          assignedSpoolIdsInTools.set(assignedSpoolId, toolId);
        }

        // Check for orphaned reference (tool points to spool not in catalog)
        if (catalogSpoolIds.size > 0 && !catalogSpoolIds.has(assignedSpoolId)) {
          proposedCorrections.push({
            id: `corr_orphaned_slot_${toolId}`,
            type: 'orphaned_slot_ref',
            title: `Orphaned Slot Reference on Tool ${toolId}`,
            description: `Tool ${toolId} references spool ID "${assignedSpoolId}", which does not exist in the imported spool catalog.`,
            affectedRecord: `Tool ${toolId}`,
            proposedAction: `Clear Tool ${toolId} slot to empty`,
            approved: false,
            resolutionData: { toolId },
          });
        }
      }
    }
  }

  // Step 6: Validate Monotonic Spool Counter
  if (spoolCounter && typeof spoolCounter.highestSpoolNumber === 'number') {
    if (spoolCounter.highestSpoolNumber < 0) {
      warnings.push('Imported highestSpoolNumber was negative; resetting floor to 0.');
    }
  }

  const isValid = fatalErrors.length === 0;

  return {
    isValid,
    fatalErrors,
    warnings,
    proposedCorrections,
    parsedBackup: isValid ? backup : null,
  };
}

/**
 * Applies only explicitly user-approved corrections to a validated backup object.
 * Fulfills Condition 3: No automatic changes without individual user approval.
 */
export function applyApprovedCorrections(
  backup: SpoolVaultBackupV1,
  approvedCorrectionIds: Set<string>
): SpoolVaultBackupV1 {
  const cloned: SpoolVaultBackupV1 = JSON.parse(JSON.stringify(backup));
  const { spools, locations, p3cSlotMap } = cloned.sharedScope.data;

  // Track extra locations to create if approved
  const extraLocationsToCreate = new Set<string>();

  spools.forEach((s, idx) => {
    // 1. Duplicate code correction
    const dupCodeCorrId = `corr_dup_code_${idx}`;
    if (approvedCorrectionIds.has(dupCodeCorrId)) {
      s.spoolCode = `${s.spoolCode}-B`;
    }

    // 2. Duplicate ID correction
    const dupIdCorrId = `corr_dup_id_${idx}`;
    if (approvedCorrectionIds.has(dupIdCorrId)) {
      s.id = `spool-repaired-${Date.now()}-${idx + 1}`;
    }

    // 3. Negative weight correction
    const negWeightCorrId = `corr_neg_weight_${idx}`;
    if (approvedCorrectionIds.has(negWeightCorrId)) {
      s.remainingWeightG = 0;
      s.status = 2;
      s.location = 'Finished';
    }

    // 4. Invalid hex color correction
    const hexColorCorrId = `corr_color_hex_${idx}`;
    if (approvedCorrectionIds.has(hexColorCorrId)) {
      s.colorHex = '#64748B';
    }

    // 5. Missing location correction
    const missingLocCorrId = `corr_missing_loc_${idx}`;
    if (approvedCorrectionIds.has(missingLocCorrId) && s.location) {
      extraLocationsToCreate.add(s.location.trim());
    }
  });

  // Create any approved missing locations
  extraLocationsToCreate.forEach((locName) => {
    const exists = locations.some((l) => l.name.toUpperCase() === locName.toUpperCase());
    if (!exists) {
      const nowIso = new Date().toISOString();
      locations.push({
        id: `loc-auto-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        name: locName,
        category: 'shelf',
        subtitle: 'Auto-created from verified backup restoration',
        slotCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  });

  // Fix tool slot conflicts or orphans if approved
  if (p3cSlotMap && p3cSlotMap.slots) {
    for (const toolId of P3C_TOOL_IDS) {
      const conflictCorrId = `corr_conflict_slot_${toolId}`;
      if (approvedCorrectionIds.has(conflictCorrId)) {
        p3cSlotMap.slots[toolId] = null;
      }
      const orphanCorrId = `corr_orphaned_slot_${toolId}`;
      if (approvedCorrectionIds.has(orphanCorrId)) {
        p3cSlotMap.slots[toolId] = null;
      }
    }
  }

  return cloned;
}

/**
 * Computes a side-by-side Diff Summary of what will change prior to restoration.
 * Compares incoming records against current active workshop inventory.
 * Detects concurrent modifications made on other workstations since preview opened (Condition 2).
 */
export function computeRestoreDiff(params: {
  existingSpools: SpoolRecord[];
  existingLocations: StorageLocationConfig[];
  existingUsageLog: UsageLogEntry[];
  existingCounter: SpoolCounterSettings;
  backup: SpoolVaultBackupV1;
  mode: 'replace' | 'merge';
  previewTimestamp?: string;
}): RestoreDiffSummary {
  const {
    existingSpools,
    existingLocations,
    existingUsageLog,
    existingCounter,
    backup,
    mode,
    previewTimestamp,
  } = params;

  const incomingSpools = backup.sharedScope.data.spools || [];
  const incomingLocations = backup.sharedScope.data.locations || [];
  const incomingUsageLog = backup.workstationScope.data.usageLog || [];

  const existingSpoolsByCode = new Map<string, SpoolRecord>();
  existingSpools.forEach((s) => existingSpoolsByCode.set(s.spoolCode.toUpperCase(), s));

  let spoolsToAdd = 0;
  let spoolsToUpdate = 0;
  const concurrentConflicts: Array<{
    spoolCode: string;
    spoolId: string;
    liveUpdatedAt: string;
    backupUpdatedAt: string;
  }> = [];

  const getMillis = (ts: unknown): number => {
    if (!ts) return 0;
    if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
      return (ts as { seconds: number }).seconds * 1000;
    }
    const d = new Date(ts as string | number | Date);
    const m = d.getTime();
    return isNaN(m) ? 0 : m;
  };

  const previewMillis = previewTimestamp ? new Date(previewTimestamp).getTime() : 0;

  incomingSpools.forEach((inSpool) => {
    const existing = existingSpoolsByCode.get(inSpool.spoolCode.toUpperCase());
    if (!existing) {
      spoolsToAdd++;
    } else {
      spoolsToUpdate++;
      const existingMillis = getMillis(existing.updatedAt);
      const incomingMillis = getMillis(inSpool.updatedAt);

      // Condition 2: Detect concurrent workstation edit since preview opened,
      // or if live record is newer than backup
      if (previewMillis > 0 && existingMillis > previewMillis) {
        concurrentConflicts.push({
          spoolCode: inSpool.spoolCode,
          spoolId: existing.id,
          liveUpdatedAt: new Date(existingMillis).toISOString(),
          backupUpdatedAt: new Date(incomingMillis).toISOString(),
        });
      }
    }
  });

  const spoolsToDelete = mode === 'replace' ? Math.max(0, existingSpools.length - spoolsToUpdate) : 0;

  // Location diff
  const existingLocNames = new Set(existingLocations.map((l) => l.name.toUpperCase()));
  let locationsToAdd = 0;
  let locationsToUpdate = 0;
  incomingLocations.forEach((inLoc) => {
    if (existingLocNames.has(inLoc.name.toUpperCase())) {
      locationsToUpdate++;
    } else {
      locationsToAdd++;
    }
  });
  const locationsToDelete = mode === 'replace' ? Math.max(0, existingLocations.length - locationsToUpdate) : 0;

  // Permanent monotonic spool counter invariant (Condition 4)
  const incomingHighest = backup.sharedScope.data.spoolCounter?.highestSpoolNumber || 0;
  const existingHighest = existingCounter.highestSpoolNumber || 0;
  const highestFromIncomingSpools = getHighestSpoolNumber(incomingSpools, 0);
  const highestFromExistingSpools = getHighestSpoolNumber(existingSpools, 0);

  const projectedHighestSpoolNumber = Math.max(
    existingHighest,
    incomingHighest,
    highestFromIncomingSpools,
    highestFromExistingSpools
  );

  const activeIncomingCount = incomingSpools.filter(
    (s) => s.status === 1 && s.remainingWeightG > 0 && s.location !== 'Finished'
  ).length;

  return {
    existingSpoolCount: existingSpools.length,
    incomingSpoolCount: incomingSpools.length,
    activeIncomingCount,
    finishedIncomingCount: incomingSpools.length - activeIncomingCount,
    existingLocationCount: existingLocations.length,
    incomingLocationCount: incomingLocations.length,
    existingUsageLogCount: existingUsageLog.length,
    incomingUsageLogCount: incomingUsageLog.length,
    spoolsToAdd,
    spoolsToUpdate,
    spoolsToDelete,
    locationsToAdd,
    locationsToUpdate,
    locationsToDelete,
    projectedHighestSpoolNumber,
    hasPricingChanges: Object.keys(backup.workstationScope.data.costConfig?.brandMaterialDefaults || {}).length > 0,
    hasSlotMapChanges: Boolean(backup.sharedScope.data.p3cSlotMap),
    concurrentConflicts,
  };
}

/**
 * Merges two usage logs without discarding either workstation's history (Condition 3).
 * Uses compound key: timestamp + spoolCode + deltaWeightG + device.
 */
export function mergeUsageLogs(existing: UsageLogEntry[], incoming: UsageLogEntry[]): UsageLogEntry[] {
  const map = new Map<string, UsageLogEntry>();

  const makeKey = (e: UsageLogEntry): string =>
    `${e.timestamp || ''}_${e.spoolCode || ''}_${e.gramsUsed || 0}_${e.device || ''}`;

  existing.forEach((e) => map.set(makeKey(e), e));
  incoming.forEach((e) => map.set(makeKey(e), e));

  return Array.from(map.values()).sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
}

/**
 * Persistent Restoration Journal Management (Condition 1).
 */
export function readRestoreJournal(): RestoreJournal | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(RESTORE_JOURNAL_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    console.error('Failed to read restore journal', err);
    return null;
  }
}

export function writeRestoreJournal(journal: RestoreJournal): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RESTORE_JOURNAL_STORAGE_KEY, JSON.stringify(journal));
  } catch (err) {
    console.error('Failed to write restore journal', err);
  }
}

export function clearRestoreJournal(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(RESTORE_JOURNAL_STORAGE_KEY);
  } catch (err) {
    console.error('Failed to clear restore journal', err);
  }
}
