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
