# SpoolVault 19 · Recoverable archive

Unpublished development source with the original Firebase configuration. Use isolated fixtures only. No deployment. Full cloud restore and destructive cloud CSV replacement remain locked.

Inventory now offers a searchable archive. Individual deletion and confirmed removal following CSV or Sheets export save the record. Recover one roll to an existing shelf with its original ID, code, weight and status. Hardware assignments are left alone. Cloud creation and update timestamps restart on recovery. Permanent deletion requires typing DELETE followed by the code. It leaves existing backups, exports, history and counters alone.

The archive is separate from inventory backups. Its JSON download is for reference only. Local, demo and signed-in records are separate. Shared archives use new development rules for spoolArchives/{uid}, with verified owner writes and a registry revision check. The archive is capped at 750,000 UTF-8 bytes of row data. Oversize or invalid data blocks further removal. Only records from the current dataset can be recovered. This covers future individual deletion and confirmed archive removal, not previous deletions or bulk inventory replacement.

118 tests passed including local recovery, quota rollback, stale and corrupt archive checks and permanent deletion. App-only TypeScript and production build passed. In-process Firestore emulator tests used synthetic accounts and a custom transport. Normal two-browser SDK checks, physical file downloads and live Sheets integration remain unverified. Full type check still needs @types/jsdom in the offline dependency cache. No production release until the outstanding checks and rules review are complete.
