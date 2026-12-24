# Governance — Operating Rules

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Authority & Roles

- **Owner:** Final authority on product vision, `ODD-*` design decisions, Phase authorization, sensitive runtime approvals, and Phase acceptance.
- **Independent Architect / Reviewer:** Audits specifications, diffs, security boundaries, and Phase evidence; issues `PASS` or `CHANGES REQUIRED`.
- **Execution Agent:** Implements authorized Phases/tasks strictly within specification and security boundaries; never self-approves or expands scope.

## 2. Non-Negotiable Operational Rules

1. **No Unrequested Implementation:** Documentation/architecture tasks must never modify `implementation/` source code, run remote migrations, or deploy services.
2. **Evidence-Based Reporting:** Distinguish `[FACT]` (verified tool/test output), `[INFERENCE]`, and `[REQUIRES EXTERNAL VERIFICATION]`.
3. **Zero Secret Exposure:** Never print, log, or commit API keys, OAuth secrets, DPAPI tokens, or cookies.
4. **Protected State Preservation:** Never mutate live `%LOCALAPPDATA%\Governance\` user data or frozen legacy state during tests; always use isolated temporary workspaces.
5. **No Hidden Billing:** Never introduce paid cloud tiers, subscriptions, or metered API dependencies without explicit Owner approval.
