# GOV-P2-4.6 — Owner Console Complete UX/UI Research & Design

**Status:** `RESEARCH & DESIGN COMPLETE — AWAITING PREREQUISITE CONFIRMATION & OWNER DECISION GATES`  
**Repository:** `thangnx-mc/Governance`  
**Baseline:** `526a0d067cfa43f88e6357c347b61a4127570324` (`GOV-P2-4.5-C2`)  
**Prerequisite:** `GOV-P2-4.5-C2` Independent Architect PASS (must be confirmed before implementation begins)

---

## 1. External Reference Research

Five real-world developer and local control-plane products were researched to ground the Governance Owner Console redesign in proven operational ergonomics rather than generic SaaS templates.

### 1.1 Linear
- **Sources:**
  - `https://linear.app/changelog`
  - `https://linear.app/features`
- **Observed UI & Interaction Patterns:**
  - Compact left sidebar with a slightly quieter surface tier (`surface-lift` contrast) than the main canvas, minimal status dots/badges, and clear active-item framing.
  - Universal `Ctrl+K` / `Cmd+K` Command Menu that groups context-aware actions by current view and keyboard shortcuts.
  - Restraint-first visual hierarchy: 1px hairline borders, tight typographic scale, minimal shadows, and a single focused interactive accent.
- **Adopt for Governance:**
  - Quiet left navigation rail with live semantic status dots, `Ctrl+K` Command Palette for rapid navigation/actions (Refresh, Run Auto-start, Probe Bridges, Switch View, Quit), and crisp hairline-bordered surfaces.
- **Do NOT Adopt:**
  - Multi-team workspace switchers, drag-to-reorder sidebar customization, or Kanban boards (unnecessary for a single-Owner local control plane).

### 1.2 Vercel Dashboard & Geist Design System
- **Sources:**
  - `https://vercel.com/geist/introduction`
  - `https://vercel.com/docs/observability`
- **Observed UI & Interaction Patterns:**
  - Monochromatic elevation tiers ("Materials": canvas, surface, elevated panel, modal) paired with `tabular-nums` monospaced figures for PIDs, ports, timestamps, and latencies.
  - Workflow-driven sidebar replacing overloaded top horizontal navigation.
  - Unified Observability overview that summarizes health at a glance and drills directly into runtime logs and diagnostics.
- **Adopt for Governance:**
  - Clean elevation hierarchy, tabular monospace alignment for PIDs/ports/latencies/sequence numbers, and a concise Overview that drills down into Services, Activity, and Diagnostics.
- **Do NOT Adopt:**
  - Multi-project switcher headers, deployment preview image grids, or external web font CDNs (Governance enforces `CSP: default-src 'self'`).

### 1.3 Raycast (Desktop & Windows)
- **Sources:**
  - `https://www.raycast.com/blog`
  - `https://www.raycast.com/windows`
- **Observed UI & Interaction Patterns:**
  - "Precision instrument" dark-first materiality with high text legibility, subtle inner borders, and zero decorative clutter.
  - Unified Settings/Extensions hub showing clear per-integration operational state, configuration health, and contextual actions.
  - Keyboard-first `Ctrl+K` Action Panel exposing secondary/recovery actions without crowding primary rows with button clutter.
- **Adopt for Governance:**
  - Precision-instrument dark-first visual discipline, unified integration controls, and keyboard-accessible `Ctrl+K` quick actions.
- **Do NOT Adopt:**
  - Spotlight-only modal shell replacing persistent navigation, or a third-party extension marketplace.

### 1.4 Portainer
- **Sources:**
  - `https://docs.portainer.io/`
  - `https://www.portainer.io/`
- **Observed UI & Interaction Patterns:**
  - Explicit service lifecycle controls (`Start`, `Stop`, `Restart`, `Pause`/`Resume`) paired with unmistakable semantic runtime state badges.
  - Confirmation gates before disruptive lifecycle actions, explaining the exact impact of stopping or restarting a running service.
  - Clear separation between primary lifecycle actions and deep inspection/logs.
- **Adopt for Governance:**
  - Explicit Broker and integration lifecycle controls with accessible confirmation modals explaining consequences (e.g., stopping Broker vs. pausing monitoring vs. disabling PET vs. quitting Owner Console).
- **Do NOT Adopt:**
  - Dense multi-cluster/multi-host tables, raw YAML editors, or fleet GitOps workflows.

### 1.5 Docker Desktop & Tailscale Admin Console
- **Sources:**
  - `https://docs.docker.com/desktop/`
  - `https://tailscale.com/kb/`
- **Observed UI & Interaction Patterns:**
  - **Docker Desktop:** Persistent local engine status indicator anchored in the sidebar footer (always visible regardless of active view), plus header Quick Search.
  - **Tailscale:** Honest distinction between local diagnostic checks (relay latency, local capability) and external peer/client attachment state, with progressive disclosure of detailed local diagnostics.
- **Adopt for Governance:**
  - Persistent Broker Engine Health indicator and `Quit Governance` control anchored in the sidebar footer, plus strict honesty distinguishing local probe readiness (`READY`) from externally managed client attachment (`UNKNOWN` for Antigravity Desktop and Edge Extension).
- **Do NOT Adopt:**
  - Cloud SaaS tailnet/ACL JSON editors or container image/volume/build tabs.

---

## 2. Existing UI & Governance Architecture Audit

### 2.1 Verified Architecture & Boundaries
- **Owner Console HTTP Server (`implementation/owner-console/src/server.js`):**
  - Loopback-only (`127.0.0.1:5762`), strict `Host` and `Origin` validation, `HttpOnly; SameSite=Strict` session cookie (`gov_session`), per-session CSRF token (`X-Governance-CSRF`) required on all `/api/*` mutations, and strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'`).
  - **Auth Routes:** `POST /api/auth/launcher-exchange` (same-origin + `Sec-Fetch-Site: same-origin` + atomic one-time Named Pipe arm), `POST /api/auth/request-bootstrap-dialog`, `POST /api/auth/bootstrap`, `POST /api/auth/logout`, `GET /api/session`.
  - **Read/Observability Routes:** `GET /api/overview`, `GET /api/connections`, `GET /api/tasks`, `GET /api/events?sinceSeq=&limit=`, `POST /api/diagnostics/run`.
  - **Lifecycle/Supervisor Routes:** `GET /api/broker/status`, `POST /api/broker/start`, `POST /api/broker/stop`, `POST /api/broker/restart`, `POST /api/broker/adopt`, `POST /api/broker/recover-stale-lock`, `GET /api/lifecycle/components`, `POST /api/lifecycle/autostart`, `POST /api/lifecycle/quit`.
  - **Bridge Probe & Inspection Routes:** `GET /api/mcp/status`, `POST /api/mcp/probe`, `POST /api/mcp/stop`, `GET /api/extension/status`, `POST /api/extension/probe`, `POST /api/extension/stop`, `GET /api/credentials/status`, `GET /api/edge/native-messaging/status`.
- **Governance Broker (`implementation/broker/src/broker.js` & `store.js`):**
  - Loopback-only (`127.0.0.1:5761`), rejects requests with an `Origin` header (`403`), enforces role-based Bearer auth (`owner`, `worker`, `pet`).
  - Exposes `/health`, `/tasks`, `/tasks/:id`, `/events`, `/subscriptions`, `/pause`, `/shutdown`, and task/consumer mutations.
  - **No `petEnabled` runtime policy exists today:** `authenticateRole()` grants `pet` role unconditionally whenever `BROKER_PET_TOKEN` is configured.
  - Missing observability endpoints explicitly noted in `/api/overview`: `GET /agentloop/health`, `GET /mcp/status`, `GET /diagnostics/summary`.
- **Supervisor & Autostart (`broker-supervisor.js`, `autostart-coordinator.js`, `bridge-probes.js`):**
  - Single approved Broker Supervisor manages `RUNNING_SUPERVISED`, `ATTACHED_EXTERNAL`, `STOPPED`, `STALE_LOCK_DETECTED`, `PORT_CONFLICT`, and `ERROR`.
  - Session-scoped in-memory `manualStopFlags = { broker, mcp, extension }` prevent auto-restart after Owner stops/pauses within the same server process.
  - Short-lived stdio probes verify `broker-mcp.js` (using `worker` DPAPI credential) and `host.js` (using `pet` DPAPI credential + `inspectEdgeNativeMessaging()`).
  - **Minor defect identified in `broker-supervisor.js` lines 39–40:** Recovery guidance currently says `manage-credential.js provision --role <owner|worker|pet>`, whereas the actual CLI in `implementation/extension-host/bin/manage-credential.js` expects positional arguments: `node implementation/extension-host/bin/manage-credential.js <owner|worker|pet> <provision|rotate>`.
- **Extension Host & Browser Extension (`implementation/extension-host/src/host.js`, `implementation/browser-extension/src/background.js`):**
  - `host.js` is strictly read-only (`health`, `tasks.list`, `tasks.get`, `events.list`) using the `pet` DPAPI credential.
  - Browser Extension connects via `chrome.runtime.connectNative('com.governance.broker_bridge')` and is browser-managed (`extensionConnected: null` / `UNKNOWN` from Governance).
- **Launcher (`GovernanceLauncher.cs`, `launch-owner-console.js`):**
  - Single-instance lock, Named Pipe `arm_launch_unlock`, Edge App Mode launch, and graceful `Quit Governance` (`exitOnQuit: true` terminates Owner Console backend & coordinator while leaving Broker running).

### 2.2 UX/UI Pain Points in the Current 7-Page Console
1. **Fragmented mental model:** Broker, MCP, Extension, and PET are scattered across 4 separate pages (`Dashboard`, `Connections`, `Operations`, `Credentials & Security`), forcing the Owner to jump tabs to understand or act on one integration.
2. **Missing PET operational management:** PET appears only as a credential row (`pet-token.dpapi.json`) and an Extension Bridge probe card (`Pause Monitoring` / `Probe`). There is no dedicated PET management surface and no real Enable/Disable control.
3. **Raw technical strings as primary UI:** Internal enum names (`RUNNING_SUPERVISED`, `VERIFIED_OK`, `PAUSED_IN_SESSION`, `REACHABLE_LISTENER`) appear as raw uppercase badges without human-friendly primary labels and clear explanations.
4. **Browser `window.confirm()` dialogs:** Destructive/consequential actions (`Stop Broker`, `Quit Governance`, `Pause Monitoring`) use native browser `confirm()` alerts instead of cohesive, accessible in-app confirmation modals with clear consequence descriptions.
5. **No keyboard command flow:** Switching views or triggering common checks requires hunting through sidebar tabs and page buttons.

---

## 3. Current Capability Matrix

| Component | Current state | Available actions | Missing actions | Safety constraints |
|---|---|---|---|---|
| **Governance Broker** | Supervised or external loopback HTTP server (`127.0.0.1:5761`) | `GET /api/broker/status`, `POST /api/broker/start`, `stop`, `restart`, `adopt`, `recover-stale-lock`, `POST /api/lifecycle/autostart` | Pause/resume task queue UI (`POST /pause` exists on Broker, not exposed in Console) | Single Supervisor ownership; verified PID/SID/cmd identity; explicit `confirm: true`; external stop requires `allowExternalStop: true` |
| **Owner Console / Launcher** | Loopback UI server (`127.0.0.1:5762`) + Win32 Launcher wrapper | Launcher one-click auth, manual Bootstrap fallback, Refresh, `POST /api/lifecycle/quit` | In-app `Ctrl+K` command palette, accessible confirmation modal | Session cookie (`HttpOnly`, `SameSite=Strict`), CSRF token, Origin/Host checks, `Quit` preserves running Broker |
| **PET & Edge Extension Bridge** | Read-only Native Messaging Host (`host.js`) + `pet` DPAPI token + Edge HKCU registration + MV3 Extension | `GET /api/extension/status`, `POST /api/extension/probe`, `POST /api/extension/stop` (pauses monitoring only), `GET /api/edge/native-messaging/status` | **Real PET Enable / Disable** enforced by Broker; dedicated PET operational view; live Extension attachment telemetry (`UNKNOWN`) | Cannot remotely enable/disable Edge Extension or modify HKCU registration; disabling PET must NOT revoke `pet-token.dpapi.json` |
| **MCP Bridge (`broker-mcp.js`)** | Short-lived stdio probe using `worker` DPAPI token | `GET /api/mcp/status`, `POST /api/mcp/probe`, `POST /api/mcp/stop` (pauses monitoring only) | Remote start/stop of Antigravity Desktop MCP client (unsupported) | Probe is strictly read-only (`tools/list`, `broker_task_state`); never claims Antigravity Desktop is connected |
| **Antigravity Desktop** | External desktop application | None (observational only: `UNKNOWN`) | Any remote lifecycle or connection check | No supported local Broker-to-Desktop control or status API |
| **DPAPI Credentials (`owner`, `worker`, `pet`)** | Windows CurrentUser DPAPI envelopes + restrictive NTFS ACLs | `GET /api/credentials/status` (read-only metadata + ACL check) | In-app provisioning/rotation (intentionally CLI-gated) | Never expose plaintext tokens or ciphertext in UI, DOM, logs, or API responses |
| **Task Monitor** | Read-only Broker task list & detail | `GET /api/tasks`, filter by state, inspect detail | Owner task approval/abort/cancel UI (not part of P2-4.6 scope) | Read-only BFF projection with secret redaction |
| **Event Timeline** | Read-only Broker v2 Event Foundation with cursor recovery | `GET /api/events`, filter/search, inspect event detail | Live streaming SSE/WebSocket (polling/refresh only) | Bounded `limit <= 200`, secret redaction |
| **Diagnostics** | On-demand Broker + Edge NM + probe inspection | `POST /api/diagnostics/run`, view 4-layer trace & Edge NM breakdown | Broker endpoints `/agentloop/health`, `/mcp/status`, `/diagnostics/summary` | Read-only; never mutates Registry, DPAPI store, or Broker state |

---

## 4. Proposed Information Architecture

Consolidate the 7 fragmented pages into **5 workflow-oriented views**, supported by persistent sidebar engine telemetry, a minimal topbar with `Ctrl+K` Command Palette, and an accessible confirmation modal.

```text
+-----------------------------------------------------------------------------+
| [Sidebar 232px]                  | [Topbar: View Title | Ctrl+K | Refresh]  |
|  Governance                      |------------------------------------------|
|  Owner Control                   | [Global Alert / Recovery Banner if any]  |
|                                  |                                          |
|  * Overview                      |  Active Workspace (max-width: 1180px)    |
|  * Services & Integrations       |                                          |
|  * Activity  (Tasks | Events)    |  - Concise summary / primary controls    |
|  * Security & Credentials        |  - Contextual drill-downs                |
|  * Diagnostics & Recovery        |  - Inline SVG icons + semantic badges    |
|                                  |                                          |
|  ------------------------------- |                                          |
|  Engine: Broker Running (31560)  |                                          |
|  [ Quit Governance ]             |                                          |
+-----------------------------------------------------------------------------+
```

1. **`Overview` (Home):**
   - **System Verdict Header:** Immediate plain-language answer to *"Is Governance running, is Broker healthy, and is any action needed?"* plus one-click `Run Auto-start` when degraded/stopped.
   - **Core Status Strip (4 concise rows):** Governance Broker, PET & Extension Bridge, MCP Bridge, Antigravity Desktop — each showing human-friendly status, 1-line fact, and direct navigation to `Services & Integrations` or `Diagnostics & Recovery`.
   - **Actionable Warnings:** Only shown when a real warning/blocker exists (missing credential, paused monitoring, PET disabled by Owner, Broker down, Edge NM issue), with a direct action button.
   - **Recent Activity Snapshot:** Compact 5-item summary of recent tasks/events with link to `Activity`.
2. **`Services & Integrations` (Operational Control Hub):**
   - **Governance Broker Panel:** State, PID, port, ownership (`Supervised` vs `External`), and `Start` / `Stop` / `Restart` / `Adopt` controls.
   - **PET & Extension Bridge Panel (Dedicated Management Experience):** Clearly separates (a) Owner Access Policy (`Enabled` / `Disabled`), (b) Native Messaging Registration (`Verified` / issue), (c) Short-lived Host Probe (`Ready` / `Disabled by Owner` / `Paused` / `Degraded` / `Error`), and (d) Live Edge Extension Attachment (`Unknown — browser-managed`), with `Enable PET` / `Disable PET`, `Run Host Probe`, and `Pause/Resume Monitoring`.
   - **MCP Bridge & Antigravity Desktop Panel:** Local `broker-mcp.js` readiness probe (`Ready` / `Paused` / `Error`) + `Run MCP Probe` / `Pause/Resume Monitoring`, alongside honest `Unknown` status for externally managed Antigravity Desktop.
   - **Webhook Subscriptions Panel:** Active webhook consumers if registered.
3. **`Activity` (Unified Tasks & Events):**
   - Segmented tab bar switching cleanly between **Tasks** (state filter + compact list + slide/split detail inspector) and **Events** (search + outcome filter + cursor recovery indicator + expandable event metadata).
4. **`Security & Credentials`:**
   - Dedicated cards for `Owner`, `Worker`, and `PET` DPAPI credentials (status, Key ID, created timestamp, NTFS ACL health, exact recovery CLI command when unhealthy) plus session security boundary summary (`127.0.0.1` loopback, `HttpOnly` cookie, CSRF, DPAPI CurrentUser).
5. **`Diagnostics & Recovery`:**
   - `Run Full Diagnostics` button, 4-layer Broker connectivity trace, Edge Native Messaging detailed inspector, MCP/Host probe telemetry & timestamps, Supervisor recovery actions (`Recover Stale Lock`, `Force Stop` after timeout), and documented missing Broker interfaces.

---

## 5. Visual Design System ("Precision Instrument")

- **Palette (Dark-First Default + Accessible Light Mode Option):**
  - `--bg-canvas`: `#0B0F17` (main workspace backdrop)
  - `--bg-sidebar`: `#111827` (persistent navigation rail)
  - `--bg-surface`: `#161E2E` (cards, panels, tables)
  - `--bg-elevated`: `#1E293B` (hover, nested rows, modals, command palette)
  - `--border-hairline`: `#243045` (1px structural borders, no heavy drop shadows)
  - `--text-primary`: `#F1F5F9` (contrast > 13:1 on `--bg-surface`)
  - `--text-secondary`: `#94A3B8` (contrast > 5.5:1 on `--bg-surface`)
  - `--accent`: `#3B82F6` (primary interactive focus & active nav)
  - **Semantic State Tokens:**
    - Healthy (`--ok`): `#10B981` text / `rgba(16, 185, 129, 0.14)` fill
    - Warning / Paused (`--warn`): `#F59E0B` text / `rgba(245, 158, 11, 0.14)` fill
    - Error / Disabled / Destructive (`--err`): `#EF4444` text / `rgba(239, 68, 68, 0.14)` fill
    - Unknown / External (`--unk`): `#94A3B8` text / `rgba(148, 163, 184, 0.12)` fill
- **Typography (Zero-Network Local Stack, CSP-Safe):**
  - Sans: `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif` (14px base, 1.5 line-height; 18px view headings; 15px card titles).
  - Mono: `"Cascadia Code", "Cascadia Mono", Consolas, monospace` with `font-variant-numeric: tabular-nums` for PIDs, ports, timestamps, latencies, and sequence numbers.
- **Iconography & Controls:**
  - Inline 16px/20px SVG icons (`stroke="currentColor"`, `aria-hidden="true"`) — zero emojis.
  - Clear focus-visible rings (`2px solid #60A5FA`, `outline-offset: 2px`), `prefers-reduced-motion` support, responsive collapse below `960px` and `680px`.

---

## 6. Main Workflows & Interaction Specifications

1. **Startup & Auto-start All:** Launcher arms Named Pipe → Edge App Mode opens → `app.js` calls `POST /api/auth/launcher-exchange` → fetches Overview/Components → if Broker is stopped and `manualStopFlags.broker` is false, Auto-start brings up Broker and runs MCP + Extension probes → Overview settles to `System Ready`.
2. **Broker Lifecycle:** From `Services & Integrations`, clicking `Stop Broker` opens an in-app modal explaining that Broker stops for all clients (`owner`, `worker`, `pet`) and sets the session manual-stop flag until manually started. Confirming sends `POST /api/broker/stop` with `{ confirm: true }`. If external, modal offers explicit external-stop confirmation; if graceful shutdown times out, recovery prompt offers verified-PID fallback (`forceAfterTimeout: true`).
3. **PET Operational Management:** Clicking `Disable PET` opens a confirmation modal explaining that Broker will immediately reject `pet` role requests (`403 PET_DISABLED`) while keeping `pet-token.dpapi.json` and Edge registration intact. Confirming updates Broker policy and re-runs the Extension Host probe so UI reflects `Disabled by Owner`.
4. **Diagnostics & Recovery:** Missing credentials display exact CLI command (`node implementation\extension-host\bin\manage-credential.js <role> provision`); stale Broker locks or port conflicts expose safe `Recover Stale Lock` / `Adopt External Broker` actions.
5. **Command Palette (`Ctrl+K`):** Keyboard-navigable overlay filtering views (`Go to Overview`, `Go to Services`, ...) and safe actions (`Refresh All`, `Run Auto-start`, `Probe MCP`, `Probe Extension Host`, `Run Diagnostics`, `Quit Governance`).
6. **Quit Governance:** Sidebar footer `Quit Governance` opens confirmation modal clarifying that Owner Console shuts down while a running Broker stays alive independently → `POST /api/lifecycle/quit` (`{ confirm: true }`) → displays clean exited screen.

---

## 7. PET Operational Management Design & Required Backend Contract

### 7.1 Four Orthogonal Concepts (Never Conflated in UI)
1. **Credential Provisioning (`pet-token.dpapi.json`):** Whether the DPAPI CurrentUser secret exists and its NTFS ACL is healthy.
2. **Operational Access Policy (`petEnabled`):** Whether Governance Broker allows `pet` role requests at runtime (`Enabled` vs `Disabled by Owner`).
3. **Edge Native Messaging Registration (`HKCU`):** Whether Edge's registry key, manifest JSON, launcher `.cmd`, and Extension ID are consistent (`VERIFIED_OK`).
4. **Monitoring & Live Attachment:** Whether Governance's short-lived `host.js` probe is active/paused vs. Edge Extension's live browser-managed connection (`UNKNOWN`).

### 7.2 Missing Backend Capability & Proposed Contract (Requires Owner Approval)

Because Broker (`broker.js`) currently authenticates `pet` unconditionally whenever `BROKER_PET_TOKEN` is set, **a real PET Enable/Disable control requires a Broker-enforced authorization policy**. Two options are presented for Owner decision:

#### Option A — Recommended: Broker-Enforced PET Access Policy (Material Architecture/Auth Addition)
1. **Broker (`implementation/broker/src/store.js` & `broker.js`):**
   - Persist `petEnabled` (boolean, default `true`) and `petPolicyUpdatedAt` in Broker state (`tasks.json` metadata or dedicated policy record within `stateDir`).
   - Enforce in `handleRequest()` after `authenticateRole(req)`: if `role === 'pet'` and `store.isPetEnabled() === false`, reject every `pet` request (`GET /health`, `/tasks`, `/tasks/:id`, `/events`, `POST /consumers/pet/*`) with `403` `{ error: 'PET access is disabled by Owner policy.', code: 'PET_DISABLED' }`.
   - Expose Owner-only endpoints:
     - `GET /policy/pet` (`requireRoles('owner')`) → `{ ok: true, petEnabled, updatedAt }`.
     - `POST /policy/pet` (`requireRoles('owner')`, body `{ enabled: boolean }`) → updates persisted `petEnabled`, writes Broker log (`pet_policy_changed`), emits audit event, and returns `{ ok: true, petEnabled, updatedAt }`.
   - **Preserves:** `pet-token.dpapi.json` is never deleted/rotated; `owner` and `worker` roles and Edge registration are unaffected; reversible at any time via `POST /policy/pet { enabled: true }`.
2. **Owner Console (`broker-client.js`, `bridge-probes.js`, `autostart-coordinator.js`, `server.js`):**
   - Add `getPetPolicy()` and `setPetPolicy(enabled)` to `broker-client.js`.
   - Add authenticated CSRF-protected routes in `server.js`: `GET /api/pet/status`, `POST /api/pet/enable`, `POST /api/pet/disable` (requiring `{ confirm: true }`).
   - Update `probeExtensionBridge()` and `autostart-coordinator.js`: when Host probe fails with `code === 'PET_DISABLED'`, classify Extension Bridge state cleanly as `DISABLED_BY_OWNER` (distinct from `DEGRADED` or `ERROR`), and surface `petEnabled` in `formatExtensionComponent()`.
3. **Extension Host (`host.js`):** Already surfaces `BrokerClientError.code` (`PET_DISABLED`) and `statusCode` (`403`) cleanly without exposing tokens; verify pass-through in tests.

#### Option B — Alternative: UI-Only Redesign Without Broker Changes
- Keep Broker unchanged; display PET Credential (`PROVISIONED`), Edge Native Messaging (`VERIFIED_OK`), Host Probe (`READY`/`PAUSED`/`DEGRADED`), and Extension Attachment (`UNKNOWN`), and clearly state that runtime PET Enable/Disable is unsupported without a Broker policy endpoint. Never simulate a fake toggle.

---

## 8. Complete API / Lifecycle Action Matrix

| Action | Preconditions | Backend API / Lifecycle Method | Expected State Transition | Success Feedback | Failure Feedback | Confirmation Required | Reversible |
|---|---|---|---|---|---|---|---|
| **Run Auto-start** | Authenticated Owner session | `POST /api/lifecycle/autostart` (`{}`) | Broker `STOPPED`→`RUNNING_SUPERVISED` (respecting `manualStopFlags`); probes run | Banner/toast + updated component statuses | Inline error banner + specific component diagnostic | No | Yes |
| **Start Broker** | Broker `STOPPED`; Owner/Worker DPAPI valid | `POST /api/broker/start` (`{ confirm: true }`) | `STOPPED`→`RUNNING_SUPERVISED`; clears `manualStopFlags.broker` | Toast + Broker card `Running (Supervised)` | Diagnostic error + recovery guidance | Yes (in-app modal) | Yes (`Stop Broker`) |
| **Stop Broker** | Broker `RUNNING_SUPERVISED` (or `ATTACHED_EXTERNAL` with explicit opt-in) | `POST /api/broker/stop` (`{ confirm: true, allowExternalStop?, forceAfterTimeout? }`) | `RUNNING_SUPERVISED`→`STOPPED`; sets `manualStopFlags.broker = true` | Toast + Broker `Stopped`; `Paused in session` note | Timeout/identity error + optional verified fallback prompt | Yes (in-app modal) | Yes (`Start Broker`) |
| **Restart Broker** | Broker `RUNNING_SUPERVISED` | `POST /api/broker/restart` (`{ confirm: true }`) | Stops and restarts supervised Broker; clears `manualStopFlags.broker` | Toast + new PID + `Running (Supervised)` | Error banner + Supervisor `lastError` | Yes (in-app modal) | Yes |
| **Adopt External Broker** | Broker `ATTACHED_EXTERNAL` | `POST /api/broker/adopt` (`{}`) | Verifies external Broker health/identity without taking process ownership | Status remains `External (Verified)` | Identity/health error + diagnostic | No | N/A |
| **Recover Stale Lock** | `STALE_LOCK_DETECTED` | `POST /api/broker/recover-stale-lock` (`{ confirm: true }`) | Verifies lock PID `NOT_FOUND`, removes `.broker.lock` → `STOPPED` | Toast + Broker `Stopped` (ready to start) | Error if PID is live or inspection fails | Yes (in-app modal) | N/A |
| **Enable PET** *(Option A)* | Authenticated; Broker healthy | `POST /api/pet/enable` (`{ confirm: true }`) | Broker `petEnabled`→`true`; re-probes Host → `READY` | Toast + PET `Enabled` | Error banner if Broker unreachable/rejected | Yes (in-app modal) | Yes (`Disable PET`) |
| **Disable PET** *(Option A)* | Authenticated; Broker healthy | `POST /api/pet/disable` (`{ confirm: true }`) | Broker `petEnabled`→`false`; Host probe → `DISABLED_BY_OWNER` | Toast + PET `Disabled by Owner` | Error banner if Broker unreachable/rejected | Yes (in-app modal) | Yes (`Enable PET`) |
| **Probe Extension Host** | Authenticated; Edge NM `VERIFIED_OK`; Broker healthy; PET DPAPI valid | `POST /api/extension/probe` (`{}`) | Clears `manualStopFlags.extension`; runs `host.js` health → `READY` / `DISABLED_BY_OWNER` / `ERROR` | Updated probe timestamp + `Ready` | Specific error (`HOST_HEALTH_FAILED`, `BROKER_UNAVAILABLE`, etc.) | No | Yes |
| **Pause Extension Monitoring** | Monitoring active | `POST /api/extension/stop` (`{ confirm: true }`) | Sets `manualStopFlags.extension = true`; state → `STOPPED` (Host/Extension untouched) | Toast + `Monitoring Paused` | Inline error | Yes (in-app modal) | Yes (`Probe Extension Host`) |
| **Probe MCP Bridge** | Authenticated; Broker healthy; Worker DPAPI valid | `POST /api/mcp/probe` (`{}`) | Clears `manualStopFlags.mcp`; runs `broker-mcp.js` probe → `READY` | Updated probe timestamp + `toolCount` | Specific error (`MCP_PROBE_TIMEOUT`, etc.) | No | Yes |
| **Pause MCP Monitoring** | Monitoring active | `POST /api/mcp/stop` (`{ confirm: true }`) | Sets `manualStopFlags.mcp = true`; state → `STOPPED` (Antigravity untouched) | Toast + `Monitoring Paused` | Inline error | Yes (in-app modal) | Yes (`Probe MCP Bridge`) |
| **Run Diagnostics** | Authenticated Owner session | `POST /api/diagnostics/run` (`{}`) | Executes read-only Broker + Edge NM checks | Updated Diagnostics cards | Error banner | No | N/A |
| **Quit Governance** | Authenticated Owner session | `POST /api/lifecycle/quit` (`{ confirm: true }`) | Revokes session, closes Owner Console & coordinator; Broker remains running | Exited screen (`You may close this window`) | Inline error banner | Yes (in-app modal) | Relaunch shortcut |

---

## 9. Phased Implementation Plan & Acceptance Criteria

1. **Phase A — Prerequisites & Owner Decision Gates (Current Gate):**
   - Confirm Independent Architect PASS on `GOV-P2-4.5-C2` (`526a0d067cfa43f88e6357c347b61a4127570324`).
   - Owner approves **Option A** (Broker-enforced PET Enable/Disable policy) vs. **Option B** (UI-only), and approves the 5-section IA + Precision Instrument design system.
2. **Phase B — Backend Changes (if Option A approved):**
   - Implement `petEnabled` persistence + `GET /policy/pet` + `POST /policy/pet` + `403 PET_DISABLED` enforcement in `store.js` and `broker.js`.
   - Implement `getPetPolicy`/`setPetPolicy`, `/api/pet/status`, `/api/pet/enable`, `/api/pet/disable`, and `DISABLED_BY_OWNER` mapping in Owner Console (`broker-client.js`, `bridge-probes.js`, `autostart-coordinator.js`, `server.js`).
   - Fix the CLI syntax typo in `broker-supervisor.js` lines 39–40 recovery guidance (`manage-credential.js <owner|worker|pet> <provision|rotate>`).
3. **Phase C — Frontend Redesign:**
   - Rebuild `implementation/owner-console/public/index.html`, `styles.css`, and `app.js` with the 5-section IA, Precision Instrument design system, inline SVG icons, accessible confirmation modal, `Ctrl+K` Command Palette, and dedicated PET operational management panel.
4. **Phase D — Verification & Deployment:**
   - Update and expand automated tests (`dashboard.test.js`, `owner-console.test.js`, `probes.test.js`, `autostart.test.js`, `lifecycle.test.js`, `launcher.test.js`, Broker & Extension Host suites).
   - Run `install-governance.ps1`, verify installed SHA256 parity and preservation of all DPAPI credentials and Edge Native Messaging registration, and hand off to Owner for final Windows GUI acceptance.

**Acceptance Criteria:**
- Every visible control maps to a real, verified backend action with accurate preconditions, confirmation gates, and reversible state feedback.
- PET Enable/Disable works end-to-end without revoking `pet-token.dpapi.json` or misrepresenting monitoring pause or browser extension attachment.
- Zero plaintext tokens/secrets in DOM, logs, or API responses; all security boundaries (CSP, CSRF, Origin, HttpOnly session, Broker-Central auth) remain intact.

---

## 10. Implementation, Verification & Deployment Evidence (`GOV-P2-4.6`)

### 10.1 Implementation Summary & PET Authorization Audit
- **Broker-Enforced Persisted PET Policy (Option A):**
  - [store.js](file:///C:/PROJECT/Governance/implementation/broker/src/store.js): Added atomic `policy.json` persistence (`persistPolicy()`, `loadPolicy()`, `.policy.*.tmp` cleanup, fail-closed validation on corrupt `policy.json`, rollback-safe persistence where `policyState` is only updated after `persistPolicy()` succeeds, and `setPetPolicy()`/`getPetPolicy()`/`isPetEnabled()`).
  - [broker.js](file:///C:/PROJECT/Governance/implementation/broker/src/broker.js): Enforced `if (role === 'pet' && !store.isPetEnabled())` immediately after `authenticateRole(req)` so **every** PET authorization path (`GET /health`, `/tasks`, `/tasks/:id`, `/events`, `POST /consumers/pet/ack`, `POST /consumers/pet/resync`, and all other routes) returns `403 { error: 'PET access is disabled by Owner policy.', code: 'PET_DISABLED' }`. Added Owner-only `GET /policy/pet` and `POST /policy/pet` (`{ enabled: boolean }`). Invalid/missing tokens continue returning `401`, and `owner`/`worker` roles remain unaffected.
  - [broker-client.js (extension-host)](file:///C:/PROJECT/Governance/implementation/extension-host/src/broker-client.js): Preserved `code: 'PET_DISABLED'` on `403` responses so `host.js` propagates `PET_DISABLED` cleanly without altering DPAPI credentials.
- **Owner Console Backend & Supervisor:**
  - [broker-client.js (owner-console)](file:///C:/PROJECT/Governance/implementation/owner-console/src/broker-client.js): Added `getPetPolicy()` and `setPetPolicy(enabled)`.
  - [bridge-probes.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/bridge-probes.js): Mapped `PET_DISABLED` from `host.js` health probe to `state: 'DISABLED_BY_OWNER'`, `code: 'PET_DISABLED'`.
  - [autostart-coordinator.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/autostart-coordinator.js): Added serialized `setPetEnabled()`, authoritative `refreshPetPolicy()`, and `petEnabled`/`petPolicyUpdatedAt`/`petPolicyAuthoritative` fields on `formatExtensionComponent()`.
  - [server.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/server.js): Added authenticated, CSRF-protected `GET /api/pet/status`, `POST /api/pet/enable`, and `POST /api/pet/disable` (requiring `{ confirm: true }`).
  - [broker-supervisor.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/broker-supervisor.js): Corrected recovery CLI syntax (`node implementation/extension-host/bin/manage-credential.js <owner|worker|pet> provision` / `rotate`).
- **Owner Console UX/UI Redesign:**
  - [index.html](file:///C:/PROJECT/Governance/implementation/owner-console/public/index.html), [styles.css](file:///C:/PROJECT/Governance/implementation/owner-console/public/styles.css), [app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js): Implemented the 5-section IA (`Overview`, `Services & Integrations`, `Activity`, `Security & Credentials`, `Diagnostics & Recovery`), Dark-First Precision Instrument design system (with Light Mode toggle), persistent sidebar Engine Health pill + `Quit Governance`, `Ctrl+K` Command Palette, accessible in-app Confirmation Modal (replacing `window.confirm`), dedicated PET Management card (`#pet-management-card`), honest `UNKNOWN` external attachment states, and `401` session recovery via `POST /api/auth/launcher-exchange`.

### 10.2 Modified & Created Files
- `implementation/broker/src/store.js`
- `implementation/broker/src/broker.js`
- `implementation/extension-host/src/broker-client.js`
- `implementation/owner-console/src/broker-client.js`
- `implementation/owner-console/src/bridge-probes.js`
- `implementation/owner-console/src/autostart-coordinator.js`
- `implementation/owner-console/src/server.js`
- `implementation/owner-console/src/broker-supervisor.js`
- `implementation/owner-console/public/index.html`
- `implementation/owner-console/public/styles.css`
- `implementation/owner-console/public/app.js`
- `implementation/broker/test/pet-policy.test.js` (created)
- `implementation/extension-host/test/host.test.js`
- `implementation/owner-console/test/probes.test.js`
- `implementation/owner-console/test/dashboard.test.js`
- `reports/agentloop/GOV-P2-4.6-UX-RESEARCH-AND-DESIGN.md`

### 10.3 Sequential Automated Test Results (Windows)
- `node --test implementation\broker\test\pet-policy.test.js`: **2/2 pass** (exit `0`)
- `node --test implementation\broker\test\phase1.test.js`: **31/31 checks pass** (exit `0`)
- `node --test implementation\broker\test\ef51.test.js`: **7/7 pass** (exit `0`)
- `node --test implementation\extension-host\test\host.test.js`: **20/20 pass** (exit `0`)
- `node --test implementation\browser-extension\test\extension.test.js`: **10/10 pass** (exit `0`)
- `node --test implementation\owner-console\test\dashboard.test.js`: **5/5 pass** (exit `0`)
- `node --test implementation\owner-console\test\probes.test.js`: **11/11 pass** (exit `0`)
- `node --test implementation\owner-console\test\autostart.test.js`: **3/3 pass** (exit `0`)
- `node --test implementation\owner-console\test\lifecycle.test.js`: **5/5 pass** (exit `0`)
- `node --test implementation\owner-console\test\owner-console.test.js`: **7/7 pass** (exit `0`)
- `node --test implementation\owner-console\test\launcher.test.js`: **11/11 pass** (exit `0`)

### 10.4 Official Build, Install & Production Safety Verification
- **Installer:** `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\implementation\owner-console\packaging\install-governance.ps1` (exit `0`), installed to `C:\Users\nguye\AppData\Local\Governance\App` (`GovernanceLauncher.exe` up to date, `LAUNCHER_REBUILD_NEEDED=False`).
- **Installed Artifact SHA256 Parity (10/10 Match = `True`):**
  - `index.html`: `3E0B9E1310DA537ACC4C8335F23B3002AC09711C0938334E69D45DAE3D49EE59`
  - `styles.css`: `C64AB1379A86F185D6206D5D1A016EDCD57C022E6A4E1B9DC33E0136228977DF`
  - `app.js`: `3FC031B035069FDD89B23E358AD6538AC23805B00EF0C31139BB467C7EA1A2E8`
  - `server.js`: `3689C3929112FEFFED59A57C70E65BE5D2802AB718D34D049329668CC9F47F28`
  - `autostart-coordinator.js`: `6C8935F2A5F85022F3B3BD052870FFE03B34128F80AEEC7612610CC32DF5E2A8`
  - `bridge-probes.js`: `DA1847540A3A00B8EB779EC878E4C444D984874144C62F62C91F3D520B3636BE`
  - `broker.js`: `1F6E1604167E2DB09BFEE0BD9311EF77BFAF805AA5E302370A7B826EDD99E673`
  - `store.js`: `64CA629358E97BCD7D958F0493AA2E2B5243E6CF529CD4862D647EDCBA589AE3`
  - `extension-host/src/broker-client.js`: `9F905BF9C49FF83D8005847FFE3671C382BA2194EC330913518C357018BE219E`
  - `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
- **Shortcuts Verified:** Desktop (`C:\Users\nguye\OneDrive\Desktop\Governance.lnk`) and Start Menu (`C:\Users\nguye\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Governance\Governance.lnk`) both target `C:\Users\nguye\AppData\Local\Governance\App\GovernanceLauncher.exe`.
- **Production Safety Preserved:**
  - `owner-token.dpapi.json` (`558` bytes, SHA256 `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`) untouched.
  - `worker-token.dpapi.json` (`559` bytes, SHA256 `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`) untouched.
  - `pet-token.dpapi.json` (`556` bytes, SHA256 `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`) untouched.
  - Edge Native Messaging HKCU registration (`C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json`) untouched.

### 10.5 Remaining Limitations & Owner Manual Acceptance Checklist
- **Visual & Desktop Shortcut Acceptance:** UI tests validate DOM structure, interactions, modals, `Ctrl+K`, and API calls inside a Node `vm` harness. Final visual rendering and desktop persistence must be verified by the Owner launching `Governance.lnk` from the Windows Desktop:
  1. Launch `Governance` from Desktop shortcut → confirms one-click unlock and Overview shows `READY` (Broker `RUNNING_SUPERVISED`, MCP `READY`, Extension Host `READY`, Antigravity Desktop `UNKNOWN`).
  2. Open `Services & Integrations` → test `Disable PET` (confirm modal, state becomes `DISABLED_BY_OWNER`, `pet-token.dpapi.json` intact), then `Enable PET` (returns to `READY`).
  3. Press `Ctrl+K` → test Command Palette navigation and Light/Dark theme toggle.
  4. Verify `Activity` (`Tasks` / `Events` tabs), `Security & Credentials`, `Diagnostics & Recovery`, and `Quit Governance`.
