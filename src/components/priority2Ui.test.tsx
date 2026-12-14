import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useState } from 'react';
import { JSDOM } from 'jsdom';
import type { Root } from 'react-dom/client';
import {
  DEFAULT_STORAGE_LOCATIONS,
  buildDefaultP3CSlotMap,
  createDefaultCostConfig,
} from '../utils/filamentLogic';
import { SpoolCounterSettings, SpoolRecord, StorageLocationConfig } from '../types';

// Enable React 19 act() support in Node + JSDOM
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function attachDomGlobals(dom: JSDOM) {
  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = dom.window.HTMLButtonElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = dom.window.HTMLInputElement;
  (globalThis as Record<string, unknown>).HTMLSelectElement = dom.window.HTMLSelectElement;
  (globalThis as Record<string, unknown>).Node = dom.window.Node;
  (globalThis as Record<string, unknown>).Event = dom.window.Event;
  (globalThis as Record<string, unknown>).KeyboardEvent = dom.window.KeyboardEvent;
  (globalThis as Record<string, unknown>).MouseEvent = dom.window.MouseEvent;
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  });
}

// Bootstrap an initial JSDOM window BEFORE importing react-dom/client so React detects DOM/input support cleanly
const bootstrapDom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:3000/',
  pretendToBeVisual: true,
});
attachDomGlobals(bootstrapDom);

const { createRoot } = await import('react-dom/client');
const { DestructiveConfirmDialog } = await import('./DestructiveConfirmDialog');
const { ArchiveFinishedModal } = await import('./ArchiveFinishedModal');
const { CsvImportExportView } = await import('./CsvImportExportView');
const { StorageLocationsView } = await import('./StorageLocationsView');
const { CostsAnalyticsView } = await import('./CostsAnalyticsView');

interface DomHarness {
  dom: JSDOM;
  container: HTMLDivElement;
  root: Root;
}

let harness: DomHarness | null = null;

function setupDom(): DomHarness {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost:3000/',
    pretendToBeVisual: true,
  });
  attachDomGlobals(dom);
  const container = dom.window.document.getElementById('root') as HTMLDivElement;
  const root = createRoot(container);
  harness = { dom, container, root };
  return harness;
}

function teardownDom() {
  if (!harness) return;
  act(() => {
    harness!.root.unmount();
  });
  harness.dom.window.close();
  harness = null;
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

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  const buttons = Array.from(container.querySelectorAll('button'));
  return buttons.find((b) => (b.textContent || '').trim().includes(text));
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const proto = harness!.dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new harness!.dom.window.Event('input', { bubbles: true }));
  input.dispatchEvent(new harness!.dom.window.Event('change', { bubbles: true }));
}

describe('Priority 2 — Rendered Interface Tests (React 19 + JSDOM)', () => {
  beforeEach(() => {
    setupDom();
  });

  afterEach(() => {
    teardownDom();
  });

  it('DestructiveConfirmDialog: Cancel receives initial focus, Enter NEVER confirms, Escape cancels, and focus returns to trigger', async () => {
    let confirmCalls = 0;

    const Wrapper: React.FC = () => {
      const [open, setOpen] = useState(false);
      return React.createElement(
        'div',
        null,
        React.createElement(
          'button',
          { id: 'trigger-delete', type: 'button', onClick: () => setOpen(true) },
          'Delete Trigger'
        ),
        React.createElement(DestructiveConfirmDialog, {
          isOpen: open,
          title: 'Delete Spool #SPL-0001?',
          details: [{ label: 'Spool Code', value: '#SPL-0001' }],
          consequences: ['Permanently deletes spool and retires code.'],
          confirmLabel: 'Delete Spool',
          onCancel: () => setOpen(false),
          onConfirm: () => {
            confirmCalls++;
            setOpen(false);
            return { ok: true };
          },
        })
      );
    };

    await act(async () => {
      harness!.root.render(React.createElement(Wrapper));
    });

    const triggerBtn = harness!.dom.window.document.getElementById('trigger-delete') as HTMLButtonElement;
    await act(async () => {
      triggerBtn.focus();
      triggerBtn.click();
    });

    // 1. Cancel receives initial focus
    const cancelBtn = findButtonByText(harness!.container, 'Cancel')!;
    const confirmBtn = findButtonByText(harness!.container, 'Delete Spool')!;
    assert.ok(cancelBtn);
    assert.ok(confirmBtn);
    assert.equal(harness!.dom.window.document.activeElement, cancelBtn, 'Cancel must receive initial focus');

    // 2. Pressing Enter while focused on confirm button MUST NOT confirm
    await act(async () => {
      confirmBtn.focus();
      confirmBtn.dispatchEvent(
        new harness!.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
    });
    assert.equal(confirmCalls, 0, 'Enter must NEVER trigger destructive confirmation');

    // 3. Pressing Escape cancels and restores focus to originating trigger button
    await act(async () => {
      harness!.dom.window.document.dispatchEvent(
        new harness!.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    assert.equal(confirmCalls, 0);
    assert.equal(harness!.container.querySelector('[role="alertdialog"]'), null);
    assert.equal(
      harness!.dom.window.document.activeElement,
      triggerBtn,
      'Closing dialogue must restore focus to originating control'
    );
  });

  it('DestructiveConfirmDialog: Space deliberately activates when Confirm is focused, phrase gate blocks until REPLACE, and double-clicks execute strictly once', async () => {
    let confirmCalls = 0;
    let resolveConfirm!: () => void;

    const Wrapper: React.FC = () => {
      const [open, setOpen] = useState(true);
      return React.createElement(DestructiveConfirmDialog, {
        isOpen: open,
        title: 'Replace Entire Inventory?',
        details: [{ label: 'Current Inventory', value: '118 spools' }],
        consequences: ['Replaces all current inventory records.'],
        confirmLabel: 'Replace Inventory',
        requiredPhrase: 'REPLACE',
        requiresVerifiedCheckpoint: true,
        onCancel: () => setOpen(false),
        onConfirm: async () => {
          confirmCalls++;
          await new Promise<void>((resolve) => {
            resolveConfirm = resolve;
          });
          setOpen(false);
          return { ok: true };
        },
      });
    };

    await act(async () => {
      harness!.root.render(React.createElement(Wrapper));
    });

    const confirmBtn = findButtonByText(harness!.container, 'Replace Inventory')!;
    const phraseInput = harness!.container.querySelector('input[type="text"]') as HTMLInputElement;
    assert.equal(confirmBtn.disabled, true, 'Confirm must be disabled before typing REPLACE');

    // Lowercase "replace" must still keep confirm disabled
    await act(async () => {
      setNativeInputValue(phraseInput, 'replace');
    });
    assert.equal(confirmBtn.disabled, true);

    // Pressing Enter inside the phrase input must NOT submit
    await act(async () => {
      phraseInput.dispatchEvent(
        new harness!.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
    });
    assert.equal(confirmCalls, 0);

    // Exact uppercase REPLACE unlocks confirm
    await act(async () => {
      setNativeInputValue(phraseInput, 'REPLACE');
    });
    assert.equal(confirmBtn.disabled, false);

    // Focus confirm button and fire rapid Space + rapid clicks while in-flight
    await act(async () => {
      confirmBtn.focus();
      confirmBtn.dispatchEvent(
        new harness!.dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      );
      confirmBtn.click();
      confirmBtn.click();
    });
    assert.equal(confirmCalls, 1, 'In-flight lock must ensure repeated Space/clicks execute strictly once');

    await act(async () => {
      resolveConfirm();
    });
    assert.equal(harness!.container.querySelector('[role="alertdialog"]'), null);
  });

  it('DestructiveConfirmDialog: stale revalidation drift displays updated changes, resets REPLACE, refocuses Cancel, and supports Refresh', async () => {
    let refreshed = false;

    const Wrapper: React.FC = () => {
      const [stale, setStale] = useState<string[] | null>(null);
      return React.createElement(DestructiveConfirmDialog, {
        isOpen: true,
        title: 'Replace Inventory?',
        details: [{ label: 'Rolls', value: '10 rolls' }],
        consequences: ['Replaces inventory.'],
        confirmLabel: 'Replace Inventory',
        requiredPhrase: 'REPLACE',
        staleChanges: stale,
        onRefreshSnapshot: () => {
          refreshed = true;
          setStale(null);
        },
        onCancel: () => {},
        onConfirm: async () => {
          const drift = ['Remaining weight changed from 700g to 420g.'];
          setStale(drift);
          return { ok: false, staleChanges: drift };
        },
      });
    };

    await act(async () => {
      harness!.root.render(React.createElement(Wrapper));
    });

    const phraseInput = harness!.container.querySelector('input[type="text"]') as HTMLInputElement;
    const confirmBtn = findButtonByText(harness!.container, 'Replace Inventory')!;
    const cancelBtn = findButtonByText(harness!.container, 'Cancel')!;

    await act(async () => {
      setNativeInputValue(phraseInput, 'REPLACE');
    });
    await act(async () => {
      confirmBtn.click();
    });

    assert.ok(harness!.container.textContent?.includes('Remaining weight changed from 700g to 420g.'));
    assert.equal(harness!.container.querySelector('input[type="text"]'), null, 'Phrase input hides while stale drift panel requires reload');
    assert.equal(harness!.dom.window.document.activeElement, cancelBtn, 'Focus must return to Cancel on stale drift');

    const refreshBtn = findButtonByText(harness!.container, 'Reload Updated Details')!;
    assert.ok(refreshBtn);
    await act(async () => {
      refreshBtn.click();
    });
    assert.equal(refreshed, true);
    const refreshedPhraseInput = harness!.container.querySelector('input[type="text"]') as HTMLInputElement;
    assert.equal(refreshedPhraseInput.value, '', 'Phrase input must be cleared after refreshing stale snapshot');
  });

  it('ArchiveFinishedModal (Google Sheets): Stage 1 exports WITHOUT deleting, Stage 2 cancel deletes zero, and Stage 2 retry NEVER duplicates Google Sheets export', async () => {
    const finSpool = makeSpool({
      id: 's-fin-1',
      spoolCode: 'SPL-0010',
      remainingWeightG: 0,
      status: 2,
      location: 'Finished',
    });
    const validSheetId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
    const counter: SpoolCounterSettings = {
      highestSpoolNumber: 10,
      archiveSheetId: validSheetId,
      archiveSheetName: 'Finished Spools',
      archiveSheetTab: 'Archived Spools',
    };

    let sheetsExportCalls = 0;
    let removeCalls = 0;
    let failFirstRemove = true;
    let closed = false;

    await act(async () => {
      harness!.root.render(
        React.createElement(ArchiveFinishedModal, {
          targetSpools: [finSpool],
          allSpools: [finSpool],
          locations: DEFAULT_STORAGE_LOCATIONS,
          p3cSlotMap: buildDefaultP3CSlotMap([finSpool]),
          usageLog: [],
          costConfig: createDefaultCostConfig([finSpool]),
          counterSettings: counter,
          currentRevision: 3,
          googleAccessToken: 'mock-oauth-token',
          onConnectGoogleSheets: async () => 'mock-oauth-token',
          onClearGoogleToken: () => {},
          onSaveArchiveSheetConfig: async () => {},
          onRemoveExportedSpools: async () => {
            removeCalls++;
            if (failFirstRemove) {
              failFirstRemove = false;
              return { ok: false, error: 'Simulated IndexedDB checkpoint verification failure' };
            }
            return { ok: true };
          },
          onClose: () => {
            closed = true;
          },
          exportSheetsFn: async () => {
            sheetsExportCalls++;
            return {
              appendedRows: 1,
              spreadsheetId: validSheetId,
              spreadsheetTitle: 'Finished Spools',
              spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${validSheetId}`,
              sheetTitle: 'Archived Spools',
            };
          },
        })
      );
    });

    // Stage 1: Click Export Only to Google Sheets
    const exportBtn = findButtonByText(harness!.container, 'Stage 1: Export to Google Sheets (1)')!;
    assert.ok(exportBtn);
    await act(async () => {
      exportBtn.click();
    });

    assert.equal(sheetsExportCalls, 1, 'Stage 1 should export to Google Sheets exactly once');
    assert.equal(removeCalls, 0, 'Stage 1 Google Sheets export MUST NOT auto-delete any records');

    // Stage 2: Keep & Close button should receive initial focus
    const keepCloseBtn = findButtonByText(harness!.container, 'Keep in SpoolVault & Close')!;
    assert.ok(keepCloseBtn);
    assert.equal(
      harness!.dom.window.document.activeElement,
      keepCloseBtn,
      'Keep in SpoolVault & Close must receive initial focus in Stage 2'
    );

    // Open Stage 2 removal confirmation
    const stage2RemoveBtn = findButtonByText(harness!.container, 'Stage 2: Remove 1 Exported Spool')!;
    assert.ok(stage2RemoveBtn);
    await act(async () => {
      stage2RemoveBtn.click();
    });

    // Confirm inside DestructiveConfirmDialog — first attempt fails checkpoint verification
    const alertDialog = harness!.container.querySelector<HTMLElement>('[role="alertdialog"]')!;
    assert.ok(alertDialog, 'Stage 2 removal must open DestructiveConfirmDialog');
    const confirmRemoveBtn = findButtonByText(alertDialog, 'Remove 1 Exported Spool')!;
    assert.ok(confirmRemoveBtn);
    await act(async () => {
      confirmRemoveBtn.click();
    });
    assert.equal(removeCalls, 1);
    assert.equal(sheetsExportCalls, 1, 'Failed Stage 2 removal must NOT repeat Google Sheets export');
    assert.ok(alertDialog.textContent?.includes('Simulated IndexedDB checkpoint verification failure'));

    // Retry Stage 2 removal — succeeds and STILL only 1 Google Sheets export total!
    await act(async () => {
      confirmRemoveBtn.click();
    });
    assert.equal(removeCalls, 2);
    assert.equal(sheetsExportCalls, 1, 'Retrying Stage 2 removal must NEVER duplicate Google Sheets export');
    assert.equal(closed, false); // Parent handles closing on ok:true
  });

  it('ArchiveFinishedModal (CSV): Stage 1 exports CSV without deleting and closing in Stage 2 leaves zero deletions', async () => {
    const finSpool = makeSpool({
      id: 's-fin-csv',
      spoolCode: 'SPL-0020',
      remainingWeightG: 0,
      status: 2,
      location: 'Finished',
    });

    let csvExportCalls = 0;
    let removeCalls = 0;
    let closed = false;

    await act(async () => {
      harness!.root.render(
        React.createElement(ArchiveFinishedModal, {
          targetSpools: [finSpool],
          allSpools: [finSpool],
          locations: DEFAULT_STORAGE_LOCATIONS,
          p3cSlotMap: buildDefaultP3CSlotMap([finSpool]),
          usageLog: [],
          costConfig: createDefaultCostConfig([finSpool]),
          counterSettings: { highestSpoolNumber: 20, archiveSheetId: '', archiveSheetName: '', archiveSheetTab: '' },
          currentRevision: 1,
          googleAccessToken: null,
          onConnectGoogleSheets: async () => null,
          onClearGoogleToken: () => {},
          onSaveArchiveSheetConfig: async () => {},
          onRemoveExportedSpools: async () => {
            removeCalls++;
            return { ok: true };
          },
          onClose: () => {
            closed = true;
          },
          exportCsvFn: () => {
            csvExportCalls++;
            return { filename: 'spoolvault-finished-archive-test.csv', rowCount: 1 };
          },
        })
      );
    });

    // Switch to CSV mode
    const csvTabBtn = findButtonByText(harness!.container, 'Download Sheets CSV')!;
    assert.ok(csvTabBtn);
    await act(async () => {
      csvTabBtn.click();
    });

    const downloadBtn = findButtonByText(harness!.container, 'Stage 1: Download Archive CSV (1)')!;
    assert.ok(downloadBtn);
    await act(async () => {
      downloadBtn.click();
    });

    assert.equal(csvExportCalls, 1);
    assert.equal(removeCalls, 0, 'Stage 1 CSV download MUST NOT delete any records');

    // Click Keep in SpoolVault & Close
    const keepCloseBtn = findButtonByText(harness!.container, 'Keep in SpoolVault & Close')!;
    assert.ok(keepCloseBtn);
    await act(async () => {
      keepCloseBtn.click();
    });
    assert.equal(closed, true);
    assert.equal(removeCalls, 0, 'Cancelling in Stage 2 after CSV export must delete zero records');
  });

  it('CsvImportExportView: defaults to Merge in local & cloud modes and disables 100-roll demo preset in cloud mode', async () => {
    const spools = [makeSpool()];

    // Local mode
    await act(async () => {
      harness!.root.render(
        React.createElement(CsvImportExportView, {
          spools,
          currentDevice: 'Mac Mini M4 (Desktop)',
          isCloudSynced: false,
          cloudDestructiveCsvLocked: false,
          onBulkImportSpools: async () => {},
        })
      );
    });

    const replaceCheckboxLocal = harness!.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    assert.ok(replaceCheckboxLocal);
    assert.equal(replaceCheckboxLocal.checked, false, 'Replace mode must be unchecked (Merge default) in local mode');

    // Cloud mode
    await act(async () => {
      harness!.root.render(
        React.createElement(CsvImportExportView, {
          spools,
          currentDevice: 'Mac Mini M4 (Desktop)',
          isCloudSynced: true,
          cloudDestructiveCsvLocked: true,
          onBulkImportSpools: async () => {},
        })
      );
    });

    const replaceCheckboxCloud = harness!.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    assert.equal(replaceCheckboxCloud.checked, false, 'Replace mode must be unchecked (Merge default) in cloud mode');
    assert.equal(replaceCheckboxCloud.disabled, true, 'Replace mode must be locked in cloud mode');

    const demoBtn = findButtonByText(harness!.container, 'Load 100-Roll Printer Room Preset')!;
    assert.ok(demoBtn);
    assert.equal(demoBtn.disabled, true, '100-roll demonstration preset must be disabled in cloud mode');
  });

  it('StorageLocationsView: empty and occupied location Remove buttons both route through onRequestDeleteLocation', async () => {
    const shelfOccupied: StorageLocationConfig = {
      id: 'loc-occ',
      name: 'Occupied Shelf',
      category: 'shelf',
      slotCount: 0,
      subtitle: 'Has spools',
    };
    const shelfEmpty: StorageLocationConfig = {
      id: 'loc-empty',
      name: 'Empty Shelf',
      category: 'shelf',
      slotCount: 0,
      subtitle: 'Empty',
    };
    const spools = [makeSpool({ location: 'Occupied Shelf' })];
    const requestedLocations: string[] = [];

    await act(async () => {
      harness!.root.render(
        React.createElement(StorageLocationsView, {
          spools,
          locations: [shelfOccupied, shelfEmpty],
          p3cSlotMap: buildDefaultP3CSlotMap(spools),
          onSelectLocationFilter: () => {},
          onEditSpool: () => {},
          onDeleteSpool: () => {},
          onOpenAddForLocation: () => {},
          onAddLocation: async () => {},
          onAmendLocation: async () => {},
          onRequestDeleteLocation: (loc) => {
            requestedLocations.push(loc.name);
          },
        })
      );
    });

    const removeButtons = Array.from(harness!.container.querySelectorAll('button')).filter(
      (b) => (b.textContent || '').trim() === 'Remove'
    );
    assert.equal(removeButtons.length, 2, 'Both occupied and empty shelves must show Remove buttons');

    await act(async () => {
      removeButtons[0].click();
      removeButtons[1].click();
    });

    assert.deepEqual(requestedLocations.sort(), ['Empty Shelf', 'Occupied Shelf']);
  });

  it('CostsAnalyticsView (Choice 2): Quick Rule single-rule edit is direct while multi-rule overwrite routes through confirmation callback', async () => {
    const spools = [
      makeSpool({ id: 's1', spoolCode: 'SPL-0001', brand: 'Bambu Labs', material: 'PLA' }),
      makeSpool({ id: 's2', spoolCode: 'SPL-0002', brand: 'Bambu Labs', material: 'PETG' }),
    ];
    let singleCalls = 0;
    let bulkCalls = 0;
    let bulkRuleCount = 0;

    await act(async () => {
      harness!.root.render(
        React.createElement(CostsAnalyticsView, {
          spools,
          costConfig: createDefaultCostConfig(spools),
          onUpdateBrandMaterialDefault: () => {
            singleCalls++;
          },
          onBulkUpdateBrandMaterialDefaults: (rules) => {
            bulkCalls++;
            bulkRuleCount = rules.length;
          },
          onUpdateSpoolPriceOverride: () => {},
          onResetAllCostOverrides: () => {},
          onEditSpool: () => {},
        })
      );
    });

    // 1. Default Quick Rule material is single 'PLA' -> executes directly without bulk confirmation
    const materialSelect = harness!.container.querySelector<HTMLSelectElement>('#quick-rule-material')!;
    const priceInput = harness!.container.querySelector<HTMLInputElement>('#quick-rule-price')!;
    const applyBtn = findButtonByText(harness!.container, 'Set Default Price')!;
    assert.ok(materialSelect);
    assert.ok(priceInput);
    assert.ok(applyBtn);

    await act(async () => {
      setNativeInputValue(priceInput, '18.50');
    });
    await act(async () => {
      applyBtn.click();
    });
    assert.equal(singleCalls, 1, 'Single-rule edit must stay straightforward and direct');
    assert.equal(bulkCalls, 0);

    // 2. Switch Quick Rule material to '__ALL_MATERIALS__' -> affects >= 2 existing rules -> routes through Choice 2 bulk confirmation
    await act(async () => {
      const proto = harness!.dom.window.HTMLSelectElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
      setter.call(materialSelect, '__ALL_MATERIALS__');
      materialSelect.dispatchEvent(new harness!.dom.window.Event('change', { bubbles: true }));
    });
    await act(async () => {
      setNativeInputValue(priceInput, '19.50');
    });
    await act(async () => {
      applyBtn.click();
    });

    assert.equal(bulkCalls, 1, 'Multi-rule Quick Rule overwrite must route through bulk confirmation');
    assert.ok(bulkRuleCount >= 2);
    assert.equal(singleCalls, 1);
  });
});
