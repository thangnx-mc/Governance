# GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE — Owner Approval Channel Lifecycle

## 1. Phase 0 Production Boundary (`TB-01` & `TB-04`)
- [owner-authority.ts](../packages/core/src/owner-authority.ts) exports only read-only types (`OwnerActionScope`, `OwnerAuthorizationToken`, `OwnerApprovalVerificationRequest`, `OwnerApprovalChannel`, `FutureOwnerChannelIntegrationContract`), `DisabledOwnerApprovalChannel`, and the pure non-evicting `OwnerTokenReplayGuard`.
- `owner-authority.internal.ts` (`InternalAuthenticatedOwnerChannel`, `issueApprovedAuthorization()`, `bindTrustedOwnerChannelForInternalUse()`, `resolveBoundOwnerChannel()`, `TRUSTED_CHANNELS`, `BOUND_CHANNELS`) has been **completely deleted** from `packages/core/src/`. No same-process relative or absolute import can create a trusted channel, mint tokens, or override production channel binding.
- [package.json](../package.json) defines `"exports": { ".": "./packages/core/src/index.ts" }` as defense-in-depth only (never as the sole security control).
- `GovernanceCoreHost` (`length === 1`), `PermissionSettingsStore`, `ValidationProfileRegistry`, and `FileOwnershipLockManager` accept **no** caller-supplied `OwnerApprovalChannel` and hard-wire private `#approvalChannel = new DisabledOwnerApprovalChannel()`. Sensitive operations fail closed (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`) across both initialization and restart in Phase 0.

## 2. Four Distinct Security Properties (Non-Interchangeable)
1. **Cryptographic token integrity:** Verifies a token signature/HMAC against a key; does not establish Owner identity or interactive approval.
2. **Authorization-channel authenticity:** Establishes that the channel comes from a trusted UI/CLI origin, not an in-process class or `WeakSet` registration.
3. **Actual Owner authentication:** Out-of-band human Owner authentication performed by the Phase 1/3/4 UI/CLI.
4. **Owner approval of a specific operation:** Explicit human confirmation bound to exact `scope`, `targetId`, optional `sessionId`, and short TTL, with token issuance unavailable to ordinary AI callers or arbitrary application components.

## 3. Future Phase 1/3/4 Lifecycle Contract (`FutureOwnerChannelIntegrationContract`)
1. **Issuance (Out-of-Band Interactive Channel Only):** Performed only after actual Owner authentication and explicit per-operation approval; binds `channelId`, `scope`, `targetId`, optional `sessionId`, `executionContext: false`, `issuedAtUtc`, `expiresAtUtc`.
2. **Verification:** Checks channel authenticity, cryptographic integrity, replay state (`OwnerTokenReplayGuard.assertNotReplayed`), scope, target, session, expiry, and monotonic clock.
3. **Consumption:** Marks `tokenId` consumed via `OwnerTokenReplayGuard.recordConsumed` only after the state/DB transaction commits (or inside the lock before mutating registry/settings), emitting `OWNER_APPROVAL_GRANTED` (or `OWNER_APPROVAL_DENIED` on failure).
4. **Shutdown & Restart:** `shutdown()` zeroes channel state, clears `OwnerTokenReplayGuard`, and rejects further calls (`OWNER_AUTH_CHANNEL_CLOSED`). Restart requires a new authenticated channel instance.
