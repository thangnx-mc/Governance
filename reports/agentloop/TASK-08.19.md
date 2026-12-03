# TASK-08.19 — Governance Pet Product Decision & Roadmap Update

- **Date:** 2026-12-03
- **Status:** DESIGN DECISION RECORDED — implementation not authorized by this report
- **Scope:** Governance roadmap and technical design only
- **Baseline:** Governance `main` at `037b676e12491647b70cf63c658169a9926ca83b` (TASK-08.18)
- **Related reports:** TASK-08.1, TASK-08.3, TASK-08.4, TASK-08.5, TASK-08.18

---

## 1. Owner Decision

The Owner approved the following Governance Pet design:

1. A desktop Pet with an interactive Activity Tray and task-level interactions.
2. Support for user-supplied custom sprites.
3. Pet is a standalone Windows desktop companion, independent of Edge, ChatGPT tabs, and the browser used for ordinary work.
4. The Pet replaces Windows Toast as the primary user-facing notification surface.
5. This is a design/roadmap decision only. It does **not** authorize implementation, dependency installation, application registration, MCP registration, or changes to Broker/AgentLoop.

## 2. Architecture Corrections and Constraints

### 2.1 Pet is a separate presentation client

The Pet must not be implemented as a browser extension or depend on the ChatGPT tab being alive. It is a standalone desktop process with a transparent, always-on-top overlay and a separate Activity Tray.

The Pet is not the source of truth for task state. Broker remains authoritative. Pet Controller consumes normalized Broker state/events and renders them.

### 2.2 Notification surface

- Remove Windows Toast from the primary notification UX scope.
- Retain durable event/error records and bounded event queueing in the underlying system.
- The Pet displays informational, warning, success, approval-required, blocked, and disconnected states.
- Pet crash/exit must not stop Broker, Antigravity, or active tasks.
- Hiding the Pet must not disable monitoring or discard events.
- Do not show secrets, credentials, full prompts, full reports, or sensitive task content in overlay previews.

### 2.3 ChatGPT communication mechanism is a separate decision

The Pet does not solve the ChatGPT wake-up/turn-trigger problem.

TASK-08.1 identifies official MCP Events + authenticated HTTPS relay as the preferred research path when supported by the Owner's ChatGPT plan/workspace. Standard MCP tools remain request/response and do not independently wake a conversation. Account/workspace eligibility and current feature availability must be verified before committing to that integration.

A ChatGPT Web DOM automation extension remains a separate fallback with the Terms of Use and account-enforcement risks recorded in TASK-08.1, TASK-08.3, and TASK-08.4. The Pet decision does not approve that fallback.

### 2.4 Broker compatibility

- Broker remains the authoritative task/state store.
- Pet must use a narrow, authenticated, read-oriented interface for monitoring.
- Any task mutation (approve, pause, cancel, retry, acknowledge) must be explicit, schema-validated, audited, and subject to existing Owner Approval/state-machine rules.
- Pet must not gain shell execution, arbitrary filesystem access, workspace scanning, or direct AgentLoop mutation capability.
- Do not expand the Phase 1 Broker implementation as part of this design-only decision. First complete independent Phase 1 review and identify any required API additions as a separately scoped proposal.

## 3. Proposed Component Model

```text
Broker (authoritative task state + bounded event history)
    |
    | authenticated, narrow local interface
    v
Pet Controller
    |-- normalizes task/system events
    |-- deduplicates and orders notifications
    |-- tracks acknowledgement/read state
    |-- applies severity and privacy rules
    |
    v
Governance Pet Desktop App
    |-- transparent always-on-top character overlay
    |-- Activity Tray
    |-- task detail / report link actions
    |-- connection and runtime status
    |-- custom sprite loader and animation state machine

Antigravity Agent ---- broker-mcp ---- Broker
ChatGPT communication/trigger integration remains a separate subsystem.
```

### Component responsibilities

| Component | Responsibility | Boundary |
|---|---|---|
| Broker | Authoritative task lifecycle, approvals, event/audit record | No UI rendering; no arbitrary shell execution |
| Pet Controller | Read Broker state/events, normalize, deduplicate, apply display policy | No independent task-state authority |
| Desktop Pet Overlay | Render character, animation, status indicator, drag/position | Must not own task execution |
| Activity Tray | List recent events/tasks and expose permitted actions | Mutations go through Broker authorization |
| Sprite Manager | Load and validate custom assets and animation metadata | No executable scripts/plugins inside sprite packs |

## 4. Pet UX and State Model

### 4.1 Required states

| Pet state | Meaning | Suggested behavior |
|---|---|---|
| Idle | No active work or unread event | Calm idle animation |
| Running | One or more tasks executing | Work animation; optional active-task count |
| Needs Owner | Explicit approval or clarification required | Attention animation; persistent tray item |
| Ready | Task completed and not yet acknowledged | Success animation; unread indicator |
| Blocked | Task failed, was rejected, or requires intervention | Warning animation; persistent tray item |
| Disconnected | Pet cannot obtain fresh Broker status | Connection warning; never imply task stopped |
| Paused | Broker/task dispatch paused | Paused animation/status |

Precedence when multiple conditions coexist: Disconnected > Needs Owner > Blocked > Running > Ready > Idle. Exact precedence and multi-task aggregation must be validated during UX prototype design.

### 4.2 Activity Tray

Required capabilities:
- Show active tasks and recent completed/failed tasks.
- Show task ID, short safe summary, current state, and event time.
- Open the relevant report or Dashboard.
- Open the relevant ChatGPT/Antigravity conversation only when a valid deep link is available.
- Acknowledge/read an event without changing task execution state.
- Offer task actions only when the Broker confirms they are valid in the current state.
- Require explicit confirmation for consequential actions such as cancel/retry; Owner Approval remains authoritative.

The Activity Tray is not a substitute for the audit log or full task report.

## 5. Custom Sprite Design

### 5.1 Proposed initial asset contract (subject to prototype validation)

- Transparent PNG/WebP still images and PNG sprite sheets.
- A small manifest describing asset dimensions, frame rectangles, animation names, frame durations, and state-to-animation mapping.
- No executable code, scripts, macros, or remote asset URLs in a sprite package.
- Validate file type by content, dimensions, frame count, and total package size before loading.
- Provide a built-in fallback character if a custom asset is invalid or missing.
- Support idle, running, needs-owner, ready, blocked, disconnected, and paused animation slots; missing animations fall back to idle.

Do not assume OpenAI's internal Pet asset format is a public stable compatibility contract. Reuse visual concepts only; define and document a Governance-owned format.

### 5.2 Storage and privacy

- Store custom sprite files in a dedicated user-selected asset directory, not inside Broker task state.
- Store only the selected asset ID/path and overlay preferences in Pet settings.
- Never copy sprite files into task reports or event logs.
- Provide a documented way to remove custom assets and revert to the built-in character.

## 6. Windows Desktop Technical Direction

A standalone Windows overlay is required. Candidate implementation technologies to compare in a design spike:

1. **WPF / .NET:** mature Windows desktop windowing and transparent overlay support.
2. **WinUI 3:** modern Windows app stack; evaluate packaging/runtime and always-on-top overlay behavior.
3. **Tauri or Electron:** cross-platform UI approach; evaluate runtime footprint, transparent window behavior, packaging, and attack surface.

No framework is selected by this report. Do not install runtimes, SDKs, packages, or create a project until a separate implementation task is approved.

Required desktop behavior:
- Transparent, borderless, always-on-top overlay.
- Drag-and-drop positioning and persisted position/scale.
- Activity Tray opens on click; tray can be dismissed independently.
- Optional hide/show shortcut and tray/menu control.
- No forced focus stealing when state changes.
- Multi-monitor and DPI scaling behavior.
- Start/exit/restart independently from Broker.
- Minimize CPU/GPU usage while idle; pause animation timers when hidden or minimized where feasible.
- Respect Windows lock/sleep/resume and recover without losing unread events.

## 7. Event, Reliability, and Data Design

- Broker remains the event/task source of truth.
- Pet Controller should initially consume a narrow read-only status/event interface. Prefer an event stream if separately approved and supported; a bounded polling adapter may be used for an initial prototype if it does not require unsafe Broker changes.
- Event identity must be stable (event ID plus taskId/executionGen where applicable) to prevent duplicate tray entries after reconnect.
- Persist acknowledgement/read state separately from task state; acknowledgement must never imply task completion.
- Reconnect with bounded backoff; do not spin or create unbounded logs.
- On disconnect, show Disconnected and preserve last-known status with a clear stale indicator.
- On Pet restart, reconcile from Broker and rebuild tray state without replaying already acknowledged events.
- Keep event metadata bounded and apply existing retention/cleanup policy; do not duplicate full prompt/report content.
- Pet process failure must be isolated from Broker and Agent processes.

## 8. Security and Governance Requirements

- Local communication must authenticate the Pet client; loopback binding alone is not sufficient authentication.
- Use strict message schemas, bounded payloads, and rate limits.
- Do not expose Broker credentials to the overlay web content or sprite assets.
- Sprite packages are data only; never execute content from them.
- No global keyboard hooks, screen capture, browser history/cookie access, or unrelated-site permissions are required for Pet.
- Owner Approval and STOP fail-closed behavior remain unchanged.
- Any new Broker endpoint, event subscription, or mutation tool requires a separate threat-model review and Owner approval.
- Do not modify or connect AgentLoop as part of Pet implementation.

## 9. Revised Roadmap

| Order | Workstream | Scope | Gate |
|---|---|---|---|
| 1 | Phase 1 independent review | Review Broker source and P1-01..P1-13 evidence; identify remaining gaps | Review report before declaring Phase 1 accepted |
| 2 | ChatGPT event-trigger feasibility | Verify current Owner plan/workspace support for official MCP Events/custom MCP and authenticated HTTPS callback design | Research only; no tunnel, connector, or account configuration |
| 3 | Governance Pet design spike | Compare WPF, WinUI 3, Tauri/Electron; validate overlay, Activity Tray, DPI, idle resource use, and custom sprite contract | Design/prototype proposal only; approval before implementation |
| 4 | Pet implementation | Build Pet Controller + Desktop Overlay + Activity Tray + sprite loader | Separate Owner approval; isolated workspace |
| 5 | Broker-Pet integration | Add narrow authenticated read interface/event delivery only if needed | Separate design, security review, and Owner approval |
| 6 | Antigravity MCP integration | Register broker-mcp and test real Agent task/report flow | Separate explicit Owner approval; do not touch agentloop-readonly |
| 7 | ChatGPT communication integration | Prefer supported MCP Events if verified available; retain manual trigger fallback; DOM automation is not approved by this report | Separate Owner decision after policy and capability review |
| 8 | Operational acceptance | 2-hour background test, browser independence, disconnect/reconnect, sleep/resume, duplicate-event, Pet crash isolation, data cleanup | Acceptance report and Owner sign-off |
| 9 | AgentLoop integration | Consider only after standalone system is stable | Separate Owner approval; last stage |

## 10. Acceptance Criteria for a Future Pet Prototype

1. Pet remains visible above Edge/Opera GX and other normal desktop windows without taking focus.
2. Closing/hiding the Pet does not stop Broker or Agent work.
3. Pet can be hidden and restored; unread events remain available.
4. Activity Tray shows accurate task states sourced from Broker.
5. Duplicate events do not create duplicate tray items after reconnect/restart.
6. Acknowledging an event does not change task state.
7. Approval/cancel/retry actions are validated by Broker and require explicit user interaction/confirmation.
8. Invalid custom sprite packages are rejected safely and fallback character loads.
9. Custom sprite can be changed without modifying Broker or task data.
10. Pet displays stale/disconnected state when Broker status cannot be refreshed.
11. No secrets, full prompts, or full report bodies appear in overlay previews or logs.
12. Two-hour background run with Edge minimized and Opera GX actively used does not lose events or interfere with task execution.
13. Pet restart/crash does not interrupt active tasks.
14. Resource usage, multi-monitor, DPI, sleep/resume, and cleanup behavior are measured and reported.

---

## 11. Explicit Non-Authorization

This report records design decisions only. It does not authorize:
- Writing Pet application code or creating a new app project.
- Installing .NET/Windows SDK/Node packages or other dependencies.
- Registering Antigravity MCP servers or changing `mcp_config.json`.
- Modifying Broker Phase 1 source, schemas, ports, or storage.
- Connecting AgentLoop or modifying its files/configuration.
- Installing browser extensions or automating ChatGPT Web DOM.
- Creating tunnels, remote endpoints, or external webhook subscriptions.
- Changing Windows startup, notification, firewall, or security settings.

All such work requires a separately scoped task and explicit Owner approval.
