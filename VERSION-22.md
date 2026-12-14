# SpoolVault 22 · Code restructuring

Unpublished development source. This ZIP contains application code and synthetic verification results. Keep personal inventory exports separately. The original Firebase configuration is still present. Starting the ordinary app may connect to production. Use the isolated tests below for development.

## Where to make changes

App.tsx now composes the application in 91 lines. The previous 5,561-line file has been separated into the following modules under src/workshop. The existing components and utilities remain in their original folders.

| Area | Modules | Responsibility |
|---|---|---|
| Workspace | useWorkspace, useInventorySync | State, active dataset, startup recovery, storage events, authentication and cloud listeners |
| Data writes | usePersistence, storageKeys, slotMapDocument | Local rollback, usage and pricing, counters, restore-compatible storage keys and hardware document encoding |
| Inventory | useCatalogue, InventoryScreen | Search, print requirements, sorting, metrics and table controls |
| Day-to-day changes | useSpoolActions, useHardwareActions, useLocationActions | Spool forms, weighing, adjustments, hardware slots and location changes |
| Safety | useConfirmationReview, useConfirmedActions, ConfirmationDialog | Capture the reviewed state, revalidate it, execute accepted actions and display consequences |
| Import and recovery | useCsvActions, useArchiveActions, useInstallation | CSV handling, archive operations, initial setup and damaged storage handling |
| Navigation and sessions | Navigation, WorkshopToolbar, useAccountActions | Main sections, notices, sign-in and workstation controls |
| Screens and forms | AnalyticsScreens, WorkshopScreens, EditorDialogs | Dashboard, usage, costs, locations, blending, import, sync and modal wiring |

Ordinary tab changes preserve existing filters. Use the catalogue's openInventory function for shortcuts that replace filters. Find spool also requests search focus. Storage aliases now reference the same keys used by the restore engine. Hooks remain mounted in App so switching views does not recreate the inventory listeners.

## Verification

- 133 tests passed, including all 131 prior tests and two new navigation tests. See verification/tests.txt.
- Version 21 and 22 rendered the same text and control snapshots for eight views and three dialogues in JSDOM using a fixed clock and two synthetic spools. The comparison covered control names, types, values, disabled and checked states, roles, selected accessibility attributes, titles and links. This does not compare pixels, layout or real assistive technology. Per-view digests are in verification/ui-comparison.json.
- Application-only TypeScript and Vite production build passed. Full project type checking still lacks the JSDOM type declarations in this offline environment. The build retains a large JavaScript chunk warning and a Vite configuration compatibility warning.
- The in-process Firestore emulator ran with the local rules and synthetic accounts. See verification/engine-results.txt. The custom transport does not test ordinary browser SDK connectivity or simultaneous writers.

Run the synthetic suite from the project root with installed dependencies.

```sh
node --import tsx --test src/utils/*.test.ts src/components/*.test.tsx src/priority2Integration.test.mjs
npx --no-install tsc --noEmit -p tsconfig.app.json
npm run build
EMULATOR_JAR=/absolute/path/to/cloud-firestore-emulator-v1.19.8.jar bash verification/verify.sh
```

## Publication is on hold

No migration, rule change or release in this version. Both destructive cloud locks remain in place. Before publication, use a clean locked install, run the complete type check, check keyboard navigation and screen reader behaviour in real browsers, and test two isolated browser sessions against an emulator through the normal Firebase Web SDK. Review development rules against the deployed configuration separately. The earlier concurrent-write limitation remains open.
