# ChatGPT Web — Tech Lead, Architect & Independent Reviewer Context Document

> **CONTINUITY AID ONLY — NOT A CANONICAL SPECIFICATION**  
> This document is an operational continuity aid so a new ChatGPT Web conversation can resume Governance immediately without prior chat history. It is **not** a substitute for the canonical specifications in [docs/README.md](../README.md), `docs/product/`, `docs/architecture/`, `docs/engineering/`, or `docs/planning/`. Whenever anything here appears to conflict with a canonical document, the canonical document and verified repository source/Git state govern.

| Continuity Field | Value |
|---|---|
| **Last Updated Date** | `2026-12-27` |
| **Repository / Branch** | `thangnx-mc/Governance` / `main` |
| **Architecture / State Baseline Commit** | `69202ed7ba60f1cca56642d8fbfd169093de3b33` (Phase 0 implementation & `TB-08` state used to construct this context document) |
| **Context Document Creation Commit** | `227129a2925cc782229a0c14dc4d7d9f736cb1c6` |
| **Previous Context Document Update Commit** | `9fd2ee578a7f5c5f4079c88b2d763837ef365d84` |
| **Current Project Status** | `Phase 0 implemented & remediated through TB-11; TB-09, TB-10, and TB-11 pending independent review; Phase 0 NOT accepted; Phases 1–6 NOT authorized` |
| **Current Next Task** | `Independent Phase 0 security & completion review of TB-09, TB-10, and TB-11 remediation by ChatGPT Web` |
| **Protected Local File** | `implementation/v2/mcp-cloud/wrangler.toml` (pre-existing local modification — MUST remain untouched, unstaged, and excluded from all commits) |

---

## 1. AI Collaboration & Delegated Authority

| Role | Party | Authority & Responsibilities |
|---|---|---|
| **Tech Lead, PM, Architect, Senior Analyst, Independent Code/Security Reviewer, Task Planner & External Researcher** | **ChatGPT Web** | Owns architecture trade-offs, implementation choices, task planning/sequencing, security/code review of actual repository source/diffs/tests, external technical research, remediation design, and documentation alignment. **Holds delegated authority to independently decide ordinary and unresolved technical matters** — including `Electron vs. Tauri` (when sufficient technical evidence is available) and `OD-P0-*` technical policy details (`OD-P0-CEILING-DEFAULT`, `OD-P0-OWNER-CHANNEL-GATE`) — without repeatedly asking the Owner to approve routine technical decisions. |
| **Primary Implementation Agent (Executor)** | **Gemini / Antigravity Desktop** | Implements assigned tasks, modifies source and tests, runs Windows validation suites (`typecheck`, `typecheck:prod`, `verify-prod-artifacts`, `core-unit-tests`, `core-security-tests`, `doc-link-check`), updates documentation, commits and pushes verified changes, and supplies exact SHA/file/command evidence. |
| **Project Owner** | **Owner** | Provides product vision, requirements, and project direction; holds exclusive **Phase transition**, **Phase acceptance**, and **product acceptance** authority. **Rule:** Never invent new product requirements or fabricate explicit Owner approval for delegated technical decisions. |

### Authority Tiers
1. **Technical Decisions (Delegated to ChatGPT Web):** Architecture trade-offs, implementation choices, unresolved technical selections (`Electron vs. Tauri` once sufficient technical evidence is available), `OD-P0-*` technical policy resolution (`OD-P0-CEILING-DEFAULT`, `OD-P0-OWNER-CHANNEL-GATE`) derived from existing requirements and security principles, and remediation strategies. All technical decisions and their rationale must be recorded in canonical decision records ([UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) / [ARCHITECTURE-DECISION-RECORDS.md](../planning/ARCHITECTURE-DECISION-RECORDS.md)).
2. **Product Requirements (Reserved to Owner):** Product vision, user-facing requirements, scope/non-goals, and project direction. Never invent new product requirements or misrepresent ChatGPT Web's delegated technical decisions as explicit Owner approvals.
3. **Formal Phase & Product Acceptance (Reserved to Owner):** Phase transitions, formal Phase acceptance, and final product acceptance.

---

## 2. Mandatory Problem-Solving & External Research Policy

When a technical problem remains unresolved after **1–2 reasonable remediation attempts**:
1. **Stop** repeating essentially identical fixes.
2. Identify the failure mechanism and explicit root-cause hypotheses.
3. **Research external solutions** before attempting another implementation. For serious security or architectural issues, research immediately rather than waiting for repeated failures.
4. Prefer official vendor documentation, security advisories, engineering blogs from reputable technology companies, primary technical sources, and established developer communities.
5. Compare applicability, versions, security implications, and trade-offs.
6. Record source URLs, access dates, and conclusions in the task/report artifacts.
7. Validate the adopted solution with reproducible tests.
8. **Never** fabricate research, test runs, or sources.

---

## 3. Project Vision & Canonical Architecture Summary

Governance is a **single-user, local-first personal desktop AI workspace** undergoing a **complete greenfield rebuild** inside `thangnx-mc/Governance` ([PRODUCT-CONSTITUTION.md](../product/PRODUCT-CONSTITUTION.md), [COMPONENT-BOUNDARIES.md](../architecture/COMPONENT-BOUNDARIES.md)).

### Core Architectural Pillars & Implementation Status

| Domain | Canonical Authority | Established Requirement / Decision | Current Status |
|---|---|---|---|
| **Greenfield Continuity & Exclusions** | [PRODUCT-CONSTITUTION.md](../product/PRODUCT-CONSTITUTION.md), [NON-GOALS-AND-DEFERRED.md](../product/NON-GOALS-AND-DEFERRED.md) | Complete replacement of prior V2 source (`NG-08`); no accounts/login (`NG-01`), no SaaS/billing (`NG-02`), no vendor lock-in (`NG-03`), no unrestricted remote shell (`NG-05`). Internal AI Assistant (`DEF-01` / `ADR-10`) is **DEFERRED** with zero schema/startup/runtime coupling. | `Governing Policy` (V2 legacy under `implementation/` untouched unless authorized) |
| **Desktop UI Stack (`ODD-01`, `ADR-18`)** | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md), [USER-EXPERIENCE-PRINCIPLES.md](../product/USER-EXPERIENCE-PRINCIPLES.md) | **React + TypeScript** UI, chat-centric minimal interface, Settings-only provider/role/Global Default config, real Event Bus Split View. **`Electron vs. Tauri` host container remains OPEN** as a delegated technical selection for ChatGPT Web to research and decide when sufficient technical evidence is available (recorded in canonical decision records; never silently chosen). | `OWNER DECIDED` (`React + TS`); `OPEN DELEGATED SELECTION` (`Electron vs. Tauri`); **Phase 3–5 NOT started** |
| **Core Runtime (`ODD-02`, `ADR-19`)** | [TARGET-ARCHITECTURE.md](../architecture/TARGET-ARCHITECTURE.md), [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | **Single Node.js / TypeScript Core Runtime** in V1 (Components `2`–`10`, `14`–`20`, plus MCP `11`–`13B` and Provider Adapters `5`–`6`). Scoped Windows native boundaries for Job Objects, ConPTY, DPAPI, NTFS ACLs. **No .NET Core runtime in V1.** | **Phase 0 implemented** in `packages/core/src/` (pending review & acceptance) |
| **Local MCP & Tunnel (`ODD-03`, `ADR-07`, `ADR-15`)** | [MCP-ARCHITECTURE-AND-CONTRACT.md](../architecture/MCP-ARCHITECTURE-AND-CONTRACT.md) | Hybrid MCP (Mode A App-backed Broker `12`, Direct Runtime `13A`, Direct Validation `13B`) running **locally on loopback (`127.0.0.1`)**, exposed **on demand** via Owner-managed secure tunnel (**Cloudflare Tunnel** preferred) as transport-only. Zero cloud-hosted compute/Gateway/DB. Application-layer **OAuth 2.1 + PKCE** mandatory. | `OWNER DECIDED`; **Phase 1 NOT started** |
| **Permission Model (`ODD-04`, `ADR-20`)** | [SECURITY-AND-PERMISSION-MODEL.md](../architecture/SECURITY-AND-PERMISSION-MODEL.md) | Unified `Allow` / `Ask` / `Deny` rules, immutable `Deny` rules, `Review` / `Auto` / `Turbo` modes (`Turbo` never bypasses deployment, production, arbitrary shell, security policy, or privilege escalation), **Initial Global Default: `AUTO`** (stored in `settings.json`; inherited by newly created chats; changing Global Default never modifies existing chats), **Per-Chat Override** (independent per-session mode stored separately in `governance.db`), **Owner Permission Ceiling** (separate security boundary independent of Global Default; Phase 0 `PermissionSettingsStore` conservatively initializes its fallback default to `'REVIEW'` while `OD-P0-CEILING-DEFAULT` remains open — do not invent a final ceiling value), and **Owner Kill Switch** (separate security boundary `killSwitchActive` with live permission revocation). | **Phase 0 engine implemented & fail-closed**; Phase 4 UI/executors **NOT started** |
| **Adaptive Workspace Isolation (`ODD-05`, `ADR-11`, `ADR-21`)** | [ORCHESTRATOR-EXECUTOR-CONTRACT.md](../architecture/ORCHESTRATOR-EXECUTOR-CONTRACT.md), [SESSION-AND-MULTI-AGENT-COMMUNICATION.md](../architecture/SESSION-AND-MULTI-AGENT-COMMUNICATION.md) | Single Executor shared; Read-only Subagent inherit; Write Subagent File Ownership Lock or isolated; Parallel Executors isolated Git worktree; Swarm ownership + integration gate (V1 foundations only); crash preservation of uncommitted changes; corroborated non-timeout-alone stale-lock recovery. | **Phase 0 lock manager implemented**; Phase 4–5 orchestration/worktrees **NOT started** |
| **Validation Profiles (`ODD-07`, `ADR-16`)** | [TERMINAL-AND-PROCESS-SUPERVISION.md](../architecture/TERMINAL-AND-PROCESS-SUPERVISION.md) | Immutable, Owner-approved, versioned, SHA-256 hash-verified profiles (`profileId`-only input; server resolves & verifies `manifestHash` internally) executed under Windows Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), sanitized env denylist, and streaming byte-bounded output (`GovBoundedPipeReader`). | **Phase 0 runner & registry implemented** (registration fail-closed until Phase 1/3/4 Owner channel) |
| **Documentation Mutation (`ODD-08`, `ADR-17`)** | [DATA-AND-STORAGE-ARCHITECTURE.md](../architecture/DATA-AND-STORAGE-ARCHITECTURE.md) | Policy-auto-approved bounded doc mutations strictly inside `allowedDocRoots` (`realpath` confinement, symlink/junction/ADS/device/trailing-dot blocking, atomic write, `backupRef`, `diffSummary`, pre/post SHA-256, TOCTOU pre-rename check). | **Phase 0 atomic/confinement primitives implemented**; Phase 1 MCP tools **NOT started** |
| **Installer & Auto-Update (`ODD-06`, `ADR-22`)** | [DEPLOYMENT-AND-OPERATIONS.md](../engineering/DEPLOYMENT-AND-OPERATIONS.md) | `Governance-Setup.exe` per-user install (`%LOCALAPPDATA%\Programs\Governance\`) + user-controlled in-app auto-update (signed publisher authenticity, staging, `Restart to Update`, automatic rollback, externalized data). Depends on `Electron vs. Tauri`. | `OWNER DECIDED`; **Phase 6 NOT started** |
| **Audit, Evidence & Recovery** | [EVENT-AND-EVIDENCE-SPECIFICATION.md](../architecture/EVENT-AND-EVIDENCE-SPECIFICATION.md), [DATA-AND-STORAGE-ARCHITECTURE.md](../architecture/DATA-AND-STORAGE-ARCHITECTURE.md) | Tamper-evident hash-chained `security-audit.jsonl` with crash-safe cross-process lockfile, immutable `EEXIST` no-clobber evidence JSON, deterministic `SecretRedactor`, DPAPI `CurrentUser` + Owner-only NTFS ACLs, SQLite WAL startup reconciliation. | **Phase 0 implemented** |

### MCP-First Phase Roadmap (`docs/planning/PHASE-PLAN.md` & `docs/planning/ROADMAP.md`)
- **Phase 0** ([PHASE-0-SPEC.md](../planning/phases/PHASE-0-SPEC.md)): Foundation, Complete Source Replacement & Shared Security/Evidence Contracts — **`IMPLEMENTED & REMEDIATED — PENDING INDEPENDENT RE-REVIEW & OWNER ACCEPTANCE`**.
- **Phase 1** ([PHASE-1-SPEC.md](../planning/phases/PHASE-1-SPEC.md)): MCP Server, Direct Runtime, Direct Validation & Broker Contract (**MCP First**) — **`PROPOSED — NOT AUTHORIZED`**.
- **Phase 2** ([PHASE-2-SPEC.md](../planning/phases/PHASE-2-SPEC.md)): Provider Integration Layer & Runtime Adapters — **`PROPOSED — NOT AUTHORIZED`**.
- **Phase 3** ([PHASE-3-SPEC.md](../planning/phases/PHASE-3-SPEC.md)): Desktop Application Shell, Workspace & Session Engine (blocked on `Electron vs. Tauri`) — **`PROPOSED — NOT AUTHORIZED`**.
- **Phase 4** ([PHASE-4-SPEC.md](../planning/phases/PHASE-4-SPEC.md)): Execution Gateway, Orchestrator/Executor, Terminal & Live App-Backed MCP — **`PROPOSED — NOT AUTHORIZED`**.
- **Phase 5** ([PHASE-5-SPEC.md](../planning/phases/PHASE-5-SPEC.md)): Split View & Real-Time Multi-Agent Communication — **`PROPOSED — NOT AUTHORIZED`**.
- **Phase 6** ([PHASE-6-SPEC.md](../planning/phases/PHASE-6-SPEC.md)): Security Hardening, Integration Acceptance & Release Packaging (blocked on `Electron vs. Tauri`) — **`PROPOSED — NOT AUTHORIZED`**.

---

## 4. Phase 0 Security History & Current Open Findings (Mandatory Continuity)

> **Evidence Distinction Rule:** Local Windows validation (`npm.cmd run typecheck`, `typecheck:prod`, `verify-prod-artifacts`, `core-unit-tests`, `core-security-tests`, `doc-link-check`) is **Agent-reported evidence** executed by Gemini/Antigravity Desktop on Windows, **not** tests independently executed by ChatGPT Web. ChatGPT Web must independently inspect repository source code, diffs, tests, and evidence, and must never claim to have run local Windows tests itself.

### 4.1 `P1.1`–`P1.19` Windows Process Lifecycle & Job Object Remediation
- Addressed across 14 remediation rounds in `packages/core/src/native/windows-job-runner.ts` (and test harness `packages/core/test/windows-job-runner-test-harness.ts`) and documented in [GOV-PHASE-0-COMPLETION-REPORT.md](../../reports/GOV-PHASE-0-COMPLETION-REPORT.md):
  - `P1.1`–`P1.2`: Corroborated non-timeout-alone stale-lock recovery (`ALIVE`/`DEAD`/`UNKNOWN`) and Job Object handle cleanup.
  - `P1.3`–`P1.9`: Fail-closed child termination, explicit `PROCESS_TREE_TERMINATED` / `PROCESS_ONLY_TERMINATED` / `TERMINATION_UNCONFIRMED` outcomes, bounded async-drained `taskkill` helper, assertion-safe test supervisor, and disposal failure propagation.
  - `P1.10`–`P1.15`: Removed test hooks from production `runBoundedValidationProfile`, PID observer fault isolation, two-stage bounded helper/secondary/fallback termination, and Win32 `CloseHandle` integrity.
  - `P1.16`–`P1.19`: Eliminated pre-assignment Job Object race via `CreateProcessW` (`CREATE_SUSPENDED` + `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` -> `AssignProcessToJobObject` -> `ResumeThread`), secondary disposal integrity, and independent pipe/stream/handle ownership cleanup.

### 4.2 `TB-01`–`TB-08` Trust-Boundary Remediation History
- Full register in [GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md](../../reports/GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md):
  - **`TB-01`:** Removed caller-supplied `OwnerApprovalChannel` constructor injection (`GovernanceCoreHost.length === 1`).
  - **`TB-02`:** Gated `setOwnerPermissionCeiling()` & `setKillSwitch()` behind `#approvalChannel` + lockfile; removed `evaluatePermission` from `index.ts`.
  - **`TB-03`:** Implemented non-evicting `OwnerTokenReplayGuard` + monotonic clock rollback guard (`OWNER_AUTH_REPLAY_CAPACITY_EXHAUSTED`, `OWNER_AUTH_CLOCK_ROLLBACK_DETECTED`).
  - **`TB-04`:** Deleted `owner-authority.internal.ts` (`InternalAuthenticatedOwnerChannel`, `WeakSet`/`WeakMap` binding, token minting) and hard-wired `DisabledOwnerApprovalChannel` in Phase 0.
  - **`TB-05`:** Moved `windows-job-runner.internal.ts` out of `packages/core/src/` to `packages/core/test/windows-job-runner-test-harness.ts`, made `evaluatePermission()` module-private, added `instanceof` guards, and added `scripts/verify-prod-artifacts.mjs` (revised at baseline `d184a0c82dc545d5686da7421ec672f3f44c5dd9` to pack and extract an actual `.tgz` outside the repo).
  - **`TB-06`:** Added host-bound `GovernanceCoreHost.evaluatePermission(input)` reading strictly from `#settings` in `#dataDir` (no Phase 0 executor consumes standalone `PolicyEvaluationResult`).
  - **`TB-07` (`d184a0c82dc545d5686da7421ec672f3f44c5dd9` → `be26caa3880f68cbf159599677be4a92b819ab06`):** Removed public `host.settings` (`#settings` ECMAScript private field), froze `GovernanceCoreHost` and `ValidationProfileRegistry` (`Object.freeze(this)`), converted subcomponent internal fields to `#private`.
  - **`TB-08` (`be26caa3880f68cbf159599677be4a92b819ab06` → `69202ed7ba60f1cca56642d8fbfd169093de3b33`):** Isolated `#storage`, `#auditEvidence`, `#locks`, `#redactor`, `#validationRegistry`, and `#settings` in `#private` fields; exposed separate `Object.freeze()` narrow facades on `GovernanceCoreHost` (without `storage.db`, `storage.close`, or `validationRegistry.redactor`); froze standalone service classes and converted `SecretRedactor.#registeredSecrets` to `#private`.
  - **`TB-09` & `TB-10` (Baseline `7a7e7b377766c50fba550901afee5cca7abc5ebf`, pending independent review):** Froze `Class.prototype` and `Class` constructors for all 9 exported classes, converted security-critical internals to `#private` methods, replaced dynamic facade/cross-service dispatch with captured trusted method references and exact `Object.getPrototypeOf` checks (`TB-09`); removed `reconcileInterruptedOnStartup` from `GovernanceStorageFacade`/`host.storage` and `livenessProbe` from `GovernanceStorage.reconcileInterruptedOnStartup()`, and restricted `AuditAndEvidenceStore`/`host.auditEvidence` to `AuditLockOptions` (`TB-10`).
  - **`TB-11` (Baseline `4fc95d269bbc51b072c07ec9fcfcf10c2c949445`, implemented — pending independent review):** Created [trusted-invocation.internal.ts](../../packages/core/src/trusted-invocation.internal.ts) capturing native `Reflect.apply` and `Object.getPrototypeOf` at module initialization; froze host method tables; replaced all 59 `.call()` / `Object.getPrototypeOf()` trust-boundary sites across `packages/core/src/` with `trustedApply` / `trustedGetPrototypeOf`.

### 4.3 Trust-Boundary Findings `TB-09`, `TB-10` & `TB-11` (`PENDING INDEPENDENT REVIEW`)

| ID | Finding | Security Risk | Implemented Remediation & Next Step | Status |
|---|---|---|---|---|
| **`TB-09`** | **Mutable service prototypes:** Exported service classes retained mutable prototypes and facade closures invoked prototype methods dynamically. | Same-process code could mutate `Class.prototype.<method>` or pass subclasses to hijack internal host operations. | Froze prototypes & constructors for all 9 exported classes, moved critical internals to `#private` methods, captured trusted method references, and enforced exact prototype checks; invocation intrinsic dependency closed in `TB-11`. Awaiting independent ChatGPT Web review. | **`REMEDIATED IN IMPLEMENTATION — PENDING INDEPENDENT REVIEW`** |
| **`TB-10`** | **Caller-controlled liveness probe:** Public `host.storage` facade exposed `reconcileInterruptedOnStartup(livenessProbe)`. | Callers could inject `isPidAlive: () => false` to force active `RUNNING` sessions/commands to be marked `INTERRUPTED_BY_CRASH`. | Removed `reconcileInterruptedOnStartup` from `GovernanceStorageFacade`/`host.storage` and `livenessProbe` from `GovernanceStorage.reconcileInterruptedOnStartup()`; kept `host.reconcileOnStartup()` using internal OS PID checks; restricted `host.auditEvidence` to `AuditLockOptions`. Awaiting independent ChatGPT Web review. | **`REMEDIATED IN IMPLEMENTATION — PENDING INDEPENDENT REVIEW`** |
| **`TB-11`** | **Mutable `Function.prototype.call` dispatch:** Captured trusted methods in `TB-09` were invoked via `capturedMethod.call(...)` and prototype checks used global `Object.getPrototypeOf(...)`. | Post-load mutation of `Function.prototype.call`, `Function.prototype.apply`, `Reflect.apply`, or `Object.getPrototypeOf` could intercept trusted host invocations. | Captured native `Reflect.apply` and `Object.getPrototypeOf` at module load in `trusted-invocation.internal.ts` (`trustedApply`, `trustedGetPrototypeOf`), froze host method tables, and replaced all 59 `.call()` / `Object.getPrototypeOf()` trust-boundary sites; verified with Attacks A–E (including `Object.getPrototypeOf` and 4-way combined mutation) and static `Object.getPrototypeOf(` check in `trusted-invocation-intrinsic.test.ts` and `verify-prod-artifacts.mjs`. Awaiting independent ChatGPT Web review. | **`OPEN — IMPLEMENTED, PENDING INDEPENDENT REVIEW`** |

---

## 5. Current Project State & Immediate Next Task Sequence

- **Repository / Branch:** `thangnx-mc/Governance` / `main`
- **Architecture / State Baseline Commit:** `69202ed7ba60f1cca56642d8fbfd169093de3b33`
- **Context Document Creation Commit:** `227129a2925cc782229a0c14dc4d7d9f736cb1c6`
- **Previous Context Document Update Commit:** `9fd2ee578a7f5c5f4079c88b2d763837ef365d84`
- **Phase 0 Status:** Implemented and remediated through `TB-11` (`TB-09`, `TB-10`, and `TB-11` pending independent ChatGPT Web review); **Phase 0 NOT accepted**.
- **Open Technical Decisions (Delegated to ChatGPT Web — Record Rationale in Canonical Decision Records):**
  1. `Electron vs. Tauri` host container selection (`ODD-01` sub-selection blocking Phase 3 & Phase 6; research and decide when sufficient technical evidence is available).
  2. `OD-P0-CEILING-DEFAULT` (resolve technical policy detail for the separate Owner Permission Ceiling security boundary, distinct from the `AUTO` initial Global Default; Phase 0 `PermissionSettingsStore` currently uses a conservative `'REVIEW'` fallback default).
  3. `OD-P0-OWNER-CHANNEL-GATE` (confirm technical policy for closing Phase 0 with `DisabledOwnerApprovalChannel` pending Phase 1/3/4 UI/CLI channel).
- **Owner-Reserved Gates:**
  1. Formal Phase 0 acceptance.
  2. Phase 1 authorization (do **NOT** start Phase 1 until security remediation and required acceptance conditions are satisfied).
- **Deferred Capabilities:** `DEF-01` (Internal AI Assistant — explicitly deferred).
- **Immediate Next Steps:**
  1. Conduct independent ChatGPT Web security & completion review of `TB-09`, `TB-10`, and `TB-11` remediation (against `packages/core/src/`, `packages/core/test/prototype-and-recovery-boundary.test.ts`, `packages/core/test/trusted-invocation-intrinsic.test.ts`, `scripts/verify-prod-artifacts.mjs`, and `reports/GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md`).
  2. Resolve any review findings or proceed to Owner Phase 0 acceptance decision.
  3. **Do NOT start Phase 1** until required security and acceptance conditions are satisfied.

---

## 6. Operational Workflow

Every task follows the mandatory cycle:

`PLAN → ANALYZE → IMPLEMENT → VERIFY → INDEPENDENT REVIEW → REMEDIATE → DOCUMENT → NEXT TASK`

Every implementation task assigned to Gemini / Antigravity Desktop MUST specify and report:
- Exact baseline SHA (verified against `HEAD` and `origin/main` before edits).
- Explicit scope, boundaries, and acceptance criteria.
- Exact changed-file inventory.
- Relevant regression and adversarial security tests.
- Exact Windows validation commands, exit codes, pass/fail/skipped counts, durations, and environment versions (`Microsoft Windows NT ...`, `Node v...`).
- Commit and push evidence + final SHA (`HEAD == origin/main`).
- Protected-file confirmation (`implementation/v2/mcp-cloud/wrangler.toml` untouched, unstaged, excluded).
- Explicit unresolved limitations and open findings.

ChatGPT Web must independently inspect source code, diffs, tests, and evidence, and must **never** claim local Windows tests were independently executed by ChatGPT Web.

---

## 7. Decision & Documentation Management Inventory

### 7.1 Design Decisions (`ODD-01`–`ODD-08`) — [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md)
| ID | Title | Status | Source | Actual Decision / Dependencies |
|---|---|---|---|---|
| `ODD-01` | Desktop UI Stack | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | React + TypeScript (`ADR-18`). **`Electron vs. Tauri` remains OPEN** (delegated technical selection for ChatGPT Web when sufficient technical evidence is available; blocks Phase 3 & Phase 6). Not superseded. |
| `ODD-02` | Core Runtime Language | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | Single Node.js / TypeScript Core Runtime in V1 (`ADR-19`); scoped Windows native helpers; no .NET Core in V1. Not superseded. |
| `ODD-03` | MCP Deployment Topology | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | Local loopback MCP + on-demand Owner-managed Cloudflare Tunnel + OAuth 2.1 + PKCE (`ADR-15`); no cloud Gateway/D1. Target Phase 1. |
| `ODD-04` | Source Edits & Build/Test Permissions | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | `Review`/`Auto`/`Turbo` + `Allow`/`Ask`/`Deny` + immutable `Deny`; Initial Global Default `AUTO` (`settings.json`), independent Per-Chat Override (`governance.db`), separate Owner Permission Ceiling security boundary, and separate Owner Kill Switch security boundary (`ADR-20`). Target Phase 4 (core engine in Phase 0). |
| `ODD-05` | Adaptive Workspace Isolation | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | Adaptive isolation (B+), File Ownership Lock, corroborated crash recovery, crash preservation, Stages 1–4 (`ADR-21`). Target Phase 4 (locks in Phase 0). |
| `ODD-06` | Desktop Packaging & Update Mechanism | `OWNER DECIDED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | `Governance-Setup.exe` per-user install + user-controlled signed in-app auto-update + rollback (`ADR-22`). Supersedes Portable ZIP/PowerShell & MSIX/WinGet. Depends on `Electron vs. Tauri`. |
| `ODD-07` | Validation Profile Execution | `ARCHITECT DELEGATED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | Immutable hash-verified `profileId`-only execution under Windows Job Objects (`ADR-16`). Target Phase 1 (core runner in Phase 0). |
| `ODD-08` | Documentation Mutation | `ARCHITECT DELEGATED` | [UNRESOLVED-DESIGN-DECISIONS.md](../planning/UNRESOLVED-DESIGN-DECISIONS.md) | Policy-auto-approved bounded doc mutations in `allowedDocRoots` with atomic write, backup, diff, pre/post SHA-256 (`ADR-17`). Target Phase 1 (primitives in Phase 0). |

### 7.2 Architecture Decision Records (`ADR-01`–`ADR-22`) — [ARCHITECTURE-DECISION-RECORDS.md](../planning/ARCHITECTURE-DECISION-RECORDS.md)
- **`OWNER DECIDED`:** `ADR-15` (`ODD-03`), `ADR-18` (`ODD-01`), `ADR-19` (`ODD-02`), `ADR-20` (`ODD-04`), `ADR-21` (`ODD-05`), `ADR-22` (`ODD-06` — supersedes ZIP/MSIX/WinGet).
- **`ARCHITECT DELEGATED`:** `ADR-16` (`ODD-07`), `ADR-17` (`ODD-08`).
- **`PROPOSED` (Greenfield Baseline):** `ADR-01` (Modular Monolith Core), `ADR-02` (Provider Adapter Manifest), `ADR-03` (Chat-Centric UI), `ADR-04` (Orchestrator/Executor Separation), `ADR-05` (Session Tree & Split View), `ADR-06` (Job Objects + ConPTY), `ADR-07` (Hybrid MCP), `ADR-08` (Fail-Closed Gateway), `ADR-09` (DPAPI + NTFS ACL), `ADR-10` (`DEF-01` Deferral), `ADR-11` (Git Worktrees), `ADR-12` (Zero-Cost Default), `ADR-13` (MCP-First Ordering), `ADR-14` (Doc Editing vs Source Implementation).

### 7.3 Risk Register, Security Matrices & Canonical Indexes
- **Risk Register (`RSK-01`–`RSK-08`):** [RISK-REGISTER.md](../planning/RISK-REGISTER.md)
- **Canonical Documentation Index:** [docs/README.md](../README.md)
- **Development Workflow & Testing Strategy:** [DEVELOPMENT-WORKFLOW.md](../engineering/DEVELOPMENT-WORKFLOW.md), [TESTING-STRATEGY.md](../engineering/TESTING-STRATEGY.md), [REQUIREMENTS-TRACEABILITY.md](../engineering/REQUIREMENTS-TRACEABILITY.md)
- **Phase 0 Security Audit & Verification Reports:**
  - [GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md](../../reports/GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md)
  - [GOV-PHASE-0-SECURITY-INVARIANT-MATRIX.md](../../reports/GOV-PHASE-0-SECURITY-INVARIANT-MATRIX.md)
  - [GOV-PHASE-0-REQUIREMENT-TRACEABILITY.md](../../reports/GOV-PHASE-0-REQUIREMENT-TRACEABILITY.md)
  - [GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE.md](../../reports/GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE.md)
  - [GOV-PHASE-0-PERMISSION-CEILING-SECURITY.md](../../reports/GOV-PHASE-0-PERMISSION-CEILING-SECURITY.md)
  - [GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION.md](../../reports/GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION.md)
  - [GOV-PHASE-0-COMPLETION-REPORT.md](../../reports/GOV-PHASE-0-COMPLETION-REPORT.md)

---

## 8. Continuity Maintenance & Mandatory Update Triggers

The Executor Agent (Gemini / Antigravity Desktop) **must** update this document whenever any of the following occur:
1. Major architecture decisions (`ADR` additions/updates).
2. `ODD` resolution or supersession (including `Electron vs. Tauri` selection).
3. Phase transitions or Phase acceptance gates.
4. New independent-review security findings (e.g., `TB-09`, `TB-10`, or subsequent findings).
5. Security remediation completion and commit/SHA updates.
6. Changes to Owner requirements or deferred scope.
7. Changes to AI collaboration roles, delegated authority, or operational workflow.
8. Significant failed remediation attempts and external research findings (including URLs, access dates, and conclusions).
