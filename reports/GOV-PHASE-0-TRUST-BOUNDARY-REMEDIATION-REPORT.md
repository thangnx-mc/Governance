# GOV-PHASE-0-TRUST-BOUNDARY-REMEDIATION-REPORT — Owner Authorization Trust Boundary

**Baseline SHA:** `de84e906a62800c6dfcd92c086a3959a9c816454`

## 1. Architectural Redesign
1. **Eliminated Public Token Minting (`packages/core/src/owner-authority.ts`, `index.ts`):**
   - `owner-authority.ts` now exports ONLY `OwnerActionScope`, `OwnerAuthorizationToken`, `OwnerApprovalVerificationRequest`, `OwnerApprovalChannel`, and `DisabledOwnerApprovalChannel`.
   - `OwnerAuthorizationAuthority` and `issueAuthorization()` were removed from the public API.
   - `GovernanceCoreHost` ([core-host.ts](../packages/core/src/core-host.ts)) no longer exposes `ownerAuthority` and defaults to `DisabledOwnerApprovalChannel` (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`).
2. **Internal Authenticated Channel Contract (`packages/core/src/owner-authority.internal.ts`):**
   - `InternalAuthenticatedOwnerChannel` (not exported from `index.ts`) binds every token to `channelId`, `scope`, `targetId`, optional `sessionId`, `executionContext: false`, and `expiresAtUtc` via HMAC-SHA256 (`crypto.timingSafeEqual`).
   - Splits `verify()` and `consume()` so `FileOwnershipLockManager.release()` verifies before `UPDATE` and consumes only after SQLite `COMMIT`, preventing inconsistent rollback states.
   - Bounds `#consumedTokens` (`maxConsumedTracked = 10_000`) by pruning expired entries (`expiresAtMs < nowMs - 5_000`) and implements `shutdown()` (zeroes `#signingKey`, clears map, rejects subsequent calls with `OWNER_AUTH_CHANNEL_CLOSED`).
3. **Audit Linkage:** Both `ValidationProfileRegistry.registerApprovedManifest()` and `FileOwnershipLockManager.release()` emit `OWNER_APPROVAL_DENIED` / `OWNER_APPROVAL_GRANTED` into [audit-evidence.ts](../packages/core/src/audit-evidence.ts).

## 2. Verification Evidence
- [windows-native.test.ts](../packages/core/test/windows-native.test.ts) (`NEW-01/02/03/04`): Verified `'OwnerAuthorizationAuthority' in coreExports === false`, `'InternalAuthenticatedOwnerChannel' in coreExports === false`, `DisabledOwnerApprovalChannel` fails closed, channel/session/scope/target/forged/expired/replay rejections, bounded pruning, and `shutdown()`.
- [storage-recovery.test.ts](../packages/core/test/storage-recovery.test.ts) (`NEW-06 & Cross-Component`): Verified `'ownerAuthority' in defaultHost === false`, default host fail-closed lock release, `OWNER_AUTH_CHANNEL_MISMATCH`, `OWNER_AUTH_FORGED`, `OWNER_AUTH_REPLAYED`, and audit event emission.
