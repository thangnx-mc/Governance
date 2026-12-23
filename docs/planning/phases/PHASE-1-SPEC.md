# Phase 1 — Core & Desktop MVP Completion Specification

## 1. Identity, Authority, Scope & Excluded Scope

- **Phase ID & Title:** `Phase 1` — Core & Desktop MVP Completion (including `GOV-P1-4` Free-Tier Cloud MCP Connectivity & `P1` Exit Closure)
- **Status:** **`OPEN / NOT COMPLETE — IMPLEMENTATION COMPLETE (1 OPEN RETRY-AFTER FINDING) / AUTOMATED VERIFICATION PASSED / INDEPENDENT REVIEW PASSED / DEPLOYMENT VERIFIED: BLOCKED / RUNTIME VERIFIED: BLOCKED / OWNER ACCEPTED: PENDING`** *(Foundation `GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01`, `GOV-P1-5` accepted; `GOV-P1-0` closed & `FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`; `Phase 1` execution authorized via `DEC-021`; Cloudflare Free serverless architecture & runtime acceptance gate reconciled via `DEC-022`)*
- **Last Updated:** `2026-12-23`
- **Specification Audit Baseline:** `41529b1f0422f8ef46c271c7c87b35136d781319` *(previous audit baseline `765983719cd628dac672bb49959789366e2c384f`)*
- **Purpose:** Complete `Phase 1` (`P1`) autonomously as one Major Phase by implementing `GOV-P1-4` (standard-compatible HTTPS custom MCP connectivity for ChatGPT Web), integrating with accepted `GOV-P1-1..3` / `GOV-P1-5` / `GOV-CUA-INTEGRATION-01` components, verifying MCP security, permissions, and live end-to-end execution, and closing `P1` Exit Review.
- **Completion Boundary:** `Phase 1` ends when `GOV-P1-4` is implemented, tested, and verified (automated unit/integration/negative-security/regression/release-build tests, redacted live ChatGPT Web E2E, and background-only CUA UIA verification), `PHASE-PLAN.md` `P1` Exit Checklist is reconciled, and `reports/p1/PHASE-1-COMPLETION-REPORT.md` + `reports/p1/evidence/phase-1/` are consolidated and pushed to `origin/main` at phase end.
- **Included Scope (Internal Work Packages):**
  - **`WP-1.1` (`GOV-P1-4` HTTPS Custom MCP Connectivity & Health Adapter):** Loopback Streamable HTTP endpoint (`127.0.0.1:<port>/mcp`) reusing `implementation/v2/mcp/src/mcp-gateway.js`, HTTPS exposure adapter (`cloudflared` Quick/Named Tunnel, Tailscale Funnel, or equivalent standard HTTPS infrastructure; OpenAI Secure MCP Tunnel optional; zero ChatGPT subscription-tier constraint), and atomic `mcp-health.json` lifecycle reporting.
  - **`WP-1.2` (Core-Centric Authentication, Permissions & Security Enforcement):** Governance Core-enforced `OAuth 2.1 + PKCE` (`S256`) authorization server, DPAPI + `CurrentUser + SYSTEM` NTFS ACL credential storage, separated read-only (`8` tools) vs. constrained write-only (`submit_task_inbox`) permissions, path jail, `ADR-011` server-owned fields, replay/rate limits, and `25s`/`30s` `TOOL_TIMEOUT` enforcement.
  - **`WP-1.3` (Comprehensive Testing, Live E2E & CUA UIA Verification):** All `6` sequential Node regression suites (`76/76`+ existing tests) + new `P1-4` unit/integration/negative-security/failure-recovery tests, `.NET 10` Release build + xUnit (`11/11`+), redacted live ChatGPT Web E2E (`list_projects`, `read_project_file`, `submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL`), and background-only CUA UIA verification (`ADR-012`).
  - **`WP-1.4` (`P1` Exit Closure & Acceptance Package):** Reconcile `PHASE-PLAN.md` `P1` Exit Checklist, verify protected state untouched, and deliver `reports/p1/PHASE-1-COMPLETION-REPORT.md`.
- **Explicitly Excluded Scope:**
  - Any `Phase 2` work (`GOV-P1-5-FAST-STARTUP`, `GOV-P2-1..7`, `ADR-017` runtime `Orchestrator + Executor`, Hermes/LLM/GGUF downloads) — **`ON HOLD`** (`DEC-013`).
  - Any `Phase 3` or `Phase 4` work (`ADR-014`, `DEC-011`).
  - Reimplementing accepted `GOV-P1-1` (`core/`), `GOV-P1-2` (`evidence-collector.js`), `GOV-P1-3` (`mcp-gateway.js` / `mcp-stdio-server.js`), `GOV-P1-5` (WPF Desktop shell), or `GOV-CUA-INTEGRATION-01` (`governance-cua-mcp-proxy.js`).
  - Reopening `GOV-P1-0` (`P1-0-A` and `P1-0-C` are `NOT_APPLICABLE`, `P1-0-B` and `P1-0-D` are `PASS` via `DEC-020`).
  - Creating alphabetic Major Phase subdivisions (`1A`, `1B`, `2A`, `2B`) — prohibited by `ADR-019`.
- **Existing Accepted P1 Component Integration Map (Reuse Without Reimplementation):**
  - `implementation/v2/core/src/core-store.js`, `project-registry.js`, `task-inbox.js`, `owner-sid.js` (`GOV-P1-1`, `2959ada`, `OWNER APPROVED`).
  - `implementation/v2/core/src/evidence-collector.js` (`GOV-P1-2`, `36c5717`, `OWNER APPROVED`).
  - `implementation/v2/mcp/src/mcp-gateway.js` & `mcp-stdio-server.js` (`GOV-P1-3`, `5b0e74c`, `OWNER APPROVED`) — exports `createMcpGateway`, `TOOL_DEFINITIONS`, `PROTOCOL_VERSION` (`2025-06-18`), and `SUPPORTED_PROTOCOL_VERSIONS` (`2024-11-05`, `2025-03-26`, `2025-06-18` for accepted **stdio** transport). Existing `GOV-P1-3` stdio constants and behavior MUST remain unchanged.
  - `implementation/v2/desktop/bridge/core-desktop-bridge.js` & `Governance.V2.Desktop` (`GOV-P1-5`, `ac48638`, `DEC-016`) — `readMcpStatus(core)` reads `%LOCALAPPDATA%\Governance\v2\mcp-health.json` (`tunnelState`, `connectionHealth`, `lastHeartbeatUtc`, `chatGptWebVerified`) and `systemHealth` requires `chatGptWebVerified === true` + `tunnelState === 'CONNECTED'` + `connectionHealth === 'HEALTHY'`.
  - `implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js` (`GOV-CUA-INTEGRATION-01`, `04e0a5b`, `DEC-008` / `ADR-012`).
- **Explicit Authorization State:** **`OPEN / NOT COMPLETE`** (`IMPLEMENTATION COMPLETE` with `1` open finding `FINDING-P1-RETRY-AFTER-01`; `AUTOMATED VERIFICATION PASSED`; `INDEPENDENT REVIEW PASSED`; `DEPLOYMENT VERIFIED: BLOCKED`; `RUNTIME VERIFIED: BLOCKED`; `OWNER ACCEPTED: PENDING` per `DEC-021` / `DEC-022`). `Phase 2` remains **`ON HOLD`** (`DEC-013`).
- **Relevant Approved Decisions:** `DEC-002`, `DEC-004`–`DEC-008`, `DEC-015`–`DEC-022`, `ADR-002`, `ADR-003`, `ADR-006`–`ADR-009`, `ADR-011`, `ADR-012`, `ADR-016`, `ADR-018` (HTTPS custom MCP + Core-centric access/permission boundaries), `ADR-019` (numeric-only Major Phases).
- **Related Canonical Documents:**
  - [Phase Plan](../PHASE-PLAN.md) | [Roadmap](../ROADMAP.md)
  - [Target Architecture](../../architecture/TARGET-ARCHITECTURE.md) | [Component Boundaries](../../architecture/COMPONENT-BOUNDARIES.md)
  - [MVP Contracts & Connectivity](../../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)
  - [Security and Permission Model](../../architecture/SECURITY-AND-PERMISSION-MODEL.md)
  - [Data and Storage Architecture](../../architecture/DATA-AND-STORAGE-ARCHITECTURE.md)
  - [MCP Access Policy](../../operations/MCP-ACCESS-POLICY.md)
  - [Development Workflow](../../operations/DEVELOPMENT-WORKFLOW.md) | [Documentation Governance](../../operations/DOCUMENTATION-GOVERNANCE.md)
  - [Operating Rules](../../operations/OPERATING-RULES.md) | [Task Contract](../../operations/TASK-CONTRACT.md)
  - [GOV-P1-0 Task Spec (R5)](../GOV-P1-0-TASK-SPEC.md) | [GOV-P1-0 Feasibility Report](../../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md)

---

## 2. Technical Architecture, MCP Transport/Auth & Expected Outcomes

### 2.1 Authoritative Free-Tier Serverless Cloud Architecture (`$0/month` — `DEC-022`)

The authoritative `Phase 1` (`GOV-P1-4`) public MCP architecture uses **FREE-TIER PLATFORMS ONLY (`$0/month` recurring infrastructure cost)**:

1. **Public Remote MCP Endpoint (`implementation/v2/mcp-cloud/` — Cloudflare Workers Free + `workers.dev`):**
   - Exposes Streamable HTTP `/mcp` (`2025-03-26`, `2025-06-18`, `2025-11-25` ONLY; rejects `2024-11-05` fail-closed), `GET /health`, `GET /status`, OAuth 2.1 + PKCE (`S256`) endpoints, and authenticated `/agent/*` coordination endpoints over a free `*.workers.dev` HTTPS hostname.
   - Zero-cost rule: **strictly Cloudflare Workers Free + D1 Free + `workers.dev`**. No Workers Paid, no paid VPS, no purchased custom domain, no Durable Objects, no paid add-ons, and no hidden billing. If Free-tier limits prevent a required capability, report the limitation honestly — never silently enable paid services.
2. **Persistent Cloud Store (Cloudflare D1 Free — `migrations/0001_initial.sql`):**
   - Stores OAuth clients/sessions/codes/refresh-token-hashes/revoked-JTIs, permitted non-sensitive `projects_metadata` & `tasks_metadata`, durable cloud `task_inbox` (`INBOX_PENDING_OWNER_APPROVAL`), ephemeral `local_requests` coordination queue (`30s` TTL), `local_agent_heartbeats`, `cloud_audit_events`, and `daily_quota_counters`.
   - **Never** upload DPAPI secrets, Owner credentials, private local filesystem paths (`rootPath`, `allowedReadRoots`, `docsRoot`, `reportsRoot`), or unrestricted Owner files to D1.
3. **Outbound-Only Windows Local Agent (`implementation/v2/mcp/src/local-agent-client.js`, integrated into `mcp-service-runner.js`):**
   - Initiates **outbound-only `HTTPS`** polling/claiming/syncing to the Worker (`POST /agent/heartbeat`, `POST /agent/requests/claim`, `POST /agent/requests/:id/result`, `POST /agent/sync-metadata`, `GET /agent/inbox`, `POST /agent/inbox/ack`), authenticated with a DPAPI `CurrentUser` + `Owner + SYSTEM` ACL-protected bearer token (`SHA-256` hash in Worker secret `LOCAL_AGENT_TOKEN_HASH`).
   - **Zero inbound public ports** on Windows; **no Cloudflare Tunnel required** for public MCP; **no requirement for the Owner's Windows PC to remain powered on** for cloud-native MCP functionality.
   - Local files, evidence, DPAPI secrets, Owner approval, execution, Desktop Bridge, and private state remain strictly local.
   - *Historical / Local Fallback Note:* The earlier loopback `127.0.0.1:<port>/mcp` + `cloudflared` tunnel server (`implementation/v2/mcp/src/mcp-http-server.js`) remains intact as local-fallback / historical `WP-1.1` implementation, but is **superseded** as the primary public MCP architecture by `implementation/v2/mcp-cloud/` + `local-agent-client.js`.

### 2.2 Nine-Tool Classification Matrix & Offline Local Agent Behavior

| # | Tool Name | Scope | Classification | Execution Location | Behavior When Local Agent Is Offline |
|---|---|---|---|---|---|
| 1 | `list_projects` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`projects_metadata`) | Fully operational |
| 2 | `get_project_context` | `mcp:read` | `HYBRID` | Worker + D1 metadata/counts + optional Local Agent `docsReadme`/`phasePlan` | Returns cloud metadata/counts + `localAgentStatus: 'LOCAL_AGENT_OFFLINE'` |
| 3 | `list_project_docs` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Local Agent | Returns `ok: false, code: 'LOCAL_AGENT_OFFLINE'` |
| 4 | `read_project_file` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Local Agent (`fileText` normalized) | Returns `ok: false, code: 'LOCAL_AGENT_OFFLINE'` |
| 5 | `list_tasks` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`tasks_metadata` + `task_inbox`) | Fully operational |
| 6 | `get_task_detail` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`tasks_metadata` + `task_inbox`) | Fully operational |
| 7 | `list_reports` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Local Agent | Returns `ok: false, code: 'LOCAL_AGENT_OFFLINE'` |
| 8 | `get_local_evidence` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Local Agent | Returns `ok: false, code: 'LOCAL_AGENT_OFFLINE'` |
| 9 | `submit_task_inbox` | `mcp:inbox:write` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`task_inbox`, `INBOX_PENDING_OWNER_APPROVAL`) | Fully operational; queued for Local Agent pull without auto-approval |

### 2.3 Security, OAuth 2.1, Bounds & Health Rules

1. **Streamable HTTP `/mcp`:** Supports `2025-03-26`, `2025-06-18`, and `2025-11-25` ONLY; excludes legacy `2024-11-05` HTTP+SSE (`400` / `-32602`). Preserves `fileText` normalization on `read_project_file` and `get_project_context` for ChatGPT Web compatibility.
2. **OAuth 2.1 + PKCE (`S256`) + Origin/Host/Fetch Metadata:** Mandatory `S256` PKCE, 15m access tokens with mandatory `aud` (`401 INVALID_AUDIENCE`), 7d rotating refresh tokens (hashed in D1), `/oauth/revoke`, mandatory `gov_oauth_sid` cookie equality + CSRF + CSP `form-action 'self' <redirectOrigin>` on `/oauth/authorize`, and strict server-side `Origin`/`Host`/Fetch Metadata validation (no wildcard `*`).
3. **Bounds & Owner Approval Boundary:** `submit_task_inbox` enforces `32 KB` body, `10/min` rate limit, `50` pending cap, `409 DUPLICATE_TASK_ID_CONFLICT`, `ADR-011` server-owned fields, and always lands in `INBOX_PENDING_OWNER_APPROVAL` (cloud can never approve or dispatch). Local reads remain bounded (`read_project_file <= 128 KB`, `get_local_evidence <= 64 KB`, list `<= 200` items, `25s`/`30s` `TOOL_TIMEOUT`).
4. **Health & Adaptive Request Budget:** `mcp-health.json` surfaces `LOCAL_AGENT_ONLINE` and `localAgent` state alongside `SERVICE_RUNNING`/`LOCAL_MCP_HEALTHY`. Local Agent uses adaptive polling (`3s -> 30s` idle), heartbeat piggybacking, and exponential backoff (`5s–300s`) to remain well under the `80,000` req/day safety guard and `100,000` req/day Cloudflare Free quota.

---

## 3. Requirements

### `REQ-P1-001` — Streamable HTTP `/mcp` Adapter & HTTPS Exposure (`WP-1.1`)
- **Requirement ID:** `REQ-P1-001`
- **Statement:** Implement a loopback Streamable HTTP `/mcp` adapter (`127.0.0.1:<port>/mcp`) wrapping `createMcpGateway()` and an HTTPS exposure supervisor (`cloudflared` / Tailscale Funnel / equivalent) without imposing any ChatGPT subscription-tier restriction.
- **Rationale:** ChatGPT Web custom MCP requires a standard-compatible HTTPS endpoint independent of workspace tier (`DEC-020`, `ADR-018`).
- **Implementation Location / Component:** `implementation/v2/mcp/src/` (e.g., `mcp-http-server.js`, `https-tunnel-supervisor.js`, `index.js`).
- **Dependencies:** `GOV-P1-1` (`2959ada`), `GOV-P1-2` (`36c5717`), `GOV-P1-3` (`5b0e74c`), `GOV-P1-0` (`DEC-020`).
- **Required Behavior:** Bind HTTP server strictly to `127.0.0.1:<port>`; serve `POST`/`GET /mcp` JSON-RPC 2.0 for `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` over Streamable HTTP supporting MCP protocol versions **`2025-03-26`, `2025-06-18`, and `2025-11-25` ONLY** (Streamable HTTP was introduced in `2025-03-26`); exclude legacy `2024-11-05` HTTP+SSE transport from `GOV-P1-4` HTTP scope while preserving `GOV-P1-3` stdio behavior and `mcp-gateway.js` constants unchanged; supervise at most one active HTTPS tunnel child process (`Recreate` stop-before-start semantics); keep Gateway `OFF` by default; support optional `openai/tunnel-client` stdio mode without requiring it.
- **Failure Behavior:** Reject non-loopback bind attempts fail-closed; reject `2024-11-05` and any unsupported/non-Streamable-HTTP protocol versions on `/mcp` fail-closed (`400` / `-32602`); reject malformed JSON-RPC (`-32600` / `-32601` / `-32602`); on tunnel spawn failure or unexpected child exit, mark state `TUNNEL_DISCONNECTED` / `ERROR`, bound retries with backoff, and never expose unauthenticated plain HTTP publicly.
- **Security Implications:** Prevents LAN/WAN exposure of the local port, prevents legacy HTTP+SSE protocol downgrade on `/mcp`, prevents duplicate orphan tunnel processes, and enforces `ADR-018` tier independence.
- **Verification Procedure:** Run Node unit/integration tests verifying `127.0.0.1` binding, Streamable HTTP `2025-03-26` and `2025-06-18` acceptance, `2024-11-05` rejection on `/mcp`, preservation of `GOV-P1-3` stdio `mcp-gateway.test.js`, single-instance `Recreate` supervision, and mocked tunnel crash/disconnect recovery.
- **Objective Acceptance Criteria:** `100%` of HTTP `/mcp` protocol (`2025-03-26` / `2025-06-18` pass, `2024-11-05` fail-closed) & supervisor unit/integration tests pass; `GOV-P1-3` stdio tests continue to pass unchanged; binding inspection confirms `127.0.0.1` only; `0` ChatGPT plan-tier checks exist in code.
- **Evidence Artifact Requirements:** Test output log under `reports/p1/evidence/phase-1/` showing command, exit code `0`, and pass counts.

### `REQ-P1-002` — OAuth 2.1 + PKCE, Origin Validation, DNS Rebinding Protection & Secret Security (`WP-1.1` / `WP-1.2`)
- **Requirement ID:** `REQ-P1-002`
- **Statement:** Implement Governance Core-enforced `OAuth 2.1 + PKCE` (`S256`) authentication, server-side HTTP `Origin` / `Host` validation (DNS rebinding protection), and DPAPI + `CurrentUser + SYSTEM` ACL secret persistence on the `/mcp` adapter with zero plaintext secrets in Git, CLI args, URLs, or logs.
- **Rationale:** Public HTTPS and loopback exposure of `/mcp` requires strong per-client authorization and DNS-rebinding/cross-origin defense controlled exclusively by Governance Core (`ADR-018`, `NFR-02`).
- **Implementation Location / Component:** `implementation/v2/mcp/src/` (OAuth 2.1 handler, Origin/Host guard, & DPAPI token store under `%LOCALAPPDATA%\Governance\v2\`).
- **Dependencies:** `REQ-P1-001`, `GOV-P1-1` `owner-sid.js` / store ACL helpers.
- **Required Behavior:** Expose `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize` (requiring explicit local Owner confirmation), `/oauth/token`, `/oauth/revoke`, and `/oauth/register`; require PKCE `S256` (`code_challenge_method=S256`); issue 15-minute access tokens and 7-day rotating refresh tokens; store signing keys and refresh state using Windows DPAPI (`CurrentUser`) with `CurrentUser + SYSTEM` NTFS ACLs; support immediate revocation via `/oauth/revoke` or Gateway stop; sanitize all logs/errors. Validate `Origin` and `Host` server-side on every `/mcp` request (CORS headers alone are NOT sufficient; never use wildcard `*` allowlist): permit non-browser/server-to-server clients omitting `Origin` **only** when authenticated with a valid OAuth 2.1 bearer token and valid `Host` header, while rejecting browser-indicative (`Sec-Fetch-*`) requests lacking a trusted `Origin`. Exact trusted-origin allowlist configuration source (ChatGPT Web origins + active HTTPS tunnel origin) is recorded as a bounded technical decision for `Phase 1` execution.
- **Failure Behavior:** Reject missing/invalid/expired bearer tokens on `/mcp` with HTTP `401` + `WWW-Authenticate` metadata; reject untrusted, unauthorized, malformed, or browser-missing/`null` `Origin` and hostile `Host`/`Origin` DNS-rebinding combinations fail-closed (`403 FORBIDDEN_ORIGIN` / `403 FORBIDDEN_HOST`) without granting unauthenticated MCP access; reject `plain` or missing PKCE, replayed authorization codes, or invalid `redirect_uri` with `400 invalid_grant` / `invalid_request`; fail closed if DPAPI or NTFS ACL verification fails (`AUTH_STORAGE_ERROR`).
- **Security Implications:** Prevents unauthorized external callers, token replay/interception, cross-origin browser attacks, and DNS-rebinding attacks against loopback `127.0.0.1:<port>/mcp`, and protects credentials at rest against other OS users.
- **Verification Procedure:** Run automated OAuth 2.1 + PKCE tests (valid flow, missing/expired token, `plain` PKCE rejection, code replay, token rotation, `/oauth/revoke`), Origin/DNS-rebinding positive and negative tests (trusted Origin, untrusted Origin, malformed Origin, missing Origin [authenticated non-browser vs. unauthenticated/browser-indicative], and hostile `Host`/`Origin` combinations), ACL inspection, and secret-scan over `git diff`, CLI args, URLs, and logs.
- **Objective Acceptance Criteria:** `100%` of OAuth/PKCE and all `5` Origin/DNS-rebinding test cases pass; `git diff` and test logs contain `0` plaintext tokens, DPAPI blobs, or session cookies; ACL check confirms `CurrentUser + SYSTEM` only.
- **Evidence Artifact Requirements:** OAuth test log and secret-scan output under `reports/p1/evidence/phase-1/`.

### `REQ-P1-003` — Core-Centric Permission Separation, Tool Schema Enforcement & Prohibited Capabilities (`WP-1.2`)
- **Requirement ID:** `REQ-P1-003`
- **Statement:** Enforce Governance Core as sole authority over MCP tool authorization, strictly separating the `8` read-only tools from constrained write-only `submit_task_inbox`, with zero unrestricted filesystem, terminal, process, or arbitrary execution access.
- **Rationale:** Satisfies `ADR-018`, `MCP-ACCESS-POLICY.md`, and `COMPONENT-BOUNDARIES.md` least-privilege invariants.
- **Implementation Location / Component:** `implementation/v2/mcp/src/mcp-gateway.js` (reused) + HTTP adapter scope/permission middleware.
- **Dependencies:** `GOV-P1-3` (`5b0e74c`), `REQ-P1-002`.
- **Required Behavior:** Expose only the `9` allowlisted tools (`list_projects`, `get_project_context`, `list_project_docs`, `read_project_file`, `list_tasks`, `get_task_detail`, `list_reports`, `get_local_evidence`, `submit_task_inbox`); require read scope (`mcp:read`) for the 8 read-only tools and write scope (`mcp:inbox:write`) for `submit_task_inbox`; validate all tool arguments strictly (`additionalProperties: false`); route `submit_task_inbox` strictly to Core Task Inbox (`INBOX_PENDING_OWNER_APPROVAL` — never auto-executing or approving).
- **Failure Behavior:** Reject unknown tool names (`-32601`), read-only token calling `submit_task_inbox` (`403 INSUFFICIENT_SCOPE`), unknown/extra fields (`VALIDATION_FAILED`), or any attempt to call Desktop approval/rejection operations (`tasks.approve`/`tasks.reject` never exposed via MCP).
- **Security Implications:** Eliminates privilege escalation from remote MCP clients into arbitrary file writes, deletion, shell execution, or Owner approval bypass.
- **Verification Procedure:** Run negative security tests attempting unknown tool invocation, arbitrary file write/delete, command execution, insufficient-scope `submit_task_inbox`, and extra-property injection.
- **Objective Acceptance Criteria:** `100%` of negative security tests fail closed with expected error codes (`403` / `-32601` / `VALIDATION_FAILED`); `tools/list` returns exactly `9` tools (`8` `readOnlyHint: true`, `1` `submit_task_inbox`).
- **Evidence Artifact Requirements:** Negative security test results under `reports/p1/evidence/phase-1/`.

### `REQ-P1-004` — Path Jail, `ADR-011` Server-Owned Fields, Replay/Rate Limits & Deterministic Timeouts (`WP-1.2`)
- **Requirement ID:** `REQ-P1-004`
- **Statement:** Preserve `GOV-P1-3` path jail, `ADR-011` server-owned Task Inbox metadata, payload/rate/pending caps, duplicate/conflict handling, and `25 s`/`30 s` `TOOL_TIMEOUT` bounds across the `/mcp` HTTPS adapter.
- **Rationale:** Ensures remote HTTP MCP calls uphold identical Core safety and boundedness invariants as local stdio MCP (`ADR-011`, `MVP-CONTRACTS-AND-CONNECTIVITY.md`).
- **Implementation Location / Component:** `implementation/v2/mcp/src/` + `implementation/v2/core/src/` (reused without weakening Core invariants).
- **Dependencies:** `GOV-P1-1`, `GOV-P1-3`, `REQ-P1-001`, `REQ-P1-003`.
- **Required Behavior:** Enforce `allowedReadRoots` + symlink-escape/dangling-symlink/prohibited-path blocking; cap `read_project_file` at `128 KB`, `get_local_evidence` log tails at `64 KB`, list responses at `200` items, and `submit_task_inbox` body at `32 KB` / `10` per min / `50` pending; derive `submissionSource` (`chatgpt-web-https` or `chatgpt-web-oauth`), `submittedBy` (verified OAuth subject or `"UNKNOWN_ACTOR"`), `submittedAtUtc`, and `status = "INBOX_PENDING_OWNER_APPROVAL"` server-side; handle `(projectId, taskId)` identical-hash replay idempotently (`200 OK`) and conflicting-hash as `409 DUPLICATE_TASK_ID_CONFLICT`; enforce `25 s` default / `30 s` max tool timeout (`TOOL_TIMEOUT`).
- **Failure Behavior:** Reject caller-supplied server-owned fields with `400 VALIDATION_FAILED` (`FORBIDDEN_SERVER_OWNED_FIELD`); return `TOOL_TIMEOUT` immediately on deadline expiry with cooperative `AbortSignal`; return `413`/`429`/`409` or structured MCP error on payload/rate/conflict breaches.
- **Security Implications:** Prevents path traversal, symlink escape, actor/timestamp spoofing, inbox flooding, and hung requests.
- **Verification Procedure:** Run automated tests for path jail/symlink escape, `FORBIDDEN_SERVER_OWNED_FIELD`, `32 KB`/`10/min`/`50`-pending limits, idempotency vs. `409` conflict, and `TOOL_TIMEOUT` cancellation.
- **Objective Acceptance Criteria:** `100%` of path-jail, `ADR-011`, rate/size/conflict, and timeout tests pass without modifying `implementation/v2/core/src/` invariants.
- **Evidence Artifact Requirements:** Test log under `reports/p1/evidence/phase-1/`.

### `REQ-P1-005` — Health Reporting (`mcp-health.json`), Desktop Integration & Failure Recovery (`WP-1.1` / `WP-1.3`)
- **Requirement ID:** `REQ-P1-005`
- **Statement:** Publish atomic MCP adapter & tunnel health state to `%LOCALAPPDATA%\Governance\v2\mcp-health.json` so `core-desktop-bridge.js` and `GovernanceV2Desktop.exe` accurately surface `CONNECTED`, `DISCONNECTED`, `ERROR`, `UNKNOWN`, and `chatGptWebVerified` states and recover deterministically on failures.
- **Rationale:** Satisfies `USER-EXPERIENCE-PRINCIPLES.md` honest status representation and `GOV-P1-5-R2` end-to-end health semantics.
- **Implementation Location / Component:** `implementation/v2/mcp/src/` (health writer), `implementation/v2/desktop/bridge/core-desktop-bridge.js` (verify/update only if contract extension needed), `Governance.V2.Desktop` (MCP Status / Dashboard views).
- **Dependencies:** `GOV-P1-5` (`ac48638`), `REQ-P1-001`.
- **Required Behavior:** Atomically write `mcp-health.json` (`tunnelState`, `connectionHealth`, `lastHeartbeatUtc`, `chatGptWebVerified`, `transportMode`) on start, heartbeat, disconnect, stop, and error; preserve `systemHealth = HEALTHY` requirement (`runtimeState === PRESENT && gatewayConfigured && tunnelState === CONNECTED && connectionHealth === HEALTHY && chatGptWebVerified === true`); keep `systemHealth = UNKNOWN` when `chatGptWebVerified !== true` and `DEGRADED` on errors; support bounded reconnect/restart without orphan processes.
- **Failure Behavior:** On tunnel drop, auth error, or child crash, set `tunnelState = 'TUNNEL_DISCONNECTED'` or `'ERROR'` (never `'CONNECTED'`), clean up child processes, and allow manual/bounded restart.
- **Security Implications:** Prevents false-healthy UI status when external connectivity or verification is absent or degraded.
- **Verification Procedure:** Run `desktop-bridge.test.js` + new failure/recovery tests simulating tunnel drop, malformed `mcp-health.json`, unverified `chatGptWebVerified=false`, and restart cleanup.
- **Objective Acceptance Criteria:** `desktop-bridge.test.js` (`100%` pass) and failure-recovery tests confirm accurate `systemHealth` transitions (`UNKNOWN` / `DEGRADED` / `HEALTHY`) and zero orphan processes.
- **Evidence Artifact Requirements:** Bridge + recovery test output under `reports/p1/evidence/phase-1/`.

### `REQ-P1-006` — Automated Unit, Integration, Negative Security, Regression & Release Build Verification (`WP-1.3`)
- **Requirement ID:** `REQ-P1-006`
- **Statement:** Execute and pass all existing Governance v2 sequential Node regression suites, new `P1-4` unit/integration/negative-security/failure-recovery tests, `.NET 10` Release build, and `.NET 10` xUnit tests inside the controlled test workspace.
- **Rationale:** Ensures `GOV-P1-4` introduces zero regressions across `P1-1..3`, `P1-5`, and CUA proxy components (`DEVELOPMENT-WORKFLOW.md` §8).
- **Implementation Location / Component:** `implementation/v2/mcp/test/`, `implementation/v2/desktop/test/`, `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/`, `implementation/v2/core/test/`, `implementation/v2/cua-prototype/test/`.
- **Dependencies:** `REQ-P1-001`–`REQ-P1-005`.
- **Required Behavior:** Confine all Node test temp artifacts to `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\` (using `controlled-workspace.js`); run all `6` sequential Node suites + new `P1-4` tests + `dotnet build -c Release` + `dotnet test -c Release --no-build`.
- **Failure Behavior:** Any non-zero exit code, skipped/relaxed assertion, or temp-file leak to `os.tmpdir()` fails verification and triggers autonomous diagnosis and remediation before completion.
- **Security Implications:** Verifies regression safety of core store, evidence collector, CUA proxy, and Desktop bridge alongside new MCP auth/HTTP code.
- **Verification Procedure:** Run the exact command sequence in Section 7 and record exact pass/fail counts and exit codes.
- **Objective Acceptance Criteria:** Exit code `0` on every suite (`76/76`+ existing sequential Node tests + `100%` new `P1-4` tests, `11/11`+ xUnit tests, clean `Release` build, `0` leaks outside controlled test workspace).
- **Evidence Artifact Requirements:** Raw test logs and command summary under `reports/p1/evidence/phase-1/`.

### `REQ-P1-007` — Live ChatGPT Web E2E & Background-Only CUA UIA Verification (`WP-1.3`)
- **Requirement ID:** `REQ-P1-007`
- **Statement:** Verify live ChatGPT Web ↔ Governance MCP HTTPS end-to-end connectivity (`list_projects`, `read_project_file`, `submit_task_inbox`) and verify via background-only CUA UIA (`ADR-012`) that the submitted task appears in Governance Desktop as `INBOX_PENDING_OWNER_APPROVAL` without auto-executing or auto-approving.
- **Rationale:** Proves real ChatGPT Web integration (`GOV-P1-4`) rather than local loopback mocks alone (`MCP-ACCESS-POLICY.md` §1).
- **Implementation Location / Component:** Live `GOV-P1-4` MCP HTTPS adapter + `GovernanceV2Desktop.exe` + `governance-cua-background` (`ADR-012`).
- **Dependencies:** `REQ-P1-001`–`REQ-P1-006`, Owner participation for live ChatGPT Web connector session if required.
- **Required Behavior:** Connect ChatGPT Web custom MCP connector to Governance's live HTTPS `/mcp` URL (using an isolated `--data-dir` or dedicated test inbox if needed to protect live Owner `inbox.json`); invoke read-only `list_projects` and `read_project_file`, then `submit_task_inbox`; verify `mcp_tool_invoked` audit entry and `INBOX_PENDING_OWNER_APPROVAL` visibility in Governance Desktop via background-only CUA UIA (`--mode background-only`, zero foreground activation, Owner approval buttons not clicked); redact all tokens/URLs/cookies before recording evidence.
- **Failure Behavior:** If ChatGPT Web connection fails, OAuth consent fails, or Desktop does not display the pending item, fail closed (`NOT VERIFIED` / `FAIL`), capture diagnostics without secrets, remediate or escalate per Section 8, and never claim E2E pass from local tests or external demos (`SUHUL MCP Test`).
- **Security Implications:** Confirms real-world OAuth 2.1 consent, `ADR-011` server-owned metadata, and non-auto-execution while protecting Owner's foreground workspace and credentials.
- **Verification Procedure:** Execute live ChatGPT Web E2E session + background-only CUA UIA inspection + secret-redaction check on captured traces/screenshots.
- **Objective Acceptance Criteria:** Redacted E2E trace confirms `list_projects`, `read_project_file`, and `submit_task_inbox` succeeded; Desktop UIA/audit confirms `INBOX_PENDING_OWNER_APPROVAL` (`submittedBy` / `submittedAtUtc` server-owned); CUA audit confirms `0` foreground activations and `0` approval clicks; `0` secrets in artifacts.
- **Evidence Artifact Requirements:** Redacted E2E log/screenshot + CUA audit JSONL summary under `reports/p1/evidence/phase-1/`.

### `REQ-P1-008` — Protected-State Preservation, `P1` Exit Closure & Complete Acceptance Package (`WP-1.4`)
- **Requirement ID:** `REQ-P1-008`
- **Statement:** Verify frozen legacy v1, live Broker `33704`, `implementation/broker/state/`, and `C:\PROJECT\broker-test` remain untouched, reconcile `PHASE-PLAN.md` `P1` Exit status, and deliver the complete `Phase 1` acceptance package (`reports/p1/PHASE-1-COMPLETION-REPORT.md`).
- **Rationale:** Satisfies `DEC-003`, `ADR-004`, `DEC-015`, `DOCUMENTATION-GOVERNANCE.md`, and `DEVELOPMENT-WORKFLOW.md` §§7–8.
- **Implementation Location / Component:** `docs/planning/PHASE-PLAN.md`, `docs/README.md`, `reports/p1/PHASE-1-COMPLETION-REPORT.md`, `reports/p1/evidence/phase-1/`.
- **Dependencies:** `REQ-P1-001`–`REQ-P1-007`.
- **Required Behavior:** Confirm `git diff` has zero changes under frozen legacy v1 `implementation/` (`implementation/broker/`, legacy Desktop); confirm `implementation/broker/state/` and `C:\PROJECT\broker-test` exist and were not targeted by any write/test command; reconcile `PHASE-PLAN.md` (marking `GOV-P1-4` implemented/tested and `P1` Exit ready for review/acceptance — **never** self-marking `OWNER APPROVED`); assemble the 9-item acceptance package (Section 9) with `REQ-P1-001`..`REQ-P1-008` 1:1 traceability matrix; push one consolidated commit at Phase completion.
- **Failure Behavior:** If any protected path was modified or any requirement lacks observed evidence, halt Phase push, record exact failure/limitation, and remediate or escalate before reporting completion.
- **Security Implications:** Prevents silent corruption of production v1 Broker state, `broker-test`, or unapproved self-certification.
- **Verification Procedure:** Run `git status --short`, `git diff --name-status` against baseline SHA, protected-path existence/process checks, Markdown link + UTF-8 checks, and post-push `HEAD == origin/main` check.
- **Objective Acceptance Criteria:** `0` unauthorized changes in legacy v1 `implementation/`; `100%` of 9 acceptance package items present; `8/8` `REQ-P1-*` rows populated with observed evidence; `0` broken links / UTF-8 errors; `HEAD == origin/main` and clean tracked working tree.
- **Evidence Artifact Requirements:** `reports/p1/PHASE-1-COMPLETION-REPORT.md` + `reports/p1/evidence/phase-1/` artifacts.

---

## 4. Dependencies, Entry Criteria, Authorization Gate & Blocking Conditions

### 4.1 Entry Criteria
1. **Completed & Owner-Accepted Prerequisites:**
   - `GOV-P1-1` (`2959ada`, `DEC-005`), `GOV-P1-2` (`36c5717`, `DEC-006`), `GOV-P1-3` (`5b0e74c`, `DEC-007`), `GOV-CUA-INTEGRATION-01` (`04e0a5b`, `DEC-008`), `GOV-P1-5` (`ac48638`, `DEC-016`), and `GOV-P1-0` (`FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`).
2. **Authoritative Baseline Verified:** Clean `HEAD == origin/main` recorded at execution start, `implementation/broker/state/` and `C:\PROJECT\broker-test` present, and `DEC-015` ordering respected (`Phase 1` completes before `Phase 2` begins).

### 4.2 Execution Authorization Gate
- **Gate:** Explicit Owner authorization of **`Phase 1`** (`PHASE-1-SPEC.md`) recorded in Git / chat directive. Specification audit readiness (`READY FOR OWNER AUTHORIZATION`) does **not** grant implementation authorization.

### 4.3 Blocking Conditions
Execution MUST stop and escalate if any of the following occurs:
1. Missing explicit Owner authorization for `Phase 1`.
2. Required HTTPS exposure or OAuth flow cannot operate without a paid service, custom domain purchase, or router port-forwarding not approved by Owner.
3. ChatGPT Web blocks all documented standard-compatible HTTPS custom MCP modes (`cloudflared`, Tailscale Funnel, or equivalent) during `REQ-P1-007`.
4. Any security boundary, Core authority rule, or protected-state integrity is at risk.

---

## 5. Implementation Boundaries & Autonomous Phase Execution Contract

### 5.1 File & Operational Boundaries
- **Agent May Change:** `implementation/v2/mcp/` (HTTP adapter, OAuth 2.1 + PKCE, HTTPS tunnel supervisor, tests), `implementation/v2/desktop/bridge/core-desktop-bridge.js` & Desktop MCP Status UI/tests only if required for `REQ-P1-005`, `docs/planning/PHASE-PLAN.md` / `docs/README.md` (`P1` Exit reconciliation), and `reports/p1/` completion evidence.
- **Must Remain Unchanged:** `implementation/v2/core/` authorization/validator/path-jail invariants, frozen legacy v1 `implementation/` (`implementation/broker/`, legacy Desktop), `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `%LOCALAPPDATA%\Governance\v2\inbox.json` (use isolated `--data-dir` for tests/E2E unless Owner explicitly authorizes live inbox test), and `PHASE-2-SPEC.md` (`DEC-013`).
- **Prohibited Operations:** Printing/logging/committing secrets, copying unverified security assumptions from public MCP demos, enabling unrestricted fs/terminal/process access, binding non-loopback ports, starting `Phase 2`, or pushing intermediate commits to `origin/main`.
- **Allowed Internal Refactoring:** Helper extraction inside `implementation/v2/mcp/` preserving existing `GOV-P1-3` stdio behavior and tool contracts.

### 5.2 Autonomous Phase Execution Contract (`DEC-019`, `ADR-016`)
Once the Owner authorizes `Phase 1`, the Agent executes the entire Phase autonomously without asking the Owner to break it into subtasks:
1. **Determining the Authoritative Specification:** `PHASE-1-SPEC.md` (Tier 5) is the execution contract for `Phase 1`, governed by `PRODUCT-REQUIREMENTS.md` (Tier 1), `MVP-CONTRACTS-AND-CONNECTIVITY.md` & `SECURITY-AND-PERMISSION-MODEL.md` (Tier 2), `ADR-INDEX.md` & `DECISION-LOG.md` (Tier 3), `PHASE-PLAN.md` (Tier 4), and `DEVELOPMENT-WORKFLOW.md` / `DOCUMENTATION-GOVERNANCE.md` (Tier 6).
2. **Resolving Conflicts Between Documents:** Resolve using the 7-tier hierarchy (`DOCUMENTATION-GOVERNANCE.md` §3) and chronological Owner decisions (`DECISION-LOG.md`, e.g., `DEC-020` / `ADR-018` supersede `ADR-008` in part). If a genuine conflict remains irreconcilable within approved ADRs/DECs, stop and escalate per Section 8.
3. **Executing Work Packages in Dependency Order:** Execute `WP-1.1` → `WP-1.2` → `WP-1.3` → `WP-1.4` in strict dependency order (`REQ-P1-001`..`005` → `REQ-P1-006` → `REQ-P1-007` → `REQ-P1-008`), maintaining local-only checkpoints (no intermediate remote pushes).
4. **Handling Implementation Failures & Corrective Iterations:** Diagnose root cause via failing test/build output, fix implementation defects autonomously, and re-run affected + regression suites until passing. If the same fix fails twice or hits a design ambiguity, return to Plan Mode (`enter_plan_mode`) before trying a third approach.
5. **Requirement Completion Rule:** A `REQ-P1-*` item is complete **only** when its implementation exists, its exact Verification Procedure (Section 7) has executed after the final edit with observed exit code `0`, all Objective Acceptance Criteria are met, and its Evidence Artifact is saved under `reports/p1/evidence/phase-1/`.
6. **Preventing Unauthorized Scope Expansion:** Never add features outside `WP-1.1`–`WP-1.4`, never touch `Phase 2` (`DEC-013`), and never weaken Core/path-jail/OAuth/ACL rules.
7. **Preserving Production Data & Protected State:** Run all automated tests inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\` (`controlled-workspace.js`) and run live E2E against an isolated `--data-dir` unless Owner explicitly requests otherwise. Never write to `implementation/broker/state/` or `C:\PROJECT\broker-test`.
8. **Recording Decisions & Evidence:** Record exact commands, exit codes, pass/fail counts, baseline/final SHAs, and redacted logs/traces under `reports/p1/evidence/phase-1/` and `reports/p1/PHASE-1-COMPLETION-REPORT.md`.
9. **Handling Missing Information or Genuine Owner-Only Decisions:** Continue autonomously for all technical choices already bounded by `PHASE-1-SPEC.md` (e.g., `cloudflared` Quick Tunnel as zero-cost default). Stop and request Owner input **only** when encountering a Section 4.3 blocker or Section 8.3 escalation trigger (including Owner-in-the-loop ChatGPT Web connector pairing/consent during `REQ-P1-007` if an interactive browser session is required).
10. **Producing the Final Acceptance Package:** Assemble all 9 mandatory items in Section 9, run final verification after the last edit, create one consolidated Phase commit, push once to `origin/main`, and verify `HEAD == origin/main` and clean working tree.

---

## 6. Objective Acceptance Criteria & Phase Exit Criteria

### 6.1 Per-Requirement Acceptance Criteria
- `REQ-P1-001`: Loopback `127.0.0.1:<port>/mcp` Streamable HTTP adapter (`2025-03-26`, `2025-06-18`, & `2025-11-25` accepted; `2024-11-05` rejected on `/mcp`; `GOV-P1-3` stdio preserved) + single-instance HTTPS tunnel supervisor pass `100%` of protocol/supervisor tests with `0` tier restrictions.
- `REQ-P1-002`: `OAuth 2.1 + PKCE (S256)` endpoints, 15m/7d token lifecycle, `/oauth/revoke`, DPAPI + `CurrentUser + SYSTEM` ACLs, and all `5` Origin/DNS-rebinding validation tests (trusted, untrusted, malformed, missing, hostile `Host`/`Origin`) pass `100%` with `0` leaked secrets.
- `REQ-P1-003`: `9`-tool allowlist, `mcp:read` vs `mcp:inbox:write` separation, and denial of unknown tools/fs writes/deletes/shell exec pass `100%` of negative security tests.
- `REQ-P1-004`: Path jail, symlink blocking, `ADR-011` `FORBIDDEN_SERVER_OWNED_FIELD`, `32 KB`/`10/min`/`50`-pending caps, `409` conflict, and `25s`/`30s` `TOOL_TIMEOUT` pass `100%` of tests.
- `REQ-P1-005`: `mcp-health.json` atomic updates and `core-desktop-bridge.js` `systemHealth` (`UNKNOWN`/`DEGRADED`/`HEALTHY`) + disconnect/restart recovery pass `100%` of tests.
- `REQ-P1-006`: All `6` sequential Node regression suites (`76/76`+), new `P1-4` tests, `.NET 10` Release build, and xUnit (`11/11`+) exit `0` inside controlled test workspace.
- `REQ-P1-007`: Redacted live ChatGPT Web E2E (`list_projects`, `read_project_file`, `submit_task_inbox`) and background-only CUA UIA `INBOX_PENDING_OWNER_APPROVAL` visibility check pass with `0` secrets and `0` foreground/approval violations.
- `REQ-P1-008`: Protected state untouched (`0` legacy v1 changes), `PHASE-PLAN.md` reconciled, `9/9` acceptance package items delivered, `HEAD == origin/main`, clean working tree.

### 6.2 Formal Phase Exit & Closure Distinction (`DEC-022` Status Semantics)

These seven states are **strictly distinct and non-interchangeable**:
1. **`IMPLEMENTATION COMPLETE`:** Code implementation is complete (currently **satisfied** for `mcp-cloud/` and `local-agent-client.js`, with `1` open finding `FINDING-P1-RETRY-AFTER-01`).
2. **`AUTOMATED VERIFICATION PASSED`:** Recorded automated unit, integration, SDK, and regression suites pass (`109/109` Node, `11/11` `.NET 10` xUnit).
3. **`INDEPENDENT REVIEW PASSED`:** Independent reviewer/architect verified committed code/evidence (`PASS` on `5627515`, subject to resolving `FINDING-P1-RETRY-AFTER-01` and runtime gates).
4. **`DEPLOYMENT VERIFIED`:** Actual Cloudflare Workers Free + D1 Free deployment and public endpoints verified (`BLOCKED` — pending Owner `wrangler login`, D1 creation, secrets, and `wrangler deploy`).
5. **`RUNTIME VERIFIED`:** Actual ChatGPT Web custom MCP connector integration across all 9 tools, Local Agent lifecycle/sync, offline/recovery, and Free-tier soak verified with live evidence (`BLOCKED` — pending deployment & Owner pairing).
6. **`OWNER ACCEPTED`:** Explicit Owner acceptance recorded in Git / `DECISION-LOG.md` (`PENDING`).
7. **`PHASE COMPLETE`:** Every required exit criterion (`GATE-P1-A`–`GATE-P1-G`) is evidenced and `OWNER ACCEPTED` exists. **Current `Phase 1` status is `OPEN / NOT COMPLETE`.**

### 6.3 Authoritative Phase 1 MCP Runtime Acceptance Matrix (`GATE-P1-A`–`GATE-P1-G`)

| Requirement ID | Expected Behavior | Verification Method | Required Evidence | Current Status | Explicit Blocker |
|---|---|---|---|---|---|
| **`GATE-P1-A`** *(Cloud Deployment)* | Actual Cloudflare Workers Free deployment (`workers.dev`), D1 Free DB + `0001_initial.sql` applied, `/health` & `/status` accurate, OAuth discovery live, `$0/month` Free plan verified (no paid resources). | `wrangler whoami`, `wrangler d1 info`, `curl` to `https://<worker>.workers.dev/health`, `/.well-known/oauth-authorization-server`. | Redacted deployment log, `GET /health` & `GET /status` JSON, Free-plan verification. | `BLOCKED` | Requires Owner `wrangler login`, D1 DB creation, `wrangler secret put`, `wrangler deploy`. |
| **`GATE-P1-B`** *(Actual ChatGPT MCP Integration)* | ChatGPT Web connects via `workers.dev`, completes OAuth 2.1 + PKCE consent, lists and invokes **all 9 tools** (`list_projects`, `get_project_context`, `list_project_docs`, `read_project_file`, `list_tasks`, `get_task_detail`, `list_reports`, `get_local_evidence`, `submit_task_inbox`). Local SDK harness does NOT substitute. | Live ChatGPT Web custom MCP connector session exercising all 9 tools. | Redacted ChatGPT Web session trace/screenshots recording the actual result of all 9 tool invocations. | `BLOCKED` | Pending `GATE-P1-A` deployment & Owner ChatGPT Web pairing. |
| **`GATE-P1-C`** *(Local Agent Integration)* | Local Agent starts/stops via `mcp-service-runner.js`, syncs metadata & cloud inbox, serves local file/doc/report/evidence tools through live ChatGPT Web, preserves idempotency & mandatory Owner approval (`INBOX_PENDING_OWNER_APPROVAL`). | Service runner + live ChatGPT Web tool calls + local Desktop/Core inbox inspection. | `mcp-health.json` (`LOCAL_AGENT_ONLINE`), Core `inbox.json` + `audit.jsonl` showing `INBOX_PENDING_OWNER_APPROVAL`. | `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` | Local service integration passed (`4/4`); live ChatGPT-to-Local-Agent E2E pending `GATE-P1-A`/`B`. |
| **`GATE-P1-D`** *(Offline & Recovery Behavior)* | Stop/disconnect Windows Local Agent -> cloud-native tools (`list_projects`, `list_tasks`, `get_task_detail`, `submit_task_inbox`) stay operational; local-dependent tools return `LOCAL_AGENT_OFFLINE`; restore Local Agent -> reconnects, syncs, and recovers without manual data repair. | Stop Local Agent service, invoke cloud-native & local tools from ChatGPT Web, restart service, re-verify sync & local tools. | Redacted ChatGPT Web trace during offline & after recovery + `mcp-health.json` / D1 sync logs. | `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` | Offline/reconnect automated tests passed; live ChatGPT runtime test pending `GATE-P1-A`/`B`. |
| **`GATE-P1-E`** *(Security & Governance)* | OAuth `aud`/PKCE/CSRF/`gov_oauth_sid`/Origin/Host/scopes enforced; path traversal & private path/secret leakage to D1 blocked; DPAPI + ACL enforced; no arbitrary fs/terminal/exec; `submit_task_inbox` never approves/dispatches (`INBOX_PENDING_OWNER_APPROVAL` only); `FINDING-P1-RETRY-AFTER-01` resolved. | Automated negative security suite + live OAuth/scope verification + `FINDING-P1-RETRY-AFTER-01` remediation test. | Security test logs + `0` secret scan hits + `FINDING-P1-RETRY-AFTER-01` fix & test log. | `PARTIAL — 1 OPEN FINDING` | `FINDING-P1-RETRY-AFTER-01` (`OPEN`) + live OAuth runtime verification pending `GATE-P1-A`/`B`. |
| **`GATE-P1-F`** *(Free-Tier Sustainability)* | Official Cloudflare Free limits documented (`100k` req/day, `10 ms` CPU, `5M` D1 reads/day, `100k` D1 writes/day; no fabricated Free-plan SLA); simulated vs measured production usage compared across idle/normal/busy + quota exhaustion/recovery over a **24–72 hour** sustained soak. | 24–72h live Worker + Local Agent soak inspecting Cloudflare Worker/D1 analytics & `GET /status` `dailyQuota`. | 24–72h soak telemetry report (Worker reqs, CPU, D1 reads/writes, quota behavior). | `SIMULATED PASSED` / `PRODUCTION SOAK BLOCKED` | 24h simulation passed (`~2,904`–`4,174` req/day); 24–72h live soak pending `GATE-P1-A`. |
| **`GATE-P1-G`** *(Final Acceptance)* | `GATE-P1-A`–`GATE-P1-F` all `PASS`, zero unresolved critical/high findings, evidence committed, Independent Architect Review `PASS`, and explicit Owner acceptance recorded. | Independent Architect review of committed evidence + Owner sign-off in `DECISION-LOG.md`. | Updated `PHASE-1-COMPLETION-REPORT.md` + Architect review + Owner `DEC-0xx` decision. | `BLOCKED / PENDING` | Pending `GATE-P1-A`–`GATE-P1-F`, Architect Review, and Owner Acceptance. |

### 6.4 Open Unresolved Implementation Finding (`FINDING-P1-RETRY-AFTER-01`)

- **Status:** **`OPEN — REQUIRES REMEDIATION & AUTOMATED TESTS`** *(Identified during independent review of `GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02` at `5627515`)*
- **Description:** The Cloud Worker (`implementation/v2/mcp-cloud/src/worker.js`) returns `HTTP 429` (`QUOTA_EXHAUSTED`) with `Retry-After: 3600` (1 hour). However, `implementation/v2/mcp/src/local-agent-client.js` computes the retry delay as `Math.min(errorMaxBackoffMs, err.retryAfterMs || errorMaxBackoffMs)` where `errorMaxBackoffMs` defaults to `300,000 ms` (5 minutes). This caps the server's requested 3,600-second delay to 5 minutes, which can cause repeated quota-exhausted requests before the server's requested recovery time.
- **Required Action:** Preserve `err.retryAfterMs` up to a safe `Retry-After` ceiling (or honor `Retry-After` directly without truncating to 5 minutes) and add automated tests verifying `Retry-After: 3600` behavior. **Do not mark as fixed until implemented and tested.**

---

## 7. Comprehensive Testing, Verification & Evidence Matrix

| Test Category | Exact Scope & Commands | Mapping |
|---|---|---|
| **1. Unit Tests** | Streamable HTTP JSON-RPC parser (`2025-03-26` / `2025-06-18` pass, `2024-11-05` rejected on `/mcp`), PKCE `S256`, token TTL/rotation, Origin/Host parser, scope enforcement, `mcp-health.json` writer (`node --test implementation/v2/mcp/test/*.test.js`). | `REQ-P1-001`, `REQ-P1-002`, `REQ-P1-003`, `REQ-P1-004`, `REQ-P1-005`, `REQ-P1-006` |
| **2. Integration Tests** | Live loopback `127.0.0.1:<port>/mcp` + `OAuth 2.1` + `Origin` guard + `createMcpGateway()` + `Core` Store + `core-desktop-bridge.js` (`desktop-bridge.test.js`). | `REQ-P1-001`, `REQ-P1-002`, `REQ-P1-005`, `REQ-P1-006` |
| **3. End-to-End (E2E) Tests** | Redacted end-to-end tool workflow (`list_projects`, `read_project_file`, `submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL` in Core Store & audit log) against isolated `--data-dir`. | `REQ-P1-007` |
| **4. Negative Security Tests** | Unauthenticated `/mcp`, `plain` PKCE, replayed code, untrusted/malformed/browser-missing `Origin`, hostile `Host`/`Origin` DNS-rebinding pairs, `mcp:read` calling `submit_task_inbox`, unknown tools, `2024-11-05` on `/mcp`, path traversal/symlink escape, `FORBIDDEN_SERVER_OWNED_FIELD`, `409` conflict, `32 KB`/`10/min` limits, non-loopback bind rejection. | `REQ-P1-001`, `REQ-P1-002`, `REQ-P1-003`, `REQ-P1-004`, `REQ-P1-006` |
| **5. Regression Tests** | Sequential Node suites: `node --test implementation/v2/cua-prototype/test/cua-proxy.test.js`; `node --test implementation/v2/core/test/core-foundation.test.js`; `node --test implementation/v2/core/test/evidence-collector.test.js`; `node --test implementation/v2/mcp/test/mcp-gateway.test.js`; `node --test implementation/v2/desktop/test/desktop-bridge.test.js`; `node --test implementation/v2/desktop/test/installer-rollback.test.js`; plus `.NET 10` xUnit (`dotnet test implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/Governance.V2.Desktop.Tests.csproj -c Release --no-build`). | `REQ-P1-006` |
| **6. CUA GUI Acceptance** | `governance-cua-mcp-proxy.js --mode background-only` UIA check confirming `INBOX_PENDING_OWNER_APPROVAL` visibility in `GovernanceV2Desktop.exe` (`0` foreground activation, `0` approval clicks). | `REQ-P1-007` |
| **7. Live MCP Connectivity Verification** | Real ChatGPT Web custom MCP connector session over HTTPS verifying live handshake, OAuth consent, and `chatGptWebVerified = true` readiness (redacted evidence). | `REQ-P1-007` |
| **8. Failure & Recovery Tests** | Simulated tunnel drop, child process crash, `TOOL_TIMEOUT` (`25s`/`30s`), malformed `mcp-health.json`, and `Recreate` restart cleanup (zero orphan PIDs). | `REQ-P1-001`, `REQ-P1-004`, `REQ-P1-005`, `REQ-P1-006` |
| **9. Release Build Verification** | `dotnet build implementation/v2/desktop/Governance.V2.Desktop.sln -c Release` (0 errors) + `git diff` / protected-state check. | `REQ-P1-006`, `REQ-P1-008` |

> [!NOTE]
> Automated test `PASS` results never substitute for manual/semantic review of security boundaries, redacted E2E traces, or Owner acceptance.

---

## 8. Failure Handling, Recovery & Escalation Conditions

1. **Tunnel / HTTPS Drop or Auth Failure:** Fail closed (`TUNNEL_DISCONNECTED` / `UNKNOWN`), terminate child runtime via retained handle/Job Object, never fall back to unauthenticated HTTP.
2. **Checkpoints & Git Policy:** Maintain local-only checkpoints during Phase execution; **zero** intermediate remote pushes (`DEC-019` §9.2); push one consolidated commit at Phase completion only.
3. **Escalation Triggers (Stop & Request Owner Input):**
   - External HTTPS infrastructure requires unapproved paid service, domain purchase, or router port-forwarding.
   - ChatGPT Web rejects all documented HTTPS custom MCP modes (`cloudflared`, Tailscale Funnel, equivalent).
   - Live E2E (`REQ-P1-007`) requires Owner browser authentication/connector setup in ChatGPT Web.
   - Any defect requires modifying frozen v1 `implementation/`, `implementation/v2/core/` security invariants, or protected state.

---

## 9. Completion Report & Mandatory Acceptance Package

The final Phase completion report (`reports/p1/PHASE-1-COMPLETION-REPORT.md`) MUST include all 9 acceptance package elements:
1. Requirement Traceability Matrix (exact 5-column format below, `REQ-P1-001`–`REQ-P1-008`).
2. Exact test and build commands executed.
3. Actual observed test results, pass/fail counts, and exit codes.
4. Relevant logs, CUA audit summary, and redacted live ChatGPT Web E2E traces (`reports/p1/evidence/phase-1/`).
5. Git baseline SHA, final commit SHA, parent SHA, and `HEAD == origin/main` confirmation.
6. Exact changed-file inventory (`Added / Modified / Renamed / Deleted` from `git diff --name-status`).
7. Protected-state verification (`implementation/broker/state/`, `C:\PROJECT\broker-test`, legacy v1 `implementation/`) with honest verification limits.
8. Known limitations and unresolved risks.
9. Final acceptance checklist distinguishing `IMPLEMENTATION COMPLETE` from `INDEPENDENT ARCHITECT REVIEW PASS` and `OWNER ACCEPTED & CLOSED`.

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P1-001` | Loopback `127.0.0.1:<port>/mcp` Streamable HTTP (`2025-03-26`/`2025-06-18`; `2024-11-05` rejected; `P1-3` stdio preserved) + HTTPS supervisor | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | Node unit/integration tests + bind check |
| `REQ-P1-002` | `OAuth 2.1 + PKCE (S256)`, 15m/7d tokens, `/oauth/revoke`, DPAPI+ACL, `5` Origin/DNS-rebinding tests, `0` leaked secrets | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | OAuth/Origin tests + ACL + secret scan |
| `REQ-P1-003` | Core sole authority, `9`-tool allowlist, `mcp:read` vs `mcp:inbox:write`, `0` fs/exec access | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | Negative security tests + `tools/list` |
| `REQ-P1-004` | Path jail, `ADR-011` server fields, `32 KB`/`10/min`/`50` caps, `409` conflict, `25s`/`30s` `TOOL_TIMEOUT` | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | Security, rate/conflict & timeout tests |
| `REQ-P1-005` | Atomic `mcp-health.json`, `core-desktop-bridge.js` `systemHealth`, disconnect/restart recovery | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | `desktop-bridge.test.js` + recovery tests |
| `REQ-P1-006` | All `6` sequential Node suites (`76/76`+), new `P1-4` tests, Release build & xUnit (`11/11`+) exit `0` | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | Full Node + `dotnet` Release test run |
| `REQ-P1-007` | Redacted live ChatGPT Web E2E + background-only CUA UIA `INBOX_PENDING_OWNER_APPROVAL` check | `PASS/FAIL/BLOCKED` | `reports/p1/evidence/phase-1/` | Live E2E trace + CUA background audit |
| `REQ-P1-008` | Protected state untouched, `PHASE-PLAN.md` reconciled, 9-item acceptance package pushed | `PASS/FAIL/BLOCKED` | `reports/p1/PHASE-1-COMPLETION-REPORT.md` | `git diff`, protected checks & link audit |
