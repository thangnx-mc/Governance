# Component Boundaries

**Owner:** Project Owner  
**Purpose:** Enforce strict responsibility boundaries across platform components and between frozen v1 and future v2 modules.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

| Component | Owns | Must Never Own |
|---|---|---|
| **Native Desktop UI** | Presentation, Owner approvals, workspace views, local UI preferences | Direct filesystem/process orchestration, secret storage, or provider API keys in UI state |
| **Governance Core / Orchestrator** | Task state machine, policy enforcement, role routing, audit log, usage tracking | Browser rendering, external web scraping, or unapproved command execution |
| **Agent Adapters** | Launching/monitoring external CLI or Desktop agents (including Antigravity Desktop) | Overriding Owner policy or modifying canonical docs outside approved task scope |
| **MCP Gateway** | Authenticated read-only project/doc/status exposure + write-only Task Inbox | Arbitrary file writes, file deletion, command execution, or canonical doc mutation |
| **Notification Extension (Future)** | Lightweight browser wakeup/notification badges | Task execution, Broker lifecycle, credential storage, or core Governance state |
| **Frozen Legacy v1 (`implementation/`)** | Existing installed Desktop (`%LOCALAPPDATA%\Governance\Desktop`) and live Broker `33704` | New v2 features (`C2-R1`, PET Companion, multi-browser pairing expansion) |
