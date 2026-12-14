# SpoolVault 18 · Workshop synchronisation

Unpublished development copy of version 17. The original app configuration still points at Firebase. Do not start this copy against live inventory. The tests below use synthetic accounts and inventory. Cloud restore and destructive cloud CSV replacement remain locked.

## Behaviour

- While signed in, Sync Stations offers a deliberate import of local prices and history. Nothing is automatically uploaded by this new control. Check that spool codes belong to this account first. Existing shared price keys win. History is combined by entry ID. Conflicting IDs or a combined history above 250 stop the whole import. Separate local copies and machine identity stay on each computer.
- Signed-in prices and activity use one account document, workshopActivity/{uid}. The listener waits for a server snapshot. A missing document starts empty. Disconnected or unreadable history is flagged and full backup is paused. The existing backup format keeps the same field names and includes the selected account's recent history and prices when signed in. Unimported local history is excluded.
- The latest 250 usage entries are retained, with 30 shown in Usage. New deductions record the originating machine. A shared clear affects both machines. A verified local checkpoint is required, as for other destructive changes. Cloud checkpoint restoration is still disabled.
- Quick adjustments read the current spool in the same transaction as the update. If a deduction would unexpectedly finish it, the user must inspect the new weight and confirm separately. Absolute edits check the version of the spool the user saw. Open edit and scale forms conservatively require reopening after a revision change, including unrelated price changes.
- Prices, recent history, and any related spool changes commit together. Independent price changes and history clears check the activity revision. The added development rules restrict the new document to the owner, require verified writes and sequential revisions, and prohibit lists and deletion. Rules check the envelope and string sizes. Application code validates JSON contents. Each JSON field is capped at 400,000 UTF-8 bytes by the client. Existing collection rules were left intact.

## Verification and remaining work

113 automated tests passed. App-only TypeScript and the Vite production build passed. Full project type checking remains blocked by missing @types/jsdom in the offline dependency cache. Cached dependency versions differ from the lockfile.

The bundled verification results cover the production adapter through an isolated in-process transport and the Google Firestore emulator engine v1.19.8 with development rules enabled. Two clients started from 299g and committed 25g and 100g deductions sequentially. The resulting weight was 174g with separate device-labelled entries. Stale edits, stale prices, revision reset, cross-account read and unconfirmed finishing were rejected. Earlier recovery, 118-row CSV, 1,200-spool and transaction-budget checks also passed.

This does not certify simultaneous writers, browser listener timing, real authentication or the ordinary Firebase Web SDK connection. The earlier simultaneous-write limitation remains open. Before any release, repeat with locked dependencies, the normal SDK against an isolated emulator and two browser sessions, including reconnect, sign-out, price import and a legacy account. Verify backup recovery for shared data separately before considering any change to the restore locks. Publishing the new app without compatible rules would break shared activity. No deployment is authorised by this package.
