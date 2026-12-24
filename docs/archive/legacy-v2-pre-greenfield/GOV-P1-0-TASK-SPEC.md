# GOV-P1-0 — Custom MCP & Host Feasibility Assessment (Owner Accepted)

**Task ID:** `GOV-P1-0`  
**Revision:** `R5` (`2026-12-23`, reconciled under `GOV-PHASE-PLAN-REBASELINE-01-R2` / `DEC-020`; `R3` execution preserved at `4dd7796`)  
**Phase:** `Phase 1 — Core & Desktop MVP Completion`  
**Status:** **`FEASIBILITY APPROVED — OWNER ACCEPTED`** *(Closed via `DEC-020`; no further account eligibility or OpenAI Tunnel permission checks are required; `GOV-P1-4` is consolidated into [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) and remains `PROPOSED — NOT AUTHORIZED`)*  
**Prepared Under:** `GOV-STATUS-SYNC-03` (`2026-12-20`)  
**Prerequisite Satisfied:** `GOV-P1-R6` (`0e8f6f5`, `OWNER APPROVED`), `GOV-P1-5` (`ac48638`, `OWNER ACCEPTED & CLOSED` via `DEC-016`)  
**Gates:** **`GOV-P1-4` ONLY** (ChatGPT Web ↔ Governance MCP Gateway connectivity & live E2E)

---

## 1. Current Objective, Architecture Position & Authoritative Result (`DEC-020`, `ADR-018`)

`GOV-P1-0` is **closed and Owner accepted** via `DEC-020`. No further ChatGPT account eligibility (`P1-0-A`) or OpenAI Platform Tunnel permission (`P1-0-C`) checks are required.

### 1.1 Authoritative Current Position
- **Subscription-Tier Independence:** Governance MCP is independent of ChatGPT subscription tier (`Free`, `Plus`, `Pro`, `Business`, `Enterprise`, `Edu`).
- **Preferred Integration Path:** Standard-compatible **HTTPS custom MCP** is the preferred ChatGPT Web integration path (Cloudflare, Tailscale, or equivalent HTTPS infrastructure evaluable under `GOV-P1-4`).
- **OpenAI Secure MCP Tunnel Optionality:** OpenAI Secure MCP Tunnel (`openai/tunnel-client`) is **optional, not mandatory**.
- **Owner-Provided Feasibility Evidence (`P1-0-B`):** Owner-provided Free-account `SUHUL MCP Test` (`https://mcp.suhul.us/demo/mcp`) demonstrated successful custom HTTPS connection and read-only hotel search tool execution (`[FACT]` for ChatGPT Web custom HTTPS MCP capability only; does **not** claim Governance MCP implementation or write permissions).
- **Governance Core Authority:** Governance Core remains the sole authority for permissions, approvals, task lifecycle, execution, and audit.
- **Separate Implementation Scope:** `GOV-P1-4` is a separate implementation scope in `Phase 1` ([PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md)) and remains **`PROPOSED — NOT AUTHORIZED`**.

### 1.2 Authoritative Current Result (`DEC-020`, `2026-12-23`)

| Check | Current State | Basis / Provenance |
|---|---|---|
| **`P1-0-A`** | **`NOT_APPLICABLE`** | `supersededByCheckId: DEC-020` — Governance MCP is subscription-tier independent. |
| **`P1-0-B`** | **`PASS`** | Owner-provided Free-account `SUHUL MCP Test` (`https://mcp.suhul.us/demo/mcp`) read-only HTTPS MCP connection and tool execution evidence. |
| **`P1-0-C`** | **`NOT_APPLICABLE`** | `supersededByCheckId: DEC-020` — OpenAI Secure MCP Tunnel is optional, not mandatory (`ADR-018`). |
| **`P1-0-D`** | **`PASS`** | Preserved `2026-12-20` (`R3`, `4dd7796`) host compatibility evidence (`osArchitecture=X64`, outbound TCP 443 reachable). |

### 1.3 Closure Boundary
- `GOV-P1-0` feasibility is **closed and Owner accepted**.
- `GOV-P1-4` is **not implemented**.
- `Phase 1` implementation still requires **explicit Owner authorization**.
- No OpenAI account, organization, tunnel, or external infrastructure setup is authorized by this document.

---

## 2. Historical Checks & Evidence Definitions (`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`)

> [!WARNING]
> **Historical Audit Reference Only:** The `P1-0-A` through `P1-0-D` inspection procedures, account-tier checks, and OpenAI Tunnel permission checks below are **`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`**. They are preserved intact for audit traceability alongside the `R3` execution (`4dd7796`, `2026-12-20`) and are **not** active outstanding tasks or prerequisites.

> [!CAUTION]
> **Secret & Credential Prohibition (Preserved Invariant):** Do **not** request, collect, log, or store passwords, API keys (`CONTROL_PLANE_API_KEY`, `OPENAI_ADMIN_KEY`), OAuth tokens, or session cookies in Git, reports, or chat. Record only categorical/boolean capability states, plan/role names, and timestamped Owner-confirmed observations or redacted UI confirmations.

| Check ID | Target System & Capability | What Must Be Verified | Allowed Non-Secret Evidence |
|---|---|---|---|
| **P1-0-A** | **ChatGPT Plan & Workspace Eligibility** | Confirm actual ChatGPT plan/workspace tier (`Business`, `Enterprise`, or `Edu` vs `Free`/`Plus`/`Pro`). Do **not** assume eligibility. | Owner-confirmed plan/workspace tier (`Business`/`Enterprise`/`Edu` vs consumer tier) and observation timestamp. |
| **P1-0-B** | **ChatGPT Custom MCP Connector (`Plugins → Add custom MCP server` vs Legacy Developer Mode)** | Verify the current OpenAI **Plugins → Add custom MCP server** flow (`Create plugins with MCPs` workspace admin permission) and which `Connection` modes appear (`Tunnel` and/or `HTTPS`). **Do NOT treat Developer Mode as a universal prerequisite**; record legacy Developer Mode separately only when relevant to the actual UI/account flow. | `observedUiFlow` (`plugins_add_custom_mcp` \| `legacy_developer_mode` \| `neither` \| `unknown`), `observedAtUtc`, `customMcpEnabled`, `tunnelConnectionAvailable`, `httpsConnectionAvailable`, and optional `legacyDeveloperModeObserved` (`true` \| `false` \| `not_applicable`). |
| **P1-0-C** | **OpenAI Platform Organization & Principal-Separated Tunnel Permissions** | Separately verify: (1) **Tunnel Administration** (`Tunnels Read + Manage`), (2) **Tunnel Operation / Connector Selection** (`Tunnels Read + Use`), and (3) **Workspace Association** (whether the tunnel can be associated with the intended ChatGPT workspace). **Do NOT require one Owner identity to hold both permission sets** if separate authorized principals cover `Read + Manage` and `Read + Use`. | Non-secret role/identity categories without credentials: `platformOrgAvailable`, `tunnelsManageCapability` (`true` \| `false` \| `unknown`) + `tunnelsManagePrincipalCategory` (`owner_self` \| `org_admin` \| `dedicated_admin_principal` \| `none` \| `unknown`), `tunnelsUseCapability` (`true` \| `false` \| `unknown`) + `tunnelsUsePrincipalCategory` (`owner_self` \| `runtime_service_principal` \| `workspace_member` \| `none` \| `unknown`), and `workspaceTunnelAssociationSupported` (`true` \| `false` \| `unknown`). |
| **P1-0-D** | **OpenAI Tunnel-Specific Network & Windows Host Architecture Compatibility (Read-Only)** | Scope strictly to **OpenAI Secure MCP Tunnel** prerequisites: confirm outbound `HTTPS` (`port 443`) reachability policy to `api.openai.com` / `mtls.api.openai.com` (`tunnelOutboundReachability`) and verify the host OS architecture using `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture` (`X64`, `Arm64`, etc.), comparing it directly against official `openai/tunnel-client` binary release assets (`windows-amd64` / `windows-arm64` `tunnel-client-runtime.exe`). **Do NOT use `Is64BitOperatingSystem` as proof of architecture compatibility, and do NOT interpret a failed tunnel-client route or incompatible tunnel-client asset as proof that a public HTTPS fallback works.** | Exact `osArchitecture` (`X64`, `Arm64`, etc.), matched `tunnelClientAsset` (`windows-amd64` \| `windows-arm64` \| `UNSUPPORTED` \| `UNKNOWN`), and tunnel-specific network policy result (`tunnelOutboundReachability`: `REACHABLE` \| `BLOCKED` \| `UNKNOWN`). *(Fallback-specific endpoint reachability, DNS/TLS, OAuth 2.1, and inbound exposure are outside `P1-0` and belong to `P1-4`.)* |

### 2.1 Check-Level Evidence States & `NOT_APPLICABLE` Rules

Every check (`P1-0-A` through `P1-0-D`, and sub-checks where split) MUST be assigned exactly one of four evidence states:

| State | Meaning | Requirements |
|---|---|---|
| **`PASS`** | Positively verified supported/compatible. | Must record `observedAtUtc` and non-secret supporting observation. |
| **`FAIL` / `BLOCKED`** | Positively verified prerequisite failure or unsupported capability. | Must record `observedAtUtc` and positive evidence showing the capability/asset is unavailable or denied. |
| **`UNKNOWN`** | Applicable check was attempted or remains required, but evidence is insufficient or cannot distinguish unsupported from unverified. | Fails closed. Must **never** be converted into `FAIL`/`BLOCKED` or `NOT_APPLICABLE`. |
| **`NOT_APPLICABLE`** | Check is legitimately unnecessary because either (a) an earlier positively confirmed `FAIL` / `BLOCKED` result makes that branch irrelevant, **or (b)** an explicit Owner-approved architecture selection (`DEC-020`, `ADR-018`) removes that branch as a mandatory design prerequisite. | Permitted **only** when `supersededByCheckId` (referencing the earlier confirmed `FAIL`/`BLOCKED` check or Owner decision such as `DEC-020`) and `notApplicableReason` are explicitly recorded. Must **never** be used to conceal an unperformed check outside an explicit Owner architecture decision. Historical observed evidence and `observedAtUtc` remain preserved intact. |

---

## 3. Historical `R3` Feasibility Outcomes, Precedence & Decision Table (`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`)

> [!WARNING]
> **Superseded Historical `R3` Procedure (`§§3–3.2`):** The three-concept separation, deterministic precedence table (§3.1), and examples (§3.2) below preserve the original `R3` (`2026-12-20`) procedure **for historical audit reference only**. They are **`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`** under `DEC-020` (`ADR-018`). See Section 1 for the authoritative Owner-accepted result.

`GOV-P1-0` (`R3`) separated three distinct concepts:
1. **OpenAI Secure MCP Tunnel availability** (`P1-0-B` `tunnelConnectionAvailable` + `P1-0-C` permissions/workspace association + `P1-0-D` tunnel-client asset & tunnel outbound reachability — optional under `ADR-018`).
2. **ChatGPT custom MCP public HTTPS connection availability** (`P1-0-B` `customMcpEnabled` & `httpsConnectionAvailable`; independent of ChatGPT subscription tier under `DEC-020`).
3. **Actual selected endpoint reachability & operational readiness** (deployment, DNS/TLS, Governance Core auth / OAuth 2.1 + PKCE, inbound exposure, and E2E tool calls — **strictly outside `GOV-P1-0`**; requires separate `Phase 1` / `GOV-P1-4` authorization and validation).

### 3.1 Historical `R3` Deterministic Outcome Precedence & Decision Table (`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`)

Evaluate the overall `GOV-P1-0` outcome strictly in the following precedence order (`1` → `4`):

| Precedence | Overall Outcome | Exact Deterministic Criteria | Impact on `GOV-P1-4` & `P1` |
|---|---|---|---|
| **1** | **`BLOCKED`** | Positive `FAIL`/`BLOCKED` evidence on shared prerequisites (`P1-0-A` ineligible OR `P1-0-B` `customMcpEnabled=false`), OR positive `FAIL`/`BLOCKED` on **both** ChatGPT connection modes (`tunnelConnectionAvailable=false` AND `httpsConnectionAvailable=false`). *(Downstream `P1-0-C`/`P1-0-D` may be `NOT_APPLICABLE` if `P1-0-A`/`P1-0-B` already closed both modes.)* | Mark **only `GOV-P1-4` (ChatGPT Web E2E)** as `BLOCKED`. Retain Git (`origin/main`) as official exchange channel (`ADR-003` / `DEC-002`) without blocking `GOV-P1-1..3` or `GOV-P1-5`. |
| **2** | **`PASS`** | Every shared and tunnel prerequisite is positively **`PASS`**: `P1-0-A` eligible (`Business`/`Enterprise`/`Edu`), `P1-0-B` `customMcpEnabled=true` & `tunnelConnectionAvailable=true`, `P1-0-C` `tunnelsManageCapability=true` & `tunnelsUseCapability=true` & `workspaceTunnelAssociationSupported=true`, and `P1-0-D` `OSArchitecture` matches an official `tunnel-client` Windows asset & `tunnelOutboundReachability=REACHABLE`. *(Zero `UNKNOWN`, zero `FAIL`/`BLOCKED`, zero `NOT_APPLICABLE` on tunnel checks.)* | Unblocks `GOV-P1-4` using the **preferred** OpenAI Secure MCP Tunnel (`openai/tunnel-client run --mcp.command ...`). |
| **3** | **`HTTPS_FALLBACK_CANDIDATE`** | All shared HTTPS prerequisites are positively **`PASS`** (`P1-0-A` eligible, `P1-0-B` `customMcpEnabled=true`, `P1-0-B` `httpsConnectionAvailable=true`, explicit Owner `selectedFallbackArchitecture`: `cloudflare` \| `tailscale`), **AND** at least one OpenAI Tunnel prerequisite (`tunnelConnectionAvailable`, `P1-0-C`, or `P1-0-D`) is positively **`FAIL` / `BLOCKED`**, **AND** any remaining tunnel-only checks are either performed (`PASS`/`FAIL`/`BLOCKED`) or legitimately **`NOT_APPLICABLE`** with documented `supersededByCheckId` + `notApplicableReason`. *(An `UNKNOWN` on any shared HTTPS prerequisite or Owner selection blocks this outcome; an `UNKNOWN` tunnel check must never be treated as a negative tunnel blocker.)* | OpenAI Secure MCP Tunnel is unavailable; `GOV-P1-4` is **eligible for subsequent fallback validation** under separate `GOV-P1-4` authorization (Cloudflare or Tailscale + Loopback Streamable HTTP + OAuth 2.1 + PKCE). Does **not** prove fallback operational readiness. |
| **4** | **`UNKNOWN`** | Default fail-closed outcome whenever Rules 1–3 are not satisfied (e.g., any shared prerequisite `P1-0-A` / `customMcpEnabled` / `httpsConnectionAvailable` is `UNKNOWN`, `selectedFallbackArchitecture` is missing for a fallback candidate, or `tunnelConnectionAvailable=true` while `P1-0-C`/`P1-0-D` remains `UNKNOWN`). | Remain `UNKNOWN / PENDING` fail-closed; do **not** proceed to `GOV-P1-4`, assume entitlement, or downgrade `UNKNOWN` into a negative result. |

### 3.2 Historical `R3` Normative Classification Examples (`SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`)

| Example | `P1-0-A` | `P1-0-B` (`customMcp` / `Tunnel` / `HTTPS`) | `P1-0-C` (Tunnel Perms & Assoc.) | `P1-0-D` (Asset & Tunnel Outbound) | Owner Fallback Selection | Resulting Outcome & Rationale |
|---|---|---|---|---|---|---|
| **1. Tunnel unavailable in ChatGPT UI** | `PASS` | `PASS` / **`FAIL`** / `PASS` | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `cloudflare` | **`HTTPS_FALLBACK_CANDIDATE`** — Tunnel mode is positively absent in UI, so downstream tunnel-only checks are legitimately `NOT_APPLICABLE`. |
| **2. Tunnel UI available, perms unknown** | `PASS` | `PASS` / `PASS` / `PASS` | **`UNKNOWN`** | `PASS` | `—` | **`UNKNOWN`** — Tunnel UI is available, so `P1-0-C` is applicable and cannot be marked `NOT_APPLICABLE` or treated as negative. |
| **3. Tunnel asset unsupported, HTTPS available** | `PASS` | `PASS` / `PASS` / `PASS` | `PASS` | **`FAIL`** (`OSArchitecture` unsupported) | `tailscale` | **`HTTPS_FALLBACK_CANDIDATE`** — `P1-0-D` positively failed; all shared HTTPS checks and Owner selection are `PASS`. |
| **4. HTTPS connector availability unknown** | `PASS` | `PASS` / `FAIL` / **`UNKNOWN`** | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `cloudflare` | **`UNKNOWN`** — Unresolved `UNKNOWN` on required shared `httpsConnectionAvailable` prevents `HTTPS_FALLBACK_CANDIDATE` and `BLOCKED`. |
| **5. All tunnel prerequisites verified** | `PASS` | `PASS` / `PASS` / `PASS` (or `FAIL`) | `PASS` | `PASS` | `—` | **`PASS`** — Precedence Rule 2 satisfied; all tunnel prerequisites positively verified. |

---

## 4. Preferred HTTPS & Optional Connectivity Options (`ADR-018`, `DEC-020`)

1. **Cloudflare Named / Quick Tunnel + Loopback Streamable HTTP + Core Auth (`OAuth 2.1 + PKCE`):** Preferred standard-compatible HTTPS option evaluable in `GOV-P1-4` (`127.0.0.1:<port>/mcp`; subscription-tier independent).
2. **Tailscale Funnel + Loopback Streamable HTTP + Core Auth (`OAuth 2.1 + PKCE`):** Preferred standard-compatible HTTPS option evaluable in `GOV-P1-4`; exposes `*.ts.net/mcp`.
3. **OpenAI Secure MCP Tunnel (`openai/tunnel-client`):** Optional, not mandatory (`ADR-018`).
4. **Git-Only Exchange Channel (`origin/main`):** Existing binding exchange channel (`ADR-003` / `DEC-002`) until `GOV-P1-4` is authorized, implemented, and verified.

---

## 5. Explicit Non-Goals & Safety Boundaries

- Do **not** create a tunnel, provision API keys, modify ChatGPT/OpenAI account settings, or enable external connectivity during `GOV-P1-0`.
- Do **not** deploy fallback endpoints, configure DNS/TLS, expose inbound/public routes, implement OAuth 2.1 + PKCE, or run end-to-end tool calls during `GOV-P1-0` (all of these belong to `GOV-P1-4` under separate authorization).
- Do **not** implement `GOV-P1-4` (`tunnel-client` supervisor, OAuth 2.1 endpoints, or `mcp-health.json` wiring) during `GOV-P1-0`.
- Do **not** modify `GOV-P1-1`–`P1-3`, `GOV-P1-5`, `implementation/broker/state/`, live Owner `inbox.json`, or `C:\PROJECT\broker-test`.
- Do **not** start `P2` or download/install AI models (`DEC-013`).

---

## 6. Historical Deliverable & Closure Record

- **Delivered Report:** [reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md](../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md) preserves the `R3` (`2026-12-20`, `4dd7796`) per-check evidence records (`P1-0-A`..`P1-0-D`, `UNKNOWN` fail-closed outcome) in Sections 1–6 and records the authoritative **`DEC-020` Owner acceptance (`FEASIBILITY APPROVED — OWNER ACCEPTED`)** in the header and Section 7.
- **Closure Status:** `GOV-P1-0` is closed and Owner accepted. `GOV-P1-4` remains separate, unimplemented, and **`PROPOSED — NOT AUTHORIZED`** under [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md).

---

## 7. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `ac48638` | Initial `GOV-P1-0` task specification created under `GOV-STATUS-SYNC-03` (`e586308`). |
| `R1` | `2026-12-20` | `e586308` | `GOV-P1-0-SPEC-R1`: Separated `Plugins → Add custom MCP server` flow from optional legacy Developer Mode (`P1-0-B`); separated Tunnel `Read + Manage` vs `Read + Use` by principal/role category plus workspace association (`P1-0-C`); replaced `Is64BitOperatingSystem` with `RuntimeInformation.OSArchitecture` compared against official `tunnel-client` release assets (`P1-0-D`); reconciled Section 3 outcome criteria. |
| `R2` | `2026-12-20` | `05384d2` | `GOV-P1-0-SPEC-R2`: Separated OpenAI Tunnel availability, ChatGPT custom MCP HTTPS availability, and P1-4 fallback operational readiness; renamed `PASS_HTTPS_FALLBACK_ONLY` to `HTTPS_FALLBACK_CANDIDATE` (eligibility for P1-4 validation only, requiring positive custom MCP + HTTPS + Owner fallback selection + zero `UNKNOWN`-as-negative); split tunnel-specific connectivity (`P1-0-D`) from P1-4 fallback endpoint deployment/DNS/TLS/OAuth/E2E checks; preserved fail-closed `UNKNOWN` acceptance criteria. |
| `R3` | `2026-12-20` | `c3455ed` | `GOV-P1-0-SPEC-R3`: Defined explicit check-level states (`PASS`, `FAIL`/`BLOCKED`, `UNKNOWN`, `NOT_APPLICABLE`), `supersededByCheckId`/`notApplicableReason` rules, deterministic Section 3.1 outcome precedence (`BLOCKED` → `PASS` → `HTTPS_FALLBACK_CANDIDATE` → `UNKNOWN`), 5 normative classification examples (Section 3.2), and per-check report schema (Section 6). |
| `R4` | `2026-12-23` | `863019e` | `GOV-PHASE-PLAN-REBASELINE-01`: Updated `NOT_APPLICABLE` rules to allow explicit Owner-approved architecture selection (`DEC-020`, `ADR-018`: ChatGPT subscription-tier independence & OpenAI Secure MCP Tunnel optionality) and recorded overall status `FEASIBILITY APPROVED — OWNER ACCEPTED` (preserving `R3` historical evidence). |
| `R5` | `2026-12-23` | `acffbe2` | `GOV-PHASE-PLAN-REBASELINE-01-R2`: Retitled spec to `(Owner Accepted)`, moved authoritative `DEC-020` / `ADR-018` position, current check table (`P1-0-A/C` `NOT_APPLICABLE`, `P1-0-B/D` `PASS`), and explicit closure boundaries to Section 1; marked historical `R3` account-tier and OpenAI Tunnel procedures (`§§2–3`) as `SUPERSEDED — HISTORICAL FEASIBILITY PROCEDURE — NO LONGER REQUIRED`. |
