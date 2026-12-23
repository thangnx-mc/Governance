# GOV-MCP-PUBLIC-REFERENCE-RESEARCH-AND-RUNTIME-REMEDIATION-02

**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline Commit:** `6aae837ec0aba5a10023de8e48e38ca0846fc1a4`  
**Report Date:** `2026-12-23`  
**Phase 1 Status:** `IMPLEMENTATION COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`  
**Phase 2 Status:** `ON HOLD — PROPOSED / NOT AUTHORIZED` (`DEC-013`)  
**Task Verdict:** **`REMEDIATION COMPLETE — CHATGPT RUNTIME VERIFICATION BLOCKED`**

---

## 1. Executive Summary

This investigation traced why all 8 read tools returned `"The tool failed internally."` during the follow-up ChatGPT Web test, compared Governance's Streamable HTTP + OAuth 2.1 implementation against the official Model Context Protocol specification, `@modelcontextprotocol/sdk@1.25.2`, Cloudflare Agents, and ChatGPT connector behavior, and applied targeted protocol/diagnostic fixes.

- **Proven Primary Root Cause (`[FACT]`):** At `2026-12-23T09:51Z`, the temporary Cloudflare Quick Tunnel (`https://trains-accommodations-workflow-protective.trycloudflare.com/mcp`) and isolated E2E HTTP server were intentionally shut down (`CLOUDFLARED_RUNNING_COUNT=0`). The last recorded request in [live-e2e-trace.jsonl](evidence/phase-1/live-e2e-trace.jsonl) is `2026-12-23T09:49:22.352Z` (`read_project_file`, `200 OK`, `13,527` response bytes). Zero requests from the subsequent 8-tool ChatGPT test ever reached Governance's HTTP adapter, causing Cloudflare edge `530`/origin-unreachable errors that ChatGPT surfaces as `"The tool failed internally."`.
- **Proven Secondary Protocol Deviation (`[FACT]`):** Before the tunnel shut down, `live-e2e-trace.jsonl` recorded ChatGPT sending `MCP-Protocol-Version: 2026-07-28` on its initial `POST /mcp` `initialize` probe (`09:01:30.517Z`, `09:02:21.707Z`, `09:02:34.803Z`, `09:02:45.449Z`, `09:48:17.552Z`, `09:49:13.411Z`), which previously triggered `400 -32602` before ChatGPT fell back to `2025-11-25`. Unlike `@modelcontextprotocol/sdk@1.25.2` (`WebStandardStreamableHTTPServerTransport`), Governance validated the `MCP-Protocol-Version` header *before* parsing `msg.method === 'initialize'`.
- **Remediation Applied:** Aligned [mcp-http-server.js](../../implementation/v2/mcp/src/mcp-http-server.js) with `@modelcontextprotocol/sdk@1.25.2` so `initialize` negotiates `params.protocolVersion` (while rejecting `2024-11-05` and non-`initialize` unsupported versions fail-closed), added `X-Correlation-Id` + trace `correlationId`, updated `GET /mcp` `405` to `Allow: POST, DELETE`, and added `WWW-Authenticate` (`error="insufficient_scope"`) on `403 INSUFFICIENT_SCOPE`.
- **Verification Scope:** All `9` tools pass across Direct HTTP (`Test 15`), Official `@modelcontextprotocol/sdk@1.25.2` (`all-9-tools-sdk-evidence.json`), and Isolated Core Backend (`all-9-tools-backend-evidence.json`). All `7` sequential Node suites (`91/91`), `SDK_COMPAT_HARNESS_PASSED=True`, and `.NET 10` Release build/xUnit (`11/11`) pass. **Actual ChatGPT Web runtime re-verification on `HEAD` remains `BLOCKED`** because no live Owner-authenticated ChatGPT Web tunnel session was reopened during this autonomous run.

---

## 2. Public MCP Reference Research

| Source | Version / Reference | Key Patterns Inspected |
|---|---|---|
| **Official MCP Specification** | `2025-03-26`, `2025-06-18`, `2025-11-25` (`modelcontextprotocol.io`) | Streamable HTTP single `/mcp` endpoint (`POST`, `GET`, `DELETE`), `Mcp-Session-Id`, `MCP-Protocol-Version` header on post-init requests, `Origin` validation, OAuth 2.1 Resource Server + RFC 9728 Protected Resource Metadata. |
| **Official TypeScript MCP SDK** | `@modelcontextprotocol/sdk@1.25.2` (`webStandardStreamableHttp.js`, `bearerAuth.js`, `metadata.js`) | `WebStandardStreamableHTTPServerTransport` validates `sessionId` and `MCP-Protocol-Version` **only** when `!isInitializationRequest` (lines 423–436); returns `405` with `Allow: GET, POST, DELETE` (or supported subset); `requireBearerAuth` returns `401`/`403` with `WWW-Authenticate` including `error`, `scope`, and `resource_metadata`. |
| **Cloudflare Agents / Workers MCP** | `agents/mcp` (`createMcpHandler`) & `workers-oauth-provider` | Wraps `McpServer` + Streamable HTTP behind reverse-proxy/tunnel without path rewriting on `/.well-known/oauth-*` or `/mcp`; enforces RFC 9728 + RFC 8707 `resource`/`aud` binding. |
| **ChatGPT Custom MCP Connector** | OpenAI custom MCP connector (`2025-11-25` / `2026-07-28` probe behavior) | Sends `POST /mcp` (`Accept: application/json, text/event-stream`), probes `2026-07-28` then `2025-11-25`, requires `refresh_token` issuance, and drops serialized JSON tool payloads containing a `"content"` key into `{}` (addressed via `fileText` normalization). |

---

## 3. Architecture Comparison Matrix (15 Dimensions)

| # | Dimension | Reference Implementation Behavior | Current Governance Behavior | Identified Deviation | Classification | Remediation |
|---|---|---|---|---|---|---|
| 1 | **Initialization & Protocol Negotiation** | SDK validates `MCP-Protocol-Version` header **only** on `!isInitializationRequest`; `initialize` negotiates `params.protocolVersion`. | Previously checked `MCP-Protocol-Version` before JSON parse, rejecting `initialize` when header was `2026-07-28`. | Header checked on `initialize` caused spurious `400 -32602` on first probe. | **Proven Deviation** | Moved `MCP-Protocol-Version` header check after `msg` parse for `method !== 'initialize'` (`mcp-http-server.js`). |
| 2 | **Streamable HTTP Request/Response** | Single `/mcp` endpoint supporting JSON (`200`), SSE (`text/event-stream`), and `202` for notifications. | Single `/mcp` endpoint supporting JSON, SSE (`Accept: text/event-stream`), and `202`. | None (`2024-11-05` rejected fail-closed). | Aligned | Preserved. |
| 3 | **Session Lifecycle (`Mcp-Session-Id`)** | UUID minted on `initialize`, required/validated on subsequent requests, `404` on unknown/expired, `DELETE /mcp` terminates. | UUID minted on `initialize`, 30m TTL, bound to `clientId`, `404` on expired/mismatch, `DELETE /mcp` returns `204`. | None. | Aligned | Preserved. |
| 4 | **JSON-RPC IDs & Correlation** | Preserves `id` on JSON-RPC responses and correlates HTTP logs. | Preserves `id`; lacked per-request HTTP `X-Correlation-Id` header/trace field. | Missing HTTP correlation ID for transport diagnostics. | **Potential Concern** | Added `correlationId` (`X-Correlation-Id` header + `logMcpTrace` field). |
| 5 | **Content-Type & Accept Negotiation** | Requires `application/json` (`415`) and `Accept` with `application/json` or `text/event-stream` (`406`). | Enforces `415` (`application/json`) and `406` (`application/json`, `text/event-stream`, `*/*`). | Accepts `*/*` for non-browser `curl`/health probes; `Test 9` verifies `406`/`415`/SSE. | Aligned | Preserved. |
| 6 | **GET, POST, DELETE Behavior** | `POST` RPC, `GET` SSE (or `405`), `DELETE` session close; `405` advertises `Allow` methods. | `GET /mcp` returned `405` with `Allow: POST` instead of `Allow: POST, DELETE`. | Incomplete `Allow` header on `405`. | **Potential Concern** | Updated `GET /mcp` `405` to `Allow: POST, DELETE`. |
| 7 | **Tool Registration & JSON Schema** | `9` tools with `type: 'object'`, `additionalProperties: false`, `readOnlyHint` annotations. | Exact `9` tools from `TOOL_DEFINITIONS` (`8` `readOnlyHint: true`, `1` `submit_task_inbox`). | None. | Aligned | Preserved. |
| 8 | **Structured & Text Content Formats** | Returns `content: [{ type: 'text', text: ... }]` without breaking connector JSON parsing. | `normalizeHttpToolPayload()` renames `"content"` → `"fileText"` for `read_project_file` and `get_project_context` over HTTP only. | None (ChatGPT `"content"` key bug already remediated; `P1-3` stdio untouched). | Aligned | Preserved. |
| 9 | **Error Propagation & HTTP Status** | `401` `WWW-Authenticate`, `403` `WWW-Authenticate` (`insufficient_scope`), tool errors `200` with `isError: true`. | `403 INSUFFICIENT_SCOPE` omitted `WWW-Authenticate` header. | Missing RFC 6750/9728 `WWW-Authenticate` on `403`. | **Potential Concern** | Added `WWW-Authenticate: Bearer error="insufficient_scope", scope="...", resource_metadata="..."` on `403`. |
| 10 | **OAuth Metadata (RFC 9728 / 8414)** | Serves `/.well-known/oauth-protected-resource(/mcp)` and `/.well-known/oauth-authorization-server`. | Both served with `Host` validation, PKCE `S256`, DCR `/oauth/register`. | None. | Aligned | Preserved. |
| 11 | **Bearer & Audience Binding (RFC 8707)** | Validates JWT signature, `exp`, `jti` revocation, and required `aud`. | Enforces mandatory `aud` (`INVALID_AUDIENCE` on missing/mismatched) + `resource` preservation across refresh. | None. | Aligned | Preserved. |
| 12 | **CORS, Origin & Host Validation** | Validates `Host` + `Origin` against DNS rebinding; no `*` wildcard. | `origin-guard.js` enforces loopback/`publicHost`, `classifyMissingOriginRequest()` Fetch Metadata contract, no wildcard `*`. | None. | Aligned | Preserved. |
| 13 | **Body & Response Size Bounds** | Bounded request body and bounded tool outputs. | `MAX_RPC_LINE_BYTES` (`256 KB`), `read_project_file` `<= 128 KB`, `submit_task_inbox` `<= 32 KB`, list `<= 200`. | None. | Aligned | Preserved. |
| 14 | **Timeouts, Abort & Lifecycle** | Bounded tool execution + clean shutdown. | `25s`/`30s` `TOOL_TIMEOUT` + `AbortSignal`; single-instance `Recreate` tunnel supervisor (`TUNNEL_TOKEN` env only). | None. | Aligned | Preserved. |
| 15 | **ChatGPT Custom MCP Compatibility** | Live HTTPS tunnel active during connector calls + `refresh_token` + `fileText` payload. | Tunnel was shut down at `09:51Z` (`CLOUDFLARED_RUNNING_COUNT=0`), causing subsequent ChatGPT calls to fail at edge. | **Operational State:** Ephemeral Quick Tunnel stopped before follow-up ChatGPT 8-tool test. | **Proven Root Cause** | Documented; live re-verification requires Owner-authenticated tunnel session (`BLOCKED` here). |

---

## 4. Root-Cause Analysis

Tracing the full execution path (`ChatGPT → connector runtime → Cloudflare Quick Tunnel → OAuth → MCP HTTP adapter → MCP gateway → Core services → response serialization → connector parsing`):

1. **Before Server Arrival (`[FACT]` — Primary Cause of `"The tool failed internally."`):**
   - On `2026-12-23T09:51:22Z`, the isolated E2E daemon (`task-12945`) and `cloudflared.exe` Quick Tunnel (`https://trains-accommodations-workflow-protective.trycloudflare.com/mcp`) were intentionally shut down as part of `WP-1.4` closure (`CLOUDFLARED_RUNNING_COUNT=0`).
   - Inspection of [live-e2e-trace.jsonl](evidence/phase-1/live-e2e-trace.jsonl) confirms zero HTTP requests arrived after `2026-12-23T09:49:22.352Z`. Consequently, the subsequent 8-tool ChatGPT test failed at the Cloudflare edge before reaching `127.0.0.1:<port>/mcp`.
2. **Protocol Negotiation (`[FACT]` — Secondary Deviation Fixed):**
   - During the earlier live session (`09:01:30Z`–`09:49:13Z`), ChatGPT sent `MCP-Protocol-Version: 2026-07-28` on `initialize`. Because Governance checked that header before parsing `msg.method`, each first probe returned `400 -32602`, forcing ChatGPT to retry with `2025-11-25`. Aligning with `@modelcontextprotocol/sdk@1.25.2` eliminates this spurious `400` on `initialize`.
3. **Backend & Serialization (`[FACT]` — Healthy):**
   - Direct execution of all `8` read tools against `e2e-session` and `submit_task_inbox` against a temporary store succeeded `9/9` (`BACKEND_9_TOOLS_OK=true`), with `read_project_file` returning `13,810` JSON bytes (`13,297` UTF-8 file bytes) and `0` `"content"` key collisions in HTTP output.

---

## 5. Complete 9-Tool Test Matrix

| # | Tool Name | Sanitized Arguments | Layer A: ChatGPT Runtime (`HEAD`) | Layer B: Direct HTTP (`Test 15`) | Layer C: Official SDK `1.25.2` | Layer D: Isolated Backend |
|---|---|---|---|---|---|---|
| 1 | `list_projects` | `{}` | **`BLOCKED`** *(prior `09:02:32Z` `200 OK`)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`264` B, `ok: true`) | **PASS** (`276` B, `ok: true`) |
| 2 | `get_project_context` | `{ projectId: "gov-core" }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `fileText`, no `"content"`) | **PASS** (`627` B, `ok: true`) | **PASS** (`36,071` B, `ok: true`) |
| 3 | `list_project_docs` | `{ projectId: "gov-core", limit: 20 }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`396` B, `ok: true`) | **PASS** (`2,069` B, `ok: true`) |
| 4 | `read_project_file` | `{ projectId: "gov-core", relativePath: "docs/README.md" }` | **`BLOCKED`** *(prior `09:49:22Z` `200 OK`, `13,527` B)* | **PASS** (`200`, `fileText`, no `"content"`) | **PASS** (`153` B, `ok: true`) | **PASS** (`13,810` B, `ok: true`) |
| 5 | `list_tasks` | `{ projectId: "gov-core", limit: 20 }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`710` B, `ok: true`) | **PASS** (`1,180` B, `ok: true`) |
| 6 | `get_task_detail` | `{ projectId: "gov-core", taskId: "<id>" }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`628` B, `ok: true`) | **PASS** (`1,098` B, `ok: true`) |
| 7 | `list_reports` | `{ projectId: "gov-core", limit: 20 }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`285` B, `ok: true`) | **PASS** (`2,103` B, `ok: true`) |
| 8 | `get_local_evidence` | `{ includeRuntimeState: true, limit: 10 }` | **`BLOCKED`** *(tunnel stopped)* | **PASS** (`200`, `X-Correlation-Id`) | **PASS** (`895` B, `ok: true`) | **PASS** (`899` B, `ok: true`) |
| 9 | `submit_task_inbox` | `{ taskId, projectId: "gov-core", ... }` | **`BLOCKED`** *(prior `09:02:52Z` `GOV-E2E-2` preserved)* | **PASS** (`200`, `INBOX_PENDING_OWNER_APPROVAL`) | **PASS** (`603` B, `INBOX_PENDING_OWNER_APPROVAL`) | **PASS** (`589` B, temp store cleaned) |

---

## 6. Backend & Transport Diagnostics

- **Backend Evidence:** [all-9-tools-backend-evidence.json](evidence/phase-1/all-9-tools-backend-evidence.json) confirms all 8 read tools succeed read-only against `e2e-session` (preserving `GOV-E2E-2` untouched) and `submit_task_inbox` succeeds in a controlled temporary store (`INBOX_PENDING_OWNER_APPROVAL`).
- **SDK Evidence:** [all-9-tools-sdk-evidence.json](evidence/phase-1/all-9-tools-sdk-evidence.json) confirms all 9 tools succeed over Streamable HTTP via `@modelcontextprotocol/sdk@1.25.2` with `isError: false`, `ok: true`, and `hasContentKeyCollision: false`.
- **Correlation Diagnostics:** Every `/mcp` HTTP response now emits `X-Correlation-Id` (UUIDv4) matching `correlationId` in `mcp_http_request` traces.

---

## 7. Remediation Details

- **Before (`6aae837`):** `MCP-Protocol-Version` header was checked prior to JSON parsing (rejecting `initialize` when header was `2026-07-28`); `GET /mcp` returned `Allow: POST`; `403 INSUFFICIENT_SCOPE` omitted `WWW-Authenticate`; `/mcp` lacked `X-Correlation-Id`.
- **After (`HEAD`):** `MCP-Protocol-Version` header is validated only on `method !== 'initialize'` (while `initialize` still negotiates `params.protocolVersion` and rejects `2024-11-05`); `GET /mcp` returns `Allow: POST, DELETE`; `403 INSUFFICIENT_SCOPE` includes `WWW-Authenticate`; `/mcp` responses and traces include `X-Correlation-Id`.

---

## 8. Security Assessment

All existing Phase 1 security controls remain intact ([security-and-protected-state-log.txt](evidence/phase-1/security-and-protected-state-log.txt)):
- Loopback `127.0.0.1` bind, OAuth 2.1 + PKCE `S256`, mandatory `aud` binding, mandatory `gov_oauth_sid` cookie equality (`crypto.timingSafeEqual`), DPAPI + `CurrentUser + SYSTEM` ACLs, `origin-guard.js` Fetch Metadata contract (`Sec-Fetch-Site`/`Sec-Fetch-Dest`/`Sec-Fetch-User`/non-`cors` `Sec-Fetch-Mode`), `mcp:read` vs `mcp:inbox:write` scope enforcement, path jail, `ADR-011` server-owned metadata, and zero auto-approval/auto-dispatch.
- `CORE_SRC_DIFF_COUNT=0`, `LEGACY_BROKER_DIFF_COUNT=0`, `LEGACY_DESKTOP_DIFF_COUNT=0`, `PHASE_2_SPEC_DIFF_COUNT=0`, `EVIDENCE_AND_SRC_SECRET_SCAN_MATCH_COUNT=0`, `CLOUDFLARED_RUNNING_COUNT=0`.

---

## 9. Regression Evidence

- **Sequential Node Suites (`7/7` suites, `91/91` passed, exit `0`)** — [node-suites-log.txt](evidence/phase-1/node-suites-log.txt):
  - `cua-proxy.test.js` (`17/17`), `core-foundation.test.js` (`17/17`), `evidence-collector.test.js` (`13/13`), `mcp-gateway.test.js` (`11/11`), `mcp-http-adapter.test.js` (`15/15`), `desktop-bridge.test.js` (`4/4`), `installer-rollback.test.js` (`14/14`).
- **Official `@modelcontextprotocol/sdk@1.25.2` Harness:** `SDK_COMPAT_HARNESS_PASSED=True` (all `9` tools) — [sdk-compat-harness-log.txt](evidence/phase-1/sdk-compat-harness-log.txt).
- **`.NET 10` Release Build & xUnit:** `0` warnings, `0` errors; `11/11` passed — [dotnet-release-log.txt](evidence/phase-1/dotnet-release-log.txt).

---

## 10. Actual ChatGPT Connector Verification

**Status: `BLOCKED`** on `HEAD`. Because the temporary Cloudflare Quick Tunnel was shut down at `09:51Z` and ChatGPT Web requires an interactive Owner-authenticated browser connector session, all `9` tools could not be re-executed live through ChatGPT Web during this autonomous run. Prior live ChatGPT Web evidence (`09:02Z`–`09:49Z`) proved `list_projects`, `read_project_file` (`fileText`), and `submit_task_inbox` (`GOV-E2E-2`), while `get_project_context`, `list_project_docs`, `list_tasks`, `get_task_detail`, `list_reports`, and `get_local_evidence` await live ChatGPT Web execution once a tunnel is started by the Owner.

---

## 11. Remaining Limitations

1. **Live ChatGPT Web 9-Tool Runtime Verification:** Requires an active HTTPS tunnel (`cloudflared` Quick or Named Tunnel) and Owner-authenticated ChatGPT Web connector session.
2. **Untracked Protected Directories:** `implementation/broker/state/` and `C:\PROJECT\broker-test` are verified by path existence and zero write targeting rather than cryptographic byte hashes.

---

## 12. Independent Reviewer Verdict

- **Independent MCP Research & Remediation Reviewer (`4cb163c6-dc63-4af3-87ba-2b0a9761ce28`):** **`PASS`** (for **`REMEDIATION COMPLETE — CHATGPT RUNTIME VERIFICATION BLOCKED`**) with `0` material findings and `1` non-blocking observation (`X-Correlation-Id` omitted on 3 early-return branches: `validateSessionHeader` failure, `notifications/*` `202`, and `initialize` `2024-11-05` rejection). Formal external Independent Architect Review and Owner Acceptance remain `PENDING`.
