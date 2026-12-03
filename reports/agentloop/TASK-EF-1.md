# TASK-EF-1 — Role-Scoped Authentication & Input Hardening

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Local Implementation Workspace:** `C:\PROJECT\broker-test` (kept local; not pushed to Governance)
- **Governance Baseline:** `1460ea6b2e28afa80ce09cd721c585d5e5773302` (`TASK-08.23`)

---

## 1. Exact Files Changed (Local `C:\PROJECT\broker-test`)

- `C:\PROJECT\broker-test\src\broker.js`
  - Added role-scoped Bearer authentication (`BROKER_OWNER_TOKEN` -> `owner`, `BROKER_API_TOKEN` -> `worker`, `BROKER_PET_TOKEN` -> `pet`) with startup distinct-token validation (`timingSafeEqual`) and route-level `requireRoles(...)` enforcement (`403 Forbidden for role.`).
  - Preserved legacy Phase 1 single-token compatibility when `BROKER_OWNER_TOKEN` / `options.ownerToken` is unset (while `pet` remains strictly read-only whenever `BROKER_PET_TOKEN` is configured).
  - Added `decodePathParam(raw)` returning HTTP `400` (`Invalid URI encoding.`) on malformed percent-encoding instead of `500`.
  - Added non-object JSON body rejection (`null`, primitives, arrays) in `readBody(req)` returning HTTP `400` (`Request body must be a JSON object.`).
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Added `EF-1` regression test covering duplicate-token startup rejection, missing/invalid tokens (`401`), Owner/Worker/Pet route permission boundaries (`403`), malformed URI encoding (`400`), non-object JSON bodies (`400`), and zero token exposure on disk.

---

## 2. Route-Level Permission Matrix

| Route | Owner (`BROKER_OWNER_TOKEN`) | Worker (`BROKER_API_TOKEN`) | Pet (`BROKER_PET_TOKEN`) |
| :--- | :---: | :---: | :---: |
| `GET /health` | `200` | `200` | `200` |
| `GET /tasks` | `200` | `200` | `200` |
| `GET /tasks/:id` | `200` | `200` | `200` |
| `GET /tasks/next` | `200` | `200` | **`403`** |
| `POST /tasks/:id/heartbeat` | `200` | `200` | **`403`** |
| `POST /tasks/:id/result` | `200` | `200` | **`403`** |
| `POST /tasks/:id/cancel-ack` | `200` | `200` | **`403`** |
| `POST /tasks/:id/cancel-confirm` | `200/409` | `200/409` | **`403`** |
| `POST /tasks` | `201` | **`403`** | **`403`** |
| `POST /pause` | `200` | **`403`** | **`403`** |
| `POST /tasks/:id/approve` | `200` | **`403`** | **`403`** |
| `POST /tasks/:id/abort` | `200` | **`403`** | **`403`** |
| `POST /tasks/:id/cancel` | `200` | **`403`** | **`403`** |

*Note: When `BROKER_OWNER_TOKEN` / `options.ownerToken` is unset (Phase 1 single-token mode), `worker` retains Phase 1 route access for backward compatibility while `pet` remains strictly read-only.*

---

## 3. Regression & MCP Verification Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`: All **PASS** (including `P1-04` confirming `broker-mcp.js` `initialize`, exact 6-tool `tools/list` schemas, and `broker_task_state` call unchanged).
- `EF-1`: **PASS** (`Owner/Worker/Pet RBAC 403 boundaries, 401 invalid, 400 malformed URI & non-object JSON, zero token exposure`).

---

## 4. Boundary Compliance

- No EF-2, EF-3, or EF-4 storage/schema changes were implemented (`tasks.json` unchanged).
- No dependencies installed; no existing runtime state modified; no MCP registration, AgentLoop, Governance Pet, Obsidian, tunnel, firewall, or port changes.
