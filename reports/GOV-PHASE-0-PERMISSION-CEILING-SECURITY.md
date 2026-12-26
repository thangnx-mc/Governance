# GOV-PHASE-0-PERMISSION-CEILING-SECURITY — Permission Ceiling & Settings Protection

## 1. Protected Settings & Ceiling Architecture (`TB-02` & `TB-04`)
- `PermissionSettingsStore` ([permission-engine.ts](../packages/core/src/permission-engine.ts)) persists `globalDefaultPermissionMode` (`'AUTO'`), `ownerPermissionCeiling` (`'REVIEW'` conservative default), and `killSwitchActive` (`false`) in `settings.json`.
- **Trusted Mutation Boundaries:**
  - `setOwnerPermissionCeiling(mode, authToken)` requires `OWNER_CEILING_UPDATE` (`targetId = settings:owner_permission_ceiling:<mode>`) verified via private `#approvalChannel`.
  - `setKillSwitch(active, authToken)` requires `KILL_SWITCH_UPDATE` (`targetId = settings:kill_switch:ACTIVATE|REVOKE`) verified via private `#approvalChannel`.
  - In Phase 0, `#approvalChannel` is hard-wired to `DisabledOwnerApprovalChannel` with **zero** internal `WeakMap` binding or token-minting mechanism (`TB-04`), so both setters always fail closed (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`) and emit `OWNER_APPROVAL_DENIED` until an authenticated Phase 1/3/4 Owner UI/CLI channel exists.
  - All `settings.json` writes are serialized via `withCrossProcessLockFile(settings.json.lock)` so `setGlobalDefaultPermissionMode()` and per-chat overrides cannot corrupt or alter `ownerPermissionCeiling`.
- **Public Evaluator Boundary & Settings Store Trust Audit (`TB-05` & `TB-06`):**
  - `evaluatePermission` is module-private in [permission-engine.ts](../packages/core/src/permission-engine.ts) and excluded from [index.ts](../packages/core/src/index.ts).
  - `evaluatePermissionWithSettings(settingsStore, input)` enforces `settingsStore instanceof PermissionSettingsStore` (`INVALID_SETTINGS_STORE_FAIL_CLOSED`) and enforces `settings.ownerPermissionCeiling` and `settings.killSwitchActive` fail-closed.
  - **Phase 0 Call-Chain Audit (`TB-06`):** Zero Phase 0 production executors consume `PolicyEvaluationResult` to authorize an operation (all sensitive Phase 0 operations are gated by `DisabledOwnerApprovalChannel`). To prevent future callers from passing a `PermissionSettingsStore` backed by an attacker-controlled directory, [core-host.ts](../packages/core/src/core-host.ts) exposes `host.evaluatePermission(input)` bound strictly to `this.settings` in `this.dataDir`.
- Verified in [policy-audit-redaction.test.ts](../packages/core/test/policy-audit-redaction.test.ts) & [windows-native.test.ts](../packages/core/test/windows-native.test.ts).
