# Component Boundaries

**Owner:** Project Owner  
**Purpose:** Enforce strict responsibility boundaries across platform components and between frozen v1 and future v2 modules.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-23`

---

| Component | Owns | Must Never Own |
|---|---|---|
| **Native Desktop UI (`implementation/v2/desktop/`)** | Presentation, 7-module workspace, explicit Owner approvals/rejections via local stdio Core Bridge | Direct filesystem/process orchestration, secret storage, or provider API keys in UI state |
| **Governance Core (Authoritative Control Plane)** | Task state machine, policy enforcement, authorization, Owner approvals, execution policy, evidence, audit log, usage tracking | Browser rendering, external web scraping, or unapproved command execution |
| **Runtime Orchestrator & Executor Roles (`P2+`, `ADR-017` — Proposed)** | Decomposing approved work, delegating, verifying, and executing bounded tasks under Core contracts (replaceable implementations) | Independently granting permissions, bypassing Governance Core, or self-approving Owner-gated tasks |
| **Agent Adapters (Dev-Time & Runtime)** | Development-time Antigravity Desktop Agent (`ADR-002`) + isolated background-only CUA proxy (`implementation/v2/cua-prototype/`); future replaceable runtime model/CLI adapters | Overriding Owner policy, approving/rejecting Owner tasks via GUI automation, or modifying canonical docs outside approved scope |
| **MCP Gateway (`implementation/v2/mcp/`)** | Stdio MCP (`GOV-P1-3`, `OWNER APPROVED`) & preferred HTTPS `/mcp` adapter (`GOV-P1-4`, `PROPOSED — NOT AUTHORIZED`): 8 read-only tools + write-only `submit_task_inbox` | Arbitrary file writes, file deletion, command execution, or canonical doc mutation |
| **Local Evidence Collector** | Collecting bounded process/health/log/runtime/test observations with `PRESENT`/`ABSENT`/`UNKNOWN`/`STALE`/`ERROR` provenance | Fabricating evidence, inferring success from missing data, or mutating services |
| **Outbound HTTPS Tunnel** | Proxying ChatGPT Web traffic (`ADR-018`: HTTPS via Cloudflare, Tailscale, or equivalent preferred; optional `openai/tunnel-client` stdio supported) when Owner enables it | Opening router ports, storing credentials, or bypassing Owner approval |
| **Resource Admission & Runtime Supervisor (`implementation/v2/assistant-prototype/`, Phase A `OWNER APPROVED`)** | 7-category Windows resource telemetry, admission gate, and Windows Job Object lifecycle cleanup (`74f8317`) | Direct production Core mutation or bypassing Core approval |
| **Personal Assistant Layer (`P2` — `PROPOSED, NOT AUTHORIZED`)** | Thin Desktop Chat / Telegram interaction via `Command Contract v1` | Shell execution, arbitrary filesystem writes, CUA, or Task Inbox approval/rejection |
| **Notification Extension (Future)** | Lightweight browser wakeup/notification badges | Task execution, Broker lifecycle, credential storage, or core Governance state |
| **Frozen Legacy v1 (`implementation/`)** | Existing installed Desktop (`%LOCALAPPDATA%\Governance\Desktop`) and live Broker `33704` | New v2 features (`C2-R1`, PET Companion, multi-browser pairing expansion) |
