# GOV-MCP-FREE-CLOUD-MIGRATION-01 — Cloudflare Workers Free + D1 Free Migration Report

**Task ID:** `GOV-MCP-FREE-CLOUD-MIGRATION-01`  
**Repository:** `thangnx-mc/Governance` (`main`)  
**Baseline Commit:** `a1f9bbb6db126fe5b63d39410e5894242cbfb366`  
**Date:** `2026-12-23`

---

## 1. Execution Status Summary

| Dimension | Status | Notes |
|---|---|---|
| **Implementation** | `IMPLEMENTATION COMPLETE` | Cloudflare Workers + D1 project (`implementation/v2/mcp-cloud/`) and outbound-only Windows Local Agent (`implementation/v2/mcp/src/local-agent-client.js`) implemented and verified locally. |
| **Cloud Deployment** | `DEPLOYMENT BLOCKED` | `npx wrangler whoami` exited `1`: Wrangler auth token expired / not logged in (`non-interactive`). Requires Owner `wrangler login`, D1 database creation, `wrangler secret put`, and `wrangler deploy`. |
| **ChatGPT Runtime Verification** | `BLOCKED` | Pending live `*.workers.dev` deployment and Owner pairing in ChatGPT Web. Official `@modelcontextprotocol/sdk@1.25.2` `StreamableHTTPClientTransport` compatibility passed locally against the Worker. |
| **Owner Acceptance** | `OWNER ACCEPTANCE PENDING` | Pending cloud deployment, live ChatGPT Web 9-tool + offline-PC verification, and Owner sign-off. |

---

## 2. Before / After Architecture

### Before (Windows-Hosted MCP + Cloudflare Tunnel)
- **Public Ingress:** ChatGPT Web -> Cloudflare Quick/Named Tunnel (`cloudflared.exe`) -> Windows `127.0.0.1` (`mcp-http-server.js` via `mcp-service-runner.js` + `mcp-watchdog.js`).
- **Availability Dependency:** Public MCP availability depended entirely on the Owner's Windows PC staying powered on, network-connected, and running both `mcp-service-runner.js` and `cloudflared.exe`.
- **Failure Mode:** When the Owner's PC slept, rebooted, or `cloudflared` disconnected, ChatGPT Web could not reach `/mcp` or OAuth endpoints at all.

### After (Cloudflare Workers Free + D1 Free + Outbound-Only Local Agent)
- **Public Ingress (Always-On Cloud):** ChatGPT Web -> Cloudflare `*.workers.dev` (`implementation/v2/mcp-cloud/src/worker.js`) -> Cloudflare D1 Free (`governance-mcp-db`).
- **Cloud Responsibilities:** Streamable HTTP `/mcp`, OAuth 2.1 + PKCE (`S256`), RFC 9728/8414/8707 metadata & audience enforcement, `gov_oauth_sid` consent cookie + CSRF, Origin/Host/Fetch Metadata guard, scope enforcement (`mcp:read` / `mcp:inbox:write`), cloud-native MCP tools (`list_projects`, `list_tasks`, `get_task_detail`, `submit_task_inbox`), public `/health` & `/status`, cloud audit events, and `local_requests` coordination queue.
- **Local Windows Responsibilities (Outbound-Only):** `implementation/v2/mcp/src/local-agent-client.js` initiates outbound `HTTPS` polling (`POST /agent/heartbeat`, `POST /agent/requests/claim`, `POST /agent/requests/:id/result`, `POST /agent/sync-metadata`, `GET /agent/inbox`) authenticated via DPAPI-protected bearer token (`SHA-256` hash stored in Worker secret `LOCAL_AGENT_TOKEN_HASH`).
  - **Zero inbound ports** on the Owner machine.
  - **Zero Cloudflare Tunnel** required for public MCP.
  - **Offline behavior:** When the Local Agent is offline, Cloud MCP remains available (`cloudHealth: HEALTHY`, `localAgentStatus: LOCAL_AGENT_OFFLINE`), all `CLOUD_NATIVE` tools (including `submit_task_inbox`) continue working against D1, `HYBRID` `get_project_context` returns cloud metadata with `localAgentStatus: LOCAL_AGENT_OFFLINE`, and `LOCAL_AGENT_REQUIRED` tools return explicit `LOCAL_AGENT_OFFLINE`.

---

## 3. Nine-Tool Classification Matrix

| # | Tool Name | Scope | Classification | Execution Location | Offline Local Agent Behavior |
|---|---|---|---|---|---|
| 1 | `list_projects` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`projects_metadata`) | Fully operational |
| 2 | `get_project_context` | `mcp:read` | `HYBRID` | Worker + D1 base metadata/counts + optional Local Agent `docsReadme`/`phasePlan` | Returns cloud metadata/counts + `localAgentStatus: LOCAL_AGENT_OFFLINE` |
| 3 | `list_project_docs` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Windows Local Agent | Returns `LOCAL_AGENT_OFFLINE` |
| 4 | `read_project_file` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Windows Local Agent (`fileText` normalized) | Returns `LOCAL_AGENT_OFFLINE` |
| 5 | `list_tasks` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`tasks_metadata` + `task_inbox`) | Fully operational |
| 6 | `get_task_detail` | `mcp:read` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`tasks_metadata` + `task_inbox`) | Fully operational |
| 7 | `list_reports` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Windows Local Agent | Returns `LOCAL_AGENT_OFFLINE` |
| 8 | `get_local_evidence` | `mcp:read` | `LOCAL_AGENT_REQUIRED` | Enqueued in D1 `local_requests` -> Windows Local Agent | Returns `LOCAL_AGENT_OFFLINE` |
| 9 | `submit_task_inbox` | `mcp:inbox:write` | `CLOUD_NATIVE` | Cloudflare Worker + D1 (`task_inbox` with `INBOX_PENDING_OWNER_APPROVAL`) | Fully operational; queued for local pull without auto-approval |

---

## 4. Data Ownership & Trust Boundaries

| Data Category | Authoritative Store | Allowed in Cloudflare D1? | Trust / Authority Rule |
|---|---|---|---|
| OAuth Clients, Auth Sessions, Auth Codes, Refresh Token Hashes, Revoked JTIs | Cloudflare D1 | Yes (hashes/tokens only) | Refresh tokens stored as `SHA-256` hex hashes; single-use codes/sessions; JWT signed with `OAUTH_SIGNING_SECRET`. |
| Permitted Project & Task Metadata | Local Core -> synced to D1 | Yes (non-sensitive only) | `syncPermittedMetadata()` explicitly strips `rootPath`, `allowedReadRoots`, `docsRoot`, `reportsRoot`. Worker rejects forbidden keys (`400 FORBIDDEN_PRIVATE_FIELD`). |
| Cloud Task Inbox Submissions | Cloudflare D1 (`task_inbox`) | Yes | Always created with `status = 'INBOX_PENDING_OWNER_APPROVAL'`, server-owned `submissionSource`, `submittedBy`, `submittedAtUtc`. Cloud can **never** approve or dispatch. |
| Owner Approval, Execution, Desktop Bridge, CUA | Local Windows Core / Desktop | **No** | Owner approval remains strictly local; Local Agent only executes the 5 allowlisted read-only tools. |
| DPAPI `CurrentUser` Secrets & Owner Credentials | Local Windows (`Owner + SYSTEM` ACL) | **Never** | Never uploaded to D1 or transmitted; `LOCAL_AGENT_TOKEN_HASH` stores only the `SHA-256` hash on Cloudflare. |
| Private Local Files & Unrestricted Evidence | Local Windows Filesystem | **Never** | Bounded reads (`<= 128 KB`), path jail, symlink escape checks, and `sanitizeEvidenceValue()` secret redaction run locally before returning responses. |

---

## 5. Free-Tier Resource Inventory & Cost Verification (`$0/month`)

| Resource Name | Provider | Current Plan | Free Quota | Expected Usage | Possible Overage Behavior | Billing Risk | Verification Evidence |
|---|---|---|---|---|---|---|---|
| `governance-mcp-cloud` Worker | Cloudflare | **Workers Free** | 100,000 requests/day (UTC reset), 10 ms CPU/invocation, 128 MB RAM, 50 subrequests/req | ~2,000–6,000 req/day (including 15s Local Agent heartbeats + ChatGPT MCP calls) | Hard stop / error response until UTC daily reset (no auto-billing) | **$0** (Workers Paid NOT enabled) | Official `developers.cloudflare.com` docs + `MAX_DAILY_REQUESTS_GUARD = 80000` (`429 QUOTA_EXHAUSTED`) |
| `governance-mcp-db` | Cloudflare D1 | **D1 Free** | 5,000,000 rows read/day, 100,000 rows written/day, 5 GB total storage, 500 MB/DB, 7-day Time Travel | ~10,000–30,000 rows read/day, ~6,000–12,000 rows written/day, < 10 MB storage | Daily Free-tier limit enforced; no overage charges without Workers Paid | **$0** | Official `developers.cloudflare.com` docs + `MAX_DAILY_WRITES_GUARD = 80000` |
| `*.workers.dev` HTTPS endpoint | Cloudflare | **Free Subdomain** | Included free with Workers Free | 1 subdomain (`governance-mcp-cloud.<subdomain>.workers.dev`) | N/A | **$0** | `workers_dev = true` in `wrangler.toml`; no custom domain purchased |
| Durable Objects / KV / Paid Add-ons | N/A | **Not Used** | N/A | 0 | N/A | **$0** | Absent from `wrangler.toml` and codebase |

**Total Recurring Infrastructure Cost:** **$0.00 / month**.

---

## 6. Security Review Summary

1. **OAuth 2.1 + PKCE (`S256`) + RFC 8707 Audience Binding:** Preserved in `implementation/v2/mcp-cloud/src/oauth-d1.js`. Missing or mismatched `aud` is rejected (`401 INVALID_AUDIENCE`). Authorization sessions and codes are single-use via atomic D1 `UPDATE ... WHERE used = 0`. Refresh token reuse revokes the entire `family_id`.
2. **Consent Cookie + CSRF + Optional Passcode:** `GET /oauth/authorize` sets `HttpOnly; SameSite=Lax; Path=/oauth/authorize` (+ `Secure` on `https://`) `gov_oauth_sid` cookie and CSP `form-action 'self' <redirectOrigin>`. `POST /oauth/authorize` validates constant-time equality of `gov_oauth_sid` and form `csrf`, plus optional `OWNER_CONSENT_PASSCODE_HASH`.
3. **Origin, Host & Fetch Metadata Guard:** `implementation/v2/mcp-cloud/src/origin-guard-web.js` preserves `origin-guard.js` rules (rejects wildcard `*`, validates `Host`, rejects browser requests missing `Origin` except top-level `GET /oauth/authorize`, permits `Sec-Fetch-Mode: cors` without `Origin` only when authenticated).
4. **Scope Enforcement:** `mcp:read` for the 8 read-only tools; `mcp:inbox:write` required for `submit_task_inbox` (`403 INSUFFICIENT_SCOPE` + `WWW-Authenticate`).
5. **ChatGPT Web `"content"` Key Compatibility:** `normalizeHttpToolPayload()` in `worker.js` preserves `content` -> `fileText` normalization for `read_project_file` and `get_project_context`.
6. **Atomic Local Claiming & Replay/Expiry Guards:** `claimNextLocalRequest()` expires stale items and uses conditional `UPDATE ... WHERE request_id = ? AND status = 'PENDING' AND expires_at_ms > ? AND attempt_count < max_attempts` (`meta.changes === 1`). `local-agent-client.js` enforces `https://`, zero inbound listening ports, `ALLOWED_LOCAL_TOOLS` allowlist, duplicate `requestId` deduplication, expiry rejection (`TASK_EXPIRED`), and DPAPI + `Owner + SYSTEM` ACL token storage.
7. **Owner Approval Boundary:** `submit_task_inbox` always persists `INBOX_PENDING_OWNER_APPROVAL` with server-owned metadata and never triggers approval or dispatch.

---

## 7. Migration, Provisioning & Rollback Procedure

### Provisioning Steps (Owner Action Required)
1. Authenticate Wrangler to the Owner's Free Cloudflare account: `npx wrangler login` -> verify `npx wrangler whoami` (confirm Free plan; do **not** enable Workers Paid).
2. Create D1 Free database: `cd implementation\v2\mcp-cloud && npx wrangler d1 create governance-mcp-db`, then update `database_id` in `wrangler.toml`.
3. Apply remote migration: `npx wrangler d1 migrations apply governance-mcp-db --remote`.
4. Provision secrets via `wrangler secret put` (never in `wrangler.toml` or chat):
   - `OAUTH_SIGNING_SECRET`
   - `LOCAL_AGENT_TOKEN_HASH`
   - `OWNER_CONSENT_PASSCODE_HASH` (optional)
5. Deploy Worker: `npx wrangler deploy`, set `PUBLIC_ORIGIN` in `wrangler.toml` to the assigned `https://governance-mcp-cloud.<subdomain>.workers.dev`, and redeploy.
6. Save the Local Agent token locally using `saveDpapiAgentToken()` (`Owner + SYSTEM` ACL) and start `createLocalAgentClient()` on Windows.

### Rollback Procedure
- **Cloud Rollback:** `npx wrangler rollback` restores the previous Worker deployment; `wrangler delete` removes the Worker if decommissioned.
- **Local Fallback:** Existing `implementation/v2/mcp/src/mcp-http-server.js` and `mcp-service-runner.js` were left intact and verified (`97/97` existing Node tests pass) for immediate fallback if needed.

---

## 8. Test Evidence

- **Cloud MCP Suite (`implementation/v2/mcp-cloud/test/mcp-cloud.test.js`):** `5/5` PASS
  - `/health`, `/status`, OAuth discovery & `Host` validation
  - OAuth PKCE `S256`, `gov_oauth_sid` cookie, `aud` enforcement, code replay rejection, refresh token rotation & reuse detection
  - All 9 tools (`tools/list`), `submit_task_inbox` (`INBOX_PENDING_OWNER_APPROVAL`), idempotent replay (`200`), `409 DUPLICATE_TASK_ID_CONFLICT`, D1 persistence across Worker restarts (file-backed SQLite in controlled workspace), `LOCAL_AGENT_OFFLINE` behavior, hybrid `get_project_context`
  - Concurrent atomic claim race (1 winner out of 2 concurrent agents), `mcp:read` vs `mcp:inbox:write` scope enforcement, `429 QUOTA_EXHAUSTED` guard, invalid Local Agent token `401`
  - Official `@modelcontextprotocol/sdk@1.25.2` `StreamableHTTPClientTransport` `initialize`, `listTools`, `callTool` against Cloud Worker
- **Local Agent Suite (`implementation/v2/mcp/test/local-agent-client.test.js`):** `3/3` PASS
  - `https://` enforcement, zero inbound ports, DPAPI + ACL token protection
  - Safe metadata sync (strips local filesystem paths), end-to-end `read_project_file` with `fileText` normalization & secret redaction
  - Duplicate delivery deduplication, `TASK_EXPIRED` rejection, `UNAUTHORIZED_LOCAL_TOOL` refusal (`submit_task_inbox`, `approve_task`, `dispatch_task`), exponential reconnect backoff
- **Existing & Regression Suites (`10/10` Node suites = `105/105` PASS, `.NET 10` = `11/11` PASS):**
  - `implementation/v2/cua-prototype/test/cua-proxy.test.js`: `17/17` PASS
  - `implementation/v2/core/test/core-foundation.test.js`: `17/17` PASS
  - `implementation/v2/core/test/evidence-collector.test.js`: `13/13` PASS
  - `implementation/v2/mcp/test/mcp-gateway.test.js`: `11/11` PASS
  - `implementation/v2/desktop/test/desktop-bridge.test.js`: `4/4` PASS
  - `implementation/v2/desktop/test/installer-rollback.test.js`: `14/14` PASS
  - `implementation/v2/mcp/test/mcp-http-adapter.test.js`: `15/15` PASS
  - `implementation/v2/mcp/test/mcp-always-on.test.js`: `6/6` PASS
  - `implementation/v2/mcp-cloud/test/mcp-cloud.test.js`: `5/5` PASS
  - `implementation/v2/mcp/test/local-agent-client.test.js`: `3/3` PASS
  - `.NET 10` Release (`Governance.V2.Desktop.sln`): `11/11` PASS
- **Independent Reviewer (`Independent Free-Cloud Migration Reviewer`):** `PASS` (verified `$0/month` free-tier compliance, 0 Node.js-only APIs in `mcp-cloud/src/*.js`, OAuth/PKCE/`aud`/Origin/Fetch-Metadata/scope controls, D1 atomic claim & `INBOX_PENDING_OWNER_APPROVAL` invariants, Local Agent outbound-only & DPAPI+ACL boundaries, and report honesty).
- **Secret Scan & Protected State:** `REAL_SECRET_HITS=0`; `implementation/broker/state/`, `C:\PROJECT\broker-test`, and live `%LOCALAPPDATA%\Governance\v2\inbox.json` preserved untouched.

---

## 9. Actual Deployment & ChatGPT Runtime Result

- **Cloudflare Account Check (`npx --yes wrangler whoami`):** Exited `1` (`Not logged in. Your auth token has expired and could not be refreshed, and the environment is non-interactive.`).
- **Cloud Deployment Status:** `DEPLOYMENT BLOCKED` (no live `*.workers.dev` URL provisioned yet).
- **ChatGPT Web Runtime Status:** `BLOCKED` (awaiting cloud deployment + Owner pairing of the deployed `https://governance-mcp-cloud.<subdomain>.workers.dev/mcp` URL in ChatGPT Web).

---

## 10. Outstanding Blockers & Required Owner Actions

1. Run `wrangler login` in an interactive terminal on a **Cloudflare Free** account (do not enable Workers Paid).
2. Create the D1 database (`wrangler d1 create governance-mcp-db`), apply `0001_initial.sql`, and set `OAUTH_SIGNING_SECRET` + `LOCAL_AGENT_TOKEN_HASH` via `wrangler secret put`.
3. Deploy with `wrangler deploy` and verify `GET https://<worker>.workers.dev/health`.
4. Pair the `workers.dev` URL in ChatGPT Web and verify all 9 tools (including `submit_task_inbox` landing in `INBOX_PENDING_OWNER_APPROVAL` and cloud availability while the Owner PC is offline).
