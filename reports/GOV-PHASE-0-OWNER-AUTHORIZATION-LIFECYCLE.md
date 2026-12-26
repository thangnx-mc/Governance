# GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE — Owner Approval Channel Lifecycle

## 1. Phase 0 Production Boundary (`TB-01`)
- [owner-authority.ts](../packages/core/src/owner-authority.ts) exports only read-only types (`OwnerActionScope`, `OwnerAuthorizationToken`, `OwnerApprovalVerificationRequest`, `OwnerApprovalChannel`) and `DisabledOwnerApprovalChannel`.
- [package.json](../package.json) defines `"exports": { ".": "./packages/core/src/index.ts" }`, blocking external package deep imports of `*.internal.ts` (`ERR_PACKAGE_PATH_NOT_EXPORTED`).
- `GovernanceCoreHost` (`length === 1`), `PermissionSettingsStore`, `ValidationProfileRegistry`, and `FileOwnershipLockManager` accept **no** caller-supplied `OwnerApprovalChannel`. All resolve their channel via `resolveBoundOwnerChannel(this)`, defaulting to `DisabledOwnerApprovalChannel` (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`).

## 2. Internal Channel Binding & Lifecycle ([owner-authority.internal.ts](../packages/core/src/owner-authority.internal.ts))
- `InternalAuthenticatedOwnerChannel` registers itself in a module-private `WeakSet` (`TRUSTED_CHANNELS`) and binds via `bindTrustedOwnerChannelForInternalUse(target, channel)` (rejecting untrusted objects with `UNTRUSTED_OWNER_APPROVAL_CHANNEL` and double-binding with `OWNER_CHANNEL_ALREADY_BOUND_IMMUTABLE`).
- **Lifecycle:**
  1. **Issuance:** Binds `channelId`, `scope`, `targetId`, optional `sessionId`, `executionContext: false`, `issuedAtUtc`, `expiresAtUtc` via HMAC-SHA256.
  2. **Verification:** Checks channel/HMAC/replay/scope/target/session/expiry/clock-rollback without consuming.
  3. **Consumption:** Marks `tokenId` consumed only after the state/DB transaction commits (or before mutating registry/settings inside lock), emitting `OWNER_APPROVAL_GRANTED` (or `OWNER_APPROVAL_DENIED` on failure).
  4. **Shutdown & Restart:** `shutdown()` zeroes `#signingKey`, clears `#consumedTokens`, and rejects all calls (`OWNER_AUTH_CHANNEL_CLOSED`). Restart creates a new `channelId` and key, rejecting prior-instance tokens (`OWNER_AUTH_CHANNEL_MISMATCH`).
