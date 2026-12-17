# MVP Contracts & ChatGPT Web Connectivity

**Owner:** Project Owner  
**Purpose:** Authoritative technical contracts for the `GOV-P1` MVP vertical slice (Project Registry, Task Inbox, Minimal MCP Gateway, Local Evidence, ChatGPT Web connectivity, authentication, and threat model).  
**Status:** `AUTHORITATIVE — P1-R5 ARCHITECTURE (PENDING REVIEW & OWNER APPROVAL)`  
**Last Updated:** `2026-12-17`

---

## 1. Project Registry Contract

The Project Registry stores project metadata and canonical absolute paths **without** duplicating, copying, or moving external project source trees.

```json
{
  "projectId": "gov-core",
  "name": "Governance",
  "canonicalRootPath": "C:\\PROJECT\\Governance",
  "docsRoot": "docs",
  "reportsRoot": "reports",
  "allowedReadRoots": ["docs", "reports", "README.md", "implementation"],
  "status": "ACTIVE",
  "registeredAtUtc": "2026-12-17T00:00:00Z"
}
```

- **Path Normalization:** `canonicalRootPath` must be an existing absolute path normalized with `path.resolve`; relative `allowedReadRoots` resolve strictly under `canonicalRootPath`.
- **Forbidden Paths (Always Denied):** `.git/`, `*.dpapi.json`, `.env*`, `credentials/`, `**/state/`, `node_modules/`, `bin/`, `obj/`, and any symlink resolving outside `canonicalRootPath`.

---

## 2. Task Inbox Schema & Validation Rules

ChatGPT Web submits proposed tasks to the Task Inbox; Governance validates the schema and holds valid submissions in `INBOX_PENDING_OWNER_APPROVAL` until the Owner explicitly approves execution by Antigravity Desktop Agent.

### 2.1 Caller-Supplied Required Fields (Strict Schema)
| Field | Type | Rule |
|---|---|---|
| `taskId` | string | `^[A-Z0-9-]+$` (e.g., `GOV-P1-1`), 3–64 chars |
| `projectId` | string | Must match an `ACTIVE` project in Project Registry |
| `phase` | string | Non-empty phase identifier (e.g., `P1`) |
| `title` | string | 5–140 chars |
| `scope` | string | Non-empty explicit scope (max 4,000 chars) |
| `nonGoals` | string[] | At least 1 explicit non-goal |
| `dependencies` | string[] | Array (may be empty `[]`) |
| `deliverables` | string[] | At least 1 concrete deliverable |
| `acceptanceCriteria` | string[] | At least 1 verifiable criterion |

### 2.2 Server-Owned Fields & Local Approval Authority (Never Trusted From Caller)
- `submissionSource`: Identifies the **delivery channel/tunnel** (e.g., `chatgpt-web-tunnel:<tunnel_id>`, `chatgpt-web-oauth`, or `owner-desktop`). Neither `tunnel_id` nor `owner-desktop` proves verified human identity.
- `submittedBy`: Records an authenticated individual actor **only when actually verified** (e.g., a verified OAuth subject on the public-HTTPS fallback). On both the primary stdio `tunnel-client` path and direct-launch Desktop UI, Governance sets `submittedBy = "UNKNOWN_ACTOR"`.
- `submittedAtUtc`: Generated server-side in ISO-8601 UTC.
- `status`: Always initialized server-side to `INBOX_PENDING_OWNER_APPROVAL` (never auto-executes).
- **Local Approval Authority (Configured Owner Windows SID — No Mandatory Login Screen):**
  - **Trusted Bootstrap Enrollment:** An explicit one-time Owner enrollment command writes `ownerWindowsSid` into `%LOCALAPPDATA%\Governance\v2\owner-policy.json` protected by restrictive `CurrentUser + SYSTEM` NTFS ACLs. Governance **never** silently trusts whichever process happens to launch the application when enrollment is missing, corrupt, or ACL-invalid.
  - **Fail-Closed Approval Enforcement:** Only a local process whose OS token SID matches the enrolled `ownerWindowsSid` (verified against ACL-checked `owner-policy.json`) may approve Task Inbox items. If the current SID cannot be obtained, `ownerWindowsSid` is missing/unverified, or the SID mismatches, approval is rejected fail-closed (`OWNER_SID_UNVERIFIED` / `OWNER_SID_MISMATCH`).
  - **Audit Fields & Limitation:** Upon authorized approval, Governance records `approvalSource = "owner-desktop"` (UI channel), `approvedPrincipal = "windows-sid:<SID>"` (system-observed Windows principal — **not** proof of verified human identity), and `approvedAtUtc`. `approvedBy` records `"UNKNOWN_ACTOR"` only if the authorized Windows principal cannot be securely established (in which case approval is rejected fail-closed and never described as verified Owner approval). *Limitation:* Multiple people sharing the same Windows account cannot be distinguished by this mechanism.
- **Strict Rejection Rule:** Any caller payload supplying `submissionSource`, `submittedBy`, `submittedAtUtc`, `approvalSource`, `approvedPrincipal`, `approvedBy`, `approvedAtUtc`, `status`, or any unknown field MUST be rejected fail-closed (`400 VALIDATION_FAILED`, field error code `FORBIDDEN_SERVER_OWNED_FIELD` or `UNKNOWN_FIELD`) and audit-logged.

### 2.3 Limits & Idempotency
- **Payload & Rate Limits:** Max request body `32 KB`; max `10` submissions/minute; max `50` pending `INBOX_PENDING_OWNER_APPROVAL` items.
- **Duplicate / Replay Handling:** Keyed on `(projectId, taskId)`:
  - Identical canonical payload hash → idempotent `200 OK` returning the existing submission record (no duplicate queue entry).
  - Conflicting payload hash for same `(projectId, taskId)` → rejected `409 DUPLICATE_TASK_ID_CONFLICT`.

---

## 3. Minimal MCP Gateway Contract

- **Primary Local Transport (OpenAI Secure MCP Tunnel):** **Stdio MCP** spawned by `tunnel-client-runtime.exe run` using runtime flag `--mcp.command` (or `MCP_COMMAND` env var) and `--mcp.stdio-failure-policy=exit` (or `MCP_STDIO_FAILURE_POLICY=exit`) — no listening localhost port and no local OAuth server required. Note: `init --mcp-command` is profile-generation syntax only, not the runtime `run --mcp.command` invocation.
- **Conditional Fallback Transport (Public HTTPS Tunnel Only):** **Streamable HTTP** (`POST`/`GET` at `/mcp`) bound strictly to `127.0.0.1:<port>` with OAuth 2.1 + PKCE.
- **Allowlisted Tools (9 Total — Zero Arbitrary File Write/Delete, Zero Command Execution):**

| Tool | Access | Purpose |
|---|---|---|
| `list_projects` | Read-only | List registered projects and metadata |
| `get_project_context` | Read-only | Return project summary, `docs/README.md`, and active phase |
| `list_project_docs` | Read-only | List files under `docs/` and `reports/` for a project |
| `read_project_file` | Read-only | Read UTF-8 text file inside `allowedReadRoots` (bounded 128 KB, path-jailed) |
| `list_tasks` | Read-only | List tasks and Inbox items with status filter |
| `get_task_detail` | Read-only | Return full task contract and execution status |
| `list_reports` | Read-only | List reports under `reports/` |
| `get_local_evidence` | Read-only | Return collected Local Evidence records by category/scope |
| `submit_task_inbox` | Write-only | Validate and enqueue a structured task into Task Inbox (`INBOX_PENDING_OWNER_APPROVAL`) |

---

## 4. Local Evidence Collection Contract

Governance collects bounded local evidence explicitly (never fabricated or inferred from missing data):

- **Explicit Scope:**
  - `process_identity`: Allowlisted Governance PIDs/process names (`broker.js`, `GovernanceHost.exe`, `server.js`, `host.js`, `tunnel-client-runtime.exe`) only — never arbitrary OS process enumeration.
  - `service_health`: Loopback `/health` or `/api/session` status of Governance services.
  - `log_tail`: Bounded tail (`<= 64 KB`, redacted) of Governance-owned logs only.
  - `runtime_state`: Governance v2 store & deployment manifest status.
  - `build_test_result`: Recorded summaries of executed Governance build/test runs.
- **Mandatory 5-State Status:** `OBSERVED` | `NOT_OBSERVED` | `UNKNOWN` | `STALE` | `ERROR`.
- **Required Provenance Record:** `{ evidenceId, category, scope, source, collectedAtUtc, ttlSeconds, status, summary, data }`.

---

## 5. ChatGPT Web ↔ Local MCP Connectivity, Auth & Threat Model

### 5.1 Authoritative OpenAI Evidence
- **Help Center (`https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`):** Custom MCP servers on ChatGPT Web are available for **ChatGPT Business, Enterprise, and Edu** workspaces (admin permission `Create plugins with MCPs` / Developer Mode). Under **Connection**, ChatGPT Web supports **either** a public **HTTPS** MCP endpoint URL **or** **`Tunnel`** (OpenAI Secure MCP Tunnel via `tunnel_id`).
- **Official Tunnel Client (`https://github.com/openai/tunnel-client`, `docs/onboarding.md`, `docs/permissions.md`, `docs/connectors.md`):** Customer-run outbound-only agent connecting local MCP servers (`--mcp.server-url` / `--mcp.command` or `MCP_COMMAND` at runtime; `--mcp-command` during `init`) to `/v1/mcp/{tunnel_id}` over outbound HTTPS (`port 443` to `api.openai.com` / `mtls.api.openai.com`). Official Windows `amd64`/`arm64` binaries (`tunnel-client-runtime.exe`) exist.

### 5.2 Tunnel Options Comparison

| Dimension | 1. OpenAI Secure MCP Tunnel (`openai/tunnel-client`) **[PREFERRED]** | 2. Cloudflare Quick / Named Tunnel **[FALLBACK]** | 3. Tailscale Funnel **[FALLBACK]** |
|---|---|---|---|
| **ChatGPT Web Mode** | Native `Connection: Tunnel` (`tunnel_id`) | Public HTTPS URL (`/mcp`) | Public HTTPS URL (`/mcp`) |
| **ChatGPT Plan / Workspace** | Business, Enterprise, or Edu + `Create plugins with MCPs` / Developer Mode | Same ChatGPT Web custom connector plan/workspace requirement | Same ChatGPT Web custom connector plan/workspace requirement |
| **Platform Org Permissions** | OpenAI Platform Org `Tunnels Read + Manage` (admin) + `Tunnels Read + Use` (runtime) + workspace-tunnel link | None (no OpenAI Platform tunnel needed) | None (no OpenAI Platform tunnel needed) |
| **Required IDs / Keys** | `CONTROL_PLANE_TUNNEL_ID`, `CONTROL_PLANE_API_KEY` (runtime), `OPENAI_ADMIN_KEY` (provisioning) | Named: Cloudflare account + domain; Quick: none (ephemeral `*.trycloudflare.com`) | Tailscale account + tailnet |
| **Windows Runtime** | Official `tunnel-client-runtime.exe` (`amd64`/`arm64`), outbound `443` only | Official `cloudflared.exe`, outbound only | Official Tailscale Windows client |
| **Cost / Availability** | Depends on Owner's ChatGPT workspace & OpenAI Platform Org access (do NOT assume zero cost or access without verification) | Free tier (Quick: no account; Named: free account + domain) | Free personal tier (`*.ts.net`) |
| **Security & Failure Modes** | No public URL exposed; OpenAI brokers access; fails closed on key expiry or network drop | Exposes public `/mcp` URL (requires Governance OAuth 2.1); Quick URL changes on restart | Exposes public `*.ts.net/mcp` (requires Governance OAuth 2.1) |

### 5.3 Pre-Implementation Feasibility Gate (`GOV-P1-0`)
- **`GOV-P1-0` Dependency Scope:** `GOV-P1-0` is a prerequisite **only for `GOV-P1-4`** (ChatGPT Web E2E). Once `GOV-P1-R5` architecture is approved, `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3`, and `GOV-P1-5` may proceed without waiting for `GOV-P1-0`.
- **Gate Check:** Verify without disclosing API keys or credentials in Git, reports, or chat: (1) Owner's ChatGPT workspace supports custom MCP connectors (`Create plugins with MCPs` / Developer Mode), and (2) Owner's OpenAI Platform Organization supports `Tunnels Read + Manage` / `Use`.
- **If `GOV-P1-0` Fails:** Do **not** block local Core/Gateway/Desktop work (`GOV-P1-1`–`P1-3`, `P1-5`). Mark **only `GOV-P1-4`** (ChatGPT Web E2E) as `BLOCKED` and retain Cloudflare/Tailscale fallback or Git-only exchange.

### 5.4 Concrete Local Transport & Authentication Design
1. **MCP Protocol Auth & ChatGPT Connector Modes:** `Connection: Tunnel` uses OpenAI workspace/tunnel brokering; public `HTTPS` URL mode uses OAuth 2.1.
2. **Primary Path — Stdio MCP via `openai/tunnel-client` (`run --mcp.command` / `MCP_COMMAND`):**
   - **Process Tree & Runtime Invocation:** `Governance Core → tunnel-client-runtime.exe → MCP stdio child (node.exe mcp-stdio-server.js)`. Exact runtime invocation:
     `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit` (or equivalent env vars `MCP_COMMAND` and `MCP_STDIO_FAILURE_POLICY=exit`).
   - **Single-Instance & Supervision:** Governance Core supervises **one** active `tunnel-client-runtime.exe` per `tunnel_id` (`Recreate` stop-before-start semantics; **zero** overlapping instances). `--mcp.stdio-failure-policy=exit` ensures child crashes exit cleanly for bounded supervisor restart.
   - **Working Directory & Environment:** Working directory `%LOCALAPPDATA%\Governance\v2\`. `CONTROL_PLANE_API_KEY` and `CONTROL_PLANE_TUNNEL_ID` are loaded from DPAPI (`CurrentUser`) into `tunnel-client` environment **only** and scrubbed from the child `mcp-stdio-server.js` environment (which receives only an explicit allowlist: `SystemRoot`, `PATH`, `LOCALAPPDATA`, `GOVERNANCE_V2_DIR`, non-secret `GOVERNANCE_TUNNEL_ID` for server-derived `submissionSource`).
   - **Health & Readiness:** `tunnel-client` readiness, child PID, and last heartbeat are written atomically to `%LOCALAPPDATA%\Governance\v2\mcp-health.json` for Local Evidence inspection.
   - **No Local OAuth Server:** Not required on the primary stdio `tunnel-client` path.
3. **Conditional Fallback — Loopback Streamable HTTP + OAuth 2.1 + PKCE (Public HTTPS Tunnel Only):**
   - Required **only** if a public HTTPS fallback tunnel (`cloudflared` / Tailscale Funnel) is used.
   - Endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize` (Owner local approval UI), `/oauth/token`, `/oauth/revoke`, plus Dynamic Client Registration (`/oauth/register`) or CIMD.
   - PKCE (`S256`) mandatory; 15-min access token; 7-day rotating refresh token (`offline_access` supported); immediate revocation via `/oauth/revoke` or Gateway toggle; signing keys & refresh state stored under `%LOCALAPPDATA%\Governance\v2\` with DPAPI (`CurrentUser`) + `CurrentUser + SYSTEM` NTFS ACLs.

### 5.5 Proportionate Threat Model
- **Rate / Payload / Replay:** `32 KB` Inbox limit, `10/min` rate limit, `50` max pending items, `(projectId, taskId)` idempotency/conflict check.
- **DPAPI At-Rest Limitation:** Windows DPAPI (`CurrentUser`) + restrictive NTFS ACLs protect against other OS users and offline disk theft, **not** malicious processes running under the same Windows user account.
- **Disconnect / Restart / Rotation:** Gateway defaults `OFF`; tunnel disconnect marks status `DEGRADED`/`OFFLINE` and retries with bounded backoff (`Recreate` semantics); rotating `CONTROL_PLANE_API_KEY` or OAuth signing key invalidates prior sessions cleanly; Git remains the fallback channel.

### 5.6 Tunnel Runtime Constraints & 120-Second Hosted Deadline
- **Documented Hosted Deadline (`openai/tunnel-client`):** OpenAI's tunnel control plane enforces a **120-second** command response deadline (`command response deadline reached; dropping without posting a response`) and default shared-transport connection TTLs (e.g., `10m`).
- **Mandatory Local Bounds:**
  - **Per-Tool Execution Timeout:** `25 s` default / `30 s` hard ceiling (leaving a `90 s` safety margin below the `120 s` hosted deadline). Never block indefinitely.
  - **No Progress-Notification Extension Assumption:** Never assume MCP progress notifications extend the `120 s` hosted request deadline.
  - **Bounded Payloads & Evidence:** `read_project_file` capped at `128 KB`; `get_local_evidence` log tails capped at `64 KB`; `submit_task_inbox` body capped at `32 KB`; list responses capped at `200` items.
  - **Explicit Timeout Errors:** Exceeding the `25 s`/`30 s` tool timeout aborts the local operation and returns a structured `{ ok: false, code: "TOOL_TIMEOUT" }` response immediately.
