# TASK-08.15 — Independent Phase 1 Static Security Review

- **Date:** 2026-12-03
- **Scope:** Read-only static security and correctness review of `C:\PROJECT\broker-test` after `TASK-08.14` (Phase 1 only).
- **Method:** Direct source inspection of `src/broker.js`, `src/broker-mcp.js`, `src/store.js`, and `test/phase1.test.js`. No tests were executed and no source or configuration files were modified.

---

## Executive Summary

| Area | Classification | Summary |
| :--- | :--- | :--- |
| **1. Verifier Trust Boundary** | **PASS** | `terminationVerifier` can only be injected via `startBroker(options)` in `src/broker.js`. Caller-supplied `evidence`, MCP tool arguments, task metadata, env vars, and config files cannot enable or influence verification. Missing verifier fails closed (`409`). |
| **2. Persistence & Atomicity** | **PASS (with GAPs)** | `store.confirmCancel()` validates and commits synchronously in one event-loop turn, and `persist()` writes to a temp file before `fs.renameSync`. However, `confirmCancel()` and `reportResult()` mutate in-memory `task` fields before `persist()` (and `reportResult()` mutates `task.state` before the `8 KB` size check), creating potential memory/disk divergence on error. `persist()` also lacks `fsync`. |
| **3. Race-Test (`P1-07`) Quality** | **PASS (with minor GAPs)** | `P1-07` exercises concurrent `cancel-confirm` calls (`7a`), `executionGen` increment mid-verification (`7b`), `INTERRUPTED` transition mid-verification (`7c`), and mismatched `requestId` (`7d`). However, `7a` and `7d` only check HTTP status codes without re-fetching `GET /tasks/:id` to assert final persisted state, and there is no mid-verification race test transitioning to `COMPLETED`. |
| **4. Recovery & Retention (`P1-08`)** | **PASS (with GAPs)** | `createTask()` checks `50`-task queue limit, `1 MB` `dirSizeBytes(stateDir)`, and `8 KB` `MAX_TASK_BYTES` before pushing or persisting. However, `dirSizeBytes(stateDir) >= MAX_STATE_BYTES` checks size *before* adding the new task (allowing up to ~`8 KB` overshoot), `writeLog()` does not enforce `MAX_STATE_BYTES`, and `P1-08` does not explicitly include a `RUNNING` task in `8b`. |

---

## 1. Verifier Trust Boundary — **PASS**

### Path Trace
1. **Broker initialization (`src/broker.js:68`):**
   ```js
   68:   const terminationVerifier = typeof options.terminationVerifier === 'function' ? options.terminationVerifier : null;
   ```
   `terminationVerifier` is bound strictly from the `options` object passed programmatically to `startBroker(options)`. No environment variable, config file, or HTTP/MCP interface populates `options.terminationVerifier`.
2. **MCP forwarding (`src/broker-mcp.js:152-156`):**
   ```js
   152:   } else if (name === 'broker_cancel_confirm') {
   153:     res = await brokerRequest('POST', `/tasks/${encodeURIComponent(args.taskId)}/cancel-confirm`, {
   154:       executionGen: args.executionGen,
   155:       evidence: args.evidence,
   156:     });
   ```
   `broker-mcp.js` forwards `args.executionGen` and `args.evidence` to `POST /tasks/:id/cancel-confirm`.
3. **Broker `cancel-confirm` handler (`src/broker.js:145-161`):**
   ```js
   145:         else if (action === 'cancel-confirm') {
   146:           if (!terminationVerifier) {
   147:             throw new StoreError(409, 'Independent termination verifier is unavailable; task remains non-terminal.');
   148:           }
   149:           const preCheck = store.getState(id);
   150:           if (preCheck.state !== store.STATES.CANCELLING || preCheck.executionGen !== body.executionGen) {
   151:             throw new StoreError(409, `Cannot confirm cancel (state=${preCheck.state}, expectedGen=${preCheck.executionGen}).`);
   152:           }
   153:           // Invoke trusted internal verifier; ignore caller-supplied body.evidence completely.
   154:           const verifierResult = await terminationVerifier({
   155:             taskId: preCheck.id,
   156:             executionGen: preCheck.executionGen,
   157:             requestId: preCheck.requestId,
   158:           });
   159:           // Re-check state & executionGen synchronously inside store.confirmCancel before committing.
   160:           task = store.confirmCancel(id, preCheck.executionGen, verifierResult);
   161:         }
   ```

### Findings
- **Fail-closed default:** When `terminationVerifier` is `null` (Phase 1 default), `POST /tasks/:id/cancel-confirm` immediately throws `StoreError(409, ...)` (`src/broker.js:146-148`).
- **Caller input isolation:** `body.evidence` is completely ignored; `terminationVerifier` receives only `{ taskId: preCheck.id, executionGen: preCheck.executionGen, requestId: preCheck.requestId }` derived from Broker state.
- **No external influence:** Neither HTTP request fields, MCP tool arguments, task payload/metadata, environment variables, nor configuration files can supply or enable `terminationVerifier`.

---

## 2. Persistence and Atomicity — **PASS (with GAPs)**

### Observed Behavior
- **Synchronous commit window (`src/store.js:296-322`):** `store.confirmCancel(id, expectedGen, verifierResult)` re-validates `task.state === STATES.CANCELLING`, `task.executionGen === expectedGen`, and `verifierResult` synchronously in a single JS event-loop turn before calling `persist()`.
- **Temp-file + rename (`src/store.js:71-77`):**
  ```js
  71:   function persist() {
  72:     fs.mkdirSync(stateDir, { recursive: true });
  73:     const payload = JSON.stringify({ paused, tasks }, null, 2) + '\n';
  74:     const tmp = path.join(stateDir, `.tasks.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  75:     fs.writeFileSync(tmp, payload, 'utf8');
  76:     fs.renameSync(tmp, tasksPath);
  77:   }
  ```
- **Startup recovery (`src/store.js:91-103`):** On load, tasks in `RUNNING` or `CANCELLING` transition to `INTERRUPTED` because no live worker/verifier state survives process restart.

### Identified Gaps
1. **GAP — In-memory mutation before `persist()` / validation:**
   - In `reportResult()` (`src/store.js:255-262`), `task.state = STATES.COMPLETED` is mutated at line 255 *before* the `MAX_TASK_BYTES` (`8 KB`) check at line 259 and before `persist()` at line 262:
     ```js
     255:     task.state = STATES.COMPLETED;
     ...
     259:     if (Buffer.byteLength(JSON.stringify(task), 'utf8') > MAX_TASK_BYTES) {
     260:       throw new StoreError(413, 'Task metadata exceeds 8 KB limit.');
     261:     }
     262:     persist();
     ```
     If the `8 KB` check or `persist()` throws, in-memory `tasks` reflects `COMPLETED` while `tasks.json` on disk retains the prior state.
   - Similarly, `confirmCancel()` (`src/store.js:316-319`) mutates `task` in memory before calling `persist()`. If `persist()` fails (e.g., disk full or permission error), in-memory state diverges from disk.
2. **GAP — No `fsync` in `persist()`:** `persist()` uses `fs.writeFileSync` followed by `fs.renameSync` without `fs.fsyncSync` on the file descriptor or parent directory. This protects against partial JS writes and process crashes after write completion, but does not guarantee OS power-loss durability.
3. **GAP — Silent log write error handling:** `writeLog()` (`src/store.js:61-66`) rotates `broker.log` -> `broker.log.1` when `size + line > maxLogBytes`, and `createStore` silently catches/ignores log write errors.

---

## 3. Race-Test (`P1-07`) Quality — **PASS (with minor GAPs)**

### Observed Coverage (`test/phase1.test.js`)
- **`P1-07a`:** Fires two concurrent `cancel-confirm` requests and asserts HTTP status codes `[200, 409]`.
- **`P1-07b`:** Increments `executionGen` (`1 -> 2`) mid-verification, asserts `409`, and verifies via `GET /tasks/${id2}` that `state === 'CANCELLING'` and `executionGen === 2`.
- **`P1-07c`:** Transitions task to `INTERRUPTED` mid-verification, asserts `409`, and verifies via `GET /tasks/${id3}` that `state === 'INTERRUPTED'`.
- **`P1-07d`:** Supplies a mismatched `requestId` in verifier result and asserts `409`.

### Identified Minor Gaps
1. **GAP — Missing post-race state verification in `7a` and `7d`:** `7a` only asserts `[200, 409]` without re-fetching `GET /tasks/${id1}` to confirm `state === 'CANCELLED'` and `executionGen === 1`. `7d` asserts `409` without re-fetching `GET /tasks/${id3}` to confirm the task remained `CANCELLING`.
2. **GAP — Missing mid-verification `COMPLETED` race test:** There is no race test where a task transitions to `COMPLETED` while `terminationVerifier` is in flight.

---

## 4. Recovery and Retention (`P1-08`) — **PASS (with GAPs)**

### Observed Behavior (`src/store.js:150-178`)
- `createTask()` checks:
  - `tasks.length >= MAX_TASKS` (`50`) (`src/store.js:150-152`)
  - `dirSizeBytes(stateDir) >= MAX_STATE_BYTES` (`1 MB`) (`src/store.js:153-155`)
  - `Buffer.byteLength(JSON.stringify(task), 'utf8') > MAX_TASK_BYTES` (`8 KB`) (`src/store.js:173-175`)
  all **before** `tasks.push(task)` (`line 177`) and `persist()` (`line 178`).

### Identified Gaps
1. **GAP — `MAX_STATE_BYTES` boundary overshoot:** `dirSizeBytes(stateDir) >= MAX_STATE_BYTES` checks current directory size *before* adding the new task (up to `8 KB`). The final accepted task can push `stateDir` slightly above `1 MB` (by up to ~`8 KB`). Additionally, `writeLog()` does not check `MAX_STATE_BYTES`.
2. **GAP — `P1-08b` non-terminal preservation coverage:** `P1-08b` tests that `INTERRUPTED` and `CANCELLING` tasks are preserved during FIFO pruning, but does not explicitly include a `RUNNING` task in `8b` (though `pruneTerminal()`'s `TERMINAL_STATES` filter covers `RUNNING` statically).

---

## 5. Minimal Recommended Corrections (For Future Follow-up)

1. **`src/store.js` (`reportResult` / `confirmCancel`):** Validate `MAX_TASK_BYTES` on a cloned/candidate task object and call `persist()` (or roll back on error) before committing mutations to the live in-memory `task` object.
2. **`test/phase1.test.js` (`P1-07a`, `P1-07d`, `P1-08b`):** Add `GET /tasks/:id` assertions after `7a` and `7d`, optionally add a mid-verification `COMPLETED` race test, and include a `RUNNING` task in `P1-08b`.
3. **`src/store.js` (`createTask`):** Account for the incoming task size (`dirSizeBytes(stateDir) + taskBytes > MAX_STATE_BYTES`) if strict `1 MB` hard cap is required.
