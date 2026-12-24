# Governance — Event Streaming, Evidence & Observability Specification

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `17. Evidence & Audit System`, `20. Logging, Diagnostics & Observability`

---

## 1. Shared Execution Evidence Model

Direct MCP (`13A`/`13B`), App-Backed MCP (`12`), and Desktop Executor (`8`/`9`) share one unified **Execution Evidence** schema:
- **Build & Test Validation Evidence (`DIRECT_VALIDATION` | `APP_BACKED`):** `evidenceId`, `executionPath`, `profileId` (with `profileVersion` and `manifestHash` for Direct Validation) or `command`, `commitSha`, `worktreePath`, `exitCode`, `durationMs`, `timedOut`, `cancelled`, bounded `stdout`/`stderr`, and `correlationId`.
- **Documentation & File Change Evidence (`DIRECT_DOC_WRITE` | `APP_BACKED`):** Modified file paths, `preMutationSha256`, `postMutationSha256`, `diffSummary`, `backupRef` (pre-mutation snapshot), and `correlationId`.
- **Git State Evidence:** Branch, HEAD commit SHA, dirty-tree status.
- **MCP Lifecycle Evidence:** `correlationId`, `requestId`, stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`), and outcome.

Every evidence record includes provenance metadata: `evidenceId`, `producedByRole`, `executionPath`, `sessionId` (if App-backed), `correlationId`, `timestampUtc`, and `integrityStatus` (`VERIFIED` | `FAILED` | `INCOMPLETE`).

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
