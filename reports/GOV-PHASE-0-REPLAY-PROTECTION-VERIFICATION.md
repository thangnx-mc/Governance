# GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION — Replay Protection Verification

## 1. Non-Evicting Bounded Replay Store (`TB-03` & `TB-04`)
In `OwnerTokenReplayGuard` ([owner-authority.ts](../packages/core/src/owner-authority.ts); `owner-authority.internal.ts` deleted under `TB-04`):
- `#consumedTokens: Map<string, number>` maps `tokenId -> expiresAtMs`.
- **No Unexpired Eviction:** `pruneStrictlyExpired()` removes ONLY entries where `expiresAtMs < #highestSeenNowMs - 5_000`.
- **Fail-Closed Capacity:** If `#consumedTokens.size >= #maxConsumedTracked` after pruning expired entries, `assertNotReplayed()` and `recordConsumed()` both fail closed with `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED` and emit `OWNER_APPROVAL_DENIED` to `auditStore`.
- **Monotonic Clock Guard:** `#highestSeenNowMs` rejects backward clock jumps (`nowMs < #highestSeenNowMs - 5_000`) with `OWNER_AUTH_CLOCK_ROLLBACK_DETECTED` and prevents premature pruning.
- **Cross-Restart Semantics:** Replay state is in-memory per guard/channel instance; future Phase 1/3/4 authenticated channels must bind a fresh channel key/ID across restarts.
- Verified in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) (`TB-01, TB-02, TB-03 & TB-04`).
