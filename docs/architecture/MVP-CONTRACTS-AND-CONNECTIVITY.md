# MVP Contracts & ChatGPT Web Connectivity

**Owner:** Project Owner  
**Purpose:** Authoritative technical contracts for the `GOV-P1` MVP vertical slice (Project Registry, Task Inbox, Minimal MCP Gateway, Local Evidence, ChatGPT Web connectivity, authentication, and threat model).  
**Status:** `AUTHORITATIVE — GOV-P1-R6 OWNER APPROVED (0e8f6f5); ADR-018 / DEC-020; P1-1..3, P1-5, & P1-0 OWNER ACCEPTED; GOV-P1-4 PROPOSED (NOT IMPLEMENTED / NOT AUTHORIZED)`  
**Last Updated:** `2026-12-23`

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
- `submissionSource`: Identifies the **delivery channel** (e.g., `chatgpt-web-https`, `chatgpt-web-oauth`, `chatgpt-web-tunnel:<tunnel_id>` when optional OpenAI tunnel is used, or `owner-desktop`). Neither a channel identifier nor `owner-desktop` proves verified human identity.
- `submittedBy`: Records an authenticated individual actor **only when actually verified** (e.g., a verified OAuth subject on the public HTTPS path). Whenever no verified human identity exists (including unauthenticated local stdio or direct-launch Desktop UI), Governance sets `submittedBy = "UNKNOWN_ACTOR"`.
- `submittedAtUtc`: Generated server-side in ISO-8601 UTC.
- `status`: Always initialized server-side to `INBOX_PENDING_OWNER_APPROVAL` (never auto-executes).
- **Local Approval Trust Boundary (Enrolled Windows Account — No Mandatory Login Screen):**
  - **Account-Level Principal:** The enrolled Windows account (`ownerWindowsSid`) is the local Owner security principal. Every process running under that Windows account shares its SID and `CurrentUser` NTFS ACL access; **SID matching does NOT prove a request originated from Governance Desktop and does NOT prove verified human identity.**
  - **Approval-Intent Enforcement & Limitation:** Governance Core accepts approvals only through an explicit Owner confirmation action in Governance Desktop over a constrained local approval operation (never exposed through MCP). Under the Windows security model without a separate login/auth boundary, same-account processes are inside the trusted boundary, and the approval workflow does **not** defend against malicious processes running under that same Windows account.
  - **Bootstrap Enrollment Ceremony:** First-run enrollment requires an explicit interactive confirmation in Governance Desktop (or explicit CLI enrollment) that displays the detected Windows account name and SID and requires Owner confirmation before writing `%LOCALAPPDATA%\Governance\v2\owner-policy.json` (`CurrentUser + SYSTEM` NTFS ACLs). Core never silently auto-enrolls or overwrites an existing `ownerWindowsSid` (changing it requires explicit re-enrollment/reset by the Owner). `CurrentUser + SYSTEM` ACLs protect `owner-policy.json` against *other* Windows users, **not** against processes running as the *same* user. Missing, corrupt, or ACL-invalid enrollment, or a non-matching SID, fails closed (`OWNER_SID_UNVERIFIED` / `OWNER_POLICY_INVALID` / `OWNER_SID_MISMATCH`).
  - **Audit Semantics:** Upon authorized approval, Governance records `approvalSource = "owner-desktop"` (UI channel only), `approvedPrincipal = "windows-sid:<SID>"` (system-observed Windows account only — **not** verified human identity), and server-generated `approvedAtUtc`. `approvedBy` records `"UNKNOWN_ACTOR"` if no verified human identity exists (and any unverified/mismatched principal fails closed). *Limitation:* Multiple people sharing the same Windows account cannot be distinguished.
- **Strict Rejection Rule:** Any caller payload supplying `submissionSource`, `submittedBy`, `submittedAtUtc`, `approvalSource`, `approvedPrincipal`, `approvedBy`, `approvedAtUtc`, `status`, or any unknown field MUST be rejected fail-closed (`400 VALIDATION_FAILED`, field error code `FORBIDDEN_SERVER_OWNED_FIELD` or `UNKNOWN_FIELD`) and audit-logged.

### 2.3 Limits & Idempotency
- **Payload & Rate Limits:** Max request body `32 KB`; max `10` submissions/minute; max `50` pending `INBOX_PENDING_OWNER_APPROVAL` items.
- **Duplicate / Replay Handling:** Keyed on `(projectId, taskId)`:
  - Identical canonical payload hash → idempotent `200 OK` returning the existing submission record (no duplicate queue entry).
  - Conflicting payload hash for same `(projectId, taskId)` → rejected `409 DUPLICATE_TASK_ID_CONFLICT`.

---

## 3. Minimal MCP Gateway Contract

- **Preferred Public Transport (`GOV-P1-4`, `ADR-018`, `DEC-020` — NOT YET IMPLEMENTED):** Standard-compatible **HTTPS custom MCP** via loopback **Streamable HTTP** (`POST`/`GET` at `127.0.0.1:<port>/mcp`) exposed through evaluated HTTPS infrastructure (Cloudflare, Tailscale, or equivalent) under Governance Core-enforced authentication/authorization (`OAuth 2.1 + PKCE` or approved Core auth). Independent of ChatGPT subscription tier; public MCP implementations are protocol/schema references only, never security authorities.
- **Implemented Local Transport (`GOV-P1-3`, `OWNER APPROVED`):** **Stdio MCP** (`mcp-stdio-server.js`, `5b0e74c`) for local Core/Desktop integration and optional `openai/tunnel-client` supervision (`tunnel-client-runtime.exe run --mcp.command ... --mcp.stdio-failure-policy=exit`). OpenAI Secure MCP Tunnel is **optional, not mandatory**. Note: `init --mcp-command` is profile-generation syntax only, not the runtime `run --mcp.command` invocation.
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
- **Mandatory 5-State Status (`GOV-P1-2`):** `PRESENT` | `ABSENT` | `UNKNOWN` | `ERROR` | `STALE` *(aligned from earlier `OBSERVED` / `NOT_OBSERVED` terminology; `OBSERVED → PRESENT`, `NOT_OBSERVED → ABSENT`)*.
- **Required Provenance Record:** `{ schemaVersion, evidenceId, evidenceType, state, source, collectionMethod, collectedAtUtc, scope, target, collector, freshness, summary, data, error, integrity }`.

---

## 5. ChatGPT Web ↔ Local MCP Connectivity, Auth & Threat Model

### 5.1 Authoritative Evidence & Architecture Direction (`ADR-018`, `DEC-020`)
- **ChatGPT Custom HTTPS MCP (`DEC-020`, `2026-12-23`):** Standard-compatible **HTTPS custom MCP** is Governance's preferred ChatGPT Web integration path, **independent of ChatGPT subscription tier** (`Free`/`Plus`/`Pro`/`Business`/`Enterprise`/`Edu`). Owner-provided evidence (`SUHUL MCP Test` at `https://mcp.suhul.us/demo/mcp` on a ChatGPT Free account) confirmed ChatGPT Web connected to a custom HTTPS MCP server and executed a read-only tool (`[FACT]` for ChatGPT capability only; does **not** claim Governance `GOV-P1-4` is implemented or live-verified).
- **Help Center (`https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`):** Under **Connection**, ChatGPT Web supports **either** a public **HTTPS** MCP endpoint URL **or** **`Tunnel`** (OpenAI Secure MCP Tunnel via `tunnel_id`, documented for `Business`, `Enterprise`, and `Edu` workspaces).
- **Optional Tunnel Client (`https://github.com/openai/tunnel-client`):** Customer-run outbound-only agent connecting local MCP servers (`--mcp.server-url` / `--mcp.command` or `MCP_COMMAND` at runtime; `--mcp-command` during `init`) to `/v1/mcp/{tunnel_id}` over outbound HTTPS (`port 443` to `api.openai.com` / `mtls.api.openai.com`). Official Windows `amd64`/`arm64` binaries (`tunnel-client-runtime.exe`) exist, but OpenAI Secure MCP Tunnel is **optional, not mandatory** (`ADR-018`). Public MCP implementations serve as protocol/schema references only, never security authorities.

### 5.2 Transport & Exposure Options Comparison

| Dimension | 1. Cloudflare Quick / Named Tunnel **[PREFERRED HTTPS OPTION]** | 2. Tailscale Funnel **[PREFERRED HTTPS OPTION]** | 3. OpenAI Secure MCP Tunnel (`openai/tunnel-client`) **[OPTIONAL — NOT MANDATORY]** |
|---|---|---|---|
| **ChatGPT Web Mode** | Public HTTPS URL (`/mcp`) | Public HTTPS URL (`/mcp`) | Native `Connection: Tunnel` (`tunnel_id`) |
| **ChatGPT Plan / Workspace** | Independent of ChatGPT subscription tier (`DEC-020`; Free-tier HTTPS custom MCP observed) | Independent of ChatGPT subscription tier (`DEC-020`; Free-tier HTTPS custom MCP observed) | Business, Enterprise, or Edu + `Create plugins with MCPs` / Developer Mode |
| **Platform Org Permissions** | None (no OpenAI Platform tunnel needed) | None (no OpenAI Platform tunnel needed) | OpenAI Platform Org `Tunnels Read + Manage` (admin) + `Tunnels Read + Use` (runtime) + workspace-tunnel link |
| **Required IDs / Keys** | Named: Cloudflare account + domain; Quick: none (ephemeral `*.trycloudflare.com`) | Tailscale account + tailnet | `CONTROL_PLANE_TUNNEL_ID`, `CONTROL_PLANE_API_KEY` (runtime), `OPENAI_ADMIN_KEY` (provisioning) |
| **Windows Runtime** | Official `cloudflared.exe`, outbound only | Official Tailscale Windows client | Official `tunnel-client-runtime.exe` (`amd64`/`arm64`), outbound `443` only |
| **Cost / Availability** | Free tier (Quick: no account; Named: free account + domain) | Free personal tier (`*.ts.net`) | Depends on Owner's ChatGPT workspace & OpenAI Platform Org access |
| **Security & Failure Modes** | Exposes public `/mcp` URL under Governance Core auth (`OAuth 2.1 + PKCE`); Quick URL changes on restart | Exposes public `*.ts.net/mcp` under Governance Core auth (`OAuth 2.1 + PKCE`) | No public URL exposed; OpenAI brokers access; fails closed on key expiry or network drop |

*(Equivalent standard-compatible HTTPS infrastructure may also be evaluated under `GOV-P1-4`.)*

### 5.3 Pre-Implementation Feasibility Gate (`GOV-P1-0` — Accepted via `DEC-020`)
- **`GOV-P1-0` Dependency Scope:** `GOV-P1-0` gates **`GOV-P1-4` only** (ChatGPT Web E2E). `GOV-P1-1`–`GOV-P1-3` and `GOV-P1-5` are already `OWNER ACCEPTED`.
- **Resolved Feasibility Outcome (`DEC-020`, `2026-12-23`):** **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (`P1-0-A`: `NOT_APPLICABLE`, subscription-tier independent; `P1-0-B`: `PASS`, Free-account HTTPS custom MCP verified; `P1-0-C`: `NOT_APPLICABLE`, OpenAI Secure MCP Tunnel optional; `P1-0-D`: `PASS`, `X64` host & outbound TCP 443 verified).
- **Current Implementation State:** **`GOV-P1-4` is NOT implemented yet** and awaits explicit **`Phase 1`** authorization ([PHASE-1-SPEC.md](../planning/phases/PHASE-1-SPEC.md)).

### 5.4 Concrete Local Transport & Authentication Design
1. **MCP Protocol Auth & ChatGPT Connector Modes:** Public `HTTPS` URL mode uses Governance Core-enforced authentication (`OAuth 2.1 + PKCE` or approved Core auth); optional `Connection: Tunnel` uses OpenAI workspace/tunnel brokering.
2. **Preferred Path (`GOV-P1-4` — NOT YET IMPLEMENTED) — Loopback Streamable HTTP + HTTPS Exposure + Core Auth:**
   - Local server binds strictly to `127.0.0.1:<port>/mcp` (Streamable HTTP `POST`/`GET`) and is exposed only via evaluated HTTPS infrastructure (`cloudflared`, Tailscale Funnel, or equivalent) when Owner enables it.
   - Auth endpoints (`OAuth 2.1 + PKCE` `S256` or approved Core auth): `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize` (Owner local approval UI), `/oauth/token`, `/oauth/revoke`, plus Dynamic Client Registration (`/oauth/register`) or CIMD.
   - 15-min access token; 7-day rotating refresh token (`offline_access` supported); immediate revocation via `/oauth/revoke` or Gateway toggle; signing keys & refresh state stored under `%LOCALAPPDATA%\Governance\v2\` with DPAPI (`CurrentUser`) + `CurrentUser + SYSTEM` NTFS ACLs.
   - Governance Core remains sole authority for authorization, approvals, Task Inbox (`ADR-011` server-owned fields), path jail, and audit.
3. **Optional Path — Stdio MCP via `openai/tunnel-client` (`run --mcp.command` / `MCP_COMMAND`):**
   - **Process Tree & Runtime Invocation:** `Governance Core → tunnel-client-runtime.exe → MCP stdio child (node.exe mcp-stdio-server.js)`. Exact runtime invocation:
     `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit` (or equivalent env vars `MCP_COMMAND` and `MCP_STDIO_FAILURE_POLICY=exit`).
   - **Single-Instance & Supervision:** Governance Core supervises **one** active `tunnel-client-runtime.exe` per `tunnel_id` (`Recreate` stop-before-start semantics; **zero** overlapping instances). `--mcp.stdio-failure-policy=exit` ensures child crashes exit cleanly for bounded supervisor restart.
   - **Working Directory & Environment:** Working directory `%LOCALAPPDATA%\Governance\v2\`. `CONTROL_PLANE_API_KEY` and `CONTROL_PLANE_TUNNEL_ID` are loaded from DPAPI (`CurrentUser`) into `tunnel-client` environment **only** and scrubbed from the child `mcp-stdio-server.js` environment (which receives only an explicit allowlist: `SystemRoot`, `PATH`, `LOCALAPPDATA`, `GOVERNANCE_V2_DIR`, non-secret `GOVERNANCE_TUNNEL_ID` for server-derived `submissionSource`).
   - **Health & Readiness:** `tunnel-client` readiness, child PID, and last heartbeat are written atomically to `%LOCALAPPDATA%\Governance\v2\mcp-health.json` for Local Evidence inspection.
   - **No Local OAuth Server:** Not required when using the optional stdio `tunnel-client` path.

### 5.5 Proportionate Threat Model
- **Rate / Payload / Replay:** `32 KB` Inbox limit, `10/min` rate limit, `50` max pending items, `(projectId, taskId)` idempotency/conflict check.
- **DPAPI At-Rest Limitation:** Windows DPAPI (`CurrentUser`) + restrictive NTFS ACLs protect against other OS users and offline disk theft, **not** malicious processes running under the same Windows user account.
- **Disconnect / Restart / Rotation:** Gateway defaults `OFF`; tunnel disconnect marks status `DEGRADED`/`OFFLINE` and retries with bounded backoff (`Recreate` semantics); rotating `CONTROL_PLANE_API_KEY` or OAuth signing key invalidates prior sessions cleanly; Git remains the fallback channel.

### 5.6 Transport Runtime Bounds & 120-Second Hosted Deadline
- **Documented Hosted Deadline (Optional `openai/tunnel-client`):** When using the optional OpenAI tunnel control plane, it enforces a **120-second** command response deadline (`command response deadline reached; dropping without posting a response`) and default shared-transport connection TTLs (e.g., `10m`).
- **Mandatory Local Bounds (All MCP Transports):**
  - **Per-Tool Execution Timeout:** `25 s` default / `30 s` hard ceiling (leaving a `90 s` safety margin below the `120 s` hosted deadline). Never block indefinitely.
  - **No Progress-Notification Extension Assumption:** Never assume MCP progress notifications extend the `120 s` hosted request deadline.
  - **Bounded Payloads & Evidence:** `read_project_file` capped at `128 KB`; `get_local_evidence` log tails capped at `64 KB`; `submit_task_inbox` body capped at `32 KB`; list responses capped at `200` items.
  - **Explicit Timeout Errors & Semantics:** Exceeding the `25 s`/`30 s` tool timeout rejects/resolves the tool response deadline via `Promise.race()` and returns `{ ok: false, code: "TOOL_TIMEOUT" }` immediately, while passing an `AbortSignal` to cooperative asynchronous operations. Synchronous Node.js filesystem syscalls cannot be preempted mid-syscall by `AbortController`.
