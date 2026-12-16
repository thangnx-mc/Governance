# GOV-P2-3.1-C1 — Complete Bootstrap Launcher Flow & Windows Named Pipe Security

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-3.1-C1`
- **Baseline Commit:** `1d9fd66fb71195cc8daa1eeaf0c72dabc68dedbe`
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 2. Corrections Implemented

### 2.1 `C1-01` — Non-Circular Bootstrap Launcher Flow (`bin/launch-owner-console.js`)
- Implemented `launchOwnerConsole()` in `implementation/owner-console/bin/launch-owner-console.js`:
  1. Spawns `src/server.js` (`windowsHide: true`, zero secrets in CLI args or env).
  2. Connects to the hardened Windows Named Pipe (`\\.\pipe\governance-console-bootstrap-<pid>-<hex>`) to retrieve `{ ok: true, code, expiresAt }`.
  3. Launches Microsoft Edge App Mode (`msedge.exe --app=http://127.0.0.1:<port>/`) with a clean URL (zero `?code=`, zero CLI/env secrets; falls back to default browser if Edge is absent).
  4. Displays the bootstrap code in a native Windows WinForms dialog (`powershell.exe` `System.Windows.Forms.Form`), receiving `{ code, url }` strictly over `stdin` (never CLI args).
  5. Owner submits `code` via `#bootstrap-form` -> `POST /api/auth/bootstrap` JSON body.

### 2.2 `C1-02` — Windows Named Pipe ACL Verification (`src/auth.js`)
- Empirical inspection showed Node.js default `net.createServer()` on Windows (`libuv`) creates pipes with `(A;;FR;;;WD)` (`Everyone`) and `(A;;FR;;;AN)` (`ANONYMOUS LOGON`).
- Replaced Windows pipe creation with `.NET` `System.IO.Pipes.NamedPipeServerStream` (`PipeDirection.InOut`, `maxNumberOfServerInstances = 1`) configured with `PipeSecurity` (`SetAccessRuleProtection($true, $false)` + `FullControl` strictly for `CurrentUser` SID and `S-1-5-18` `NT AUTHORITY\SYSTEM`).
- Verified SDDL via `inspectWindowsPipeSddl()`: `D:P(A;;0x1f019f;;;SY)(A;;0x1f019f;;;S-1-5-21-2312461299-2908483082-334141820-1001)` (`unexpectedAces: []`, zero `WD`/`AN`/`BA`), plus negative test confirming Node's default pipe fails the strict check.
- **Limitation:** Pipe ACLs do not isolate against malicious processes running under the same Windows `CurrentUser` account.

### 2.3 `C1-03` — Bounded Bootstrap Issuance (`src/auth.js`)
- Updated `issueBootstrapCode()` so repeated or concurrent Named Pipe connections while an active unexpired code exists receive `{ ok: false, error: 'BOOTSTRAP_ALREADY_ACTIVE' }` without invalidating the active code.
- Added sliding-window `maxPipeIssuances` cap (`BOOTSTRAP_ISSUANCE_RATE_LIMITED`) while preserving single-use, `60s` TTL, `3` failed attempts, `crypto.timingSafeEqual` digest comparison, and immediate memory purge.

### 2.4 `C1-04` — Strict `Content-Type` Parsing (`src/server.js`)
- Replaced permissive `startsWith('application/json')` with `parseJsonContentType()` requiring exact `application/json` media type and allowing only an optional valid `charset=utf-8` / `charset=utf8` parameter; rejects `application/jsonish`, `application/json-patch+json`, `text/plain`, invalid/duplicate `charset`, and malformed parameters with `415`.

---

## 3. Automated & Windows Runtime Verification (`[VERIFIED]`)

| Suite / Check | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Owner Console + C1 | `node --test test\owner-console.test.js` (`implementation/owner-console`) | `0` | **`5/5 PASS`** (`0` fail, `0` skipped, `6097.8309 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `241.3031 ms`) |
| Live Windows Runtime | `verify-oc-runtime.mjs` (isolated Edge App + WinForms dialog + Named Pipe) | `0` | **`PASS`** (see details below) |

### Live Windows Runtime Evidence (`C1-05`)
- **Pipe SDDL:** `ok: true`, `D:P(A;;0x1f019f;;;SY)(A;;0x1f019f;;;S-1-5-21-2312461299-2908483082-334141820-1001)`
- **Clean Process Command Lines (`Win32_Process`):** `server.js` (`PID 14368`), `msedge.exe --app=http://127.0.0.1:52058` (`PID 38080`), and WinForms dialog `powershell.exe` (`PID 24760`) contained zero bootstrap secrets (`processesCleanOfSecret: true`).
- **Live Edge App Mode Flow:** Initial locked state (`authHidden: false`, `mainHidden: true`, `/api/overview` `401`) -> Unlock form submit -> unlocked (`authHidden: true`, `mainHidden: false`, `document.cookie: ""` proving `HttpOnly`) -> Replay (`401`) -> Logout (`afterLogoutStatus: 401`, `authVisibleAfterLogout: true`).
- **Expired Code Rejection:** Verified deterministically in `owner-console.test.js` (`401` after `61s` advance).

---

## 4. Changed-File Inventory

- **Created:**
  - `implementation/owner-console/bin/launch-owner-console.js`
  - `reports/agentloop/GOV-P2-3.1-C1.md`
- **Modified:**
  - `implementation/owner-console/src/auth.js`
  - `implementation/owner-console/src/server.js`
  - `implementation/owner-console/test/owner-console.test.js`
  - `implementation/owner-console/README.md`
- **Unchanged Production State:** Production DPAPI PET credential, Edge `HKCU` registration, Broker permissions, and Windows policies untouched.
