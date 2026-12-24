# Governance — Observability & Diagnostics

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Component Covered:** `20. Logging, Diagnostics & Observability`

---

## 1. Correlation & Stage Timestamps

Every user prompt, Orchestrator delegation, Executor turn, supervised command, and Mode A/B MCP request carries a `correlationId`. Mode A brokered requests additionally record:
- `enqueuedAtUtc`
- `claimedAtUtc`
- `completedAtUtc`
- `respondedAtUtc`

## 2. Structured Diagnostics & Health Views

- **Structured JSONL Logs (`logs/*.jsonl`):** Bounded, rotated local logs recording subsystem, `correlationId`, `sessionId`, severity, duration, and sanitized error codes.
- **Diagnostics Panel / Health API:** Surfaces real-time adapter health (`READY` | `MISCONFIGURED` | `UNAVAILABLE`), active supervised child PIDs, SQLite WAL status, and MCP Mode A/B connectivity state without cluttering the primary chat surface.
- **No Unverified Health Claims:** Overall health reports `UNKNOWN` or `DEGRADED` whenever required runtime or remote connectivity checks have not been verified.
