# GOV-PHASE-0-PERMISSION-CEILING-SECURITY — Permission Ceiling & Settings Protection

## 1. Protected Settings & Ceiling Architecture (`TB-02`)
- `PermissionSettingsStore` ([permission-engine.ts](../packages/core/src/permission-engine.ts)) persists `globalDefaultPermissionMode` (`'AUTO'`), `ownerPermissionCeiling` (`'REVIEW'` conservative default), and `killSwitchActive` (`false`) in `settings.json`.
- **Trusted Mutation Boundaries:**
  - `setOwnerPermissionCeiling(mode, authToken)` requires `OWNER_CEILING_UPDATE` (`targetId = settings:owner_permission_ceiling:<mode>`) verified via `resolveBoundOwnerChannel(this)`.
  - `setKillSwitch(active, authToken)` requires `KILL_SWITCH_UPDATE` (`targetId = settings:kill_switch:ACTIVATE|REVOKE`) verified via `resolveBoundOwnerChannel(this)`.
  - Both fail closed (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`) in Phase 0 until an authenticated Owner channel is wired in Phases 1/3/4.
  - All `settings.json` writes are serialized via `withCrossProcessLockFile(settings.json.lock)` so `setGlobalDefaultPermissionMode()` and per-chat overrides cannot corrupt or alter `ownerPermissionCeiling`.
- **Public Evaluator Boundary:** `evaluatePermission` is excluded from [index.ts](../packages/core/src/index.ts); production callers must use `evaluatePermissionWithSettings(settingsStore, input)`, which enforces `settings.ownerPermissionCeiling` and `settings.killSwitchActive` fail-closed.
- Verified in [policy-audit-redaction.test.ts](../packages/core/test/policy-audit-redaction.test.ts) (`6/6 PASS`).
