# Governance — Provider Integration Layer & Runtime Adapters

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `5. Provider Integration Layer`, `6. Agent Runtime Adapters`

---

## 1. Provider-Agnostic Design

Governance never assumes a single AI vendor, protocol, or capability set. Every provider/runtime registers through `IProviderAdapter` and publishes an immutable **Capability Manifest** at discovery time.

### 1.1 Supported Integration Categories
1. **CLI-Based Agents** (e.g., Claude Code CLI, Codex CLI, Gemini CLI, custom agent CLIs): Invoked via supervised child process (`10`) with structured JSON/NDJSON or PTY stream parsing.
2. **API-Based Model Providers** (e.g., OpenAI-compatible HTTP APIs, Anthropic Messages API, Gemini API, local OpenAI-compatible servers): Invoked via HTTPS/loopback HTTP client with streaming SSE/JSON.
3. **MCP-Compatible Agents & Services:** Connected as downstream MCP tool/agent servers via stdio or Streamable HTTP.
4. **Custom Extensible Adapters:** Plugin/adapter contract allowing new runtimes without modifying Core or UI.

---

## 2. Capability Discovery Contract

```json
{
  "adapterId": "string",
  "displayName": "string",
  "kind": "CLI | API | MCP | CUSTOM",
  "version": "string",
  "capabilities": {
    "streaming": true,
    "toolCalling": true,
    "nativeSessions": false,
    "sessionResume": false,
    "fileEdit": false,
    "shellExec": false,
    "mcpClient": false,
    "structuredOutput": true,
    "cancellation": true,
    "usageTelemetry": true
  },
  "health": "READY | MISCONFIGURED | UNAVAILABLE"
}
```

### Capability Adaptation Rules
- If `nativeSessions === false`, Governance's Session Manager (`4`) synthesizes context windows from persisted session history.
- If `fileEdit === false` or `shellExec === false` (e.g., pure API model), Executor (`8`) executes approved file/shell tools through Governance's own **Execution Gateway (`9`)**.
- If a CLI agent has its own internal tools, Governance confines its working directory/worktree and enforces policy boundaries at the process/workspace level.

---

## 3. Normalized Adapter Lifecycle & Error Handling

- **Discovery & Health Check:** Runs asynchronously on Settings open or explicit test — **never** blocks app startup.
- **Execution Turn:** `startTurn(sessionContext, prompt, policyContext, cancellationToken)` → emits normalized `ProviderEvent` stream (`TEXT_DELTA`, `TOOL_INTENT`, `USAGE`, `ERROR`, `TURN_COMPLETE`).
- **Untrusted Output Rule:** All `ProviderEvent` payloads are treated as untrusted external input; schema-validated before reaching Orchestrator (`7`), Execution Gateway (`9`), or UI (`1`).
- **Timeouts & Cancellation:** Cancellation signal aborts HTTP streams or terminates supervised CLI process trees cleanly.
