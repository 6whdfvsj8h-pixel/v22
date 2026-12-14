# SpoolVault 16 · Priority 2 development copy

13 December 2026. Unpublished. Based on the downloaded version 15 ZIP.

## Safe use

Continue using the previously published site for real inventory. This source copy retains the original Firebase configuration. Starting the normal website or opening its preview may contact that project. Only the tests below have been run against isolated fixtures. No deployment, live account access, real Google Sheets operations or changes to firestore.rules. Cloud restore and destructive cloud CSV replacement remain locked.

## Changes

- A pending finish action expires when the data changes. Start the deduction again against the new weight. The check covers state changes and local storage writes awaiting a browser event. Recheck after checkpoint creation before destructive writes. Pass the expected revision to the existing transaction checks for affected cloud mutations.
- Detect duplicate IDs, normalised duplicate spool codes, invalid statuses and missing, non-numeric or out-of-range spool measurements during startup and storage events. Preserve the original stored data for recovery. Real zero weights remain valid.
- Group local consumption, inventory, affected tool slots and related price changes in the same verified write and rollback operation. Keep failed scale measurements visible. Firestore changes and workstation-local logs remain separate in cloud mode. Local rollback handles detected write failures and cannot guarantee recovery from a power loss between storage writes.

## Verification

From the project root with dependencies installed, run these commands using Node 22 or later.

```sh
node --import tsx --test src/utils/*.test.ts src/components/*.test.tsx src/priority2Integration.test.mjs
npx --no-install tsc --noEmit -p tsconfig.app.json
npm run build
```

All 96 original tests and seven new tests passed. The new tests bundle the app with Firebase replaced by offline stubs and use JSDOM. Six failed on version 15, while the positive test of a legitimate 0g measurement passed on both versions.

App-only TypeScript and Vite build passed. Full project type checking reported TS7016 in the original priority2Ui.test.tsx because the offline cache lacked @types/jsdom. No checks were disabled in the original tsconfig.json. Local verification used cached dependencies including React 19.2.7, Firebase 12.19.0, Vite 8.2.0, JSDOM 29.1.1 and TypeScript 7.0.2. Some differ from the supplied manifest. Repeat verification with the declared dependencies, including npm run lint, before release. Browser and Firestore Emulator checks remain outstanding for this version.

The ZIP omits dependency folders, build output, AI Studio working notes and two older nested backup archives. The original version 15 ZIP remains unchanged.
