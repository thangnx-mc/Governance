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

## Authentication & CSRF (`GOV-P2-3.1`)

- All `/api/*` endpoints require a valid `gov_session` `HttpOnly; SameSite=Strict; Path=/` cookie, except `POST /api/auth/bootstrap` (sole unauthenticated session-establishment exception).
- On startup, the server listens on a local Named Pipe (`\\.\pipe\governance-console-bootstrap-<pid>` on Windows) that issues a single-use, `60s`-TTL, `3`-attempt-limited bootstrap code without exposing secrets in URLs, CLI arguments, or logs.
- `POST /api/auth/bootstrap` enforces `application/json` body, exact allowed `Origin`, constant-time digest comparison (`crypto.timingSafeEqual`), replay rejection, and sliding-window rate limiting (`429`).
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
