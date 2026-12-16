# MVP Contracts & ChatGPT Web Connectivity

**Owner:** Project Owner  
**Purpose:** Authoritative technical contracts for the `GOV-P1` MVP vertical slice (Project Registry, Task Inbox, Minimal MCP Gateway, Local Evidence, and ChatGPT Web ↔ Local MCP connectivity + threat model).  
**Status:** `AUTHORITATIVE — P1 MVP SPECIFICATION (PENDING OWNER APPROVAL)`  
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

### Required Fields
| Field | Type | Rule |
|---|---|---|
| `taskId` | string | `^[A-Z0-9-]+$` (e.g., `GOV-P1-1`), unique per project |
| `projectId` | string | Must match an `ACTIVE` project in Project Registry |
| `phase` | string | Non-empty phase identifier (e.g., `P1`) |
| `title` | string | 5–140 chars |
| `scope` | string | Non-empty explicit scope |
| `nonGoals` | string[] | At least 1 explicit non-goal |
| `dependencies` | string[] | Array (may be empty `[]`) |
| `deliverables` | string[] | At least 1 concrete deliverable |
| `acceptanceCriteria` | string[] | At least 1 verifiable criterion |
| `submittedBy` | string | `"chatgpt-web"` or `"owner"` |
| `submittedAtUtc` | string | ISO-8601 UTC timestamp |

### Validation Error Response
```json
{
  "ok": false,
  "code": "VALIDATION_FAILED",
  "errors": [{ "field": "acceptanceCriteria", "code": "REQUIRED_NON_EMPTY", "message": "At least one acceptance criterion is required." }]
}
```
- Unknown fields are rejected (`strict` schema validation). Validated submissions **never** auto-execute.

---

## 3. Minimal MCP Gateway Contract (`/mcp` Streamable HTTP)

- **Transport:** MCP **Streamable HTTP** (`POST`/`GET` at `/mcp`), bound locally to `127.0.0.1:<port>`.
- **Authorization:** OAuth 2.1 + PKCE (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, bearer token verified on every request).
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

Governance collects bounded local evidence explicitly (no fabricated or inferred success):

- **Categories:** `process_identity`, `service_health`, `log_tail`, `runtime_state`, `build_test_result`.
- **Mandatory 5-State Status:**
  - `OBSERVED`: Directly measured from a live source within `ttlSeconds`.
  - `NOT_OBSERVED`: Checked cleanly; target process/file/service is absent.
  - `UNKNOWN`: Probe could not establish truth (e.g., ambiguous or unverified).
  - `STALE`: Last `OBSERVED` record exceeded `ttlSeconds`.
  - `ERROR`: Collector failed (permission, timeout, malformed output).
- **Required Provenance Record:** `{ evidenceId, category, scope, source, collectedAtUtc, ttlSeconds, status, summary, data }`.

---

## 5. ChatGPT Web ↔ Local MCP Connectivity & Threat Model

### 5.1 Authoritative Platform Requirements (Verified)
1. **No Direct `localhost`:** ChatGPT Web initiates MCP calls from OpenAI's cloud infrastructure; `http://localhost` / `127.0.0.1` is unreachable. A publicly reachable **HTTPS** `/mcp` URL is required.
2. **Streamable HTTP:** OpenAI/ChatGPT supports **Streamable HTTP** (`POST`/`GET /mcp`).
3. **OAuth 2.1 + PKCE:** Required for connectors accessing private project data and write tools (`submit_task_inbox`). Governance hosts a minimal local OAuth 2.1 endpoint backed by a DPAPI-protected signing key (no paid external IdP).

### 5.2 Zero-Cost HTTPS Exposure Options

| Option | Cost | URL Stability | Pros / Trade-offs |
|---|---|---|---|
| **Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:<port>`)** | Free (no account) | Ephemeral (`*.trycloudflare.com`) | Fastest zero-cost MVP verification; URL changes on restart (requires updating ChatGPT connector URL) |
| **Cloudflare Named Tunnel** | Free tier (requires free account + domain) | Stable custom HTTPS URL | Best permanent zero-cost production setup; outbound-only tunnel, no router port-forwarding |
| **Tailscale Funnel** | Free personal tier | Stable `*.ts.net` HTTPS URL | Zero-domain stable URL; requires Tailscale client |
| **OpenAI Secure MCP Tunnel (`openai/tunnel-client`)** | N/A | Tunnel ID | Documented for OpenAI Responses/Agents API; **ChatGPT Web custom connector support `[REQUIRES EXTERNAL VERIFICATION]`** |

### 5.3 Lifecycle, Offline & Fallback
- States: `OFFLINE` (default at startup unless Owner enables), `STARTING`, `ONLINE`, `DEGRADED`, `ERROR`.
- On tunnel drop, Governance transitions to `DEGRADED`/`OFFLINE`, logs the event, and retries with bounded backoff; **Git remains the unbroken fallback channel**.

### 5.4 Threat Model & Mitigations
- **Token Theft / Replay:** Short-lived OAuth 2.1 access tokens (15 min) + PKCE + DPAPI-protected signing key + Owner-controlled Gateway ON/OFF switch.
- **Path Traversal / Symlink Escape:** Canonical `realpath` containment check against `allowedReadRoots` + hard deny-list (`.git/`, `*.dpapi.json`, `.env*`, `credentials/`, `state/`).
- **Prompt-Injection Write Abuse:** Only `submit_task_inbox` can write; strict schema validation; tasks land in `INBOX_PENDING_OWNER_APPROVAL` and **never** auto-execute.
