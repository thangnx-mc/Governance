# Governance — Proposed Architecture Decision Records

**Status:** `PROPOSED — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER APPROVAL`  
All records below are proposed greenfield decisions and are **not binding** until independently reviewed and accepted by the Owner.

---

| ID | Title | Status | Summary |
|---|---|---|---|
| `ADR-01` | **Modular Monolith Core + Isolated Execution/MCP Boundaries** | `PROPOSED` | Keep Components `2`–`10` and `14`–``20`` in-process; isolate child processes strictly for ConPTY/Job Objects, CLI agents, and external MCP interfaces. |
| `ADR-02` | **Provider-Agnostic Adapter & Capability Manifest** | `PROPOSED` | Abstract CLI, API, MCP, and custom runtimes behind `IProviderAdapter` with explicit capability discovery rather than vendor lock-in. |
| `ADR-03` | **Chat-Centric UI with Settings-Only Provider/Role Config** | `PROPOSED` | Keep the primary chat screen clean; place provider, model, runtime, role, and permission configuration in Settings. |
| `ADR-04` | **Strict Orchestrator / Executor Authority Separation** | `PROPOSED` | Orchestrator plans, delegates, and reviews; Executor implements, tests, and reports; Executor never self-approves or expands scope. |
| `ADR-05` | **Persisted Session Tree & Real Split View Routing** | `PROPOSED` | Persist root, nested, and forked sessions in SQLite WAL; render actual Event Bus messages in Split View. |
| `ADR-06` | **Windows Job Objects + ConPTY for Supervised Terminals** | `PROPOSED` | Run CMD/PowerShell/CLI executions inside `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Objects with bounded timeouts and cancellation. |
| `ADR-07` | **Hybrid MCP Architecture (Direct Runtime + Direct Validation + App-Backed Mode A)** | `PROPOSED` | Separate Direct read/doc-mutation (`13A`), Direct predefined validation (`13B`), and App-backed execution (`12`) on a loopback-bound local MCP server (reachable remotely via Owner-managed tunnel) sharing identical Policy (`16`) and Evidence (`17`) contracts. |
| `ADR-08` | **Fail-Closed Execution Gateway & Policy Matrix** | `PROPOSED` | Route all mutations and commands through a single policy gate validating canonical paths, symlinks, command profiles, and Owner approvals. |
| `ADR-09` | **DPAPI CurrentUser + Owner-Only NTFS ACL Secret Store** | `PROPOSED` | Encrypt provider keys and OAuth tokens locally with DPAPI and deterministic log/evidence redaction. |
| `ADR-10` | **Explicit Deferral of Internal AI Assistant** | `PROPOSED` | Defer any internal AI assistant (`DEF-01`) with zero schema, startup, or runtime coupling. |
| `ADR-11` | **Git Worktree Isolation Support for Parallel Executors** | `PROPOSED` | Support isolated Git worktrees per Executor group to prevent concurrent file-edit collisions. |
| `ADR-12` | **Zero-Cost / No Hidden Billing Default** | `PROPOSED` | Support local-first execution and on-demand Owner-managed tunnel connectivity with zero mandatory paid cloud infrastructure; verify any tunnel free-plan/account limits rather than assuming them, and require explicit Owner approval for paid services. |
| `ADR-13` | **MCP-First Implementation Ordering** | `PROPOSED` | Build MCP (`11`, `12` contract, `13A`, `13B`) in Phase 1 immediately after Phase 0 shared contracts, before Desktop App (Phase 3–4), enabling early external AI integration (`ODD-03`, `ODD-07`, `ODD-08` resolved). |
| `ADR-14` | **Bounded Direct Documentation Editing vs. General Source Implementation** | `PROPOSED` | Permit policy-auto-approved Direct MCP doc creation/update/patch (`allowedDocRoots` with atomic writes, backups, diffs, pre/post SHA-256 hashes per `ODD-08`) while confining general source implementation to Mode A / Executor (`7`/`8`/`9`). |
| `ADR-15` | **Local MCP + Owner-Managed Secure Tunnel Topology & On-Demand Lifecycle** | `OWNER DECIDED (ODD-03) — PENDING ARCHITECT BASELINE REVIEW` | Run MCP Server (`11`), Local Runtime, and Direct MCP (`13A`/`13B`) locally on loopback (`127.0.0.1`), exposed on demand via Owner-managed secure tunnel (Cloudflare Tunnel preferred) as transport-only with mandatory application-layer OAuth 2.1 + PKCE; zero Cloudflare Workers, D1, Durable Objects, or cloud state. |
| `ADR-16` | **Immutable Hash-Verified Direct Validation Profiles** | `RESOLVED (ODD-07, ARCHITECT DELEGATED) — PENDING ARCHITECT BASELINE REVIEW` | Policy-auto-approve `run_validation_profile` (`13B`) solely for immutable, Owner-configured, versioned profiles bound to verified `manifestHash` under Windows Job Object supervision; reject unknown/modified/unverified profiles and prohibit same-context profile modify+execute. |
| `ADR-17` | **Policy-Auto-Approved Bounded Documentation Mutations with Pre/Post Hashes & Backups** | `RESOLVED (ODD-08, ARCHITECT DELEGATED) — PENDING ARCHITECT BASELINE REVIEW` | Policy-auto-approve `create_doc_file`, `update_doc_file`, and `patch_doc_file` (`13A`) strictly within Owner-configured `allowedDocRoots`, enforcing canonical path checks, atomic writes, `backupRef`, diff output, `preMutationSha256`/`postMutationSha256`, and append-only audit/evidence. |
