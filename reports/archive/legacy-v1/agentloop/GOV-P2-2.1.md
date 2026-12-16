# GOV-P2-2.1 — Native Messaging Host Core & Cross-Browser Support

## 1. Task Metadata & Status

- **Task ID:** `GOV-P2-2.1`
- **Phase:** `P2 — Component Integration`
- **Profile:** `B — Implementation with bounded integration and security verification`
- **Baseline Commit:** `9ce053cdd3012af86f78c41cce2e64c6e2ef3220` (`HEAD == origin/main`, clean working tree)
- **Completion Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`** (Owner acceptance remains separate; `GOV-P2-2.2` and `GOV-P2-2.3` are not started or authorized).
- **Boundary Statement:** Actual browser registration (`HKCU`) and end-to-end Chrome/Edge Extension integration remain **outside this task**.

---

## 2. Architecture Decisions & Implementation Summary

Implemented `implementation/extension-host/` as a zero-dependency Node.js (`v24.16.0`) Chromium Native Messaging Host bridging `Browser Extension -> Native Messaging Host (stdio) -> Governance Broker (127.0.0.1)`:

- **Framing (`src/framing.js`):** 4-byte `UInt32LE` length prefix + UTF-8 JSON object framing (`DEFAULT_MAX_INBOUND_BYTES = 64 KB`, capped at Chromium's `1 MB` limit; immutable `CHROMIUM_MAX_OUTBOUND_BYTES = 1 MB` serialized JSON payload excluding the 4-byte prefix, enforced via `resolveMaxOutboundBytes` in `encodeMessage()`, `runStdioHost()`, and `GOVERNANCE_HOST_MAX_OUTBOUND_BYTES`), safely rejecting zero-length, oversized, malformed JSON, non-object JSON, split-chunk, and incomplete EOF frames.
- **Credential Provider (`src/credential-provider.js`):** `createEnvCredentialProvider` (`BROKER_PET_TOKEN`) and `createStaticTestCredentialProvider` abstractions preparing for future Windows DPAPI (`CurrentUser`) + restrictive NTFS ACL storage without claiming production-grade storage security against same-user local processes.
- **Loopback Broker Client (`src/broker-client.js`):** Enforces `127.0.0.1` loopback-only host, omits `Origin` headers (preserving `broker.js:197`), enforces `2500 ms` timeout and `512 KB` max response size, validates JSON object responses, maps `401`/`403`/`404`/timeout/`ECONNREFUSED`, and redacts sensitive patterns (`Bearer *`, `whsec_*`, `sk-*`).
- **Allowlisted Host Core (`src/host.js`):** Exposes strictly 4 read-only `pet` operations verified in `broker.js:218-274`:
  - `health` -> `GET /health`
  - `tasks.list` -> `GET /tasks`
  - `tasks.get` (`taskId` matching `^[A-Za-z0-9_-]{1,64}$`) -> `GET /tasks/:id`
  - `events.list` (`sinceSeq?`, `limit?` `1..500`) -> `GET /events`
  - Rejects `POST /consumers/pet/ack`, `POST /consumers/pet/resync`, all task mutations, unknown operations, and arbitrary `url`/`path`/`headers`/`command` fields.
  - Writes **only** framed responses to `stdout`; all diagnostics go strictly to `stderr`.
- **Cross-Browser Manifests & Shared Launcher:**
  - `bin/governance-broker-host.cmd` invokes `src/host.js`.
  - `manifests/com.governance.broker_bridge.chrome.json` and `manifests/com.governance.broker_bridge.edge.json` reference the same `governance-broker-host.cmd` launcher and use explicit placeholder Extension IDs (`REPLACE_WITH_PINNED_CHROME_EXTENSION_ID`, `REPLACE_WITH_PINNED_EDGE_EXTENSION_ID`).

---

## 3. Changed-File Inventory

| File | Action | Purpose |
| --- | --- | --- |
| `implementation/extension-host/src/framing.js` | Created | `UInt32LE` Native Messaging frame encoder/decoder & bounds |
| `implementation/extension-host/src/credential-provider.js` | Created | Ephemeral env/static credential provider abstraction |
| `implementation/extension-host/src/broker-client.js` | Created | Loopback-only (`127.0.0.1`) HTTP `GET` Broker client & redactor |
| `implementation/extension-host/src/host.js` | Created | Allowlisted stdio Native Messaging Host core & CLI entrypoint |
| `implementation/extension-host/bin/governance-broker-host.cmd` | Created | Shared Windows launcher for Chrome & Edge manifests |
| `implementation/extension-host/manifests/com.governance.broker_bridge.chrome.json` | Created | Unregistered Chrome Native Messaging manifest template |
| `implementation/extension-host/manifests/com.governance.broker_bridge.edge.json` | Created | Unregistered Edge Native Messaging manifest template |
| `implementation/extension-host/README.md` | Created | Architecture, protocol, manifests, test setup & `P2-2.2`/`2.3` prerequisites |
| `implementation/extension-host/test/host.test.js` | Created | `node --test` unit & isolated Broker integration suite (`11` tests after `GOV-P2-2.1-C1`) |
| `reports/agentloop/GOV-P2-2.1.md` | Created | This implementation & evidence report |

*(Zero Broker source, Owner Console source, Antigravity config, or Windows Registry files modified.)*

---

## 4. Test, Security & Non-Registration Evidence

### 4.1 Unit & Isolated Broker Integration Suite
- **Command:** `Set-Location C:\PROJECT\Governance\implementation\extension-host; node --test test\host.test.js`
- **Exit Code:** `0` (`11/11 PASS` across `4` suites, `509.8178 ms` after `GOV-P2-2.1-C1`):
  - `AC-02`: `UInt32LE` framing (single, split-chunk, multi-frame) (`6.2799 ms`)
  - `AC-03`: zero-length, oversized, malformed JSON, non-object JSON, oversized outbound (`0.9456 ms`)
  - `AC-08`: credential provider abstraction + sensitive string redaction (`2.2617 ms`)
  - `AC-06 & AC-12`: strict allowlist blocking `consumers.ack`/`resync`, task mutations, and arbitrary URL/path/header/command fields (`1.1704 ms`)
  - `AC-05 & AC-06`: real `startBroker()` integration (`health`, `tasks.list`, `tasks.get`, `events.list` with `pet` token) (`41.5883 ms`)
  - `AC-04 & AC-07 & AC-10`: real `spawn()` child process `stdout` frame-only discipline, `stderr` diagnostics, zero token leaks, `401` invalid token, `404` unknown task, `BROKER_UNAVAILABLE` (`139.7032 ms`)
  - `AC-10`: invalid Broker JSON (`INVALID_BROKER_RESPONSE`), oversized response (`RESPONSE_TOO_LARGE`), and timeout (`BROKER_TIMEOUT`) (`98.7333 ms`)
  - `AC-04`: `runStdioHost` broken pipe (`EPIPE`) resilience (`4.9343 ms`)
  - `AC-09`: Chrome & Edge manifest JSON validity, placeholder IDs, shared launcher (`0.7919ms`)
  - `AC-C1-01..03`: immutable `1 MB` outbound ceiling across `encodeMessage()`, `runStdioHost()`, and `GOVERNANCE_HOST_MAX_OUTBOUND_BYTES` (`162.9369ms`)
  - `AC-C1-04`: isolated mock Broker HTTP `403` -> `FORBIDDEN` with credential redaction (`3.9298ms`)

### 4.2 Registry Non-Registration & Secret Scan
- `Test-Path "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge"` -> **`False`**
- `Test-Path "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge"` -> **`False`**
- `Select-String` secret scan across `src/*`, `manifests/*`, `bin/*` matched only the comment and redaction regex in `src/broker-client.js` (zero hardcoded credentials).
- `git diff --check` -> exit `0`.

---

## 5. Acceptance Criteria (`AC-01`–`AC-14`)

| ID | Verdict | Evidence |
| --- | --- | --- |
| `AC-01` Scope Integrity | **`PASS`** | Only `implementation/extension-host/*` and `reports/agentloop/GOV-P2-2.1.md` created. |
| `AC-02` Native Messaging Framing | **`PASS`** | `host.test.js` (`AC-02`, `6.2799 ms`). |
| `AC-03` Protocol Robustness | **`PASS`** | `host.test.js` (`AC-03`, `0.9456 ms`). |
| `AC-04` Stdout Integrity | **`PASS`** | Child-process `stdout` frame-only & `EPIPE` tests (`host.test.js`). |
| `AC-05` Broker Integration | **`PASS`** | Real `startBroker()` loopback `GET` integration (`41.5883 ms`). |
| `AC-06` Authorization | **`PASS`** | Only `health`, `tasks.list`, `tasks.get`, `events.list` allowed; `ack`/`resync`/mutations blocked. |
| `AC-07` Credential Hygiene | **`PASS`** | Secret scan clean; child `stdout`/`stderr` verified token-free. |
| `AC-08` Credential Provider | **`PASS`** | `credential-provider.js` + `host.test.js` (`2.2617 ms`). |
| `AC-09` Cross-Browser Manifests | **`PASS`** | Chrome & Edge templates validated (`1.2554 ms`). |
| `AC-10` Error Handling | **`PASS`** | `401`, `404`, `BROKER_UNAVAILABLE`, `BROKER_TIMEOUT`, `INVALID_BROKER_RESPONSE`, `RESPONSE_TOO_LARGE` tested. |
| `AC-11` Automated Tests | **`PASS`** | `node --test test\host.test.js`: `11/11 PASS` (exit `0`). |
| `AC-12` Security Boundary | **`PASS`** | Arbitrary URL, path, header, and command inputs rejected. |
| `AC-13` No Machine Registration | **`PASS`** | Both Chrome & Edge `HKCU` `NativeMessagingHosts` keys verified `False`. |
| `AC-14` Documentation | **`PASS`** | `implementation/extension-host/README.md` created. |

---

## 6. Known Limitations & Git Handoff

- **Limitations:** Credential provider reads from process env (`BROKER_PET_TOKEN`) and is not an OS security boundary against same-user local processes; real Chrome/Edge registration (`GOV-P2-2.3`) and Extension UI (`GOV-P2-2.2`) are not implemented or tested at runtime.
- **Git Handoff:** Single consolidated commit on `main`, pushed to `origin/main` with `HEAD == origin/main` and clean working tree verified in the handoff response.
