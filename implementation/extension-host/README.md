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

## 3. Persistent PET Credential Provisioning (`src/dpapi.js`, `src/credential-provider.js`, `bin/manage-pet-credential.js`)

- **Production Default (`createDpapiCredentialProvider`):** `host.js` defaults to Windows DPAPI (`DataProtectionScope.CurrentUser`) with application entropy (`Governance.Broker.PetToken.v1`), reading `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` asynchronously and failing closed (`CREDENTIAL_NOT_PROVISIONED` or `CREDENTIAL_CORRUPT`) before issuing any Broker HTTP request.
- **Rotation & Retry:** The Host caches the decrypted token in memory for the stdio session; on Broker HTTP `401`, `broker-client.js` invalidates and reloads the DPAPI credential at most once before retrying once.
- **Test Injection Only:** `createEnvCredentialProvider` and `createStaticTestCredentialProvider` remain available strictly through explicit dependency injection in tests (no production env fallback flag exists).
- **Lifecycle CLI (`bin/manage-pet-credential.js`):**
  - `node bin\manage-pet-credential.js provision` — generates a 32-byte CSPRNG PET token, encrypts via DPAPI `CurrentUser`, writes atomically, and enforces/verifies restrictive NTFS ACLs (`CurrentUser` + `NT AUTHORITY\SYSTEM` only). Fails if already provisioned.
  - `node bin\manage-pet-credential.js rotate` — atomically replaces the encrypted PET credential with a new key ID and token.
  - `node bin\manage-pet-credential.js revoke` — deletes the local encrypted PET credential file only (`serverSideRevocationRequired: true`). Deleting the local file does **not** revoke an already-running Broker's in-memory PET token or an already-running Host's cached token.
  - **Safe Operational Revocation Sequence:**
    1. Stop the Broker process holding the active PET token.
    2. Run `node bin\manage-pet-credential.js revoke` to delete the local DPAPI file.
    3. Restart the Broker without a PET credential (or provision a replacement credential and start the Broker with the replacement).
    4. Old tokens now receive `401 Unauthorized` from the restarted Broker, and new Host sessions without a provisioned file fail closed with `CREDENTIAL_NOT_PROVISIONED`.
  - `node bin\manage-pet-credential.js status` — reports provisioning status and `keyId` without decrypting or printing secrets.
- **Broker Startup (`implementation/broker/bin/start-broker-with-pet.js`):** Loads the DPAPI PET credential directly into the Broker process (`BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` continue to come from the Broker's own environment) so Edge and the Native Messaging Host never inherit `BROKER_PET_TOKEN`.
- **Trust Boundary:** DPAPI `CurrentUser` + restrictive NTFS ACLs prevent plaintext credential files, Registry leakage, and cross-user reads, but do **not** isolate against malicious processes running under the same Windows user account.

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
