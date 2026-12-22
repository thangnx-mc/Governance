# PHASE-P2A — Local Personal Assistant Core, Runtime & Resource Admission Integration Specification

## 1. Identity and Authority
- **Phase ID & Title:** `PHASE-P2A` — Assistant Core Foundation, `Command Contract v1`, On-Demand Local Model Runtime Adapter & Production Resource Admission Integration
- **Status:** **`ON HOLD — PROPOSED / NOT AUTHORIZED FOR IMPLEMENTATION`** *(Per `DEC-013`, `P2` is temporarily deferred while `P1` completes)*
- **Purpose:** Implement the local-first Governance Personal Assistant backend (`GOV-P2-1`, `GOV-P2-2`, `GOV-P2-3`, `GOV-P2-4`) under Governance Core as the sole authority, with zero background model allocation when disabled and Resource Admission gating immediately before AI/model launches.
- **Scope:**
  1. Assistant Core state machine (`DISABLED..UNAVAILABLE`), canonical Conversation Store under `%LOCALAPPDATA%\Governance\v2\assistant\`, and settings schema (`GOV-P2-1`).
  2. Versioned `Command Contract v1` + production 9-tool Core Gateway (`project.*`, `doc.*`, `task.*`, `evidence.*`, `system.health`), idempotency store, `25s` timeout/`OUTCOME_UNKNOWN`, and durable Core audit replacing Phase B `mock-core-bridge.js` (`GOV-P2-2`).
  3. On-demand local model runtime adapter (`llama-server.exe` CUDA 12.4 per `REC-002` or Owner-approved runtime) + tool loop (`REC-001` minimal native loop or approved alternative) supervised inside Windows Job Object with SHA-256 binary/GGUF verification (`GOV-P2-3`).
  4. Production wiring of approved Phase A `resource-telemetry.js`, `resource-admission.js`, and `runtime-supervisor.js` (`74f8317`) with `OBSERVED`/`UNKNOWN`/`ERROR` reporting and `5 min` idle / `<= 5s` disable unload (`GOV-P2-4`).
- **Explicit Authorization State:** **ON HOLD / NOT AUTHORIZED.** Requires: (a) lifting `DEC-013`, (b) `P1` acceptance/gate satisfaction, (c) Owner closure of `GOV-P2-3 Phase B` (`497c232`), and (d) Owner decisions on `REC-001`, `REC-002`, and `REC-004`.
- **Relevant Approved Decisions:** `DEC-009`, `DEC-010`, `DEC-013`, `DEC-014`, `ADR-013`, `ADR-015`.
- **Related Canonical Documents:**
  - [Phase Plan §3](../PHASE-PLAN.md)
  - [Decision Log (`REC-001`, `REC-002`, `REC-004`)](../../decisions/DECISION-LOG.md)
  - [Target Architecture §3](../../architecture/TARGET-ARCHITECTURE.md)
  - [GOV-P2-3 Phase A Report](../../../reports/research/GOV-P2-3-PHASE-A-REPORT.md)
  - [GOV-P2-3 Phase B Report](../../../reports/research/GOV-P2-3-PHASE-B-REPORT.md)
  - [GOV-PA-RESEARCH-01 Report](../../../reports/research/GOV-PA-RESEARCH-01-REPORT.md)

---

## 2. Expected Outcomes
1. Governance Core owns Assistant lifecycle, conversation persistence, `Command Contract v1` validation, and immutable audit (`0 MB` active model/runtime allocation when Assistant is `DISABLED`).
2. Local model runtime launches **only** on explicit Owner enablement/use after passing 7-category Resource Admission (`ADR-013`), with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` cleanup and SHA-256 verification.
3. Assistant tool calls execute strictly through the 9-tool allowlist without terminal/shell access, arbitrary filesystem writes, or bypassing Owner approval gates.

---

## 3. Requirements
- **Functional:**
  - `REQ-P2A-001`: Implement `DISABLED..UNAVAILABLE` Assistant state machine and canonical Conversation Store under `%LOCALAPPDATA%\Governance\v2\assistant\`.
  - `REQ-P2A-002`: Implement `Command Contract v1` validator, 9-tool allowlist, idempotency, `25s` timeout → `OUTCOME_UNKNOWN`, and fail-closed durable audit.
  - `REQ-P2A-003`: Supervise local model runtime via Phase A `runtime-supervisor.js` with SHA-256 binary/GGUF verification, `/health` probe, `5 min` idle unload, and `<= 5s` immediate disable unload.
- **Non-Functional & Resource:**
  - `REQ-P2A-004`: Reuse Phase A `resource-telemetry.js` and `resource-admission.js` without duplicating logic; keep Physical RAM, Commit Charge/Limit, Pagefile diagnostic, Dedicated VRAM, and Shared GPU Memory strictly separated (`ADR-013`).
  - `REQ-P2A-005`: Never run Resource Admission or model loading during Desktop app startup (`ADR-015`).
- **Security & Authorization:**
  - `REQ-P2A-006`: Assistant outputs remain untrusted input; Owner approval/rejection of Inbox items remains exclusively in Governance Desktop (`owner-policy.json` SID + explicit confirmation).

---

## 4. Dependencies and Prerequisites
- **Completed Prerequisites:** `GOV-P1-1..3`, `GOV-P1-5` (`DEC-016`), `GOV-P2-3 Phase A` (`74f8317`, `OWNER APPROVED`).
- **Blocking Prerequisites:** `DEC-013` hold lifted by Owner; `GOV-P2-3 Phase B` (`497c232`) closed; Owner decisions on `REC-001` (native loop vs. Hermes), `REC-002` (`llama.cpp` + `Qwen3-1.7B`), and `REC-004`; `P1` Exit status resolved.

---

## 5. Implementation Boundaries
- **Agent May Change:** `implementation/v2/assistant/` (or `core/` Assistant modules per approved design) and corresponding tests.
- **Must Remain Unchanged:** Frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, and `GOV-P1-1..3` security invariants.
- **Prohibited Operations:** Downloading models/runtimes without Owner authorization, enabling shell/code execution for the Assistant, bypassing Resource Admission, or pushing intermediate commits to `origin/main`.
- **Allowed Internal Refactoring:** Reusing/promoting `implementation/v2/assistant-prototype/` Phase A modules into production `v2` without altering their tested safety semantics.
- **Escalation Conditions:** Hardware resource exhaustion (`RESOURCE_BLOCKED` on target GPU/RAM), license/asset mismatch on `llama.cpp`/model weights, or security boundary ambiguity.

---

## 6. Acceptance Criteria
- `REQ-P2A-001`: State machine transitions (`DISABLED..UNAVAILABLE`) and canonical Conversation Store persistence under `%LOCALAPPDATA%\Governance\v2\assistant\` pass automated tests with `0 MB` runtime allocation when `DISABLED`.
- `REQ-P2A-002`: `Command Contract v1` tests prove 9-tool allowlist enforcement, idempotency, fail-closed rejection of unknown tools/invalid schemas/audit failures, and `25s` timeout → `OUTCOME_UNKNOWN`.
- `REQ-P2A-003`: Runtime supervisor verifies SHA-256 binary/GGUF hashes, `/health` probe, Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) cleanup, and unloads cleanly within `<= 5s` on disable / `5 min` idle.
- `REQ-P2A-004`: Production admission reuses Phase A `resource-telemetry.js` and `resource-admission.js`, keeps Physical RAM, Commit Charge/Limit, Pagefile diagnostic, Dedicated VRAM, and Shared GPU Memory strictly separated (`ADR-013`), and passes `P1` + Phase A (`25/25`) + `PHASE-P2A` regressions.
- `REQ-P2A-005`: Startup-path checks prove zero Resource Admission or model loading during Desktop app startup (`ADR-015`, `NFR-04`).
- `REQ-P2A-006`: Security/authorization tests confirm Assistant outputs remain untrusted input and cannot approve/reject Task Inbox items without Governance Desktop `owner-policy.json` SID + explicit confirmation; protected state remains untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P2A-001` | Node automated tests | State machine & store persistence (`0 MB` disabled) pass | `reports/p2/evidence/p2a/` |
| `REQ-P2A-002` | Contract & fault-injection tests | `Command Contract v1`, `25s` timeout & audit fail-closed pass | `reports/p2/evidence/p2a/` |
| `REQ-P2A-003` | Job Object + SHA-256 + unload tests | SHA-256, Job cleanup, `/health`, `<= 5s` unload logs | `reports/p2/evidence/p2a/` |
| `REQ-P2A-004` | Phase A reuse + full regression in controlled workspace | `25/25` Phase A + `P1` + `P2A` pass, `AFTER_COUNT=0` | Completion report |
| `REQ-P2A-005` | Startup-path invariant check (`NFR-04`) | Zero admission/model hooks on Desktop startup | Completion report |
| `REQ-P2A-006` | Negative authorization tests + `git diff` | Inbox approval bypass rejected; protected state untouched | Completion report |

---

## 8. Failure Handling and Recovery
- **Admission `RESOURCE_BLOCKED` / `UNKNOWN` / `ERROR`:** Fail closed (`UNAVAILABLE`), surface clear diagnostic status (`OBSERVED`/`UNKNOWN`/`ERROR`), never launch model runtime.
- **Runtime Crash / Hang:** Job Object terminates child tree (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), Core records audit event and transitions cleanly to recoverable error state.

---

## 9. Completion Report
Final Phase completion report (`reports/p2/PHASE-P2A-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, test results, evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P2A-001` | Assistant state machine & Conversation Store (`0 MB` disabled) | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2A-002` | `Command Contract v1`, 9-tool allowlist & durable audit | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2A-003` | SHA-256, `/health`, Job Object & `<= 5s` / `5 min` unload | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2A-004` | Phase A reuse, memory separation & full `P1`/`P2A` regressions pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2A-005` | Zero Resource Admission or model hooks on Desktop startup | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2A-006` | Core/Inbox approval boundary & protected state preserved | `PASS/FAIL/BLOCKED` | Evidence path | Method |
