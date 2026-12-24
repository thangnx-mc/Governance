# Governance — Product Constitution

**Product:** Governance  
**Category:** Multi-Provider AI Agent Workspace (Local-First Desktop Platform)  
**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Effective Baseline:** `GOV-FULL-GREENFIELD-REBASELINE-AND-ARCHITECTURE-01` (`2026-12-25`)

---

## 1. Mission & Identity

**Governance** is a unified, local-first **Multi-Provider AI Agent Workspace** for Windows. Its purpose is to give the Owner a single, clean, high-visibility desktop environment to connect, configure, orchestrate, observe, and collaborate with multiple AI providers and agent runtimes across software engineering projects.

Governance is **provider-agnostic**. It is not locked to Claude, Codex, Antigravity, ChatGPT, or any single vendor, model, CLI, or transport.

## 2. Core Architectural Pillars

1. **Provider-Agnostic Integration:** First-class support for CLI-based agents, API-based model providers, MCP-compatible agents/services, and extensible custom adapters via capability discovery — never assuming uniform provider capabilities.
2. **Chat-Centric, Minimal Desktop Workspace:** Inspired by modern AI coding applications and IDEs while retaining Governance's own identity. The primary workspace centers on conversation, sessions, Split View multi-agent visibility, integrated terminal/execution monitoring, and file/change inspection — free of fixed provider/model selection cards cluttering the primary chat surface.
3. **Explicit Multi-Agent Role Separation:** Clear authority boundary between **Orchestrator** (requirements analysis, planning, delegation, multi-session coordination, evaluation, user communication) and **Executor** (assigned implementation, approved command execution, builds/tests, evidence production, reporting). Executors never self-approve or expand their own authorization.
4. **Live Split View & Real Inter-Agent Communication:** Side-by-side visibility into Orchestrator ↔ Executor messages, nested/forked sessions, worktree groups, and live agent execution state — backed by real typed event routing, never simulated panels.
5. **Real Terminal & Process Supervision:** Supervised CMD, PowerShell, and runtime processes with live stdout/stderr streaming, exit codes, durations, cancellation, timeouts, and Windows Job Object isolation — never unrestricted remote shell access.
6. **Hybrid MCP Architecture:**
   - **Mode A (App-Backed Execution):** External AI clients (including ChatGPT Web) send authenticated, scoped requests through MCP to the Desktop App / Execution Gateway, which routes approved work to local runtimes/Executors and returns structured evidence without manual copy-paste into CMD.
   - **Mode B (Direct MCP Execution):** Independent, narrowly scoped read/query/evidence tools executed directly by MCP without bypassing Desktop App/Executor permissions.
7. **Security by Design & Zero Hidden Billing:** Least privilege, server-side authorization, path/command policies, DPAPI secret protection, tamper-evident audit logs, prompt-injection defense, and zero mandatory paid infrastructure without explicit Owner approval.

## 3. Explicit Constitutional Boundaries

- **Single-User Local-First Desktop App:** No user account registration, login walls, subscriptions, or billing management.
- **Internal AI Assistant DEFERRED:** Governance does not include an internal chatbot/assistant in this baseline; no architectural coupling to a deferred assistant is permitted.
- **Greenfield Clean Break:** Pre-greenfield Phase 1/Phase 2 plans and legacy V1/V2 implementations are deprecated and do not constrain the target design.
