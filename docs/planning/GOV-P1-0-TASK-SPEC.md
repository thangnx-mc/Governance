# GOV-P1-0 — ChatGPT Workspace & OpenAI Platform Tunnel Feasibility Task Specification

**Task ID:** `GOV-P1-0`  
**Revision:** `R1` (`2026-12-20`, baseline `e586308bbc6c69ceb9eecc1f04131763a16f983b` via `GOV-P1-0-SPEC-R1`)  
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
| **P1-0-B** | **ChatGPT Custom MCP Connector (`Plugins → Add custom MCP server` vs Legacy Developer Mode)** | Verify the current OpenAI **Plugins → Add custom MCP server** flow (`Create plugins with MCPs` workspace admin permission) and which `Connection` modes appear (`Tunnel` and/or `HTTPS`). **Do NOT treat Developer Mode as a universal prerequisite**; record legacy Developer Mode separately only when relevant to the actual UI/account flow. | `observedUiFlow` (`plugins_add_custom_mcp` \| `legacy_developer_mode` \| `neither` \| `unknown`), `observedAtUtc`, `customMcpEnabled`, `tunnelConnectionAvailable`, `httpsConnectionAvailable`, and optional `legacyDeveloperModeObserved` (`true` \| `false` \| `not_applicable`). |
| **P1-0-C** | **OpenAI Platform Organization & Principal-Separated Tunnel Permissions** | Separately verify: (1) **Tunnel Administration** (`Tunnels Read + Manage`), (2) **Tunnel Operation / Connector Selection** (`Tunnels Read + Use`), and (3) **Workspace Association** (whether the tunnel can be associated with the intended ChatGPT workspace). **Do NOT require one Owner identity to hold both permission sets** if separate authorized principals cover `Read + Manage` and `Read + Use`. | Non-secret role/identity categories without credentials: `platformOrgAvailable`, `tunnelsManageCapability` (`true` \| `false` \| `unknown`) + `tunnelsManagePrincipalCategory` (`owner_self` \| `org_admin` \| `dedicated_admin_principal` \| `none` \| `unknown`), `tunnelsUseCapability` (`true` \| `false` \| `unknown`) + `tunnelsUsePrincipalCategory` (`owner_self` \| `runtime_service_principal` \| `workspace_member` \| `none` \| `unknown`), and `workspaceTunnelAssociationSupported` (`true` \| `false` \| `unknown`). |
| **P1-0-D** | **Network & Windows Host Architecture Compatibility (Read-Only)** | Confirm outbound `HTTPS` (`port 443`) reachability policy to `api.openai.com` / `mtls.api.openai.com` and verify the host OS architecture using `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture` (`X64`, `Arm64`, etc.), comparing it directly against official `openai/tunnel-client` binary release assets (`windows-amd64` / `windows-arm64` `tunnel-client-runtime.exe`). **Do NOT use `Is64BitOperatingSystem` as proof of architecture compatibility.** | Exact `osArchitecture` (`X64`, `Arm64`, etc.), matched `tunnelClientAsset` (`windows-amd64` \| `windows-arm64` \| `UNSUPPORTED` \| `UNKNOWN`), and non-mutating network policy result (`REACHABLE` \| `BLOCKED` \| `UNKNOWN`). |

---

## 3. Feasibility Outcomes (Fail-Closed Classification)

| Outcome | Criteria | Impact on `GOV-P1-4` & `P1` |
|---|---|---|
| **`PASS`** | `P1-0-A` is eligible (`Business`/`Enterprise`/`Edu`), `P1-0-B` confirms `customMcpEnabled=true` and `tunnelConnectionAvailable=true` (via `Plugins → Add custom MCP server` or observed account flow, without requiring Developer Mode), `P1-0-C` confirms both `tunnelsManageCapability=true` and `tunnelsUseCapability=true` (whether held by one or two separate authorized principals) plus `workspaceTunnelAssociationSupported=true`, and `P1-0-D` confirms `OSArchitecture` matches an official `tunnel-client` Windows release asset and `REACHABLE` outbound `443`. | Unblocks `GOV-P1-4` using the **preferred** OpenAI Secure MCP Tunnel (`openai/tunnel-client run --mcp.command ...`). |
| **`PASS_HTTPS_FALLBACK_ONLY`** | `P1-0-A` is eligible and `P1-0-B` confirms `customMcpEnabled=true` with `httpsConnectionAvailable=true`, while `tunnelConnectionAvailable=false`, any `P1-0-C` tunnel capability/workspace association is `false`, or `P1-0-D` lacks a compatible `tunnel-client` asset. | OpenAI Secure MCP Tunnel is `BLOCKED`; `GOV-P1-4` may proceed **only** via Owner-selected public HTTPS fallback (`Cloudflare` or `Tailscale` + Loopback Streamable HTTP + OAuth 2.1 + PKCE). |
| **`BLOCKED`** | Positive evidence shows `P1-0-A` is ineligible or `P1-0-B` has `customMcpEnabled=false` (ChatGPT Web custom MCP connectors unsupported on Owner's account/workspace). | Mark **only `GOV-P1-4` (ChatGPT Web E2E)** as `BLOCKED`. Retain Git (`origin/main`) as official exchange channel (`ADR-003` / `DEC-002`) without blocking `GOV-P1-1..3` or `GOV-P1-5`. |
| **`UNKNOWN`** | One or more required checks in `P1-0-A`..`P1-0-D` remain unverified or cannot distinguish unsupported from unverified. | Remain `UNKNOWN / PENDING` fail-closed; do **not** proceed to `GOV-P1-4` or assume entitlement. |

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

---

## 7. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `ac48638` | Initial `GOV-P1-0` task specification created under `GOV-STATUS-SYNC-03` (`e586308`). |
| `R1` | `2026-12-20` | `e586308` | `GOV-P1-0-SPEC-R1`: Separated `Plugins → Add custom MCP server` flow from optional legacy Developer Mode (`P1-0-B`); separated Tunnel `Read + Manage` vs `Read + Use` by principal/role category plus workspace association (`P1-0-C`); replaced `Is64BitOperatingSystem` with `RuntimeInformation.OSArchitecture` compared against official `tunnel-client` release assets (`P1-0-D`); reconciled Section 3 outcome criteria. |
