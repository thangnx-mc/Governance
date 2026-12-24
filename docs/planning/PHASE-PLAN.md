# Governance — Greenfield Phase Plan (`Phase 0` – `Phase 6`, MCP-First)

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Phase Dependency Graph

```mermaid
flowchart LR
  P0["Phase 0: Foundation, Source Replacement & Shared Contracts"] --> P1["Phase 1: MCP Server, Direct Runtime, Validation & Broker Contract"]
  P0 --> P2["Phase 2: Provider Integration & Adapters"]
  P0 --> P3["Phase 3: Desktop Shell & Session Engine"]
  P1 --> P4["Phase 4: Execution Gateway, Orch/Exec, Terminal & Live App-Backed MCP"]
  P2 --> P4
  P3 --> P4
  P4 --> P5["Phase 5: Split View & Real-Time Multi-Agent Comm"]
  P5 --> P6["Phase 6: Security Hardening, E2E Acceptance & Packaging"]
```

| Phase | Title | Blocking `ODD`s | Status | Specification |
|---|---|---|---|---|
| **Phase 0** | Foundation, Complete Source Replacement & Shared Security/Evidence Contracts | — (`ODD-02` resolved: Node.js/TS Core Runtime) | `IMPLEMENTED & REMEDIATED — PENDING INDEPENDENT RE-REVIEW & OWNER ACCEPTANCE` | [PHASE-0-SPEC.md](phases/PHASE-0-SPEC.md) |
| **Phase 1** | MCP Server, Direct Runtime, Direct Validation & Broker Contract (**MCP First**) | — (`ODD-02`, `ODD-03`, `ODD-07`, `ODD-08` resolved) | `PROPOSED — NOT AUTHORIZED` | [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) |
| **Phase 2** | Provider Integration Layer & Runtime Adapters | — (`ODD-02` resolved: Node.js/TS Core Runtime) | `PROPOSED — NOT AUTHORIZED` | [PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md) |
| **Phase 3** | Desktop Application Shell, Workspace & Session Engine | `Electron vs. Tauri` host selection (`ODD-01` React+TS decided) | `PROPOSED — NOT AUTHORIZED` | [PHASE-3-SPEC.md](phases/PHASE-3-SPEC.md) |
| **Phase 4** | Execution Gateway, Orchestrator/Executor, Terminal & Live App-Backed MCP | — (`ODD-04`, `ODD-05` decided) | `PROPOSED — NOT AUTHORIZED` | [PHASE-4-SPEC.md](phases/PHASE-4-SPEC.md) |
| **Phase 5** | Split View & Real-Time Multi-Agent Communication | — | `PROPOSED — NOT AUTHORIZED` | [PHASE-5-SPEC.md](phases/PHASE-5-SPEC.md) |
| **Phase 6** | Security Hardening, Integration Acceptance & Release Packaging | `Electron vs. Tauri` host selection (`ODD-06` decided) | `PROPOSED — NOT AUTHORIZED` | [PHASE-6-SPEC.md](phases/PHASE-6-SPEC.md) |
