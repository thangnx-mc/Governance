# TASK-EF-1.1 — Remove Legacy Authentication Downgrade

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Local Implementation Workspace:** `C:\PROJECT\broker-test` (kept local; not pushed to Governance)
- **Governance Baseline:** `ae36eb146a972680be0c7916ebcf972b8a55e581` (`TASK-EF-1`)

---

## 1. Exact Files Changed (Local `C:\PROJECT\broker-test`)

- `C:\PROJECT\broker-test\src\broker.js`
  - Removed the legacy single-token fallback (`isRoleAllowed`) and removed automatic ephemeral token generation when `BROKER_API_TOKEN` / `BROKER_OWNER_TOKEN` are missing.
  - `startBroker()` now **fails closed at startup** unless both `BROKER_API_TOKEN` (`options.token`) and `BROKER_OWNER_TOKEN` (`options.ownerToken`) are explicitly configured and non-empty.
  - `BROKER_PET_TOKEN` (`options.petToken`) remains optional until Pet integration, but if configured it must be non-empty, distinct from both `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN`, and strictly read-only.
  - `requireRoles(...allowedRoles)` enforces strict role membership (`allowedRoles.includes(role)`): Owner retains Owner + permitted Worker operations, Worker retains Phase 1 execution + read operations only (`403` on all Owner-only routes), and Pet retains read-only operations only (`403` on all mutating routes).
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Updated `P1-01`–`P1-13` to supply explicit distinct `token` (Worker) and `ownerToken` (Owner) credentials to `startBroker()`.
  - Extended `EF-1` to assert fail-closed startup rejection when Owner token is missing, Worker token is missing, either token is whitespace-only, `petToken` is empty when provided, or any two configured tokens are identical.

---

## 2. Regression & MCP Verification Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`: All **PASS** (including `P1-04` confirming `broker-mcp.js` `initialize`, exact 6-tool `tools/list` schemas, and `broker_task_state` call unchanged).
- `EF-1`: **PASS** (`Owner/Worker/Pet RBAC 403 boundaries, 401 invalid, 400 malformed URI & non-object JSON, zero token exposure`, plus fail-closed startup checks).

---

## 3. Boundary Compliance

- No EF-2, EF-3, or EF-4 changes were implemented (`store.js` and `tasks.json` unchanged).
- No dependencies installed; no existing runtime state modified; no MCP registration, AgentLoop, Governance Pet, Obsidian, tunnel, firewall, or port changes.
