# Governance — Greenfield Phase Plan (`Phase 0` – `Phase 6`)

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Note:** Pre-greenfield Phase 1 / Phase 2 plans are archived under [docs/archive/legacy-v2-pre-greenfield/](../archive/legacy-v2-pre-greenfield/README.md) and do not constrain this plan.

---

## 1. Phase Sequence & Dependencies

```mermaid
flowchart LR
  P0["Phase 0: Foundation & Security"] --> P1["Phase 1: Provider Adapters"]
  P0 --> P2["Phase 2: Desktop Shell & Sessions"]
  P1 --> P3["Phase 3: Orchestrator, Executor & Terminal"]
  P2 --> P3
  P3 --> P4["Phase 4: Split View & Multi-Agent Comm"]
  P0 --> P5["Phase 5: Hybrid MCP (Mode B + Mode A)"]
  P3 --> P5
  P4 --> P6["Phase 6: Hardening, E2E & Packaging"]
  P5 --> P6
```

| Phase | Title | Blocking `ODD`s | Status | Specification |
|---|---|---|---|---|
| **Phase 0** | Foundation, Core Runtime & Security Baseline | `ODD-02` | `PROPOSED — NOT AUTHORIZED` | [PHASE-0-SPEC.md](phases/PHASE-0-SPEC.md) |
| **Phase 1** | Provider Integration Layer & Runtime Adapters | `ODD-02` | `PROPOSED — NOT AUTHORIZED` | [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) |
| **Phase 2** | Desktop Application Shell, Workspace & Session Engine | `ODD-01` | `PROPOSED — NOT AUTHORIZED` | [PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md) |
| **Phase 3** | Orchestrator, Executor & Terminal Supervision | `ODD-04`, `ODD-05` | `PROPOSED — NOT AUTHORIZED` | [PHASE-3-SPEC.md](phases/PHASE-3-SPEC.md) |
| **Phase 4** | Split View & Real-Time Multi-Agent Communication | — | `PROPOSED — NOT AUTHORIZED` | [PHASE-4-SPEC.md](phases/PHASE-4-SPEC.md) |
| **Phase 5** | Hybrid MCP Integration (Mode B Direct + Mode A App-Backed) | `ODD-03` | `PROPOSED — NOT AUTHORIZED` | [PHASE-5-SPEC.md](phases/PHASE-5-SPEC.md) |
| **Phase 6** | Security Hardening, Integration Acceptance & Release Packaging | `ODD-06` | `PROPOSED — NOT AUTHORIZED` | [PHASE-6-SPEC.md](phases/PHASE-6-SPEC.md) |
