# User Experience Principles

**Owner:** Project Owner  
**Purpose:** Define UX standards for the future Governance Desktop application.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

1. **Consumer Clarity First:** Present clear workflows, plain-language statuses, and direct controls (ON/OFF toggles, Start/Stop/Approve) rather than raw infrastructure telemetry.
2. **Progressive Disclosure:** Keep internal logs, PIDs, Named Pipe paths, and protocol diagnostics tucked inside explicit Diagnostics/Advanced views.
3. **Honest Status Representation:** Never display `READY`, `CONNECTED`, or `COMPLETE` when a component is paused, unverified, or `UNKNOWN`.
4. **Actionable Error Recovery:** Every failure state must explain what failed and provide a safe, guided recovery action without requiring terminal commands.
5. **Responsive & Non-Blocking:** Long-running agent or probe operations must never freeze the Desktop UI thread.
6. **Direct-Launch Modular Workspace (`ADR-007`, `GOV-P1-5`):** The V2 Desktop MVP uses a dark-first visual theme and 7 focused modules (`Dashboard`, `Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`) without a mandatory login screen, while keeping explicit Owner confirmation gates for Task Inbox approval/rejection and Owner SID enrollment.
