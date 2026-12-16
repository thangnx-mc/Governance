# Agent Execution Policy

**Owner:** Project Owner  
**Purpose:** Define binding role assignments and execution rules for Governance development and platform orchestration.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## 1. Binding Development Executor Rule
- **Antigravity Desktop Agent** remains the **Executor** for Governance development until the new Governance application reaches its basic officially accepted release.
- Do **not** replace Antigravity Desktop Agent with Antigravity CLI.
- **ChatGPT Architect/Planner/Reviewer** communicates through **Git** (`origin/main`) during this stage; direct local filesystem access through Governance MCP does not exist yet and must not be assumed.

## 2. Configurable Platform Roles (Target State)
The target Governance platform will support configurable role separation:
- `Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, `Auditor`.
- Executors must never self-approve their own work when an independent Reviewer is designated.
