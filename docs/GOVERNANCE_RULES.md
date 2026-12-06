# Governance Rules

## 1. Roles and Authority
- **Project Owner:** Holds final authority over scope, strategic direction, open decisions (`DEC-07`–`DEC-09`), phase transitions, and final task acceptance. May reject completed work even when all automated tests pass.
- **Architect & Independent Reviewer (ChatGPT):** Defines technical contracts, invariants, acceptance criteria, and required evidence before implementation; independently inspects source, Git diffs, and test/runtime evidence; assigns `PASS`, `FAIL`, or `INSUFFICIENT EVIDENCE`.
- **Execution Agent (Antigravity):** Executes only Owner-authorized scope against Architect-defined acceptance criteria; reports facts, test outputs, and unresolved limitations without self-approving acceptance or phase transitions.

## 2. Approval Boundaries
- Designing a contract (`TASK-EF-5.0.1.md`) or exit review (`TASK-EF-5.0.3.md`) does **not** authorize implementation (`EF-5.1`).
- Agent recommendations are **advice only** and never become approved decisions until recorded by the Owner.
- External integrations (`EXT-01`–`EXT-04`), configuration edits (`~/.gemini/config/mcp_config.json`), and cloud relays require explicit Owner authorization.

## 3. Scope-Change & Documentation Integrity Rules
- **Minimal Scoped Changes:** Modify only files required for the authorized task; no unrequested refactoring or silent feature expansion.
- **One Canonical Doc per Domain:** Update living documents under `docs/` in place; never create duplicate versioned files (e.g., `CONTEXT-v2.md`).
- **Immutable Historical Artifacts:** Never rewrite or delete completed reports under `reports/agentloop/` (`TASK-*`, audits, review reports) to alter history.
- **Evidence Discipline:** Never present planned/proposed capabilities (`[PROPOSED]`) as implemented (`[IMPLEMENTED]`), and mark missing proof `NOT VERIFIED` or `UNKNOWN`.
