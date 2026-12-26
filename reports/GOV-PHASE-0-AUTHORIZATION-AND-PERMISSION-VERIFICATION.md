# GOV-PHASE-0-AUTHORIZATION-AND-PERMISSION-VERIFICATION — Permission Ceiling & Precedence

## 1. Deterministic Policy Precedence ([permission-engine.ts](../packages/core/src/permission-engine.ts))
1. Validate non-empty `action`, valid `ActionCategory`, valid `mode`, required valid `ceiling` (`PermissionMode`), and optional boolean `killSwitchActive` -> fail-closed `DENY` (`INVALID_POLICY_INPUT`).
2. `killSwitchActive === true` -> `DENY` (`KILL_SWITCH`).
3. Immutable `DENY` rules -> `DENY`.
4. Explicit `DENY` rules -> `DENY`.
5. Hard security boundaries (`NEVER_AUTO_IN_TURBO`): `PRIVILEGE_ESCALATION` / `SECURITY_POLICY_CHANGE` -> `DENY` (`BOUNDARY_DENY`); `ARBITRARY_SHELL` / `DESTRUCTIVE_GIT` / `DEPLOYMENT_OR_PUBLISH` / `PRODUCTION_CHANGE` -> `ASK` (`BOUNDARY_ASK`).
6. Explicit `ASK` rules -> `ASK`.
7. **Owner Permission Ceiling:** `ceiling: 'REVIEW'` overrides explicit `ALLOW` rules and per-chat `AUTO`/`TURBO` for `WORKSPACE_SOURCE_EDIT` and `APPROVED_BUILD_TEST` -> `ASK` (`OWNER_CEILING_REVIEW_ENFORCED`).
8. Explicit `ALLOW` rules -> `ALLOW`.
9. Mode-based evaluation (`READ_FILE`/`DOC_MUTATION`/`VALIDATION_PROFILE` -> `ALLOW`; `WORKSPACE_SOURCE_EDIT`/`APPROVED_BUILD_TEST` -> `REVIEW`: `ASK`, `AUTO`/`TURBO`: `ALLOW`).
10. Fail-closed default -> `DENY`.

## 2. Server-Side Ceiling Persistence & Enforcement
- `PermissionSettingsStore` persists `ownerPermissionCeiling` in `settings.json` (first-install conservative default `'REVIEW'`, `OD-P0-CEILING-DEFAULT`).
- `evaluatePermissionWithSettings(settingsStore, input)` always reads `ownerPermissionCeiling` and `killSwitchActive` from `settingsStore`, ignoring any caller-supplied ceiling and failing closed (`SETTINGS_UNAVAILABLE_FAIL_CLOSED`) if `settings.json` is missing or corrupted.
- Verified in [policy-audit-redaction.test.ts](../packages/core/test/policy-audit-redaction.test.ts) (`6/6 PASS`).
