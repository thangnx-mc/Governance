# Governance Browser Extension (Manifest V3, Read-Only)

Minimal read-only Manifest V3 browser extension communicating exclusively with the Governance Native Messaging Host (`com.governance.broker_bridge`).

---

## 1. Browser-Specific Builds (`packages/chromium` & `packages/firefox`)

Because Chromium and Firefox diverge on MV3 background execution and manifest keys:

- **Chromium MV3 (`packages/chromium/`):** Edge, Google Chrome, Opera GX.
  - Uses `background.service_worker = "src/background.js"` with `"type": "module"` (no `background.scripts` and no `browser_specific_settings`).
  - Root `implementation/browser-extension/manifest.json` stays synchronized with `manifests/manifest.chromium.json` so existing unpacked Edge installations keep their deterministic Extension ID (`oedbgdahjdbpahemcfnmjcleccdhlgpi`) with zero manifest warnings.
- **Firefox MV3 (`packages/firefox/`):** Mozilla Firefox (`>= 121.0`).
  - Uses non-persistent Event Page `background.scripts = ["src/background.js"]` with `"type": "module"` (no `background.service_worker`) and `browser_specific_settings.gecko.id = "governance-bridge@governance.local"`.

Rebuild and validate both packages:

```powershell
node C:\PROJECT\Governance\implementation\browser-extension\bin\build-extension.mjs
```

---

## 2. Security Boundaries

- **Permissions:** `["nativeMessaging"]` only. Zero host permissions, zero `content_scripts`, zero `storage`, zero `tabs`.
- **CSP:** `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'none';`
- **Allowlisted Read-Only Operations (`src/protocol.js`):** `health`, `tasks.list`, `tasks.get`, `events.list`, `pairing.status`, `pairing.complete`.
- **Firefox Signing & Release Requirements:**
  - Firefox **Release** and **Beta** require Mozilla-signed extensions.
  - Firefox **Developer Edition**, **Nightly**, and **ESR** can support unsigned extensions when signing enforcement is disabled using `xpinstall.signatures.required=false`.
  - **Production distribution** should use a **Mozilla-signed `.xpi`**.
  - Do not claim Firefox production readiness without actual installed-browser runtime verification.
