# Governance Extension Native Messaging Host (`implementation/extension-host/`)

Constrained local stdio bridge between a future Chromium Browser Extension (Google Chrome / Microsoft Edge) and the central **Governance Broker** (`127.0.0.1:5761`).

> [!IMPORTANT]
> This module is the transport foundation only (`GOV-P2-2.1`). It does **not** register anything in the Windows Registry, install any browser extension, or authorize `GOV-P2-2.2` / `GOV-P2-2.3`.

---

## 1. Architecture & Security Boundary

- **Topology:** `Browser Extension -> Native Messaging Host (stdio) -> Governance Broker (127.0.0.1:5761)`
- **Broker Centrality:** Broker remains the sole orchestration and RBAC authority. The Host forwards only allowlisted read-only `GET` requests without an `Origin` header (`broker.js:197` remains unchanged).
- **Allowlisted Operations (`pet` role):**
  - `health` -> `GET /health`
  - `tasks.list` -> `GET /tasks`
  - `tasks.get` (`{ taskId }`, `^[A-Za-z0-9_-]{1,64}$`) -> `GET /tasks/:id`
  - `events.list` (`{ sinceSeq?, limit? }`) -> `GET /events`
- **Explicitly Blocked:** `POST /consumers/pet/ack`, `POST /consumers/pet/resync`, all task mutations (`POST /tasks`, `approve`, `abort`, `cancel`, `fail`, `result`, `heartbeat`, `pause`, `subscriptions`), and any arbitrary `url`, `path`, `headers`, `command`, `shell`, or `executable` input.
- **Trust Boundary Qualification:** `allowed_origins` in Native Messaging manifests is a **browser-enforced extension-origin authorization boundary**, not an OS security boundary. It does not protect against a compromised extension with the authorized ID or malicious local processes running under the same Windows user.

---

## 2. Native Messaging Framing Protocol

- **Framing (`src/framing.js`):** 4-byte unsigned little-endian integer (`UInt32LE`) length prefix followed by exact UTF-8 JSON object bytes.
- **Bounds:** Default `MAX_INBOUND_MESSAGE_BYTES = 65536` (`64 KB`, configurable via `GOVERNANCE_HOST_MAX_INBOUND_BYTES`, capped at Chromium's `1 MB` inbound limit) and `CHROMIUM_MAX_OUTBOUND_BYTES = 1048576` (`1 MB` serialized JSON payload excluding the 4-byte length prefix). `GOVERNANCE_HOST_MAX_OUTBOUND_BYTES` and `maxOutboundBytes` may reduce the outbound limit below `1 MB`, but are clamped at `1048576` bytes (`resolveMaxOutboundBytes`) and can never exceed the immutable `1 MB` Chromium protocol ceiling.
- **Stream Discipline:** Only framed JSON responses are written to `stdout`. All diagnostics and error logs go strictly to `stderr` with token/secret redaction.

---

## 3. Credential Provider Abstraction (`src/credential-provider.js`)

- `createEnvCredentialProvider({ envVar: 'BROKER_PET_TOKEN' })` reads ephemeral/test tokens from the controlled process environment.
- **Limitation:** Process environment variables and plaintext local files do **not** provide an absolute security boundary against same-user local processes on Windows. This abstraction allows a future task to plug in Windows DPAPI (`CurrentUser`) + restrictive NTFS ACLs without redesigning `host.js`.

---

## 4. Chrome & Edge Manifest Templates (`manifests/`)

Both templates reference the **same** Host launcher (`bin/governance-broker-host.cmd` -> `src/host.js`) and host name `com.governance.broker_bridge`:

| Browser | Template File | Future `HKCU` Registry Key (Deferred to `GOV-P2-2.3`) |
| --- | --- | --- |
| Google Chrome | `manifests/com.governance.broker_bridge.chrome.json` | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` |
| Microsoft Edge | `manifests/com.governance.broker_bridge.edge.json` | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` |

- Both templates use explicit placeholder Extension IDs (`REPLACE_WITH_PINNED_CHROME_EXTENSION_ID`, `REPLACE_WITH_PINNED_EDGE_EXTENSION_ID`) and relative `path` (`..\\bin\\governance-broker-host.cmd`).
- Before future `GOV-P2-2.3` registration, `path` must be resolved to an absolute path and `allowed_origins` populated with the pinned `chrome-extension://<id>/` origin.

---

## 5. Isolated Local Testing

```powershell
Set-Location C:\PROJECT\Governance\implementation\extension-host
node --test test\host.test.js
```

---

## 6. Prerequisites for `GOV-P2-2.2` / `GOV-P2-2.3`

1. Independent Architect `PASS` on `GOV-P2-2.1`.
2. Owner decision on target browser(s) (Chrome, Edge, or both) and pinned Extension ID(s).
3. Explicit Owner authorization for `GOV-P2-2.2` (Extension skeleton) and `GOV-P2-2.3` (temporary `HKCU` registration against an isolated test Broker).
