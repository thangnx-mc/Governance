# Governance Roadmap (`P0`–`P5`)

This is the single canonical phase plan for evolving **Governance** into a **near-unattended, local-first personal AI orchestration platform** (`[APPROVED]` strategic direction per `GOV-ROADMAP-1.0`; see [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) and [ARCHITECTURE.md](ARCHITECTURE.md)).

> [!IMPORTANT]
> Phases `P1`–`P5` describe planned/proposed progression. Recording a phase here does **not** imply that its capabilities are implemented or that unattended Runner execution is authorized.

---

## Current Baseline Snapshot

- **Implemented & Verified Locally:** Governance Broker (`implementation/broker/`, Agent-executed tests: `phase1.test.js` `31/31 PASS`, `ef51.test.js` `7/7 PASS`; Architect independently reviewed implementation, test changes, and available evidence), Broker MCP Server (`broker-mcp.js`), `EF-5.1` / `EF-5.1.1` (Architect review `PASS`, Owner acceptance `PENDING OWNER`), Owner Console `1.0` / `1.1` (Architect review `PASS`, Owner acceptance `PENDING OWNER`), `GOV-P1-1.0`, `GOV-P1-1.1`, `GOV-P1-1.1-C1`, `GOV-P1-1.3`, and `GOV-P1-1.3-C1` (Architect review `PASS`, Owner acceptance `PENDING OWNER`; `GOV-P1-1.2` was not executed, remains deferred to `P4` for `P1-F02`, and has no Architect `PASS` or Owner acceptance status), generic Antigravity Desktop `stdio` MCP (`VERIFIED`), and Antigravity + `agentloop-readonly` (`TESTED / PASS`).
- **Unverified / Unsupported / Not Implemented:** Antigravity + `broker-mcp.js` (`NOT VERIFIED`), Extension `EXT-01`–`EXT-04` (`NOT VERIFIED`), Broker-to-Desktop arbitrary push (`UNSUPPORTED`), Unattended Runner (`NOT IMPLEMENTED / NOT APPROVED`), and `TASK-EF-5.3.0` (`NO-GO` for unattended Runner remains in force; closed as verification spike only).

---

## `P0` — Baseline & Governance Alignment (`[COMPLETE — Architect Review PASS; Owner Product Acceptance PENDING]`)

- **Review Status:** `GOV-ROADMAP-1.0` received independent Architect review **`PASS`** (overall product Owner acceptance remains **`PENDING OWNER`**).

- **Objectives:** Establish the Owner-approved near-unattended orchestration direction; align role boundaries (Owner, ChatGPT Architect/Reviewer, Antigravity Agent, Broker, Runner, Owner Console); enforce separation between execution completion (`COMPLETED`), independent review (`PASS`), and Owner acceptance; maintain one canonical roadmap.
- **Main Workstreams:** Canonical documentation alignment (`ROADMAP.md`, `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`) and baseline freeze discipline.
- **Dependencies:** `GOVERNANCE_STANDARDS.md`, `TASK-EF-5.3.0`–`5.3.5` security spike lessons.
- **Deliverables:** `docs/ROADMAP.md`, updated `docs/PROJECT_CONTEXT.md` and `docs/ARCHITECTURE.md`, and `reports/agentloop/GOV-ROADMAP-1.0.md`.
- **Exit Criteria:** Independent Architect review `PASS` on `GOV-ROADMAP-1.0` and zero contradictions across `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`, and `ROADMAP.md`.
- **Explicitly Deferred Capabilities:** Unattended Runner implementation, CLI permission verification, Extension/MCP live integration, and Owner acceptance of prior tasks.

---

## `P1` — Foundation Closure (`[COMPLETE — Architect Review PASS; Owner Acceptance Status Recorded]`)

- **Review Status:** `GOV-P1-1.0`, `GOV-P1-1.1`, `GOV-P1-1.1-C1`, `GOV-P1-1.3`, and `GOV-P1-1.3-C1` received independent Architect review **`PASS`**. Underlying product Owner acceptance remains **`PENDING OWNER`** for `EF-5.1` / `EF-5.1.1`, `Owner Console 1.0` / `1.1`, and the `GOV-P1-1.1` / `GOV-P1-1.3` Broker contract updates.

- **Objectives:** Close remaining Broker, Event Foundation, and Owner Console review/acceptance items and clarify task authorization, execution status, error, timeout, cancellation, and recovery contracts before automation.
- **Main Workstreams:**
  - Review Broker core and lifecycle contracts (`store.js`, `broker.js`, `webhook.js`) (`GOV-P1-1.0` Architect `PASS`).
  - Resolve remaining Event Foundation verification/acceptance items (`EF-5.1` / `EF-5.1.1` Architect `PASS`; Owner acceptance explicitly recorded as `PENDING OWNER`).
  - Review Owner Console `1.0` / `1.1` correctness, observability coverage, and Owner acceptance (Architect `PASS`; Owner acceptance explicitly recorded as `PENDING OWNER`).
  - Clarify worker failure reporting, timeout, cancellation, and recovery contracts (`GOV-P1-1.1` + `GOV-P1-1.1-C1` implemented `POST /tasks/:id/fail`, `broker_report_failure`, and idempotent `ackCancel`; `GOV-P1-1.3` + `GOV-P1-1.3-C1` implemented canonical `POST /tasks/next`, deprecated `GET /tasks/next` alias, `paused` metadata, `broker_cancel_confirm` alignment, and retry-semantics documentation — all Architect `PASS`, Owner acceptance `PENDING OWNER`; known residual limitation on `P1-F03`: request-level claim deduplication/replay is not implemented so lost-response retries may claim another queued task, requiring future Runner retry design; `P1-F02` `terminationVerifier` remains `OPEN` and deferred to `P4`, and `P1-F06` remains `OPEN / DEFERRED` to `P3`–`P4`).
- **Dependencies:** `P0` exit; explicit Owner acceptance tracking separate from Architect review.
- **Deliverables:** Architect-reviewed (`PASS`) foundation contract specifications and explicitly recorded Owner acceptance status (`PENDING OWNER` where applicable).
- **Exit Criteria:** Foundation contracts frozen; Owner acceptance status explicitly recorded for `EF-5.1`/`5.1.1` and `Owner Console 1.0`/`1.1` (all `P1` exit criteria satisfied per `GOV-P1-1.4`).
- **Explicitly Deferred Capabilities:** Live Extension/Desktop integration (`P2`), `P1-F02` trusted `terminationVerifier` (`P4`), `P1-F06` OS process supervision (`P3`–`P4`), Runner implementation (`P3`–`P4`), and unattended execution (`NOT AUTHORIZED`).

---

## `P2` — Component Integration (`[UNSTARTED — NOT AUTHORIZED]`)

- **Objectives:** Verify real protocol communication across Extension ↔ Broker and Antigravity Desktop ↔ `broker-mcp.js` (starting with read-only Broker operations) while preserving Broker as the central orchestration boundary.
- **Main Workstreams:**
  - Verify Extension ↔ Broker HTTP/auth/origin contracts (`EXT-01`–`EXT-04` scoped local verification).
  - Verify Antigravity Desktop ↔ `broker-mcp.js` `stdio` JSON-RPC handshake and read-only tool calls (`broker_task_state`) with explicit Owner authorization before any config change.
  - Verify actual protocol requests/responses (not merely process startup).
- **Dependencies:** `P1` foundation contracts; explicit Owner authorization for any `~/.gemini/config/mcp_config.json` test configuration.
- **Deliverables:** Integration verification reports with exact protocol request/response transcripts.
- **Exit Criteria:** Verified protocol-level communication on both boundaries without bypassing Broker or assuming Broker-to-Desktop push (`UNSUPPORTED`).
- **Explicitly Deferred Capabilities:** Broker-to-Desktop arbitrary push (`UNSUPPORTED`), unattended CLI Runner (`P3`–`P4`), and multi-task autonomous loops.

---

## `P3` — Supervised Automation (`[UNSTARTED — NOT AUTHORIZED]`)

- **Objectives:** Integrate Broker task lifecycle with a supervised local Antigravity CLI Runner (`[PROPOSED]`), proving one complete end-to-end workflow (task pickup -> execution -> testing -> evidence -> ChatGPT independent review) before unattended rollout.
- **Main Workstreams:**
  - Verify actual `agy` CLI execution permissions, settings behavior, and process supervision (without assuming Desktop Turbo behavior transfers identically to CLI or relying on `--sandbox`).
  - Implement supervised Runner prototype connecting Broker REST (`POST /tasks/next`, `heartbeat`, `result`, `fail`, `cancel-ack`) to `agy -p` (the deprecated `GET /tasks/next` alias is not preferred).
  - Exercise automated test execution, evidence collection, and independent Architect review on controlled tasks.
- **Dependencies:** `P1` contracts, `P2` verified integration, and explicit Owner authorization for Runner implementation and CLI permission verification.
- **Deliverables:** Verified CLI permission/supervision evidence, supervised Runner implementation, and end-to-end execution + Architect review trace.
- **Exit Criteria:** Complete supervised end-to-end cycle (`Broker -> Runner -> CLI -> Evidence -> Architect PASS`) verified with zero policy bypasses.
- **Explicitly Deferred Capabilities:** Always-on background startup without supervision (`P4`) and multi-task autonomous sequences (`P5`).

---

## `P4` — Unattended Runner (`[UNSTARTED — NOT AUTHORIZED]`)

- **Objectives:** Harden the local Runner for reliable background operation within Owner-authorized scope without requiring Owner approval on every ordinary task.
- **Main Workstreams:**
  - Automatic Runner startup and single-instance lifecycle management (`runner.lock`).
  - Task authorization enforcement (scoped to Owner-approved work).
  - CLI execution, Windows process-tree supervision, heartbeat, timeout, cancellation, termination verification, and crash recovery.
  - Execution telemetry, log redaction, audit trail, and practical security controls proportionate to risk (without claiming `--sandbox` as an OS boundary).
- **Dependencies:** `P3` supervised end-to-end proof and explicit Owner authorization to enable unattended Runner execution.
- **Deliverables:** Production-ready local Runner, Broker/Runner health & termination-verification contracts, and failure/recovery test suite.
- **Exit Criteria:** Unattended single-task execution, failure/timeout/cancellation recovery, and telemetry verified under independent Architect review and Owner approval.
- **Explicitly Deferred Capabilities:** Autonomous multi-task sequences and self-healing correction loops (`P5`).

---

## `P5` — Near-Unattended Operation (`[UNSTARTED — NOT AUTHORIZED]`)

- **Objectives:** Enable autonomous multi-task sequences within Owner-authorized scope (execution, testing, correction, evidence collection, and independent review cycles) with Owner Console as the central operational visibility surface.
- **Main Workstreams:**
  - Autonomous task chaining and Architect-driven review -> correction -> re-verification loops within authorized scope.
  - Exception detection, fail-closed escalation, and Owner Attention surfacing.
  - Owner Console operational visibility (health, connections, tasks, execution activity, evidence, exceptions).
- **Dependencies:** `P4` unattended Runner and Owner-approved operational policy.
- **Deliverables:** End-to-end near-unattended orchestration workflow and Owner Console operational dashboards.
- **Exit Criteria:** Verified autonomous multi-task execution cycles with Owner intervention required only for policy, scope, strategic decisions, or exceptional conditions.
- **Explicitly Deferred Capabilities:** Cloud-hosted relays or unverified external platform dependencies (`EXT-01`–`EXT-04` unless explicitly authorized and verified).
