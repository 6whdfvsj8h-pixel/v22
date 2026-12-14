import {
  computeInventorySnapshotFingerprint, createVerifiedRecoveryCheckpoint,
  INSTALL_STATE_STORAGE_KEY, InstallStateMetadata,
} from '../utils/destructiveGuards';
import {
  AtomicTransactionBudgetExceededError, DuplicateSpoolCodeError, executeCloudCsvImport,
  RetiredSpoolCodeError, StaleDatasetSessionError,
} from '../utils/firestoreRestoreBackend';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SpoolRecord, SpoolInput, SpoolCounterSettings } from '../types';
import {
  sanitizeSpoolInput, exportSpoolsToCsv, getHighestSpoolNumber, sanitizeP3CSlotMap, CsvSpoolField,
  CsvValidationError, getCsvProvidedFields, mergeSpoolInputWithExisting,
  resolvePreservedWorkstationAttribution, validateSpoolImportRow,
} from '../utils/filamentLogic';
import { normalizeSpoolCodeKey } from '../utils/backupRestoreEngine';
import { LOCAL_STORAGE_KEY, P3C_SLOT_MAP_STORAGE_KEY, SPOOL_COUNTER_STORAGE_KEY } from './storageKeys';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';

export function useCsvActions(
  workspace: WorkspaceModel,
  persistence: PersistenceModel,
  review: ConfirmationReviewModel
) {
  const {
    currentDevice, currentUser, localSpools, setLocalSpools, setIsNewInstallation,
    setIsDemonstrationInventory, activeCloudSessionId, setLocalP3CMap, usageLog, costConfig,
    setLocalCounterSettings, setLastSyncTime, setBannerNotice, showBanner, activeSpools,
    activeLocations, activeP3CMap, activeCostConfig, activeCounterSettings, currentDatasetRevision
  } = workspace;
  const { commitLocalWritesOrNotify, saveLocalSpools } = persistence;
  const {
    setConfirmProgressMessage, captureWriteGuard, changedMessage, openPendingConfirm
  } = review;
  const validateAndPrepareLocalImportRecords = (
    newSpools: SpoolInput[],
    providedFields?: readonly CsvSpoolField[]
  ): {
    preparedRecords: SpoolRecord[];
    existingByCode: Map<string, SpoolRecord>;
  } => {
    const explicitFieldSet =
      Array.isArray(providedFields) && providedFields.length > 0 ? new Set(providedFields) : null;
    const localValidationErrors: string[] = [];
    for (let idx = 0; idx < newSpools.length; idx++) {
      const raw = newSpools[idx];
      const rowFields = explicitFieldSet ?? getCsvProvidedFields(raw);
      const errs = validateSpoolImportRow(raw, idx + 1, rowFields);
      if (errs.length > 0) {
        localValidationErrors.push(...errs);
      }
    }
    if (localValidationErrors.length > 0) {
      throw new CsvValidationError(localValidationErrors);
    }

    const seenCodes = new Set<string>();
    const normalizedRows = newSpools.map((raw, idx) => {
      const rawCode = String(raw.spoolCode ?? '').trim();
      const norm = normalizeSpoolCodeKey(rawCode);
      if (seenCodes.has(norm)) {
        throw new Error(
          `CSV import rejected: duplicate spool code "${norm}" appears on multiple rows.`
        );
      }
      seenCodes.add(norm);
      return {
        raw,
        rowFields: explicitFieldSet ?? getCsvProvidedFields(raw),
        norm,
        idx,
      };
    });

    const existingByCode = new Map<string, SpoolRecord>();
    localSpools.forEach((s) => existingByCode.set(normalizeSpoolCodeKey(s.spoolCode), s));

    const nowIso = new Date().toISOString();
    const preparedRecords: SpoolRecord[] = normalizedRows.map(({ raw, rowFields, norm, idx }) => {
      const existing = existingByCode.get(norm);
      const clean = existing
        ? mergeSpoolInputWithExisting(existing, raw, rowFields, currentDevice)
        : sanitizeSpoolInput(
            {
              ...raw,
              lastModifiedByDevice:
                rowFields === null || rowFields.has('lastModifiedByDevice')
                  ? resolvePreservedWorkstationAttribution(
                      raw.lastModifiedByDevice,
                      currentDevice
                    )
                  : currentDevice,
            },
            idx + 1
          );
      return {
        ...clean,
        id: existing ? existing.id : `spool-${Date.now()}-${idx + 1}`,
        userId: 'local-workstation',
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
    });

    return { preparedRecords, existingByCode };
  };

  const commitBulkReplaceInventory = async (params: {
    newSpools: SpoolInput[];
    providedFields?: readonly CsvSpoolField[];
    isDemonstrationPreset: boolean;
    onCompleted?: (summaryText: string) => void;
  }): Promise<{ ok: boolean; error?: string }> => {
    const { newSpools, providedFields, isDemonstrationPreset, onCompleted } = params;

    if (currentUser && isDemonstrationPreset) {
      return {
        ok: false,
        error:
          'Demonstration inventory cannot be loaded into a cloud-synced account. Sign out first to test demonstration data locally.',
      };
    }

    // Create & independently verify IndexedDB recovery checkpoint BEFORE replacing inventory
    setConfirmProgressMessage('Creating & verifying IndexedDB recovery checkpoint...');
    const unchanged = captureWriteGuard();
    const checkpoint = await createVerifiedRecoveryCheckpoint({
      currentDevice,
      spools: activeSpools,
      locations: activeLocations,
      p3cSlotMap: activeP3CMap,
      spoolCounter: activeCounterSettings,
      usageLog,
      costConfig: activeCostConfig,
    });
    if (!unchanged()) {
      setConfirmProgressMessage(null);
      return { ok: false, error: changedMessage };
    }
    setConfirmProgressMessage(null);
    if (!checkpoint.ok) {
      return {
        ok: false,
        error: `Replacement aborted before changing any inventory because the recovery checkpoint could not be verified: ${checkpoint.error}`,
      };
    }

    if (currentUser) {
      try {
        setConfirmProgressMessage('Applying cloud inventory replacement...');
        const result = await executeCloudCsvImport({
          db,
          userId: currentUser.uid,
          emailVerified: currentUser.emailVerified,
          newSpools,
          replaceExisting: true,
          currentDevice,
          currentUsageLog: usageLog,
          currentCostConfig: costConfig,
          currentLocalCounter: activeCounterSettings,
          expectedActiveSessionId: activeCloudSessionId ?? '',
          providedFields,
          backendKind: 'production',
        });
        setConfirmProgressMessage(null);

        if (!result.success) {
          return {
            ok: false,
            error: result.error || `Cloud CSV import did not complete (${result.status}).`,
          };
        }
        const summaryText = `Replaced cloud inventory with ${newSpools.length} spools (checkpoint ${checkpoint.checkpointId} verified).`;
        onCompleted?.(summaryText);
        showBanner(summaryText, { durationMs: 6000 });
        return { ok: true };
      } catch (err) {
        setConfirmProgressMessage(null);
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Cloud CSV replacement failed.',
        };
      }
    }

    let preparedRecords: SpoolRecord[];
    try {
      preparedRecords = validateAndPrepareLocalImportRecords(newSpools, providedFields).preparedRecords;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'CSV validation failed.',
      };
    }

    const nextP3CMap = sanitizeP3CSlotMap(activeP3CMap, preparedRecords);
    const nextHighest = getHighestSpoolNumber(
      [...activeSpools, ...preparedRecords],
      activeCounterSettings.highestSpoolNumber
    );
    const nextCounter: SpoolCounterSettings = {
      ...activeCounterSettings,
      highestSpoolNumber: nextHighest,
    };
    const nextInstallMeta: InstallStateMetadata = {
      mode: isDemonstrationPreset ? 'demo' : 'user',
      initializedAt: new Date().toISOString(),
      isDemonstrationInventory: isDemonstrationPreset,
    };

    const res = commitLocalWritesOrNotify({
      writes: [
        { key: LOCAL_STORAGE_KEY, value: JSON.stringify(preparedRecords) },
        { key: P3C_SLOT_MAP_STORAGE_KEY, value: JSON.stringify(nextP3CMap) },
        { key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextCounter) },
        { key: INSTALL_STATE_STORAGE_KEY, value: JSON.stringify(nextInstallMeta) },
      ],
      relatedDependencyKeys: [
        LOCAL_STORAGE_KEY,
        P3C_SLOT_MAP_STORAGE_KEY,
        SPOOL_COUNTER_STORAGE_KEY,
        INSTALL_STATE_STORAGE_KEY,
      ],
      operationLabel: isDemonstrationPreset
        ? 'Load 100-roll demonstration inventory'
        : 'Replace inventory from CSV',
      safetyCheckpointId: checkpoint.checkpointId,
      safetyBackupHash: checkpoint.hash,
    });
    if (!res.ok) {
      return { ok: false, error: res.error || 'Local inventory replacement failed.' };
    }

    setLocalSpools(preparedRecords);
    setLocalP3CMap(nextP3CMap);
    setLocalCounterSettings(nextCounter);
    setIsNewInstallation(false);
    setIsDemonstrationInventory(isDemonstrationPreset);
    setLastSyncTime(
      new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    );

    const summaryText = isDemonstrationPreset
      ? `Loaded 100-roll demonstration inventory (checkpoint ${checkpoint.checkpointId} verified).`
      : `Replaced local inventory with ${preparedRecords.length} filament rolls (checkpoint ${checkpoint.checkpointId} verified).`;
    onCompleted?.(summaryText);
    showBanner(summaryText, { durationMs: 6000 });
    return { ok: true };
  };

  const handleBulkImportSpools = async (
    newSpools: SpoolInput[],
    replaceExisting: boolean,
    providedFields?: readonly CsvSpoolField[],
    options?: {
      isDemonstrationPreset?: boolean;
      onCompleted?: (summaryText: string) => void;
    }
  ) => {
    const isDemo = Boolean(options?.isDemonstrationPreset);
    if (currentUser && isDemo) {
      throw new Error(
        'Demonstration inventory is isolated from cloud accounts and cannot be loaded while signed in.'
      );
    }

    if (replaceExisting) {
      // Pre-validate rows immediately so invalid CSV fails fast before opening confirmation
      if (!currentUser) {
        validateAndPrepareLocalImportRecords(newSpools, providedFields);
      }
      openPendingConfirm({
        kind: 'replace_inventory',
        newSpools,
        providedFields,
        isDemonstrationPreset: isDemo,
        onCompleted: options?.onCompleted,
        snapshot: {
          kind: 'replace_inventory',
          capturedRevision: currentDatasetRevision,
          existingSpoolCount: activeSpools.length,
          inventoryFingerprint: computeInventorySnapshotFingerprint(activeSpools),
        },
      });
      return;
    }

    // Merge mode (non-destructive)
    if (currentUser) {
      try {
        const result = await executeCloudCsvImport({
          db,
          userId: currentUser.uid,
          emailVerified: currentUser.emailVerified,
          newSpools,
          replaceExisting: false,
          currentDevice,
          currentUsageLog: usageLog,
          currentCostConfig: costConfig,
          currentLocalCounter: activeCounterSettings,
          expectedActiveSessionId: activeCloudSessionId ?? '',
          providedFields,
          backendKind: 'production',
        });

        if (!result.success) {
          throw new Error(
            result.error || `Cloud CSV import did not complete (${result.status}).`
          );
        }
        options?.onCompleted?.(
          `Successfully merged ${newSpools.length} filament rolls into cloud inventory.`
        );
      } catch (err) {
        if (err instanceof StaleDatasetSessionError) {
          setBannerNotice(err.message);
          throw err;
        }
        if (
          err instanceof CsvValidationError ||
          err instanceof RetiredSpoolCodeError ||
          err instanceof DuplicateSpoolCodeError ||
          err instanceof AtomicTransactionBudgetExceededError
        ) {
          throw err;
        }
        if (err instanceof Error && err.message.includes('disabled until Firebase Emulator Suite')) {
          throw err;
        }
        handleFirestoreError(err, OperationType.WRITE, 'spools');
      }
    } else {
      const { preparedRecords, existingByCode } = validateAndPrepareLocalImportRecords(
        newSpools,
        providedFields
      );
      const mergedByCode = new Map<string, SpoolRecord>(existingByCode);
      preparedRecords.forEach((rec) =>
        mergedByCode.set(normalizeSpoolCodeKey(rec.spoolCode), rec)
      );
      const mergedList = Array.from(mergedByCode.values());
      const nextHighest = getHighestSpoolNumber(
        mergedList,
        activeCounterSettings.highestSpoolNumber
      );
      const nextCounter: SpoolCounterSettings = {
        ...activeCounterSettings,
        highestSpoolNumber: nextHighest,
      };
      const saved = saveLocalSpools(
        mergedList,
        [{ key: SPOOL_COUNTER_STORAGE_KEY, value: JSON.stringify(nextCounter) }],
        'Merge CSV spools into local inventory'
      );
      if (!saved) {
        throw new Error('Could not persist merged CSV spools because local storage write was blocked or failed.');
      }
      setLocalCounterSettings(nextCounter);
      options?.onCompleted?.(
        `Successfully merged ${preparedRecords.length} filament rolls into local inventory.`
      );
    }
  };

  const handleExportCsvQuick = () => {
    const csvOutput = exportSpoolsToCsv(activeSpools);
    const blob = new Blob([csvOutput], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `spoolvault-inventory-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return {
    commitBulkReplaceInventory, handleBulkImportSpools, handleExportCsvQuick
  };
}

export type CsvActionsModel = ReturnType<typeof useCsvActions>;
