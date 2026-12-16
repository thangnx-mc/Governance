# GOV-P1-1.3-C1 — Task Claim Retry Semantics Clarification

## 1. Task Metadata

- **Task ID:** `GOV-P1-1.3-C1`
- **Profile:** `B — Documentation-only correction`
- **Baseline Commit:** `ac9d69873c0bec2c8f1e01de618c84b2e8409d5c` (`HEAD == origin/main`, clean working tree)
- **Branch:** `main`
- **Scope:** Documentation only. No source, tests, configuration, or runtime behavior modified.

---

## 2. Baseline Blob SHAs

Verified prior to editing (`git ls-files -s`):

| File | Baseline Blob SHA |
| --- | --- |
| `reports/agentloop/GOV-P1-1.0.md` | `897e1131b664dbf3cb72466eb64f4434b8b501a2` |
| `reports/agentloop/GOV-P1-1.3.md` | `52366c8662017e7740664e2b73d06fef30a6ba20` |

---

## 3. Exact Files Changed

| File | Change Summary |
| --- | --- |
| `reports/agentloop/GOV-P1-1.0.md` | Clarified the `GOV-P1-1.3` row in Section 10 so it does not imply `POST /tasks/next` is request-idempotent. |
| `reports/agentloop/GOV-P1-1.3.md` | Added Section `4.3 Task Claim Retry Semantics & Non-Idempotency (POST /tasks/next)` and recorded the lost-response/retry limitation in Section `9`. |
| `reports/agentloop/GOV-P1-1.3-C1.md` | Created this correction report. |

---

## 4. Exact Wording Corrections

### 4.1 `reports/agentloop/GOV-P1-1.0.md` (Section 10, `GOV-P1-1.3` row)

- **Before:**
  `Align broker-mcp.js broker_cancel_confirm schema/description and add POST /tasks/next idempotency/pause metadata`
- **After:**
  `Align broker-mcp.js broker_cancel_confirm schema/description, introduce POST /tasks/next as canonical HTTP method, and expose paused metadata (request-level claim deduplication not implemented)`

### 4.2 `reports/agentloop/GOV-P1-1.3.md` (New Section `4.3` & Section `9`)

- Added Section `4.3 Task Claim Retry Semantics & Non-Idempotency (POST /tasks/next)` explicitly stating:
  - `POST /tasks/next` is a state-mutating claim operation, not a request-idempotent endpoint.
  - Repeating the request executes a new claim operation rather than an idempotent replay.
  - If the Broker commits a claim and the response is lost before reaching the client, retrying the `POST` may claim another queued task.
  - The current implementation has no request ID, claim idempotency key, or response-replay cache.
  - `P1-16` proves a task is not claimed twice after transitioning to `RUNNING`; it does not prove that retrying the same HTTP request returns the original response.
- Recorded this in Section `9` (`Remaining Blockers & Limitations`) as a known limitation for future Runner integration.

---

## 5. Non-Modification Confirmation

Explicitly confirmed via `git status --short`:
- **No source files modified** (`broker.js`, `store.js`, `webhook.js`, `broker-mcp.js` untouched).
- **No test files modified** (`phase1.test.js`, `ef51.test.js` untouched).
- **No configuration or runtime behavior modified.**
- **No Runner work or `DEC-11` authorization.**

---

## 6. Acceptance Criteria (`AC-01`–`AC-08`)

| ID | Result | Evidence |
| --- | --- | --- |
| `AC-01` | `PASS` | `HEAD == origin/main == ac9d69873c0bec2c8f1e01de618c84b2e8409d5c` and clean tree verified. |
| `AC-02` | `PASS` | Only `GOV-P1-1.0.md`, `GOV-P1-1.3.md`, and `GOV-P1-1.3-C1.md` modified/created. |
| `AC-03` | `PASS` | Ambiguous `idempotency` wording removed from `GOV-P1-1.0.md`; non-idempotency explicit in `GOV-P1-1.3.md`. |
| `AC-04` | `PASS` | Lost-response/retry behavior explicitly documented in Section `4.3` of `GOV-P1-1.3.md`. |
| `AC-05` | `PASS` | Single-claim test (`P1-16`) scope accurately bounded in Section `4.3`. |
| `AC-06` | `PASS` | Future Runner integration limitation recorded in Section `9` of `GOV-P1-1.3.md`. |
| `AC-07` | `PASS` | `git diff --check` exited `0`. |
| `AC-08` | `PASS` | Consolidated commit pushed to `origin/main`, `HEAD == origin/main`, clean working tree verified in handoff. |

---

## 7. Git Handoff

- Consolidated documentation commit pushed to `origin/main` with `HEAD == origin/main` and clean working tree verified.
- Independent Architect review and Owner acceptance remain separate.
