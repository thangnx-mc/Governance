# Governance — Risk Register

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

| Risk ID | Risk Description | Severity | Likelihood | Mitigation | Owner |
|---|---|---|---|---|---|
| `RSK-01` | **Open `Electron vs. Tauri` host selection (`ODD-01` sub-decision) gates Phase 3 host & Phase 6 concrete installer/updater (`ODD-06`)** | High | Medium | Keep `React + TypeScript` UI and `Node.js/TS` Core decoupled; evaluate framework compatibility before selecting Electron vs. Tauri for Phase 3 and `ODD-06` installer/updater | Owner / Phase 3 & 6 |
| `RSK-02` | **Prompt injection via untrusted repo files or provider outputs triggers unauthorized tools** | Critical | Medium | Execution Gateway (`9`) validates schemas, canonical paths, allowlists, and Owner approval gates; untrusted text never bypasses policy | Security / Phase 0 & 3 |
| `RSK-03` | **Orphaned child processes or runaway CLI agents on crash/cancel** | High | Medium | Mandatory Windows Job Objects (`KILL_ON_JOB_CLOSE`), bounded timeouts, startup reconciliation | Phase 3 |
| `RSK-04` | **Parallel Executors collide on shared files (`ODD-05`)** | High | Medium | Enforce `ODD-05` Adaptive Workspace Isolation (B+): File Ownership Lock for concurrent writers, isolated Git worktrees for parallel Executors, review/verify integration gate (no silent overwrites), and crash preservation | Phase 4 |
| `RSK-05` | **High-frequency terminal/token streams freeze Desktop UI** | Medium | Medium | Coalesced Event Bus batching (`30–60 Hz`), bounded ring buffers, off-UI-thread I/O | Phase 2 & 3 |
| `RSK-06` | **Mode A MCP requests time out due to polling/execution mismatch** | Medium | Medium | Enforce `maxAppPollDelay + boundedExec < waitTimeout < requestTtl` positive margin + stage timestamps | Phase 1 / Phase 4 |
| `RSK-07` | **Cloudflare Tunnel / Access breaks ChatGPT Web OAuth 2.1 or on-demand PC-offline unavailability surprises callers (`ODD-03`)** | Medium | Medium | Verify ChatGPT Web OAuth + MCP SDK + Tunnel/Access compatibility in Phase 1 (Access never substitutes for OAuth; verify metadata/OAuth endpoint passthrough); verify free-plan limits/account requirements; fail closed on offline/interrupted requests; store tunnel credentials in DPAPI with Owner ACLs | Phase 1 |
| `RSK-08` | **Scope creep from deferred Internal AI Assistant (`DEF-01`)** | Medium | Low | Explicit architectural isolation (`ADR-10`, `REQ-NFR-012`) | Architect |
