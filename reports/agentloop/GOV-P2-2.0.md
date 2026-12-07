# GOV-P2-2.0 — Browser Extension ↔ Broker Transport Architecture Audit

## 1. Executive Summary & Recommendation

- **Task Profile:** `C — Architecture / Security Audit` (read-only audit and design decision preparation; zero source, test, registry, or configuration modifications).
- **Baseline Commit:** `cc5935dac17d670d3e301a16100a1a81dd1b4d2b` (`HEAD == origin/main`, clean working tree).
- **Recommendation (`[PROPOSED]`):** Adopt **Option 2 — Chrome/Chromium Native Messaging Host → Governance Broker (`127.0.0.1:5761`)**.
  - Keeps all Broker Bearer tokens completely out of browser JavaScript and `chrome.storage`.
  - Preserves `broker.js:197` strict zero-`Origin` rejection (`403 Forbidden host or origin.`) unchanged — adding zero CORS, CSRF, or Cross-Site WebSocket Hijacking (CSWSH) surface to Broker.
  - Enforces extension identity at the browser OS boundary via Native Messaging `allowed_origins` (`chrome-extension://<pinned-id>/`), preventing `chatgpt.com` page scripts or arbitrary extensions from connecting.
  - Defaults to **read-only** operation (`BROKER_PET_TOKEN` / `pet` role), with any future mutating `owner` action gated on explicit Owner authorization, dedicated Broker audit events, and separate design approval.

---

## 2. Current-State Inventory & Relevant References (`[VERIFIED]`)

| Component / Artifact | Baseline Blob SHA / Path | Verified Current State |
| --- | --- | --- |
| Browser Extension | *(absent in `git ls-files`)* | **`NOT IMPLEMENTED`** — zero manifest, service worker, content script, native host, or tests in repository. |
| `implementation/broker/src/broker.js` | `836e3e6679d527ca124a71d30df6aef597d5c528` | **`IMPLEMENTED`** — `127.0.0.1:5761`; `isAllowedHost` (`127.0.0.1:<port>` / `localhost:<port>`, `lines 179-182`); `authenticateRole` via `timingSafeEqual` (`owner`, `worker`, `pet`, `lines 185-194`); unconditional `403` when `req.headers?.origin !== undefined` (`lines 197-200`); `ROLE_TO_CONSUMER_ID` cursor isolation (`lines 342-358`); no CORS/WebSocket support. |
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
| **Auth & Credential Storage** | Bearer token stored in browser JS / `chrome.storage` (**violates** no-token-in-browser-JS principle). | Bearer token stored in local OS process env/config outside browser JS (matches Owner Console BFF & `broker-mcp.js`). | Bearer token in browser JS + passed via subprotocol/query/frame (**violates** no-token-in-browser-JS principle). |
| **Origin & Browser Boundary** | Chromium MV3 `fetch()` sends `Origin: chrome-extension://<id>`; rejected `403` by `broker.js:197` unless CORS + allow-list added. | Chromium enforces `allowed_origins` (`chrome-extension://<pinned-id>/`) before launching Host; `broker.js:197` zero-`Origin` guard remains **unchanged**. | Browser `WebSocket` always sends `Origin` without CORS preflight; rejected `403` by `broker.js:197` unless weakened + custom Origin check added. |
| **CSRF & Local Access Risks** | High if `Origin` check is weakened; unpacked extension IDs drift unless `key` is pinned in `manifest.json`. | Minimal browser risk: web pages (`chatgpt.com`) and content scripts cannot call `connectNative`; Broker HTTP retains strict zero-`Origin` rejection. | High CSWSH risk if RFC 6455 / `Origin` check has any flaw; query-string tokens risk log leakage. |
| **Local Install & Config (Windows)** | Load extension; modify `broker.js` CORS/`Origin` logic. | Load extension (pinned `key`); register `HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>` (user-scoped, no Admin) + manifest JSON + Node wrapper. | Load extension; implement custom RFC 6455 WebSocket server in `broker.js`. |
| **Failure / Reconnect / Lifecycle** | Stateless HTTP; MV3 service worker suspends after ~30s idle. | Chrome spawns/stops Host on `connectNative`/`sendNativeMessage`; explicit `onDisconnect` + `chrome.runtime.lastError` handling. | MV3 service worker idle termination breaks long-lived sockets without keepalive/reconnect + `sinceSeq` resync. |
| **Auditability & Evidence** | Broker HTTP logs + events, but browser-side token provenance weaker. | Full host-side redacted request/response logging + Broker RBAC + Event Foundation audit trail. | Requires custom WebSocket frame logging + Broker event correlation. |
| **Dev & Maintenance Complexity** | Low protocol code, **high** security/CORS maintenance risk. | **Medium** (simple `uint32LE` stdio framing + `HKCU` registration script), zero `broker.js` changes, zero external npm deps. | **High** (custom RFC 6455 parser/masking/ping-pong in zero-dep Node.js + MV3 reconnect logic). |
| **Console & Runner Compatibility** | Diverges from BFF/MCP local-process credential pattern. | **Fully consistent** with Owner Console (`broker-client.js`) and `broker-mcp.js` architecture. | Diverges from REST-only Broker and introduces stateful socket complexity. |

---

## 4. Security Threat Analysis (`[VERIFIED]` Constraints / `[PROPOSED]` Mitigations)

1. **Untrusted Web Page / Content Script Compromise (`chatgpt.com`):**
   - *Threat:* A malicious prompt injection or page script attempts to steal Broker tokens or submit forged tasks.
   - *Mitigation (Option 2):* Content scripts have **no** access to `chrome.runtime.connectNative` and **no** Broker tokens exist in browser JS or `chrome.storage`. Only explicitly structured UI messages from the Extension's own trusted popup/sidepanel or validated user actions in the background service worker can invoke the Native Messaging Host.
2. **Cross-Origin Request Forgery (CSRF / CSWSH) Against `127.0.0.1:5761`:**
   - *Threat:* Any random tab in Chrome tries to hit `http://127.0.0.1:5761` or `ws://127.0.0.1:5761`.
   - *Mitigation (Option 2):* `broker.js:197` continues to reject **all** requests carrying an `Origin` header (`403`). No CORS headers or WebSocket endpoints are exposed.
3. **Unauthorized Extension Spoofing:**
   - *Threat:* Another installed browser extension attempts to connect to the Native Messaging Host.
   - *Mitigation (Option 2):* Extension `manifest.json` pins a deterministic public `key` (fixed `extensionId`), and the Native Messaging Host manifest specifies `allowed_origins: ["chrome-extension://<pinned-id>/"]` exclusively.
4. **Privilege Escalation via Browser Channel:**
   - *Threat:* Extension bug or compromised extension page triggers destructive `owner` mutations.
   - *Mitigation (Option 2):* Default `P2` integration uses **`BROKER_PET_TOKEN` (`pet` role)** — strictly read-only on tasks/events (`GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`) and isolated to `pet` cursor (`POST /consumers/pet/ack`, `POST /consumers/pet/resync`). Any future mutating `owner` action requires separate Owner authorization, explicit UI confirmation, and Broker audit events.
5. **Token Leakage in Logs / Reports:**
   - *Mitigation:* Native Messaging Host passes `Authorization: Bearer ...` only over loopback HTTP to `127.0.0.1:5761` and never returns tokens to browser JS or writes tokens to disk/logs (matching `broker.js` and `owner-console/src/sanitize.js`).

---

## 5. Recommended Architecture & Communication Sequence (`[PROPOSED]`)

**Selected Architecture:** **Option 2 — Chrome/Chromium Native Messaging Host → Governance Broker (`127.0.0.1:5761`)**.

```text
┌─────────────────────────┐     chrome.runtime.sendNativeMessage / connectNative
│  Chromium Extension     │ ──────────────────────────────────────────────────────► ┌──────────────────────────┐
│  (Pinned extensionId;   │   stdin/stdout (uint32LE length + UTF-8 JSON)           │  Native Messaging Host   │
│   NO Broker tokens in   │ ◄────────────────────────────────────────────────────── │  (Local Node.js process; │
│   browser JS/storage)   │   Browser enforces allowed_origins before launch        │   holds BROKER_PET_TOKEN)│
└─────────────────────────┘                                                         └────────────┬─────────────┘
                                                                                                 │ http.request (127.0.0.1:5761)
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

1. Extension UI / background service worker sends a structured read-only command (e.g., `{ id, op: "health" | "tasks.list" | "tasks.get" | "events.list" }`) via `chrome.runtime.sendNativeMessage` (or `connectNative`).
2. Chromium verifies `chrome-extension://<pinned-id>/` against `allowed_origins` in the registered Native Messaging Host manifest and spawns the local Node.js host (`node.exe` wrapper).
3. The Node.js host validates the request against an explicit operation allowlist, attaches `Authorization: Bearer <BROKER_PET_TOKEN>` (read from local env/protected host config, never from browser messages), and sends a loopback HTTP `GET` (no `Origin` header) to `127.0.0.1:5761`.
4. Broker validates `Host` (`127.0.0.1:5761`), absence of `Origin`, and Bearer token (`timingSafeEqual`), and returns JSON (`200`).
5. Native Messaging Host sanitizes/forwards `{ ok: true, data }` (redacting any sensitive patterns) back to the Extension over `stdout`.

---

## 6. Authentication and Authorization Design (`[PROPOSED]`)

- **Default Phase (`P2` Read-Only):** Native Messaging Host authenticates to Broker using **`BROKER_PET_TOKEN`** (`pet` role).
  - **Allowed Broker Endpoints (`[VERIFIED]` in `broker.js`):** `GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`, `POST /consumers/pet/ack`, `POST /consumers/pet/resync`.
  - **Enforced Broker Blocks (`403`):** All task mutations (`POST /tasks`, `approve`, `abort`, `cancel`, `ack-failure`, `fail`, `result`, `heartbeat`, `pause`, `subscriptions`) are rejected `403` for `pet` (`EF-1` `[VERIFIED]`).
- **Future Mutating Phase (Deferred, Requires Separate Owner Authorization):**
  - Would require explicit Owner decision on whether Extension may submit `AWAITING_APPROVAL` tasks (`POST /tasks` with `idempotencyKey` and `owner` or a dedicated `submitter` role so Extension still cannot self-approve tasks) plus Broker audit event recording (`task.created`).
  - Browser JS still never holds raw Broker tokens.

---

## 7. Implementation Breakdown for Subsequent Tasks (`[PROPOSED]`)

*(Execution of any task below requires a separate Architect Execution Contract and explicit Owner authorization.)*

1. **`GOV-P2-2.1` — Native Messaging Host & Unit Tests (Local, No Registry Mutation):**
   - Implement `implementation/extension-host/` (zero-dependency Node.js Native Messaging framing `uint32LE` + JSON, strict op allowlist, `BROKER_PET_TOKEN` loopback `GET` client, response sanitizer, and deterministic stdio unit tests against `startBroker()`).
2. **`GOV-P2-2.2` — Minimal Read-Only MV3 Extension Skeleton & Manifest:**
   - Implement `implementation/extension/` (`manifest.json` with pinned `key`, `nativeMessaging` permission only, minimal popup/background querying `health` and `tasks` via `sendNativeMessage`, zero `chatgpt.com` DOM injection or token storage).
3. **`GOV-P2-2.3` — Owner-Authorized Local `HKCU` Registration & End-to-End Read-Only Verification:**
   - With explicit Owner authorization, register `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` pointing to an isolated test Broker, verify `GET /health` and `GET /tasks` end-to-end from Chromium Extension, verify negative cases (disallowed extension origin blocked, `pet` mutation `403`, stopped Broker error), and restore registry/config afterward.

---

## 8. Open Questions Requiring Owner Decisions

1. **Confirm Transport Choice (`Option 2` Native Messaging):** Approve Option 2 (Native Messaging Host) over Option 1 (modifying `broker.js` for `chrome-extension://` CORS) and Option 3 (WebSocket).
2. **Target Browser(s) for `HKCU` Registration:** Confirm Google Chrome, Microsoft Edge, or both for future `GOV-P2-2.3` registration.
3. **Future Task-Submission Role Scope:** Decide before any mutating Extension phase whether the Extension should remain strictly read-only (`pet` role) or later receive a restricted `submitter` role (able to `POST /tasks` into `AWAITING_APPROVAL` without `approve`/`abort` authority).
4. **External `EXT-01`–`EXT-04` Scope:** Confirm whether OpenAI Work-chat / tunnel verification (`EXT-01`–`EXT-04`) remains deferred outside `P2` local loopback integration.

---

## 9. Acceptance Criteria (`AC-01`–`AC-10`) & Evidence Classification

- **Classification Summary:** Sections `2` and `4` (existing code/constraints) are **`[VERIFIED]`** against `broker.js`, `broker-mcp.js`, `broker-client.js`, `SECURITY.md`, `ARCHITECTURE.md`, and `GOV-P2-1.0.md`. Sections `3`, `5`, `6`, `7` (candidate transport designs and future tasks) are **`[PROPOSED]`**; no transport is claimed verified at runtime.
- `AC-01`–`AC-08`: Verified in Sections `2`–`8`.
- `AC-09`: Zero implementation, test, registry, firewall, ACL, MCP, or Broker source changes made.
- `AC-10`: `git diff --check` passes (`exit 0`), committed and pushed to `origin/main` with `HEAD == origin/main` and clean working tree.
