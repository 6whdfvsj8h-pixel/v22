import { clearCachedGoogleAccessToken } from '../firebase';
import { ScaleTareModal } from '../components/ScaleTareModal';
import { SpoolFormModal } from '../components/SpoolFormModal';
import { ArchiveFinishedModal } from '../components/ArchiveFinishedModal';
import { BackupRestoreModal } from '../components/BackupRestoreModal';
import { readRestoreJournal } from '../utils/backupRestore';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { AccountActionsModel } from './useAccountActions';
import type { SpoolActionsModel } from './useSpoolActions';
import type { ArchiveActionsModel } from './useArchiveActions';

interface Props {
  workspace: WorkspaceModel;
  persistence: PersistenceModel;
  account: AccountActionsModel;
  spools: SpoolActionsModel;
  history: ArchiveActionsModel;
}

export function EditorDialogs({ workspace, persistence, account, spools, history }: Props) {
  const {
    currentDevice, currentUser, cloudDatasetRegistry, profile, usageLog, googleAccessToken,
    setGoogleAccessToken, isSpoolModalOpen, setIsSpoolModalOpen, editingSpool, setEditingSpool,
    scaleModalSpool, setScaleModalSpool, archiveModalSpools, setArchiveModalSpools,
    isBackupModalOpen, setIsBackupModalOpen, backupModalInitialTab, setBackupModalInitialTab,
    setHasUnresolvedRecoveryJournal, showBanner, reloadAllLocalState, activeSpools,
    activeLocations, activeP3CMap, activeCostConfig, activeCounterSettings,
    nextAvailableSpoolNumber, dynamicLocationPresets, currentDatasetRevision, ensureFreshForm
  } = workspace;
  const { persistCounterSettings } = persistence;
  const { handleConnectGoogleSheets } = account;
  const { handleSaveSpool, handleApplyScaleTareWeight } = spools;
  const { handleRemoveExportedSpools } = history;

  return (
    <>
      {/* Modals */}
      {isSpoolModalOpen && (
        <SpoolFormModal
          initialSpool={editingSpool && editingSpool.id ? editingSpool : null}
          defaultLocation={editingSpool && !editingSpool.id ? editingSpool.location : undefined}
          locationPresets={dynamicLocationPresets}
          nextSpoolNumber={nextAvailableSpoolNumber}
          currentDevice={currentDevice}
          costConfig={activeCostConfig}
          onClose={() => {
            setIsSpoolModalOpen(false);
            setEditingSpool(null);
          }}
          onSave={async (input, existingId, customPriceGbp) =>
            { ensureFreshForm(); return handleSaveSpool(input, existingId, 'Spool Edit', customPriceGbp); }
          }
        />
      )}

      {scaleModalSpool && (
        <ScaleTareModal
          spool={scaleModalSpool}
          onClose={() => setScaleModalSpool(null)}
          onApplyWeight={handleApplyScaleTareWeight}
        />
      )}

      {archiveModalSpools && archiveModalSpools.length > 0 && (
        <ArchiveFinishedModal
          targetSpools={archiveModalSpools}
          allSpools={activeSpools}
          locations={activeLocations}
          p3cSlotMap={activeP3CMap}
          usageLog={usageLog}
          costConfig={activeCostConfig}
          counterSettings={activeCounterSettings}
          currentRevision={currentDatasetRevision}
          googleAccessToken={googleAccessToken}
          onConnectGoogleSheets={handleConnectGoogleSheets}
          onClearGoogleToken={() => {
            clearCachedGoogleAccessToken();
            setGoogleAccessToken(null);
          }}
          onSaveArchiveSheetConfig={persistCounterSettings}
          onRemoveExportedSpools={handleRemoveExportedSpools}
          onClose={() => setArchiveModalSpools(null)}
        />
      )}

      {isBackupModalOpen && (!currentUser || profile) && (
        <BackupRestoreModal
          isOpen={isBackupModalOpen}
          initialTab={backupModalInitialTab}
          onClose={() => {
            setIsBackupModalOpen(false);
            setBackupModalInitialTab('export');
            setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
          }}
          currentDevice={currentDevice}
          spools={activeSpools}
          locations={activeLocations}
          p3cSlotMap={activeP3CMap}
          spoolCounter={activeCounterSettings}
          usageLog={usageLog}
          costConfig={activeCostConfig}
          isCloudSynced={Boolean(currentUser)}
          cloudDatasetRevision={cloudDatasetRegistry?.revision ?? 0}
          userId={currentUser?.uid || null}
          userEmail={currentUser?.email || null}
          emailVerified={Boolean(currentUser?.emailVerified)}
          onRestorationComplete={(summaryText) => {
            reloadAllLocalState();
            setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
            showBanner(summaryText, { durationMs: 6000 });
            setIsBackupModalOpen(false);
            setBackupModalInitialTab('export');
          }}
          onRecoveryCompleted={(message) => {
            reloadAllLocalState();
            setHasUnresolvedRecoveryJournal(Boolean(readRestoreJournal()));
            showBanner(message, { durationMs: 7000 });
          }}
        />
      )}
    </>
  );
}
