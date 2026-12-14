import { evaluateLocationDeletion } from '../utils/destructiveGuards';
import { getLoadedP3CToolForSpool } from '../utils/filamentLogic';
import { DestructiveConfirmDialog, ConfirmDetailRow } from '../components/DestructiveConfirmDialog';
import { FileJson } from 'lucide-react';
import type { WorkspaceModel } from './useWorkspace';
import type { ConfirmationReviewModel } from './useConfirmationReview';
import type { InstallationModel } from './useInstallation';
import type { ConfirmedActionsModel } from './useConfirmedActions';

interface Props {
  workspace: WorkspaceModel;
  review: ConfirmationReviewModel;
  setup: InstallationModel;
  approval: ConfirmedActionsModel;
}

export function ConfirmationDialog({ workspace, review, setup, approval }: Props) {
  const {
    currentUser, rawCorruptedExported, activeSpools, activeLocations, activeP3CMap
  } = workspace;
  const {
    pendingConfirm, setPendingConfirm, confirmProgressMessage, setConfirmProgressMessage,
    confirmStaleChanges, setConfirmStaleChanges
  } = review;
  const { handleDownloadCorruptedRawData } = setup;
  const {
    refreshPendingDestructiveSnapshot, executePendingDestructiveAction
  } = approval;

  return (
    <>
      {/* Priority 2: Unified Destructive Action Confirmation Dialogue */}
      {pendingConfirm && (() => {
        let title = '';
        let subtitle: string | undefined;
        let variant: 'danger' | 'warning' = 'danger';
        let details: ConfirmDetailRow[] = [];
        let consequences: string[] = [];
        let confirmLabel = 'Confirm';
        let requiredPhrase: string | undefined;
        let requiresVerifiedCheckpoint = false;
        let confirmDisabled = false;
        let confirmDisabledReason: string | null = null;
        let extraContent: React.ReactNode = null;

        switch (pendingConfirm.kind) {
          case 'delete_spool': {
            const sp = pendingConfirm.spool;
            const activeTool = getLoadedP3CToolForSpool(activeP3CMap.slots, sp.id);
            title = `Delete Spool #${sp.spoolCode}?`;
            subtitle = 'Move this spool out of inventory. Recover it later from the archive.';
            variant = 'danger';
            confirmLabel = 'Delete Spool';
            details = [
              { label: 'Spool Code', value: <span className="font-mono">#{sp.spoolCode}</span> },
              {
                label: 'Brand, Material & Colour',
                value: (
                  <span className="inline-flex items-center gap-1.5 justify-end">
                    <span
                      className="inline-block w-3 h-3 rounded-full border border-slate-300 shrink-0"
                      style={{ backgroundColor: sp.colorHex }}
                      aria-hidden="true"
                    />
                    <span>
                      {sp.brand} · {sp.material} — {sp.colorName}
                    </span>
                  </span>
                ),
              },
              {
                label: 'Remaining Weight',
                value: `${sp.remainingWeightG.toLocaleString()}g of ${sp.initialWeightG.toLocaleString()}g`,
                highlight: sp.remainingWeightG > 0 ? 'amber' : 'none',
              },
              { label: 'Current Storage Location', value: sp.location },
              {
                label: 'Active Hardware Assignment',
                value: activeTool ? `Bambu H3C Tool ${activeTool} (Loaded)` : 'None',
                highlight: activeTool ? 'amber' : 'none',
              },
            ];
            consequences = [
              `Moves Spool #${sp.spoolCode} from your active inventory.`,
              `Spool code #${sp.spoolCode} stays reserved for the original spool.`,
              activeTool
                ? `Active hardware slot Tool ${activeTool} will be safely cleared with no orphaned references.`
                : 'Any linked hardware slot references will be verified and kept consistent.',
            ];
            break;
          }

          case 'finish_spool': {
            const sp = pendingConfirm.spool;
            const activeTool = getLoadedP3CToolForSpool(activeP3CMap.slots, sp.id);
            title = `Mark Spool #${sp.spoolCode} as Finished?`;
            subtitle = `${pendingConfirm.sourceLabel} — remaining filament will be set to 0g.`;
            variant = 'warning';
            confirmLabel = 'Mark as Finished (0g)';
            details = [
              { label: 'Spool Code', value: <span className="font-mono">#{sp.spoolCode}</span> },
              {
                label: 'Brand, Material & Colour',
                value: `${sp.brand} · ${sp.material} — ${sp.colorName}`,
              },
              { label: 'Current Storage Location', value: sp.location },
              {
                label: 'Weight to Be Discarded',
                value: `${pendingConfirm.discardedWeightG.toLocaleString()}g → 0g`,
                highlight: 'amber',
              },
              {
                label: 'Active Hardware Assignment',
                value: activeTool ? `Bambu H3C Tool ${activeTool} (will be unloaded)` : 'None',
                highlight: activeTool ? 'amber' : 'none',
              },
            ];
            consequences = [
              `Sets remaining weight from ${pendingConfirm.discardedWeightG.toLocaleString()}g to 0g and marks the spool as Status 2 (Finished).`,
              currentUser ? 'Records usage in shared history.' : 'Records the deducted grams in your local weight-change activity log.',
              activeTool
                ? `Unloads Spool #${sp.spoolCode} from Bambu H3C Tool ${activeTool}.`
                : 'No spools are deleted by this action; finished spools remain available for archiving.',
            ];
            break;
          }

          case 'delete_location': {
            const loc = pendingConfirm.location;
            const evalRes = evaluateLocationDeletion({
              targetLocation: loc,
              locations: activeLocations,
              spools: activeSpools,
              p3cSlotMap: activeP3CMap,
              proposedFallbackLocationName: pendingConfirm.selectedDestination,
            });
            title = `Delete Location "${loc.name}"?`;
            subtitle =
              evalRes.affectedSpools.length > 0
                ? 'Select a valid destination shelf for affected spools before deleting.'
                : 'This storage location currently has no assigned spools.';
            variant = 'danger';
            confirmLabel =
              evalRes.affectedSpools.length > 0
                ? 'Reassign Spools & Delete Location'
                : 'Delete Location';
            confirmDisabled = !evalRes.canDelete;
            confirmDisabledReason = evalRes.blockingReason;
            details = [
              { label: 'Location Name', value: loc.name },
              {
                label: 'Location Type',
                value: loc.category === 'hardware' ? `Hardware Unit (${loc.slotCount} slots)` : 'Room Storage Shelf',
              },
              {
                label: 'Affected Spools',
                value:
                  evalRes.affectedSpools.length === 0
                    ? '0 spools (empty)'
                    : `${evalRes.affectedSpools.length} total (${evalRes.activeAffectedCount} active, ${evalRes.finishedAffectedCount} finished)`,
                highlight: evalRes.affectedSpools.length > 0 ? 'amber' : 'none',
              },
              ...(evalRes.affectedP3CTools.length > 0
                ? [
                    {
                      label: 'Affected H3C Tools',
                      value: evalRes.affectedP3CTools.join(', '),
                      highlight: 'amber' as const,
                    },
                  ]
                : []),
            ];
            consequences =
              evalRes.affectedSpools.length > 0
                ? [
                    `Deletes "${loc.name}" from your printer room storage locations.`,
                    `Reassigns all ${evalRes.affectedSpools.length} affected spool(s) atomically to "${pendingConfirm.selectedDestination || '(select destination)'}".`,
                    evalRes.affectedP3CTools.length > 0
                      ? `Clears affected Bambu H3C tool slot mapping(s): ${evalRes.affectedP3CTools.join(', ')}.`
                      : 'Preserves all spool weights, codes, dates, and usage history.',
                  ]
                : [
                    `Permanently removes empty location "${loc.name}" from your storage list.`,
                    'No filament spools are affected.',
                  ];

            if (evalRes.affectedSpools.length > 0 && evalRes.validDestinations.length > 0) {
              extraContent = (
                <div className="space-y-1.5">
                  <label
                    htmlFor="delete-location-destination"
                    className="block text-xs font-semibold text-slate-800"
                  >
                    Destination Storage Shelf for {evalRes.affectedSpools.length} Affected Spool
                    {evalRes.affectedSpools.length === 1 ? '' : 's'}
                  </label>
                  <select
                    id="delete-location-destination"
                    value={pendingConfirm.selectedDestination}
                    onChange={(e) => {
                      const nextDest = e.target.value;
                      setPendingConfirm((prev) =>
                        prev && prev.kind === 'delete_location'
                          ? {
                              ...prev,
                              selectedDestination: nextDest,
                              snapshot: {
                                ...prev.snapshot,
                                fallbackLocationName: nextDest,
                              },
                            }
                          : prev
                      );
                    }}
                    className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                  >
                    {evalRes.validDestinations.map((dest) => (
                      <option key={dest.id} value={dest.name}>
                        {dest.name}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }
            break;
          }

          case 'clear_usage_log':
            title = 'Clear Filament Activity Log?';
            subtitle = currentUser ? 'Clear shared history on both machines.' : 'Confirm permanent removal of local weight-change history.';
            variant = 'danger';
            confirmLabel = 'Clear Activity Log';
            requiresVerifiedCheckpoint = true;
            details = [
              {
                label: 'Activity Entries to Delete',
                value: `${pendingConfirm.snapshot.entryCount.toLocaleString()} entries`,
                highlight: 'red',
              },
              { label: 'Scope', value: currentUser ? 'Both machines' : 'Local workstation usage log' },
            ];
            consequences = [
              'Creates and independently verifies an IndexedDB recovery checkpoint before clearing.',
              `Deletes all ${pendingConfirm.snapshot.entryCount.toLocaleString()} recorded weight-change log entries.`,
              'Does not alter current spool remaining weights or inventory counts.',
            ];
            break;

          case 'reset_cost_overrides':
            title = 'Reset All Custom Spool Price Overrides?';
            subtitle = (currentUser ? 'Both machines. ' : '') + 'Revert every custom per-spool price to its Brand + Material default.';
            variant = 'danger';
            confirmLabel = 'Reset All Overrides';
            requiresVerifiedCheckpoint = true;
            details = [
              {
                label: 'Custom Overrides to Clear',
                value: `${pendingConfirm.snapshot.overrideCount.toLocaleString()} spools`,
                highlight: 'red',
              },
              { label: 'Brand + Material Defaults', value: 'Preserved unchanged' },
            ];
            consequences = [
              'Creates and independently verifies an IndexedDB recovery checkpoint before resetting.',
              `Removes all ${pendingConfirm.snapshot.overrideCount.toLocaleString()} individual custom spool purchase prices.`,
              'Recalculates affected roll valuations using Brand + Material default prices.',
            ];
            break;

          case 'bulk_pricing_overwrite':
            title = `Overwrite ${pendingConfirm.rules.length} Brand + Material Pricing Rules?`;
            subtitle = (currentUser ? 'Both machines. ' : '') + 'Confirm bulk update of multiple existing default roll prices.';
            variant = 'warning';
            confirmLabel = `Update ${pendingConfirm.rules.length} Pricing Rules`;
            requiresVerifiedCheckpoint = true;
            details = [
              { label: 'Affected Rules', value: `${pendingConfirm.rules.length} Brand + Material rules`, highlight: 'amber' },
              { label: 'Rule Summary', value: pendingConfirm.summaryLabel },
            ];
            consequences = [
              'Creates and independently verifies an IndexedDB recovery checkpoint before applying.',
              `Overwrites ${pendingConfirm.rules.length} existing Brand + Material default prices.`,
              'Individual per-spool custom price overrides remain preserved.',
            ];
            break;

          case 'replace_inventory':
            title = pendingConfirm.isDemonstrationPreset
              ? 'Replace Inventory with 100-Roll Demonstration Set?'
              : 'Replace Entire Inventory from CSV?';
            subtitle = 'This full replacement overwrites your existing active spool records.';
            variant = 'danger';
            confirmLabel = pendingConfirm.isDemonstrationPreset
              ? 'Load 100-Roll Demo Inventory'
              : 'Replace Inventory';
            requiredPhrase = 'REPLACE';
            requiresVerifiedCheckpoint = true;
            details = [
              {
                label: 'Current Inventory',
                value: `${pendingConfirm.snapshot.existingSpoolCount} existing spools`,
                highlight: 'red',
              },
              {
                label: 'Incoming Replacement',
                value: `${pendingConfirm.newSpools.length} spools`,
                highlight: 'amber',
              },
              {
                label: 'Operation Mode',
                value: pendingConfirm.isDemonstrationPreset
                  ? 'Isolated Demonstration Dataset'
                  : 'Full CSV Inventory Replacement',
              },
            ];
            consequences = [
              'Creates and independently verifies an IndexedDB recovery checkpoint before writing.',
              `Replaces your ${pendingConfirm.snapshot.existingSpoolCount} current spool record(s) with ${pendingConfirm.newSpools.length} incoming record(s).`,
              'Preserves the permanent monotonic spool counter so previously retired codes are never reused.',
              ...(pendingConfirm.isDemonstrationPreset
                ? ['Marks this dataset as a Demonstration Inventory so it will never auto-seed cloud storage.']
                : []),
            ];
            break;

          case 'reset_corrupted_storage':
            title = 'Guided Reset of Corrupted Storage Key(s)?';
            subtitle = 'Reset ONLY the unreadable local storage keys to restore normal operation.';
            variant = 'danger';
            confirmLabel = 'Reset Corrupted Key(s)';
            requiredPhrase = 'REPLACE';
            details = [
              {
                label: 'Corrupted Keys to Reset',
                value: `${pendingConfirm.corruptedKeyList.length} key(s)`,
                highlight: 'red',
              },
              {
                label: 'Raw Forensic Export',
                value: rawCorruptedExported ? 'Downloaded' : 'Not downloaded yet',
                highlight: rawCorruptedExported ? 'none' : 'amber',
              },
            ];
            consequences = [
              'Overwrites ONLY the listed corrupted key(s) with clean defaults; all valid local keys remain untouched.',
              'If you have not downloaded the raw corrupted JSON payload yet, save a copy below before resetting.',
              'You can restore your full inventory from Backup & Restore (IndexedDB safety checkpoints or JSON backup) immediately afterwards.',
            ];
            if (!rawCorruptedExported) {
              extraContent = (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg space-y-2">
                  <p className="text-xs font-medium text-amber-950">
                    Recommended before resetting: download a copy of the exact unmodified raw
                    corrupted localStorage payloads for inspection.
                  </p>
                  <button
                    type="button"
                    onClick={handleDownloadCorruptedRawData}
                    className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5" />
                    <span>Download Preserved Raw Data (JSON)</span>
                  </button>
                </div>
              );
            }
            break;
        }

        return (
          <DestructiveConfirmDialog
            isOpen={true}
            title={title}
            subtitle={subtitle}
            variant={variant}
            details={details}
            consequences={consequences}
            confirmLabel={confirmLabel}
            requiredPhrase={requiredPhrase}
            requiresVerifiedCheckpoint={requiresVerifiedCheckpoint}
            confirmDisabled={confirmDisabled}
            confirmDisabledReason={confirmDisabledReason}
            extraContent={extraContent}
            progressMessage={confirmProgressMessage}
            staleChanges={confirmStaleChanges}
            onRefreshSnapshot={refreshPendingDestructiveSnapshot}
            onCancel={() => {
              setPendingConfirm(null);
              setConfirmStaleChanges(null);
              setConfirmProgressMessage(null);
            }}
            onConfirm={executePendingDestructiveAction}
          />
        );
      })()}
    </>
  );
}
