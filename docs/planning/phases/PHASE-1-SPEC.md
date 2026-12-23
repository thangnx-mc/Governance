# Phase 1 — Core & Desktop MVP Completion Specification

## 1. Identity, Authority, Scope & Excluded Scope

- **Phase ID & Title:** `Phase 1` — Core & Desktop MVP Completion (including `GOV-P1-4` Free-Tier Cloud MCP Connectivity & `P1` Exit Closure)
- **Status:** **`OPEN / NOT COMPLETE — IMPLEMENTATION COMPLETE / AUTOMATED VERIFICATION PASSED (123/123 NODE, 11/11 .NET) / DEPLOYMENT VERIFIED: BLOCKED ON OWNER / RUNTIME VERIFIED: BLOCKED ON OWNER / OWNER ACCEPTED: PENDING`** *(Foundation `GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01`, `GOV-P1-5` accepted; `GOV-P1-0` closed via `DEC-020`; `Phase 1` execution authorized via `DEC-021`; Cloudflare Free serverless architecture & runtime acceptance gate reconciled via `DEC-022`; `FINDING-P1-RETRY-AFTER-01`, fail-closed quota persistence, autonomous storage recovery, and deferred-retry reentrancy fix `GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01` automated verified)*
- **Last Updated:** `2026-12-23`
- **Specification Audit Baseline:** `41529b1f0422f8ef46c271c7c87b35136d781319` *(previous audit baseline `765983719cd628dac672bb49959789366e2c384f`; cloud migration baseline `5627515ee0c4755e43ec969f8ed4f93133479418`; final spec consistency baseline `faa8413993b264563252f003264e3c0e1f2e94b3`)*
- **Purpose:** Complete `Phase 1` (`P1`) by delivering a fully operational Governance MCP integration on **Cloudflare Workers Free + Cloudflare D1 Free + `workers.dev` + Outbound-Only Windows Local Agent (`$0/month`)**, resolving `FINDING-P1-RETRY-AFTER-01`, passing all live runtime acceptance gates (`GATE-P1-A`–`GATE-P1-G`, including live ChatGPT Web execution across all 9 tools and a 24–72h Free-tier soak), and closing `P1` Exit Review with explicit Owner acceptance.
- **Completion Boundary:** `Phase 1` remains **`OPEN / NOT COMPLETE`** until: (1) `FINDING-P1-RETRY-AFTER-01` is remediated and tested; (2) Owner deploys the Worker & D1 database to Cloudflare Free (`GATE-P1-A`); (3) all live ChatGPT Web 9-tool, Local Agent lifecycle/sync, offline/recovery, security, and 24–72h Free-tier soak gates pass (`GATE-P1-B`–`GATE-P1-F`); (4) `reports/p1/PHASE-1-COMPLETION-REPORT.md` is updated with runtime evidence; (5) Independent Architect Review passes; and (6) explicit Owner acceptance is recorded (`GATE-P1-G`).
- **Included Scope (Internal Work Packages):**
  - **`WP-1.1` (`GOV-P1-4` Free-Tier Cloud MCP Endpoint & Outbound-Only Local Agent):** Cloudflare Workers Free + D1 Free (`implementation/v2/mcp-cloud/`) serving Streamable HTTP `/mcp` over `*.workers.dev`, paired with the outbound-only Windows Local Agent (`implementation/v2/mcp/src/local-agent-client.js`) integrated into `mcp-service-runner.js` and `mcp-health.js` (`LOCAL_AGENT_ONLINE`). *(Historical/Fallback: `mcp-http-server.js` + `https-tunnel-supervisor.js` loopback/tunnel implementation is preserved as local-fallback only and is NOT a mandatory primary public MCP deliverable.)*
  - **`WP-1.2` (Core-Centric Authentication, Permissions & Security Enforcement):** D1-backed `OAuth 2.1 + PKCE` (`S256`) with mandatory `aud`, `gov_oauth_sid` consent cookie + CSRF + CSP `form-action`, `Origin`/`Host`/Fetch Metadata guard (`origin-guard-web.js`), Local Agent DPAPI `CurrentUser` + `CurrentUser + SYSTEM` NTFS ACL bearer token, separated read-only (`8` tools) vs. constrained write-only (`submit_task_inbox`) permissions, path jail, `ADR-011` server-owned fields, replay/rate limits, `25s`/`30s` `TOOL_TIMEOUT`, D1 atomic claiming, and `429 Retry-After` remediation (`FINDING-P1-RETRY-AFTER-01`).
  - **`WP-1.3` (Automated Testing, Live 9-Tool ChatGPT Web E2E, Offline/Recovery, CUA UIA & 24–72h Soak):** All `12` sequential Node regression suites (`123/123` tests, including `FINDING-P1-RETRY-AFTER-01`, fail-closed quota persistence, autonomous storage recovery + reentrancy fix, and `runOnce()` concurrency guard), `@modelcontextprotocol/sdk@1.25.2` compatibility, `.NET 10` Release build + xUnit (`11/11`), live Cloudflare Free deployment (`GATE-P1-A`), live ChatGPT Web E2E recording all 9 individual tool results (`GATE-P1-B`), Local Agent sync & background-only CUA UIA verification (`GATE-P1-C`), offline/recovery test (`GATE-P1-D`), and 24–72h Free-tier soak (`GATE-P1-F`).
  - **`WP-1.4` (`P1` Exit Closure & Acceptance Package):** Reconcile `PHASE-PLAN.md` `P1` Exit Checklist, verify protected state untouched, and deliver final `reports/p1/PHASE-1-COMPLETION-REPORT.md` for Independent Architect Review and explicit Owner acceptance (`GATE-P1-G`).
- **Explicitly Excluded Scope:**
  - Any `Phase 2` work (`GOV-P1-5-FAST-STARTUP`, `GOV-P2-1..7`, `ADR-017` runtime `Orchestrator + Executor`, Hermes/LLM/GGUF downloads) — **`ON HOLD`** (`DEC-013`).
  - Any `Phase 3` or `Phase 4` work (`ADR-014`, `DEC-011`).
  - Reimplementing accepted `GOV-P1-1` (`core/`), `GOV-P1-2` (`evidence-collector.js`), `GOV-P1-3` (`mcp-gateway.js` / `mcp-stdio-server.js`), `GOV-P1-5` (WPF Desktop shell), or `GOV-CUA-INTEGRATION-01` (`governance-cua-mcp-proxy.js`).
  - Reopening `GOV-P1-0` (`P1-0-A` and `P1-0-C` are `NOT_APPLICABLE`, `P1-0-B` and `P1-0-D` are `PASS` via `DEC-020`).
  - Creating alphabetic Major Phase subdivisions (`1A`, `1B`, `2A`, `2B`) — prohibited by `ADR-019`.
  - Enabling Workers Paid, Durable Objects, paid domains, paid VPS, or any `$ > 0` cloud service.
- **Existing Accepted & Active P1 Component Integration Map:**
  - `implementation/v2/core/src/core-store.js`, `project-registry.js`, `task-inbox.js`, `owner-sid.js` (`GOV-P1-1`, `2959ada`, `OWNER APPROVED`).
  - `implementation/v2/core/src/evidence-collector.js` (`GOV-P1-2`, `36c5717`, `OWNER APPROVED`).
  - `implementation/v2/mcp/src/mcp-gateway.js` & `mcp-stdio-server.js` (`GOV-P1-3`, `5b0e74c`, `OWNER APPROVED`) — stdio constants (`2024-11-05`, `2025-03-26`, `2025-06-18`) and behavior MUST remain unchanged; reused locally by `local-agent-client.js`.
  - `implementation/v2/mcp-cloud/` (`src/worker.js`, `src/oauth-d1.js`, `src/origin-guard-web.js`, `src/cloud-inbox.js`, `src/local-agent-api.js`, `src/crypto-web.js`, `migrations/0001_initial.sql`, `wrangler.toml`) — authoritative Cloudflare Workers Free + D1 Free remote MCP endpoint (`IMPLEMENTATION COMPLETE`, `DEPLOYMENT VERIFIED: BLOCKED`).
  - `implementation/v2/mcp/src/local-agent-client.js`, `mcp-service-runner.js`, `mcp-health.js` — outbound-only Windows Local Agent integrated into service lifecycle (`IMPLEMENTATION COMPLETE`, `FINDING-P1-RETRY-AFTER-01` `RESOLVED — AUTOMATED VERIFIED`, restart-persisted quota cooldown & `runOnce()` concurrency guard verified).
  - `implementation/v2/mcp/src/mcp-http-server.js` & `https-tunnel-supervisor.js` — historical/local-fallback loopback HTTP + tunnel adapter (not required for public cloud MCP).
  - `implementation/v2/desktop/bridge/core-desktop-bridge.js` & `Governance.V2.Desktop` (`GOV-P1-5`, `ac48638`, `DEC-016`).
  - `implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js` (`GOV-CUA-INTEGRATION-01`, `04e0a5b`, `DEC-008` / `ADR-012`).
- **Explicit Authorization State:** **`OPEN / NOT COMPLETE`** (`IMPLEMENTATION COMPLETE`; `AUTOMATED VERIFICATION PASSED`; `FINDING-P1-RETRY-AFTER-01` `RESOLVED — AUTOMATED VERIFIED`; `DEPLOYMENT VERIFIED: BLOCKED ON OWNER`; `RUNTIME VERIFIED: BLOCKED ON OWNER`; `OWNER ACCEPTED: PENDING` per `DEC-021` / `DEC-022`). `Phase 2` remains **`ON HOLD`** (`DEC-013`).
- **Relevant Approved Decisions:** `DEC-002`, `DEC-004`–`DEC-008`, `DEC-015`–`DEC-022`, `ADR-002`, `ADR-003`, `ADR-006`–`ADR-009`, `ADR-011`, `ADR-012`, `ADR-016`, `ADR-018`, `ADR-019`.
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
   - *Historical / Local Fallback Note:* The earlier loopback `127.0.0.1:<port>/mcp` + `cloudflared` tunnel server (`implementation/v2/mcp/src/mcp-http-server.js` + `https-tunnel-supervisor.js`) remains intact as local-fallback / historical `WP-1.1` implementation, but is **superseded** as the primary public MCP architecture by `implementation/v2/mcp-cloud/` + `local-agent-client.js`.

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
4. **Health & Adaptive Request Budget:** `mcp-health.json` surfaces `LOCAL_AGENT_ONLINE` and `localAgent` state alongside `SERVICE_RUNNING`/`LOCAL_MCP_HEALTHY`. Local Agent uses adaptive polling (`3s -> 30s` idle), heartbeat piggybacking, and exponential backoff (`5s–300s`, subject to `FINDING-P1-RETRY-AFTER-01` remediation for `429 Retry-After: 3600`) to remain well under the `80,000` req/day safety guard and `100,000` req/day Cloudflare Free quota.

---

## 3. Requirements (`REQ-P1-001`–`REQ-P1-008`)

### `REQ-P1-001` — Cloudflare Workers Free + D1 Free `/mcp` Endpoint & Outbound Local Agent (`WP-1.1`)
- **Requirement ID:** `REQ-P1-001`
- **Mapped Gates:** `GATE-P1-A`, `GATE-P1-B`, `GATE-P1-C`, `GATE-P1-D`
- **Statement:** Deliver the public Remote MCP server on **Cloudflare Workers Free + D1 Free + `workers.dev` (`$0/month`)** (`implementation/v2/mcp-cloud/`) and the **outbound-only Windows Local Agent** (`implementation/v2/mcp/src/local-agent-client.js`), eliminating any requirement for inbound Windows ports, Cloudflare Tunnels, or continuous Owner PC uptime for cloud-native tools.
- **Implementation Location:** `implementation/v2/mcp-cloud/` (`src/worker.js`, `migrations/0001_initial.sql`, `wrangler.toml`), `implementation/v2/mcp/src/local-agent-client.js`, `mcp-service-runner.js`. *(Historical fallback `mcp-http-server.js` + `https-tunnel-supervisor.js` preserved separately.)*
- **Dependencies:** `GOV-P1-1` (`2959ada`), `GOV-P1-2` (`36c5717`), `GOV-P1-3` (`5b0e74c`), `GOV-P1-0` (`DEC-020`).
- **Required Behavior:** Serve Streamable HTTP `POST`/`GET`/`DELETE /mcp` (`2025-03-26`, `2025-06-18`, `2025-11-25` ONLY; reject `2024-11-05` `400 -32602`); preserve `GOV-P1-3` stdio unchanged; use pure Web-Standard APIs in `mcp-cloud/src/` (`0` Node.js-only APIs); enforce `https://` and zero inbound listening ports in `local-agent-client.js`; run strictly on Cloudflare Free tier (`$0/month`, no Workers Paid or Durable Objects).
- **Failure Behavior:** Return explicit `LOCAL_AGENT_OFFLINE` for local-dependent tools when Local Agent is offline while keeping cloud-native tools operational; fail closed on non-HTTPS Local Agent URLs (`INSECURE_CLOUD_URL`).
- **Verification & Evidence:** `mcp-cloud.test.js` + `local-agent-client.test.js` + `@modelcontextprotocol/sdk@1.25.2` compat test + live `GATE-P1-A` deployment log & `GATE-P1-B`–`D` ChatGPT Web traces.
- **Current Status:** `IMPLEMENTATION COMPLETE` / `AUTOMATED VERIFICATION PASSED` / `DEPLOYMENT VERIFIED: BLOCKED` (`GATE-P1-A`).

### `REQ-P1-002` — D1 OAuth 2.1 + PKCE, Origin/Host/Fetch-Metadata Guard & DPAPI/ACL Security (`WP-1.1` / `WP-1.2`)
- **Requirement ID:** `REQ-P1-002`
- **Mapped Gates:** `GATE-P1-A`, `GATE-P1-B`, `GATE-P1-E`
- **Statement:** Enforce D1-backed `OAuth 2.1 + PKCE` (`S256`), mandatory `aud` binding, `gov_oauth_sid` consent cookie + CSRF + CSP `form-action`, server-side `Origin`/`Host`/Fetch Metadata protection, and Windows DPAPI + `CurrentUser + SYSTEM` ACL protection for the Local Agent bearer token (`LOCAL_AGENT_TOKEN_HASH` on Worker).
- **Implementation Location:** `implementation/v2/mcp-cloud/src/oauth-d1.js`, `src/origin-guard-web.js`, `src/crypto-web.js`, `implementation/v2/mcp/src/local-agent-client.js`.
- **Dependencies:** `REQ-P1-001`, `GOV-P1-1` `owner-sid.js`.
- **Required Behavior:** Expose `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, `/oauth/register`; require `S256` PKCE, 15m access tokens with `aud`, 7d rotating refresh tokens (SHA-256 hashed in D1), single-use auth sessions/codes; validate `Origin`, `Host`, and `Sec-Fetch-*` headers (no wildcard `*`); protect Local Agent token at rest with DPAPI + `Owner + SYSTEM` ACL.
- **Failure Behavior:** Reject missing/mismatched `aud` (`401 INVALID_AUDIENCE`), missing/mismatched `gov_oauth_sid` (`400 invalid_request`), untrusted `Origin`/`Host` (`403 FORBIDDEN_ORIGIN` / `FORBIDDEN_HOST`), invalid Local Agent token (`401 UNAUTHORIZED_AGENT`), and DPAPI/ACL errors (`START_FAILED` fail-closed).
- **Verification & Evidence:** `mcp-cloud.test.js` + `local-agent-service-integration.test.js` + secret scan (`0` hits) + live `GATE-P1-B`/`E` OAuth consent verification.
- **Current Status:** `IMPLEMENTATION COMPLETE` / `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` (`GATE-P1-B`/`E`).

### `REQ-P1-003` — Core-Centric Permission Separation & Nine-Tool Allowlist (`WP-1.2`)
- **Requirement ID:** `REQ-P1-003`
- **Mapped Gates:** `GATE-P1-B`, `GATE-P1-E`
- **Statement:** Enforce Governance Core as sole authority over MCP authorization, strictly separating the `8` read-only tools (`mcp:read`) from write-only `submit_task_inbox` (`mcp:inbox:write`) across `CLOUD_NATIVE`, `HYBRID`, and `LOCAL_AGENT_REQUIRED` classifications, with zero unrestricted filesystem, terminal, process, or Owner-approval access.
- **Implementation Location:** `implementation/v2/mcp-cloud/src/worker.js`, `src/local-agent-api.js`, `implementation/v2/mcp/src/local-agent-client.js` (`ALLOWED_LOCAL_TOOLS`), `mcp-gateway.js`.
- **Dependencies:** `GOV-P1-3` (`5b0e74c`), `REQ-P1-002`.
- **Required Behavior:** Expose only the exact 9 tools (`§2.2`); enforce `mcp:read` vs `mcp:inbox:write`; enforce `ALLOWED_LOCAL_TOOLS` (5 read-only tools) in Local Agent; never expose `tasks.approve` / `tasks.reject` or arbitrary execution via MCP or `/agent/*`.
- **Failure Behavior:** Reject unknown tools (`TOOL_NOT_FOUND`), insufficient scopes (`403 INSUFFICIENT_SCOPE` + `WWW-Authenticate`), and non-allowlisted Local Agent dispatches (`UNAUTHORIZED_LOCAL_TOOL`).
- **Verification & Evidence:** `mcp-cloud.test.js`, `local-agent-client.test.js`, and live 9-tool ChatGPT Web execution (`GATE-P1-B`/`E`).
- **Current Status:** `IMPLEMENTATION COMPLETE` / `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` (`GATE-P1-B`/`E`).

### `REQ-P1-004` — Path Jail, `ADR-011` Cloud Inbox, Atomic Claiming & Zero Private Data in D1 (`WP-1.2`)
- **Requirement ID:** `REQ-P1-004`
- **Mapped Gates:** `GATE-P1-C`, `GATE-P1-E`
- **Statement:** Preserve `GOV-P1-3` path jail, symlink-escape blocking, secret redaction, `ADR-011` server-owned Task Inbox metadata, payload/rate/pending caps, idempotency/`409` conflict, `25s`/`30s` `TOOL_TIMEOUT`, D1 atomic request claiming, and zero leakage of DPAPI secrets or private filesystem paths into D1.
- **Implementation Location:** `implementation/v2/mcp-cloud/src/cloud-inbox.js`, `src/local-agent-api.js`, `implementation/v2/mcp/src/local-agent-client.js`, `implementation/v2/core/src/` (reused unchanged).
- **Dependencies:** `GOV-P1-1`, `GOV-P1-3`, `REQ-P1-001`, `REQ-P1-003`.
- **Required Behavior:** Enforce `32 KB` / `10/min` / `50` pending cap and `INBOX_PENDING_OWNER_APPROVAL` in D1 `task_inbox`; atomic single-winner `UPDATE ... WHERE status = 'PENDING'` in `claimNextLocalRequest()`; strip `rootPath`, `allowedReadRoots`, `docsRoot`, `reportsRoot` from `syncPermittedMetadata()` and reject `FORBIDDEN_METADATA_KEYS` server-side (`400 FORBIDDEN_PRIVATE_FIELD`).
- **Failure Behavior:** Reject `FORBIDDEN_SERVER_OWNED_FIELD` (`400`), hash mismatches (`409 DUPLICATE_TASK_ID_CONFLICT`), expired local requests (`TASK_EXPIRED`), and duplicate `requestId` deliveries without re-execution.
- **Verification & Evidence:** `mcp-cloud.test.js`, `local-agent-client.test.js`, `local-agent-service-integration.test.js`, and live `GATE-P1-C`/`E` evidence.
- **Current Status:** `IMPLEMENTATION COMPLETE` / `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` (`GATE-P1-C`/`E`).

### `REQ-P1-005` — Service Lifecycle Integration, Sync, Health & Free-Tier Request Budget (`WP-1.1` / `WP-1.3`)
- **Requirement ID:** `REQ-P1-005`
- **Mapped Gates:** `GATE-P1-A`, `GATE-P1-C`, `GATE-P1-D`, `GATE-P1-E`, `GATE-P1-F`
- **Statement:** Integrate Local Agent into `mcp-service-runner.js` lifecycle (`start()`/`stop()`, single-instance lock, `mcp-health.json` `LOCAL_AGENT_ONLINE` dimension), schedule idempotent metadata & cloud-inbox sync, enforce `<= 60,000` req/day normal workload target below the `80,000` safety guard and `100,000` Cloudflare Free quota, and resolve **`FINDING-P1-RETRY-AFTER-01`**.
- **Implementation Location:** `implementation/v2/mcp/src/mcp-service-runner.js`, `mcp-health.js`, `local-agent-client.js`, `implementation/v2/mcp-cloud/src/worker.js`, `wrangler.toml`.
- **Dependencies:** `GOV-P1-5` (`ac48638`), `REQ-P1-001`.
- **Required Behavior:** Start Local Agent only after Core & local HTTP server init; stop cleanly on `stop()`; sync metadata (`fullSync: true` pruning) & cloud inbox (`INBOX_PENDING_OWNER_APPROVAL` + `/agent/inbox/ack`) without duplicates; use adaptive polling (`3s -> 30s`) + heartbeat piggybacking; honor server `429 Retry-After: 3600` without truncating to `300,000 ms` (`FINDING-P1-RETRY-AFTER-01`).
- **Failure Behavior:** Reflect `START_FAILED` / `DEGRADED` / `QUOTA_DEGRADED` accurately in `mcp-health.json` (`LOCAL_AGENT_ONLINE: false`); never falsely report online when token/ACL/auth fails.
- **Verification & Evidence:** `local-agent-service-integration.test.js` (`4/4`, 17 scenarios) + `FINDING-P1-RETRY-AFTER-01` fix/tests + live 24–72h soak (`GATE-P1-F`).
- **Current Status:** `IMPLEMENTATION COMPLETE` / `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` (`GATE-P1-A`–`F` pending deployment & Owner pairing).

### `REQ-P1-006` — Automated Unit, Integration, SDK, Regression & Release Build Verification (`WP-1.3`)
- **Requirement ID:** `REQ-P1-006`
- **Mapped Gates:** `GATE-P1-C`, `GATE-P1-D`, `GATE-P1-E`, `GATE-P1-F`
- **Statement:** Execute and pass all `12` sequential Node regression suites (`123/123` tests, including `FINDING-P1-RETRY-AFTER-01`, fail-closed quota persistence fault-injection, autonomous storage recovery + reentrancy fix, and `runOnce()` concurrency guard tests), `@modelcontextprotocol/sdk@1.25.2` compatibility, `.NET 10` Release build, and `.NET 10` xUnit (`11/11`) inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
- **Implementation Location:** `implementation/v2/mcp-cloud/test/`, `implementation/v2/mcp/test/`, `implementation/v2/desktop/test/`, `implementation/v2/desktop/tests/`, `implementation/v2/core/test/`, `implementation/v2/cua-prototype/test/`.
- **Dependencies:** `REQ-P1-001`–`REQ-P1-005`.
- **Required Behavior:** Confine all Node test temp artifacts via `controlled-workspace.js`; pass every suite with exit code `0` after the final code edit.
- **Verification & Evidence:** Exact command logs and pass counts in `reports/p1/PHASE-1-COMPLETION-REPORT.md` & `GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02.md`.
- **Current Status:** `AUTOMATED VERIFICATION PASSED` (`123/123` Node across `12` suites, `11/11` `.NET 10` xUnit; `FINDING-P1-RETRY-AFTER-01`, `GOV-P1-POSTIMPLEMENTATION-REMEDIATION-01`, `GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01`, `GOV-P1-QUOTA-PERSISTENCE-AUTO-RECOVERY-01`, and `GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01` verified).

### `REQ-P1-007` — Live Cloud Deployment, 9-Tool ChatGPT Web E2E, Offline/Recovery, CUA UIA & 24–72h Soak (`WP-1.3`)
- **Requirement ID:** `REQ-P1-007`
- **Mapped Gates:** `GATE-P1-A`, `GATE-P1-B`, `GATE-P1-C`, `GATE-P1-D`, `GATE-P1-E`, `GATE-P1-F`
- **Statement:** Verify actual Cloudflare Workers Free + D1 Free deployment (`GATE-P1-A`), real ChatGPT Web OAuth 2.1 + PKCE connection and **individual results for all 9 tools** (`GATE-P1-B`), isolated unique E2E `submit_task_inbox` + background-only CUA UIA check (`GATE-P1-C`/`E`), Local Agent offline/recovery (`GATE-P1-D`), and a sustained **24–72h Free-tier production soak** (`GATE-P1-F`).
- **Implementation Location:** Live `governance-mcp-cloud` Worker (`*.workers.dev`) + D1 Free + Windows `mcp-service-runner.js` + `GovernanceV2Desktop.exe` + `governance-cua-background`.
- **Dependencies:** `REQ-P1-001`–`REQ-P1-006`, Owner Cloudflare login/deployment & ChatGPT Web pairing.
- **Required Behavior:** Record individual pass/fail output for every single one of the 9 tools in live ChatGPT Web; use an isolated unique E2E task ID for `submit_task_inbox` and verify it remains `INBOX_PENDING_OWNER_APPROVAL` with `0` auto-approval/dispatch and `0` CUA foreground/approval clicks; disconnect Local Agent to verify `CLOUD_NATIVE` continues and `LOCAL_AGENT_REQUIRED` returns `LOCAL_AGENT_OFFLINE`, then restore and verify auto-recovery; measure 24–72h production Worker/D1 usage separately from simulated estimates.
- **Verification & Evidence:** Redacted live ChatGPT Web 9-tool trace, `/health` & `/status` snapshots, CUA background audit JSONL, offline/recovery trace, and 24–72h Cloudflare telemetry report.
- **Current Status:** `BLOCKED` (`GATE-P1-A`–`GATE-P1-F` pending deployment & Owner pairing; historical `4c3f07e` Quick Tunnel 3-tool E2E preserved as historical only).

### `REQ-P1-008` — Protected-State Preservation, Final Acceptance Package & Owner Sign-Off (`WP-1.4`)
- **Requirement ID:** `REQ-P1-008`
- **Mapped Gates:** `GATE-P1-G`
- **Statement:** Verify frozen legacy v1, `implementation/broker/state/`, `C:\PROJECT\broker-test`, and live `%LOCALAPPDATA%\Governance\v2\inbox.json` remain untouched, deliver the complete `Phase 1` acceptance package (`reports/p1/PHASE-1-COMPLETION-REPORT.md`), pass Independent Architect Review, and obtain explicit Owner acceptance (`DECISION-LOG.md`).
- **Implementation Location:** `docs/planning/PHASE-PLAN.md`, `docs/decisions/DECISION-LOG.md`, `reports/p1/PHASE-1-COMPLETION-REPORT.md`, `reports/p1/evidence/phase-1/`.
- **Dependencies:** `REQ-P1-001`–`REQ-P1-007` (`GATE-P1-A`–`GATE-P1-F` `PASS`).
- **Current Status:** `BLOCKED / PENDING` (`GATE-P1-G`).

---

## 4. Dependencies, Entry Criteria, Authorization Gate & Blocking Conditions

### 4.1 Entry Criteria
1. **Completed & Owner-Accepted Prerequisites:**
   - `GOV-P1-1` (`2959ada`, `DEC-005`), `GOV-P1-2` (`36c5717`, `DEC-006`), `GOV-P1-3` (`5b0e74c`, `DEC-007`), `GOV-CUA-INTEGRATION-01` (`04e0a5b`, `DEC-008`), `GOV-P1-5` (`ac48638`, `DEC-016`), and `GOV-P1-0` (`FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`).
2. **Authoritative Baseline Verified:** Clean `HEAD == origin/main` recorded, `implementation/broker/state/` and `C:\PROJECT\broker-test` present, and `DEC-015` ordering respected (`Phase 1` completes before `Phase 2` begins).

### 4.2 Execution Authorization Gate
- **Gate:** Explicit Owner authorization of `Phase 1` (`DEC-021`) and Free-tier cloud architecture + runtime acceptance gate (`DEC-022`). Cloud account login, D1 creation, secret provisioning (`wrangler secret put`), production deployment (`wrangler deploy`), and live ChatGPT Web pairing require explicit Owner action.

### 4.3 Blocking Conditions
Execution MUST stop and escalate if any of the following occurs:
1. Owner Cloudflare Free authentication (`wrangler login` / `CLOUDFLARE_API_TOKEN`), D1 database creation, or `wrangler secret put` is required (`GATE-P1-A` `BLOCKED`).
2. Live ChatGPT Web pairing/OAuth consent requires Owner interactive browser action (`GATE-P1-B` `BLOCKED`).
3. Required cloud capability cannot operate within Cloudflare Free limits without paid-plan activation (report the limitation and `$0` alternative; never enable paid services).
4. Any security boundary, Core authority rule, or protected-state integrity is at risk.

---

## 5. Implementation Boundaries & Autonomous Phase Execution Contract

### 5.1 File & Operational Boundaries
- **Agent May Change:** `implementation/v2/mcp-cloud/`, `implementation/v2/mcp/` (e.g., `local-agent-client.js` for `FINDING-P1-RETRY-AFTER-01` remediation and tests), `implementation/v2/desktop/bridge/core-desktop-bridge.js` & Desktop UI/tests only if required for `REQ-P1-005`, `docs/planning/PHASE-PLAN.md` / `docs/README.md` (`P1` Exit reconciliation), and `reports/p1/` completion evidence.
- **Must Remain Unchanged:** `implementation/v2/core/` authorization/validator/path-jail invariants, frozen legacy v1 `implementation/` (`implementation/broker/`, legacy Desktop), `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `%LOCALAPPDATA%\Governance\v2\inbox.json` (use isolated `--data-dir` / unique E2E task IDs unless Owner explicitly authorizes otherwise), and `PHASE-2-SPEC.md` (`DEC-013`).
- **Prohibited Operations:** Printing/logging/committing secrets, enabling Workers Paid or any `$ > 0` cloud resource, enabling unrestricted fs/terminal/process access, starting `Phase 2`, or pushing intermediate commits to `origin/main`.
- **Allowed Internal Refactoring:** Helper extraction inside `implementation/v2/mcp-cloud/` and `implementation/v2/mcp/` preserving existing `GOV-P1-3` stdio behavior and tool contracts.

### 5.2 Autonomous Phase Execution Contract (`DEC-019`, `ADR-016`)
1. **Authoritative Specification:** `PHASE-1-SPEC.md` (Tier 5) is the execution contract for `Phase 1`, governed by Tiers 1–4 and 6 (`DOCUMENTATION-GOVERNANCE.md`).
2. **Conflict Resolution:** Resolve using the 7-tier hierarchy and chronological Owner decisions (`DECISION-LOG.md`, including `DEC-020`–`DEC-022`).
3. **Dependency Order:** Remediate `FINDING-P1-RETRY-AFTER-01` & re-run `REQ-P1-006` suites -> Owner `GATE-P1-A` deploy -> `GATE-P1-B`–`F` live runtime & 24–72h soak -> `GATE-P1-G` completion package, Independent Architect Review, & Owner acceptance.
4. **Failure Handling:** Diagnose root cause via failing test/build output, fix implementation defects autonomously, and re-run affected + regression suites. If the same fix fails twice or hits a design ambiguity, return to Plan Mode (`enter_plan_mode`).
5. **Requirement Completion Rule:** A `REQ-P1-*` / `GATE-P1-*` item is complete **only** when verified after the final edit with observed evidence saved under `reports/p1/evidence/phase-1/`.
6. **Owner-Only Escalation:** Stop and request Owner action **only** for `GATE-P1-A` Cloudflare login/D1/secret/deploy, `GATE-P1-B` ChatGPT Web connector pairing/consent, or Section 4.3 blockers.

---

## 6. Requirement-to-Gate Traceability, Status Semantics & Runtime Acceptance Matrix

### 6.1 Requirement-to-Gate Traceability Matrix (`REQ-P1-001`–`REQ-P1-008`)

| Req ID | Authoritative Component | Mapped Gate(s) | Verification Method | Required Evidence | Current Status |
|---|---|---|---|---|---|
| `REQ-P1-001` | `mcp-cloud/` + `local-agent-client.js` | `GATE-P1-A`, `B`, `C`, `D` | `mcp-cloud.test.js`, `local-agent-client.test.js`, SDK compat, live deploy/E2E | Test logs + live `/health` & ChatGPT trace | `IMPLEMENTATION COMPLETE` / `DEPLOYMENT & RUNTIME BLOCKED` |
| `REQ-P1-002` | `oauth-d1.js`, `origin-guard-web.js`, DPAPI+ACL | `GATE-P1-A`, `B`, `E` | OAuth/PKCE/`aud`/Origin tests + secret scan + live OAuth consent | Test logs + `0` secret hits + live OAuth trace | `IMPLEMENTATION COMPLETE` / `RUNTIME BLOCKED` |
| `REQ-P1-003` | `worker.js`, `local-agent-api.js`, `local-agent-client.js` | `GATE-P1-B`, `E` | Scope/allowlist negative tests + live 9-tool ChatGPT invocations | Test logs + 9-tool ChatGPT trace | `IMPLEMENTATION COMPLETE` / `RUNTIME BLOCKED` |
| `REQ-P1-004` | `cloud-inbox.js`, `local-agent-api.js`, `mcp-gateway.js` | `GATE-P1-C`, `E` | Path-jail, `ADR-011`, atomic claim, `409` conflict tests + live CUA/inbox | Test logs + `inbox.json` + CUA audit | `IMPLEMENTATION COMPLETE` / `RUNTIME BLOCKED` |
| `REQ-P1-005` | `mcp-service-runner.js`, `mcp-health.js`, `local-agent-client.js`, `worker.js` | `GATE-P1-A`, `C`, `D`, `E`, `F` | `local-agent-service-integration.test.js` + `mcp-cloud-nine-tools-and-security.test.js` + 24–72h soak | Integration/budget/`Retry-After` logs + soak telemetry | `AUTOMATED VERIFICATION PASSED` / `RUNTIME BLOCKED` |
| `REQ-P1-006` | All 12 Node suites + `.NET 10` Release xUnit | `GATE-P1-C`, `D`, `E`, `F` | Sequential `node --test` + `dotnet test -c Release` in controlled workspace | Full suite logs (`123/123` Node, `11/11` xUnit) | `AUTOMATED VERIFICATION PASSED` |
| `REQ-P1-007` | Live `*.workers.dev` + ChatGPT Web + Local Agent + CUA | `GATE-P1-A`–`F` | Live deploy + 9-tool ChatGPT Web + offline/recovery + CUA UIA + 24–72h soak | Redacted 9-tool trace, CUA audit, soak report | `BLOCKED` (pending `GATE-P1-A` & Owner pairing) |
| `REQ-P1-008` | `PHASE-PLAN.md`, `DECISION-LOG.md`, `PHASE-1-COMPLETION-REPORT.md` | `GATE-P1-G` | Protected-state check, link audit, Architect Review, Owner sign-off | Updated completion report + `DEC-0xx` | `BLOCKED / PENDING` |

### 6.2 Formal Phase Exit & Closure Distinction (`DEC-022` Status Semantics)

These seven states are **strictly distinct and non-interchangeable**:
1. **`IMPLEMENTATION COMPLETE`:** Code implementation is complete (currently **satisfied** for `mcp-cloud/` and `local-agent-client.js`, with `FINDING-P1-RETRY-AFTER-01` and post-implementation remediation `GOV-P1-POSTIMPLEMENTATION-REMEDIATION-01` implemented).
2. **`AUTOMATED VERIFICATION PASSED`:** Recorded automated unit, integration, SDK, and regression suites pass (`123/123` across `12` sequential Node suites, `11/11` `.NET 10` xUnit).
3. **`INDEPENDENT REVIEW PASSED`:** Independent reviewer/architect verified committed code/evidence (`PASS` on `5627515`, `413b1c3`, `aa31779`, `adb80c7`, and `1054d78`, with `GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01` pending independent review; runtime gates remain `BLOCKED ON OWNER`).
4. **`DEPLOYMENT VERIFIED`:** Actual Cloudflare Workers Free + D1 Free deployment and public endpoints verified (`BLOCKED` — pending Owner `wrangler login`, D1 creation, secrets, and `wrangler deploy`).
5. **`RUNTIME VERIFIED`:** Actual ChatGPT Web custom MCP connector integration across all 9 tools, Local Agent lifecycle/sync, offline/recovery, and Free-tier soak verified with live evidence (`BLOCKED` — pending deployment & Owner pairing).
6. **`OWNER ACCEPTED`:** Explicit Owner acceptance recorded in Git / `DECISION-LOG.md` (`PENDING`).
7. **`PHASE COMPLETE`:** Every required exit criterion (`GATE-P1-A`–`GATE-P1-G`) is evidenced and `OWNER ACCEPTED` exists. **Current `Phase 1` status is `OPEN / NOT COMPLETE`.**

#### 6.2.1 Six Distinct Acceptance Layers (Never Conflated)

1. **Automated Unit / Integration Verification:** Local Node/D1-mock/xUnit suites (`123/123` Node across `12` suites, `11/11` xUnit).
2. **MCP SDK Protocol Verification:** `@modelcontextprotocol/sdk@1.25.2` `StreamableHTTPClientTransport` compatibility harness.
3. **Agent Self-Test Through a Real MCP Client:** Real MCP client self-test (meaningful runtime evidence, but **must not** be represented as proof of ChatGPT Web compatibility if the tested client differs in authentication or transport).
4. **AI Web Client Installation, Authentication, Discovery & Tool Execution:** Official installation/configuration, OAuth 2.1 + PKCE consent, `initialize`, `tools/list`, and individual `tools/call` across all 9 tools via the target AI Web client.
5. **Actual ChatGPT Web Connector Acceptance:** Explicit installation, consent, discovery, and 9-tool execution through **ChatGPT Web** (primary target unless platform limitations make it impossible).
6. **Production Operational Soak & Measured Quota Evidence:** Sustained **24–72 hour** live telemetry (`GATE-P1-F`), strictly separate from simulated request-budget estimates.

### 6.3 Authoritative Phase 1 MCP Runtime Acceptance Matrix (`GATE-P1-A`–`GATE-P1-G`)

| Requirement ID | Expected Behavior | Verification Method | Required Evidence | Current Status | Explicit Blocker |
|---|---|---|---|---|---|
| **`GATE-P1-A`** *(Cloud Deployment)* | Actual Cloudflare Workers Free deployment (`workers.dev`), D1 Free DB + `0001_initial.sql` applied, `/health` & `/status` accurate, OAuth discovery live, `$0/month` Free plan verified (no paid resources or accidental billing). | `wrangler whoami`, `wrangler d1 info`, `curl` to `https://<worker>.workers.dev/health`, `/status`, `/.well-known/oauth-authorization-server`. | Redacted deployment log, `GET /health` & `GET /status` JSON, Free-plan verification. | `BLOCKED` | Requires Owner `wrangler login`, D1 DB creation, `wrangler secret put`, `wrangler deploy`. |
| **`GATE-P1-B`** *(Actual AI Web / ChatGPT MCP Integration)* | Agent installs, configures, connects to, and tests the deployed `workers.dev` MCP server through a real AI Web MCP client (**ChatGPT Web** primary target unless platform limitations prevent it) using its **officially supported integration procedure** (§6.3.1): completes OAuth 2.1 + PKCE consent, `initialize`, `tools/list`, and **individual `tools/call` for all 9 tools** (`list_projects`, `get_project_context`, `list_project_docs`, `read_project_file`, `list_tasks`, `get_task_detail`, `list_reports`, `get_local_evidence`, `submit_task_inbox`), including isolated unique `submit_task_inbox` (`INBOX_PENDING_OWNER_APPROVAL`, zero auto-approval/dispatch). | Official AI Web client installation & live connector session exercising all 9 tools individually (§6.3.1). Unit/SDK/direct-HTTP/mock tests do **not** substitute. | Sanitized §6.3.1 evidence package: client/version, official install method, endpoint/transport, OAuth flow/scopes (no tokens), timestamps/IDs, **individual result for all 9 tools**, and isolated `task_inbox` + audit proof. | `BLOCKED` | Pending `GATE-P1-A` deployment & Owner/Agent access to ChatGPT Web connector UI. |
| **`GATE-P1-C`** *(Local Agent Integration)* | Local Agent starts/stops via `mcp-service-runner.js`, syncs metadata & cloud inbox, serves real local file/doc/report/evidence tools through the live AI Web MCP client using isolated test data, preserves idempotency, duplicate prevention, zero inbound network listener, zero exposure of private machine services, and mandatory Owner approval (`INBOX_PENDING_OWNER_APPROVAL` verified via background CUA UIA / Core inbox). | Service runner + live AI Web client local tool calls + local Desktop/Core inbox & background CUA UIA inspection (isolated test data only). | `mcp-health.json` (`LOCAL_AGENT_ONLINE`), Core `inbox.json` + `audit.jsonl`, redacted CUA UIA audit (`0` foreground/approval clicks). | `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` | Local service integration passed (`4/4`); live AI Web client-to-Local-Agent E2E pending `GATE-P1-A`/`B`. |
| **`GATE-P1-D`** *(Offline & Recovery Behavior)* | Stop/disconnect Windows Local Agent -> cloud-native tools (`list_projects`, `list_tasks`, `get_task_detail`, `submit_task_inbox`) stay operational; local-dependent tools return `LOCAL_AGENT_OFFLINE`; restore Local Agent -> reconnects, syncs, and recovers local tools without manual data repair. | Stop Local Agent service, invoke cloud-native & local tools from ChatGPT Web, restart service, re-verify sync & local tools. | Redacted ChatGPT Web trace during offline & after recovery + `mcp-health.json` / D1 sync logs. | `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` | Offline/reconnect automated tests passed; live ChatGPT runtime test pending `GATE-P1-A`/`B`. |
| **`GATE-P1-E`** *(Security & Governance)* | OAuth `aud`/PKCE/CSRF/`gov_oauth_sid`/Origin/Host/scopes enforced; path traversal & private path/secret leakage to D1 blocked; DPAPI + ACL enforced; no arbitrary fs/terminal/exec; `submit_task_inbox` never approves/dispatches (`INBOX_PENDING_OWNER_APPROVAL` only); `FINDING-P1-RETRY-AFTER-01` resolved. | Automated negative security suite + `FINDING-P1-RETRY-AFTER-01` suite + live OAuth/scope verification. | Security test logs + `0` secret scan hits + `Retry-After` test log + live OAuth trace. | `AUTOMATED VERIFICATION PASSED` / `RUNTIME VERIFIED: BLOCKED` | Live OAuth runtime verification pending `GATE-P1-A`/`B`. |
| **`GATE-P1-F`** *(Free-Tier Sustainability)* | Official Cloudflare Free limits documented (`100k` req/day, `10 ms` CPU, `5M` D1 reads/day, `100k` D1 writes/day; no fabricated Free-plan SLA); **simulated estimates** (`~2,904`–`4,174` req/day) explicitly distinguished from **measured production telemetry** across idle/normal/busy + quota exhaustion/recovery over a **24–72 hour** sustained soak. | 24–72h live Worker + Local Agent soak inspecting Cloudflare Worker/D1 analytics (reqs, CPU ms, D1 reads/writes) & `GET /status` `dailyQuota`. | 24–72h soak telemetry report comparing simulated estimates vs measured production usage & quota recovery. | `SIMULATED PASSED` / `PRODUCTION SOAK BLOCKED` | 24h simulation passed; 24–72h live production soak pending `GATE-P1-A`. |
| **`GATE-P1-G`** *(Final Acceptance)* | `GATE-P1-A`–`GATE-P1-F` all `PASS`, zero unresolved critical/high findings, evidence committed, Independent Architect Review `PASS`, and explicit Owner acceptance recorded. | Independent Architect review of committed evidence + Owner sign-off in `DECISION-LOG.md`. | Updated `PHASE-1-COMPLETION-REPORT.md` + Architect review + Owner `DEC-0xx` decision. | `BLOCKED / PENDING` | Pending `GATE-P1-A`–`GATE-P1-F`, Architect Review, and Owner Acceptance. |

#### 6.3.1 Official AI Web MCP Client Installation, Runtime Test & Evidence Procedure (`GATE-P1-B` / `GATE-P1-E`)

1. **Mandatory 7-Step Client Installation & Execution Procedure:**
   1. Identify the official MCP integration method supported by the target AI Web client (primary target: **ChatGPT Web** custom MCP connector).
   2. Document its supported transport (`Streamable HTTP`), endpoint requirements (`https://<worker>.workers.dev/mcp`), OAuth 2.1 + PKCE (`S256`) flow, consent procedure, scopes (`mcp:read`, `mcp:inbox:write`), and authentication requirements.
   3. Install/configure the MCP connection through the client's **officially supported UI/workflow**.
   4. Connect to the deployed production-intended `workers.dev` endpoint.
   5. Complete the actual client OAuth authentication and consent flow.
   6. Verify the client recognizes the MCP server (`initialize`) and exposes all 9 tools (`tools/list`).
   7. Execute individual `tools/call` requests through that client connection for **every one of the 9 tools** (verifying schemas, inputs, outputs, errors, and read-only restrictions).
   - *Blocker Rule:* If the Agent lacks access to the required AI Web client account, UI, or configuration permissions, it MUST stop and report the exact blocker — never fabricate installation or claim ChatGPT Web compatibility from an alternative test.
2. **Non-Equivalent Evidence (Prohibited as Substitutes for `GATE-P1-B`):** Unit/integration tests, `@modelcontextprotocol/sdk` harness tests, direct Worker HTTP calls (`curl`/`fetch`), internal `/agent/*` service-token calls, test-only auth bypasses, mock MCP clients, or a different client using a materially different auth/transport path.
3. **Isolated `submit_task_inbox` E2E Test Rules:** Must use a unique E2E task ID and isolated test environment/tenant/data directory (never the live Owner inbox), confirm resulting status is `INBOX_PENDING_OWNER_APPROVAL` with zero automatic approval/dispatch/execution, verify audit evidence, and clean up only when safe without affecting production state.
4. **Negative Security Coverage:** Verify missing/invalid auth (`401`), insufficient scopes (`403 INSUFFICIENT_SCOPE`), OAuth consent/session failures (`gov_oauth_sid`/CSRF), invalid `Origin`/`Host` (`403`), unauthorized tool access, expired/invalid requests (`TASK_EXPIRED`), and quota exhaustion + `Retry-After` (`429`).
5. **Mandatory Sanitized Evidence Package:** Record target AI Web client & version/context, official installation method, endpoint & transport (no secrets), auth flow & granted scopes (no tokens), timestamps & correlation/request IDs, individual tool name/result/assertion for all 9 tools, sanitized error/recovery evidence, and explicit `PASS`/`FAIL`/`BLOCKED` status. **Never** record OAuth tokens, secrets, passcodes, private file contents, or sensitive machine data.

### 6.4 Resolved Implementation Finding (`FINDING-P1-RETRY-AFTER-01`)

- **Status:** **`RESOLVED — AUTOMATED VERIFIED`** *(Remediated in `implementation/v2/mcp/src/local-agent-client.js` & `mcp-service-runner.js`; verified by `mcp-cloud-nine-tools-and-security.test.js` Tests 1, 3, 4 and `local-agent-client.test.js` Tests 4–13)*
- **Resolution:** Added RFC 9110 `parseRetryAfterMs()` honoring `Retry-After: 3600` (`3,600,000 ms`) and future HTTP-dates up to `DEFAULT_MAX_RETRY_AFTER_MS` (24h), deterministic `300,000 ms` fallback for missing/malformed/`0`/negative/past values, `quotaBlockedUntilMs` request suppression, restart-persisted non-secret cooldown state (`local-agent-quota-state.json` with fail-closed `QUOTA_PERSISTENCE_DEGRADED` on storage/permission/rename failures, startup storage readiness check, `quotaPersistenceHealthy` / `quotaCooldownDurable` tracking, corrupt-state fallback, and clock-skew clamping), autonomous bounded-backoff storage recovery (`5s–300s`, exclusive `recoveryTimer` vs normal polling timer, `stop()` cancellation, `quotaPersistenceRecovery` status in `mcp-health.json`, reconciling active cooldowns and resuming `ONLINE` only when storage is healthy and cooldown expired), `runOnce()` in-flight concurrency guard, `QUOTA_DEGRADED` + `quotaRetryAtUtc` reporting in `mcp-health.json`, automatic recovery to `ONLINE` after window expiry, and clean `stop()`/`start()` restart while `QUOTA_DEGRADED`.

---

## 7. Comprehensive Testing, Verification & Evidence Matrix

| Test Category | Exact Scope & Commands | Mapping |
|---|---|---|
| **1. Cloud Worker & D1 Unit/Integration Tests** | `node --test implementation/v2/mcp-cloud/test/mcp-cloud.test.js` (`/health`, `/status`, OAuth 2.1 + PKCE/`aud`/cookie/Origin/Host, all 9 tools, D1 restart persistence, concurrent atomic claim, idempotency/`409`, `429` quota, `@modelcontextprotocol/sdk@1.25.2`). | `REQ-P1-001`–`006` |
| **2. Local Agent Unit & Service Integration Tests** | `node --test implementation/v2/mcp/test/local-agent-client.test.js` + `node --test implementation/v2/mcp/test/local-agent-service-integration.test.js` (17 scenarios: lifecycle start/stop, DPAPI+ACL fail-closed, metadata/inbox sync, offline/reconnect, 24h idle/busy/outage budgets, `429` quota, duplicate service lock) + new `FINDING-P1-RETRY-AFTER-01` test. | `REQ-P1-001`–`006` |
| **3. Existing Sequential Node & .NET 10 Regression Suites** | Sequential `node --test` across `cua-proxy`, `core-foundation`, `evidence-collector`, `mcp-gateway`, `desktop-bridge`, `installer-rollback`, `mcp-http-adapter`, `mcp-always-on`, `mcp-cloud`, `mcp-cloud-nine-tools-and-security`, `local-agent-client`, `local-agent-service-integration` (`123/123` PASS across `12` suites) + `dotnet test implementation/v2/desktop/Governance.V2.Desktop.sln -c Release --no-restore` (`11/11` PASS) in controlled workspace. | `REQ-P1-006` |
| **4. Live Cloud Deployment & ChatGPT Web 9-Tool E2E** | `GATE-P1-A` (`wrangler` deploy + `/health` + `/status` + Free-plan check) + `GATE-P1-B` (live ChatGPT Web OAuth + individual results for all 9 tools + unique isolated `submit_task_inbox` remaining `INBOX_PENDING_OWNER_APPROVAL`). *(Historical `4c3f07e` Quick Tunnel 3-tool E2E preserved as historical only.)* | `REQ-P1-007`, `GATE-P1-A`, `B` |
| **5. Live Local Agent Offline/Recovery & CUA UIA** | `GATE-P1-C` & `GATE-P1-D`: Stop Local Agent -> verify cloud-native works & local tools return `LOCAL_AGENT_OFFLINE` -> restart Local Agent -> verify auto-recovery + background-only CUA UIA check (`0` foreground/approval clicks). | `REQ-P1-007`, `GATE-P1-C`, `D` |
| **6. Sustained 24–72h Free-Tier Production Soak** | `GATE-P1-F`: Measure actual Worker requests, CPU ms, D1 reads/writes, and quota recovery over 24–72h and compare against simulated estimates (`~2,904`–`4,174` req/day). | `REQ-P1-005`, `007`, `GATE-P1-F` |

> [!NOTE]
> Automated test `PASS` results and simulated budgets never substitute for live `GATE-P1-A`–`GATE-P1-F` runtime evidence, Independent Architect Review, or explicit Owner acceptance.

---

## 8. Failure Handling, Recovery & Escalation Conditions

1. **Local Agent Offline / Network Outage:** Cloud MCP stays `HEALTHY` for `CLOUD_NATIVE` tools and returns explicit `LOCAL_AGENT_OFFLINE` for `LOCAL_AGENT_REQUIRED` tools; Local Agent uses `5s–300s` exponential backoff with jitter and automatically resumes heartbeat, metadata sync, and cloud inbox sync on reconnect.
2. **Quota Exhaustion (`429 QUOTA_EXHAUSTED`):** Worker enforces `MAX_DAILY_REQUESTS_GUARD = 80000` / `MAX_DAILY_WRITES_GUARD = 80000` returning `429` with `Retry-After: 3600`; Local Agent honors `Retry-After` up to 24h, persists non-secret cooldown across restarts (`local-agent-quota-state.json`), and transitions to `QUOTA_DEGRADED`.
3. **DPAPI / ACL / Auth Failure:** Local Agent fails closed (`START_FAILED`, `LOCAL_AGENT_ONLINE: false` in `mcp-health.json`) and never falls back to unauthenticated requests.
4. **Escalation Triggers (Stop & Request Owner Input):**
   - `GATE-P1-A`: Owner `wrangler login`, D1 creation, `wrangler secret put`, or `wrangler deploy`.
   - `GATE-P1-B`: Owner interactive ChatGPT Web connector pairing and OAuth consent.
   - Any Free-tier limit that cannot be met within `$0/month` without paid activation.
   - Any defect requiring changes to frozen v1 `implementation/`, `implementation/v2/core/` security invariants, or protected state.

---

## 9. Completion Report & Mandatory Acceptance Package

The final Phase completion report (`reports/p1/PHASE-1-COMPLETION-REPORT.md`) MUST include all 9 acceptance package elements:
1. Requirement-to-Gate Traceability Matrix (`REQ-P1-001`–`REQ-P1-008` mapped to `GATE-P1-A`–`GATE-P1-G`).
2. Exact test and build commands executed.
3. Actual observed test results, pass/fail counts, and exit codes.
4. Redacted live `GATE-P1-A`–`GATE-P1-F` runtime evidence (individual 9-tool ChatGPT Web results, offline/recovery trace, CUA background audit, 24–72h soak telemetry) under `reports/p1/evidence/phase-1/` (clearly separating historical `4c3f07e` tunnel evidence).
5. Git baseline SHA, final commit SHA, parent SHA, and `HEAD == origin/main` confirmation.
6. Exact changed-file inventory (`Added / Modified / Renamed / Deleted`).
7. Protected-state verification (`implementation/broker/state/`, `C:\PROJECT\broker-test`, legacy v1 `implementation/`, live Owner `inbox.json`).
8. Known limitations, open findings (`FINDING-P1-RETRY-AFTER-01` must be resolved prior to closure), and Free-tier capacity comparison.
9. Final 7-state acceptance checklist (`IMPLEMENTATION COMPLETE`, `AUTOMATED VERIFICATION PASSED`, `INDEPENDENT REVIEW PASSED`, `DEPLOYMENT VERIFIED`, `RUNTIME VERIFIED`, `OWNER ACCEPTED`, `PHASE COMPLETE`).
