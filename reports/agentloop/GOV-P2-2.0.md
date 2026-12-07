# GOV-P2-2.0 — Browser Extension ↔ Broker Transport Architecture Audit

## 1. Executive Summary & Recommendation

- **Task Profile:** `C — Architecture / Security Audit` (read-only audit and design decision preparation; zero source, test, registry, or configuration modifications).
- **Baseline Commit:** `cc5935dac17d670d3e301a16100a1a81dd1b4d2b` (`HEAD == origin/main`, clean working tree).
- **Recommendation (`[PROPOSED]`):** Adopt **Option 2 — Chrome/Chromium Native Messaging Host → Governance Broker (`127.0.0.1:5761`)**.
  - Keeps Broker Bearer tokens out of browser JavaScript and `chrome.storage` (reducing browser-context token exposure while remaining subject to local same-user Windows process boundaries).
  - Preserves `broker.js:197` strict zero-`Origin` rejection (`403 Forbidden host or origin.`) unchanged, avoiding adding CORS or WebSocket endpoints to Broker (while still requiring confused-deputy protections inside the extension).
  - Enforces a **browser-enforced extension-origin authorization boundary** via Native Messaging `allowed_origins` (`chrome-extension://<pinned-id>/`), preventing ordinary web pages (`chatgpt.com`) and unauthorized extensions from launching the host.
  - Defaults to **read-only task access** (`BROKER_PET_TOKEN` / `pet` role, which can read health/tasks/events and mutate only its own `pet` consumer cursor via `POST /consumers/pet/ack|resync`), with any future task-mutating action gated on explicit Owner authorization, dedicated Broker audit events, and separate design approval.
- **Runtime Status (`[NOT VERIFIED]`):** The Browser Extension and Native Messaging Host are **not implemented** and **not verified at runtime**.

---

## 2. Current-State Inventory & Relevant References (`[VERIFIED]`)

| Component / Artifact | Baseline Blob SHA / Path | Verified Current State |
| --- | --- | --- |
| Browser Extension | *(absent in `git ls-files`)* | **`NOT IMPLEMENTED`** — zero manifest, service worker, content script, native host, or tests in repository. |
| `implementation/broker/src/broker.js` | `836e3e6679d527ca124a71d30df6aef597d5c528` | **`IMPLEMENTED`** — `127.0.0.1:5761`; `isAllowedHost` (`127.0.0.1:<port>` / `localhost:<port>`, `lines 179-182`); `authenticateRole` via `timingSafeEqual` (`owner`, `worker`, `pet`, `lines 185-194`); unconditional `403` when `req.headers?.origin !== undefined` (`lines 197-200`); `ROLE_TO_CONSUMER_ID` cursor isolation (`lines 70, 356-358`); `pet` allowed on `GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`, `POST /consumers/pet/ack`, `POST /consumers/pet/resync`; no CORS/WebSocket support. |
| `implementation/broker/src/broker-mcp.js` | `e4f2cc79014bb1746dda64dc9571beb73d28f206` | **`IMPLEMENTED`** — `stdio` JSON-RPC 2.0 adapter holding `BROKER_API_TOKEN` in process env, calling `127.0.0.1` without `Origin` header (`lines 118-142`). |
| `implementation/owner-console/src/broker-client.js` | `ba9ac65ff0979fb3069781c5af312e8a2e2892d4` | **`IMPLEMENTED`** — server-side `GET`-only BFF client holding `BROKER_OWNER_TOKEN` in process env, omitting `Origin` header (`lines 1-32`). |
| `docs/SECURITY.md` | `1905bb0e29122f7a210350164c6604cd9cc18412` | **`IMPLEMENTED`** — loopback-only trust boundaries, zero browser-exposed `BROKER_OWNER_TOKEN`, `sanitize.js` redaction. |
| `docs/ARCHITECTURE.md` | `e0a5f7c4382d3ab1236221fceea3cd02dc072922` | **`APPROVED` Topology** — Extension is a browser-side bridge to Broker only; cannot directly control Antigravity. |
| `reports/agentloop/GOV-P2-1.0.md` | `30b1c74b66c90eb87b4feb77279f4ede72f6e9f0` | **`VERIFIED` Audit** — identified `broker.js:197` `Origin` block and `EXT-01`–`EXT-04` (`NOT VERIFIED`). |

---

## 3. Three-Option Transport Comparison Matrix (`[PROPOSED]` Evaluation)

| Dimension | Option 1: Direct Extension HTTP → Broker | Option 2: Native Messaging Host → Broker (**Recommended**) | Option 3: Extension WebSocket → Broker |
| --- | --- | --- | --- |
| **Direction & Protocol** | Browser JS `fetch()` (`HTTP/1.1` over `127.0.0.1:5761`). | Extension ↔ `stdin`/`stdout` length-prefixed JSON (`uint32LE` + UTF-8) ↔ Node.js Host ↔ `http.request` (`127.0.0.1:5761`, no `Origin`). | Browser JS `WebSocket` (`ws://127.0.0.1:5761`) over HTTP Upgrade + RFC 6455 frames. |
| **Auth & Credential Storage** | Requires a browser-accessible token (e.g., scoped capability token or Bearer token in extension SW/storage). Can be hardened with short-lived/scoped tokens, but places credential material inside browser JS context. | Token held by local Node.js host outside browser JS/storage (consistent with Owner Console BFF & `broker-mcp.js`), though still subject to local same-user Windows access controls (DPAPI / ACLs). | Requires browser-accessible token/session secret in extension SW; must avoid query-string token leakage and bind auth to Upgrade/first frame. |
| **Origin & Browser Boundary** | Chromium MV3 `fetch()` sends `Origin: chrome-extension://<id>`; rejected `403` by `broker.js:197` unless CORS + pinned `Origin` allow-list is added. | Browser-enforced extension-origin authorization boundary (`allowed_origins: ["chrome-extension://<pinned-id>/"]`) checked before launching Host; `broker.js:197` zero-`Origin` guard remains **unchanged**. | Browser `WebSocket` sends `Origin` without CORS preflight; rejected `403` by `broker.js:197` unless `broker.js` adds strict `Origin` validation + custom Upgrade auth. |
| **CSRF / CSWSH & Confused Deputy** | Safe against ordinary web CSRF **if** `broker.js` strictly allow-lists only the pinned `chrome-extension://<id>` `Origin` + Bearer auth; still requires extension confused-deputy validation against page/content-script messages. | Ordinary web pages cannot directly invoke Native Messaging; Broker HTTP keeps zero-`Origin` rejection. **Residual risk:** confused deputy via extension messaging or compromised authorized extension. | Can be hardened against CSWSH with strict `Origin` + per-session token verification, but any `Origin` validation flaw exposes `127.0.0.1:5761`; still requires confused-deputy validation. |
| **Local Install & Config (Windows)** | Load extension (pinned `key`); modify `broker.js` CORS/`Origin` logic. | Load extension (pinned `key`); register `HKCU` `NativeMessagingHosts` key (browser target Chrome/Edge TBD by Owner) + manifest JSON + Node wrapper. | Load extension (pinned `key`); implement RFC 6455 WebSocket server in `broker.js`. |
| **Failure / Reconnect / Lifecycle** | Stateless HTTP; MV3 service worker suspends after ~30s idle. | Process-spawn overhead on `sendNativeMessage`, or persistent `Port` (`connectNative`) lifecycle + `onDisconnect`/`lastError` handling. | MV3 service worker idle termination breaks sockets unless kept active or reconnected with `sinceSeq` resync. |
| **Auditability & Evidence** | Broker HTTP logs + events. | Host-side redacted request/response logging + Broker RBAC + Event Foundation audit trail. | Custom WebSocket frame logging + Broker event correlation. |
| **Dev & Maintenance Complexity** | Low protocol code, moderate Broker `Origin`/CORS maintenance. | **Medium** (`uint32LE` stdio framing, manifest + `HKCU` registration, target-browser support), zero `broker.js` changes, zero external npm deps. | **High** (RFC 6455 parser/masking/ping-pong in zero-dep Node.js + MV3 reconnect logic). |
| **Console & Runner Compatibility** | Diverges from BFF/MCP local-process credential pattern. | **Consistent** with Owner Console (`broker-client.js`) and `broker-mcp.js` local-adapter pattern. | Diverges from REST-only Broker and adds stateful socket complexity. |

*Comparison Note:* Option 1 (pinned `chrome-extension://<id>` `Origin` + scoped token) and Option 3 (strict `Origin` + authenticated Upgrade) are **not** inherently insecure in every possible implementation; Option 2 is recommended because it avoids modifying `broker.js:197`, keeps tokens out of browser JS, and aligns with existing local Node.js adapters (`broker-client.js`, `broker-mcp.js`), at the cost of Native Messaging manifest/`HKCU` registration and stdio framing.

---

## 4. Security Threat Analysis (`[VERIFIED]` Constraints / `[PROPOSED]` Mitigations)

### 4.1 Native Messaging Trust Boundary (`allowed_origins`)
- **What it is:** A **browser-enforced extension-origin authorization boundary** (not an OS security boundary). Chromium checks that the calling extension's ID matches `allowed_origins` (`["chrome-extension://<pinned-id>/"]`) before launching the Native Messaging Host.
- **What it protects against:** Ordinary web pages (`chatgpt.com`), content scripts calling directly, and other installed extensions with different IDs.
- **What it does NOT protect against:**
  1. **Compromised or malicious extension with the authorized ID:** If the extension itself is compromised (e.g., malicious dependency, XSS in an extension page, or tampered unpacked extension sharing the pinned `key`), it passes `allowed_origins` and can invoke any host operation.
  2. **Malicious local processes under the same Windows user:** Any process running as the same Windows user can read/modify `HKCU` registry keys, user-writable manifest/host scripts, or directly invoke the Node.js host or loopback Broker if it obtains local credentials.

### 4.2 CSRF and Confused-Deputy Threat
- **Why ordinary web pages cannot directly invoke the Host:** Web pages (`https://chatgpt.com`) and content scripts have no access to `chrome.runtime.connectNative` / `sendNativeMessage`, and `broker.js:197` continues to reject HTTP requests with an `Origin` header (`403`).
- **Confused-Deputy Risk:** A malicious web page or compromised content script can send crafted `window.postMessage` or `chrome.runtime.sendMessage` payloads to the extension's background service worker, attempting to trick the extension into calling the Native Messaging Host. This is **not** zero-CSRF/zero-surface risk.
- **Required Mitigations (`[PROPOSED]`):**
  1. **Strict Component Separation:** Content scripts (untrusted page bridge) must never have direct Native Messaging access or pass raw HTTP/URL/command parameters. Extension UI (popup/sidepanel) and background service worker must treat all content-script inputs as untrusted.
  2. **Strict Schema & Allowlist Validation (in both Background SW and Native Host):** Enforce strict JSON schema validation, an explicit operation allowlist (`health`, `tasks.list`, `tasks.get`, `events.list`, bounded `pet` cursor ack/resync), strict payload size caps, and explicit rejection of arbitrary URLs, file paths, HTTP headers, or shell commands.

### 4.3 Credential Storage and Lifecycle (`[PROPOSED]`)
- **Reality Check:** Environment variables and plaintext local config files do **not** automatically provide secure credential storage on Windows — same-user local processes can inspect process environment blocks or read user-owned files, and child processes inherit environment variables.
- **Windows Storage Options (with Limitations):**
  - **Windows DPAPI (`CurrentUser` scope) + Restrictive NTFS File ACLs:** Encrypting the token at rest with DPAPI and restricting config/host file ACLs to the owning user reduces casual plaintext exposure on disk, **but neither is an absolute security boundary** against malware or arbitrary code running under the same Windows user account.
- **Lifecycle Requirements:**
  - **Provisioning & Rotation:** Provision `BROKER_PET_TOKEN` out-of-band (never hardcoded in repo or passed from browser JS); support rotation by updating the local host secret and restarting Broker + host process.
  - **Revocation:** Rotating/restarting Broker with a new `BROKER_PET_TOKEN` immediately invalidates the old token (`401`).
  - **Logging & Process Exposure:** Never log `Authorization` headers or token strings; sanitize host responses/errors (`sanitize.js` pattern); pass tokens only in memory over loopback HTTP to `127.0.0.1:5761`.

### 4.4 Actual `pet` Role Permissions (`[VERIFIED]` in `broker.js`)
- **Read-only task access (NOT pure read-only across all Broker state):**
  - **Allowed Reads (`broker.js:219, 240, 246, 269`):** `GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`.
  - **Allowed State Mutation (`broker.js:70, 356-358`):** `POST /consumers/pet/ack` and `POST /consumers/pet/resync` (strictly role-bound to consumer `'pet'` via `ROLE_TO_CONSUMER_ID`; mutates `consumers.json` cursor state for `pet` only).
  - **Blocked (`403`):** All task lifecycle mutations (`POST /tasks`, `approve`, `abort`, `cancel`, `ack-failure`, `fail`, `result`, `heartbeat`, `pause`, `subscriptions`) and `owner`/`worker` privileges.

---

## 5. Recommended Architecture & Communication Sequence (`[PROPOSED]`)

**Selected Architecture:** **Option 2 — Chrome/Chromium Native Messaging Host → Governance Broker (`127.0.0.1:5761`)**.

```text
┌─────────────────────────┐     chrome.runtime.sendNativeMessage / connectNative
│  Chromium Extension     │ ──────────────────────────────────────────────────────► ┌──────────────────────────┐
│  (Pinned extensionId;   │   stdin/stdout (uint32LE length + UTF-8 JSON)           │  Native Messaging Host   │
│   untrusted content     │ ◄────────────────────────────────────────────────────── │  (Local Node.js process; │
│   scripts isolated;     │   Browser-enforced extension-origin auth (allowed_origins)│   holds BROKER_PET_TOKEN)│
│   NO Broker tokens)     │                                                         └────────────┬─────────────┘
└─────────────────────────┘                                                                      │ http.request (127.0.0.1:5761)
                                                                                                 │ Host: 127.0.0.1:5761
                                                                                                 │ Authorization: Bearer <token>
                                                                                                 │ (NO Origin header)
                                                                                                 ▼
                                                                                    ┌──────────────────────────┐
                                                                                    │   Governance Broker      │
                                                                                    │   (127.0.0.1:5761)       │
                                                                                    │   broker.js:197 unchanged│
                                                                                    └──────────────────────────┘
```

1. Extension UI / background service worker sends a schema-validated, allowlisted read-only command (e.g., `{ id, op: "health" | "tasks.list" | "tasks.get" | "events.list" }`) via `chrome.runtime.sendNativeMessage` (or `connectNative`).
2. Chromium checks `chrome-extension://<pinned-id>/` against `allowed_origins` in the registered Native Messaging Host manifest and spawns the local Node.js host (`node.exe` wrapper).
3. The Node.js host validates the message schema, operation allowlist, and payload size (rejecting arbitrary URLs, paths, headers, or commands), attaches `Authorization: Bearer <BROKER_PET_TOKEN>` from local credential storage, and sends a loopback HTTP `GET` (no `Origin` header) to `127.0.0.1:5761`.
4. Broker validates `Host` (`127.0.0.1:5761`), absence of `Origin`, and Bearer token (`timingSafeEqual`), and returns JSON (`200`).
5. Native Messaging Host sanitizes/forwards `{ ok: true, data }` (redacting sensitive patterns) back to the Extension over `stdout`.

---

## 6. Authentication, Authorization & Residual Trade-Offs (`[PROPOSED]`)

- **Default Phase (`P2` Read-Only Task Access):** Native Messaging Host uses **`BROKER_PET_TOKEN`** (`pet` role). Browser JS never holds Broker tokens.
- **Future Mutating Phase (Deferred, Requires Separate Owner Authorization):** Any future task submission/approval from Extension requires explicit Owner authorization, dedicated Broker audit events, UI confirmation, and a separate least-privilege role design (e.g., `submitter` unable to self-approve).
- **Residual Risks & Operational Trade-Offs of Native Messaging:**
  - Process-spawn latency on one-shot `sendNativeMessage` vs. port-lifecycle management on `connectNative`.
  - Requires `HKCU` Windows Registry entry + host manifest maintenance per target browser (Chrome vs. Edge support remains an unresolved Owner decision).
  - Vulnerable to same-user local process compromise and compromised-authorized-extension threats (Section 4).

---

## 7. Implementation Breakdown for Subsequent Tasks (`[PROPOSED]`)

*(Execution of any task below requires a separate Architect Execution Contract and explicit Owner authorization.)*

1. **`GOV-P2-2.1` — Native Messaging Host & Unit Tests (Local, No Registry Mutation):** Implement `implementation/extension-host/` (zero-dependency Node.js `uint32LE` stdio framing, strict schema/op allowlist, payload caps, `BROKER_PET_TOKEN` loopback `GET` client, sanitizer, and unit tests against `startBroker()`).
2. **`GOV-P2-2.2` — Minimal Read-Only MV3 Extension Skeleton & Manifest:** Implement `implementation/extension/` (pinned `key`, `nativeMessaging` permission only, isolated popup/SW querying `health` and `tasks`, zero token storage).
3. **`GOV-P2-2.3` — Owner-Authorized Local `HKCU` Registration & End-to-End Read-Only Verification:** Register `HKCU` Native Messaging key for Owner-selected browser(s) against an isolated test Broker, verify positive and negative cases, and restore registry afterward.

---

## 8. Open Questions Requiring Owner Decisions

1. **Confirm Transport Choice (`Option 2` Native Messaging):** Approve Option 2 over Option 1 (`broker.js` CORS/`Origin` allow-list) and Option 3 (WebSocket).
2. **Target Browser(s) for `HKCU` Registration:** Select Google Chrome, Microsoft Edge, or both (unresolved until Owner decides).
3. **Credential Storage Mechanism on Windows:** Confirm whether DPAPI (`CurrentUser`) + restrictive NTFS ACLs is required for `GOV-P2-2.1` vs. ephemeral/test-env injection during `P2`.
4. **Future Task-Submission Role Scope:** Confirm whether Extension remains read-only on tasks (`pet`) or later receives a restricted `submitter` role.
5. **External `EXT-01`–`EXT-04` Scope:** Confirm `EXT-01`–`EXT-04` remain deferred outside `P2` loopback integration.

---

## 9. Acceptance Criteria (`AC-01`–`AC-10`) & Evidence Classification

- **Classification Summary:** Sections `2` and `4.4` are **`[VERIFIED]`** against `broker.js`, `broker-mcp.js`, `broker-client.js`, `SECURITY.md`, `ARCHITECTURE.md`, and `GOV-P2-1.0.md`. Candidate transport designs, mitigations, and future tasks (Sections `3`, `4.1`–`4.3`, `5`, `6`, `7`) are **`[PROPOSED]`**; runtime Extension ↔ Broker integration remains **`[NOT VERIFIED]`**.
- `AC-01`–`AC-08`: Verified in Sections `2`–`8`.
- `AC-09`: Zero implementation, test, registry, firewall, ACL, MCP, or Broker source changes made.
- `AC-10`: `git diff --check` passes (`exit 0`), committed and pushed to `origin/main` with `HEAD == origin/main` and clean working tree.
