# GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION — Replay Protection Verification

## 1. Non-Evicting Bounded Replay Store (`TB-03`)
In [owner-authority.internal.ts](../packages/core/src/owner-authority.internal.ts):
- `#consumedTokens: Map<string, number>` maps `tokenId -> expiresAtMs`.
- **No Unexpired Eviction:** `pruneStrictlyExpired()` removes ONLY entries where `expiresAtMs < #highestSeenNowMs - 5_000`.
- **Fail-Closed Capacity:** If `#consumedTokens.size >= #maxConsumedTracked` after pruning expired entries, `issueApprovedAuthorization()`, `verify()`, and `consume()` all fail closed with `OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED` and emit `OWNER_APPROVAL_DENIED` to `auditStore`.
- **Monotonic Clock Guard:** `#highestSeenNowMs` rejects backward clock jumps (`nowMs < #highestSeenNowMs - 5_000`) with `OWNER_AUTH_CLOCK_ROLLBACK_DETECTED` and prevents premature pruning.
- **Cross-Restart Semantics:** Replay state is in-memory per channel instance; cross-restart replay is prevented because each channel instance generates a fresh `channelId` and random 256-bit `#signingKey` (prior tokens fail with `OWNER_AUTH_CHANNEL_MISMATCH`).
- Verified in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) (`TB-01 & TB-03`).
