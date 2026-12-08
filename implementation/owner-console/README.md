# Governance Owner Console (`OWNER-CONSOLE-1.0` — Local Observability MVP)

Zero-dependency local-first Node.js HTTP server + read-only UI bound to `127.0.0.1:5762`, inspecting Governance Broker (`127.0.0.1:5761`) through supported read-only REST endpoints without sending `Origin` headers or exposing `BROKER_OWNER_TOKEN` to browser JavaScript.

## Run

```powershell
# Ensure Broker is running on 127.0.0.1:5761, then start Owner Console:
$env:BROKER_OWNER_TOKEN = "<owner-token>"
Push-Location C:\PROJECT\Governance\implementation\owner-console
node src\server.js
# Open http://127.0.0.1:5762 in a local browser
```

Environment variables:
- `OWNER_CONSOLE_PORT` (optional, default `5762`)
- `BROKER_PORT` (optional, default `5761`)
- `BROKER_OWNER_TOKEN` (required for authenticated Broker read-only endpoints `/health`, `/tasks`, `/events`, `/subscriptions`)

## Run (Approved Launcher Flow)

```powershell
Set-Location C:\PROJECT\Governance\implementation\owner-console
node bin\launch-owner-console.js
# Starts server.js, reads single-use bootstrap code via CurrentUser-ACL Named Pipe,
# opens Edge App Mode with clean URL, and displays the code in a native Windows dialog.
```

## Authentication & CSRF (`GOV-P2-3.1` / `GOV-P2-3.1-C1`)

- All `/api/*` endpoints require a valid `gov_session` `HttpOnly; SameSite=Strict; Path=/` cookie, except `POST /api/auth/bootstrap` (sole unauthenticated session-establishment exception).
- On startup, the server creates a Windows Named Pipe (`\\.\pipe\governance-console-bootstrap-<pid>-<hex>`) with protected `PipeSecurity` DACL restricted strictly to `CurrentUser` and `NT AUTHORITY\SYSTEM` (`S-1-5-18`) `FullControl` (zero `Everyone`/`WD` or `ANONYMOUS` access). Note: same-user malicious processes remain outside the `CurrentUser` pipe ACL boundary.
- Pipe issuance is deterministic and bounded: repeated or concurrent pipe connections while an active unexpired code exists receive `BOOTSTRAP_ALREADY_ACTIVE` without invalidating the active code.
- `POST /api/auth/bootstrap` enforces exact `application/json` (optional `charset=utf-8`) `Content-Type`, exact allowed `Origin`, constant-time digest comparison (`crypto.timingSafeEqual`), replay rejection, and sliding-window rate limiting (`429`).
- All mutating `/api/*` requests (`POST /api/auth/logout`, `POST /api/diagnostics/run`) require both an exact allowed `Origin` and `X-Governance-CSRF` matching the active session.

## Test

```powershell
Push-Location C:\PROJECT\Governance\implementation\owner-console
node --test test\owner-console.test.js
```

## Architecture & Missing Broker Contracts

- **Broker-Central Boundary:** Console communicates only with Broker (`GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`, `GET /subscriptions`). It never connects directly to Antigravity Desktop, AgentLoop, or MCP servers.
- **Missing Broker Interfaces (Displayed as `UNKNOWN` in UI, Never Faked):**
  - `GET /agentloop/health` (AgentLoop daemon availability via Broker)
  - `GET /mcp/status` (Broker stdio MCP handshake/client status)
  - `GET /diagnostics/summary` (Broker-owned aggregate diagnostics)
