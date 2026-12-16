# TASK 7.5a — Antigravity Desktop MCP Integration Preflight

## 1. Current Configuration Findings

- **Target file:** `C:\Users\nguye\.gemini\config\mcp_config.json`
- **Existence:** `True`
- **Size:** `0` bytes (empty file)
- **SHA-256:** `E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`
- **Valid JSON status:** Empty (`0` bytes; `ConvertFrom-Json` returns `$null`, `HasMcpServers: False`).
- **Naming conflict check:** No conflict for `agentloop-readonly`.

---

## 2. Existing MCP Entries

- **None** (0 entries in `C:\Users\nguye\.gemini\config\mcp_config.json`).

---

## 3. Proposed Registration Entry (Not Written)

```json
{
  "mcpServers": {
    "agentloop-readonly": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\PROJECT\\agentloop-test\\AgentLoop\\src\\mcp-launcher.js"
      ],
      "cwd": "C:\\PROJECT\\agentloop-test\\AgentLoop"
    }
  }
}
```

- **Verified paths:**
  - `node.exe`: `C:\Program Files\nodejs\node.exe`
  - Launcher: `C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js`
  - Working directory: `C:\PROJECT\agentloop-test\AgentLoop`
- **No persistent `AGENTLOOP_API_TOKEN`:** Token is generated in memory per session by `src/mcp-launcher.js`.

---

## 4. Launcher Readiness Findings (`d2a167f6417bf0619bf92e1a698e55a85710f310`)

- **Repository state:** `C:\PROJECT\agentloop-test\AgentLoop` is at commit `d2a167f6417bf0619bf92e1a698e55a85710f310` with a clean working tree (`## main...origin/main [ahead 4]`).
- **Launcher & lifecycle:** `src/mcp-launcher.js` exists, generates a 32-byte random hex `AGENTLOOP_API_TOKEN` in memory, spawns `daemon.js` (`readOnly: true`), waits for authenticated `GET /api/state` (`200`), spawns `mcp-server.js` over `stdio` (forwarding `stdin`/`stdout` strictly for JSON-RPC and routing diagnostics to `stderr`), and passes `AGENTLOOP_WATCH_PARENT_STDIN=1` + `AGENTLOOP_PARENT_PID`.
- **Security & data controls:** `src/tools.js` exposes only `agentloop_status`; `src/mcp-server.js` enforces `64 KB` log rotation on `state/logs/mcp.log`; `package.json` has zero third-party dependencies.

---

## 5. Data Protection & Rollback Procedure (For Future TASK 7.5b)

1. **Backup before editing:** Copy `C:\Users\nguye\.gemini\config\mcp_config.json` (currently `0` bytes, SHA-256 `E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`) to an isolated backup file (e.g., `mcp_config.json.bak-task75b`).
2. **Targeted update:** Write `{ "mcpServers": { "agentloop-readonly": { ... } } }` (preserving any other entries if present).
3. **Rollback:** Restore `mcp_config.json` from `mcp_config.json.bak-task75b` (or remove only the `agentloop-readonly` key), verify SHA-256 matches `E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`, and remove the backup file. Do **not** delete `C:\PROJECT\agentloop-test\AgentLoop\state`.

---

## 6. Remaining Risks & Unverified Behavior

1. **Antigravity Desktop reload behavior:** Whether Antigravity Desktop detects changes to `C:\Users\nguye\.gemini\config\mcp_config.json` immediately, requires clicking **Customizations -> MCP Servers -> Restart**, or requires an app restart is unverified until TASK 7.5b.
2. **Antigravity Desktop termination behavior:** Whether Antigravity Desktop closes `stdin` gracefully or uses `TerminateProcess` when disabling/restarting `agentloop-readonly` (tested only via harness `SIGKILL` in TASK 7.4c).
3. **Windows `cwd` & absolute path spawning:** Live spawning of `C:\Program Files\nodejs\node.exe` by Antigravity Desktop on Windows is unverified until TASK 7.5b.

---

## 7. Recommendation

**Ready for TASK 7.5b:** **Yes.** Configuration path, absence of conflicts, `node.exe` and `src/mcp-launcher.js` paths, and rollback baseline (`SHA-256: E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`) are all verified.
