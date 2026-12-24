# Governance — Risk Register

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

| Risk ID | Risk Description | Severity | Likelihood | Mitigation | Owner |
|---|---|---|---|---|---|
| `RSK-01` | **Unresolved `ODD-01`/`ODD-02` (UI/Core stack) delays Phase 0/2** | High | Medium | Surface clear trade-offs in Decision Log; resolve before Phase 0 authorization | Owner |
| `RSK-02` | **Prompt injection via untrusted repo files or provider outputs triggers unauthorized tools** | Critical | Medium | Execution Gateway (`9`) validates schemas, canonical paths, allowlists, and Owner approval gates; untrusted text never bypasses policy | Security / Phase 0 & 3 |
| `RSK-03` | **Orphaned child processes or runaway CLI agents on crash/cancel** | High | Medium | Mandatory Windows Job Objects (`KILL_ON_JOB_CLOSE`), bounded timeouts, startup reconciliation | Phase 3 |
| `RSK-04` | **Parallel Executors collide on shared files** | High | Medium | Support isolated Git worktrees per Executor group (`15`) and worktree-confined paths | Phase 3 |
| `RSK-05` | **High-frequency terminal/token streams freeze Desktop UI** | Medium | Medium | Coalesced Event Bus batching (`30–60 Hz`), bounded ring buffers, off-UI-thread I/O | Phase 2 & 3 |
| `RSK-06` | **Mode A MCP requests time out due to polling/execution mismatch** | Medium | Medium | Enforce `maxAppPollDelay + boundedExec < waitTimeout < requestTtl` positive margin + stage timestamps | Phase 5 |
| `RSK-07` | **Free-tier remote MCP quota exhaustion (`ODD-03`)** | Medium | Low | Server-side daily guards, adaptive polling, `Retry-After` persistence, fail-closed degradation | Phase 5 |
| `RSK-08` | **Scope creep from deferred Internal AI Assistant (`DEF-01`)** | Medium | Low | Explicit architectural isolation (`NG-08`, `ADR-G10`, `REQ-NFR-012`) | Architect |
