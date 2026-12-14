import { CsvImportExportView } from '../components/CsvImportExportView';
import { StorageLocationsView } from '../components/StorageLocationsView';
import { SyncWorkstationsView } from '../components/SyncWorkstationsView';
import { CLOUD_RESTORE_EMULATOR_VERIFIED } from '../utils/backupRestoreEngine';
import { ColorBlendingView } from '../components/ColorBlendingView';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { HardwareActionsModel } from './useHardwareActions';
import type { AccountActionsModel } from './useAccountActions';
import type { LocationActionsModel } from './useLocationActions';
import type { ArchiveActionsModel } from './useArchiveActions';
import type { CsvActionsModel } from './useCsvActions';
import type { CatalogueModel } from './useCatalogue';

interface Props {
  workspace: WorkspaceModel;
  persistence: PersistenceModel;
  hardware: HardwareActionsModel;
  account: AccountActionsModel;
  locations: LocationActionsModel;
  history: ArchiveActionsModel;
  csv: CsvActionsModel;
  catalogue: CatalogueModel;
}

export function WorkshopScreens({ workspace, persistence, hardware, account, locations, history, csv, catalogue }: Props) {
  const {
    currentDevice, activeTab, currentUser, isDemonstrationInventory,
    hasCorruptedLocalStorage, activeCloudSessionId, localUsageLog, localCostConfig, profile,
    lastSyncTime, setEditingSpool, setBannerNotice, showBanner, activeSpools, activeLocations,
    activeP3CMap, nextAvailableSpoolNumber, dynamicLocationPresets, openSpoolForm,
    handleSwitchDevice
  } = workspace;
  const { saveShared } = persistence;
  const { handleSwapOrUnloadHardwareSlot } = hardware;
  const { handleSignInGoogle, handleSignOut } = account;
  const { handleAddLocation, handleAmendLocation, requestDeleteLocation } = locations;
  const { requestDeleteSpool, archiveScope } = history;
  const { handleBulkImportSpools } = csv;
  const { openInventory } = catalogue;

  return (
    <>
      {activeTab === 'locations' && (
        <StorageLocationsView
          spools={activeSpools}
          locations={activeLocations}
          p3cSlotMap={activeP3CMap}
          locationPresets={dynamicLocationPresets}
          onSelectLocationFilter={(location) => openInventory(
            location.trim().toLowerCase() === 'finished' ? { stock: 'FINISHED' } : { location }
          )}
          onEditSpool={(spool) => {
            setEditingSpool(spool);
            openSpoolForm();
          }}
          onDeleteSpool={requestDeleteSpool}
          onOpenAddForLocation={(location) => {
            const nextNum = nextAvailableSpoolNumber;
            const isFin = location.trim().toLowerCase() === 'finished';
            setEditingSpool({
              id: '',
              userId: '',
              spoolCode: `SPL-${String(nextNum).padStart(4, '0')}`,
              brand: 'Bambu Labs',
              material: 'PLA',
              colorName: '',
              colorHex: '#2563EB',
              location,
              status: isFin ? 2 : 1,
              remainingWeightG: isFin ? 0 : 1000,
              initialWeightG: 1000,
              emptySpoolWeightG: 250,
              diameterMm: 1.75,
              nozzleTempC: '205-225',
              bedTempC: '55-65',
              notes: '',
              lastModifiedByDevice: currentDevice,
              createdAt: '',
              updatedAt: '',
            });
            openSpoolForm();
          }}
          onSwapOrUnloadHardwareSlot={handleSwapOrUnloadHardwareSlot}
          onAddLocation={handleAddLocation}
          onAmendLocation={handleAmendLocation}
          onRequestDeleteLocation={requestDeleteLocation}
        />
      )}

      {activeTab === 'blending' && (
        <ColorBlendingView spools={activeSpools} scope={JSON.stringify([archiveScope,activeCloudSessionId])} />
      )}

      {activeTab === 'csv' && (
        <CsvImportExportView
          spools={activeSpools}
          currentDevice={currentDevice}
          isCloudSynced={Boolean(currentUser)}
          cloudDestructiveCsvLocked={Boolean(currentUser) && !CLOUD_RESTORE_EMULATOR_VERIFIED}
          onBulkImportSpools={handleBulkImportSpools}
        />
      )}

      {activeTab === 'sync' && (<>
        {currentUser && profile && <section className="rounded-xl border bg-white p-5 mb-4 text-sm">
          <h2 className="font-semibold">Shared prices and usage history</h2>
          <p>Both machines share prices and the latest 250 entries. This machine keeps its own identity and a separate local copy.</p>
          <p>Import adds missing prices and history. Shared prices take precedence. Check that local spool codes match this account first.</p>
          <button className="mt-3 rounded bg-slate-900 text-white px-4 py-2 disabled:opacity-50"
            disabled={isDemonstrationInventory || hasCorruptedLocalStorage}
            onClick={async()=>{
              try {
                await saveShared({bringLocal:{entries:localUsageLog,prices:localCostConfig}});
                showBanner('Local prices and history merged. Local copies preserved.');
              } catch(e) {setBannerNotice(String(e));}
            }}>Import this machine’s local prices and {localUsageLog.length} history entries</button>
        </section>}
        <SyncWorkstationsView
          currentDevice={currentDevice}
          onChangeDevice={handleSwitchDevice}
          isCloudSynced={Boolean(currentUser)}
          userEmail={currentUser?.email ?? null}
          lastSyncTimestamp={lastSyncTime}
          spools={activeSpools}
          onSignInGoogle={handleSignInGoogle}
          onSignOut={handleSignOut}
        />
      </>)}
    </>
  );
}
