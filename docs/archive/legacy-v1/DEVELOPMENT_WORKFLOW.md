# Development Workflow

*(Operational task-definition, profile selection, baseline freeze, and execution standards are governed by [GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md).)*

## 1. Task Lifecycle
1. **Authorization:** Owner approves task scope and Execution Contract.
2. **Baseline Freeze:** Capture exact Git commit SHA, canonical doc paths/hashes, and approved exceptions before execution.
3. **Pre-Execution Reading:** Agent reads required canonical documents before modifying code or docs.
4. **Scoped Execution:** Agent implements only authorized changes, runs tests, and updates affected living `docs/` in place.
5. **Immutable Reporting:** Agent writes a task report under `reports/agentloop/<TASK-ID>.md` with exact commands, outputs, diffs, and limitations.
6. **Commit & Push:** All deliverables (code, tests, living docs, report) are committed and pushed to `origin/main` (unless explicitly instructed otherwise). GitHub is the sole official handoff location (no external ZIP bundles).
7. **Independent Review & Acceptance:** ChatGPT Architect reviews and assigns `PASS` / `FAIL` / `INSUFFICIENT EVIDENCE`; Owner grants final acceptance.
8. **Corrective Tasks:** Review findings spawn narrowly scoped corrective tasks (e.g., `TASK-OWNER-CONSOLE-1.1`) against the new baseline commit.

## 2. Mandatory Task Documentation Contract

### Read Before Execution
- `docs/PROJECT_CONTEXT.md`
- `docs/ARCHITECTURE.md`
- `docs/GOVERNANCE_RULES.md`
- `docs/GOVERNANCE_STANDARDS.md` *(operational authority for task profiles, Execution Contracts, baseline freeze, evidence, regression selection, and independent acceptance)*
- `docs/QUALITY_STANDARDS.md`

### Update In Place When Applicable
- `docs/REQUIREMENTS.md`
- `docs/ARCHITECTURE.md`
- `docs/SECURITY.md`
- `docs/TESTING_AND_EVIDENCE.md`
- `docs/DECISIONS.md`

### Rules
- Update canonical documents in place; never create duplicate versioned documents.
- Do not silently contradict existing decisions; propose architectural changes before implementation.
- Preserve historical reports and evidence under `reports/agentloop/`.
- Report every documentation change in the task report.

## 3. Task Baseline Freeze
Every task assignment freezes the standards applicable at assignment time using:
- **Git Baseline Commit SHA** (e.g., `f17653b8da4e6adc1f0207c6171aca68d898dcb2`)
- **Canonical Document Paths** (`docs/*.md`)
- **Document Content Hashes** (`SHA-256` or Git blob/commit references)
- **Execution Contract Identifier** (task ID, e.g., `TASK-OWNER-CONSOLE-1.1`)
- **Approved Task-Specific Exceptions** (explicitly listed in the task brief, if any)

Subsequent edits to living `docs/` must **not** retroactively alter an in-flight task's acceptance criteria without an explicit corrective task or Owner-approved contract amendment.
