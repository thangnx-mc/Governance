# Governance — Event Streaming, Evidence & Observability Specification

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `17. Evidence & Audit System`, `20. Logging, Diagnostics & Observability`

---

## 1. Execution Evidence Model

Every meaningful Executor action and Mode A MCP request produces verifiable **Execution Evidence** rather than unverified prose claims:
- **Build & Test Evidence:** Exact command, working directory, exit code, duration, pass/fail/skip counts, and bounded output excerpt.
- **File Change Evidence:** Modified file paths, line delta summary, and diff reference.
- **Git State Evidence:** Branch, HEAD commit SHA, dirty-tree status.
- **MCP Lifecycle Evidence:** `correlationId`, `requestId`, stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`), and outcome.

Every evidence record includes provenance metadata: `evidenceId`, `producedByRole`, `sessionId`, `correlationId`, `timestampUtc`, and `integrityStatus` (`VERIFIED` | `FAILED` | `INCOMPLETE`).

---

## 2. Audit Log Contract

Append-only `audit/security-audit.jsonl` records every security-relevant event:
- `PERMISSION_EVALUATED` (allow/deny + matched policy rule)
- `OWNER_APPROVAL_REQUESTED` / `OWNER_APPROVAL_GRANTED` / `OWNER_APPROVAL_DENIED`
- `COMMAND_STARTED` / `COMMAND_FINISHED` / `COMMAND_CANCELLED` / `COMMAND_TIMED_OUT`
- `MCP_AUTH_EVENT` / `MCP_TOOL_CALL` / `MCP_BROKER_DISPATCH`
- `SECRET_ACCESS` (metadata only — **never** secret values)

---

## 3. Diagnostics & Observability (`20`)

- **End-to-End Correlation:** Every user turn, Orchestrator delegation, terminal command, and MCP request propagates a `correlationId` across logs, SQLite records, and UI diagnostics.
- **Redaction Pipeline:** All log sinks and evidence collectors run a deterministic secret-redaction pass (API keys, Bearer tokens, PEM blocks, DPAPI ciphertexts) before persisting or returning data.
- **Health & Telemetry View:** Exposes adapter health (`READY` / `UNAVAILABLE`), active child PIDs, MCP connectivity mode/status, and provider token/latency telemetry in Diagnostics/Settings without cluttering the main chat screen.
