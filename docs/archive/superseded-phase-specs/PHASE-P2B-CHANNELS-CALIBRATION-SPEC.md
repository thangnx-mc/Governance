# PHASE-P2B — Desktop Chat UI, Telegram Channel & Empirical Model Calibration Specification

## 1. Identity and Authority
- **Phase ID & Title:** `PHASE-P2B` — Desktop Chat UI, Telegram Long-Polling Adapter & Live Local Benchmark Calibration
- **Status:** **`ON HOLD — PROPOSED / NOT AUTHORIZED FOR IMPLEMENTATION`** *(Per `DEC-013`)*
- **Purpose:** Deliver the user-facing Assistant channels (`GOV-P2-5` Desktop Chat UI and `GOV-P2-6` Telegram long-polling adapter) backed by `PHASE-P2A` Core/Runtime, and execute empirical local benchmarks (`GOV-P2-7`) to calibrate Phase A's provisional `[ESTIMATE]` resource thresholds.
- **Scope:**
  1. Governance Desktop WPF Chat module with explicit `Enable/Disable` switch, `DESKTOP / TELEGRAM / AUTO` routing selector, status badge, and pending-approval deep links (`GOV-P2-5`).
  2. Telegram long-polling adapter (`getUpdates`), Windows DPAPI bot token storage, one-time pairing + `userId/chatId` allowlist, `offset` persistence, deduplication, and `15 min` offline staleness guard (`GOV-P2-6`).
  3. Live empirical benchmark execution on Owner hardware (`i5-12500H` + `RTX 3050 Ti 4 GB`) and calibration of Phase A provisional thresholds (`GOV-P2-7`).
- **Explicit Authorization State:** **ON HOLD / NOT AUTHORIZED.** Requires: (a) `PHASE-P2A` accepted, (b) `DEC-013` hold lifted, (c) Owner decision on `REC-003` (routing & `15 min` Telegram guard), and (d) explicit Owner authorization of `PHASE-P2B`.
- **Relevant Approved Decisions:** `DEC-010`, `DEC-013`, `ADR-007`, `ADR-013`, `ADR-015`.
- **Related Canonical Documents:**
  - [Phase Plan §3](../PHASE-PLAN.md)
  - [Decision Log (`REC-002`, `REC-003`)](../../decisions/DECISION-LOG.md)
  - [GOV-ENV-01 Hardware Audit](../../../reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md)
  - [GOV-PA-RESEARCH-01 Report](../../../reports/research/GOV-PA-RESEARCH-01-REPORT.md)

---

## 2. Expected Outcomes
1. Governance Desktop works normally when Assistant is disabled (`0 MB` model allocation) and provides responsive Chat UI + deep links to pending Owner approvals when enabled.
2. Telegram adapter operates strictly via outbound `getUpdates` long-polling (no inbound webhook port), DPAPI-protected token, allowlisted `userId/chatId`, and `15 min` staleness guard.
3. Empirical benchmark report records real latency, RAM/Commit/VRAM telemetry, and calibrated admission thresholds on `i5-12500H` + `RTX 3050 Ti 4 GB`.

---

## 3. Requirements
- **Functional:**
  - `REQ-P2B-001`: WPF Chat module exposes `Enable/Disable`, `DESKTOP/TELEGRAM/AUTO` mode, status badge (`OBSERVED`/`UNKNOWN`/`ERROR`), and deep links to Tasks/Inbox approvals.
  - `REQ-P2B-002`: Telegram `getUpdates` adapter enforces DPAPI token storage, one-time pairing + `userId/chatId` allowlist, `offset` persistence, deduplication, and `15 min` offline staleness guard.
  - `REQ-P2B-003`: Execute live local benchmark (`Qwen3-1.7B` `Q8_0`/`Q4_K_M`, conditional `Qwen3-4B` `Q4_K_M`, `Qwen2.5-0.5B` smoke fallback) and calibrate Phase A thresholds with observed data.
- **Non-Functional & Security:**
  - `REQ-P2B-004`: Zero plaintext bot tokens in Git/logs/CLI; zero inbound listening ports; Core operates normally when Assistant/Telegram is disabled (`NFR-02`, `NFR-04`).
  - `REQ-P2B-005`: Telegram cannot approve/reject Task Inbox items remotely without explicit Owner policy/Desktop confirmation boundary.

---

## 4. Dependencies and Prerequisites
- **Required Previous Phase:** `PHASE-P2A` (`COMPLETE` & `OWNER ACCEPTED`).
- **Required Owner Decisions:** `DEC-013` hold lifted; `REC-003` approved; explicit authorization for model weights download/benchmarking and `PHASE-P2B`.

---

## 5. Implementation Boundaries
- **Agent May Change:** Desktop Chat UI (`implementation/v2/desktop/`), Telegram adapter (`implementation/v2/assistant/`), calibrated config/thresholds, and `reports/p2/` benchmark evidence.
- **Must Remain Unchanged:** Core authorization/Inbox approval rules, frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`.
- **Prohibited Operations:** Storing Telegram tokens in plaintext, exposing inbound public webhooks, auto-approving Inbox items from Telegram, or intermediate remote Git pushes.
- **Escalation Conditions:** Target model exceeds `4 GB` VRAM / `16 GB` RAM commit limits during `GOV-P2-7`; Telegram API/pairing security ambiguity.

---

## 6. Acceptance Criteria
- `REQ-P2B-001`: Desktop Chat UI xUnit tests + background-only CUA UIA verification pass (`Enable/Disable`, `DESKTOP/TELEGRAM/AUTO` mode switch, status badge, pending-approval deep link).
- `REQ-P2B-002`: Telegram `getUpdates` adapter automated tests verify DPAPI token storage, one-time pairing + `userId/chatId` allowlist rejection, `offset` replay protection, and `15 min` offline staleness guard.
- `REQ-P2B-003`: Live local benchmark (`Qwen3-1.7B` `Q8_0`/`Q4_K_M`, conditional `Qwen3-4B` `Q4_K_M`, `Qwen2.5-0.5B` smoke fallback) completes with recorded raw runs, RAM/Commit/VRAM telemetry, and calibrated threshold table in `reports/p2/`.
- `REQ-P2B-004`: Full Desktop + Core + Assistant regression suites pass in controlled workspace with `0` leaked secrets, `0` inbound listening ports, and normal Core operation when Assistant/Telegram is disabled (`NFR-02`, `NFR-04`).
- `REQ-P2B-005`: Negative tests confirm Telegram cannot approve/reject Task Inbox items remotely without explicit Owner policy/Desktop confirmation boundary; protected state remains untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P2B-001` | xUnit + background-only CUA UIA run | Chat UI screenshots & CUA audit JSONL | `reports/p2/evidence/p2b/cua/` |
| `REQ-P2B-002` | Node adapter + DPAPI security tests | Unauthorized sender/replay/staleness pass | `reports/p2/evidence/p2b/` |
| `REQ-P2B-003` | Live benchmark on Owner hardware | Raw JSON telemetry + calibrated thresholds | `reports/p2/PHASE-P2B-BENCHMARK-REPORT.md` |
| `REQ-P2B-004` | Full regression + secret scan + port check | `0` secrets, `0` inbound ports, disabled-mode pass | Completion report |
| `REQ-P2B-005` | Negative Inbox-approval tests + `git diff` | Remote approval rejected; protected state intact | Completion report |

---

## 8. Failure Handling and Recovery
- **Telegram Network / Token Failure:** Fail closed (`TELEGRAM_UNAVAILABLE`), preserve Desktop Chat and Core operation, never retry with unverified allowlists.
- **Live Benchmark OOM / `RESOURCE_BLOCKED`:** Record observed `RESOURCE_BLOCKED` telemetry honestly, fall back to smaller quantization/model per `REC-002`, escalate if no candidate fits safely.

---

## 9. Completion Report
Final Phase completion report (`reports/p2/PHASE-P2B-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, benchmark tables, CUA evidence, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P2B-001` | Desktop Chat UI & CUA interactive verification | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2B-002` | Telegram long-polling, DPAPI & staleness guard | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2B-003` | Live local benchmark & threshold calibration | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2B-004` | Full regressions, secret hygiene & disabled-mode isolation | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2B-005` | Remote Inbox approval prevention & protected state preserved | `PASS/FAIL/BLOCKED` | Evidence path | Method |
