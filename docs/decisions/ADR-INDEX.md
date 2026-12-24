# Governance — Architecture Decision Records (ADR Index)

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Note:** Pre-greenfield `ADR-001`–`ADR-019` are preserved in Git history (`647a966`) and superseded as active design constraints by this greenfield baseline.

---

## Greenfield ADR Index

| ID | Title | Status | Summary |
|---|---|---|---|
| `ADR-G01` | **Modular Monolith Core + Isolated Execution/MCP Boundaries** | `PROPOSED` | Keep Components 2–10 and 14–20 in-process; isolate processes only for ConPTY/Job Objects, CLI agents, and external MCP interfaces. |
| `ADR-G02` | **Provider-Agnostic Adapter & Capability Manifest** | `PROPOSED` | Abstract CLI, API, MCP, and custom providers behind `IProviderAdapter` with explicit capability discovery rather than vendor lock-in. |
| `ADR-G03` | **Chat-Centric UI with Settings-Only Provider/Role Configuration** | `PROPOSED` | Primary chat screen stays clean and minimal; provider/model/role/permission configuration lives in Settings. |
| `ADR-G04` | **Strict Orchestrator / Executor Authority Separation** | `PROPOSED` | Orchestrator plans/delegates/reviews; Executor implements/tests/reports; Executor never self-approves or expands scope. |
| `ADR-G05` | **Persisted Session Tree & Real Split View Routing** | `PROPOSED` | Root, nested, and forked sessions persist in SQLite WAL; Split View renders real Event Bus messages. |
| `ADR-G06` | **Windows Job Objects + ConPTY for Supervised Terminals** | `PROPOSED` | All CMD/PowerShell/CLI executions run inside `KILL_ON_JOB_CLOSE` Job Objects with bounded timeouts and cancellation. |
| `ADR-G07` | **Hybrid MCP Architecture (Mode A App-Backed + Mode B Direct)** | `PROPOSED` | Separate direct read/query tools (`Mode B`) from brokered Desktop-App execution (`Mode A`), sharing server-side authorization. |
| `ADR-G08` | **Fail-Closed Execution Gateway & Policy Matrix** | `PROPOSED` | Single choke point validating canonical paths, symlinks, command profiles, and Owner approval gates. |
| `ADR-G09` | **DPAPI CurrentUser + Owner-Only NTFS ACL Secret Store** | `PROPOSED` | Encrypt all provider keys and OAuth tokens locally via DPAPI with deterministic redaction in logs/evidence. |
| `ADR-G10` | **Explicit Deferral of Internal AI Assistant** | `PROPOSED` | Defer local LLM/Hermes assistant with zero schema, startup, or runtime coupling. |
| `ADR-G11` | **Git Worktree Isolation Support for Parallel Executors** | `PROPOSED` | Support isolated Git worktrees per Executor group to prevent concurrent file-edit conflicts. |
| `ADR-G12` | **Zero-Cost / No Hidden Billing Default** | `PROPOSED` | Local-first and free-tier remote options by default; no mandatory paid cloud services without explicit Owner approval. |
