# Governance — Requirements Traceability Matrix (RTM)

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

| Requirement ID | Summary | Primary Components | Target Phase | Verification Method |
|---|---|---|---|---|
| `REQ-PRD-001` | Direct launch & chat-centric shell (no login/billing) | `1`, `2` | Phase 2 | Startup & UIA/E2E shell test |
| `REQ-PRD-002` | Settings-only provider/model/role/policy config (no fixed cards on main chat) | `1`, `18` | Phase 2 | UI inspection & negative layout check |
| `REQ-PRD-003` | Project, workspace, worktree & group navigation | `1`, `3`, `15` | Phase 2 | Workspace & worktree integration test |
| `REQ-PRD-004` | Session tree, nested sessions & branching/forking | `1`, `4`, `19` | Phase 2 | Session tree & SQLite persistence test |
| `REQ-PRD-005` | Split View multi-session & inter-agent visibility | `1`, `4`, `14` | Phase 4 | Split View E2E & event routing test |
| `REQ-PRD-006` | Integrated terminal & execution monitor | `1`, `10`, `14` | Phase 3 | ConPTY/Job Object streaming UI test |
| `REQ-PRD-007` | File & change inspection (diffs) | `1`, `15` | Phase 2 | Diff & file-browser integration test |
| `REQ-PRD-008` | Execution logs & diagnostics | `1`, `20` | Phase 3 | Diagnostics & correlation log test |
| `REQ-PRD-009` | Provider-agnostic `IProviderAdapter` (no vendor lock-in) | `5`, `6` | Phase 1 | Multi-adapter contract test |
| `REQ-PRD-010` | CLI, API, MCP & custom runtime adapters | `6` | Phase 1 | CLI + API + MCP adapter tests |
| `REQ-PRD-011` | Capability discovery & dynamic adaptation | `5`, `6`, `7`, `8` | Phase 1 | Capability manifest matrix test |
| `REQ-PRD-012` | Multi-Executor / multi-provider concurrency | `7`, `8`, `4` | Phase 3 | Concurrent multi-Executor test |
| `REQ-PRD-013` | Untrusted provider output isolation | `5`, `9`, `16` | Phase 1 | Malformed/injection output test |
| `REQ-PRD-014` | Orchestrator planning, delegation & review | `7` | Phase 3 | Orchestrator state & review test |
| `REQ-PRD-015` | Executor implementation, commands & evidence | `8`, `9`, `17` | Phase 3 | Executor & evidence bundle test |
| `REQ-PRD-016` | Prohibition on Executor self-approval/scope expansion | `7`, `8`, `16` | Phase 3 | Negative authority-escalation test |
| `REQ-PRD-017` | Real persisted `Orchestrator <-> Executor` routing | `4`, `14`, `7`, `8` | Phase 4 | Split View persistence & seq test |
| `REQ-PRD-018` | Structured handoff & evidence verification | `7`, `8`, `17` | Phase 3 | `ExecutionReport` schema test |
| `REQ-PRD-019` | Supervised CMD/PowerShell/subprocess execution | `9`, `10` | Phase 3 | CMD/PowerShell execution test |
| `REQ-PRD-020` | Windows Job Object isolation & lifecycle tracking | `10` | Phase 3 | Process tree termination test |
| `REQ-PRD-021` | Cancellation & timeout enforcement | `9`, `10` | Phase 3 | Timeout & cancel integration test |
| `REQ-PRD-022` | Policy-based command allowlisting (no open shell) | `9`, `16` | Phase 0 / Phase 3 | Negative shell-injection test |
| `REQ-PRD-023` | Execution event streaming | `10`, `14`, `20` | Phase 3 | Event stream sequence test |
| `REQ-PRD-024` | MCP Mode A — App-backed execution via Broker | `11`, `12`, `9` | Phase 5 | End-to-end Mode A broker test |
| `REQ-PRD-025` | MCP Mode B — Direct read/query/git/evidence tools | `11`, `13`, `16` | Phase 5 | Mode B tool suite & offline test |
| `REQ-PRD-026` | Clear Mode A / Mode B boundary | `11`, `12`, `13` | Phase 5 | Tool classification & boundary test |
| `REQ-PRD-027` | OAuth 2.1 PKCE & server-side scope authorization | `11`, `16` | Phase 5 | OAuth & scope negative matrix |
| `REQ-PRD-028` | Request correlation & idempotency | `12`, `17`, `20` | Phase 5 | Correlation & duplicate-retry test |
| `REQ-PRD-029` | Fail-closed `APP_OFFLINE` handling for Mode A | `12` | Phase 5 | Offline Desktop fail-closed test |
| `REQ-PRD-030` | Zero-cost / no hidden billing default | `11`, `12` | Phase 5 | Budget & local-only mode audit |
| `REQ-PRD-031` | DPAPI `CurrentUser` secrets + NTFS ACLs + redaction | `17`, `18` | Phase 0 | DPAPI/ACL & log redaction test |
| `REQ-PRD-032` | Append-only tamper-evident audit & evidence store | `17`, `19` | Phase 0 | Append-only audit & recovery test |
| `REQ-PRD-033` | Owner approval gates vs policy auto-approval | `9`, `16`, `1` | Phase 0 / Phase 3 | Approval gate enforcement test |
| `REQ-PRD-034` | Crash-safe SQLite WAL + atomic JSON + recovery | `19` | Phase 0 | Crash/restart reconciliation test |
| `REQ-PRD-035` | Prompt-injection & tool-misuse defense | `5`, `9`, `16` | Phase 6 | Security negative matrix |
| `REQ-NFR-001`–`012` | Startup, streaming, bounds, modularity, portability, Windows 11, zero lock-in, deferred assistant isolation | All | Phase 0–Phase 6 | Performance, architecture & E2E gates |
