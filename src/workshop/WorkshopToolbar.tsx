import { BambuP3CSlotMap } from '../components/BambuP3CSlotMap';
import {
  Download, Upload, Monitor, Laptop, Cloud, ExternalLink, Database, AlertTriangle, ShieldAlert,
  FileJson, Layers,
} from 'lucide-react';
import type { WorkspaceModel } from './useWorkspace';
import type { HardwareActionsModel } from './useHardwareActions';
import type { AccountActionsModel } from './useAccountActions';
import type { SpoolActionsModel } from './useSpoolActions';
import type { CsvActionsModel } from './useCsvActions';
import type { InstallationModel } from './useInstallation';

interface Props {
  workspace: WorkspaceModel;
  hardware: HardwareActionsModel;
  account: AccountActionsModel;
  spools: SpoolActionsModel;
  csv: CsvActionsModel;
  setup: InstallationModel;
}

export function WorkshopToolbar({ workspace, hardware, account, spools, csv, setup }: Props) {
  const {
    currentDevice, setActiveTab, currentUser, corruptedKeys, isNewInstallation,
    isDemonstrationInventory, rawCorruptedExported, hasCorruptedLocalStorage, activityError,
    profile, lastSyncTime, setIsBackupModalOpen, setBackupModalInitialTab,
    hasUnresolvedRecoveryJournal, bannerNotice, setBannerNotice, bannerLink, setBannerLink,
    activeSpools, activeP3CMap, dynamicLocationPresets, openScale, handleSwitchDevice
  } = workspace;
  const {
    handleAssignP3CSlot, handleUnloadP3CSlotWithUpdate, handleUpdateP3CNozzle,
    handleToggleP3CUnitStatus
  } = hardware;
  const { handleSignInGoogle } = account;
  const { handleQuickAdjustWeight } = spools;
  const { handleExportCsvQuick } = csv;
  const {
    handleChooseStartEmpty, handleChooseLoadDemoInventory, handleDownloadCorruptedRawData,
    requestResetCorruptedStorage
  } = setup;

  return (
    <>
      {hasCorruptedLocalStorage && (
        <section
          role="alert"
          aria-label="Local Storage Integrity Notice"
          className="p-4 text-xs text-red-950 bg-red-50 border border-red-300 rounded-xl space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1">
              <h2 className="text-sm font-bold text-red-950">
                Local Storage Integrity Notice — Corrupted Data Preserved
              </h2>
              <p className="text-red-900">
                SpoolVault detected unreadable or corrupted data in{' '}
                <strong>{Object.keys(corruptedKeys).length}</strong> local storage{' '}
                {Object.keys(corruptedKeys).length === 1 ? 'key' : 'keys'}. The original raw
                data has been left untouched and protected from automatic overwrites, demo
                regeneration, and cloud auto-seeding.
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-red-900">
                {Object.values(corruptedKeys).map((c) => (
                  <li key={c.storageKey}>
                    <strong>{c.label}</strong> (<span className="font-mono">{c.storageKey}</span>
                    ): {c.reason} ({c.rawLength.toLocaleString()} chars preserved)
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleDownloadCorruptedRawData}
              className="px-3 py-2 text-xs font-semibold text-red-950 bg-white border border-red-300 hover:bg-red-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <FileJson className="w-3.5 h-3.5" />
              <span>
                {rawCorruptedExported
                  ? 'Raw Corrupted Data Downloaded (Download Again)'
                  : 'Download Preserved Raw Data (JSON)'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBackupModalInitialTab('checkpoints');
                setIsBackupModalOpen(true);
              }}
              className="px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Database className="w-3.5 h-3.5" />
              <span>Open Backup &amp; Restore</span>
            </button>
            <button
              type="button"
              onClick={requestResetCorruptedStorage}
              className="px-3 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Guided Reset Corrupted Key(s)...</span>
            </button>
          </div>
        </section>
      )}

      {currentUser && !profile && <p role="status" className="bg-amber-50 p-3">
        {activityError ? 'Shared prices and history unavailable. Check your connection and permissions.' : 'Connecting to shared prices and history…'}
        {' '}Prices shown are estimates. Full backup is paused.
      </p>}
      {!currentUser && isDemonstrationInventory && !hasCorruptedLocalStorage && (
        <div
          role="status"
          className="px-4 py-2.5 text-xs font-medium text-indigo-950 bg-indigo-50 border border-indigo-200 rounded-lg flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-700 shrink-0" />
            <span>
              <strong>Demonstration Inventory Active</strong> — this sample dataset is strictly
              isolated from cloud sync and will never auto-seed or overwrite your cloud account.
            </span>
          </div>
        </div>
      )}

      {!currentUser && isNewInstallation && !hasCorruptedLocalStorage && (
        <section
          aria-label="First-Run Installation Setup"
          className="p-5 bg-white border-2 border-slate-300 rounded-xl shadow-xs space-y-4"
        >
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              Welcome to SpoolVault — Choose Your Starting Inventory
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl">
              No existing local inventory was found on this workstation. SpoolVault does not
              automatically generate sample data without your permission. Choose how you would
              like to start, or sign in to sync your existing cloud inventory.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleChooseStartEmpty}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer transition-colors"
            >
              Start with an Empty Inventory
            </button>
            <button
              type="button"
              onClick={handleChooseLoadDemoInventory}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer transition-colors"
            >
              Load 100-Roll Demonstration Inventory
            </button>
            <button
              type="button"
              onClick={handleSignInGoogle}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>Sign In to Load Cloud Inventory</span>
            </button>
          </div>
        </section>
      )}

      {hasUnresolvedRecoveryJournal && (
        <div
          role="alert"
          className="px-4 py-3 text-xs font-medium text-amber-950 bg-amber-50 border border-amber-300 rounded-lg flex flex-wrap items-center justify-between gap-3"
        >
          <span>
            An unresolved restoration journal is present. Review recovery status or restore from your verified IndexedDB safety checkpoints.
          </span>
          <button
            type="button"
            onClick={() => {
              setBackupModalInitialTab('checkpoints');
              setIsBackupModalOpen(true);
            }}
            className="px-3 py-1.5 text-xs font-bold text-white bg-amber-800 hover:bg-amber-900 rounded-md cursor-pointer transition-colors"
          >
            Open Safety Checkpoints &amp; Recovery
          </button>
        </div>
      )}

      {bannerNotice && (
        <div
          role="status"
          className="px-4 py-2.5 text-xs font-medium text-slate-800 bg-slate-200/80 border border-slate-300 rounded-lg flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span>{bannerNotice}</span>
            {bannerLink && (
              <a
                href={bannerLink.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:text-emerald-950 underline"
              >
                <span>{bannerLink.label}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setBannerNotice(null);
              setBannerLink(null);
            }}
            className="text-slate-600 hover:text-slate-900 font-semibold ml-4 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Workstation & Hardware Profile Toolbar */}
      <section
        aria-label="Printer Profile and Workstation Status"
        className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
      >
        <div className="flex flex-wrap items-center gap-3">

          {/* Machine Workstation Selector */}
          <span className="text-xs font-semibold text-slate-500">Machine:</span>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => handleSwitchDevice('Mac Mini M4 (Desktop)')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentDevice === 'Mac Mini M4 (Desktop)'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>Mac Mini M4</span>
            </button>
            <button
              type="button"
              onClick={() => handleSwitchDevice('Windows Laptop (Printer Room)')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentDevice === 'Windows Laptop (Printer Room)'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Laptop className="w-3.5 h-3.5" />
              <span>Windows Laptop</span>
            </button>
          </div>
          <span className="text-xs text-slate-500 hidden sm:inline">
            <span aria-hidden="true">·</span> Last update <span className="font-mono">{lastSyncTime}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {currentUser ? (
            <div className="text-xs text-emerald-800 font-medium flex items-center gap-1.5 px-2.5 py-1.5">
              <Cloud className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Cloud Sync Active ({currentUser.email})</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSignInGoogle}
              className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Cloud className="w-3.5 h-3.5 text-slate-700" />
              <span>Sign In to Sync Across Mac &amp; Windows</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsBackupModalOpen(true)}
            className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 shadow-2xs"
          >
            <Database className="w-3.5 h-3.5 text-slate-700" />
            <span>Backup &amp; Restore</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('csv')}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsvQuick}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </section>

      {/* Printer hardware and tool assignments */}
      <BambuP3CSlotMap
        spools={activeSpools}
        slotMap={activeP3CMap}
        locationPresets={dynamicLocationPresets}
        onAssignSlot={handleAssignP3CSlot}
        onUnloadSlotWithSpoolUpdate={handleUnloadP3CSlotWithUpdate}
        onUpdateNozzle={handleUpdateP3CNozzle}
        onToggleUnitStatus={handleToggleP3CUnitStatus}
        onQuickAdjustWeight={handleQuickAdjustWeight}
        onOpenScaleModal={openScale}
      />
    </>
  );
}
