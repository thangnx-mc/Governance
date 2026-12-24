# Governance — Requirements Traceability Matrix

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

| Requirement ID | Summary | Primary Components | Target Phase | Verification Method |
|---|---|---|---|---|
| `REQ-PRD-001` | Direct launch & chat-centric shell (no login/billing) | `1`, `2` | Phase 3 | Startup & UIA/E2E shell test |
| `REQ-PRD-002` | Settings-only provider/model/role/policy config (no fixed cards on main chat) | `1`, `18` | Phase 3 | UI inspection & negative layout check |
| `REQ-PRD-003` | Project, workspace, worktree & group navigation | `1`, `3`, `15` | Phase 3 | Workspace & worktree integration test |
| `REQ-PRD-004` | Session tree, nested sessions & branching/forking | `1`, `4`, `19` | Phase 3 | Session tree & SQLite persistence test |
| `REQ-PRD-005` | Split View multi-session & inter-agent visibility | `1`, `4`, `14` | Phase 5 | Split View E2E & event routing test |
| `REQ-PRD-006` | Integrated terminal & execution monitor | `1`, `10`, `14` | Phase 4 | ConPTY/Job Object streaming UI test |
| `REQ-PRD-007` | File & change inspection (diffs) | `1`, `15` | Phase 3 | Diff & file-browser integration test |
| `REQ-PRD-008` | Execution logs & diagnostics | `1`, `20` | Phase 4 | Diagnostics & correlation log test |
| `REQ-PRD-009` | Provider-agnostic `IProviderAdapter` (no vendor lock-in) | `5`, `6` | Phase 2 | Multi-adapter contract test |
| `REQ-PRD-010` | CLI, API, MCP & custom runtime adapters | `6` | Phase 2 | CLI + API + MCP adapter tests |
| `REQ-PRD-011` | Capability discovery & dynamic adaptation | `5`, `6`, `7`, `8` | Phase 2 | Capability manifest matrix test |
| `REQ-PRD-012` | Multi-Executor / multi-provider concurrency | `7`, `8`, `4` | Phase 4 | Concurrent multi-Executor test |
| `REQ-PRD-013` | Untrusted provider output isolation | `5`, `9`, `16` | Phase 2 | Malformed/injection output test |
| `REQ-PRD-014` | Orchestrator planning, delegation & review | `7` | Phase 4 | Orchestrator state & review test |
| `REQ-PRD-015` | Executor implementation, commands & evidence | `8`, `9`, `17` | Phase 4 | Executor & evidence bundle test |
| `REQ-PRD-016` | Prohibition on Executor self-approval/scope expansion | `7`, `8`, `16` | Phase 4 | Negative authority-escalation test |
| `REQ-PRD-017` | Real persisted `Orchestrator <-> Executor` routing | `4`, `14`, `7`, `8` | Phase 5 | Split View persistence & seq test |
| `REQ-PRD-018` | Structured handoff & evidence verification | `7`, `8`, `17` | Phase 4 | `ExecutionReport` schema test |
| `REQ-PRD-019` | Supervised CMD/PowerShell/subprocess execution | `9`, `10` | Phase 4 | CMD/PowerShell execution test |
| `REQ-PRD-020` | Windows Job Object isolation & lifecycle tracking | `10` | Phase 0 / Phase 4 | Process tree termination test |
| `REQ-PRD-021` | Cancellation & timeout enforcement | `9`, `10` | Phase 0 / Phase 4 | Timeout & cancel integration test |
| `REQ-PRD-022` | Policy-based command allowlisting (no open shell) | `9`, `16` | Phase 0 / Phase 4 | Negative shell-injection test |
| `REQ-PRD-023` | Execution event streaming | `10`, `14`, `20` | Phase 4 | Event stream sequence test |
| `REQ-PRD-024` | MCP Mode A — App-backed execution via Broker (contract Phase 1, live E2E Phase 4) | `11`, `12`, `9` | Phase 1 / Phase 4 | Broker contract + live Mode A E2E test |
| `REQ-PRD-025` | MCP Mode B — Direct read/search/git-state/evidence tools | `11`, `13`, `16` | Phase 1 | Direct MCP tool suite & offline test |
| `REQ-PRD-036` | Direct MCP policy-auto-approved doc create/update/patch (`allowedDocRoots`, confinement, atomic, backup, pre/post hashes, diff) | `11`, `13`, `15`, `16`, `17` | Phase 1 | Doc mutation, backup, hash & negative matrix |
| `REQ-PRD-037` | Direct MCP policy-auto-approved immutable validation profiles (`profileId` input only; server verifies `manifestHash`, SHA + worktree evidence) | `11`, `13`, `10`, `16`, `17` | Phase 1 | Profile manifest-hash, tamper, timeout & SHA evidence test |
| `REQ-PRD-038` | Shared policy, correlation, audit & evidence contract across Direct & Mode A | `9`, `11`, `12`, `13`, `16`, `17` | Phase 0 / Phase 1 | Cross-path policy & evidence schema test |
| `REQ-PRD-026` | Clear Direct / Mode A boundary (no general source edit or open shell in Direct) | `11`, `12`, `13` | Phase 1 | Tool classification & boundary negative test |
| `REQ-PRD-027` | OAuth 2.1 PKCE & server-side scope authorization | `11`, `16` | Phase 1 | OAuth & scope negative matrix |
| `REQ-PRD-028` | Request correlation & idempotency | `12`, `17`, `20` | Phase 1 | Correlation & duplicate-retry test |
| `REQ-PRD-029` | Fail-closed `APP_OFFLINE` for Mode A & explicit unavailable error when PC/MCP/tunnel offline | `11`, `12` | Phase 1 | Offline App & stopped-server fail-closed tests |
| `REQ-PRD-030` | Zero-cost / no hidden billing default (local + on-demand tunnel, verified limits) | `11`, `12` | Phase 1 | Budget, local-only & tunnel audit |
| `REQ-PRD-031` | DPAPI `CurrentUser` secrets + NTFS ACLs + redaction | `17`, `18` | Phase 0 | DPAPI/ACL & log redaction test |
| `REQ-PRD-032` | Append-only tamper-evident audit & evidence store | `17`, `19` | Phase 0 | Append-only audit & recovery test |
| `REQ-PRD-033` | Unified `Review`/`Auto`/`Turbo` modes, `Allow`/`Ask`/`Deny`, Kill Switch, `Turbo` boundary, two-level persistence | `9`, `16`, `1`, `18`, `19` | Phase 0 / Phase 4 | Permission matrix, `Turbo` boundary & inheritance tests |
| `REQ-PRD-034` | Crash-safe SQLite WAL + atomic JSON + recovery | `19` | Phase 0 | Crash/restart reconciliation test |
| `REQ-PRD-035` | Prompt-injection & tool-misuse defense | `5`, `9`, `16` | Phase 6 | Security negative matrix |
| `REQ-NFR-001`–`012` | Startup, streaming, bounds, modularity, portability, Windows 11, zero lock-in, deferred assistant isolation | All | Phase 0–Phase 6 | Performance, architecture & E2E gates |
