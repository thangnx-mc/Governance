# Target Architecture

**Owner:** Project Owner  
**Purpose:** Target architecture for the `GOV-P1` MVP vertical slice and proposed post-MVP platform evolution (`GOV-P1-R6` approved; `P1-1`–`P1-3`, `GOV-CUA-INTEGRATION-01`, & `P1-5` Owner-accepted; `GOV-P1-0` `FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`; `P2` prototype Phase A Owner-approved, Phase B reviewed PASS pending Owner approval).  
**Status:** `AUTHORITATIVE — GOV-P1-R6 APPROVED; ADR-018`  
**Last Updated:** `2026-12-23`

---

> [!IMPORTANT]
> `GOV-P1-1` (Core), `GOV-P1-2` (Local Evidence), `GOV-P1-3` (Minimal MCP Gateway), `GOV-CUA-INTEGRATION-01` (`04e0a5b`), `GOV-P1-5` (`ac48638`, `DEC-016`), and `GOV-P1-0` (`FEASIBILITY APPROVED — OWNER ACCEPTED`, `DEC-020`) are **Owner-approved / accepted**. `GOV-P1-4` (HTTPS custom MCP connectivity, consolidated into `Phase 1`) remains **not verified / not authorized**. The frozen v1 runtime remains isolated in [Legacy Architecture Map](../reset/LEGACY-ARCHITECTURE-MAP.md). Detailed contracts are in [MVP Contracts & Connectivity](MVP-CONTRACTS-AND-CONNECTIVITY.md).

## 1. MVP Vertical Slice Topology (`P1`)

```text
+-------------------------------------------------------------------+
| Governance V2 Desktop MVP (.NET 10 WPF — Direct Launch, No Login) |
|  - Dashboard | Projects | Docs | Tasks/Inbox | Evidence | MCP | Act|
+---------------------------------+---------------------------------+
                                  | Private Local Stdio Core Bridge
+---------------------------------v---------------------------------+
| Governance Core (`%LOCALAPPDATA%\Governance\v2\`)                 |
|  - Project Registry (canonical paths) & Task Inbox Validator      |
|  - Local Evidence Collector (PRESENT/ABSENT/UNKNOWN/STALE/ERROR)  |
|  - Minimal MCP Gateway (`GOV-P1-3` stdio; `GOV-P1-4` HTTPS `/mcp` |
|    preferred via Cloudflare/Tailscale; OpenAI Tunnel optional)     |
+----------------+---------------------------------+----------------+
                 |                                 |
    Owner Approves Task               Preferred: HTTPS Custom MCP
                 |                    (Cloudflare / Tailscale / equiv.)
                 v                    [Optional: openai/tunnel-client]
    Antigravity Desktop Agent                      |
      (Sole Authorized Executor)                   v
                                          ChatGPT Web (Remote)
```

### 1.1 Direct-Launch & Fast Workspace Startup Sequence

1. Launch `GovernanceV2Desktop.exe` directly into `MainWindow` with no Governance account, login, default lock/unlock screen, or startup machine scan (`ADR-007`, `ADR-015`).
2. Display the main application window and usable navigation shell immediately (`window.Show()`), before nonessential module initialization completes.
3. Load essential local Workspace state asynchronously (Dashboard summary + minimal local status) without blocking UI rendering.
4. Initialize nonessential modules (`Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`) lazily when opened or needed; if any module is unavailable (including RPC failure or timeout), surface its status without blocking unrelated modules or treating module unavailability as proof that the entire application failed to launch.
5. Start Assistant/model runtime (`P2`, `ON HOLD`) only when the Owner explicitly uses or enables it, running Resource Admission (`ADR-013`) immediately before launching resource-intensive AI/model processes (never as an app-startup gate).

Startup MUST NOT wait for: AI model loading or inference runtime, MCP Gateway connection, Telegram connection, resource telemetry or hardware scanning, external network access, or project-wide indexing / full document scanning.

## 2. Trust Boundary & Migration Boundary
- **Local Trust Boundary (`ADR-007`):** Governance Desktop and Core operate inside the enrolled Windows account's trusted local boundary (`owner-desktop` channel + explicit Owner confirmation, no mandatory login screen; same-account processes share the OS SID).
- **Background-Only CUA Adapter (`GOV-CUA-INTEGRATION-01`):** Antigravity Desktop Agent may observe and test `GovernanceV2Desktop.exe` via an independent, policy-enforced stdio MCP proxy (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver`), with zero dependencies inside Governance Core or `GovernanceV2Desktop.exe`, foreground activation forbidden, and Owner approval controls blocked.
- Legacy v1 (`implementation/`) remains **frozen** and isolated from `v2` Core/Desktop modules.
- Post-MVP capabilities (Local Personal Assistant, multi-provider chat, role orchestration, usage telemetry, policy scheduler, optional wakeup-only extension) attach cleanly to `Governance Core` in `P2`–`P4` only upon explicit Owner authorization.

## 3. Proposed `P2` Personal Assistant & Resource Supervision Layer (`NOT YET PRODUCTION-WIRED`)
- **Governance Core Authority:** Governance Core remains the sole authority for policies, permissions, Task Inbox approvals, task execution, evidence, and audit. Assistant outputs are untrusted input routed through versioned `Command Contract v1`.
- **Resource Admission & Job Object Supervision (`GOV-P2-3 Phase A`, `74f8317`, `OWNER APPROVED`):** Implemented in `implementation/v2/assistant-prototype/` (`resource-telemetry.js`, `resource-admission.js`, `runtime-supervisor.js`) with strict physical RAM / commit headroom / pagefile and dedicated / shared VRAM separation, fail-closed `UNKNOWN`/`ERROR`, hysteresis, and `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` cleanup (provisional `[ESTIMATE]` thresholds pending calibration).
- **Sidecar Prototype vs. Native Loop (`GOV-P2-3 Phase B`, `497c232`, `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`):** Evaluated Strategy B locked-down Hermes sidecar against an isolated `mock-core-bridge.js` (`0` live `llama.cpp` inference, `0` GGUF downloads). Because Hermes exceeded the `200 MiB` RSS budget (`211.8`/`215.9 MiB`) and required `5` fragile import/plugin workarounds, the Phase B report recommends pivoting to a minimal Governance-native OpenAI-compatible tool loop (`PROPOSED — NOT APPROVED`).

---

## 4. Future Multi-Agent Runtime Architecture (`Orchestrator + Executor`, `ADR-017` — `P2+`)

| Dimension | Development-Time Workflow (Current) | Future Governance Runtime Architecture (`P2+`, Not Yet Authorized) |
|---|---|---|
| **Environment / Host** | Antigravity Desktop Agent (`Plan/Execute` + `invoke_subagent`) operating on `C:\PROJECT\Governance` via Git (`ADR-002`, `DEC-019`). | Governance Desktop + **Governance Core** running on the Owner's Windows machine. |
| **Control Plane Authority** | Project Owner + Git/Canonical Docs + Antigravity Plan/Execute gates. | **Governance Core** is the sole authoritative control plane: owns task lifecycle, authorization, Owner approvals, execution policy, evidence collection, and immutable audit. |
| **Orchestrator & Executor Roles** | Antigravity planning/delegation (Orchestrator) and execution (Executor) per [Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md). | Configurable Governance runtime `Orchestrator` (decomposes, routes, verifies) and `Executor` (executes bounded tasks); **neither** role can independently grant permissions or bypass Governance Core. |
| **Model / Provider / Agent Coupling** | Bound to Antigravity environment until official Governance release. | **Replaceable adapters:** model runtimes (`llama.cpp`, `Ollama`, APIs), providers, and agent implementations remain swappable behind Core contracts. |
