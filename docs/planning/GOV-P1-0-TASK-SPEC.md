# GOV-P1-0 — ChatGPT Workspace & OpenAI Platform Tunnel Feasibility Task Specification

**Task ID:** `GOV-P1-0`  
**Revision:** `R2` (`2026-12-20`, baseline `05384d2a23bae1eaf1a8f62fc31e67f0ef62e72c` via `GOV-P1-0-SPEC-R2`)  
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
| **P1-0-D** | **OpenAI Tunnel-Specific Network & Windows Host Architecture Compatibility (Read-Only)** | Scope strictly to **OpenAI Secure MCP Tunnel** prerequisites: confirm outbound `HTTPS` (`port 443`) reachability policy to `api.openai.com` / `mtls.api.openai.com` (`tunnelOutboundReachability`) and verify the host OS architecture using `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture` (`X64`, `Arm64`, etc.), comparing it directly against official `openai/tunnel-client` binary release assets (`windows-amd64` / `windows-arm64` `tunnel-client-runtime.exe`). **Do NOT use `Is64BitOperatingSystem` as proof of architecture compatibility, and do NOT interpret a failed tunnel-client route or incompatible tunnel-client asset as proof that a public HTTPS fallback works.** | Exact `osArchitecture` (`X64`, `Arm64`, etc.), matched `tunnelClientAsset` (`windows-amd64` \| `windows-arm64` \| `UNSUPPORTED` \| `UNKNOWN`), and tunnel-specific network policy result (`tunnelOutboundReachability`: `REACHABLE` \| `BLOCKED` \| `UNKNOWN`). *(Fallback-specific endpoint reachability, DNS/TLS, OAuth 2.1, and inbound exposure are outside `P1-0` and belong to `P1-4`.)* |

---

## 3. Feasibility Outcomes (Fail-Closed Classification)

`GOV-P1-0` strictly separates three distinct concepts and never infers one from another:
1. **OpenAI Secure MCP Tunnel availability** (`P1-0-B` `tunnelConnectionAvailable` + `P1-0-C` permissions/workspace association + `P1-0-D` tunnel-client asset & tunnel outbound reachability).
2. **ChatGPT custom MCP public HTTPS connection availability** (`P1-0-A` eligibility + `P1-0-B` `customMcpEnabled` & `httpsConnectionAvailable`).
3. **Actual selected fallback endpoint reachability & operational readiness** (deployment, DNS/TLS, OAuth 2.1 + PKCE, inbound exposure, and E2E tool calls — **strictly outside `GOV-P1-0`**; requires separate `GOV-P1-4` authorization and validation).

> [!IMPORTANT]
> **Eligibility vs. Proven Connectivity:** `HTTPS_FALLBACK_CANDIDATE` indicates **eligibility for subsequent `GOV-P1-4` fallback validation only** — never proof that the fallback path works operationally. Unresolved `UNKNOWN` conditions must **never** be treated as negative (`false`) results to force a fallback classification.

| Outcome | Criteria | Impact on `GOV-P1-4` & `P1` |
|---|---|---|
| **`PASS`** | `P1-0-A` is eligible (`Business`/`Enterprise`/`Edu`), `P1-0-B` confirms `customMcpEnabled=true` and `tunnelConnectionAvailable=true` (via `Plugins → Add custom MCP server` or observed account flow, without requiring Developer Mode), `P1-0-C` confirms both `tunnelsManageCapability=true` and `tunnelsUseCapability=true` (whether held by one or two separate authorized principals) plus `workspaceTunnelAssociationSupported=true`, and `P1-0-D` confirms `OSArchitecture` matches an official `tunnel-client` Windows release asset and `tunnelOutboundReachability=REACHABLE`. | Unblocks `GOV-P1-4` using the **preferred** OpenAI Secure MCP Tunnel (`openai/tunnel-client run --mcp.command ...`). |
| **`HTTPS_FALLBACK_CANDIDATE`** | `P1-0-A` is eligible, `P1-0-B` confirms `customMcpEnabled=true` and `httpsConnectionAvailable=true`, **at least one** OpenAI Secure MCP Tunnel prerequisite is positively **`false`** / **`UNSUPPORTED`** / **`BLOCKED`** (not `unknown`), **zero** unresolved `UNKNOWN` conditions are treated as negative results, and the Owner has explicitly selected an allowed fallback architecture (`selectedFallbackArchitecture`: `cloudflare` \| `tailscale`). | OpenAI Secure MCP Tunnel is unavailable; `GOV-P1-4` is **eligible for subsequent fallback validation** under separate `GOV-P1-4` authorization (Cloudflare or Tailscale + Loopback Streamable HTTP + OAuth 2.1 + PKCE). Does **not** prove fallback operational readiness. |
| **`BLOCKED`** | Positive evidence shows `P1-0-A` is ineligible or `P1-0-B` has `customMcpEnabled=false` (ChatGPT Web custom MCP connectors unsupported on Owner's account/workspace), or both `tunnelConnectionAvailable=false` and `httpsConnectionAvailable=false`. | Mark **only `GOV-P1-4` (ChatGPT Web E2E)** as `BLOCKED`. Retain Git (`origin/main`) as official exchange channel (`ADR-003` / `DEC-002`) without blocking `GOV-P1-1..3` or `GOV-P1-5`. |
| **`UNKNOWN`** | Any required check in `P1-0-A`..`P1-0-D` remains unverified (`unknown`), evidence cannot distinguish unsupported from unverified, or `HTTPS_FALLBACK_CANDIDATE` preconditions lack explicit Owner fallback selection. | Remain `UNKNOWN / PENDING` fail-closed; do **not** proceed to `GOV-P1-4`, assume entitlement, or downgrade `UNKNOWN` into a fallback trigger. |

---

## 4. Alternative Connectivity Options (If Secure MCP Tunnel Is Unavailable)

1. **Cloudflare Named / Quick Tunnel + Loopback Streamable HTTP + OAuth 2.1 + PKCE:** Requires ChatGPT Web custom `HTTPS` MCP connector support (`P1-0-A`/`P1-0-B`) and Governance OAuth 2.1 server (`127.0.0.1:<port>/mcp`).
2. **Tailscale Funnel + Loopback Streamable HTTP + OAuth 2.1 + PKCE:** Same ChatGPT Web `HTTPS` connector + OAuth 2.1 requirement; exposes `*.ts.net/mcp`.
3. **Git-Only Exchange Channel (`origin/main`):** Existing binding fallback (`ADR-003` / `DEC-002`) if ChatGPT Web custom MCP connectors are unavailable.

---

## 5. Explicit Non-Goals & Safety Boundaries

- Do **not** create a tunnel, provision API keys, modify ChatGPT/OpenAI account settings, or enable external connectivity during `GOV-P1-0`.
- Do **not** deploy fallback endpoints, configure DNS/TLS, expose inbound/public routes, implement OAuth 2.1 + PKCE, or run end-to-end tool calls during `GOV-P1-0` (all of these belong to `GOV-P1-4` under separate authorization).
- Do **not** implement `GOV-P1-4` (`tunnel-client` supervisor, OAuth 2.1 endpoints, or `mcp-health.json` wiring) during `GOV-P1-0`.
- Do **not** modify `GOV-P1-1`–`P1-3`, `GOV-P1-5`, `implementation/broker/state/`, live Owner `inbox.json`, or `C:\PROJECT\broker-test`.
- Do **not** start `P2` or download/install AI models (`DEC-013`).

---

## 6. Deliverables & Acceptance Criteria

- **Deliverable:** `reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md` recording `P1-0-A`..`P1-0-D` results, explicit `PASS` / `HTTPS_FALLBACK_CANDIDATE` / `BLOCKED` / `UNKNOWN` outcome, non-secret evidence only, and (when applicable) Owner-selected `GOV-P1-4` candidate path.
- **Acceptance:** Zero secrets committed; `UNKNOWN` remains strictly fail-closed (never converted into a negative result or fallback trigger); `HTTPS_FALLBACK_CANDIDATE` requires positive `customMcpEnabled=true`, `httpsConnectionAvailable=true`, Owner fallback selection, and positive `false`/`UNSUPPORTED`/`BLOCKED` on tunnel prerequisites without claiming operational fallback readiness; independent Architect review `PASS` and explicit Owner approval.

---

## 7. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `ac48638` | Initial `GOV-P1-0` task specification created under `GOV-STATUS-SYNC-03` (`e586308`). |
| `R1` | `2026-12-20` | `e586308` | `GOV-P1-0-SPEC-R1`: Separated `Plugins → Add custom MCP server` flow from optional legacy Developer Mode (`P1-0-B`); separated Tunnel `Read + Manage` vs `Read + Use` by principal/role category plus workspace association (`P1-0-C`); replaced `Is64BitOperatingSystem` with `RuntimeInformation.OSArchitecture` compared against official `tunnel-client` release assets (`P1-0-D`); reconciled Section 3 outcome criteria. |
| `R2` | `2026-12-20` | `05384d2` | `GOV-P1-0-SPEC-R2`: Separated OpenAI Tunnel availability, ChatGPT custom MCP HTTPS availability, and P1-4 fallback operational readiness; renamed `PASS_HTTPS_FALLBACK_ONLY` to `HTTPS_FALLBACK_CANDIDATE` (eligibility for P1-4 validation only, requiring positive custom MCP + HTTPS + Owner fallback selection + zero `UNKNOWN`-as-negative); split tunnel-specific connectivity (`P1-0-D`) from P1-4 fallback endpoint deployment/DNS/TLS/OAuth/E2E checks; preserved fail-closed `UNKNOWN` acceptance criteria. |
