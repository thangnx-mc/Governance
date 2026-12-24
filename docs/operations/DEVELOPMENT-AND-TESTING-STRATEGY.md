# Governance — Development & Testing Strategy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Test Pyramid & Verification Standards

| Layer | Scope | Mechanism |
|---|---|---|
| **Unit Tests** | Session state machine, Permission Engine, Path confinement, Capability manifest, Event envelopes, Secret redaction | Deterministic tests with virtual clocks & in-memory stores |
| **Adapter & Integration Tests** | CLI/API/MCP adapters, SQLite WAL crash recovery, Windows Job Object + ConPTY process trees, Hybrid MCP Mode A/B | Fake/loopback provider servers + real `node:sqlite` / Win32 process tests |
| **Security Negative Matrix** | Path traversal, symlink/junction escape, prompt-injection tool misuse, OAuth scope/audience bypass, Mode A offline fail-closed | Explicit negative tests proving `DENY` / rollback |
| **Desktop UI & E2E Tests** | Direct launch, Settings-only provider config, Split View Orchestrator↔Executor flow, Terminal streaming, cancellation | Automated UIA/GUI harness + isolated temp `%LOCALAPPDATA%` workspaces |

## 2. Controlled Test Workspace Rule

All automated tests must create temporary artifacts strictly inside an isolated controlled test workspace and clean up via test lifecycle hooks — never mutating live `%LOCALAPPDATA%\Governance\` data.
