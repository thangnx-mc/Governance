# TASK 7.4a — Antigravity Desktop MCP Configuration Discovery

## 1. Executive Summary

Read-only inspection of Antigravity's official documentation and local configuration directories confirms that **Antigravity Desktop supports programmatic `stdio` MCP registration via `mcp_config.json`** using `command`, `args`, `env`, and `cwd`—making a Node.js launcher or direct `src/mcp-server.js` integration technically feasible without modifying AgentLoop.

- **Verified local config path:** `C:\Users\nguye\.gemini\config\mcp_config.json` (`~/.gemini/config/mcp_config.json`) exists on disk (`True`). Workspace-scoped configuration is documented at `<workspace>/.agents/mcp_config.json`.
- **Token security finding:** Storing `AGENTLOOP_API_TOKEN` inside `mcp_config.json` `"env"` persists the secret in **plaintext** on disk. A **single-session Node.js `stdio` launcher** (generating an ephemeral in-memory token and spawning/managing `daemon.js` + `mcp-server.js` without writing any token to `mcp_config.json`) avoids persisting secrets in config, at the cost of requiring careful Windows child-process cleanup if Antigravity terminates the launcher abruptly.

No application settings were modified, no MCP server was registered, and no AgentLoop service or file was modified or executed.

---

## 2. Findings & Exact Configuration Locations

### Verified Facts (Local Filesystem)
- **Global MCP config file:** `C:\Users\nguye\.gemini\config\mcp_config.json` exists (`Test-Path` -> `True`). *(Contents were not read/exposed to preserve privacy.)*
- **App data directory:** `C:\Users\nguye\.gemini\antigravity\` contains runtime/app state (`brain`, `builtin`, `daemon`, `scratch`, `antigravity_state.pbtxt`, etc.) and does **not** contain `mcp_config.json`.

### Documented Behavior (Official Docs & Built-in Skill Docs)
- **Global configuration (`~/.gemini/config/mcp_config.json`):** Applies across all projects/sessions (`https://antigravity.google/docs/mcp.md`, `agy-customizations/docs/mcp_servers.md`).
- **Workspace configuration (`<workspace>/.agents/mcp_config.json`):** Applies only to that workspace (`https://antigravity.google/docs/mcp.md`, `agy-customizations/SKILL.md`).
- **Plugin configuration (`<plugin-root>/mcp_config.json`):** Active when the plugin is enabled.
- **Antigravity App UI:** **Customizations -> Installed -> MCP Servers** displays configured servers and provides **Copy Config File Path** and **More actions -> Restart / Disable / Delete** (`https://antigravity.google/docs/mcp.md`).

---

## 3. Supported Configuration Fields & Launch Behavior

Per `https://antigravity.google/docs/mcp.md` (`MCP configuration properties`), `mcp_config.json` uses `{ "mcpServers": { "<id>": { ... } } }`. For local `stdio` servers:

| Property | Type | Support / Behavior |
| :--- | :--- | :--- |
| **`command`** | `string` | Required for `stdio`; executable name or path (e.g., `"node"`). |
| **`args`** | `string[]` | Command-line arguments passed to `command` (e.g., script path). |
| **`env`** | `object` | Key-value map of environment variables injected into the spawned `stdio` process. |
| **`cwd`** | `string` | Working directory for the spawned `stdio` process. |
| **`disabled`** | `boolean` | Suspends server connection when `true` without deleting the entry. |
| **`enabledTools` / `disabledTools`** | `string[]` | Client-side tool visibility filters (server-side enforcement in `src/tools.js` remains primary). |
| **`tools.<name>`** | `object` | `{ "eager": true }` registers schema upfront; otherwise Antigravity lazy-loads schemas into `~/.gemini/antigravity/mcp/<serverName>/`. |
| **`timeoutSeconds`** | `integer` | Default `300`s connect, `180`s per tool call. |

---

## 4. Feasibility of Automatic Registration

- **Technically feasible:** Yes. Because `mcp_config.json` is a standard JSON file at `C:\Users\nguye\.gemini\config\mcp_config.json` (or `<workspace>/.agents/mcp_config.json`), a temporary entry can be added/removed programmatically (preserving all existing entries) without UI interaction, and `command: "node"` with `args`, `cwd`, and `env` matches AgentLoop's `src/mcp-server.js` directly.
- **UI/App reload caveat (unverified at runtime):** Antigravity App provides a **Restart** action in **Customizations -> MCP Servers**; whether editing `mcp_config.json` on disk takes effect immediately in an already-open Antigravity Desktop window or requires clicking **Restart** / restarting the app is not yet runtime-verified.

---

## 5. Security Assessment of Token Handling

1. **Direct `mcp_config.json` `"env"` approach:**
   - Putting `AGENTLOOP_API_TOKEN` in `mcp_config.json` `"env"` stores the token in **plaintext** on disk (and requires manually copying the same token to `daemon.js` when starting it).
   - Acceptable only for a disposable, short-lived test token that is removed immediately after the test.
2. **Ephemeral-token Node.js launcher approach (e.g., `launcher.js`):**
   - Antigravity Desktop spawns `node launcher.js` via `stdio` with **no** token in `mcp_config.json`.
   - `launcher.js` generates `crypto.randomBytes(32).toString('hex')` in memory, spawns `src/daemon.js` + `src/mcp-server.js` (or pipes `stdio`) with that in-memory token, and shuts down `daemon.js` when `stdin` closes.
   - **Risks:** (a) If Antigravity Desktop kills `launcher.js` on Windows via `TerminateProcess`, `daemon.js` can be orphaned unless `daemon.js` or the launcher uses a Windows Job Object or stdin/heartbeat watchdog; (b) on single-user Windows 11 Home, same-user processes can still inspect child environment blocks.

---

## 6. Recommended Integration Approach

For the smallest, safest initial Antigravity Desktop test (Task 7.4b / 7.5):
- **Option 1 (Simplest, zero new AgentLoop code):** Keep `daemon.js` manually started in a terminal with a temporary `AGENTLOOP_API_TOKEN`, and register `src/mcp-server.js` temporarily in `C:\Users\nguye\.gemini\config\mcp_config.json` (backing up the original file first and restoring it immediately after Task 7.5).
- **Option 2 (Zero plaintext token in `mcp_config.json`):** Use a minimal standalone `stdio` launcher script outside `Governance` that generates an ephemeral in-memory token for `daemon.js` + `mcp-server.js`, with explicit orphan-process verification (`Get-Process` / port `5757` check) during cleanup.

Option 1 has fewer moving parts and avoids orphan-daemon risks; Option 2 avoids writing any token to `mcp_config.json`. Both are compatible with `C:\PROJECT\agentloop-test\AgentLoop` as-is.

---

## 7. Remaining Uncertainties (Require Runtime Verification)

1. Whether Antigravity Desktop hot-reloads `C:\Users\nguye\.gemini\config\mcp_config.json` automatically, requires **Customizations -> MCP Servers -> Restart**, or requires an app restart.
2. How Antigravity Desktop behaves when stopping/restarting a `stdio` MCP server on Windows (graceful `stdin` EOF vs. `TerminateProcess`).
3. Whether Antigravity Desktop invokes `agentloop_status` cleanly with lazy loading vs. `"eager": true`.
