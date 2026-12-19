# GOV-P1-0 — ChatGPT Workspace & OpenAI Platform Tunnel Feasibility Task Specification

**Task ID:** `GOV-P1-0`  
**Phase:** `P1 — MVP Architecture & Vertical Slice`  
**Status:** **`PROPOSED — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`** *(Do NOT execute until approved)*  
**Prepared Under:** `GOV-STATUS-SYNC-03` (`2026-12-20`)  
**Prerequisite Satisfied:** `GOV-P1-R6` (`0e8f6f5`, `OWNER APPROVED`), `GOV-P1-5` (`ac48638`, `OWNER ACCEPTED & CLOSED` via `DEC-016`)  
**Gates:** **`GOV-P1-4` ONLY** (ChatGPT Web ↔ Governance MCP Gateway connectivity & live E2E)

---

## 1. Objective & Scope Boundary

Establish, without assuming entitlements or modifying external accounts, whether the Owner's actual ChatGPT workspace and OpenAI Platform Organization satisfy the prerequisites for **OpenAI Secure MCP Tunnel** (`openai/tunnel-client` + ChatGPT Web `Connection: Tunnel`), or whether one of the documented fallback paths must be selected for `GOV-P1-4`.

---

## 2. Required Account-Side Checks & Non-Secret Evidence

> [!CAUTION]
> **Secret & Credential Prohibition:** Do **not** request, collect, log, or store passwords, API keys (`CONTROL_PLANE_API_KEY`, `OPENAI_ADMIN_KEY`), OAuth tokens, or session cookies in Git, reports, or chat. Record only categorical/boolean capability states, plan/role names, and timestamped Owner-confirmed observations or redacted UI confirmations.

| Check ID | Target System & Capability | What Must Be Verified | Allowed Non-Secret Evidence |
|---|---|---|---|
| **P1-0-A** | **ChatGPT Plan & Workspace Eligibility** | Confirm actual ChatGPT plan/workspace tier (`Business`, `Enterprise`, or `Edu` vs `Free`/`Plus`/`Pro`). Do **not** assume eligibility. | Owner-confirmed plan/workspace tier (`Business`/`Enterprise`/`Edu` vs consumer tier) and observation timestamp. |
| **P1-0-B** | **ChatGPT Custom MCP Connector & Developer Mode** | Confirm whether workspace admin permission `Create plugins with MCPs` and Developer Mode / custom MCP connector creation are enabled, and which `Connection` modes appear (`Tunnel` and/or `HTTPS`). | Boolean flags (`customMcpEnabled`, `developerModeEnabled`, `tunnelConnectionAvailable`, `httpsConnectionAvailable`). |
| **P1-0-C** | **OpenAI Platform Organization & Tunnel Permissions** | Confirm whether an OpenAI Platform Organization exists with `Tunnels Read + Manage` (admin provisioning) and `Tunnels Read + Use` (runtime key) permissions, plus workspace-to-tunnel linking support. | Boolean flags (`platformOrgAvailable`, `tunnelsManagePermission`, `tunnelsUsePermission`, `workspaceLinkSupported`). |
| **P1-0-D** | **Network & Binary Prerequisite Check (Read-Only)** | Confirm outbound `HTTPS` (`port 443`) reachability policy to `api.openai.com` / `mtls.api.openai.com` and Windows `amd64`/`arm64` host compatibility (`tunnel-client-runtime.exe`). | Host architecture (`[System.Environment]::Is64BitOperatingSystem`) and non-mutating check result (`REACHABLE` / `BLOCKED` / `UNKNOWN`). |

---

## 3. Feasibility Outcomes (Fail-Closed Classification)

| Outcome | Criteria | Impact on `GOV-P1-4` & `P1` |
|---|---|---|
| **`PASS`** | All of `P1-0-A`, `P1-0-B` (`Tunnel` mode available), `P1-0-C`, and `P1-0-D` are positively verified (`true`). | Unblocks `GOV-P1-4` using the **preferred** OpenAI Secure MCP Tunnel (`openai/tunnel-client run --mcp.command ...`). |
| **`PASS_HTTPS_FALLBACK_ONLY`** | `P1-0-A` and `P1-0-B` (`HTTPS` mode) are `true`, but `Tunnel` mode or `P1-0-C` (`Platform Org Tunnels`) is unavailable (`false`). | OpenAI Secure MCP Tunnel is `BLOCKED`; `GOV-P1-4` may proceed **only** via Owner-selected public HTTPS fallback (`Cloudflare` or `Tailscale` + Loopback Streamable HTTP + OAuth 2.1 + PKCE). |
| **`BLOCKED`** | `P1-0-A` or `P1-0-B` is `false` (ChatGPT Web custom MCP connectors unavailable on Owner's account/workspace). | Mark **only `GOV-P1-4` (ChatGPT Web E2E)** as `BLOCKED`. Retain Git (`origin/main`) as official exchange channel (`ADR-003` / `DEC-002`) without blocking `GOV-P1-1..3` or `GOV-P1-5`. |
| **`UNKNOWN`** | One or more account-side checks remain unverified by the Owner. | Remain `UNKNOWN / PENDING` fail-closed; do **not** proceed to `GOV-P1-4` or assume entitlement. |

---

## 4. Alternative Connectivity Options (If Secure MCP Tunnel Is Unavailable)

1. **Cloudflare Named / Quick Tunnel + Loopback Streamable HTTP + OAuth 2.1 + PKCE:** Requires ChatGPT Web custom `HTTPS` MCP connector support (`P1-0-A`/`P1-0-B`) and Governance OAuth 2.1 server (`127.0.0.1:<port>/mcp`).
2. **Tailscale Funnel + Loopback Streamable HTTP + OAuth 2.1 + PKCE:** Same ChatGPT Web `HTTPS` connector + OAuth 2.1 requirement; exposes `*.ts.net/mcp`.
3. **Git-Only Exchange Channel (`origin/main`):** Existing binding fallback (`ADR-003` / `DEC-002`) if ChatGPT Web custom MCP connectors are unavailable.

---

## 5. Explicit Non-Goals & Safety Boundaries

- Do **not** create a tunnel, provision API keys, modify ChatGPT/OpenAI account settings, or enable external connectivity during `GOV-P1-0`.
- Do **not** implement `GOV-P1-4` (`tunnel-client` supervisor, OAuth 2.1 endpoints, or `mcp-health.json` wiring) during `GOV-P1-0`.
- Do **not** modify `GOV-P1-1`–`P1-3`, `GOV-P1-5`, `implementation/broker/state/`, live Owner `inbox.json`, or `C:\PROJECT\broker-test`.
- Do **not** start `P2` or download/install AI models (`DEC-013`).

---

## 6. Deliverables & Acceptance Criteria

- **Deliverable:** `reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md` recording `P1-0-A`..`P1-0-D` results, explicit `PASS` / `PASS_HTTPS_FALLBACK_ONLY` / `BLOCKED` / `UNKNOWN` outcome, non-secret evidence only, and recommended `GOV-P1-4` path.
- **Acceptance:** Zero secrets committed; fail-closed outcome matches observed evidence; independent Architect review `PASS` and explicit Owner approval.
