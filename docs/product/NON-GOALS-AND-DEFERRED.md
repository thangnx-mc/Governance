# Governance — Explicit Non-Goals & Deferred Features

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Explicit Non-Goals (Out of Product Scope)

| ID | Non-Goal | Rationale |
|---|---|---|
| `NG-01` | **User Account Registration, Login, or Auth Walls** | Governance is a single-user, local-first personal desktop workspace. |
| `NG-02` | **Subscriptions, Billing, or SaaS Multi-Tenancy** | No payment processing, license tiers, or mandatory paid cloud infrastructure. |
| `NG-03` | **Vendor / Provider Lock-In** | Must never couple core workflows exclusively to Claude, Codex, Antigravity, or OpenAI. |
| `NG-04` | **Fixed Provider/Model Selection Cards on Primary Chat Screen** | Provider, model, role, and permission configuration belong in Settings/contextual config. |
| `NG-05` | **Unrestricted Remote Shell via MCP** | External MCP clients must never gain arbitrary CMD/PowerShell execution bypassing allowlists and policies. |
| `NG-06` | **Executor Self-Approval or Requirement Redefinition** | Executors cannot approve their own deliverables or expand their own permissions. |
| `NG-07` | **Premature Microservices / Distributed Orchestration** | Prefer a clean, modular local-first architecture with process isolation only where security/OS supervision requires it. |
| `NG-08` | **Backward Compatibility with Legacy V1/V2 Implementations** | Existing `implementation/` code is deprecated as a design constraint; only proven engineering patterns are retained where independently justified. |

---

## 2. Explicitly Deferred Features

### `DEF-01` — Internal AI Assistant (DEFERRED)
- **Status:** `EXPLICITLY DEFERRED`
- **Scope Excluded:** Built-in local LLM/Hermes assistant, Telegram/chat-channel assistant bot, local model download manager, GPU/VRAM admission for internal assistant loops.
- **Architectural Rule:** Do **not** build an internal assistant service or introduce schema, startup, or UI dependencies on it during this greenfield baseline. Multi-provider AI interactions occur through the **Provider Integration Layer** and **Orchestrator/Executor** adapters.
