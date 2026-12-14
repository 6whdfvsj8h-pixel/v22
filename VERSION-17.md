# SpoolVault 17 · CSV handling · 13 December 2026

Unpublished development source. The published app and version 16 were left untouched. The ordinary app retains the original Firebase configuration. Use only isolated fixtures for testing. No changes to Firestore rules or cloud safety locks.

## Import behaviour

- A kg heading supplies the unit for unlabelled values in remaining, initial and tare weight columns. An explicit cell unit wins. The default is grams. For example, 0.317 in Weight (kg) means 317g. Use one unit per heading. Mixed g/kg headings and common imperial or milligram headings are rejected.
- A new 500g spool with no remaining weight column starts at 500g. A missing column in a merge preserves the existing value. Blank remaining weights in an included column are rejected unless the row is explicitly marked finished. A real zero remains valid.
- Duplicate codes ignoring case and outer spaces, invalid calendar dates, malformed date suffixes, invalid nonblank colour hex values and a remaining weight above an explicitly supplied initial weight block the entire input. Use YYYY-MM-DD or an ISO date and time, and #RRGGBB for colours.
- The example CSV is a placeholder. Choosing a file clears any earlier input. A late file read cannot overwrite newer pasted data. The preview reflects merged values and reports the count of new and matching rows. Only the first 25 appear, but the entire input is processed. Local completion messages identify the local inventory.
- The old 100-row truncation was already absent. The demonstration preset is still 100 rolls. Cloud transactions retain the existing 450-write application budget including locks and metadata. Oversized cloud merges requiring staged restoration remain blocked while the safety lock is active.

## Verification

108 automated tests passed including an app-level 118-row local merge and a 1,200-row CSV round trip. App-only TypeScript and production build passed. The six earlier browser checks covered version 16. The version 17 UI tests used React and JSDOM.

The Google Firestore emulator engine ran in memory with the original rules, synthetic users, and a custom test transport. A 118-row CSV merge verified IDs, the tool map and all CSV-exported values. The earlier recovery and batch checks passed again. This does not test the normal web SDK connection, live login or browser listeners.

Full project type checking still reports missing @types/jsdom in the offline environment. Cached package versions differ from bun.lock. Keep publication on hold until a clean locked install, full type check and normal browser SDK integration checks are complete.

Test records and the emulator harness are in verification. To reproduce in a disposable development copy with dependencies installed, Node 22, JDK 21 and the matching Firestore emulator JAR:

```sh
node --import tsx --test src/utils/*.test.ts src/components/*.test.tsx src/priority2Integration.test.mjs
npx --no-install tsc --noEmit -p tsconfig.app.json
npm run build
EMULATOR_JAR=/absolute/path/to/cloud-firestore-emulator-v1.19.8.jar bash verification/verify.sh
```

The emulator runner uses the synthetic demo-spoolvault project and writes verification/synthetic-backup.json. It verifies input hashes first. Negative tests can emit expected denials and missing-document diagnostics.
