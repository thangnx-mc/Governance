# GOV-P1-0 — ChatGPT Workspace & OpenAI Platform Tunnel Feasibility Task Specification

**Task ID:** `GOV-P1-0`  
**Revision:** `R4` (`2026-12-23`, reconciled under `DEC-020` / `GOV-PHASE-PLAN-REBASELINE-01`; `R3` execution preserved at `4dd7796`)  
**Phase:** `Phase 1 — Core & Desktop MVP Completion`  
**Status:** **`FEASIBILITY APPROVED — OWNER ACCEPTED`** *(Resolved via `DEC-020`; `GOV-P1-4` is consolidated into [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) and awaits explicit `Phase 1` authorization)*  
**Prepared Under:** `GOV-STATUS-SYNC-03` (`2026-12-20`)  
**Prerequisite Satisfied:** `GOV-P1-R6` (`0e8f6f5`, `OWNER APPROVED`), `GOV-P1-5` (`ac48638`, `OWNER ACCEPTED & CLOSED` via `DEC-016`)  
**Gates:** **`GOV-P1-4` ONLY** (ChatGPT Web ↔ Governance MCP Gateway connectivity & live E2E)

---

## 1. Objective & Scope Boundary

Establish, without assuming entitlements or modifying external accounts, whether the Owner's actual ChatGPT workspace and OpenAI Platform Organization satisfy the prerequisites for **OpenAI Secure MCP Tunnel** (`openai/tunnel-client` + ChatGPT Web `Connection: Tunnel`), or whether one of the documented fallback paths must be selected for `GOV-P1-4`.

> [!NOTE]
> **`R4` / `DEC-020` Reconciliation (`2026-12-23`):** Owner decision `DEC-020` (`ADR-018`) resolved `GOV-P1-0` as **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (`P1-0-A`: `NOT_APPLICABLE` — no ChatGPT subscription-tier dependency; `P1-0-B`: `PASS` — Free-account custom HTTPS MCP verified via Owner-provided `SUHUL MCP Test` read-only tool evidence; `P1-0-C`: `NOT_APPLICABLE` — OpenAI Secure MCP Tunnel optional, not mandatory; `P1-0-D`: `PASS` preserved). Standard-compatible HTTPS custom MCP is the preferred `GOV-P1-4` path, and **`GOV-P1-4` implementation remains separate and NOT AUTHORIZED** pending `Phase 1` approval ([PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md)).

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

### 2.1 Check-Level Evidence States & `NOT_APPLICABLE` Rules

Every check (`P1-0-A` through `P1-0-D`, and sub-checks where split) MUST be assigned exactly one of four evidence states:

| State | Meaning | Requirements |
|---|---|---|
| **`PASS`** | Positively verified supported/compatible. | Must record `observedAtUtc` and non-secret supporting observation. |
| **`FAIL` / `BLOCKED`** | Positively verified prerequisite failure or unsupported capability. | Must record `observedAtUtc` and positive evidence showing the capability/asset is unavailable or denied. |
| **`UNKNOWN`** | Applicable check was attempted or remains required, but evidence is insufficient or cannot distinguish unsupported from unverified. | Fails closed. Must **never** be converted into `FAIL`/`BLOCKED` or `NOT_APPLICABLE`. |
| **`NOT_APPLICABLE`** | Check is legitimately unnecessary because either (a) an earlier positively confirmed `FAIL` / `BLOCKED` result makes that branch irrelevant, **or (b)** an explicit Owner-approved architecture selection (`DEC-020`, `ADR-018`) removes that branch as a mandatory design prerequisite. | Permitted **only** when `supersededByCheckId` (referencing the earlier confirmed `FAIL`/`BLOCKED` check or Owner decision such as `DEC-020`) and `notApplicableReason` are explicitly recorded. Must **never** be used to conceal an unperformed check outside an explicit Owner architecture decision. Historical observed evidence and `observedAtUtc` remain preserved intact. |

---

## 3. Feasibility Outcomes, Precedence & Decision Table

> [!NOTE]
> **Authoritative `R4` (`DEC-020`) Outcome:** `GOV-P1-0` is **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (`P1-0-A`: `NOT_APPLICABLE`, `P1-0-B`: `PASS`, `P1-0-C`: `NOT_APPLICABLE`, `P1-0-D`: `PASS`). Feasibility acceptance proves ChatGPT Web custom HTTPS MCP capability only and does **not** implement or authorize `GOV-P1-4`.

`GOV-P1-0` strictly separates three distinct concepts and never infers one from another:
1. **OpenAI Secure MCP Tunnel availability** (`P1-0-B` `tunnelConnectionAvailable` + `P1-0-C` permissions/workspace association + `P1-0-D` tunnel-client asset & tunnel outbound reachability — optional under `ADR-018`).
2. **ChatGPT custom MCP public HTTPS connection availability** (`P1-0-B` `customMcpEnabled` & `httpsConnectionAvailable`; independent of ChatGPT subscription tier under `DEC-020`).
3. **Actual selected endpoint reachability & operational readiness** (deployment, DNS/TLS, Governance Core auth / OAuth 2.1 + PKCE, inbound exposure, and E2E tool calls — **strictly outside `GOV-P1-0`**; requires separate `Phase 1` / `GOV-P1-4` authorization and validation).

> [!WARNING]
> **Superseded Historical `R3` Specification (`§§3.1–3.2`):** Sections 3.1 and 3.2 below preserve the original `R3` (`2026-12-20`) deterministic precedence table and examples **for historical audit reference only**. They are **superseded and non-normative** under `DEC-020` (`ADR-018`).

### 3.1 Historical `R3` Deterministic Outcome Precedence & Decision Table (`SUPERSEDED — AUDIT REFERENCE ONLY`)

Evaluate the overall `GOV-P1-0` outcome strictly in the following precedence order (`1` → `4`):

| Precedence | Overall Outcome | Exact Deterministic Criteria | Impact on `GOV-P1-4` & `P1` |
|---|---|---|---|
| **1** | **`BLOCKED`** | Positive `FAIL`/`BLOCKED` evidence on shared prerequisites (`P1-0-A` ineligible OR `P1-0-B` `customMcpEnabled=false`), OR positive `FAIL`/`BLOCKED` on **both** ChatGPT connection modes (`tunnelConnectionAvailable=false` AND `httpsConnectionAvailable=false`). *(Downstream `P1-0-C`/`P1-0-D` may be `NOT_APPLICABLE` if `P1-0-A`/`P1-0-B` already closed both modes.)* | Mark **only `GOV-P1-4` (ChatGPT Web E2E)** as `BLOCKED`. Retain Git (`origin/main`) as official exchange channel (`ADR-003` / `DEC-002`) without blocking `GOV-P1-1..3` or `GOV-P1-5`. |
| **2** | **`PASS`** | Every shared and tunnel prerequisite is positively **`PASS`**: `P1-0-A` eligible (`Business`/`Enterprise`/`Edu`), `P1-0-B` `customMcpEnabled=true` & `tunnelConnectionAvailable=true`, `P1-0-C` `tunnelsManageCapability=true` & `tunnelsUseCapability=true` & `workspaceTunnelAssociationSupported=true`, and `P1-0-D` `OSArchitecture` matches an official `tunnel-client` Windows asset & `tunnelOutboundReachability=REACHABLE`. *(Zero `UNKNOWN`, zero `FAIL`/`BLOCKED`, zero `NOT_APPLICABLE` on tunnel checks.)* | Unblocks `GOV-P1-4` using the **preferred** OpenAI Secure MCP Tunnel (`openai/tunnel-client run --mcp.command ...`). |
| **3** | **`HTTPS_FALLBACK_CANDIDATE`** | All shared HTTPS prerequisites are positively **`PASS`** (`P1-0-A` eligible, `P1-0-B` `customMcpEnabled=true`, `P1-0-B` `httpsConnectionAvailable=true`, explicit Owner `selectedFallbackArchitecture`: `cloudflare` \| `tailscale`), **AND** at least one OpenAI Tunnel prerequisite (`tunnelConnectionAvailable`, `P1-0-C`, or `P1-0-D`) is positively **`FAIL` / `BLOCKED`**, **AND** any remaining tunnel-only checks are either performed (`PASS`/`FAIL`/`BLOCKED`) or legitimately **`NOT_APPLICABLE`** with documented `supersededByCheckId` + `notApplicableReason`. *(An `UNKNOWN` on any shared HTTPS prerequisite or Owner selection blocks this outcome; an `UNKNOWN` tunnel check must never be treated as a negative tunnel blocker.)* | OpenAI Secure MCP Tunnel is unavailable; `GOV-P1-4` is **eligible for subsequent fallback validation** under separate `GOV-P1-4` authorization (Cloudflare or Tailscale + Loopback Streamable HTTP + OAuth 2.1 + PKCE). Does **not** prove fallback operational readiness. |
| **4** | **`UNKNOWN`** | Default fail-closed outcome whenever Rules 1–3 are not satisfied (e.g., any shared prerequisite `P1-0-A` / `customMcpEnabled` / `httpsConnectionAvailable` is `UNKNOWN`, `selectedFallbackArchitecture` is missing for a fallback candidate, or `tunnelConnectionAvailable=true` while `P1-0-C`/`P1-0-D` remains `UNKNOWN`). | Remain `UNKNOWN / PENDING` fail-closed; do **not** proceed to `GOV-P1-4`, assume entitlement, or downgrade `UNKNOWN` into a negative result. |

### 3.2 Historical `R3` Normative Classification Examples (`SUPERSEDED — AUDIT REFERENCE ONLY`)

| Example | `P1-0-A` | `P1-0-B` (`customMcp` / `Tunnel` / `HTTPS`) | `P1-0-C` (Tunnel Perms & Assoc.) | `P1-0-D` (Asset & Tunnel Outbound) | Owner Fallback Selection | Resulting Outcome & Rationale |
|---|---|---|---|---|---|---|
| **1. Tunnel unavailable in ChatGPT UI** | `PASS` | `PASS` / **`FAIL`** / `PASS` | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `cloudflare` | **`HTTPS_FALLBACK_CANDIDATE`** — Tunnel mode is positively absent in UI, so downstream tunnel-only checks are legitimately `NOT_APPLICABLE`. |
| **2. Tunnel UI available, perms unknown** | `PASS` | `PASS` / `PASS` / `PASS` | **`UNKNOWN`** | `PASS` | `—` | **`UNKNOWN`** — Tunnel UI is available, so `P1-0-C` is applicable and cannot be marked `NOT_APPLICABLE` or treated as negative. |
| **3. Tunnel asset unsupported, HTTPS available** | `PASS` | `PASS` / `PASS` / `PASS` | `PASS` | **`FAIL`** (`OSArchitecture` unsupported) | `tailscale` | **`HTTPS_FALLBACK_CANDIDATE`** — `P1-0-D` positively failed; all shared HTTPS checks and Owner selection are `PASS`. |
| **4. HTTPS connector availability unknown** | `PASS` | `PASS` / `FAIL` / **`UNKNOWN`** | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `NOT_APPLICABLE` (`supersededByCheckId: P1-0-B.tunnelConnectionAvailable`) | `cloudflare` | **`UNKNOWN`** — Unresolved `UNKNOWN` on required shared `httpsConnectionAvailable` prevents `HTTPS_FALLBACK_CANDIDATE` and `BLOCKED`. |
| **5. All tunnel prerequisites verified** | `PASS` | `PASS` / `PASS` / `PASS` (or `FAIL`) | `PASS` | `PASS` | `—` | **`PASS`** — Precedence Rule 2 satisfied; all tunnel prerequisites positively verified. |

---

## 4. Preferred HTTPS & Optional Connectivity Options (`ADR-018`, `DEC-020`)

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

## 6. Deliverables, Report Schema & Acceptance Criteria

- **Deliverable:** `reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md` recording:
  - Per-check evidence records for `P1-0-A`..`P1-0-D` with fields: `checkId`, `state` (`PASS` | `FAIL` | `BLOCKED` | `UNKNOWN` | `NOT_APPLICABLE`), `observedAtUtc`, `evidenceSummary` (non-secret), and whenever `state == NOT_APPLICABLE`, required `notApplicableReason` and `supersededByCheckId`.
  - Overall deterministic classification (`PASS` | `HTTPS_FALLBACK_CANDIDATE` | `BLOCKED` | `UNKNOWN`) following Section 3.1 precedence and (when applicable) Owner-selected `selectedFallbackArchitecture`.
- **Acceptance:** Zero secrets committed; `UNKNOWN` remains strictly fail-closed (never converted into `FAIL`/`BLOCKED` or `NOT_APPLICABLE`); every `NOT_APPLICABLE` entry cites a valid `supersededByCheckId` and `notApplicableReason` without overwriting already-performed checks; `HTTPS_FALLBACK_CANDIDATE` satisfies Section 3.1 Rule 3 without claiming operational fallback readiness; independent Architect review `PASS` and explicit Owner approval.

---

## 7. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `ac48638` | Initial `GOV-P1-0` task specification created under `GOV-STATUS-SYNC-03` (`e586308`). |
| `R1` | `2026-12-20` | `e586308` | `GOV-P1-0-SPEC-R1`: Separated `Plugins → Add custom MCP server` flow from optional legacy Developer Mode (`P1-0-B`); separated Tunnel `Read + Manage` vs `Read + Use` by principal/role category plus workspace association (`P1-0-C`); replaced `Is64BitOperatingSystem` with `RuntimeInformation.OSArchitecture` compared against official `tunnel-client` release assets (`P1-0-D`); reconciled Section 3 outcome criteria. |
| `R2` | `2026-12-20` | `05384d2` | `GOV-P1-0-SPEC-R2`: Separated OpenAI Tunnel availability, ChatGPT custom MCP HTTPS availability, and P1-4 fallback operational readiness; renamed `PASS_HTTPS_FALLBACK_ONLY` to `HTTPS_FALLBACK_CANDIDATE` (eligibility for P1-4 validation only, requiring positive custom MCP + HTTPS + Owner fallback selection + zero `UNKNOWN`-as-negative); split tunnel-specific connectivity (`P1-0-D`) from P1-4 fallback endpoint deployment/DNS/TLS/OAuth/E2E checks; preserved fail-closed `UNKNOWN` acceptance criteria. |
| `R3` | `2026-12-20` | `c3455ed` | `GOV-P1-0-SPEC-R3`: Defined explicit check-level states (`PASS`, `FAIL`/`BLOCKED`, `UNKNOWN`, `NOT_APPLICABLE`), `supersededByCheckId`/`notApplicableReason` rules, deterministic Section 3.1 outcome precedence (`BLOCKED` → `PASS` → `HTTPS_FALLBACK_CANDIDATE` → `UNKNOWN`), 5 normative classification examples (Section 3.2), and per-check report schema (Section 6). |
| `R4` | `2026-12-23` | `863019e` | `GOV-PHASE-PLAN-REBASELINE-01`: Updated `NOT_APPLICABLE` rules to allow explicit Owner-approved architecture selection (`DEC-020`, `ADR-018`: ChatGPT subscription-tier independence & OpenAI Secure MCP Tunnel optionality) and recorded overall status `FEASIBILITY APPROVED — OWNER ACCEPTED` (preserving `R3` historical evidence). |
