# SpoolVault Security Specification

## 1. Data Invariants
1. **Authentication & Verification**: All reads and writes to `/spools/{spoolId}` require a signed-in user (`request.auth != null`) and writes require a verified email (`request.auth.token.email_verified == true`).
2. **Ownership Isolation**: A user can only read (`get`, `list`), create, update, or delete spools where `userId == request.auth.uid`.
3. **Immutable Ownership & Creation Time**: During `update`, `userId` and `createdAt` cannot be modified (`incoming().userId == existing().userId && incoming().createdAt == existing().createdAt`).
4. **Temporal Integrity**: `createdAt` on `create` and `updatedAt` on `create`/`update` must equal `request.time`.
5. **Strict Schema & Volumetric Bounds**: Every document in `/spools/{spoolId}` must contain strictly the 17 required keys (`hasAll` and `hasOnly`) with bounded string lengths, regex-checked `colorHex`, and numeric range constraints on weights (`remainingWeightG` 0..10000, `initialWeightG` 100..10000, `emptySpoolWeightG` 0..2000).
6. **ID Hardening**: Document ID `{spoolId}` must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.

## 2. The "Dirty Dozen" Payloads
1. **Unauthenticated Write**: Creating a spool with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Creating a spool with `auth.token.email_verified == false` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Create**: Creating a spool where `payload.userId != request.auth.uid` -> `PERMISSION_DENIED`.
4. **Ownership Hijack on Update**: Updating an existing spool's `userId` to another UID -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: Including `isAdmin: true` or `extraField: "hack"` in a create or update payload -> `PERMISSION_DENIED`.
6. **ID Poisoning Attack**: Writing to a document ID containing invalid characters or >128 chars -> `PERMISSION_DENIED`.
7. **Value Poisoning (Negative Weight)**: Setting `remainingWeightG: -50` or `remainingWeightG: 999999` -> `PERMISSION_DENIED`.
8. **String Overflow (Denial of Wallet)**: Setting `notes` to a 5,000-character string (exceeding `maxLength: 500`) -> `PERMISSION_DENIED`.
9. **Malformed Hex Color**: Setting `colorHex: "javascript:alert(1)"` instead of `^#[0-9A-Fa-f]{6}$` -> `PERMISSION_DENIED`.
10. **Timestamp Forgery on Create**: Passing a forged client timestamp instead of `request.time` for `createdAt` -> `PERMISSION_DENIED`.
11. **Immortal Field Mutation**: Modifying `createdAt` during an update -> `PERMISSION_DENIED`.
12. **Cross-Tenant Query / Read**: Attempting to `get` or `list` spools belonging to `otherUserId` -> `PERMISSION_DENIED`.

## 3. Known Operational Concurrency Limitation (Audit v12)
- **Observed Behaviour (Firebase Emulator Suite)**: Simultaneous concurrent writes from two workstations to the same user account can trigger `PERMISSION_DENIED` errors under Firestore's `getAfter()` revision-coupled security rules.
- **Recovery & Normal Operation**: Sequential operations across workstations and subsequent independent retries succeed cleanly with full data integrity.
- **Operational Scope**: SpoolVault is a private, single-user application operated on two computers in different rooms and is never intentionally used simultaneously. No further concurrency redesign is required.

