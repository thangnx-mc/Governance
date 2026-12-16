# TASK 06 — Third-party API & Network Security Audit

## 1. Executive Summary

A complete read-only audit of all 53 files in upstream `aiedwardyi/AgentLoop` (`main` branch, `package.json` `1.2.0`) found **no telemetry, analytics, update checks, hidden webhooks, or unexplained external network connections** in the AgentLoop runtime.

- **Zero third-party npm dependencies:** `package.json` declares no `dependencies`, no `devDependencies`, no lockfile, and no install/post-install lifecycle scripts. All runtime modules (`bridge.js`, `src/*.js`) import only Node.js built-in modules (`node:http`, `node:crypto`, `node:fs`, `node:path`, `node:child_process`).
- **Runtime network activity is strictly loopback-only (`127.0.0.1`):** `src/daemon.js` (`5757`), `bridge.js` (`5758`), `src/tools.js` (`127.0.0.1:5757`), `public/index.html` (relative `/api/*`), and `probeQuickTunnelPort()` (`127.0.0.1:20241–20245/quicktunnel`) all target loopback only.
- **External data transmission occurs only when optional external tools are used:** (1) `codex` or `claude` CLIs (if installed and a task/loop is executed) transmit prompts and workspace context to OpenAI/Anthropic; (2) user-launched `cloudflared` (if manually started) tunnels `127.0.0.1:5758` to a remote chat client. Neither is installed or invoked automatically in read-only status mode.

No source code, configuration, or dependencies were modified, and no software or service was executed.

---

## 2. External Network Inventory

### A. Runtime Network Calls (AgentLoop Process & Dashboard)
| Component | File & Line(s) | Target / Endpoint | Purpose | Trigger / Optionality |
| :--- | :--- | :--- | :--- | :--- |
| **Daemon HTTP Server** | `src/daemon.js:2835` | `127.0.0.1:5757` (server) | Local dashboard & daemon API | Mandatory when `daemon.js` runs |
| **MCP HTTP Bridge** | `bridge.js:305` | `127.0.0.1:5758` (server) | Local HTTP MCP endpoint (`/mcp`) | Optional (started via `/api/bridge/start` or `node bridge.js`) |
| **MCP Tool Client** | `src/tools.js:15–18` | `http://127.0.0.1:5757/api/*` | Forwards MCP tool calls to daemon | Triggered by MCP `tools/call` |
| **QuickTunnel Probe** | `src/daemon.js:240–302` | `http://127.0.0.1:20241–20245/quicktunnel` | Detects locally running `cloudflared` tunnel hostname | Triggered by `GET /api/bridge` (optional, 400ms timeout) |
| **Dashboard UI** | `public/index.html:1383, 1417, 1536, 2120` | Relative `/api/state`, `/api/bridge`, `/api/log/*`, `POST /api/*` | Polls daemon state and sends user actions | Triggered when dashboard is open in browser |

### B. External Subprocesses & Optional Integrations
| Integration | File & Line(s) | Destination / Service | Purpose | Trigger / Optionality |
| :--- | :--- | :--- | :--- | :--- |
| **Codex CLI (`codex`)** | `src/engines.js:60–99`, `src/daemon.js:121–133` | OpenAI API (via `codex` binary) | Executes worker/critic coding cycles | Optional; only when task/loop runs and `codex` is installed |
| **Claude Code CLI (`claude`)** | `src/engines.js:101–150`, `src/daemon.js:121–133` | Anthropic API (via `claude` binary) | Executes worker/critic coding cycles | Optional; only when task/loop runs and `claude` is installed |
| **Cloudflare Quick Tunnel** | `README.md`, `src/daemon.js:240–322` | Cloudflare (`*.trycloudflare.com`, user-run `cloudflared`) | Exposes `127.0.0.1:5758` to ChatGPT/Claude web connectors | Optional; **not** bundled or started by AgentLoop |
| **GitHub Actions CI** | `.github/workflows/claude-review.yml:1–83` | `actions/checkout` (v4 SHA), `anthropics/claude-code-action` (v1.0.99 SHA) | Automated PR review on GitHub | CI-only; never runs locally |

### C. Static / Demo / Documentation URLs (Non-Runtime)
- `public/index.html:1361` & `replay/index.html:1376`: Hardcoded placeholder demo URL `https://d3k9q7x2f1.cloudfront.net/mcp?key=demo-2f9c41d7b8` inside `demoBridge()` (used only in static UI demo mode, never fetched).
- `replay/index.html:13–20` & `replay/replay.js:235`: OpenGraph tags (`https://agentloop-replay.vercel.app/`) and author credit link (`https://github.com/aiedwardyi`).
- `public/index.html:7, 643`: Inline `data:image/png;base64` favicon/icon; zero external fonts, CDNs, or analytics scripts.

---

## 3. Data Transmission Analysis

1. **Loopback daemon & dashboard (`127.0.0.1:5757`):** Transmits sanitized state (`daemonState()` via `state.sanitizeState()`, stripping absolute paths), logs, and (on `GET /api/bridge`) the plaintext `state/mcp-token` and `?key=<token>` URLs. Stays on loopback.
2. **QuickTunnel probe (`127.0.0.1:20241–20245/quicktunnel`):** Sends a plain HTTP `GET /quicktunnel` locally; reads `hostname` JSON if `cloudflared` is running. Transmits no prompts, files, or tokens.
3. **Engine CLIs (`codex` / `claude`, if installed and invoked):** Receive `PLAN.md`, `STATE.md`, `GUIDELINES.md`, task prompts, and workspace file contents via stdin/workspace, and transmit them to OpenAI/Anthropic APIs. `codex` sets `sandbox_workspace_write.network_access=false` (`src/engines.js:75`); `claude` sets `--disallowedTools WebFetch,WebSearch` (`src/engines.js:118`), though `README.md` notes shell commands run by `claude` retain network access.
4. **Cloudflare Tunnel (if manually started by user):** Transmits MCP JSON-RPC payloads (`agentloop_status`, `dispatch_task`, `start_loop`, `send_message`) and the `?key=<token>` secret across Cloudflare's edge to the remote chat client.

---

## 4. Dependencies and Supply-Chain Exposure

- **`package.json`:**
  - `name`: `"agentloop"`, `version`: `"1.2.0"`, `private`: `true`, `engines.node`: `">=18"`.
  - `dependencies`: **None**.
  - `devDependencies`: **None**.
  - `scripts`: Only `"test": "node test/daemon.test.js && ... && node test/e2e.test.js"`. No `preinstall`, `install`, `postinstall`, or `prepare` scripts.
- **Lockfiles:** None (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml` are all absent).
- **External binaries:** AgentLoop does **not** download or bundle any binaries. On Windows it invokes `git` (`src/daemon.js:2121`), `System32\taskkill.exe` (`src/daemon.js:145–178`), `cmd.exe` for `.cmd`/`.bat` shims (`src/daemon.js:130`), and user-installed `codex`/`claude` if configured.

---

## 5. Trust Assessment

| Service / Endpoint | Classification | Rationale |
| :--- | :--- | :--- |
| **`127.0.0.1:5757`, `127.0.0.1:5758`, `127.0.0.1:20241–20245`** | **Verified local loopback** | Confirmed in `src/daemon.js`, `bridge.js`, `src/tools.js`; no external routing. |
| **OpenAI (`codex`) & Anthropic (`claude`)** | **Verified reputable provider, with clear purpose (optional)** | Only invoked if user installs/authenticates the CLI and runs a task/loop; not needed for read-only status. |
| **Cloudflare Quick Tunnel (`cloudflared`)** | **Known provider, endpoint/data flow requires user control** | Not bundled or auto-started; must remain disabled for local read-only testing so `127.0.0.1:5758` is never exposed externally. |
| **GitHub Actions (`actions/checkout`, `anthropics/claude-code-action`)** | **Verified reputable provider (CI-only)** | Pinned to commit SHAs in `.github/workflows/claude-review.yml`; never executed locally. |
| **Static demo URL (`d3k9q7x2f1.cloudfront.net` in `demoBridge()`)** | **Verified benign static placeholder** | Hardcoded fake example string in `public/index.html:1361` and `replay/index.html:1376`; no network request is made to it. |

No suspicious or unexplained endpoints were found.

---

## 6. Final Recommendations

1. **Recommended allowlist for local read-only testing:**
   - Allow only `127.0.0.1:5757` (`GET /api/state`) and local `stdio` MCP (`Antigravity Desktop <-> readonly-mcp.js` or hardened `src/mcp-server.js`).
2. **Integrations to keep disabled / unused:**
   - Keep `bridge.js` (`127.0.0.1:5758`) stopped.
   - Do **not** run `cloudflared` or any external tunnel.
   - Keep `codex` and `claude` uninstalled during read-only status testing.
   - Optionally disable `detectQuickTunnelHostname()` / `GET /api/bridge` under the TASK-05 hardening patch so ports `20241–20245` are not even probed.
3. **Unresolved questions requiring runtime verification (when separately approved):**
   - Confirm via runtime socket inspection (`netstat` / Process Monitor) during a short supervised run of `node src\daemon.js` that no unexpected outbound TCP/DNS connections occur on `Windows 11 Home` with `Node.js v24.16.0`.
