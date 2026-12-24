# Governance — Testing Strategy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Verification Pyramid

| Layer | Scope | Verification Method |
|---|---|---|
| **Unit Tests** | Session state machine, Permission Engine, Path confinement, Capability manifest, Event Bus envelopes, Secret redaction | Deterministic tests with virtual clocks and in-memory/temp stores |
| **Adapter & Integration Tests** | CLI/API/MCP adapters, SQLite WAL crash recovery, Windows Job Object + ConPTY process trees, Hybrid MCP Mode A/B | Mock/loopback provider servers, real SQLite WAL, and Win32 child processes |
| **Security Negative Matrix** | Traversal/symlink/junction escape, prompt-injection tool misuse, OAuth scope/audience bypass, Mode A `APP_OFFLINE` fail-closed | Explicit negative tests proving `DENY` / rollback |
| **Desktop UI & E2E Tests** | Direct launch, Settings-only provider/role config, Split View Orchestrator↔Executor communication, terminal streaming, cancellation | Automated UIA/GUI harness + live Hybrid MCP E2E in isolated temp workspaces |

## 2. Controlled Test Workspace Invariant

All automated tests must create temporary artifacts strictly inside an isolated temporary test workspace and clean up via test lifecycle hooks — never mutating live `%LOCALAPPDATA%\Governance\` data.
