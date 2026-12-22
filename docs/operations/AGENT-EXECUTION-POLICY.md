# Agent Execution Policy

**Owner:** Project Owner  
**Purpose:** Define binding role assignments and execution rules for Governance development and platform orchestration.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-22`

---

## 1. Binding Development-Time Workflow & Executor Rule
- **Antigravity Desktop Agent** remains the sole authorized development-time Agent until the new Governance application reaches its basic officially accepted release (`ADR-002`, `DEC-002`). Do **not** replace Antigravity Desktop Agent with Antigravity CLI.
- **Phase-Based Orchestrator + Executor Model (`DEC-019`, `ADR-016`):** Development operates under [Development Workflow](DEVELOPMENT-WORKFLOW.md). Where supported by Antigravity Desktop Agent (Plan/Execute separation plus read-only `research` and specialized subagents via `invoke_subagent`), Orchestrator responsibilities (planning, decomposition, independent verification, evidence consolidation) are separated from Executor responsibilities (implementation, builds/tests, diagnostics, remediation). Unattended background multi-agent loops remain unsupported/unauthorized (`ADR-014`).
- **ChatGPT Architect/Planner/Reviewer** communicates through **Git** (`origin/main`) at major Phase boundaries; although the local stdio MCP Gateway (`GOV-P1-3`) is implemented and Owner-approved, remote ChatGPT Web connectivity (`GOV-P1-4`) is not yet verified and must not be assumed.

## 2. Future Governance Runtime Multi-Agent Architecture (`ADR-017`)
Distinct from the development-time Antigravity configuration above, Governance's future product runtime will support configurable `Orchestrator + Executor` roles (alongside `Planner`, `Researcher`, `Reviewer`, `Tester`, `Auditor`):
- **Governance Core** remains the sole authoritative control plane (task lifecycle, authorization, approvals, execution policy, evidence, audit).
- Runtime `Orchestrator` and `Executor` cannot independently grant permissions or bypass Core, and model/provider/agent implementations remain replaceable ([Target Architecture §4](../architecture/TARGET-ARCHITECTURE.md)).
