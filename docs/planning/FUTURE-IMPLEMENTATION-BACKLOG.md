# Future Implementation Backlog

**Owner:** Project Owner  
**Purpose:** Consolidated backlog of proposed implementation work, unresolved Owner/implementation decisions, and R6/R7 fast-startup reconciliations awaiting future major-Phase specification and Owner authorization.  
**Status:** **`AUTHORITATIVE BACKLOG — PROPOSED / NOT AUTHORIZED FOR IMPLEMENTATION`**  
**Authority:** `DEC-018`, `DEC-019`, `ADR-015`, `ADR-016`, `ADR-017`  
**Last Updated:** `2026-12-22`

---

> [!IMPORTANT]
> Documenting an item in this backlog **does NOT authorize implementation**. Execution requires consolidating the relevant items into a complete major-Phase specification, independent review, and explicit Owner approval per [Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md).

---

## 1. Approved Product Direction vs. Proposed Work Separation

| Category | Status | Scope |
|---|---|---|
| **Approved Product Direction** | `OWNER APPROVED` (`DEC-018`, `ADR-007`, `ADR-015`) | Direct launch into Workspace; no mandatory login/unlock flow; no full project scan or external network dependency on critical UI startup path; lazy initialization of nonessential modules; Assistant/model runtime starts on demand only; Resource Admission (`ADR-013`) runs immediately before launching resource-intensive model/runtime components (never gating app launch). |
| **Approved Runtime Multi-Agent Direction** | `OWNER APPROVED` (`DEC-019`, `ADR-017`) | Future Governance runtime will support an `Orchestrator + Executor` model with Governance Core as the sole authoritative control plane and replaceable model/provider/agent adapters. |
| **Proposed Implementation Backlog** | `PROPOSED — NOT AUTHORIZED` | `GOV-P1-5-FAST-STARTUP` code/benchmark implementation (Section 2), Governance runtime `Orchestrator + Executor` implementation (Section 3), and `P2`–`P4` roadmap phases (when `P2` hold `DEC-013` is lifted). |

---

## 2. R6 / R7 Fast-Startup Reconciliation (`GOV-P1-5-FAST-STARTUP`)

Per `GOV-PROCESS-REFORM-01`, the standalone `GOV-P1-5-FAST-STARTUP` documentation remediation (`R6`) is **closed as a separate R7 doc task**. Its accepted design and remaining review findings are consolidated here for future Phase implementation.

### 2.1 Six Distinct Startup, Readiness, and Failure States (`[NORMATIVE]`)

Future implementation and benchmark instrumentation (`--startup-metrics-out <path>`) MUST distinguish all six states without conflating them:

1. **Process / Window Launch Success (`windowShownMs`):** Monotonic `Stopwatch` ms from `App.OnStartup` to `MainWindow.ContentRendered` (`null` if `ContentRendered` never fired).
2. **First Usable Workspace Availability (`dashboardReadyMs`):** Monotonic `Stopwatch` ms from `App.OnStartup` to the first point where **BOTH** `MainWindow.ContentRendered` has fired **AND** `RefreshDashboardAsync()` succeeded with Dashboard data bound and `IsBusy == false` (`null` unless `startupStatus == "READY"`). Interactive navigation button responsiveness is verified independently via background-only CUA UIA acceptance tests, not inferred solely from `ContentRendered` or `IsBusy == false`.
3. **Individual Module Readiness (`moduleReadyMs`):** Per-module monotonic `Stopwatch` ms from navigation click to module data-bound completion (`projectsReadyMs`, `documentsReadyMs`, `tasksReadyMs`, `evidenceReadyMs`, `mcpStatusReadyMs`, `activityReadyMs`; `null` if unopened or failed).
4. **Dashboard Data Readiness (`dashboardDataReadyMs`):** Diagnostic monotonic `Stopwatch` ms from `App.OnStartup` to `RefreshDashboardAsync()` completion, Dashboard data binding, and `IsBusy == false` (may precede or follow `ContentRendered`).
5. **Module RPC Failure or Timeout (`RPC_FAILED`, `RPC_TIMEOUT`, `BINDING_FAILED`):** Structured `startupStatus` + `startupError` with `dashboardDataReadyMs: null` and `dashboardReadyMs: null`. **Crucial rule:** A module (or Dashboard RPC) becoming unavailable MUST NOT be treated as proof that the entire application failed to launch when `MainWindow.ContentRendered` succeeded (`windowShownMs` remains recorded).
6. **Process Exit vs. Observation Timeout:**
   - **`PROCESS_EXITED_BEFORE_READY` / `WINDOW_NOT_SHOWN`:** The Desktop process exited or crashed before `MainWindow.ContentRendered` fired (`windowShownMs: null`).
   - **`OBSERVATION_TIMEOUT`:** External benchmark/harness observation deadline expired while the Desktop process remained alive without reaching the expected milestone (distinct from process crash/exit and distinct from internal `RPC_TIMEOUT`).

### 2.2 Benchmark & Reporting Invariants
- Never fabricate `dashboardDataReadyMs` or `dashboardReadyMs` on failed/timed-out runs; emit `null`.
- Retain all failed/timed-out runs in the benchmark dataset; report **Attempt & Failure Summary** (`N_total`, `N_ready`, `N_failed`, failure rate, breakdown by `startupStatus`) separately from **Success-Only Latency Statistics** (raw + median, and nearest-rank `p95` only when `N_ready >= 20`).
- Capture a comparable pre-implementation instrumented baseline on unrefactored `GOV-P1-5` before claiming improvement.
- Preserve `1` essential startup RPC (`dashboard.summary`) and `5` deferred startup RPCs (`mcp.status`, `activity.list`, `projects.list`, `tasks.list`, `evidence.list`).

### 2.3 Unresolved Fast-Startup Decisions (`[PENDING OWNER/IMPLEMENTATION DECISION]`)
1. **Startup RPC Timeout & External Observation Timeout Durations:** No timeout constant currently exists in `implementation/v2/desktop/src/**/*.cs`. Exact values for internal `RPC_TIMEOUT` and external harness `OBSERVATION_TIMEOUT` must be decided when authorizing the containing Phase.
2. **Provisional Numerical Thresholds:** Owner confirmation/adjustment of warm `windowShownMs` median `<= 1,500 ms`, warm `dashboardReadyMs` median `<= 2,500 ms` (`i5-12500H`), and whether `N_ready >= 20` `p95` is required.
3. **Target Phase Assignment:** Consolidate `GOV-P1-5-FAST-STARTUP` into a bounded post-`P1` Desktop Hardening Phase (or pre-`P2` Desktop readiness gate) rather than running fragmented standalone micro-tasks.

---

## 3. Future Governance Runtime `Orchestrator + Executor` Backlog (`ADR-017`)

When `P2` (or a subsequent multi-agent Phase) is authorized (`DEC-013` hold currently active):
- Implement `Orchestrator` and `Executor` runtime roles inside Governance under **Governance Core** as the sole authoritative control plane (task lifecycle, authorization, Owner approvals, execution policy, evidence collection, and immutable audit).
- Enforce that neither `Orchestrator` nor `Executor` can independently grant permissions or bypass Core.
- Keep model/provider/agent adapters replaceable (decoupled from development-time Antigravity tooling).

---

## 4. Consolidation Plan for Existing Task-Level Specifications

Under [Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md), major Phases are the primary unit of Owner approval and independent review. All backlog items above are now mapped to consolidated Phase Specifications under `docs/planning/phases/` (all **`PROPOSED / ON HOLD — NOT AUTHORIZED`**):
- [GOV-P1-5-FAST-STARTUP-SPEC.md](GOV-P1-5-FAST-STARTUP-SPEC.md) (`R6` frozen baseline) and all R6/R7 findings → [PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md](phases/PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md).
- `GOV-P1-0` resolution + `GOV-P1-4` + `P1` Exit Closure → [PHASE-P1-CLOSE-SPEC.md](phases/PHASE-P1-CLOSE-SPEC.md).
- Deferred `P2-1`–`P2-4` backend/runtime/Resource Admission → [PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md](phases/PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md) (`ON HOLD` per `DEC-013`).
- Deferred `P2-5`–`P2-7` Desktop Chat, Telegram & live calibration → [PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md](phases/PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md) (`ON HOLD` per `DEC-013`).
- Future runtime `Orchestrator + Executor` under Governance Core control plane (`ADR-017`) → [PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md](phases/PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md).
