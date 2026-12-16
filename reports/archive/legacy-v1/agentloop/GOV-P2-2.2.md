# GOV-P2-2.2 — Minimal Chromium Browser Extension (Manifest V3)

## 1. Task Metadata & Frozen Baseline

- **Task ID:** `GOV-P2-2.2`
- **Phase:** `P2 — Component Integration`
- **Profile:** `C — HIGH-RISK / SECURITY / PROTOCOL`
- **Frozen Baseline Commit:** `f9eb196eb5b27a0136cefcca44038973a84e1ff8` (`HEAD == origin/main`, clean working tree)
- **Completion Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`** (Owner acceptance and `GOV-P2-2.3` browser registration/E2E remain separate).

| Frozen Reference | Baseline Blob SHA |
| --- | --- |
| `docs/ROADMAP.md` | `af6fe3f171c4a1d4a1fe4563f45de827859b81e2` |
| `docs/PROJECT_CONTEXT.md` | `6fb487c4783594fbded53fee59ac3f04cbea61b6` |
| `docs/GOVERNANCE_STANDARDS.md` | `e86ace96546f04faad357c5a8bc9bf6fb4225f6f` |
| `docs/ARCHITECTURE.md` | `e0a5f7c4382d3ab1236221fceea3cd02dc072922` |
| `implementation/extension-host/README.md` | `58c5f6f7269509f283dcd4c2f127761f9f0ef53c` |

---

## 2. Architecture & Data Flow (`[VERIFIED]` in Source & Mocked Tests)

- **Topology:** `Extension Popup (src/popup.js) -> MV3 Service Worker (src/background.js) -> chrome.runtime.connectNative("com.governance.broker_bridge") -> Native Messaging Host (GOV-P2-2.1) -> Governance Broker (127.0.0.1)`
- **No Direct Broker HTTP / No Antigravity Control:** Extension pages enforce `connect-src 'none'` in CSP and contain zero `fetch()`, `XMLHttpRequest`, or `WebSocket` calls.
- **No Content Scripts / No Webpage Bridge:** Zero `content_scripts` in `manifest.json`; `background.js` `handleRuntimeMessage` rejects any sender with `sender.tab` or foreign `sender.id`.

---

## 3. Changed-File Inventory

| File | Action | Purpose |
| --- | --- | --- |
| `implementation/browser-extension/manifest.json` | Created | MV3 manifest (`nativeMessaging` only, strict CSP `connect-src 'none'`, no fabricated `key`) |
| `implementation/browser-extension/src/protocol.js` | Created | Allowlisted request/response schemas, bounds, and token redaction |
| `implementation/browser-extension/src/background.js` | Created | MV3 service-worker `connectNative` lifecycle, truthful state machine, sender isolation |
| `implementation/browser-extension/src/popup.html` | Created | Minimal read-only status popup |
| `implementation/browser-extension/src/popup.css` | Created | Minimal popup styling |
| `implementation/browser-extension/src/popup.js` | Created | Safe `textContent`-only DOM rendering |
| `implementation/browser-extension/README.md` | Created | Setup, testing, and Chrome/Edge unpacked loading instructions |
| `implementation/browser-extension/test/extension.test.js` | Created | Automated MV3/protocol/lifecycle/XSS/hygiene tests (`10` tests after `GOV-P2-2.2-C1`) |
| `reports/agentloop/GOV-P2-2.2.md` | Created | This implementation & evidence report |

*(Zero files modified in `implementation/broker/`, `implementation/extension-host/`, Windows Registry, or browser profiles.)*

---

## 4. Permission Inventory & Justification

- **`nativeMessaging` (sole permission):** Required to call `chrome.runtime.connectNative("com.governance.broker_bridge")`.
- **Omitted:** `host_permissions`, `<all_urls>`, `content_scripts`, `storage`, `tabs`, `scripting`, `webRequest`, `debugger`, `downloads`.

---

## 5. Protocol Request/Response Contract (`src/protocol.js`)

- **Allowed Operations:** `health`, `tasks.list`, `tasks.get` (`params.taskId` matching `^[A-Za-z0-9_-]{1,64}$`), `events.list` (`params.sinceSeq? >= 0`, `params.limit? 1..500`).
- **Outgoing Limits & Validation:** Top-level keys restricted to `['id', 'op', 'params']`; max `16 KB` (`MAX_OUTGOING_BYTES`).
- **Incoming Limits & Validation:** Top-level keys restricted to `['id', 'ok', 'op', 'data', 'error']`; max `512 KB`, max array `500`, max string `4096`, max depth `8`; `ok: true` requires `data` object and operation-specific shape; `ok: false` requires `error.code` + redacted `error.message` and no `data`.

---

## 6. Security Controls & Limitations

- **Truthful State Machine:** Host `CONNECTED` never implies Broker `HEALTHY`; `brokerHealth` transitions to `HEALTHY` only after a correlated `health` response succeeds (`ok: true, data: { ok: true, paused, count }`), ignores unsolicited/duplicate/late/mismatched-`op` responses, and resets `brokerHealth = UNKNOWN`, `brokerPaused = null`, and `taskCount = null` unconditionally on Host disconnect (`GOV-P2-2.2-C1`).
- **Credential Hygiene:** Zero tokens in Extension JS/HTML/storage; `redactSensitiveText()` strips `Bearer *`, `whsec_*`, `sk-*` before rendering errors.
- **Safe Rendering:** `popup.js` uses `document.createElement` and `textContent` exclusively.
- **Limitations (`[NOT VERIFIED]`):** Native Messaging `allowed_origins` is a browser-enforced origin authorization boundary (not an OS boundary); Extension IDs are not pinned yet; live Chrome/Edge-to-Host runtime integration is not verified in this task.

---

## 7. Exact Test Commands & Outputs (`[VERIFIED]`)

1. **Extension Suite:**
   - **Command:** `Set-Location C:\PROJECT\Governance\implementation\browser-extension; node --test test\extension.test.js`
   - **Exit Code:** `0` (`10/10 PASS` across `4` suites, `183.3978 ms` after `GOV-P2-2.2-C1`).
2. **Native Messaging Host Regression Suite (`AC-11`):**
   - **Command:** `Set-Location C:\PROJECT\Governance\implementation\extension-host; node --test test\host.test.js`
   - **Exit Code:** `0` (`11/11 PASS` across `4` suites, `516.0905 ms`).
3. **Registry Non-Registration Check:**
   - `Test-Path "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge"` -> `False`
   - `Test-Path "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge"` -> `False`
4. **`git diff --check`:** Exited `0`.

---

## 8. Acceptance Criteria (`AC-01`–`AC-11`)

| ID | Verdict | Classification & Evidence |
| --- | --- | --- |
| `AC-01` Manifest Validity | **`PASS`** | `[VERIFIED]` `extension.test.js` (`manifest_version: 3`, `nativeMessaging` only, `connect-src 'none'`, no content scripts). |
| `AC-02` Native Messaging Connection | **`PASS`** | `[VERIFIED]` (mocked `connectNative`): `com.governance.broker_bridge`, disconnect/timeout cleanup, zero direct HTTP. |
| `AC-03` Operation Allowlist | **`PASS`** | `[VERIFIED]` 4 read-only ops allowed; mutations & arbitrary URL/path/header/command fields rejected. |
| `AC-04` Request Validation | **`PASS`** | `[VERIFIED]` missing/invalid fields, bad `taskId`, and oversized requests rejected. |
| `AC-05` Response Validation | **`PASS`** | `[VERIFIED]` malformed/unexpected-field responses rejected; error tokens redacted. |
| `AC-06` Credential Hygiene | **`PASS`** | `[VERIFIED]` source scan & runtime checks confirm zero tokens/storage/direct HTTP. |
| `AC-07` UI State Accuracy | **`PASS`** | `[VERIFIED]` Host `CONNECTED` keeps Broker `UNKNOWN` until `health` response succeeds. |
| `AC-08` Safe Rendering | **`PASS`** | `[VERIFIED]` `<script>` / `<img>` payloads rendered as literal `textContent`. |
| `AC-09` Cross-Browser Build | **`PASS`** | `[VERIFIED]` single shared MV3 codebase for Chrome & Edge; loading instructions in `README.md`. |
| `AC-10` Scope Integrity | **`PASS`** | `[VERIFIED]` zero forbidden files/configs/Registry changed. |
| `AC-11` Regression | **`PASS`** | `[VERIFIED]` `extension.test.js` `10/10 PASS`; `host.test.js` `11/11 PASS`. |

---

## 9. Cross-Browser Validation & Runtime Limitations

- **Cross-Browser:** Shared MV3 `manifest.json` (`type: "module"`, `nativeMessaging` permission, `extension_pages` CSP) and standard Web/MV3 APIs apply identically to Google Chrome and Microsoft Edge (`README.md`).
- **Runtime Verification Boundary (`[NOT VERIFIED]`):** Live Chrome/Edge ↔ Native Messaging Host ↔ Broker E2E execution was **not** performed and remains deferred to an authorized `GOV-P2-2.3` task.

---

## 10. Git Handoff

- Single consolidated commit pushed to `origin/main`, with `HEAD == origin/main` and clean working tree verified in the handoff response.
