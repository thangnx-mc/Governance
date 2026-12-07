# Governance Browser Extension (Manifest V3, Read-Only)

Minimal shared Chromium Manifest V3 extension for **Google Chrome** and **Microsoft Edge** communicating exclusively with the Governance Native Messaging Host (`com.governance.broker_bridge`).

> [!IMPORTANT]
> This task (`GOV-P2-2.2`) implements and unit-tests the Extension with mocked Native Messaging APIs only. Native Messaging Host registration (`GOV-P2-2.3`) and live Chrome/Edge E2E execution are **not** included or authorized here.

---

## 1. Architecture & Permissions

- **Path:** `Browser Extension -> Native Messaging Host (com.governance.broker_bridge) -> Governance Broker (127.0.0.1)`
- **Permissions (`manifest.json`):** `["nativeMessaging"]` only.
  - Zero host permissions, zero `<all_urls>`, zero `content_scripts`, zero `storage`, zero `tabs`/`scripting`/`webRequest`/`debugger`/`downloads`.
  - CSP (`extension_pages`): `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'none';` — prevents direct HTTP/WebSocket connections from extension pages to Broker or external hosts.
- **Allowlisted Read-Only Operations (`src/protocol.js`):**
  - `health`, `tasks.list`, `tasks.get` (`taskId` matching `^[A-Za-z0-9_-]{1,64}$`), `events.list` (`sinceSeq?`, `limit?` `1..500`).
  - No mutating operations, no Broker tokens in browser JS/storage, and no webpage/content-script message bridge.
- **Trust Boundary Note:** Native Messaging `allowed_origins` is a browser-enforced extension-origin authorization boundary (not an OS security boundary). Extension IDs are not yet pinned in `manifest.json`.

---

## 2. Automated Testing

```powershell
Set-Location C:\PROJECT\Governance\implementation\browser-extension
node --test test\extension.test.js
```

---

## 3. Future Unpacked Loading Instructions (Deferred to `GOV-P2-2.3`)

*(Do not load or register without explicit `GOV-P2-2.3` authorization.)*

- **Google Chrome:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `implementation/browser-extension/`.
- **Microsoft Edge:** Open `edge://extensions`, enable **Developer mode**, click **Load unpacked**, and select `implementation/browser-extension/`.
- **Prerequisite for Live Host Calls:** Pin the Extension ID (`key` in `manifest.json`), populate the matching Chrome/Edge manifest template in `implementation/extension-host/manifests/`, and register the `HKCU` `NativeMessagingHosts\com.governance.broker_bridge` key under an authorized `GOV-P2-2.3` task.
