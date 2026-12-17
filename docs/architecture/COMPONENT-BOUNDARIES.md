# Component Boundaries

**Owner:** Project Owner  
**Purpose:** Enforce strict responsibility boundaries across platform components and between frozen v1 and future v2 modules.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

| Component | Owns | Must Never Own |
|---|---|---|
| **Native Desktop UI (`implementation/v2/desktop/`)** | Presentation, 7-module workspace, explicit Owner approvals/rejections via local stdio Core Bridge | Direct filesystem/process orchestration, secret storage, or provider API keys in UI state |
| **Governance Core / Orchestrator** | Task state machine, policy enforcement, role routing, audit log, usage tracking | Browser rendering, external web scraping, or unapproved command execution |
| **Agent Adapters** | Launching/monitoring external CLI or Desktop agents (including Antigravity Desktop) and isolated background-only CUA UIA/capture test proxy (`implementation/v2/cua-prototype/`) | Overriding Owner policy, approving/rejecting Owner tasks via GUI automation, or modifying canonical docs outside approved task scope |
| **MCP Gateway (`implementation/v2/mcp/`)** | Stdio MCP (`GOV-P1-3`) & future conditional `/mcp` fallback: 8 read-only tools + write-only `submit_task_inbox` | Arbitrary file writes, file deletion, command execution, or canonical doc mutation |
| **Local Evidence Collector** | Collecting bounded process/health/log/runtime/test observations with `PRESENT`/`ABSENT`/`UNKNOWN`/`STALE`/`ERROR` provenance | Fabricating evidence, inferring success from missing data, or mutating services |
| **Outbound HTTPS Tunnel** | Proxying ChatGPT Web HTTPS traffic to loopback MCP Gateway when Owner enables it | Opening router ports, storing credentials, or bypassing OAuth 2.1 |
| **Notification Extension (Future)** | Lightweight browser wakeup/notification badges | Task execution, Broker lifecycle, credential storage, or core Governance state |
| **Frozen Legacy v1 (`implementation/`)** | Existing installed Desktop (`%LOCALAPPDATA%\Governance\Desktop`) and live Broker `33704` | New v2 features (`C2-R1`, PET Companion, multi-browser pairing expansion) |
